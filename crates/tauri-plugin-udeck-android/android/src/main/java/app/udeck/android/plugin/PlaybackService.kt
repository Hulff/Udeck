package app.udeck.android.plugin

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

data class NativeQueueItem(
    val trackId: String,
    val path: String,
    val title: String,
    val artist: String,
    val album: String = "",
    val durationSec: Long?,
)

data class NativePlayerOptions(
    val random: Boolean = false,
    val repeat: Boolean = false,
    val single: Boolean = false,
    val consume: Boolean = false,
)

data class NativePlayerState(
    val status: String,
    val currentTrackId: String?,
    val queuePosition: Int?,
    val elapsedSec: Double,
    val durationSec: Double?,
    val volume: Int,
    val options: NativePlayerOptions,
)

class PlaybackService : MediaSessionService() {
    inner class LocalBinder : Binder() {
        fun service(): PlaybackService = this@PlaybackService
    }

    private val binder = LocalBinder()
    private var exoPlayer: ExoPlayer? = null
    private var mediaSession: MediaSession? = null
    private val queueItems = mutableListOf<NativeQueueItem>()
    private var options = NativePlayerOptions()
    private var lastMediaItemIndex: Int = C.INDEX_UNSET
    private var onStateChanged: ((NativePlayerState) -> Unit)? = null

    override fun onBind(intent: Intent?): IBinder? {
        return if (intent?.action == SERVICE_INTERFACE) {
            super.onBind(intent)
        } else {
            binder
        }
    }

    @OptIn(UnstableApi::class)
    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                "udeck_playback",
                "Reprodução do Udeck",
                NotificationManager.IMPORTANCE_LOW,
            )
            getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
        }
        setMediaNotificationProvider(
            DefaultMediaNotificationProvider.Builder(this)
                .setChannelId("udeck_playback")
                .build(),
        )

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val player = ExoPlayer.Builder(this)
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build()

        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                emitState()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                emitState()
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                val prevIdx = lastMediaItemIndex
                val currentIdx = player.currentMediaItemIndex
                if (
                    options.consume &&
                    reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO &&
                    prevIdx != C.INDEX_UNSET &&
                    prevIdx in queueItems.indices &&
                    prevIdx != currentIdx
                ) {
                    queueItems.removeAt(prevIdx)
                    player.removeMediaItem(prevIdx)
                }
                lastMediaItemIndex = player.currentMediaItemIndex
                emitState()
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int,
            ) {
                emitState()
            }

            override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) {
                emitState()
            }

            override fun onRepeatModeChanged(repeatMode: Int) {
                emitState()
            }

            override fun onPlayerError(error: PlaybackException) {
                Log.e("UdeckPlayback", "ExoPlayer error: ${error.errorCodeName}", error)
                emitState()
            }
        })

        exoPlayer = player
        val sessionBuilder = MediaSession.Builder(this, player)
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        if (launchIntent != null) {
            val pendingIntent = PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            sessionBuilder.setSessionActivity(pendingIntent)
        }
        val session = sessionBuilder.build()
        mediaSession = session
        addSession(session)
    }

    fun setStateListener(listener: (NativePlayerState) -> Unit) {
        onStateChanged = listener
    }

    fun snapshotState(): NativePlayerState {
        val player = exoPlayer
        val idx = player?.currentMediaItemIndex?.takeIf { it in queueItems.indices }
        val status = when {
            player == null -> "stopped"
            player.isPlaying || (player.playWhenReady && player.playbackState == Player.STATE_BUFFERING) -> "playing"
            queueItems.isNotEmpty() && player.playbackState != Player.STATE_IDLE -> "paused"
            else -> "stopped"
        }
        val durationMs = player?.duration?.takeIf { it > 0L && it != C.TIME_UNSET }
        return NativePlayerState(
            status = status,
            currentTrackId = idx?.let { queueItems[it].trackId },
            queuePosition = idx,
            elapsedSec = ((player?.currentPosition ?: 0L).coerceAtLeast(0L)) / 1000.0,
            durationSec = durationMs?.let { it / 1000.0 },
            volume = ((player?.volume ?: 1f) * 100f).toInt().coerceIn(0, 100),
            options = options,
        )
    }

    fun snapshotQueue(): List<NativeQueueItem> = queueItems.toList()

    fun setQueueAndPlay(items: List<NativeQueueItem>, startIndex: Int): NativePlayerState {
        queueItems.clear()
        queueItems.addAll(items)
        val player = exoPlayer ?: return snapshotState()
        val mediaItems = items.map(::toMediaItem)
        val clamped = startIndex.coerceIn(0, (mediaItems.size - 1).coerceAtLeast(0))
        player.setMediaItems(mediaItems, clamped, 0L)
        lastMediaItemIndex = if (mediaItems.isNotEmpty()) clamped else C.INDEX_UNSET
        player.prepare()
        player.play()
        return snapshotState()
    }

    fun enqueue(items: List<NativeQueueItem>): NativePlayerState {
        val existingIds = queueItems.map { it.trackId }.toMutableSet()
        val deduped = items.filter { existingIds.add(it.trackId) }
        if (deduped.isEmpty()) {
            return snapshotState()
        }
        queueItems.addAll(deduped)
        exoPlayer?.let { player ->
            player.addMediaItems(deduped.map(::toMediaItem))
            if (player.playbackState == Player.STATE_IDLE && queueItems.isNotEmpty()) {
                player.prepare()
            }
        }
        return snapshotState()
    }

    fun pause(): NativePlayerState {
        exoPlayer?.pause()
        return snapshotState()
    }

    fun resume(): NativePlayerState {
        exoPlayer?.play()
        return snapshotState()
    }

    fun next(): NativePlayerState {
        exoPlayer?.seekToNextMediaItem()
        return snapshotState()
    }

    fun prev(): NativePlayerState {
        exoPlayer?.seekToPreviousMediaItem()
        return snapshotState()
    }

    fun seek(seconds: Double): NativePlayerState {
        exoPlayer?.seekTo((seconds.coerceAtLeast(0.0) * 1000.0).toLong())
        return snapshotState()
    }

    fun setVolume(volume: Int): NativePlayerState {
        exoPlayer?.volume = (volume.coerceIn(0, 100) / 100f)
        return snapshotState()
    }

    fun setOptions(nextOptions: NativePlayerOptions): NativePlayerState {
        options = nextOptions
        exoPlayer?.let { player ->
            player.shuffleModeEnabled = nextOptions.random
            player.repeatMode = when {
                nextOptions.single -> Player.REPEAT_MODE_ONE
                nextOptions.repeat -> Player.REPEAT_MODE_ALL
                else -> Player.REPEAT_MODE_OFF
            }
        }
        return snapshotState()
    }

    fun moveQueueItem(from: Int, to: Int): List<NativeQueueItem> {
        if (from !in queueItems.indices || to !in queueItems.indices || from == to) {
            return queueItems.toList()
        }
        val item = queueItems.removeAt(from)
        queueItems.add(to, item)
        exoPlayer?.let { player ->
            player.moveMediaItem(from, to)
            lastMediaItemIndex = player.currentMediaItemIndex
        }
        emitState()
        return queueItems.toList()
    }

    fun removeQueueItem(position: Int): List<NativeQueueItem> {
        if (position !in queueItems.indices) {
            return queueItems.toList()
        }
        queueItems.removeAt(position)
        exoPlayer?.let { player ->
            player.removeMediaItem(position)
            lastMediaItemIndex = player.currentMediaItemIndex
        }
        emitState()
        return queueItems.toList()
    }

    fun removeTrack(trackId: String): NativePlayerState {
        val player = exoPlayer
        val idx = queueItems.indexOfFirst { it.trackId == trackId }
        if (idx >= 0) {
            queueItems.removeAt(idx)
            player?.removeMediaItem(idx)
            lastMediaItemIndex = player?.currentMediaItemIndex ?: C.INDEX_UNSET
            emitState()
        }
        return snapshotState()
    }

    fun clearQueue(): NativePlayerState {
        queueItems.clear()
        lastMediaItemIndex = C.INDEX_UNSET
        exoPlayer?.clearMediaItems()
        exoPlayer?.stop()
        emitState()
        return snapshotState()
    }

    private fun toMediaItem(item: NativeQueueItem): MediaItem {
        return MediaItem.Builder()
            .setMediaId(item.trackId)
            .setUri(item.path)
            .setMediaMetadata(
                MediaMetadata.Builder()
                    .setTitle(item.title)
                    .setArtist(item.artist)
                    .setAlbumTitle(item.album.ifBlank { null })
                    .build(),
            )
            .build()
    }

    private fun emitState() {
        onStateChanged?.invoke(snapshotState())
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = exoPlayer
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0 || player.playbackState == Player.STATE_ENDED) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        mediaSession?.run {
            removeSession(this)
            player.release()
            release()
        }
        mediaSession = null
        exoPlayer = null
        super.onDestroy()
    }
}

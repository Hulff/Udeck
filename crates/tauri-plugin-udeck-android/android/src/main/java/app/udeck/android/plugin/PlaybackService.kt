package app.udeck.android.plugin

import android.content.Intent
import android.os.Binder
import android.os.IBinder
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService

data class NativeQueueItem(
    val trackId: String,
    val path: String,
    val title: String,
    val artist: String,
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
    private var onStateChanged: ((NativePlayerState) -> Unit)? = null

    override fun onBind(intent: Intent?): IBinder? {
        return if (intent?.action == SERVICE_INTERFACE) {
            super.onBind(intent)
        } else {
            binder
        }
    }

    override fun onCreate() {
        super.onCreate()
        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val player = ExoPlayer.Builder(this)
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .build()

        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                emitState()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                emitState()
            }

            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                emitState()
            }
        })

        exoPlayer = player
        mediaSession = MediaSession.Builder(this, player).build()
    }

    fun setStateListener(listener: (NativePlayerState) -> Unit) {
        onStateChanged = listener
    }

    fun snapshotState(): NativePlayerState {
        val player = exoPlayer
        val idx = player?.currentMediaItemIndex?.takeIf { it in queueItems.indices }
        val status = when {
            player == null -> "stopped"
            player.isPlaying -> "playing"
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
        player.prepare()
        player.play()
        return snapshotState()
    }

    fun enqueue(items: List<NativeQueueItem>): NativePlayerState {
        queueItems.addAll(items)
        exoPlayer?.let { player ->
            player.addMediaItems(items.map(::toMediaItem))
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

    fun removeTrack(trackId: String): NativePlayerState {
        val player = exoPlayer
        val idx = queueItems.indexOfFirst { it.trackId == trackId }
        if (idx >= 0) {
            queueItems.removeAt(idx)
            player?.removeMediaItem(idx)
        }
        return snapshotState()
    }

    fun clearQueue(): NativePlayerState {
        queueItems.clear()
        exoPlayer?.clearMediaItems()
        exoPlayer?.stop()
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
                    .build(),
            )
            .build()
    }

    private fun emitState() {
        onStateChanged?.invoke(snapshotState())
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onDestroy() {
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        exoPlayer = null
        super.onDestroy()
    }
}

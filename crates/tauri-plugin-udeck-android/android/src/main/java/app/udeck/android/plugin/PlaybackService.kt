package app.udeck.android.plugin

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import androidx.annotation.OptIn
import java.io.File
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

data class PersistedPlaybackState(
    val items: List<NativeQueueItem>,
    val currentIndex: Int,
    val positionMs: Long,
)

object PlaybackQueuePersistence {
    const val FILE_NAME = "playback_state.txt"
    private const val HEADER = "UDECK_PLAYBACK_V1"
    private const val FIELD_SEPARATOR = '\t'

    fun stateFile(noBackupFilesDir: File): File = File(noBackupFilesDir, FILE_NAME)

    internal fun escape(value: String): String {
        val sb = StringBuilder(value.length)
        for (ch in value) {
            when (ch) {
                '\\' -> sb.append("\\\\")
                '\t' -> sb.append("\\t")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                else -> sb.append(ch)
            }
        }
        return sb.toString()
    }

    internal fun unescape(value: String): String? {
        val sb = StringBuilder(value.length)
        var i = 0
        while (i < value.length) {
            val ch = value[i]
            if (ch == '\\') {
                if (i + 1 >= value.length) return null
                when (value[i + 1]) {
                    '\\' -> sb.append('\\')
                    't' -> sb.append('\t')
                    'n' -> sb.append('\n')
                    'r' -> sb.append('\r')
                    else -> return null
                }
                i += 2
            } else {
                sb.append(ch)
                i += 1
            }
        }
        return sb.toString()
    }

    fun serialize(state: PersistedPlaybackState): String {
        val safeIndex = if (state.items.isEmpty()) 0 else state.currentIndex.coerceIn(0, state.items.lastIndex)
        val safePositionMs = if (state.items.isEmpty()) 0L else state.positionMs.coerceAtLeast(0L)
        val sb = StringBuilder()
        sb.append(HEADER).append('\n')
        sb.append("index=").append(safeIndex).append('\n')
        sb.append("positionMs=").append(safePositionMs).append('\n')
        for (item in state.items) {
            sb.append("item=")
                .append(escape(item.trackId)).append(FIELD_SEPARATOR)
                .append(escape(item.path)).append(FIELD_SEPARATOR)
                .append(escape(item.title)).append(FIELD_SEPARATOR)
                .append(escape(item.artist)).append(FIELD_SEPARATOR)
                .append(escape(item.album)).append(FIELD_SEPARATOR)
                .append(item.durationSec?.takeIf { it >= 0L }?.toString().orEmpty())
                .append('\n')
        }
        return sb.toString()
    }

    fun deserialize(raw: String): PersistedPlaybackState? {
        if (raw.isBlank()) return null
        val lines = raw.lineSequence().toList()
        if (lines.firstOrNull()?.trimEnd('\r') != HEADER) return null

        var index = 0
        var positionMs = 0L
        var sawIndex = false
        var sawPosition = false
        val items = mutableListOf<NativeQueueItem>()

        for (i in 1 until lines.size) {
            val line = lines[i].trimEnd('\r')
            if (line.isEmpty()) continue
            when {
                line.startsWith("index=") -> {
                    val parsed = line.removePrefix("index=").toIntOrNull() ?: return null
                    index = parsed
                    sawIndex = true
                }
                line.startsWith("positionMs=") -> {
                    val parsed = line.removePrefix("positionMs=").toLongOrNull() ?: return null
                    positionMs = parsed
                    sawPosition = true
                }
                line.startsWith("item=") -> {
                    val fields = line.removePrefix("item=").split(FIELD_SEPARATOR)
                    if (fields.size != 6) return null
                    val trackId = unescape(fields[0]) ?: return null
                    val path = unescape(fields[1]) ?: return null
                    val title = unescape(fields[2]) ?: return null
                    val artist = unescape(fields[3]) ?: return null
                    val album = unescape(fields[4]) ?: return null
                    if (trackId.isBlank() || path.isBlank()) return null
                    val durationRaw = fields[5]
                    val durationSec = if (durationRaw.isEmpty()) {
                        null
                    } else {
                        val parsed = durationRaw.toLongOrNull() ?: return null
                        if (parsed < 0L) return null
                        parsed
                    }
                    items.add(
                        NativeQueueItem(
                            trackId = trackId,
                            path = path,
                            title = title,
                            artist = artist,
                            album = album,
                            durationSec = durationSec,
                        ),
                    )
                }
                else -> return null
            }
        }

        if (!sawIndex || !sawPosition) return null
        if (items.isEmpty()) {
            return PersistedPlaybackState(items = emptyList(), currentIndex = 0, positionMs = 0L)
        }
        return PersistedPlaybackState(
            items = items,
            currentIndex = index.coerceIn(0, items.lastIndex),
            positionMs = positionMs.coerceAtLeast(0L),
        )
    }

    fun save(file: File, state: PersistedPlaybackState) {
        val parent = file.parentFile
        if (parent != null && !parent.exists()) {
            parent.mkdirs()
        }
        val tmpFile = File(parent, "${file.name}.tmp")
        tmpFile.writeText(serialize(state), Charsets.UTF_8)
        if (file.exists()) file.delete()
        if (!tmpFile.renameTo(file)) {
            tmpFile.copyTo(file, overwrite = true)
            tmpFile.delete()
        }
    }

    fun load(file: File): PersistedPlaybackState? {
        if (!file.isFile || file.length() <= 0L) return null
        return runCatching {
            deserialize(file.readText(Charsets.UTF_8))
        }.getOrNull()
    }

    fun clear(file: File) {
        runCatching {
            if (file.exists()) file.delete()
        }
    }
}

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
    private var lastPersistElapsedMs: Long = 0L
    private val stateFile: File by lazy { PlaybackQueuePersistence.stateFile(noBackupFilesDir) }
    private var onStateChanged: ((NativePlayerState) -> Unit)? = null

    companion object {
        private const val PERSIST_THROTTLE_MS = 3_000L
    }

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
                persistState(force = false)
                emitState()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                persistState(force = false)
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
                persistState(force = true)
                emitState()
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int,
            ) {
                persistState(force = false)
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
        restorePersistedState(player)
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
        persistState(force = true)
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
        persistState(force = true)
        return snapshotState()
    }

    fun pause(): NativePlayerState {
        exoPlayer?.pause()
        persistState(force = true)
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
        persistState(force = true)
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
        persistState(force = true)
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
        persistState(force = true)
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
            persistState(force = true)
            emitState()
        }
        return snapshotState()
    }

    fun clearQueue(): NativePlayerState {
        queueItems.clear()
        lastMediaItemIndex = C.INDEX_UNSET
        exoPlayer?.clearMediaItems()
        exoPlayer?.stop()
        persistState(force = true)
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

    private fun restorePersistedState(player: ExoPlayer) {
        if (queueItems.isNotEmpty()) return
        val restored = PlaybackQueuePersistence.load(stateFile) ?: return
        if (restored.items.isEmpty()) return
        queueItems.addAll(restored.items)
        val clampedIdx = restored.currentIndex.coerceIn(0, queueItems.lastIndex)
        val clampedPosMs = restored.positionMs.coerceAtLeast(0L)
        player.setMediaItems(restored.items.map(::toMediaItem), clampedIdx, clampedPosMs)
        lastMediaItemIndex = clampedIdx
        player.prepare()
        player.pause()
        Log.d(
            "UdeckPlayback",
            "Restored playback queue (${restored.items.size} item(s), index=$clampedIdx, posMs=$clampedPosMs)",
        )
    }

    private fun persistState(force: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (!force && (now - lastPersistElapsedMs) < PERSIST_THROTTLE_MS) {
            return
        }
        val player = exoPlayer
        val currentIdx = player?.currentMediaItemIndex?.takeIf { it in queueItems.indices } ?: 0
        val positionMs = (player?.currentPosition ?: 0L).coerceAtLeast(0L)
        val snapshot = PersistedPlaybackState(
            items = queueItems.toList(),
            currentIndex = currentIdx,
            positionMs = positionMs,
        )
        lastPersistElapsedMs = now
        runCatching {
            PlaybackQueuePersistence.save(stateFile, snapshot)
        }.onFailure { err ->
            Log.w("UdeckPlayback", "Failed to persist playback state: ${err.message}")
        }
    }

    private fun emitState() {
        onStateChanged?.invoke(snapshotState())
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        persistState(force = true)
        val player = exoPlayer
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0 || player.playbackState == Player.STATE_ENDED) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        persistState(force = true)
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

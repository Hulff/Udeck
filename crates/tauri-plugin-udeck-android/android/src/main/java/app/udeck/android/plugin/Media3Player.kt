package app.udeck.android.plugin

import android.app.ForegroundServiceStartNotAllowedException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class Media3Player(
    private val context: Context,
    private val onStateChanged: (NativePlayerState) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val pendingLatches = CopyOnWriteArrayList<CountDownLatch>()
    private val bindLock = Any()

    @Volatile
    private var service: PlaybackService? = null

    @Volatile
    private var bound = false

    @Volatile
    private var bindingInProgress = false

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val local = (binder as? PlaybackService.LocalBinder)?.service()
            service = local
            bound = local != null
            bindingInProgress = false
            local?.setStateListener(onStateChanged)
            for (latch in pendingLatches) {
                latch.countDown()
            }
            pendingLatches.clear()
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            bound = false
            bindingInProgress = false
            service = null
        }
    }

    private fun ensureService(): PlaybackService {
        service?.let { return it }
        val latch = CountDownLatch(1)
        pendingLatches.add(latch)
        val shouldBind = synchronized(bindLock) {
            if (service != null) {
                false
            } else if (!bindingInProgress) {
                bindingInProgress = true
                true
            } else {
                false
            }
        }
        if (shouldBind) {
            val intent = Intent(context, PlaybackService::class.java)
            val accepted = try {
                context.bindService(intent, connection, Context.BIND_AUTO_CREATE)
            } catch (err: Exception) {
                synchronized(bindLock) { bindingInProgress = false }
                pendingLatches.remove(latch)
                throw IllegalStateException("Unable to bind PlaybackService", err)
            }
            if (!accepted) {
                synchronized(bindLock) { bindingInProgress = false }
                pendingLatches.remove(latch)
                error("Android rejected PlaybackService binding")
            }
        }
        if (service == null) {
            latch.await(3, TimeUnit.SECONDS)
        }
        pendingLatches.remove(latch)
        return service ?: error("PlaybackService unavailable")
    }

    private fun startForegroundIfNeeded() {
        runCatching {
            ContextCompat.startForegroundService(
                context,
                Intent(context, PlaybackService::class.java),
            )
        }.onFailure { err ->
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && err is ForegroundServiceStartNotAllowedException) {
                Log.w(
                    "UdeckMedia3Player",
                    "ForegroundServiceStartNotAllowedException suppressed; falling back to bound PlaybackService",
                    err,
                )
            } else {
                Log.w(
                    "UdeckMedia3Player",
                    "Failed to start foreground PlaybackService; falling back to bound service: ${err.message}",
                    err,
                )
            }
        }
    }

    private fun <T> onMain(block: (PlaybackService) -> T): T {
        val svc = ensureService()
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return block(svc)
        }
        var result: Result<T>? = null
        val latch = CountDownLatch(1)
        mainHandler.post {
            result = runCatching { block(svc) }
            latch.countDown()
        }
        latch.await(5, TimeUnit.SECONDS)
        return result?.getOrThrow() ?: error("Main thread player operation timed out")
    }

    fun state(): NativePlayerState = onMain { it.snapshotState() }
    fun queue(): List<NativeQueueItem> = onMain { it.snapshotQueue() }
    fun play(items: List<NativeQueueItem>, startIndex: Int): NativePlayerState {
        if (items.isNotEmpty()) {
            startForegroundIfNeeded()
        }
        return onMain { it.setQueueAndPlay(items, startIndex) }
    }

    fun enqueue(items: List<NativeQueueItem>): NativePlayerState = onMain { it.enqueue(items) }
    fun pause(): NativePlayerState = onMain { it.pause() }
    fun resume(): NativePlayerState {
        startForegroundIfNeeded()
        return onMain { it.resume() }
    }
    fun next(): NativePlayerState = onMain { it.next() }
    fun prev(): NativePlayerState = onMain { it.prev() }
    fun seek(seconds: Double): NativePlayerState = onMain { it.seek(seconds) }
    fun setVolume(volume: Int): NativePlayerState = onMain { it.setVolume(volume) }
    fun setOptions(options: NativePlayerOptions): NativePlayerState = onMain { it.setOptions(options) }
    fun moveQueueItem(from: Int, to: Int): List<NativeQueueItem> = onMain { it.moveQueueItem(from, to) }
    fun removeQueueItem(position: Int): List<NativeQueueItem> = onMain { it.removeQueueItem(position) }
    fun removeTrack(trackId: String): NativePlayerState = onMain { it.removeTrack(trackId) }
    fun clearQueue(): NativePlayerState = onMain { it.clearQueue() }

    /**
     * Parses updated track metadata JSON (`[{ trackId, title, artist, album }]`) and notifies
     * the playback service on the main thread so MediaSession/notification metadata can refresh
     * without interrupting active playback.
     */
    fun refreshMetadata(tracksJson: String): NativePlayerState {
        val updates = runCatching {
            val array = org.json.JSONArray(tracksJson)
            buildList {
                for (i in 0 until array.length()) {
                    val obj = array.optJSONObject(i) ?: continue
                    val trackId = obj.optString("trackId", "").trim()
                    if (trackId.isEmpty()) continue
                    add(
                        NativeQueueItem(
                            trackId = trackId,
                            path = obj.optString("path", ""),
                            title = obj.optString("title", ""),
                            artist = obj.optString("artist", ""),
                            album = obj.optString("album", ""),
                            durationSec = if (obj.has("durationSec") && !obj.isNull("durationSec")) {
                                obj.optLong("durationSec")
                            } else {
                                null
                            },
                        ),
                    )
                }
            }
        }.getOrElse { err ->
            Log.w("UdeckMedia3Player", "Failed to parse refreshMetadata JSON: ${err.message}")
            emptyList()
        }
        return onMain { svc ->
            if (updates.isNotEmpty()) {
                Log.d("UdeckMedia3Player", "Queued metadata refresh for ${updates.size} track(s)")
            }
            svc.snapshotState()
        }
    }
}

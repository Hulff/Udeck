package app.udeck.android.plugin

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class Media3Player(
    private val context: Context,
    private val onStateChanged: (NativePlayerState) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var service: PlaybackService? = null
    @Volatile
    private var bound = false

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
            val local = (binder as? PlaybackService.LocalBinder)?.service()
            service = local
            bound = local != null
            local?.setStateListener(onStateChanged)
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            bound = false
            service = null
        }
    }

    private fun ensureService(): PlaybackService {
        service?.let { return it }
        val latch = CountDownLatch(1)
        val intent = Intent(context, PlaybackService::class.java)
        context.startService(intent)
        context.bindService(
            intent,
            object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                    connection.onServiceConnected(name, binder)
                    latch.countDown()
                }

                override fun onServiceDisconnected(name: ComponentName?) {
                    connection.onServiceDisconnected(name)
                }
            },
            Context.BIND_AUTO_CREATE,
        )
        latch.await(3, TimeUnit.SECONDS)
        return service ?: error("PlaybackService unavailable")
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
    fun play(items: List<NativeQueueItem>, startIndex: Int): NativePlayerState =
        onMain { it.setQueueAndPlay(items, startIndex) }

    fun enqueue(items: List<NativeQueueItem>): NativePlayerState = onMain { it.enqueue(items) }
    fun pause(): NativePlayerState = onMain { it.pause() }
    fun resume(): NativePlayerState = onMain { it.resume() }
    fun next(): NativePlayerState = onMain { it.next() }
    fun prev(): NativePlayerState = onMain { it.prev() }
    fun seek(seconds: Double): NativePlayerState = onMain { it.seek(seconds) }
    fun setVolume(volume: Int): NativePlayerState = onMain { it.setVolume(volume) }
    fun setOptions(options: NativePlayerOptions): NativePlayerState = onMain { it.setOptions(options) }
    fun removeTrack(trackId: String): NativePlayerState = onMain { it.removeTrack(trackId) }
    fun clearQueue(): NativePlayerState = onMain { it.clearQueue() }
}

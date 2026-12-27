package app.udeck.android.plugin

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

class DownloadService : Service() {
    companion object {
        const val CHANNEL_ID = "udeck_downloads"
        const val NOTIFICATION_ID = 4201
        const val ACTION_START = "app.udeck.android.ACTION_DOWNLOAD_START"
        const val ACTION_STOP = "app.udeck.android.ACTION_DOWNLOAD_STOP"
        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_PERCENT = "extra_percent"
        const val EXTRA_STAGE_TEXT = "extra_stage_text"
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Downloads do Udeck",
                NotificationManager.IMPORTANCE_LOW,
            )
            getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
            runCatching { stopSelf() }
            return START_NOT_STICKY
        }

        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Baixando faixa..."
        val percent = intent?.getIntExtra(EXTRA_PERCENT, -1) ?: -1
        val stageText = intent?.getStringExtra(EXTRA_STAGE_TEXT)
        val notification = buildNotification(title, percent, stageText)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }.onFailure { err ->
            android.util.Log.w("UdeckDownloadSvc", "startForeground failed: ${err.message}")
            runCatching { stopSelf() }
        }
        return START_NOT_STICKY
    }

    private fun buildNotification(title: String, percent: Int, stageText: String?): Notification {
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(stageText?.takeIf { it.isNotBlank() } ?: "Udeck")
            .setContentText(title)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        if (percent in 0..100) {
            builder.setProgress(100, percent, false)
        } else {
            builder.setProgress(0, 0, true)
        }
        return builder.build()
    }
}

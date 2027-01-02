package app.udeck.android.plugin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

object ApkUpdaterUtils {
    fun computeSha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun verifySha256(actualHex: String, expectedHex: String): Boolean {
        val cleanExpected = expectedHex.trim().lowercase()
        val cleanActual = actualHex.trim().lowercase()
        return cleanExpected.length == 64 &&
            cleanExpected.all { it in '0'..'9' || it in 'a'..'f' } &&
            cleanActual == cleanExpected
    }

    fun isValidApkDownloadUrl(url: String): Boolean {
        val trimmed = url.trim()
        return trimmed.startsWith("https://", ignoreCase = true) && trimmed.contains(".apk")
    }
}

class ApkUpdater(private val context: Context) {
    private val cancelled = AtomicBoolean(false)

    fun cancelDownload() {
        cancelled.set(true)
    }

    fun downloadAndInstall(
        url: String,
        expectedSha256: String,
        version: String,
        onProgress: (downloaded: Long, total: Long) -> Unit,
    ): String {
        require(ApkUpdaterUtils.isValidApkDownloadUrl(url)) {
            "URL de atualização inválida"
        }
        cancelled.set(false)

        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        val safeVersion = version.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val apkFile = File(updatesDir, "udeck-$safeVersion.apk")
        val tempFile = File(updatesDir, "udeck-$safeVersion.apk.part")

        try {
            if (!apkFile.exists() || !ApkUpdaterUtils.verifySha256(ApkUpdaterUtils.computeSha256Hex(apkFile), expectedSha256)) {
                apkFile.delete()
                tempFile.delete()
                val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 15_000
                    readTimeout = 30_000
                    instanceFollowRedirects = true
                    setRequestProperty("User-Agent", "Udeck-Android-Updater")
                }
                try {
                    val code = conn.responseCode
                    if (code !in 200..299) {
                        throw IllegalStateException("Falha ao baixar atualização (HTTP $code)")
                    }
                    val total = conn.contentLengthLong
                    var downloaded = 0L
                    var lastProgressMs = 0L
                    conn.inputStream.use { input ->
                        FileOutputStream(tempFile).use { output ->
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                if (cancelled.get()) {
                                    throw IllegalStateException("Atualização cancelada pelo usuário")
                                }
                                val read = input.read(buf)
                                if (read <= 0) break
                                output.write(buf, 0, read)
                                downloaded += read
                                val nowMs = android.os.SystemClock.elapsedRealtime()
                                if (nowMs - lastProgressMs >= 150L || (total > 0L && downloaded >= total)) {
                                    lastProgressMs = nowMs
                                    onProgress(downloaded, total)
                                }
                            }
                        }
                    }
                } finally {
                    conn.disconnect()
                }

                val actualSha = ApkUpdaterUtils.computeSha256Hex(tempFile)
                if (!ApkUpdaterUtils.verifySha256(actualSha, expectedSha256)) {
                    tempFile.delete()
                    throw SecurityException("Falha na verificação SHA-256 do APK baixado")
                }
                if (!tempFile.renameTo(apkFile)) {
                    tempFile.copyTo(apkFile, overwrite = true)
                    tempFile.delete()
                }
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}"),
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(permIntent)
                return "permission_required"
            }

            val authority = "${context.packageName}.udeck.updater.fileprovider"
            val contentUri = FileProvider.getUriForFile(context, authority, apkFile)
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(contentUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(installIntent)
            return "installer_opened"
        } catch (err: Throwable) {
            tempFile.delete()
            throw err
        }
    }
}

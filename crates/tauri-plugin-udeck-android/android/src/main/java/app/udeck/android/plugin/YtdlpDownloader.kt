package app.udeck.android.plugin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.util.Base64
import androidx.core.content.ContextCompat
import androidx.documentfile.provider.DocumentFile
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONObject
import java.io.File
import java.util.UUID

data class YtdlpCandidate(
    val candidateId: String,
    val title: String,
    val artist: String,
    val durationSec: Long?,
)

data class YtdlpDownloadResult(
    val jobId: String,
    val stage: String,
    val percent: Float?,
    val outputPath: String?,
)

class YtdlpDownloader(private val context: Context) {
    @Volatile
    private var ytdlpInitialized = false
    @Volatile
    private var initialized = false
    @Volatile
    private var activeSearchProcessId: String? = null
    private val searchLock = Any()

    fun initYoutubeDL() {
        if (ytdlpInitialized) return
        YoutubeDL.getInstance().init(context.applicationContext)
        ytdlpInitialized = true
    }

    fun init() {
        if (initialized) return
        initYoutubeDL()
        FFmpeg.getInstance().init(context.applicationContext)
        initialized = true
    }

    fun updateRuntime(): String {
        initYoutubeDL()
        val updateStartMs = SystemClock.elapsedRealtime()
        val verBefore = runCatching { YoutubeDL.getInstance().version(context.applicationContext) }.getOrNull() ?: "unknown"
        UdeckDebugLog.d(
            context,
            "ytdlp.update start ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} verBefore=$verBefore channel=STABLE",
        )
        val primaryErr = runCatching {
            val status = YoutubeDL.getInstance().updateYoutubeDL(
                context.applicationContext,
                YoutubeDL.UpdateChannel.STABLE,
            )
            val label = status?.name ?: "DONE"
            val verAfter = runCatching { YoutubeDL.getInstance().version(context.applicationContext) }.getOrNull()
            val ms = SystemClock.elapsedRealtime() - updateStartMs
            UdeckDebugLog.d(
                context,
                "ytdlp.update end ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} verBefore=$verBefore verAfter=${verAfter ?: "unknown"} result=$label ms=$ms",
            )
            return if (!verAfter.isNullOrBlank()) "$label (yt-dlp $verAfter)" else label
        }.exceptionOrNull()

        UdeckDebugLog.w(
            context,
            "ytdlp.update primary_err=${primaryErr?.message ?: "unknown"} trying_direct_fallback=true",
        )
        val fallbackStatus = downloadYtDlpDirectFallback(primaryErr)
        val verAfter = runCatching { YoutubeDL.getInstance().version(context.applicationContext) }.getOrNull()
        val ms = SystemClock.elapsedRealtime() - updateStartMs
        UdeckDebugLog.d(
            context,
            "ytdlp.update end ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} verBefore=$verBefore verAfter=${verAfter ?: "unknown"} result=$fallbackStatus ms=$ms",
        )
        return if (!verAfter.isNullOrBlank()) "$fallbackStatus (yt-dlp $verAfter)" else fallbackStatus
    }

    private fun downloadYtDlpDirectFallback(primaryErr: Throwable?): String {
        val url = java.net.URL("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp")
        val conn = (url.openConnection() as java.net.HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 15_000
            readTimeout = 20_000
            setRequestProperty("User-Agent", "Udeck/3.0")
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException(
                    "Falha ao atualizar yt-dlp (HTTP $code): ${primaryErr?.message ?: conn.responseMessage}",
                    primaryErr,
                )
            }
            val targetDir = File(context.noBackupFilesDir, "youtubedl-android/yt-dlp").apply { mkdirs() }
            val tmpFile = File(targetDir, "yt-dlp.tmp")
            val finalFile = File(targetDir, "yt-dlp")
            conn.inputStream.use { input ->
                tmpFile.outputStream().use { output -> input.copyTo(output) }
            }
            if (!tmpFile.exists() || tmpFile.length() < 100_000L) {
                tmpFile.delete()
                throw IllegalStateException("Arquivo yt-dlp baixado inválido", primaryErr)
            }
            if (finalFile.exists()) finalFile.delete()
            if (!tmpFile.renameTo(finalFile)) {
                tmpFile.copyTo(finalFile, overwrite = true)
                tmpFile.delete()
            }
            finalFile.setExecutable(true)
            return "UPDATED_DIRECT"
        } finally {
            conn.disconnect()
        }
    }

    fun search(query: String, limit: Int): List<YtdlpCandidate> {
        initYoutubeDL()
        val processId = "udeck_search_${UUID.randomUUID()}"
        synchronized(searchLock) {
            activeSearchProcessId?.let { prev ->
                android.util.Log.d("UdeckYtdlp", "Cancelling previous search $prev")
                runCatching { YoutubeDL.getInstance().destroyProcessById(prev) }
            }
            activeSearchProcessId = processId
        }
        val capped = limit.coerceIn(1, 10)
        val extractorClient = "default"
        val cliArgs = listOf(
            "--flat-playlist",
            "--dump-json",
            "--no-warnings",
        )
        val request = YoutubeDLRequest("ytsearch$capped:$query").apply {
            addOption("--flat-playlist")
            addOption("--dump-json")
            addOption("--no-warnings")
        }
        val searchStartMs = SystemClock.elapsedRealtime()
        android.util.Log.d("UdeckYtdlp", "Search start id=$processId query=$query")
        UdeckDebugLog.d(
            context,
            "ytdlp.search start id=$processId extractorClient=$extractorClient args=${UdeckDebugLog.sanitizeArgs(cliArgs)}",
        )
        val response = try {
            YoutubeDL.getInstance().execute(request, processId, null)
        } catch (err: Throwable) {
            val ms = SystemClock.elapsedRealtime() - searchStartMs
            android.util.Log.e("UdeckYtdlp", "Search error id=$processId", err)
            UdeckDebugLog.e(context, "ytdlp.search exception id=$processId ms=$ms", err)
            throw err
        } finally {
            synchronized(searchLock) {
                if (activeSearchProcessId == processId) {
                    activeSearchProcessId = null
                }
            }
        }
        val searchMs = SystemClock.elapsedRealtime() - searchStartMs
        android.util.Log.d("UdeckYtdlp", "Search end id=$processId exit=${response.exitCode}")
        val candidates = response.out
            .lineSequence()
            .map { it.trim() }
            .filter { it.startsWith("{") }
            .mapNotNull { line ->
                runCatching {
                    val obj = JSONObject(line)
                    val id = obj.optString("id").ifBlank { return@runCatching null }
                    val title = obj.optString("title").ifBlank { "Sem título" }
                    val artist = obj.optString("uploader")
                        .ifBlank { obj.optString("channel") }
                        .ifBlank { "Desconhecido" }
                    val duration = obj.optDouble("duration", -1.0)
                        .takeIf { it > 0.0 }
                        ?.toLong()
                    YtdlpCandidate(id, title, artist, duration)
                }.getOrNull()
            }
            .toList()
        val lastErr = UdeckDebugLog.lastErrorLine(response.err, response.out)
        UdeckDebugLog.d(
            context,
            "ytdlp.search end id=$processId exit=${response.exitCode} candidates=${candidates.size} ms=$searchMs lastError=${lastErr ?: "none"}",
        )
        if (response.exitCode != 0 || (candidates.isEmpty() && response.err.isNotBlank())) {
            val detail = response.err.trim().lineSequence().lastOrNull()?.takeIf { it.isNotBlank() }
                ?: "exit ${response.exitCode}"
            throw IllegalStateException("yt-dlp falhou: $detail")
        }
        return candidates
    }

    fun previewAudioBase64(candidateId: String): String {
        init()
        val stagingDir = File(context.cacheDir, "ytdlp_preview").apply {
            mkdirs()
            listFiles()?.forEach { it.delete() }
        }
        val target = if (candidateId.startsWith("http")) candidateId else "https://www.youtube.com/watch?v=$candidateId"
        val request = YoutubeDLRequest(target).apply {
            addOption("-f", "bestaudio[protocol^=m3u8]/bestaudio/best")
            addOption("--hls-prefer-native")
            addOption("--no-playlist")
            addOption("--download-sections", "*0-30")
            addOption("-o", File(stagingDir, "preview.%(ext)s").absolutePath)
        }
        YoutubeDL.getInstance().execute(request, null, null)
        val file = stagingDir.listFiles()?.maxByOrNull { it.lastModified() }
            ?: error("Preview audio file not produced")
        val bytes = file.readBytes()
        file.delete()
        return Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    fun version(): String {
        init()
        return runCatching {
            YoutubeDL.getInstance().version(context)?.trim()?.takeIf { it.isNotEmpty() } ?: "desconhecida"
        }.getOrElse { err ->
            android.util.Log.w("UdeckYtdlp", "Failed to read yt-dlp version: ${err.message}")
            "desconhecida"
        }
    }

    private fun mapYtdlpStage(line: String?): String {
        val trimmed = line.orEmpty().lowercase()
        return when {
            trimmed.contains("[embedthumbnail]") || trimmed.contains("embedding") -> "embedding_cover"
            trimmed.contains("[extractaudio]") || trimmed.contains("[ffmpeg]") -> "converting"
            else -> "downloading"
        }
    }

    fun downloadToSaf(
        queryOrUrl: String,
        candidateId: String,
        outputTreeUri: String,
        format: String = "m4a",
        title: String? = null,
        jobId: String? = null,
        onProgress: ((String, Float, String) -> Unit)? = null,
    ): YtdlpDownloadResult {
        init()
        val effectiveJobId = jobId?.takeIf { it.isNotBlank() && it != "null" } ?: UUID.randomUUID().toString()
        val processId = "udeck_$effectiveJobId"
        val fgIntent = Intent(context, DownloadService::class.java).apply {
            action = DownloadService.ACTION_START
            putExtra(DownloadService.EXTRA_TITLE, title ?: queryOrUrl)
            putExtra(DownloadService.EXTRA_PERCENT, -1)
        }
        ContextCompat.startForegroundService(context, fgIntent)

        try {
            val dlStartMs = SystemClock.elapsedRealtime()
            val stagingDir = File(context.cacheDir, "ytdlp_staging_$effectiveJobId").apply {
                mkdirs()
            }
            val source = when {
                candidateId.startsWith("http") -> candidateId
                candidateId.isNotBlank() && !candidateId.contains(' ') -> "https://www.youtube.com/watch?v=$candidateId"
                else -> "ytsearch1:$queryOrUrl"
            }
            val extractorClient = "default"
            val outputTemplate = File(stagingDir, "%(title)s.%(ext)s").absolutePath
            val cliArgs = listOf(
                "-f", "bestaudio[protocol^=m3u8]/bestaudio/best",
                "--hls-prefer-native",
                "-x",
                "--audio-format", format,
                "--embed-thumbnail",
                "--add-metadata",
                "--no-playlist",
                "-o", outputTemplate,
            )
            val ytdlpVer = runCatching { YoutubeDL.getInstance().version(context.applicationContext) }.getOrNull() ?: "unknown"
            UdeckDebugLog.d(
                context,
                "ytdlp.download.start jobId=$effectiveJobId format=$format ytdlpVersion=$ytdlpVer ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} extractorClient=$extractorClient args=${UdeckDebugLog.sanitizeArgs(cliArgs)}",
            )

            val request = YoutubeDLRequest(source).apply {
                addOption("-f", "bestaudio[protocol^=m3u8]/bestaudio/best")
                addOption("--hls-prefer-native")
                addOption("-x")
                addOption("--audio-format", format)
                addOption("--embed-thumbnail")
                addOption("--add-metadata")
                addOption("--no-playlist")
                addOption("-o", outputTemplate)
            }
            var lastNotifiedPct = -1
            var currentStage = "extraction"
            var stageStartMs = SystemClock.elapsedRealtime()
            val execStartMs = stageStartMs
            val response = try {
                YoutubeDL.getInstance().execute(request, processId) { progress, _, line ->
                    val pctInt = progress.toInt().coerceIn(0, 100)
                    if (progress >= 0f && (lastNotifiedPct < 0 || pctInt - lastNotifiedPct >= 5 || pctInt == 100)) {
                        lastNotifiedPct = pctInt
                        runCatching {
                            context.startService(
                                Intent(context, DownloadService::class.java).apply {
                                    action = DownloadService.ACTION_START
                                    putExtra(DownloadService.EXTRA_TITLE, title ?: queryOrUrl)
                                    putExtra(DownloadService.EXTRA_PERCENT, pctInt)
                                },
                            )
                        }
                    }
                    val nextStage = mapYtdlpStage(line)
                    if (nextStage != currentStage) {
                        val nowMs = SystemClock.elapsedRealtime()
                        UdeckDebugLog.d(
                            context,
                            "ytdlp.download.stage jobId=$effectiveJobId prevStage=$currentStage prevStageMs=${nowMs - stageStartMs} nextStage=$nextStage",
                        )
                        currentStage = nextStage
                        stageStartMs = nowMs
                    }
                    onProgress?.invoke(effectiveJobId, progress, nextStage)
                }
            } catch (err: Throwable) {
                val execMs = SystemClock.elapsedRealtime() - execStartMs
                val lastErr = UdeckDebugLog.lastErrorLine(err.message, null)
                UdeckDebugLog.e(
                    context,
                    "ytdlp.download.exec jobId=$effectiveJobId exitCode=-1 lastStage=$currentStage lastStageMs=${SystemClock.elapsedRealtime() - stageStartMs} execMs=$execMs lastError=${lastErr ?: "none"}",
                    err,
                )
                throw IllegalStateException(lastErr ?: err.message ?: "yt-dlp falhou", err)
            }
            val execMs = SystemClock.elapsedRealtime() - execStartMs
            val lastError = UdeckDebugLog.lastErrorLine(response.err, response.out)
            UdeckDebugLog.d(
                context,
                "ytdlp.download.exec jobId=$effectiveJobId exitCode=${response.exitCode} lastStage=$currentStage lastStageMs=${SystemClock.elapsedRealtime() - stageStartMs} execMs=$execMs lastError=${lastError ?: "none"}",
            )
            if (response.exitCode != 0) {
                val errDetail = response.err.trim().ifBlank { response.out.trim() }
                throw IllegalStateException("yt-dlp exit ${response.exitCode}: $errDetail")
            }

            val audioExts = setOf("m4a", "mp3", "opus", "ogg", "flac", "wav", "aac", "webm")
            val downloaded = stagingDir.listFiles()
                ?.filter { it.isFile && it.extension.lowercase() in audioExts }
                ?.maxByOrNull { it.lastModified() }
                ?: error("No downloaded audio produced in staging directory")

            val safStartMs = SystemClock.elapsedRealtime()
            val tree = DocumentFile.fromTreeUri(context, Uri.parse(outputTreeUri))
                ?: error("Invalid SAF output tree URI")
            val mime = when (format.lowercase()) {
                "opus" -> "audio/ogg"
                "mp3" -> "audio/mpeg"
                else -> "audio/mp4"
            }
            val target = tree.createFile(mime, downloaded.name)
                ?: error("Unable to create SAF output file")

            downloaded.inputStream().use { input ->
                context.contentResolver.openOutputStream(target.uri)?.use { output ->
                    input.copyTo(output)
                }
            }
            val safMs = SystemClock.elapsedRealtime() - safStartMs
            UdeckDebugLog.d(
                context,
                "ytdlp.download.saf_write jobId=$effectiveJobId stagingFile=${downloaded.name} stagingBytes=${downloaded.length()} targetUri=${target.uri} ms=$safMs totalMs=${SystemClock.elapsedRealtime() - dlStartMs} result=ok",
            )
            stagingDir.deleteRecursively()
            return YtdlpDownloadResult(
                jobId = effectiveJobId,
                stage = "completed",
                percent = 100f,
                outputPath = target.uri.toString(),
            )
        } finally {
            context.startService(
                Intent(context, DownloadService::class.java).apply {
                    action = DownloadService.ACTION_STOP
                },
            )
        }
    }

    fun cancel(processId: String): Boolean = YoutubeDL.getInstance().destroyProcessById(processId)
}

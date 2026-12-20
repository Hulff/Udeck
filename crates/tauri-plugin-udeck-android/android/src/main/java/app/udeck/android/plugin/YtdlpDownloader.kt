package app.udeck.android.plugin

import android.content.Context
import android.content.Intent
import android.net.Uri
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
        val status = YoutubeDL.getInstance().updateYoutubeDL(context.applicationContext)
        return status?.name ?: "DONE"
    }

    fun search(query: String, limit: Int): List<YtdlpCandidate> {
        initYoutubeDL()
        val capped = limit.coerceIn(1, 10)
        val request = YoutubeDLRequest("ytsearch$capped:$query").apply {
            addOption("--flat-playlist")
            addOption("--dump-json")
            addOption("--no-warnings")
        }
        val response = YoutubeDL.getInstance().execute(request, null, null)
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
            addOption("-f", "bestaudio/best")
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

    fun downloadToSaf(
        queryOrUrl: String,
        candidateId: String,
        outputTreeUri: String,
        format: String = "m4a",
        title: String? = null,
        onProgress: ((String, Float, String) -> Unit)? = null,
    ): YtdlpDownloadResult {
        init()
        val jobId = UUID.randomUUID().toString()
        val processId = "udeck_$jobId"
        val fgIntent = Intent(context, DownloadService::class.java).apply {
            action = DownloadService.ACTION_START
            putExtra(DownloadService.EXTRA_TITLE, title ?: queryOrUrl)
            putExtra(DownloadService.EXTRA_PERCENT, -1)
        }
        ContextCompat.startForegroundService(context, fgIntent)

        try {
            val stagingDir = File(context.cacheDir, "ytdlp_staging_$jobId").apply {
                mkdirs()
            }
            val source = when {
                candidateId.startsWith("http") -> candidateId
                candidateId.isNotBlank() && !candidateId.contains(' ') -> "https://www.youtube.com/watch?v=$candidateId"
                else -> "ytsearch1:$queryOrUrl"
            }
            val request = YoutubeDLRequest(source).apply {
                addOption("-x")
                addOption("--audio-format", format)
                addOption("--embed-thumbnail")
                addOption("--add-metadata")
                addOption("--no-playlist")
                addOption("-o", File(stagingDir, "%(title)s.%(ext)s").absolutePath)
            }
            YoutubeDL.getInstance().execute(request, processId) { progress, _, line ->
                onProgress?.invoke(jobId, progress, line ?: "")
            }

            val downloaded = stagingDir.listFiles()?.maxByOrNull { it.lastModified() }
                ?: error("No downloaded audio produced in staging directory")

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
            stagingDir.deleteRecursively()
            return YtdlpDownloadResult(
                jobId = jobId,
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

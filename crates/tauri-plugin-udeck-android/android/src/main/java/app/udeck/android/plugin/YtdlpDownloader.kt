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
import java.net.URI
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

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

data class YtdlpCookiesStatus(
    val configured: Boolean,
    val entryCount: Int,
    val updatedAtMs: Long?,
)

class YtdlpDownloader(private val context: Context) {
    companion object {
        private const val MAX_COOKIES_BYTES = 512 * 1024
        private const val MAX_RAW_COOKIES_READ_BYTES = 16 * 1024 * 1024
        private const val SEARCH_TIMEOUT_MS = 20_000L
        private const val YTDLP_FALLBACK_TAG = "2026.12.12"
        private const val YTDLP_FALLBACK_URL =
            "https://github.com/yt-dlp/yt-dlp/releases/download/$YTDLP_FALLBACK_TAG/yt-dlp"
        // Official SHA-256 from https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/SHA2-256SUMS
        private const val YTDLP_FALLBACK_SHA256 =
            "64dc23fcd1838b1c085d20b4e60c63add7d8847f93348f58f28dc91ddf9a07cf"
        private val YOUTUBE_COOKIE_DOMAINS = listOf(
            "youtube.com",
            "youtu.be",
            "google.com",
        )
        private val ALLOWED_SOURCE_DOMAINS = listOf(
            "youtube.com",
            "youtu.be",
        )
        private val YOUTUBE_ID_REGEX = Regex("^[A-Za-z0-9_-]{6,32}$")
        private val activeDownloads = AtomicInteger(0)
        private val initLock = Any()

        private fun isYoutubeOrGoogleDomainName(domain: String): Boolean {
            val normalized = domain.trim().trimStart('.').lowercase()
            return YOUTUBE_COOKIE_DOMAINS.any { base ->
                normalized == base || normalized.endsWith(".$base")
            }
        }

        internal fun filterYoutubeCookies(content: String): String {
            if (content.isBlank()) {
                throw IllegalArgumentException("O arquivo de cookies está vazio.")
            }
            var totalValidEntries = 0
            val keptLines = mutableListOf<String>()
            for (rawLine in content.lineSequence()) {
                val trimmed = rawLine.trim()
                if (trimmed.isEmpty()) continue
                val effective = when {
                    trimmed.startsWith("#HttpOnly_") -> trimmed.removePrefix("#HttpOnly_")
                    trimmed.startsWith("#") -> continue
                    else -> trimmed
                }
                val cols = effective.split('\t')
                if (cols.size != 7 || cols[0].isBlank() || cols[5].isBlank()) continue
                totalValidEntries++
                if (isYoutubeOrGoogleDomainName(cols[0])) {
                    keptLines.add(trimmed)
                }
            }
            if (totalValidEntries == 0) {
                throw IllegalArgumentException(
                    "Formato inválido: selecione ou cole um arquivo cookies.txt no formato Netscape (7 colunas separadas por Tab).",
                )
            }
            if (keptLines.isEmpty()) {
                throw IllegalArgumentException(
                    "Nenhum cookie do YouTube encontrado no arquivo. Exporte os cookies enquanto estiver conectado em youtube.com.",
                )
            }
            val filtered = buildString {
                append("# Netscape HTTP Cookie File\n")
                for (line in keptLines) {
                    append(line).append('\n')
                }
            }
            if (filtered.toByteArray(Charsets.UTF_8).size > MAX_COOKIES_BYTES) {
                throw IllegalArgumentException(
                    "O arquivo de cookies excede o limite de 512 KB. Exporte apenas os cookies do YouTube.",
                )
            }
            return filtered
        }

        internal fun copyCookiesForJob(masterFile: File, stagingDir: File): File? {
            if (!masterFile.isFile || masterFile.length() <= 0L) return null
            if (!stagingDir.exists()) {
                stagingDir.mkdirs()
            }
            val dest = File(stagingDir, "cookies.txt")
            masterFile.copyTo(dest, overwrite = true)
            return dest.takeIf { it.isFile && it.length() > 0L }
        }

        internal fun validateYoutubeUrl(rawUrl: String): String {
            val trimmed = rawUrl.trim()
            val uri = try {
                URI(trimmed)
            } catch (err: Exception) {
                throw IllegalArgumentException("URL de origem inválida.", err)
            }
            val scheme = uri.scheme?.lowercase()
            if (scheme != "https") {
                throw IllegalArgumentException("Apenas URLs HTTPS do YouTube são permitidas.")
            }
            if (!uri.rawUserInfo.isNullOrEmpty()) {
                throw IllegalArgumentException("URLs com credenciais não são permitidas.")
            }
            val host = uri.host?.lowercase()?.trimEnd('.')
                ?: throw IllegalArgumentException("Host inválido na URL de origem.")
            val allowedHost = ALLOWED_SOURCE_DOMAINS.any { base ->
                host == base || host.endsWith(".$base")
            }
            if (!allowedHost) {
                throw IllegalArgumentException("Domínio não permitido para download: $host")
            }
            if (uri.port != -1 && uri.port != 443) {
                throw IllegalArgumentException("Porta não permitida na URL de origem.")
            }
            return trimmed
        }

        internal fun resolveValidatedSource(candidateId: String, queryOrUrl: String? = null): String {
            val cid = candidateId.trim()
            if (cid.isNotEmpty()) {
                if (cid.contains("://")) {
                    return validateYoutubeUrl(cid)
                }
                if (YOUTUBE_ID_REGEX.matches(cid)) {
                    return "https://www.youtube.com/watch?v=$cid"
                }
                throw IllegalArgumentException("Identificador de candidato YouTube inválido.")
            }
            val query = queryOrUrl?.trim().orEmpty()
            if (query.isEmpty()) {
                throw IllegalArgumentException("Consulta ou URL de download vazia.")
            }
            if (query.contains("://") || query.startsWith("http:", ignoreCase = true) ||
                query.startsWith("file:", ignoreCase = true) ||
                query.startsWith("javascript:", ignoreCase = true) ||
                query.startsWith("ftp:", ignoreCase = true)
            ) {
                return validateYoutubeUrl(query)
            }
            return "ytsearch1:$query"
        }
    }
    @Volatile
    private var ytdlpInitialized = false
    @Volatile
    private var initialized = false

    fun initYoutubeDL() {
        if (ytdlpInitialized) return
        synchronized(initLock) {
            if (ytdlpInitialized) return
            YoutubeDL.getInstance().init(context.applicationContext)
            ytdlpInitialized = true
        }
    }

    fun init() {
        if (initialized) return
        synchronized(initLock) {
            if (initialized) return
            initYoutubeDL()
            FFmpeg.getInstance().init(context.applicationContext)
            initialized = true
        }
    }

    private fun cookiesFile(): File = File(context.noBackupFilesDir, "yt-dlp/cookies.txt")

    private fun stageCookiesForJob(stagingDir: File): File? = copyCookiesForJob(cookiesFile(), stagingDir)

    private fun isYoutubeOrGoogleDomain(domain: String): Boolean {
        val normalized = domain.trim().trimStart('.').lowercase()
        return YOUTUBE_COOKIE_DOMAINS.any { base ->
            normalized == base || normalized.endsWith(".$base")
        }
    }

    fun validateNetscapeCookies(content: String): Int {
        if (content.isBlank()) {
            throw IllegalArgumentException("O arquivo de cookies está vazio.")
        }
        val bytes = content.toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_COOKIES_BYTES) {
            throw IllegalArgumentException(
                "O arquivo de cookies excede o limite de 512 KB. Exporte apenas os cookies do YouTube.",
            )
        }
        var entryCount = 0
        var hasYoutubeDomain = false
        for (rawLine in content.lineSequence()) {
            val trimmed = rawLine.trim()
            if (trimmed.isEmpty()) continue
            val effective = when {
                trimmed.startsWith("#HttpOnly_") -> trimmed.removePrefix("#HttpOnly_")
                trimmed.startsWith("#") -> continue
                else -> trimmed
            }
            val cols = effective.split('\t')
            if (cols.size != 7 || cols[0].isBlank() || cols[5].isBlank()) continue
            entryCount++
            if (isYoutubeOrGoogleDomain(cols[0])) {
                hasYoutubeDomain = true
            }
        }
        if (entryCount == 0) {
            throw IllegalArgumentException(
                "Formato inválido: selecione ou cole um arquivo cookies.txt no formato Netscape (7 colunas separadas por Tab).",
            )
        }
        if (!hasYoutubeDomain) {
            throw IllegalArgumentException(
                "Nenhum cookie do YouTube encontrado no arquivo. Exporte os cookies enquanto estiver conectado em youtube.com.",
            )
        }
        return entryCount
    }

    fun getCookiesStatus(): YtdlpCookiesStatus {
        val file = cookiesFile()
        if (!file.isFile || file.length() <= 0L) {
            return YtdlpCookiesStatus(configured = false, entryCount = 0, updatedAtMs = null)
        }
        val count = runCatching {
            validateNetscapeCookies(file.readText(Charsets.UTF_8))
        }.getOrDefault(0)
        return YtdlpCookiesStatus(
            configured = count > 0,
            entryCount = count,
            updatedAtMs = file.lastModified().takeIf { it > 0L },
        )
    }

    fun saveCookiesContent(content: String): YtdlpCookiesStatus {
        val filtered = filterYoutubeCookies(content)
        val file = cookiesFile()
        file.parentFile?.mkdirs()
        val tmpFile = File(file.parentFile, "${file.name}.tmp")
        tmpFile.writeText(filtered, Charsets.UTF_8)
        if (file.exists()) file.delete()
        if (!tmpFile.renameTo(file)) {
            tmpFile.copyTo(file, overwrite = true)
            tmpFile.delete()
        }
        return getCookiesStatus()
    }

    fun clearCookies(): YtdlpCookiesStatus {
        val file = cookiesFile()
        if (file.exists()) {
            file.delete()
        }
        runCatching {
            val cookieManager = android.webkit.CookieManager.getInstance()
            cookieManager.removeAllCookies(null)
            cookieManager.flush()
        }.onFailure { err ->
            android.util.Log.w("UdeckYtdlp", "Failed to clear WebView CookieManager: ${err.message}")
        }
        return YtdlpCookiesStatus(configured = false, entryCount = 0, updatedAtMs = null)
    }

    fun importCookiesFromUri(uri: Uri): YtdlpCookiesStatus {
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw IllegalStateException("Não foi possível abrir o arquivo selecionado.")
        val bytes = stream.use { input ->
            val buffer = ByteArray(64 * 1024)
            val out = java.io.ByteArrayOutputStream()
            var total = 0
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                total += read
                if (total > MAX_RAW_COOKIES_READ_BYTES) {
                    throw IllegalArgumentException(
                        "O arquivo de cookies excede o limite de 16 MB. Exporte apenas os cookies do YouTube.",
                    )
                }
                out.write(buffer, 0, read)
            }
            out.toByteArray()
        }
        return saveCookiesContent(bytes.toString(Charsets.UTF_8))
    }

    fun saveCookiesFromWebViewPairs(
        ytCookieHeader: String?,
        googleCookieHeader: String?,
    ): YtdlpCookiesStatus {
        val expirySec = (System.currentTimeMillis() / 1000L) + (30L * 24L * 60L * 60L)
        val sb = StringBuilder("# Netscape HTTP Cookie File\n")
        val pairs = listOf(
            ".youtube.com" to ytCookieHeader,
            ".google.com" to googleCookieHeader,
        )
        for ((domain, header) in pairs) {
            if (header.isNullOrBlank()) continue
            for (part in header.split(';')) {
                val trimmed = part.trim()
                if (trimmed.isEmpty()) continue
                val eqIdx = trimmed.indexOf('=')
                if (eqIdx <= 0) continue
                val name = trimmed.substring(0, eqIdx).trim()
                val value = trimmed.substring(eqIdx + 1).trim()
                if (name.isEmpty()) continue
                sb.append("$domain\tTRUE\t/\tTRUE\t$expirySec\t$name\t$value\n")
            }
        }
        return saveCookiesContent(sb.toString())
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

    private fun sha256Hex(file: File): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun downloadYtDlpDirectFallback(primaryErr: Throwable?): String {
        val url = java.net.URL(YTDLP_FALLBACK_URL)
        val conn = (url.openConnection() as java.net.HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 15_000
            readTimeout = 20_000
            val appVersion = runCatching {
                context.packageManager.getPackageInfo(context.packageName, 0).versionName
            }.getOrNull()?.takeIf { it.isNotBlank() }
            setRequestProperty("User-Agent", if (appVersion != null) "Udeck/$appVersion" else "Udeck")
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
            val actualSha256 = sha256Hex(tmpFile)
            if (!actualSha256.equals(YTDLP_FALLBACK_SHA256, ignoreCase = true)) {
                tmpFile.delete()
                throw IllegalStateException(
                    "SHA-256 inválido para yt-dlp $YTDLP_FALLBACK_TAG: esperado $YTDLP_FALLBACK_SHA256, recebido $actualSha256",
                    primaryErr,
                )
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
        val timedOut = AtomicBoolean(false)
        val timeoutScheduler = Executors.newSingleThreadScheduledExecutor()
        val timeoutFuture = timeoutScheduler.schedule(
            {
                timedOut.set(true)
                runCatching { YoutubeDL.getInstance().destroyProcessById(processId) }
            },
            SEARCH_TIMEOUT_MS,
            TimeUnit.MILLISECONDS,
        )
        val response = try {
            YoutubeDL.getInstance().execute(request, processId, null)
        } catch (err: Throwable) {
            val ms = SystemClock.elapsedRealtime() - searchStartMs
            if (timedOut.get()) {
                val timeoutErr = IllegalStateException(
                    "yt-dlp search timed out after ${SEARCH_TIMEOUT_MS / 1000}s",
                    err,
                )
                UdeckDebugLog.e(context, "ytdlp.search timeout id=$processId ms=$ms", timeoutErr)
                throw timeoutErr
            }
            android.util.Log.e("UdeckYtdlp", "Search error id=$processId", err)
            UdeckDebugLog.e(context, "ytdlp.search exception id=$processId ms=$ms", err)
            throw err
        } finally {
            timeoutFuture.cancel(false)
            timeoutScheduler.shutdownNow()
        }
        if (timedOut.get()) {
            throw IllegalStateException("yt-dlp search timed out after ${SEARCH_TIMEOUT_MS / 1000}s")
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
        val stagingDir = File(context.cacheDir, "ytdlp_preview_${UUID.randomUUID()}").apply {
            mkdirs()
        }
        try {
            val target = resolveValidatedSource(candidateId)
            val cookies = stageCookiesForJob(stagingDir)
            val request = YoutubeDLRequest(target).apply {
                addOption("-f", "bestaudio[protocol^=m3u8]/bestaudio/best")
                addOption("--hls-prefer-native")
                addOption("--no-playlist")
                addOption("--download-sections", "*0-30")
                if (cookies != null) {
                    addOption("--cookies", cookies.absolutePath)
                }
                addOption("-o", File(stagingDir, "preview.%(ext)s").absolutePath)
            }
            YoutubeDL.getInstance().execute(request, null, null)
            val file = stagingDir.listFiles()
                ?.filter { it.isFile && it.name != "cookies.txt" }
                ?.maxByOrNull { it.lastModified() }
                ?: error("Preview audio file not produced")
            return Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
        } finally {
            runCatching { stagingDir.deleteRecursively() }
        }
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
        val source = resolveValidatedSource(candidateId, queryOrUrl)
        val stagingDir = File(context.cacheDir, "ytdlp_staging_$effectiveJobId").apply {
            mkdirs()
        }
        val fgIntent = Intent(context, DownloadService::class.java).apply {
            action = DownloadService.ACTION_START
            putExtra(DownloadService.EXTRA_TITLE, title ?: queryOrUrl)
            putExtra(DownloadService.EXTRA_PERCENT, -1)
        }
        activeDownloads.incrementAndGet()
        runCatching {
            ContextCompat.startForegroundService(context, fgIntent)
        }.onFailure { err ->
            android.util.Log.w("UdeckYtdlp", "Failed to start DownloadService: ${err.message}")
        }

        try {
            val dlStartMs = SystemClock.elapsedRealtime()
            val extractorClient = "default"
            val cookies = stageCookiesForJob(stagingDir)
            val outputTemplate = File(stagingDir, "%(title)s.%(ext)s").absolutePath
            val cliArgs = buildList {
                addAll(
                    listOf(
                        "-f", "bestaudio[protocol^=m3u8]/bestaudio/best",
                        "--hls-prefer-native",
                        "-x",
                        "--audio-format", format,
                        "--embed-thumbnail",
                        "--add-metadata",
                        "--no-playlist",
                    ),
                )
                if (cookies != null) {
                    add("--cookies")
                    add(cookies.absolutePath)
                }
                add("-o")
                add(outputTemplate)
            }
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
                if (cookies != null) {
                    addOption("--cookies", cookies.absolutePath)
                }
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
            return YtdlpDownloadResult(
                jobId = effectiveJobId,
                stage = "completed",
                percent = 100f,
                outputPath = target.uri.toString(),
            )
        } finally {
            runCatching { stagingDir.deleteRecursively() }
            if (activeDownloads.decrementAndGet() <= 0) {
                activeDownloads.set(0)
                runCatching {
                    context.startService(
                        Intent(context, DownloadService::class.java).apply {
                            action = DownloadService.ACTION_STOP
                        },
                    )
                }.onFailure { err ->
                    android.util.Log.w("UdeckYtdlp", "Failed to stop DownloadService: ${err.message}")
                }
            }
        }
    }

    fun cancel(jobId: String): Boolean {
        val normalized = jobId.trim()
        if (normalized.isEmpty()) return false
        val processId = if (normalized.startsWith("udeck_")) normalized else "udeck_$normalized"
        val killed = runCatching {
            YoutubeDL.getInstance().destroyProcessById(processId)
        }.getOrDefault(false)
        if (killed || processId == normalized) {
            return killed
        }
        return runCatching {
            YoutubeDL.getInstance().destroyProcessById(normalized)
        }.getOrDefault(false)
    }
}

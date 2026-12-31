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
    val hasAuthCookies: Boolean? = null,
    val sessionCheckStatus: String? = null,
    val sessionCheckMessage: String? = null,
)

internal fun selectAudioFormatSpec(format: String): String =
    if (format.equals("m4a", ignoreCase = true)) {
        "ba[ext=m4a][protocol^=m3u8]/ba[ext=m4a]/ba"
    } else {
        "bestaudio[protocol^=m3u8]/bestaudio/best"
    }

class YtdlpDownloader(private val context: Context) {
    companion object {
        private const val MAX_COOKIES_BYTES = 512 * 1024
        private const val MAX_RAW_COOKIES_READ_BYTES = 16 * 1024 * 1024
        private const val SEARCH_TIMEOUT_MS = 20_000L
        private const val COOKIE_TEST_TIMEOUT_MS = 60_000L
        private const val PREVIEW_TIMEOUT_MS = 60_000L
        internal const val COOKIE_TEST_VIDEO_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"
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

        internal fun parseNetscapeExpiry(raw: String): Long? {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return null
            trimmed.toLongOrNull()?.let { return if (it >= 0L) it else null }
            val d = trimmed.toDoubleOrNull() ?: return null
            return if (d.isFinite() && d >= 0.0) d.toLong() else null
        }

        internal fun prepareYoutubeCookies(
            content: String,
            nowEpochSec: Long = System.currentTimeMillis() / 1000L,
        ): String {
            if (content.isBlank()) {
                throw IllegalArgumentException("O arquivo de cookies está vazio.")
            }
            if (content.toByteArray(Charsets.UTF_8).size > MAX_RAW_COOKIES_READ_BYTES) {
                throw IllegalArgumentException(
                    "Arquivo grande demais: o arquivo excede o limite de 16 MB. Exporte apenas os cookies do YouTube.",
                )
            }
            var totalValidEntries = 0
            val keptLines = mutableListOf<String>()
            var seenLoginInfo = false
            var validLoginInfo = false
            var seenSapisid = false
            var validSapisid = false
            var anyNonExpiredYt = false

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
                val expiry = parseNetscapeExpiry(cols[4]) ?: continue
                totalValidEntries++
                if (isYoutubeOrGoogleDomainName(cols[0])) {
                    keptLines.add(trimmed)
                    val expired = expiry > 0L && expiry <= nowEpochSec
                    if (!expired) anyNonExpiredYt = true
                    val name = cols[5].trim()
                    val value = cols[6].trim()
                    if (value.isNotEmpty()) {
                        if (name == "LOGIN_INFO") {
                            seenLoginInfo = true
                            if (!expired) validLoginInfo = true
                        } else if (name == "SAPISID" || name == "__Secure-3PAPISID") {
                            seenSapisid = true
                            if (!expired) validSapisid = true
                        }
                    }
                }
            }
            if (totalValidEntries == 0) {
                throw IllegalArgumentException(
                    "Formato inválido: o conteúdo não está no formato Netscape (cookies.txt com 7 colunas separadas por Tab).",
                )
            }
            if (keptLines.isEmpty()) {
                throw IllegalArgumentException(
                    "Sem cookies do YouTube: nenhum cookie de youtube.com ou google.com foi encontrado.",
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
                    "Arquivo grande demais: os cookies do YouTube excedem o limite de 512 KB. Exporte apenas os cookies do YouTube.",
                )
            }
            if (validLoginInfo && validSapisid) {
                return filtered
            }
            if ((seenLoginInfo && seenSapisid) || !anyNonExpiredYt) {
                throw IllegalArgumentException(
                    "Cookies expirados: a sessão de login do YouTube já expirou. Faça login novamente e importe cookies atualizados.",
                )
            }
            throw IllegalArgumentException(
                "Sem login do YouTube: os cookies não contêm LOGIN_INFO e SAPISID (ou __Secure-3PAPISID) válidos. Faça login no YouTube antes de importar.",
            )
        }

        internal fun filterYoutubeCookies(content: String): String = prepareYoutubeCookies(content)

        internal fun hasYoutubeAuthCookies(
            content: String,
            nowEpochSec: Long = System.currentTimeMillis() / 1000L,
        ): Boolean {
            var hasLoginInfo = false
            var hasSapisid = false
            for (rawLine in content.lineSequence()) {
                val trimmed = rawLine.trim()
                if (trimmed.isEmpty()) continue
                val effective = when {
                    trimmed.startsWith("#HttpOnly_") -> trimmed.removePrefix("#HttpOnly_")
                    trimmed.startsWith("#") -> continue
                    else -> trimmed
                }
                val cols = effective.split('\t')
                if (cols.size != 7 || !isYoutubeOrGoogleDomainName(cols[0])) continue
                val expiry = parseNetscapeExpiry(cols[4]) ?: continue
                if (expiry > 0L && expiry <= nowEpochSec) continue
                val name = cols[5].trim()
                val value = cols[6].trim()
                if (value.isEmpty()) continue
                if (name == "LOGIN_INFO") {
                    hasLoginInfo = true
                } else if (name == "SAPISID" || name == "__Secure-3PAPISID") {
                    hasSapisid = true
                }
            }
            return hasLoginInfo && hasSapisid
        }

        internal fun classifySessionTestResult(
            exitCode: Int,
            timedOut: Boolean,
            output: String,
        ): Pair<String, String?> {
            if (timedOut) {
                return "untestable" to "Tempo limite de 60s excedido ao testar a sessão com o YouTube."
            }
            if (exitCode == 0) {
                return "working" to null
            }
            val lower = output.lowercase()
            val authPatterns = listOf(
                "please sign in",
                "sign in to confirm",
                "precondition check failed",
                "not a bot",
                "cookies are no longer valid",
                "login_required",
                "age-restricted",
                "confirm your age",
                "http error 401",
                "http error 403",
            )
            val networkPatterns = listOf(
                "urlopen error",
                "name or service not known",
                "temporary failure in name resolution",
                "network is unreachable",
                "failed to resolve",
                "connection timed out",
                "connection reset",
                "no route to host",
                "socket.gaierror",
                "eof occurred in violation of protocol",
            )
            val summary = output.lineSequence()
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .lastOrNull()
                ?.take(240)
            return when {
                authPatterns.any { lower.contains(it) } ->
                    "rejected" to (summary ?: "O YouTube recusou os cookies enviados.")
                networkPatterns.any { lower.contains(it) } ->
                    "untestable" to (summary ?: "Não foi possível conectar ao YouTube para testar.")
                else ->
                    "ytdlp_error" to (summary ?: "Falha interna do yt-dlp ao testar a sessão.")
            }
        }

        internal fun readVersionFromYtdlpZip(binaryFile: File): String? {
            if (!binaryFile.isFile || binaryFile.length() <= 0L) return null
            return runCatching {
                java.util.zip.ZipFile(binaryFile).use { zip ->
                    val entry = zip.getEntry("yt_dlp/version.py") ?: return@use null
                    val text = zip.getInputStream(entry).bufferedReader(Charsets.UTF_8).use { it.readText() }
                    val match = Regex("""__version__\s*=\s*['"]([^'"]+)['"]""").find(text)
                    match?.groupValues?.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }
                }
            }.getOrNull()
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
    @Volatile
    private var cachedVersion: String? = null

    private fun applyRuntimeOptions(
        request: YoutubeDLRequest,
        cliArgs: MutableList<String>? = null,
    ) {
        request.addOption("--remote-components", "ejs:github")
        cliArgs?.add("--remote-components")
        cliArgs?.add("ejs:github")
        if (UdeckDebugLog.isDebug(context)) {
            request.addOption("-v")
            cliArgs?.add("-v")
        }
    }

    private fun logVerboseDiagnostics(op: String, output: String) {
        if (!UdeckDebugLog.isDebug(context) || output.isBlank()) return
        for (line in output.lineSequence()) {
            val trimmed = line.trim()
            if (trimmed.isEmpty()) continue
            val lower = trimmed.lowercase()
            if (lower.startsWith("[debug] command-line config:")) continue
            if (lower.contains("js runtimes") ||
                lower.contains("challenge") ||
                lower.contains("ejs") ||
                lower.contains("yt-dlp version")
            ) {
                UdeckDebugLog.d(context, "$op diag: ${trimmed.take(240)}")
            }
        }
    }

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
        val text = runCatching { file.readText(Charsets.UTF_8) }.getOrNull()
        val count = text?.let { runCatching { validateNetscapeCookies(it) }.getOrNull() } ?: 0
        val hasAuth = if (count > 0 && text != null) hasYoutubeAuthCookies(text) else null
        return YtdlpCookiesStatus(
            configured = count > 0,
            entryCount = count,
            updatedAtMs = file.lastModified().takeIf { it > 0L },
            hasAuthCookies = hasAuth,
        )
    }

    fun importAndSaveCookies(
        rawContent: String,
        nowEpochSec: Long = System.currentTimeMillis() / 1000L,
    ): YtdlpCookiesStatus {
        val filtered = prepareYoutubeCookies(rawContent, nowEpochSec)
        val file = cookiesFile()
        file.parentFile?.mkdirs()
        val tmpFile = File(file.parentFile, "${file.name}.tmp")
        if (tmpFile.exists()) tmpFile.delete()
        tmpFile.writeText(filtered, Charsets.UTF_8)
        tmpFile.setReadable(false, false)
        tmpFile.setReadable(true, true)
        tmpFile.setWritable(false, false)
        tmpFile.setWritable(true, true)
        val moved = runCatching {
            java.nio.file.Files.move(
                tmpFile.toPath(),
                file.toPath(),
                java.nio.file.StandardCopyOption.REPLACE_EXISTING,
            )
            true
        }.getOrDefault(false)
        if (!moved) {
            tmpFile.copyTo(file, overwrite = true)
            tmpFile.delete()
        }
        return getCookiesStatus()
    }

    fun saveCookiesContent(content: String): YtdlpCookiesStatus = importAndSaveCookies(content)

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
                        "Arquivo grande demais: o arquivo excede o limite de 16 MB. Exporte apenas os cookies do YouTube.",
                    )
                }
                out.write(buffer, 0, read)
            }
            out.toByteArray()
        }
        return importAndSaveCookies(bytes.toString(Charsets.UTF_8))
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
        var serializedAny = false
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
                serializedAny = true
            }
        }
        if (!serializedAny) {
            throw IllegalArgumentException(
                "Sem login do YouTube: conclua o login no YouTube antes de extrair os cookies.",
            )
        }
        return importAndSaveCookies(sb.toString())
    }

    fun testCookiesSession(timeoutMs: Long = COOKIE_TEST_TIMEOUT_MS): YtdlpCookiesStatus {
        val status = getCookiesStatus()
        if (!status.configured) {
            return status.copy(
                sessionCheckStatus = "untestable",
                sessionCheckMessage = "Nenhum cookie configurado para testar.",
            )
        }
        initYoutubeDL()
        val stagingDir = File(context.cacheDir, "ytdlp_cookie_test_${UUID.randomUUID()}").apply {
            mkdirs()
        }
        val processId = "udeck_cookie_test_${UUID.randomUUID()}"
        val timedOut = AtomicBoolean(false)
        val timeoutScheduler = Executors.newSingleThreadScheduledExecutor()
        try {
            val staged = stageCookiesForJob(stagingDir)
                ?: return status.copy(
                    sessionCheckStatus = "untestable",
                    sessionCheckMessage = "Não foi possível preparar a cópia de cookies para teste.",
                )
            val request = YoutubeDLRequest(COOKIE_TEST_VIDEO_URL).apply {
                addOption("--skip-download")
                addOption("--no-playlist")
                addOption("--cookies", staged.absolutePath)
                applyRuntimeOptions(this)
            }
            val timeoutFuture = timeoutScheduler.schedule({
                timedOut.set(true)
                runCatching { YoutubeDL.getInstance().destroyProcessById(processId) }
            }, timeoutMs, TimeUnit.MILLISECONDS)

            return try {
                val response = YoutubeDL.getInstance().execute(request, processId, null)
                val combined = listOfNotNull(response.out, response.err).joinToString("\n")
                logVerboseDiagnostics("ytdlp.cookie_test", combined)
                val (checkStatus, checkMsg) = classifySessionTestResult(
                    exitCode = response.exitCode,
                    timedOut = timedOut.get(),
                    output = combined,
                )
                UdeckDebugLog.d(
                    context,
                    "ytdlp.cookie_test end status=$checkStatus",
                )
                status.copy(sessionCheckStatus = checkStatus, sessionCheckMessage = checkMsg)
            } catch (err: Throwable) {
                logVerboseDiagnostics("ytdlp.cookie_test", err.message.orEmpty())
                val (checkStatus, checkMsg) = classifySessionTestResult(
                    exitCode = -1,
                    timedOut = timedOut.get(),
                    output = err.message.orEmpty(),
                )
                status.copy(sessionCheckStatus = checkStatus, sessionCheckMessage = checkMsg)
            } finally {
                timeoutFuture.cancel(false)
            }
        } finally {
            timeoutScheduler.shutdownNow()
            runCatching { stagingDir.deleteRecursively() }
        }
    }

    fun updateRuntime(): String {
        initYoutubeDL()
        val updateStartMs = SystemClock.elapsedRealtime()
        val verBefore = version()
        UdeckDebugLog.d(
            context,
            "ytdlp.update start ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} verBefore=$verBefore channel=STABLE",
        )
        val primaryErr = runCatching {
            val status = YoutubeDL.getInstance().updateYoutubeDL(
                context.applicationContext,
                YoutubeDL.UpdateChannel.STABLE,
            )
            cachedVersion = null
            val label = status?.name ?: "DONE"
            val verAfter = version()
            val ms = SystemClock.elapsedRealtime() - updateStartMs
            UdeckDebugLog.d(
                context,
                "ytdlp.update end ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} verBefore=$verBefore verAfter=$verAfter result=$label ms=$ms",
            )
            return if (verAfter != "desconhecida") "$label (yt-dlp $verAfter)" else label
        }.exceptionOrNull()

        UdeckDebugLog.w(
            context,
            "ytdlp.update primary_err=${primaryErr?.message ?: "unknown"} trying_direct_fallback=true",
        )
        val fallbackStatus = downloadYtDlpDirectFallback(primaryErr)
        cachedVersion = null
        val verAfter = version()
        val ms = SystemClock.elapsedRealtime() - updateStartMs
        UdeckDebugLog.d(
            context,
            "ytdlp.update end ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} verBefore=$verBefore verAfter=$verAfter result=$fallbackStatus ms=$ms",
        )
        return if (verAfter != "desconhecida") "$fallbackStatus (yt-dlp $verAfter)" else fallbackStatus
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

    fun previewAudioBase64(
        candidateId: String,
        timeoutMs: Long = PREVIEW_TIMEOUT_MS,
    ): String {
        init()
        val stagingDir = File(context.cacheDir, "ytdlp_preview_${UUID.randomUUID()}").apply {
            mkdirs()
        }
        val processId = "udeck_preview_${UUID.randomUUID()}"
        val timedOut = AtomicBoolean(false)
        val timeoutScheduler = Executors.newSingleThreadScheduledExecutor()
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
                applyRuntimeOptions(this)
                addOption("-o", File(stagingDir, "preview.%(ext)s").absolutePath)
            }
            val timeoutFuture = timeoutScheduler.schedule({
                timedOut.set(true)
                runCatching { YoutubeDL.getInstance().destroyProcessById(processId) }
            }, timeoutMs, TimeUnit.MILLISECONDS)
            try {
                val response = YoutubeDL.getInstance().execute(request, processId, null)
                logVerboseDiagnostics("ytdlp.preview", listOfNotNull(response.out, response.err).joinToString("\n"))
            } catch (err: Throwable) {
                if (timedOut.get()) {
                    throw IllegalStateException(
                        "Tempo limite de ${timeoutMs / 1000}s excedido na prévia de áudio.",
                        err,
                    )
                }
                logVerboseDiagnostics("ytdlp.preview", err.message.orEmpty())
                throw err
            } finally {
                timeoutFuture.cancel(false)
            }
            if (timedOut.get()) {
                throw IllegalStateException("Tempo limite de ${timeoutMs / 1000}s excedido na prévia de áudio.")
            }
            val file = stagingDir.listFiles()
                ?.filter { it.isFile && it.name != "cookies.txt" }
                ?.maxByOrNull { it.lastModified() }
                ?: error("Preview audio file not produced")
            return Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
        } finally {
            timeoutScheduler.shutdownNow()
            runCatching { stagingDir.deleteRecursively() }
        }
    }

    fun version(): String {
        cachedVersion?.let { return it }
        initYoutubeDL()
        val ytdlpBinary = File(context.noBackupFilesDir, "youtubedl-android/yt-dlp/yt-dlp")
        readVersionFromYtdlpZip(ytdlpBinary)?.let {
            cachedVersion = it
            return it
        }
        runCatching {
            YoutubeDL.getInstance().version(context)?.trim()?.takeIf { it.isNotEmpty() }
        }.getOrNull()?.let {
            cachedVersion = it
            return it
        }
        val probed = runCatching {
            val req = YoutubeDLRequest(emptyList()).apply { addOption("--version") }
            YoutubeDL.getInstance().execute(req, "udeck_version_${UUID.randomUUID()}", null)
                .out.trim().lineSequence().firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }
        }.getOrNull()
        if (probed != null) {
            cachedVersion = probed
            return probed
        }
        return "desconhecida"
    }

    private fun notifyDownloadService(
        title: String,
        snapshot: YtdlpProgressSnapshot,
    ) {
        val pctInt = snapshot.percent?.toInt()?.coerceIn(0, 100) ?: -1
        runCatching {
            context.startService(
                Intent(context, DownloadService::class.java).apply {
                    action = DownloadService.ACTION_START
                    putExtra(DownloadService.EXTRA_TITLE, title)
                    putExtra(DownloadService.EXTRA_PERCENT, pctInt)
                    putExtra(DownloadService.EXTRA_STAGE_TEXT, snapshot.stage.notificationLabel)
                },
            )
        }
    }

    fun downloadToSaf(
        queryOrUrl: String,
        candidateId: String,
        outputTreeUri: String,
        format: String = "m4a",
        title: String? = null,
        jobId: String? = null,
        onProgress: ((String, YtdlpProgressSnapshot) -> Unit)? = null,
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
            val formatSpec = selectAudioFormatSpec(format)
            val cliArgs = mutableListOf(
                "-f", formatSpec,
                "--hls-prefer-native",
                "-x",
                "--audio-format", format,
                "--embed-thumbnail",
                "--add-metadata",
                "--no-playlist",
            )
            if (cookies != null) {
                cliArgs.add("--cookies")
                cliArgs.add(cookies.absolutePath)
            }
            val request = YoutubeDLRequest(source).apply {
                addOption("-f", formatSpec)
                addOption("--hls-prefer-native")
                addOption("-x")
                addOption("--audio-format", format)
                addOption("--embed-thumbnail")
                addOption("--add-metadata")
                addOption("--no-playlist")
                if (cookies != null) {
                    addOption("--cookies", cookies.absolutePath)
                }
                applyRuntimeOptions(this, cliArgs)
                addOption("-o", outputTemplate)
            }
            cliArgs.add("-o")
            cliArgs.add(outputTemplate)

            val ytdlpVer = version()
            UdeckDebugLog.d(
                context,
                "ytdlp.download.start jobId=$effectiveJobId format=$format ytdlpVersion=$ytdlpVer ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION} extractorClient=$extractorClient args=${UdeckDebugLog.sanitizeArgs(cliArgs)}",
            )
            val tracker = YtdlpProgressTracker()
            val displayTitle = title ?: queryOrUrl
            var lastEmitted = tracker.currentSnapshot()
            var lastEmitMs = SystemClock.elapsedRealtime()
            var currentStage = lastEmitted.stage.wireStage
            var stageStartMs = lastEmitMs
            val execStartMs = lastEmitMs
            onProgress?.invoke(effectiveJobId, lastEmitted)
            val response = try {
                YoutubeDL.getInstance().execute(request, processId) { progress, etaInSeconds, line ->
                    if (line != null) {
                        logVerboseDiagnostics("ytdlp.download", line)
                    }
                    val snapshot = tracker.onLine(progress, etaInSeconds, line)
                    val nowMs = SystemClock.elapsedRealtime()
                    if (snapshot.stage.wireStage != currentStage) {
                        UdeckDebugLog.d(
                            context,
                            "ytdlp.download.stage jobId=$effectiveJobId prevStage=$currentStage prevStageMs=${nowMs - stageStartMs} nextStage=${snapshot.stage.wireStage}",
                        )
                        currentStage = snapshot.stage.wireStage
                        stageStartMs = nowMs
                    }
                    val stageChanged = snapshot.stage != lastEmitted.stage || snapshot.detail != lastEmitted.detail
                    val prevPct = lastEmitted.percent
                    val nextPct = snapshot.percent
                    val percentAdvanced = nextPct != null &&
                        (prevPct == null || (nextPct - prevPct) >= 1f || nextPct >= 100f)
                    val intervalElapsed = (nowMs - lastEmitMs) >= 300L
                    if (stageChanged || percentAdvanced || (intervalElapsed && snapshot != lastEmitted)) {
                        lastEmitted = snapshot
                        lastEmitMs = nowMs
                        notifyDownloadService(displayTitle, snapshot)
                        onProgress?.invoke(effectiveJobId, snapshot)
                    }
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

            val savingSnapshot = tracker.enterStage(YtdlpStage.SAVING)
            notifyDownloadService(displayTitle, savingSnapshot)
            onProgress?.invoke(effectiveJobId, savingSnapshot)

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

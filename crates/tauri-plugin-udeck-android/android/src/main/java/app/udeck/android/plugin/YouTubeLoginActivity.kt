package app.udeck.android.plugin

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.net.URI

class YouTubeLoginActivity : Activity() {
    companion object {
        const val EXTRA_YT_COOKIE = "yt_cookie"
        const val EXTRA_GOOGLE_COOKIE = "google_cookie"
        internal const val YOUTUBE_LOGIN_URL =
            "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Dm%26next%3Dhttps%253A%252F%252Fm.youtube.com%252F"
        private val YOUTUBE_COOKIE_URLS = listOf(
            "https://www.youtube.com",
            "https://m.youtube.com",
            "https://youtube.com",
            "https://accounts.youtube.com",
        )
        private val GOOGLE_COOKIE_URLS = listOf(
            "https://www.google.com",
            "https://accounts.google.com",
        )
        private val LOGIN_PATH_MARKERS = listOf(
            "/servicelogin",
            "/signin",
            "/checkcookie",
            "/accounts/setsid",
        )

        internal data class SessionState(
            val ready: Boolean,
            val hasLoginInfo: Boolean,
            val hasSapisid: Boolean,
            val reason: String,
        )

        internal fun stripUrlQueryAndFragment(rawUrl: String?): String {
            val trimmed = rawUrl?.trim().orEmpty()
            if (trimmed.isEmpty()) return "(empty)"
            return try {
                val uri = URI(trimmed)
                val scheme = uri.scheme
                val host = uri.host
                if (scheme.isNullOrBlank() || host.isNullOrBlank()) {
                    trimmed.substringBefore('?').substringBefore('#')
                } else {
                    val portPart = if (uri.port != -1) ":${uri.port}" else ""
                    val pathPart = uri.rawPath?.takeIf { it.isNotEmpty() } ?: "/"
                    "$scheme://$host$portPart$pathPart"
                }
            } catch (_: Exception) {
                trimmed.substringBefore('?').substringBefore('#')
            }
        }

        internal fun extractCookieNames(cookieHeader: String?): List<String> {
            if (cookieHeader.isNullOrBlank()) return emptyList()
            return cookieHeader.split(';')
                .mapNotNull { part ->
                    val trimmed = part.trim()
                    val eqIdx = trimmed.indexOf('=')
                    if (eqIdx <= 0) return@mapNotNull null
                    val key = trimmed.substring(0, eqIdx).trim()
                    val value = trimmed.substring(eqIdx + 1).trim()
                    if (key.isEmpty() || value.isEmpty()) null else key
                }
                .distinct()
                .sorted()
        }

        internal fun formatCookieDebugLog(
            url: String?,
            cookiesByDomain: Map<String, String?>,
        ): String {
            val safeUrl = stripUrlQueryAndFragment(url)
            val summary = cookiesByDomain.entries.joinToString(" ") { (domain, header) ->
                val names = extractCookieNames(header)
                val host = runCatching { URI(domain).host ?: domain }.getOrDefault(domain)
                "$host:(${names.size})[${names.joinToString(",")}]"
            }
            return "ytlogin.page url=$safeUrl $summary"
        }

        internal fun isSettledYoutubePage(rawUrl: String?): Boolean {
            val trimmed = rawUrl?.trim().orEmpty()
            if (trimmed.isEmpty()) return false
            return try {
                val uri = URI(trimmed)
                val host = uri.host?.lowercase() ?: return false
                val isYoutubeHost =
                    host == "youtube.com" || host == "m.youtube.com" || host == "www.youtube.com"
                if (!isYoutubeHost) return false
                val path = uri.rawPath?.lowercase().orEmpty()
                LOGIN_PATH_MARKERS.none { path.startsWith(it) }
            } catch (_: Exception) {
                false
            }
        }

        internal fun hasRequiredAuthCookies(cookieHeader: String?): Boolean {
            val keys = extractCookieNames(cookieHeader).toSet()
            return keys.contains("LOGIN_INFO") &&
                (keys.contains("SAPISID") || keys.contains("__Secure-3PAPISID"))
        }

        internal fun evaluateSessionState(
            ytCookie: String?,
            googleCookie: String?,
            settledYoutubePage: Boolean,
        ): SessionState {
            val combined = listOfNotNull(ytCookie, googleCookie).joinToString("; ")
            val keys = extractCookieNames(combined).toSet()
            val hasLoginInfo = keys.contains("LOGIN_INFO")
            val hasSapisid = keys.contains("SAPISID") || keys.contains("__Secure-3PAPISID")

            if (hasLoginInfo && hasSapisid) {
                return if (settledYoutubePage) {
                    SessionState(
                        ready = true,
                        hasLoginInfo = true,
                        hasSapisid = true,
                        reason = "Sessão do YouTube detectada! Toque em 'Extrair cookies' para concluir.",
                    )
                } else {
                    SessionState(
                        ready = false,
                        hasLoginInfo = true,
                        hasSapisid = true,
                        reason = "Aguardando conclusão do redirecionamento para o YouTube…",
                    )
                }
            }

            val reason = when {
                !hasLoginInfo && !hasSapisid ->
                    "Sessão autenticada ainda não detectada (faltam LOGIN_INFO e SAPISID/__Secure-3PAPISID). Faça login na sua conta do YouTube."
                !hasLoginInfo ->
                    "Sessão incompleta (falta LOGIN_INFO). Conclua o login ou aguarde o carregamento do YouTube."
                else ->
                    "Sessão incompleta (falta SAPISID ou __Secure-3PAPISID). Aguarde o carregamento completo do YouTube."
            }
            return SessionState(
                ready = false,
                hasLoginInfo = hasLoginInfo,
                hasSapisid = hasSapisid,
                reason = reason,
            )
        }
    }

    private data class CapturedCookies(
        val ytCookie: String?,
        val googleCookie: String?,
        val byDomain: Map<String, String?>,
    )

    private var webView: WebView? = null
    private var extractBtn: Button? = null
    private var statusBanner: TextView? = null
    private var currentPageUrl: String? = null
    private var finished = false
    private val mainHandler = Handler(Looper.getMainLooper())
    private val recheckRunnables = mutableListOf<Runnable>()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            setBackgroundColor(Color.parseColor("#111114"))
        }

        val padH = dp(12)
        val padV = dp(8)
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(padH, padV, padH, padV)
            setBackgroundColor(Color.parseColor("#18181D"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val cancelBtn = Button(this).apply {
            text = "Cancelar"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.TRANSPARENT)
            setOnClickListener { finishCancelled() }
        }

        val titleView = TextView(this).apply {
            text = "Conectar YouTube"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }

        val extract = Button(this).apply {
            text = "Extrair cookies"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#2A2A32"))
            isEnabled = false
            alpha = 0.45f
            setOnClickListener { finishWithCurrentCookies() }
        }
        extractBtn = extract

        toolbar.addView(cancelBtn)
        toolbar.addView(titleView)
        toolbar.addView(extract)

        val banner = TextView(this).apply {
            text = "Faça login na sua conta do Google/YouTube abaixo."
            setTextColor(Color.parseColor("#B8BCC6"))
            setBackgroundColor(Color.parseColor("#141418"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setPadding(padH, dp(6), padH, dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        statusBanner = banner

        val wv = WebView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }
        webView = wv

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            userAgentString = userAgentString.replace("; wv", "")
        }

        wv.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (finished) return
                currentPageUrl = url
                cancelScheduledRechecks()

                val captured = readAuthCookies()
                UdeckDebugLog.d(
                    this@YouTubeLoginActivity,
                    formatCookieDebugLog(url, captured.byDomain),
                )

                val settled = isSettledYoutubePage(url)
                val state = evaluateSessionState(captured.ytCookie, captured.googleCookie, settled)
                applySessionUiState(state, warnIfNotReady = false)

                if (state.ready) {
                    finishSuccess(captured.ytCookie, captured.googleCookie)
                    return
                }

                if (settled) {
                    scheduleRecheck(url, 1000L)
                    scheduleRecheck(url, 2500L)
                    scheduleRecheck(url, 4500L)
                }
            }
        }

        root.addView(toolbar)
        root.addView(banner)
        root.addView(wv)
        setContentView(root)

        WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = false
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val sysBars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            toolbar.setPadding(padH + sysBars.left, padV + sysBars.top, padH + sysBars.right, padV)
            root.setPadding(0, 0, 0, sysBars.bottom)
            insets
        }
        ViewCompat.requestApplyInsets(root)

        wv.clearCache(true)
        runCatching { WebStorage.getInstance().deleteAllData() }
        cookieManager.removeAllCookies {
            cookieManager.setAcceptCookie(true)
            cookieManager.setAcceptThirdPartyCookies(wv, true)
            cookieManager.flush()
            UdeckDebugLog.d(
                this@YouTubeLoginActivity,
                "ytlogin.init acceptCookie=${cookieManager.acceptCookie()} acceptThirdParty=${cookieManager.acceptThirdPartyCookies(wv)}",
            )
            if (!finished && !isDestroyed && !isFinishing) {
                wv.loadUrl(YOUTUBE_LOGIN_URL)
            }
        }
    }

    private fun cancelScheduledRechecks() {
        for (runnable in recheckRunnables) {
            mainHandler.removeCallbacks(runnable)
        }
        recheckRunnables.clear()
    }

    private fun scheduleRecheck(url: String?, delayMs: Long) {
        val runnable = Runnable {
            if (finished || isDestroyed || isFinishing) return@Runnable
            val captured = readAuthCookies()
            val state = evaluateSessionState(
                captured.ytCookie,
                captured.googleCookie,
                isSettledYoutubePage(url),
            )
            UdeckDebugLog.d(
                this@YouTubeLoginActivity,
                "${formatCookieDebugLog(url, captured.byDomain)} recheckMs=$delayMs missingLoginInfo=${!state.hasLoginInfo} missingSapisid=${!state.hasSapisid}",
            )
            applySessionUiState(state, warnIfNotReady = false)
            if (state.ready) {
                finishSuccess(captured.ytCookie, captured.googleCookie)
            }
        }
        recheckRunnables.add(runnable)
        mainHandler.postDelayed(runnable, delayMs)
    }

    private fun applySessionUiState(state: SessionState, warnIfNotReady: Boolean) {
        extractBtn?.apply {
            isEnabled = state.ready
            alpha = if (state.ready) 1.0f else 0.45f
        }
        statusBanner?.apply {
            text = state.reason
            setTextColor(
                when {
                    state.ready -> Color.parseColor("#6EE7B7")
                    warnIfNotReady -> Color.parseColor("#FBBF24")
                    else -> Color.parseColor("#B8BCC6")
                },
            )
        }
    }

    private fun mergeCookieHeaders(headers: List<String?>): String? {
        return headers
            .filterNotNull()
            .flatMap { it.split(';') }
            .map { it.trim() }
            .filter { it.contains('=') }
            .associateBy({ it.substringBefore('=').trim() }, { it })
            .values
            .joinToString("; ")
            .ifBlank { null }
    }

    private fun readAuthCookies(): CapturedCookies {
        val cm = CookieManager.getInstance()
        cm.flush()
        val byDomain = linkedMapOf<String, String?>()
        val ytHeaders = YOUTUBE_COOKIE_URLS.map { url ->
            cm.getCookie(url).also { byDomain[url] = it }
        }
        val googleHeaders = GOOGLE_COOKIE_URLS.map { url ->
            cm.getCookie(url).also { byDomain[url] = it }
        }
        return CapturedCookies(
            ytCookie = mergeCookieHeaders(ytHeaders),
            googleCookie = mergeCookieHeaders(googleHeaders),
            byDomain = byDomain,
        )
    }

    private fun finishWithCurrentCookies() {
        val captured = readAuthCookies()
        val state = evaluateSessionState(
            captured.ytCookie,
            captured.googleCookie,
            isSettledYoutubePage(currentPageUrl),
        )
        if (!state.hasLoginInfo || !state.hasSapisid) {
            UdeckDebugLog.d(
                this@YouTubeLoginActivity,
                "${formatCookieDebugLog(currentPageUrl, captured.byDomain)} manualExtractBlocked missingLoginInfo=${!state.hasLoginInfo} missingSapisid=${!state.hasSapisid}",
            )
            applySessionUiState(state, warnIfNotReady = true)
            return
        }
        finishSuccess(captured.ytCookie, captured.googleCookie)
    }

    private fun finishSuccess(ytCookie: String?, googleCookie: String?) {
        if (finished) return
        finished = true
        cancelScheduledRechecks()
        CookieManager.getInstance().flush()
        val data = Intent().apply {
            putExtra(EXTRA_YT_COOKIE, ytCookie)
            putExtra(EXTRA_GOOGLE_COOKIE, googleCookie)
        }
        setResult(RESULT_OK, data)
        finish()
    }

    private fun finishCancelled() {
        if (finished) return
        finished = true
        cancelScheduledRechecks()
        setResult(RESULT_CANCELED)
        finish()
    }

    override fun onDestroy() {
        cancelScheduledRechecks()
        webView?.apply {
            stopLoading()
            destroy()
        }
        webView = null
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics,
        ).toInt()
    }
}

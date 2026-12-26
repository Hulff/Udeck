package app.udeck.android.plugin

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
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

class YouTubeLoginActivity : Activity() {
    companion object {
        const val EXTRA_YT_COOKIE = "yt_cookie"
        const val EXTRA_GOOGLE_COOKIE = "google_cookie"
        internal const val YOUTUBE_LOGIN_URL =
            "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fm.youtube.com%2F"
        private const val YOUTUBE_MOBILE_URL = "https://m.youtube.com"
        private const val YOUTUBE_COOKIE_URL = "https://www.youtube.com"
        private const val GOOGLE_COOKIE_URL = "https://www.google.com"

        internal fun hasRequiredAuthCookies(cookieHeader: String?): Boolean {
            if (cookieHeader.isNullOrBlank()) return false
            val keys = cookieHeader.split(';')
                .mapNotNull { part ->
                    val trimmed = part.trim()
                    val eqIdx = trimmed.indexOf('=')
                    if (eqIdx <= 0) return@mapNotNull null
                    val key = trimmed.substring(0, eqIdx).trim()
                    val value = trimmed.substring(eqIdx + 1).trim()
                    if (key.isEmpty() || value.isEmpty()) null else key
                }
                .toSet()
            return keys.contains("LOGIN_INFO") &&
                (keys.contains("SAPISID") || keys.contains("__Secure-3PAPISID"))
        }
    }

    private var webView: WebView? = null
    private var finished = false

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

        val extractBtn = Button(this).apply {
            text = "Extrair cookies"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#2A2A32"))
            setOnClickListener { finishWithCurrentCookies() }
        }

        toolbar.addView(cancelBtn)
        toolbar.addView(titleView)
        toolbar.addView(extractBtn)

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
                val host = url?.let { runCatching { android.net.Uri.parse(it).host?.lowercase() }.getOrNull() }
                val isYoutubeHost = host == "youtube.com" || (host?.endsWith(".youtube.com") == true)
                if (!isYoutubeHost) return
                val (ytCookie, googleCookie) = readAuthCookies()
                if (hasRequiredAuthCookies(ytCookie)) {
                    finishSuccess(ytCookie, googleCookie)
                }
            }
        }

        root.addView(toolbar)
        root.addView(wv)
        setContentView(root)

        wv.clearCache(true)
        runCatching { WebStorage.getInstance().deleteAllData() }
        cookieManager.removeAllCookies {
            cookieManager.flush()
            if (!finished && !isDestroyed && !isFinishing) {
                wv.loadUrl(YOUTUBE_LOGIN_URL)
            }
        }
    }

    private fun readAuthCookies(): Pair<String?, String?> {
        val cm = CookieManager.getInstance()
        cm.flush()
        val wwwYt = cm.getCookie(YOUTUBE_COOKIE_URL)
        val mobileYt = cm.getCookie(YOUTUBE_MOBILE_URL)
        val mergedYt = listOfNotNull(wwwYt, mobileYt)
            .flatMap { it.split(';') }
            .map { it.trim() }
            .filter { it.contains('=') }
            .associateBy({ it.substringBefore('=').trim() }, { it })
            .values
            .joinToString("; ")
            .ifBlank { null }
        val googleCookie = cm.getCookie(GOOGLE_COOKIE_URL)
        return mergedYt to googleCookie
    }

    private fun finishWithCurrentCookies() {
        val (ytCookie, googleCookie) = readAuthCookies()
        finishSuccess(ytCookie, googleCookie)
    }

    private fun finishSuccess(ytCookie: String?, googleCookie: String?) {
        if (finished) return
        finished = true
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
        setResult(RESULT_CANCELED)
        finish()
    }

    override fun onDestroy() {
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

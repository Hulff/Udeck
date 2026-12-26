package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class YouTubeLoginActivityTest {
    @Test
    fun loginUrlTargetsGoogleServiceLoginForYoutube() {
        assertEquals(
            "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Dm%26next%3Dhttps%253A%252F%252Fm.youtube.com%252F",
            YouTubeLoginActivity.YOUTUBE_LOGIN_URL,
        )
    }

    @Test
    fun hasRequiredAuthCookiesRequiresLoginInfoAndSapisidOrSecure3papisid() {
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies(null))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("   "))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("PREF=f6=400; VISITOR_INFO1_LIVE=abc"))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("LOGIN_INFO=abc"))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("SAPISID=sap"))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("__Secure-3PAPISID=sec"))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("LOGIN_INFO=; SAPISID=sap"))
        assertFalse(YouTubeLoginActivity.hasRequiredAuthCookies("LOGIN_INFO=abc; SAPISID="))

        assertTrue(YouTubeLoginActivity.hasRequiredAuthCookies("LOGIN_INFO=abc; SAPISID=sap"))
        assertTrue(YouTubeLoginActivity.hasRequiredAuthCookies("LOGIN_INFO=abc; __Secure-3PAPISID=sec"))
        assertTrue(
            YouTubeLoginActivity.hasRequiredAuthCookies(
                "PREF=f6=400; LOGIN_INFO=abc; SAPISID=sap; __Secure-3PAPISID=sec",
            ),
        )
    }

    @Test
    fun stripUrlQueryAndFragmentRemovesTokensAndQueryStrings() {
        assertEquals("(empty)", YouTubeLoginActivity.stripUrlQueryAndFragment(null))
        assertEquals(
            "https://accounts.google.com/ServiceLogin",
            YouTubeLoginActivity.stripUrlQueryAndFragment(
                "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fm.youtube.com%2F#frag",
            ),
        )
        assertEquals(
            "https://m.youtube.com/",
            YouTubeLoginActivity.stripUrlQueryAndFragment("https://m.youtube.com/?hl=pt"),
        )
    }

    @Test
    fun formatCookieDebugLogLogsOnlyNamesAndDomainsNeverValues() {
        val log = YouTubeLoginActivity.formatCookieDebugLog(
            "https://m.youtube.com/?token=SECRET_URL_TOKEN",
            mapOf(
                "https://www.youtube.com" to "PREF=secret_pref_val; LOGIN_INFO=SECRET_LOGIN_TOKEN",
                "https://www.google.com" to "SAPISID=SECRET_SAP_VAL",
            ),
        )
        assertTrue(log.contains("url=https://m.youtube.com/"))
        assertTrue(log.contains("www.youtube.com:(2)[LOGIN_INFO,PREF]"))
        assertTrue(log.contains("www.google.com:(1)[SAPISID]"))
        assertFalse(log.contains("SECRET_URL_TOKEN"))
        assertFalse(log.contains("secret_pref_val"))
        assertFalse(log.contains("SECRET_LOGIN_TOKEN"))
        assertFalse(log.contains("SECRET_SAP_VAL"))
    }

    @Test
    fun isSettledYoutubePageRejectsGoogleAndLoginRedirectPaths() {
        assertTrue(YouTubeLoginActivity.isSettledYoutubePage("https://m.youtube.com/"))
        assertTrue(YouTubeLoginActivity.isSettledYoutubePage("https://www.youtube.com/watch?v=1"))
        assertFalse(YouTubeLoginActivity.isSettledYoutubePage("https://accounts.google.com/ServiceLogin"))
        assertFalse(YouTubeLoginActivity.isSettledYoutubePage("https://accounts.youtube.com/accounts/SetSID"))
        assertFalse(YouTubeLoginActivity.isSettledYoutubePage("https://m.youtube.com/signin"))
        assertFalse(
            YouTubeLoginActivity.isSettledYoutubePage(
                "https://www.youtube.com/signin?action_handle_signin=true&app=m&next=https%3A%2F%2Fm.youtube.com%2F",
            ),
        )
    }

    @Test
    fun evaluateSessionStateRequiresAuthCookiesOnSettledYoutubePage() {
        val redirecting = YouTubeLoginActivity.evaluateSessionState(
            ytCookie = "LOGIN_INFO=abc",
            googleCookie = "SAPISID=sap",
            settledYoutubePage = false,
        )
        assertFalse(redirecting.ready)
        assertTrue(redirecting.reason.contains("redirecionamento"))

        val missingLogin = YouTubeLoginActivity.evaluateSessionState(
            ytCookie = "PREF=f6=400",
            googleCookie = null,
            settledYoutubePage = true,
        )
        assertFalse(missingLogin.ready)
        assertTrue(missingLogin.reason.contains("LOGIN_INFO"))

        val ready = YouTubeLoginActivity.evaluateSessionState(
            ytCookie = "LOGIN_INFO=abc",
            googleCookie = "__Secure-3PAPISID=sec",
            settledYoutubePage = true,
        )
        assertTrue(ready.ready)
    }
}

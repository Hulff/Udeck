package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class YouTubeLoginActivityTest {
    @Test
    fun loginUrlTargetsGoogleServiceLoginForYoutube() {
        assertEquals(
            "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fm.youtube.com%2F",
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
}

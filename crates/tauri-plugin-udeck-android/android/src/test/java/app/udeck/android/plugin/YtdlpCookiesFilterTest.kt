package app.udeck.android.plugin

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class YtdlpCookiesFilterTest {
    @Test
    fun filterYoutubeCookiesStripsThirdPartyAndPreservesHttpOnly() {
        val raw = """
            # Netscape HTTP Cookie File
            .bank.example.com	TRUE	/	TRUE	1799999999	SESSION	secret_bank
            notyoutube.com	TRUE	/	TRUE	1799999999	SID	spoof
            fakegoogle.com	TRUE	/	TRUE	1799999999	SID	spoof2
            .youtube.com	TRUE	/	TRUE	1799999999	PREF	f6=400
            #HttpOnly_.youtube.com	TRUE	/	TRUE	1799999999	LOGIN_INFO	abc123
            m.youtube.com	FALSE	/	TRUE	1799999999	VISITOR	v1
            .youtu.be	TRUE	/	TRUE	1799999999	YB	1
            accounts.google.com	TRUE	/	TRUE	1799999999	LSID	lsid_val
        """.trimIndent()

        val filtered = YtdlpDownloader.filterYoutubeCookies(raw)
        assertFalse(filtered.contains("bank.example.com"))
        assertFalse(filtered.contains("notyoutube.com"))
        assertFalse(filtered.contains("fakegoogle.com"))
        assertTrue(filtered.contains(".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\tf6=400"))
        assertTrue(filtered.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tabc123"))
        assertTrue(filtered.contains("m.youtube.com\tFALSE\t/\tTRUE\t1799999999\tVISITOR\tv1"))
        assertTrue(filtered.contains(".youtu.be\tTRUE\t/\tTRUE\t1799999999\tYB\t1"))
        assertTrue(filtered.contains("accounts.google.com\tTRUE\t/\tTRUE\t1799999999\tLSID\tlsid_val"))
    }

    @Test
    fun filterAllowsOver512KbRawWhenYoutubeSubsetFitsAndRejectsOversizedYoutube() {
        val bigThirdParty = ".other-site.com\tTRUE\t/\tTRUE\t1799999999\tBIG\t${"x".repeat(520 * 1024)}\n"
        val raw = "${bigThirdParty}.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tok\n"

        val filtered = YtdlpDownloader.filterYoutubeCookies(raw)
        assertFalse(filtered.contains("other-site.com"))
        assertTrue(filtered.contains("LOGIN_INFO"))

        val oversizedYt = ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\t${"y".repeat(520 * 1024)}\n"
        assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.filterYoutubeCookies(oversizedYt)
        }
    }

    @Test
    fun filterRejectsEmptyInvalidAndNonYoutubeInputs() {
        assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.filterYoutubeCookies("   \n ")
        }
        assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.filterYoutubeCookies("""[{"name":"SID","value":"1"}]""")
        }
        assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.filterYoutubeCookies(".example.com\tTRUE\t/\tTRUE\t1799999999\tSID\t123\n")
        }
    }

    @Test
    fun copyCookiesForJobIsolatesCopyFromMasterFile() {
        val tempRoot = Files.createTempDirectory("udeck-cookies-job-test").toFile()
        try {
            val master = File(tempRoot, "master/cookies.txt")
            val staging = File(tempRoot, "staging-1")
            assertNull(YtdlpDownloader.copyCookiesForJob(master, staging))

            master.parentFile.mkdirs()
            val content = ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tmaster_val\n"
            master.writeText(content)

            val jobCopy = YtdlpDownloader.copyCookiesForJob(master, staging)
            assertNotNull(jobCopy)
            assertEquals(content, jobCopy!!.readText())
            assertFalse(jobCopy.absolutePath == master.absolutePath)

            jobCopy.writeText("")
            assertEquals(content, master.readText())
        } finally {
            tempRoot.deleteRecursively()
        }
    }
}

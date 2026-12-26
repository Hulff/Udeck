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
    private val now = 1_800_000_000L

    @Test
    fun filterYoutubeCookiesStripsThirdPartyAndPreservesHttpOnly() {
        val raw = """
            # Netscape HTTP Cookie File
            .bank.example.com	TRUE	/	TRUE	2500000000	SESSION	secret_bank
            notyoutube.com	TRUE	/	TRUE	2500000000	SID	spoof
            fakegoogle.com	TRUE	/	TRUE	2500000000	SID	spoof2
            .youtube.com	TRUE	/	TRUE	2500000000	PREF	f6=400
            #HttpOnly_.youtube.com	TRUE	/	TRUE	2500000000	LOGIN_INFO	abc123
            m.youtube.com	FALSE	/	TRUE	2500000000	VISITOR	v1
            .youtu.be	TRUE	/	TRUE	2500000000	YB	1
            accounts.google.com	TRUE	/	TRUE	2500000000	SAPISID	sapisid_val
        """.trimIndent()

        val filtered = YtdlpDownloader.prepareYoutubeCookies(raw, now)
        assertFalse(filtered.contains("bank.example.com"))
        assertFalse(filtered.contains("notyoutube.com"))
        assertFalse(filtered.contains("fakegoogle.com"))
        assertTrue(filtered.contains(".youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\tf6=400"))
        assertTrue(filtered.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tabc123"))
        assertTrue(filtered.contains("m.youtube.com\tFALSE\t/\tTRUE\t2500000000\tVISITOR\tv1"))
        assertTrue(filtered.contains(".youtu.be\tTRUE\t/\tTRUE\t2500000000\tYB\t1"))
        assertTrue(filtered.contains("accounts.google.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tsapisid_val"))
    }

    @Test
    fun filterAllowsOver512KbRawWhenYoutubeSubsetFitsAndRejectsOversizedYoutube() {
        val bigThirdParty = ".other-site.com\tTRUE\t/\tTRUE\t2500000000\tBIG\t${"x".repeat(520 * 1024)}\n"
        val raw = "${bigThirdParty}.youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tok\n.youtube.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tok2\n"

        val filtered = YtdlpDownloader.prepareYoutubeCookies(raw, now)
        assertFalse(filtered.contains("other-site.com"))
        assertTrue(filtered.contains("LOGIN_INFO"))

        val oversizedYt = ".youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tok\n.youtube.com\tTRUE\t/\tTRUE\t2500000000\tSAPISID\tok2\n.youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\t${"y".repeat(520 * 1024)}\n"
        val err = assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.prepareYoutubeCookies(oversizedYt, now)
        }
        assertTrue(err.message!!.contains("Arquivo grande demais"))
    }

    @Test
    fun prepareYoutubeCookiesReportsExactReasonsForAllFailureCases() {
        assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.prepareYoutubeCookies("   \n ", now)
        }
        val errFormat = assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.prepareYoutubeCookies("""[{"name":"SID","value":"1"}]""", now)
        }
        assertTrue(errFormat.message!!.contains("Formato inválido"))

        val errNoYt = assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.prepareYoutubeCookies(".example.com\tTRUE\t/\tTRUE\t2500000000\tSID\t123\n", now)
        }
        assertTrue(errNoYt.message!!.contains("Sem cookies do YouTube"))

        val errNoLogin = assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.prepareYoutubeCookies(".youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF\tf6=400\n", now)
        }
        assertTrue(errNoLogin.message!!.contains("Sem login do YouTube"))

        val errExpired = assertThrows(IllegalArgumentException::class.java) {
            YtdlpDownloader.prepareYoutubeCookies(
                ".youtube.com\tTRUE\t/\tTRUE\t1700000000\tLOGIN_INFO\tabc\n.youtube.com\tTRUE\t/\tTRUE\t1700000000\tSAPISID\tsap\n",
                now,
            )
        }
        assertTrue(errExpired.message!!.contains("Cookies expirados"))
    }

    @Test
    fun copyCookiesForJobIsolatesCopyFromMasterFile() {
        val tempRoot = Files.createTempDirectory("udeck-cookies-job-test").toFile()
        try {
            val master = File(tempRoot, "master/cookies.txt")
            val staging = File(tempRoot, "staging-1")
            assertNull(YtdlpDownloader.copyCookiesForJob(master, staging))

            master.parentFile.mkdirs()
            val content = ".youtube.com\tTRUE\t/\tTRUE\t2500000000\tLOGIN_INFO\tmaster_val\n"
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

    @Test
    fun hasYoutubeAuthCookiesDistinguishesAnonymousAndExpiredFromAuthenticatedSessions() {
        val anonOnly = (1..36).joinToString("\n") { i ->
            ".youtube.com\tTRUE\t/\tTRUE\t2500000000\tPREF_$i\tval_$i"
        }
        assertFalse(YtdlpDownloader.hasYoutubeAuthCookies(anonOnly, now))

        val expired = """
            #HttpOnly_.youtube.com	TRUE	/	TRUE	1700000000	LOGIN_INFO	login_val
            .youtube.com	TRUE	/	TRUE	1700000000	__Secure-3PAPISID	sap_val
        """.trimIndent()
        assertFalse(YtdlpDownloader.hasYoutubeAuthCookies(expired, now))

        val authed = """
            #HttpOnly_.youtube.com	TRUE	/	TRUE	2500000000	LOGIN_INFO	login_val
            .youtube.com	TRUE	/	TRUE	2500000000	__Secure-3PAPISID	sap_val
        """.trimIndent()
        assertTrue(YtdlpDownloader.hasYoutubeAuthCookies(authed, now))
    }

    @Test
    fun classifySessionTestResultDiscriminatesWorkingRejectedYtdlpErrorAndUntestable() {
        assertEquals("working" to null, YtdlpDownloader.classifySessionTestResult(0, false, ""))

        val (rejStatus, rejMsg) = YtdlpDownloader.classifySessionTestResult(
            1,
            false,
            "ERROR: [youtube] Please sign in",
        )
        assertEquals("rejected", rejStatus)
        assertTrue(rejMsg!!.contains("Please sign in"))

        val (ytdlpErrStatus, ytdlpErrMsg) = YtdlpDownloader.classifySessionTestResult(
            1,
            false,
            "WARNING: [youtube] n challenge solving failed\nERROR: [youtube] Requested format is not available",
        )
        assertEquals("ytdlp_error", ytdlpErrStatus)
        assertTrue(ytdlpErrMsg!!.contains("Requested format is not available"))

        val (toStatus, toMsg) = YtdlpDownloader.classifySessionTestResult(-1, true, "")
        assertEquals("untestable", toStatus)
        assertTrue(toMsg!!.contains("Tempo limite"))

        val (netStatus, _) = YtdlpDownloader.classifySessionTestResult(1, false, "Network is unreachable")
        assertEquals("untestable", netStatus)
    }

    @Test
    fun readVersionFromYtdlpZipExtractsVersionAndHandlesMissingFiles() {
        val tempRoot = Files.createTempDirectory("udeck-ytdlp-ver-test").toFile()
        try {
            val missing = File(tempRoot, "missing")
            assertNull(YtdlpDownloader.readVersionFromYtdlpZip(missing))

            val zipFile = File(tempRoot, "yt-dlp")
            java.util.zip.ZipOutputStream(zipFile.outputStream()).use { zos ->
                zos.putNextEntry(java.util.zip.ZipEntry("yt_dlp/version.py"))
                zos.write("__version__ = '2026.12.12'\n".toByteArray(Charsets.UTF_8))
                zos.closeEntry()
            }
            assertEquals("2026.12.12", YtdlpDownloader.readVersionFromYtdlpZip(zipFile))
        } finally {
            tempRoot.deleteRecursively()
        }
    }
}

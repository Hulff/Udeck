package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

class ApkUpdaterTest {
    @Test
    fun computesAndVerifiesSha256Hex() {
        val tmp = File.createTempFile("udeck_apk_test", ".apk")
        try {
            val payload = "udeck-test-apk-binary".toByteArray()
            tmp.writeBytes(payload)

            val expected = MessageDigest.getInstance("SHA-256")
                .digest(payload)
                .joinToString("") { "%02x".format(it) }

            val actual = ApkUpdaterUtils.computeSha256Hex(tmp)
            assertEquals(expected, actual)
            assertTrue(ApkUpdaterUtils.verifySha256(actual, expected.uppercase()))
            assertFalse(ApkUpdaterUtils.verifySha256(actual, "0".repeat(64)))
            assertFalse(ApkUpdaterUtils.verifySha256(actual, "bad-hex"))
        } finally {
            tmp.delete()
        }
    }

    @Test
    fun validatesHttpsApkUrlsOnly() {
        assertTrue(
            ApkUpdaterUtils.isValidApkDownloadUrl(
                "https://github.com/Hulff/Udeck/releases/download/v4.7.1/udeck-v4.7.1-arm64-v8a.apk",
            ),
        )
        assertFalse(ApkUpdaterUtils.isValidApkDownloadUrl("http://example.com/udeck.apk"))
        assertFalse(ApkUpdaterUtils.isValidApkDownloadUrl("https://example.com/not-an-installer.zip"))
    }
}

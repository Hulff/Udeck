package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.RandomAccessFile
import kotlin.random.Random

class SafStorageWriteTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private fun fileBackend(filesByUri: Map<String, File>) = object : SafWriteBackend {
        override fun openInput(uriString: String): InputStream? {
            val f = filesByUri[uriString] ?: return null
            return if (f.exists()) FileInputStream(f) else null
        }

        override fun openWriteOutput(uriString: String): Pair<FileOutputStream, AutoCloseable> {
            val f = filesByUri[uriString] ?: error("Unknown URI: $uriString")
            // Open read-write WITHOUT auto-truncating, matching Android SAF providers that ignore "t"
            val raf = RandomAccessFile(f, "rw")
            return FileOutputStream(raf.fd) to raf
        }
    }

    @Test
    fun overwritingLargerFileWithSmallerTruncatesAndMatchesExactSizeAndSha256() {
        val dir = tempFolder.newFolder("truncate")
        val pendingDir = File(dir, "pending")
        val target = File(dir, "track.m4a")
        val src = File(dir, "smaller.m4a")
        val uri = "content://test/track.m4a"

        // Start with a 200 KB file
        target.writeBytes(Random(42).nextBytes(200 * 1024))
        // Overwrite with a 37 KB file (37_888 bytes)
        val smallerBytes = Random(99).nextBytes(37 * 1024)
        src.writeBytes(smallerBytes)
        val expectedSha = SafAtomicWriter.sha256Hex(src)

        val written = SafAtomicWriter.writeFileWithBackup(
            backend = fileBackend(mapOf(uri to target)),
            pendingDir = pendingDir,
            uriString = uri,
            srcFile = src,
        )

        assertEquals(smallerBytes.size.toLong(), written)
        assertEquals(smallerBytes.size.toLong(), target.length())
        assertEquals(expectedSha, SafAtomicWriter.sha256Hex(target))
        assertTrue(pendingDir.listFiles().orEmpty().isEmpty())
    }

    @Test
    fun crashMidWriteRecoversOriginalFileFromDurableBackupOnRestart() {
        val dir = tempFolder.newFolder("crash-recovery")
        val pendingDir = File(dir, "pending")
        val target = File(dir, "track.opus")
        val src = File(dir, "new_version.opus")
        val uri = "content://test/track.opus"

        val originalBytes = Random(7).nextBytes(120 * 1024)
        target.writeBytes(originalBytes)
        val originalSha = SafAtomicWriter.sha256Hex(target)
        val originalSize = target.length()

        src.writeBytes(Random(123).nextBytes(80 * 1024))
        val backend = fileBackend(mapOf(uri to target))

        // Simulate abrupt process death mid-write: throw Error (not Exception) so catch block does NOT run,
        // leaving the durable journal and backup intact in pendingDir, and the target overwritten.
        var crashed = false
        try {
            SafAtomicWriter.writeFileWithBackup(
                backend = backend,
                pendingDir = pendingDir,
                uriString = uri,
                srcFile = src,
                simulateCrashBeforeFinish = {
                    throw Error("SIGKILL simulated")
                },
            )
        } catch (_: Error) {
            crashed = true
        }
        assertTrue("Expected simulated crash", crashed)
        assertTrue(
            "Durable journal must still exist after crash",
            pendingDir.listFiles { f -> f.name.endsWith(".pending") }.orEmpty().isNotEmpty(),
        )
        assertTrue(target.length() != originalSize)

        // Simulate app restart calling recoverPendingWrites()
        val recovered = SafAtomicWriter.recoverPendingWrites(backend, pendingDir)
        assertEquals(1, recovered)
        assertEquals(originalSize, target.length())
        assertEquals(originalSha, SafAtomicWriter.sha256Hex(target))
        assertTrue(
            "Pending directory must be clean after recovery",
            pendingDir.listFiles().orEmpty().isEmpty(),
        )
    }
}

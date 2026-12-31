package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class YtdlpProgressTrackerTest {
    @Test
    fun tracks_monotonic_stages_preserves_percent_across_debug_lines_and_parses_speed_eta_frag() {
        val tracker = YtdlpProgressTracker()

        val initial = tracker.currentSnapshot()
        assertEquals(YtdlpStage.EXTRACTING, initial.stage)
        assertNull(initial.percent)

        val ytLine = tracker.onLine(-1f, -1L, "[youtube] Extracting URL: Mtd24QIBJ5Y")
        assertEquals(YtdlpStage.EXTRACTING, ytLine.stage)
        assertNull(ytLine.percent)

        val jsc1 = tracker.onLine(-1f, -1L, "[youtube] [jsc:quickjs] Solving JS challenges using quickjs")
        assertEquals(YtdlpStage.SOLVING_CHALLENGE, jsc1.stage)
        assertNull(jsc1.percent)
        assertNull(jsc1.detail)

        val jsc2 = tracker.onLine(-1f, -1L, "[youtube] [jsc:quickjs] Solving JS challenges using quickjs")
        assertEquals(YtdlpStage.SOLVING_CHALLENGE, jsc2.stage)
        assertEquals("Desafio 2", jsc2.detail)
        assertNull(jsc2.percent)

        // Ignored regression back to extracting on verbose youtube debug lines
        val debugDuringChallenge = tracker.onLine(-1f, -1L, "[youtube] Mtd24QIBJ5Y: Downloading player")
        assertEquals(YtdlpStage.SOLVING_CHALLENGE, debugDuringChallenge.stage)

        // Download starts with MiB/s + ETA + HLS fragment
        val dl1 = tracker.onLine(
            23.5f,
            12L,
            "[download]  23.5% of ~  7.20MiB at    1.50MiB/s ETA 00:12 (frag 4/17)",
        )
        assertEquals(YtdlpStage.DOWNLOADING, dl1.stage)
        assertEquals(23.5f, dl1.percent!!, 0.01f)
        assertEquals((1.50 * 1024 * 1024).toLong(), dl1.speedBytesPerSec)
        assertEquals(12L, dl1.etaSec)
        assertEquals("Parte 4/17", dl1.detail)

        // Interleaved debug line with progress = -1f must NOT reset percent back to 0%
        val debugInterleaved = tracker.onLine(-1f, -1L, "[debug] [hlsnative] Downloading m3u8 manifest")
        assertEquals(YtdlpStage.DOWNLOADING, debugInterleaved.stage)
        assertEquals(23.5f, debugInterleaved.percent!!, 0.01f)

        // Fragment-only fallback progress without rawProgress
        val fragOnly = tracker.onLine(-1f, -1L, "[download] Downloading fragment (frag 8/16)")
        assertEquals(YtdlpStage.DOWNLOADING, fragOnly.stage)
        assertEquals(50.0f, fragOnly.percent!!, 0.01f)
        assertEquals("Parte 8/16", fragOnly.detail)

        // Convert audio clears determinate download percent
        val conv = tracker.onLine(100f, 0L, "[ExtractAudio] Destination: track.m4a")
        assertEquals(YtdlpStage.CONVERTING, conv.stage)
        assertNull(conv.percent)
        assertNull(conv.speedBytesPerSec)

        // Subsequent 'Deleting original file' must NOT revert to DOWNLOADING
        val deleteOriginal = tracker.onLine(-1f, -1L, "Deleting original file track.webm (pass -k to keep)")
        assertEquals(YtdlpStage.CONVERTING, deleteOriginal.stage)
        assertNull(deleteOriginal.percent)

        // Embed cover
        val cover = tracker.onLine(-1f, -1L, "[EmbedThumbnail] ffmpeg: Adding thumbnail to track.m4a")
        assertEquals(YtdlpStage.EMBEDDING_COVER, cover.stage)
        assertNull(cover.percent)

        // Explicit SAVING stage before SAF copy
        val saving = tracker.enterStage(YtdlpStage.SAVING)
        assertEquals(YtdlpStage.SAVING, saving.stage)
        assertNull(saving.percent)
    }

    @Test
    fun `selectAudioFormatSpec uses native m4a HLS-first selector only for m4a`() {
        assertEquals(
            "ba[ext=m4a][protocol^=m3u8]/ba[ext=m4a]/ba",
            selectAudioFormatSpec("m4a"),
        )
        assertEquals(
            "ba[ext=m4a][protocol^=m3u8]/ba[ext=m4a]/ba",
            selectAudioFormatSpec("M4A"),
        )
        assertEquals(
            "bestaudio[protocol^=m3u8]/bestaudio/best",
            selectAudioFormatSpec("opus"),
        )
    }
}

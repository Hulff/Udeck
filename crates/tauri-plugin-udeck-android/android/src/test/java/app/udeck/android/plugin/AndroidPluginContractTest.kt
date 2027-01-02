package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidPluginContractTest {
    @Test
    fun downloadServiceConstantsMatchContract() {
        assertEquals("udeck_downloads", DownloadService.CHANNEL_ID)
        assertEquals(4201, DownloadService.NOTIFICATION_ID)
        assertEquals("app.udeck.android.ACTION_DOWNLOAD_START", DownloadService.ACTION_START)
        assertEquals("app.udeck.android.ACTION_DOWNLOAD_STOP", DownloadService.ACTION_STOP)
        assertEquals("extra_title", DownloadService.EXTRA_TITLE)
        assertEquals("extra_percent", DownloadService.EXTRA_PERCENT)
    }

    @Test
    fun nativePlayerOptionsDefaultToAllDisabled() {
        val opts = NativePlayerOptions()
        assertFalse(opts.random)
        assertFalse(opts.repeat)
        assertFalse(opts.single)
        assertFalse(opts.consume)
    }

    @Test
    fun nativeQueueItemAndPlayerStatePreserveFields() {
        val item = NativeQueueItem(
            trackId = "track-1",
            path = "content://tree/audio.opus",
            title = "Playing God",
            artist = "Polyphia",
            durationSec = 206L,
        )
        assertEquals("", item.album)
        assertEquals("track-1", item.trackId)
        assertEquals(206L, item.durationSec)

        val state = NativePlayerState(
            status = "stopped",
            currentTrackId = null,
            queuePosition = null,
            elapsedSec = 0.0,
            durationSec = null,
            volume = 80,
            options = NativePlayerOptions(repeat = true),
        )
        assertEquals("stopped", state.status)
        assertNull(state.currentTrackId)
        assertNull(state.queuePosition)
        assertTrue(state.options.repeat)
        assertEquals(80, state.volume)
    }

    @Test
    fun ytdlpModelsPreserveContractFields() {
        val candidate = YtdlpCandidate(
            candidateId = "cand-1",
            title = "ABC",
            artist = "Polyphia",
            durationSec = 152L,
        )
        assertEquals("cand-1", candidate.candidateId)
        assertEquals(152L, candidate.durationSec)

        val result = YtdlpDownloadResult(
            jobId = "job-1",
            stage = "completed",
            percent = 100.0f,
            outputPath = "content://tree/abc.opus",
        )
        assertEquals("completed", result.stage)
        assertEquals(100.0f, result.percent)

        val cookies = YtdlpCookiesStatus(
            configured = true,
            entryCount = 12,
            updatedAtMs = 1_700_000_000_000L,
        )
        assertTrue(cookies.configured)
        assertEquals(12, cookies.entryCount)
    }

    @Test
    fun safFolderValidationRejectsPathsAndAcceptsContentUris() {
        assertTrue(isSafTreeUriFormat("content://com.android.externalstorage.documents/tree/primary%3AMusic"))
        assertFalse(isSafTreeUriFormat(null))
        assertFalse(isSafTreeUriFormat(""))
        assertFalse(isSafTreeUriFormat("   "))
        assertFalse(isSafTreeUriFormat("/storage/emulated/0/Music/Udeck"))

        val failed = SafFolderValidation(valid = false, reason = "permission_revoked", treeUri = "content://tree/1")
        assertFalse(failed.valid)
        assertEquals("permission_revoked", failed.reason)
        assertEquals("content://tree/1", failed.treeUri)
    }
}

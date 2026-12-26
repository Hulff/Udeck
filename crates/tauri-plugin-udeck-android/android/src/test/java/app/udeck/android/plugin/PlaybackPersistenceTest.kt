package app.udeck.android.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PlaybackPersistenceTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun saveAndLoadRoundTripPreservesQueueIndexAndPosition() {
        val file = PlaybackQueuePersistence.stateFile(tempFolder.root)
        val original = PersistedPlaybackState(
            items = listOf(
                NativeQueueItem(
                    trackId = "track-1",
                    path = "content://tree/1.opus",
                    title = "Song\tOne\nLive",
                    artist = "Artist\\A",
                    album = "Album\rX",
                    durationSec = 215L,
                ),
                NativeQueueItem(
                    trackId = "track-2",
                    path = "content://tree/2.m4a",
                    title = "Song Two",
                    artist = "Artist B",
                    album = "",
                    durationSec = null,
                ),
            ),
            currentIndex = 1,
            positionMs = 42_500L,
        )

        PlaybackQueuePersistence.save(file, original)
        val loaded = PlaybackQueuePersistence.load(file)

        assertNotNull(loaded)
        assertEquals(original, loaded)
    }

    @Test
    fun emptyQueueRoundTripClearsIndexAndPosition() {
        val file = PlaybackQueuePersistence.stateFile(tempFolder.root)
        val empty = PersistedPlaybackState(
            items = emptyList(),
            currentIndex = 4,
            positionMs = 99_000L,
        )

        PlaybackQueuePersistence.save(file, empty)
        val loaded = PlaybackQueuePersistence.load(file)

        assertNotNull(loaded)
        assertTrue(loaded!!.items.isEmpty())
        assertEquals(0, loaded.currentIndex)
        assertEquals(0L, loaded.positionMs)
    }

    @Test
    fun loadReturnsNullForMissingOrEmptyFile() {
        val missing = File(tempFolder.root, "missing_state.txt")
        assertNull(PlaybackQueuePersistence.load(missing))

        val emptyFile = tempFolder.newFile("empty_state.txt")
        emptyFile.writeText("")
        assertNull(PlaybackQueuePersistence.load(emptyFile))
    }

    @Test
    fun loadReturnsNullForCorruptedContent() {
        val samples = listOf(
            "NOT_A_VALID_HEADER\nindex=0\npositionMs=0\n",
            "UDECK_PLAYBACK_V1\nindex=abc\npositionMs=0\n",
            "UDECK_PLAYBACK_V1\nindex=0\npositionMs=notanumber\n",
            "UDECK_PLAYBACK_V1\nindex=0\n",
            "UDECK_PLAYBACK_V1\nindex=0\npositionMs=100\nitem=only\ttwo\tfields\n",
            "UDECK_PLAYBACK_V1\nindex=0\npositionMs=100\nitem=id\tpath\ttitle\tartist\talbum\tbad_dur\n",
            "UDECK_PLAYBACK_V1\nindex=0\npositionMs=100\nitem=id\tpath\ttitle\\q\tartist\talbum\t10\n",
            "UDECK_PLAYBACK_V1\nindex=0\npositionMs=100\nitem=\tpath\ttitle\tartist\talbum\t10\n",
            "UDECK_PLAYBACK_V1\nindex=0\npositionMs=100\nunknown=line\n",
        )

        for ((idx, sample) in samples.withIndex()) {
            val file = tempFolder.newFile("corrupt_$idx.txt")
            file.writeText(sample, Charsets.UTF_8)
            assertNull("Expected null for corrupt sample #$idx", PlaybackQueuePersistence.load(file))
        }
    }

    @Test
    fun deserializeClampsOutOfRangeIndexAndNegativePosition() {
        val raw = buildString {
            append("UDECK_PLAYBACK_V1\n")
            append("index=99\n")
            append("positionMs=-500\n")
            append("item=t1\tcontent://tree/t1.opus\tTitle\tArtist\tAlbum\t120\n")
        }

        val loaded = PlaybackQueuePersistence.deserialize(raw)
        assertNotNull(loaded)
        assertEquals(1, loaded!!.items.size)
        assertEquals(0, loaded.currentIndex)
        assertEquals(0L, loaded.positionMs)
    }

    @Test
    fun saveOverwritesExistingStateAndClearDeletesFile() {
        val file = PlaybackQueuePersistence.stateFile(tempFolder.root)
        val first = PersistedPlaybackState(
            items = listOf(NativeQueueItem("a", "content://a", "A", "Art", "", 10L)),
            currentIndex = 0,
            positionMs = 1_000L,
        )
        val second = PersistedPlaybackState(
            items = listOf(NativeQueueItem("b", "content://b", "B", "Art", "Alb", 20L)),
            currentIndex = 0,
            positionMs = 5_000L,
        )

        PlaybackQueuePersistence.save(file, first)
        PlaybackQueuePersistence.save(file, second)
        assertEquals(second, PlaybackQueuePersistence.load(file))

        PlaybackQueuePersistence.clear(file)
        assertNull(PlaybackQueuePersistence.load(file))
    }
}

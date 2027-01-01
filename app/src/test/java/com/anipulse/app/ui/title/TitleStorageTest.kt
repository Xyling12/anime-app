package com.anipulse.app.ui.title

import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.data.video.VideoSourceType
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class TitleStorageTest {
    private val dubs = listOf(
        Dub("a", VideoSourceType.ANILIBRIA, "AniLibria", DubType.VOICE, 12, "1"),
        Dub("b", VideoSourceType.KODIK, "Studio B", DubType.VOICE, 12, "//b"),
    )

    private val saved = EpisodeProgress(42, 5, 65_000, dubId = "Studio B")
    private val ready = TitleState(storageReady = true, progress = mapOf(5 to saved))
    private val tables = setOf("episode_progress", "favorites")

    @Test fun lookupFirstCannotStartWithDefaultStudioBeforeHistory() = runBlocking {
        val state = MutableStateFlow(TitleState())
        var reads = 0
        val selection = async(start = CoroutineStart.UNDISPATCHED) {
            orderAfterStorage(dubs, state) { reads++; "voice" }
        }
        assertFalse(selection.isCompleted)
        assertEquals(0, reads)
        state.value = ready
        assertEquals("b", selection.await()!!.first().id)
        assertEquals(1, reads)
    }

    @Test fun historyWaitsForBothResultsInEitherOrder() = runBlocking {
        for (historyFirst in listOf(true, false)) {
            val progress = CompletableDeferred<Map<Int, EpisodeProgress>>()
            val favorite = CompletableDeferred<Favorite?>()
            val item = Favorite(42, status = "watching")
            val result = async(start = CoroutineStart.UNDISPATCHED) {
                titleHistory(flowOf(tables)) { progress.await() to favorite.await() }.first()
            }
            if (historyFirst) progress.complete(ready.progress) else favorite.complete(item)
            kotlinx.coroutines.yield()
            assertFalse(result.isCompleted)
            if (historyFirst) favorite.complete(item) else progress.complete(ready.progress)
            val (episodes, entry) = result.await()
            assertEquals(65_000L, episodes[5]?.positionMs)
            assertEquals("watching", entry?.status)
        }
    }

    @Test fun storageFirstSelectsSameStudioAndPreservesEmptyHistory() = runBlocking {
        val ordered = orderAfterStorage(dubs, flowOf(ready)) { "voice" }
        assertEquals("b", ordered!!.first().id)
        val empty = ready.copy(progress = emptyMap())
        assertEquals("a", orderAfterStorage(dubs, flowOf(empty)) { "voice" }!!.first().id)
        val history = titleHistory(flowOf(tables)) { emptyMap<Int, EpisodeProgress>() to null }
        assertEquals(emptyMap<Int, EpisodeProgress>() to null, history.first())
    }

    @Test fun initialSignalReadsExactlyOneSnapshot() = runBlocking {
        var reads = 0
        val snapshots = titleHistory(flowOf(tables)) {
            reads++
            ready.progress to null
        }.toList()
        assertEquals(1, reads)
        assertEquals(ready.progress to null, snapshots.single())
    }

    @Test fun repeatedInvalidationsReadAgainAndOnlyIdenticalSnapshotsAreSuppressed() = runBlocking {
        val item = Favorite(42, status = "watching")
        val before = ready.progress to item
        val after = mapOf(5 to saved.copy(positionMs = 81_000)) to item
        val cleared = emptyMap<Int, EpisodeProgress>() to null
        val progress = setOf("episode_progress")
        val rows = listOf(before, before, after, cleared).iterator()
        val snapshots = titleHistory(flowOf(tables, progress, progress, tables)) { rows.next() }.toList()
        assertFalse(rows.hasNext())
        assertEquals(listOf(before, after, cleared), snapshots)
    }

    @Test fun failedSnapshotDoesNotPublishEmptyHistoryOrRetry() = runBlocking {
        val failure = IllegalStateException("read")
        var reads = 0
        val result = runCatching {
            titleHistory(flowOf(tables, tables)) {
                reads++
                throw failure
            }.first()
        }
        assertSame(failure, result.exceptionOrNull())
        assertEquals(1, reads)
    }

    @Test fun cancellationDuringReadStopsPendingInvalidations() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        var reads = 0
        val result = async(start = CoroutineStart.UNDISPATCHED) {
            titleHistory(flowOf(tables, tables)) {
                reads++
                gate.await()
                ready.progress to null
            }.toList()
        }
        assertEquals(1, reads)
        result.cancel()
        gate.complete(Unit)
        result.join()
        assertTrue(result.isCancelled)
        assertEquals(1, reads)
    }

    @Test fun failedStorageCannotChooseAStream() = runBlocking {
        assertNull(orderAfterStorage(dubs, flowOf(TitleState(storageFailed = true))) { error("settings") })
    }

    @Test fun cancelledScreenNeverReadsPreferencesWhenStorageOpens() = runBlocking {
        val state = MutableStateFlow(TitleState())
        var reads = 0
        val selection = async(start = CoroutineStart.UNDISPATCHED) {
            orderAfterStorage(dubs, state) { reads++; "voice" }
        }
        selection.cancel()
        state.value = ready
        selection.join()
        assertTrue(selection.isCancelled)
        assertEquals(0, reads)
    }
}

package com.anipulse.app.ui.player

import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.data.video.PlaybackSession
import com.anipulse.app.data.video.VideoSourceType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerStartTest {
    private val session = PlaybackSession().apply {
        animeId = 42L
        episode = 12
        startOver = true
    }

    @Test
    fun failedReadStopsPlaybackAndRetryReadsHistoryInsteadOfUsingAnOldFrame() = runBlocking {
        session.startOver = false
        var state = PlayerUiState()
        var reads = 0
        suspend fun attempt(tracked: Long?) = resolvePlayerPosition(
            requestedMs = session.requestedPositionMs(42L, 12, state.retryPositionMs(tracked)),
            readProgress = {
                if (++reads == 1) error("Ошибка чтения")
                EpisodeProgress(42L, 12, positionMs = 81_000L)
            },
            isCurrent = { true },
            onReadFailure = { state = state.copy(progressReadFailed = true) },
        )
        assertNull(attempt(null))
        assertTrue(state.progressReadFailed)
        assertEquals(81_000L, attempt(9_000L))
        assertEquals(2, reads)
    }

    @Test
    fun emptyOrWatchedHistoryStartsAtZeroAndExplicitRequestsSkipRoom() = runBlocking {
        suspend fun resolve(requested: Long?, read: suspend () -> EpisodeProgress?) =
            resolvePlayerPosition(requested, read, { true }) { error("Неожиданный отказ") }
        assertEquals(0L, resolve(null) { null })
        assertEquals(0L, resolve(null) { EpisodeProgress(42L, 12, 81_000L, watched = true) })
        assertEquals(0L, resolve(session.requestedPositionMs(42L, 12, null)) { error("С начала") })
        session.startOver = false
        session.startPositionMs = 19_000L
        assertEquals(19_000L, resolve(session.requestedPositionMs(42L, 12, null)) { error("Момент") })
        assertEquals(9_000L, resolve(PlayerUiState().retryPositionMs(9_000L)) { error("Повтор потока") })
    }

    @Test
    fun staleSuccessAndFailureCannotStartPlaybackOrDisplayAnError() = runBlocking {
        for (fail in listOf(false, true)) {
            var generation = 1
            val result = resolvePlayerPosition(null, {
                generation++
                if (fail) error("Опоздавшая ошибка")
                EpisodeProgress(42L, 12, 81_000L)
            }, { generation == 1 }) { error("Нельзя менять новый экран") }
            assertNull(result)
        }
    }

    @Test(expected = CancellationException::class)
    fun cancelledReadDoesNotBecomeAPlaybackError() {
        runBlocking {
            resolvePlayerPosition(null, { throw CancellationException() }, { true }) {
                error("Отмена не должна показывать ошибку")
            }
        }
    }

    @Test
    fun processDeathRestoresOnlyUnconsumedStartForTheRequestedEpisode() {
        val roomPosition = 180_000L
        for (requested in listOf(0L, 60_000L)) {
            session.startOver = requested == 0L
            session.startPositionMs = requested.takeIf { it > 0L }
            val saved = checkNotNull(session.pendingStart()).copyOf()
            val restored = PlaybackSession().apply { restoreStart(42L, 12, saved) }
            assertEquals(requested, restored.requestedPositionMs(42L, 12, null) ?: roomPosition)
            restored.confirmPlayerStart(42L, 12, null)
            val retry = PlaybackSession().apply { restoreStart(42L, 12, restored.pendingStart()) }
            assertEquals(requested, retry.requestedPositionMs(42L, 12, roomPosition))
            retry.confirmPlayerStart(42L, 12, EpisodeStream(mapOf(720 to "network")))
            assertNull(retry.pendingStart())
            val resumed = PlaybackSession().apply { restoreStart(42L, 12, retry.pendingStart()) }
            assertEquals(roomPosition, resumed.requestedPositionMs(42L, 12, null) ?: roomPosition)
        }
    }

    @Test
    fun restoredStartCannotReplaceAnotherEpisodeOrFreshSession() {
        val saved = session.pendingStart()
        val wrongTitle = PlaybackSession().apply { restoreStart(43L, 12, saved) }
        val wrongEpisode = PlaybackSession().apply { restoreStart(42L, 3, saved) }
        assertNull(wrongTitle.pendingStart())
        assertNull(wrongEpisode.pendingStart())
        session.startOver = false
        session.startPositionMs = 25_000L
        session.restoreStart(42L, 12, saved)
        assertEquals(25_000L, session.requestedPositionMs(42L, 12, null))
        val legacy = PlaybackSession().apply { restoreStart(42L, 12, null) }
        assertEquals(12, legacy.episode)
        assertNull(legacy.pendingStart())
    }

    @Test
    fun localPlaybackUsesFileDubForProgressAndMomentsWithoutLockingTheNextEpisode() {
        val library = PlayerDubChoice(null, null)
        val moment = PlayerDubChoice("studio a", null)
        val local = EpisodeStream(mapOf(720 to "local"), isLocal = true)
        val first = PlayerUiState(episode = 3, stream = local, downloadedDubTitle = "Studio A")
        for (choice in listOf(library, moment)) {
            assertTrue(choice.matchesDownload("Studio A"))
            assertEquals("Studio A", first.playedDubTitle(3))
            assertEquals("Studio A", first.playedDubTitle())
            assertNull(first.playedDubTitle(4))
        }
        assertTrue(library.matchesDownload("Studio B"))
        assertFalse(moment.matchesDownload("Studio B"))
        val next = first.copy(episode = 4, downloadedDubTitle = "Studio B")
        assertEquals("Studio B", next.playedDubTitle(4))
        assertNull(next.playedDubTitle(3))
        assertNull(next.copy(stream = EpisodeStream(mapOf(720 to "network"))).playedDubTitle())
    }

    @Test
    fun downloadedEpisodeDoesNotOverrideSavedDubAfterProcessDeath() {
        val first = Dub("voice_a", VideoSourceType.KODIK, "Studio A", DubType.VOICE, 12, "first")
        val second = first.copy(id = "voice_b", title = "Studio B", ref = "second")
        val restored = PlayerDubChoice(second.id, second.title)
        assertFalse(restored.matchesDownload(first.title))
        assertFalse(restored.matchesDownload(""))
        assertTrue(restored.matchesDownload("STUDIO B"))
        assertEquals(second, restored.select(listOf(first, second)))
        val changedId = second.copy(id = "new_id")
        assertEquals(changedId, restored.select(listOf(first, changedId)))
        val legacyId = PlayerDubChoice(second.id, null)
        assertFalse(legacyId.matchesDownload(first.title))
        assertEquals(second, legacyId.select(listOf(first, second)))
        val legacyTitle = PlayerDubChoice(second.title, null)
        assertTrue(legacyTitle.matchesDownload(second.title))
        assertEquals(second, legacyTitle.select(listOf(first, second)))
        assertTrue(PlayerDubChoice(null, null).matchesDownload(first.title))
    }

    @Test
    fun replaySurvivesFailedRequestAndRetryWithOldEndPosition() {
        val end = 1_403_000L
        assertEquals(0L, session.requestedPositionMs(42L, 12, null))
        session.confirmPlayerStart(42L, 12, null)
        assertEquals(0L, session.requestedPositionMs(42L, 12, end))
        session.confirmPlayerStart(42L, 12, EpisodeStream(mapOf(720 to "network")))
        assertFalse(session.startOver)
        // После запуска автообновление 403 сохраняет фактическую позицию нового просмотра.
        assertEquals(36_000L, session.requestedPositionMs(42L, 12, 36_000L))
    }

    @Test
    fun localReplayAfterNetworkFailureConsumesStartOnce() {
        session.confirmPlayerStart(42L, 12, null)
        assertEquals(0L, session.requestedPositionMs(42L, 12, 999_000L))
        session.confirmPlayerStart(42L, 12, EpisodeStream(mapOf(720 to "local"), isLocal = true))
        assertNull(session.requestedPositionMs(42L, 12, null))
    }

    @Test
    fun staleEpisodeCannotConsumeNewStartOrSavedMoment() {
        val stream = EpisodeStream(mapOf(720 to "network"))
        session.confirmPlayerStart(42L, 11, stream)
        session.confirmPlayerStart(41L, 12, stream)
        assertEquals(0L, session.requestedPositionMs(42L, 12, 180_000L))
        session.startOver = false
        session.startPositionMs = 60_000L
        session.confirmPlayerStart(42L, 12, null)
        assertEquals(60_000L, session.requestedPositionMs(42L, 12, null))
        session.confirmPlayerStart(42L, 12, stream)
        assertNull(session.requestedPositionMs(42L, 12, null))
    }
}

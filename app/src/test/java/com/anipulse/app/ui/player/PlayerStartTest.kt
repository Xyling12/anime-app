package com.anipulse.app.ui.player

import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.data.video.PlaybackSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class PlayerStartTest {
    private val session = PlaybackSession().apply {
        animeId = 42L
        episode = 12
        startOver = true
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

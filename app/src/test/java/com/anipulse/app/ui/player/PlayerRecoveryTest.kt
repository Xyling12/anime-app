package com.anipulse.app.ui.player

import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.ui.player.PlayerRecovery.Action
import org.junit.Assert.assertEquals
import org.junit.Test

class PlayerRecoveryTest {
    private val source = EpisodeStream(linkedMapOf(480 to "a", 1080 to "b", 720 to "c"))
    private val recovery = PlayerRecovery()

    @Test
    fun lowerQualityFollowsActualSourceAndStopsAtMinimum() {
        recovery.assigned(source, 1080)
        assertEquals(Action.Lower(720), recovery.failed(source, 500))
        recovery.assigned(source, 720)
        assertEquals(Action.Lower(480), recovery.failed(source, null))
        recovery.assigned(source, 480)
        assertEquals(Action.Stop, recovery.failed(source, 500))
    }

    @Test
    fun renewedSourcesShareTwoRefreshesEvenOnAlternatingExpiryErrors() {
        val errors = listOf(403, 410, 410, 403, 410)
        var quality = 1080
        val attempts = errors.map { code ->
            val fresh = source.copy()
            recovery.assigned(fresh, quality)
            recovery.failed(fresh, code).also { if (it is Action.Lower) quality = it.quality }
        }
        assertEquals(listOf(Action.Refresh, Action.Refresh, Action.Lower(720), Action.Lower(480), Action.Stop), attempts)
    }

    @Test
    fun repeatOrNewEpisodeRestoresBudgetWithoutRevivingFailedSource() {
        val single = EpisodeStream(mapOf(720 to "a"))
        repeat(2) {
            recovery.assigned(single, 720)
            assertEquals(Action.Refresh, recovery.failed(single, 403))
        }
        recovery.assigned(single, 720)
        assertEquals(Action.Stop, recovery.failed(single, 403))
        recovery.reset()
        assertEquals(Action.Ignore, recovery.failed(single, 403))
        recovery.assigned(single, 720)
        assertEquals(Action.Refresh, recovery.failed(single, 403))
    }

    @Test
    fun duplicateAndStaleCallbacksCannotSpendAttempts() {
        recovery.assigned(source, 720)
        assertEquals(Action.Ignore, recovery.failed(null, 403))
        assertEquals(Action.Ignore, recovery.failed(source.copy(), 410))
        assertEquals(Action.Refresh, recovery.failed(source, 403))
        assertEquals(Action.Ignore, recovery.failed(source, 403))
        recovery.assigned(source, 720)
        assertEquals(Action.Refresh, recovery.failed(source, 410))
    }
}

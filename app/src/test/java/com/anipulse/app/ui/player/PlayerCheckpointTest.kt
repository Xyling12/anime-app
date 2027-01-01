package com.anipulse.app.ui.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlayerCheckpointTest {
    @Test fun restorePausedTaskEvenAfterWatchedThreshold() {
        for (position in listOf(0L, 4_005L, 10_560L)) {
            for (skip in listOf(-10, 0, 10)) {
                val saved = PlayerCheckpoint.capture(42, 3, position, 12_000, skip)!!
                assertEquals(PlayerCheckpoint(position, skip), PlayerCheckpoint.restore(saved.copyOf(), 42, 3))
            }
        }
    }

    @Test fun firstLoadedStreamHasNonzeroNonceAndMustWaitForPlay() {
        val state = PlayerUiState(animeId = 42, episode = 3, replayNonce = 1)
        val saved = PlayerCheckpoint.capture(42, 3, 10_560, 12_000, 10)
        assertEquals(PlayerStartPlan(10_560, false), PlayerCheckpoint.start(saved, state, 0, true))
        assertEquals(PlayerStartPlan(0, true), PlayerCheckpoint.start(saved, state.copy(episode = 4), 0, true))
        assertEquals(PlayerStartPlan(800, true), PlayerCheckpoint.start(null, state, 800, true))
        assertEquals(PlayerStartPlan(0, false), PlayerCheckpoint.start(null, state, -1, false))
    }

    @Test fun rejectUnrelatedOrFinishedMedia() {
        val saved = PlayerCheckpoint.capture(42, 3, 5_000, 12_000, 10)
        assertNull(PlayerCheckpoint.restore(saved, 44, 3))
        assertNull(PlayerCheckpoint.restore(saved, 42, 4))
        assertNull(PlayerCheckpoint.restore(longArrayOf(42, 3, 0), 42, 3))
        assertNull(PlayerCheckpoint.capture(42, 3, 12_000, 12_000, 0))
        assertNull(PlayerCheckpoint.capture(42, 3, 0, -1, 0))
    }
}

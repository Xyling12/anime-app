package com.anipulse.app.ui.player

import org.junit.Assert.assertEquals
import org.junit.Test

class HoldPlaybackTest {
    @Test
    fun restoresUserSpeedOnReleaseOrInterruption() {
        for (rate in listOf(0.5f, 1f, 1.25f, 1.75f, 2f)) {
            assertEquals(rate, temporaryPlaybackSpeed(rate, false, true), 0f)
            assertEquals(2f, temporaryPlaybackSpeed(rate, true, true), 0f)
            assertEquals(rate, temporaryPlaybackSpeed(rate, true, false), 0f)
            assertEquals(rate, temporaryPlaybackSpeed(rate, false, true), 0f)
        }
    }
}

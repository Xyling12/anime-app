package com.anipulse.app.ui.player

import org.junit.Assert.assertEquals
import org.junit.Test

class TvSeekHelperTest {

    @Test
    fun `scales seek step smoothly on D-pad hold`() {
        assertEquals(10_000L, computeTvSeekDeltaMs(1, 0))
        assertEquals(-10_000L, computeTvSeekDeltaMs(-1, 3))
        assertEquals(30_000L, computeTvSeekDeltaMs(1, 4))
        assertEquals(-30_000L, computeTvSeekDeltaMs(-1, 11))
        assertEquals(60_000L, computeTvSeekDeltaMs(1, 12))
        assertEquals(-60_000L, computeTvSeekDeltaMs(-1, 25))
    }
}

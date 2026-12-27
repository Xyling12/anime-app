package com.anipulse.app.ui.player

import org.junit.Assert.assertEquals
import org.junit.Test

class PlayerPipSupportTest {
    @Test
    fun resolvePipAspectRatio_keepsStandardRatios() {
        assertEquals(1920 to 1080, resolvePipAspectRatioPair(1920, 1080))
        assertEquals(1440 to 1080, resolvePipAspectRatioPair(1440, 1080))
    }

    @Test
    fun resolvePipAspectRatio_clampsExtremeRatios() {
        assertEquals(238 to 100, resolvePipAspectRatioPair(3840, 1000))
        assertEquals(42 to 100, resolvePipAspectRatioPair(400, 1200))
    }

    @Test
    fun resolvePipAspectRatio_fallsBackTo16x9OnInvalidSize() {
        assertEquals(16 to 9, resolvePipAspectRatioPair(0, 0))
        assertEquals(16 to 9, resolvePipAspectRatioPair(-1, 720))
    }
}

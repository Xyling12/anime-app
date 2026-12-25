package com.anipulse.app.ui.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class PosterRequestsTest {

    @Test
    fun constrainedDeviceCapsPosterDimensionsRegardlessOfDensity() {
        val (w, h) = computePosterTargetSize(
            widthPx = 480,
            heightPx = 720,
            density = 3.5f,
            preferFull = true,
            constrained = true,
        )
        assertEquals(320, w)
        assertEquals(480, h)
    }

    @Test
    fun highDensityPhoneScalesLibraryAndHeroPostersCrisply() {
        val (libW, libH) = computePosterTargetSize(
            widthPx = 260,
            heightPx = 340,
            density = 3.5f,
            preferFull = false,
            constrained = false,
        )
        assertEquals(390, libW)
        assertEquals(510, libH)

        val (heroW, heroH) = computePosterTargetSize(
            widthPx = 480,
            heightPx = 720,
            density = 3.5f,
            preferFull = true,
            constrained = false,
        )
        assertEquals(640, heroW)
        assertEquals(960, heroH)
    }

    @Test
    fun cacheKeysSeparateThumbsAndFull() {
        val thumbKey = posterMemoryCacheKey(42L, 120, 170, effectiveFull = false)
        val libraryKey = posterMemoryCacheKey(42L, 390, 510, effectiveFull = false)
        val fullKey = posterMemoryCacheKey(42L, 480, 720, effectiveFull = true)

        assertEquals("poster_42_128x192_p", thumbKey)
        assertEquals("poster_42_416x512_p", libraryKey)
        assertEquals("poster_42_480x736_f", fullKey)
        assertNotEquals(thumbKey, libraryKey)
        assertNotEquals(libraryKey, fullKey)
        assertNotEquals(thumbKey, fullKey)
    }
}

package com.anipulse.app.ui.profile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileImageSizingTest {
    @Test
    fun panoramaDoesNotDecodeAllThirtyTwoMegapixels() {
        for (target in listOf(1024, 1920)) {
            assertEquals(4, profileImageSampleSize(16_000, 2_000, target))
            assertEquals(4, profileImageSampleSize(2_000, 16_000, target))
            assertEquals(1, profileImageSampleSize(960, 320, target))
            assertEquals(1, profileImageSampleSize(256, 512, target))
        }
    }

    @Test
    fun bothRoundedDimensionsStayWithinBudgetForOddSizesAndLargeMetadata() {
        for (width in listOf(1, 2001, 4096, 4097, 8193, Int.MAX_VALUE)) {
            for (height in listOf(256, 3001, 8191, Int.MAX_VALUE)) {
                val sample = profileImageSampleSize(width, height, 1920)
                assertTrue(sample > 0 && (sample and (sample - 1)) == 0)
                val w = 1L + (width - 1) / sample
                val h = 1L + (height - 1) / sample
                assertTrue(w <= 4096 && h <= 4096)
                assertTrue(w * h <= 4_194_304)
            }
        }
    }

    private class Frame {
        var recycled = false
        fun recycle() { check(!recycled); recycled = true }
    }

    @Test
    fun exactSizeCropIsStillReadableAtCompression() {
        val source = Frame()
        val crop = Frame()
        val scaled = scaleProfileCrop(source, crop, Frame::recycle) { it }
        assertSame(crop, scaled)
        assertFalse(scaled.recycled)
        assertFalse(source.recycled)
        scaled.recycle()
    }

    @Test
    fun releaseOnlyIntermediateFrameEvenWhenScalingFails() {
        val source = Frame()
        val crop = Frame()
        val scaled = scaleProfileCrop(source, crop, Frame::recycle) { Frame() }
        assertFalse(scaled.recycled)
        assertTrue(crop.recycled)
        scaleProfileCrop(source, source, Frame::recycle) { Frame() }
        assertFalse(source.recycled)
        val failedCrop = Frame()
        val result = runCatching {
            scaleProfileCrop(source, failedCrop, Frame::recycle) { error("decode") }
        }
        assertTrue(result.isFailure)
        assertTrue(failedCrop.recycled)
        assertFalse(source.recycled)
    }
}

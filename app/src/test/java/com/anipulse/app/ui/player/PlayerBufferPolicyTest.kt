package com.anipulse.app.ui.player

import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.ui.common.formatShikimoriScore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerBufferPolicyTest {

    @Test
    fun constrained32BitAnd2GbDevicesUseTightestBufferCap() {
        val abi32 = PlayerBufferPolicy.compute(memoryClassMb = 256, isLowRamDevice = false, is32Bit = true)
        assertEquals(10_000, abi32.minBufferMs)
        assertEquals(24_000, abi32.maxBufferMs)
        assertEquals(14 * 1024 * 1024, abi32.targetBufferBytes)
        assertFalse(abi32.prioritizeTimeOverSizeThresholds)

        val twoGb = PlayerBufferPolicy.compute(
            memoryClassMb = 256,
            isLowRamDevice = false,
            is32Bit = false,
            totalRamBytes = 2L * 1024 * 1024 * 1024,
        )
        assertEquals(abi32, twoGb)
    }

    @Test
    fun lowRamAnd32BitTvUseStrictBufferCap() {
        val tvBox = PlayerBufferPolicy.compute(memoryClassMb = 160, isLowRamDevice = false)
        assertEquals(15_000, tvBox.minBufferMs)
        assertEquals(30_000, tvBox.maxBufferMs)
        assertEquals(20 * 1024 * 1024, tvBox.targetBufferBytes)
        assertFalse(tvBox.prioritizeTimeOverSizeThresholds)

        val lowRam = PlayerBufferPolicy.compute(memoryClassMb = 512, isLowRamDevice = true)
        assertEquals(tvBox, lowRam)
    }

    @Test
    fun standardAndHighMemoryProfilesPreserveInvariants() {
        val std = PlayerBufferPolicy.compute(memoryClassMb = 256, isLowRamDevice = false)
        val high = PlayerBufferPolicy.compute(memoryClassMb = 512, isLowRamDevice = false)

        for (cfg in listOf(std, high)) {
            assertTrue(cfg.bufferForPlaybackMs <= cfg.bufferForPlaybackAfterRebufferMs)
            assertTrue(cfg.bufferForPlaybackAfterRebufferMs <= cfg.minBufferMs)
            assertTrue(cfg.minBufferMs <= cfg.maxBufferMs)
            assertTrue(cfg.targetBufferBytes > 0)
            assertFalse(cfg.prioritizeTimeOverSizeThresholds)
        }
        assertTrue(std.targetBufferBytes < high.targetBufferBytes)
        assertTrue(std.maxBufferMs < high.maxBufferMs)
    }

    @Test
    fun formatShikimoriScoreNormalizesTrailingZerosAndRejectsInvalid() {
        assertEquals("8.72", formatShikimoriScore("8.720000000"))
        assertEquals("8.70", formatShikimoriScore("8.7"))
        assertEquals("9.09", formatShikimoriScore(" 9.090000 "))
        assertNull(formatShikimoriScore("0.0"))
        assertNull(formatShikimoriScore("0.000000000"))
        assertNull(formatShikimoriScore(null))
        assertNull(formatShikimoriScore("not-a-number"))
        assertNull(formatShikimoriScore("12.5"))
    }

    @Test
    fun downloadQualitySelectionSupports360AndFallbacks() {
        val stream = EpisodeStream(
            byQuality = mapOf(
                360 to "https://cdn.example/360.m3u8",
                480 to "https://cdn.example/480.m3u8",
                720 to "https://cdn.example/720.m3u8",
                1080 to "https://cdn.example/1080.m3u8",
            ),
        )
        assertEquals(360, stream.pickQuality(360))
        assertEquals(480, stream.pickQuality(480))
        assertEquals(720, stream.pickQuality(720))
        assertEquals(1080, stream.pickQuality(1080))

        val hdOnly = EpisodeStream(byQuality = mapOf(480 to "https://cdn.example/480.m3u8", 720 to "https://cdn.example/720.m3u8"))
        assertEquals(480, hdOnly.pickQuality(360))
    }
}

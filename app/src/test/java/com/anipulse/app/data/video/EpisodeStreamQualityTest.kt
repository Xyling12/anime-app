package com.anipulse.app.data.video

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class EpisodeStreamQualityTest {

    private val fullStream = EpisodeStream(
        byQuality = mapOf(
            360 to "https://cdn.example/360.m3u8",
            480 to "https://cdn.example/480.m3u8",
            720 to "https://cdn.example/720.m3u8",
            1080 to "https://cdn.example/1080.m3u8",
        )
    )

    @Test
    fun `auto quality picks best up to 720p on mobile and 1080p when preferFullHd is enabled`() {
        assertEquals(720, fullStream.pickQuality(0))
        assertEquals(1080, fullStream.pickQuality(0, preferFullHd = true))
        assertEquals(480, EpisodeStream(mapOf(480 to "u1", 1080 to "u2")).pickQuality(0))
        assertEquals(1080, EpisodeStream(mapOf(480 to "u1", 1080 to "u2")).pickQuality(0, preferFullHd = true))
        assertEquals(1080, EpisodeStream(mapOf(1080 to "u1")).pickQuality(0))
    }

    @Test
    fun `explicit quality matches exact or closest lower then higher`() {
        assertEquals(1080, fullStream.pickQuality(1080))
        assertEquals(480, fullStream.pickQuality(480))
        assertEquals(720, EpisodeStream(mapOf(480 to "u1", 720 to "u2")).pickQuality(1080))
        assertEquals(720, EpisodeStream(mapOf(720 to "u1", 1080 to "u2")).pickQuality(480))
    }

    @Test
    fun `empty stream returns null`() {
        assertNull(EpisodeStream().pickQuality(0))
        assertNull(EpisodeStream().pickQuality(1080))
    }
}

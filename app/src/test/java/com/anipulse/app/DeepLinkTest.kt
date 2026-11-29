package com.anipulse.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeepLinkTest {

    @Test
    fun `parses anime and watch paths with or without slug`() {
        assertEquals(14719L, parseAnimeDeepLinkId("/anime/14719"))
        assertEquals(14719L, parseAnimeDeepLinkId("/anime/14719/"))
        assertEquals(14719L, parseAnimeDeepLinkId("/anime/14719-jojo-no-kimyou-na-bouken"))
        assertEquals(14719L, parseAnimeDeepLinkId("/anime/14719/seriya/5"))
        assertEquals(5114L, parseAnimeDeepLinkId("/watch/5114/12"))
    }

    @Test
    fun `rejects non-anime paths and invalid ids`() {
        assertNull(parseAnimeDeepLinkId(null))
        assertNull(parseAnimeDeepLinkId(""))
        assertNull(parseAnimeDeepLinkId("/"))
        assertNull(parseAnimeDeepLinkId("/auth/android-callback"))
        assertNull(parseAnimeDeepLinkId("/catalog/zhanr/action"))
        assertNull(parseAnimeDeepLinkId("/anime/0"))
        assertNull(parseAnimeDeepLinkId("/anime/not-a-number"))
    }
}

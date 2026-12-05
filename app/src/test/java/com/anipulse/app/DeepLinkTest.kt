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
    fun `parses optional episode from seriya and watch deep links`() {
        assertEquals(AnimeDeepLink(14719L, null), parseAnimeDeepLink("/anime/14719"))
        assertEquals(AnimeDeepLink(14719L, 5), parseAnimeDeepLink("/anime/14719/seriya/5"))
        assertEquals(AnimeDeepLink(14719L, 7), parseAnimeDeepLink("/anime/14719-jojo/seriya/7"))
        assertEquals(AnimeDeepLink(5114L, 12), parseAnimeDeepLink("/watch/5114/12"))
        assertEquals(AnimeDeepLink(5114L, null), parseAnimeDeepLink("/watch/5114"))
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

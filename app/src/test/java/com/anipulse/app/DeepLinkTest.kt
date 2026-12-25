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

    @Test
    fun `validates trusted App Link origin strictly`() {
        org.junit.Assert.assertTrue(isTrustedAppLinkOrigin("https", "anipulsetv.ru", null, -1))
        org.junit.Assert.assertTrue(isTrustedAppLinkOrigin("https", "anipulsetv.ru", "", 443))
        org.junit.Assert.assertFalse(isTrustedAppLinkOrigin("http", "anipulsetv.ru", null, -1))
        org.junit.Assert.assertFalse(isTrustedAppLinkOrigin("https", "evil.example", null, -1))
        org.junit.Assert.assertFalse(isTrustedAppLinkOrigin("https", "anipulsetv.ru", "attacker", -1))
        org.junit.Assert.assertFalse(isTrustedAppLinkOrigin("https", "anipulsetv.ru", null, 8443))
        org.junit.Assert.assertFalse(isTrustedAppLinkOrigin("https", "anipulsetv.ru", null, 8080))
    }

    @Test
    fun `validates OAuth callback code length and base64url characters`() {
        org.junit.Assert.assertTrue(isValidOAuthCode("a".repeat(40)))
        org.junit.Assert.assertTrue(isValidOAuthCode("AZaz09_-".repeat(6)))
        org.junit.Assert.assertFalse(isValidOAuthCode(null))
        org.junit.Assert.assertFalse(isValidOAuthCode(""))
        org.junit.Assert.assertFalse(isValidOAuthCode("a".repeat(39)))
        org.junit.Assert.assertFalse(isValidOAuthCode("a".repeat(129)))
        org.junit.Assert.assertFalse(isValidOAuthCode("a".repeat(20) + " " + "b".repeat(20)))
        org.junit.Assert.assertFalse(isValidOAuthCode("a".repeat(20) + "+" + "b".repeat(20)))
        org.junit.Assert.assertFalse(isValidOAuthCode("a".repeat(20) + "/" + "b".repeat(20)))
    }

    @Test
    fun `parses and validates Watch Party room query on watch deep links only`() {
        assertEquals(
            AnimeDeepLink(5114L, 12, "AB23CD"),
            parseAnimeDeepLink("/watch/5114/12", "ab23cd"),
        )
        assertEquals(
            AnimeDeepLink(5114L, 1, "HJKM92"),
            parseAnimeDeepLink("/watch/5114", " HJKM92 "),
        )
        // На /anime/* параметр ?room= игнорируется; невалидные символы (0/1/I/O) и длина != 6 отбрасываются.
        assertEquals(AnimeDeepLink(5114L, 12, null), parseAnimeDeepLink("/anime/5114/seriya/12", "AB23CD"))
        assertEquals(AnimeDeepLink(5114L, 12, null), parseAnimeDeepLink("/watch/5114/12", "0O1IAB"))
        assertEquals(AnimeDeepLink(5114L, 12, null), parseAnimeDeepLink("/watch/5114/12", "SHORT"))
        assertNull(parseAnimeDeepLink("/watch/0/1", "AB23CD"))
        assertNull(parseWatchRoomCode(null))
        assertNull(parseWatchRoomCode("ABC123"))
        assertNull(parseWatchRoomCode("AB23C!"))
        assertEquals("AB23CD", parseWatchRoomCode("AB23CD\n"))
        assertEquals("ZXCV89", parseWatchRoomCode("zxcv89"))
    }
}

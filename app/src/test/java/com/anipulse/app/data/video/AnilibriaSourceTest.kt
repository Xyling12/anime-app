package com.anipulse.app.data.video

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AnilibriaSourceTest {

    @Test
    fun `matches exact normalized titles`() {
        assertTrue(anilibriaNamesMatch("naruto", "naruto"))
        assertTrue(anilibriaNamesMatch("jujutsukaisen2", "jujutsukaisen2"))
    }

    @Test
    fun `rejects sequel or spinoff substring false positives`() {
        assertFalse(anilibriaNamesMatch("naruto", "narutoshippuuden"))
        assertFalse(anilibriaNamesMatch("bleach", "bleachthousandyearbloodwar"))
        assertFalse(anilibriaNamesMatch("shingekinokyojin", "shingekinokyojin2"))
        assertFalse(anilibriaNamesMatch("jujutsukaisen", "jujutsukaisen0movie"))
        assertFalse(anilibriaNamesMatch("", "naruto"))
    }

    @Test
    fun `accepts close title variation with matching season digits`() {
        assertTrue(anilibriaNamesMatch("kimetsunoyaiba", "kimetsunoyaibatv"))
    }

    @Test
    fun `dub displayLabel includes 1080p badge and episode count when present`() {
        val fhd = Dub(
            id = "anilibria:9542",
            source = VideoSourceType.ANILIBRIA,
            title = "AniLibria",
            type = DubType.VOICE,
            episodesCount = 28,
            ref = "9542",
            has1080 = true,
        )
        org.junit.Assert.assertEquals("AniLibria · 1080p · 28 сер.", fhd.displayLabel())
    }

    @Test
    fun `mergeRepositoryDubs deduplicates Kodik AniLiberty voice while keeping subtitles and fallback`() {
        val al = Dub("anilibria:10290", VideoSourceType.ANILIBRIA, "AniLibria", DubType.VOICE, 12, "10290", has1080 = true)
        val kodikLiberty = Dub("kodik:21:voice:aniliberty", VideoSourceType.KODIK, "AniLiberty", DubType.VOICE, 14, "//k1")
        val kodikSub = Dub("kodik:21:sub:anilibria", VideoSourceType.KODIK, "AniLibria (суб)", DubType.SUB, 14, "//k2")
        val kodikAnidub = Dub("kodik:21:voice:anidub", VideoSourceType.KODIK, "AniDUB", DubType.VOICE, 14, "//k3")

        val merged = mergeRepositoryDubs(listOf(al), listOf(kodikAnidub, kodikLiberty, kodikSub))
        org.junit.Assert.assertEquals(listOf("anilibria:10290", "kodik:21:voice:anidub", "kodik:21:sub:anilibria"), merged.dubs.map { it.id })
        org.junit.Assert.assertEquals(14, merged.dubs.first().episodesCount)
        org.junit.Assert.assertEquals(kodikLiberty, merged.fallbacks["anilibria:10290"])
    }

    @Test
    fun `sanitizeAnilibriaSkip enforces opening and ending bounds`() {
        org.junit.Assert.assertNull(sanitizeAnilibriaSkip(0, 10, isOpening = true)) // < 25s
        org.junit.Assert.assertNull(sanitizeAnilibriaSkip(0, 300, isOpening = true)) // > 240s
        org.junit.Assert.assertNull(sanitizeAnilibriaSkip(null, 90, isOpening = true))
        org.junit.Assert.assertEquals(Skip(80, 170), sanitizeAnilibriaSkip(80, 170, isOpening = true))

        org.junit.Assert.assertNull(sanitizeAnilibriaSkip(0, 90, isOpening = false)) // start == 0
        org.junit.Assert.assertNull(sanitizeAnilibriaSkip(1300, 1305, isOpening = false)) // < 10s
        org.junit.Assert.assertNull(sanitizeAnilibriaSkip(1000, 1400, isOpening = false)) // > 300s
        org.junit.Assert.assertEquals(Skip(1320, 1410), sanitizeAnilibriaSkip(1320, 1410, isOpening = false))
    }
}

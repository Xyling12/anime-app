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
}

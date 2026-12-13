package com.anipulse.app.ui.title

import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.data.video.VideoSourceType
import org.junit.Assert.assertEquals
import org.junit.Test

class DubOrderingTest {

    private val dubs = listOf(
        Dub("anilibria:1", VideoSourceType.ANILIBRIA, "AniLibria", DubType.VOICE, 12, "1"),
        Dub("kodik:1:voice:anidub", VideoSourceType.KODIK, "AniDUB", DubType.VOICE, 12, "//a"),
        Dub("kodik:1:sub:crunchyroll", VideoSourceType.KODIK, "Crunchyroll (суб)", DubType.SUB, 12, "//b"),
        Dub("kodik:1:sub:anilibria", VideoSourceType.KODIK, "AniLibria (суб)", DubType.SUB, 12, "//c"),
    )

    @Test
    fun `puts subtitles first when user prefers subtitles on a new anime`() {
        val ordered = orderDubsForUser(dubs, lastDubId = null, preferredDubType = "sub")
        assertEquals(DubType.SUB, ordered[0].type)
        assertEquals("Crunchyroll (суб)", ordered[0].title)
        assertEquals(DubType.SUB, ordered[1].type)
        assertEquals(DubType.VOICE, ordered[2].type)
    }

    @Test
    fun `keeps voices first when user prefers voice`() {
        val ordered = orderDubsForUser(dubs, lastDubId = null, preferredDubType = "voice")
        assertEquals("AniLibria", ordered[0].title)
        assertEquals("AniDUB", ordered[1].title)
    }

    @Test
    fun `prioritizes last watched dub by id or case-insensitive title over default type`() {
        val byId = orderDubsForUser(dubs, lastDubId = "kodik:1:sub:anilibria", preferredDubType = "voice")
        assertEquals("AniLibria (суб)", byId.first().title)

        val byTitle = orderDubsForUser(dubs, lastDubId = "anidub", preferredDubType = "sub")
        assertEquals("AniDUB", byTitle.first().title)
        assertEquals(DubType.SUB, byTitle[1].type)
    }

    @Test
    fun `upgrades legacy Kodik AniLiberty or AniLibria voice lastDubId to native 1080p AniLibria`() {
        val mixed = listOf(
            Dub("kodik:1:voice:anidub", VideoSourceType.KODIK, "AniDUB", DubType.VOICE, 12, "//a"),
            Dub("anilibria:99", VideoSourceType.ANILIBRIA, "AniLibria", DubType.VOICE, 12, "99", has1080 = true),
            Dub("kodik:1:sub:anilibria", VideoSourceType.KODIK, "AniLibria (суб)", DubType.SUB, 12, "//c"),
        )
        val fromLiberty = orderDubsForUser(mixed, lastDubId = "kodik:1:voice:aniliberty", preferredDubType = "voice")
        assertEquals("anilibria:99", fromLiberty.first().id)

        val defaultVoice = orderDubsForUser(mixed, lastDubId = null, preferredDubType = "voice")
        assertEquals("anilibria:99", defaultVoice.first().id)
    }
}

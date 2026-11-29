package com.anipulse.app.data.video

import org.junit.Assert.assertEquals
import org.junit.Test

class KodikSourceTest {

    @Test
    fun `parses subtitles type and cleans dot-Subtitles suffix`() {
        val raw = """
            [
              {"title": "AniLibria.TV", "type": "voice", "link": "//kodikplayer.com/serial/1/a/720p"},
              {"title": "AniLibria.Subtitles", "type": "subtitles", "link": "//kodikplayer.com/serial/2/b/720p"},
              {"title": "Anku &amp; mutagenb.Subtitles", "type": "subtitles", "link": "//kodikplayer.com/serial/3/c/720p"},
              {"title": "Crunchyroll", "type": "sub", "link": "//kodikplayer.com/serial/4/d/720p"}
            ]
        """.trimIndent()

        val dubs = parseKodikDubs(14719L, raw)

        assertEquals(4, dubs.size)
        assertEquals(DubType.VOICE, dubs[0].type)
        assertEquals("AniLibria.TV", dubs[0].title)

        assertEquals(DubType.SUB, dubs[1].type)
        assertEquals("AniLibria (суб)", dubs[1].title)

        assertEquals(DubType.SUB, dubs[2].type)
        assertEquals("Anku & mutagenb (суб)", dubs[2].title)

        assertEquals(DubType.SUB, dubs[3].type)
        assertEquals("Crunchyroll (суб)", dubs[3].title)
    }

    @Test
    fun `generates deterministic non-positional dub ids across reordering`() {
        val firstOrder = """
            [
              {"title": "AniLibria.TV", "type": "voice", "link": "//kodikplayer.com/serial/1/a/720p"},
              {"title": "AniDUB", "type": "voice", "link": "//kodikplayer.com/serial/2/b/720p"},
              {"title": "AniLibria.Subtitles", "type": "subtitles", "link": "//kodikplayer.com/serial/3/c/720p"}
            ]
        """.trimIndent()
        val reordered = """
            [
              {"title": "AniDUB", "type": "voice", "link": "//kodikplayer.com/serial/2/b/720p"},
              {"title": "AniLibria.Subtitles", "type": "subtitles", "link": "//kodikplayer.com/serial/3/c/720p"},
              {"title": "AniLibria.TV", "type": "voice", "link": "//kodikplayer.com/serial/1/a/720p"}
            ]
        """.trimIndent()

        val first = parseKodikDubs(14719L, firstOrder).associateBy { it.title }
        val second = parseKodikDubs(14719L, reordered).associateBy { it.title }

        assertEquals(first["AniLibria.TV"]?.id, second["AniLibria.TV"]?.id)
        assertEquals(first["AniDUB"]?.id, second["AniDUB"]?.id)
        assertEquals(first["AniLibria (суб)"]?.id, second["AniLibria (суб)"]?.id)
        assertEquals(3, first.values.map { it.id }.toSet().size)
    }

    @Test
    fun `disambiguates duplicate dub titles with unique suffix`() {
        val raw = """
            [
              {"title": "AniDUB", "type": "voice", "link": "//kodikplayer.com/serial/1/a/720p"},
              {"title": "AniDUB", "type": "voice", "link": "//kodikplayer.com/serial/2/b/720p"}
            ]
        """.trimIndent()

        val dubs = parseKodikDubs(42L, raw)
        assertEquals(2, dubs.size)
        assertEquals("kodik:42:voice:anidub", dubs[0].id)
        assertEquals("kodik:42:voice:anidub:2", dubs[1].id)
    }
}

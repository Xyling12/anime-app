package com.anipulse.app.data.shikimori

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class ShikimoriModelsTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun animeDetailsParsesNullElementInEnglishArray() {
        val raw = """
            {
              "id": 42310,
              "name": "Cyberpunk: Edgerunners",
              "russian": "Киберпанк: Бегущие по краю",
              "episodes": 10,
              "episodes_aired": 6,
              "english": [null],
              "japanese": ["サイバーパンク エッジランナーズ"]
            }
        """.trimIndent()
        val parsed = json.decodeFromString<ShikiAnimeDetails>(raw)
        assertEquals(42310L, parsed.id)
        assertEquals("Киберпанк: Бегущие по краю", parsed.russian)
        assertEquals(listOf<String?>(null), parsed.english)
    }
}

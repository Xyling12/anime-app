package com.anipulse.app

import com.anipulse.app.data.video.Skip
import com.anipulse.app.data.video.parseAniSkipTimes
import com.anipulse.app.data.video.trimRecapAgainstOpening
import com.anipulse.app.ui.player.formatPlaybackSpeed
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SkipValidationTest {

    @Test
    fun `isValidInterval rejects empty and reversed ranges`() {
        assertFalse(Skip(0, 0).isValidInterval())
        assertFalse(Skip(-5, 10).isValidInterval())
        assertFalse(Skip(90, 90).isValidInterval())
        assertFalse(Skip(100, 80).isValidInterval())

        assertTrue(Skip(0, 90).isValidInterval())
        assertTrue(Skip(80, 170).isValidInterval())
    }

    @Test
    fun `isValidEnding rejects early and zero endings`() {
        val twentyFourMinMs = 1_420_000L

        assertFalse(Skip(0, 0).isValidEnding(twentyFourMinMs))
        assertFalse(Skip(0, 90).isValidEnding(twentyFourMinMs))
        // Реальный кейс из AniSkip (Mushoku Tensei S2 Ep 1): титры 4..94с при длине 1420с.
        assertFalse(Skip(4, 94).isValidEnding(twentyFourMinMs))
        assertFalse(Skip(500, 590).isValidEnding(twentyFourMinMs))
        // Реальный кейс из AniSkip (One Piece Ep 1): ложный ED в середине серии 866..956с из 1478с (58%).
        assertFalse(Skip(866, 956).isValidEnding(1_478_000L))
        // До загрузки длительности видео кнопка не должна появляться.
        assertFalse(Skip(1325, 1415).isValidEnding(0L))
        // Граница за пределами длины серии.
        assertFalse(Skip(1500, 1590).isValidEnding(twentyFourMinMs))

        assertTrue(Skip(1325, 1415).isValidEnding(twentyFourMinMs))
        // Короткая 3-минутная серия.
        assertTrue(Skip(140, 175).isValidEnding(180_000L))
    }

    @Test
    fun `isValidOpening and isValidRecap enforce real bounds and suppress episode 1 recap`() {
        val epLenMs = 1_450_000L

        assertFalse(Skip(0, 5).isValidOpening(epLenMs)) // < 25с — логотип/помеха
        assertFalse(Skip(0, 11).isValidOpening(epLenMs)) // 11с титровая заставка (Mushoku S2 ep1)
        assertFalse(Skip(0, 300).isValidOpening(epLenMs)) // > 240с — не опенинг
        assertTrue(Skip(0, 51).isValidOpening(750_000L)) // 12-мин сериал (Aho Girl)
        assertTrue(Skip(638, 728).isValidOpening(epLenMs)) // Врата Штейна сер. 1

        // 1-я серия: повтор запрещён даже если в AniSkip отмечено лорное вступление (Чёрный клевер сер. 1).
        assertFalse(Skip(0, 103).isValidRecap(epLenMs, episode = 1))
        // 2-я серия: реальный повтор Чёрного клевера 0..164с проходит проверку.
        assertTrue(Skip(0, 164).isValidRecap(epLenMs, episode = 2))
        // Слишком короткий (< 15с) или слишком поздний повтор отклоняется.
        assertFalse(Skip(0, 10).isValidRecap(epLenMs, episode = 2))
        assertFalse(Skip(900, 960).isValidRecap(epLenMs, episode = 2))
    }

    @Test
    fun `parseAniSkipTimes filters early ending, episode 1 recap, mismatched cuts and picks closest length`() {
        val earlyEdJson = """
            {
              "found": true,
              "results": [
                {"interval":{"startTime":0,"endTime":11},"skipType":"op","episodeLength":1422},
                {"interval":{"startTime":4.688,"endTime":94.688},"skipType":"ed","episodeLength":1419.8}
              ]
            }
        """.trimIndent()

        val r1 = parseAniSkipTimes(earlyEdJson, episode = 1, durationSec = 1422)
        // 0..11с — короткая титровая заставка, не полноценный опенинг; ранний ED 4..94с отброшен.
        assertNull(r1.opening)
        assertNull(r1.ending)
        assertNull(r1.recap)

        val normalJson = """
            {
              "found": true,
              "results": [
                {"interval":{"startTime":62,"endTime":152.2},"skipType":"op","episodeLength":1420.086},
                {"interval":{"startTime":1323,"endTime":1415},"skipType":"ed","episodeLength":1422}
              ]
            }
        """.trimIndent()

        val r2 = parseAniSkipTimes(normalJson, episode = 2, durationSec = 1422)
        assertEquals(Skip(62, 152), r2.opening)
        assertEquals(Skip(1323, 1415), r2.ending)
        assertNull(r2.recap)

        val fallbackSecondEdJson = """
            {
              "found": true,
              "results": [
                {"interval":{"startTime":5,"endTime":95},"skipType":"ed","episodeLength":1420},
                {"interval":{"startTime":1325,"endTime":1415},"skipType":"ed","episodeLength":1420}
              ]
            }
        """.trimIndent()

        val r3 = parseAniSkipTimes(fallbackSecondEdJson, episode = 2, durationSec = 1420)
        assertEquals(Skip(1325, 1415), r3.ending)

        // Чёрный клевер сер. 1 vs сер. 2 + выбор ближайшей нарезки по длительности.
        val blackCloverJson = """
            {
              "found": true,
              "results": [
                {"interval":{"startTime":173.9,"endTime":263.9},"skipType":"op","episodeLength":1429.9},
                {"interval":{"startTime":180.7,"endTime":270.7},"skipType":"op","episodeLength":1448.0},
                {"interval":{"startTime":0,"endTime":164},"skipType":"recap","episodeLength":1449.0},
                {"interval":{"startTime":1335.4,"endTime":1425.4},"skipType":"ed","episodeLength":1449.0}
              ]
            }
        """.trimIndent()

        val bcEp1 = parseAniSkipTimes(blackCloverJson, episode = 1, durationSec = 1450)
        assertEquals(Skip(180, 270), bcEp1.opening)
        assertNull(bcEp1.recap)

        val bcEp2 = parseAniSkipTimes(blackCloverJson, episode = 2, durationSec = 1450)
        assertEquals(Skip(180, 270), bcEp2.opening)
        assertEquals(Skip(0, 164), bcEp2.recap)
        assertEquals(Skip(1335, 1425), bcEp2.ending)

        // Чужая нарезка (расхождение > 90с, напр. 2800с спешл vs 1430с серия) отсеивается.
        val wrongCutJson = """
            {
              "found": true,
              "results": [
                {"interval":{"startTime":100,"endTime":190},"skipType":"op","episodeLength":2800}
              ]
            }
        """.trimIndent()
        assertNull(parseAniSkipTimes(wrongCutJson, episode = 2, durationSec = 1430).opening)

        // Запись с episodeLength=0 НЕ должна перебивать точное совпадение длины серии.
        val zeroLenVsExactJson = """
            {
              "found": true,
              "results": [
                {"interval":{"startTime":10,"endTime":100},"skipType":"op","episodeLength":0},
                {"interval":{"startTime":120,"endTime":210},"skipType":"op","episodeLength":1420}
              ]
            }
        """.trimIndent()
        assertEquals(Skip(120, 210), parseAniSkipTimes(zeroLenVsExactJson, episode = 2, durationSec = 1422).opening)
    }

    @Test
    fun `trimRecapAgainstOpening handles all 3 overlap cases`() {
        val op = Skip(90, 180)
        // 1. Полностью внутри опенинга → null
        assertNull(trimRecapAgainstOpening(Skip(95, 175), op))
        // 2. Начинается до опенинга и перекрывает его старт → обрезается до opening.start
        assertEquals(Skip(0, 90), trimRecapAgainstOpening(Skip(0, 120), op))
        // 2b. Слишком короткий хвост (< 15с) → null
        assertNull(trimRecapAgainstOpening(Skip(80, 120), op))
        // 3. Начинается внутри опенинга и продолжается после него → обрезается от opening.stop
        assertEquals(Skip(180, 240), trimRecapAgainstOpening(Skip(150, 240), op))
        // 3b. Слишком короткий остаток после опенинга (< 15с) → null
        assertNull(trimRecapAgainstOpening(Skip(150, 190), op))
        // Без пересечения → остаётся без изменений
        assertEquals(Skip(0, 80), trimRecapAgainstOpening(Skip(0, 80), op))
    }

    @Test
    fun `formatPlaybackSpeed formats standard and fractional speeds`() {
        assertEquals("0.5x", formatPlaybackSpeed(0.5f))
        assertEquals("0.75x", formatPlaybackSpeed(0.75f))
        assertEquals("1x", formatPlaybackSpeed(1.0f))
        assertEquals("1.25x", formatPlaybackSpeed(1.25f))
        assertEquals("1.5x", formatPlaybackSpeed(1.5f))
        assertEquals("1.75x", formatPlaybackSpeed(1.75f))
        assertEquals("2x", formatPlaybackSpeed(2.0f))
    }
}

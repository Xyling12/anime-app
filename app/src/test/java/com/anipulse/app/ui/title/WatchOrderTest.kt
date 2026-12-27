package com.anipulse.app.ui.title

import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.shikimori.ShikiFranchiseLink
import com.anipulse.app.data.shikimori.ShikiFranchiseNode
import com.anipulse.app.data.shikimori.ShikiFranchiseResponse
import com.anipulse.app.data.shikimori.ShikiRelatedNode
import com.anipulse.app.data.shikimori.franchisePosterUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WatchOrderTest {

    private fun aotLikeGraph(): ShikiFranchiseResponse = ShikiFranchiseResponse(
        nodes = listOf(
            ShikiFranchiseNode(16498, "Атака титанов", year = 2013, kind = "TV Сериал", date = 1365278400),
            ShikiFranchiseNode(25777, "Атака титанов 2", year = 2017, kind = "TV Сериал", date = 1490994000),
            ShikiFranchiseNode(35760, "Атака титанов 3", year = 2018, kind = "TV Сериал", date = 1532293200),
            ShikiFranchiseNode(38524, "Атака титанов 3. Часть 2", year = 2019, kind = "TV Сериал", date = 1556485200),
            ShikiFranchiseNode(40028, "Атака титанов: Финал", year = 2020, kind = "TV Сериал", date = 1607288400),
            ShikiFranchiseNode(48583, "Атака титанов: Финал. Часть 2", year = 2022, kind = "TV Сериал", date = 1641762000),
            ShikiFranchiseNode(51535, "Атака титанов: Финал — Заключительная глава", year = 2023, kind = "TV Спецвыпуск", date = 1677877200),
            // Рекапы (связаны между собой sequel/prequel, но помечены summary/full_story)
            ShikiFranchiseNode(23775, "Атака титанов: Багровые луки и стрелы", year = 2014, kind = "Фильм", date = 1416603600),
            ShikiFranchiseNode(23777, "Атака титанов: Крылья свободы", year = 2015, kind = "Фильм", date = 1435352400),
            ShikiFranchiseNode(42091, "Атака титанов: Хроника", year = 2020, kind = "Фильм", date = 1594933200),
            // Спин-офф сериал
            ShikiFranchiseNode(31374, "Атака! Титаны средней школы", year = 2015, kind = "TV Сериал", date = 1443906000),
            // Шум: клип и реклама
            ShikiFranchiseNode(51618, "Моя война", year = 2022, kind = "Клип", date = 1648933200),
            ShikiFranchiseNode(49739, "Атака титанов x Сникерс", year = 2019, kind = "Реклама", date = 1569877200),
        ),
        links = listOf(
            ShikiFranchiseLink(16498, 25777, "sequel"),
            ShikiFranchiseLink(25777, 16498, "prequel"),
            ShikiFranchiseLink(25777, 35760, "sequel"),
            ShikiFranchiseLink(35760, 25777, "prequel"),
            ShikiFranchiseLink(35760, 38524, "sequel"),
            ShikiFranchiseLink(38524, 35760, "prequel"),
            ShikiFranchiseLink(38524, 40028, "sequel"),
            ShikiFranchiseLink(40028, 38524, "prequel"),
            ShikiFranchiseLink(40028, 48583, "sequel"),
            ShikiFranchiseLink(48583, 40028, "prequel"),
            ShikiFranchiseLink(48583, 51535, "sequel"),
            ShikiFranchiseLink(51535, 48583, "prequel"),
            ShikiFranchiseLink(16498, 23775, "summary"),
            ShikiFranchiseLink(23775, 16498, "parent_story"),
            ShikiFranchiseLink(23775, 23777, "sequel"),
            ShikiFranchiseLink(16498, 23777, "summary"),
            ShikiFranchiseLink(16498, 42091, "summary"),
            ShikiFranchiseLink(42091, 16498, "full_story"),
            ShikiFranchiseLink(16498, 31374, "spin_off"),
            ShikiFranchiseLink(31374, 16498, "parent_story"),
            ShikiFranchiseLink(40028, 51618, "other"),
            ShikiFranchiseLink(16498, 49739, "character"),
        ),
    )

    @Test
    fun aotMainLineIsInvariantBetweenSeason1AndSeason3() {
        val graph = aotLikeGraph()
        val fromS1 = buildWatchOrderFromFranchise(graph, 16498)
        val fromS3 = buildWatchOrderFromFranchise(graph, 35760)

        val expectedIds = listOf(16498L, 25777L, 35760L, 38524L, 40028L, 48583L, 51535L)
        assertEquals(expectedIds, fromS1.main.map { it.id })
        assertEquals(expectedIds, fromS3.main.map { it.id })
        assertEquals(WatchOrderMode.MAIN, fromS1.defaultMode)
        assertEquals(WatchOrderMode.MAIN, fromS3.defaultMode)
        assertTrue(fromS1.hasToggle)

        // Клипы и реклама скрыты в обоих режимах.
        assertFalse(fromS1.all.any { it.id == 51618L || it.id == 49739L })

        // Рекапы и спин-офф есть во «Всех частях» с понятными подписями.
        val chronicle = fromS1.all.first { it.id == 42091L }
        assertEquals("Пересказ", chronicle.roleLabel)
        assertEquals("2020 · Пересказ", chronicle.subtitle)
        assertFalse(chronicle.isMain)

        val juniorHigh = fromS1.all.first { it.id == 31374L }
        assertEquals("Спин-офф", juniorHigh.roleLabel)
        assertFalse(juniorHigh.isMain)

        val s2 = fromS3.main.first { it.id == 25777L }
        assertEquals("2017 · Сериал", s2.subtitle)
    }

    @Test
    fun jjkIncludesPrequelMovieChronologicallyInMainLine() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(40748, "Магическая битва", year = 2020, kind = "TV Сериал", date = 1601672400),
                ShikiFranchiseNode(48561, "Магическая битва 0. Фильм", year = 2021, kind = "Фильм", date = 1640293200),
                ShikiFranchiseNode(51009, "Магическая битва 2", year = 2023, kind = "TV Сериал", date = 1688590800),
                ShikiFranchiseNode(56243, "Магическая битва 2: Рекапы", year = 2023, kind = "TV Спецвыпуск", date = 1691701200),
            ),
            links = listOf(
                ShikiFranchiseLink(48561, 40748, "sequel"),
                ShikiFranchiseLink(40748, 48561, "prequel"),
                ShikiFranchiseLink(40748, 51009, "sequel"),
                ShikiFranchiseLink(51009, 40748, "prequel"),
                ShikiFranchiseLink(40748, 56243, "summary"),
                ShikiFranchiseLink(56243, 40748, "full_story"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 51009)
        assertEquals(listOf(40748L, 48561L, 51009L), order.main.map { it.id })
        assertEquals("2021 · Фильм", order.main[1].subtitle)
        assertTrue(order.hasToggle)
        assertEquals("Пересказ", order.all.first { it.id == 56243L }.roleLabel)
    }

    @Test
    fun mhaRecapBridgingTwoSeasonsIsExcludedWithoutBreakingMainLine() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(49918, "МГА 6", year = 2022, kind = "TV Сериал", date = 1664571600),
                ShikiFranchiseNode(57519, "МГА: Воспоминания", year = 2024, kind = "TV Спецвыпуск", date = 1712350800),
                ShikiFranchiseNode(54789, "МГА 7", year = 2024, kind = "TV Сериал", date = 1714770000),
            ),
            links = listOf(
                ShikiFranchiseLink(49918, 54789, "sequel"),
                ShikiFranchiseLink(54789, 49918, "prequel"),
                ShikiFranchiseLink(49918, 57519, "summary"),
                ShikiFranchiseLink(57519, 49918, "full_story"),
                ShikiFranchiseLink(57519, 54789, "sequel"),
                ShikiFranchiseLink(54789, 57519, "prequel"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 49918)
        assertEquals(listOf(49918L, 54789L), order.main.map { it.id })
        assertEquals(WatchOrderMode.MAIN, order.defaultMode)
        assertEquals("Пересказ", order.all.first { it.id == 57519L }.roleLabel)
    }

    @Test
    fun multiBranchUniverseSelectsCurrentBranch() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                // Большая несвязанная ветка (Chaos;Head / Chaos;Child)
                ShikiFranchiseNode(4975, "Вершина хаоса", year = 2008, kind = "TV Сериал", date = 1223500000),
                ShikiFranchiseNode(30485, "Дитя хаоса", year = 2017, kind = "TV Сериал", date = 1484000000),
                ShikiFranchiseNode(34753, "Дитя хаоса: Эпизод 0", year = 2017, kind = "Спецвыпуск", date = 1484100000),
                ShikiFranchiseNode(35315, "Дитя хаоса: Фильм", year = 2017, kind = "Фильм", date = 1497600000),
                // Ветка Steins;Gate
                ShikiFranchiseNode(9253, "Врата Штейна", year = 2011, kind = "TV Сериал", date = 1302000000),
                ShikiFranchiseNode(10863, "Врата Штейна: Спецвыпуск", year = 2012, kind = "Спецвыпуск", date = 1329900000),
                ShikiFranchiseNode(11577, "Врата Штейна: Фильм", year = 2013, kind = "Фильм", date = 1366400000),
            ),
            links = listOf(
                ShikiFranchiseLink(4975, 30485, "sequel"),
                ShikiFranchiseLink(30485, 34753, "sequel"),
                ShikiFranchiseLink(34753, 35315, "sequel"),
                ShikiFranchiseLink(9253, 10863, "sequel"),
                ShikiFranchiseLink(10863, 11577, "sequel"),
                ShikiFranchiseLink(9253, 4975, "alternative_setting"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 9253)
        assertEquals(listOf(9253L, 10863L, 11577L), order.main.map { it.id })
        assertEquals(WatchOrderMode.MAIN, order.defaultMode)
        assertEquals("Другая версия", order.all.first { it.id == 4975L }.roleLabel)
    }

    @Test
    fun openedRecapOrStandaloneRemakeDefaultsToAllModeWhileKeepingMainLine() {
        val fmabGraph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(121, "Стальной алхимик", year = 2003, kind = "TV Сериал", date = 1065225600),
                ShikiFranchiseNode(430, "Завоеватель Шамбалы", year = 2005, kind = "Фильм", date = 1122076800),
                ShikiFranchiseNode(5114, "Стальной алхимик: Братство", year = 2009, kind = "TV Сериал", date = 1238889600),
            ),
            links = listOf(
                ShikiFranchiseLink(121, 430, "sequel"),
                ShikiFranchiseLink(430, 121, "prequel"),
                ShikiFranchiseLink(5114, 121, "alternative_version"),
                ShikiFranchiseLink(121, 5114, "alternative_version"),
            ),
        )
        val order = buildWatchOrderFromFranchise(fmabGraph, 5114)
        assertEquals(WatchOrderMode.ALL, order.defaultMode)
        assertEquals(listOf(121L, 430L), order.main.map { it.id })
        assertTrue(order.hasToggle)
        assertEquals("Другая версия", order.all.first { it.id == 5114L }.roleLabel)
    }

    @Test
    fun undatedAnnouncementsComeAfterDatedAndFollowSequelOrder() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(59192, "Бесконечный замок 1", year = 2025, kind = "Фильм", date = 1752786000),
                ShikiFranchiseNode(62547, "Бесконечный замок 3", year = null, kind = "Фильм", date = 1798363539),
                ShikiFranchiseNode(62546, "Бесконечный замок 2", year = null, kind = "Фильм", date = 1798363539),
            ),
            links = listOf(
                ShikiFranchiseLink(59192, 62546, "sequel"),
                ShikiFranchiseLink(62546, 59192, "prequel"),
                ShikiFranchiseLink(62546, 62547, "sequel"),
                ShikiFranchiseLink(62547, 62546, "prequel"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 59192)
        assertEquals(listOf(59192L, 62546L, 62547L), order.main.map { it.id })
        assertEquals("Анонс · Фильм", order.main[1].subtitle)
        assertEquals("Анонс · Фильм", order.main[2].subtitle)
    }

    @Test
    fun franchisePosterUrlUpgradesX96AndRejectsMissing() {
        val upgraded = franchisePosterUrl(999999, "https://img.shikiimg.com/system/animes/x96/999999.jpg")
        assertTrue(upgraded.endsWith("/system/animes/preview/999999.jpg"))

        val modern = franchisePosterUrl(63824, "https://img.shikiimg.com/uploads/poster/animes/63824/mini_alt_2x-abc.jpeg")
        assertTrue(modern.endsWith("/uploads/poster/animes/63824/mini_alt_2x-abc.jpeg"))

        val missing = franchisePosterUrl(777777, "https://shikimori.io/assets/globals/missing_x96.jpg")
        assertTrue(missing.endsWith("poster/777777"))

        val empty = franchisePosterUrl(777778, null)
        assertTrue(empty.endsWith("poster/777778"))
    }

    @Test
    fun buildWatchOrderFromRelatedIncludesCurrentAndNormalizesLabels() {
        val current = ShikiAnimeDetails(
            id = 200,
            name = "Second Season",
            russian = "Второй сезон",
            kind = "tv",
            airedOn = "2022-04-01",
        )
        val related = listOf(
            ShikiRelatedNode(
                relation = "summary",
                relationRussian = "Обобщение",
                anime = ShikiAnime(id = 150, name = "Recap", russian = "Фильм-рекап", airedOn = "2021-01-01"),
            ),
            ShikiRelatedNode(
                relation = "side_story",
                relationRussian = "Побочная история",
                anime = ShikiAnime(id = 250, name = "OVA", russian = "Спешл OVA", airedOn = "2023-02-01"),
            ),
        )
        val order = buildWatchOrderFromRelated(current, related)
        assertEquals(listOf(150L, 200L, 250L), order.all.map { it.id })
        assertEquals("Пересказ", order.all[0].roleLabel)
        assertEquals("Сериал", order.all[1].roleLabel)
        assertEquals("Дополнение", order.all[2].roleLabel)
        assertFalse(order.hasToggle)
    }

    @Test
    fun onePieceLikeSingleTvWithSideStoryChainIsNotHijackedBySpecials() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(21, "Ван-Пис", year = 1999, kind = "TV Сериал", date = 940377600),
                ShikiFranchiseNode(57557, "Ван-Пис (ремейк)", year = null, kind = "TV Сериал", date = 1798363500),
                ShikiFranchiseNode(16239, "Спешл Луффи", year = 2012, kind = "Спецвыпуск", date = 1355529600),
                ShikiFranchiseNode(12859, "Ван-Пис: Z", year = 2012, kind = "Фильм", date = 1355529600),
                ShikiFranchiseNode(16468, "Остров мечты", year = 2012, kind = "ONA", date = 1355788800),
            ),
            links = listOf(
                ShikiFranchiseLink(21, 57557, "alternative_version"),
                ShikiFranchiseLink(57557, 21, "alternative_version"),
                ShikiFranchiseLink(21, 16239, "side_story"),
                ShikiFranchiseLink(16239, 21, "parent_story"),
                ShikiFranchiseLink(21, 12859, "side_story"),
                ShikiFranchiseLink(12859, 21, "parent_story"),
                ShikiFranchiseLink(21, 16468, "side_story"),
                ShikiFranchiseLink(16468, 21, "parent_story"),
                ShikiFranchiseLink(16239, 12859, "sequel"),
                ShikiFranchiseLink(12859, 16239, "prequel"),
                ShikiFranchiseLink(12859, 16468, "sequel"),
                ShikiFranchiseLink(16468, 12859, "prequel"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 21)
        assertEquals(WatchOrderMode.MAIN, order.defaultMode)
        assertFalse(order.hasToggle)
        val mainTv = order.main.first { it.id == 21L }
        assertEquals("Сериал", mainTv.roleLabel)
        assertTrue(mainTv.isMain)
    }

    @Test
    fun standaloneFranchiseWithOnlyOneCleanNodeReturnsEmpty() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(22535, "Паразит", year = 2014, kind = "TV Сериал", date = 1412812800),
                ShikiFranchiseNode(99901, "Паразит PV", year = 2014, kind = "Проморолик", date = 1410000000),
            ),
            links = listOf(
                ShikiFranchiseLink(22535, 99901, "other"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 22535)
        assertTrue(order.isEmpty)
    }

    @Test
    fun twoNodeFranchiseWithRecapStillLabelsRecapAsPereskaz() {
        val graph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(31043, "Город, в котором меня нет", year = 2016, kind = "TV Сериал", date = 1452211200),
                ShikiFranchiseNode(35815, "Город, в котором меня нет: Рекапы", year = 2016, kind = "Спецвыпуск", date = 1458864000),
            ),
            links = listOf(
                ShikiFranchiseLink(31043, 35815, "summary"),
                ShikiFranchiseLink(35815, 31043, "full_story"),
            ),
        )
        val order = buildWatchOrderFromFranchise(graph, 31043)
        assertFalse(order.hasToggle)
        assertEquals("Сериал", order.all.first { it.id == 31043L }.roleLabel)
        assertEquals("Пересказ", order.all.first { it.id == 35815L }.roleLabel)
        assertFalse(order.all.first { it.id == 35815L }.isMain)
    }
}

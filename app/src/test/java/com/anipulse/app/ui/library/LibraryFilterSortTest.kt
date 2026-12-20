package com.anipulse.app.ui.library

import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.TimeZone

class LibraryFilterSortTest {

    private val items = listOf(
        Favorite(animeId = 1, title = "Блич", score = "7.9", status = "watching", addedAt = 100L),
        Favorite(animeId = 2, title = "Атака титанов", score = "9.1", status = "completed", addedAt = 300L),
        Favorite(animeId = 3, title = "ДжоДжо", score = "8.7", status = "watching", addedAt = 200L),
    )

    @Test
    fun `filters by status and case-insensitive search query`() {
        val watching = filterAndSortFavorites(items, filter = "watching", query = "", sort = LibrarySort.RECENT)
        assertEquals(listOf(3L, 1L), watching.map { it.animeId })

        val searched = filterAndSortFavorites(items, filter = "all", query = "джо", sort = LibrarySort.RECENT)
        assertEquals(listOf(3L), searched.map { it.animeId })
    }

    @Test
    fun `sorts by recent, score, and title`() {
        assertEquals(
            listOf(2L, 3L, 1L),
            filterAndSortFavorites(items, "all", "", LibrarySort.RECENT).map { it.animeId },
        )
        assertEquals(
            listOf(2L, 3L, 1L),
            filterAndSortFavorites(items, "all", "", LibrarySort.SCORE).map { it.animeId },
        )
        assertEquals(
            listOf(2L, 1L, 3L),
            filterAndSortFavorites(items, "all", "", LibrarySort.TITLE).map { it.animeId },
        )
    }

    @Test
    fun `filters watch history by title, favorite fallback, episode and dub`() {
        val favs = items.associateBy { it.animeId }
        val history = listOf(
            EpisodeProgress(animeId = 1, episode = 5, title = "", dubId = "AniLibria", updatedAt = 500L),
            EpisodeProgress(animeId = 99, episode = 12, title = "Фрирен", dubId = "Студийная Банда", updatedAt = 400L),
        )

        assertEquals(listOf(1L), filterWatchHistory(history, favs, "блич").map { it.animeId })
        assertEquals(listOf(99L), filterWatchHistory(history, favs, "серия 12").map { it.animeId })
        assertEquals(listOf(99L), filterWatchHistory(history, favs, "банда").map { it.animeId })
        assertEquals(listOf(1L, 99L), filterWatchHistory(history, favs, "").map { it.animeId })
    }

    @Test
    fun `groups history timestamps into today, yesterday, week and earlier`() {
        val utc = TimeZone.getTimeZone("UTC")
        // 2026-12-20 15:00:00 UTC
        val now = 1797778800_000L
        assertEquals(HistoryDayGroup.TODAY, historyDayGroup(now - 2 * 3600_000L, now, utc))
        assertEquals(HistoryDayGroup.YESTERDAY, historyDayGroup(now - 24 * 3600_000L, now, utc))
        assertEquals(HistoryDayGroup.WEEK, historyDayGroup(now - 4L * 24 * 3600_000L, now, utc))
        assertEquals(HistoryDayGroup.EARLIER, historyDayGroup(now - 10L * 24 * 3600_000L, now, utc))
        assertEquals(HistoryDayGroup.EARLIER, historyDayGroup(0L, now, utc))
    }

    @Test
    fun `formats episode duration cleanly`() {
        assertEquals("0:00", formatDurationMs(0L))
        assertEquals("18:40", formatDurationMs(1_120_000L))
        assertEquals("1:05:09", formatDurationMs(3_909_000L))
    }
}

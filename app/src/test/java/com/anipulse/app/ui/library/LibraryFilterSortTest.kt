package com.anipulse.app.ui.library

import com.anipulse.app.data.db.Favorite
import org.junit.Assert.assertEquals
import org.junit.Test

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
}

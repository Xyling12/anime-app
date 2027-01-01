package com.anipulse.app.ui.catalog

import com.anipulse.app.data.LocalDataChanges
import com.anipulse.app.data.shikimori.ShikiAnime
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class CatalogSearchTest {
    @Test
    fun expiryHidesSuggestionsAndSignInRestoresOnlySavedSearches() = runTest {
        val sessions = MutableStateFlow(7L)
        val local = LocalDataChanges()
        val saved = listOf("Недавнее")
        val search = CatalogSearch(sessions, local.revisions) {
            if (sessions.value == 8L) emptyList() else saved
        }
        var reloads = 0
        backgroundScope.launch { search.observe { reloads++ } }
        runCurrent()
        val shown = search.state.value.revision
        assertEquals(saved, search.state.value.recentSearches)
        search.state.value = search.state.value.copy(
            searchQuery = "Запрос", searchedQuery = "Запрос", isLoading = true,
            items = listOf(ShikiAnime(id = 1, name = "Выдача")), pulseRatings = mapOf(1L to 4.5),
        )

        sessions.value = 8L
        // До перерисовки старое нажатие уже не может изменить список.
        assertFalse(search.isCurrent(shown))
        search.editHistory(shown) { error("Запись после истечения входа") }
        runCurrent()
        assertEquals(CatalogState(revision = CatalogRevision(8L, 0L)), search.state.value)

        sessions.value = 9L
        runCurrent()
        assertEquals(CatalogState(recentSearches = saved, revision = CatalogRevision(9L, 0L)), search.state.value)
        assertFalse(search.isCurrent(shown))
        assertEquals(2, reloads)
    }

    @Test
    fun profileChangeRejectsOldActionsButPlaybackDoesNotInterruptSearch() = runTest {
        val sessions = MutableStateFlow(1L)
        val local = LocalDataChanges()
        var recent = emptyList<String>()
        val search = CatalogSearch(sessions, local.revisions) { recent }
        backgroundScope.launch { search.observe {} }
        runCurrent()
        val first = search.state.value.revision
        search.state.value = search.state.value.copy(searchQuery = "Запрос")
        search.editHistory(first) {
            assertEquals(1L, it)
            recent = listOf("Запрос")
        }
        local.historyChanged()
        runCurrent()
        assertTrue(search.isCurrent(first))
        assertEquals("Запрос", search.state.value.searchQuery)
        assertEquals(recent, search.state.value.recentSearches)

        recent = listOf("Другой профиль")
        local.accountChanged()
        search.editHistory(first) { error("Очистка другого профиля") }
        runCurrent()
        assertEquals(CatalogState(recentSearches = recent, revision = CatalogRevision(1L, 1L)), search.state.value)
        search.editHistory(first) { error("Повторное действие старой карточки") }
        search.editHistory(search.state.value.revision) { recent = emptyList() }
        assertTrue(search.state.value.recentSearches.isEmpty())
    }
}

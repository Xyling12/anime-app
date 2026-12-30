package com.anipulse.app.data

import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.ui.catalog.CatalogState
import com.anipulse.app.ui.catalog.withoutPrivateData as clearCatalog
import com.anipulse.app.ui.home.HomeState
import com.anipulse.app.ui.home.withoutPrivateData as clearHome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LocalDataChangesTest {
    private val sample = ShikiAnime(id = 1, name = "Тайтл")

    @Test
    fun `смена аккаунта убирает результаты запроса фильтры и историю из каталога`() {
        val state = CatalogState(
            searchQuery = "новый", searchedQuery = "старый", recentSearches = listOf("старый"),
            selectedGenres = setOf(1L), items = listOf(sample), pulseRatings = mapOf(1L to 4.5),
            isLoading = true, page = 2,
        )
        assertEquals(CatalogState(), state.clearCatalog())
    }

    @Test
    fun `смена профиля убирает рекомендации и идентификаторы сохраняя общую витрину`() {
        val state = HomeState(
            meUserId = 42L, meNick = "пример", forYou = listOf(sample),
            pulseRatings = mapOf(1L to 4.5), popular = listOf(sample),
        )
        assertEquals(HomeState(popular = listOf(sample)), state.clearHome())
    }

    @Test
    fun `удаление истории отзывает начатую подборку без смены аккаунта а повторный вход отзывает обе выдачи`() {
        val changes = LocalDataChanges()
        val before = changes.revisions.value
        changes.historyChanged()
        val cleared = changes.revisions.value
        assertEquals(before.account, cleared.account)
        assertNotEquals(before.history, cleared.history)
        changes.accountChanged()
        changes.accountChanged()
        val after = changes.revisions.value
        assertTrue(after.account > cleared.account)
        assertTrue(after.history > cleared.history)
    }
}

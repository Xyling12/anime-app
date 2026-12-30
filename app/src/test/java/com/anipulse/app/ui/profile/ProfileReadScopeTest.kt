package com.anipulse.app.ui.profile

import com.anipulse.app.data.CustomListDto
import com.anipulse.app.data.FamilyProfileDto
import com.anipulse.app.data.MomentItemDto
import com.anipulse.app.data.ProfileAnalyticsDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileReadScopeTest {
    @Test
    fun lateResponseCannotReplaceAnotherSessionOrAReopenedProfile() {
        val request = ProfileReadScope("a", "p_abcd", 1)
        assertTrue(request.accepts(ProfileReadScope("a", "p_abcd", 1)))
        assertFalse(request.accepts(ProfileReadScope(null, "p_abcd", 1)))
        assertFalse(request.accepts(ProfileReadScope("b", "p_abcd", 1)))
        assertFalse(request.accepts(ProfileReadScope("a", "main", 1)))
        assertFalse(request.accepts(ProfileReadScope("a", "p_abcd", 3)))
        assertFalse(request.accepts(request, receivedProfileId = "main"))
        assertEquals("p_abcd", request.query)
        assertNull(ProfileReadScope("a", "main", 1).query)
    }

    @Test
    fun lateLogoutCannotClearAnotherLoginOrGuestDataAfterExplicitLogout() {
        val request = ProfileReadScope("a", "p_abcd", 1)
        assertTrue(request.canFinishLogout(request))
        assertTrue(request.canFinishLogout(ProfileReadScope("a", "main", 2)))
        assertTrue(request.canFinishLogout(ProfileReadScope(null, "p_abcd", 1)))
        assertFalse(request.canFinishLogout(ProfileReadScope("b", "p_abcd", 1)))
        assertFalse(request.canFinishLogout(ProfileReadScope("b", "main", 2)))
        assertFalse(request.canFinishLogout(ProfileReadScope(null, "main", 2)))
    }

    @Test
    fun profileSwitchClearsOnlySlotFieldsBeforeAnyNetworkReply() {
        val state = ProfileState(
            userId = 42, nick = "Synthetic", autoSkipOpening = true,
            familyProfiles = listOf(FamilyProfileDto(), FamilyProfileDto(id = "p_abcd")),
            customLists = listOf(CustomListDto(id = "list")),
            activeProfileId = "p_abcd",
            moments = listOf(MomentItemDto(id = "test")),
            profileAnalytics = ProfileAnalyticsDto(profileId = "p_abcd", totalEpisodes = 7),
            watchedEpisodes = 7, watchTimeMs = 100, startedTitles = 7,
            favoritesCount = 3, watchingTitles = 1, plannedTitles = 1, completedTitles = 1,
        )
        assertSame(state, state.withActiveProfile("p_abcd"))
        val main = state.withActiveProfile("main")
        assertEquals(
            state.copy(
                activeProfileId = "main", moments = emptyList(), profileAnalytics = null,
                watchedEpisodes = 0, watchTimeMs = 0, startedTitles = 0,
                favoritesCount = 0, watchingTitles = 0, plannedTitles = 0, completedTitles = 0,
            ),
            main,
        )
    }
}

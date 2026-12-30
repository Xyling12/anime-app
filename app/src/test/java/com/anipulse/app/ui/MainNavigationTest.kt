package com.anipulse.app.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MainNavigationTest {
    @Test
    fun temporaryStorageTakesPriorityOverExpiredSessionOnRootTabsOnly() {
        for (route in listOf("home", "catalog", "schedule", "library", "profile")) {
            assertEquals(RootNotice.TEMPORARY, rootNotice(route, temporary = true, sessionExpired = true))
            assertEquals(RootNotice.TEMPORARY, rootNotice(route, temporary = true, sessionExpired = false))
            assertEquals(RootNotice.EXPIRED, rootNotice(route, temporary = false, sessionExpired = true))
            assertEquals(RootNotice.NONE, rootNotice(route, temporary = false, sessionExpired = false))
        }
        for (route in listOf("player", "title/{animeId}", null)) {
            assertEquals(RootNotice.NONE, rootNotice(route, temporary = true, sessionExpired = true))
        }
    }

    @Test
    fun mainNavigationStaysVisibleOnAllScreensExceptPlayer() {
        val visibleRoutes = listOf(
            "home",
            "catalog",
            "schedule",
            "library",
            "profile",
            "title/{animeId}?resumeEpisode={resumeEpisode}&roomCode={roomCode}",
            "home_all/{section}",
            "plus_hub?tab={tab}&openSupport={openSupport}",
            null,
        )
        visibleRoutes.forEach { route ->
            assertTrue("Expected main nav visible for route=$route", shouldShowMainNavigation(route))
        }
        assertFalse(shouldShowMainNavigation("player"))
    }

    @Test
    fun isMainTabRouteMatchesOnlyFiveRootTabs() {
        listOf("home", "catalog", "schedule", "library", "profile").forEach { route ->
            assertTrue("Expected root tab for route=$route", isMainTabRoute(route))
        }
        listOf(
            "title/{animeId}?resumeEpisode={resumeEpisode}&roomCode={roomCode}",
            "home_all/{section}",
            "plus_hub?tab={tab}&openSupport={openSupport}",
            "player",
            null,
        ).forEach { route ->
            assertFalse("Expected nested route for route=$route", isMainTabRoute(route))
        }
    }
}

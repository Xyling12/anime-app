package com.anipulse.app.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MainNavigationTest {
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

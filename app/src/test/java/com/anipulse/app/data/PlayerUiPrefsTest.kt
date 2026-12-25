package com.anipulse.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class PlayerUiPrefsTest {

    @Test
    fun formatMilestoneEpisodes_declinesRussianNounsCorrectly() {
        assertEquals("10 серий", PlayerUiPrefs.formatMilestoneEpisodes(1))
        assertEquals("10 серий", PlayerUiPrefs.formatMilestoneEpisodes(10))
        assertEquals("11 серий", PlayerUiPrefs.formatMilestoneEpisodes(11))
        assertEquals("14 серий", PlayerUiPrefs.formatMilestoneEpisodes(14))
        assertEquals("21 серия", PlayerUiPrefs.formatMilestoneEpisodes(21))
        assertEquals("22 серии", PlayerUiPrefs.formatMilestoneEpisodes(22))
        assertEquals("24 серии", PlayerUiPrefs.formatMilestoneEpisodes(24))
        assertEquals("25 серий", PlayerUiPrefs.formatMilestoneEpisodes(25))
    }

    @Test
    fun formatWatchedEpisodes_declinesRussianNounsFromOne() {
        assertEquals("1 серия", PlayerUiPrefs.formatWatchedEpisodes(0))
        assertEquals("1 серия", PlayerUiPrefs.formatWatchedEpisodes(1))
        assertEquals("2 серии", PlayerUiPrefs.formatWatchedEpisodes(2))
        assertEquals("3 серии", PlayerUiPrefs.formatWatchedEpisodes(3))
        assertEquals("5 серий", PlayerUiPrefs.formatWatchedEpisodes(5))
        assertEquals("11 серий", PlayerUiPrefs.formatWatchedEpisodes(11))
        assertEquals("21 серия", PlayerUiPrefs.formatWatchedEpisodes(21))
    }

    @Test
    fun diffNewlyUnlockedAchievements_seedsSilentlyAndEmitsOnlyNewIds() {
        assertEquals(
            emptyList<String>(),
            PlayerUiPrefs.diffNewlyUnlockedAchievements(null, listOf("first_episode", "patron")),
        )
        assertEquals(
            listOf("patron"),
            PlayerUiPrefs.diffNewlyUnlockedAchievements(
                setOf("first_episode"),
                listOf("first_episode", "patron", "patron"),
            ),
        )
        assertEquals(
            emptyList<String>(),
            PlayerUiPrefs.diffNewlyUnlockedAchievements(
                setOf("first_episode", "patron"),
                listOf("first_episode", "patron"),
            ),
        )
    }

    @Test
    fun normalizeVideoGrade_acceptsDimAndResetsLegacyVivid() {
        assertEquals("none", PlayerUiPrefs.normalizeVideoGrade(null))
        assertEquals("none", PlayerUiPrefs.normalizeVideoGrade(""))
        assertEquals("none", PlayerUiPrefs.normalizeVideoGrade("vivid"))
        assertEquals("none", PlayerUiPrefs.normalizeVideoGrade("unknown"))
        assertEquals("night", PlayerUiPrefs.normalizeVideoGrade("NIGHT"))
        assertEquals("cinema", PlayerUiPrefs.normalizeVideoGrade(" cinema "))
        assertEquals("dim", PlayerUiPrefs.normalizeVideoGrade("dim"))
    }
}

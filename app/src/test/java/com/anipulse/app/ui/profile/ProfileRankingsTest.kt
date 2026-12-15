package com.anipulse.app.ui.profile

import com.anipulse.app.data.AchievementDto
import com.anipulse.app.data.LeaderboardEntry
import com.anipulse.app.data.LeaderboardResponse
import com.anipulse.app.data.UserStatsDto
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ProfileRankingsTest {
    @Test
    fun periodRowUsesPlaceAndTotalsFromSelectedBoard() = runTest {
        val state = MutableStateFlow(ProfileState(nick = "Зритель", watchedEpisodes = 65))
        val week = LeaderboardEntry(rank = 3, episodesWatched = 7, watchHours = 2.5)
        val rankings = ProfileRankings(
            this, state, { "token" },
            { UserStatsDto(rank = 1, episodesWatched = 49, watchHours = 19.5) },
            { _, period -> LeaderboardResponse(period, listOf(week), totalParticipants = 4, myRank = week) },
        )
        rankings.refresh("week")
        runCurrent()

        assertEquals(1, state.value.rank)
        assertEquals(49, state.value.rankedEpisodes)
        assertEquals(19.5, state.value.rankedWatchHours)
        assertEquals(week, state.value.leaderboardMyRank)
        assertEquals(4, state.value.totalParticipants)
    }

    @Test
    fun lateWeekResponseCannotReplaceMonth() = runTest {
        val state = MutableStateFlow(ProfileState())
        val pending = mutableMapOf<String, Continuation<LeaderboardResponse>>()
        val rankings = ProfileRankings(this, state, { null }, { error("guest") }) { _, period ->
            suspendCoroutine { pending[period] = it }
        }
        rankings.refresh("week")
        runCurrent()
        rankings.refresh("month")
        runCurrent()
        val month = LeaderboardEntry(nick = "Месяц")
        pending.getValue("month").resume(LeaderboardResponse("month", listOf(month)))
        runCurrent()
        pending.getValue("week").resume(LeaderboardResponse("week", listOf(LeaderboardEntry(nick = "Неделя"))))
        runCurrent()

        assertEquals("month", state.value.leaderboardPeriod)
        assertEquals(listOf(month), state.value.leaderboard)
    }

    @Test
    fun logoutClearsAwardsAndIgnoresOldAccountResponse() = runTest {
        val award = AchievementDto(id = "streak_7", unlocked = true)
        val state = MutableStateFlow(ProfileState(
            achievements = listOf(award),
            achievementsUnlocked = 1,
            achievementsTotal = 16,
            streakDays = 7,
            bestStreakDays = 9,
            currentLevelMin = 10,
            rankedEpisodes = 12,
            leaderboardMyRank = LeaderboardEntry(rank = 3),
        ))
        var token: String? = "old"
        lateinit var pending: Continuation<UserStatsDto>
        val rankings = ProfileRankings(this, state, { token },
            { suspendCoroutine { pending = it } }, { _, _ -> LeaderboardResponse() })
        rankings.refresh("all")
        runCurrent()

        rankings.cancel()
        token = null
        state.value = state.value.clearRankings()
        pending.resume(UserStatsDto(rank = 3, streakDays = 7, achievements = listOf(award)))
        runCurrent()

        assertTrue(state.value.achievements.isEmpty())
        assertEquals(0, state.value.achievementsUnlocked)
        assertEquals(0, state.value.achievementsTotal)
        assertEquals(0, state.value.streakDays)
        assertEquals(0, state.value.bestStreakDays)
        assertEquals(0, state.value.currentLevelMin)
        assertNull(state.value.rankedEpisodes)
        assertNull(state.value.rankedWatchHours)
        assertNull(state.value.leaderboardMyRank)
    }
}

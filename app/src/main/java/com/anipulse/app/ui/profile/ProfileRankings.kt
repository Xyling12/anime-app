package com.anipulse.app.ui.profile

import com.anipulse.app.data.LeaderboardEntry
import com.anipulse.app.data.LeaderboardResponse
import com.anipulse.app.data.UserStatsDto
import com.anipulse.app.ui.common.buildLocalPreviewAchievements
import com.anipulse.app.ui.common.computeLocalLevelInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

internal class ProfileRankings(
    private val scope: CoroutineScope,
    private val state: MutableStateFlow<ProfileState>,
    private val authToken: () -> String?,
    private val loadStats: suspend (String) -> UserStatsDto,
    private val loadLeaderboard: suspend (String?, String) -> LeaderboardResponse,
) {
    var onStatsLoaded: (UserStatsDto) -> Unit = {}
    private var request: Job? = null

    fun cancel() {
        request?.cancel()
    }

    fun refresh(period: String) {
        cancel()
        val selected = if (period in listOf("all", "month", "week")) period else "all"
        val token = authToken()
        val bearer = token?.let { "Bearer $it" }
        state.update {
            it.copy(
                leaderboardPeriod = selected,
                leaderboard = emptyList(),
                leaderboardMyRank = null,
                totalParticipants = 0,
                leaderboardBusy = true,
                leaderboardError = null,
            )
        }
        request = scope.launch {
            val statsRequest = async { bearer?.let { runCatching { loadStats(it) }.getOrNull() } }
            val board = runCatching { loadLeaderboard(bearer, selected) }
            val stats = statsRequest.await()
            ensureActive()
            if (authToken() != token) return@launch
            if (stats != null) onStatsLoaded(stats)
            val result = board.getOrNull()?.takeIf { it.period == selected }
            state.update { current ->
                val allTimeRow = result?.myRank?.takeIf { selected == "all" }
                current.withAccountRanking(stats, allTimeRow).copy(
                    leaderboard = deduplicateLeaderboardEntries(result?.leaderboard.orEmpty()),
                    leaderboardMyRank = result?.myRank,
                    totalParticipants = result?.totalParticipants ?: 0,
                    leaderboardBusy = false,
                    leaderboardError = if (result == null) {
                        board.exceptionOrNull()?.message ?: "Не удалось загрузить рейтинг за выбранный период"
                    } else null,
                )
            }
        }
    }
}

private fun ProfileState.withAccountRanking(stats: UserStatsDto?, allTimeRow: LeaderboardEntry?): ProfileState {
    if (stats == null && allTimeRow == null && rankedEpisodes != null) return this

    val ranked = stats?.episodesWatched ?: allTimeRow?.episodesWatched ?: rankedEpisodes
    val rankedHours = stats?.watchHours ?: allTimeRow?.watchHours ?: rankedWatchHours
    val localLevel = computeLocalLevelInfo(ranked ?: watchedEpisodes)
    val serverAchievements = stats?.achievements?.takeIf { it.isNotEmpty() }
    val showcase = serverAchievements ?: achievements.takeIf { rankedEpisodes != null && it.isNotEmpty() }
        ?: buildLocalPreviewAchievements(
            episodesWatched = watchedEpisodes,
            watchHours = (watchTimeMs / 3_600_000L).toInt(),
            completedTitles = completedTitles,
            favoritesCount = favoritesCount,
        )
    return copy(
        rank = stats?.rank ?: allTimeRow?.rank ?: rank,
        rankedEpisodes = ranked,
        rankedWatchHours = rankedHours,
        level = stats?.level ?: allTimeRow?.level ?: localLevel.level,
        levelTitle = stats?.levelTitle ?: allTimeRow?.levelTitle ?: localLevel.title,
        badge = stats?.badge ?: allTimeRow?.badge ?: localLevel.badge,
        currentLevelMin = stats?.currentLevelMin ?: localLevel.minTarget,
        nextTarget = if (stats != null) stats.nextTarget else localLevel.nextTarget,
        streakDays = stats?.streakDays ?: allTimeRow?.streakDays ?: streakDays,
        bestStreakDays = stats?.bestStreakDays ?: bestStreakDays,
        achievements = showcase,
        achievementsUnlocked = showcase.count { it.unlocked },
        achievementsTotal = showcase.size,
        supporter = stats?.supporter ?: supporter,
    )
}

internal fun ProfileState.clearRankings(): ProfileState = copy(
    rank = 0,
    rankedEpisodes = null,
    rankedWatchHours = null,
    totalParticipants = 0,
    level = 1,
    levelTitle = "Новичок",
    badge = "🌱",
    currentLevelMin = 0,
    nextTarget = 10,
    streakDays = 0,
    bestStreakDays = 0,
    achievements = emptyList(),
    achievementsUnlocked = 0,
    achievementsTotal = 0,
    leaderboardPeriod = "all",
    leaderboard = emptyList(),
    leaderboardMyRank = null,
    leaderboardBusy = false,
    leaderboardError = null,
    showLeaderboardDialog = false,
)

internal fun deduplicateLeaderboardEntries(entries: List<LeaderboardEntry>): List<LeaderboardEntry> =
    entries.distinctBy { it.rank to it.userId }

package com.anipulse.app.ui.home

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AchievementDto
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.AnilibriaUpdate
import com.anipulse.app.data.LeaderboardEntry
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.PublicSupporterDto
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.SupporterInfoDto
import com.anipulse.app.data.db.ContinueHidden
import com.anipulse.app.data.db.ContinueHiddenDao
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.ShikiCalendarEntry
import com.anipulse.app.ui.common.AchievementToastBus
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.async
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import javax.inject.Inject

data class HomeState(
    val featured: ShikiAnime? = null,
    val ongoing: List<ShikiAnime> = emptyList(),   // сейчас выходит
    val forYou: List<ShikiAnime> = emptyList(),    // персональные рекомендации
    val popular: List<ShikiAnime> = emptyList(),   // популярное у пользователей
    val topRated: List<ShikiAnime> = emptyList(),  // высший рейтинг
    val pulseRatings: Map<Long, Double> = emptyMap(),
    val upcoming: List<HomeAiring> = emptyList(),
    val updates: List<AnilibriaUpdate> = emptyList(),
    val leaders: List<LeaderboardEntry> = emptyList(),
    val supporters: List<PublicSupporterDto> = emptyList(),
    val meUserId: Long = 0L,
    val meNick: String? = null,
    val meSupporter: SupporterInfoDto? = null,
    val achievement: AchievementDto? = null,
    val isLoading: Boolean = true,
    val isRefreshing: Boolean = false,
)

data class HomeAiring(val entry: ShikiCalendarEntry, val time: ZonedDateTime)

@HiltViewModel
class HomeViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val progressDao: ProgressDao,
    private val continueHiddenDao: ContinueHiddenDao,
    private val favoriteDao: FavoriteDao,
    private val repo: AnimeRepository,
    private val gateway: com.anipulse.app.data.GatewayApi,
    private val syncRepository: com.anipulse.app.data.SyncRepository,
    private val settings: SettingsStore,
) : ViewModel() {

    val favoriteIds: StateFlow<Set<Long>> = favoriteDao.all()
        .map { list -> list.map { it.animeId }.toSet() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    fun toggleFavorite(anime: ShikiAnime, onResult: (Boolean) -> Unit = {}) {
        viewModelScope.launch {
            val exists = anime.id in favoriteIds.value
            if (exists) {
                favoriteDao.delete(anime.id)
                runCatching { syncRepository.deleteFavorite(anime.id) }
                onResult(false)
            } else {
                val fav = Favorite(
                    animeId = anime.id,
                    title = anime.russian?.ifBlank { null } ?: anime.name,
                    score = anime.score,
                    status = "planned",
                )
                favoriteDao.upsert(fav)
                runCatching { syncRepository.pushFavorite(fav) }
                onResult(true)
            }
        }
    }

    /**
     * Лента «Продолжить просмотр»: недосмотренные тайтлы, свежие сверху, без скрытых.
     *
     * Скрытие сравнивается по времени: тайтл прячется, только пока метка `hiddenAt` свежее
     * последнего прогресса. Открыл серию заново — тайтл вернулся в ленту сам, без настроек.
     * Сравнение идёт по исходному `updatedAt`, до подстановки следующей серии ниже.
     */
    val continueWatching: StateFlow<List<EpisodeProgress>> =
        combine(progressDao.continueWatching(), continueHiddenDao.all()) { list, hidden ->
            val hiddenAt = hidden.associate { it.animeId to it.hiddenAt }
            list.distinctBy { it.animeId }.mapNotNull { item ->
                if (item.updatedAt <= (hiddenAt[item.animeId] ?: Long.MIN_VALUE)) return@mapNotNull null
                when {
                    !item.watched && item.positionMs > 1000 -> item
                    item.watched && (item.totalEpisodes == 0 || item.episode < item.totalEpisodes) ->
                        item.copy(episode = item.episode + 1, positionMs = 0, watched = false)
                    else -> null
                }
            }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** «Скрыть из подбора» на карточке ленты. */
    fun hideFromContinue(animeId: Long) {
        viewModelScope.launch {
            val ts = System.currentTimeMillis()
            continueHiddenDao.hide(ContinueHidden(animeId, ts))
            runCatching { syncRepository.pushHiddenContinue(animeId, ts) }
        }
    }

    /** Отмена скрытия — кнопка «Вернуть» в снекбаре. Поднимает updatedAt прогресса выше hiddenAt, чтобы синк не спрятал тайтл обратно. */
    fun unhideFromContinue(animeId: Long) {
        viewModelScope.launch {
            val prevHidden = runCatching {
                continueHiddenDao.allOnce().firstOrNull { it.animeId == animeId }?.hiddenAt
            }.getOrNull() ?: 0L
            continueHiddenDao.unhide(animeId)
            val latest = runCatching {
                progressDao.forAnime(animeId).maxByOrNull { it.updatedAt }
            }.getOrNull()
            if (latest != null) {
                val bumped = latest.copy(updatedAt = maxOf(System.currentTimeMillis(), prevHidden + 1L))
                progressDao.upsert(bumped)
                runCatching { syncRepository.pushProgress(bumped) }
            }
        }
    }

    val gatewayApi: com.anipulse.app.data.GatewayApi
        get() = gateway

    val authToken: String?
        get() = settings.authToken

    private val _state = MutableStateFlow(HomeState())
    val state: StateFlow<HomeState> = _state.asStateFlow()

    init {
        refresh(initial = true)
    }

    fun refresh() = refresh(initial = false)

    private var refreshJob: Job? = null

    private fun refresh(initial: Boolean) {
        refreshJob?.cancel()
        refreshJob = viewModelScope.launch {
            _state.update { it.copy(isLoading = initial, isRefreshing = !initial) }
            // Облачный синк не должен блокировать загрузку витрины и расписания
            // (особенно при переключении на зеркало под VPN): Room-потоки обновятся реактивно.
            launch { runCatching { syncRepository.syncAll() } }
            val ongoing = async { runCatching { repo.catalog(page = 1, order = "popularity", status = "ongoing") }.getOrDefault(emptyList()) }
            val popular = async { runCatching { repo.catalog(page = 1, order = "popularity") }.getOrDefault(emptyList()) }
            val ranked = async { runCatching { repo.catalog(page = 1, order = "ranked") }.getOrDefault(emptyList()) }
            val schedule = async { upcomingAirings() }
            val summaries = launch { loadSummaries() }
            val scheduleJob = launch {
                val upcoming = schedule.await()
                _state.update { it.copy(upcoming = upcoming.take(3)) }
            }
            if (!initial) refreshAchievement()
            val ong = ongoing.await().ifEmpty {
                schedule.await().map { it.entry.anime }.distinctBy { it.id }.take(20)
            }.distinctBy { it.id }
            val popularItems = popular.await().distinctBy { it.id }
            val rankedItems = ranked.await().distinctBy { it.id }
            _state.update {
                it.copy(
                    featured = ong.firstOrNull { anime -> anime.episodesAired > 0 } ?: ong.firstOrNull(),
                    ongoing = ong,
                    popular = popularItems,
                    topRated = rankedItems,
                    isLoading = false,
                )
            }
            loadPulseRatings((ong + popularItems + rankedItems).map { it.id })
            loadRecommendations()
            summaries.join()
            scheduleJob.join()
            _state.update { it.copy(isLoading = false, isRefreshing = false) }
        }
    }

    private suspend fun upcomingAirings(): List<HomeAiring> {
        val moscow = ZoneId.of("Europe/Moscow")
        val now = ZonedDateTime.now(moscow)
        return runCatching { repo.calendar() }.getOrDefault(emptyList())
            .mapNotNull { entry ->
                val time = runCatching { OffsetDateTime.parse(entry.nextEpisodeAt) }.getOrNull()
                    ?.atZoneSameInstant(moscow) ?: return@mapNotNull null
                HomeAiring(entry, time)
            }
            .filter { !it.time.isBefore(now) }
            .sortedBy { it.time }
    }

    private suspend fun loadSummaries() = kotlinx.coroutines.coroutineScope {
        val updates = async { runCatching { repo.anilibriaUpdates().take(3) }.getOrDefault(emptyList()) }
        val leaders = async { runCatching { gateway.leaderboard(period = "week").leaderboard.take(3) }.getOrDefault(emptyList()) }
        val supporters = async {
            runCatching { gateway.donateConfig() }.getOrNull()?.also {
                com.anipulse.app.ui.common.DonateConfigCache.latest = it
            }?.supporters.orEmpty()
        }
        val recent = updates.await()
        val top = leaders.await()
        val patrons = supporters.await().distinctBy { it.userId }
        _state.update { it.copy(updates = recent, leaders = top, supporters = patrons) }
    }

    private var achievementAccount: String? = null
    private var achievementJob: Job? = null

    fun refreshAchievement() {
        val token = settings.authToken
        if (token != achievementAccount) {
            _state.update { it.copy(achievement = null, meUserId = 0L, meNick = null, meSupporter = null) }
        }
        achievementAccount = token
        achievementJob?.cancel()
        if (token == null) return
        achievementJob = viewModelScope.launch {
            runCatching { gateway.myStats("Bearer $token").achievements }.onSuccess { entries ->
                if (settings.authToken != token) return@onSuccess
                val accountKey = settings.authNick?.lowercase().orEmpty()
                if (accountKey.isNotEmpty()) {
                    val newlyUnlocked = PlayerUiPrefs.consumeNewlyUnlockedAchievements(context, accountKey, entries)
                    AchievementToastBus.emitAll(newlyUnlocked)
                }
                val award = entries.firstOrNull { it.id == "streak_7" && it.unlocked }
                    ?: entries.firstOrNull { it.unlocked } ?: entries.firstOrNull()
                _state.update { it.copy(achievement = award) }
            }
            runCatching { gateway.me("Bearer $token") }.onSuccess { me ->
                if (settings.authToken != token) return@onSuccess
                _state.update {
                    it.copy(
                        meUserId = me.userId,
                        meNick = me.nick,
                        meSupporter = me.supporter,
                    )
                }
            }
        }
    }

    /**
     * «Для вас»: similar-тайтлы Shikimori по последним просмотренным.
     * Кандидат ценнее, если похож сразу на несколько наших тайтлов; просмотренное исключаем.
     */
    private suspend fun loadPulseRatings(ids: List<Long>) {
        runCatching { gateway.ratings(ids.distinct().joinToString(",")) }.onSuccess { map ->
            val ratings = map.mapNotNull { (id, value) ->
                val animeId = id.toLongOrNull() ?: return@mapNotNull null
                val avg = value.avg ?: return@mapNotNull null
                animeId to avg
            }.toMap()
            _state.update { it.copy(pulseRatings = it.pulseRatings + ratings) }
        }
    }

    private suspend fun loadRecommendations() {
        val seeds = runCatching { progressDao.recentAnimeIds(3) }.getOrDefault(emptyList())
        if (seeds.isEmpty()) return
        val seen = runCatching { progressDao.allAnimeIds() }.getOrDefault(emptyList()).toSet()
        val candidates = mutableMapOf<Long, Pair<ShikiAnime, Int>>() // id -> (тайтл, сколько сидов на него указало)
        val allSimilar = kotlinx.coroutines.coroutineScope {
            seeds.map { seed ->
                async { runCatching { repo.similar(seed) }.getOrDefault(emptyList()) }
            }.map { it.await() }
        }
        for (similar in allSimilar) {
            for (a in similar) {
                if (a.id in seen) continue
                val prev = candidates[a.id]
                candidates[a.id] = a to ((prev?.second ?: 0) + 1)
            }
        }
        val recs = candidates.values
            .sortedWith(
                compareByDescending<Pair<ShikiAnime, Int>> { it.second }
                    .thenByDescending { it.first.score?.toFloatOrNull() ?: 0f }
            )
            .map { it.first }
        _state.update { it.copy(forYou = recs) }
        loadPulseRatings(recs.map { it.id })
    }
}

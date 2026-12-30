package com.anipulse.app.ui.profile

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.DeleteAccountRequest
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.LoginRequest
import com.anipulse.app.data.RegisterRequest
import com.anipulse.app.data.SessionEventBus
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.UnlinkRequest
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import com.anipulse.app.data.localDataChanges
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import javax.inject.Inject

data class ProfileState(
    val watchedEpisodes: Int = 0,
    val watchTimeMs: Long = 0,
    val startedTitles: Int = 0,
    val favoritesCount: Int = 0,
    val watchingTitles: Int = 0,
    val plannedTitles: Int = 0,
    val completedTitles: Int = 0,
    val autoSkipOpening: Boolean = false,
    val autoSkipRecap: Boolean = false,
    val autoSkipEnding: Boolean = false,
    val autoNextEpisode: Boolean = true,
    val preferredDubType: String = "voice",
    val preferredQuality: Int = 0,
    val downloadWifiOnly: Boolean = false,
    val anime4kEnabled: Boolean = false,
    // Аккаунт
    val userId: Long = 0,
    val supporter: com.anipulse.app.data.SupporterInfoDto? = null,
    val supporterSaveBusy: Boolean = false,
    val supporterSaveMessage: String? = null,
    val tgLinkBusy: Boolean = false,
    val tgDeepLink: String? = null,
    val tgLinkMessage: String? = null,
    val shikiImportBusy: Boolean = false,
    val shikiImportMessage: String? = null,
    val moments: List<com.anipulse.app.data.MomentItemDto> = emptyList(),
    // Волна 3: семейные профили, аналитика, списки, голосование
    val familyProfiles: List<com.anipulse.app.data.FamilyProfileDto> = emptyList(),
    val activeProfileId: String = "main",
    val familyProfileBusy: Boolean = false,
    val familyProfileMessage: String? = null,
    val profileAnalytics: com.anipulse.app.data.ProfileAnalyticsDto? = null,
    val customLists: List<com.anipulse.app.data.CustomListDto> = emptyList(),
    val customListBusy: Boolean = false,
    val customListMessage: String? = null,
    val featureVotes: com.anipulse.app.data.FeatureVotesResponse? = null,
    val featureVoteBusy: Boolean = false,
    val featureVoteMessage: String? = null,
    val nick: String? = null,
    val email: String? = null,
    val linked: List<String> = emptyList(),
    val authBusy: Boolean = false,
    val authError: String? = null,
    val resetCodeSent: Boolean = false,
    val tvQrCode: String? = null,
    val tvQrUrl: String? = null,
    val tvQrBusy: Boolean = false,
    val tvQrError: String? = null,
    val bugReportBusy: Boolean = false,
    val bugReportError: String? = null,
    val bugReportSent: Boolean = false,
    val avatarId: Int = 0,
    /** Версия кастомной аватарки — для сброса кэша картинки после загрузки новой. */
    val avatarRev: Int = 0,
    val avatarUploadError: String? = null,
    /** false — почта не подтверждена, показываем плашку с кодом. */
    val emailVerified: Boolean = true,
    val verifyBusy: Boolean = false,
    val verifyMessage: String? = null,
    val bindEmailBusy: Boolean = false,
    val bindEmailCodeSent: Boolean = false,
    val bindEmailError: String? = null,
    val bindEmailSuccess: String? = null,
    val resendCooldownSec: Int = 0,
    val bio: String = "",
    val favoriteGenre: String = "",
    val profileSaveBusy: Boolean = false,
    val profileSaveMessage: String? = null,
    val admin: Boolean = false,
    val analytics: com.anipulse.app.data.AdminAnalytics? = null,
    val analyticsBusy: Boolean = false,
    val adminSupporterBusy: Boolean = false,
    val adminSupporterMessage: String? = null,
    val adminSupporterError: String? = null,
    val adminAnnActive: com.anipulse.app.data.AnnouncementDto? = null,
    val adminAnnBusy: Boolean = false,
    val adminAnnMessage: String? = null,
    val adminAnnError: String? = null,
    val rank: Int = 0,
    val rankedEpisodes: Int? = null,
    val rankedWatchHours: Double? = null,
    val totalParticipants: Int = 0,
    val level: Int = 1,
    val levelTitle: String = "Новичок",
    val badge: String = "🌱",
    val currentLevelMin: Int = 0,
    val nextTarget: Int? = 10,
    val streakDays: Int = 0,
    val bestStreakDays: Int = 0,
    val achievements: List<com.anipulse.app.data.AchievementDto> = emptyList(),
    val achievementsUnlocked: Int = 0,
    val achievementsTotal: Int = 0,
    val leaderboardPeriod: String = "all",
    val leaderboard: List<com.anipulse.app.data.LeaderboardEntry> = emptyList(),
    val leaderboardMyRank: com.anipulse.app.data.LeaderboardEntry? = null,
    val leaderboardBusy: Boolean = false,
    val leaderboardError: String? = null,
    val showLeaderboardDialog: Boolean = false,
)

internal fun ProfileState.linkedBotsForDeletion(): List<String> = buildList {
    if (supporter?.tgLinked == true) add("Telegram")
    if ("vk" in linked) add("VK")
}

internal fun ProfileState.accountDeletionRequest(password: String?, deleteBotSubscriptions: Boolean) =
    DeleteAccountRequest(
        confirm = "DELETE",
        password = password?.takeIf { it.isNotBlank() },
        deleteBotSubscriptions = deleteBotSubscriptions && linkedBotsForDeletion().isNotEmpty(),
    )

/** Контекст запроса живёт только до завершения запроса, вне состояния экрана. */
internal class ProfileReadScope(
    private val session: String?,
    val profileId: String,
    private val revision: Long,
) {
    val query get() = profileId.takeIf { it != "main" }

    fun accepts(current: ProfileReadScope, receivedProfileId: String = profileId): Boolean =
        session == current.session && profileId == current.profileId && revision == current.revision &&
            receivedProfileId == profileId

    // Удаление аккаунта и выход глобальны для всех его профилей. Параллельный 401
    // может обнулить сессию до ответа, при этом локальный слот всё ещё надо очистить.
    fun canFinishLogout(current: ProfileReadScope): Boolean =
        session != null && (session == current.session || current.session == null && revision == current.revision)
}

/** До первого успешного ответа нового профиля не показываем содержимое прежнего. */
internal fun ProfileState.withActiveProfile(id: String): ProfileState =
    if (activeProfileId == id) this else copy(
        activeProfileId = id,
        moments = emptyList(),
        profileAnalytics = null,
        watchedEpisodes = 0,
        watchTimeMs = 0L,
        startedTitles = 0,
        favoritesCount = 0,
        watchingTitles = 0,
        plannedTitles = 0,
        completedTitles = 0,
    )

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@HiltViewModel
class ProfileViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val db: com.anipulse.app.data.db.AppDatabase,
    private val progressDao: ProgressDao,
    private val favoriteDao: FavoriteDao,
    private val settings: SettingsStore,
    private val gateway: GatewayApi,
    private val syncRepository: com.anipulse.app.data.SyncRepository,
    private val okHttpClient: okhttp3.OkHttpClient,
    private val playbackSession: com.anipulse.app.data.video.PlaybackSession,
    private val videoCache: com.anipulse.app.data.video.VideoCache,
    private val downloadManager: com.anipulse.app.data.download.DownloadManager,
    private val sessionEventBus: SessionEventBus,
) : ViewModel() {

    private val _state = MutableStateFlow(
        ProfileState(
            autoSkipOpening = settings.autoSkipOpening,
            autoSkipRecap = settings.autoSkipRecap,
            autoSkipEnding = com.anipulse.app.data.PlayerUiPrefs.isAutoSkipEnding(context),
            autoNextEpisode = settings.autoNextEpisode,
            preferredDubType = settings.preferredDubType,
            preferredQuality = settings.preferredQuality,
            downloadWifiOnly = settings.downloadWifiOnly,
            anime4kEnabled = com.anipulse.app.data.PlayerUiPrefs.isAnime4kEnabled(context),
            nick = if (settings.authToken != null) settings.authNick else null,
            email = if (settings.authToken != null) settings.authEmail else null,
            avatarId = settings.avatarId,
            admin = settings.authToken != null && settings.authAdmin,
        )
    )
    val state: StateFlow<ProfileState> = _state.asStateFlow()
    private val rankings = ProfileRankings(
        viewModelScope,
        _state,
        { settings.authToken },
        gateway::myStats,
        gateway::leaderboard,
    ).apply {
        onStatsLoaded = { stats ->
            val accountKey = settings.authNick?.lowercase().orEmpty()
            if (accountKey.isNotEmpty() && stats.achievements.isNotEmpty()) {
                val newlyUnlocked = com.anipulse.app.data.PlayerUiPrefs.consumeNewlyUnlockedAchievements(
                    context = context,
                    accountKey = accountKey,
                    achievements = stats.achievements,
                )
                com.anipulse.app.ui.common.AchievementToastBus.emitAll(newlyUnlocked)
            }
        }
    }

    private var lastResumeRefreshAtMs: Long = 0L
    private var tvQrPollJob: kotlinx.coroutines.Job? = null

    private fun readScope(token: String? = settings.authToken) = ProfileReadScope(
        token, com.anipulse.app.data.PlayerUiPrefs.getActiveProfileId(context),
        localDataChanges.revisions.value.account,
    )

    private fun activeProfileQuery(): String? =
        com.anipulse.app.data.PlayerUiPrefs.getActiveProfileId(context).takeIf { it != "main" }

    private fun extractHttpError(e: Throwable): String? {
        val raw = (e as? retrofit2.HttpException)?.response()?.errorBody()?.string() ?: return null
        val fromJson = runCatching {
            val obj = Json.parseToJsonElement(raw) as? JsonObject
            (obj?.get("error") as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
        }.getOrNull()
        return fromJson ?: Regex("\"error\"\\s*:\\s*\"([^\"]+)\"").find(raw)?.groupValues?.get(1)
    }

    private fun syncAccentFromSupporter(supporter: com.anipulse.app.data.SupporterInfoDto?) {
        val serverAccent = if (supporter?.plusActive == true) supporter.accentTheme else "default"
        com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, serverAccent)
    }

    fun prepareMomentPlayback(m: com.anipulse.app.data.MomentItemDto) {
        playbackSession.start(
            animeId = m.animeId,
            title = m.animeTitle,
            posterId = m.animeId,
            dubs = emptyList(),
            selectedDubId = m.dub.ifBlank { null },
            episode = m.episode.coerceAtLeast(1),
            totalEpisodes = 0,
            startOver = false,
            startPositionMs = m.timeSec.coerceAtLeast(0) * 1000L,
        )
    }

    private var lastSyncedToken: String? = settings.authToken

    private fun ProfileState.resetAccountState(): ProfileState =
        clearRankings().copy(
            watchedEpisodes = 0,
            watchTimeMs = 0,
            startedTitles = 0,
            favoritesCount = 0,
            watchingTitles = 0,
            plannedTitles = 0,
            completedTitles = 0,
            userId = 0,
            nick = null,
            email = null,
            linked = emptyList(),
            authBusy = false,
            authError = null,
            resetCodeSent = false,
            avatarId = 0,
            avatarRev = 0,
            avatarUploadError = null,
            emailVerified = true,
            verifyBusy = false,
            verifyMessage = null,
            bindEmailBusy = false,
            bindEmailCodeSent = false,
            bindEmailError = null,
            bindEmailSuccess = null,
            resendCooldownSec = 0,
            bio = "",
            favoriteGenre = "",
            profileSaveBusy = false,
            profileSaveMessage = null,
            admin = false,
            analytics = null,
            analyticsBusy = false,
            adminSupporterBusy = false,
            adminSupporterMessage = null,
            adminSupporterError = null,
            adminAnnActive = null,
            adminAnnBusy = false,
            adminAnnMessage = null,
            adminAnnError = null,
            supporter = null,
            supporterSaveBusy = false,
            supporterSaveMessage = null,
            tgLinkBusy = false,
            tgDeepLink = null,
            tgLinkMessage = null,
            shikiImportBusy = false,
            shikiImportMessage = null,
            moments = emptyList(),
            familyProfiles = emptyList(),
            activeProfileId = "main",
            familyProfileBusy = false,
            familyProfileMessage = null,
            profileAnalytics = null,
            customLists = emptyList(),
            customListBusy = false,
            customListMessage = null,
            featureVotes = null,
            featureVoteBusy = false,
            featureVoteMessage = null,
            tvQrCode = null,
            tvQrUrl = null,
            tvQrBusy = false,
            tvQrError = null,
        )

    private fun notifyAuthChanged() {
        runCatching {
            context.sendBroadcast(
                android.content.Intent(com.anipulse.app.MainActivity.ACTION_AUTH_CHANGED)
                    .setPackage(context.packageName),
            )
        }
    }

    /**
     * Недеструктивная обработка HTTP 401: сбрасывает ТОЛЬКО протухший токен и
     * сетевое состояние аккаунта в памяти, оставляя Room БД, подписки и `lastSyncOwnerUserId`
     * нетронутыми — при повторном входе локальный прогресс и «Моё» сохранятся и сольются по LWW.
     */
    private fun handleSessionExpired() {
        lastSyncedToken = null
        tvQrPollJob?.cancel()
        tvQrPollJob = null
        rankings.cancel()
        settings.authToken = null
        settings.authNick = null
        settings.authEmail = null
        settings.authAdmin = false
        syncAccentFromSupporter(null)
        _state.update { cur ->
            cur.resetAccountState().copy(
                watchedEpisodes = cur.watchedEpisodes,
                watchTimeMs = cur.watchTimeMs,
                startedTitles = cur.startedTitles,
                favoritesCount = cur.favoritesCount,
                watchingTitles = cur.watchingTitles,
                plannedTitles = cur.plannedTitles,
                completedTitles = cur.completedTitles,
                avatarId = settings.avatarId,
            )
        }
        sessionEventBus.notifySessionExpired()
        notifyAuthChanged()
    }

    /**
     * При прямой смене аккаунта (A → B без предварительного выхода) через почту или TV-QR
     * очищаем привязанные к прежнему пользователю UI-флаги, подписки, кэши и активные загрузки,
     * чтобы данные аккаунта A не перетекли в аккаунт B.
     */
    @OptIn(coil.annotation.ExperimentalCoilApi::class)
    private suspend fun clearAccountPrefsIfSwitchingUser(newToken: String) {
        val newUserId = newToken.substringBefore('.').toLongOrNull()?.takeIf { it > 0L } ?: 0L
        val prevOwner = com.anipulse.app.data.PlayerUiPrefs.getLastSyncOwnerUserId(context)
            .takeIf { it > 0L }
            ?: settings.authToken?.substringBefore('.')?.toLongOrNull()?.takeIf { it > 0L }
            ?: 0L
        if (newUserId > 0L && prevOwner != 0L && prevOwner != newUserId) {
            settings.episodeNotifyIds = emptySet()
            settings.notifyStateJson = null
            settings.clearRecentSearches()
            settings.avatarId = 0
            settings.authAdmin = false
            com.anipulse.app.data.PlayerUiPrefs.clearAccountScopedData(context)
            if (!com.anipulse.app.data.StorageHealth.temporary.value) {
                com.anipulse.app.notify.NotifyWorker.syncSchedule(context, false)
                runCatching { context.deleteSharedPreferences("anipulse_notify_state") }
            }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                runCatching { coil.Coil.imageLoader(context).memoryCache?.clear() }
                if (!com.anipulse.app.data.StorageHealth.temporary.value) {
                    runCatching { okHttpClient.cache?.evictAll() }
                    runCatching { coil.Coil.imageLoader(context).diskCache?.clear() }
                    runCatching { videoCache.clear() }
                    runCatching { com.anipulse.app.data.CrashReporter.clearPendingCrash(context) }
                    runCatching { downloadManager.cancelAllActiveDownloads() }
                }
                runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
            }
        }
    }

    init {
        refreshWave3Data()
        viewModelScope.launch {
            val token = settings.authToken
            runCatching { syncRepository.syncAll() }
            if (settings.authToken != token) return@launch
            refreshLocalStatsNow()
            refreshStatsAndLeaderboard()
        }
        refreshMe()
        if (settings.authToken != null && settings.authAdmin) refreshAnalytics()
    }
    /**
     * Подтянуть аккаунт/привязки с сервера. Дёргается при создании экрана и на каждый
     * RESUME — иначе после возврата из браузера с OAuth-привязкой (Яндекс/VK) кнопки
     * «Привязать сервис» показывали устаревшее состояние до пересоздания экрана.
     */
    fun refreshMe() {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runCatching { gateway.me("Bearer $token") }.onSuccess { me ->
                // Защита от гонки: если за время сетевого запроса пользователь вышел или сменил аккаунт,
                // устаревший ответ /auth/me не должен перезаписать данные нового аккаунта.
                if (settings.authToken != token) return@onSuccess
                if (me.nick != null) {
                    sessionEventBus.clearSessionExpired()
                    settings.authNick = me.nick
                    settings.authEmail = me.email
                    settings.avatarId = me.avatar
                    settings.authAdmin = me.admin
                    lastSyncedToken = token
                    _state.update {
                        it.copy(
                            userId = me.userId,
                            nick = me.nick,
                            email = me.email,
                            linked = me.linked,
                            avatarId = me.avatar,
                            avatarRev = me.avatarRev,
                            emailVerified = me.emailVerified,
                            admin = me.admin,
                            supporter = me.supporter,
                        )
                    }
                    val serverAccent = if (me.supporter?.plusActive == true) me.supporter.accentTheme else "default"
                    com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, serverAccent)
                    loadProfileMeta(token, me.nick)
                    refreshMoments()
                    refreshWave3Data()
                    if (me.admin) {
                        refreshAnalytics()
                        refreshAdminAnnouncement()
                    }
                } else {
                    handleSessionExpired()
                }
            }.onFailure { e ->
                if (settings.authToken != token) return@onFailure
                if ((e as? retrofit2.HttpException)?.code() == 401) {
                    handleSessionExpired()
                }
            }
        }
    }

    fun register(nick: String, email: String, password: String, password2: String) {
        if (password != password2) {
            _state.update { it.copy(authError = "Пароли не совпадают") }; return
        }
        authCall {
            gateway.register(
                RegisterRequest(
                    nick = nick.trim(), email = email.trim(), password = password,
                    acceptTerms = true, privacyConsent = true,
                )
            )
        }
    }

    fun login(login: String, password: String) {
        authCall {
            gateway.login(
                LoginRequest(
                    login = login.trim(), password = password,
                    acceptTerms = true, privacyConsent = true,
                )
            )
        }
    }

    private suspend fun saveSession(value: String): Boolean =
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            settings.persistSession(value)
        }

    private fun authCall(call: suspend () -> com.anipulse.app.data.AuthResponse) {
        _state.update { it.copy(authBusy = true, authError = null) }
        viewModelScope.launch {
            val resp = runCatching { call() }.getOrElse { e ->
                com.anipulse.app.data.AuthResponse(error = extractHttpError(e) ?: "Ошибка сети")
            }
            if (resp.token != null) {
                clearAccountPrefsIfSwitchingUser(resp.token)
                if (!saveSession(resp.token)) {
                    _state.update { it.copy(authBusy = false, authError = "Не удалось сохранить вход на устройстве") }
                    return@launch
                }
                settings.authNick = resp.nick
                settings.authEmail = resp.email
                lastSyncedToken = resp.token
                sessionEventBus.clearSessionExpired()
                runCatching { syncRepository.syncAll() }
                if (settings.authToken != resp.token) return@launch
                refreshLocalStatsNow()
                if (settings.authToken != resp.token) return@launch
                refreshStatsAndLeaderboard()
                _state.update { it.copy(nick = resp.nick, email = resp.email, authBusy = false, authError = null) }
                runCatching { gateway.me("Bearer ${resp.token}") }.onSuccess { me ->
                    if (settings.authToken != resp.token) return@onSuccess
                    val resolvedNick = me.nick ?: resp.nick
                    val resolvedEmail = me.email ?: resp.email
                    settings.authNick = resolvedNick
                    settings.authEmail = resolvedEmail
                    settings.avatarId = me.avatar
                    settings.authAdmin = me.admin
                    syncAccentFromSupporter(me.supporter)
                    _state.update {
                        it.copy(
                            userId = me.userId,
                            nick = resolvedNick,
                            email = resolvedEmail,
                            linked = me.linked,
                            avatarId = me.avatar,
                            avatarRev = me.avatarRev,
                            emailVerified = me.emailVerified,
                            authBusy = false,
                            authError = null,
                            admin = me.admin,
                            supporter = me.supporter,
                        )
                    }
                    if (!resolvedNick.isNullOrBlank()) loadProfileMeta(resp.token, resolvedNick)
                    refreshMoments()
                    refreshWave3Data()
                    if (me.admin) {
                        refreshAnalytics()
                        refreshAdminAnnouncement()
                    }
                    notifyAuthChanged()
                }
            } else {
                _state.update { it.copy(authBusy = false, authError = resp.error ?: "Ошибка") }
            }
        }
    }

    @OptIn(coil.annotation.ExperimentalCoilApi::class)
    fun logout(deleteDownloads: Boolean = false) {
        val oldToken = settings.authToken
        lastSyncedToken = null
        tvQrPollJob?.cancel()
        tvQrPollJob = null
        rankings.cancel()
        val logoutSaved = settings.clearAuth()
        sessionEventBus.clearSessionExpired()
        com.anipulse.app.data.PlayerUiPrefs.clearAccountScopedData(context)
        if (!com.anipulse.app.data.StorageHealth.temporary.value) {
            com.anipulse.app.notify.NotifyWorker.syncSchedule(context, false)
            runCatching { context.deleteSharedPreferences("anipulse_notify_state") }
        }
        runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
        notifyAuthChanged()

        // Локальная очистка выполняется первой в NonCancellable-корутине, не дожидаясь сети.
        viewModelScope.launch(kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
            runCatching { syncRepository.clearLocalData() }
            if (settings.authToken != null) return@launch
            runCatching { coil.Coil.imageLoader(context).memoryCache?.clear() }
            if (!com.anipulse.app.data.StorageHealth.temporary.value) {
                runCatching { okHttpClient.cache?.evictAll() }
                runCatching { coil.Coil.imageLoader(context).diskCache?.clear() }
                runCatching { videoCache.clear() }
                if (settings.authToken != null) return@launch
                runCatching { com.anipulse.app.data.CrashReporter.clearPendingCrash(context) }
                runCatching {
                    if (deleteDownloads) {
                        downloadManager.deleteAllDownloads()
                    } else {
                        downloadManager.cancelAllActiveDownloads()
                    }
                }
            }
            runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
        }
        // Отзыв токена на сервере — отдельная best-effort IO-корутина.
        if (!oldToken.isNullOrBlank()) {
            viewModelScope.launch(kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                runCatching { gateway.logout("Bearer $oldToken") }
            }
        }
        _state.update {
            val guest = it.resetAccountState()
            if (logoutSaved) guest else guest.copy(
                authError = "Не удалось сохранить выход на устройстве. После перезапуска аккаунт может открыться снова. Освободите место и повторите выход.",
            )
        }
    }

    fun refreshAnalytics() {
        val token = settings.authToken ?: return
        if (!settings.authAdmin) return
        _state.update { it.copy(analyticsBusy = true) }
        viewModelScope.launch {
            runCatching { gateway.adminAnalytics("Bearer $token") }
                .onSuccess { value ->
                    if (settings.authToken == token && settings.authAdmin) {
                        _state.update { it.copy(analytics = value, analyticsBusy = false) }
                    }
                }
                .onFailure {
                    if (settings.authToken == token) _state.update { it.copy(analyticsBusy = false) }
                }
        }
    }

    fun deleteAccount(
        password: String? = null,
        deleteBotSubscriptions: Boolean = false,
        onSuccess: () -> Unit = {},
    ) {
        val token = settings.authToken ?: return
        val state = _state.value
        if (state.authBusy) return
        val request = readScope(token)
        val body = state.accountDeletionRequest(password, deleteBotSubscriptions)
        _state.update { it.copy(authBusy = true, authError = null) }
        viewModelScope.launch {
            runCatching {
                val response = gateway.deleteAccount("Bearer $token", body)
                check(response["ok"] == JsonPrimitive(true))
            }
                .onSuccess {
                    if (!request.canFinishLogout(readScope())) return@onSuccess
                    logout(deleteDownloads = true)
                    onSuccess()
                }
                .onFailure { e ->
                    if (settings.authToken != token) return@onFailure
                    _state.update { it.copy(authBusy = false, authError = extractHttpError(e) ?: "Не удалось удалить аккаунт") }
                }
        }
    }

    fun unlinkOAuth(provider: String, password: String? = null, onSuccess: () -> Unit = {}) {
        val token = settings.authToken ?: return
        _state.update { it.copy(authBusy = true, authError = null) }
        viewModelScope.launch {
            runCatching {
                gateway.unlinkOAuth(
                    "Bearer $token",
                    UnlinkRequest(
                        provider = provider,
                        password = password?.takeIf { it.isNotBlank() },
                    ),
                )
            }.onSuccess { resp ->
                if (!resp.error.isNullOrBlank()) {
                    _state.update { it.copy(authBusy = false, authError = resp.error) }
                } else {
                    _state.update {
                        it.copy(
                            authBusy = false,
                            authError = null,
                            linked = resp.linked ?: it.linked.filterNot { p -> p == provider },
                        )
                    }
                    refreshMe()
                    onSuccess()
                }
            }.onFailure { e ->
                _state.update { it.copy(authBusy = false, authError = extractHttpError(e) ?: "Не удалось отвязать сервис") }
            }
        }
    }

    fun markOAuthStarted() {
        settings.pendingOAuthAtMs = System.currentTimeMillis()
    }

    /** Отзыв токенов на всех устройствах (сервер повышает версию токена), затем локальный выход. */
    fun logoutAllDevices() {
        val token = settings.authToken ?: return
        val request = readScope(token)
        viewModelScope.launch {
            try {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
                    runCatching { gateway.logoutAll("Bearer $token") }
                }
            } finally {
                if (request.canFinishLogout(readScope())) logout()
            }
        }
    }

    fun forgotPassword(email: String) {
        if (email.isBlank()) {
            _state.update { it.copy(authError = "Укажите почту") }; return
        }
        _state.update { it.copy(authBusy = true, authError = null) }
        viewModelScope.launch {
            runCatching { gateway.forgotPassword(com.anipulse.app.data.ForgotRequest(email.trim())) }
                .onSuccess { _state.update { it.copy(authBusy = false, resetCodeSent = true) } }
                .onFailure { e ->
                    _state.update { it.copy(authBusy = false, authError = extractHttpError(e) ?: "Ошибка сети") }
                }
        }
    }

    fun resetPassword(email: String, code: String, password: String) {
        if (code.isBlank() || password.length < 8 || password.length > 128) {
            _state.update { it.copy(authError = "Введите код и пароль (8–128 символов)") }; return
        }
        authCall { gateway.resetPassword(com.anipulse.app.data.ResetRequest(email.trim(), code.trim(), password)) }
    }

    fun clearAuthError() = _state.update { it.copy(authError = null, resetCodeSent = false) }

    fun startTvQrLogin() {
        tvQrPollJob?.cancel()
        _state.update { it.copy(tvQrBusy = true, tvQrError = null, tvQrCode = null, tvQrUrl = null) }
        tvQrPollJob = viewModelScope.launch {
            val res = runCatching { gateway.requestTvLoginCode() }.getOrElse { e ->
                if (e is kotlinx.coroutines.CancellationException) throw e
                _state.update { it.copy(tvQrBusy = false, tvQrError = extractHttpError(e) ?: "Не удалось получить QR-код") }
                return@launch
            }
            if (!res.ok || res.code.isBlank() || res.pollSecret.isBlank()) {
                _state.update { it.copy(tvQrBusy = false, tvQrError = res.error ?: "Не удалось создать код входа") }
                return@launch
            }
            val verifyUrl = res.verifyUrl.ifBlank { "${com.anipulse.app.data.Api.activeOrigin()}/tv?code=${res.code}" }
            _state.update {
                it.copy(
                    tvQrCode = res.code,
                    tvQrUrl = verifyUrl,
                    tvQrBusy = false,
                    tvQrError = null,
                )
            }
            val deadlineMs = System.currentTimeMillis() + res.expiresInSec.coerceIn(30, 600) * 1000L
            while (System.currentTimeMillis() < deadlineMs) {
                kotlinx.coroutines.delay(2500L)
                val poll = try {
                    gateway.pollTvLogin(com.anipulse.app.data.TvLoginPollRequest(res.code, res.pollSecret))
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val httpCode = (e as? retrofit2.HttpException)?.code()
                    val msg = extractHttpError(e)
                    when (httpCode) {
                        410 -> {
                            _state.update { it.copy(tvQrError = msg ?: "Срок действия кода истёк — обновите QR") }
                            return@launch
                        }
                        400, 403 -> {
                            _state.update { it.copy(tvQrError = msg ?: "Код недействителен — обновите QR") }
                            return@launch
                        }
                        else -> continue
                    }
                }
                when (poll.status) {
                    "approved" -> {
                        val token = poll.token
                        if (!token.isNullOrBlank()) {
                            clearAccountPrefsIfSwitchingUser(token)
                            if (!saveSession(token)) {
                                _state.update { it.copy(tvQrBusy = false, tvQrCode = null, tvQrUrl = null,
                                    tvQrError = "Не удалось сохранить вход на телевизоре") }
                                return@launch
                            }
                            settings.authNick = poll.nick
                            settings.authEmail = poll.email
                            lastSyncedToken = token
                            sessionEventBus.clearSessionExpired()
                            _state.update {
                                it.copy(
                                    nick = poll.nick,
                                    email = poll.email,
                                    tvQrCode = null,
                                    tvQrUrl = null,
                                    tvQrBusy = false,
                                    tvQrError = null,
                                    authError = null,
                                )
                            }
                            runCatching { syncRepository.syncAll() }
                            refreshLocalStatsNow()
                            refreshStatsAndLeaderboard()
                            refreshMe()
                            refreshWave3Data()
                            notifyAuthChanged()
                            return@launch
                        }
                    }
                    "expired" -> {
                        _state.update { it.copy(tvQrError = poll.error ?: "Срок действия кода истёк — обновите QR") }
                        return@launch
                    }
                    "denied", "forbidden", "invalid" -> {
                        _state.update { it.copy(tvQrError = poll.error ?: "Вход отклонён") }
                        return@launch
                    }
                }
            }
            _state.update { it.copy(tvQrError = "Срок действия кода истёк — обновите QR") }
        }
    }

    fun cancelTvQrLogin() {
        tvQrPollJob?.cancel()
        tvQrPollJob = null
        _state.update { it.copy(tvQrCode = null, tvQrUrl = null, tvQrBusy = false, tvQrError = null) }
    }

    fun sendBugReport(text: String, contact: String) {
        if (text.isBlank()) {
            _state.update { it.copy(bugReportError = "Опишите проблему") }; return
        }
        _state.update { it.copy(bugReportBusy = true, bugReportError = null) }
        viewModelScope.launch {
            val body = com.anipulse.app.data.BugReportRequest(
                text = text.trim(),
                contact = contact.trim().ifBlank { null },
                device = android.os.Build.MODEL,
                osVersion = "Android ${android.os.Build.VERSION.RELEASE}",
                appVersion = "${com.anipulse.app.BuildConfig.VERSION_NAME} (${com.anipulse.app.BuildConfig.VERSION_CODE})",
            )
            runCatching { gateway.sendBugReport(settings.authToken?.let { "Bearer $it" }, body) }
                .onSuccess { _state.update { it.copy(bugReportBusy = false, bugReportSent = true) } }
                .onFailure { e ->
                    _state.update { it.copy(bugReportBusy = false, bugReportError = extractHttpError(e) ?: "Ошибка сети") }
                }
        }
    }

    fun clearBugReport() = _state.update { it.copy(bugReportError = null, bugReportSent = false) }

    fun currentToken(): String? = settings.authToken
    val gatewayApi: GatewayApi get() = gateway

    private fun loadProfileMeta(token: String, nick: String) {
        viewModelScope.launch {
            runCatching { gateway.userCard("Bearer $token", nick) }.onSuccess { card ->
                if (settings.authToken != token) return@onSuccess
                _state.update {
                    it.copy(
                        bio = card.bio,
                        favoriteGenre = card.favoriteGenre.orEmpty(),
                    )
                }
            }
        }
    }

    fun resetBindEmailState() {
        _state.update {
            it.copy(
                bindEmailBusy = false,
                bindEmailCodeSent = false,
                bindEmailError = null,
                bindEmailSuccess = null,
            )
        }
    }

    fun requestBindEmail(email: String) {
        val token = settings.authToken ?: return
        val clean = email.trim().lowercase()
        if (!Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$").matches(clean) || clean.endsWith("@social.anipulse")) {
            _state.update { it.copy(bindEmailError = "Укажите корректную почту") }
            return
        }
        _state.update { it.copy(bindEmailBusy = true, bindEmailError = null, bindEmailSuccess = null) }
        viewModelScope.launch {
            runCatching {
                gateway.requestBindEmail("Bearer $token", com.anipulse.app.data.BindEmailRequestDto(clean))
            }.onSuccess {
                _state.update { it.copy(bindEmailBusy = false, bindEmailCodeSent = true, bindEmailError = null) }
            }.onFailure { e ->
                _state.update {
                    it.copy(bindEmailBusy = false, bindEmailError = extractHttpError(e) ?: "Не удалось отправить код")
                }
            }
        }
    }

    fun confirmBindEmail(email: String, code: String, password: String, onSuccess: () -> Unit = {}) {
        val token = settings.authToken ?: return
        val cleanEmail = email.trim().lowercase()
        val cleanCode = code.trim()
        if (cleanCode.length < 6) {
            _state.update { it.copy(bindEmailError = "Введите 6-значный код из письма") }
            return
        }
        if (password.length < 8 || password.length > 128) {
            _state.update { it.copy(bindEmailError = "Пароль: от 8 до 128 символов") }
            return
        }
        _state.update { it.copy(bindEmailBusy = true, bindEmailError = null, bindEmailSuccess = null) }
        viewModelScope.launch {
            runCatching {
                gateway.confirmBindEmail(
                    "Bearer $token",
                    com.anipulse.app.data.BindEmailConfirmDto(cleanEmail, cleanCode, password),
                )
            }.onSuccess { resp ->
                if (!resp.ok || resp.token.isNullOrBlank() || resp.email.isNullOrBlank()) {
                    _state.update { it.copy(bindEmailBusy = false, bindEmailError = resp.error ?: "Не удалось привязать почту") }
                } else {
                    if (!saveSession(resp.token)) {
                        _state.update { it.copy(bindEmailBusy = false, bindEmailError = "Войдите снова, чтобы обновить сессию") }
                        return@launch
                    }
                    settings.authEmail = resp.email
                    lastSyncedToken = resp.token
                    sessionEventBus.clearSessionExpired()
                    _state.update {
                        it.copy(
                            bindEmailBusy = false,
                            bindEmailCodeSent = false,
                            bindEmailError = null,
                            bindEmailSuccess = "Почта и пароль привязаны. Вход через Яндекс/VK сохранён.",
                            email = resp.email,
                            emailVerified = true,
                        )
                    }
                    notifyAuthChanged()
                    refreshMe()
                    onSuccess()
                }
            }.onFailure { e ->
                _state.update {
                    it.copy(bindEmailBusy = false, bindEmailError = extractHttpError(e) ?: "Не удалось привязать почту")
                }
            }
        }
    }

    fun verifyEmail(code: String) {
        val token = settings.authToken ?: return
        val clean = code.trim()
        if (clean.length < 4) {
            _state.update { it.copy(verifyMessage = "Введите код из письма") }
            return
        }
        _state.update { it.copy(verifyBusy = true, verifyMessage = null) }
        viewModelScope.launch {
            runCatching { gateway.verifyEmail("Bearer $token", com.anipulse.app.data.VerifyRequest(clean)) }
                .onSuccess {
                    _state.update {
                        it.copy(
                            emailVerified = true,
                            verifyBusy = false,
                            verifyMessage = "Почта подтверждена!",
                        )
                    }
                }
                .onFailure { e ->
                    _state.update { it.copy(verifyBusy = false, verifyMessage = extractHttpError(e) ?: "Неверный или устаревший код") }
                }
        }
    }

    fun resendVerificationCode() {
        val token = settings.authToken ?: return
        if (_state.value.resendCooldownSec > 0) return
        _state.update { it.copy(verifyBusy = true, verifyMessage = null) }
        viewModelScope.launch {
            runCatching { gateway.resendCode("Bearer $token") }
                .onSuccess {
                    _state.update { it.copy(verifyBusy = false, verifyMessage = "Новый код отправлен на почту", resendCooldownSec = 60) }
                    for (sec in 59 downTo 0) {
                        kotlinx.coroutines.delay(1000)
                        _state.update { it.copy(resendCooldownSec = sec) }
                    }
                }
                .onFailure { e ->
                    _state.update { it.copy(verifyBusy = false, verifyMessage = extractHttpError(e) ?: "Не удалось отправить код") }
                }
        }
    }

    fun saveProfileInfo(bio: String, favoriteGenre: String) {
        val token = settings.authToken ?: return
        val cleanBio = bio.trim().take(200)
        val cleanGenre = favoriteGenre.trim().take(40)
        _state.update { it.copy(profileSaveBusy = true, profileSaveMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.updateProfile(
                    "Bearer $token",
                    com.anipulse.app.data.ProfileUpdateRequest(
                        bio = cleanBio,
                        favoriteGenre = cleanGenre,
                    ),
                )
            }.onSuccess {
                _state.update {
                    it.copy(
                        bio = cleanBio,
                        favoriteGenre = cleanGenre,
                        profileSaveBusy = false,
                        profileSaveMessage = "Сохранено",
                    )
                }
            }.onFailure { e ->
                _state.update { it.copy(profileSaveBusy = false, profileSaveMessage = extractHttpError(e) ?: "Не удалось сохранить профиль") }
            }
        }
    }

    /** Получает короткоживущий одноразовый код привязки. Bearer-токен не попадает в URL браузера. */
    fun createOAuthLinkCode(onReady: (String) -> Unit) {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runCatching { gateway.createOAuthLinkCode("Bearer $token") }
                .onSuccess { response -> response.code?.let(onReady) }
                .onFailure { _state.update { it.copy(authError = "Не удалось начать привязку сервиса") } }
        }
    }

    /** Подтянуть аккаунт и настройки плеера после возврата из OAuth или плеера. */
    fun syncFromSettings() {
        val prevToken = lastSyncedToken
        val token = settings.authToken
        val effectiveNick = if (token != null) settings.authNick else null
        val effectiveEmail = if (token != null) settings.authEmail else null
        val effectiveAdmin = token != null && settings.authAdmin
        if (token != null && token != prevToken) {
            sessionEventBus.clearSessionExpired()
        }
        val authChanged = token != prevToken ||
            effectiveNick != _state.value.nick ||
            (token != null && _state.value.userId == 0L)
        _state.update {
            it.copy(
                autoSkipOpening = settings.autoSkipOpening,
                autoSkipRecap = settings.autoSkipRecap,
                autoSkipEnding = com.anipulse.app.data.PlayerUiPrefs.isAutoSkipEnding(context),
                autoNextEpisode = settings.autoNextEpisode,
                preferredDubType = settings.preferredDubType,
                preferredQuality = settings.preferredQuality,
                downloadWifiOnly = settings.downloadWifiOnly,
                anime4kEnabled = com.anipulse.app.data.PlayerUiPrefs.isAnime4kEnabled(context),
            )
        }
        if (authChanged) {
            lastSyncedToken = token
            rankings.cancel()
            _state.update { cur ->
                val reset = cur.resetAccountState().copy(
                    nick = effectiveNick,
                    email = effectiveEmail,
                    avatarId = settings.avatarId,
                    admin = effectiveAdmin,
                )
                if (token == null) {
                    reset.copy(
                        watchedEpisodes = cur.watchedEpisodes,
                        watchTimeMs = cur.watchTimeMs,
                        startedTitles = cur.startedTitles,
                        favoritesCount = cur.favoritesCount,
                        watchingTitles = cur.watchingTitles,
                        plannedTitles = cur.plannedTitles,
                        completedTitles = cur.completedTitles,
                    )
                } else {
                    reset
                }
            }
            if (token == null) {
                viewModelScope.launch { refreshLocalStatsNow() }
            }
            token?.let { t ->
                viewModelScope.launch {
                    runCatching { gateway.me("Bearer $t") }.onSuccess { me ->
                        if (settings.authToken != t) return@onSuccess
                        if (me.nick != null) {
                            sessionEventBus.clearSessionExpired()
                            settings.authNick = me.nick
                            settings.authEmail = me.email
                            settings.avatarId = me.avatar
                            settings.authAdmin = me.admin
                            syncAccentFromSupporter(me.supporter)
                            _state.update {
                                it.copy(
                                    userId = me.userId,
                                    nick = me.nick,
                                    email = me.email,
                                    linked = me.linked,
                                    avatarId = me.avatar,
                                    avatarRev = me.avatarRev,
                                    emailVerified = me.emailVerified,
                                    admin = me.admin,
                                    supporter = me.supporter,
                                )
                            }
                            loadProfileMeta(t, me.nick)
                            refreshMoments()
                            refreshWave3Data()
                            if (me.admin) {
                                refreshAnalytics()
                                refreshAdminAnnouncement()
                            }
                            runCatching { syncRepository.syncAll() }
                            refreshLocalStatsNow()
                            refreshStatsAndLeaderboard()
                        } else {
                            handleSessionExpired()
                        }
                    }.onFailure { e ->
                        if (settings.authToken == t && (e as? retrofit2.HttpException)?.code() == 401) {
                            handleSessionExpired()
                        }
                    }
                }
            }
        }
    }

    /** Пересчитать локальные счётчики (после смены семейного профиля или импорта). */
    fun refreshLocalStats() {
        viewModelScope.launch { refreshLocalStatsNow() }
    }

    /** Обновление локальных и серверных счётчиков при возврате на вкладку «Профиль» (с 20с защитой от лишних запросов). */
    fun onResumeRefresh(force: Boolean = false) {
        val token = settings.authToken
        val effectiveNick = if (token != null) settings.authNick else null
        val authChanged = token != lastSyncedToken ||
            effectiveNick != _state.value.nick ||
            (token != null && _state.value.userId == 0L)
        syncFromSettings()
        viewModelScope.launch { refreshLocalStatsNow() }
        val now = System.currentTimeMillis()
        if (!force && !authChanged && now - lastResumeRefreshAtMs < 20_000L) return
        lastResumeRefreshAtMs = now
        if (!authChanged) refreshMe()
        if (!_state.value.leaderboardBusy) {
            refreshStatsAndLeaderboard()
        }
    }

    /** Смена аватара: локально всегда, на сервере — если вошли. */
    fun setAvatar(id: Int) {
        settings.avatarId = id
        _state.update { it.copy(avatarId = id) }
        settings.authToken?.let { token ->
            viewModelScope.launch {
                runCatching { gateway.setAvatar("Bearer $token", com.anipulse.app.data.AvatarRequest(id)) }
            }
        }
    }

    /** Загрузка своей аватарки: bytes — уже сжатый JPEG (экран жмёт до 256px). */
    fun uploadAvatar(bytes: ByteArray) {
        val token = settings.authToken ?: run {
            _state.update { it.copy(avatarUploadError = "Войдите в аккаунт") }; return
        }
        _state.update { it.copy(avatarUploadError = null) }
        viewModelScope.launch {
            val b64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
            runCatching { gateway.uploadAvatar("Bearer $token", com.anipulse.app.data.AvatarUploadRequest(b64)) }
                .onSuccess { r ->
                    if (r.ok) {
                        settings.avatarId = -1
                        _state.update { it.copy(avatarId = -1, avatarRev = r.avatarRev) }
                    } else {
                        _state.update { it.copy(avatarUploadError = r.error ?: "Не удалось загрузить") }
                    }
                }
                .onFailure { e ->
                    _state.update { it.copy(avatarUploadError = extractHttpError(e) ?: "Не удалось загрузить — проверьте соединение") }
                }
        }
    }

    private suspend fun refreshLocalStatsNow() {
        val scope = readScope()
        val watchedEpisodes = runCatching { progressDao.watchedEpisodes() }.getOrDefault(0)
        val watchTimeMs = runCatching { progressDao.totalWatchTimeMs() }.getOrDefault(0L)
        val startedTitles = runCatching { progressDao.startedTitles() }.getOrDefault(0)
        val favoritesCount = runCatching { favoriteDao.count() }.getOrDefault(0)
        val watchingTitles = runCatching { favoriteDao.countByStatus("watching") }.getOrDefault(0)
        val plannedTitles = runCatching { favoriteDao.countByStatus("planned") }.getOrDefault(0)
        val completedTitles = runCatching { favoriteDao.countByStatus("completed") }.getOrDefault(0)
        if (!scope.accepts(readScope())) return
        _state.update {
            it.withActiveProfile(scope.profileId).copy(
                watchedEpisodes = watchedEpisodes,
                watchTimeMs = watchTimeMs,
                startedTitles = startedTitles,
                favoritesCount = favoritesCount,
                watchingTitles = watchingTitles,
                plannedTitles = plannedTitles,
                completedTitles = completedTitles,
            )
        }
    }

    fun refresh() {
        viewModelScope.launch { refreshLocalStatsNow() }
    }

    fun refreshStatsAndLeaderboard(period: String = _state.value.leaderboardPeriod) {
        rankings.refresh(period)
    }

    fun setLeaderboardPeriod(period: String) {
        if (period == _state.value.leaderboardPeriod) return
        refreshStatsAndLeaderboard(period)
    }

    fun toggleLeaderboard(show: Boolean, period: String = _state.value.leaderboardPeriod) {
        _state.update { it.copy(showLeaderboardDialog = show) }
        if (show) refreshStatsAndLeaderboard(period)
    }

    fun setAutoSkipOpening(v: Boolean) { settings.autoSkipOpening = v; _state.update { it.copy(autoSkipOpening = v) } }
    fun setAutoSkipRecap(v: Boolean) { settings.autoSkipRecap = v; _state.update { it.copy(autoSkipRecap = v) } }
    fun setAutoNextEpisode(v: Boolean) { settings.autoNextEpisode = v; _state.update { it.copy(autoNextEpisode = v) } }
    fun setPreferredDubType(type: String) {
        val safe = if (type == "sub") "sub" else "voice"
        settings.preferredDubType = safe
        _state.update { it.copy(preferredDubType = safe) }
    }
    fun setPreferredQuality(quality: Int) {
        val safe = if (quality in listOf(0, 360, 480, 720, 1080)) quality else 0
        settings.preferredQuality = safe
        _state.update { it.copy(preferredQuality = safe) }
    }
    fun setDownloadWifiOnly(wifiOnly: Boolean) {
        settings.downloadWifiOnly = wifiOnly
        _state.update { it.copy(downloadWifiOnly = wifiOnly) }
    }

    fun setAnime4kEnabled(enabled: Boolean) {
        com.anipulse.app.data.PlayerUiPrefs.setAnime4kEnabled(context, enabled)
        _state.update { it.copy(anime4kEnabled = enabled) }
    }

    fun setAutoSkipEnding(enabled: Boolean) {
        com.anipulse.app.data.PlayerUiPrefs.setAutoSkipEnding(context, enabled)
        _state.update { it.copy(autoSkipEnding = enabled) }
    }

    fun refreshAdminAnnouncement() {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runCatching { gateway.adminAnnouncement("Bearer $token") }.onSuccess { res ->
                if (settings.authToken != token || !settings.authAdmin) return@onSuccess
                _state.update { it.copy(adminAnnActive = res.active) }
            }
        }
    }

    fun publishAdminAnnouncement(
        title: String,
        body: String,
        audience: String,
        action: String,
        actionLabel: String,
        actionUrl: String,
        sendPush: Boolean,
        ttlDays: Int,
    ) {
        val token = settings.authToken ?: return
        if (title.trim().length < 2 || body.trim().length < 2) {
            _state.update { it.copy(adminAnnError = "Заполните заголовок и текст объявления", adminAnnMessage = null) }
            return
        }
        _state.update { it.copy(adminAnnBusy = true, adminAnnError = null, adminAnnMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.publishAdminAnnouncement(
                    "Bearer $token",
                    com.anipulse.app.data.AdminAnnouncementRequest(
                        title = title.trim(),
                        body = body.trim(),
                        audience = audience,
                        action = action,
                        actionLabel = actionLabel.trim(),
                        actionUrl = actionUrl.trim(),
                        sendPush = sendPush,
                        ttlDays = ttlDays,
                    ),
                )
            }.onSuccess { res ->
                if (res.ok) {
                    _state.update {
                        it.copy(
                            adminAnnBusy = false,
                            adminAnnActive = res.active,
                            adminAnnMessage = if (sendPush) "Опубликовано (пуш в шторку включён)" else "Объявление опубликовано",
                            adminAnnError = null,
                        )
                    }
                } else {
                    _state.update { it.copy(adminAnnBusy = false, adminAnnError = res.error ?: "Ошибка публикации") }
                }
            }.onFailure { err ->
                _state.update { it.copy(adminAnnBusy = false, adminAnnError = extractHttpError(err) ?: err.message ?: "Ошибка сети") }
            }
        }
    }

    fun clearAdminAnnouncement() {
        val token = settings.authToken ?: return
        _state.update { it.copy(adminAnnBusy = true, adminAnnError = null, adminAnnMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.publishAdminAnnouncement(
                    "Bearer $token",
                    com.anipulse.app.data.AdminAnnouncementRequest(clear = true),
                )
            }.onSuccess { res ->
                if (res.ok) {
                    _state.update { it.copy(adminAnnBusy = false, adminAnnActive = null, adminAnnMessage = "Объявление снято") }
                } else {
                    _state.update { it.copy(adminAnnBusy = false, adminAnnError = res.error ?: "Ошибка снятия") }
                }
            }.onFailure { err ->
                _state.update { it.copy(adminAnnBusy = false, adminAnnError = extractHttpError(err) ?: err.message ?: "Ошибка сети") }
            }
        }
    }

    fun adminManageSupporter(nick: String, days: Int? = 30, revoke: Boolean = false) {
        val token = settings.authToken ?: return
        val cleanNick = nick.trim()
        if (cleanNick.isEmpty()) {
            _state.update { it.copy(adminSupporterError = "Введите ник пользователя", adminSupporterMessage = null) }
            return
        }
        _state.update { it.copy(adminSupporterBusy = true, adminSupporterError = null, adminSupporterMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.adminSupporter(
                    "Bearer $token",
                    com.anipulse.app.data.AdminSupporterRequest(
                        nick = cleanNick,
                        days = if (revoke) null else (days ?: 30),
                        revoke = if (revoke) true else null,
                    ),
                )
            }.onSuccess { res ->
                if (res.ok) {
                    val msg = if (revoke) {
                        "Статус «Хранитель» у $cleanNick отозван"
                    } else {
                        "Статус «Хранитель» выдан $cleanNick на ${days ?: 30} дн."
                    }
                    _state.update { it.copy(adminSupporterBusy = false, adminSupporterMessage = msg, adminSupporterError = null) }
                    refreshStatsAndLeaderboard()
                } else {
                    _state.update {
                        it.copy(
                            adminSupporterBusy = false,
                            adminSupporterError = res.error ?: "Не удалось обновить статус",
                        )
                    }
                }
            }.onFailure { err ->
                _state.update {
                    it.copy(
                        adminSupporterBusy = false,
                        adminSupporterError = extractHttpError(err) ?: err.message ?: "Ошибка сети",
                    )
                }
            }
        }
    }

    fun updateSupporterSettings(
        frame: String? = null,
        hideName: Boolean? = null,
        accentTheme: String? = null,
        bannerPreset: String? = null,
        tgPushEnabled: Boolean? = null,
        tgDubFilter: String? = null,
    ) {
        val token = settings.authToken ?: return
        _state.update { it.copy(supporterSaveBusy = true, supporterSaveMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.updateSupporter(
                    "Bearer $token",
                    com.anipulse.app.data.SupporterUpdateRequest(
                        frame = frame,
                        hideName = hideName,
                        accentTheme = accentTheme,
                        bannerPreset = bannerPreset,
                        tgPushEnabled = tgPushEnabled,
                        tgDubFilter = tgDubFilter,
                    ),
                )
            }.onSuccess { res ->
                val updated = res.supporter
                if (res.ok && updated != null) {
                    val effectiveAccent = if (updated.plusActive) updated.accentTheme else "default"
                    com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, effectiveAccent)
                }
                _state.update {
                    it.copy(
                        supporter = updated ?: it.supporter,
                        supporterSaveBusy = false,
                        supporterSaveMessage = if (res.ok) "Сохранено и синхронизировано с сайтом" else (res.error ?: "Не удалось сохранить"),
                        tgLinkMessage = if (tgPushEnabled != null || tgDubFilter != null) {
                            if (res.ok) "Настройки пушей сохранены" else (res.error ?: "Ошибка сохранения")
                        } else it.tgLinkMessage,
                    )
                }
                if (res.ok) {
                    notifyAuthChanged()
                    refreshStatsAndLeaderboard()
                }
            }.onFailure { e ->
                _state.update {
                    it.copy(
                        supporterSaveBusy = false,
                        supporterSaveMessage = extractHttpError(e) ?: "Не удалось сохранить настройки",
                    )
                }
            }
        }
    }

    fun requestTelegramLink(openImmediately: Boolean = false) {
        val token = settings.authToken ?: return
        _state.update { it.copy(tgLinkBusy = true, tgLinkMessage = null) }
        viewModelScope.launch {
            runCatching { gateway.createTgLinkCode("Bearer $token") }.onSuccess { res ->
                if (res.ok && res.deepLink.isNotBlank()) {
                    _state.update {
                        it.copy(
                            tgLinkBusy = false,
                            tgDeepLink = res.deepLink,
                            tgLinkMessage = "Откройте @${res.botUsername} и нажмите «Запустить»",
                        )
                    }
                    if (openImmediately) {
                        com.anipulse.app.ui.common.openExternalUrl(context, res.deepLink)
                    }
                } else {
                    _state.update {
                        it.copy(tgLinkBusy = false, tgLinkMessage = res.error ?: "Не удалось создать ссылку")
                    }
                }
            }.onFailure { e ->
                _state.update { it.copy(tgLinkBusy = false, tgLinkMessage = extractHttpError(e) ?: "Ошибка сети") }
            }
        }
    }

    fun unlinkTelegram() {
        val token = settings.authToken ?: return
        _state.update { it.copy(tgLinkBusy = true, tgLinkMessage = null) }
        viewModelScope.launch {
            runCatching { gateway.unlinkTg("Bearer $token") }.onSuccess { res ->
                _state.update {
                    it.copy(
                        supporter = res.supporter ?: it.supporter,
                        tgLinkBusy = false,
                        tgDeepLink = null,
                        tgLinkMessage = if (res.ok) "Telegram отвязан, тег снят" else (res.error ?: "Не удалось отвязать"),
                    )
                }
                if (res.ok) notifyAuthChanged()
            }.onFailure { e ->
                _state.update { it.copy(tgLinkBusy = false, tgLinkMessage = extractHttpError(e) ?: "Ошибка сети") }
            }
        }
    }

    fun sendTelegramTestPush() {
        val token = settings.authToken ?: return
        _state.update { it.copy(tgLinkBusy = true, tgLinkMessage = null) }
        viewModelScope.launch {
            runCatching { gateway.sendTgTestPush("Bearer $token") }.onSuccess { res ->
                _state.update {
                    it.copy(
                        tgLinkBusy = false,
                        tgLinkMessage = if (res.ok) "Тестовое сообщение отправлено в ЛС от @anipulsetv_bot" else (res.error ?: "Не удалось отправить проверку"),
                    )
                }
            }.onFailure { e ->
                _state.update { it.copy(tgLinkBusy = false, tgLinkMessage = extractHttpError(e) ?: "Ошибка сети или слишком частая проверка") }
            }
        }
    }

    fun uploadBanner(bytes: ByteArray) {
        val token = settings.authToken ?: return
        _state.update { it.copy(supporterSaveBusy = true, supporterSaveMessage = null) }
        viewModelScope.launch {
            val b64 = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
            }
            runCatching {
                gateway.uploadBanner("Bearer $token", com.anipulse.app.data.AvatarUploadRequest(b64))
            }.onSuccess { res ->
                _state.update {
                    it.copy(
                        supporter = res.supporter ?: it.supporter,
                        supporterSaveBusy = false,
                        supporterSaveMessage = if (res.ok) "Обложка профиля обновлена" else (res.error ?: "Не удалось загрузить обложку"),
                    )
                }
                if (res.ok) notifyAuthChanged()
            }.onFailure { e ->
                _state.update {
                    it.copy(
                        supporterSaveBusy = false,
                        supporterSaveMessage = extractHttpError(e) ?: "Не удалось загрузить обложку",
                    )
                }
            }
        }
    }

    fun exportCollection(context: Context, format: String) {
        val token = settings.authToken ?: return
        val appCtx = context.applicationContext
        val isCsv = format.equals("csv", ignoreCase = true)
        val ext = if (isCsv) "csv" else "json"
        val mime = if (isCsv) "text/csv" else "application/json"
        _state.update { it.copy(customListBusy = true, customListMessage = null) }
        viewModelScope.launch {
            val result = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    val rawJson = gateway.exportProfile("Bearer $token", activeProfileQuery()).use { it.string() }
                    val payloadText = if (isCsv) exportJsonToCsv(rawJson) else rawJson
                    val contentBytes = payloadText.toByteArray(Charsets.UTF_8)
                    val dateStr = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())
                    val safeNick = (_state.value.nick ?: "profile")
                        .replace(Regex("[^A-Za-z0-9_-]"), "_")
                        .take(24)
                        .ifBlank { "profile" }
                    val fileName = "anipulse-${safeNick}-${dateStr}.${ext}"
                    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                        val values = android.content.ContentValues().apply {
                            put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, fileName)
                            put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime)
                            put(
                                android.provider.MediaStore.MediaColumns.RELATIVE_PATH,
                                android.os.Environment.DIRECTORY_DOWNLOADS + "/AniPulse",
                            )
                        }
                        val uri = appCtx.contentResolver.insert(
                            android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                            values,
                        ) ?: error("Не удалось создать файл")
                        appCtx.contentResolver.openOutputStream(uri)?.use { out ->
                            out.write(contentBytes)
                        } ?: error("Не удалось записать файл")
                        "Загрузки/AniPulse/$fileName"
                    } else {
                        val baseDir = appCtx.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS)
                            ?: error("Хранилище недоступно")
                        val dir = java.io.File(baseDir, "AniPulse").apply { mkdirs() }
                        val file = java.io.File(dir, fileName)
                        file.writeBytes(contentBytes)
                        "AniPulse/$fileName"
                    }
                }
            }
            result.onSuccess { savedPath ->
                val msg = "Сохранено: $savedPath"
                _state.update { it.copy(customListBusy = false, customListMessage = msg) }
                android.widget.Toast.makeText(appCtx, msg, android.widget.Toast.LENGTH_SHORT).show()
            }.onFailure { e ->
                val msg = extractHttpError(e) ?: "Не удалось экспортировать коллекцию"
                _state.update { it.copy(customListBusy = false, customListMessage = msg) }
                android.widget.Toast.makeText(appCtx, msg, android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun importFromShikimori(nickname: String, includeHold: Boolean) {
        val token = settings.authToken ?: return
        val clean = nickname.trim()
        if (clean.length < 2) {
            _state.update { it.copy(shikiImportMessage = "Введите ник на Shikimori") }
            return
        }
        _state.update { it.copy(shikiImportBusy = true, shikiImportMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.importShikimori(
                    "Bearer $token",
                    com.anipulse.app.data.ShikimoriImportRequest(
                        nickname = clean,
                        includeHold = includeHold,
                        profileId = activeProfileQuery(),
                    ),
                )
            }.onSuccess { res ->
                if (res.ok) {
                    runCatching { syncRepository.syncAll() }
                    refreshLocalStatsNow()
                    notifyAuthChanged()
                    _state.update {
                        it.copy(
                            shikiImportBusy = false,
                            shikiImportMessage = "Импортировано ${res.imported} тайтлов (${res.nick}), пропущено ${res.skipped}",
                        )
                    }
                } else {
                    _state.update {
                        it.copy(shikiImportBusy = false, shikiImportMessage = res.error ?: "Не удалось импортировать")
                    }
                }
            }.onFailure { e ->
                _state.update {
                    it.copy(shikiImportBusy = false, shikiImportMessage = extractHttpError(e) ?: e.message ?: "Ошибка импорта")
                }
            }
        }
    }

    fun refreshMoments() {
        val token = settings.authToken ?: return
        val scope = readScope(token)
        viewModelScope.launch {
            runCatching { gateway.moments("Bearer $token", profileId = scope.query) }.onSuccess { res ->
                if (!scope.accepts(readScope(), res.profileId)) return@onSuccess
                _state.update { it.withActiveProfile(scope.profileId).copy(moments = res.moments) }
            }
        }
    }

    fun deleteMoment(id: String) {
        val token = settings.authToken ?: return
        val scope = readScope(token)
        if (_state.value.activeProfileId != scope.profileId) return
        _state.update { it.copy(moments = it.moments.filterNot { m -> m.id == id }) }
        viewModelScope.launch {
            if (!scope.accepts(readScope())) return@launch
            runCatching { gateway.deleteMoment("Bearer $token", id, profileId = scope.query) }
        }
    }

    // ===== Волна 3: семейные профили, аналитика, списки, голосование =====

    fun refreshWave3Data() {
        val token = settings.authToken
        val bearer = token?.let { "Bearer $it" }
        val scope = readScope(token)
        _state.update { it.withActiveProfile(scope.profileId) }
        viewModelScope.launch {
            runCatching { gateway.featureVotes(bearer) }.onSuccess { v ->
                if (!scope.accepts(readScope())) return@launch
                _state.update { it.copy(featureVotes = v) }
            }
            if (!scope.accepts(readScope())) return@launch
            if (bearer == null) {
                _state.update {
                    it.copy(familyProfiles = emptyList(), profileAnalytics = null, customLists = emptyList(), moments = emptyList())
                }
                return@launch
            }
            runCatching { gateway.familyProfiles(bearer) }.onSuccess { res ->
                if (!scope.accepts(readScope())) return@launch
                _state.update { it.copy(familyProfiles = res.profiles) }
            }
            runCatching { gateway.profileAnalytics(bearer, scope.query) }.onSuccess { an ->
                if (!scope.accepts(readScope())) return@launch
                if (an.profileId == scope.profileId) _state.update { it.copy(profileAnalytics = an) }
            }
            runCatching { gateway.customLists(bearer) }.onSuccess { cl ->
                if (!scope.accepts(readScope())) return@launch
                _state.update { it.copy(customLists = cl.lists) }
            }
        }
    }

    fun switchFamilyProfile(profileId: String) {
        val token = settings.authToken ?: return
        _state.update { it.copy(familyProfileBusy = true, familyProfileMessage = null) }
        viewModelScope.launch {
            runCatching { syncRepository.switchFamilyProfile(profileId) }.onSuccess {
                if (settings.authToken != token || readScope(token).profileId != profileId) return@launch
                val name = _state.value.familyProfiles.firstOrNull { it.id == profileId }?.name ?: "Основной"
                _state.update {
                    it.withActiveProfile(profileId).copy(
                        familyProfileBusy = false,
                        familyProfileMessage = "Активный профиль: $name",
                    )
                }
                refreshWave3Data()
                refreshMoments()
                notifyAuthChanged()
                refreshLocalStatsNow()
            }.onFailure { e ->
                if (settings.authToken != token) return@launch
                _state.update { it.copy(familyProfileBusy = false, familyProfileMessage = extractHttpError(e) ?: e.message ?: "Не удалось переключить профиль") }
            }
        }
    }

    fun createFamilyProfile(name: String, avatar: String, color: String) {
        val token = settings.authToken ?: return
        _state.update { it.copy(familyProfileBusy = true, familyProfileMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.mutateFamilyProfile(
                    "Bearer $token",
                    com.anipulse.app.data.FamilyProfileMutationRequest(
                        action = "create",
                        name = name,
                        avatar = avatar,
                        color = color,
                    ),
                )
            }.onSuccess { res ->
                if (settings.authToken != token) return@launch
                _state.update {
                    it.copy(
                        familyProfiles = if (res.profiles.isNotEmpty()) res.profiles else it.familyProfiles,
                        familyProfileBusy = false,
                        familyProfileMessage = if (res.ok) "Профиль «$name» создан" else (res.error ?: "Не удалось создать профиль"),
                    )
                }
            }.onFailure { e ->
                if (settings.authToken != token) return@launch
                _state.update { it.copy(familyProfileBusy = false, familyProfileMessage = extractHttpError(e) ?: e.message ?: "Ошибка сети") }
            }
        }
    }

    fun deleteFamilyProfile(id: String) {
        val token = settings.authToken ?: return
        _state.update { it.copy(familyProfileBusy = true, familyProfileMessage = null) }
        viewModelScope.launch {
            val result = runCatching { syncRepository.deleteFamilyProfile(id, token) }
            if (settings.authToken != token) return@launch
            val active = com.anipulse.app.data.PlayerUiPrefs.getActiveProfileId(context)
            if (_state.value.activeProfileId != active) {
                _state.update { it.withActiveProfile(active) }
                refreshMoments()
                refreshWave3Data()
                notifyAuthChanged()
                refreshLocalStatsNow()
                if (settings.authToken != token) return@launch
            }
            result.onSuccess { res ->
                _state.update {
                    it.copy(
                        familyProfiles = if (res.profiles.isNotEmpty()) res.profiles else it.familyProfiles,
                        familyProfileBusy = false,
                        familyProfileMessage = if (res.ok) "Профиль удалён" else (res.error ?: "Не удалось удалить"),
                    )
                }
            }.onFailure { e ->
                _state.update { it.copy(familyProfileBusy = false, familyProfileMessage = extractHttpError(e) ?: "Ошибка сети") }
            }
        }
    }

    fun createCustomList(title: String, description: String, isPublic: Boolean) {
        val token = settings.authToken ?: return
        _state.update { it.copy(customListBusy = true, customListMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.mutateCustomList(
                    "Bearer $token",
                    com.anipulse.app.data.CustomListMutationRequest(
                        action = "create",
                        title = title,
                        description = description,
                        isPublic = isPublic,
                    ),
                )
            }.onSuccess { res ->
                if (settings.authToken != token) return@launch
                _state.update {
                    it.copy(
                        customLists = if (res.ok) res.lists else it.customLists,
                        customListBusy = false,
                        customListMessage = if (res.ok) "Подборка «$title» создана" else (res.error ?: "Не удалось создать"),
                    )
                }
            }.onFailure { e ->
                if (settings.authToken != token) return@launch
                _state.update { it.copy(customListBusy = false, customListMessage = extractHttpError(e) ?: "Ошибка сети") }
            }
        }
    }

    fun deleteCustomList(id: String) {
        val token = settings.authToken ?: return
        _state.update { it.copy(customListBusy = true, customListMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.mutateCustomList(
                    "Bearer $token",
                    com.anipulse.app.data.CustomListMutationRequest(action = "delete", id = id),
                )
            }.onSuccess { res ->
                if (settings.authToken != token) return@launch
                _state.update {
                    it.copy(
                        customLists = if (res.ok) res.lists else it.customLists,
                        customListBusy = false,
                        customListMessage = if (res.ok) "Подборка удалена" else res.error,
                    )
                }
            }.onFailure { e ->
                if (settings.authToken != token) return@launch
                _state.update { it.copy(customListBusy = false, customListMessage = extractHttpError(e) ?: "Ошибка сети") }
            }
        }
    }

    fun toggleFeatureVote(featureId: String) {
        val token = settings.authToken ?: return
        _state.update { it.copy(featureVoteBusy = true, featureVoteMessage = null) }
        viewModelScope.launch {
            runCatching {
                gateway.toggleFeatureVote("Bearer $token", com.anipulse.app.data.FeatureVoteRequest(featureId))
            }.onSuccess { res ->
                if (settings.authToken != token) return@launch
                _state.update {
                    it.copy(
                        featureVotes = if (res.ok) res else it.featureVotes,
                        featureVoteBusy = false,
                        featureVoteMessage = if (res.ok) null else res.error,
                    )
                }
            }.onFailure { e ->
                if (settings.authToken != token) return@launch
                _state.update { it.copy(featureVoteBusy = false, featureVoteMessage = extractHttpError(e) ?: "Не удалось сохранить голос") }
            }
        }
    }

    override fun onCleared() {
        tvQrPollJob?.cancel()
        super.onCleared()
    }
}

/** Преобразование JSON-экспорта коллекции в CSV (формат совпадает с веб-версией, с защитой от CSV Formula Injection). */
internal fun exportJsonToCsv(rawJson: String): String {
    fun esc(value: String): String {
        val trimmed = value.trimStart(' ', '\t', '\r', '\n')
        val needsPrefix = (value.isNotEmpty() && value[0] in charArrayOf('=', '+', '-', '@', '\t', '\r')) ||
            (trimmed.isNotEmpty() && trimmed[0] in charArrayOf('=', '+', '-', '@'))
        val safe = if (needsPrefix) "'$value" else value
        return "\"" + safe.replace("\"", "\"\"") + "\""
    }
    val root = runCatching { Json.parseToJsonElement(rawJson) as? JsonObject }.getOrNull()
    val favorites = (root?.get("favorites") as? JsonArray).orEmpty()
    val dateFmt = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).apply {
        timeZone = java.util.TimeZone.getTimeZone("UTC")
    }
    val rows = ArrayList<String>(favorites.size + 1)
    rows.add(listOf("Anime ID", "Название", "Статус", "Оценка", "Обновлено").joinToString(",") { esc(it) })
    favorites.forEach { el ->
        val obj = el as? JsonObject ?: return@forEach
        val animeId = (obj["animeId"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        val title = (obj["title"] as? JsonPrimitive)?.contentOrNull
            ?.takeIf { it.isNotBlank() }
            ?: if (animeId.isNotBlank()) "Аниме #$animeId" else ""
        val status = (obj["status"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        val score = (obj["score"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        val updatedMs = (obj["updatedAt"] as? JsonPrimitive)?.contentOrNull?.toLongOrNull()
        val updatedStr = if (updatedMs != null && updatedMs > 0L) dateFmt.format(java.util.Date(updatedMs)) else ""
        rows.add(listOf(animeId, title, status, score, updatedStr).joinToString(",") { esc(it) })
    }
    return "\uFEFF" + rows.joinToString("\r\n")
}

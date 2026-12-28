package com.anipulse.app.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.AppVersion
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.NetworkMonitor
import com.anipulse.app.data.SessionEventBus
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.SyncRepository
import com.anipulse.app.ui.common.launchForegroundPolling
import dagger.Lazy
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import retrofit2.HttpException
import javax.inject.Inject

/**
 * Профиль, тема оформления, проверка OTA-обновлений и фоновое восстановление сети/сессии.
 */
@HiltViewModel
class RootMenuViewModel @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: android.content.Context,
    private val gateway: GatewayApi,
    private val settings: SettingsStore,
    private val sessionEventBus: SessionEventBus,
    private val networkMonitor: NetworkMonitor,
    private val syncRepository: Lazy<SyncRepository>,
) : ViewModel() {

    /** Шапка профиля и настройки (реактивно: обновится после логина/смены аватара). */
    val nick = MutableStateFlow(if (settings.authToken != null) settings.authNick else null)
    val avatarId = MutableStateFlow(settings.avatarId)
    val userId = MutableStateFlow(0L)
    val supporter = MutableStateFlow<com.anipulse.app.data.SupporterInfoDto?>(null)
    val isDarkTheme = MutableStateFlow(settings.isDarkTheme)

    private var lastObservedToken: String? = settings.authToken

    /** Ненавязчивое уведомление об истёкшей сессии (HTTP 401) с сохранением локальной БД. */
    val sessionExpired: StateFlow<Boolean> = sessionEventBus.sessionExpired

    /** Доступное обновление (versionCode на сервере больше нашего) или null. */
    val update = MutableStateFlow<AppVersion?>(null)
    private var retryUpdateWhenOnline = false

    private suspend fun checkDirectUpdate() {
        if (!BuildConfig.ENABLE_OTA) return
        retryUpdateWhenOnline = false
        try {
            val latest = gateway.appVersion()
            if (latest.versionCode <= 0 || latest.url.isBlank()) {
                retryUpdateWhenOnline = true
                return
            }
            update.value = latest.takeIf { it.versionCode > BuildConfig.VERSION_CODE }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            retryUpdateWhenOnline = true
        }
    }

    /** Активное объявление с VPS, если пользователь его ещё не закрывал. */
    val activeAnnouncement = MutableStateFlow<com.anipulse.app.data.AnnouncementDto?>(null)

    fun toggleDarkTheme() {
        val newTheme = !isDarkTheme.value
        settings.isDarkTheme = newTheme
        isDarkTheme.value = newTheme
    }

    fun setDarkTheme(dark: Boolean) {
        settings.isDarkTheme = dark
        isDarkTheme.value = dark
    }

    fun dismissSessionExpired() {
        sessionEventBus.clearSessionExpired()
    }

    init {
        com.anipulse.app.data.PlayerUiPrefs.getAccentTheme(context)
        if (BuildConfig.ENABLE_OTA) {
            // Проверяем OTA при запуске и далее раз в 6 часов (не раз в минуту).
            viewModelScope.launchForegroundPolling(6L * 60L * 60L * 1000L) {
                checkDirectUpdate()
            }
        }
        com.anipulse.app.notify.AnnouncementWorker.ensureScheduled(context)
        refreshAnnouncement()
        refreshAuth()
        viewModelScope.launch {
            networkMonitor.onlineEvents.collect {
                if (BuildConfig.ENABLE_OTA && retryUpdateWhenOnline) launch { checkDirectUpdate() }
                launch(Dispatchers.IO) { runCatching { syncRepository.get().syncAll() } }
                refreshAnnouncement()
                refreshAuth()
            }
        }
    }

    fun refreshAnnouncement() {
        val token = settings.authToken
        viewModelScope.launch {
            runCatching { gateway.announcements(token?.let { "Bearer $it" }) }.onSuccess { res ->
                val ann = res.announcement
                val dismissed = com.anipulse.app.data.PlayerUiPrefs.getDismissedAnnouncementId(context)
                activeAnnouncement.value = if (ann != null && ann.id.isNotBlank() && ann.id != dismissed) ann else null
            }
        }
    }

    fun dismissAnnouncement(id: String) {
        com.anipulse.app.data.PlayerUiPrefs.dismissAnnouncement(context, id)
        if (activeAnnouncement.value?.id == id) activeAnnouncement.value = null
    }

    /** Обновляет шапку/поддержку при входе, выходе или смене статуса «Хранитель». */
    fun refreshAuth() {
        val token = settings.authToken
        if (token == null) {
            lastObservedToken = null
            nick.value = null
            avatarId.value = settings.avatarId
            userId.value = 0L
            supporter.value = null
            com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, "default")
            refreshAnnouncement()
            return
        }
        if (token != lastObservedToken) {
            lastObservedToken = token
            sessionEventBus.clearSessionExpired()
        }
        nick.value = settings.authNick
        avatarId.value = settings.avatarId
        viewModelScope.launch {
            runCatching { gateway.me("Bearer $token") }.onSuccess { me ->
                if (settings.authToken != token) return@onSuccess
                if (me.nick != null) {
                    sessionEventBus.clearSessionExpired()
                    settings.authNick = me.nick
                    settings.avatarId = me.avatar
                    settings.authAdmin = me.admin
                    nick.value = me.nick
                    avatarId.value = me.avatar
                    userId.value = me.userId
                    supporter.value = me.supporter
                    val serverAccent = if (me.supporter?.plusActive == true) {
                        me.supporter.accentTheme
                    } else {
                        "default"
                    }
                    com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, serverAccent)
                    refreshAnnouncement()
                } else {
                    handleSessionExpired(token)
                }
            }.onFailure { e ->
                if (settings.authToken != token) return@onFailure
                if ((e as? HttpException)?.code() == 401) {
                    handleSessionExpired(token)
                }
            }
        }
    }

    private fun handleSessionExpired(expiredToken: String) {
        if (settings.authToken != expiredToken) return
        lastObservedToken = null
        settings.authToken = null
        settings.authNick = null
        settings.authEmail = null
        settings.authAdmin = false
        nick.value = null
        userId.value = 0L
        supporter.value = null
        com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, "default")
        sessionEventBus.notifySessionExpired()
        runCatching {
            context.sendBroadcast(
                android.content.Intent(com.anipulse.app.MainActivity.ACTION_AUTH_CHANGED)
                    .setPackage(context.packageName),
            )
        }
    }
}

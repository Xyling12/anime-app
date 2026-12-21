package com.anipulse.app.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.AppVersion
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.ui.common.launchForegroundPolling
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/**
 * Профиль, тема оформления и проверка OTA-обновлений приложения.
 */
@HiltViewModel
class RootMenuViewModel @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: android.content.Context,
    private val gateway: GatewayApi,
    private val settings: SettingsStore,
) : ViewModel() {

    /** Шапка профиля и настройки (реактивно: обновится после логина/смены аватара). */
    val nick = MutableStateFlow(settings.authNick)
    val avatarId = MutableStateFlow(settings.avatarId)
    val userId = MutableStateFlow(0L)
    val supporter = MutableStateFlow<com.anipulse.app.data.SupporterInfoDto?>(null)
    val isDarkTheme = MutableStateFlow(settings.isDarkTheme)

    /** Доступное обновление (versionCode на сервере больше нашего) или null. */
    val update = MutableStateFlow<AppVersion?>(null)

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

    init {
        com.anipulse.app.data.PlayerUiPrefs.getAccentTheme(context)
        if (BuildConfig.ENABLE_OTA) {
            // Проверяем OTA при запуске и далее раз в 6 часов (не раз в минуту).
            viewModelScope.launchForegroundPolling(6L * 60L * 60L * 1000L) {
                runCatching { gateway.appVersion() }.onSuccess { v ->
                    if (v.versionCode > BuildConfig.VERSION_CODE && v.url.isNotBlank()) {
                        update.value = v
                    }
                }
            }
        }
        com.anipulse.app.notify.AnnouncementWorker.ensureScheduled(context)
        refreshAnnouncement()
        refreshAuth()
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
            nick.value = null
            avatarId.value = settings.avatarId
            userId.value = 0L
            supporter.value = null
            com.anipulse.app.data.PlayerUiPrefs.setAccentTheme(context, "default")
            refreshAnnouncement()
            return
        }
        nick.value = settings.authNick
        avatarId.value = settings.avatarId
        viewModelScope.launch {
            runCatching { gateway.me("Bearer $token") }.onSuccess { me ->
                if (settings.authToken != token) return@onSuccess
                if (me.nick != null) {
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
                }
            }
        }
    }
}

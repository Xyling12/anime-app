package com.anipulse.app.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Шина уведомлений об истечении сессии (HTTP 401):
 * позволяет показать пользователю ненавязчивый баннер повторного входа,
 * сохранив локальную БД (историю и «Моё») до переавторизации.
 */
@Singleton
class SessionEventBus @Inject constructor() {
    private val _sessionExpired = MutableStateFlow(false)
    val sessionExpired: StateFlow<Boolean> = _sessionExpired.asStateFlow()

    fun notifySessionExpired() {
        _sessionExpired.value = true
    }

    fun clearSessionExpired() {
        _sessionExpired.value = false
    }
}

package com.anipulse.app.notify

import com.anipulse.app.data.MeResponse
import retrofit2.HttpException

/**
 * Один экземпляр на запуск WorkManager. На другом устройстве могли удалить аккаунт
 * или завершить все сеансы, пока это приложение не открывали. Проверяем сеанс
 * до запросов по подпискам и ещё раз перед первой карточкой всей загруженной группы.
 */
internal class EpisodeSessionCheck(
    private val session: String?,
    private val current: () -> Boolean,
    private val me: suspend (String) -> MeResponse,
    private val expired: (String) -> Unit,
) {
    private var ready = false
    private var confirmed = false

    suspend fun beforeFetch(): Boolean {
        ready = verify()
        return ready
    }

    suspend fun beforePublish(): Boolean {
        if (!ready || !current()) return false
        if (!confirmed) {
            ready = false
            confirmed = verify()
            ready = confirmed
        }
        return confirmed
    }

    private suspend fun verify(): Boolean {
        if (!current()) return false
        val value = session ?: return true // Гость уже проверен по Room и настройкам.
        val owner = value.substringBefore('.').toLongOrNull()?.takeIf { it > 0L } ?: return false
        val profile = try {
            me("Bearer $value")
        } catch (error: HttpException) {
            // Сетевой сбой и ошибка сервиса не завершают сеанс. Worker повторит проверку.
            if (error.code() != 401) throw error
            if (current()) expired(value)
            return false
        }
        return current() && profile.userId == owner && !profile.nick.isNullOrBlank() && profile.error.isNullOrBlank()
    }
}

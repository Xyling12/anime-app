package com.anipulse.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withTimeoutOrNull

// Снимок живёт только на время запроса. Не включать данные сеанса в toString.
internal class LoginOrigin(private val session: String?, private val generation: Long) {
    fun matches(token: String?, account: Long) = session == token && generation == account

    companion object {
        fun capture(settings: SettingsStore) = synchronized(settings) {
            LoginOrigin(settings.authToken, localDataChanges.revisions.value.account)
        }
    }
}

internal enum class LoginResult(val error: String? = null) {
    Saved, Switched,
    Changed("Аккаунт или профиль изменился. Повторите вход."),
    Unsaved("Не удалось подтвердить сохранение прогресса. Войдите в прежний аккаунт и завершите синхронизацию перед сменой."),
    Failed("Не удалось сохранить вход на устройстве"),
}

// Одно решение относится только к ожидающему запросу. В диалог не передаются данные владельцев.
internal object ExpiredLoginPrompt {
    private val request = MutableStateFlow<CompletableDeferred<Boolean>?>(null)
    val pending = request.asStateFlow()

    suspend fun ask(): Boolean {
        val answer = CompletableDeferred<Boolean>()
        if (!request.compareAndSet(null, answer)) return false
        return try {
            withTimeoutOrNull(60_000L) { answer.await() } == true
        } finally {
            request.compareAndSet(answer, null)
            answer.cancel()
        }
    }
}

/** До подтверждения от прежнего владельца ни очистка, ни запись нового сеанса не разрешены. */
internal suspend fun guardLoginSwitch(
    previousOwner: Long,
    nextOwner: Long,
    authenticated: Boolean,
    current: () -> Boolean,
    protect: suspend (finish: () -> Unit) -> Unit,
    commit: (switching: Boolean) -> Boolean,
    timeoutMs: Long = 8_000L,
    discardConfirmed: Boolean = false,
): LoginResult {
    if (nextOwner <= 0L || previousOwner < 0L || !current()) return LoginResult.Changed
    val switching = previousOwner != 0L && previousOwner != nextOwner
    if (switching && !authenticated && !discardConfirmed) return LoginResult.Unsaved
    var result: LoginResult? = null
    var accepting = true
    try {
        withTimeoutOrNull(timeoutMs) {
            val context = currentCoroutineContext()
            val finish = {
                if (accepting && result == null) {
                    context.ensureActive()
                    result = LoginResult.Failed
                    result = when {
                        !current() -> LoginResult.Changed
                        !commit(switching) -> LoginResult.Failed
                        switching -> LoginResult.Switched
                        else -> LoginResult.Saved
                    }
                }
            }
            if (switching && authenticated) protect(finish) else finish()
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // Если запись уже началась, это ошибка хранилища. До неё сохраняем исходный слот.
    } finally {
        accepting = false
    }
    return result ?: if (current()) LoginResult.Unsaved else LoginResult.Changed
}

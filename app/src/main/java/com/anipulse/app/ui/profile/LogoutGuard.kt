package com.anipulse.app.ui.profile

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withTimeoutOrNull

internal enum class LogoutStep { Saving, ConfirmDiscard }

/** Команды поступают с главного потока. Подтверждение относится к одному запросу.
 * В состояние интерфейса не попадают ни данные профиля, ни ключ сеанса. */
internal class LogoutGuard(private val timeoutMs: Long = 8_000L) {
    private val mutable = MutableStateFlow<LogoutStep?>(null)
    val step = mutable.asStateFlow()
    private var discard: (() -> Unit)? = null

    suspend fun request(
        current: () -> Boolean,
        sync: suspend (finish: () -> Unit) -> Unit,
        finish: () -> Unit,
    ) {
        if (mutable.value != null || !current()) return
        mutable.value = LogoutStep.Saving
        var closed = false
        try {
            withTimeoutOrNull(timeoutMs) {
                sync {
                    if (!closed && current()) {
                        closed = true
                        finish()
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (closed) throw e
            // Сбой передачи, отказ хранилища или неполный ответ требуют выбора пользователя.
        } finally {
            mutable.value = null
        }
        if (!closed && current()) {
            discard = { if (current()) finish() }
            mutable.value = LogoutStep.ConfirmDiscard
        }
    }

    fun decide(leave: Boolean) {
        if (mutable.value != LogoutStep.ConfirmDiscard) return
        val action = discard
        discard = null
        mutable.value = null
        if (leave) action?.invoke()
    }
}

package com.anipulse.app.notify

import android.content.Context
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.SyncScope
import com.anipulse.app.data.historyWrites
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** После прерывания смены профиля Room может уже содержать другой слот.
 * До первого входа у гостя слот может отсутствовать. Для аккаунта ждём
 * подтверждения в Room, включая первый запуск после обновления. */
internal fun matchesEpisodeOwner(slot: SyncScope?, session: String?, profile: String): Boolean {
    if (session == null) return profile == "main" && (slot == null || slot == SyncScope(0L, "main"))
    val owner = session.substringBefore('.').toLongOrNull()?.takeIf { it > 0L } ?: return false
    return slot == SyncScope(owner, profile)
}

/** Читаем слот на IO. Проверка подписки и действие остаются в одном критическом
 * участке со сменой профиля и выходом. Сетевые запросы внутри запрещены. */
internal suspend fun <T> withEpisodeOwner(
    ctx: Context,
    settings: SettingsStore,
    onMismatch: () -> Unit = {},
    action: () -> T,
): T? = historyWrites.exclusive {
    if (StorageHealth.temporary.value) return@exclusive null
    val slot = withContext(Dispatchers.IO) {
        AppDatabase.getInstance(ctx).syncDeletionDao().scope()
    }
    synchronized(settings) {
        if (StorageHealth.temporary.value) return@synchronized null
        if (!matchesEpisodeOwner(slot, settings.authToken, PlayerUiPrefs.getActiveProfileId(ctx))) {
            onMismatch()
            return@synchronized null
        }
        action()
    }
}

internal suspend fun openEpisodeNotice(
    ctx: Context,
    settings: SettingsStore,
    stamp: String?,
    navigate: (Long) -> Unit,
) {
    if (stamp.isNullOrBlank()) return
    try {
        withEpisodeOwner(ctx, settings) {
            settings.consumeEpisodeNotice(stamp)?.let(navigate)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // Если при холодном старте хранилище не открылось, перехода по карточке нет.
    }
}

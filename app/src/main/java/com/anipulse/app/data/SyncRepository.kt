package com.anipulse.app.data

import android.content.Context
import android.content.Intent
import androidx.room.withTransaction
import com.anipulse.app.MainActivity
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.ContinueHidden
import com.anipulse.app.data.db.ContinueHiddenDao
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import com.anipulse.app.data.db.SyncDeletion
import com.anipulse.app.data.db.SyncScope
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class SyncRepository @Inject constructor(
    @ApplicationContext private val context: Context,
    private val db: AppDatabase,
    private val gateway: GatewayApi,
    private val settings: SettingsStore,
    private val progressDao: ProgressDao,
    private val favoriteDao: FavoriteDao,
    private val continueHiddenDao: ContinueHiddenDao,
    private val sessionEventBus: SessionEventBus,
) {
    private val mutex = Mutex()
    private val deletions = db.syncDeletionDao()

    private fun clearExpiredSession(token: String) {
        // Сохраняем Room, подписки и lastSyncOwnerUserId до повторного входа.
        settings.expireSession(token) {
            sessionEventBus.notifySessionExpired()
            runCatching {
                context.sendBroadcast(
                    Intent(MainActivity.ACTION_AUTH_CHANGED).setPackage(context.packageName),
                )
            }
        }
    }

    private inline fun <T> guardSession401(token: String, block: () -> T): T = try {
        block()
    } catch (e: HttpException) {
        if (e.code() == 401 && settings.authToken == token) {
            clearExpiredSession(token)
        }
        throw e
    }

    private fun currentProfileId(): String = PlayerUiPrefs.getActiveProfileId(context)

    private fun activateLocalProfile(token: String, profileId: String) {
        try {
            synchronized(settings) {
                check(settings.authToken == token) { "Сменился аккаунт" }
                settings.clearRecentSearches()
                settings.invalidateEpisodeNotices()
                try {
                    PlayerUiPrefs.setActiveProfileId(context, profileId)
                } finally {
                    settings.episodeRevision.value++
                    localDataChanges.accountChanged()
                }
            }
        } finally {
            if (settings.authToken == token) settings.refreshEpisodeNotifications()
        }
    }

    private suspend fun resolveCurrentUserId(token: String): Long {
        val fromToken = token.substringBefore('.').toLongOrNull()?.takeIf { it > 0L }
        val id = fromToken ?: guardSession401(token) { gateway.me("Bearer $token").userId }
        check(id > 0L && settings.authToken == token) { "Не удалось подтвердить владельца данных" }
        return id
    }

    private suspend fun localScope(): SyncScope = deletions.scope()
        ?: SyncScope(PlayerUiPrefs.getLastSyncOwnerUserId(context), currentProfileId())

    private suspend fun checkOwner(token: String): SyncScope {
        val owner = resolveCurrentUserId(token)
        val local = localScope()
        check(local.ownerId == 0L || local.ownerId == owner) { "Дождитесь синхронизации аккаунта" }
        // Процесс мог завершиться между транзакцией Room и записью профиля в настройки.
        // Восстанавливаем указатель только для того же подтверждённого владельца.
        if (local.ownerId == owner && currentProfileId() != local.profileId) {
            historyWrites.exclusive {
                withContext(Dispatchers.IO + NonCancellable) {
                    check(settings.authToken == token && deletions.scope() == local)
                    activateLocalProfile(token, local.profileId)
                }
            }
        }
        checkSession(token, local.profileId)
        val scope = local.copy(ownerId = owner)
        if (scope != deletions.scope()) deletions.selectScope(scope)
        PlayerUiPrefs.setLastSyncOwnerUserId(context, owner)
        return scope
    }

    private suspend fun flush(token: String, scope: SyncScope): SyncPayload? {
        val pending = deletions.pending(scope.ownerId, scope.profileId)
        return flushDeletions(scope, pending, send = { merge(token, it) }, acknowledge = deletions::remove)
    }

    private fun checkSession(token: String, profileId: String) {
        check(settings.authToken == token && currentProfileId() == profileId) { "Сменился аккаунт или профиль" }
    }

    private suspend fun merge(token: String, payload: SyncPayload): SyncPayload {
        checkSession(token, payload.profileId)
        // Старый шлюз мог подменить удалённый профиль основным даже на POST.
        // Не отправляем ему данные семейного слота без проверки адресата.
        if (payload.profileId != "main") {
            guardSession401(token) { gateway.syncState("Bearer $token", payload.profileId) }
                .checkedPayload(payload.profileId)
            checkSession(token, payload.profileId)
        }
        val remote = guardSession401(token) { gateway.mergeSyncState("Bearer $token", payload) }
        checkSession(token, payload.profileId)
        return remote.checkedPayload(payload.profileId)
    }

    private suspend fun snapshot(profileId: String) = db.withTransaction {
        SyncPayload(
            profileId = profileId,
            progress = progressDao.allOnce().map(EpisodeProgress::toSynced),
            favorites = favoriteDao.allOnce().map(Favorite::toSynced),
            hiddenContinue = continueHiddenDao.allOnce().associate { it.animeId.toString() to it.hiddenAt },
        )
    }

    suspend fun syncAll(acceptScope: ((Long, String) -> Boolean)? = null) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val owner = resolveCurrentUserId(token)
        val local = localScope()
        val switching = local.ownerId != 0L && local.ownerId != owner
        val scope = SyncScope(owner, if (switching) "main" else local.profileId)
        // Пока импорт ждал mutex, другой пользователь мог войти или сменить профиль.
        // Отложенный импорт не должен инициировать очистку Room при смене владельца.
        if (acceptScope != null) check(!switching && acceptScope(owner, scope.profileId)) {
            "Сменился владелец или профиль импорта"
        }
        check(settings.authToken == token) { "Сменился аккаунт" }
        historyWrites.exclusive {
            withContext(Dispatchers.IO + NonCancellable) {
                check(settings.authToken == token) { "Сменился аккаунт" }
                if (switching) db.clearAllTables()
                if (deletions.scope() != scope) deletions.selectScope(scope)
                if (switching || currentProfileId() != scope.profileId) {
                    activateLocalProfile(token, scope.profileId)
                }
                PlayerUiPrefs.setLastSyncOwnerUserId(context, owner)
            }
        }
        checkSession(token, scope.profileId)
        flush(token, scope)
        apply(merge(token, snapshot(scope.profileId)))
    }

    private suspend fun updateSlot(
        expected: LocalDataRevision? = null,
        payload: suspend (String) -> SyncPayload?,
    ) {
        val token = settings.authToken
        val account = localDataChanges.revisions.value.account
        mutex.withLock {
            if (account != localDataChanges.revisions.value.account || token != settings.authToken) return@withLock
            if (expected != null && expected != localDataChanges.revisions.value) return@withLock
            val local = localScope()
            val owner = token?.substringBefore('.')?.toLongOrNull()?.takeIf { it > 0L }
            if (owner != null && local.ownerId != 0L && owner != local.ownerId) return@withLock
            val request = payload(local.profileId) ?: return@withLock
            if (token == null) return@withLock
            val scope = checkOwner(token)
            flush(token, scope)
            apply(merge(token, request))
        }
    }

    /** Сначала фиксируем намерение и локальное удаление в одной транзакции.
     * Сеть не нужна в том числе после истечения сессии: владелец известен из Room. */
    private suspend fun deleteLocal(
        history: Boolean,
        delete: suspend (SyncScope, Long) -> List<SyncDeletion>,
    ) {
        val account = localDataChanges.revisions.value.account
        val token = settings.authToken
        mutex.withLock {
            if (account != localDataChanges.revisions.value.account || token != settings.authToken) return@withLock
            val local = localScope()
            val owner = token?.substringBefore('.')?.toLongOrNull()?.takeIf { it > 0L } ?: local.ownerId
            check(local.ownerId == 0L || owner == local.ownerId) { "Сменился аккаунт" }
            val scope = local.copy(ownerId = owner)
            val queued = historyWrites.exclusive {
                check(account == localDataChanges.revisions.value.account && token == settings.authToken)
                db.withTransaction {
                    val rows = delete(scope, System.currentTimeMillis()).filter { it.isSyncable() }
                    if (owner > 0L && rows.isNotEmpty()) {
                        deletions.selectScope(scope)
                        deletions.save(rows)
                        true
                    } else false
                }.also { if (history) localDataChanges.historyChanged() }
            }
            if (token != null && queued && checkOwner(token) == scope) {
                flush(token, scope)?.let { apply(it) }
            }
        }
    }

    /** Вызывается внутри historyWrites. Чтение и запись одного тика атомарны
     * относительно применения ответа с другого устройства. */
    internal suspend fun savePlayback(
        revision: LocalDataRevision,
        value: EpisodeProgress,
        finish: Boolean,
    ): EpisodeProgress? = db.withTransaction {
        if (revision != localDataChanges.revisions.value) return@withTransaction null
        val existing = progressDao.get(value.animeId, value.episode)
        val next = value.asPlaybackUpdate(existing, finish) ?: return@withTransaction null
        progressDao.upsert(next)
        check(revision == localDataChanges.revisions.value)
        next
    }

    internal suspend fun pushProgress(value: EpisodeProgress, revision: LocalDataRevision) = updateSlot(revision) { profile ->
        if (progressDao.get(value.animeId, value.episode) != value) return@updateSlot null
        SyncPayload(profileId = profile, progress = listOf(value.toSynced()))
    }

    suspend fun deleteProgress(animeId: Long, episode: Int) = deleteLocal(history = true) { scope, now ->
        require(episode > 0)
        val existing = progressDao.get(animeId, episode)
        progressDao.delete(animeId, episode)
        listOf(scope.deletion(animeId, episode, maxOf(now, existing?.updatedAt ?: 0L)))
    }

    suspend fun deleteAllProgress() = deleteLocal(history = true) { scope, now ->
        val rows = progressDao.allOnce().filter { it.episode > 0 }.map {
            scope.deletion(it.animeId, it.episode, maxOf(now, it.updatedAt))
        }
        progressDao.deleteAll()
        rows
    }

    internal suspend fun setContinueHidden(animeId: Long, hiddenAt: Long, revision: LocalDataRevision) =
        db.withTransaction {
            check(revision == localDataChanges.revisions.value)
            continueHiddenDao.hide(ContinueHidden(animeId, hiddenAt))
            check(revision == localDataChanges.revisions.value)
            hiddenAt
        }

    internal suspend fun restoreContinue(animeId: Long, revision: LocalDataRevision): EpisodeProgress? =
        db.withTransaction {
            check(revision == localDataChanges.revisions.value)
            val previous = continueHiddenDao.hiddenAt(animeId) ?: return@withTransaction null
            continueHiddenDao.unhide(animeId)
            val latest = progressDao.forAnime(animeId).maxByOrNull { it.updatedAt }
            val next = latest?.copy(updatedAt = maxOf(System.currentTimeMillis(), previous + 1L, latest.updatedAt))
            if (next != null) progressDao.upsert(next)
            check(revision == localDataChanges.revisions.value)
            next
        }

    internal suspend fun pushHiddenContinue(animeId: Long, hiddenAt: Long, revision: LocalDataRevision) = updateSlot(revision) { profile ->
        if (continueHiddenDao.hiddenAt(animeId) != hiddenAt) return@updateSlot null
        SyncPayload(profileId = profile, hiddenContinue = mapOf(animeId.toString() to hiddenAt))
    }

    suspend fun saveFavorite(value: Favorite) = updateSlot { profile ->
        favoriteDao.upsert(value)
        SyncPayload(profileId = profile, favorites = listOf(value.toSynced()))
    }

    suspend fun deleteFavorite(animeId: Long) = deleteLocal(history = false) { scope, now ->
        val added = favoriteDao.addedAt(animeId) ?: 0L
        favoriteDao.delete(animeId)
        listOf(scope.deletion(animeId, 0, maxOf(now, added)))
    }

    /** Отправляем только текущий слот. В отличие от syncAll, никогда не меняем владельца. */
    internal suspend fun syncBeforeLogout(current: () -> Boolean, finish: () -> Unit) = mutex.withLock {
        syncBeforeLogoutLocked(current, finish)
    }

    private suspend fun syncBeforeLogoutLocked(current: () -> Boolean, finish: () -> Unit) {
        check(current())
        val token = checkNotNull(settings.authToken)
        val scope = checkOwner(token)
        syncLogoutSnapshot(
            writes = historyWrites,
            current = { current() && settings.authToken == token && currentProfileId() == scope.profileId },
            snapshot = { snapshot(scope.profileId) },
            flushDeletes = { flush(token, scope) },
            merge = { merge(token, it) },
            finish = finish,
        )
    }

    /** Сначала проверяем владельца Room и отправляем его данные строго со старой сессией.
     * В finish уже удерживаются mutex и очередь истории. Не входим в них повторно. */
    internal suspend fun finishLogin(
        origin: LoginOrigin,
        incoming: String,
        verifiedOwner: Long? = null,
        sameOwnerOnly: Boolean = false,
        confirmExpired: (suspend () -> Boolean)? = null,
        committed: (LoginResult) -> Unit = {},
    ): LoginResult = withContext(Dispatchers.IO) {
        val next = incoming.substringBefore('.').toLongOrNull() ?: return@withContext LoginResult.Changed
        if (next <= 0L || (verifiedOwner != null && verifiedOwner != next)) return@withContext LoginResult.Changed
        val current = { origin.matches(settings.authToken, localDataChanges.revisions.value.account) }
        try {
            // После 401 старый сеанс недоступен. Не держим блокировки, пока человек принимает решение.
            suspend fun expiredState(scope: SyncScope) = Triple(
                scope, snapshot(scope.profileId), deletions.pending(scope.ownerId, scope.profileId),
            )
            val expired = if (!sameOwnerOnly && confirmExpired != null && settings.authToken == null && current()) {
                mutex.withLock {
                    val scope = localScope()
                    if (scope.ownerId > 0L && scope.ownerId != next && current()) {
                        historyWrites.exclusive { expiredState(scope) }
                    } else null
                }
            } else null
            if (expired != null && confirmExpired?.invoke() != true) return@withContext LoginResult.Unsaved
            mutex.withLock {
                if (!current()) return@withLock LoginResult.Changed
                val old = settings.authToken
                val active = old?.substringBefore('.')?.toLongOrNull()
                val scope = localScope()
                val local = scope.ownerId
                val previous = local.takeIf { it != 0L } ?: active ?: 0L
                if ((old != null && active != previous) || (sameOwnerOnly && active != next)) {
                    return@withLock LoginResult.Changed
                }
                suspend fun install() = guardLoginSwitch(
                    previousOwner = previous,
                    nextOwner = next,
                    authenticated = old != null,
                    discardConfirmed = expired != null,
                    current = current,
                    protect = { finish -> syncBeforeLogoutLocked(current, finish) },
                    commit = { switching ->
                        synchronized(settings) {
                            if (!current()) return@synchronized false
                            if (switching) {
                                if (!settings.clearAuth()) return@synchronized false
                                db.clearAllTables()
                                PlayerUiPrefs.setLastSyncOwnerUserId(context, 0L)
                                PlayerUiPrefs.clearAccountScopedData(context)
                            }
                            settings.persistSession(incoming)
                        }
                    },
                )
                val result = if (expired == null) install() else historyWrites.exclusive {
                    if (old != null || expiredState(scope) != expired) LoginResult.Changed else install()
                }
                // Запускаем завершение входа до возврата на UI. Activity может закрыться
                // в промежутке между успешной записью сеанса и возобновлением на Main.
                if (result.error == null) committed(result)
                result
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            LoginResult.Failed
        }
    }

    /** Очистка после явного выхода. При 401 сюда не попадаем. */
    suspend fun clearLocalData() = mutex.withLock {
        if (settings.authToken != null) return@withLock
        historyWrites.exclusive {
            withContext(Dispatchers.IO + NonCancellable) {
                if (settings.authToken == null) {
                    db.clearAllTables()
                    PlayerUiPrefs.setLastSyncOwnerUserId(context, 0L)
                    localDataChanges.accountChanged()
                }
            }
        }
    }

    suspend fun switchFamilyProfile(targetProfileId: String) {
        val token = checkNotNull(settings.authToken) { "Войдите в аккаунт" }
        mutex.withLock {
            checkOwner(token)
            switchLocked(token, targetProfileId)
        }
    }

    /** Проверка активного слота, переключение и удаление сериализованы с обычным синком. */
    suspend fun deleteFamilyProfile(id: String, token: String): FamilyProfilesResponse = mutex.withLock {
        checkOwner(token)
        deleteAfterLeavingProfile(
            id = id,
            active = ::currentProfileId,
            leave = { switchLocked(token, "main") },
            remove = {
                check(settings.authToken == token) { "Сменился аккаунт" }
                guardSession401(token) {
                    gateway.mutateFamilyProfile("Bearer $token", FamilyProfileMutationRequest(action = "delete", id = id))
                }.also { if (it.ok) settings.deleteEpisodeProfile(id, token) }
            },
        )
    }

    private suspend fun switchLocked(token: String, targetProfileId: String) {
        require(targetProfileId == "main" || FAMILY_PROFILE_ID.matches(targetProfileId)) { "Некорректный профиль" }
        val prevId = currentProfileId()
        if (prevId == targetProfileId) return
        val scope = localScope()
        val before = snapshot(prevId)
        val change = prepareProfileSwitch(
            before, targetProfileId,
            upload = {
                flush(token, scope)
                merge(token, before)
            },
            download = {
                checkSession(token, prevId)
                guardSession401(token) {
                    gateway.syncState("Bearer $token", targetProfileId.takeIf { it != "main" })
                }.checkedPayload(targetProfileId)
            },
        )
        checkSession(token, prevId)
        // Даже при закрытии экрана заканчиваем уже начатую замену. Ошибка записи
        // откатывает прежние данные вместе с очисткой, профиль не переключается.
        withContext(Dispatchers.IO + NonCancellable) {
            historyWrites.exclusive {
                db.withTransaction {
                    checkSession(token, prevId)
                    // Плеер может записать новую позицию в Room, пока запрос в сети.
                    check(snapshot(prevId) == before) { "Данные профиля изменились, повторите переключение" }
                    if (change.deletedSource) {
                        deletions.remove(deletions.pending(scope.ownerId, scope.profileId))
                    }
                    progressDao.deleteAll()
                    favoriteDao.deleteAll()
                    continueHiddenDao.deleteAll()
                    apply(change.target)
                    deletions.selectScope(scope.copy(profileId = targetProfileId))
                    checkSession(token, prevId)
                }
                activateLocalProfile(token, targetProfileId)
            }
        }
    }

    private suspend fun apply(payload: SyncPayload) {
        db.withTransaction {
            if (payload.progress.isNotEmpty()) {
                val existingProgress = progressDao.allOnce().associateBy { it.animeId to it.episode }
                payload.progress.forEach { remote ->
                    val local = existingProgress[remote.animeId to remote.episode]
                    val entity = remote.toEntity().resolveRemoteProgress(local, remote.deleted)
                    if (entity == null) {
                        if (local != null) progressDao.delete(remote.animeId, remote.episode)
                    } else {
                        val unchanged = local != null &&
                            local.updatedAt == entity.updatedAt &&
                            local.positionMs == entity.positionMs &&
                            local.durationMs == entity.durationMs &&
                            local.watched == entity.watched &&
                            local.dubId == entity.dubId &&
                            local.totalEpisodes == entity.totalEpisodes
                        if (!unchanged) progressDao.upsert(entity)
                    }
                }
            }
            if (payload.favorites.isNotEmpty()) {
                val existingFavorites = favoriteDao.allOnce().associateBy { it.animeId }
                payload.favorites.forEach { remote ->
                    val local = existingFavorites[remote.animeId]
                    if (shouldApplyRemote(remote.updatedAt, local?.addedAt)) {
                        if (remote.deleted || remote.status == "none") {
                            if (local != null) favoriteDao.delete(remote.animeId)
                        } else {
                            val rawEntity = remote.toEntity()
                            val entity = if (rawEntity.score == null && local?.score != null) {
                                rawEntity.copy(score = local.score)
                            } else {
                                rawEntity
                            }
                            val unchanged = local != null &&
                                local.addedAt == entity.addedAt &&
                                local.status == entity.status &&
                                local.title == entity.title &&
                                local.score == entity.score
                            if (!unchanged) favoriteDao.upsert(entity)
                        }
                    }
                }
            }
            if (payload.hiddenContinue.isNotEmpty()) {
                val existing = continueHiddenDao.allOnce().associate { it.animeId to it.hiddenAt }
                payload.hiddenContinue.forEach { (idStr, hiddenAt) ->
                    val animeId = idStr.toLongOrNull() ?: return@forEach
                    val prev = existing[animeId]
                    if (prev == null || hiddenAt > prev) {
                        continueHiddenDao.hide(ContinueHidden(animeId, hiddenAt))
                    }
                }
            }
        }
    }
}

internal val FAMILY_PROFILE_ID = Regex("^p_[a-z0-9]{4,16}$")

internal fun SyncPayload.forExpectedProfile(expected: String): SyncPayload {
    check(profileId == expected) { "Ответ относится к другому профилю" }
    return this
}

internal suspend fun <T> deleteAfterLeavingProfile(
    id: String,
    active: () -> String,
    leave: suspend () -> Unit,
    remove: suspend () -> T,
): T {
    require(FAMILY_PROFILE_ID.matches(id)) { "Нельзя удалить этот профиль" }
    if (active() == id) {
        leave()
        check(active() == "main") { "Не удалось вернуться в основной профиль" }
    }
    return remove()
}


private fun EpisodeProgress.toSynced() = SyncedProgress(
    animeId, episode, positionMs, durationMs, watched, dubId, title, posterId, totalEpisodes, updatedAt,
)

private fun SyncedProgress.toEntity() = EpisodeProgress(
    animeId, episode, positionMs, durationMs, watched, dubId, title, posterId, totalEpisodes, updatedAt,
)

private fun Favorite.toSynced() = SyncedFavorite(
    animeId = animeId,
    title = title,
    score = score,
    status = status,
    updatedAt = addedAt,
)

private fun SyncedFavorite.toEntity() = Favorite(
    animeId = animeId,
    title = title,
    score = score,
    status = status,
    addedAt = updatedAt,
)

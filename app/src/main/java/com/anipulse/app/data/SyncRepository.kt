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
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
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

    private fun clearExpiredSession(token: String) {
        if (settings.authToken != token) return
        // Не удаляем Room БД, подписки и lastSyncOwnerUserId — при повторном входе локальные данные сохранятся.
        settings.authToken = null
        settings.authNick = null
        settings.authEmail = null
        settings.authAdmin = false
        sessionEventBus.notifySessionExpired()
        runCatching {
            context.sendBroadcast(
                Intent(MainActivity.ACTION_AUTH_CHANGED).setPackage(context.packageName),
            )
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

    private suspend fun resolveCurrentUserId(token: String, bearer: String): Long {
        val fromToken = token.substringBefore('.').toLongOrNull()?.takeIf { it > 0L }
        if (fromToken != null) return fromToken
        return runCatching { gateway.me(bearer).userId }.getOrDefault(0L)
    }

    suspend fun syncAll() = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        val currentUserId = resolveCurrentUserId(token, bearer)
        if (currentUserId > 0L) {
            val prevOwner = PlayerUiPrefs.getLastSyncOwnerUserId(context)
            if (prevOwner != 0L && prevOwner != currentUserId) {
                db.clearAllTables()
            }
            PlayerUiPrefs.setLastSyncOwnerUserId(context, currentUserId)
        }
        val payload = SyncPayload(
            profileId = currentProfileId(),
            progress = progressDao.allOnce().map(EpisodeProgress::toSynced),
            favorites = favoriteDao.allOnce().map(Favorite::toSynced),
            hiddenContinue = continueHiddenDao.allOnce().associate { it.animeId.toString() to it.hiddenAt },
        )
        apply(guardSession401(token) { gateway.mergeSyncState(bearer, payload) })
    }

    suspend fun pushProgress(value: EpisodeProgress) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        apply(guardSession401(token) { gateway.mergeSyncState(bearer, SyncPayload(profileId = currentProfileId(), progress = listOf(value.toSynced()))) })
    }

    suspend fun deleteProgress(animeId: Long, episode: Int) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        val tombstone = SyncedProgress(
            animeId = animeId,
            episode = episode,
            updatedAt = System.currentTimeMillis(),
            deleted = true,
        )
        apply(guardSession401(token) { gateway.mergeSyncState(bearer, SyncPayload(profileId = currentProfileId(), progress = listOf(tombstone))) })
    }

    suspend fun deleteAllProgress(items: List<EpisodeProgress>) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        if (items.isEmpty()) return@withLock
        val now = System.currentTimeMillis()
        val pid = currentProfileId()
        items.chunked(500).forEach { chunk ->
            val tombstones = chunk.map {
                SyncedProgress(
                    animeId = it.animeId,
                    episode = it.episode,
                    updatedAt = now,
                    deleted = true,
                )
            }
            apply(guardSession401(token) { gateway.mergeSyncState(bearer, SyncPayload(profileId = pid, progress = tombstones)) })
        }
    }

    suspend fun pushHiddenContinue(animeId: Long, hiddenAt: Long) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        apply(guardSession401(token) { gateway.mergeSyncState(bearer, SyncPayload(profileId = currentProfileId(), hiddenContinue = mapOf(animeId.toString() to hiddenAt))) })
    }

    suspend fun pushFavorite(value: Favorite) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        apply(guardSession401(token) { gateway.mergeSyncState(bearer, SyncPayload(profileId = currentProfileId(), favorites = listOf(value.toSynced()))) })
    }

    suspend fun deleteFavorite(animeId: Long) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        val tombstone = SyncedFavorite(
            animeId = animeId,
            updatedAt = System.currentTimeMillis(),
            deleted = true,
        )
        apply(guardSession401(token) { gateway.mergeSyncState(bearer, SyncPayload(profileId = currentProfileId(), favorites = listOf(tombstone))) })
    }

    /** Безопасная очистка локальной БД под тем же mutex, чтобы in-flight syncAll не вернул чужие данные. */
    suspend fun clearLocalData() = mutex.withLock {
        if (settings.authToken != null) return@withLock
        db.clearAllTables()
        PlayerUiPrefs.setLastSyncOwnerUserId(context, 0L)
    }

    /**
     * Переключение семейного профиля под тем же mutex:
     * 1) пушим текущие изменения на старый слот (при ошибке прерываем, чтобы не потерять данные);
     * 2) заранее забираем состояние целевого профиля с сервера;
     * 3) только после успеха очищаем локальные Room-таблицы, меняем activeProfileId и применяем данные.
     */
    suspend fun switchFamilyProfile(targetProfileId: String) = mutex.withLock {
        val token = settings.authToken ?: return@withLock
        val bearer = "Bearer $token"
        val prevId = currentProfileId()
        if (prevId == targetProfileId) return@withLock
        val payload = SyncPayload(
            profileId = prevId,
            progress = progressDao.allOnce().map(EpisodeProgress::toSynced),
            favorites = favoriteDao.allOnce().map(Favorite::toSynced),
            hiddenContinue = continueHiddenDao.allOnce().associate { it.animeId.toString() to it.hiddenAt },
        )
        guardSession401(token) { gateway.mergeSyncState(bearer, payload) }
        val remote = guardSession401(token) { gateway.syncState(bearer, targetProfileId.takeIf { it != "main" }) }
        db.clearAllTables()
        PlayerUiPrefs.setActiveProfileId(context, targetProfileId)
        apply(remote)
    }

    private suspend fun apply(payload: SyncPayload) {
        db.withTransaction {
            if (payload.progress.isNotEmpty()) {
                val existingProgress = progressDao.allOnce().associateBy { it.animeId to it.episode }
                payload.progress.forEach { remote ->
                    val local = existingProgress[remote.animeId to remote.episode]
                    if (shouldApplyRemote(remote.updatedAt, local?.updatedAt)) {
                        if (remote.deleted) {
                            if (local != null) progressDao.delete(remote.animeId, remote.episode)
                        } else {
                            val entity = remote.toEntity()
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

internal fun shouldApplyRemote(remoteUpdatedAt: Long, localUpdatedAt: Long?): Boolean =
    localUpdatedAt == null || remoteUpdatedAt >= localUpdatedAt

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

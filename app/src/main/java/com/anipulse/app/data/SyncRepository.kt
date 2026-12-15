package com.anipulse.app.data

import androidx.room.withTransaction
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.ContinueHidden
import com.anipulse.app.data.db.ContinueHiddenDao
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class SyncRepository @Inject constructor(
    private val db: AppDatabase,
    private val gateway: GatewayApi,
    private val settings: SettingsStore,
    private val progressDao: ProgressDao,
    private val favoriteDao: FavoriteDao,
    private val continueHiddenDao: ContinueHiddenDao,
) {
    private val mutex = Mutex()

    suspend fun syncAll() = mutex.withLock {
        val bearer = settings.authToken?.let { "Bearer $it" } ?: return@withLock
        val payload = SyncPayload(
            progress = progressDao.allOnce().map(EpisodeProgress::toSynced),
            favorites = favoriteDao.allOnce().map(Favorite::toSynced),
            hiddenContinue = continueHiddenDao.allOnce().associate { it.animeId.toString() to it.hiddenAt },
        )
        apply(gateway.mergeSyncState(bearer, payload))
    }

    suspend fun pushProgress(value: EpisodeProgress) = mutex.withLock {
        val bearer = settings.authToken?.let { "Bearer $it" } ?: return@withLock
        apply(gateway.mergeSyncState(bearer, SyncPayload(progress = listOf(value.toSynced()))))
    }

    suspend fun pushHiddenContinue(animeId: Long, hiddenAt: Long) = mutex.withLock {
        val bearer = settings.authToken?.let { "Bearer $it" } ?: return@withLock
        apply(gateway.mergeSyncState(bearer, SyncPayload(hiddenContinue = mapOf(animeId.toString() to hiddenAt))))
    }

    suspend fun pushFavorite(value: Favorite) = mutex.withLock {
        val bearer = settings.authToken?.let { "Bearer $it" } ?: return@withLock
        apply(gateway.mergeSyncState(bearer, SyncPayload(favorites = listOf(value.toSynced()))))
    }

    suspend fun deleteFavorite(animeId: Long) = mutex.withLock {
        val bearer = settings.authToken?.let { "Bearer $it" } ?: return@withLock
        val tombstone = SyncedFavorite(
            animeId = animeId,
            updatedAt = System.currentTimeMillis(),
            deleted = true,
        )
        apply(gateway.mergeSyncState(bearer, SyncPayload(favorites = listOf(tombstone))))
    }

    private suspend fun apply(payload: SyncPayload) {
        db.withTransaction {
            if (payload.progress.isNotEmpty()) {
                val existingProgress = progressDao.allOnce().associateBy { it.animeId to it.episode }
                payload.progress.forEach { remote ->
                    val local = existingProgress[remote.animeId to remote.episode]
                    if (shouldApplyRemote(remote.updatedAt, local?.updatedAt)) {
                        if (remote.deleted) {
                            progressDao.delete(remote.animeId, remote.episode)
                        } else {
                            progressDao.upsert(remote.toEntity())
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
                            favoriteDao.delete(remote.animeId)
                        } else {
                            val entity = remote.toEntity()
                            favoriteDao.upsert(
                                if (entity.score == null && local?.score != null) {
                                    entity.copy(score = local.score)
                                } else {
                                    entity
                                }
                            )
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

package com.anipulse.app.data.db

import androidx.room.Dao
import androidx.room.Delete
import androidx.room.Entity
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Upsert

/** Удаление содержит только ключ и время. Номер 0 зарезервирован для избранного,
 * серии в протоколе синхронизации начинаются с 1. */
@Entity(tableName = "sync_deletions", primaryKeys = ["ownerId", "profileId", "animeId", "episode"])
data class SyncDeletion(
    val ownerId: Long,
    val profileId: String,
    val animeId: Long,
    val episode: Int,
    val deletedAt: Long,
)

/** Привязка активного слота коммитится вместе с его содержимым.
 * После прерывания процесса она первична по отношению к UI-настройкам. */
@Entity(tableName = "sync_scope")
data class SyncScope(val ownerId: Long, val profileId: String, @PrimaryKey val slot: Int = 0)

@Dao
interface SyncDeletionDao {
    @Query("SELECT * FROM sync_scope WHERE slot = 0")
    suspend fun scope(): SyncScope?

    @Upsert
    suspend fun selectScope(scope: SyncScope)

    @Upsert
    suspend fun save(items: List<SyncDeletion>)

    @Query("SELECT * FROM sync_deletions WHERE ownerId = :ownerId AND profileId = :profileId")
    suspend fun pending(ownerId: Long, profileId: String): List<SyncDeletion>

    @Delete
    suspend fun remove(items: List<SyncDeletion>)
}

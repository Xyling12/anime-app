package com.anipulse.app.data.db

import androidx.room.Dao
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Dao
interface ProgressDao {

    @Upsert
    suspend fun upsert(progress: EpisodeProgress)

    @Query("DELETE FROM episode_progress WHERE animeId = :animeId AND episode = :episode")
    suspend fun delete(animeId: Long, episode: Int)

    @Query("DELETE FROM episode_progress")
    suspend fun deleteAll()

    @Query("SELECT * FROM episode_progress WHERE animeId = :animeId AND episode = :episode LIMIT 1")
    suspend fun get(animeId: Long, episode: Int): EpisodeProgress?

    @Query("SELECT * FROM episode_progress WHERE animeId = :animeId")
    suspend fun forAnime(animeId: Long): List<EpisodeProgress>

    @Query("SELECT * FROM episode_progress")
    suspend fun allOnce(): List<EpisodeProgress>

    @Query("SELECT * FROM episode_progress")
    fun allFlow(): Flow<List<EpisodeProgress>>

    @Query("SELECT * FROM episode_progress WHERE animeId = :animeId")
    fun forAnimeFlow(animeId: Long): Flow<List<EpisodeProgress>>

    /** Последнее по каждому тайтлу — для «Продолжить просмотр». Гарантированно 1 строка на animeId. */
    @Query(
        """
        SELECT p.* FROM episode_progress p
        WHERE NOT EXISTS (
            SELECT 1 FROM episode_progress p2
            WHERE p2.animeId = p.animeId
              AND (p2.updatedAt > p.updatedAt OR (p2.updatedAt = p.updatedAt AND p2.episode > p.episode))
        )
        ORDER BY p.updatedAt DESC LIMIT 30
        """
    )
    fun continueWatching(): Flow<List<EpisodeProgress>>

    /** Тайтлы истории просмотра, свежие сверху — сиды для рекомендаций «Для вас». */
    @Query("SELECT animeId FROM episode_progress GROUP BY animeId ORDER BY MAX(updatedAt) DESC LIMIT :limit")
    suspend fun recentAnimeIds(limit: Int): List<Long>

    /** Все тайтлы, которые пользователь уже трогал (исключаем из рекомендаций). */
    @Query("SELECT DISTINCT animeId FROM episode_progress")
    suspend fun allAnimeIds(): List<Long>

    // Чтение при старте и в профиле. Общая очередь с первым снимком карточки
    // исключает конкурирующие запросы сразу после открытия базы на ТВ.
    @Query("SELECT COUNT(*) FROM episode_progress WHERE watched = 1")
    @androidx.room.Transaction
    suspend fun watchedEpisodes(): Int

    @Query("SELECT COALESCE(SUM(CASE WHEN durationMs > 0 THEN MIN(positionMs, durationMs) ELSE MIN(positionMs, 7200000) END), 0) FROM episode_progress")
    suspend fun totalWatchTimeMs(): Long

    @Query("SELECT COUNT(DISTINCT animeId) FROM episode_progress")
    suspend fun startedTitles(): Int
}

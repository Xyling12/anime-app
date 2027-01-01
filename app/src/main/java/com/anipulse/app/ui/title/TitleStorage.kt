package com.anipulse.app.ui.title

import androidx.room.invalidationTrackerFlow
import androidx.room.withTransaction
import com.anipulse.app.data.SyncRepository
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import com.anipulse.app.data.download.DownloadManager
import com.anipulse.app.data.video.Dub
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import javax.inject.Inject

/** Все зависимости карточки, которые прямо или косвенно открывают базу. */
class TitleStorage @Inject constructor(
    private val db: AppDatabase,
    private val progressDao: ProgressDao,
    private val favoriteDao: FavoriteDao,
    val syncRepository: SyncRepository,
    val downloadManager: DownloadManager,
) {
    // Room подписывается на обе таблицы до первого сигнала. Отдельный стартовый
    // запрос не нужен. При смене профиля оба значения также читаем в одной транзакции.
    fun observeTitle(animeId: Long) = titleHistory(
        db.invalidationTrackerFlow("episode_progress", "favorites", emitInitialState = true),
    ) {
        db.withTransaction {
            progressDao.forAnime(animeId).associateBy { it.episode } to favoriteDao.forTitle(animeId)
        }
    }
}

// Два последовательных изменения одной таблицы могут относиться к разным сериям.
// Сравниваем только готовые снимки, а не названия изменившихся таблиц.
internal fun titleHistory(
    changes: Flow<Set<String>>,
    readSnapshot: suspend () -> Pair<Map<Int, EpisodeProgress>, Favorite?>,
) = changes.map { readSnapshot() }.distinctUntilChanged()

internal suspend fun orderAfterStorage(
    dubs: List<Dub>,
    state: Flow<TitleState>,
    preferredType: () -> String,
): List<Dub>? {
    val loaded = state.first { it.storageReady || it.storageFailed }
    if (loaded.storageFailed) return null
    val studio = loaded.progress.values.maxByOrNull { it.updatedAt }?.dubId
    return orderDubsForUser(dubs, studio, preferredType())
}

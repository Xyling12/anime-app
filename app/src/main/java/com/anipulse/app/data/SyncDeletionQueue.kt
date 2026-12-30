package com.anipulse.app.data

import com.anipulse.app.data.db.SyncDeletion
import com.anipulse.app.data.db.SyncScope

internal fun SyncScope.deletion(animeId: Long, episode: Int, now: Long) =
    SyncDeletion(ownerId, profileId, animeId, episode, now)

/** Ограничения шлюза. Локальная запись вне протокола не должна блокировать
 * доставку всей очереди из-за невозможности получить её подтверждение. */
internal fun SyncDeletion.isSyncable() = animeId in 1L..9_007_199_254_740_991L && episode in 0..100_000

/** Удаление отправляется раньше обычного синка. Промежуточные ответы содержат серии
 * следующих пакетов и не должны восстанавливать их на устройстве. */
internal suspend fun flushDeletions(
    scope: SyncScope,
    pending: List<SyncDeletion>,
    send: suspend (SyncPayload) -> SyncPayload,
    acknowledge: suspend (List<SyncDeletion>) -> Unit,
): SyncPayload? {
    check(pending.all { scope.ownerId > 0 && it.ownerId == scope.ownerId && it.profileId == scope.profileId })
    var result: SyncPayload? = null
    for (batch in pending.chunked(500)) {
        val (favorites, progress) = batch.partition { it.episode == 0 }
        val request = SyncPayload(
            profileId = scope.profileId,
            progress = progress.map {
                SyncedProgress(it.animeId, it.episode, updatedAt = it.deletedAt, deleted = true)
            },
            favorites = favorites.map {
                SyncedFavorite(animeId = it.animeId, updatedAt = it.deletedAt, deleted = true)
            },
        )
        val remote = send(request).forExpectedProfile(scope.profileId)
        val episodes = remote.progress.associateBy { it.animeId to it.episode }
        val titles = remote.favorites.associateBy { it.animeId }
        // При заполнении слота шлюз оставляет 5000 серий и 2000 тайтлов.
        // Удалённая строка за границей хранения отсутствует и в полном ответе.
        val confirmed = batch.filter { row ->
            if (row.episode == 0) {
                val item = titles[row.animeId]
                if (item == null) titles.size >= 2000
                else item.deleted || item.status == "none" || item.updatedAt > row.deletedAt
            } else {
                val item = episodes[row.animeId to row.episode]
                if (item == null) episodes.size >= 5000
                else item.deleted || item.updatedAt > row.deletedAt
            }
        }
        if (confirmed.isNotEmpty()) acknowledge(confirmed)
        check(confirmed.size == batch.size) { "Не все удаления подтверждены" }
        result = remote
    }
    return result
}

package com.anipulse.app.ui.player

import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubsLookupResult
import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.data.video.PlaybackSession
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** После восстановления тайтла используем тот же ответ. Повтор нужен только при сбое. */
internal suspend fun resolvePlayerDubs(
    restored: ShikiAnimeDetails?,
    details: suspend () -> ShikiAnimeDetails,
    find: suspend (ShikiAnimeDetails) -> DubsLookupResult,
): DubsLookupResult = try {
    find(restored ?: details())
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    DubsLookupResult(emptyList(), "Не удалось загрузить список озвучек. Повторите попытку.")
}

/** Ноль — явное начало серии, null — можно прочитать позицию из истории. */
internal fun PlaybackSession.requestedPositionMs(
    titleId: Long,
    episodeNumber: Int,
    preservedMs: Long?,
): Long? {
    if ((animeId == titleId || animeId == 0L) && episode == episodeNumber) {
        if (startOver) return 0L
        startPositionMs?.let { return it.coerceAtLeast(0L) }
    }
    return preservedMs?.coerceAtLeast(0L)
}

/** Отсутствие записи разрешает старт с нуля. При сбое чтения запускать серию опасно:
 * следующая автозапись может затереть реальное место остановки. */
internal suspend fun resolvePlayerPosition(
    requestedMs: Long?,
    readProgress: suspend () -> EpisodeProgress?,
    isCurrent: () -> Boolean,
    onReadFailure: () -> Unit,
): Long? {
    val position = requestedMs ?: try {
        readProgress()?.takeUnless { it.watched }?.positionMs ?: 0L
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
    currentCoroutineContext().ensureActive()
    if (!isCurrent()) return null
    if (position == null) onReadFailure()
    return position
}

// После ошибки Room повторно читаем историю, даже если на экране осталась старая позиция.
internal fun PlayerUiState.retryPositionMs(trackedMs: Long?): Long? =
    if (progressReadFailed) null else trackedMs

/** Не забываем команду пользователя при ошибке загрузки или запоздалом ответе. */
internal fun PlaybackSession.confirmPlayerStart(titleId: Long, episodeNumber: Int, stream: EpisodeStream?) {
    if (stream == null || (animeId != titleId && animeId != 0L) || episode != episodeNumber) return
    startOver = false
    startPositionMs = null
}

/** В SavedState попадают только тайтл, серия и одноразовая позиция, без адресов потока.
 * Нулевая позиция и команда «с начала» эквивалентны. */
internal fun PlaybackSession.pendingStart(): LongArray? {
    val position = requestedPositionMs(animeId, episode, null) ?: return null
    return longArrayOf(animeId, episode.toLong(), position)
}

internal fun PlaybackSession.restoreStart(titleId: Long, episodeNumber: Int, pending: LongArray?) {
    if (animeId > 0L || titleId <= 0L || episodeNumber < 1) return
    animeId = titleId
    episode = episodeNumber
    if (pending == null || pending.size != 3 || pending[0] != titleId ||
        pending[1] != episodeNumber.toLong() || pending[2] < 0L) return
    startOver = pending[2] == 0L
    startPositionMs = pending[2].takeIf { it > 0L }
}

/** В старых задачах и сохранённых моментах dubId иногда содержит название студии. */
internal data class PlayerDubChoice(val id: String?, val title: String?) {
    fun matchesDownload(downloadedTitle: String): Boolean {
        val requested = title?.takeIf { it.isNotBlank() } ?: id?.takeIf { it.isNotBlank() } ?: return true
        return requested.equals(downloadedTitle, ignoreCase = true)
    }

    fun select(dubs: List<Dub>): Dub? =
        dubs.firstOrNull { it.id == id }
            ?: dubs.firstOrNull { matchesDownload(it.title) }
            ?: dubs.firstOrNull()
}

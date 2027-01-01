package com.anipulse.app.ui.player

import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.video.DubsLookupResult
import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.data.video.PlaybackSession
import kotlinx.coroutines.CancellationException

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

/** Не забываем команду пользователя при ошибке загрузки или запоздалом ответе. */
internal fun PlaybackSession.confirmPlayerStart(titleId: Long, episodeNumber: Int, stream: EpisodeStream?) {
    if (stream == null || (animeId != titleId && animeId != 0L) || episode != episodeNumber) return
    startOver = false
    startPositionMs = null
}

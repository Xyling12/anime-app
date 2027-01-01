package com.anipulse.app.ui.player

import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.data.video.PlaybackSession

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

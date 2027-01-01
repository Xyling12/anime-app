package com.anipulse.app.ui.player

/** Только для той же задачи Android. История просмотра сохраняется независимо. */
internal data class PlayerCheckpoint(val positionMs: Long, val focusedSkip: Int) {
    companion object {
        // Номер загрузки меняется даже при первом запросе потока после создания ViewModel.
        // Восстановление привязано к тайтлу и серии, однократно до назначения источника.
        fun start(saved: LongArray?, state: PlayerUiState, defaultMs: Long, autoplay: Boolean): PlayerStartPlan {
            val checkpoint = restore(saved, state.animeId, state.episode)
            return if (checkpoint != null) PlayerStartPlan(checkpoint.positionMs, false)
            else PlayerStartPlan(defaultMs.coerceAtLeast(0L), autoplay)
        }

        fun capture(title: Long, episode: Int, position: Long, duration: Long, skip: Int): LongArray? {
            if (title <= 0 || episode <= 0 || position < 0 || position >= duration) return null
            return longArrayOf(title, episode.toLong(), position, skip.toLong())
        }

        fun restore(saved: LongArray?, title: Long, episode: Int): PlayerCheckpoint? {
            if (saved == null || saved.size != 4 || saved[0] != title || saved[1] != episode.toLong() ||
                title <= 0 || episode <= 0 || saved[2] < 0) return null
            return PlayerCheckpoint(saved[2], saved[3].takeIf { it == -10L || it == 10L }?.toInt() ?: 0)
        }
    }
}

internal data class PlayerStartPlan(val positionMs: Long, val play: Boolean)

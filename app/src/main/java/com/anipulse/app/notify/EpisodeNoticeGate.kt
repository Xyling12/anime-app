package com.anipulse.app.notify

internal const val EPISODE_CHANNEL = "episodes_pulse"
private const val EPISODE_TAG = "anipulse:episode"

// Сохраняем числовой ID старых карточек без тега, чтобы убрать их при отписке.
internal fun episodeNoticeId(animeId: String): Int =
    "episodes".hashCode() + (animeId.toIntOrNull() ?: animeId.hashCode())

internal data class PostedNotice(val channel: String?, val tag: String?, val id: Int)

/** Выбор расписания выполняется после открытия БД. Настройки остаются под тем же
 * монитором до постановки команды WorkManager, включая отмену старых карточек. */
internal fun withEpisodeSchedule(
    monitor: Any,
    temporary: () -> Boolean,
    subscriptions: () -> Set<String>,
    removedId: Long?,
    apply: (Boolean, Long?) -> Unit,
) = synchronized(monitor) {
    if (temporary()) return@synchronized
    val current = subscriptions()
    apply(current.isNotEmpty(), removedId?.takeUnless { it.toString() in current })
}

/** Последняя проверка и отправка сериализованы с отзывом. Сеть не держит монитор.
 * Если ОС ещё не вернула отправленную карточку в списке, отменяем и её по своему тегу. */
internal class EpisodeNoticeGate(private val temporary: () -> Boolean) {
    @Volatile
    var generation = 0L
        private set
    private val posted = mutableSetOf<Int>()

    @Synchronized
    fun publish(
        expected: Long,
        id: Int,
        stillCurrent: () -> Boolean,
        send: (String, Int) -> Unit,
    ): Boolean {
        if (temporary() || generation != expected || !stillCurrent()) return false
        send(EPISODE_TAG, id)
        posted.add(id)
        return true
    }

    /** После остановки процесса системная карточка может пережить очищенные настройки. */
    @Synchronized
    fun reconcile(
        valid: Set<Int>,
        shown: () -> List<PostedNotice>,
        cancel: (String?, Int) -> Unit,
    ) {
        if (temporary()) return
        for (id in posted - valid) {
            runCatching { cancel(EPISODE_TAG, id) }.onSuccess { posted.remove(id) }
        }
        for (notice in runCatching(shown).getOrDefault(emptyList())) {
            if (notice.channel != EPISODE_CHANNEL || (notice.tag == EPISODE_TAG && notice.id in valid)) continue
            runCatching { cancel(notice.tag, notice.id) }
        }
    }

    @Synchronized
    fun withdraw(
        onlyId: Int?,
        shown: () -> List<PostedNotice>,
        cancel: (String?, Int) -> Unit,
    ) {
        if (temporary()) return
        generation++
        val targets = mutableSetOf<Pair<String?, Int>>()
        if (onlyId != null) targets.add(EPISODE_TAG to onlyId)
        else posted.forEach { targets.add(EPISODE_TAG to it) }
        // После перезапуска процесса остаются системные карточки, включая старые без тега.
        for (notice in runCatching(shown).getOrDefault(emptyList())) {
            if (notice.channel == EPISODE_CHANNEL && (onlyId == null || notice.id == onlyId)) {
                targets.add(notice.tag to notice.id)
            }
        }
        for ((tag, id) in targets) {
            runCatching { cancel(tag, id) }.onSuccess {
                if (tag == EPISODE_TAG) posted.remove(id)
            }
        }
    }
}

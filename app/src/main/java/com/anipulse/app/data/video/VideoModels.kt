package com.anipulse.app.data.video

/** Источник видео. */
enum class VideoSourceType { ANILIBRIA, KODIK }

enum class DubType { VOICE, SUB }

private val ANILIBRIA_VOICE_TITLE_RE = Regex("(?i)(anilibria|aniliberty|анилибр)")

/** Проверяет, что название относится к озвучке студии AniLibria / AniLiberty (без субтитров). */
internal fun isAnilibriaVoiceTitle(title: String): Boolean =
    ANILIBRIA_VOICE_TITLE_RE.containsMatchIn(title)

/**
 * Один вариант озвучки/субтитров для тайтла.
 * [ref] — непрозрачный для UI идентификатор, по которому источник умеет
 * отдать поток конкретного эпизода (id релиза, ссылка на плеер и т.п.).
 */
data class Dub(
    val id: String,
    val source: VideoSourceType,
    val title: String,        // напр. "AniLibria", "AniDUB", "Crunchyroll"
    val type: DubType,
    val episodesCount: Int,
    val ref: String,
    val has1080: Boolean = false,
) {
    /** Название озвучки с меткой 1080p и числом доступных серий (если шлюз их отдал). */
    fun displayLabel(stripSubSuffix: Boolean = false): String {
        val base = if (stripSubSuffix) title.removeSuffix(" (суб)") else title
        val withQuality = if (has1080) "$base · 1080p" else base
        return if (episodesCount > 0) "$withQuality · $episodesCount сер." else withQuality
    }
}

/** Шлюз явно ответил 404: выбранная озвучка не содержит запрошенной серии. */
class EpisodeNotFoundException(
    val lastEpisode: Int? = null,
) : Exception("Episode not found")

/**
 * Готовый к воспроизведению поток эпизода.
 * Если [byQuality] не пуст — играем нативно в ExoPlayer.
 * Иначе, при наличии [embedUrl] — открываем во встроенном плеере (fallback).
 */
data class EpisodeStream(
    val byQuality: Map<Int, String> = emptyMap(),
    val embedUrl: String? = null,
    val opening: Skip? = null,
    val ending: Skip? = null,
    val recap: Skip? = null,
    val isLocal: Boolean = false,
) {
    val isNative: Boolean get() = byQuality.isNotEmpty()
    fun bestQuality(): Int? = byQuality.keys.maxOrNull()

    /**
     * Качество по умолчанию: на ТВ/планшетах (preferFullHd = true) сразу до 1080p,
     * на телефонах — лучшее до 720p включительно ради стабильности на мобильной сети.
     */
    fun defaultQuality(preferFullHd: Boolean = false): Int? =
        if (preferFullHd) {
            byQuality.keys.maxOrNull()
        } else {
            byQuality.keys.filter { it <= 720 }.maxOrNull() ?: byQuality.keys.minOrNull()
        }

    /**
     * Подбор качества с учётом настройки пользователя:
     * 0 — авто (до 1080p при preferFullHd, иначе до 720p);
     * иначе точное совпадение, ближайшее ниже или минимальное выше.
     */
    fun pickQuality(preferred: Int, preferFullHd: Boolean = false): Int? {
        if (byQuality.isEmpty()) return null
        if (preferred <= 0) return defaultQuality(preferFullHd)
        if (preferred in byQuality) return preferred
        return byQuality.keys.filter { it <= preferred }.maxOrNull() ?: byQuality.keys.minOrNull()
    }
}

/** Набор проверенных таймкодов пропуска для одной серии. */
data class SkipTimes(
    val opening: Skip? = null,
    val ending: Skip? = null,
    val recap: Skip? = null,
)

/**
 * Убирает пересечение повтора с опенингом (все 3 случая):
 * 1) повтор полностью внутри опенинга → null;
 * 2) повтор начинается раньше опенинга и залезает на его старт → обрезаем до opening.start;
 * 3) повтор начинается внутри опенинга и тянется после его конца → обрезаем от opening.stop.
 * Если оставшийся кусок короче 15 с — отбрасываем.
 */
internal fun trimRecapAgainstOpening(recap: Skip?, opening: Skip?): Skip? {
    if (recap == null || opening == null) return recap
    if (recap.start >= opening.start && recap.stop <= opening.stop) return null
    if (recap.start < opening.start && recap.stop > opening.start) {
        val trimmed = Skip(recap.start, opening.start)
        return trimmed.takeIf { it.stop - it.start >= 15 }
    }
    if (recap.start >= opening.start && recap.start < opening.stop && recap.stop > opening.stop) {
        val trimmed = Skip(opening.stop, recap.stop)
        return trimmed.takeIf { it.stop - it.start >= 15 }
    }
    return recap
}

/** Таймкоды для пропуска (в секундах). */
data class Skip(val start: Int, val stop: Int) {
    /** Непустой интервал с корректными границами (исключает 0..0 и отрицательные значения). */
    fun isValidInterval(): Boolean = start >= 0 && stop > start

    /**
     * Проверяет, что интервал опенинга корректен по длительности (25..240 с) и укладывается в серию.
     * Порог 25 с отсекает короткие логотипы/заставки студий (напр. 0..11 с в Mushoku Tensei S2 ep1),
     * сохраняя короткие опенинги (30–50 с) и стандартные 90-секундные.
     */
    fun isValidOpening(durationMs: Long): Boolean {
        if (!isValidInterval()) return false
        val len = stop - start
        if (len < 25 || len > 240) return false
        if (durationMs > 30_000L) {
            val durationSec = durationMs / 1000L
            if (start >= durationSec - 5L) return false
            if (len > durationSec / 2L) return false
        }
        return true
    }

    /**
     * Проверяет, что интервал повтора прошлой серии реален:
     * - на 1-й серии повтора предыдущей серии быть не может (отсеивает ошибочные метки AniSkip
     *   вроде лорного вступления в 1-й серии Чёрного клевера);
     * - длительность повтора 15..360 с в первой половине обычного эпизода (> 3 мин).
     */
    fun isValidRecap(durationMs: Long, episode: Int): Boolean {
        if (episode <= 1) return false
        if (durationMs <= 180_000L) return false
        if (!isValidInterval()) return false
        val durationSec = durationMs / 1000L
        val len = stop - start
        if (len < 15 || len > 360) return false
        return start < durationSec / 2L && stop <= (durationSec * 3L) / 5L
    }

    /**
     * Проверяет, что интервал эндинга действительно относится к концовке серии (последняя четверть, >= 75%).
     * Отсекает битые/срединные метки AniSkip (например, 4..94с в Mushoku Tensei S2 ep1
     * или 866..956с в One Piece ep1 при длине 1478с).
     */
    fun isValidEnding(durationMs: Long): Boolean {
        if (durationMs <= 30_000L) return false
        val durationSec = durationMs / 1000L
        val len = stop - start
        if (start <= 0 || len < 10 || len > 300) return false
        if (start >= durationSec) return false
        return start >= (durationSec * 3L) / 4L
    }
}

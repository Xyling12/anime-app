package com.anipulse.app.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.time.Instant
import java.time.ZoneId
import kotlin.math.abs

/** Вариант часового пояса в списке выбора. */
data class TimezoneOption(
    val id: String,
    val label: String,
)

/**
 * Хранение и разрешение часового пояса для расписания выхода серий.
 * Хранится в несекретном SharedPreferences (anipulse_player_ui), не затрагивая SettingsStore.
 */
object ScheduleTimezonePrefs {
    private const val PREFS_NAME = "anipulse_player_ui"
    private const val KEY_TIMEZONE = "schedule_timezone_id"
    const val AUTO_ID = "auto"
    const val MSK_ID = "Europe/Moscow"

    val PRESETS: List<TimezoneOption> = listOf(
        TimezoneOption(AUTO_ID, "Авто (время устройства)"),
        TimezoneOption(MSK_ID, "Москва (МСК · UTC+3)"),
        TimezoneOption("Europe/Kaliningrad", "Калининград (UTC+2)"),
        TimezoneOption("Europe/Samara", "Самара (UTC+4)"),
        TimezoneOption("Asia/Yekaterinburg", "Екатеринбург (UTC+5)"),
        TimezoneOption("Asia/Omsk", "Омск / Алматы (UTC+6)"),
        TimezoneOption("Asia/Krasnoyarsk", "Красноярск / Новосибирск (UTC+7)"),
        TimezoneOption("Asia/Irkutsk", "Иркутск (UTC+8)"),
        TimezoneOption("Asia/Yakutsk", "Якутск (UTC+9)"),
        TimezoneOption("Asia/Vladivostok", "Владивосток (UTC+10)"),
        TimezoneOption("Asia/Magadan", "Магадан (UTC+11)"),
        TimezoneOption("Asia/Kamchatka", "Камчатка (UTC+12)"),
        TimezoneOption("Europe/Berlin", "Берлин / ЦЕВ (UTC+1/+2)"),
        TimezoneOption("UTC", "UTC (UTC+0)"),
    )

    private val _selectedId = MutableStateFlow(AUTO_ID)
    val selectedId: StateFlow<String> = _selectedId.asStateFlow()

    @Volatile
    private var loaded = false

    fun load(context: Context): String {
        if (!loaded) {
            val saved = context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_TIMEZONE, AUTO_ID)
                .orEmpty()
                .ifBlank { AUTO_ID }
            val normalized = sanitizeTimezoneId(saved)
            _selectedId.value = normalized
            loaded = true
        }
        return _selectedId.value
    }

    fun set(context: Context, id: String) {
        val normalized = sanitizeTimezoneId(id)
        loaded = true
        _selectedId.value = normalized
        context.applicationContext
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_TIMEZONE, normalized)
            .apply()
    }

    /** Проверяет, что сохранённый идентификатор корректен (auto или валидный ZoneId). */
    fun sanitizeTimezoneId(raw: String?): String {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty() || value == AUTO_ID) return AUTO_ID
        return runCatching { ZoneId.of(value).id }.getOrDefault(AUTO_ID)
    }

    /** Возвращает ZoneId для расчётов расписания. */
    fun resolveZone(selectedId: String, systemZone: ZoneId = ZoneId.systemDefault()): ZoneId {
        if (selectedId == AUTO_ID || selectedId.isBlank()) return systemZone
        return runCatching { ZoneId.of(selectedId) }.getOrDefault(systemZone)
    }

    /** Форматирует смещение вида UTC+3, UTC+4, UTC+5:30, UTC-5, UTC+0. */
    fun formatUtcOffset(zone: ZoneId, instant: Instant = Instant.now()): String {
        val totalSeconds = zone.rules.getOffset(instant).totalSeconds
        val sign = if (totalSeconds >= 0) "+" else "-"
        val absSec = abs(totalSeconds)
        val hours = absSec / 3600
        val minutes = (absSec % 3600) / 60
        return if (minutes == 0) "UTC$sign$hours" else "UTC$sign$hours:%02d".format(minutes)
    }

    /** Короткая подпись для компактных заголовков («МСК», «UTC+4», «UTC»). */
    fun shortLabel(
        selectedId: String,
        systemZone: ZoneId = ZoneId.systemDefault(),
        instant: Instant = Instant.now(),
    ): String {
        val zone = resolveZone(selectedId, systemZone)
        return when (zone.id) {
            MSK_ID -> "МСК"
            "UTC", "Etc/UTC", "Z" -> "UTC"
            else -> formatUtcOffset(zone, instant)
        }
    }

    /** Человекочитаемая подпись выбранного режима для экрана «Эфир». */
    fun displayLabel(
        selectedId: String,
        systemZone: ZoneId = ZoneId.systemDefault(),
        instant: Instant = Instant.now(),
    ): String {
        val short = shortLabel(selectedId, systemZone, instant)
        return if (selectedId == AUTO_ID || selectedId.isBlank()) {
            "Авто ($short)"
        } else {
            val preset = PRESETS.firstOrNull { it.id == selectedId }
            preset?.label ?: short
        }
    }
}

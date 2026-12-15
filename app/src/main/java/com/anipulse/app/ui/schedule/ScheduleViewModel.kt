package com.anipulse.app.ui.schedule

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.AnilibriaUpdate
import com.anipulse.app.data.ScheduleTimezonePrefs
import com.anipulse.app.data.shikimori.ShikiCalendarEntry
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import javax.inject.Inject

/** Секция расписания: один день с релизами. */
data class DaySection(
    val date: LocalDate,
    val label: String, // «Сегодня, 8 июля» / «Завтра, …» / «Четверг, …»
    val entries: List<ShikiCalendarEntry>,
)

data class ScheduleState(
    val tab: Int = 0, // 0 = расписание, 1 = обновления
    val days: List<DaySection> = emptyList(),
    val selectedDayDate: LocalDate? = null,
    val updates: List<AnilibriaUpdate> = emptyList(),
    val myAnimeIds: Set<Long> = emptySet(),
    val onlyMine: Boolean = false,
    val timezoneId: String = ScheduleTimezonePrefs.AUTO_ID,
    val isLoading: Boolean = true,
    val error: String? = null,
)

private val MONTHS = listOf(
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря",
)
private val WEEKDAYS = listOf(
    "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье",
)

@HiltViewModel
class ScheduleViewModel @Inject constructor(
    @ApplicationContext private val appContext: Context,
    private val repo: AnimeRepository,
    private val favoriteDao: com.anipulse.app.data.db.FavoriteDao,
    private val settings: com.anipulse.app.data.SettingsStore,
) : ViewModel() {

    private val _state = MutableStateFlow(
        ScheduleState(timezoneId = ScheduleTimezonePrefs.load(appContext)),
    )
    val state: StateFlow<ScheduleState> = _state.asStateFlow()

    private var cachedFavIds: Set<Long> = emptySet()
    private var rawCalendar: List<ShikiCalendarEntry> = emptyList()

    init {
        load()
        viewModelScope.launch {
            favoriteDao.all().collect { favs ->
                cachedFavIds = favs.mapTo(mutableSetOf()) { it.animeId }
                refreshMyAnimeIds()
            }
        }
        viewModelScope.launch {
            ScheduleTimezonePrefs.selectedId.collect { tzId ->
                if (_state.value.timezoneId != tzId) {
                    applyTimezone(tzId)
                }
            }
        }
    }

    private fun activeZone(tzId: String = _state.value.timezoneId): ZoneId =
        ScheduleTimezonePrefs.resolveZone(tzId)

    /** Перечитывает подписки колокольчика при возврате на экран Эфир. */
    fun refreshMyAnimeIds() {
        val notifyIds = settings.episodeNotifyIds.mapNotNull(String::toLongOrNull)
        val ids = HashSet<Long>(cachedFavIds.size + notifyIds.size).apply {
            addAll(cachedFavIds)
            addAll(notifyIds)
        }
        _state.update { it.copy(myAnimeIds = ids) }
    }

    fun setTab(tab: Int) = _state.update { it.copy(tab = tab) }

    fun toggleOnlyMine() = _state.update { it.copy(onlyMine = !it.onlyMine) }

    fun selectDay(date: LocalDate) = _state.update { it.copy(selectedDayDate = date) }

    fun setTimezone(tzId: String) {
        ScheduleTimezonePrefs.set(appContext, tzId)
        applyTimezone(ScheduleTimezonePrefs.selectedId.value)
    }

    private fun applyTimezone(tzId: String) {
        val zone = activeZone(tzId)
        val groupedDays = if (rawCalendar.isNotEmpty()) groupByDay(rawCalendar, zone) else _state.value.days
        val todayDate = LocalDate.now(zone)
        val currentSelected = _state.value.selectedDayDate
        val nextSelected = groupedDays.firstOrNull { it.date == currentSelected }?.date
            ?: groupedDays.firstOrNull { it.date == todayDate }?.date
            ?: groupedDays.firstOrNull()?.date
        _state.update {
            it.copy(
                timezoneId = tzId,
                days = groupedDays,
                selectedDayDate = nextSelected,
            )
        }
    }

    fun load() {
        _state.update { it.copy(isLoading = true, error = null) }
        viewModelScope.launch {
            val calendar = async { runCatching { repo.calendar() }.getOrDefault(emptyList()) }
            val updates = async { runCatching { repo.anilibriaUpdates() }.getOrDefault(emptyList()) }
            val cal = calendar.await()
            val upd = updates.await()
            if (cal.isEmpty() && upd.isEmpty()) {
                _state.update { it.copy(isLoading = false, error = "Не удалось загрузить расписание") }
                return@launch
            }
            rawCalendar = cal
            val zone = activeZone()
            val groupedDays = groupByDay(cal, zone)
            val todayDate = LocalDate.now(zone)
            val initialDate = groupedDays.firstOrNull { it.date == todayDate }?.date ?: groupedDays.firstOrNull()?.date
            _state.update { it.copy(days = groupedDays, selectedDayDate = it.selectedDayDate ?: initialDate, updates = upd, isLoading = false) }
        }
    }

    private fun groupByDay(entries: List<ShikiCalendarEntry>, zone: ZoneId): List<DaySection> {
        val today = LocalDate.now(zone)
        return entries
            .mapNotNull { e ->
                val at = e.nextEpisodeAt ?: return@mapNotNull null
                val dt = runCatching { OffsetDateTime.parse(at).atZoneSameInstant(zone) }.getOrNull()
                    ?: return@mapNotNull null
                Triple(dt.toLocalDate(), dt, e)
            }
            .filter { (date, _, _) -> !date.isBefore(today) }
            .sortedBy { it.second }
            .groupBy({ it.first }, { it.third })
            .map { (date, list) ->
                val label = when (date) {
                    today -> "Сегодня"
                    today.plusDays(1) -> "Завтра"
                    else -> WEEKDAYS[date.dayOfWeek.value - 1]
                }
                DaySection(date, "$label, ${date.dayOfMonth} ${MONTHS[date.monthValue - 1]}", list)
            }
    }

    /** «HH:mm» для карточки расписания в выбранном часовом поясе. */
    fun timeOf(entry: ShikiCalendarEntry, tzId: String = _state.value.timezoneId): String? =
        entry.nextEpisodeAt
            ?.let { runCatching { OffsetDateTime.parse(it).atZoneSameInstant(activeZone(tzId)) }.getOrNull() }
            ?.let { "%d:%02d".format(it.hour, it.minute) }

    /** «сегодня/вчера, HH:mm» для ленты обновлений в выбранном часовом поясе. */
    fun freshLabel(update: AnilibriaUpdate, tzId: String = _state.value.timezoneId): String? {
        val zone = activeZone(tzId)
        val dt = update.freshAt
            ?.let { runCatching { OffsetDateTime.parse(it).atZoneSameInstant(zone) }.getOrNull() }
            ?: return null
        val today = LocalDate.now(zone)
        val day = when (dt.toLocalDate()) {
            today -> "сегодня"
            today.minusDays(1) -> "вчера"
            else -> "${dt.dayOfMonth} ${MONTHS[dt.monthValue - 1]}"
        }
        return "$day, %d:%02d".format(dt.hour, dt.minute)
    }

    /** Тайтл AniLibria → id Shikimori (поиском по имени), затем открыть страницу. */
    fun openUpdate(update: AnilibriaUpdate, onFound: (Long) -> Unit) {
        viewModelScope.launch {
            val query = update.titleEn ?: update.title
            val id = runCatching { repo.search(query).firstOrNull()?.id }.getOrNull()
                ?: runCatching { repo.search(update.title).firstOrNull()?.id }.getOrNull()
            if (id != null) onFound(id)
        }
    }
}

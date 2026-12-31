package com.anipulse.app.ui.schedule

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.AnilibriaUpdate
import com.anipulse.app.data.NetworkMonitor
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
import java.time.ZonedDateTime
import javax.inject.Inject

/** Строка расписания внутри дня (учитывает уже вышедшие сегодня серии). */
data class ScheduleItem(
    val entry: ShikiCalendarEntry,
    val episode: Int,
    val timeLabel: String,
    val aired: Boolean,
)

/** Секция расписания: один день с релизами. */
data class DaySection(
    val date: LocalDate,
    val label: String, // «Сегодня, 8 июля» / «Завтра, …» / «Четверг, …»
    val entries: List<ScheduleItem>,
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
    val calendarError: String? = null,
    val updatesError: String? = null,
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
    private val networkMonitor: NetworkMonitor,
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
            settings.episodeRevision.collect { refreshMyAnimeIds() }
        }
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
        viewModelScope.launch {
            networkMonitor.onlineEvents.collect {
                val cur = _state.value
                if (!cur.isLoading && (cur.error != null || cur.calendarError != null || cur.updatesError != null)) {
                    load()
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
        _state.update { it.copy(isLoading = true, error = null, calendarError = null, updatesError = null) }
        viewModelScope.launch {
            val calendar = async { runCatching { repo.calendar() } }
            val updates = async { runCatching { repo.anilibriaUpdates() } }
            val calRes = calendar.await()
            val updRes = updates.await()
            val cal = calRes.getOrDefault(emptyList())
            val upd = updRes.getOrDefault(emptyList())
            if (cal.isEmpty() && upd.isEmpty()) {
                _state.update {
                    it.copy(
                        isLoading = false,
                        error = "Не удалось загрузить расписание",
                        calendarError = if (calRes.isFailure) "Не удалось загрузить расписание" else null,
                        updatesError = if (updRes.isFailure) "Не удалось загрузить обновления" else null,
                    )
                }
                return@launch
            }
            rawCalendar = cal
            val zone = activeZone()
            val groupedDays = groupByDay(cal, zone)
            val todayDate = LocalDate.now(zone)
            val initialDate = groupedDays.firstOrNull { it.date == todayDate }?.date ?: groupedDays.firstOrNull()?.date
            _state.update {
                it.copy(
                    days = groupedDays,
                    selectedDayDate = it.selectedDayDate ?: initialDate,
                    updates = upd,
                    isLoading = false,
                    calendarError = if (calRes.isFailure && cal.isEmpty()) "Не удалось загрузить календарь серий" else null,
                    updatesError = if (updRes.isFailure && upd.isEmpty()) "Не удалось загрузить ленту обновлений" else null,
                )
            }
        }
    }

    private fun groupByDay(entries: List<ShikiCalendarEntry>, zone: ZoneId): List<DaySection> {
        val now = ZonedDateTime.now(zone)
        val today = now.toLocalDate()
        val endDate = today.plusDays(6)
        val byDate = linkedMapOf<LocalDate, MutableList<Pair<ZonedDateTime, ScheduleItem>>>()
        for (i in 0L..6L) {
            byDate[today.plusDays(i)] = mutableListOf()
        }

        for (e in entries) {
            val at = e.nextEpisodeAt ?: continue
            val dt = runCatching { OffsetDateTime.parse(at).atZoneSameInstant(zone) }.getOrNull() ?: continue
            val nextDate = dt.toLocalDate()
            if (!nextDate.isBefore(today) && !nextDate.isAfter(endDate)) {
                byDate[nextDate]?.add(
                    dt to ScheduleItem(
                        entry = e,
                        episode = e.nextEpisode,
                        timeLabel = "%d:%02d".format(dt.hour, dt.minute),
                        aired = !dt.isAfter(now),
                    ),
                )
            }
            // Shikimori переносит уже вышедшую сегодня серию сразу на +7 дней.
            // Возвращаем её в «Сегодня» с пометкой «Вышла», чтобы день не пустел к вечеру.
            val prevDt = dt.minusDays(7)
            val prevEp = e.nextEpisode - 1
            val airedCount = e.anime.episodesAired ?: 0
            if (prevEp >= 1 && airedCount >= prevEp && prevDt.toLocalDate() == today) {
                val list = byDate[today]
                val alreadyInToday = list?.any { it.second.entry.anime.id == e.anime.id } == true
                if (!alreadyInToday) {
                    list?.add(
                        prevDt to ScheduleItem(
                            entry = e,
                            episode = prevEp,
                            timeLabel = "%d:%02d".format(prevDt.hour, prevDt.minute),
                            aired = true,
                        ),
                    )
                }
            }
        }

        return byDate.map { (date, rawList) ->
            val sorted = rawList
                .sortedBy { it.first }
                .distinctBy { "${it.second.entry.anime.id}-${it.second.episode}" }
                .map { it.second }
            val label = when (date) {
                today -> "Сегодня"
                today.plusDays(1) -> "Завтра"
                else -> WEEKDAYS[date.dayOfWeek.value - 1]
            }
            DaySection(date, "$label, ${date.dayOfMonth} ${MONTHS[date.monthValue - 1]}", sorted)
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

    /** Тайтл из «Обновлений» → мгновенное открытие по shikimoriId, фолбэк — поиск по имени. */
    fun openUpdate(
        update: AnilibriaUpdate,
        onFound: (Long) -> Unit,
        onNotFound: (String) -> Unit = {},
    ) {
        val directId = update.shikimoriId
        if (directId != null && directId > 0L) {
            onFound(directId)
            return
        }
        viewModelScope.launch {
            val query = update.titleEn ?: update.title
            val id = runCatching { repo.search(query).firstOrNull()?.id }.getOrNull()
                ?: runCatching { repo.search(update.title).firstOrNull()?.id }.getOrNull()
            if (id != null) {
                onFound(id)
            } else {
                onNotFound("Не удалось открыть тайтл — проверьте подключение или найдите его в каталоге")
            }
        }
    }
}

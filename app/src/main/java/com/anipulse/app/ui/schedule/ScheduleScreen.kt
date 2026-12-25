package com.anipulse.app.ui.schedule

import android.widget.Toast
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.tvFocusOnColoredBorder

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.shikimori.posterPreviewOf

@Composable
fun ScheduleScreen(
    onTitleClick: (Long) -> Unit,
    requestedTab: Int? = null,
    onConsumeRequestedTab: () -> Unit = {},
    viewModel: ScheduleViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                viewModel.refreshMyAnimeIds()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    androidx.compose.runtime.LaunchedEffect(requestedTab) {
        requestedTab?.let {
            viewModel.setTab(it)
            onConsumeRequestedTab()
        }
    }

    val adaptive = com.anipulse.app.ui.common.rememberAdaptiveLayout()
    var showTimezoneDialog by rememberSaveable { mutableStateOf(false) }
    val tzShort = remember(state.timezoneId) {
        com.anipulse.app.data.ScheduleTimezonePrefs.shortLabel(state.timezoneId)
    }
    val tzChipLabel = if (state.timezoneId == com.anipulse.app.data.ScheduleTimezonePrefs.AUTO_ID) {
        "Пояс: Авто ($tzShort)"
    } else {
        "Пояс: $tzShort"
    }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
    Column(Modifier.fillMaxHeight().widthIn(max = adaptive.readableMaxWidth).fillMaxWidth().padding(top = 12.dp)) {
        // Заголовок теперь в общей шапке (AnimeLibRoot) — здесь не дублируем.

        Surface(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
            shape = RoundedCornerShape(12.dp),
            border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Row(
                modifier = Modifier.padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                ScheduleSegment("Расписание", state.tab == 0, Modifier.weight(1f)) { viewModel.setTab(0) }
                ScheduleSegment("Обновления", state.tab == 1, Modifier.weight(1f)) { viewModel.setTab(1) }
            }
        }

        if (state.tab == 0) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                com.anipulse.app.ui.common.PillChip(
                    selected = state.timezoneId != com.anipulse.app.data.ScheduleTimezonePrefs.AUTO_ID,
                    onClick = { showTimezoneDialog = true },
                    label = tzChipLabel,
                    trailingIcon = Icons.Filled.ArrowDropDown,
                )
                com.anipulse.app.ui.common.PillChip(
                    selected = state.onlyMine,
                    onClick = viewModel::toggleOnlyMine,
                    label = "Только мои",
                )
            }
        }

        when {
            state.isLoading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            state.error != null -> Column(
                Modifier.fillMaxSize(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text(state.error ?: "", color = MaterialTheme.colorScheme.error)
                TextButton(
                    onClick = viewModel::load,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Повторить") }
            }
            state.tab == 0 -> ScheduleList(viewModel, onTitleClick)
            else -> UpdatesList(viewModel, onTitleClick)
        }
        if (showTimezoneDialog) {
            TimezonePickerDialog(
                selectedId = state.timezoneId,
                onSelect = { id ->
                    viewModel.setTimezone(id)
                    showTimezoneDialog = false
                },
                onDismiss = { showTimezoneDialog = false },
            )
        }
    }
    }
}

@Composable
private fun ScheduleList(viewModel: ScheduleViewModel, onTitleClick: (Long) -> Unit) {
    val state by viewModel.state.collectAsState()
    if (state.calendarError != null && state.days.all { it.entries.isEmpty() }) {
        Column(
            Modifier.fillMaxSize().padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
        ) {
            Text(state.calendarError ?: "Не удалось загрузить расписание", color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center)
            TextButton(
                onClick = viewModel::load,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Повторить") }
        }
        return
    }
    val coloredFocusBorder = tvFocusOnColoredBorder()

    Column(Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            state.days.take(7).forEach { day ->
                val dayOfWeekStr = when (day.date.dayOfWeek.value) {
                    1 -> "ПН" 2 -> "ВТ" 3 -> "СР" 4 -> "ЧТ" 5 -> "ПТ" 6 -> "СБ" else -> "ВС"
                }
                val isSelected = state.selectedDayDate == day.date
                Surface(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 58.dp)
                        .tvFocusHighlight(
                            shape = RoundedCornerShape(12.dp),
                            scaleFocused = 1.02f,
                            borderColor = if (isSelected) coloredFocusBorder else MaterialTheme.colorScheme.primary,
                        )
                        .clickable { viewModel.selectDay(day.date) },
                    color = if (isSelected) MaterialTheme.colorScheme.primary else com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                    shape = RoundedCornerShape(12.dp),
                    border = if (isSelected) null else androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Column(
                        Modifier.padding(vertical = 8.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Text(day.date.dayOfMonth.toString(), fontWeight = FontWeight.Bold, color = if (isSelected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface)
                        Text(dayOfWeekStr, style = MaterialTheme.typography.labelSmall, color = if (isSelected) MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.8f) else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }

        val selectedDay = state.days.find { it.date == state.selectedDayDate }
        if (selectedDay != null) {
            val entries = if (state.onlyMine) {
                selectedDay.entries.filter { it.entry.anime.id in state.myAnimeIds }
            } else {
                selectedDay.entries
            }
            LazyColumn(Modifier.fillMaxSize()) {
                item(key = "day-${selectedDay.date}") {
                    Text(
                        selectedDay.label,
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onBackground
                    )
                }
                if (entries.isEmpty()) {
                    item(key = "empty-${selectedDay.date}") {
                        Box(
                            Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 48.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                if (state.onlyMine) "В этот день нет серий из «Моего» и подписок"
                                else "Нет запланированных серий",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
                items(entries.distinctBy { "${it.entry.anime.id}-${it.episode}" }, key = { "e-${selectedDay.date}-${it.entry.anime.id}-${it.episode}" }) { item ->
                    val e = item.entry
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = item.timeLabel,
                            style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
                            fontWeight = FontWeight.Bold,
                            color = if (item.aired) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                            modifier = Modifier.width(60.dp),
                            textAlign = TextAlign.Center
                        )
                        Surface(
                            modifier = Modifier
                                .weight(1f)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f)
                                .clip(RoundedCornerShape(12.dp))
                                .clickable { onTitleClick(e.anime.id) },
                            color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                            shape = RoundedCornerShape(12.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                var posterUrl by remember(e.anime.id) { mutableStateOf(posterPreviewOf(e.anime.id, e.anime.image)) }
                                val posterReq = rememberPosterRequest(
                                    url = posterUrl,
                                    animeId = e.anime.id,
                                    preferFull = false,
                                    widthPx = 120,
                                    heightPx = 170,
                                )
                                AsyncImage(
                                    model = posterReq,
                                    contentDescription = null,
                                    modifier = Modifier
                                        .size(width = 38.dp, height = 54.dp)
                                        .clip(RoundedCornerShape(6.dp)),
                                    contentScale = ContentScale.Crop,
                                    onError = {
                                        val fallback = Api.GATEWAY + "poster/${e.anime.id}"
                                        if (posterUrl != fallback) posterUrl = fallback
                                    },
                                )
                                Column(Modifier.padding(start = 12.dp).weight(1f)) {
                                    Text(
                                        e.anime.russian?.ifBlank { null } ?: e.anime.name,
                                        style = MaterialTheme.typography.bodyLarge,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Spacer(Modifier.height(3.dp))
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            "Серия ${item.episode}",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                        if (item.aired) {
                                            Surface(
                                                color = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f),
                                                shape = RoundedCornerShape(5.dp),
                                            ) {
                                                Text(
                                                    "Вышла",
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = MaterialTheme.colorScheme.primary,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    androidx.compose.material3.HorizontalDivider(
                        Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
        }
    }
}

@Composable
private fun ScheduleSegment(label: String, selected: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val selectedBorder = tvFocusOnColoredBorder()
    // Внутри обрезаемой по форме Surface сегменты не увеличиваем (scaleFocused = 1f),
    // иначе на Android TV обводка фокуса обрезается по краям контейнера и наползает на соседнюю вкладку.
    Box(
        modifier = modifier
            .heightIn(min = 44.dp)
            .tvFocusHighlight(
                shape = RoundedCornerShape(10.dp),
                scaleFocused = 1f,
                borderWidth = 2.dp,
                borderColor = if (selected) selectedBorder else MaterialTheme.colorScheme.primary,
                focusedBackground = if (selected) Color.Transparent else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
            )
            .clip(RoundedCornerShape(10.dp))
            .background(if (selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp, horizontal = 6.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun UpdatesList(viewModel: ScheduleViewModel, onTitleClick: (Long) -> Unit) {
    val state by viewModel.state.collectAsState()
    val context = LocalContext.current

    if (state.updates.isEmpty()) {
        Column(
            Modifier.fillMaxSize().padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
        ) {
            Text(
                text = state.updatesError ?: "Пока нет свежих обновлений озвучки",
                color = if (state.updatesError != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
            )
            TextButton(
                onClick = viewModel::load,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Повторить") }
        }
        return
    }

    Column(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize()) {
            itemsIndexed(
                state.updates,
                key = { index, u -> "${u.title}_${u.episode ?: 0}_${u.freshAt ?: ""}_$index" },
            ) { _, u ->
                val shikiId = u.shikimoriId?.takeIf { it > 0L }
                val primaryUrl = u.poster?.let { Api.GATEWAY.removeSuffix("/alapi/") + it }
                    ?: shikiId?.let { "${Api.GATEWAY}poster/$it" }
                var posterUrl by remember(u.poster, shikiId) { mutableStateOf(primaryUrl) }
                val posterReq = rememberPosterRequest(
                    url = posterUrl,
                    animeId = shikiId ?: 0L,
                    preferFull = false,
                    widthPx = 160,
                    heightPx = 220,
                )
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp)
                        .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                        .clip(RoundedCornerShape(14.dp))
                        .clickable {
                            viewModel.openUpdate(
                                update = u,
                                onFound = onTitleClick,
                                onNotFound = { msg -> Toast.makeText(context, msg, Toast.LENGTH_SHORT).show() },
                            )
                        },
                    color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                    border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    shape = RoundedCornerShape(14.dp),
                ) {
                    Row(Modifier.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        AsyncImage(
                            model = posterReq,
                            contentDescription = null,
                            modifier = Modifier
                                .size(width = 60.dp, height = 80.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant),
                            contentScale = ContentScale.Crop,
                            onError = {
                                val fallback = shikiId?.let { "${Api.GATEWAY}poster/$it" }
                                if (fallback != null && posterUrl != fallback) posterUrl = fallback
                            },
                        )
                        Column(Modifier.padding(start = 12.dp).weight(1f)) {
                            Text(
                                u.title,
                                style = MaterialTheme.typography.bodyLarge,
                                fontWeight = FontWeight.Medium,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                u.episode?.let { ep ->
                                    Surface(
                                        color = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f),
                                        shape = RoundedCornerShape(6.dp)
                                    ) {
                                        Text(
                                            "Серия $ep",
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.primary,
                                            fontWeight = FontWeight.Bold
                                        )
                                    }
                                }
                                viewModel.freshLabel(u, state.timezoneId)?.let { label ->
                                    Surface(
                                        color = MaterialTheme.colorScheme.secondaryContainer.copy(alpha = 0.5f),
                                        shape = RoundedCornerShape(6.dp)
                                    ) {
                                        Text(
                                            label,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSecondaryContainer,
                                            fontWeight = FontWeight.Medium
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
    }
}

@Composable
private fun TimezonePickerDialog(
    selectedId: String,
    onSelect: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val autoShort = remember {
        com.anipulse.app.data.ScheduleTimezonePrefs.shortLabel(com.anipulse.app.data.ScheduleTimezonePrefs.AUTO_ID)
    }
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Часовой пояс расписания") },
        text = {
            LazyColumn(
                modifier = Modifier.fillMaxWidth().height(340.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                contentPadding = PaddingValues(vertical = 4.dp),
            ) {
                items(com.anipulse.app.data.ScheduleTimezonePrefs.PRESETS, key = { it.id }) { option ->
                    val isSelected = option.id == selectedId
                    val title = if (option.id == com.anipulse.app.data.ScheduleTimezonePrefs.AUTO_ID) {
                        "Авто (устройство · $autoShort)"
                    } else {
                        option.label
                    }
                    val selectedFocusBorder = tvFocusOnColoredBorder()
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(
                                shape = RoundedCornerShape(10.dp),
                                scaleFocused = 1f,
                                borderColor = if (isSelected) selectedFocusBorder else MaterialTheme.colorScheme.primary,
                            )
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { onSelect(option.id) },
                        shape = RoundedCornerShape(10.dp),
                        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer else com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                        border = androidx.compose.foundation.BorderStroke(
                            1.dp,
                            if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        ),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (isSelected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            if (isSelected) {
                                Icon(
                                    imageVector = Icons.Filled.Check,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary,
                                    modifier = Modifier.padding(start = 8.dp).size(18.dp),
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
            ) { Text("Закрыть") }
        },
    )
}

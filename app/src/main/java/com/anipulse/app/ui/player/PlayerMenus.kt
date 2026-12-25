package com.anipulse.app.ui.player

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Bedtime
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.media3.common.C
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.exoplayer.ExoPlayer
import com.anipulse.app.data.ChatMessage
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.ui.common.Avatar
import com.anipulse.app.ui.common.SupporterBadge
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight

@Composable
internal fun PlayerSideSheet(
    isTv: Boolean,
    onDismiss: () -> Unit,
    maxWidth: Dp,
    fillWidthFraction: Float = 1f,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    if (isTv) {
        Dialog(onDismissRequest = onDismiss) {
            Box(
                Modifier
                    .widthIn(min = 240.dp, max = maxWidth.coerceAtLeast(300.dp))
                    .heightIn(max = 500.dp)
                    .clip(RoundedCornerShape(20.dp)),
                content = content,
            )
        }
    } else {
        Box(
            modifier
                .fillMaxHeight()
                .then(if (fillWidthFraction < 1f) Modifier.fillMaxWidth(fillWidthFraction) else Modifier)
                .widthIn(max = maxWidth)
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.End)),
            content = content,
        )
    }
}

@Composable
internal fun PlayerCommentsSheet(
    isTv: Boolean,
    state: PlayerUiState,
    onDismiss: () -> Unit,
    onUserClick: (String) -> Unit,
    onPostComment: (text: String, spoiler: Boolean, onSuccess: () -> Unit) -> Unit,
    onDeleteComment: (Long) -> Unit,
    onReportComment: (ChatMessage, (Boolean) -> Unit) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    PlayerSideSheet(
        isTv = isTv,
        onDismiss = onDismiss,
        maxWidth = 380.dp,
        fillWidthFraction = 0.9f,
        modifier = modifier,
    ) {
        val commentsInitialFocus = remember { FocusRequester() }
        LaunchedEffect(isTv) {
            if (isTv) {
                withFrameNanos {}
                runCatching { commentsInitialFocus.requestFocus() }
            }
        }
        var revealedSpoilers by remember(state.animeId, state.episode) { mutableStateOf(setOf<Long>()) }
        var commentInput by remember { mutableStateOf("") }
        var commentSpoiler by remember { mutableStateOf(false) }
        Column(
            Modifier
                .fillMaxSize()
                .background(Color(0xF214141C))
                .imePadding()
                .padding(12.dp)
                .pointerInput(Unit) { detectTapGestures { } },
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 8.dp)) {
                Text(
                    "Серия ${state.episode} · обсуждение",
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier
                        .focusRequester(commentsInitialFocus)
                        .tvFocusHighlight(CircleShape),
                ) {
                    Icon(Icons.Filled.Close, contentDescription = "Закрыть", tint = Color.White)
                }
            }
            LazyColumn(
                Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (state.comments.isEmpty()) {
                    item {
                        Text(
                            "Пока нет комментариев — будь первым!",
                            color = Color(0xFF9D9AB0),
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
                items(state.comments.distinctBy { it.id }, key = { "cm-${it.id}" }) { cm ->
                    val isHiddenSpoiler = cm.spoiler && cm.id !in revealedSpoilers
                    val canDelete = state.isLoggedIn && (state.isAdmin || cm.nick.equals(state.nick, ignoreCase = true))
                    Row {
                        Box(
                            Modifier
                                .clip(CircleShape)
                                .tvFocusHighlight(CircleShape)
                                .clickable { onUserClick(cm.nick) },
                        ) {
                            Avatar(
                                cm.avatar,
                                26.dp,
                                nick = cm.nick,
                                rev = cm.avatarRev,
                                accountId = cm.userId,
                                supporterFrame = cm.supporter?.frame,
                                animateFrame = false,
                            )
                        }
                        Column(Modifier.padding(start = 8.dp).weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    cm.nick,
                                    color = Color(0xFFFF4D8D),
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(4.dp))
                                        .tvFocusHighlight(RoundedCornerShape(4.dp))
                                        .clickable { onUserClick(cm.nick) },
                                )
                                SupporterBadge(cm.supporter, compact = true)
                            }
                            if (isHiddenSpoiler) {
                                Surface(
                                    color = Color(0xFF232030),
                                    shape = RoundedCornerShape(6.dp),
                                    modifier = Modifier
                                        .padding(top = 4.dp)
                                        .tvFocusHighlight(RoundedCornerShape(6.dp))
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable { revealedSpoilers = revealedSpoilers + cm.id },
                                ) {
                                    Text(
                                        "Спойлер · нажмите, чтобы показать",
                                        color = Color(0xFFFFB1C8),
                                        style = MaterialTheme.typography.labelSmall,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                    )
                                }
                            } else {
                                Text(cm.text, color = Color.White, style = MaterialTheme.typography.bodySmall)
                            }
                            if (state.isLoggedIn) {
                                Row(
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    modifier = Modifier.padding(top = 4.dp),
                                ) {
                                    if (canDelete) {
                                        Text(
                                            "Удалить",
                                            color = Color(0xFFFF6B81),
                                            style = MaterialTheme.typography.labelSmall,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(4.dp))
                                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                .clickable { onDeleteComment(cm.id) }
                                                .padding(vertical = 2.dp),
                                        )
                                    }
                                    if (!cm.nick.equals(state.nick, ignoreCase = true)) {
                                        Text(
                                            "Пожаловаться",
                                            color = Color(0xFFFF8AAF),
                                            style = MaterialTheme.typography.labelSmall,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(4.dp))
                                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                .clickable {
                                                    onReportComment(cm) { ok ->
                                                        Toast.makeText(
                                                            context,
                                                            if (ok) "Жалоба отправлена" else "Не удалось отправить жалобу",
                                                            Toast.LENGTH_SHORT,
                                                        ).show()
                                                    }
                                                }
                                                .padding(vertical = 2.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (state.isLoggedIn) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(top = 4.dp),
                ) {
                    FilterChip(
                        selected = commentSpoiler,
                        onClick = { commentSpoiler = !commentSpoiler },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text("Спойлер", style = MaterialTheme.typography.labelSmall) },
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = commentInput,
                        onValueChange = { commentInput = it.take(1000) },
                        modifier = Modifier
                            .weight(1f)
                            .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                        placeholder = { Text("Комментарий…", color = Color(0xFF9D9AB0)) },
                        textStyle = MaterialTheme.typography.bodySmall.copy(color = Color.White),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                            cursorColor = Color(0xFFFF4D8D),
                            focusedContainerColor = Color(0xFF15151F),
                            unfocusedContainerColor = Color(0xFF15151F),
                            focusedBorderColor = Color(0xFFFF4D8D),
                            unfocusedBorderColor = Color(0xFF343442),
                        ),
                        maxLines = 2,
                    )
                    IconButton(
                        onClick = {
                            val draft = commentInput
                            onPostComment(draft, commentSpoiler) {
                                commentInput = ""
                                commentSpoiler = false
                            }
                        },
                        enabled = !state.commentSending && commentInput.isNotBlank(),
                        modifier = Modifier.tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Отправить", tint = Color(0xFFFF4D8D))
                    }
                }
            } else {
                Text(
                    "Войдите в Профиле, чтобы писать",
                    color = Color(0xFF9D9AB0),
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(8.dp),
                )
            }
        }
    }
}

@Composable
internal fun PlayerSpeedSheet(
    isTv: Boolean,
    speeds: List<Float>,
    currentSpeed: Float,
    onSelect: (Float) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    PlayerSideSheet(
        isTv = isTv,
        onDismiss = onDismiss,
        maxWidth = 220.dp,
        modifier = modifier,
    ) {
        val speedFirstFocus = remember { FocusRequester() }
        LaunchedEffect(isTv) {
            if (isTv) {
                withFrameNanos {}
                runCatching { speedFirstFocus.requestFocus() }
            }
        }
        Column(
            Modifier
                .fillMaxSize()
                .background(Color(0xF014141C))
                .padding(12.dp)
                .pointerInput(Unit) { detectTapGestures { } },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Скорость", color = Color.White, fontWeight = FontWeight.SemiBold)
            LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(speeds, key = { it }) { spd ->
                    FilterChip(
                        selected = spd == currentSpeed,
                        onClick = { onSelect(spd); onDismiss() },
                        modifier = Modifier
                            .then(if (spd == currentSpeed) Modifier.focusRequester(speedFirstFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(formatPlaybackSpeed(spd)) },
                    )
                }
            }
        }
    }
}

@Composable
internal fun PlayerQualitySheet(
    isTv: Boolean,
    state: PlayerUiState,
    selectedQuality: Int?,
    preferFullHd: Boolean,
    onSelectAuto: () -> Unit,
    onSelectQuality: (Int, Boolean) -> Unit,
    onSelectDub: (Dub) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    PlayerSideSheet(
        isTv = isTv,
        onDismiss = onDismiss,
        maxWidth = 260.dp,
        modifier = modifier,
    ) {
        val qualityFirstFocus = remember { FocusRequester() }
        LaunchedEffect(isTv) {
            if (isTv) runCatching { qualityFirstFocus.requestFocus() }
        }
        val qualities = state.stream?.byQuality?.keys?.sortedDescending().orEmpty()
        val fullHdAltDub = if (1080 !in qualities) {
            state.dubs.firstOrNull { it.has1080 && it.id != state.selectedDub?.id }
        } else {
            null
        }
        Column(
            Modifier
                .fillMaxSize()
                .widthIn(min = 190.dp, max = 260.dp)
                .background(Color(0xF014141C))
                .verticalScroll(rememberScrollState())
                .padding(12.dp)
                .pointerInput(Unit) { detectTapGestures { } },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Качество", color = Color.White, fontWeight = FontWeight.SemiBold)
            FilterChip(
                selected = state.preferredQuality == 0,
                onClick = {
                    onSelectAuto()
                    onDismiss()
                },
                modifier = Modifier
                    .focusRequester(qualityFirstFocus)
                    .tvFocusHighlight(RoundedCornerShape(8.dp)),
                label = { Text(if (preferFullHd) "Авто (до 1080p)" else "Авто") },
            )
            qualities.forEach { q ->
                FilterChip(
                    selected = q == (selectedQuality ?: qualities.firstOrNull()),
                    onClick = {
                        val isMaxOnNonFhd = q == qualities.firstOrNull() && 1080 !in qualities
                        onSelectQuality(q, isMaxOnNonFhd)
                        onDismiss()
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    label = { Text("${q}p") },
                )
            }
            if (1080 !in qualities && qualities.isNotEmpty()) {
                if (fullHdAltDub != null) {
                    HorizontalDivider(color = Color(0x33FFFFFF), modifier = Modifier.padding(vertical = 2.dp))
                    Text(
                        "1080p доступно в другой озвучке:",
                        color = Color(0xFFB3B0C4),
                        style = MaterialTheme.typography.labelSmall,
                    )
                    FilterChip(
                        selected = false,
                        onClick = {
                            onSelectDub(fullHdAltDub)
                            onDismiss()
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text("1080p · ${fullHdAltDub.title}") },
                    )
                } else {
                    Text(
                        "Максимум для этого тайтла: ${qualities.first()}p",
                        color = Color(0xFF9D9AB0),
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PlayerSettingsSheet(
    isTv: Boolean,
    state: PlayerUiState,
    exo: ExoPlayer,
    subtitleTracks: Tracks,
    autoSkipEnding: Boolean,
    onAutoSkipEndingChange: (Boolean) -> Unit,
    resizeModeIndex: Int,
    onResizeModeChange: (Int, String) -> Unit,
    anime4kEnabled: Boolean,
    anime4kSupported: Boolean = true,
    onAnime4kChange: (Boolean) -> Unit,
    effectiveVideoGrade: String,
    onVideoGradeChange: (id: String, label: String, isPreview: Boolean) -> Unit,
    currentPositionSec: Int,
    onSaveMoment: () -> Unit,
    speeds: List<Float>,
    onSelectSpeed: (Float) -> Unit,
    sleepTimerMinutes: Int,
    sleepAtEpisodeEnd: Boolean,
    onClearSleepTimer: () -> Unit,
    onSetSleepTimerMinutes: (Int) -> Unit,
    onSetSleepAtEpisodeEnd: () -> Unit,
    onSetAutoSkipOpening: (Boolean) -> Unit,
    onSetAutoSkipRecap: (Boolean) -> Unit,
    onSetAutoNextEpisode: (Boolean) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    PlayerSettingsPanel(
        isTv = isTv,
        onDismiss = onDismiss,
        modifier = modifier,
    ) {
        val firstSetting = remember { FocusRequester() }
        LaunchedEffect(isTv) {
            if (isTv) runCatching { firstSetting.requestFocus() }
        }
        PlayerSettingToggle(
            "Автопропуск опенинга",
            state.autoSkipOpening,
            onSetAutoSkipOpening,
            modifier = Modifier.focusRequester(firstSetting),
        )
        PlayerSettingToggle("Автопропуск повтора", state.autoSkipRecap, onSetAutoSkipRecap)
        PlayerSettingToggle("Автопропуск эндинга", autoSkipEnding, onAutoSkipEndingChange)
        PlayerSettingToggle("Следующая серия автоматически", state.autoNextEpisode, onSetAutoNextEpisode)
        Text("Размер видео", color = Color.White, style = MaterialTheme.typography.labelLarge)
        listOf("Показать целиком", "Заполнить экран", "Растянуть").forEachIndexed { index, label ->
            TextButton(
                onClick = { onResizeModeChange(index, label) },
                modifier = Modifier.playerSettingsFocus(),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (resizeModeIndex == index) {
                        Icon(
                            Icons.Filled.Check,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                    Text(label, color = Color.White)
                }
            }
        }
        val captions = subtitleTracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
            .flatMap { group -> (0 until group.length).filter(group::isTrackSupported).map { group to it } }
        if (captions.isNotEmpty()) {
            Text("Субтитры", color = Color.White, style = MaterialTheme.typography.labelLarge)
            TextButton(
                onClick = {
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
                },
                modifier = Modifier.playerSettingsFocus(),
            ) {
                Text("Выключены", color = Color.White)
            }
            captions.forEach { (group, index) ->
                val format = group.getTrackFormat(index)
                val label = format.label ?: format.language ?: "Субтитры"
                TextButton(
                    onClick = {
                        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index)).build()
                    },
                    modifier = Modifier.playerSettingsFocus(),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (group.isTrackSelected(index)) {
                            Icon(
                                Icons.Filled.Check,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(16.dp),
                            )
                        }
                        Text(label, color = Color.White)
                    }
                }
            }
        }
        if (anime4kSupported) {
            PlayerSettingToggle("Чёткость Anime4K (OpenGL)", anime4kEnabled, onAnime4kChange)
        }
        Text("Цветокор видео (Хранитель)", color = Color.White, fontWeight = FontWeight.Medium)
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            listOf(
                "none" to "Обычный",
                "night" to "Ночной тёплый",
                "cinema" to "Кино",
                "dim" to "Приглушённый",
            ).forEach { (id, lbl) ->
                FilterChip(
                    selected = effectiveVideoGrade == id,
                    onClick = {
                        val isPlus = state.supporter?.plusActive == true
                        if (isPlus || id == "none") {
                            PlayerUiPrefs.setVideoGrade(context, id)
                            onVideoGradeChange(id, lbl, false)
                        } else {
                            onVideoGradeChange(id, lbl, true)
                            Toast.makeText(context, "Примерка «$lbl» (10 с)", Toast.LENGTH_SHORT).show()
                        }
                    },
                    modifier = Modifier.playerSettingsFocus(),
                    label = { Text(lbl) },
                )
            }
        }
        TextButton(
            onClick = onSaveMoment,
            modifier = Modifier.playerSettingsFocus(),
        ) {
            Text(
                text = "Сохранить момент (${currentPositionSec / 60}:%02d)".format(currentPositionSec % 60),
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.Bold,
            )
        }
        Text("Скорость воспроизведения", color = Color.White, fontWeight = FontWeight.Medium)
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            speeds.forEach { spd ->
                FilterChip(
                    selected = spd == state.playbackSpeed,
                    onClick = { onSelectSpeed(spd) },
                    modifier = Modifier.playerSettingsFocus(),
                    label = { Text(formatPlaybackSpeed(spd)) },
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(Icons.Filled.Bedtime, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
            Text("Таймер сна", color = Color.White, fontWeight = FontWeight.Medium)
        }
        FlowRow(
            modifier = Modifier.width(260.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            FilterChip(
                selected = sleepTimerMinutes == 0 && !sleepAtEpisodeEnd,
                onClick = onClearSleepTimer,
                modifier = Modifier.playerSettingsFocus(),
                label = { Text("Выкл") },
            )
            listOf(15, 30, 60).forEach { mins ->
                FilterChip(
                    selected = sleepTimerMinutes == mins && !sleepAtEpisodeEnd,
                    onClick = { onSetSleepTimerMinutes(mins) },
                    modifier = Modifier.playerSettingsFocus(),
                    label = { Text("$mins мин") },
                )
            }
            FilterChip(
                selected = sleepAtEpisodeEnd,
                onClick = onSetSleepAtEpisodeEnd,
                modifier = Modifier.playerSettingsFocus(),
                label = { Text("Конец серии") },
            )
        }
    }
}

@Composable
internal fun DubMenu(dubs: List<Dub>, selected: Dub?, onSelect: (Dub) -> Unit) {
    val isTv = rememberIsTv()
    val firstDubFocus = remember { FocusRequester() }
    val listState = rememberLazyListState()
    val voiceDubs = remember(dubs) { dubs.filter { it.type != DubType.SUB }.distinctBy { it.id } }
    val subDubs = remember(dubs) { dubs.filter { it.type == DubType.SUB }.distinctBy { it.id } }
    val uniqueDubs = remember(dubs) { dubs.distinctBy { it.id } }
    val hasBoth = voiceDubs.isNotEmpty() && subDubs.isNotEmpty()
    val focusTargetId = selected?.id ?: voiceDubs.firstOrNull()?.id ?: uniqueDubs.firstOrNull()?.id
    val targetIndex = remember(uniqueDubs, voiceDubs, subDubs, focusTargetId, hasBoth) {
        if (focusTargetId == null) -1
        else if (hasBoth) {
            val vIdx = voiceDubs.indexOfFirst { it.id == focusTargetId }
            if (vIdx >= 0) 1 + vIdx
            else {
                val sIdx = subDubs.indexOfFirst { it.id == focusTargetId }
                if (sIdx >= 0) 1 + voiceDubs.size + 1 + sIdx else 0
            }
        } else {
            uniqueDubs.indexOfFirst { it.id == focusTargetId }.coerceAtLeast(0)
        }
    }
    LaunchedEffect(isTv, focusTargetId, targetIndex) {
        if (targetIndex >= 0) {
            listState.scrollToItem(targetIndex)
        }
        if (isTv && focusTargetId != null) {
            withFrameNanos {}
            runCatching { firstDubFocus.requestFocus() }
        }
    }
    Column(
        Modifier
            .fillMaxSize()
            .background(Color(0xF014141C))
            .padding(12.dp)
            .pointerInput(Unit) { detectTapGestures { } },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            if (subDubs.isNotEmpty()) "Озвучка и субтитры" else "Озвучка",
            color = Color.White,
            fontWeight = FontWeight.SemiBold,
        )
        LazyColumn(state = listState, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (hasBoth) {
                item(key = "hdr_voice") {
                    Text(
                        "Русская озвучка",
                        color = Color(0xFFB3B0C4),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(voiceDubs, key = { "v_${it.id}" }) { dub ->
                    FilterChip(
                        selected = dub.id == selected?.id,
                        onClick = { onSelect(dub) },
                        modifier = Modifier
                            .then(if (dub.id == focusTargetId) Modifier.focusRequester(firstDubFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(dub.displayLabel()) },
                    )
                }
                item(key = "hdr_sub") {
                    Text(
                        "Оригинал + субтитры",
                        Modifier.padding(top = 6.dp),
                        color = Color(0xFFFF4D8D),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(subDubs, key = { "s_${it.id}" }) { dub ->
                    FilterChip(
                        selected = dub.id == selected?.id,
                        onClick = { onSelect(dub) },
                        modifier = Modifier
                            .then(if (dub.id == focusTargetId) Modifier.focusRequester(firstDubFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(dub.displayLabel(stripSubSuffix = true)) },
                    )
                }
            } else {
                items(uniqueDubs, key = { "d_${it.id}" }) { dub ->
                    FilterChip(
                        selected = dub.id == selected?.id,
                        onClick = { onSelect(dub) },
                        modifier = Modifier
                            .then(if (dub.id == focusTargetId) Modifier.focusRequester(firstDubFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(dub.displayLabel()) },
                    )
                }
            }
        }
    }
}

@Composable
internal fun PlayerSettingsPanel(
    isTv: Boolean,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val panel: @Composable (Modifier) -> Unit = { panelModifier ->
        Column(
            panelModifier
                .width(if (isTv) 480.dp else 344.dp)
                .background(Color(0xFF171722))
                .verticalScroll(rememberScrollState())
                .padding(16.dp)
                .pointerInput(Unit) { detectTapGestures { } },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Настройки плеера",
                    modifier = Modifier.weight(1f),
                    color = Color.White,
                    style = MaterialTheme.typography.titleMedium,
                )
                IconButton(onClick = onDismiss, modifier = Modifier.playerSettingsFocus()) {
                    Icon(Icons.Filled.Close, contentDescription = "Закрыть настройки", tint = Color.White)
                }
            }
            content()
        }
    }
    if (isTv) {
        Dialog(
            onDismissRequest = onDismiss,
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            panel(Modifier.heightIn(max = 500.dp).clip(RoundedCornerShape(20.dp)))
        }
    } else {
        panel(modifier.fillMaxHeight().windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.End)))
    }
}

@Composable
internal fun PlayerSettingToggle(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .playerSettingsFocus()
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, color = Color.White, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = null)
    }
}

internal fun Modifier.playerSettingsFocus() = tvFocusHighlight(
    shape = RoundedCornerShape(12.dp),
    scaleFocused = 1f,
    borderWidth = 3.dp,
    borderColor = Color.White,
    focusedBackground = Color.White.copy(alpha = 0.21f),
)

package com.anipulse.app.ui.title

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import com.anipulse.app.ui.common.ScreenPollingEffect
import com.anipulse.app.ui.common.rememberIsTv
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.shikimori.ShikiGenre
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.ui.common.AgeRatingBadge
import com.anipulse.app.ui.common.formatShikimoriScore
import com.anipulse.app.ui.common.pluralRu
import com.anipulse.app.ui.common.rememberPosterPreferFull
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.tvFocusOnColoredBorder
import com.anipulse.app.ui.theme.AniPulseTokens
import java.util.Locale

private val STATUS_OPTIONS = listOf(
    "watching" to "Смотрю",
    "planned" to "В планах",
    "completed" to "Просмотрено",
)

@Composable
internal fun TitleHeaderSection(
    animeId: Long,
    state: TitleState,
    wide: Boolean,
    resumeTarget: Pair<Int, Long>,
    modifier: Modifier,
    onBack: () -> Unit,
    onBackToHome: (() -> Unit)? = null,
    onToggleNotify: () -> Unit,
    onToggleFavorite: () -> Unit,
    onPlayResume: (Int) -> Unit,
    onSetStatus: (String) -> Unit,
) {
    val d = state.details
    val displayTitle = d?.russian?.ifBlank { null } ?: d?.name
    val preferFull = rememberPosterPreferFull(true)
    var posterUrl by remember(animeId, d?.image, preferFull) {
        mutableStateOf(posterFor(animeId, d?.image, preferFull))
    }
    val posterRequest = rememberPosterRequest(
        url = posterUrl,
        animeId = animeId,
        preferFull = preferFull,
        widthPx = 480,
        heightPx = 720,
    )

    Column(modifier.padding(horizontal = 16.dp, vertical = 7.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            IconButton(
                onClick = onBack,
                modifier = Modifier.tvFocusHighlight(CircleShape),
            ) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад")
            }
            if (onBackToHome != null) {
                TextButton(
                    onClick = onBackToHome,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Icon(Icons.Rounded.Home, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("На главную", style = MaterialTheme.typography.labelLarge)
                }
            }
            Spacer(Modifier.weight(1f))
            if (d != null) {
                if (d.status == "ongoing") {
                    IconButton(onClick = onToggleNotify, modifier = Modifier.tvFocusHighlight(CircleShape)) {
                        Icon(
                            if (state.episodeNotifyEnabled) Icons.Filled.Notifications else Icons.Filled.NotificationsNone,
                            contentDescription = "Уведомлять о новых сериях",
                            tint = if (state.episodeNotifyEnabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
                IconButton(onClick = onToggleFavorite, modifier = Modifier.tvFocusHighlight(CircleShape)) {
                    Icon(
                        if (state.isFavorite) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                        contentDescription = if (state.isFavorite) "Удалить из избранного" else "Добавить в избранное",
                        tint = if (state.isFavorite) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        }
        if (d != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                formatShikimoriScore(d.score)?.let { formattedScore ->
                    Text(
                        "★ $formattedScore Shikimori",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Bold,
                        color = AniPulseTokens.RatingGold,
                    )
                }
                state.ratingAvg?.let { avg ->
                    val formattedAvg = String.format(Locale.US, "%.1f", avg)
                    Text(
                        "♥ $formattedAvg AniPulse · ${state.ratingCount} ${pluralRu(state.ratingCount, "оценка", "оценки", "оценок")}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
            Spacer(Modifier.height(6.dp))
        }
        Text(
            displayTitle.orEmpty(),
            style = if (wide) MaterialTheme.typography.headlineLarge else MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.SemiBold,
        )
        if (d != null && d.name != displayTitle) {
            Text(d.name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (d != null) {
            Spacer(Modifier.height(14.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Column(Modifier.width(if (wide) 164.dp else 132.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Surface(
                        Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Box(Modifier.fillMaxSize()) {
                            AsyncImage(
                                model = posterRequest,
                                contentDescription = displayTitle,
                                modifier = Modifier.fillMaxSize(),
                                contentScale = ContentScale.Crop,
                                onError = {
                                    val fallback = Api.GATEWAY + "poster/$animeId"
                                    if (posterUrl != fallback) posterUrl = fallback
                                },
                            )
                            AgeRatingBadge(Modifier.align(Alignment.TopEnd).padding(6.dp), rating = d.rating)
                        }
                    }
                    if (state.dubs.isNotEmpty()) {
                        val (episode, position) = resumeTarget
                        val seconds = position / 1000
                        val seek = if (seconds > 0) " с %d:%02d".format(seconds / 60, seconds % 60) else ""
                        val shape = RoundedCornerShape(10.dp)
                        val isTv = rememberIsTv()
                        val playFocus = remember { FocusRequester() }
                        var openedPlayer by rememberSaveable(animeId) { mutableStateOf(false) }
                        if (isTv) {
                            var restorePlay by remember { mutableStateOf(false) }
                            ScreenPollingEffect { active ->
                                if (active && openedPlayer) {
                                    openedPlayer = false
                                    restorePlay = true
                                }
                            }
                            LaunchedEffect(restorePlay) {
                                if (restorePlay) {
                                    withFrameNanos { }
                                    playFocus.requestFocus()
                                    restorePlay = false
                                }
                            }
                        }
                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .tvFocusHighlight(shape)
                                .clip(shape)
                                .focusRequester(playFocus)
                                .clickable {
                                    if (isTv) openedPlayer = true
                                    onPlayResume(episode)
                                },
                            color = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            shape = shape,
                        ) {
                            Row(
                                Modifier.heightIn(min = 50.dp).padding(horizontal = 8.dp, vertical = 6.dp),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    Modifier.size(24.dp).background(MaterialTheme.colorScheme.primary, CircleShape),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Filled.PlayArrow,
                                        null,
                                        Modifier.size(16.dp),
                                        tint = MaterialTheme.colorScheme.onPrimary,
                                    )
                                }
                                Column {
                                    Text(
                                        if (seconds > 0 || episode > 1) "Продолжить" else "Смотреть",
                                        style = MaterialTheme.typography.labelLarge,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Text("Серия $episode$seek", style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    }
                    TitleChoice(
                        label = null,
                        value = STATUS_OPTIONS.find { it.first == state.status }?.second ?: "В моё",
                        options = STATUS_OPTIONS.map { it.second } + listOfNotNull("Убрать из «Моё»".takeIf { state.status != "none" }),
                    ) { index ->
                        val next = STATUS_OPTIONS.getOrNull(index)?.first ?: state.status
                        if (next != state.status || index == STATUS_OPTIONS.size) onSetStatus(next)
                    }
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    d.kind?.takeIf { it.isNotBlank() }?.let { TitleFact("Тип", if (it == "tv") "Сериал" else it.uppercase()) }
                    val statusLabel = when (d.status) {
                        "released" -> "Завершён"
                        "ongoing" -> "Сейчас выходит"
                        "anons" -> "Анонс"
                        else -> null
                    }
                    statusLabel?.let { TitleFact("Статус", it) }
                    if (d.episodes > 0) {
                        TitleFact(
                            "Эпизоды",
                            listOfNotNull(d.episodes.toString(), d.duration.takeIf { it > 0 }?.let { "по $it мин" }).joinToString(" · "),
                        )
                    }
                    d.airedOn?.take(4)?.let { TitleFact("Выход", it) }
                    val studios = remember(d.studios) { d.studios.map { it.name }.filter { it.isNotBlank() } }
                    if (studios.isNotEmpty()) TitleFact("Студия", studios.joinToString(", "))
                    val (resumeEp, lastPosition) = resumeTarget
                    if (lastPosition > 0) {
                        val seconds = lastPosition / 1_000
                        val episodeProgress = state.progress[resumeEp]
                        TitleFact("Ваш просмотр", "Серия $resumeEp · %d:%02d".format(seconds / 60, seconds % 60))
                        if (episodeProgress != null && episodeProgress.durationMs > 0) {
                            LinearProgressIndicator(
                                progress = { (lastPosition.toFloat() / episodeProgress.durationMs).coerceIn(0f, 1f) },
                                modifier = Modifier.widthIn(max = 260.dp).fillMaxWidth().height(3.dp),
                            )
                        }
                    }
                    if (wide && !d.description.isNullOrBlank()) {
                        TitleSynopsis(d.description, Modifier.widthIn(max = 590.dp).padding(top = 6.dp))
                    }
                }
            }
        }
    }
}

@Composable
internal fun TitleGenresRow(
    genres: List<ShikiGenre>,
    modifier: Modifier,
    onGenreClick: (Long) -> Unit,
) {
    val uniqueGenres = remember(genres) { genres.distinctBy { it.id } }
    LazyRow(
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(uniqueGenres, key = { it.id }) { g ->
            Surface(
                modifier = Modifier
                    .tvFocusHighlight(RoundedCornerShape(10.dp))
                    .clip(RoundedCornerShape(10.dp))
                    .clickable { onGenreClick(g.id) },
                shape = RoundedCornerShape(10.dp),
                color = AniPulseTokens.CardSurface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Text(
                    text = g.russian ?: g.name,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
        }
    }
}

@Composable
internal fun TitleMyRatingSection(
    state: TitleState,
    modifier: Modifier,
    onRate: (Int) -> Unit,
    onClearRating: () -> Unit,
    onClearError: () -> Unit,
) {
    Column(modifier) {
        Text(
            "Моя оценка",
            Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
        )
        if (state.isLoggedIn) {
            Column(Modifier.padding(horizontal = 16.dp)) {
                val scores = remember { (1..10).map(Int::toString) }
                TitleChoice(
                    label = null,
                    value = state.myRating?.let { "$it из 10" } ?: "Поставить оценку",
                    options = scores + listOfNotNull("Снять оценку".takeIf { state.myRating != null }),
                    enabled = !state.ratingSending,
                ) { index ->
                    if (index < scores.size) onRate(index + 1) else onClearRating()
                }
            }
            state.ratingError?.let { err ->
                Text(
                    err,
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp)
                        .clickable(onClick = onClearError),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        } else {
            Text(
                "Войдите в Профиле, чтобы поставить оценку",
                Modifier.padding(horizontal = 16.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TitleDubsSection(
    state: TitleState,
    details: ShikiAnimeDetails,
    wide: Boolean,
    previousVoice: String?,
    onRememberPreviousVoice: (String) -> Unit,
    onSelectDub: (Dub) -> Unit,
    onRetryDubs: () -> Unit,
    onReportMissingVideo: () -> Unit,
    modifier: Modifier,
) {
    val voices = remember(state.dubs) { state.dubs.filter { it.type != DubType.SUB } }
    val subtitles = remember(state.dubs) { state.dubs.filter { it.type == DubType.SUB } }
    val fullHdDub = remember(voices) { voices.firstOrNull { it.has1080 } }
    val selected = state.selectedDub
    val focusBorder = tvFocusOnColoredBorder()

    Column(modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "Озвучки и субтитры",
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (fullHdDub != null) {
                val isActive1080 = selected?.id == fullHdDub.id
                Surface(
                    modifier = Modifier
                        .widthIn(max = 176.dp)
                        .tvFocusHighlight(RoundedCornerShape(20.dp))
                        .clip(RoundedCornerShape(20.dp))
                        .clickable { onSelectDub(fullHdDub) },
                    shape = RoundedCornerShape(20.dp),
                    color = if (isActive1080) {
                        MaterialTheme.colorScheme.primary.copy(alpha = 0.16f)
                    } else {
                        AniPulseTokens.CardSurface
                    },
                    border = BorderStroke(
                        1.dp,
                        if (isActive1080) MaterialTheme.colorScheme.primary.copy(alpha = 0.5f)
                        else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Text(
                        text = "1080p · ${fullHdDub.title}",
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        color = if (isActive1080) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        when {
            state.loadingDubs -> Text("Ищем озвучки…", color = MaterialTheme.colorScheme.onSurfaceVariant)
            state.dubs.isEmpty() -> {
                val isError = state.dubsError != null
                val isAnons = details.status == "anons"
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    color = AniPulseTokens.CardSurface,
                    border = BorderStroke(
                        1.dp,
                        if (isError) MaterialTheme.colorScheme.error.copy(alpha = 0.45f)
                        else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = when {
                                isError -> "Ошибка поиска видео"
                                isAnons -> "Анонс — серии ещё не вышли"
                                else -> "Видео пока не найдено"
                            },
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = when {
                                isError -> state.dubsError.orEmpty()
                                isAnons -> "Этот тайтл ещё не вышел в эфир. Озвучки появятся автоматически после премьеры первой серии."
                                else -> "Для этого тайтла пока нет совпадений у подключённых источников. Если это сезон или альтернативное издание (например, дунхуа), проверьте блок «Порядок просмотра» ниже."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Button(
                                onClick = onRetryDubs,
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = focusBorder),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = MaterialTheme.colorScheme.primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary,
                                ),
                            ) {
                                Text(
                                    if (isError) "Повторить поиск видео" else "Проверить ещё раз",
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            if (state.canReportMissingVideo) {
                                OutlinedButton(
                                    onClick = onReportMissingVideo,
                                    enabled = !state.missingVideoReportBusy && !state.missingVideoReportSent,
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                                ) {
                                    Text(
                                        when {
                                            state.missingVideoReportSent -> "Отправлено"
                                            state.missingVideoReportBusy -> "Отправка…"
                                            else -> "Сообщить об отсутствии видео"
                                        },
                                    )
                                }
                            }
                        }
                        if (state.missingVideoReportSent) {
                            Text(
                                "Спасибо! Заявка отправлена — проверим привязку видео для этого тайтла.",
                                style = MaterialTheme.typography.labelSmall,
                                color = AniPulseTokens.Success,
                            )
                        }
                        state.missingVideoReportError?.let { err ->
                            Text(err, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }
            else -> {
                val voiceChoice: @Composable (Modifier) -> Unit = { m ->
                    TitleChoice(
                        "Озвучка",
                        selected?.takeUnless { it.type == DubType.SUB }?.displayLabel() ?: "Оригинал",
                        voices.map { it.displayLabel() },
                        enabled = voices.isNotEmpty(),
                        modifier = m,
                    ) { onSelectDub(voices[it]) }
                }
                val subtitleChoice: @Composable (Modifier) -> Unit = { m ->
                    val off = listOfNotNull("Выключены".takeIf { voices.isNotEmpty() })
                    TitleChoice(
                        "Субтитры",
                        selected?.takeIf { it.type == DubType.SUB }?.displayLabel()
                            ?: if (subtitles.isEmpty()) "Недоступны" else "Выключены",
                        off + subtitles.map { it.displayLabel() },
                        enabled = subtitles.isNotEmpty(),
                        modifier = m,
                    ) { index ->
                        val dub = if (index < off.size) {
                            voices.firstOrNull { it.id == previousVoice } ?: voices.first()
                        } else {
                            if (selected?.type == DubType.VOICE) onRememberPreviousVoice(selected.id)
                            subtitles[index - off.size]
                        }
                        onSelectDub(dub)
                    }
                }
                if (wide) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        voiceChoice(Modifier.weight(1f))
                        subtitleChoice(Modifier.weight(1f))
                    }
                } else {
                    voiceChoice(Modifier.fillMaxWidth())
                    subtitleChoice(Modifier.fillMaxWidth())
                }
            }
        }
    }
}

@Composable
internal fun TitleSynopsis(description: String, modifier: Modifier) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    var truncated by remember(description) { mutableStateOf(false) }
    val text = remember(description) {
        description.replace(Regex("\\[\\[([^]]+)]]"), "$1")
            .replace(Regex("\\[[^]]*]"), "")
            .replace(Regex("\\r\\n|\\r"), "\n")
            .replace(Regex("\\n{2,}"), "\n")
            .trim()
    }
    Column(modifier) {
        Text(
            text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = if (expanded) Int.MAX_VALUE else 3,
            overflow = TextOverflow.Ellipsis,
            onTextLayout = { if (!expanded) truncated = it.hasVisualOverflow },
        )
        if (truncated || expanded) {
            TextButton(
                onClick = { expanded = !expanded },
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(6.dp), scaleFocused = 1f),
                contentPadding = PaddingValues(horizontal = 6.dp),
            ) {
                Text(if (expanded) "Свернуть" else "Развернуть")
            }
        }
    }
}

@Composable
internal fun TitleFact(label: String, value: String) {
    Column {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
internal fun TitleChoice(
    label: String?,
    value: String,
    options: List<String>,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    onSelect: (Int) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Box(modifier) {
        Surface(
            Modifier
                .fillMaxWidth()
                .tvFocusHighlight(shape)
                .clip(shape)
                .clickable(enabled = enabled) { expanded = true },
            shape = shape,
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Row(
                Modifier.heightIn(min = 44.dp).padding(horizontal = 9.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (label != null) Text(label, style = MaterialTheme.typography.labelMedium)
                Text(
                    value,
                    Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = if (label == null) null else TextAlign.End,
                )
                Icon(Icons.Filled.KeyboardArrowDown, null, Modifier.size(17.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEachIndexed { index, text ->
                DropdownMenuItem(
                    text = { Text(text) },
                    onClick = { expanded = false; onSelect(index) },
                    modifier = Modifier.tvFocusHighlight(shape),
                )
            }
        }
    }
}

@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package com.anipulse.app.ui.title

import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.topSafePadding
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll

import com.anipulse.app.data.video.DubType

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsNone
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterOf
import com.anipulse.app.data.shikimori.posterPreviewOf

/** Состояние фильтра списка серий. */
private enum class EpisodeFilter(val label: String) {
    ALL("Все"),
    UNWATCHED("Не просм."),
    STARTED("Начатые"),
    WATCHED("Просм."),
}

/**
 * Разбирает запрос пользователя в набор номеров серий.
 * Поддерживает: «12» (одна серия), «12-15» или «12..15» (диапазон),
 * «12, 15, 20» (список), пустую строку (все серии).
 * Невалидные токены игнорируются.
 */
private fun parseEpisodeQuery(
    raw: String,
    maxEp: Int,
): List<Int> {
    val text = raw.trim()
    if (text.isEmpty()) return (1..maxEp).toList()
    val out = sortedSetOf<Int>()
    text.split(',', ' ', '\n', '\t').forEach { token ->
        val t = token.trim()
        if (t.isEmpty()) return@forEach
        val dotRange = t.indexOf("..")
        val dash = t.indexOfAny(charArrayOf('-', '—'))
        if (dotRange > 0) {
            val a = t.substring(0, dotRange).trim().toIntOrNull()
            val b = t.substring(dotRange + 2).trim().toIntOrNull()
            if (a != null && b != null) {
                val (lo, hi) = if (a <= b) a to b else b to a
                for (n in lo..hi) if (n in 1..maxEp) out += n
            }
        } else if (dash > 0) {
            val a = t.substring(0, dash).trim().toIntOrNull()
            val b = t.substring(dash + 1).trim().toIntOrNull()
            if (a != null && b != null) {
                val (lo, hi) = if (a <= b) a to b else b to a
                for (n in lo..hi) if (n in 1..maxEp) out += n
            }
        } else if (dash == 0) {
            // «-5» → от 1 до 5
            val b = t.substring(1).trim().toIntOrNull()
            if (b != null) for (n in 1..b) if (n in 1..maxEp) out += n
        } else {
            val n = t.toIntOrNull()
            if (n != null && n in 1..maxEp) out += n
        }
    }
    return out.toList()
}

@Composable
fun TitleScreen(
    onBack: () -> Unit,
    onPlay: () -> Unit,
    onOpenTitle: (Long) -> Unit = {},
    onGenreClick: (Long) -> Unit = {},
    resumeEpisode: Int = 0,
    viewModel: TitleViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val isTv = rememberIsTv()
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                viewModel.refreshAuthState()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    var resumePending by androidx.compose.runtime.saveable.rememberSaveable(resumeEpisode) { mutableStateOf(resumeEpisode > 0) }
    val readyToResume = !state.isLoading && !state.loadingDubs && state.dubs.isNotEmpty()
    LaunchedEffect(resumePending, readyToResume) {
        if (resumePending && readyToResume) {
            resumePending = false
            viewModel.prepareSession(resumeEpisode.coerceIn(1, viewModel.episodeCount().coerceAtLeast(1)))
            onPlay()
        }
    }
    // Итог загрузки серии: шторка серии к этому моменту уже закрыта, поэтому тост.
    val toastContext = androidx.compose.ui.platform.LocalContext.current
    LaunchedEffect(state.downloadMessage) {
        state.downloadMessage?.let {
            android.widget.Toast.makeText(toastContext, it, android.widget.Toast.LENGTH_LONG).show()
            viewModel.clearDownloadMessage()
        }
    }
    var commentInput by remember { mutableStateOf("") }
    var commentSpoiler by remember { mutableStateOf(false) }
    var commentProfileNick by remember { mutableStateOf<String?>(null) }
    // Поиск/фильтр серий. Запрос («12», «12-15», «12..24», «12, 20») и фильтр по статусу суммируются.
    var episodeQuery by remember { mutableStateOf("") }
    var episodeFilter by remember { mutableStateOf(EpisodeFilter.ALL) }
    var allEpisodes by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    var previousVoice by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf<String?>(null) }
    var showEpisodeDownloads by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    val totalEpisodes = viewModel.episodeCount()
    val resumeTarget = remember(state.progress, totalEpisodes) { viewModel.resumeTarget() }
    if (showEpisodeDownloads && totalEpisodes > 0 && state.selectedDub != null) {
        val nextEpisodes = viewModel.nextDownloadEpisodes()
        val seasonEpisodes = viewModel.seasonDownloadEpisodes()
        EpisodeDownloadsDialog(
            episodeCount = totalEpisodes,
            initialEpisode = resumeTarget.first.coerceIn(1, totalEpisodes),
            dubName = state.selectedDub?.title.orEmpty(),
            state = state,
            nextCount = nextEpisodes.size,
            seasonCount = seasonEpisodes.size,
            isPlusActive = state.isPlusActive,
            downloadQuality = state.downloadQuality,
            onSelectQuality = viewModel::setDownloadQuality,
            onDownloadNext = { viewModel.nextDownloadEpisodes().forEach(viewModel::startDownload) },
            onDownloadSeason = { viewModel.seasonDownloadEpisodes().forEach(viewModel::startDownload) },
            onDownload = viewModel::startDownload,
            onCancel = viewModel::cancelDownload,
            onDelete = viewModel::deleteDownload,
            onDismiss = { showEpisodeDownloads = false },
        )
    }
    commentProfileNick?.let { nick ->
        com.anipulse.app.ui.common.UserCardSheet(
            nick = nick,
            gateway = viewModel.socialGateway,
            token = viewModel.currentToken(),
            onDismiss = { commentProfileNick = null },
        )
    }

    // Меню действий по серии (запуск, скачивание офлайн, удаление)
    var selectedEpisodeSheet by remember { mutableStateOf<Int?>(null) }
    selectedEpisodeSheet?.let { ep ->
        val d = state.details
        val displayTitle = d?.russian?.ifBlank { null } ?: d?.name ?: ""
        val prog = state.progress[ep]
        val sec = (prog?.positionMs ?: 0) / 1000
        val isDownloaded = ep in state.downloadedEpisodes
        
        EpisodeBottomSheet(
            ep = ep,
            titleName = displayTitle,
            dubName = state.selectedDub?.title,
            progSec = sec,
            isDownloaded = isDownloaded,
            downloadStatus = state.downloadStatus(ep),
            downloadPercent = state.activeDownloads[ep],
            onDismiss = { selectedEpisodeSheet = null },
            onPlayResume = {
                selectedEpisodeSheet = null
                viewModel.prepareSession(ep, startOver = false)
                onPlay()
            },
            onPlayStartOver = {
                selectedEpisodeSheet = null
                viewModel.prepareSession(ep, startOver = true)
                onPlay()
            },
            onDownload = {
                selectedEpisodeSheet = null
                viewModel.startDownload(ep)
            },
            onDeleteDownload = {
                selectedEpisodeSheet = null
                viewModel.deleteDownload(ep)
            },
            onCancelDownload = {
                selectedEpisodeSheet = null
                viewModel.cancelDownload(ep)
            },
        )
    }

    val animeId = viewModel.animeId
    
    when {
        state.error != null -> Box(
            Modifier
                .fillMaxSize()
                .topSafePadding()
                .navigationBarsPadding()
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
        ) {
            IconButton(
                onClick = onBack,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(16.dp)
                    .tvFocusHighlight(CircleShape),
            ) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад")
            }
            Column(
                Modifier.align(Alignment.Center).padding(horizontal = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(state.error ?: "", color = MaterialTheme.colorScheme.error)
                TextButton(
                    onClick = viewModel::load,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Повторить") }
            }
        }
        else -> {
            val d = state.details
            val displayTitle = d?.russian?.ifBlank { null } ?: d?.name
            val adaptive = com.anipulse.app.ui.common.rememberAdaptiveLayout()
            val wide = adaptive.widthClass != com.anipulse.app.ui.common.WidthClass.COMPACT
            val contentWidth = Modifier.widthIn(max = 1120.dp).fillMaxWidth()
            val statusOptions = listOf("watching" to "Смотрю", "planned" to "В планах", "completed" to "Просмотрено")
            var posterUrl by remember(animeId, d?.image) { mutableStateOf(posterOf(animeId, d?.image)) }
            val posterRequest = remember(toastContext, posterUrl, animeId) {
                coil.request.ImageRequest.Builder(toastContext)
                    .data(posterUrl)
                    .memoryCacheKey("poster_$animeId")
                    .placeholderMemoryCacheKey("poster_prev_$animeId")
                    .build()
            }

            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .topSafePadding()
                    .navigationBarsPadding()
                    .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                    .imePadding(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                item {
                    Column(contentWidth.padding(horizontal = 16.dp, vertical = 7.dp)) {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        IconButton(
                            onClick = onBack,
                            modifier = Modifier.tvFocusHighlight(CircleShape),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад")
                        }
                        Spacer(Modifier.weight(1f))
                        if (d != null) {
                            if (d.status == "ongoing") {
                                IconButton(onClick = viewModel::toggleEpisodeNotification, modifier = Modifier.tvFocusHighlight(CircleShape)) {
                                    Icon(if (state.episodeNotifyEnabled) Icons.Filled.Notifications else Icons.Filled.NotificationsNone,
                                        contentDescription = "Уведомлять о новых сериях",
                                        tint = if (state.episodeNotifyEnabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                                }
                            }
                            IconButton(onClick = viewModel::toggleFavorite, modifier = Modifier.tvFocusHighlight(CircleShape)) {
                                Icon(if (state.isFavorite) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
                                    contentDescription = if (state.isFavorite) "Удалить из избранного" else "Добавить в избранное",
                                    tint = if (state.isFavorite) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                            }
                        }
                        }
                        if (d != null) {
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                                com.anipulse.app.ui.common.formatShikimoriScore(d.score)?.let { formattedScore ->
                                    Text("★ $formattedScore Shikimori", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, color = com.anipulse.app.ui.theme.AniPulseTokens.RatingGold)
                                }
                                state.ratingAvg?.let {
                                    Text(
                                        "♥ $it AniPulse · ${state.ratingCount} ${com.anipulse.app.ui.common.pluralRu(state.ratingCount, "оценка", "оценки", "оценок")}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                }
                            }
                            Spacer(Modifier.height(6.dp))
                        }
                        Text(displayTitle.orEmpty(), style = if (wide) MaterialTheme.typography.headlineLarge else MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.SemiBold)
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
                                                    val fallback = com.anipulse.app.data.Api.GATEWAY + "poster/$animeId"
                                                    if (posterUrl != fallback) posterUrl = fallback
                                                },
                                            )
                                            com.anipulse.app.ui.common.AgeRatingBadge(Modifier.align(Alignment.TopEnd).padding(6.dp), rating = d.rating)
                                        }
                                    }
                                    if (state.dubs.isNotEmpty()) {
                                        val (episode, position) = resumeTarget
                                        val seconds = position / 1000
                                        val seek = if (seconds > 0) " с %d:%02d".format(seconds / 60, seconds % 60) else ""
                                        val shape = RoundedCornerShape(10.dp)
                                        Surface(Modifier.fillMaxWidth().tvFocusHighlight(shape).clip(shape).clickable {
                                            viewModel.prepareSession(episode, startOver = false)
                                            onPlay()
                                        }, color = Color(0xFFF1EAF2), contentColor = Color(0xFF271A28), shape = shape) {
                                            Row(Modifier.heightIn(min = 50.dp).padding(horizontal = 8.dp, vertical = 6.dp),
                                                horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                                Box(Modifier.size(24.dp).background(Color(0xFFF0CDDD), CircleShape), contentAlignment = Alignment.Center) {
                                                    Icon(Icons.Filled.PlayArrow, null, Modifier.size(16.dp), tint = Color(0xFF75264C))
                                                }
                                                Column {
                                                    Text(if (seconds > 0 || episode > 1) "Продолжить" else "Смотреть", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
                                                    Text("Серия $episode$seek", style = MaterialTheme.typography.labelSmall)
                                                }
                                            }
                                        }
                                    }
                                    TitleChoice(null, statusOptions.find { it.first == state.status }?.second ?: "В моё",
                                        statusOptions.map { it.second } + listOfNotNull("Убрать из «Моё»".takeIf { state.status != "none" })) { index ->
                                        val next = statusOptions.getOrNull(index)?.first ?: state.status
                                        if (next != state.status || index == statusOptions.size) viewModel.setStatus(next)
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
                                    if (d.episodes > 0) TitleFact("Эпизоды", listOfNotNull(d.episodes.toString(), d.duration.takeIf { it > 0 }?.let { "по $it мин" }).joinToString(" · "))
                                    d.airedOn?.take(4)?.let { TitleFact("Выход", it) }
                                    val studios = d.studios.map { it.name }.filter { it.isNotBlank() }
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

                if (state.isLoading || d == null) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    }
                }

                if (!state.isLoading && d != null) {
                    item {
                        LazyRow(
                            modifier = contentWidth,
                            contentPadding = PaddingValues(horizontal = 16.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            items(d.genres.distinctBy { it.id }, key = { it.id }) { g ->
                                Surface(
                                    modifier = Modifier
                                        .tvFocusHighlight(RoundedCornerShape(10.dp))
                                        .clip(RoundedCornerShape(10.dp))
                                        .clickable { onGenreClick(g.id) },
                                    shape = RoundedCornerShape(10.dp),
                                    color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                                    border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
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

                    if (!wide && !d.description.isNullOrBlank()) {
                        item { TitleSynopsis(d.description, contentWidth.padding(horizontal = 16.dp, vertical = 7.dp)) }
                    }

                // Моя оценка (1–10) + рейтинг AniPulse
                item {
                  Column(contentWidth) {
                    Text("Моя оценка", Modifier.padding(horizontal = 16.dp, vertical = 6.dp), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    if (state.isLoggedIn) {
                        Column(Modifier.padding(horizontal = 16.dp)) {
                            val scores = (1..10).map(Int::toString)
                            TitleChoice(null, state.myRating?.let { "$it из 10" } ?: "Поставить оценку",
                                scores + listOfNotNull("Снять оценку".takeIf { state.myRating != null }),
                                enabled = !state.ratingSending,
                            ) { index ->
                                if (index < scores.size) {
                                    viewModel.rate(index + 1)
                                } else {
                                    viewModel.clearRating()
                                }
                            }
                        }
                        // Сообщение об ошибке оценки (если есть). Покажем сразу под кнопками.
                        state.ratingError?.let { err ->
                            Text(
                                err,
                                Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 4.dp)
                                    .clickable { viewModel.clearRatingError() },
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

                // Озвучки и субтитры
                item {
                    val voices = state.dubs.filter { it.type != DubType.SUB }
                    val subtitles = state.dubs.filter { it.type == DubType.SUB }
                    val fullHdDub = voices.firstOrNull { it.has1080 }
                    val selected = state.selectedDub
                    Column(contentWidth.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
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
                                        .clickable { viewModel.selectDub(fullHdDub) },
                                    shape = RoundedCornerShape(20.dp),
                                    color = if (isActive1080) {
                                        MaterialTheme.colorScheme.primary.copy(alpha = 0.16f)
                                    } else {
                                        com.anipulse.app.ui.theme.AniPulseTokens.CardSurface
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
                            state.loadingDubs -> Text("Ищем озвучки…")
                            state.dubs.isEmpty() -> Text("Видео не найдено")
                            else -> {
                                val voiceChoice: @Composable (Modifier) -> Unit = { modifier ->
                                    TitleChoice("Озвучка", selected?.takeUnless { it.type == DubType.SUB }?.displayLabel() ?: "Оригинал",
                                        voices.map { it.displayLabel() }, enabled = voices.isNotEmpty(), modifier = modifier) {
                                        viewModel.selectDub(voices[it])
                                    }
                                }
                                val subtitleChoice: @Composable (Modifier) -> Unit = { modifier ->
                                    val off = listOfNotNull("Выключены".takeIf { voices.isNotEmpty() })
                                    TitleChoice("Субтитры",
                                        selected?.takeIf { it.type == DubType.SUB }?.displayLabel()
                                            ?: if (subtitles.isEmpty()) "Недоступны" else "Выключены",
                                        off + subtitles.map { it.displayLabel() }, enabled = subtitles.isNotEmpty(), modifier = modifier,
                                    ) { index ->
                                        val dub = if (index < off.size) {
                                            voices.firstOrNull { it.id == previousVoice } ?: voices.first()
                                        } else {
                                            if (selected?.type == DubType.VOICE) previousVoice = selected.id
                                            subtitles[index - off.size]
                                        }
                                        viewModel.selectDub(dub)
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

                }

                if (state.dubs.isNotEmpty()) {
                    item {
                      Column(contentWidth) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "Серии",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                            )
                            if (totalEpisodes > 0 && state.selectedDub != null) {
                                TextButton(
                                    onClick = { showEpisodeDownloads = true },
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(24.dp), scaleFocused = 1f),
                                ) {
                                    Icon(
                                        Icons.Filled.Download,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text("Скачать серии")
                                }
                            }
                        }
                        // На Android TV не показываем текстовое поле над сеткой серий, чтобы
                        // экранная клавиатура не перехватывала D-pad при спуске к сериям.
                        if (!isTv) {
                            OutlinedTextField(
                                value = episodeQuery,
                                onValueChange = { episodeQuery = it },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 4.dp),
                                placeholder = { Text("Поиск серии: 12, 12-15, 1..24") },
                                singleLine = true,
                                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                                trailingIcon = {
                                    if (episodeQuery.isNotEmpty()) {
                                        IconButton(onClick = { episodeQuery = "" }) {
                                            Icon(Icons.Filled.Close, contentDescription = "Очистить")
                                        }
                                    }
                                },
                                textStyle = MaterialTheme.typography.bodyMedium,
                                shape = RoundedCornerShape(24.dp),
                                colors = androidx.compose.material3.OutlinedTextFieldDefaults.colors(
                                    focusedBorderColor = MaterialTheme.colorScheme.primary,
                                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                                ),
                            )
                        }
                        LazyRow(
                            Modifier
                                .fillMaxWidth()
                                .padding(vertical = 4.dp),
                            contentPadding = PaddingValues(horizontal = 16.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            items(EpisodeFilter.entries, key = { it.name }) { f ->
                                com.anipulse.app.ui.common.PillChip(
                                    selected = episodeFilter == f,
                                    onClick = { episodeFilter = if (episodeFilter == f) EpisodeFilter.ALL else f },
                                    label = f.label,
                                )
                            }
                        }
                      }
                    }
                    // Сначала фильтруем по статусу, потом по поисковому запросу.
                    val total = totalEpisodes
                    val byStatus: List<Int> = when (episodeFilter) {
                        EpisodeFilter.ALL -> (1..total).toList()
                        EpisodeFilter.WATCHED -> state.progress.filterValues { it.watched }.keys.sorted()
                        EpisodeFilter.UNWATCHED -> (1..total).filter { state.progress[it]?.watched != true }
                        EpisodeFilter.STARTED -> state.progress
                            .filterValues { !it.watched && it.positionMs > 1000 }
                            .keys.sorted()
                    }
                    val matchingEpisodes: List<Int> = if (episodeQuery.isBlank()) byStatus else {
                        val wanted = parseEpisodeQuery(episodeQuery, total).toSet()
                        byStatus.filter { it in wanted }
                    }
                    val previewCount = adaptive.episodeColumns
                    val canCollapse = episodeQuery.isBlank() && episodeFilter == EpisodeFilter.ALL && total > previewCount
                    val previewStart = (resumeTarget.first - 1).coerceIn(0, (total - previewCount).coerceAtLeast(0))
                    val visible = if (canCollapse && !allEpisodes) matchingEpisodes.drop(previewStart).take(previewCount) else matchingEpisodes
                    if (visible.isEmpty()) {
                        if (!canCollapse || allEpisodes) item {
                            Text(
                                "Серий не найдено",
                                contentWidth.padding(16.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    } else {
                        val episodeCols = adaptive.episodeColumns
                        item {
                            Text(
                                "Показано ${visible.size} из $total",
                                contentWidth.padding(horizontal = 16.dp, vertical = 2.dp),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        items(visible.chunked(episodeCols), key = { row -> row.first() }) { rowEps ->
                            Row(
                                contentWidth.padding(horizontal = 16.dp, vertical = 4.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                rowEps.forEach { ep ->
                                    val prog = state.progress[ep]
                                    val watched = prog?.watched == true
                                    val started = prog?.takeIf { !it.watched && it.positionMs > 1000 } != null
                                    val isDownloaded = ep in state.downloadedEpisodes
                                    val downloadPercent = state.activeDownloads[ep]
                                    Box(
                                        Modifier
                                            .weight(1f)
                                            .height(if (isTv) 46.dp else 42.dp)
                                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.04f)
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(
                                                when {
                                                    started || ep == resumeTarget.first -> MaterialTheme.colorScheme.primaryContainer
                                                    watched -> Color(0x2266BB6A)
                                                    isDownloaded -> Color(0x220288D1)
                                                    else -> com.anipulse.app.ui.theme.AniPulseTokens.CardSurface
                                                }
                                            )
                                            .combinedClickable(
                                                onClick = {
                                                    if (started) selectedEpisodeSheet = ep
                                                    else { viewModel.prepareSession(ep, startOver = true); onPlay() }
                                                },
                                                onLongClick = { selectedEpisodeSheet = ep },
                                            ),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        if (downloadPercent != null && !isDownloaded) {
                                            CircularProgressIndicator(
                                                progress = { downloadPercent / 100f },
                                                modifier = Modifier.size(36.dp),
                                                color = Color(0xFFFF4D8D),
                                                strokeWidth = 2.dp,
                                            )
                                        }
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text(
                                                "$ep",
                                                style = MaterialTheme.typography.bodyLarge,
                                                fontWeight = FontWeight.Medium,
                                                color = when {
                                                    started -> Color(0xFFFF4D8D)
                                                    watched -> Color(0xFF66BB6A)
                                                    isDownloaded -> Color(0xFF0288D1)
                                                    else -> MaterialTheme.colorScheme.onSurface
                                                },
                                            )
                                            if (watched) {
                                                Spacer(Modifier.width(2.dp))
                                                Icon(
                                                    Icons.Filled.CheckCircle,
                                                    contentDescription = null,
                                                    modifier = Modifier.size(12.dp),
                                                    tint = Color(0xFF66BB6A),
                                                )
                                            } else if (isDownloaded || state.isDownloadActive(ep)) {
                                                Spacer(Modifier.width(2.dp))
                                                Icon(
                                                    Icons.Filled.Download,
                                                    contentDescription = null,
                                                    modifier = Modifier.size(12.dp),
                                                    tint = Color(0xFF0288D1),
                                                )
                                            }
                                        }
                                    }
                                }
                                // добивка пустыми ячейками до текущей сетки колонок
                                repeat(episodeCols - rowEps.size) { Spacer(Modifier.weight(1f)) }
                            }
                        }
                        if (canCollapse) item(key = "episode-list-toggle") {
                            TextButton(
                                onClick = { allEpisodes = !allEpisodes },
                                modifier = contentWidth.padding(horizontal = 16.dp)
                                    .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                            ) {
                                Text(if (allEpisodes) "Свернуть список" else "Все серии · $total")
                            }
                        }
                    }
                } // End of if (state.dubs.isNotEmpty())

                // «Порядок просмотра» — если у тайтла есть связанные (sequel/prequel/side_story/…).
                if (!state.isLoading && d != null && state.related.isNotEmpty()) {
                    item {
                        Text(
                            "Порядок просмотра",
                            contentWidth.padding(horizontal = 16.dp, vertical = 8.dp),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    item {
                        val currentId = viewModel.animeId
                        val uniqueRelated = remember(state.related) {
                            state.related.filter { it.anime != null }.distinctBy { it.anime!!.id }
                        }
                        LazyRow(
                            modifier = contentWidth,
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            itemsIndexed(uniqueRelated, key = { _, n -> n.anime!!.id }) { idx, node ->
                                val a = node.anime ?: return@itemsIndexed
                                val isCurrent = a.id == currentId
                                Surface(
                                    modifier = Modifier
                                        .width(120.dp)
                                        .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                                        .clip(RoundedCornerShape(14.dp))
                                        .clickable(enabled = !isCurrent) { onOpenTitle(a.id) },
                                    shape = RoundedCornerShape(14.dp),
                                    color = if (isCurrent) MaterialTheme.colorScheme.primary.copy(alpha = 0.16f) else com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                                    border = BorderStroke(
                                        1.dp,
                                        if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                    ),
                                ) {
                                Column(Modifier.padding(8.dp)) {
                                    val ctx = androidx.compose.ui.platform.LocalContext.current
                                    Box(
                                        Modifier
                                            .fillMaxWidth()
                                            .height(160.dp)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(Color(0xFF15151F)),
                                    ) {
                                        var relPosterUrl by remember(a.id, wide) { mutableStateOf(posterFor(a.id, a.image, wide)) }
                                        val relReq = remember(ctx, relPosterUrl) {
                                            coil.request.ImageRequest.Builder(ctx)
                                                .data(relPosterUrl)
                                                .crossfade(true)
                                                .build()
                                        }
                                        AsyncImage(
                                            model = relReq,
                                            contentDescription = null,
                                            modifier = Modifier.fillMaxSize(),
                                            contentScale = ContentScale.Crop,
                                            onError = {
                                                val fallback = com.anipulse.app.data.Api.GATEWAY + "poster/${a.id}"
                                                if (relPosterUrl != fallback) relPosterUrl = fallback
                                            },
                                        )
                                        // Порядковый номер (по году выхода)
                                        Box(
                                            Modifier
                                                .align(Alignment.TopStart)
                                                .padding(4.dp)
                                                .background(Color(0xCC000000), RoundedCornerShape(8.dp))
                                                .padding(horizontal = 6.dp, vertical = 2.dp),
                                        ) {
                                            Text(
                                                "#${idx + 1}",
                                                color = Color.White,
                                                style = MaterialTheme.typography.labelSmall,
                                            )
                                        }
                                        // Метка «Этот тайтл» внутри постера, чтобы высота всех карточек
                                        // в LazyRow оставалась строго одинаковой без скачков экрана при D-pad листании.
                                        if (isCurrent) {
                                            Box(
                                                Modifier
                                                    .align(Alignment.BottomStart)
                                                    .padding(4.dp)
                                                    .background(MaterialTheme.colorScheme.primary, RoundedCornerShape(6.dp))
                                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                                            ) {
                                                Text(
                                                    "Этот тайтл",
                                                    color = MaterialTheme.colorScheme.onPrimary,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                    }
                                    Spacer(Modifier.height(6.dp))
                                    Text(
                                        a.russian?.ifBlank { null } ?: a.name,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        style = MaterialTheme.typography.labelMedium,
                                        minLines = 2,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        listOfNotNull(
                                            a.airedOn?.take(4),
                                            node.relationLabel().takeIf { it.isNotEmpty() && !isCurrent },
                                        ).joinToString(" · "),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        style = MaterialTheme.typography.labelSmall,
                                        minLines = 1,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                }
                            }
                        }
                    }
                } // End of if (!state.isLoading && d != null && state.related.isNotEmpty())

                // Комментарии — отображаются для всех тайтлов, включая одиночные без связанных сезонов
                if (!state.isLoading && d != null) {
                item {
                    Text(
                        "Комментарии · ${state.comments.size}",
                        contentWidth.padding(horizontal = 16.dp, vertical = 10.dp),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(state.comments.distinctBy { it.id }, key = { "cm-${it.id}" }) { cm ->
                    // Спойлеры скрыты до тапа
                    var revealed by remember(cm.id) { mutableStateOf(false) }
                    Row(contentWidth.padding(horizontal = 16.dp, vertical = 6.dp)) {
                        Box(
                            Modifier
                                .clip(CircleShape)
                                .tvFocusHighlight(CircleShape)
                                .clickable { commentProfileNick = cm.nick },
                        ) {
                            com.anipulse.app.ui.common.Avatar(
                                cm.avatar,
                                30.dp,
                                nick = cm.nick,
                                rev = cm.avatarRev,
                                accountId = cm.userId,
                                supporterFrame = cm.supporter?.frame,
                            )
                        }
                        Column(
                            Modifier
                                .padding(start = 10.dp)
                                .clip(RoundedCornerShape(4.dp, 14.dp, 14.dp, 14.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant)
                                .padding(horizontal = 12.dp, vertical = 8.dp)
                                .widthIn(max = if (adaptive.widthClass == com.anipulse.app.ui.common.WidthClass.COMPACT) 290.dp else 540.dp),
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    cm.nick,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.clickable {
                                        val tag = "@${cm.nick} "
                                        if (!commentInput.contains(tag)) commentInput = (tag + commentInput).take(1000)
                                    },
                                )
                                com.anipulse.app.ui.common.SupporterBadge(cm.supporter, compact = true)
                                if (cm.levelTitle.isNotBlank()) {
                                    Text(
                                        text = cm.levelTitle,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(MaterialTheme.colorScheme.surface)
                                            .padding(horizontal = 5.dp, vertical = 1.dp),
                                    )
                                }
                                if (cm.at > 0L) {
                                    val timeLabel = remember(cm.at) {
                                        val ms = if (cm.at < 10_000_000_000L) cm.at * 1000L else cm.at
                                        java.text.SimpleDateFormat("dd.MM HH:mm", java.util.Locale.forLanguageTag("ru"))
                                            .format(java.util.Date(ms))
                                    }
                                    Text(
                                        timeLabel,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                                    )
                                }
                            }
                            if (cm.spoiler && !revealed) {
                                Row(
                                    modifier = Modifier
                                        .tvFocusHighlight(RoundedCornerShape(8.dp))
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(MaterialTheme.colorScheme.surface)
                                        .clickable { revealed = true }
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Icon(
                                        Icons.Rounded.WarningAmber,
                                        contentDescription = null,
                                        tint = Color(0xFFF5C542),
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Text(
                                        "Спойлер — нажми, чтобы открыть",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            } else {
                                Text(cm.text, style = MaterialTheme.typography.bodyMedium)
                            }
                            Row(Modifier.align(Alignment.End).padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                val isMine = cm.nick.equals(state.myNick, ignoreCase = true)
                                val canDelete = state.isLoggedIn && (state.isAdmin || isMine)
                                if (state.isLoggedIn) {
                                    Text(
                                        "Ответить",
                                        color = MaterialTheme.colorScheme.primary,
                                        style = MaterialTheme.typography.labelSmall,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(4.dp))
                                            .tvFocusHighlight(RoundedCornerShape(4.dp))
                                            .clickable {
                                                val tag = "@${cm.nick} "
                                                if (!commentInput.contains(tag)) commentInput = (tag + commentInput).take(1000)
                                            },
                                    )
                                }
                                if (!isMine) {
                                    Text(
                                        "Профиль",
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        style = MaterialTheme.typography.labelSmall,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(4.dp))
                                            .tvFocusHighlight(RoundedCornerShape(4.dp))
                                            .clickable { commentProfileNick = cm.nick },
                                    )
                                    if (state.isLoggedIn) {
                                        Text(
                                            "Жалоба",
                                            color = MaterialTheme.colorScheme.error,
                                            style = MaterialTheme.typography.labelSmall,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(4.dp))
                                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                .clickable {
                                                    viewModel.reportComment(cm) { ok ->
                                                        android.widget.Toast.makeText(
                                                            toastContext,
                                                            if (ok) "Жалоба отправлена" else "Не удалось отправить жалобу",
                                                            android.widget.Toast.LENGTH_SHORT,
                                                        ).show()
                                                    }
                                                },
                                        )
                                        Text(
                                            "Блок",
                                            color = MaterialTheme.colorScheme.error,
                                            style = MaterialTheme.typography.labelSmall,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(4.dp))
                                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                .clickable {
                                                    viewModel.blockCommentAuthor(cm.nick) { ok ->
                                                        android.widget.Toast.makeText(
                                                            toastContext,
                                                            if (ok) "Пользователь заблокирован" else "Не удалось заблокировать",
                                                            android.widget.Toast.LENGTH_SHORT,
                                                        ).show()
                                                    }
                                                },
                                        )
                                    }
                                }
                                if (canDelete) {
                                    Text(
                                        "Удалить",
                                        color = MaterialTheme.colorScheme.error,
                                        style = MaterialTheme.typography.labelSmall,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(4.dp))
                                            .tvFocusHighlight(RoundedCornerShape(4.dp))
                                            .clickable { viewModel.deleteComment(cm.id) },
                                    )
                                }
                            }
                        }
                    }
                }
                item {
                    if (state.isLoggedIn) {
                        Column(contentWidth.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                androidx.compose.material3.OutlinedTextField(
                                    value = commentInput,
                                    onValueChange = { commentInput = it.take(1000) },
                                    modifier = Modifier.weight(1f),
                                    placeholder = { Text("Написать комментарий…") },
                                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                                    colors = androidx.compose.material3.OutlinedTextFieldDefaults.colors(
                                        focusedTextColor = MaterialTheme.colorScheme.onSurface,
                                        unfocusedTextColor = MaterialTheme.colorScheme.onSurface,
                                        cursorColor = Color(0xFFFF4D8D),
                                        focusedContainerColor = MaterialTheme.colorScheme.surface,
                                        unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                                        focusedBorderColor = Color(0xFFFF4D8D),
                                        unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                                    ),
                                    shape = RoundedCornerShape(20.dp),
                                    maxLines = 3,
                                )
                                IconButton(
                                    onClick = {
                                        viewModel.postComment(commentInput, spoiler = commentSpoiler) {
                                            commentInput = ""
                                            commentSpoiler = false
                                        }
                                    },
                                    enabled = !state.commentSending && commentInput.isNotBlank(),
                                    modifier = Modifier
                                        .padding(start = 8.dp)
                                        .tvFocusHighlight(CircleShape)
                                        .clip(CircleShape)
                                        .background(MaterialTheme.colorScheme.primary),
                                ) {
                                    Icon(
                                        Icons.AutoMirrored.Filled.Send,
                                        contentDescription = "Отправить",
                                        tint = MaterialTheme.colorScheme.onPrimary,
                                    )
                                }
                            }
                            FilterChip(
                                selected = commentSpoiler,
                                onClick = { commentSpoiler = !commentSpoiler },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                leadingIcon = {
                                    Icon(
                                        Icons.Rounded.WarningAmber,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                },
                                label = { Text("Спойлер") },
                            )
                        }
                    } else {
                        Text(
                            "Войдите, чтобы комментировать",
                            contentWidth.padding(horizontal = 16.dp, vertical = 4.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                item { Spacer(Modifier.height(24.dp)) }
                } // End of if (!state.isLoading && d != null)
            }
        }
    }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
private fun EpisodeBottomSheet(
    ep: Int,
    titleName: String,
    dubName: String?,
    progSec: Long,
    isDownloaded: Boolean,
    downloadStatus: String?,
    downloadPercent: Int?,
    onDismiss: () -> Unit,
    onPlayResume: () -> Unit,
    onPlayStartOver: () -> Unit,
    onDownload: () -> Unit,
    onDeleteDownload: () -> Unit,
    onCancelDownload: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Header
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "Серия $ep",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    if (titleName.isNotBlank() || !dubName.isNullOrBlank()) {
                        Text(
                            text = buildString {
                                if (titleName.isNotBlank()) append(titleName)
                                if (!dubName.isNullOrBlank()) {
                                    if (isNotEmpty()) append(" • ")
                                    append(dubName)
                                }
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                if (isDownloaded) {
                    Surface(
                        color = Color(0xFF2ECC71).copy(alpha = 0.15f),
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Row(
                            Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(
                                Icons.Filled.CheckCircle,
                                contentDescription = null,
                                modifier = Modifier.size(14.dp),
                                tint = Color(0xFF2ECC71),
                            )
                            Text(
                                "Офлайн",
                                color = Color(0xFF2ECC71),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                }
            }

            // Progress info if started
            if (progSec > 0) {
                Surface(
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "Остановлено на %d:%02d".format(progSec / 60, progSec % 60),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }

            // Action 1: Main Play / Resume button
            Button(
                onClick = onPlayResume,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                ),
            ) {
                Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(8.dp))
                Text(
                    if (progSec > 0) "Продолжить просмотр" else "Смотреть серию",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
            }

            // Action 2: Start over (if started)
            if (progSec > 0) {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(50.dp)
                        .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                        .clip(RoundedCornerShape(14.dp))
                        .clickable { onPlayStartOver() },
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Row(
                        Modifier
                            .fillMaxSize()
                            .padding(horizontal = 16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        Icon(
                            Icons.Filled.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            "Смотреть сначала",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            // Action 3: Download / Delete download
            when {
                isDownloaded -> {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                            .clip(RoundedCornerShape(14.dp))
                            .clickable { onDeleteDownload() },
                        color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.25f),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.35f)),
                    ) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                Icons.Filled.Delete,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.error,
                                modifier = Modifier.size(22.dp),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    "Удалить скачанную серию",
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.error,
                                )
                                Text(
                                    "Освободить память устройства",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
                downloadStatus != null -> {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (downloadPercent == null) {
                                CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.5.dp)
                            } else {
                                CircularProgressIndicator(
                                    progress = { downloadPercent / 100f },
                                    modifier = Modifier.size(22.dp),
                                    strokeWidth = 2.5.dp,
                                )
                            }
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    downloadStatus,
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    "Можно свернуть приложение — загрузка продолжится",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            TextButton(
                                onClick = onCancelDownload,
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                            ) {
                                Text("Отменить")
                            }
                        }
                    }
                }
                else -> {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                            .clip(RoundedCornerShape(14.dp))
                            .clickable { onDownload() },
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                Icons.Filled.Download,
                                contentDescription = null,
                                tint = Color(0xFFFF4D8D),
                                modifier = Modifier.size(22.dp),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    "Скачать для просмотра офлайн",
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    "Серия будет доступна без подключения к сети",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}


@Composable
private fun TitleSynopsis(description: String, modifier: Modifier) {
    var expanded by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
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
private fun TitleFact(label: String, value: String) {
    Column {
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable
private fun TitleChoice(
    label: String?, value: String, options: List<String>, enabled: Boolean = true,
    modifier: Modifier = Modifier, onSelect: (Int) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    Box(modifier) {
        Surface(Modifier.fillMaxWidth().tvFocusHighlight(shape).clip(shape).clickable(enabled = enabled) { expanded = true },
            shape = shape, color = MaterialTheme.colorScheme.surface,
            border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
            Row(Modifier.heightIn(min = 44.dp).padding(horizontal = 9.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (label != null) Text(label, style = MaterialTheme.typography.labelMedium)
                Text(value, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = if (label == null) null else androidx.compose.ui.text.style.TextAlign.End)
                Icon(Icons.Filled.KeyboardArrowDown, null, Modifier.size(17.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEachIndexed { index, text ->
                DropdownMenuItem(text = { Text(text) }, onClick = { expanded = false; onSelect(index) },
                    modifier = Modifier.tvFocusHighlight(shape))
            }
        }
    }
}

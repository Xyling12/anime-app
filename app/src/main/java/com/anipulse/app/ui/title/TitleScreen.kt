@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package com.anipulse.app.ui.title

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anipulse.app.ui.common.UserCardSheet
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.topSafePadding
import com.anipulse.app.ui.common.tvFocusHighlight

@Composable
fun TitleScreen(
    onBack: () -> Unit,
    onBackToHome: (() -> Unit)? = null,
    onPlay: () -> Unit,
    onOpenTitle: (Long) -> Unit = {},
    onGenreClick: (Long) -> Unit = {},
    resumeEpisode: Int = 0,
    resumeRoomCode: String = "",
    playerOnTop: Boolean = false,
    viewModel: TitleViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val isTv = rememberIsTv()
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.refreshAuthState()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    // При прямом запуске заголовка ещё нет. Сохраняем намерение вернуть
    // фокус в самой записи навигации, в том числе при выгрузке процесса.
    var openedFromPlay by rememberSaveable(resumeEpisode, resumeRoomCode) { mutableStateOf(false) }
    var resumePending by rememberSaveable(resumeEpisode, resumeRoomCode) {
        mutableStateOf(resumeEpisode > 0 || resumeRoomCode.isNotBlank())
    }
    var resumeRoomPending by rememberSaveable(resumeEpisode, resumeRoomCode) {
        mutableStateOf(resumeRoomCode.takeIf { it.isNotBlank() })
    }
    val readyToResume = state.storageReady && !state.isLoading && !state.loadingDubs && state.dubs.isNotEmpty()
    LaunchedEffect(resumePending, readyToResume) {
        if (resumePending && readyToResume) {
            val room = resumeRoomPending
            resumePending = false
            resumeRoomPending = null
            viewModel.prepareSession(
                episode = (resumeEpisode.takeIf { it > 0 } ?: 1).coerceIn(1, viewModel.episodeCount().coerceAtLeast(1)),
                watchRoomCode = room,
            )
            openedFromPlay = isTv
            onPlay()
        }
    }
    // При прямом старте на ТВ пропускаем тяжёлую отрисовку промежуточной
    // карточки. При ошибке, пустом списке и возврате показываем её полностью.
    val directStart = remember { resumePending }
    if (state.storageFailed) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            androidx.compose.material3.Button(onClick = onBack) { Text("Не удалось открыть хранилище. Назад") }
        }
        return
    }
    if (!state.storageReady || isTv && deferTitleForPlayback(
            directStart, resumePending, playerOnTop, state.isLoading || state.loadingDubs,
            state.error != null || state.dubsError != null, readyToResume,
        )
    ) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
        }
        return
    }
    val toastContext = LocalContext.current
    LaunchedEffect(state.downloadMessage) {
        state.downloadMessage?.let {
            Toast.makeText(toastContext, it, Toast.LENGTH_LONG).show()
            viewModel.clearDownloadMessage()
        }
    }
    var pendingMentionNonce by remember { mutableIntStateOf(0) }
    var pendingMentionNick by remember { mutableStateOf<String?>(null) }
    var commentProfileNick by rememberSaveable { mutableStateOf<String?>(null) }
    var episodeQuery by rememberSaveable { mutableStateOf("") }
    var episodeFilter by rememberSaveable { mutableStateOf(EpisodeFilter.ALL) }
    var allEpisodes by rememberSaveable { mutableStateOf(false) }
    var previousVoice by rememberSaveable { mutableStateOf<String?>(null) }
    var showEpisodeDownloads by rememberSaveable { mutableStateOf(false) }
    val totalEpisodes = viewModel.episodeCount()
    val resumeTarget = remember(state.progress, totalEpisodes) { viewModel.resumeTarget() }

    if (showEpisodeDownloads && totalEpisodes > 0 && state.selectedDub != null) {
        val nextEpisodes = remember(state.progress, state.downloadedEpisodes, state.activeDownloads, state.preparingDownloads, totalEpisodes) {
            viewModel.nextDownloadEpisodes()
        }
        val seasonEpisodes = remember(state.downloadedEpisodes, state.activeDownloads, state.preparingDownloads, totalEpisodes) {
            viewModel.seasonDownloadEpisodes()
        }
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
        UserCardSheet(
            nick = nick,
            gateway = viewModel.socialGateway,
            token = viewModel.currentToken(),
            onDismiss = { commentProfileNick = null },
        )
    }

    var selectedEpisodeSheet by rememberSaveable { mutableStateOf<Int?>(null) }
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
    val adaptive = rememberAdaptiveLayout()
    val cutoutSides = if (adaptive.useNavigationRail) WindowInsetsSides.End else WindowInsetsSides.Horizontal

    if (state.error != null) {
        Box(
            Modifier
                .fillMaxSize()
                .topSafePadding()
                .navigationBarsPadding()
                .windowInsetsPadding(WindowInsets.displayCutout.only(cutoutSides)),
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
        return
    }

    val d = state.details
    val wide = adaptive.widthClass != WidthClass.COMPACT
    val contentWidth = Modifier.widthIn(max = 1120.dp).fillMaxWidth()

    val episodeCols = adaptive.episodeColumns
    val matchingEpisodes = remember(totalEpisodes, episodeFilter, episodeQuery, state.progress) {
        val byStatus: List<Int> = when (episodeFilter) {
            EpisodeFilter.ALL -> (1..totalEpisodes).toList()
            EpisodeFilter.WATCHED -> state.progress.filterValues { it.watched }.keys.sorted()
            EpisodeFilter.UNWATCHED -> (1..totalEpisodes).filter { state.progress[it]?.watched != true }
            EpisodeFilter.STARTED -> state.progress
                .filterValues { !it.watched && it.positionMs > 1000 }
                .keys.sorted()
        }
        if (episodeQuery.isBlank()) byStatus else {
            val wanted = parseEpisodeQuery(episodeQuery, totalEpisodes).toSet()
            byStatus.filter { it in wanted }
        }
    }
    val canCollapse = episodeQuery.isBlank() && episodeFilter == EpisodeFilter.ALL && totalEpisodes > episodeCols
    val visibleEpisodes = remember(matchingEpisodes, canCollapse, allEpisodes, resumeTarget.first, totalEpisodes, episodeCols) {
        if (canCollapse && !allEpisodes) {
            val previewStart = (resumeTarget.first - 1).coerceIn(0, (totalEpisodes - episodeCols).coerceAtLeast(0))
            matchingEpisodes.drop(previewStart).take(episodeCols)
        } else {
            matchingEpisodes
        }
    }
    val episodeRows = remember(visibleEpisodes, episodeCols) { visibleEpisodes.chunked(episodeCols) }
    val uniqueComments = remember(state.comments) { state.comments.distinctBy { it.id } }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .topSafePadding()
            .navigationBarsPadding()
            .windowInsetsPadding(WindowInsets.displayCutout.only(cutoutSides))
            .imePadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item(key = "title_header") {
            val rendered = state
            TitleHeaderSection(
                animeId = animeId,
                state = rendered,
                wide = wide,
                resumeTarget = resumeTarget,
                modifier = contentWidth,
                onBack = onBack,
                onBackToHome = onBackToHome,
                onToggleNotify = {
                    if (com.anipulse.app.data.StorageHealth.temporary.value) {
                        Toast.makeText(toastContext, "Во временном режиме подписки приостановлены", Toast.LENGTH_LONG).show()
                    } else if (!viewModel.toggleEpisodeNotification(rendered.episodeRevision)) {
                        Toast.makeText(toastContext, "Не удалось сохранить подписку. Проверьте профиль и повторите.", Toast.LENGTH_LONG).show()
                    }
                },
                onToggleFavorite = viewModel::toggleFavorite,
                restorePlayFocus = shouldRestorePlayFocus(isTv, openedFromPlay, playerOnTop),
                onPlayFocused = { openedFromPlay = false },
                onPlayResume = { ep ->
                    openedFromPlay = isTv
                    viewModel.prepareSession(ep, startOver = false)
                    onPlay()
                },
                onSetStatus = viewModel::setStatus,
            )
        }

        if (state.isLoading || d == null) {
            item(key = "title_loading") {
                Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            }
        }

        if (!state.isLoading && d != null) {
            if (d.genres.isNotEmpty()) {
                item(key = "title_genres") {
                    TitleGenresRow(
                        genres = d.genres,
                        modifier = contentWidth,
                        onGenreClick = onGenreClick,
                    )
                }
            }

            if (!wide && !d.description.isNullOrBlank()) {
                item(key = "title_synopsis_compact") {
                    TitleSynopsis(d.description, contentWidth.padding(horizontal = 16.dp, vertical = 7.dp))
                }
            }

            item(key = "title_my_rating") {
                TitleMyRatingSection(
                    state = state,
                    modifier = contentWidth,
                    onRate = viewModel::rate,
                    onClearRating = viewModel::clearRating,
                    onClearError = viewModel::clearRatingError,
                )
            }

            item(key = "title_dubs") {
                TitleDubsSection(
                    state = state,
                    details = d,
                    wide = wide,
                    previousVoice = previousVoice,
                    onRememberPreviousVoice = { previousVoice = it },
                    onSelectDub = viewModel::selectDub,
                    onRetryDubs = viewModel::retryDubs,
                    onReportMissingVideo = viewModel::reportMissingVideo,
                    modifier = contentWidth,
                )
            }
        }

        if (state.dubs.isNotEmpty()) {
            item(key = "title_episodes_header") {
                TitleEpisodesHeader(
                    totalEpisodes = totalEpisodes,
                    hasSelectedDub = state.selectedDub != null,
                    isTv = isTv,
                    episodeQuery = episodeQuery,
                    onEpisodeQueryChange = { episodeQuery = it },
                    episodeFilter = episodeFilter,
                    onEpisodeFilterChange = { episodeFilter = it },
                    onOpenDownloads = { showEpisodeDownloads = true },
                    modifier = contentWidth,
                )
            }
            if (visibleEpisodes.isEmpty()) {
                if (!canCollapse || allEpisodes) {
                    item(key = "title_episodes_empty") {
                        Text(
                            "Серий не найдено",
                            contentWidth.padding(16.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            } else {
                item(key = "title_episodes_count") {
                    Text(
                        "Показано ${visibleEpisodes.size} из $totalEpisodes",
                        contentWidth.padding(horizontal = 16.dp, vertical = 2.dp),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                items(episodeRows, key = { row -> "ep_row_${row.first()}" }) { rowEps ->
                    TitleEpisodeRow(
                        rowEps = rowEps,
                        episodeCols = episodeCols,
                        isTv = isTv,
                        state = state,
                        resumeEpisode = resumeTarget.first,
                        modifier = contentWidth,
                        onEpisodeClick = { ep, started ->
                            if (started) {
                                selectedEpisodeSheet = ep
                            } else {
                                viewModel.prepareSession(ep, startOver = true)
                                onPlay()
                            }
                        },
                        onEpisodeLongClick = { ep -> selectedEpisodeSheet = ep },
                    )
                }
                if (canCollapse) {
                    item(key = "episode-list-toggle") {
                        TextButton(
                            onClick = { allEpisodes = !allEpisodes },
                            modifier = contentWidth
                                .padding(horizontal = 16.dp)
                                .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                        ) {
                            Text(if (allEpisodes) "Свернуть список" else "Все серии · $totalEpisodes")
                        }
                    }
                }
            }
        }

        if (!state.isLoading && d != null && !state.watchOrder.isEmpty) {
            item(key = "title_watch_order") {
                TitleWatchOrderSection(
                    currentId = animeId,
                    watchOrder = state.watchOrder,
                    wide = wide,
                    modifier = contentWidth.padding(top = 6.dp),
                    onOpenTitle = onOpenTitle,
                )
            }
        }

        if (!state.isLoading && d != null) {
            item(key = "title_comments_header") {
                Text(
                    "Комментарии · ${uniqueComments.size}",
                    contentWidth.padding(horizontal = 16.dp, vertical = 10.dp),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            items(uniqueComments, key = { "cm-${it.id}" }) { cm ->
                TitleCommentRow(
                    comment = cm,
                    state = state,
                    compactWidth = adaptive.widthClass == WidthClass.COMPACT,
                    modifier = contentWidth,
                    onProfileClick = { nick -> commentProfileNick = nick },
                    onReplyClick = { nick ->
                        pendingMentionNick = nick
                        pendingMentionNonce++
                    },
                    onReport = { comment ->
                        viewModel.reportComment(comment) { ok ->
                            Toast.makeText(
                                toastContext,
                                if (ok) "Жалоба отправлена" else "Не удалось отправить жалобу",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    },
                    onBlock = { nick ->
                        viewModel.blockCommentAuthor(nick) { ok ->
                            Toast.makeText(
                                toastContext,
                                if (ok) "Пользователь заблокирован" else "Не удалось заблокировать",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    },
                    onDelete = viewModel::deleteComment,
                )
            }
            item(key = "title_comment_composer") {
                TitleCommentComposer(
                    isLoggedIn = state.isLoggedIn,
                    sending = state.commentSending,
                    pendingMentionNick = pendingMentionNick,
                    pendingMentionNonce = pendingMentionNonce,
                    onConsumeMention = { pendingMentionNick = null },
                    onPostComment = viewModel::postComment,
                    modifier = contentWidth,
                )
            }
            item(key = "title_bottom_spacer") { Spacer(Modifier.height(24.dp)) }
        }
    }
}

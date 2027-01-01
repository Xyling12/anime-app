package com.anipulse.app.ui

import com.anipulse.app.ui.common.topSafePadding
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.tvOverscanSafe
import androidx.compose.foundation.Image
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.CalendarToday
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.PersonOutline
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.CalendarToday
import androidx.compose.material.icons.rounded.VideoLibrary
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.anipulse.app.ui.catalog.CatalogScreen
import com.anipulse.app.ui.player.PlayerScreen
import com.anipulse.app.ui.theme.AnimeLibTheme
import com.anipulse.app.ui.title.TitleScreen

private data class Tab(val route: String, val label: String, val activeIcon: ImageVector, val inactiveIcon: ImageVector)

// Переход «вглубь» (тайтл, чаты, ЛС, друзья, уведомления) — красивый "всплывающий" эффект
// (в стиле iOS: масштаб + появление)
private val pushEnter = fadeIn(tween(350, easing = FastOutSlowInEasing)) + scaleIn(tween(350, easing = FastOutSlowInEasing), initialScale = 0.85f)
private val pushExit = fadeOut(tween(300, easing = FastOutSlowInEasing)) + scaleOut(tween(300, easing = FastOutSlowInEasing), targetScale = 1.05f)
private val pushPopEnter = fadeIn(tween(350, easing = FastOutSlowInEasing)) + scaleIn(tween(350, easing = FastOutSlowInEasing), initialScale = 1.05f)
private val pushPopExit = fadeOut(tween(300, easing = FastOutSlowInEasing)) + scaleOut(tween(300, easing = FastOutSlowInEasing), targetScale = 0.85f)

/** Нижняя навигация (редизайн 07-16): только основные разделы контента, максимум 5. */
private val tabs = listOf(
    Tab("home", "Главная", Icons.Rounded.Home, Icons.Outlined.Home),
    Tab("catalog", "Каталог", Icons.Rounded.Search, Icons.Outlined.Search),
    Tab("schedule", "Эфир", Icons.Rounded.CalendarToday, Icons.Outlined.CalendarToday),
    Tab("library", "Моё", Icons.Rounded.VideoLibrary, Icons.Outlined.VideoLibrary),
    Tab("profile", "Профиль", Icons.Rounded.Person, Icons.Outlined.PersonOutline),
)

private val mainTabRoutes = tabs.mapTo(HashSet()) { it.route }

internal fun isMainTabRoute(route: String?): Boolean = route != null && route in mainTabRoutes

internal enum class RootNotice { TEMPORARY, EXPIRED, NONE }

internal fun rootNotice(route: String?, temporary: Boolean, sessionExpired: Boolean): RootNotice = when {
    !isMainTabRoute(route) -> RootNotice.NONE
    temporary -> RootNotice.TEMPORARY
    sessionExpired -> RootNotice.EXPIRED
    else -> RootNotice.NONE
}

@Composable
private fun TemporaryStorageBanner(expanded: Boolean, onToggle: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp)
            .tvFocusHighlight(shape, scaleFocused = 1f)
            .clip(shape)
            .background(MaterialTheme.colorScheme.errorContainer)
            .clickable(
                role = Role.Button,
                onClickLabel = if (expanded) "Свернуть предупреждение" else "Подробнее о временном режиме",
                onClick = onToggle,
            )
            .semantics {
                liveRegion = LiveRegionMode.Polite
                stateDescription = if (expanded) "Развёрнуто" else "Свёрнуто"
            }
            .heightIn(min = 48.dp)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val color = MaterialTheme.colorScheme.onErrorContainer
        Column(Modifier.weight(1f)) {
            Text("Временный режим", color = color, style = MaterialTheme.typography.titleSmall)
            if (expanded) {
                Text(
                    "Новый прогресс и изменения в «Моём» хранятся до закрытия приложения. " +
                        "Исходные файлы сохранены. Разблокируйте устройство и полностью перезапустите AniPulse. " +
                        "Не очищайте данные приложения.",
                    color = color,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, null, tint = color)
    }
}

internal fun shouldShowMainNavigation(route: String?): Boolean = route != "player"

/** Показываем быстрый выход «На главную», когда текущий тайтл открыт поверх другого тайтла (цепочка сиквелов). */
internal fun shouldShowBackToHomeShortcut(previousRoute: String?): Boolean =
    previousRoute?.startsWith("title/") == true

@Composable
fun AnimeLibRoot(
    pendingAnimeId: Long? = null,
    pendingEpisode: Int? = null,
    pendingRoomCode: String? = null,
    onConsumePendingAnimeId: () -> Unit = {},
    pendingEpisodeNotice: String? = null,
    openNotice: suspend (String, (Long) -> Unit) -> Unit = { _, _ -> },
    menuViewModel: RootMenuViewModel = androidx.hilt.navigation.compose.hiltViewModel(),
) {
    val isDarkTheme by menuViewModel.isDarkTheme.collectAsState()
    val savedAccent by com.anipulse.app.data.PlayerUiPrefs.accentThemeFlow.collectAsState()
    val previewAccent by com.anipulse.app.data.PlayerUiPrefs.previewAccentFlow.collectAsState()
    val activeAccent = previewAccent ?: savedAccent
    androidx.compose.runtime.LaunchedEffect(previewAccent) {
        if (previewAccent != null) {
            kotlinx.coroutines.delay(15_000L)
            com.anipulse.app.data.PlayerUiPrefs.previewAccentFlow.value = null
        }
    }
    AnimeLibTheme(darkTheme = isDarkTheme, accentTheme = activeAccent) {
        val view = androidx.compose.ui.platform.LocalView.current
        androidx.compose.runtime.SideEffect {
            (view.context as? android.app.Activity)?.window?.let { w ->
                val insetsController = androidx.core.view.WindowCompat.getInsetsController(w, view)
                insetsController.isAppearanceLightStatusBars = !isDarkTheme
                insetsController.isAppearanceLightNavigationBars = !isDarkTheme
            }
        }

        val navController = rememberNavController()
        androidx.compose.runtime.LaunchedEffect(pendingEpisodeNotice) {
            pendingEpisodeNotice?.let { stamp ->
                openNotice(stamp) { id ->
                    navController.navigate("title/$id") { launchSingleTop = true }
                }
            }
        }
        androidx.compose.runtime.LaunchedEffect(pendingAnimeId, pendingEpisode, pendingRoomCode) {
            val id = pendingAnimeId ?: return@LaunchedEffect
            val ep = pendingEpisode ?: 0
            val room = pendingRoomCode.orEmpty()
            onConsumePendingAnimeId()
            val route = when {
                room.isNotEmpty() -> "title/$id?resumeEpisode=${if (ep > 0) ep else 1}&roomCode=$room"
                ep > 0 -> "title/$id?resumeEpisode=$ep"
                else -> "title/$id"
            }
            navController.navigate(route) {
                if (ep > 0 || room.isNotEmpty()) {
                    val hasTitle = runCatching {
                        navController.getBackStackEntry("title/{animeId}?resumeEpisode={resumeEpisode}&roomCode={roomCode}")
                    }.isSuccess
                    val hasPlayer = runCatching {
                        navController.getBackStackEntry("player")
                    }.isSuccess
                    when {
                        hasTitle -> popUpTo("title/{animeId}?resumeEpisode={resumeEpisode}&roomCode={roomCode}") { inclusive = true }
                        hasPlayer -> popUpTo("player") { inclusive = true }
                    }
                } else {
                    launchSingleTop = true
                }
            }
        }
        val backStack by navController.currentBackStackEntryAsState()
        val currentDestination = backStack?.destination
        // Общая верхняя шапка видна только на 5 основных вкладках, а панель навигации
        // (NavigationRail на планшетах/ТВ или нижнее меню на телефоне) остаётся доступной
        // на всех экранах, кроме полноэкранного плеера — для возврата в один тап.
        val currentTab = tabs.firstOrNull { tab -> currentDestination?.hierarchy?.any { it.route == tab.route } == true }
        val showMainNav = shouldShowMainNavigation(currentDestination?.route)
        // OTA: диалог «Вышло обновление» (сервер /alapi/app-version, только для direct-сборки)
        val updateInfo by menuViewModel.update.collectAsState()
        var updateDismissed by remember(updateInfo?.versionCode) { mutableStateOf(false) }
        val updCtx = androidx.compose.ui.platform.LocalContext.current
        androidx.compose.runtime.DisposableEffect(updCtx, menuViewModel) {
            val receiver = object : android.content.BroadcastReceiver() {
                override fun onReceive(context: android.content.Context?, intent: android.content.Intent?) {
                    menuViewModel.refreshAuth()
                }
            }
            androidx.core.content.ContextCompat.registerReceiver(
                updCtx,
                receiver,
                android.content.IntentFilter(com.anipulse.app.MainActivity.ACTION_AUTH_CHANGED),
                androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            onDispose { runCatching { updCtx.unregisterReceiver(receiver) } }
        }
        if (com.anipulse.app.BuildConfig.ENABLE_OTA) updateInfo?.takeIf { !updateDismissed }?.let { u ->
            val safeVersionName = u.versionName.trim().take(32)
            androidx.compose.material3.AlertDialog(
                onDismissRequest = { updateDismissed = true },
                icon = {
                    Box(
                        Modifier.background(Color(0x33FF4D8D), CircleShape).padding(14.dp),
                    ) { Icon(Icons.Filled.Download, null, tint = Color(0xFFFF4D8D)) }
                },
                title = { Text("Новая версия $safeVersionName", fontWeight = FontWeight.Bold) },
                text = {
                    com.anipulse.app.ui.common.SecureDialogWindow(flagSecure = false)
                    Text("Мы подготовили обновление AniPulse. APK скачается через браузер — откройте файл после загрузки, чтобы установить новую версию.")
                },
                confirmButton = {
                    androidx.compose.material3.Button(
                        onClick = {
                            val opened = runCatching {
                                val effectiveUrl = if (
                                    com.anipulse.app.data.Api.useFallback &&
                                    u.url == "https://anipulsetv.ru/alapi/apk"
                                ) {
                                    "https://${com.anipulse.app.data.Api.FALLBACK_HOST}:${com.anipulse.app.data.Api.FALLBACK_PORT}/alapi/apk"
                                } else {
                                    u.url
                                }
                                val updateUri = android.net.Uri.parse(effectiveUrl)
                                val isAllowedPrimary =
                                    effectiveUrl == "https://anipulsetv.ru/alapi/apk" &&
                                        updateUri.host == "anipulsetv.ru" &&
                                        updateUri.port == -1
                                val isAllowedFallback =
                                    effectiveUrl == "https://${com.anipulse.app.data.Api.FALLBACK_HOST}:${com.anipulse.app.data.Api.FALLBACK_PORT}/alapi/apk" &&
                                        updateUri.host == com.anipulse.app.data.Api.FALLBACK_HOST &&
                                        updateUri.port == com.anipulse.app.data.Api.FALLBACK_PORT
                                require(
                                    (isAllowedPrimary || isAllowedFallback) &&
                                        updateUri.scheme == "https" &&
                                        updateUri.userInfo == null &&
                                        updateUri.path == "/alapi/apk" &&
                                        updateUri.query == null &&
                                        updateUri.fragment == null
                                )
                                updCtx.startActivity(
                                    android.content.Intent(android.content.Intent.ACTION_VIEW, updateUri)
                                )
                            }.isSuccess
                            if (!opened) {
                                android.widget.Toast.makeText(
                                    updCtx,
                                    "Не удалось открыть ссылку обновления — скачайте APK на anipulsetv.ru",
                                    android.widget.Toast.LENGTH_LONG,
                                ).show()
                            }
                            // Если на ТВ нет браузера, оставляем возможность повторить или выбрать «Позже».
                            updateDismissed = opened
                        },
                        colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary,
                        ),
                    ) { Text("Обновить") }
                },
                dismissButton = {
                    androidx.compose.material3.TextButton(onClick = { updateDismissed = true }) { Text("Позже") }
                },
                shape = androidx.compose.foundation.shape.RoundedCornerShape(28.dp),
                containerColor = MaterialTheme.colorScheme.surface,
                tonalElevation = 0.dp,
            )
        }

        val announcement by menuViewModel.activeAnnouncement.collectAsState()
        val sessionExpired by menuViewModel.sessionExpired.collectAsState()
        val temporary by com.anipulse.app.data.StorageHealth.temporary.collectAsState()
        val notice = rootNotice(currentTab?.route, temporary, sessionExpired)
        val config = LocalConfiguration.current
        val compact = config.screenHeightDp < 480 || config.fontScale > 1.4f
        var storageExpanded by remember(temporary, compact) { mutableStateOf(!compact) }
        val adaptive = com.anipulse.app.ui.common.rememberAdaptiveLayout()
        val isPlayerRoute = currentDestination?.route == "player"

        Box(
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
                .then(if (!isPlayerRoute) Modifier.tvOverscanSafe() else Modifier),
        ) {
        Row(Modifier.fillMaxSize()) {
            if (showMainNav && adaptive.useNavigationRail) {
                androidx.compose.material3.NavigationRail(
                    containerColor = com.anipulse.app.ui.theme.AniPulseTokens.ElevatedSurface,
                    modifier = Modifier
                        .fillMaxHeight()
                        .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Start))
                        .topSafePadding()
                        .navigationBarsPadding(),
                ) {
                    Column(
                        modifier = Modifier.verticalScroll(rememberScrollState()),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                    Image(
                        painterResource(com.anipulse.app.R.drawable.anipulse_ap), "AniPulse",
                        Modifier.padding(top = 12.dp, bottom = 10.dp).size(34.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(8.dp))
                    )
                    tabs.forEach { tab ->
                        val selected = tab.route == currentTab?.route
                        androidx.compose.material3.NavigationRailItem(
                            selected = selected,
                            onClick = { navController.selectMainTab(tab.route) },
                            modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.RoundedCornerShape(12.dp)),
                            icon = {
                                Icon(
                                    if (selected) tab.activeIcon else tab.inactiveIcon,
                                    contentDescription = tab.label,
                                    modifier = Modifier.size(22.dp),
                                )
                            },
                            label = { Text(tab.label, maxLines = 1) },
                            colors = androidx.compose.material3.NavigationRailItemDefaults.colors(
                                selectedIconColor = MaterialTheme.colorScheme.primary,
                                selectedTextColor = MaterialTheme.colorScheme.onSurface,
                                indicatorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f),
                                unselectedIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                unselectedTextColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            ),
                        )
                    }
                    }
                }
                androidx.compose.material3.VerticalDivider(
                    thickness = 1.dp,
                    color = MaterialTheme.colorScheme.outlineVariant,
                )
            }
        Box(Modifier.weight(1f).fillMaxSize()) {
        Scaffold(
            topBar = {
                if (currentTab != null) {
                    androidx.compose.material3.Surface(
                        color = com.anipulse.app.ui.theme.AniPulseTokens.ElevatedSurface,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column {
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .topSafePadding()
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                                horizontalArrangement = androidx.compose.foundation.layout.Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                if (currentTab.route == "home") Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    if (!adaptive.useNavigationRail) {
                                        Image(
                                            painterResource(com.anipulse.app.R.drawable.anipulse_ap),
                                            "AniPulse",
                                            Modifier.size(32.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(8.dp)),
                                        )
                                    }
                                    Text(
                                        "AniPulse",
                                        style = MaterialTheme.typography.titleLarge,
                                        fontWeight = FontWeight.Bold,
                                    )
                                } else Text(
                                    when (currentTab.route) {
                                        "profile" -> "Профиль"
                                        else -> currentTab.label
                                    },
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.Bold,
                                )
                                if (currentTab.route != "profile") {
                                    val rootUserId by menuViewModel.userId.collectAsState()
                                    val rootSupporter by menuViewModel.supporter.collectAsState()
                                    com.anipulse.app.ui.common.DonateHeaderPill(
                                        userId = rootUserId,
                                        supporter = rootSupporter,
                                    )
                                }
                            }
                            androidx.compose.material3.HorizontalDivider(
                                thickness = 1.dp,
                                color = MaterialTheme.colorScheme.outlineVariant,
                            )
                        }
                    }
                }
            },
            bottomBar = {
                if (showMainNav && !adaptive.useNavigationRail) {
                    androidx.compose.material3.Surface(
                        color = com.anipulse.app.ui.theme.AniPulseTokens.ElevatedSurface,
                        tonalElevation = 0.dp,
                    ) {
                        Column {
                            androidx.compose.material3.HorizontalDivider(
                                thickness = 1.dp,
                                color = MaterialTheme.colorScheme.outlineVariant,
                            )
                            Row(
                                Modifier.fillMaxWidth().navigationBarsPadding().heightIn(min = 64.dp),
                                horizontalArrangement = Arrangement.SpaceEvenly,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                tabs.forEach { tab ->
                                    val selected = tab.route == currentTab?.route
                                    Box(
                                        Modifier.weight(1f).heightIn(min = 64.dp)
                                            .tvFocusHighlight(androidx.compose.foundation.shape.RoundedCornerShape(8.dp), scaleFocused = 1f)
                                            .selectable(selected = selected, role = Role.Tab) { navController.selectMainTab(tab.route) },
                                    ) {
                                        if (selected) {
                                            Box(
                                                Modifier.align(Alignment.TopCenter)
                                                    .fillMaxWidth(0.45f)
                                                    .height(2.5.dp)
                                                    .background(
                                                        MaterialTheme.colorScheme.primary,
                                                        androidx.compose.foundation.shape.RoundedCornerShape(bottomStart = 2.dp, bottomEnd = 2.dp),
                                                    )
                                            )
                                        }
                                        Column(
                                            Modifier.align(Alignment.Center).padding(vertical = 6.dp),
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.Center,
                                        ) {
                                            val tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                                            Icon(if (selected) tab.activeIcon else tab.inactiveIcon, null, Modifier.size(21.dp), tint = tint)
                                            Spacer(Modifier.height(3.dp))
                                            Text(
                                                tab.label,
                                                style = MaterialTheme.typography.labelSmall,
                                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                                color = tint,
                                                maxLines = 1,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
        ) { padding ->
        val hasBottomNavOnNested = currentTab == null && showMainNav && !adaptive.useNavigationRail
        val contentPadding = when {
            currentTab != null -> padding
            hasBottomNavOnNested -> PaddingValues(bottom = padding.calculateBottomPadding())
            else -> PaddingValues(0.dp)
        }
        Column(
            Modifier
                .fillMaxSize()
                .padding(contentPadding)
                .then(if (hasBottomNavOnNested) Modifier.consumeWindowInsets(contentPadding) else Modifier),
        ) {
            if (notice == RootNotice.TEMPORARY) {
                TemporaryStorageBanner(storageExpanded) { storageExpanded = !storageExpanded }
            } else if (notice == RootNotice.EXPIRED) {
                SessionExpiredBanner(
                    onSignIn = {
                        menuViewModel.dismissSessionExpired()
                        navController.switchTabToRoot("profile")
                        navController.getBackStackEntry("profile").savedStateHandle["openAuthMode"] = "login"
                    },
                    onDismiss = { menuViewModel.dismissSessionExpired() },
                )
            }
            if (!temporary && currentTab?.route == "home") {
                announcement?.let { ann ->
                    AnnouncementBanner(
                        ann = ann,
                        onDismiss = { menuViewModel.dismissAnnouncement(ann.id) },
                        onAction = {
                            when (ann.action) {
                                "keeper_hub" -> navController.navigate("plus_hub?tab=style&openSupport=false")
                                "keeper_telegram" -> {
                                    val targetTab = if (com.anipulse.app.BuildConfig.ENABLE_OTA) "telegram" else "style"
                                    navController.navigate("plus_hub?tab=$targetTab&openSupport=false")
                                }
                                "support" -> {
                                    val openSup = com.anipulse.app.BuildConfig.ENABLE_OTA
                                    navController.navigate("plus_hub?tab=style&openSupport=$openSup")
                                }
                                "url" -> {
                                    val raw = ann.actionUrl.trim()
                                    val httpUrl = runCatching {
                                        with(okhttp3.HttpUrl.Companion) { raw.toHttpUrlOrNull() }
                                    }.getOrNull()
                                    val host = httpUrl?.host?.lowercase().orEmpty()
                                    val path = httpUrl?.encodedPath.orEmpty()
                                    val allowed = httpUrl != null &&
                                        httpUrl.scheme == "https" &&
                                        httpUrl.username.isEmpty() &&
                                        httpUrl.password.isEmpty() &&
                                        httpUrl.port == 443 &&
                                        (
                                            host == "anipulsetv.ru" ||
                                                host == "www.anipulsetv.ru" ||
                                                (com.anipulse.app.BuildConfig.ENABLE_OTA && host == "t.me" && Regex("^/anipulsetv(?:$|/|_bot(?:$|/))", RegexOption.IGNORE_CASE).containsMatchIn(path)) ||
                                                (host == "vk.ru" && Regex("^/anipulsetv_ru(?:$|/)", RegexOption.IGNORE_CASE).containsMatchIn(path))
                                            )
                                    if (allowed) {
                                        com.anipulse.app.ui.common.openExternalUrl(updCtx, httpUrl.toString())
                                    }
                                }
                            }
                            menuViewModel.dismissAnnouncement(ann.id)
                        },
                    )
                }
            }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val directEpisodePending = androidx.compose.runtime.rememberUpdatedState(
                pendingAnimeId != null && ((pendingEpisode ?: 0) > 0 || !pendingRoomCode.isNullOrBlank()),
            )
            NavHost(
                navController = navController,
                startDestination = "home",
                modifier = Modifier,
                enterTransition = {
                    fadeIn(tween(300)) + scaleIn(tween(300), initialScale = 0.98f)
                },
                exitTransition = {
                    fadeOut(tween(200)) + scaleOut(tween(200), targetScale = 1.02f)
                },
                popEnterTransition = { fadeIn(tween(300)) + scaleIn(tween(300), initialScale = 0.98f) },
                popExitTransition = { fadeOut(tween(200)) + scaleOut(tween(200), targetScale = 1.02f) },
            ) {
                composable("home") { entry ->
                    // При холодном запуске серии на ТВ оставляем экран в стеке для «Назад»,
                    // но не создаём ленту и её запросы на время перехода к тайтлу.
                    val directStart = remember { directEpisodePending.value }
                    if (directStart && com.anipulse.app.ui.common.rememberIsTv()) {
                        val active by navController.currentBackStackEntryAsState()
                        if (directEpisodePending.value || active != entry) return@composable
                    }
                    com.anipulse.app.ui.home.HomeScreen(
                        onTitleClick = { id -> navController.navigate("title/$id") },
                        onResume = { id, episode -> navController.navigate("title/$id?resumeEpisode=$episode") },
                        onSchedule = { updates ->
                            navController.switchTabToRoot("schedule")
                            navController.getBackStackEntry("schedule").savedStateHandle["homeScheduleTab"] = if (updates) 1 else 0
                        },
                        onRankings = { achievements ->
                            navController.switchTabToRoot("profile")
                            navController.getBackStackEntry("profile").savedStateHandle["homeRankings"] = achievements
                        },
                        onManageSupport = {
                            navController.navigate("plus_hub?tab=style&openSupport=true")
                        },
                        onShowAll = { section ->
                            if (section == com.anipulse.app.ui.home.HomeSection.CONTINUE) {
                                navController.switchTabToRoot("library")
                                navController.getBackStackEntry("library")
                                    .savedStateHandle["initialFilter"] = "watching"
                            } else {
                                navController.navigate("home_all/${section.route}")
                            }
                        },
                    )
                }
                composable("home_all/{section}") { entry ->
                    com.anipulse.app.ui.home.HomeAllScreen(
                        section = com.anipulse.app.ui.home.HomeSection.fromRoute(entry.arguments?.getString("section")),
                        onBack = { navController.popBackStack() },
                        onTitleClick = { id -> navController.navigate("title/$id") },
                    )
                }
                composable("catalog") { entry ->
                    val initialGenreId by remember(entry) {
                        entry.savedStateHandle.getStateFlow<Long?>("initialGenreId", null)
                    }.collectAsState()
                    CatalogScreen(
                        onTitleClick = { id -> navController.navigate("title/$id") },
                        initialGenreId = initialGenreId,
                        onConsumeInitialGenreId = { entry.savedStateHandle["initialGenreId"] = null as Long? },
                    )
                }
                composable("schedule") { entry ->
                    val requestedTab by remember(entry) {
                        entry.savedStateHandle.getStateFlow<Int?>("homeScheduleTab", null)
                    }.collectAsState()
                    com.anipulse.app.ui.schedule.ScheduleScreen(
                        onTitleClick = { id -> navController.navigate("title/$id") },
                        requestedTab = requestedTab,
                        onConsumeRequestedTab = { entry.savedStateHandle["homeScheduleTab"] = null as Int? },
                    )
                }
                composable("library") { entry ->
                    val initialFilter by remember(entry) {
                        entry.savedStateHandle.getStateFlow<String?>("initialFilter", null)
                    }.collectAsState()
                    com.anipulse.app.ui.library.LibraryScreen(
                        onTitleClick = { id -> navController.navigate("title/$id") },
                        onResume = { id, episode -> navController.navigate("title/$id?resumeEpisode=$episode") },
                        onPlayDownloaded = { navController.navigate("player") },
                        initialFilter = initialFilter,
                        onConsumeInitialFilter = { entry.savedStateHandle["initialFilter"] = null as String? },
                    )
                }
                composable("profile") { entry ->
                    val requestedRankings by remember(entry) {
                        entry.savedStateHandle.getStateFlow<Boolean?>("homeRankings", null)
                    }.collectAsState()
                    val requestedSupportSettings by remember(entry) {
                        entry.savedStateHandle.getStateFlow("openSupportSettings", false)
                    }.collectAsState()
                    val requestedAuthMode by remember(entry) {
                        entry.savedStateHandle.getStateFlow<String?>("openAuthMode", null)
                    }.collectAsState()
                    com.anipulse.app.ui.profile.ProfileScreen(
                        isDarkTheme = isDarkTheme,
                        onThemeToggle = { menuViewModel.toggleDarkTheme() },
                        requestedRankings = requestedRankings,
                        onConsumeRequestedRankings = { entry.savedStateHandle["homeRankings"] = null as Boolean? },
                        requestedSupportSettings = requestedSupportSettings,
                        onConsumeRequestedSupportSettings = { entry.savedStateHandle["openSupportSettings"] = false },
                        requestedAuthMode = requestedAuthMode,
                        onConsumeRequestedAuthMode = { entry.savedStateHandle["openAuthMode"] = null as String? },
                        onOpenPlusHub = { tab, openSupport ->
                            navController.navigate("plus_hub?tab=$tab&openSupport=$openSupport")
                        },
                    )
                }
                composable(
                    route = "plus_hub?tab={tab}&openSupport={openSupport}",
                    arguments = listOf(
                        navArgument("tab") { type = NavType.StringType; defaultValue = "style" },
                        navArgument("openSupport") { type = NavType.BoolType; defaultValue = false },
                    ),
                ) { entry ->
                    val initialTab = entry.arguments?.getString("tab") ?: "style"
                    val openSupport = entry.arguments?.getBoolean("openSupport") ?: false
                    com.anipulse.app.ui.profile.PlusHubScreen(
                        initialTab = initialTab,
                        openSupportSettings = openSupport,
                        onBack = { navController.popBackStack() },
                        onOpenPlayer = { navController.navigate("player") },
                    )
                }

                composable(
                    "title/{animeId}?resumeEpisode={resumeEpisode}&roomCode={roomCode}",
                    arguments = listOf(
                        navArgument("animeId") { type = NavType.LongType },
                        navArgument("resumeEpisode") { type = NavType.IntType; defaultValue = 0 },
                        navArgument("roomCode") { type = NavType.StringType; defaultValue = "" },
                    ),
                    enterTransition = { pushEnter }, exitTransition = { pushExit },
                    popEnterTransition = { pushPopEnter }, popExitTransition = { pushPopExit },
                ) { entry ->
                    val prevRoute = navController.previousBackStackEntry?.destination?.route
                    TitleScreen(
                        resumeEpisode = entry.arguments?.getInt("resumeEpisode") ?: 0,
                        playerOnTop = navController.currentBackStackEntryAsState().value?.destination?.route == "player",
                        resumeRoomCode = entry.arguments?.getString("roomCode").orEmpty(),
                        onBack = { navController.popBackStack() },
                        onBackToHome = if (shouldShowBackToHomeShortcut(prevRoute)) {
                            { navController.selectMainTab("home") }
                        } else null,
                        onPlay = { navController.navigate("player") },
                        onOpenTitle = { id -> navController.navigate("title/$id") },
                        onGenreClick = { genreId ->
                            navController.switchTabToRoot("catalog")
                            navController.getBackStackEntry("catalog")
                                .savedStateHandle["initialGenreId"] = genreId
                        },
                    )
                }

                composable(
                    "player",
                    // Плеер открывается/закрывается мгновенно — без остаточной рамки при повороте.
                    enterTransition = { androidx.compose.animation.EnterTransition.None },
                    exitTransition = { androidx.compose.animation.ExitTransition.None },
                    popEnterTransition = { androidx.compose.animation.EnterTransition.None },
                    popExitTransition = { androidx.compose.animation.ExitTransition.None },
                ) {
                    // После выгрузки Android восстанавливает маршрут сразу в плеер,
                    // минуя карточку. Не ждём открытия Room в конструкторе на UI.
                    if (com.anipulse.app.ui.common.rememberIsTv()) {
                        val app = androidx.compose.ui.platform.LocalContext.current.applicationContext
                        val ready by androidx.compose.runtime.produceState<Boolean?>(null, app) {
                            value = awaitPlayerStorage {
                                com.anipulse.app.data.db.AppDatabase.getInstance(app)
                            }
                        }
                        if (ready != true) {
                            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                if (ready == false) {
                                    androidx.compose.material3.Button(onClick = { navController.popBackStack() }) {
                                        Text("Не удалось открыть хранилище. Назад")
                                    }
                                } else {
                                    androidx.compose.material3.CircularProgressIndicator()
                                }
                            }
                            return@composable
                        }
                    }
                    PlayerScreen(
                        onBack = { navController.popBackStack() },
                        onOpenTitle = { id ->
                            navController.navigate("title/$id") {
                                popUpTo("player") { inclusive = true }
                            }
                        },
                        onOpenAuth = {
                            navController.switchTabToRoot("profile")
                            navController.getBackStackEntry("profile").savedStateHandle["openAuthMode"] = "login"
                        },
                    )
                }
            }
        }
        }
        com.anipulse.app.ui.common.AchievementToastOverlay()
        }
        }
    }
    }
}
}

@Composable
private fun SessionExpiredBanner(
    onSignIn: () -> Unit,
    onDismiss: () -> Unit,
) {
    androidx.compose.material3.Surface(
        color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.5f)),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Сессия истекла — войдите снова для синхронизации. Локальные данные сохранены.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            androidx.compose.material3.TextButton(
                onClick = onSignIn,
                modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.RoundedCornerShape(8.dp)),
            ) {
                Text("Войти", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
            }
            androidx.compose.material3.IconButton(
                onClick = onDismiss,
                modifier = Modifier.size(48.dp).tvFocusHighlight(CircleShape),
            ) {
                Icon(Icons.Filled.Close, contentDescription = "Закрыть уведомление", modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
private fun AnnouncementBanner(
    ann: com.anipulse.app.data.AnnouncementDto,
    onAction: () -> Unit,
    onDismiss: () -> Unit,
) {
    val actionLabel = ann.actionLabel.ifBlank {
        when (ann.action) {
            "keeper_hub" -> "Открыть кабинет"
            "keeper_telegram" -> if (com.anipulse.app.BuildConfig.ENABLE_OTA) "Привязать TG" else "Открыть кабинет"
            "support" -> if (com.anipulse.app.BuildConfig.ENABLE_OTA) "Подробнее" else "Кабинет"
            "url" -> "Открыть"
            else -> ""
        }
    }
    androidx.compose.material3.Surface(
        color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = ann.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                )
                androidx.compose.material3.IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.size(48.dp).tvFocusHighlight(CircleShape),
                ) {
                    Icon(Icons.Filled.Close, contentDescription = "Закрыть объявление", modifier = Modifier.size(18.dp))
                }
            }
            Text(
                text = ann.body,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 3,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
            )
            if (ann.action != "none" && actionLabel.isNotBlank()) {
                androidx.compose.material3.TextButton(
                    onClick = onAction,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.RoundedCornerShape(8.dp)),
                ) {
                    Text(actionLabel, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

/**
 * Переход на вкладку нижней навигации.
 *
 * Единая точка намеренно: у Compose Navigation `saveState`/`restoreState` ведут общий учёт
 * сохранённых стеков по вкладкам, и если часть переходов на ту же вкладку идёт обычным
 * `navigate()` без этих флагов, учёт расходится — следующий тап по вкладке может не сменить
 * экран. Поэтому любой переход на `home/catalog/schedule/library/profile` идёт только сюда.
 */
private fun androidx.navigation.NavController.switchTab(route: String) {
    navigate(route) {
        popUpTo(graph.startDestinationId) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

/** Переход строго в корень вкладки: сначала снимает вложенные экраны поверх текущей вкладки, чтобы цепочка тайтлов не сохранялась в savedState. */
private fun androidx.navigation.NavController.switchTabToRoot(route: String) {
    while (currentDestination?.route?.let { !isMainTabRoute(it) } == true) {
        if (!popBackStack()) break
    }
    if (currentDestination?.route != route) {
        switchTab(route)
    }
    popBackStack(route, inclusive = false)
}

/** Переход из нижней панели / бокового меню: с вложенных экранов (тайтл, продолжения, кабинет) возвращает в корень раздела в один клик. */
private fun androidx.navigation.NavController.selectMainTab(route: String) {
    val currentRoute = currentDestination?.route
    if (!isMainTabRoute(currentRoute)) {
        switchTabToRoot(route)
        return
    }
    if (currentRoute == route) return
    switchTab(route)
}

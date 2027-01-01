package com.anipulse.app.ui.profile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.BugReport
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.LightMode
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Security
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anipulse.app.BuildConfig
import com.anipulse.app.MainActivity
import com.anipulse.app.R
import com.anipulse.app.data.Api
import com.anipulse.app.data.ClientTelemetry
import com.anipulse.app.data.SupporterInfoDto
import com.anipulse.app.store.StoreReviewHelper
import com.anipulse.app.ui.common.AchievementsShowcaseCard
import com.anipulse.app.ui.common.AnimeRankIcon
import com.anipulse.app.ui.common.Avatar
import com.anipulse.app.ui.common.PillChip
import com.anipulse.app.ui.common.RankProgressBar
import com.anipulse.app.ui.common.SupporterBadge
import com.anipulse.app.ui.common.UserCardSheet
import com.anipulse.app.ui.common.openExternalUrl
import com.anipulse.app.ui.common.pluralRu
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.tvFocusOnColoredBorder
import com.anipulse.app.ui.player.Anime4KSurfaceView
import com.anipulse.app.ui.theme.AniPulseTokens
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun ProfileScreen(
    isDarkTheme: Boolean = true,
    onThemeToggle: () -> Unit = {},
    requestedRankings: Boolean? = null,
    onConsumeRequestedRankings: () -> Unit = {},
    requestedSupportSettings: Boolean = false,
    onConsumeRequestedSupportSettings: () -> Unit = {},
    requestedAuthMode: String? = null,
    onConsumeRequestedAuthMode: () -> Unit = {},
    onOpenPlusHub: (tab: String, openSupport: Boolean) -> Unit = { _, _ -> },
    viewModel: ProfileViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val logoutStep by viewModel.logoutStep.collectAsState()
    logoutStep?.let { step ->
        val saving = step == LogoutStep.Saving
        AlertDialog(
            onDismissRequest = { viewModel.decideLogout(false) },
            title = { Text(if (saving) "Сохраняем данные перед выходом" else "Не удалось подтвердить сохранение") },
            text = {
                Text(
                    if (saving) "Проверяем историю, избранное и удаления. Это может занять несколько секунд."
                    else "При выходе данные аккаунта на этом устройстве будут очищены. " +
                        "Последние изменения могут потеряться. Можно отменить выход и повторить позже.",
                )
            },
            confirmButton = {
                if (!saving) {
                    val cancelFocus = remember { FocusRequester() }
                    if (rememberIsTv()) {
                        LaunchedEffect(cancelFocus) {
                            withFrameNanos {}
                            runCatching { cancelFocus.requestFocus() }
                        }
                    }
                    Button(
                        onClick = { viewModel.decideLogout(false) },
                        modifier = Modifier.focusRequester(cancelFocus).tvFocusHighlight(RoundedCornerShape(12.dp)),
                    ) { Text("Отменить выход") }
                }
            },
            dismissButton = {
                if (!saving) {
                    TextButton(
                        onClick = { viewModel.decideLogout(true) },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp)),
                    ) { Text("Выйти без сохранения") }
                }
            },
        )
    }
    var showAchievementsFirst by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(requestedRankings) {
        requestedRankings?.let {
            showAchievementsFirst = it
            viewModel.toggleLeaderboard(true, period = "week")
            onConsumeRequestedRankings()
        }
    }
    LaunchedEffect(requestedSupportSettings) {
        if (requestedSupportSettings) {
            onConsumeRequestedSupportSettings()
            onOpenPlusHub("style", true)
        }
    }

    val authContext = LocalContext.current
    DisposableEffect(authContext) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                viewModel.syncFromSettings()
                viewModel.refreshLocalStats()
                viewModel.refreshMe()
                viewModel.refreshStatsAndLeaderboard()
            }
        }
        ContextCompat.registerReceiver(
            authContext,
            receiver,
            IntentFilter(MainActivity.ACTION_AUTH_CHANGED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onDispose { authContext.unregisterReceiver(receiver) }
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.onResumeRefresh()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    ProfileRedesign(
        state = state,
        isDarkTheme = isDarkTheme,
        onThemeToggle = onThemeToggle,
        viewModel = viewModel,
        showAchievementsFirst = showAchievementsFirst,
        onRankingsDismissed = { showAchievementsFirst = false },
        requestedAuthMode = requestedAuthMode,
        onConsumeRequestedAuthMode = onConsumeRequestedAuthMode,
        onOpenPlusHub = onOpenPlusHub,
    )
}

@Composable
private fun ProfileRedesign(
    state: ProfileState,
    isDarkTheme: Boolean,
    onThemeToggle: () -> Unit,
    viewModel: ProfileViewModel,
    showAchievementsFirst: Boolean,
    onRankingsDismissed: () -> Unit,
    requestedAuthMode: String?,
    onConsumeRequestedAuthMode: () -> Unit,
    onOpenPlusHub: (tab: String, openSupport: Boolean) -> Unit,
) {
    var authMode by rememberSaveable { mutableStateOf<String?>(null) }
    var playerExpanded by rememberSaveable { mutableStateOf(false) }
    var profileDialog by rememberSaveable { mutableStateOf<String?>(null) }
    var bugReportOpen by rememberSaveable(state.userId) { mutableStateOf(false) }
    var deleteAccountConfirm by remember(state.userId, state.email) { mutableStateOf(false) }
    var unlinkProvider by rememberSaveable { mutableStateOf<String?>(null) }
    var bindEmailDialog by rememberSaveable { mutableStateOf(false) }
    var avatarDialog by rememberSaveable { mutableStateOf(false) }
    var cropBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var selectedLeaderboardNick by rememberSaveable { mutableStateOf<String?>(null) }
    var aboutExpanded by rememberSaveable { mutableStateOf(false) }
    var legalExpanded by rememberSaveable { mutableStateOf(false) }
    var bioDraft by remember(state.bio) { mutableStateOf(state.bio) }
    var genreDraft by remember(state.favoriteGenre) { mutableStateOf(state.favoriteGenre) }
    var verifyCode by remember { mutableStateOf("") }
    LaunchedEffect(requestedAuthMode) {
        if (!requestedAuthMode.isNullOrBlank()) {
            authMode = requestedAuthMode
            onConsumeRequestedAuthMode()
        }
    }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val photoPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        uri?.let { picked ->
            avatarDialog = false
            scope.launch(Dispatchers.IO) {
                val decoded = decodeSampledBitmap(context, picked, maxDim = 1024)
                withContext(Dispatchers.Main) {
                    if (decoded != null) {
                        cropBitmap = decoded
                    } else {
                        Toast.makeText(context, "Не удалось открыть изображение", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
    }

    authMode?.let { mode ->
        AuthDialog(
            mode = mode,
            busy = state.authBusy,
            error = state.authError,
            resetCodeSent = state.resetCodeSent,
            onDismiss = { authMode = null; viewModel.cancelTvQrLogin(); viewModel.clearAuthError() },
            onLogin = viewModel::login,
            onRegister = viewModel::register,
            onForgot = viewModel::forgotPassword,
            onReset = viewModel::resetPassword,
            onOAuthStart = viewModel::markOAuthStarted,
            tvQrCode = state.tvQrCode,
            tvQrUrl = state.tvQrUrl,
            tvQrBusy = state.tvQrBusy,
            tvQrError = state.tvQrError,
            onStartTvQr = viewModel::startTvQrLogin,
            onCancelTvQr = viewModel::cancelTvQrLogin,
            onClearError = viewModel::clearAuthError,
        )
    }
    LaunchedEffect(state.nick) { if (state.nick != null) authMode = null }

    if (avatarDialog) {
        AvatarPickerDialog(
            isSignedIn = state.nick != null,
            onSelectPreset = viewModel::setAvatar,
            onPickCustom = {
                photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            },
            onDismiss = { avatarDialog = false },
        )
    }
    cropBitmap?.let { bitmap ->
        AvatarCropDialog(bitmap, onDismiss = { cropBitmap = null }) { bytes ->
            viewModel.uploadAvatar(bytes)
            cropBitmap = null
        }
    }
    if (profileDialog == "account") {
        AccountManagementDialog(
            state = state,
            onDismiss = { profileDialog = null },
            onLinkProvider = { provider ->
                profileDialog = null
                viewModel.createOAuthLinkCode {
                    openOAuth(context, provider, it, onStart = viewModel::markOAuthStarted)
                }
            },
            onRequestUnlinkProvider = { provider ->
                profileDialog = null
                viewModel.clearAuthError()
                unlinkProvider = provider
            },
            onOpenBindEmail = {
                profileDialog = null
                viewModel.resetBindEmailState()
                bindEmailDialog = true
            },
            onLogout = { viewModel.logout(); profileDialog = null },
            onLogoutAll = { viewModel.logout(allDevices = true); profileDialog = null },
            onRequestDeleteAccount = {
                profileDialog = null
                viewModel.clearAuthError()
                deleteAccountConfirm = true
            },
        )
    }
    if (bugReportOpen) {
        BugReportDialog(
            busy = state.bugReportBusy,
            error = state.bugReportError,
            sent = state.bugReportSent,
            onDismiss = { bugReportOpen = false; viewModel.clearBugReport() },
            onSend = viewModel::sendBugReport,
        )
    }
    if (bindEmailDialog) {
        BindEmailDialog(
            state = state,
            onDismiss = {
                bindEmailDialog = false
                viewModel.resetBindEmailState()
            },
            onBackToEmailStep = viewModel::resetBindEmailState,
            onRequestCode = viewModel::requestBindEmail,
            onConfirmBind = viewModel::confirmBindEmail,
        )
    }
    if (deleteAccountConfirm) {
        DeleteAccountDialog(
            state = state,
            onDismiss = {
                deleteAccountConfirm = false
                viewModel.clearAuthError()
            },
            onConfirmDelete = viewModel::deleteAccount,
        )
    }
    unlinkProvider?.let { provider ->
        UnlinkProviderDialog(
            provider = provider,
            state = state,
            onDismiss = {
                unlinkProvider = null
                viewModel.clearAuthError()
            },
            onConfirmUnlink = viewModel::unlinkOAuth,
        )
    }
    profileDialog?.takeIf { it != "account" }?.let { dialog ->
        AlertDialog(
            onDismissRequest = { profileDialog = null },
            title = { Text(if (dialog == "privacy") "Конфиденциальность" else "Справка и поддержка") },
            text = {
                Text(
                    if (dialog == "privacy") {
                        "Данные аккаунта используются только для синхронизации профиля, списка, оценок и комментариев."
                    } else {
                        "Если возникла проблема, отправьте сообщение через пункт «Сообщить о баге» в настройках приложения."
                    },
                )
            },
            confirmButton = {
                TextButton(
                    onClick = { profileDialog = null },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Понятно") }
            },
        )
    }

    val hoursValue = if (state.nick != null && state.rankedWatchHours != null) {
        state.rankedWatchHours
    } else {
        state.watchTimeMs / 3_600_000.0
    }
    val formattedHours = formatCompactHours(hoursValue)
    val adaptive = rememberAdaptiveLayout()
    val isTv = rememberIsTv()
    val anime4kSupported = remember(context) { Anime4KSurfaceView.isSupported(context) }
    val coloredFocusBorder = tvFocusOnColoredBorder()
    val installSource = remember(context) { ClientTelemetry.detectInstallSource(context) }

    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier
                .fillMaxHeight()
                .widthIn(max = adaptive.readableMaxWidth)
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            ProfileBannerHeader(supporter = state.supporter, nick = state.nick)
            Row(verticalAlignment = Alignment.CenterVertically) {
                val activeProfileFrame = state.supporter?.takeIf { it.active }?.frame?.takeIf { it.isNotBlank() && it != "none" }
                Box(
                    Modifier
                        .then(
                            if (activeProfileFrame == null) {
                                Modifier
                                    .border(2.dp, AniPulseTokens.Violet, CircleShape)
                                    .padding(3.dp)
                                    .tvFocusHighlight(CircleShape)
                                    .clip(CircleShape)
                            } else {
                                Modifier
                                    .padding(4.dp)
                                    .tvFocusHighlight(CircleShape)
                            },
                        )
                        .clickable { avatarDialog = true },
                ) {
                    Avatar(
                        state.avatarId,
                        78.dp,
                        nick = state.nick,
                        rev = state.avatarRev,
                        accountId = state.userId,
                        supporterFrame = activeProfileFrame,
                    )
                }
                Column(Modifier.padding(start = 12.dp).weight(1f)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            state.nick ?: "Гость",
                            modifier = Modifier.weight(1f, fill = false),
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        SupporterBadge(state.supporter, compact = true)
                    }
                    if (state.nick != null) {
                        val isSocialEmail = state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true)
                        Text(state.email.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (state.emailVerified && !isSocialEmail && !state.email.isNullOrBlank()) {
                            Text(
                                "Почта подтверждена",
                                style = MaterialTheme.typography.labelSmall,
                                color = AniPulseTokens.Success,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    } else {
                        Text("Просмотр и «Моё» работают без входа", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = RoundedCornerShape(6.dp)) {
                        Text(
                            "AniPulse ${BuildConfig.VERSION_NAME}",
                            Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            if (state.nick == null) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = AniPulseTokens.CardSurface,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)),
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = "Войти или создать аккаунт",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                        Text(
                            text = if (isTv) {
                                "Быстрый вход по QR с телефона (Яндекс, VK или почта) для синхронизации списков и истории."
                            } else {
                                "Синхронизация истории просмотра, списков «Моё», оценок и достижений между устройствами."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Button(
                                onClick = { authMode = "login" },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = MaterialTheme.colorScheme.primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary,
                                ),
                                shape = RoundedCornerShape(12.dp),
                            ) { Text("Войти", fontWeight = FontWeight.Bold) }
                            OutlinedButton(
                                onClick = { authMode = "register" },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 44.dp)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp)),
                                shape = RoundedCornerShape(12.dp),
                            ) { Text("Регистрация", fontWeight = FontWeight.SemiBold) }
                        }
                    }
                }
            }

            if (state.nick != null && !state.emailVerified) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = MaterialTheme.colorScheme.surface,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, AniPulseTokens.Gold.copy(alpha = 0.55f)),
                ) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            "Подтвердите почту",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = AniPulseTokens.Gold,
                        )
                        Text(
                            "Мы отправили 6-значный код на ${state.email.orEmpty()}. Подтвердите адрес, чтобы защитить аккаунт и восстановление пароля.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                value = verifyCode,
                                onValueChange = { verifyCode = it.filter(Char::isDigit).take(6) },
                                label = { Text("Код из письма") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, autoCorrectEnabled = false),
                                modifier = Modifier
                                    .weight(1f)
                                    .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            )
                            Button(
                                onClick = { viewModel.verifyEmail(verifyCode) },
                                enabled = !state.verifyBusy && verifyCode.length >= 4,
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = MaterialTheme.colorScheme.primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary,
                                ),
                                shape = RoundedCornerShape(12.dp),
                            ) { Text(if (state.verifyBusy) "…" else "OK", fontWeight = FontWeight.Bold) }
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            state.verifyMessage?.let { msg ->
                                Text(msg, style = MaterialTheme.typography.labelSmall, color = AniPulseTokens.Gold, modifier = Modifier.weight(1f))
                            } ?: Spacer(Modifier.weight(1f))
                            TextButton(
                                onClick = viewModel::resendVerificationCode,
                                enabled = !state.verifyBusy && state.resendCooldownSec == 0,
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                            ) {
                                Text(if (state.resendCooldownSec > 0) "Повтор через ${state.resendCooldownSec}с" else "Отправить ещё раз")
                            }
                        }
                    }
                }
            }

            Surface(
                color = AniPulseTokens.CardSurface,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 72.dp).padding(vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    ReferenceStat(Modifier.weight(1f), "${state.watchingTitles}", "Смотрю")
                    ReferenceStat(Modifier.weight(1f), "${state.plannedTitles}", "В планах")
                    ReferenceStat(Modifier.weight(1f), "${state.completedTitles}", "Просмотрено")
                    ReferenceStat(Modifier.weight(1f), formattedHours, "Часов")
                }
            }

            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = MaterialTheme.colorScheme.surface,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            AnimeRankIcon(level = state.level)
                            Spacer(Modifier.width(12.dp))
                            Column {
                                Text(
                                    text = "Ранг: ${state.levelTitle}",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.onSurface,
                                )
                                val rankText = if (state.rank > 0) {
                                    "#${state.rank} в общем топе"
                                } else {
                                    val n = state.watchedEpisodes
                                    "$n ${pluralRu(n, "серия просмотрена", "серии просмотрены", "серий просмотрено")}"
                                }
                                Text(
                                    text = rankText,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = AniPulseTokens.Gold,
                                )
                            }
                        }
                        Button(
                            onClick = { viewModel.toggleLeaderboard(true) },
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            shape = RoundedCornerShape(12.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Icon(Icons.Rounded.Star, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("Топ", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                        }
                    }
                    RankProgressBar(
                        episodesWatched = state.rankedEpisodes ?: state.watchedEpisodes,
                        currentLevelMin = state.currentLevelMin,
                        nextTarget = state.nextTarget,
                        streakDays = state.streakDays,
                        bestStreakDays = state.bestStreakDays,
                    )
                }
            }

            AchievementsShowcaseCard(
                achievements = state.achievements,
                unlockedCount = state.achievementsUnlocked,
                totalCount = state.achievementsTotal,
                compact = true,
                subtitle = if (state.nick != null) {
                    "Награды за просмотры, серию дней, коллекцию и активность"
                } else {
                    "Войдите в аккаунт, чтобы открыть все 17 достижений и сохранить стрик"
                },
            )

            if (state.showLeaderboardDialog) {
                LeaderboardDialog(
                    state = state,
                    showAchievementsFirst = showAchievementsFirst,
                    onDismiss = {
                        viewModel.toggleLeaderboard(false)
                        onRankingsDismissed()
                    },
                    onPeriodChange = { viewModel.setLeaderboardPeriod(it) },
                    onRetry = { viewModel.refreshStatsAndLeaderboard(state.leaderboardPeriod) },
                    onUserClick = { nick -> selectedLeaderboardNick = nick },
                )
            }
            selectedLeaderboardNick?.let { targetNick ->
                UserCardSheet(
                    nick = targetNick,
                    gateway = viewModel.gatewayApi,
                    token = viewModel.currentToken(),
                    onDismiss = { selectedLeaderboardNick = null },
                )
            }

            PlusHubLauncherCard(
                supporter = state.supporter,
                onOpenTab = { tab -> onOpenPlusHub(tab, false) },
            )

            // Блок сообщества (в стор-сборках !ENABLE_OTA — только ВКонтакте и официальный сайт, без Telegram/YouTube)
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = MaterialTheme.colorScheme.surface,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(
                    1.dp,
                    if (BuildConfig.ENABLE_OTA) Color(0xFF0288D1).copy(alpha = 0.4f) else Color(0xFF2787F5).copy(alpha = 0.4f),
                ),
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            painterResource(if (BuildConfig.ENABLE_OTA) R.drawable.approved_telegram else R.drawable.approved_vk),
                            contentDescription = null,
                            modifier = Modifier.size(20.dp),
                            tint = if (BuildConfig.ENABLE_OTA) Color(0xFF38BDF8) else Color(0xFF60A5FA),
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = if (BuildConfig.ENABLE_OTA) "Сообщества AniPulse" else "Сообщество AniPulse",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    Text(
                        text = "Анонсы серий, аниме-моменты, опросы по озвучкам и связь с создателями:",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (BuildConfig.ENABLE_OTA) {
                        OutlinedButton(
                            onClick = { openExternalUrl(context, "https://t.me/Anipulsetv") },
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 44.dp)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                            colors = ButtonDefaults.outlinedButtonColors(
                                containerColor = Color(0xFF0288D1).copy(alpha = 0.14f),
                                contentColor = MaterialTheme.colorScheme.onSurface,
                            ),
                            border = BorderStroke(1.dp, Color(0xFF38BDF8).copy(alpha = 0.35f)),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            CommunityIcon(R.drawable.approved_telegram, tint = Color(0xFF38BDF8))
                            Text("Telegram канал и чат", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedButton(
                                onClick = { openExternalUrl(context, "https://vk.ru/anipulsetv_ru") },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 40.dp)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                                colors = ButtonDefaults.outlinedButtonColors(
                                    containerColor = Color(0xFF2787F5).copy(alpha = 0.12f),
                                    contentColor = MaterialTheme.colorScheme.onSurface,
                                ),
                                border = BorderStroke(1.dp, Color(0xFF2787F5).copy(alpha = 0.35f)),
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                CommunityIcon(R.drawable.approved_vk, tint = Color(0xFF60A5FA))
                                Text("ВКонтакте", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                            }
                            if (!isTv) {
                                OutlinedButton(
                                    onClick = { openExternalUrl(context, "https://www.youtube.com/@AniPulseTvRu") },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 40.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(
                                        containerColor = Color(0xFFD9304F).copy(alpha = 0.12f),
                                        contentColor = MaterialTheme.colorScheme.onSurface,
                                    ),
                                    border = BorderStroke(1.dp, Color(0xFFD9304F).copy(alpha = 0.35f)),
                                    shape = RoundedCornerShape(12.dp),
                                ) {
                                    CommunityIcon(R.drawable.approved_youtube, tint = Color(0xFFFB7185))
                                    Text("YouTube", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedButton(
                                onClick = { openExternalUrl(context, "https://vk.ru/anipulsetv_ru") },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 42.dp)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                                colors = ButtonDefaults.outlinedButtonColors(
                                    containerColor = Color(0xFF2787F5).copy(alpha = 0.14f),
                                    contentColor = MaterialTheme.colorScheme.onSurface,
                                ),
                                border = BorderStroke(1.dp, Color(0xFF2787F5).copy(alpha = 0.35f)),
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                CommunityIcon(R.drawable.approved_vk, tint = Color(0xFF60A5FA))
                                Text("ВКонтакте", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                            }
                            OutlinedButton(
                                onClick = { openExternalUrl(context, "https://anipulsetv.ru") },
                                modifier = Modifier
                                    .weight(1f)
                                    .heightIn(min = 42.dp)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                                colors = ButtonDefaults.outlinedButtonColors(
                                    containerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.10f),
                                    contentColor = MaterialTheme.colorScheme.onSurface,
                                ),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                Icon(Icons.Outlined.Public, contentDescription = null, modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.primary)
                                Spacer(Modifier.width(6.dp))
                                Text("Сайт", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }

            if (state.admin) {
                AdminAnalyticsCard(
                    value = state.analytics,
                    loading = state.analyticsBusy,
                    onRefresh = viewModel::refreshAnalytics,
                )
                AdminSupporterCard(
                    busy = state.adminSupporterBusy,
                    message = state.adminSupporterMessage,
                    error = state.adminSupporterError,
                    onGrant = { nick, days -> viewModel.adminManageSupporter(nick, days, revoke = false) },
                    onRevoke = { nick -> viewModel.adminManageSupporter(nick, days = null, revoke = true) },
                )
                AdminAnnouncementCard(
                    active = state.adminAnnActive,
                    busy = state.adminAnnBusy,
                    message = state.adminAnnMessage,
                    error = state.adminAnnError,
                    onPublish = viewModel::publishAdminAnnouncement,
                    onClear = viewModel::clearAdminAnnouncement,
                )
            }

            ThemeSelectorCard(
                isDarkTheme = isDarkTheme,
                onThemeToggle = onThemeToggle,
                onOpenPlusStyle = { onOpenPlusHub("style", false) },
            )

            ReferenceGroup {
                ReferenceRow(
                    Icons.Outlined.Settings,
                    "Настройки плеера",
                    expanded = playerExpanded,
                    onClick = { playerExpanded = !playerExpanded },
                )
                if (playerExpanded) {
                    CompactToggle("Автопропуск опенинга", state.autoSkipOpening, viewModel::setAutoSkipOpening)
                    CompactToggle("Автопропуск повтора", state.autoSkipRecap, viewModel::setAutoSkipRecap)
                    CompactToggle("Автопропуск эндинга", state.autoSkipEnding, viewModel::setAutoSkipEnding)
                    CompactToggle("Следующая серия автоматически", state.autoNextEpisode, viewModel::setAutoNextEpisode)
                    if (anime4kSupported) {
                        CompactToggle("Чёткость Anime4K (OpenGL)", state.anime4kEnabled, viewModel::setAnime4kEnabled)
                    }
                    if (!isTv) {
                        CompactToggle("Скачивать только по Wi-Fi", state.downloadWifiOnly, viewModel::setDownloadWifiOnly)
                    }
                    Column(Modifier.fillMaxWidth().padding(start = 40.dp, end = 12.dp, top = 4.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Перевод по умолчанию", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf("voice" to "Озвучка", "sub" to "Субтитры").forEach { (key, label) ->
                                PillChip(
                                    selected = state.preferredDubType == key,
                                    onClick = { viewModel.setPreferredDubType(key) },
                                    label = label,
                                )
                            }
                        }
                        Spacer(Modifier.height(2.dp))
                        Text("Качество по умолчанию", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Row(
                            Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            listOf(0 to "Авто", 1080 to "1080p", 720 to "720p", 480 to "480p", 360 to "360p").forEach { (q, label) ->
                                PillChip(
                                    selected = state.preferredQuality == q,
                                    onClick = { viewModel.setPreferredQuality(q) },
                                    label = label,
                                )
                            }
                        }
                    }
                }
                ReferenceRow(Icons.Outlined.Person, "Аккаунт", onClick = { if (state.nick == null) authMode = "login" else profileDialog = "account" })
                if (state.nick != null) {
                    ReferenceRow(
                        Icons.Outlined.Person,
                        "О себе и любимый жанр",
                        expanded = aboutExpanded,
                        onClick = { aboutExpanded = !aboutExpanded },
                    )
                    if (aboutExpanded) {
                        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedTextField(
                                value = bioDraft,
                                onValueChange = { bioDraft = it.take(200) },
                                label = { Text("О себе", maxLines = 1) },
                                placeholder = { Text("До 200 символов") },
                                maxLines = 3,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            )
                            OutlinedTextField(
                                value = genreDraft,
                                onValueChange = { genreDraft = it.take(40) },
                                label = { Text("Любимый жанр", maxLines = 1) },
                                placeholder = { Text("Например: Сёнен, Фэнтези") },
                                singleLine = true,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            )
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                state.profileSaveMessage?.let { msg ->
                                    Text(msg, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                                } ?: Spacer(Modifier.width(1.dp))
                                Button(
                                    onClick = { viewModel.saveProfileInfo(bioDraft, genreDraft) },
                                    enabled = !state.profileSaveBusy,
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = coloredFocusBorder),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = MaterialTheme.colorScheme.primary,
                                        contentColor = MaterialTheme.colorScheme.onPrimary,
                                    ),
                                    shape = RoundedCornerShape(10.dp),
                                ) { Text(if (state.profileSaveBusy) "Сохранение…" else "Сохранить", fontWeight = FontWeight.Bold) }
                            }
                        }
                    }
                }
            }

            ReferenceGroup {
                ReferenceRow(Icons.Outlined.BugReport, "Сообщить о баге", onClick = { bugReportOpen = true })
                ReferenceRow(Icons.AutoMirrored.Outlined.HelpOutline, "Справка и поддержка", onClick = { profileDialog = "help" })
                ReferenceRow(
                    Icons.Outlined.Security,
                    "Документы и правила",
                    trailing = "6",
                    expanded = legalExpanded,
                    onClick = { legalExpanded = !legalExpanded },
                )
                if (legalExpanded) {
                    ReferenceRow(Icons.Outlined.Security, "Конфиденциальность", indented = true, onClick = {
                        openExternalUrl(context, "${Api.activeOrigin()}/privacy")
                    })
                    ReferenceRow(Icons.Outlined.Security, "Согласие на обработку ПДн", indented = true, onClick = {
                        openExternalUrl(context, "${Api.activeOrigin()}/personal-data-consent")
                    })
                    ReferenceRow(Icons.Outlined.Info, "Пользовательское соглашение", indented = true, onClick = {
                        openExternalUrl(context, "${Api.activeOrigin()}/terms")
                    })
                    ReferenceRow(Icons.Outlined.Info, "Правила рекомендаций", indented = true, onClick = {
                        openExternalUrl(context, "${Api.activeOrigin()}/recommendations-rules")
                    })
                    ReferenceRow(Icons.Outlined.Security, "Правила сообщества", indented = true, onClick = {
                        openExternalUrl(context, "${Api.activeOrigin()}/community-rules")
                    })
                    ReferenceRow(Icons.Outlined.Security, "Правообладателям", indented = true, onClick = {
                        openExternalUrl(context, "${Api.activeOrigin()}/rightholders")
                    })
                }
                if (StoreReviewHelper.showRateInStoreAction && !isTv && installSource != "yandex_tv") {
                    TextButton(
                        onClick = { openExternalUrl(context, StoreReviewHelper.storeListingUrl) },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) {
                        CommunityIcon(R.drawable.approved_rustore, tint = Color.Unspecified)
                        Text("Оценить в RuStore")
                    }
                }
                ReferenceRow(Icons.Outlined.Info, "Версия приложения", BuildConfig.VERSION_NAME)
            }

            if (state.nick == null) {
                Button(
                    onClick = { authMode = "register" },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = coloredFocusBorder),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                    ),
                    shape = RoundedCornerShape(12.dp),
                ) { Text("Создать аккаунт", fontWeight = FontWeight.Bold) }
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun ReferenceStat(modifier: Modifier, value: String, label: String) {
    Column(modifier.padding(horizontal = 2.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ReferenceGroup(content: @Composable ColumnScope.() -> Unit) {
    Surface(
        Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(content = content)
    }
}

@Composable
private fun ReferenceRow(
    icon: ImageVector,
    label: String,
    trailing: String? = null,
    expanded: Boolean? = null,
    indented: Boolean = false,
    onClick: () -> Unit = {},
) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = if (indented) 42.dp else 48.dp)
            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.01f)
            .clickable(onClick = onClick)
            .padding(start = if (indented) 26.dp else 12.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, Modifier.size(if (indented) 16.dp else 18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            label,
            Modifier.padding(start = 10.dp).weight(1f),
            style = if (indented) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium,
        )
        trailing?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        if (expanded != null) {
            if (trailing != null) Spacer(Modifier.width(4.dp))
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                null,
                Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else if (trailing == null) {
            Icon(Icons.Outlined.ChevronRight, null, Modifier.size(17.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
internal fun CompactToggle(
    label: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    icon: ImageVector? = null,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.01f)
            .clickable { onChange(!checked) }
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.width(10.dp))
        } else {
            Spacer(Modifier.width(28.dp))
        }
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Switch(checked = checked, onCheckedChange = null)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PlusHubLauncherCard(
    supporter: SupporterInfoDto?,
    onOpenTab: (String) -> Unit,
) {
    val isPlus = supporter?.plusActive == true
    val isPatron = supporter?.patronActive == true
    val title = if (BuildConfig.ENABLE_OTA) "Кабинет Хранителя" else "Кабинет сообщества"
    val subtitle = when {
        isPlus || isPatron -> "Активен · все разделы открыты"
        BuildConfig.ENABLE_OTA -> "Отдельное меню: оформление, Telegram, аналитика, списки и голосование"
        else -> "Оформление, семейные профили, аналитика, списки и голосование"
    }
    val quickTabs = if (BuildConfig.ENABLE_OTA) {
        listOf(
            "style" to "Оформление и OLED",
            "telegram" to "Telegram и профили",
            "analytics" to "Аналитика и списки",
            "votes" to "Голосование",
        )
    } else {
        listOf(
            "style" to "Оформление и OLED",
            "profiles" to "Семейные профили",
            "analytics" to "Аналитика и списки",
            "votes" to "Голосование",
        )
    }
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.4f)),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Button(
                    onClick = { onOpenTab("style") },
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                ) {
                    Text("Открыть", fontWeight = FontWeight.Bold)
                }
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                quickTabs.forEach { (tabId, label) ->
                    PillChip(
                        selected = false,
                        onClick = { onOpenTab(tabId) },
                        label = label,
                    )
                }
            }
        }
    }
}

@Composable
private fun ThemeSelectorCard(
    isDarkTheme: Boolean,
    onThemeToggle: () -> Unit,
    onOpenPlusStyle: () -> Unit = {},
) {
    val selectedFocusBorder = tvFocusOnColoredBorder()
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    if (isDarkTheme) Icons.Outlined.DarkMode else Icons.Outlined.LightMode,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    "Тема оформления",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant)
                    .padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 40.dp)
                        .tvFocusHighlight(
                            shape = RoundedCornerShape(9.dp),
                            borderColor = if (!isDarkTheme) selectedFocusBorder else MaterialTheme.colorScheme.primary,
                        )
                        .clip(RoundedCornerShape(9.dp))
                        .background(if (!isDarkTheme) MaterialTheme.colorScheme.primary else Color.Transparent)
                        .clickable { if (isDarkTheme) onThemeToggle() }
                        .padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
                        Icon(
                            Icons.Outlined.LightMode,
                            contentDescription = null,
                            modifier = Modifier.size(17.dp),
                            tint = if (!isDarkTheme) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            "Светлая",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = if (!isDarkTheme) FontWeight.Bold else FontWeight.Medium,
                            color = if (!isDarkTheme) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 40.dp)
                        .tvFocusHighlight(
                            shape = RoundedCornerShape(9.dp),
                            borderColor = if (isDarkTheme) selectedFocusBorder else MaterialTheme.colorScheme.primary,
                        )
                        .clip(RoundedCornerShape(9.dp))
                        .background(if (isDarkTheme) MaterialTheme.colorScheme.primary else Color.Transparent)
                        .clickable { if (!isDarkTheme) onThemeToggle() }
                        .padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
                        Icon(
                            Icons.Outlined.DarkMode,
                            contentDescription = null,
                            modifier = Modifier.size(17.dp),
                            tint = if (isDarkTheme) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            "Тёмная",
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = if (isDarkTheme) FontWeight.Bold else FontWeight.Medium,
                            color = if (isDarkTheme) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            TextButton(
                onClick = onOpenPlusStyle,
                modifier = Modifier
                    .fillMaxWidth()
                    .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (BuildConfig.ENABLE_OTA) {
                            "6 палитр, OLED Black и обложка в кабинете Хранителя"
                        } else {
                            "6 палитр, OLED Black и обложка в кабинете сообщества"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(16.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun CommunityIcon(resource: Int, tint: Color = Color.White) {
    Icon(painterResource(resource), contentDescription = null, modifier = Modifier.size(18.dp), tint = tint)
    Spacer(Modifier.width(6.dp))
}

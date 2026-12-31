package com.anipulse.app.ui.profile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import com.anipulse.app.BuildConfig
import com.anipulse.app.ui.common.DonateSupportCard
import com.anipulse.app.ui.common.PillChip
import com.anipulse.app.ui.common.SupporterBadge
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.topSafePadding
import com.anipulse.app.ui.common.tvFocusHighlight

private val PLUS_HUB_TABS = if (BuildConfig.ENABLE_OTA) {
    listOf(
        "style" to "Оформление",
        "telegram" to "Telegram и профили",
        "analytics" to "Аналитика и списки",
        "votes" to "Голосование",
    )
} else {
    listOf(
        "style" to "Оформление",
        "profiles" to "Семейные профили",
        "analytics" to "Аналитика и списки",
        "votes" to "Голосование",
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PlusHubScreen(
    initialTab: String = "style",
    openSupportSettings: Boolean = false,
    onBack: () -> Unit,
    onOpenPlayer: () -> Unit = {},
    viewModel: ProfileViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val isTv = rememberIsTv()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var activeTab by remember(initialTab) {
        val normalized = if (!BuildConfig.ENABLE_OTA && initialTab == "telegram") "profiles" else initialTab
        mutableStateOf(if (PLUS_HUB_TABS.any { it.first == normalized }) normalized else "style")
    }
    var supportOpenRequested by remember(openSupportSettings) { mutableStateOf(openSupportSettings) }
    var authMode by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        viewModel.refreshMe()
        viewModel.refreshWave3Data()
    }
    LaunchedEffect(state.nick) {
        if (state.nick != null) {
            authMode = null
            viewModel.refreshWave3Data()
        }
    }

    // Обновляем статус привязки Telegram / оплаты сразу при возврате из браузера или Telegram
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.onResumeRefresh(force = true)
                viewModel.refreshWave3Data()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Синхронизация после OAuth-входа через Deep Link
    DisposableEffect(context) {
        val receiver = object : android.content.BroadcastReceiver() {
            override fun onReceive(ctx: android.content.Context?, intent: android.content.Intent?) {
                viewModel.syncFromSettings()
                viewModel.refreshMe()
                viewModel.refreshWave3Data()
            }
        }
        androidx.core.content.ContextCompat.registerReceiver(
            context,
            receiver,
            android.content.IntentFilter(com.anipulse.app.MainActivity.ACTION_AUTH_CHANGED),
            androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onDispose { runCatching { context.unregisterReceiver(receiver) } }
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

    val screenTitle = if (BuildConfig.ENABLE_OTA) "Кабинет Хранителя" else "Кабинет сообщества"

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Box(
            modifier = Modifier.fillMaxSize(),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 760.dp)
                    .fillMaxSize()
                    .topSafePadding()
                    .navigationBarsPadding(),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier.tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Назад",
                            tint = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = screenTitle,
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = if (BuildConfig.ENABLE_OTA) {
                                "Оформление, Telegram, профили, аналитика и голосование"
                            } else {
                                "Оформление, профили, аналитика и голосование"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (state.supporter?.active == true) {
                        SupporterBadge(supporter = state.supporter, compact = true)
                    }
                }

                // 4 вкладки кабинета — FlowRow, чтобы все 4 вкладки всегда были видны на телефоне и ТВ
                FlowRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    PLUS_HUB_TABS.forEach { (id, label) ->
                        PillChip(
                            selected = activeTab == id,
                            onClick = { activeTab = id },
                            label = label,
                        )
                    }
                }

                Column(
                    modifier = Modifier
                        .weight(1f)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (state.nick == null && (activeTab == "telegram" || activeTab == "profiles" || activeTab == "analytics")) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(16.dp),
                            color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
                        ) {
                            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    text = "Войдите в аккаунт AniPulse",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = if (BuildConfig.ENABLE_OTA) {
                                        "Привязка Telegram, семейные профили, аналитика, свои подборки и импорт с Shikimori сохраняются на вашем аккаунте AniPulse."
                                    } else {
                                        "Семейные профили, аналитика, свои подборки и импорт с Shikimori сохраняются на вашем аккаунте AniPulse."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Button(
                                    onClick = { authMode = "login" },
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = MaterialTheme.colorScheme.primary,
                                        contentColor = MaterialTheme.colorScheme.onPrimary,
                                    ),
                                    shape = RoundedCornerShape(12.dp),
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                ) {
                                    Text("Войти или зарегистрироваться", fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }

                    when (activeTab) {
                        "style" -> {
                            DonateSupportCard(
                                userId = state.userId,
                                nick = state.nick,
                                supporter = state.supporter,
                                avatarId = state.avatarId,
                                avatarRev = state.avatarRev,
                                openRequested = supportOpenRequested,
                                onConsumeOpenRequest = { supportOpenRequested = false },
                                saveBusy = state.supporterSaveBusy,
                                saveMessage = state.supporterSaveMessage,
                                onUpdateSupporter = { f, h -> viewModel.updateSupporterSettings(frame = f, hideName = h) },
                            )
                            Surface(
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(16.dp),
                                color = MaterialTheme.colorScheme.surface,
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            ) {
                                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                    AccentPaletteSection(
                                        isPlus = state.supporter?.plusActive == true,
                                        isSignedIn = state.nick != null,
                                        onSelectAccent = { accent -> viewModel.updateSupporterSettings(accentTheme = accent) },
                                    )
                                    BannerPresetSection(
                                        supporter = state.supporter,
                                        onSelectBanner = { preset -> viewModel.updateSupporterSettings(bannerPreset = preset) },
                                        onUploadBanner = viewModel::uploadBanner,
                                        uploadBusy = state.supporterSaveBusy,
                                    )
                                }
                            }
                        }

                        "telegram", "profiles" -> {
                            if (state.nick != null) {
                                if (BuildConfig.ENABLE_OTA) {
                                    TelegramLinkProfileCard(
                                        supporter = state.supporter,
                                        deepLink = state.tgDeepLink,
                                        busy = state.tgLinkBusy,
                                        message = state.tgLinkMessage,
                                        onRequestLink = { viewModel.requestTelegramLink(openImmediately = !isTv) },
                                        onUnlink = viewModel::unlinkTelegram,
                                        onTestPush = viewModel::sendTelegramTestPush,
                                        onSavePush = { en, dub ->
                                            viewModel.updateSupporterSettings(tgPushEnabled = en, tgDubFilter = dub)
                                        },
                                    )
                                }
                                FamilyProfilesProfileCard(
                                    profiles = state.familyProfiles.ifEmpty {
                                        listOf(
                                            com.anipulse.app.data.FamilyProfileDto(
                                                id = "main",
                                                name = state.nick.orEmpty().ifBlank { "Основной" },
                                                isDefault = true,
                                            ),
                                        )
                                    },
                                    activeProfileId = state.activeProfileId,
                                    isPlus = state.supporter?.plusActive == true,
                                    busy = state.familyProfileBusy,
                                    message = state.familyProfileMessage,
                                    onSwitch = viewModel::switchFamilyProfile,
                                    onCreate = viewModel::createFamilyProfile,
                                    onDelete = viewModel::deleteFamilyProfile,
                                )
                            }
                        }

                        "analytics" -> {
                            if (state.nick != null) {
                                DeepAnalyticsProfileCard(analytics = state.profileAnalytics)
                                CustomListsProfileCard(
                                    nick = state.nick,
                                    lists = state.customLists,
                                    isPlus = state.supporter?.plusActive == true,
                                    busy = state.customListBusy,
                                    message = state.customListMessage,
                                    onCreate = viewModel::createCustomList,
                                    onDelete = viewModel::deleteCustomList,
                                    onExport = { fmt -> viewModel.exportCollection(context, fmt) },
                                )
                                key(state.userId, state.activeProfileId) {
                                    ShikimoriImportProfileCard(
                                        isPlus = state.supporter?.plusActive == true,
                                        busy = state.shikiImportBusy,
                                        message = state.shikiImportMessage,
                                        onImport = viewModel::importFromShikimori,
                                    )
                                }
                                SavedMomentsProfileCard(
                                    moments = state.moments,
                                    onOpen = { m ->
                                        viewModel.prepareMomentPlayback(m)
                                        onOpenPlayer()
                                    },
                                    onDelete = viewModel::deleteMoment,
                                )
                            }
                        }

                        "votes" -> {
                            FeatureVotingProfileCard(
                                votes = state.featureVotes,
                                isLoggedIn = state.nick != null,
                                busy = state.featureVoteBusy,
                                message = state.featureVoteMessage,
                                onToggleVote = viewModel::toggleFeatureVote,
                            )
                        }
                    }

                    Spacer(Modifier.height(16.dp))
                }
            }
        }
    }
}

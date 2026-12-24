package com.anipulse.app.ui.profile

import com.anipulse.app.ui.common.tvFocusHighlight

import android.view.WindowManager
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.BugReport
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.LightMode
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PlayCircleOutline
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Security
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import com.anipulse.app.ui.common.AVATAR_PRESETS
import com.anipulse.app.ui.common.Avatar
import com.anipulse.app.ui.common.topSafePadding
import kotlinx.coroutines.launch

@Composable
fun ProfileScreen(
    isDarkTheme: Boolean = true,
    onThemeToggle: () -> Unit = {},
    requestedRankings: Boolean? = null,
    onConsumeRequestedRankings: () -> Unit = {},
    requestedSupportSettings: Boolean = false,
    onConsumeRequestedSupportSettings: () -> Unit = {},
    onOpenPlusHub: (tab: String, openSupport: Boolean) -> Unit = { _, _ -> },
    viewModel: ProfileViewModel = androidx.hilt.navigation.compose.hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    var showAchievementsFirst by remember { mutableStateOf(false) }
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

    val authContext = androidx.compose.ui.platform.LocalContext.current
    androidx.compose.runtime.DisposableEffect(authContext) {
        val receiver = object : android.content.BroadcastReceiver() {
            override fun onReceive(context: android.content.Context?, intent: android.content.Intent?) {
                viewModel.syncFromSettings()
                viewModel.refreshLocalStats()
                viewModel.refreshMe()
                viewModel.refreshStatsAndLeaderboard()
            }
        }
        androidx.core.content.ContextCompat.registerReceiver(
            authContext,
            receiver,
            android.content.IntentFilter(com.anipulse.app.MainActivity.ACTION_AUTH_CHANGED),
            androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onDispose { authContext.unregisterReceiver(receiver) }
    }

    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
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
    onOpenPlusHub: (tab: String, openSupport: Boolean) -> Unit,
) {
    var authMode by remember { mutableStateOf<String?>(null) }
    var playerExpanded by remember { mutableStateOf(false) }
    var profileDialog by remember { mutableStateOf<String?>(null) }
    var bugReportOpen by remember { mutableStateOf(false) }
    var deleteAccountConfirm by remember { mutableStateOf(false) }
    var deletePassword by remember { mutableStateOf("") }
    var unlinkProvider by remember { mutableStateOf<String?>(null) }
    var unlinkPassword by remember { mutableStateOf("") }
    var bindEmailDialog by remember { mutableStateOf(false) }
    var bindEmailInput by remember { mutableStateOf("") }
    var bindEmailCode by remember { mutableStateOf("") }
    var bindEmailPassword by remember { mutableStateOf("") }
    var bindEmailShowPass by remember { mutableStateOf(false) }
    var avatarDialog by remember { mutableStateOf(false) }
    var cropBitmap by remember { mutableStateOf<android.graphics.Bitmap?>(null) }
    var selectedLeaderboardNick by remember { mutableStateOf<String?>(null) }
    var aboutExpanded by remember { mutableStateOf(false) }
    var legalExpanded by remember { mutableStateOf(false) }
    var bioDraft by remember(state.bio) { mutableStateOf(state.bio) }
    var genreDraft by remember(state.favoriteGenre) { mutableStateOf(state.favoriteGenre) }
    var verifyCode by remember { mutableStateOf("") }
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val photoPicker = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        uri?.let { picked ->
            avatarDialog = false
            scope.launch(kotlinx.coroutines.Dispatchers.IO) {
                val decoded = decodeSampledBitmap(context, picked, maxDim = 1024)
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                    if (decoded != null) {
                        cropBitmap = decoded
                    } else {
                        android.widget.Toast.makeText(context, "Не удалось открыть изображение", android.widget.Toast.LENGTH_SHORT).show()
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
        AlertDialog(
            onDismissRequest = { avatarDialog = false },
            title = { Text("Выберите аватар") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    AVATAR_PRESETS.indices.chunked(4).forEach { row ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            row.forEach { id ->
                                Box(
                                    Modifier
                                        .clip(CircleShape)
                                        .tvFocusHighlight(CircleShape)
                                        .clickable { viewModel.setAvatar(id); avatarDialog = false },
                                ) { Avatar(id, 54.dp) }
                            }
                        }
                    }
                    if (state.nick != null) TextButton(
                        onClick = {
                            photoPicker.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly))
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) { Text("Выбрать своё изображение") }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = { avatarDialog = false },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Закрыть") }
            },
        )
    }
    cropBitmap?.let { bitmap ->
        AvatarCropDialog(bitmap, onDismiss = { cropBitmap = null }) { bytes ->
            viewModel.uploadAvatar(bytes)
            cropBitmap = null
        }
    }
    if (profileDialog == "account") {
        Dialog(onDismissRequest = { profileDialog = null }) {
            SecureDialogWindow()
            Surface(
                color = MaterialTheme.colorScheme.surface,
                shape = RoundedCornerShape(22.dp),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Avatar(
                        state.avatarId,
                        72.dp,
                        nick = state.nick,
                        rev = state.avatarRev,
                        accountId = state.userId,
                        supporterFrame = state.supporter?.frame,
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(state.nick.orEmpty(), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text(state.email.orEmpty(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.height(16.dp))
                    Text(
                        "Сервисы входа",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(6.dp))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("yandex" to "Яндекс", "vk" to "VK").forEach { (provider, label) ->
                            val isLinked = provider in state.linked
                            OutlinedButton(
                                onClick = {
                                    profileDialog = null
                                    if (!isLinked) {
                                        viewModel.createOAuthLinkCode {
                                            openOAuth(context, provider, it, onStart = viewModel::markOAuthStarted)
                                        }
                                    } else {
                                        unlinkPassword = ""
                                        viewModel.clearAuthError()
                                        unlinkProvider = provider
                                    }
                                },
                                modifier = Modifier.weight(1f).height(42.dp).tvFocusHighlight(RoundedCornerShape(10.dp)),
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                                shape = RoundedCornerShape(10.dp),
                            ) {
                                Text(
                                    if (isLinked) "Отвязать $label" else "Привязать $label",
                                    style = MaterialTheme.typography.labelMedium,
                                    maxLines = 1,
                                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                    val isSocialAccount = state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true)
                    if (isSocialAccount) {
                        Spacer(Modifier.height(10.dp))
                        OutlinedButton(
                            onClick = {
                                profileDialog = null
                                bindEmailCode = ""
                                bindEmailPassword = ""
                                viewModel.resetBindEmailState()
                                bindEmailDialog = true
                            },
                            modifier = Modifier.fillMaxWidth().height(44.dp).tvFocusHighlight(RoundedCornerShape(10.dp)),
                            shape = RoundedCornerShape(10.dp),
                        ) {
                            Text("Добавить почту и пароль", maxLines = 1)
                        }
                    }
                    Spacer(Modifier.height(18.dp))
                    OutlinedButton(
                        onClick = { viewModel.logout(); profileDialog = null },
                        modifier = Modifier.fillMaxWidth().height(48.dp).tvFocusHighlight(RoundedCornerShape(12.dp)),
                        colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                        shape = RoundedCornerShape(12.dp),
                    ) { Text("Выйти из аккаунта") }
                    Spacer(Modifier.height(8.dp))
                    OutlinedButton(
                        onClick = { viewModel.logoutAllDevices(); profileDialog = null },
                        modifier = Modifier.fillMaxWidth().height(46.dp).tvFocusHighlight(RoundedCornerShape(12.dp)),
                        shape = RoundedCornerShape(12.dp),
                    ) { Text("Выйти на всех устройствах") }
                    TextButton(
                        onClick = {
                            profileDialog = null
                            deletePassword = ""
                            viewModel.clearAuthError()
                            deleteAccountConfirm = true
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) {
                        Text("Удалить аккаунт и данные", color = MaterialTheme.colorScheme.error)
                    }
                    TextButton(
                        onClick = { profileDialog = null },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) { Text("Отмена") }
                }
            }
        }
    }
    if (bugReportOpen) {
        BugReportDialog(
            busy = state.bugReportBusy,
            error = state.bugReportError,
            sent = state.bugReportSent,
            defaultContact = state.email.orEmpty(),
            onDismiss = { bugReportOpen = false; viewModel.clearBugReport() },
            onSend = viewModel::sendBugReport,
        )
    }
    if (bindEmailDialog) {
        AlertDialog(
            onDismissRequest = {
                if (!state.bindEmailBusy) {
                    bindEmailDialog = false
                    viewModel.resetBindEmailState()
                }
            },
            title = { Text("Добавить почту и пароль") },
            text = {
                SecureDialogWindow()
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        "Привязка Яндекс или VK сохранится. После подтверждения можно входить на ТВ и сайте по почте и паролю.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (!state.bindEmailCodeSent) {
                        OutlinedTextField(
                            value = bindEmailInput,
                            onValueChange = { bindEmailInput = it },
                            label = { Text("Почта") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    } else {
                        Text(
                            "Код отправлен на ${bindEmailInput.trim()} (действует 15 минут).",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        OutlinedTextField(
                            value = bindEmailCode,
                            onValueChange = { bindEmailCode = it.filter(Char::isDigit).take(6) },
                            label = { Text("6-значный код") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = bindEmailPassword,
                            onValueChange = { bindEmailPassword = it },
                            label = { Text("Пароль (от 8 символов)") },
                            singleLine = true,
                            visualTransformation = if (bindEmailShowPass) {
                                androidx.compose.ui.text.input.VisualTransformation.None
                            } else {
                                androidx.compose.ui.text.input.PasswordVisualTransformation()
                            },
                            trailingIcon = {
                                TextButton(onClick = { bindEmailShowPass = !bindEmailShowPass }) {
                                    Text(if (bindEmailShowPass) "Скрыть" else "Показать", style = MaterialTheme.typography.labelSmall)
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    state.bindEmailError?.let { err ->
                        Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                    state.bindEmailSuccess?.let { msg ->
                        Text(msg, style = MaterialTheme.typography.bodySmall, color = Color(0xFF10B981))
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !state.bindEmailBusy && if (!state.bindEmailCodeSent) {
                        bindEmailInput.isNotBlank()
                    } else {
                        bindEmailCode.length == 6 && bindEmailPassword.length >= 8
                    },
                    onClick = {
                        if (!state.bindEmailCodeSent) {
                            viewModel.requestBindEmail(bindEmailInput)
                        } else {
                            viewModel.confirmBindEmail(bindEmailInput, bindEmailCode, bindEmailPassword) {
                                bindEmailDialog = false
                                bindEmailCode = ""
                                bindEmailPassword = ""
                            }
                        }
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                ) {
                    Text(
                        when {
                            state.bindEmailBusy -> "Подождите…"
                            !state.bindEmailCodeSent -> "Получить код"
                            else -> "Сохранить"
                        },
                    )
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !state.bindEmailBusy,
                    onClick = {
                        bindEmailDialog = false
                        viewModel.resetBindEmailState()
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Закрыть") }
            },
        )
    }
    if (deleteAccountConfirm) {
        val requiresPassword = !(state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true))
        AlertDialog(
            onDismissRequest = {
                if (!state.authBusy) {
                    deleteAccountConfirm = false
                    deletePassword = ""
                    viewModel.clearAuthError()
                }
            },
            title = { Text("Удалить аккаунт?") },
            text = {
                SecureDialogWindow()
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Будут удалены профиль, аватар, сообщения, комментарии, оценки и связи с друзьями. Это действие нельзя отменить.")
                    if (requiresPassword) {
                        OutlinedTextField(
                            value = deletePassword,
                            onValueChange = { deletePassword = it },
                            label = { Text("Пароль аккаунта") },
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    state.authError?.let { err ->
                        Text(err, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !state.authBusy && (!requiresPassword || deletePassword.isNotBlank()),
                    onClick = {
                        viewModel.deleteAccount(deletePassword.takeIf { requiresPassword }) {
                            deleteAccountConfirm = false
                            deletePassword = ""
                        }
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) {
                    Text(if (state.authBusy) "Удаление…" else "Удалить навсегда", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !state.authBusy,
                    onClick = {
                        deleteAccountConfirm = false
                        deletePassword = ""
                        viewModel.clearAuthError()
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            },
        )
    }
    unlinkProvider?.let { provider ->
        val label = if (provider == "yandex") "Яндекс" else "VK"
        val requiresPassword = !(state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true))
        AlertDialog(
            onDismissRequest = {
                if (!state.authBusy) {
                    unlinkProvider = null
                    unlinkPassword = ""
                    viewModel.clearAuthError()
                }
            },
            title = { Text("Отвязать $label?") },
            text = {
                SecureDialogWindow()
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Вход через $label для этого аккаунта будет отключён.")
                    if (requiresPassword) {
                        OutlinedTextField(
                            value = unlinkPassword,
                            onValueChange = { unlinkPassword = it },
                            label = { Text("Пароль аккаунта") },
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    state.authError?.let { err ->
                        Text(err, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !state.authBusy && (!requiresPassword || unlinkPassword.isNotBlank()),
                    onClick = {
                        viewModel.unlinkOAuth(provider, unlinkPassword.takeIf { requiresPassword }) {
                            unlinkProvider = null
                            unlinkPassword = ""
                        }
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) {
                    Text(if (state.authBusy) "Отвязка…" else "Отвязать", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(
                    enabled = !state.authBusy,
                    onClick = {
                        unlinkProvider = null
                        unlinkPassword = ""
                        viewModel.clearAuthError()
                    },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            },
        )
    }
    profileDialog?.takeIf { it != "account" }?.let { dialog ->
        AlertDialog(
            onDismissRequest = { profileDialog = null },
            title = { Text(when (dialog) { "account" -> "Аккаунт"; "privacy" -> "Конфиденциальность"; else -> "Справка и поддержка" }) },
            text = {
                Text(when (dialog) {
                    "account" -> "${state.nick.orEmpty()}\n${state.email.orEmpty()}"
                    "privacy" -> "Данные аккаунта используются только для синхронизации профиля, списка, оценок и комментариев."
                    else -> "Если возникла проблема, отправьте сообщение через пункт «Сообщить о баге» в настройках приложения."
                })
            },
            confirmButton = {
                if (dialog == "account" && state.nick != null) {
                    TextButton(
                        onClick = { viewModel.logout(); profileDialog = null },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) { Text("Выйти", color = MaterialTheme.colorScheme.error) }
                } else TextButton(
                    onClick = { profileDialog = null },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Понятно") }
            },
            dismissButton = {
                if (dialog == "account") TextButton(
                    onClick = { profileDialog = null },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            },
        )
    }
    val hoursValue = if (state.nick != null && state.rankedWatchHours != null) {
        state.rankedWatchHours
    } else {
        state.watchTimeMs / 3_600_000.0
    }
    val formattedHours = formatCompactHours(hoursValue)
    val adaptive = com.anipulse.app.ui.common.rememberAdaptiveLayout()
    val isTv = com.anipulse.app.ui.common.rememberIsTv()
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
    Column(
        Modifier.fillMaxHeight().widthIn(max = adaptive.readableMaxWidth).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 10.dp),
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
                                .border(2.dp, com.anipulse.app.ui.theme.AniPulseTokens.Violet, CircleShape)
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
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                    )
                    com.anipulse.app.ui.common.SupporterBadge(state.supporter, compact = true)
                }
                if (state.nick != null) {
                    val isSocialEmail = state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true)
                    Text(state.email.orEmpty(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (state.emailVerified && !isSocialEmail && !state.email.isNullOrBlank()) {
                        Text(
                            "Почта подтверждена",
                            style = MaterialTheme.typography.labelSmall,
                            color = Color(0xFF10B981),
                            fontWeight = FontWeight.Medium,
                        )
                    }
                } else {
                    Text("Просмотр и «Моё» работают без входа", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Surface(color = Color(0x33FF4D8D), shape = RoundedCornerShape(6.dp)) {
                    Text(
                        "AniPulse ${com.anipulse.app.BuildConfig.VERSION_NAME}",
                        Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                        color = Color(0xFFFF4D8D),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        if (state.nick != null && !state.emailVerified) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = MaterialTheme.colorScheme.surface,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, Color(0xFFFFB300).copy(alpha = 0.55f)),
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        "Подтвердите почту",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFFFFB300),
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
                            modifier = Modifier.weight(1f),
                        )
                        Button(
                            onClick = { viewModel.verifyEmail(verifyCode) },
                            enabled = !state.verifyBusy && verifyCode.length >= 4,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            shape = RoundedCornerShape(12.dp),
                        ) { Text(if (state.verifyBusy) "…" else "OK", fontWeight = FontWeight.Bold) }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        state.verifyMessage?.let { msg ->
                            Text(msg, style = MaterialTheme.typography.labelSmall, color = Color(0xFFFFB300), modifier = Modifier.weight(1f))
                        } ?: Spacer(Modifier.weight(1f))
                        TextButton(
                            onClick = viewModel::resendVerificationCode,
                            enabled = !state.verifyBusy && state.resendCooldownSec == 0,
                        ) {
                            Text(if (state.resendCooldownSec > 0) "Повтор через ${state.resendCooldownSec}с" else "Отправить ещё раз")
                        }
                    }
                }
            }
        }

        Surface(
            color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Row(Modifier.fillMaxWidth().height(72.dp), verticalAlignment = Alignment.CenterVertically) {
                ReferenceStat(Modifier.weight(1f), "${state.watchingTitles}", "Смотрю")
                ReferenceStat(Modifier.weight(1f), "${state.plannedTitles}", "В планах")
                ReferenceStat(Modifier.weight(1f), "${state.completedTitles}", "Просмотрено")
                ReferenceStat(Modifier.weight(1f), formattedHours, "Часов")
            }
        }

        // Карточка Ранга, прогресс-бара и Таблицы лидеров
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, Color(0xFFFF4D8D).copy(alpha = 0.35f)),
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
                        com.anipulse.app.ui.common.AnimeRankIcon(level = state.level)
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
                                "$n ${com.anipulse.app.ui.common.pluralRu(n, "серия просмотрена", "серии просмотрены", "серий просмотрено")}"
                            }
                            Text(
                                text = rankText,
                                style = MaterialTheme.typography.bodySmall,
                                color = Color(0xFFFFB300),
                            )
                        }
                    }
                    Button(
                        onClick = { viewModel.toggleLeaderboard(true) },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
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
                com.anipulse.app.ui.common.RankProgressBar(
                    episodesWatched = state.rankedEpisodes ?: state.watchedEpisodes,
                    currentLevelMin = state.currentLevelMin,
                    nextTarget = state.nextTarget,
                    streakDays = state.streakDays,
                    bestStreakDays = state.bestStreakDays,
                )
            }
        }

        // Витрина достижений (редкости + прогресс-бары)
        com.anipulse.app.ui.common.AchievementsShowcaseCard(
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
            com.anipulse.app.ui.common.UserCardSheet(
                nick = targetNick,
                gateway = viewModel.gatewayApi,
                token = viewModel.currentToken(),
                onDismiss = { selectedLeaderboardNick = null },
            )
        }

        // Компактный вход в отдельное меню «Кабинет Хранителя»
        PlusHubLauncherCard(
            supporter = state.supporter,
            onOpenTab = { tab -> onOpenPlusHub(tab, false) },
        )

        // Блок сообщества Telegram
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, Color(0xFF0288D1).copy(alpha = 0.4f)),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        painterResource(com.anipulse.app.R.drawable.approved_telegram),
                        contentDescription = null,
                        modifier = Modifier.size(20.dp),
                        tint = Color(0xFF38BDF8),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "Сообщества AniPulse",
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
                OutlinedButton(
                    onClick = { openUrl(context, "https://t.me/Anipulsetv") },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp)
                        .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = Color(0xFF0288D1).copy(alpha = 0.14f),
                        contentColor = MaterialTheme.colorScheme.onSurface,
                    ),
                    border = BorderStroke(1.dp, Color(0xFF38BDF8).copy(alpha = 0.35f)),
                    shape = RoundedCornerShape(12.dp),
                ) {
                    CommunityIcon(com.anipulse.app.R.drawable.approved_telegram, tint = Color(0xFF38BDF8))
                    Text("Telegram канал и чат", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = { openUrl(context, "https://vk.ru/anipulsetv_ru") },
                        modifier = Modifier
                            .weight(1f)
                            .height(40.dp)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = Color(0xFF2787F5).copy(alpha = 0.12f),
                            contentColor = MaterialTheme.colorScheme.onSurface,
                        ),
                        border = BorderStroke(1.dp, Color(0xFF2787F5).copy(alpha = 0.35f)),
                        shape = RoundedCornerShape(12.dp),
                    ) {
                        CommunityIcon(com.anipulse.app.R.drawable.approved_vk, tint = Color(0xFF60A5FA))
                        Text("ВКонтакте", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                    }
                    if (!isTv) {
                        OutlinedButton(
                            onClick = { openUrl(context, "https://www.youtube.com/@AniPulseTvRu") },
                            modifier = Modifier
                                .weight(1f)
                                .height(40.dp),
                            colors = ButtonDefaults.outlinedButtonColors(
                                containerColor = Color(0xFFD9304F).copy(alpha = 0.12f),
                                contentColor = MaterialTheme.colorScheme.onSurface,
                            ),
                            border = BorderStroke(1.dp, Color(0xFFD9304F).copy(alpha = 0.35f)),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            CommunityIcon(com.anipulse.app.R.drawable.approved_youtube, tint = Color(0xFFFB7185))
                            Text("YouTube", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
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
                CompactToggle("Чёткость Anime4K (OpenGL)", state.anime4kEnabled, viewModel::setAnime4kEnabled)
                if (!isTv) {
                    CompactToggle("Скачивать только по Wi-Fi", state.downloadWifiOnly, viewModel::setDownloadWifiOnly)
                }
                Column(Modifier.fillMaxWidth().padding(start = 40.dp, end = 12.dp, top = 4.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Перевод по умолчанию", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("voice" to "Озвучка", "sub" to "Субтитры").forEach { (key, label) ->
                            com.anipulse.app.ui.common.PillChip(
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
                            com.anipulse.app.ui.common.PillChip(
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
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = genreDraft,
                            onValueChange = { genreDraft = it.take(40) },
                            label = { Text("Любимый жанр", maxLines = 1) },
                            placeholder = { Text("Например: Сёнен, Фэнтези") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            state.profileSaveMessage?.let { msg ->
                                Text(msg, style = MaterialTheme.typography.labelSmall, color = Color(0xFFFF4D8D))
                            } ?: Spacer(Modifier.width(1.dp))
                            Button(
                                onClick = { viewModel.saveProfileInfo(bioDraft, genreDraft) },
                                enabled = !state.profileSaveBusy,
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
                    openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/privacy")
                })
                ReferenceRow(Icons.Outlined.Security, "Согласие на обработку ПДн", indented = true, onClick = {
                    openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/personal-data-consent")
                })
                ReferenceRow(Icons.Outlined.Info, "Пользовательское соглашение", indented = true, onClick = {
                    openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/terms")
                })
                ReferenceRow(Icons.Outlined.Info, "Правила рекомендаций", indented = true, onClick = {
                    openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/recommendations-rules")
                })
                ReferenceRow(Icons.Outlined.Security, "Правила сообщества", indented = true, onClick = {
                    openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/community-rules")
                })
                ReferenceRow(Icons.Outlined.Security, "Правообладателям", indented = true, onClick = {
                    openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/rightholders")
                })
            }
            if (com.anipulse.app.store.StoreReviewHelper.showRateInStoreAction) {
                TextButton(onClick = { com.anipulse.app.ui.common.openExternalUrl(context, com.anipulse.app.store.StoreReviewHelper.storeListingUrl) },
                    modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    CommunityIcon(com.anipulse.app.R.drawable.approved_rustore, tint = Color.Unspecified)
                    Text("Оценить в RuStore")
                }
            }
            ReferenceRow(Icons.Outlined.Info, "Версия приложения", com.anipulse.app.BuildConfig.VERSION_NAME)
        }
        if (state.nick == null) {
            Button(
                onClick = { authMode = "register" },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                colors = androidx.compose.material3.ButtonDefaults.buttonColors(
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
private fun AvatarCropDialog(
    bitmap: android.graphics.Bitmap,
    onDismiss: () -> Unit,
    onCrop: (ByteArray) -> Unit,
) {
    var horizontal by remember { mutableFloatStateOf(.5f) }
    var vertical by remember { mutableFloatStateOf(.5f) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var saving by remember { mutableStateOf(false) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    Dialog(onDismissRequest = { if (!saving) onDismiss() }) {
        Surface(
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(22.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Область аватара", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text("Перемещайте фото и масштабируйте двумя пальцами", color = MaterialTheme.colorScheme.onSurfaceVariant)
                Box(
                    Modifier.fillMaxWidth().height(290.dp).clip(RoundedCornerShape(16.dp)).background(Color.Black)
                        .pointerInput(Unit) {
                            detectTransformGestures { _, pan, gestureZoom, _ ->
                                zoom = (zoom * gestureZoom).coerceIn(1f, 4f)
                                horizontal = (horizontal - pan.x / (size.width * zoom)).coerceIn(0f, 1f)
                                vertical = (vertical - pan.y / (size.height * zoom)).coerceIn(0f, 1f)
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Image(
                        bitmap.asImageBitmap(),
                        contentDescription = null,
                        contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().graphicsLayer {
                            scaleX = zoom
                            scaleY = zoom
                            translationX = (.5f - horizontal) * 180f * zoom
                            translationY = (.5f - vertical) * 180f * zoom
                        },
                    )
                    Box(Modifier.size(250.dp).clip(CircleShape).border(3.dp, Color.White, CircleShape))
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TextButton(
                        onClick = onDismiss,
                        enabled = !saving,
                        modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(10.dp)),
                    ) { Text("Отмена") }
                    Button(
                        enabled = !saving,
                        onClick = {
                            saving = true
                            val snapZoom = zoom
                            val snapH = horizontal
                            val snapV = vertical
                            scope.launch(kotlinx.coroutines.Dispatchers.IO) {
                                val bytes = runCatching {
                                    val side = (minOf(bitmap.width, bitmap.height) / snapZoom).toInt().coerceAtLeast(1)
                                    val left = ((bitmap.width - side) * snapH).toInt().coerceIn(0, (bitmap.width - side).coerceAtLeast(0))
                                    val top = ((bitmap.height - side) * snapV).toInt().coerceIn(0, (bitmap.height - side).coerceAtLeast(0))
                                    val cropped = android.graphics.Bitmap.createBitmap(bitmap, left, top, side, side)
                                    val scaled = try {
                                        android.graphics.Bitmap.createScaledBitmap(cropped, 256, 256, true)
                                    } finally {
                                        if (cropped !== bitmap) cropped.recycle()
                                    }
                                    try {
                                        val output = java.io.ByteArrayOutputStream()
                                        scaled.compress(android.graphics.Bitmap.CompressFormat.JPEG, 88, output)
                                        output.toByteArray()
                                    } finally {
                                        if (scaled !== bitmap) scaled.recycle()
                                    }
                                }.getOrNull()
                                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                                    saving = false
                                    if (bytes != null) onCrop(bytes) else onDismiss()
                                }
                            }
                        },
                        modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(10.dp)),
                    ) { Text(if (saving) "Сохранение…" else "Сохранить") }
                }
            }
        }
    }
}

private fun decodeSampledBitmap(
    context: android.content.Context,
    uri: android.net.Uri,
    maxDim: Int,
): android.graphics.Bitmap? = runCatching {
    val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use {
        android.graphics.BitmapFactory.decodeStream(it, null, bounds)
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    var w = bounds.outWidth
    var h = bounds.outHeight
    while (w / 2 >= maxDim && h / 2 >= maxDim) {
        sample *= 2
        w /= 2
        h /= 2
    }
    val opts = android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }
    context.contentResolver.openInputStream(uri)?.use {
        android.graphics.BitmapFactory.decodeStream(it, null, opts)
    }
}.getOrNull()

@Composable private fun ReferenceStat(modifier: Modifier, value: String, label: String) {
    Column(modifier.padding(horizontal = 2.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        Text(
            label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
    }
}

@Composable private fun ReferenceGroup(content: @Composable ColumnScope.() -> Unit) {
    Surface(
        Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(content = content)
    }
}

@Composable private fun ReferenceRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    trailing: String? = null,
    expanded: Boolean? = null,
    indented: Boolean = false,
    onClick: () -> Unit = {},
) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(if (indented) 42.dp else 48.dp)
            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.01f)
            .clickable(onClick = onClick)
            .padding(start = if (indented) 26.dp else 12.dp, end = 12.dp),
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

@Composable private fun CompactToggle(
    label: String,
    checked: Boolean,
    onChange: (Boolean) -> Unit,
    icon: androidx.compose.ui.graphics.vector.ImageVector? = null,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .height(48.dp)
            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.01f)
            .clickable { onChange(!checked) }
            .padding(horizontal = 12.dp),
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

@Composable
private fun BugReportDialog(
    busy: Boolean,
    error: String?,
    sent: Boolean,
    defaultContact: String,
    onDismiss: () -> Unit,
    onSend: (String, String) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    var contact by remember { mutableStateOf(defaultContact) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Сообщить о баге") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (sent) {
                    Text("Спасибо! Отчёт отправлен.", style = MaterialTheme.typography.bodyMedium)
                } else {
                    OutlinedTextField(
                        value = text,
                        onValueChange = { text = it.take(2000) },
                        label = { Text("Что пошло не так?") },
                        minLines = 3,
                        maxLines = 6,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = contact,
                        onValueChange = { contact = it },
                        label = { Text("Почта для ответа (необязательно)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    if (busy) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(Modifier.size(18.dp))
                            Text("Отправляем…", Modifier.padding(start = 10.dp), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (!sent) {
                TextButton(
                    enabled = !busy,
                    onClick = { onSend(text, contact) },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отправить") }
            } else {
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Готово") }
            }
        },
        dismissButton = {
            if (!sent) TextButton(
                onClick = onDismiss,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Отмена") }
        },
    )
}

/** Открыть OAuth-вход; linkCode — одноразовый код, bearer-токен в URL не передаётся. */
private fun openUrl(ctx: android.content.Context, url: String) {
    runCatching {
        ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url)))
    }.onFailure {
        android.widget.Toast.makeText(ctx, "Не найден браузер для открытия ссылки", android.widget.Toast.LENGTH_SHORT).show()
    }
}

private fun openOAuth(
    ctx: android.content.Context,
    provider: String,
    linkCode: String?,
    legalAccepted: Boolean = false,
    onStart: () -> Unit = {},
) {
    val state = when {
        linkCode != null -> "link.$linkCode"
        legalAccepted -> "consent.2026-07-22"
        else -> ""
    }
    val uri = android.net.Uri.parse(
        "${com.anipulse.app.data.Api.activeOrigin()}/alapi/auth/$provider" + if (state.isNotEmpty()) "?state=" + android.net.Uri.encode(state) else ""
    )
    runCatching {
        onStart()
        ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, uri))
    }.onFailure {
        android.widget.Toast.makeText(ctx, "Не найден браузер для входа", android.widget.Toast.LENGTH_SHORT).show()
    }
}

@Composable
private fun SecureDialogWindow() {
    val view = LocalView.current
    SideEffect {
        view.filterTouchesWhenObscured = true
        val dialogWindow = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        dialogWindow.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        dialogWindow.decorView.filterTouchesWhenObscured = true
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            runCatching { dialogWindow.setHideOverlayWindows(true) }
        }
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun PlusHubLauncherCard(
    supporter: com.anipulse.app.data.SupporterInfoDto?,
    onOpenTab: (String) -> Unit,
) {
    val isPlus = supporter?.plusActive == true
    val isPatron = supporter?.patronActive == true
    val title = if (com.anipulse.app.BuildConfig.ENABLE_OTA) "Кабинет Хранителя" else "Кабинет сообщества"
    val subtitle = when {
        isPlus || isPatron -> "Активен · все разделы открыты"
        com.anipulse.app.BuildConfig.ENABLE_OTA -> "Отдельное меню: оформление, Telegram, аналитика, списки и голосование"
        else -> "Оформление, Telegram, семейные профили, аналитика и голосование"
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
            androidx.compose.foundation.layout.FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                listOf(
                    "style" to "Оформление и OLED",
                    "telegram" to "Telegram и профили",
                    "analytics" to "Аналитика и списки",
                    "votes" to "Голосование",
                ).forEach { (tabId, label) ->
                    com.anipulse.app.ui.common.PillChip(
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
                    tint = Color(0xFFFF4D8D),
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
                // Светлая
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(40.dp)
                        .tvFocusHighlight(
                            shape = RoundedCornerShape(9.dp),
                            borderColor = if (!isDarkTheme) Color.White else Color(0xFFFF4D8D),
                        )
                        .clip(RoundedCornerShape(9.dp))
                        .background(
                            if (!isDarkTheme) MaterialTheme.colorScheme.primary else Color.Transparent
                        )
                        .clickable { if (isDarkTheme) onThemeToggle() },
                    contentAlignment = Alignment.Center,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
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

                // Тёмная
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .height(40.dp)
                        .tvFocusHighlight(
                            shape = RoundedCornerShape(9.dp),
                            borderColor = if (isDarkTheme) Color.White else MaterialTheme.colorScheme.primary,
                        )
                        .clip(RoundedCornerShape(9.dp))
                        .background(
                            if (isDarkTheme) MaterialTheme.colorScheme.primary else Color.Transparent
                        )
                        .clickable { if (!isDarkTheme) onThemeToggle() },
                    contentAlignment = Alignment.Center,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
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
                Text(
                    text = if (com.anipulse.app.BuildConfig.ENABLE_OTA) {
                        "6 палитр, OLED Black и обложка → в кабинете Хранителя"
                    } else {
                        "6 палитр, OLED Black и обложка → в кабинете сообщества"
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun AdminAnalyticsCard(
    value: com.anipulse.app.data.AdminAnalytics?,
    loading: Boolean,
    onRefresh: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.BarChart, null, tint = Color(0xFFFF4D8D))
                Text(
                    "Статистика AniPulse",
                    Modifier.padding(start = 9.dp).weight(1f),
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                TextButton(
                    onClick = onRefresh,
                    enabled = !loading,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Обновить") }
            }
            if (loading && value == null) {
                Box(Modifier.fillMaxWidth().height(52.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Color(0xFFFF4D8D)) }
            } else if (value != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    AdminMetric("${value.online}", "Онлайн")
                    AdminMetric("${value.today.active}", "Сегодня")
                    AdminMetric("${value.last7Days.active}", "7 дней")
                    AdminMetric("${value.last30Days.active}", "30 дней")
                }
                Text(
                    "Онлайн сейчас: приложение ${value.onlineAndroid} · сайт ${value.onlineWeb}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "Первые запуски: ${value.totalInstalls} · Скачивания APK: ${value.totalDownloads} · Аккаунты: ${value.registeredUsers}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "За неделю: ${value.last7Days.averageSessionMinutes} мин. в среднем · приложение ${value.last7Days.android} · сайт ${value.last7Days.web}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (value.versions.isNotEmpty()) {
                    val versionsSummary = value.versions.entries
                        .sortedByDescending { it.value }
                        .take(5)
                        .joinToString(" · ") { "${it.key}: ${it.value}" }
                    Text(
                        "Версии (30 дн.): $versionsSummary",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (value.sources.isNotEmpty()) {
                    val sourcesSummary = value.sources.entries
                        .sortedByDescending { it.value }
                        .take(6)
                        .joinToString(" · ") { (k, v) -> "${formatAnalyticsSource(k)}: $v" }
                    Text(
                        "Источники (30 дн.): $sourcesSummary",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (value.deviceTypes.isNotEmpty()) {
                    val devicesSummary = value.deviceTypes.entries
                        .sortedByDescending { it.value }
                        .joinToString(" · ") { (k, v) -> "${formatAnalyticsDevice(k)}: $v" }
                    Text(
                        "Устройства (30 дн.): $devicesSummary",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Text("Статистика временно недоступна", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

private fun formatAnalyticsSource(key: String): String = when (key) {
    "rustore", "rustore_store" -> "RuStore"
    "yandex_tv" -> "Яндекс ТВ"
    "telegram" -> "Telegram"
    "4pda" -> "4PDA"
    "browser_apk" -> "APK браузер"
    "direct_apk" -> "Direct APK"
    "yandex" -> "Яндекс"
    "google" -> "Google"
    "vk" -> "VK"
    "youtube" -> "YouTube"
    "tiktok" -> "TikTok"
    "direct" -> "Прямые"
    else -> key
}

private fun formatAnalyticsDevice(key: String): String = when (key) {
    "phone" -> "Телефон"
    "tablet" -> "Планшет"
    "tv" -> "Android TV"
    "web_mobile" -> "Веб (моб.)"
    "web_desktop" -> "Веб (ПК)"
    else -> key
}

@Composable
private fun AdminMetric(value: String, label: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, fontWeight = FontWeight.Bold, color = Color(0xFFFF4D8D))
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun AdminSupporterCard(
    busy: Boolean,
    message: String?,
    error: String?,
    onGrant: (String, Int) -> Unit,
    onRevoke: (String) -> Unit,
) {
    var nick by remember { mutableStateOf("") }
    var days by remember { mutableStateOf(30) }
    val presets = listOf(30, 90, 180, 365)

    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, Color(0xFFF59E0B).copy(alpha = 0.35f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                text = "Статус «Хранитель» по нику",
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = "Ручная выдача или отзыв статуса (если перевод прошёл без метки аккаунта).",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = nick,
                onValueChange = { if (it.length <= 24) nick = it },
                label = { Text("Ник пользователя") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                presets.forEach { preset ->
                    com.anipulse.app.ui.common.PillChip(
                        selected = days == preset,
                        onClick = { days = preset },
                        label = "$preset дн.",
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = { onGrant(nick, days) },
                    enabled = !busy && nick.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                ) {
                    Text("Выдать на $days дн.", fontWeight = FontWeight.Bold)
                }
                OutlinedButton(
                    onClick = { onRevoke(nick) },
                    enabled = !busy && nick.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, Color(0xFFEF4444).copy(alpha = 0.45f)),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                ) {
                    Text("Отозвать", color = Color(0xFFEF4444))
                }
            }
            message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color(0xFF10B981)) }
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color(0xFFEF4444)) }
        }
    }
}

@Composable
private fun AdminAnnouncementCard(
    active: com.anipulse.app.data.AnnouncementDto?,
    busy: Boolean,
    message: String?,
    error: String?,
    onPublish: (title: String, body: String, audience: String, action: String, actionLabel: String, actionUrl: String, sendPush: Boolean, ttlDays: Int) -> Unit,
    onClear: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    var title by remember { mutableStateOf("") }
    var body by remember { mutableStateOf("") }
    var audience by remember { mutableStateOf("all") }
    var action by remember { mutableStateOf("keeper_telegram") }
    var actionLabel by remember { mutableStateOf("") }
    var actionUrl by remember { mutableStateOf("") }
    var sendPush by remember { mutableStateOf(true) }
    var ttlDays by remember { mutableStateOf(7) }

    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth().clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("Объявления и пуши с VPS", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
                    Text(
                        active?.title?.let { "Активно: $it" } ?: "Нет активного объявления",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Icon(
                    if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (expanded) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { if (it.length <= 120) title = it },
                    label = { Text("Заголовок", maxLines = 1) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = body,
                    onValueChange = { if (it.length <= 400) body = it },
                    label = { Text("Текст объявления", maxLines = 1) },
                    maxLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(
                        "all" to "Всем",
                        "keepers" to "Хранителям",
                        "keepers_no_tg" to "Без TG",
                        "non_keepers" to "Без статуса",
                    ).forEach { (id, lbl) ->
                        com.anipulse.app.ui.common.PillChip(selected = audience == id, onClick = { audience = id }, label = lbl)
                    }
                }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(
                        "none" to "Без кнопки",
                        "keeper_hub" to "Кабинет",
                        "keeper_telegram" to "Привязка TG",
                        "support" to "Поддержка",
                        "url" to "Ссылка",
                    ).forEach { (id, lbl) ->
                        com.anipulse.app.ui.common.PillChip(selected = action == id, onClick = { action = id }, label = lbl)
                    }
                }
                if (action != "none") {
                    OutlinedTextField(
                        value = actionLabel,
                        onValueChange = { if (it.length <= 40) actionLabel = it },
                        label = { Text("Подпись кнопки (опц.)", maxLines = 1) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (action == "url") {
                    OutlinedTextField(
                        value = actionUrl,
                        onValueChange = { if (it.length <= 240) actionUrl = it },
                        label = { Text("HTTPS ссылка (anipulsetv.ru / t.me / vk.ru)", maxLines = 1) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(3, 7, 14, 30).forEach { d ->
                        com.anipulse.app.ui.common.PillChip(selected = ttlDays == d, onClick = { ttlDays = d }, label = "$d дн.")
                    }
                }
                CompactToggle("Пуш в шторку Android", sendPush, { sendPush = it })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { onPublish(title, body, audience, action, actionLabel, actionUrl, sendPush, ttlDays) },
                        enabled = !busy && title.trim().length >= 2 && body.trim().length >= 2,
                        shape = RoundedCornerShape(10.dp),
                    ) { Text("Опубликовать", fontWeight = FontWeight.Bold) }
                    if (active != null) {
                        OutlinedButton(
                            onClick = onClear,
                            enabled = !busy,
                            shape = RoundedCornerShape(10.dp),
                        ) { Text("Снять") }
                    }
                }
                message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color(0xFF10B981)) }
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color(0xFFEF4444)) }
            }
        }
    }
}

@Composable
internal fun AuthDialog(
    mode: String,
    busy: Boolean,
    error: String?,
    resetCodeSent: Boolean,
    onDismiss: () -> Unit,
    onLogin: (String, String) -> Unit,
    onRegister: (String, String, String, String) -> Unit,
    onForgot: (String) -> Unit,
    onReset: (String, String, String) -> Unit,
    onOAuthStart: () -> Unit,
    tvQrCode: String? = null,
    tvQrUrl: String? = null,
    tvQrBusy: Boolean = false,
    tvQrError: String? = null,
    onStartTvQr: () -> Unit = {},
    onCancelTvQr: () -> Unit = {},
    onClearError: () -> Unit = {},
) {
    var nick by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var login by remember { mutableStateOf("") }
    var pw by remember { mutableStateOf("") }
    var pw2 by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var showPassword by remember { mutableStateOf(false) }
    var showPassword2 by remember { mutableStateOf(false) }
    var acceptedTerms by remember { mutableStateOf(false) }
    var privacyConsent by remember { mutableStateOf(false) }
    var step by remember(mode) { mutableStateOf(mode) } // "login" | "register" | "forgot"
    var tvQrMode by remember { mutableStateOf(false) }
    val isRegister = step == "register"
    val isForgot = step == "forgot"

    val context = androidx.compose.ui.platform.LocalContext.current
    val focusManager = LocalFocusManager.current
    val isTv = com.anipulse.app.ui.common.rememberIsTv()
    val scrollState = rememberScrollState()

    androidx.compose.runtime.DisposableEffect(Unit) {
        onDispose { onCancelTvQr() }
    }

    val dismissDialog: () -> Unit = {
        onCancelTvQr()
        onDismiss()
    }

    val submitPrimary: () -> Unit = {
        if (!busy) {
            when {
                isForgot && !resetCodeSent -> if (email.isNotBlank()) onForgot(email)
                isForgot -> if (code.isNotBlank() && pw.isNotBlank()) onReset(email, code, pw)
                isRegister -> if (acceptedTerms && privacyConsent && nick.isNotBlank() && email.isNotBlank() && pw.isNotBlank() && pw2.isNotBlank()) {
                    onRegister(nick, email, pw, pw2)
                }
                else -> if (login.isNotBlank() && pw.isNotBlank()) onLogin(login, pw)
            }
        }
    }

    Dialog(
        onDismissRequest = dismissDialog,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        SecureDialogWindow()
        Box(
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background.copy(alpha = 0.95f))
                .topSafePadding()
                .imePadding(),
        ) {
            IconButton(
                onClick = dismissDialog,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(horizontal = 12.dp, vertical = 8.dp)
                    .tvFocusHighlight(CircleShape, scaleFocused = 1.05f),
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = "Назад",
                    tint = MaterialTheme.colorScheme.onBackground,
                )
            }
        Surface(
            modifier = Modifier
                .align(Alignment.Center)
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = if (isTv) 14.dp else 24.dp),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            tonalElevation = 0.dp,
        ) {
            Column(
                Modifier
                    .verticalScroll(scrollState)
                    .padding(if (isTv) 18.dp else 22.dp),
                verticalArrangement = Arrangement.spacedBy(if (isTv) 9.dp else 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (!isTv) {
                    Image(
                        painter = painterResource(com.anipulse.app.R.drawable.anipulse_ap),
                        contentDescription = "AniPulse",
                        modifier = Modifier.size(64.dp).clip(RoundedCornerShape(18.dp)),
                    )
                }
                if (isTv && !isForgot && tvQrMode) {
                    Text(
                        text = "Вход на ТВ по QR",
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "Отсканируйте QR телефоном или откройте anipulsetv.ru/tv — там доступен вход через Яндекс, VK и почту.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                    if (tvQrBusy) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.padding(vertical = 16.dp),
                        ) {
                            CircularProgressIndicator(Modifier.size(20.dp))
                            Text("Создаём код входа…", style = MaterialTheme.typography.bodySmall)
                        }
                    } else if (!tvQrUrl.isNullOrBlank() && !tvQrCode.isNullOrBlank()) {
                        com.anipulse.app.ui.common.QrCodeImage(content = tvQrUrl, size = 168.dp)
                        val spacedCode = if (tvQrCode.length == 6) {
                            "${tvQrCode.substring(0, 3)} ${tvQrCode.substring(3)}"
                        } else {
                            tvQrCode
                        }
                        Text(
                            text = spacedCode,
                            style = MaterialTheme.typography.headlineMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.primary,
                            letterSpacing = 4.sp,
                        )
                        Text(
                            text = "anipulsetv.ru/tv",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    tvQrError?.let { err ->
                        Text(
                            text = err,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall,
                            textAlign = TextAlign.Center,
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Button(
                            onClick = onStartTvQr,
                            enabled = !tvQrBusy,
                            modifier = Modifier
                                .weight(1f)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                        ) { Text("Обновить код", fontWeight = FontWeight.Bold) }
                        OutlinedButton(
                            onClick = {
                                tvQrMode = false
                                onCancelTvQr()
                            },
                            modifier = Modifier
                                .weight(1f)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            Text(
                                text = "Ввести почту и пароль",
                                textAlign = TextAlign.Center,
                                maxLines = 2,
                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                            )
                        }
                    }
                    TextButton(
                        onClick = dismissDialog,
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    ) { Text("Отмена") }
                } else {
                Text(
                    if (isRegister) "Создать аккаунт" else if (isForgot) "Восстановление пароля" else "Вход",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                )
                if (isTv && !isForgot) {
                    OutlinedButton(
                        onClick = {
                            tvQrMode = true
                            onClearError()
                            onStartTvQr()
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.65f)),
                    ) {
                        Text(
                            text = "Войти по QR с телефона (Яндекс / VK)",
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
                if (isForgot) {
                    OutlinedTextField(
                        value = email,
                        onValueChange = { email = it },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        label = { Text("Почта аккаунта") },
                        singleLine = true,
                        enabled = !resetCodeSent,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Email,
                            imeAction = if (resetCodeSent) ImeAction.Next else ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(
                            onNext = { focusManager.moveFocus(FocusDirection.Down) },
                            onDone = { submitPrimary() },
                        ),
                        shape = RoundedCornerShape(12.dp),
                    )
                    if (resetCodeSent) {
                        Text("Код отправлен на почту (проверьте и папку «Спам»).", style = MaterialTheme.typography.bodySmall)
                        OutlinedTextField(
                            value = code,
                            onValueChange = { code = it },
                            modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            label = { Text("Код из письма") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, autoCorrectEnabled = false, imeAction = ImeAction.Next),
                            keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                            shape = RoundedCornerShape(12.dp),
                        )
                        OutlinedTextField(
                            value = pw,
                            onValueChange = { pw = it },
                            modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            label = { Text("Новый пароль") },
                            singleLine = true,
                            shape = RoundedCornerShape(12.dp),
                            visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
                            trailingIcon = {
                                TextButton(
                                    onClick = { showPassword = !showPassword },
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                                ) {
                                    Text(if (showPassword) "Скрыть" else "Показать", style = MaterialTheme.typography.labelSmall)
                                }
                            },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { submitPrimary() }),
                        )
                    }
                } else if (isRegister) {
                    OutlinedTextField(
                        value = nick,
                        onValueChange = { nick = it },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        label = { Text("Ник") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                        keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                        shape = RoundedCornerShape(12.dp),
                    )
                    OutlinedTextField(
                        value = email,
                        onValueChange = { email = it },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        label = { Text("Почта") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                        keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                        shape = RoundedCornerShape(12.dp),
                    )
                } else {
                    OutlinedTextField(
                        value = login,
                        onValueChange = { login = it },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        label = { Text("Ник или почта") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                        keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                        shape = RoundedCornerShape(12.dp),
                    )
                }
                if (!isForgot) {
                    OutlinedTextField(
                        value = pw,
                        onValueChange = { pw = it },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        label = { Text("Пароль") },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = {
                            TextButton(
                                onClick = { showPassword = !showPassword },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                            ) {
                                Text(if (showPassword) "Скрыть" else "Показать", style = MaterialTheme.typography.labelSmall)
                            }
                        },
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                            imeAction = if (isRegister) ImeAction.Next else ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(
                            onNext = { focusManager.moveFocus(FocusDirection.Down) },
                            onDone = { submitPrimary() },
                        ),
                    )
                }
                if (isRegister) {
                    OutlinedTextField(
                        value = pw2,
                        onValueChange = { pw2 = it },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        label = { Text("Подтверждение пароля") },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        visualTransformation = if (showPassword2) VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = {
                            TextButton(
                                onClick = { showPassword2 = !showPassword2 },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                            ) {
                                Text(if (showPassword2) "Скрыть" else "Показать", style = MaterialTheme.typography.labelSmall)
                            }
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Done),
                        keyboardActions = KeyboardActions(onDone = { submitPrimary() }),
                    )
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { acceptedTerms = !acceptedTerms }
                            .padding(vertical = 2.dp, horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        androidx.compose.material3.Checkbox(
                            checked = acceptedTerms,
                            onCheckedChange = null,
                        )
                        Text(
                            "Принимаю пользовательское соглашение и правила сообщества",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f).padding(start = 8.dp),
                        )
                        if (!isTv) {
                            TextButton(onClick = { openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/terms") }) {
                                Text("Текст", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { privacyConsent = !privacyConsent }
                            .padding(vertical = 2.dp, horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        androidx.compose.material3.Checkbox(
                            checked = privacyConsent,
                            onCheckedChange = null,
                        )
                        Text(
                            "Отдельно соглашаюсь на обработку персональных данных",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.weight(1f).padding(start = 8.dp),
                        )
                        if (!isTv) {
                            TextButton(onClick = { openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/personal-data-consent") }) {
                                Text("Текст", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
                if (step == "login") {
                    Text(
                        "Забыли пароль?",
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier
                            .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f)
                            .clip(RoundedCornerShape(8.dp))
                            .clickable {
                                step = "forgot"
                                pw = ""
                                showPassword = false
                                onClearError()
                            }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                    if (!isTv) {
                        Text(
                            "Для входа через VK/Яндекс подтвердите документы ниже",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { acceptedTerms = !acceptedTerms }
                                .padding(vertical = 2.dp, horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            androidx.compose.material3.Checkbox(checked = acceptedTerms, onCheckedChange = null)
                            Text(
                                "Принимаю пользовательское соглашение",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f).padding(start = 8.dp),
                            )
                            TextButton(onClick = { openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/terms") }) {
                                Text("Текст", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { privacyConsent = !privacyConsent }
                                .padding(vertical = 2.dp, horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            androidx.compose.material3.Checkbox(checked = privacyConsent, onCheckedChange = null)
                            Text(
                                "Соглашаюсь на обработку персональных данных",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f).padding(start = 8.dp),
                            )
                            TextButton(onClick = { openUrl(context, "${com.anipulse.app.data.Api.activeOrigin()}/personal-data-consent") }) {
                                Text("Текст", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                if (busy) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(18.dp))
                        Text("Подождите…", Modifier.padding(start = 10.dp), style = MaterialTheme.typography.bodySmall)
                    }
                }
                val primaryEnabled = !busy && when {
                    isRegister -> acceptedTerms && privacyConsent
                    else -> true
                }
                Button(
                    enabled = primaryEnabled,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(50.dp)
                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f),
                    shape = RoundedCornerShape(12.dp),
                    colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                    ),
                    onClick = {
                        when {
                            isForgot && !resetCodeSent -> onForgot(email)
                            isForgot -> onReset(email, code, pw)
                            isRegister -> onRegister(nick, email, pw, pw2)
                            else -> onLogin(login, pw)
                        }
                    },
                ) { Text(if (isRegister) "Зарегистрироваться" else if (isForgot) { if (resetCodeSent) "Сменить пароль" else "Отправить код" } else "Войти", fontWeight = FontWeight.Bold) }
                if (isForgot) {
                    TextButton(
                        onClick = {
                            step = "login"
                            code = ""
                            pw = ""
                            showPassword = false
                            onClearError()
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    ) { Text("← Ко входу") }
                } else {
                    TextButton(
                        onClick = {
                            step = if (isRegister) "login" else "register"
                            pw2 = ""
                            showPassword2 = false
                            onClearError()
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    ) {
                        Text(if (isRegister) "Уже есть аккаунт? Войти" else "Нет аккаунта? Регистрация")
                    }
                }
                if (!isForgot && !isTv) {
                    Text("или войти через", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        val socialEnabled = acceptedTerms && privacyConsent
                        SocialButton(
                            Modifier
                                .weight(1f)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f)
                                .clickable(enabled = socialEnabled) {
                                    openOAuth(context, "yandex", null, legalAccepted = acceptedTerms && privacyConsent, onStart = onOAuthStart)
                                }, "Яндекс", "Я", Color(0xFFFC3F1D)
                        )
                        SocialButton(
                            Modifier
                                .weight(1f)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f)
                                .clickable(enabled = socialEnabled) {
                                    openOAuth(context, "vk", null, legalAccepted = acceptedTerms && privacyConsent, onStart = onOAuthStart)
                                }, "VK", "VK", Color(0xFF0077FF)
                        )
                    }
                } else if (!isForgot && isTv) {
                    Text(
                        "Вход через Яндекс и VK доступен по QR с телефона. Документы: anipulsetv.ru/terms",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                }
                TextButton(
                    onClick = dismissDialog,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                ) { Text("Отмена") }
                }
            }
        }
        }
    }
}

@Composable
private fun StatCard(modifier: Modifier, value: String, label: String, icon: androidx.compose.ui.graphics.vector.ImageVector) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 2.dp,
    ) {
        Box(Modifier.padding(16.dp)) {
            Column(Modifier.padding(end = 28.dp)) {
                Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Icon(
                icon,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(24.dp).align(Alignment.TopEnd)
            )
        }
    }
}

@Composable
private fun ProfileStat(modifier: Modifier, value: String, label: String) {
    Column(modifier.padding(horizontal = 3.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1)
        Spacer(Modifier.height(4.dp))
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
    }
}

@Composable
private fun SocialButton(
    modifier: Modifier,
    label: String,
    badge: String? = null,       // текст иконки-бейджа: "VK" / "Я"
    badgeColor: Color = Color.Transparent,
    linked: Boolean = false,
) {
    Surface(modifier = modifier.clip(RoundedCornerShape(12.dp)), color = MaterialTheme.colorScheme.surfaceVariant) {
        Row(
            Modifier.fillMaxWidth().padding(vertical = 10.dp, horizontal = 8.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (badge != null) {
                Box(
                    Modifier.size(24.dp).clip(androidx.compose.foundation.shape.CircleShape).background(badgeColor),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        badge,
                        color = Color.White,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Spacer(Modifier.width(8.dp))
            }
            Text(
                if (linked) "$label ✓" else label,
                style = MaterialTheme.typography.labelLarge,
                color = if (linked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun SettingRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        Switch(checked = checked, onCheckedChange = onChange)
    }
}


@Composable
private fun CommunityIcon(resource: Int, tint: Color = Color.White) {
    Icon(painterResource(resource), contentDescription = null, modifier = Modifier.size(18.dp), tint = tint)
    Spacer(Modifier.width(6.dp))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LeaderboardDialog(
    state: ProfileState,
    onDismiss: () -> Unit,
    onPeriodChange: (String) -> Unit = {},
    onRetry: () -> Unit = {},
    onUserClick: (String) -> Unit = {},
    showAchievementsFirst: Boolean = false,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val periods = listOf("week" to "За неделю", "month" to "За 30 дней", "all" to "За всё время")
    val isWide = com.anipulse.app.ui.common.rememberAdaptiveLayout().widthClass != com.anipulse.app.ui.common.WidthClass.COMPACT
    var showAchievements by remember(showAchievementsFirst) { mutableStateOf(showAchievementsFirst) }
    val period = periods.find { it.first == state.leaderboardPeriod }?.second.orEmpty()
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, sheetMaxWidth = if (isWide) 960.dp else 640.dp,
        containerColor = MaterialTheme.colorScheme.background, contentColor = MaterialTheme.colorScheme.onBackground) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.9f).padding(horizontal = 12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { showAchievements = false }, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    Text("Рейтинг зрителей", color = if (!showAchievements) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                }
                TextButton(onClick = { showAchievements = true }, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    Text("Достижения", color = if (showAchievements) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                }
                Spacer(Modifier.weight(1f))
                IconButton(onClick = onDismiss, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    Icon(Icons.Filled.Close, contentDescription = "Закрыть")
                }
            }
            if (showAchievements) {
                LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        com.anipulse.app.ui.common.AchievementsShowcaseCard(achievements = state.achievements,
                            unlockedCount = state.achievementsUnlocked, totalCount = state.achievementsTotal)
                    }
                }
            } else {
                Text("Рейтинг зрителей", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Text("Порядок по числу просмотренных серий", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                // Предупреждение о плановом сбросе таблицы лидеров при переходе на новую систему подсчёта.
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = com.anipulse.app.ui.theme.AniPulseTokens.RatingGold.copy(alpha = 0.12f),
                    border = androidx.compose.foundation.BorderStroke(
                        1.dp,
                        com.anipulse.app.ui.theme.AniPulseTokens.RatingGold.copy(alpha = 0.38f),
                    ),
                ) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            "Обновление системы рейтинга",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = com.anipulse.app.ui.theme.AniPulseTokens.RatingGold,
                        )
                        Text(
                            "Таблица рейтинга зрителей будет сброшена из-за изменения системы подсчёта. История просмотров, списки «Моё» и достижения сохранятся.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    periods.forEach { (id, label) ->
                        val shape = RoundedCornerShape(8.dp)
                        val selected = state.leaderboardPeriod == id
                        Surface(Modifier.weight(1f).tvFocusHighlight(shape).clip(shape).clickable { onPeriodChange(id) },
                            shape = shape, color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface) {
                            Text(label, Modifier.padding(vertical = 12.dp), textAlign = TextAlign.Center,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface)
                        }
                    }
                }
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        if (!isWide) item { LeaderboardPersonal(state, period) { showAchievements = true } }
                        if (state.leaderboardBusy) {
                            item { CircularProgressIndicator(Modifier.padding(12.dp)) }
                        } else if (state.leaderboardError != null) {
                            item {
                                Column(
                                    Modifier.fillMaxWidth().padding(vertical = 12.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        state.leaderboardError,
                                        color = MaterialTheme.colorScheme.error,
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                    OutlinedButton(
                                        onClick = onRetry,
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                                    ) { Text("Повторить") }
                                }
                            }
                        } else {
                            if (state.leaderboard.isEmpty()) {
                                item {
                                    Text("За выбранный период пока нет просмотров.", Modifier.padding(vertical = 12.dp))
                                }
                            } else {
                                item {
                                    RankingColumns("Место", "Зритель", "Серии", "Часы", "Тайтлы")
                                }
                                items(state.leaderboard, key = { "${it.rank}_${it.userId}" }) { entry ->
                                    val shape = RoundedCornerShape(8.dp)
                                    Surface(Modifier.fillMaxWidth().tvFocusHighlight(shape).clip(shape).clickable { onUserClick(entry.nick) },
                                        shape = shape, color = if (entry.rank == 1) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface) {
                                        RankingColumns(
                                            rank = entry.rank.toString(),
                                            name = entry.nick,
                                            episodes = entry.episodesWatched.toString(),
                                            hours = formatWatchHours(entry.watchHours),
                                            completed = entry.completedTitles.toString(),
                                            entry = entry,
                                            isMe = entry.userId == state.userId && state.userId > 0L,
                                        )
                                    }
                                }
                                if (state.totalParticipants > 0) {
                                    item {
                                        Text(
                                            "Всего активных зрителей: ${state.totalParticipants}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.padding(top = 8.dp),
                                        )
                                    }
                                }
                            }
                            item { LeaderboardRankScale() }
                        }
                    }
                    if (isWide) Column(Modifier.width(220.dp).verticalScroll(rememberScrollState())) {
                        LeaderboardPersonal(state, period) { showAchievements = true }
                    }
                }
            }
        }
    }
}

@Composable
private fun RankingColumns(rank: String, name: String, episodes: String, hours: String, completed: String,
    entry: com.anipulse.app.data.LeaderboardEntry? = null, isMe: Boolean = false) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = if (entry == null) 5.dp else 9.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(rank, Modifier.width(42.dp), style = MaterialTheme.typography.labelSmall,
            fontWeight = if (entry != null) FontWeight.Bold else FontWeight.Normal, maxLines = 1)
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (entry != null) {
                val frame = entry.supporter?.takeIf { it.active }?.frame?.takeIf { it.isNotBlank() && it != "none" }
                Avatar(
                    id = entry.avatar,
                    size = 28.dp,
                    nick = entry.nick,
                    rev = entry.avatarRev,
                    accountId = entry.userId,
                    supporterFrame = frame,
                )
            }
            Column(Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Text(
                        if (isMe) "$name · Вы" else name,
                        modifier = Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.labelMedium,
                        maxLines = 1,
                        overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                    )
                    com.anipulse.app.ui.common.SupporterBadge(entry?.supporter, compact = true)
                }
                if (entry != null) Text(
                    entry.levelTitle + if (entry.streakDays >= 2) " · ${entry.streakDays} дн. подряд" else "",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                )
            }
        }
        listOf(episodes, hours, completed).forEach {
            Text(it, Modifier.width(42.dp), textAlign = TextAlign.End, maxLines = 1, style = MaterialTheme.typography.labelSmall)
        }
    }
}

private fun formatWatchHours(hours: Double): String {
    val safe = hours.coerceAtLeast(0.0)
    val rounded = kotlin.math.round(safe * 10.0) / 10.0
    return if (rounded == rounded.toLong().toDouble()) {
        rounded.toLong().toString()
    } else {
        String.format(java.util.Locale.US, "%.1f", rounded)
    }
}

private fun formatCompactHours(hours: Double): String {
    val safe = hours.coerceAtLeast(0.0)
    return if (safe >= 1000.0) {
        String.format(java.util.Locale.US, "%.1fK", safe / 1000.0)
    } else {
        formatWatchHours(safe)
    }
}

@Composable
private fun LeaderboardPersonal(state: ProfileState, period: String, onAchievements: () -> Unit) {
    Surface(Modifier.fillMaxWidth().padding(bottom = 5.dp), color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Ваш результат", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            val personal = state.leaderboardMyRank
            if (state.nick == null) {
                Text(
                    "Войдите в аккаунт, чтобы участвовать в общем рейтинге зрителей.",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else if (personal != null && !state.leaderboardBusy) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    com.anipulse.app.ui.common.AnimeRankIcon(level = personal.level, boxSize = 38.dp, iconSize = 34.dp)
                    Column {
                        Text(if (personal.rank > 0) "${personal.rank}-е место" else "Вне рейтинга", style = MaterialTheme.typography.titleLarge)
                        Text(period, style = MaterialTheme.typography.labelSmall)
                    }
                }
                val epLabel = com.anipulse.app.ui.common.pluralRu(personal.episodesWatched, "серия", "серии", "серий")
                Text(
                    "${personal.episodesWatched} $epLabel · ${formatWatchHours(personal.watchHours)} ч · ${personal.completedTitles} завершено",
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            if (state.achievementsTotal > 0) {
                Text("${state.achievementsUnlocked} из ${state.achievementsTotal} достижений", style = MaterialTheme.typography.labelSmall)
                LinearProgressIndicator(progress = { (state.achievementsUnlocked.toFloat() / state.achievementsTotal).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth())
            }
            TextButton(onClick = onAchievements, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) { Text("Мои достижения") }
        }
    }
}

@Composable
private fun LeaderboardRankScale() {
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text("Шкала рангов", style = MaterialTheme.typography.titleSmall)
        listOf("Новичок" to 0, "Любитель" to 10, "Анимешник" to 50, "Отаку" to 150, "Сенсей" to 300, "Легенда" to 500)
            .forEachIndexed { index, (name, threshold) ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    com.anipulse.app.ui.common.AnimeRankIcon(level = index + 1, boxSize = 25.dp, iconSize = 20.dp)
                    Text("$name · $threshold+ серий", style = MaterialTheme.typography.labelSmall)
                }
            }
    }
}

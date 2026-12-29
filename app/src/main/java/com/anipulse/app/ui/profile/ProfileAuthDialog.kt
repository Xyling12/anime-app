package com.anipulse.app.ui.profile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anipulse.app.R
import com.anipulse.app.data.Api
import com.anipulse.app.ui.common.QrCodeImage
import com.anipulse.app.ui.common.SecureDialogWindow
import com.anipulse.app.ui.common.openExternalUrl
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.topSafePadding
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.tvFocusOnColoredBorder
import kotlinx.coroutines.launch

private val ALLOWED_OAUTH_PROVIDERS = setOf("yandex", "vk")

/** Открыть OAuth-вход; linkCode — одноразовый код, bearer-токен в URL не передаётся. */
internal fun openOAuth(
    ctx: Context,
    provider: String,
    linkCode: String?,
    legalAccepted: Boolean = false,
    onStart: () -> Unit = {},
) {
    val cleanProvider = provider.trim().lowercase()
    if (cleanProvider !in ALLOWED_OAUTH_PROVIDERS) {
        Toast.makeText(ctx, "Неподдерживаемый сервис входа", Toast.LENGTH_SHORT).show()
        return
    }
    val state = when {
        linkCode != null -> "link.$linkCode"
        legalAccepted -> "consent.2026-07-22"
        else -> ""
    }
    val url = "${Api.activeOrigin()}/alapi/auth/$cleanProvider" +
        if (state.isNotEmpty()) "?state=" + Uri.encode(state) else ""
    runCatching {
        onStart()
        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    }.onFailure {
        Toast.makeText(ctx, "Не найден браузер для входа", Toast.LENGTH_SHORT).show()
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
    val isTv = rememberIsTv()
    var nick by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var login by rememberSaveable { mutableStateOf("") }
    var acceptedTerms by rememberSaveable { mutableStateOf(false) }
    var privacyConsent by rememberSaveable { mutableStateOf(false) }
    var step by rememberSaveable(mode) { mutableStateOf(mode) }
    var pw by remember { mutableStateOf("") }
    var pw2 by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var showPassword by remember { mutableStateOf(false) }
    var showPassword2 by remember { mutableStateOf(false) }
    var localError by remember { mutableStateOf<String?>(null) }

    val isRegister = step == "register"
    val isForgot = step == "forgot"

    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val scrollState = rememberScrollState()
    val firstFocus = remember { FocusRequester() }
    val coloredFocusBorder = tvFocusOnColoredBorder()

    // На Android TV сразу запускаем QR-вход при открытии окна (поддерживает Яндекс, VK и почту);
    // при переходе к восстановлению пароля останавливаем опрос QR-кода.
    LaunchedEffect(isTv, isForgot) {
        if (isTv && !isForgot) {
            if (tvQrCode == null && !tvQrBusy && tvQrError == null) {
                onStartTvQr()
            }
        } else if (isForgot) {
            onCancelTvQr()
        }
    }
    LaunchedEffect(isTv, step, resetCodeSent) {
        if (isTv) {
            withFrameNanos {}
            runCatching { firstFocus.requestFocus() }
        }
    }

    DisposableEffect(Unit) {
        onDispose { onCancelTvQr() }
    }

    val dismissDialog: () -> Unit = {
        onCancelTvQr()
        onDismiss()
    }

    val submitPrimary: () -> Unit = {
        if (!busy) {
            localError = null
            when {
                isForgot && !resetCodeSent -> {
                    if (email.isBlank()) localError = "Укажите почту аккаунта"
                    else onForgot(email)
                }
                isForgot -> {
                    when {
                        code.isBlank() -> localError = "Введите код из письма"
                        pw.isBlank() -> localError = "Введите новый пароль"
                        else -> onReset(email, code, pw)
                    }
                }
                isRegister -> {
                    when {
                        nick.isBlank() -> localError = "Укажите ник"
                        email.isBlank() -> localError = "Укажите почту"
                        pw.isBlank() -> localError = "Придумайте пароль (от 8 символов)"
                        pw != pw2 -> localError = "Пароли не совпадают"
                        !acceptedTerms || !privacyConsent ->
                            localError = "Подтвердите пользовательское соглашение и согласие на обработку ПДн"
                        else -> onRegister(nick, email, pw, pw2)
                    }
                }
                else -> {
                    when {
                        login.isBlank() -> localError = "Укажите ник или почту"
                        pw.isBlank() -> localError = "Введите пароль"
                        else -> onLogin(login, pw)
                    }
                }
            }
        }
    }

    val displayedError = localError ?: error

    Dialog(
        onDismissRequest = dismissDialog,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        SecureDialogWindow(flagSecure = true)
        Box(
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background.copy(alpha = 0.95f))
                .topSafePadding()
                .imePadding(),
        ) {
            if (isTv && !isForgot) {
                // Широкая 2-колоночная карточка для Android TV (помещается в 540dp без прокрутки).
                Surface(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .widthIn(max = 860.dp)
                        .heightIn(max = 540.dp)
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp, vertical = 10.dp),
                    shape = RoundedCornerShape(22.dp),
                    color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    tonalElevation = 0.dp,
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            IconButton(
                                onClick = dismissDialog,
                                modifier = Modifier
                                    .focusRequester(firstFocus)
                                    .tvFocusHighlight(CircleShape, scaleFocused = 1.05f),
                            ) {
                                Icon(
                                    Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = "Назад",
                                    tint = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            Text(
                                text = if (isRegister) "Создать аккаунт AniPulse" else "Вход в AniPulse",
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            TextButton(
                                onClick = {
                                    step = if (isRegister) "login" else "register"
                                    pw2 = ""
                                    showPassword2 = false
                                    localError = null
                                    onClearError()
                                },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            ) {
                                Text(if (isRegister) "Уже есть аккаунт? Войти" else "Нет аккаунта? Регистрация")
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
                            horizontalArrangement = Arrangement.spacedBy(18.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            // Левая колонка: QR-вход с телефона (Яндекс / VK / почта)
                            Column(
                                modifier = Modifier.weight(1f),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = "Быстрый вход с телефона",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = "Вход и регистрация через Яндекс, VK или почту — отсканируйте QR телефоном (anipulsetv.ru/tv). Добавить логин и пароль к аккаунту Яндекса/VK можно на телефоне в Профиле → «Добавить почту и пароль».",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                )
                                when {
                                    tvQrBusy -> {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            modifier = Modifier.padding(vertical = 24.dp),
                                        ) {
                                            CircularProgressIndicator(Modifier.size(22.dp))
                                            Text("Создаём код входа…", style = MaterialTheme.typography.bodySmall)
                                        }
                                    }
                                    !tvQrUrl.isNullOrBlank() && !tvQrCode.isNullOrBlank() -> {
                                        QrCodeImage(content = tvQrUrl, size = 148.dp)
                                        val spacedCode = if (tvQrCode.length == 6) {
                                            "${tvQrCode.substring(0, 3)} ${tvQrCode.substring(3)}"
                                        } else {
                                            tvQrCode
                                        }
                                        Text(
                                            text = spacedCode,
                                            style = MaterialTheme.typography.headlineSmall,
                                            fontWeight = FontWeight.Bold,
                                            color = MaterialTheme.colorScheme.primary,
                                            letterSpacing = 4.sp,
                                        )
                                    }
                                }
                                tvQrError?.let { err ->
                                    Text(
                                        text = err,
                                        color = MaterialTheme.colorScheme.error,
                                        style = MaterialTheme.typography.bodySmall,
                                        textAlign = TextAlign.Center,
                                    )
                                }
                                OutlinedButton(
                                    onClick = onStartTvQr,
                                    enabled = !tvQrBusy,
                                    modifier = Modifier
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f),
                                    shape = RoundedCornerShape(12.dp),
                                ) {
                                    Text("Обновить QR-код", fontWeight = FontWeight.SemiBold)
                                }
                            }

                            VerticalDivider(
                                modifier = Modifier.fillMaxHeight(0.85f),
                                color = MaterialTheme.colorScheme.outlineVariant,
                            )

                            // Правая колонка: компактная форма входа / регистрации по почте и паролю
                            Column(
                                modifier = Modifier
                                    .weight(1.15f)
                                    .verticalScroll(scrollState),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = if (isRegister) "Регистрация по почте (листайте ↓ до кнопки)" else "Вход по почте и паролю",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold,
                                )
                                if (isRegister) {
                                    OutlinedTextField(
                                        value = nick,
                                        onValueChange = { nick = it; localError = null },
                                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                        label = { Text("Ник") },
                                        singleLine = true,
                                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                                        keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                                        shape = RoundedCornerShape(12.dp),
                                    )
                                    OutlinedTextField(
                                        value = email,
                                        onValueChange = { email = it; localError = null },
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
                                        onValueChange = { login = it; localError = null },
                                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                        label = { Text("Ник или почта") },
                                        singleLine = true,
                                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                                        keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                                        shape = RoundedCornerShape(12.dp),
                                    )
                                }
                                OutlinedTextField(
                                    value = pw,
                                    onValueChange = { pw = it; localError = null },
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
                                if (isRegister) {
                                    OutlinedTextField(
                                        value = pw2,
                                        onValueChange = { pw2 = it; localError = null },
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
                                        keyboardOptions = KeyboardOptions(
                                            keyboardType = KeyboardType.Password,
                                            autoCorrectEnabled = false,
                                            imeAction = ImeAction.Next,
                                        ),
                                        keyboardActions = KeyboardActions(
                                            onNext = { focusManager.moveFocus(FocusDirection.Down) },
                                        ),
                                    )
                                    ConsentCheckboxRow(
                                        checked = acceptedTerms,
                                        label = "Принимаю соглашение и правила (anipulsetv.ru/terms)",
                                        onToggle = { acceptedTerms = !acceptedTerms; localError = null },
                                        onOpenDoc = null,
                                    )
                                    ConsentCheckboxRow(
                                        checked = privacyConsent,
                                        label = "Соглашаюсь на обработку ПДн (anipulsetv.ru/personal-data-consent)",
                                        onToggle = { privacyConsent = !privacyConsent; localError = null },
                                        onOpenDoc = null,
                                    )
                                } else {
                                    TextButton(
                                        onClick = {
                                            onCancelTvQr()
                                            step = "forgot"
                                            pw = ""
                                            showPassword = false
                                            localError = null
                                            onClearError()
                                        },
                                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                                    ) {
                                        Text("Забыли пароль?", style = MaterialTheme.typography.labelMedium)
                                    }
                                }
                                displayedError?.let {
                                    Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                                }
                                if (busy) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        CircularProgressIndicator(Modifier.size(18.dp))
                                        Text("Подождите…", Modifier.padding(start = 10.dp), style = MaterialTheme.typography.bodySmall)
                                    }
                                }
                                // На Android TV оставляем кнопку фокусируемой, чтобы D-pad не упирался в недоступный элемент;
                                // при невыбранных чекбоксах submitPrimary() покажет понятную ошибку.
                                Button(
                                    enabled = !busy,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 46.dp)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f, borderColor = coloredFocusBorder),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = MaterialTheme.colorScheme.primary,
                                        contentColor = MaterialTheme.colorScheme.onPrimary,
                                    ),
                                    onClick = submitPrimary,
                                ) {
                                    Text(
                                        if (isRegister) "Зарегистрироваться" else "Войти",
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                        }
                    }
                }
            } else {
                // Мобильный диалог (или восстановление пароля на ТВ)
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
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            IconButton(
                                onClick = dismissDialog,
                                modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1.05f),
                            ) {
                                Icon(
                                    Icons.AutoMirrored.Filled.ArrowBack,
                                    contentDescription = "Назад",
                                    tint = MaterialTheme.colorScheme.onSurface,
                                )
                            }
                            Text(
                                text = when {
                                    isRegister -> "Создать аккаунт"
                                    isForgot -> "Восстановление пароля"
                                    else -> "Вход"
                                },
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        if (!isTv && !isForgot) {
                            Image(
                                painter = painterResource(R.drawable.anipulse_ap),
                                contentDescription = "AniPulse",
                                modifier = Modifier.size(56.dp).clip(RoundedCornerShape(16.dp)),
                            )
                        }

                        if (isForgot) {
                            OutlinedTextField(
                                value = email,
                                onValueChange = { email = it; localError = null },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .then(if (!resetCodeSent) Modifier.focusRequester(firstFocus) else Modifier)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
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
                                    onValueChange = { code = it; localError = null },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .focusRequester(firstFocus)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                    label = { Text("Код из письма") },
                                    singleLine = true,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, autoCorrectEnabled = false, imeAction = ImeAction.Next),
                                    keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                                    shape = RoundedCornerShape(12.dp),
                                )
                                OutlinedTextField(
                                    value = pw,
                                    onValueChange = { pw = it; localError = null },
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
                                onValueChange = { nick = it; localError = null },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .focusRequester(firstFocus)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                label = { Text("Ник") },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
                                keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                                shape = RoundedCornerShape(12.dp),
                            )
                            OutlinedTextField(
                                value = email,
                                onValueChange = { email = it; localError = null },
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
                                onValueChange = { login = it; localError = null },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .focusRequester(firstFocus)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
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
                                onValueChange = { pw = it; localError = null },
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
                                onValueChange = { pw2 = it; localError = null },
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
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false, imeAction = ImeAction.Next),
                                keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Down) }),
                            )
                            ConsentCheckboxRow(
                                checked = acceptedTerms,
                                label = "Принимаю пользовательское соглашение и правила сообщества",
                                onToggle = { acceptedTerms = !acceptedTerms; localError = null },
                                onOpenDoc = if (!isTv) ({ openExternalUrl(context, "${Api.activeOrigin()}/terms") }) else null,
                            )
                            ConsentCheckboxRow(
                                checked = privacyConsent,
                                label = "Отдельно соглашаюсь на обработку персональных данных",
                                onToggle = { privacyConsent = !privacyConsent; localError = null },
                                onOpenDoc = if (!isTv) ({ openExternalUrl(context, "${Api.activeOrigin()}/personal-data-consent") }) else null,
                            )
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
                                        onCancelTvQr()
                                        step = "forgot"
                                        pw = ""
                                        showPassword = false
                                        localError = null
                                        onClearError()
                                    }
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                        displayedError?.let {
                            Text(
                                it,
                                color = MaterialTheme.colorScheme.error,
                                style = MaterialTheme.typography.bodySmall,
                                textAlign = TextAlign.Center,
                            )
                        }
                        if (busy) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                CircularProgressIndicator(Modifier.size(18.dp))
                                Text("Подождите…", Modifier.padding(start = 10.dp), style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        Button(
                            enabled = !busy && (!isRegister || (acceptedTerms && privacyConsent)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 50.dp)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f, borderColor = coloredFocusBorder),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            onClick = submitPrimary,
                        ) {
                            Text(
                                if (isRegister) "Зарегистрироваться"
                                else if (isForgot) { if (resetCodeSent) "Сменить пароль" else "Отправить код" }
                                else "Войти",
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        if (isForgot) {
                            TextButton(
                                onClick = {
                                    step = "login"
                                    code = ""
                                    pw = ""
                                    showPassword = false
                                    localError = null
                                    onClearError()
                                },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(
                                        Icons.AutoMirrored.Filled.ArrowBack,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Text("Ко входу")
                                }
                            }
                        } else {
                            TextButton(
                                onClick = {
                                    step = if (isRegister) "login" else "register"
                                    pw2 = ""
                                    showPassword2 = false
                                    localError = null
                                    onClearError()
                                },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            ) {
                                Text(if (isRegister) "Уже есть аккаунт? Войти" else "Нет аккаунта? Регистрация")
                            }
                        }
                        if (!isForgot && !isTv) {
                            if (step == "login") {
                                Text(
                                    "Для входа или создания аккаунта через Яндекс / VK подтвердите документы:",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                )
                                ConsentCheckboxRow(
                                    checked = acceptedTerms,
                                    label = "Принимаю пользовательское соглашение",
                                    onToggle = { acceptedTerms = !acceptedTerms; localError = null },
                                    onOpenDoc = { openExternalUrl(context, "${Api.activeOrigin()}/terms") },
                                )
                                ConsentCheckboxRow(
                                    checked = privacyConsent,
                                    label = "Соглашаюсь на обработку персональных данных",
                                    onToggle = { privacyConsent = !privacyConsent; localError = null },
                                    onOpenDoc = { openExternalUrl(context, "${Api.activeOrigin()}/personal-data-consent") },
                                )
                            }
                            Text("или войти через", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                val socialReady = acceptedTerms && privacyConsent && !busy
                                val onSocialTap: (String) -> Unit = { provider ->
                                    if (!busy) {
                                        if (acceptedTerms && privacyConsent) {
                                            localError = null
                                            openOAuth(context, provider, null, legalAccepted = true, onStart = onOAuthStart)
                                        } else {
                                            localError = "Для входа через Яндекс или VK отметьте оба согласия выше"
                                            scope.launch {
                                                scrollState.animateScrollTo((scrollState.maxValue * 0.7f).toInt())
                                            }
                                        }
                                    }
                                }
                                SocialButton(
                                    Modifier
                                        .weight(1f)
                                        .alpha(if (socialReady) 1f else 0.45f)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f)
                                        .clickable(enabled = !busy) { onSocialTap("yandex") },
                                    "Яндекс", "Я", Color(0xFFFC3F1D),
                                )
                                SocialButton(
                                    Modifier
                                        .weight(1f)
                                        .alpha(if (socialReady) 1f else 0.45f)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f)
                                        .clickable(enabled = !busy) { onSocialTap("vk") },
                                    "VK", "VK", Color(0xFF0077FF),
                                )
                            }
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
private fun ConsentCheckboxRow(
    checked: Boolean,
    label: String,
    onToggle: () -> Unit,
    onOpenDoc: (() -> Unit)?,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onToggle)
            .padding(vertical = 2.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null)
        Text(
            label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.weight(1f).padding(start = 8.dp),
        )
        if (onOpenDoc != null) {
            TextButton(onClick = onOpenDoc) {
                Text("Текст", style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

@Composable
internal fun SocialButton(
    modifier: Modifier,
    label: String,
    badge: String? = null,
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
                    Modifier.size(24.dp).clip(CircleShape).background(badgeColor),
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
                label,
                style = MaterialTheme.typography.labelLarge,
                color = if (linked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
            if (linked) {
                Spacer(Modifier.width(4.dp))
                Icon(
                    imageVector = Icons.Filled.Check,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

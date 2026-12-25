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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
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
    var step by remember(mode) { mutableStateOf(mode) }
    var tvQrMode by remember { mutableStateOf(false) }
    val isRegister = step == "register"
    val isForgot = step == "forgot"

    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val isTv = rememberIsTv()
    val scrollState = rememberScrollState()

    DisposableEffect(Unit) {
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
        SecureDialogWindow(flagSecure = true)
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
                            painter = painterResource(R.drawable.anipulse_ap),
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
                            QrCodeImage(content = tvQrUrl, size = 168.dp)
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
                                    overflow = TextOverflow.Ellipsis,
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
                                Checkbox(checked = acceptedTerms, onCheckedChange = null)
                                Text(
                                    "Принимаю пользовательское соглашение и правила сообщества",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    modifier = Modifier.weight(1f).padding(start = 8.dp),
                                )
                                if (!isTv) {
                                    TextButton(onClick = { openExternalUrl(context, "${Api.activeOrigin()}/terms") }) {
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
                                Checkbox(checked = privacyConsent, onCheckedChange = null)
                                Text(
                                    "Отдельно соглашаюсь на обработку персональных данных",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    modifier = Modifier.weight(1f).padding(start = 8.dp),
                                )
                                if (!isTv) {
                                    TextButton(onClick = { openExternalUrl(context, "${Api.activeOrigin()}/personal-data-consent") }) {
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
                                    Checkbox(checked = acceptedTerms, onCheckedChange = null)
                                    Text(
                                        "Принимаю пользовательское соглашение",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        modifier = Modifier.weight(1f).padding(start = 8.dp),
                                    )
                                    TextButton(onClick = { openExternalUrl(context, "${Api.activeOrigin()}/terms") }) {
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
                                    Checkbox(checked = privacyConsent, onCheckedChange = null)
                                    Text(
                                        "Соглашаюсь на обработку персональных данных",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        modifier = Modifier.weight(1f).padding(start = 8.dp),
                                    )
                                    TextButton(onClick = { openExternalUrl(context, "${Api.activeOrigin()}/personal-data-consent") }) {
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
                            colors = ButtonDefaults.buttonColors(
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
                                        },
                                    "Яндекс", "Я", Color(0xFFFC3F1D),
                                )
                                SocialButton(
                                    Modifier
                                        .weight(1f)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.02f)
                                        .clickable(enabled = socialEnabled) {
                                            openOAuth(context, "vk", null, legalAccepted = acceptedTerms && privacyConsent, onStart = onOAuthStart)
                                        },
                                    "VK", "VK", Color(0xFF0077FF),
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
                if (linked) "$label ✓" else label,
                style = MaterialTheme.typography.labelLarge,
                color = if (linked) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
            )
        }
    }
}

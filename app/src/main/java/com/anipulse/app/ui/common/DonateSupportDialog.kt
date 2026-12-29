package com.anipulse.app.ui.common

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.DonateConfigResponse
import com.anipulse.app.data.SupporterInfoDto
import com.anipulse.app.ui.theme.AniPulseTokens
import kotlinx.coroutines.delay
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Диалог статуса «Хранитель» / поддержки:
 * — в стор-сборках (`!ENABLE_OTA`): строго read-only синхронизированный статус
 *   (для активных — дата окончания и выбор рамки; для неактивных — пояснение без биллинга);
 * — в прямой сборке (`ENABLE_OTA`): поддержка через ЮMoney (QR на Android TV) и настройка рамки.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DonateSupportDialog(
    userId: Long = 0L,
    nick: String? = null,
    supporter: SupporterInfoDto? = null,
    avatarId: Int = 7,
    avatarRev: Int = 0,
    saveBusy: Boolean = false,
    saveMessage: String? = null,
    onUpdateSupporter: ((frame: String?, hideName: Boolean?) -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val isTv = rememberIsTv()
    val isSupporter = supporter?.active == true
    val canSaveFrame = isSupporter && onUpdateSupporter != null
    val policy = remember(isSupporter, isTv, onUpdateSupporter != null) {
        resolveSupportDialogPolicy(
            enableOta = BuildConfig.ENABLE_OTA,
            isSupporter = isSupporter,
            isTv = isTv,
            hasUpdateCallback = onUpdateSupporter != null,
        )
    }
    val isDirect = policy.allowExternalPayment
    var amountInput by rememberSaveable { mutableStateOf("499") }
    var selectionSource by rememberSaveable { mutableStateOf("default") }
    var currentIntentId by remember { mutableStateOf(generateDonateIntentId()) }
    var lastReportedSelection by remember { mutableStateOf<String?>(null) }
    val viewerId = remember(context, policy.allowFunnelTelemetry) {
        if (policy.allowFunnelTelemetry) getOrCreateDonateViewerId(context) else null
    }
    var previewFrame by rememberSaveable { mutableStateOf(supporter?.frame ?: "kitsune") }
    var directWalletExpanded by rememberSaveable { mutableStateOf(false) }
    val donateConfig = remember { DonateConfigCache.latest }
    val walletNumber = donateConfig?.yoomoneyReceiver?.ifBlank { YOOMONEY_RECEIVER } ?: YOOMONEY_RECEIVER
    val selectedFrame = if (canSaveFrame) supporter?.frame ?: "kitsune" else previewFrame
    val amount = amountInput.toIntOrNull()?.takeIf { it in 10..50_000 }
    val effectivePlan: String = when (amount) {
        199 -> "plus1m"
        499 -> "plus3m"
        899 -> "plus6m"
        1490 -> "plus1y"
        else -> "don"
    }
    val amountFocus = remember { FocusRequester() }
    val frameFocus = remember { FocusRequester() }
    val closeFocus = remember { FocusRequester() }

    // Телеметрия воронки строго закрыта политикой сборки: в RuStore не уходит ни одного события.
    LaunchedEffect(policy.allowFunnelTelemetry, isTv) {
        if (!policy.allowFunnelTelemetry) return@LaunchedEffect
        if (isTv) {
            sendDonateFunnelEventIfAllowed(
                context = context,
                enableOta = BuildConfig.ENABLE_OTA,
                event = "cta_impression",
                channel = "android_tv",
                placement = "tv_qr",
                viewerId = viewerId,
            )
        } else {
            val initialRub = amount ?: 499
            sendDonateFunnelEventIfAllowed(
                context = context,
                enableOta = BuildConfig.ENABLE_OTA,
                event = "form_impression",
                channel = "android_direct",
                placement = "dialog",
                viewerId = viewerId,
                intentId = currentIntentId,
            )
            lastReportedSelection = "default:$initialRub"
            sendDonateFunnelEventIfAllowed(
                context = context,
                enableOta = BuildConfig.ENABLE_OTA,
                event = "amount_select",
                channel = "android_direct",
                placement = "dialog",
                amountRub = initialRub,
                selectionSource = "default",
                viewerId = viewerId,
                intentId = currentIntentId,
            )
        }
    }

    LaunchedEffect(amount, selectionSource, policy.allowFunnelTelemetry, isTv) {
        if (!policy.allowFunnelTelemetry || isTv || selectionSource != "custom" || amount == null) return@LaunchedEffect
        val key = "custom:$amount"
        if (lastReportedSelection == key) return@LaunchedEffect
        delay(600L)
        if (lastReportedSelection == key) return@LaunchedEffect
        lastReportedSelection = key
        sendDonateFunnelEventIfAllowed(
            context = context,
            enableOta = BuildConfig.ENABLE_OTA,
            event = "amount_select",
            channel = "android_direct",
            placement = "dialog",
            amountRub = amount,
            selectionSource = "custom",
            viewerId = viewerId,
            intentId = currentIntentId,
        )
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = !isTv),
    ) {
        SecureDialogWindow(flagSecure = true)
        Surface(
            modifier = if (isTv) Modifier.widthIn(max = 720.dp).fillMaxWidth(.90f).padding(vertical = 12.dp) else Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 18.dp, end = 12.dp, top = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = policy.title,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .then(if (!isDirect && !canSaveFrame) Modifier.focusRequester(closeFocus) else Modifier)
                            .tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.Filled.Close, contentDescription = "Закрыть")
                    }
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState())
                        .padding(start = 18.dp, end = 18.dp, bottom = 18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    if (!policy.allowExternalPayment) {
                        val untilTs = supporter?.plusUntil ?: supporter?.until
                        if (isSupporter) {
                            val untilLabel = untilTs?.let { ts ->
                                val fmt = SimpleDateFormat("d MMMM yyyy", Locale("ru"))
                                "Статус активен до ${fmt.format(Date(ts))}."
                            } ?: "Статус активен на вашем аккаунте AniPulse."
                            Text(
                                text = "$untilLabel Оформление профиля, рамка аватара, палитры и обложка синхронизируются автоматически.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            SupporterFramePicker(
                                avatarId = avatarId,
                                avatarRev = avatarRev,
                                userId = userId,
                                nick = nick,
                                selectedFrame = selectedFrame,
                                supporterTier = supporter?.tier,
                                showBadge = true,
                                saveBusy = saveBusy,
                                focusRequester = frameFocus.takeIf { isTv && canSaveFrame },
                                onSelect = { frame ->
                                    if (canSaveFrame) onUpdateSupporter?.invoke(frame, null) else previewFrame = frame
                                },
                            )
                            if (onUpdateSupporter != null) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = "Скрыть ник в списке сообщества",
                                        style = MaterialTheme.typography.bodySmall,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Switch(
                                        checked = supporter?.hideName == true,
                                        enabled = !saveBusy,
                                        onCheckedChange = { onUpdateSupporter(null, it) },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(20.dp)),
                                    )
                                }
                                saveMessage?.let { msg ->
                                    Text(msg, style = MaterialTheme.typography.labelSmall, color = AniPulseTokens.Success)
                                }
                            }
                        } else {
                            Text(
                                text = "Косметика и оформление статуса «Хранитель» (рамки аватара, цветовые палитры и обложка профиля) синхронизируются автоматически с вашим аккаунтом AniPulse.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = "Весь каталог, 1080p и просмотр без рекламы доступны всем пользователям бесплатно.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else {
                        Text(
                            text = "Добровольные переводы помогают оплачивать серверы. Весь каталог, 1080p и Anime4K доступны всем бесплатно и без рекламы.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )

                        donateConfig?.takeIf { it.monthlyGoalRub > 0 }?.let { cfg ->
                            ServerGoalProgressCard(cfg)
                        }

                        val frames: @Composable () -> Unit = {
                            SupporterFramePicker(
                                avatarId = avatarId,
                                avatarRev = avatarRev,
                                userId = userId,
                                nick = nick,
                                selectedFrame = selectedFrame,
                                supporterTier = supporter?.tier,
                                showBadge = isSupporter,
                                saveBusy = saveBusy,
                                focusRequester = frameFocus.takeIf { isTv && canSaveFrame },
                                onSelect = { frame ->
                                    if (canSaveFrame) onUpdateSupporter?.invoke(frame, null) else previewFrame = frame
                                },
                            )
                        }
                        if (canSaveFrame) frames()

                        val amounts: @Composable (Modifier) -> Unit = { modifier ->
                            Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(
                                    "Поддержка серверов · статус «Хранитель»",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold,
                                )
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                    maxItemsInEachRow = if (isTv) PRESET_AMOUNTS.size else 2,
                                ) {
                                    PRESET_AMOUNTS.forEach { preset ->
                                        val label = when (preset) {
                                            199 -> "199 ₽ · 1 мес"
                                            499 -> "499 ₽ · 3 мес"
                                            899 -> "899 ₽ · 6 мес"
                                            1490 -> "1 490 ₽ · 1 год"
                                            else -> "$preset ₽"
                                        }
                                        PillChip(
                                            selected = amount == preset,
                                            onClick = {
                                                amountInput = preset.toString()
                                                selectionSource = "preset"
                                                val nextIntent = generateDonateIntentId()
                                                currentIntentId = nextIntent
                                                if (policy.allowFunnelTelemetry && !isTv) {
                                                    lastReportedSelection = "preset:$preset"
                                                    sendDonateFunnelEventIfAllowed(
                                                        context = context,
                                                        enableOta = BuildConfig.ENABLE_OTA,
                                                        event = "amount_select",
                                                        channel = "android_direct",
                                                        placement = "dialog",
                                                        amountRub = preset,
                                                        selectionSource = "preset",
                                                        viewerId = viewerId,
                                                        intentId = nextIntent,
                                                    )
                                                }
                                            },
                                            label = label,
                                            modifier = if (isTv && preset == 499) Modifier.focusRequester(amountFocus) else Modifier,
                                        )
                                    }
                                }
                                if (policy.showCustomAmountInput) {
                                    OutlinedTextField(
                                        value = amountInput,
                                        onValueChange = { value ->
                                            if (value.length <= 5 && value.all { it in '0'..'9' }) {
                                                amountInput = value
                                                selectionSource = "custom"
                                                currentIntentId = generateDonateIntentId()
                                            }
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                        label = { Text("Своя сумма, ₽ (от 10 ₽; статус от 50 ₽)") },
                                        singleLine = true,
                                        isError = amount == null,
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                    )
                                }
                                Text(
                                    text = supportAmountHint(amount, userId > 0L),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (amount == null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }

                        if (policy.showTvQrCode) {
                            if (amount != null) {
                                BoxWithConstraints(Modifier.fillMaxWidth()) {
                                    if (maxWidth >= 430.dp) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(20.dp),
                                        ) {
                                            amounts(Modifier.weight(1f))
                                            SupportPaymentQr(amount, userId, effectivePlan)
                                        }
                                    } else {
                                        Column(
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.spacedBy(12.dp),
                                        ) {
                                            amounts(Modifier.fillMaxWidth())
                                            SupportPaymentQr(amount, userId, effectivePlan)
                                        }
                                    }
                                }
                            }
                        } else if (policy.showDirectCardAndWalletButtons) {
                            fun launchDirectCheckout(paymentType: String) {
                                val rub = amount ?: return
                                val intentForCheckout = currentIntentId
                                val selectionKey = "$selectionSource:$rub"
                                if (policy.allowFunnelTelemetry && selectionSource == "custom" && lastReportedSelection != selectionKey) {
                                    lastReportedSelection = selectionKey
                                    sendDonateFunnelEventIfAllowed(
                                        context = context,
                                        enableOta = BuildConfig.ENABLE_OTA,
                                        event = "amount_select",
                                        channel = "android_direct",
                                        placement = "dialog",
                                        amountRub = rub,
                                        selectionSource = "custom",
                                        viewerId = viewerId,
                                        intentId = intentForCheckout,
                                    )
                                }
                                val url = buildAllowedYooMoneyQuickpayUrl(
                                    enableOta = BuildConfig.ENABLE_OTA,
                                    amountRub = rub,
                                    userId = userId,
                                    paymentType = paymentType,
                                    plan = effectivePlan,
                                    channel = "android_direct",
                                    placement = "dialog",
                                    intentId = intentForCheckout,
                                    viewerId = viewerId,
                                    selectionSource = selectionSource,
                                ) ?: return
                                openExternalUrl(context, url)
                                currentIntentId = generateDonateIntentId()
                            }
                            amounts(Modifier.fillMaxWidth())
                            Button(
                                onClick = { launchDirectCheckout("AC") },
                                enabled = amount != null,
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                Text(
                                    text = if (amount != null) {
                                        "Поддержать серверы · $amount ₽"
                                    } else {
                                        "Перевести картой РФ (ЮMoney)"
                                    },
                                    textAlign = TextAlign.Center,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            Text(
                                "МИР, Visa и Mastercard российских банков · без автосписаний",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            OutlinedButton(
                                onClick = { launchDirectCheckout("PC") },
                                enabled = amount != null,
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(12.dp),
                            ) {
                                Text("Перевести из кошелька ЮMoney", textAlign = TextAlign.Center)
                            }
                            Surface(
                                shape = RoundedCornerShape(12.dp),
                                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(12.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        text = if (directWalletExpanded) {
                                            "Прямой перевод на кошелёк ЮMoney"
                                        } else {
                                            "Не открывается форма ЮMoney? Прямой перевод"
                                        },
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { directWalletExpanded = !directWalletExpanded },
                                    )
                                    if (directWalletExpanded) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Text(
                                                text = walletNumber,
                                                modifier = Modifier.weight(1f),
                                                style = MaterialTheme.typography.bodySmall,
                                                fontWeight = FontWeight.Bold,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                            OutlinedButton(
                                                onClick = {
                                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                                    cm?.setPrimaryClip(ClipData.newPlainText("ЮMoney AniPulse", walletNumber))
                                                    Toast.makeText(context, "Номер кошелька скопирован", Toast.LENGTH_SHORT).show()
                                                },
                                                shape = RoundedCornerShape(8.dp),
                                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                            ) {
                                                Icon(Icons.Filled.ContentCopy, contentDescription = null, modifier = Modifier.size(14.dp))
                                                Spacer(Modifier.width(4.dp))
                                                Text("Копировать", style = MaterialTheme.typography.labelSmall, maxLines = 1)
                                            }
                                        }
                                        Text(
                                            text = "Укажите ник ${nick ?: "в AniPulse"} в комментарии к переводу или напишите в @anipulsetv — статус «Хранитель» выдадим вручную.",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }

                        if (!canSaveFrame) frames()

                        KeeperPerksCard()

                        if (isSupporter && onUpdateSupporter != null) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    text = "Скрыть ник в списке поддержавших",
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.weight(1f),
                                )
                                Switch(
                                    checked = supporter?.hideName == true,
                                    enabled = !saveBusy,
                                    onCheckedChange = { onUpdateSupporter(null, it) },
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(20.dp)),
                                )
                            }
                            saveMessage?.let { msg ->
                                Text(msg, style = MaterialTheme.typography.labelSmall, color = AniPulseTokens.Success)
                            }
                        }
                    }
                }
            }
        }
        LaunchedEffect(isTv, isDirect, canSaveFrame) {
            if (isTv) {
                val target = when {
                    canSaveFrame -> frameFocus
                    isDirect -> amountFocus
                    else -> closeFocus
                }
                runCatching { target.requestFocus() }
            }
        }
    }
}

@Composable
private fun KeeperPerksCard() {
    val perks = remember {
        listOf(
            "«Смотреть вместе» — синхронные комнаты просмотра (друзья бесплатно)",
            "До 3 семейных профилей на одном аккаунте",
            "6 палитр + OLED Black, обложка профиля и анимированные рамки",
            "Тег «Хранитель» в @anipulsetv, визитка /card, доска на Главной и пуши серий",
            "Годовая аналитика, сторис 9:16, до 10 подборок и голос ×3",
            "Импорт с Shikimori, ночной цветокор, закладки моментов и загрузка сезона",
        )
    }
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = Color(0xFFF59E0B).copy(alpha = 0.08f),
        border = BorderStroke(1.dp, Color(0xFFF59E0B).copy(alpha = 0.30f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = "Что даёт статус «Хранитель»",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            perks.forEach { perk ->
                Row(
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "•",
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFFF59E0B),
                    )
                    Text(
                        text = perk,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Text(
                text = "Базовый просмотр, 1080p и Anime4K всегда бесплатны и без рекламы.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.85f),
            )
        }
    }
}

@Composable
private fun ServerGoalProgressCard(cfg: DonateConfigResponse) {
    val ruFmt = remember { NumberFormat.getIntegerInstance(Locale("ru", "RU")) }
    val monthLabel = cfg.monthlyLabel.ifBlank { "месяц" }
    val progress = (cfg.monthlyPercent.coerceIn(0, 100) / 100f).let {
        if (cfg.monthlyCollectedRub > 0 && it < 0.04f) 0.04f else it
    }
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = when {
                        cfg.allMonthlyStagesReached -> "Все этапы месяца ($monthLabel) закрыты — спасибо!"
                        cfg.monthlyStageTitle.isNotBlank() -> "Этап ${cfg.monthlyStage} ($monthLabel): ${cfg.monthlyStageTitle}"
                        else -> "Серверы ($monthLabel)"
                    },
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${ruFmt.format(cfg.monthlyCollectedRub)} / ${ruFmt.format(cfg.monthlyGoalRub)} ₽ · ${cfg.monthlyPercent}%",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                )
            }
            LinearProgressIndicator(
                progress = { progress },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp)
                    .clip(CircleShape),
                color = DONATE_PINK,
                trackColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f),
            )
            val countersLine = buildList {
                if (cfg.operationsThisMonth > 0) add("операций за месяц: ${cfg.operationsThisMonth}")
                if (cfg.accountsThisMonth > 0) add("аккаунтов: ${cfg.accountsThisMonth}")
                if (cfg.activeKeepersCount > 0) add("активных Хранителей: ${cfg.activeKeepersCount}")
            }.joinToString(" · ")
            Text(
                text = countersLine.ifBlank { "Основной сервер, резервная инфраструктура и ежедневные бэкапы." },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun SupportPaymentQr(amount: Int, userId: Long, plan: String? = null) {
    val target = remember(amount, userId, plan) {
        buildAllowedTvSupportQrUrl(
            enableOta = BuildConfig.ENABLE_OTA,
            amountRub = amount,
            userId = userId,
            plan = plan,
        )
    } ?: return
    Column(
        modifier = Modifier.widthIn(max = 235.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        QrCodeImage(content = target, size = 188.dp)
        Text(
            text = "Отсканируйте телефоном · $amount ₽ через ЮMoney.\nПри ошибке 403 откройте ссылку напрямую в системном браузере.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun SupporterFramePicker(
    avatarId: Int,
    avatarRev: Int,
    userId: Long,
    nick: String?,
    selectedFrame: String,
    supporterTier: String? = null,
    showBadge: Boolean,
    saveBusy: Boolean,
    focusRequester: FocusRequester?,
    onSelect: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Примерка рамок", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.primary.copy(alpha = .08f),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                modifier = Modifier.padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Avatar(id = avatarId, size = 60.dp, nick = nick, rev = avatarRev, accountId = userId.takeIf { it > 0 }, supporterFrame = selectedFrame)
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(nick ?: "Ваш профиль", fontWeight = FontWeight.Bold)
                    Text(
                        SUPPORTER_FRAME_OPTIONS.firstOrNull { it.first == selectedFrame }?.second.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (showBadge) SupporterBadge(SupporterInfoDto(active = true, frame = selectedFrame, tier = supporterTier))
                }
            }
        }
        SUPPORTER_FRAME_OPTIONS.chunked(2).forEach { choices ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                choices.forEach { (id, label) ->
                    val shape = RoundedCornerShape(12.dp)
                    val isSelected = selectedFrame == id
                    val focusModifier = if (isSelected && focusRequester != null) Modifier.focusRequester(focusRequester) else Modifier
                    OutlinedButton(
                        onClick = { onSelect(id) },
                        enabled = !saveBusy,
                        modifier = Modifier
                            .weight(1f)
                            .then(focusModifier)
                            .tvFocusHighlight(shape, scaleFocused = 1.02f)
                            .semantics { selected = isSelected },
                        shape = shape,
                        border = BorderStroke(
                            1.dp,
                            if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                        ),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = if (isSelected) MaterialTheme.colorScheme.primary.copy(alpha = .12f) else Color.Transparent,
                        ),
                        contentPadding = PaddingValues(horizontal = 5.dp, vertical = 7.dp),
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            if (id != "none") Avatar(id = avatarId, size = 38.dp, nick = nick, rev = avatarRev, accountId = userId.takeIf { it > 0 }, supporterFrame = id)
                            Text(label, style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
    }
}

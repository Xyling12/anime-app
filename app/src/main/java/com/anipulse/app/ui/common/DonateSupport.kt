package com.anipulse.app.ui.common

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.filled.Favorite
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anipulse.app.data.Api
import com.anipulse.app.data.DonateConfigResponse
import com.anipulse.app.data.SupporterInfoDto
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

/** Кэш последней сводки /alapi/donate/config для отображения шкалы серверов и номера кошелька. */
object DonateConfigCache {
    @Volatile
    var latest: DonateConfigResponse? = null
}

/** Ссылка на страницу поддержки на сайте и реквизит ЮMoney. */
const val SUPPORT_PAGE_URL = "https://anipulsetv.ru/support"
const val DONATE_URL = SUPPORT_PAGE_URL
const val YOOMONEY_RECEIVER = "4100119648189567"

private val PRESET_AMOUNTS = listOf(100, 250, 500, 1000)
private val DONATE_PINK = Color(0xFFFF4D8D)
private val DONATE_ON_PINK = Color(0xFF1D0912)

val SUPPORTER_FRAME_OPTIONS: List<Pair<String, String>> = listOf(
    "kitsune" to "Огонь Кицунэ",
    "sakura" to "Лепестки Сакуры",
    "neon" to "Кибер-молния",
    "crimson" to "Багряная луна",
    "frost" to "Зимний кристалл",
    "none" to "Без рамки",
)

/** Цвет рамки аватара «Хранителя» / AniPulse Plus — единая палитра с веб-версией. */
fun supporterFrameColor(frame: String?): Color? = when (frame?.lowercase()) {
    "kitsune" -> Color(0xFFFBBF24)
    "sakura" -> Color(0xFFF472B6)
    "neon" -> Color(0xFF22D3EE)
    "crimson" -> Color(0xFFF43F5E)
    "frost" -> Color(0xFF7DD3FC)
    else -> null
}

/** Расчёт дней статуса «Хранитель» по сумме (зеркало server/donate.js). */
fun supporterDaysForAmount(amountRub: Int): Int {
    if (amountRub < 50) return 0
    return ((amountRub / 100.0) * 30.0).roundToInt().coerceIn(30, 365)
}

/**
 * Ссылка на серверный редирект /alapi/donate/pay, который создаёт свежую
 * платёжную сессию ЮMoney (requestId) со стороны российского VPS и сразу
 * открывает форму оплаты картой РФ или кошельком ЮMoney.
 */
fun buildYooMoneyQuickpayUrl(
    amountRub: Int,
    userId: Long = 0L,
    @Suppress("UNUSED_PARAMETER") receiver: String = YOOMONEY_RECEIVER,
    paymentType: String = "AC",
    plan: String? = null,
): String {
    val safeSum = amountRub.coerceIn(10, 50_000)
    val safeType = if (paymentType.equals("PC", ignoreCase = true)) "PC" else "AC"
    return buildString {
        append(Api.activeOrigin()).append("/alapi/donate/pay?sum=").append(safeSum)
        append("&type=").append(safeType)
        if (!plan.isNullOrBlank()) append("&plan=").append(plan)
        if (userId > 0L) append("&uid=").append(userId)
    }
}

/** Короткая ссылка для QR-кода на Android TV (крупный QR v3, читается с дивана). */
fun buildTvSupportQrUrl(amountRub: Int, userId: Long = 0L, plan: String? = null): String =
    buildString {
        append(Api.activeOrigin()).append("/support")
        append("?sum=").append(amountRub)
        if (!plan.isNullOrBlank()) append("&plan=").append(plan)
        if (userId > 0L) append("&uid=").append(userId)
    }

/** Безопасно открывает внешнюю ссылку в браузере с понятным уведомлением при ошибке. */
fun openExternalUrl(context: Context, url: String) {
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    }.onFailure {
        Toast.makeText(context, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show()
    }
}

/** Значки `PULSE+` и «Хранитель» / «Старший Хранитель» рядом с ником (оба могут отображаться одновременно). */
@Composable
fun SupporterBadge(
    supporter: SupporterInfoDto?,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (supporter?.active != true) return
    val plusActive = supporter.plusActive || supporter.tier == "plus"
    val patronActive = supporter.patronActive || (!plusActive && supporter.active)
    val isLegend = supporter.patronTier == "legend" || supporter.tier == "legend"

    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (plusActive) {
            val plusTint = MaterialTheme.colorScheme.primary
            val plusLabel = if (!compact && supporter.plusMonths > 1) "PULSE+ · ${supporter.plusMonths}м" else "PULSE+"
            Surface(
                shape = CircleShape,
                color = plusTint.copy(alpha = 0.16f),
                border = BorderStroke(1.dp, plusTint.copy(alpha = 0.55f)),
            ) {
                Row(
                    modifier = Modifier.padding(
                        horizontal = if (compact) 6.dp else 8.dp,
                        vertical = if (compact) 2.dp else 3.dp,
                    ),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Star,
                        contentDescription = null,
                        tint = plusTint,
                        modifier = Modifier.size(if (compact) 10.dp else 12.dp),
                    )
                    Text(
                        text = plusLabel,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = plusTint,
                    )
                }
            }
        }
        if (patronActive) {
            val tint = if (isLegend) Color(0xFFFBBF24) else Color(0xFFF59E0B)
            val label = if (isLegend) (if (compact) "Хранитель+" else "Старший Хранитель") else "Хранитель"
            Surface(
                shape = CircleShape,
                color = tint.copy(alpha = if (isLegend) 0.20f else 0.15f),
                border = BorderStroke(1.dp, tint.copy(alpha = if (isLegend) 0.65f else 0.45f)),
            ) {
                Row(
                    modifier = Modifier.padding(
                        horizontal = if (compact) 6.dp else 8.dp,
                        vertical = if (compact) 2.dp else 3.dp,
                    ),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(3.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Favorite,
                        contentDescription = null,
                        tint = tint,
                        modifier = Modifier.size(if (compact) 10.dp else 12.dp),
                    )
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = tint,
                    )
                }
            }
        }
    }
}

/** Компактная кнопка «Поддержать» в верхней панели экранов. */
@Composable
fun DonateHeaderPill(
    modifier: Modifier = Modifier,
    userId: Long = 0L,
    supporter: SupporterInfoDto? = null,
) {
    var openDialog by remember { mutableStateOf(false) }
    val isSupporter = supporter?.active == true
    val accent = if (isSupporter) (supporterFrameColor(supporter?.frame) ?: Color(0xFFF59E0B)) else MaterialTheme.colorScheme.primary

    Surface(
        modifier = modifier
            .tvFocusHighlight(CircleShape)
            .clip(CircleShape)
            .clickable { openDialog = true },
        shape = CircleShape,
        color = accent.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, accent.copy(alpha = 0.45f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.Favorite,
                contentDescription = null,
                tint = accent,
                modifier = Modifier.size(14.dp),
            )
            Text(
                text = if (isSupporter) "Хранитель" else "Поддержать",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }

    if (openDialog) {
        DonateSupportDialog(
            userId = userId,
            supporter = supporter,
            onDismiss = { openDialog = false },
        )
    }
}

/** Блок добровольной поддержки проекта в профиле пользователя (телефон, планшет, ТВ). */
@Composable
fun DonateSupportCard(
    modifier: Modifier = Modifier,
    userId: Long = 0L,
    nick: String? = null,
    supporter: SupporterInfoDto? = null,
    avatarId: Int = 7,
    avatarRev: Int = 0,
    openRequested: Boolean = false,
    onConsumeOpenRequest: () -> Unit = {},
    saveBusy: Boolean = false,
    saveMessage: String? = null,
    onUpdateSupporter: ((frame: String?, hideName: Boolean?) -> Unit)? = null,
) {
    var openDialog by remember { mutableStateOf(false) }
    LaunchedEffect(openRequested) {
        if (openRequested) {
            openDialog = true
            onConsumeOpenRequest()
        }
    }
    val isSupporter = supporter?.active == true
    val isPlus = supporter?.plusActive == true
    val isDirect = com.anipulse.app.BuildConfig.ENABLE_OTA
    val accent = if (isPlus) MaterialTheme.colorScheme.primary else if (isSupporter) (supporterFrameColor(supporter?.frame) ?: Color(0xFFF59E0B)) else MaterialTheme.colorScheme.primary
    val onAccent = MaterialTheme.colorScheme.onPrimary

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, accent.copy(alpha = 0.45f)),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(accent.copy(alpha = 0.16f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = if (isPlus) Icons.Filled.Star else Icons.Filled.Favorite,
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(18.dp),
                    )
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = when {
                            isPlus -> "AniPulse Plus активен"
                            isSupporter -> "Статус «Хранитель» активен"
                            isDirect -> "AniPulse Plus и Хранители"
                            else -> "Поддержать AniPulse"
                        },
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                    val untilTs = supporter?.plusUntil ?: supporter?.until
                    val subtitle = if (isPlus && untilTs != null) {
                        val fmt = SimpleDateFormat("d MMMM yyyy", Locale("ru"))
                        val streak = if (supporter.plusMonths > 1) " · ${supporter.plusMonths} мес." else ""
                        "Активен до ${fmt.format(Date(untilTs))}$streak"
                    } else if (isSupporter) {
                        "Несгораемый статус мецената"
                    } else if (isDirect) {
                        "От 100 ₽/мес · без рекламы и автосписаний"
                    } else {
                        "ЮMoney · карты РФ и кошелёк"
                    }
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Text(
                text = when {
                    isPlus -> "Палитры OLED, обложка профиля, импорт с Shikimori, рамка и пуши Telegram синхронизированы с сайтом."
                    isSupporter -> "Спасибо за поддержку серверов. Рамка аватара и значок синхронизируются с сайтом."
                    isDirect -> "OLED-тема, обложка профиля, импорт Shikimori, тег в @anipulsetv и пуши серий. Базовый просмотр всегда бесплатен."
                    else -> "Добровольные переводы помогают оплачивать серверы AniPulse."
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Button(
                onClick = { openDialog = true },
                modifier = Modifier
                    .fillMaxWidth()
                    .tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = Color.White),
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = onAccent,
                ),
                contentPadding = PaddingValues(vertical = 10.dp),
            ) {
                Icon(
                    imageVector = Icons.Filled.Favorite,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = if (isSupporter) "Настроить" else "Поддержать",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }

    if (openDialog) {
        DonateSupportDialog(
            userId = userId,
            nick = nick,
            supporter = supporter,
            avatarId = avatarId,
            avatarRev = avatarRev,
            saveBusy = saveBusy,
            saveMessage = saveMessage,
            onUpdateSupporter = onUpdateSupporter,
            onDismiss = { openDialog = false },
        )
    }
}

/**
 * Диалог поддержки:
 * — на Android TV показывает сканируемый QR-код для быстрой оплаты с телефона;
 * — на телефоне/планшете открывает ЮMoney с привязкой аккаунта (`label=ap_<userId>`);
 * — активным «Хранителям» даёт сразу переключить рамку аватара (синхронизируется с сайтом).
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
    val isDirect = com.anipulse.app.BuildConfig.ENABLE_OTA
    var plusMode by rememberSaveable { mutableStateOf(isDirect) }
    var selectedPlan by rememberSaveable { mutableStateOf("plus3m") }
    var amountInput by rememberSaveable { mutableStateOf("500") }
    var previewFrame by rememberSaveable { mutableStateOf(supporter?.frame ?: "kitsune") }
    var directWalletExpanded by rememberSaveable { mutableStateOf(false) }
    val donateConfig = remember { DonateConfigCache.latest }
    val walletNumber = donateConfig?.yoomoneyReceiver?.ifBlank { YOOMONEY_RECEIVER } ?: YOOMONEY_RECEIVER
    val selectedFrame = if (canSaveFrame) supporter?.frame ?: "kitsune" else previewFrame
    val planRub = when (selectedPlan) {
        "plus1m" -> 100
        "plus1y" -> 990
        else -> 270
    }
    val effectivePlan: String? = if (isDirect && plusMode) selectedPlan else "don"
    val amount = if (isDirect && plusMode) planRub else amountInput.toIntOrNull()?.takeIf { it in 10..50_000 }
    val days = if (isDirect && plusMode) {
        when (selectedPlan) {
            "plus1m" -> 30
            "plus1y" -> 365
            else -> 90
        }
    } else {
        amount?.let(::supporterDaysForAmount) ?: 0
    }
    val amountFocus = remember { FocusRequester() }
    val frameFocus = remember { FocusRequester() }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = !isTv),
    ) {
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
                        text = if (isSupporter) "Статус «Хранитель»" else "Поддержать AniPulse",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier.tvFocusHighlight(CircleShape),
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
                            if (isDirect) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    PillChip(selected = plusMode, onClick = { plusMode = true }, label = "AniPulse Plus")
                                    PillChip(selected = !plusMode, onClick = { plusMode = false }, label = "Хранитель (донат)")
                                }
                            }
                            if (isDirect && plusMode) {
                                Text(
                                    "Выберите период (разовый платёж без автосписаний)",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold,
                                )
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    listOf(
                                        Triple("plus1m", "1 мес · 100 ₽", 100),
                                        Triple("plus3m", "3 мес · 270 ₽", 270),
                                        Triple("plus1y", "1 год · 990 ₽", 990),
                                    ).forEach { (id, lbl, _) ->
                                        PillChip(
                                            selected = selectedPlan == id,
                                            onClick = { selectedPlan = id },
                                            label = lbl,
                                            modifier = if (isTv && id == "plus3m") Modifier.focusRequester(amountFocus) else Modifier,
                                        )
                                    }
                                }
                                Text(
                                    text = if (userId > 0L) {
                                        "${nick ?: "Аккаунт привязан"} · AniPulse Plus на $days дн. (OLED, обложка, импорт Shikimori, тег в @anipulsetv)"
                                    } else {
                                        "Войдите в аккаунт для автоматической активации AniPulse Plus на $days дн."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            } else {
                                Text(
                                    "Сумма перевода",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.Bold,
                                )
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                    maxItemsInEachRow = if (isTv) PRESET_AMOUNTS.size else 2,
                                ) {
                                    PRESET_AMOUNTS.forEach { preset ->
                                        PillChip(
                                            selected = amount == preset,
                                            onClick = { amountInput = preset.toString() },
                                            label = "$preset ₽",
                                            modifier = if (isTv && preset == 250) Modifier.focusRequester(amountFocus) else Modifier,
                                        )
                                    }
                                }
                                if (!isTv) {
                                    OutlinedTextField(
                                        value = amountInput,
                                        onValueChange = { value ->
                                            if (value.length <= 5 && value.all { it in '0'..'9' }) amountInput = value
                                        },
                                        modifier = Modifier.fillMaxWidth(),
                                        label = { Text("Своя сумма, ₽") },
                                        singleLine = true,
                                        isError = amount == null,
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                    )
                                }
                                Text(
                                    text = when {
                                        amount == null -> "Введите целую сумму от 10 до 50 000 ₽."
                                        amount >= 500 -> "Несгораемый орден «Хранитель» + 30 дн. AniPulse Plus в подарок."
                                        else -> "Зачисляется в накопительный вклад «Хранителя» (орден от 500 ₽)."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (amount == null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }

                    if (isTv) {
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
                    } else {
                        amounts(Modifier.fillMaxWidth())
                        Button(
                            onClick = {
                                amount?.let {
                                    openExternalUrl(context, buildYooMoneyQuickpayUrl(it, userId, paymentType = "AC", plan = effectivePlan))
                                }
                            },
                            enabled = amount != null,
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            Text(
                                text = if (isDirect && plusMode && amount != null) {
                                    "Подключить AniPulse Plus · $amount ₽"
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
                            onClick = {
                                amount?.let {
                                    openExternalUrl(context, buildYooMoneyQuickpayUrl(it, userId, paymentType = "PC", plan = effectivePlan))
                                }
                            },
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
                                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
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
                            Text(msg, style = MaterialTheme.typography.labelSmall, color = Color(0xFF10B981))
                        }
                    }
                }
            }
        }
        LaunchedEffect(isTv, canSaveFrame) {
            if (isTv) runCatching { (if (canSaveFrame) frameFocus else amountFocus).requestFocus() }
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
                    text = if (cfg.monthlyStageTitle.isNotBlank()) {
                        "Этап ${cfg.monthlyStage} ($monthLabel): ${cfg.monthlyStageTitle}"
                    } else {
                        "Серверы ($monthLabel)"
                    },
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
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
            Text(
                text = "Основной сервер, зарубежное зеркало для VPN и резервные копии.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun SupportPaymentQr(amount: Int, userId: Long, plan: String? = null) {
    Column(
        modifier = Modifier.widthIn(max = 235.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val target = remember(amount, userId, plan) { buildTvSupportQrUrl(amount, userId, plan) }
        QrCodeImage(content = target, size = 188.dp)
        Text(
            text = "Отсканируйте телефоном · $amount ₽ через ЮMoney.\nПри ошибке 403 откройте в Chrome/Safari без VPN.",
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

/**
 * Однократное спокойное окно благодарности после 5 реально просмотренных серий без рекламы.
 * Не показывается на первом входе, не чаще раза в 45 дней, никогда не показывается «Хранителям».
 * На Android TV фокус сразу на продолжении просмотра.
 */
@Composable
fun DonateMilestoneDialog(
    watchedCount: Int,
    nextEpisode: Int? = null,
    isTv: Boolean = rememberIsTv(),
    onSupport: () -> Unit,
    onContinue: () -> Unit,
) {
    val continueFocus = remember { FocusRequester() }
    LaunchedEffect(isTv) {
        if (isTv) {
            runCatching { continueFocus.requestFocus() }
        }
    }

    Dialog(onDismissRequest = onContinue) {
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = Color(0xFF12121D),
            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.14f)),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(DONATE_PINK.copy(alpha = .10f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Outlined.FavoriteBorder,
                        contentDescription = null,
                        tint = Color(0xFFFF7CA3),
                        modifier = Modifier.size(20.dp),
                    )
                }

                Text(
                    text = "${com.anipulse.app.data.PlayerUiPrefs.formatMilestoneEpisodes(watchedCount)} без единой рекламы",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                )

                Text(
                    text = "Если хотите поддержать AniPulse, ваш перевод поможет оплатить серверы.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color.White.copy(alpha = 0.78f),
                )

                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = onSupport,
                        modifier = Modifier
                            .weight(1f)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White),
                        border = BorderStroke(1.dp, Color.White.copy(alpha = .18f)),
                        contentPadding = PaddingValues(vertical = 11.dp),
                    ) {
                        Icon(Icons.Filled.Favorite, contentDescription = null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Поддержать", fontWeight = FontWeight.SemiBold)
                    }
                    Button(
                        onClick = onContinue,
                        modifier = Modifier
                            .weight(1f)
                            .focusRequester(continueFocus)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = DONATE_PINK, contentColor = DONATE_ON_PINK),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 11.dp),
                    ) {
                        Text(
                            text = if (nextEpisode != null) "Смотреть серию $nextEpisode" else "Смотреть дальше",
                            textAlign = TextAlign.Center,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }

            }
        }
    }
}

@Composable
fun DonateFinaleNotice(
    onSupport: () -> Unit,
    onDismiss: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Surface(
        color = Color(0xFF1A1826),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, Color.White.copy(alpha = .16f)),
        modifier = Modifier.widthIn(max = 600.dp).fillMaxWidth(),
    ) {
        BoxWithConstraints(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            val message: @Composable (Modifier) -> Unit = { modifier ->
                Text(
                    text = "Спасибо, что досмотрели сезон. Добровольные переводы помогают оплачивать серверы AniPulse.",
                    style = MaterialTheme.typography.bodySmall,
                    color = Color.White.copy(alpha = .86f),
                    modifier = modifier,
                )
            }
            val actions: @Composable () -> Unit = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OutlinedButton(
                        onClick = onSupport,
                        modifier = Modifier.tvFocusHighlight(shape, borderColor = Color.White),
                        shape = shape,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White),
                        border = BorderStroke(1.dp, Color.White.copy(alpha = .18f)),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Text("Поддержать AniPulse", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                    }
                    IconButton(onClick = onDismiss, modifier = Modifier.size(38.dp).tvFocusHighlight(shape, borderColor = Color.White)) {
                        Icon(Icons.Filled.Close, contentDescription = "Скрыть предложение поддержки", tint = Color.White.copy(alpha = .65f), modifier = Modifier.size(16.dp))
                    }
                }
            }
            if (maxWidth >= 420.dp) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    message(Modifier.weight(1f))
                    actions()
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    message(Modifier)
                    actions()
                }
            }
        }
    }
}

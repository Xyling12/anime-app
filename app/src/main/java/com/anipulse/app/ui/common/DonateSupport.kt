package com.anipulse.app.ui.common

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.anipulse.app.data.SupporterInfoDto
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Ссылка на страницу поддержки на сайте и реквизит ЮMoney. */
const val SUPPORT_PAGE_URL = "https://anipulsetv.ru/support"
const val DONATE_URL = SUPPORT_PAGE_URL
const val YOOMONEY_RECEIVER = "4100119648189567"

private val PRESET_AMOUNTS = listOf(100, 250, 500, 1000)

val SUPPORTER_FRAME_OPTIONS: List<Pair<String, String>> = listOf(
    "kitsune" to "Огонь Кицунэ",
    "sakura" to "Лепестки Сакуры",
    "neon" to "Кибер-молния",
    "crimson" to "Багряная луна",
    "none" to "Без рамки",
)

/** Цвет рамки аватара «Хранителя» — единая палитра с веб-версией. */
fun supporterFrameColor(frame: String?): Color? = when (frame?.lowercase()) {
    "kitsune" -> Color(0xFFFBBF24)
    "sakura" -> Color(0xFFF472B6)
    "neon" -> Color(0xFF22D3EE)
    "crimson" -> Color(0xFFF43F5E)
    else -> null
}

/** Расчёт дней статуса «Хранитель» по сумме (зеркало server/donate.js). */
fun supporterDaysForAmount(amountRub: Int): Int {
    if (amountRub < 50) return 0
    return ((amountRub / 100.0) * 30.0).toInt().coerceIn(30, 365)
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
): String {
    val safeSum = amountRub.coerceIn(10, 50_000)
    val safeType = if (paymentType.equals("PC", ignoreCase = true)) "PC" else "AC"
    return buildString {
        append("https://anipulsetv.ru/alapi/donate/pay?sum=").append(safeSum)
        append("&type=").append(safeType)
        if (userId > 0L) append("&uid=").append(userId)
    }
}

/** Короткая ссылка для QR-кода на Android TV (крупный QR v3, читается с дивана). */
fun buildTvSupportQrUrl(amountRub: Int, userId: Long = 0L): String =
    buildString {
        append(SUPPORT_PAGE_URL)
        append("?sum=").append(amountRub)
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

/** Значок «Хранитель» рядом с ником в профиле, комментариях и рейтинге. */
@Composable
fun SupporterBadge(
    supporter: SupporterInfoDto?,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (supporter?.active != true) return
    val tint = supporterFrameColor(supporter.frame) ?: Color(0xFFF59E0B)
    Surface(
        modifier = modifier,
        shape = CircleShape,
        color = tint.copy(alpha = 0.16f),
        border = BorderStroke(1.dp, tint.copy(alpha = 0.5f)),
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
                text = "Хранитель",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = tint,
            )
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
    saveBusy: Boolean = false,
    saveMessage: String? = null,
    onUpdateSupporter: ((frame: String?, hideName: Boolean?) -> Unit)? = null,
) {
    var openDialog by remember { mutableStateOf(false) }
    val isSupporter = supporter?.active == true
    val accent = if (isSupporter) (supporterFrameColor(supporter?.frame) ?: Color(0xFFF59E0B)) else MaterialTheme.colorScheme.primary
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
                        imageVector = Icons.Filled.Favorite,
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(18.dp),
                    )
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = if (isSupporter) "Статус «Хранитель» активен" else "AniPulse без рекламы",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                    val subtitle = if (isSupporter && supporter?.until != null) {
                        val fmt = SimpleDateFormat("d MMMM yyyy", Locale("ru"))
                        "Активен до ${fmt.format(Date(supporter.until))}"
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
                text = if (isSupporter) {
                    "Спасибо за поддержку серверов. Рамка аватара и значок синхронизируются с сайтом."
                } else {
                    "В плеере нет прероллов и платных подписок на серии. Если удобно смотреть — можно закинуть на оплату серверов."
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
                    text = if (isSupporter) "Рамка и продление" else "Поддержать серверы",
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
    saveBusy: Boolean = false,
    saveMessage: String? = null,
    onUpdateSupporter: ((frame: String?, hideName: Boolean?) -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val isTv = rememberIsTv()
    val isSupporter = supporter?.active == true
    var amount by remember { mutableIntStateOf(250) }
    val days = supporterDaysForAmount(amount)
    val yooMoneyUrl = remember(amount, userId) { buildYooMoneyQuickpayUrl(amount, userId, paymentType = "AC") }
    val yooMoneyWalletUrl = remember(amount, userId) { buildYooMoneyQuickpayUrl(amount, userId, paymentType = "PC") }
    val qrTarget = remember(amount, userId) { buildTvSupportQrUrl(amount, userId) }

    Dialog(onDismissRequest = onDismiss) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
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

                Text(
                    text = "В плеере нет рекламы. От 50 ₽ включается статус «Хранитель» — рамка и значок сразу синхронизируются между сайтом, Android и ТВ.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    PRESET_AMOUNTS.forEach { preset ->
                        PillChip(
                            selected = amount == preset,
                            onClick = { amount = preset },
                            label = "$preset ₽",
                        )
                    }
                }

                if (days > 0) {
                    Text(
                        text = if (userId > 0L && !nick.isNullOrBlank()) {
                            "Аккаунт $nick привязан — статус продлится автоматически на $days дн."
                        } else {
                            "Статус «Хранитель» на $days дн. (войдите в аккаунт для автопривязки)"
                        },
                        style = MaterialTheme.typography.labelSmall,
                        color = Color(0xFFF59E0B),
                    )
                }

                if (isTv) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        QrCodeImage(content = qrTarget, size = 188.dp)
                        Text(
                            text = if (userId > 0L) {
                                "Наведите камеру телефона, чтобы перевести $amount ₽ через ЮMoney с привязкой аккаунта"
                            } else {
                                "Наведите камеру телефона, чтобы открыть anipulsetv.ru/support"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                        )
                    }
                } else {
                    Button(
                        onClick = { openExternalUrl(context, yooMoneyUrl) },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(vertical = 11.dp),
                    ) {
                        Icon(Icons.Filled.Favorite, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Перевести $amount ₽ картой РФ (ЮMoney)", fontWeight = FontWeight.Bold)
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        OutlinedButton(
                            onClick = { openExternalUrl(context, yooMoneyWalletUrl) },
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            Text("Кошелёк ЮMoney", maxLines = 1)
                        }
                        OutlinedButton(
                            onClick = { openExternalUrl(context, SUPPORT_PAGE_URL) },
                            modifier = Modifier.weight(1f),
                            shape = RoundedCornerShape(12.dp),
                        ) {
                            Text("На сайте", maxLines = 1)
                        }
                    }
                }

                if (isSupporter && onUpdateSupporter != null) {
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = "Рамка аватара (синхронизируется с сайтом)",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        SUPPORTER_FRAME_OPTIONS.forEach { (id, label) ->
                            PillChip(
                                selected = (supporter?.frame ?: "kitsune") == id,
                                onClick = { if (!saveBusy) onUpdateSupporter(id, null) },
                                label = label,
                            )
                        }
                    }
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
}

/**
 * Однократное спокойное окно благодарности после 5 реально просмотренных серий без рекламы.
 * Не показывается на первом входе, не чаще раза в 45 дней, никогда не показывается «Хранителям».
 * На Android TV фокус D-pad сразу на «Смотреть дальше», чтобы не мешать продолжить просмотр.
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
                Surface(
                    shape = CircleShape,
                    color = Color(0xFFFF4D8D).copy(alpha = 0.14f),
                    border = BorderStroke(1.dp, Color(0xFFFF4D8D).copy(alpha = 0.42f)),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Icon(
                            Icons.Filled.Favorite,
                            contentDescription = null,
                            tint = Color(0xFFFF7CA3),
                            modifier = Modifier.size(13.dp),
                        )
                        Text(
                            text = "Без рекламы и платных подписок",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = Color(0xFFFF7CA3),
                        )
                    }
                }

                Text(
                    text = "${com.anipulse.app.data.PlayerUiPrefs.formatMilestoneEpisodes(watchedCount)} без единой рекламы",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                )

                Text(
                    text = "AniPulse не вставляет казино в плеер и не закрывает 1080p подпиской — серверы оплачивает комьюнити. Если сервис выручает, можно поддержать проект или просто смотреть дальше.",
                    style = MaterialTheme.typography.bodySmall,
                    color = Color.White.copy(alpha = 0.78f),
                )

                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Button(
                        onClick = onSupport,
                        modifier = Modifier
                            .weight(1f)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(vertical = 11.dp),
                    ) {
                        Icon(Icons.Filled.Favorite, contentDescription = null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Поддержать", fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                    OutlinedButton(
                        onClick = onContinue,
                        modifier = Modifier
                            .weight(1f)
                            .focusRequester(continueFocus)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(vertical = 11.dp),
                    ) {
                        Text(
                            text = if (nextEpisode != null) "Серия $nextEpisode" else "Смотреть дальше",
                            color = Color.White,
                            maxLines = 1,
                        )
                    }
                }

                Text(
                    text = "Окно показывается один раз и не будет беспокоить следующие 45 дней.",
                    style = MaterialTheme.typography.labelSmall,
                    color = Color.White.copy(alpha = 0.48f),
                    textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

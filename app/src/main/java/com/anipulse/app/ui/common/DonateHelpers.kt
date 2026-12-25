package com.anipulse.app.ui.common

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.ui.graphics.Color
import com.anipulse.app.data.Api
import com.anipulse.app.data.DonateConfigResponse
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

internal val PRESET_AMOUNTS = listOf(199, 499, 899, 1490)
internal val DONATE_PINK = Color(0xFFFF4D8D)
internal val DONATE_ON_PINK = Color(0xFF1D0912)

val SUPPORTER_FRAME_OPTIONS: List<Pair<String, String>> = listOf(
    "kitsune" to "Огонь Кицунэ",
    "sakura" to "Лепестки Сакуры",
    "neon" to "Кибер-молния",
    "crimson" to "Багряная луна",
    "frost" to "Зимний кристалл",
    "none" to "Без рамки",
)

/** Цвет рамки аватара «Хранителя» — единая палитра с веб-версией. */
fun supporterFrameColor(frame: String?): Color? = when (frame?.lowercase()) {
    "kitsune" -> Color(0xFFFBBF24)
    "sakura" -> Color(0xFFF472B6)
    "neon" -> Color(0xFF22D3EE)
    "crimson" -> Color(0xFFF43F5E)
    "frost" -> Color(0xFF7DD3FC)
    else -> null
}

/** Расчёт дней статуса «Хранитель» по сумме (зеркало server/donate.js: 199 ₽ = 30 дн., от 50 ₽ — минимум 7 дн.). */
fun supporterDaysForAmount(amountRub: Int): Int {
    if (amountRub < 50) return 0
    return ((amountRub / 199.0) * 30.0).roundToInt().coerceIn(7, 365)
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

/**
 * Ссылка на серверный редирект /alapi/donate/cloudtips-pay (СБП, T-Pay и карты РФ через CloudTips)
 * с предзаполненной суммой и привязкой аккаунта `invoiceid`.
 */
fun buildCloudTipsPayUrl(
    amountRub: Int,
    userId: Long = 0L,
    plan: String? = null,
): String {
    val safeSum = amountRub.coerceIn(10, 50_000)
    return buildString {
        append(Api.activeOrigin()).append("/alapi/donate/cloudtips-pay?sum=").append(safeSum)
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

/** Безопасно открывает внешнюю https-ссылку в браузере с понятным уведомлением при ошибке. */
fun openExternalUrl(context: Context, url: String) {
    val trimmed = url.trim()
    val parsed = runCatching {
        with(okhttp3.HttpUrl.Companion) { trimmed.toHttpUrlOrNull() }
    }.getOrNull()
    if (parsed == null || parsed.scheme != "https" || parsed.host.isBlank()) {
        Toast.makeText(context, "Небезопасная ссылка отклонена", Toast.LENGTH_SHORT).show()
        return
    }
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(parsed.toString())))
    }.onFailure {
        Toast.makeText(context, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show()
    }
}

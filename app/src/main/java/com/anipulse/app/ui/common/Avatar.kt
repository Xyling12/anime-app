package com.anipulse.app.ui.common

import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import com.anipulse.app.R

/** 12 иллюстрированных аниме-аватаров (общие с веб-версией). Индекс = id на сервере. */
val AVATAR_PRESETS: List<Pair<List<Color>, String>> = listOf(
    listOf(Color(0xFF7C4DFF), Color(0xFFFF4D8D)) to "Кибер-импульс",
    listOf(Color(0xFFFF4D8D), Color(0xFFFF9D4D)) to "Багровый клинок",
    listOf(Color(0xFF4DC3FF), Color(0xFF7C4DFF)) to "Полуночная луна",
    listOf(Color(0xFF66BB6A), Color(0xFF4DC3FF)) to "Дух ветра",
    listOf(Color(0xFFFF9D4D), Color(0xFFFFD54F)) to "Звёздный маг",
    listOf(Color(0xFFEF5350), Color(0xFF7C4DFF)) to "Маска Они",
    listOf(Color(0xFF7C4DFF), Color(0xFF4DFFC3)) to "Лазурный дракон",
    listOf(Color(0xFFFF4D8D), Color(0xFFB39DFF)) to "Ночная сакура",
    listOf(Color(0xFF29B6F6), Color(0xFF66BB6A)) to "Теневой ронин",
    listOf(Color(0xFF9B7BFF), Color(0xFFFF4D8D)) to "Неоновый кот",
    listOf(Color(0xFFFFD54F), Color(0xFFFF4D8D)) to "Ночной рамен",
    listOf(Color(0xFF4DC3FF), Color(0xFFFF4D8D)) to "Lo-Fi дождь",
)

@DrawableRes
private val AVATAR_DRAWABLES: IntArray = intArrayOf(
    R.drawable.avatar_0,
    R.drawable.avatar_1,
    R.drawable.avatar_2,
    R.drawable.avatar_3,
    R.drawable.avatar_4,
    R.drawable.avatar_5,
    R.drawable.avatar_6,
    R.drawable.avatar_7,
    R.drawable.avatar_8,
    R.drawable.avatar_9,
    R.drawable.avatar_10,
    R.drawable.avatar_11,
)

/**
 * id >= 0 — иллюстрированный пресет; id == -1 — кастомная аватарка пользователя
 * (грузится по нику с шлюза /alapi/avatar-img).
 */
@Composable
fun Avatar(
    id: Int,
    size: Dp,
    modifier: Modifier = Modifier,
    nick: String? = null,
    rev: Int = 0,
    accountId: Long? = null,
    supporterFrame: String? = null,
    animateFrame: Boolean = true,
) {
    AnimeAvatarFrame(
        frame = supporterFrame,
        size = size,
        modifier = modifier,
        animateFrame = animateFrame,
    ) {
        val innerMod = Modifier.size(size).clip(CircleShape)
        if (id == -1 && !nick.isNullOrBlank()) {
            val ctx = androidx.compose.ui.platform.LocalContext.current
            val cacheKey = "avatar_${accountId ?: nick.lowercase()}_$rev"
            val request = androidx.compose.runtime.remember(ctx, nick, rev, cacheKey) {
                coil.request.ImageRequest.Builder(ctx)
                    .data(com.anipulse.app.data.Api.GATEWAY + "avatar-img?nick=" + java.net.URLEncoder.encode(nick, "UTF-8") + "&v=" + rev)
                    // Неизменяемый accountId + rev исключают показ старой картинки при смене аватара или ника.
                    .memoryCacheKey(cacheKey)
                    .diskCacheKey(cacheKey)
                    .placeholder(R.drawable.avatar_0)
                    .error(R.drawable.avatar_0)
                    .crossfade(false)
                    .build()
            }
            coil.compose.AsyncImage(
                model = request,
                contentDescription = null,
                modifier = innerMod.background(MaterialTheme.colorScheme.surface),
                contentScale = ContentScale.Crop,
            )
        } else {
            val idx = id.coerceIn(0, AVATAR_DRAWABLES.lastIndex)
            Image(
                painter = painterResource(AVATAR_DRAWABLES[idx]),
                contentDescription = AVATAR_PRESETS[idx].second,
                modifier = innerMod.background(MaterialTheme.colorScheme.surface),
                contentScale = ContentScale.Crop,
            )
        }
    }
}

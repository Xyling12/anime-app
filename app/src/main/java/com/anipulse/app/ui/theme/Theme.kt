package com.anipulse.app.ui.theme

import android.os.Build
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import com.anipulse.app.R

val LocalAniPulseDark = compositionLocalOf { true }

object AniPulseTokens {
    val Magenta = Color(0xFFFF4D8D)
    val Violet = Color(0xFF7C4DFF)

    val ElevatedSurface: Color
        @Composable get() = if (LocalAniPulseDark.current) Color(0xFF14141C) else Color(0xFFFFFFFF)

    val CardSurface: Color
        @Composable get() = if (LocalAniPulseDark.current) Color(0xFF191821) else Color(0xFFFFFFFF)

    val RatingGold: Color
        @Composable get() = if (LocalAniPulseDark.current) Color(0xFFF5C542) else Color(0xFFD97706)
}

private val DarkColors = darkColorScheme(
    primary = Color(0xFFFF4D8D),
    onPrimary = Color(0xFF0F1015),
    primaryContainer = Color(0xFF331826),
    onPrimaryContainer = Color(0xFFFFB4CE),
    secondary = Color(0xFF7C4DFF),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFF231D42),
    onSecondaryContainer = Color(0xFFD6C8FF),
    background = Color(0xFF0F1015),
    surface = Color(0xFF191821),
    surfaceVariant = Color(0xFF24242F),
    onBackground = Color(0xFFF4F2F9),
    onSurface = Color(0xFFF4F2F9),
    onSurfaceVariant = Color(0xFFA09DB4),
    outline = Color(0xFF3A3947),
    outlineVariant = Color(0xFF24242F),
)

// Светлая тема AniPulse: чистый минимализм, мягкий светлый фон, белые карточки, фирменный розовый пульс
private val LightColors = lightColorScheme(
    primary = Color(0xFFE62E73),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFFFE3EC),
    onPrimaryContainer = Color(0xFF90003E),
    secondary = Color(0xFF6B3DFF),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFF0EBFF),
    onSecondaryContainer = Color(0xFF3700B3),
    background = Color(0xFFF7F7FB),
    surface = Color(0xFFFFFFFF),
    surfaceVariant = Color(0xFFEEF0F6),
    onBackground = Color(0xFF14141C),
    onSurface = Color(0xFF14141C),
    onSurfaceVariant = Color(0xFF5C5A70),
    outline = Color(0xFFCBD0DF),
    outlineVariant = Color(0xFFE2E4EC),
)

@OptIn(ExperimentalTextApi::class)
private val Onest = FontFamily(
    Font(R.font.onest, weight = FontWeight.Normal),
    Font(R.font.onest, weight = FontWeight.Medium, variationSettings = FontVariation.Settings(FontVariation.weight(500))),
    Font(R.font.onest, weight = FontWeight.SemiBold, variationSettings = FontVariation.Settings(FontVariation.weight(600))),
    Font(R.font.onest, weight = FontWeight.Bold, variationSettings = FontVariation.Settings(FontVariation.weight(700))),
)

private val baseTypography = Typography()
private val aniPulseTypography = with(baseTypography) {
    Typography(
        displayLarge = displayLarge.copy(fontFamily = Onest), displayMedium = displayMedium.copy(fontFamily = Onest), displaySmall = displaySmall.copy(fontFamily = Onest),
        headlineLarge = headlineLarge.copy(fontFamily = Onest), headlineMedium = headlineMedium.copy(fontFamily = Onest), headlineSmall = headlineSmall.copy(fontFamily = Onest),
        titleLarge = titleLarge.copy(fontFamily = Onest), titleMedium = titleMedium.copy(fontFamily = Onest), titleSmall = titleSmall.copy(fontFamily = Onest),
        bodyLarge = bodyLarge.copy(fontFamily = Onest), bodyMedium = bodyMedium.copy(fontFamily = Onest), bodySmall = bodySmall.copy(fontFamily = Onest),
        labelLarge = labelLarge.copy(fontFamily = Onest), labelMedium = labelMedium.copy(fontFamily = Onest), labelSmall = labelSmall.copy(fontFamily = Onest),
    )
}

@Composable
fun AnimeLibTheme(
    darkTheme: Boolean = true,
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        darkTheme -> DarkColors
        else -> LightColors
    }
    CompositionLocalProvider(LocalAniPulseDark provides darkTheme) {
        MaterialTheme(colorScheme = colorScheme, typography = aniPulseTypography, content = content)
    }
}

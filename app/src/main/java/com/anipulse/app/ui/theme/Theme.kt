package com.anipulse.app.ui.theme

import android.os.Build
import androidx.compose.material3.ColorScheme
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
val LocalAniPulseAccent = compositionLocalOf { "default" }

object AniPulseTokens {
    val Magenta = Color(0xFFFF4D8D)
    val Violet = Color(0xFF7C4DFF)
    val GoldDark = Color(0xFFF5C542)
    val GoldLight = Color(0xFFB45309)

    val ElevatedSurface: Color
        @Composable get() = when {
            !LocalAniPulseDark.current -> Color(0xFFFFFFFF)
            LocalAniPulseAccent.current == "oled" -> Color(0xFF050508)
            else -> Color(0xFF14141C)
        }

    val CardSurface: Color
        @Composable get() = when {
            !LocalAniPulseDark.current -> Color(0xFFFFFFFF)
            LocalAniPulseAccent.current == "oled" -> Color(0xFF0B0B10)
            else -> Color(0xFF191821)
        }

    val RatingGold: Color
        @Composable get() = if (LocalAniPulseDark.current) GoldDark else GoldLight

    val Gold: Color
        @Composable get() = RatingGold

    val Success: Color
        @Composable get() = if (LocalAniPulseDark.current) Color(0xFF34D399) else Color(0xFF047857)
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

private val LightColors = lightColorScheme(
    primary = Color(0xFFD61F69),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFFFE4EE),
    onPrimaryContainer = Color(0xFF6B0A31),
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

/** Применяет палитру «Хранителя» поверх базовой тёмной или светлой схемы Obsidian Cinema. */
fun applyAccentPalette(base: ColorScheme, darkTheme: Boolean, accentTheme: String): ColorScheme =
    when (accentTheme.lowercase()) {
        "oled" -> if (darkTheme) {
            base.copy(
                background = Color(0xFF000000),
                surface = Color(0xFF0B0B10),
                surfaceVariant = Color(0xFF14141D),
                outline = Color(0xFF2D2D3D),
                outlineVariant = Color(0xFF1A1A26),
                primary = Color(0xFF38BDF8),
                onPrimary = Color(0xFF030712),
                primaryContainer = Color(0xFF0C2233),
                onPrimaryContainer = Color(0xFFBAE6FD),
                secondary = Color(0xFF818CF8),
            )
        } else {
            base.copy(
                primary = Color(0xFF0369A1),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFE0F2FE),
                onPrimaryContainer = Color(0xFF082F49),
                secondary = Color(0xFF4338CA),
            )
        }
        "kitsune" -> if (darkTheme) {
            base.copy(
                primary = Color(0xFFF59E0B),
                onPrimary = Color(0xFF140C02),
                primaryContainer = Color(0xFF332106),
                onPrimaryContainer = Color(0xFFFDE68A),
                secondary = Color(0xFFEA580C),
            )
        } else {
            base.copy(
                primary = Color(0xFFB45309),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFFEF3C7),
                onPrimaryContainer = Color(0xFF451A03),
                secondary = Color(0xFFC2410C),
            )
        }
        "neon" -> if (darkTheme) {
            base.copy(
                primary = Color(0xFF22D3EE),
                onPrimary = Color(0xFF04131A),
                primaryContainer = Color(0xFF0B2A36),
                onPrimaryContainer = Color(0xFFA5F3FC),
                secondary = Color(0xFF818CF8),
            )
        } else {
            base.copy(
                primary = Color(0xFF0E7490),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFCFFAFE),
                onPrimaryContainer = Color(0xFF083344),
                secondary = Color(0xFF4F46E5),
            )
        }
        "sakura" -> if (darkTheme) {
            base.copy(
                primary = Color(0xFFF472B6),
                onPrimary = Color(0xFF1B0612),
                primaryContainer = Color(0xFF351328),
                onPrimaryContainer = Color(0xFFFBCFE8),
                secondary = Color(0xFFC084FC),
            )
        } else {
            base.copy(
                primary = Color(0xFFBE185D),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFFCE7F3),
                onPrimaryContainer = Color(0xFF500724),
                secondary = Color(0xFF7E22CE),
            )
        }
        "crimson" -> if (darkTheme) {
            base.copy(
                primary = Color(0xFFF43F5E),
                onPrimary = Color(0xFF14060B),
                primaryContainer = Color(0xFF3A101B),
                onPrimaryContainer = Color(0xFFFECDD3),
                secondary = Color(0xFFBE123C),
            )
        } else {
            base.copy(
                primary = Color(0xFFBE123C),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFFFE4E6),
                onPrimaryContainer = Color(0xFF4C0519),
                secondary = Color(0xFF9F1239),
            )
        }
        "emerald" -> if (darkTheme) {
            base.copy(
                primary = Color(0xFF10B981),
                onPrimary = Color(0xFF03150E),
                primaryContainer = Color(0xFF082D21),
                onPrimaryContainer = Color(0xFFA7F3D0),
                secondary = Color(0xFF06B6D4),
            )
        } else {
            base.copy(
                primary = Color(0xFF047857),
                onPrimary = Color.White,
                primaryContainer = Color(0xFFD1FAE5),
                onPrimaryContainer = Color(0xFF022C22),
                secondary = Color(0xFF0E7490),
            )
        }
        else -> base
    }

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
    accentTheme: String = "default",
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val baseScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        darkTheme -> DarkColors
        else -> LightColors
    }
    val colorScheme = applyAccentPalette(baseScheme, darkTheme, accentTheme)
    CompositionLocalProvider(
        LocalAniPulseDark provides darkTheme,
        LocalAniPulseAccent provides accentTheme,
    ) {
        MaterialTheme(colorScheme = colorScheme, typography = aniPulseTypography, content = content)
    }
}

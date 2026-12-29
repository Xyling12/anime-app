package com.anipulse.app.ui.qa

import android.view.KeyEvent
import com.anipulse.app.data.shikimori.normalizeRelationLabel
import com.anipulse.app.ui.player.resolvePipAspectRatioPair
import com.anipulse.app.ui.player.resolveTvSeekDirectionForKeyCode
import com.anipulse.app.ui.player.shouldRenderAnime4kSurface
import com.anipulse.app.ui.shouldShowBackToHomeShortcut
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Qa01TriageTest {

    @Test
    fun watchOrderRelationLabelsNeverShowCrypticObobshchenie() {
        assertEquals("Пересказ", normalizeRelationLabel("summary", "Обобщение"))
        assertEquals("Пересказ", normalizeRelationLabel(null, "Обобщ..."))
        assertEquals("Спин-офф", normalizeRelationLabel("spin_off", "Ответвление"))
        assertEquals("Дополнение", normalizeRelationLabel("side_story", "Побочная история"))
        assertEquals("Другая версия", normalizeRelationLabel("alternative_version", "Альтернативная версия"))
        assertEquals("Продолжение", normalizeRelationLabel("sequel", "Продолжение"))
    }

    @Test
    fun deepSequelBackToHomeShortcutTriggersOnlyFromNestedTitle() {
        assertFalse(shouldShowBackToHomeShortcut(null))
        assertFalse(shouldShowBackToHomeShortcut("home"))
        assertFalse(shouldShowBackToHomeShortcut("catalog"))
        assertTrue(shouldShowBackToHomeShortcut("title/{animeId}?resumeEpisode={resumeEpisode}&roomCode={roomCode}"))
        assertTrue(shouldShowBackToHomeShortcut("title/52991"))
    }

    @Test
    fun pipDisablesAnime4kGlSurfaceAndClampsAspectRatio() {
        assertTrue(shouldRenderAnime4kSurface(anime4kEnabled = true, anime4kSupported = true, isInPipMode = false))
        assertFalse(shouldRenderAnime4kSurface(anime4kEnabled = true, anime4kSupported = true, isInPipMode = true))
        assertFalse(shouldRenderAnime4kSurface(anime4kEnabled = false, anime4kSupported = true, isInPipMode = false))
        assertEquals(16 to 9, resolvePipAspectRatioPair(0, 0))
        assertEquals(238 to 100, resolvePipAspectRatioPair(3000, 1000))
        assertEquals(42 to 100, resolvePipAspectRatioPair(400, 2000))
    }

    @Test
    fun smartTvRemoteSeekHandlesMediaAndDpadKeys() {
        // Выделенные кнопки перемотки работают даже при открытых контролах
        assertEquals(-1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_REWIND, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))
        assertEquals(-1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))
        assertEquals(-1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))
        assertEquals(1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))
        assertEquals(1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_STEP_FORWARD, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))
        assertEquals(1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_SKIP_FORWARD, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))

        // Стрелки D-pad перематывают при скрытых контролах или в фокусе на таймлайне
        assertEquals(-1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_DPAD_LEFT, controlsVisible = false, seekBarFocused = false, anyMenuOpen = false))
        assertEquals(1, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_DPAD_RIGHT, controlsVisible = true, seekBarFocused = true, anyMenuOpen = false))
        // При открытых контролах вне таймлайна D-pad остаётся для навигации по кнопкам
        assertEquals(0, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_DPAD_LEFT, controlsVisible = true, seekBarFocused = false, anyMenuOpen = false))
        // При открытом меню перемотка не перехватывает клавиши
        assertEquals(0, resolveTvSeekDirectionForKeyCode(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, controlsVisible = false, seekBarFocused = false, anyMenuOpen = true))
    }
}

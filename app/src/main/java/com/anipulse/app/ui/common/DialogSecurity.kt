package com.anipulse.app.ui.common

import android.os.Build
import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.window.DialogWindowProvider

/**
 * Защита диалогов от tapjacking / overlay-атак и (опционально) скриншотов:
 * блокирует клики при перекрытии чужими окнами и скрывает сторонние overlay-окна на Android 12+.
 */
@Composable
fun SecureDialogWindow(flagSecure: Boolean = true) {
    val view = LocalView.current
    SideEffect {
        view.filterTouchesWhenObscured = true
        val dialogWindow = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
        if (flagSecure) {
            dialogWindow.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        dialogWindow.decorView.filterTouchesWhenObscured = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { dialogWindow.setHideOverlayWindows(true) }
        }
    }
}

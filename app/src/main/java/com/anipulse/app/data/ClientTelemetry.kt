package com.anipulse.app.data

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import com.anipulse.app.BuildConfig

/**
 * Определяет канал установки (RuStore, Яндекс ТВ, Telegram, 4PDA/сайт) и тип устройства
 * (phone / tablet / tv) для обезличенной аналитики.
 */
object ClientTelemetry {

    fun detectInstallSource(context: Context): String {
        val installer = runCatching {
            val pm = context.packageManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                pm.getInstallSourceInfo(context.packageName).installingPackageName
            } else {
                @Suppress("DEPRECATION")
                pm.getInstallerPackageName(context.packageName)
            }
        }.getOrNull()
        return classifyInstaller(installer, BuildConfig.ENABLE_OTA)
    }

    internal fun classifyInstaller(installerPackage: String?, enableOta: Boolean): String {
        val pkg = installerPackage?.trim()?.lowercase().orEmpty()
        return when {
            pkg == "ru.vk.store" || pkg.contains("rustore") -> "rustore"
            pkg.contains("chrome") ||
                pkg.contains("browser") ||
                pkg.contains("firefox") ||
                pkg.contains("opera") ||
                pkg.contains("edge") ||
                pkg.contains("vivaldi") -> "browser_apk"
            pkg.contains("yandex") -> "yandex_tv"
            pkg.contains("telegram") || pkg.contains("nekogram") || pkg.contains("ayugram") -> "telegram"
            pkg == "com.android.vending" -> "google_play"
            pkg.contains("4pda") -> "4pda"
            !enableOta -> "rustore_store"
            else -> "direct_apk"
        }
    }

    fun detectDeviceType(context: Context): String {
        val uiMode = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        val isTvMode = uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
        val pm = context.packageManager
        val hasTvFeature = pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
            @Suppress("DEPRECATION")
            pm.hasSystemFeature(PackageManager.FEATURE_TELEVISION)
        if (isTvMode || hasTvFeature) return "tv"
        val sw = context.resources.configuration.smallestScreenWidthDp
        return if (sw >= 600) "tablet" else "phone"
    }
}

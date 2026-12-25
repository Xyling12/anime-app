package com.anipulse.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class ClientTelemetryTest {

    @Test
    fun `classifies store and sideload installers accurately`() {
        assertEquals("rustore", ClientTelemetry.classifyInstaller("ru.vk.store", enableOta = false))
        assertEquals("yandex_tv", ClientTelemetry.classifyInstaller("com.yandex.tv.home", enableOta = false))
        assertEquals("browser_apk", ClientTelemetry.classifyInstaller("com.yandex.browser", enableOta = true))
        assertEquals("browser_apk", ClientTelemetry.classifyInstaller("com.yandex.browser.lite", enableOta = false))
        assertEquals("telegram", ClientTelemetry.classifyInstaller("org.telegram.messenger", enableOta = true))
        assertEquals("browser_apk", ClientTelemetry.classifyInstaller("com.android.chrome", enableOta = true))
        assertEquals("rustore_store", ClientTelemetry.classifyInstaller(null, enableOta = false))
        assertEquals("direct_apk", ClientTelemetry.classifyInstaller(null, enableOta = true))
    }
}

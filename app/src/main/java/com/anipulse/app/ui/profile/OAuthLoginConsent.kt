package com.anipulse.app.ui.profile

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

internal enum class OAuthLoginProvider(val slug: String, val title: String) {
    YANDEX("yandex", "Яндекс"),
    VK("vk", "VK"),
}

/** Согласия действуют только для одного выбранного сервиса и одного перехода в браузер. */
internal class OAuthLoginConsent {
    var provider by mutableStateOf<OAuthLoginProvider?>(null)
        private set
    var terms by mutableStateOf(false)
        private set
    var personalData by mutableStateOf(false)
        private set
    val ready: Boolean get() = provider != null && terms && personalData

    fun select(next: OAuthLoginProvider?) {
        terms = false
        personalData = false
        provider = next
    }

    fun toggleTerms() {
        if (provider != null) terms = !terms
    }

    fun togglePersonalData() {
        if (provider != null) personalData = !personalData
    }

    fun proceed(expected: OAuthLoginProvider, busy: Boolean, launch: (String) -> Unit) {
        if (busy || !ready || provider != expected) return
        // До внешнего вызова. Второй клик до перерисовки уже не может повторить переход.
        select(null)
        launch(expected.slug)
    }
}

package com.anipulse.app.ui.profile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OAuthLoginConsentTest {
    @Test
    fun neitherConsentAloneStartsLoginAndBusyBlocksTheExplicitAction() {
        for (provider in OAuthLoginProvider.values()) {
            val consent = OAuthLoginConsent()
            val opened = mutableListOf<String>()
            fun submit(busy: Boolean = false) = consent.proceed(provider, busy) { opened.add(it) }
            submit()
            consent.select(provider)
            submit()
            consent.toggleTerms()
            submit()
            consent.toggleTerms()
            consent.togglePersonalData()
            submit()
            consent.toggleTerms()
            assertTrue(consent.ready)
            submit(busy = true)
            assertTrue(opened.isEmpty())
            submit()
            assertEquals(listOf(provider.slug), opened)
        }
    }

    @Test
    fun cancelAndProviderChangeDiscardBothSelections() {
        val consent = OAuthLoginConsent()
        consent.select(OAuthLoginProvider.VK)
        consent.toggleTerms()
        consent.togglePersonalData()
        consent.select(null)
        assertNull(consent.provider)
        assertFalse(consent.terms)
        assertFalse(consent.personalData)
        consent.select(OAuthLoginProvider.VK)
        assertFalse(consent.ready)
        consent.toggleTerms()
        consent.togglePersonalData()
        consent.select(OAuthLoginProvider.YANDEX)
        assertFalse(consent.terms)
        assertFalse(consent.personalData)
        consent.toggleTerms()
        consent.togglePersonalData()
        consent.proceed(OAuthLoginProvider.VK, false) { error("Запоздалый клик другого сервиса") }
        assertTrue(consent.ready)
    }

    @Test
    fun repeatedTapCannotLaunchTwiceEvenBeforeBrowserOpens() {
        val consent = OAuthLoginConsent()
        val provider = OAuthLoginProvider.VK
        val opened = mutableListOf<String>()
        consent.select(provider)
        consent.togglePersonalData()
        consent.toggleTerms()
        consent.proceed(provider, false) { slug ->
            opened.add(slug)
            assertNull(consent.provider)
            assertFalse(consent.ready)
            consent.proceed(provider, false) { opened.add(it) }
        }
        consent.proceed(provider, false) { opened.add(it) }
        assertEquals(listOf("vk"), opened)
        assertFalse(consent.terms)
        assertFalse(consent.personalData)
    }
}

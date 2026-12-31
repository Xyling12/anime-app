package com.anipulse.app.data

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class AuthRequestConsentTest {
    @Test
    fun passwordLoginDoesNotRecordConsentEvenWithDefaultsEnabled() {
        val request = LoginRequest("viewer", java.util.UUID.randomUUID().toString())
        for (defaults in listOf(false, true)) {
            val json = Json { encodeDefaults = defaults }
            val body = json.parseToJsonElement(json.encodeToString(request)).jsonObject
            assertEquals(setOf("login", "password"), body.keys)
        }
    }

    @Test
    fun registrationStillCarriesBothExplicitChoices() {
        val request = RegisterRequest(
            nick = "viewer",
            email = "viewer@example.invalid",
            password = java.util.UUID.randomUUID().toString(),
            acceptTerms = true,
            privacyConsent = true,
        )
        val body = Json.parseToJsonElement(Json.encodeToString(request)).jsonObject
        assertEquals(true, body.getValue("acceptTerms").jsonPrimitive.boolean)
        assertEquals(true, body.getValue("privacyConsent").jsonPrimitive.boolean)
    }
}

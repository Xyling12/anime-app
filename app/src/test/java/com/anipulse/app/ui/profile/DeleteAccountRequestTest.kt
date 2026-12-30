package com.anipulse.app.ui.profile

import com.anipulse.app.data.DeleteAccountRequest
import com.anipulse.app.data.SupporterInfoDto
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeleteAccountRequestTest {
    // Настройки NetworkModule. Значения по умолчанию в запрос не попадают.
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }
    private fun encoded(request: DeleteAccountRequest) =
        json.parseToJsonElement(json.encodeToString(request)).jsonObject

    @Test
    fun accountConfirmationIsRequiredEvenWithoutPasswordAndOptionalUnsubscribe() {
        val request = DeleteAccountRequest(confirm = "DELETE")
        val body = encoded(request)
        assertEquals(JsonPrimitive("DELETE"), body["confirm"])
        assertFalse("password" in body)
        assertFalse("deleteBotSubscriptions" in body)
        assertFalse(json.decodeFromString<DeleteAccountRequest>(body.toString()).deleteBotSubscriptions)
        assertTrue(runCatching { json.decodeFromString<DeleteAccountRequest>("{}") }.isFailure)
    }

    @Test
    fun onlyExplicitSelectionForLinkedBotsSendsTheBoolean() {
        val telegram = SupporterInfoDto(tgLinked = true)
        for ((account, names) in listOf(
            ProfileState() to emptyList<String>(),
            ProfileState(linked = listOf("yandex")) to emptyList<String>(),
            ProfileState(supporter = telegram) to listOf("Telegram"),
            ProfileState(linked = listOf("vk")) to listOf("VK"),
            ProfileState(supporter = telegram, linked = listOf("vk", "yandex")) to listOf("Telegram", "VK"),
        )) {
            assertEquals(names, account.linkedBotsForDeletion())
            for (selected in listOf(false, true)) {
                val value = java.util.UUID.randomUUID().toString()
                val body = encoded(account.accountDeletionRequest(value, selected))
                assertEquals(JsonPrimitive("DELETE"), body["confirm"])
                assertEquals(JsonPrimitive(value), body["password"])
                if (selected && names.isNotEmpty()) {
                    assertEquals(JsonPrimitive(true), body["deleteBotSubscriptions"])
                } else {
                    assertFalse("deleteBotSubscriptions" in body)
                }
            }
        }
    }

    @Test
    fun socialAccountCanUnsubscribeWithoutSendingAnEmptyPassword() {
        val account = ProfileState(linked = listOf("vk"))
        val body = encoded(account.accountDeletionRequest("  ", true))
        assertEquals(JsonPrimitive("DELETE"), body["confirm"])
        assertEquals(JsonPrimitive(true), body["deleteBotSubscriptions"])
        assertFalse("password" in body)
    }
}

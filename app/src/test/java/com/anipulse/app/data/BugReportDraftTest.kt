package com.anipulse.app.data

import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class BugReportDraftTest {
    private fun payload(draft: BugReportDraft) = Json.parseToJsonElement(
        Json.encodeToString(draft.toRequest("TV", "Android 14", "test")),
    ).jsonObject

    @Test
    fun missingVideoKeepsTitleAndDiagnosticsWithoutContact() {
        val details = ShikiAnimeDetails(id = 41L, name = "Title", russian = "Тайтл", episodesAired = 2, episodes = 9)
        val body = payload(BugReportDraft.missingVideo(details.id, details))
        assertEquals("Нет видео для тайтла #41 «Тайтл» (статус: ?, серий: 2/9)", body.getValue("text").jsonPrimitive.content)
        assertEquals("TV", body.getValue("device").jsonPrimitive.content)
        assertEquals("Android 14", body.getValue("osVersion").jsonPrimitive.content)
        assertEquals("test", body.getValue("appVersion").jsonPrimitive.content)
        assertFalse("contact" in body)
    }

    @Test
    fun contactRequiresInputAndIsNotReusedAcrossReports() {
        val draft = BugReportDraft().copy(text = "  Сбой  ")
        assertEquals("", draft.contact)
        assertEquals("Сбой", payload(draft).getValue("text").jsonPrimitive.content)
        assertFalse("contact" in payload(draft))
        val filled = draft.copy(contact = "  reply@example.invalid ")
        assertEquals("reply@example.invalid", payload(filled).getValue("contact").jsonPrimitive.content)
        assertFalse("contact" in payload(filled.copy(contact = "  ")))
        assertFalse("contact" in payload(BugReportDraft(text = "Другой сбой")))
    }
}

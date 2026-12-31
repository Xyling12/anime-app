package com.anipulse.app.data

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class CrashReporterTest {

    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun `redactSensitive strips bearer jwt and query secrets`() {
        val fakeJwt = listOf("eyJ" + "hbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "signature123").joinToString(".")
        val fakeAniPulseToken = "42.1712345678901." + "a".repeat(64) // gitleaks:allow — тестовая фикстура
        val raw = "HTTP failed Authorization: Bearer secret_token_12345+abc/def= " +
            "jwt=$fakeJwt " +
            "ap=$fakeAniPulseToken " +
            "{\"token\":\"json_tok_123\",\"password\":\"qwerty12345\"} " +
            "url=https://anipulsetv.ru/auth?code=abcdef987654&episode=1&token=xyz"

        val redacted = CrashReporter.redactSensitive(raw)

        assertFalse(redacted.contains("secret_token_12345"))
        assertFalse(redacted.contains("+abc/def="))
        assertFalse(redacted.contains("signature123"))
        assertFalse(redacted.contains("a".repeat(64)))
        assertFalse(redacted.contains("json_tok_123"))
        assertFalse(redacted.contains("qwerty12345"))
        assertFalse(redacted.contains("abcdef987654"))
        assertFalse(redacted.contains("=xyz"))
        assertTrue(redacted.contains("Bearer [REDACTED]"))
        assertTrue(redacted.contains("[JWT]"))
        assertTrue(redacted.contains("[ANIPULSE_TOKEN]"))
        assertTrue(redacted.contains("\"token\":\"[REDACTED]\""))
        assertTrue(redacted.contains("\"password\":\"[REDACTED]\""))
        assertTrue(redacted.contains("code=[REDACTED]"))
        assertTrue(redacted.contains("token=[REDACTED]"))
        assertTrue(redacted.contains("episode=1"))

        val linkRaw = "OAuth url=https://anipulsetv.ru/alapi/auth/vk?state=link.secretCode999&keep=1 and state=consent.2026-07-22"
        val linkRedacted = CrashReporter.redactSensitive(linkRaw)
        assertFalse(linkRedacted.contains("secretCode999"))
        assertTrue(linkRedacted.contains("state=[REDACTED]"))
        assertTrue(linkRedacted.contains("state=consent.2026-07-22"))
    }

    @Test
    fun `redactSensitive strips emails compound json keys cookies and sig params`() {
        val raw = buildString {
            appendLine("Contact: alice.smith+test@example.org failed login")
            appendLine("""{"pollSecret":"ps_123","authToken":"at_456","db_passphrase":"db_789","access_token":"acc_1","refresh_token":"ref_2","email":"bob@mail.ru"}""")
            appendLine("Cookie: session=abc123; csrf=xyz987")
            appendLine("Set-Cookie: sid=topsecret; HttpOnly; Secure")
            append("HLS: https://cdn.example/video.m3u8?sig=deadbeef99&episode=5")
        }

        val redacted = CrashReporter.redactSensitive(raw)

        assertFalse(redacted.contains("alice.smith+test@example.org"))
        assertFalse(redacted.contains("ps_123"))
        assertFalse(redacted.contains("at_456"))
        assertFalse(redacted.contains("db_789"))
        assertFalse(redacted.contains("acc_1"))
        assertFalse(redacted.contains("ref_2"))
        assertFalse(redacted.contains("bob@mail.ru"))
        assertFalse(redacted.contains("session=abc123"))
        assertFalse(redacted.contains("sid=topsecret"))
        assertFalse(redacted.contains("deadbeef99"))

        assertTrue(redacted.contains("[EMAIL]"))
        assertTrue(redacted.contains("\"pollSecret\":\"[REDACTED]\""))
        assertTrue(redacted.contains("\"authToken\":\"[REDACTED]\""))
        assertTrue(redacted.contains("\"db_passphrase\":\"[REDACTED]\""))
        assertTrue(redacted.contains("\"access_token\":\"[REDACTED]\""))
        assertTrue(redacted.contains("\"refresh_token\":\"[REDACTED]\""))
        assertTrue(redacted.contains("\"email\":\"[REDACTED]\""))
        assertTrue(redacted.contains("Cookie: [REDACTED]"))
        assertTrue(redacted.contains("Set-Cookie: [REDACTED]"))
        assertTrue(redacted.contains("sig=[REDACTED]"))
        assertTrue(redacted.contains("episode=5"))
    }

    @Test
    fun `buildRecord formats metadata caps length and sanitizes message`() {
        val longMsg = "Bearer top_secret_999 " + "x".repeat(4000)
        val record = CrashReporter.buildRecord(
            threadName = "main",
            throwable = IllegalStateException(longMsg),
            versionName = "1.0.0",
            versionCode = 32,
            device = "Pixel Tablet",
            osVersion = "Android 15",
            abis = "arm64-v8a",
            timestampMs = 1_700_000_000_000L,
        )

        assertTrue(record.reportText.length <= CrashReporter.MAX_REPORT_CHARS)
        assertTrue(record.reportText.contains("[CRASH] AniPulse v1.0.0 (32)"))
        assertTrue(record.reportText.contains("ABI: arm64-v8a"))
        assertTrue(record.reportText.contains("Поток: main"))
        assertFalse(record.reportText.contains("top_secret_999"))
        assertFalse(record.summary.contains("top_secret_999"))
    }

    @Test
    fun `new reports never store a contact from the thread name`() {
        val file = tmp.newFile()
        val record = workerCrash("download-reply@example.invalid")
        CrashReporter.saveToFile(file, record)

        assertEquals("background", record.threadName)
        assertTrue(record.reportText.contains("Поток: background\n"))
        assertFalse(file.readText().contains("reply@example.invalid"))
        assertEquals(record, CrashReporter.readFromFile(file))
    }

    @Test
    fun `legacy thread names are removed on read without rewriting the report`() {
        val file = tmp.newFile()
        val name = "download-\nreply@example.invalid"
        val legacy = workerCrash("worker").copy(
            threadName = name,
            reportText = "[CRASH] AniPulse v1.0.0 (32)\nВремя: old | ABI: armeabi-v7a\n" +
                "Поток: $name\njava.lang.RuntimeException: boom\n\tat example.Worker.run(Worker.kt:9)",
        )
        file.writeText(Json.encodeToString(legacy))
        val original = file.readBytes()
        val restored = requireNotNull(CrashReporter.readFromFile(file))

        assertEquals("background", restored.threadName)
        assertFalse(restored.reportText.contains("reply@example.invalid"))
        assertFalse(restored.reportText.contains("download-"))
        assertTrue(restored.reportText.startsWith("[CRASH] AniPulse v1.0.0 (32)\n"))
        assertTrue(restored.reportText.contains("Поток: background\n"))
        assertTrue(restored.reportText.contains("example.Worker.run(Worker.kt:9)"))
        assertArrayEquals(original, file.readBytes())
    }

    @Test
    fun `a truncated legacy thread field cannot leave part of the name in the trace`() {
        val file = tmp.newFile()
        val prefix = "x".repeat(64)
        val legacy = workerCrash("worker").copy(
            threadName = prefix,
            reportText = "[CRASH] AniPulse v1.0.0 (32)\nПоток: $prefix\nprivate-detail\nreply@example.invalid\ntrace",
        )
        file.writeText(Json.encodeToString(legacy))
        val restored = requireNotNull(CrashReporter.readFromFile(file))

        assertFalse(restored.reportText.contains("private-detail"))
        assertFalse(restored.reportText.contains("reply@example.invalid"))
        assertTrue(restored.reportText.endsWith("RuntimeException: boom"))
    }

    private fun workerCrash(name: String) = CrashReporter.buildRecord(
        threadName = name,
        throwable = RuntimeException("boom"),
        versionName = "1.0.0",
        versionCode = 32,
        device = "Test",
        osVersion = "Android 14",
        abis = "armeabi-v7a",
        timestampMs = 1_700_000_000_000L,
    )

    @Test
    fun `save read and clear roundtrip works and handles broken json`() {
        val file = File(tmp.root, "last_crash.json")
        assertNull(CrashReporter.readFromFile(file))

        val record = workerCrash("worker-1")
        CrashReporter.saveToFile(file, record)

        val restored = CrashReporter.readFromFile(file)
        assertNotNull(restored)
        assertEquals(record, restored)

        CrashReporter.clearFile(file)
        assertFalse(file.exists())
        assertNull(CrashReporter.readFromFile(file))

        file.writeText("{not valid json", Charsets.UTF_8)
        assertNull(CrashReporter.readFromFile(file))
    }
}

package com.anipulse.app.ui.profile

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import okhttp3.ResponseBody.Companion.toResponseBody
import retrofit2.HttpException
import retrofit2.Response

class ProfileCollectionExportTest {
    @Test
    fun onlyRateLimitSuggestsWaitingAndDoesNotExposeServerText() {
        fun failure(code: Int) = HttpException(Response.error<Unit>(code, "Synthetic".toResponseBody()))
        assertEquals("Слишком много выгрузок. Повторите через 10 минут", collectionExportFailure(failure(429)))
        for (error in listOf(failure(409), failure(503), java.io.IOException("Synthetic"), null)) {
            assertEquals("Не удалось экспортировать коллекцию", collectionExportFailure(error))
        }
    }

    private val owner = ProfileState(userId = 1, nick = "First", activeProfileId = "p_one")
    private val scope = ProfileReadScope("a", "p_one", 1)
    private val payload = """{"nick":"First","profileId":"p_one","favorites":[{"animeId":42,"title":"Test"}]}"""

    @Test
    fun lateResponseCannotCreateFileAfterAccountSessionOrProfileChange() = runTest {
        val changes = listOf(
            scope to owner.copy(userId = 2),
            scope to owner.copy(nick = "Second"),
            ProfileReadScope("b", "p_one", 1) to owner,
            ProfileReadScope(null, "p_one", 1) to owner,
            ProfileReadScope("a", "main", 2) to owner.withActiveProfile("main"),
            ProfileReadScope("a", "p_one", 3) to owner,
        )
        for ((newScope, newState) in changes) {
            var active = scope
            var state = owner
            val request = ProfileCollectionExport(scope, owner)
            val started = CompletableDeferred<Unit>()
            val response = CompletableDeferred<String>()
            val result = async {
                request.run(
                    csv = false,
                    current = { request.accepts(active, state) },
                    fetch = { profile ->
                        assertEquals("p_one", profile)
                        started.complete(Unit)
                        response.await()
                    },
                    save = { _, _ -> error("Запоздалый ответ не должен создавать файл") },
                )
            }
            started.await()
            active = newScope
            state = newState
            response.complete(payload)
            assertNull(result.await())
        }
    }

    @Test
    fun differentResponseOwnerOrProfileCannotBeSaved() = runTest {
        val request = ProfileCollectionExport(scope, owner)
        for (invalid in listOf(payload.replace("First", "Second"), payload.replace("p_one", "main"), "{}")) {
            var saved = false
            val result = runCatching {
                request.run(
                    csv = true, current = { request.accepts(scope, owner) }, fetch = { invalid },
                    save = { _, _ -> saved = true; "file" },
                )
            }
            assertTrue(result.isFailure)
            assertFalse(saved)
        }
    }

    @Test
    fun writesOnlyRequestedSlotAndKeepsJsonAndCsvFormats() = runTest {
        for (csv in listOf(true, false)) {
            val active = ProfileReadScope("a", "main", 2)
            val state = owner.withActiveProfile("main")
            val request = ProfileCollectionExport(active, state)
            val response = payload.replace("p_one", "main")
            val path = request.run(
                csv, current = { request.accepts(active, state) },
                fetch = { profile -> assertNull(profile); response },
                save = { bytes, valid ->
                    finishCollectionExport(
                        valid,
                        write = {
                            val text = bytes.toString(Charsets.UTF_8)
                            if (csv) {
                                assertTrue(text.contains("\"42\",\"Test\""))
                                assertFalse(text.contains("First"))
                            } else {
                                assertEquals(response, text)
                            }
                        },
                        publish = { "saved" },
                        discard = { error("Полную копию удалять нельзя") },
                    )
                },
            )
            assertEquals("saved", path)
        }
    }

    @Test
    fun interruptedOrStaleFileIsDiscardedWithoutSuccess() {
        for (step in listOf("write", "publish", "changeDuringWrite", "changeDuringPublish")) {
            var valid = true
            var removed = 0
            var published = false
            val result = runCatching {
                finishCollectionExport(
                    valid = { valid },
                    write = {
                        if (step == "write") error("Ошибка записи")
                        if (step == "changeDuringWrite") valid = false
                    },
                    publish = {
                        if (step == "publish") error("Ошибка публикации")
                        published = true
                        if (step == "changeDuringPublish") valid = false
                        "saved"
                    },
                    discard = { removed++ },
                )
            }
            assertEquals(step == "write" || step == "publish", result.isFailure)
            assertEquals(step == "changeDuringPublish", published)
            assertNull(result.getOrNull())
            assertEquals(1, removed)
        }
    }
}

package com.anipulse.app.ui.profile

import com.anipulse.app.data.ShikimoriImportResponse
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileImportTest {
    private val owner = ProfileState(userId = 12, activeProfileId = "p_one")
    private val scope = ProfileReadScope("a", "p_one", 1)
    private val success = ShikimoriImportResponse(
        ok = true, nick = "Synthetic", imported = 4, skipped = 1, profileId = "p_one",
    )

    @Test
    fun lateSuccessOrRefusalCannotReachAnotherOwnerOrProfile() = runTest {
        val changes = listOf(
            scope to owner.copy(userId = 13),
            ProfileReadScope("b", "p_one", 1) to owner,
            ProfileReadScope(null, "p_one", 1) to owner,
            ProfileReadScope("a", "main", 2) to owner.withActiveProfile("main"),
            ProfileReadScope("a", "p_one", 3) to owner,
        )
        for ((newScope, newState) in changes) {
            for (response in listOf(success, success.copy(ok = false, error = "Synthetic"))) {
                var active = scope
                var state = owner
                val request = ProfileImport(scope, owner.userId)
                val started = CompletableDeferred<Unit>()
                val pending = CompletableDeferred<ShikimoriImportResponse>()
                val result = async {
                    request.run(
                        "Synthetic", true, { request.accepts(active, state) },
                        fetch = {
                            assertEquals("p_one", it.profileId)
                            assertTrue(it.includeHold)
                            started.complete(Unit)
                            pending.await()
                        },
                        sync = { throw AssertionError("Запоздалый результат не должен запускать синхронизацию") },
                        refresh = { error("Лишняя загрузка статистики") },
                        notifyChanged = { error("Лишнее оповещение") },
                    )
                }
                started.await()
                active = newScope
                state = newState
                pending.complete(response)
                assertNull(result.await())
            }
        }
    }

    @Test
    fun switchingWhileWaitingForSyncOrStatsStopsRemainingSteps() = runTest {
        for (stage in listOf("queue", "sync", "stats")) {
            val request = ProfileImport(scope, owner.userId)
            var active = scope
            fun switch() { active = ProfileReadScope("b", "p_one", 2) }
            val events = mutableListOf<String>()
            val message = request.run(
                "Synthetic", false, { request.accepts(active, owner) },
                fetch = { success },
                sync = { accepts ->
                    if (stage == "queue") switch()
                    if (accepts(owner.userId, scope.profileId)) events.add("sync")
                    if (stage == "sync") switch()
                },
                refresh = {
                    events.add("stats")
                    switch()
                },
                notifyChanged = { events.add("notify") },
            )
            assertNull(message)
            assertEquals(
                when (stage) {
                    "queue" -> emptyList()
                    "sync" -> listOf("sync")
                    else -> listOf("sync", "stats")
                },
                events,
            )
        }
    }

    @Test
    fun mismatchedResponseCannotRefreshMainAndSwitchClearsPreviousMessage() = runTest {
        val request = ProfileImport(scope, owner.userId)
        val result = request.run(
            "Synthetic", false, { request.accepts(scope, owner) },
            fetch = { success.copy(profileId = "main") },
            sync = { throw AssertionError("Другой профиль") },
            refresh = { error("Лишняя загрузка статистики") },
            notifyChanged = { error("Лишнее оповещение") },
        )
        assertEquals("Не удалось подтвердить профиль импорта", result)
        val changed = owner.copy(shikiImportBusy = true, shikiImportMessage = "Synthetic")
            .withActiveProfile("main")
        assertNull(changed.shikiImportMessage)
        assertFalse(changed.shikiImportBusy)
    }

    @Test
    fun currentRequestRefreshesOnceWithoutRevealingNickname() = runTest {
        val request = ProfileImport(scope, owner.userId)
        val events = mutableListOf<String>()
        val message = request.run(
            "Synthetic", false, { request.accepts(scope, owner) },
            fetch = { success },
            sync = { accepts ->
                assertFalse(accepts(13, scope.profileId))
                assertFalse(accepts(owner.userId, "main"))
                assertTrue(accepts(owner.userId, scope.profileId))
                events.add("sync")
            },
            refresh = { events.add("stats") },
            notifyChanged = { events.add("notify") },
        )
        assertEquals(listOf("sync", "stats", "notify"), events)
        assertEquals("Импортировано 4 тайтлов, пропущено 1", message)
    }
}

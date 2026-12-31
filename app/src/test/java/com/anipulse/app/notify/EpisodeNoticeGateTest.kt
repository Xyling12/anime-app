package com.anipulse.app.notify

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class EpisodeNoticeGateTest {
    private val first = episodeNoticeId("41")
    private val second = episodeNoticeId("42")

    @Test
    fun delayedScheduleUsesFreshSubscriptionsUnderLockAndDoesNotCancelResubscription() {
        val monitor = Any()
        var temporary = false
        var ids = emptySet<String>()
        val actions = mutableListOf<Pair<Boolean, Long?>>()
        fun schedule() = withEpisodeSchedule(monitor, { temporary }, {
            assertTrue(Thread.holdsLock(monitor))
            check(!temporary)
            ids
        }, 41L) { active, remove ->
            assertTrue(Thread.holdsLock(monitor))
            actions.add(active to remove)
        }
        val afterOpeningDatabase = ::schedule
        ids = setOf("41")
        afterOpeningDatabase()
        ids = setOf("42")
        schedule()
        ids = emptySet()
        schedule()
        temporary = true
        schedule()
        assertEquals(listOf(true to null, true to 41L, false to 41L), actions)
    }

    @Test
    fun individualWithdrawalPreservesOtherTitlesAndChannelsIncludingAfterRestart() {
        val gate = EpisodeNoticeGate { false }
        val legacy = PostedNotice(EPISODE_CHANNEL, null, first)
        val otherTitle = PostedNotice(EPISODE_CHANNEL, null, second)
        val download = PostedNotice("downloads", "download", first)
        val announcement = PostedNotice("announcements", null, second + 1)
        val shown = mutableListOf(legacy, otherTitle, download, announcement)
        fun cancel(tag: String?, id: Int) { shown.removeAll { it.tag == tag && it.id == id } }
        gate.withdraw(first, { shown }, ::cancel)
        assertEquals(listOf(otherTitle, download, announcement), shown)
        gate.withdraw(null, { shown }, ::cancel)
        assertEquals(listOf(download, announcement), shown)
    }

    @Test
    fun withdrawalWhilePostingCancelsEvenBeforeSystemListsNotice() {
        val gate = EpisodeNoticeGate { false }
        val generation = gate.generation
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val withdrawing = CountDownLatch(1)
        val shown = java.util.concurrent.ConcurrentHashMap.newKeySet<Pair<String?, Int>>()
        val pool = Executors.newFixedThreadPool(2)
        try {
            val publishing = pool.submit<Boolean> {
                gate.publish(generation, first, { true }) { tag, id ->
                    started.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                    shown.add(tag to id)
                }
            }
            assertTrue(started.await(5, TimeUnit.SECONDS))
            val logout = pool.submit {
                withdrawing.countDown()
                gate.withdraw(null, { emptyList() }) { tag, id -> shown.remove(tag to id) }
            }
            assertTrue(withdrawing.await(5, TimeUnit.SECONDS))
            release.countDown()
            assertTrue(publishing.get(5, TimeUnit.SECONDS))
            logout.get(5, TimeUnit.SECONDS)
            assertTrue(shown.isEmpty())
            // Список после повторного входа выглядит так же. Старый ответ всё равно непригоден.
            assertFalse(gate.publish(generation, first, { true }) { _, _ -> error("поздняя публикация") })
            assertTrue(gate.publish(gate.generation, first, { true }) { tag, id -> shown.add(tag to id) })
            assertEquals(1, shown.size)
        } finally {
            release.countDown()
            pool.shutdownNow()
        }
    }

    @Test
    fun staleOwnerBlockedAndTemporaryModeLeavesPersistentGuestNoticesAlone() {
        var temporary = false
        val gate = EpisodeNoticeGate { temporary }
        val generation = gate.generation
        val posted = mutableSetOf<Pair<String?, Int>>()
        assertFalse(gate.publish(generation, first, { false }) { _, _ -> error("прежний профиль") })
        assertTrue(gate.publish(generation, first, { true }) { tag, id -> posted.add(tag to id) })
        temporary = true
        gate.withdraw(null, { error("чтение в памяти") }) { _, _ -> error("удаление в памяти") }
        assertFalse(gate.publish(generation, second, { true }) { _, _ -> error("временная публикация") })
        assertEquals(generation, gate.generation)
        assertEquals(1, posted.size)
        temporary = false
        gate.withdraw(null, { error("системный список недоступен") }) { tag, id -> posted.remove(tag to id) }
        assertTrue(posted.isEmpty())
    }
}

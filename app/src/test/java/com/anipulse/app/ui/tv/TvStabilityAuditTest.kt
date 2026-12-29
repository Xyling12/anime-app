package com.anipulse.app.ui.tv

import com.anipulse.app.data.LeaderboardEntry
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.download.DownloadedItem
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.shikimori.ShikiFranchiseLink
import com.anipulse.app.data.shikimori.ShikiFranchiseNode
import com.anipulse.app.data.shikimori.ShikiFranchiseResponse
import com.anipulse.app.data.shikimori.ShikiRelatedNode
import com.anipulse.app.ui.common.computeIsConstrainedDevice
import com.anipulse.app.ui.common.computePosterTargetSize
import com.anipulse.app.ui.common.posterMemoryCacheKey
import com.anipulse.app.ui.library.deduplicateDownloads
import com.anipulse.app.ui.library.deduplicateFavorites
import com.anipulse.app.ui.player.Anime4KErrorDispatch
import com.anipulse.app.ui.player.Anime4KSupportProbeCache
import com.anipulse.app.ui.player.Anime4KSurfaceView
import com.anipulse.app.ui.player.PlayerBufferPolicy
import com.anipulse.app.ui.player.computeTvSeekDeltaMs
import com.anipulse.app.ui.profile.deduplicateLeaderboardEntries
import com.anipulse.app.ui.title.WatchOrderMode
import com.anipulse.app.ui.title.buildWatchOrderFromFranchise
import com.anipulse.app.ui.title.buildWatchOrderFromRelated
import com.anipulse.app.ui.title.parseEpisodeQuery
import com.anipulse.app.ui.title.resolveWatchOrderInitialScrollIndex
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.microedition.khronos.egl.EGL10

/**
 * Аудит ТВ-стабильности (TV-01):
 * проверяет чистые политики EGL/Anime4K, защиту от краш-лупа, бюджеты памяти 32-bit vs 64-bit
 * и дедупликацию ключей Lazy-списков без запуска Android-рантайма.
 */
class TvStabilityAuditTest {

    private data class FakeEglConfig(
        val id: String,
        val r: Int = 8,
        val g: Int = 8,
        val b: Int = 8,
        val a: Int = 8,
        val depth: Int = 0,
        val stencil: Int = 0,
        val surfaceType: Int = EGL10.EGL_WINDOW_BIT,
        val renderableType: Int = 4, // EGL_OPENGL_ES2_BIT
        val caveat: Int = EGL10.EGL_NONE,
    ) {
        fun attr(key: Int): Int = when (key) {
            EGL10.EGL_RED_SIZE -> r
            EGL10.EGL_GREEN_SIZE -> g
            EGL10.EGL_BLUE_SIZE -> b
            EGL10.EGL_ALPHA_SIZE -> a
            EGL10.EGL_DEPTH_SIZE -> depth
            EGL10.EGL_STENCIL_SIZE -> stencil
            EGL10.EGL_SURFACE_TYPE -> surfaceType
            EGL10.EGL_RENDERABLE_TYPE -> renderableType
            EGL10.EGL_CONFIG_CAVEAT -> caveat
            else -> 0
        }
    }

    private fun specMatches(spec: IntArray, cfg: FakeEglConfig): Boolean {
        var i = 0
        while (i + 1 < spec.size && spec[i] != EGL10.EGL_NONE) {
            val key = spec[i]
            val req = spec[i + 1]
            when (key) {
                EGL10.EGL_RENDERABLE_TYPE -> if ((cfg.renderableType and req) != req) return false
                EGL10.EGL_SURFACE_TYPE -> if ((cfg.surfaceType and req) != req) return false
                EGL10.EGL_RED_SIZE -> if (cfg.r < req) return false
                EGL10.EGL_GREEN_SIZE -> if (cfg.g < req) return false
                EGL10.EGL_BLUE_SIZE -> if (cfg.b < req) return false
                EGL10.EGL_ALPHA_SIZE -> if (cfg.a < req) return false
                EGL10.EGL_DEPTH_SIZE -> if (cfg.depth < req) return false
                EGL10.EGL_STENCIL_SIZE -> if (cfg.stencil < req) return false
            }
            i += 2
        }
        return true
    }

    private fun chooseFrom(configs: List<FakeEglConfig>): FakeEglConfig? =
        Anime4KSurfaceView.chooseBestEglConfig(
            chooseCandidates = { spec -> configs.filter { specMatches(spec, it) } },
            readAttrib = { cfg, attr -> cfg.attr(attr) },
        )

    // ===== 1. EGL & Anime4K fallback policy =====

    @Test
    fun eglChooserReturnsNullWhenNoWindowEs2ConfigExists() {
        val invalidOnly = listOf(
            FakeEglConfig(id = "pbuffer_only", surfaceType = EGL10.EGL_PBUFFER_BIT),
            FakeEglConfig(id = "gles1_only", renderableType = 1),
        )
        assertNull(chooseFrom(emptyList()))
        assertNull(chooseFrom(invalidOnly))
    }

    @Test
    fun eglChooserFallsBackFromRgba8888ToRgb565OnBudgetTvGpu() {
        // Имитация ТВ-драйвера без RGBA8888 и без 16-битного depth-буфера (причина `No config chosen`).
        val tvDriver = listOf(
            FakeEglConfig(id = "rgb565_depth16", r = 5, g = 6, b = 5, a = 0, depth = 16, stencil = 8),
            FakeEglConfig(id = "rgb565_clean", r = 5, g = 6, b = 5, a = 0, depth = 0, stencil = 0),
        )
        assertEquals("rgb565_clean", chooseFrom(tvDriver)?.id)
    }

    @Test
    fun eglChooserPrefersHardwareRgb565OverSoftwareSlowRgba8888() {
        val mixedDriver = listOf(
            FakeEglConfig(id = "sw_rgba8888", r = 8, g = 8, b = 8, a = 8, caveat = EGL10.EGL_SLOW_CONFIG),
            FakeEglConfig(id = "hw_rgb565", r = 5, g = 6, b = 5, a = 0, caveat = EGL10.EGL_NONE),
        )
        assertEquals("hw_rgb565", chooseFrom(mixedDriver)?.id)
    }

    @Test
    fun eglChooserFallsBackToSlowConfigOnlyWhenNoHardwareExists() {
        val swOnly = listOf(
            FakeEglConfig(id = "sw_rgb565", r = 5, g = 6, b = 5, a = 0, caveat = EGL10.EGL_SLOW_CONFIG),
            FakeEglConfig(id = "sw_rgba8888", r = 8, g = 8, b = 8, a = 8, caveat = EGL10.EGL_SLOW_CONFIG),
        )
        assertEquals("sw_rgba8888", chooseFrom(swOnly)?.id)
    }

    @Test
    fun anime4kStartupDisablesCleanlyWhenGpuUnsupported() {
        val decision = PlayerUiPrefs.resolveAnime4kStartup(
            supported = false,
            savedEnabled = true,
            initPending = false,
        )
        assertFalse(decision.enabled)
        assertFalse(decision.autoDisabledByCircuitBreaker)
        assertTrue(decision.shouldClearPrefs)

        val alreadyOff = PlayerUiPrefs.resolveAnime4kStartup(
            supported = false,
            savedEnabled = false,
            initPending = false,
        )
        assertFalse(alreadyOff.enabled)
        assertFalse(alreadyOff.autoDisabledByCircuitBreaker)
        assertFalse(alreadyOff.shouldClearPrefs)
    }

    @Test
    fun anime4kCircuitBreakerTripsAfterInterruptedGlInit() {
        val crashedLastTime = PlayerUiPrefs.resolveAnime4kStartup(
            supported = true,
            savedEnabled = true,
            initPending = true,
        )
        assertFalse(crashedLastTime.enabled)
        assertTrue(crashedLastTime.autoDisabledByCircuitBreaker)
        assertTrue(crashedLastTime.shouldClearPrefs)

        val healthyEnabled = PlayerUiPrefs.resolveAnime4kStartup(
            supported = true,
            savedEnabled = true,
            initPending = false,
        )
        assertTrue(healthyEnabled.enabled)
        assertFalse(healthyEnabled.autoDisabledByCircuitBreaker)
        assertFalse(healthyEnabled.shouldClearPrefs)
    }

    @Test
    fun selectEglConfigSafelyCatchesMissingConfigAndDriverExceptions() {
        var failures = 0
        var lastError: Throwable? = null
        val missing = Anime4KSurfaceView.selectEglConfigSafely<String>(
            choose = { null },
            onFailure = { err -> failures++; lastError = err },
        )
        assertNull(missing)
        assertEquals(1, failures)
        assertNull(lastError)

        val boom = IllegalStateException("EGL_BAD_DISPLAY")
        val thrown = Anime4KSurfaceView.selectEglConfigSafely<String>(
            choose = { throw boom },
            onFailure = { err -> failures++; lastError = err },
        )
        assertNull(thrown)
        assertEquals(2, failures)
        assertEquals(boom, lastError)

        val ok = Anime4KSurfaceView.selectEglConfigSafely(
            choose = { "hw_rgba8888" },
            onFailure = { failures++ },
        )
        assertEquals("hw_rgba8888", ok)
        assertEquals(2, failures)
    }

    @Test
    fun anime4kErrorDispatchBuffersEarlyInitFailureAndDeduplicatesDelivery() {
        val posted = mutableListOf<() -> Unit>()
        val dispatch = Anime4KErrorDispatch { block -> posted.add(block) }

        // Ошибка произошла до подключения слушателя — буферизуется без потери.
        dispatch.reportFailure()
        assertTrue(dispatch.hasFailed)
        assertEquals(0, posted.size)

        var deliveredCount = 0
        dispatch.attachListener { deliveredCount++ }
        assertEquals(1, posted.size)
        posted.removeAt(0).invoke()
        assertEquals(1, deliveredCount)

        // Повторные ошибки и повторная привязка не дублируют callback.
        dispatch.reportFailure()
        dispatch.attachListener { deliveredCount++ }
        assertEquals(0, posted.size)
        assertEquals(1, deliveredCount)

        // Ошибка после detach не доставляется.
        val detachedDispatch = Anime4KErrorDispatch { block -> posted.add(block) }
        var ghostDelivered = 0
        detachedDispatch.attachListener { ghostDelivered++ }
        detachedDispatch.reportFailure()
        assertEquals(1, posted.size)
        detachedDispatch.detach()
        posted.removeAt(0).invoke()
        assertEquals(0, ghostDelivered)
    }

    @Test
    fun anime4kSupportProbeCacheInvalidatesToUnsupportedAfterRuntimeFailure() {
        val cache = Anime4KSupportProbeCache()
        var probes = 0
        assertTrue(cache.getOrProbe { probes++; true })
        assertTrue(cache.getOrProbe { probes++; false })
        assertEquals(1, probes)

        cache.markUnsupported()
        assertFalse(cache.getOrProbe { probes++; true })
        assertEquals(1, probes)
    }

    // ===== 2. 32-bit vs 64-bit memory & buffer caps =====

    @Test
    fun bufferPolicyEnforcesTightCapOn32BitProcessEvenWithLargeRam() {
        val mb = 1024 * 1024
        val gb = 1024L * 1024L * 1024L

        val process32On6Gb = PlayerBufferPolicy.compute(
            memoryClassMb = 512,
            isLowRamDevice = false,
            is32Bit = true,
            totalRamBytes = 6L * gb,
        )
        assertEquals(10_000, process32On6Gb.minBufferMs)
        assertEquals(24_000, process32On6Gb.maxBufferMs)
        assertEquals(14 * mb, process32On6Gb.targetBufferBytes)
        assertFalse(process32On6Gb.prioritizeTimeOverSizeThresholds)

        val arm64With2Gb = PlayerBufferPolicy.compute(
            memoryClassMb = 256,
            isLowRamDevice = false,
            is32Bit = false,
            totalRamBytes = 2L * gb,
        )
        assertEquals(process32On6Gb, arm64With2Gb)

        val arm64With4Gb = PlayerBufferPolicy.compute(
            memoryClassMb = 256,
            isLowRamDevice = false,
            is32Bit = false,
            totalRamBytes = 4L * gb,
        )
        assertEquals(32 * mb, arm64With4Gb.targetBufferBytes)
        assertTrue(process32On6Gb.targetBufferBytes < arm64With4Gb.targetBufferBytes)

        val arm64Flagship = PlayerBufferPolicy.compute(
            memoryClassMb = 512,
            isLowRamDevice = false,
            is32Bit = false,
            totalRamBytes = 8L * gb,
        )
        assertEquals(48 * mb, arm64Flagship.targetBufferBytes)
        assertTrue(arm64With4Gb.targetBufferBytes < arm64Flagship.targetBufferBytes)
    }

    @Test
    fun constrainedDeviceClassifierSeparates32BitTvAnd64BitDevices() {
        val gb = 1024L * 1024L * 1024L

        // 32-битный процесс всегда считается ограниченным.
        assertTrue(computeIsConstrainedDevice(is64BitProcess = false, isLowRamDevice = false, memoryClassMb = 512, totalRamBytes = 8L * gb))
        // 64-битный ТВ с 2 ГБ ОЗУ или low-RAM флагом или кучей <= 192 МБ — ограничен.
        assertTrue(computeIsConstrainedDevice(is64BitProcess = true, isLowRamDevice = false, memoryClassMb = 256, totalRamBytes = 2L * gb))
        assertTrue(computeIsConstrainedDevice(is64BitProcess = true, isLowRamDevice = true, memoryClassMb = 512, totalRamBytes = 4L * gb))
        assertTrue(computeIsConstrainedDevice(is64BitProcess = true, isLowRamDevice = false, memoryClassMb = 192, totalRamBytes = 4L * gb))
        // Обычный 64-битный телефон/планшет с >= 3 ГБ ОЗУ и кучей >= 256 МБ — не ограничен.
        assertFalse(computeIsConstrainedDevice(is64BitProcess = true, isLowRamDevice = false, memoryClassMb = 256, totalRamBytes = 4L * gb))
        // Неизвестный totalRamBytes (0L) не должен ложно срабатывать как <= 2 ГБ.
        assertFalse(computeIsConstrainedDevice(is64BitProcess = true, isLowRamDevice = false, memoryClassMb = 256, totalRamBytes = 0L))
    }

    @Test
    fun posterMemoryBudgetCaps32BitTvToRgb565SafeDimensions() {
        val (tvW, tvH) = computePosterTargetSize(
            widthPx = 480,
            heightPx = 720,
            density = 2.0f, // 1080p @ 320dpi (Mi TV Stick)
            preferFull = true,
            constrained = true,
        )
        assertEquals(320, tvW)
        assertEquals(480, tvH)
        val rgb565Bytes = tvW * tvH * 2
        assertTrue("RGB_565 decoded poster must stay <= 320 KB on 32-bit TV", rgb565Bytes <= 320 * 1024)

        val (phoneW, phoneH) = computePosterTargetSize(
            widthPx = 480,
            heightPx = 720,
            density = 3.0f,
            preferFull = true,
            constrained = false,
        )
        assertEquals(640, phoneW)
        assertEquals(960, phoneH)

        // Ключи кэша не пересекаются между превью и полноразмерными постерами.
        val tvKey = posterMemoryCacheKey(16498L, tvW, tvH, effectiveFull = false)
        val fullKey = posterMemoryCacheKey(16498L, phoneW, phoneH, effectiveFull = true)
        assertEquals("poster_16498_320x480_p", tvKey)
        assertEquals("poster_16498_640x960_f", fullKey)
    }

    // ===== 3. Compose Lazy key deduplication & TV D-pad seek invariants =====

    @Test
    fun leaderboardEntriesDeduplicateDuplicateRankUserIdKeys() {
        val rows = listOf(
            LeaderboardEntry(rank = 1, userId = 10L, nick = "Alice", episodesWatched = 120),
            LeaderboardEntry(rank = 1, userId = 10L, nick = "AliceDup", episodesWatched = 120),
            LeaderboardEntry(rank = 2, userId = 0L, nick = "GuestA", episodesWatched = 80),
            LeaderboardEntry(rank = 2, userId = 0L, nick = "GuestB", episodesWatched = 80),
            LeaderboardEntry(rank = 3, userId = 42L, nick = "Bob", episodesWatched = 50),
        )
        val unique = deduplicateLeaderboardEntries(rows)
        val keys = unique.map { "${it.rank}_${it.userId}" }
        assertEquals(3, unique.size)
        assertEquals(keys.size, keys.toSet().size)
        assertEquals(listOf("Alice", "GuestA", "Bob"), unique.map { it.nick })
    }

    @Test
    fun watchOrderDeduplicatesFranchiseAndRelatedIdsForLazyRowKeys() {
        val dupGraph = ShikiFranchiseResponse(
            nodes = listOf(
                ShikiFranchiseNode(100, "Сезон 1", year = 2020, kind = "TV Сериал", date = 1580000000),
                ShikiFranchiseNode(100, "Сезон 1 (дубль)", year = 2020, kind = "TV Сериал", date = 1580000000),
                ShikiFranchiseNode(200, "Сезон 2", year = 2022, kind = "TV Сериал", date = 1640000000),
                ShikiFranchiseNode(200, "Сезон 2 (дубль)", year = 2022, kind = "TV Сериал", date = 1640000000),
            ),
            links = listOf(
                ShikiFranchiseLink(100, 200, "sequel"),
                ShikiFranchiseLink(200, 100, "prequel"),
            ),
        )
        val franchiseOrder = buildWatchOrderFromFranchise(dupGraph, 100)
        for (mode in WatchOrderMode.entries) {
            val ids = franchiseOrder.itemsFor(mode).map { it.id }
            assertEquals(listOf(100L, 200L), ids)
            assertEquals(ids.size, ids.toSet().size)
        }

        val current = ShikiAnimeDetails(id = 300, name = "Main", kind = "tv", airedOn = "2023-01-01")
        val dupRelated = listOf(
            ShikiRelatedNode(relation = "sequel", anime = ShikiAnime(id = 301, name = "Seq", airedOn = "2024-01-01")),
            ShikiRelatedNode(relation = "sequel", anime = ShikiAnime(id = 301, name = "Seq Dup", airedOn = "2024-01-01")),
            ShikiRelatedNode(relation = "other", anime = ShikiAnime(id = 300, name = "Self Dup", airedOn = "2023-01-01")),
        )
        val relatedOrder = buildWatchOrderFromRelated(current, dupRelated)
        val relIds = relatedOrder.all.map { it.id }
        assertEquals(listOf(300L, 301L), relIds)
        assertEquals(relIds.size, relIds.toSet().size)
    }

    @Test
    fun episodeQueryProducesStrictlyUniqueSortedRowKeys() {
        val parsed = parseEpisodeQuery("1, 2, 1-4, 3..5, 2, 999, -2", maxEp = 12)
        assertEquals(listOf(1, 2, 3, 4, 5), parsed)
        val rowKeys = parsed.chunked(2).map { "ep_row_${it.first()}" }
        assertEquals(rowKeys.size, rowKeys.toSet().size)
    }

    @Test
    fun tvDpadSeekHelperAcceleratesSmoothlyWithoutOverflow() {
        assertEquals(-10_000L, computeTvSeekDeltaMs(-1, 0))
        assertEquals(10_000L, computeTvSeekDeltaMs(1, 3))
        assertEquals(30_000L, computeTvSeekDeltaMs(1, 4))
        assertEquals(-30_000L, computeTvSeekDeltaMs(-1, 11))
        assertEquals(60_000L, computeTvSeekDeltaMs(1, 12))
        assertEquals(-60_000L, computeTvSeekDeltaMs(-1, 40))
    }

    @Test
    fun libraryAndWatchOrderHelpersPreventDuplicateKeysAndInvalidScrollTarget() {
        val favs = listOf(
            Favorite(animeId = 10L, title = "First", score = "8.0", status = "watching"),
            Favorite(animeId = 10L, title = "FirstDup", score = "8.0", status = "watching"),
            Favorite(animeId = 20L, title = "Second", score = "8.5", status = "planned"),
        )
        val uniqueFavs = deduplicateFavorites(favs)
        assertEquals(listOf(10L, 20L), uniqueFavs.map { it.animeId })
        assertEquals(listOf("First", "Second"), uniqueFavs.map { it.title })

        val downloads = listOf(
            DownloadedItem(animeId = 5L, episode = 1, title = "A", dubTitle = "D1", fileName = "a.mp4", sizeBytes = 100L),
            DownloadedItem(animeId = 5L, episode = 1, title = "A dup", dubTitle = "D1", fileName = "a2.mp4", sizeBytes = 100L),
            DownloadedItem(animeId = 5L, episode = 2, title = "A", dubTitle = "D1", fileName = "b.mp4", sizeBytes = 200L),
        )
        val uniqueDownloads = deduplicateDownloads(downloads)
        assertEquals(listOf(5L to 1, 5L to 2), uniqueDownloads.map { it.animeId to it.episode })

        assertNull(resolveWatchOrderInitialScrollIndex(emptyList(), 100L))
        assertNull(resolveWatchOrderInitialScrollIndex(listOf(10L, 20L), 999L))
        assertEquals(0, resolveWatchOrderInitialScrollIndex(listOf(10L, 20L, 30L), 10L))
        assertEquals(0, resolveWatchOrderInitialScrollIndex(listOf(10L, 20L, 30L), 20L))
        assertEquals(1, resolveWatchOrderInitialScrollIndex(listOf(10L, 20L, 30L), 30L))
    }
}

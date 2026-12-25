package com.anipulse.app.data.video

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.FileDataSource
import androidx.media3.datasource.cache.CacheDataSink
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import com.anipulse.app.BuildConfig
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Единый LRU-кэш видеопотоков Media3 (256 МБ) для мгновенной перемотки и экономии трафика.
 * Экземпляр [SimpleCache] обязан быть единственным на каталог `video_cache` в рамках процесса.
 */
@OptIn(UnstableApi::class)
@Singleton
class VideoCache @Inject constructor(
    @ApplicationContext private val context: Context,
) {
    private val cacheDir = File(context.cacheDir, "video_cache")
    private val dbProvider by lazy { StandaloneDatabaseProvider(context) }
    private val cacheLock = Any()

    @Volatile
    private var simpleCache: SimpleCache? = null

    private val cache: SimpleCache
        get() = synchronized(cacheLock) {
            simpleCache ?: SimpleCache(
                cacheDir,
                LeastRecentlyUsedCacheEvictor(MAX_CACHE_BYTES),
                dbProvider,
            ).also { simpleCache = it }
        }

    fun mediaSourceFactory(isLocal: Boolean): MediaSource.Factory {
        if (isLocal) {
            return DefaultMediaSourceFactory(FileDataSource.Factory())
        }
        val httpFactory = DefaultHttpDataSource.Factory()
            .setUserAgent("AniPulse/${BuildConfig.VERSION_NAME} (Android)")
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(30_000)
            .setAllowCrossProtocolRedirects(false)

        val currentCache = cache
        val cached = CacheDataSource.Factory()
            .setCache(currentCache)
            .setUpstreamDataSourceFactory(httpFactory)
            .setCacheWriteDataSinkFactory(CacheDataSink.Factory().setCache(currentCache))
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        return DefaultMediaSourceFactory(cached)
    }

    /**
     * Безопасно очищает дисковый видеокэш без вызова [SimpleCache.release], чтобы активный
     * [com.anipulse.app.ui.player.PlayerScreen] на backstack не столкнулся с освобождённым кэшем
     * (вызывать на IO-потоке).
     */
    fun clear() = synchronized(cacheLock) {
        val current = simpleCache
        if (current != null) {
            runCatching {
                current.keys.toList().forEach { key ->
                    runCatching { current.removeResource(key) }
                }
            }
        } else {
            runCatching {
                cacheDir.deleteRecursively()
            }
        }
    }

    private companion object {
        const val MAX_CACHE_BYTES = 256L * 1024L * 1024L
    }
}

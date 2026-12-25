package com.anipulse.app

import android.app.Application
import androidx.work.WorkManager
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.notify.NotifyWorker
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.android.HiltAndroidApp
import dagger.hilt.components.SingletonComponent
import okhttp3.OkHttpClient

@HiltAndroidApp
class AnimeLibApp : Application(), coil.ImageLoaderFactory {

    @EntryPoint
    @InstallIn(SingletonComponent::class)
    interface AppHttpEntryPoint {
        fun okHttpClient(): OkHttpClient
        fun settingsStore(): SettingsStore
    }

    /**
     * Общий загрузчик картинок поверх единого OkHttpClient-пула: до 2 повторов при сетевом сбое/5xx.
     * Собственный DiskCache Coil (48/96 МБ) избавляет от дублирования кэша картинок в http_cache.
     */
    override fun newImageLoader(): coil.ImageLoader {
        val baseClient = EntryPointAccessors
            .fromApplication(this, AppHttpEntryPoint::class.java)
            .okHttpClient()
        val isConstrained = com.anipulse.app.ui.common.isConstrainedDevice(this)
        return coil.ImageLoader.Builder(this)
            .okHttpClient {
                baseClient.newBuilder()
                    .cache(null)
                    .addInterceptor { chain ->
                        var tries = 0
                        var lastError: java.io.IOException? = null
                        var res: okhttp3.Response? = null
                        while (tries <= 2) {
                            try {
                                res = chain.proceed(chain.request())
                                if (res.isSuccessful || res.code in 400..499 || tries == 2) break
                                res.close()
                                res = null
                            } catch (e: java.io.IOException) {
                                lastError = e
                            }
                            tries++
                        }
                        res ?: throw (lastError ?: java.io.IOException("Image load failed"))
                    }
                    .build()
            }
            .allowRgb565(true)
            .bitmapFactoryMaxParallelism(if (isConstrained) 2 else 4)
            .diskCache {
                coil.disk.DiskCache.Builder()
                    .directory(cacheDir.resolve("image_cache"))
                    .maxSizeBytes(if (isConstrained) 48L * 1024L * 1024L else 96L * 1024L * 1024L)
                    .build()
            }
            .memoryCache {
                coil.memory.MemoryCache.Builder(this)
                    .maxSizePercent(if (isConstrained) 0.10 else 0.18)
                    .build()
            }
            .crossfade(false)
            .build()
    }

    override fun onCreate() {
        super.onCreate()
        com.anipulse.app.data.CrashReporter.install(this)
        Thread({
            // Фоновая работа не должна пережить проверку подписи: воркер ходит на сервер
            // с токеном раз в 30 минут, и в перепакованной сборке он продолжал бы качать
            // данные аккаунта даже после того, как экран закрылся. MainActivity показывает
            // пользователю причину, а планирование гасится здесь — до первого запуска.
            if (!com.anipulse.app.data.AppIntegrity.isSignatureValid(this)) {
                runCatching {
                    val wm = WorkManager.getInstance(this)
                    wm.cancelUniqueWork(NotifyWorker.WORK_NAME)
                    wm.cancelUniqueWork(com.anipulse.app.notify.AnnouncementWorker.WORK_NAME)
                    wm.cancelAllWork()
                }
                return@Thread
            }
            NotifyWorker.ensureChannels(this)
            val settings = EntryPointAccessors
                .fromApplication(this, AppHttpEntryPoint::class.java)
                .settingsStore()
            NotifyWorker.syncSchedule(this, settings.episodeNotifyIds.isNotEmpty())
        }, "anipulse-init").start()
    }

}

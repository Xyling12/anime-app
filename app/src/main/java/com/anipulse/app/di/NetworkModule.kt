package com.anipulse.app.di

import android.content.Context
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.Api
import com.anipulse.app.data.ClientTelemetry
import com.anipulse.app.data.GatewayFailoverInterceptor
import com.anipulse.app.data.anilibria.AnilibriaApi
import com.anipulse.app.data.shikimori.ShikimoriApi
import com.jakewharton.retrofit2.converter.kotlinx.serialization.asConverterFactory
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.json.Json
import okhttp3.Cache
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import java.io.File
import java.util.concurrent.TimeUnit
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {

    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    @Provides
    @Singleton
    fun okHttp(@ApplicationContext context: Context): OkHttpClient {
        val installSource = ClientTelemetry.detectInstallSource(context)
        val deviceType = ClientTelemetry.detectDeviceType(context)
        return OkHttpClient.Builder()
            .cache(Cache(File(context.cacheDir, "http_cache"), 32L * 1024L * 1024L))
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .followRedirects(true)
            .retryOnConnectionFailure(true)
            .addInterceptor(GatewayFailoverInterceptor(onFallbackChanged = { Api.useFallback = it }))
            .addInterceptor { chain ->
                val req = chain.request()
                val builder = req.newBuilder()
                    .header("User-Agent", "AniPulse/${BuildConfig.VERSION_NAME} (Android)")
                if (req.url.isHttps &&
                    req.url.host in Api.TRUSTED_HOSTS &&
                    req.url.encodedPath.endsWith("/analytics/heartbeat")
                ) {
                    builder
                        .header("X-AniPulse-Source", installSource)
                        .header("X-AniPulse-Device", deviceType)
                }
                chain.proceed(builder.build())
            }
            .build()
    }

    private fun retrofit(client: OkHttpClient, baseUrl: String): Retrofit =
        Retrofit.Builder()
            .baseUrl(baseUrl)
            .client(client)
            .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
            .build()

    // Всё через наш шлюз (обход блокировок РФ + ddos-guard). Адреса — в Api.
    @Provides
    @Singleton
    fun shikimori(client: OkHttpClient): ShikimoriApi =
        retrofit(client, Api.SHIKIMORI).create(ShikimoriApi::class.java)

    @Provides
    @Singleton
    fun anilibria(client: OkHttpClient): AnilibriaApi =
        retrofit(client, Api.ANILIBRIA).create(AnilibriaApi::class.java)

    @Provides
    @Singleton
    fun gateway(client: OkHttpClient): com.anipulse.app.data.GatewayApi =
        // Авторизованные запросы (/auth/me, /sync, /notifications, /dm) не должны
        // оседать в общем незашифрованном дисковом кэше http_cache и не должны следовать
        // по редиректам с токеном авторизации.
        retrofit(
            client.newBuilder()
                .cache(null)
                .followRedirects(false)
                .followSslRedirects(false)
                .addInterceptor { chain ->
                    val req = chain.request()
                    if (req.header("Authorization") != null &&
                        (!req.url.isHttps || req.url.host !in Api.TRUSTED_HOSTS)
                    ) {
                        throw java.io.IOException("Blocked Authorization header for untrusted host")
                    }
                    chain.proceed(req)
                }
                .build(),
            Api.GATEWAY,
        ).create(com.anipulse.app.data.GatewayApi::class.java)
}

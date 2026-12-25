package com.anipulse.app.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Лёгкий наблюдатель восстановления подключения к сети:
 * после обрыва или переключения Wi-Fi/LTE/VPN оповещает подписчиков,
 * чтобы запустить фоновую синхронизацию и автоматически перегрузить пустые экраны с ошибкой.
 */
@Singleton
class NetworkMonitor @Inject constructor(
    @ApplicationContext context: Context,
) {
    private val _onlineEvents = MutableSharedFlow<Unit>(
        replay = 0,
        extraBufferCapacity = 1,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    val onlineEvents: SharedFlow<Unit> = _onlineEvents.asSharedFlow()

    private val wasOffline = AtomicBoolean(false)
    private val lastEmitElapsedMs = AtomicLong(0L)

    init {
        runCatching {
            val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                ?: return@runCatching
            val active = cm.activeNetwork
            val caps = active?.let(cm::getNetworkCapabilities)
            if (active == null || caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) != true) {
                wasOffline.set(true)
            }
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    emitIfRecovered()
                }

                override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                    if (networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                        emitIfRecovered()
                    }
                }

                override fun onLost(network: Network) {
                    wasOffline.set(true)
                }

                override fun onUnavailable() {
                    wasOffline.set(true)
                }
            })
        }
    }

    private fun emitIfRecovered() {
        if (!wasOffline.getAndSet(false)) return
        val now = SystemClock.elapsedRealtime()
        val prev = lastEmitElapsedMs.get()
        if (now - prev >= RECONNECT_DEBOUNCE_MS && lastEmitElapsedMs.compareAndSet(prev, now)) {
            _onlineEvents.tryEmit(Unit)
        }
    }

    private companion object {
        const val RECONNECT_DEBOUNCE_MS = 3_000L
    }
}

package com.anipulse.app.store

import androidx.activity.ComponentActivity
import androidx.lifecycle.Lifecycle
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import ru.rustore.sdk.appupdate.listener.InstallStateUpdateListener
import ru.rustore.sdk.appupdate.manager.RuStoreAppUpdateManager
import ru.rustore.sdk.appupdate.manager.factory.RuStoreAppUpdateManagerFactory
import ru.rustore.sdk.appupdate.model.AppUpdateInfo
import ru.rustore.sdk.appupdate.model.AppUpdateOptions
import ru.rustore.sdk.appupdate.model.AppUpdateType
import ru.rustore.sdk.appupdate.model.InstallStatus
import ru.rustore.sdk.appupdate.model.UpdateAvailability

/** Интеграция обновлений через RuStore AppUpdate SDK (активна только в rustore-сборке). */
class StoreUpdateHelper(
    private val activity: ComponentActivity,
    private val onUpdateDownloaded: () -> Unit,
) {
    private val isYandexTv: Boolean =
        com.anipulse.app.data.ClientTelemetry.detectInstallSource(activity) == "yandex_tv"

    private val manager: RuStoreAppUpdateManager? =
        if (isYandexTv) null else runCatching { RuStoreAppUpdateManagerFactory.create(activity) }.getOrNull()

    private val listener = InstallStateUpdateListener { state ->
        if (!activity.isDestroyed && state.installStatus == InstallStatus.DOWNLOADED) {
            onUpdateDownloaded()
        }
    }

    private var listenerRegistered = false
    private var checked = false

    suspend fun checkForUpdate(): Boolean {
        if (isYandexTv) return true
        val mgr = manager ?: return true
        if (checked || activity.isFinishing || activity.isDestroyed) return true

        if (!listenerRegistered) {
            val registered = runCatching {
                mgr.registerListener(listener)
            }
            if (registered.isFailure) return false
            listenerRegistered = true
        }

        val info = suspendCancellableCoroutine<AppUpdateInfo?> { wait ->
            runCatching {
                mgr.getAppUpdateInfo()
                    .addOnSuccessListener { if (wait.isActive) wait.resume(it) }
                    .addOnFailureListener { if (wait.isActive) wait.resume(null) }
            }.onFailure { if (wait.isActive) wait.resume(null) }
        } ?: return false
        if (activity.isFinishing || activity.isDestroyed) return true
        if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return false
        if (info.installStatus == InstallStatus.DOWNLOADED) {
            checked = true
            onUpdateDownloaded()
            return true
        }
        if (info.updateAvailability != UpdateAvailability.UPDATE_AVAILABLE) {
            checked = true
            return true
        }

        return suspendCancellableCoroutine { wait ->
            // Системный диалог может перевести Activity в PAUSED до ответа SDK.
            checked = true
            fun retry() {
                checked = false
                if (wait.isActive) wait.resume(false)
            }
            runCatching {
                val options = AppUpdateOptions.Builder()
                    .appUpdateType(AppUpdateType.FLEXIBLE)
                    .build()
                mgr.startUpdateFlow(info, options)
                    .addOnSuccessListener { if (wait.isActive) wait.resume(true) }
                    .addOnFailureListener { retry() }
            }.onFailure { retry() }
        }
    }

    fun completeUpdate() {
        val mgr = manager ?: return
        runCatching {
            val options = AppUpdateOptions.Builder()
                .appUpdateType(AppUpdateType.FLEXIBLE)
                .build()
            mgr.completeUpdate(options)
                .addOnFailureListener { }
        }
    }

    fun release() {
        val mgr = manager ?: return
        if (listenerRegistered) {
            runCatching { mgr.unregisterListener(listener) }
            listenerRegistered = false
        }
    }
}

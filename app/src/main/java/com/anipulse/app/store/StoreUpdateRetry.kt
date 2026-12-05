package com.anipulse.app.store

import kotlinx.coroutines.delay

internal suspend fun retryStoreUpdateCheck(check: suspend () -> Boolean) {
    if (check()) return
    delay(5_000)
    if (check()) return
    delay(15_000)
    check()
}

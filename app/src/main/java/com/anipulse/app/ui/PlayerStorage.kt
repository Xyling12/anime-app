package com.anipulse.app.ui

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun awaitPlayerStorage(open: () -> Unit): Boolean = withContext(Dispatchers.IO) {
    try {
        open()
        true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    } catch (_: LinkageError) {
        false
    }
}

package com.anipulse.app.ui.title

internal fun deferTitleForPlayback(
    directStart: Boolean,
    pending: Boolean,
    playerOnTop: Boolean,
    loading: Boolean,
    failed: Boolean,
    ready: Boolean,
): Boolean = directStart && !failed && (playerOnTop || (pending && (loading || ready)))

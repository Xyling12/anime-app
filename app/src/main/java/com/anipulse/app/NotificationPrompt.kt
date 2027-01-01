package com.anipulse.app

import android.content.Intent

/** Системное окно не должно закрывать плеер, открытый по ссылке или из виджета. */
internal fun shouldAskForNotifications(
    action: String?,
    categories: Set<String>,
    hasTarget: Boolean,
    granted: Boolean,
    asked: Boolean,
    previouslyDenied: Boolean,
): Boolean = action == Intent.ACTION_MAIN &&
    (Intent.CATEGORY_LAUNCHER in categories || Intent.CATEGORY_LEANBACK_LAUNCHER in categories) &&
    !hasTarget && !granted && !asked && !previouslyDenied

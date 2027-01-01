package com.anipulse.app

import android.content.Intent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationPromptTest {
    private fun prompt(
        action: String? = Intent.ACTION_MAIN,
        categories: Set<String> = setOf(Intent.CATEGORY_LAUNCHER),
        target: Boolean = false,
        granted: Boolean = false,
        asked: Boolean = false,
        denied: Boolean = false,
    ) = shouldAskForNotifications(action, categories, target, granted, asked, denied)

    @Test fun onlyOrdinaryLauncherOnPhoneOrTv() {
        assertTrue(prompt())
        assertTrue(prompt(categories = setOf(Intent.CATEGORY_LEANBACK_LAUNCHER)))
        assertFalse(prompt(categories = emptySet()))
        assertFalse(prompt(action = null))
    }

    @Test fun noDialogOverEpisodeOrNotification() {
        assertFalse(prompt(action = Intent.ACTION_VIEW, target = true))
        assertFalse(prompt(action = Intent.ACTION_VIEW))
        assertFalse(prompt(action = "episode_notice"))
        assertFalse(prompt(target = true))
    }

    @Test fun noRepeatAfterPermissionDecisionOrLegacyDenial() {
        assertFalse(prompt(asked = true))
        assertFalse(prompt(granted = true))
        assertFalse(prompt(denied = true))
    }
}

package com.anipulse.app.ui.title

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TitlePlaybackTransitionTest {
    @Test fun directStartSkipsIntermediateCardUntilBack() {
        assertTrue(deferTitleForPlayback(true, true, false, true, false, false))
        assertTrue(deferTitleForPlayback(true, true, false, false, false, true))
        assertTrue(deferTitleForPlayback(true, false, true, false, false, true))
        assertFalse(deferTitleForPlayback(true, false, false, false, false, true))
    }

    @Test fun errorsEmptyDubsAndOrdinaryCardsStayVisible() {
        assertFalse(deferTitleForPlayback(true, true, false, true, true, false))
        assertFalse(deferTitleForPlayback(true, true, false, false, false, false))
        assertFalse(deferTitleForPlayback(false, false, false, true, false, false))
        assertFalse(deferTitleForPlayback(false, false, true, false, false, true))
    }
}

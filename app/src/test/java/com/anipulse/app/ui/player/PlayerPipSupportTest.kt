package com.anipulse.app.ui.player

import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerPipSupportTest {
    @Test
    fun resolvePipAspectRatio_keepsStandardRatios() {
        assertEquals(1920 to 1080, resolvePipAspectRatioPair(1920, 1080))
        assertEquals(1440 to 1080, resolvePipAspectRatioPair(1440, 1080))
    }

    @Test
    fun resolvePipAspectRatio_clampsExtremeRatios() {
        assertEquals(238 to 100, resolvePipAspectRatioPair(3840, 1000))
        assertEquals(42 to 100, resolvePipAspectRatioPair(400, 1200))
    }

    @Test
    fun resolvePipAspectRatio_fallsBackTo16x9OnInvalidSize() {
        assertEquals(16 to 9, resolvePipAspectRatioPair(0, 0))
        assertEquals(16 to 9, resolvePipAspectRatioPair(-1, 720))
    }

    @Test
    fun isPipSupportedOnDevice_requiresApi26FeatureAndNonTv() {
        assertTrue(isPipSupportedOnDevice(sdkInt = Build.VERSION_CODES.O, hasPipFeature = true, isTv = false))
        assertTrue(isPipSupportedOnDevice(sdkInt = Build.VERSION_CODES.S, hasPipFeature = true, isTv = false))
        assertFalse(isPipSupportedOnDevice(sdkInt = Build.VERSION_CODES.N_MR1, hasPipFeature = true, isTv = false))
        assertFalse(isPipSupportedOnDevice(sdkInt = Build.VERSION_CODES.O, hasPipFeature = false, isTv = false))
        assertFalse(isPipSupportedOnDevice(sdkInt = Build.VERSION_CODES.S, hasPipFeature = true, isTv = true))
    }

    @Test
    fun shouldAutoEnterPipOnUserLeave_appliesOnlyToOlderAndroid26To30WhilePlaying() {
        assertTrue(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.O,
                pipSupported = true,
                isPlaying = true,
                isInPipMode = false,
                overlayActive = false,
                dialogOpen = false,
            ),
        )
        assertTrue(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.R,
                pipSupported = true,
                isPlaying = true,
                isInPipMode = false,
                overlayActive = false,
                dialogOpen = false,
            ),
        )
        // Android 12+ использует PictureInPictureParams.Builder.setAutoEnterEnabled.
        assertFalse(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.S,
                pipSupported = true,
                isPlaying = true,
                isInPipMode = false,
                overlayActive = false,
                dialogOpen = false,
            ),
        )
        assertFalse(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.P,
                pipSupported = false,
                isPlaying = true,
                isInPipMode = false,
                overlayActive = false,
                dialogOpen = false,
            ),
        )
        assertFalse(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.P,
                pipSupported = true,
                isPlaying = false,
                isInPipMode = false,
                overlayActive = false,
                dialogOpen = false,
            ),
        )
        assertFalse(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.P,
                pipSupported = true,
                isPlaying = true,
                isInPipMode = true,
                overlayActive = false,
                dialogOpen = false,
            ),
        )
        assertFalse(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.P,
                pipSupported = true,
                isPlaying = true,
                isInPipMode = false,
                overlayActive = true,
                dialogOpen = false,
            ),
        )
        assertFalse(
            shouldAutoEnterPipOnUserLeave(
                sdkInt = Build.VERSION_CODES.P,
                pipSupported = true,
                isPlaying = true,
                isInPipMode = false,
                overlayActive = false,
                dialogOpen = true,
            ),
        )
    }

    @Test
    fun selectPipActionCommands_preservesPlayPauseUnderTightOlderDeviceLimits() {
        assertEquals(emptyList<String>(), selectPipActionCommands(0))
        assertEquals(listOf(PIP_CMD_TOGGLE_PLAY), selectPipActionCommands(1))
        assertEquals(listOf(PIP_CMD_REWIND_10, PIP_CMD_TOGGLE_PLAY), selectPipActionCommands(2))
        assertEquals(
            listOf(PIP_CMD_REWIND_10, PIP_CMD_TOGGLE_PLAY, PIP_CMD_FORWARD_10),
            selectPipActionCommands(3),
        )
        assertEquals(
            listOf(PIP_CMD_REWIND_10, PIP_CMD_TOGGLE_PLAY, PIP_CMD_FORWARD_10),
            selectPipActionCommands(5),
        )
    }

    @Test
    fun resolvePipEntryResult_distinguishesUnsupportedDeniedAndEntered() {
        assertEquals(
            PipEntryResult.NOT_SUPPORTED,
            resolvePipEntryResult(pipSupported = false, enterResult = true, threw = false),
        )
        assertEquals(
            PipEntryResult.DENIED_OR_FAILED,
            resolvePipEntryResult(pipSupported = true, enterResult = false, threw = false),
        )
        assertEquals(
            PipEntryResult.DENIED_OR_FAILED,
            resolvePipEntryResult(pipSupported = true, enterResult = null, threw = false),
        )
        assertEquals(
            PipEntryResult.DENIED_OR_FAILED,
            resolvePipEntryResult(pipSupported = true, enterResult = true, threw = true),
        )
        assertEquals(
            PipEntryResult.ENTERED,
            resolvePipEntryResult(pipSupported = true, enterResult = true, threw = false),
        )
    }
}

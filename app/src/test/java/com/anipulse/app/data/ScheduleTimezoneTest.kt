package com.anipulse.app.data

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId

class ScheduleTimezoneTest {

    @Test
    fun resolveAutoUsesSystemZone() {
        val samara = ZoneId.of("Europe/Samara")
        assertEquals(samara, ScheduleTimezonePrefs.resolveZone(ScheduleTimezonePrefs.AUTO_ID, samara))
        assertEquals("UTC+4", ScheduleTimezonePrefs.shortLabel(ScheduleTimezonePrefs.AUTO_ID, samara))
        assertEquals("Авто (UTC+4)", ScheduleTimezonePrefs.displayLabel(ScheduleTimezonePrefs.AUTO_ID, samara))
    }

    @Test
    fun resolveExplicitMoscowShowsMsk() {
        val samara = ZoneId.of("Europe/Samara")
        val msk = ScheduleTimezonePrefs.resolveZone(ScheduleTimezonePrefs.MSK_ID, samara)
        assertEquals(ZoneId.of("Europe/Moscow"), msk)
        assertEquals("МСК", ScheduleTimezonePrefs.shortLabel(ScheduleTimezonePrefs.MSK_ID, samara))
    }

    @Test
    fun invalidTimezoneFallsBackToAuto() {
        assertEquals(ScheduleTimezonePrefs.AUTO_ID, ScheduleTimezonePrefs.sanitizeTimezoneId("Mars/Olympus"))
        assertEquals(ScheduleTimezonePrefs.AUTO_ID, ScheduleTimezonePrefs.sanitizeTimezoneId(""))
        assertEquals("Asia/Krasnoyarsk", ScheduleTimezonePrefs.sanitizeTimezoneId("Asia/Krasnoyarsk"))
    }

    @Test
    fun formatUtcOffsetHandlesHalfHoursAndNegatives() {
        val instant = Instant.parse("2026-12-15T12:00:00Z")
        assertEquals("UTC+5:30", ScheduleTimezonePrefs.formatUtcOffset(ZoneId.of("Asia/Kolkata"), instant))
        assertEquals("UTC-5", ScheduleTimezonePrefs.formatUtcOffset(ZoneId.of("America/New_York"), instant))
        assertEquals("UTC+0", ScheduleTimezonePrefs.formatUtcOffset(ZoneId.of("UTC"), instant))
    }

    @Test
    fun sameEpisodeInstantShiftsDayAcrossZones() {
        val iso = "2026-12-15T22:30:00Z"
        val msk = OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.of("Europe/Moscow"))
        val vlad = OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.of("Asia/Vladivostok"))
        assertEquals(16, msk.dayOfMonth)
        assertEquals(1, msk.hour)
        assertEquals(16, vlad.dayOfMonth)
        assertEquals(8, vlad.hour)
    }
}

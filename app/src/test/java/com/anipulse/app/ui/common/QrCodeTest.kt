package com.anipulse.app.ui.common

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QrCodeTest {

    @Test
    fun `encodes support and yoomoney quickpay urls with valid finder patterns`() {
        val shortMatrix = QrCodeEncoder.encode("https://anipulsetv.ru/support")
        assertTrue(shortMatrix.size >= 25)
        assertFinderPattern(shortMatrix, 0, 0)
        assertFinderPattern(shortMatrix, shortMatrix.size - 7, 0)
        assertFinderPattern(shortMatrix, 0, shortMatrix.size - 7)

        val tvQrUrl = buildTvSupportQrUrl(amountRub = 250, userId = 42L)
        assertEquals("$expectedSupportOrigin/support?sum=250&src=tv&uid=42", tvQrUrl)
        val tvMatrix = QrCodeEncoder.encode(tvQrUrl)
        assertTrue(tvMatrix.size in 25..33)
        assertFinderPattern(tvMatrix, 0, 0)
        assertFinderPattern(tvMatrix, tvMatrix.size - 7, 0)
        assertFinderPattern(tvMatrix, 0, tvMatrix.size - 7)

        val guestTvQrUrl = buildTvSupportQrUrl(amountRub = 499, userId = 0L, plan = "plus3m")
        assertEquals("$expectedSupportOrigin/support?sum=499&plan=plus3m&src=tv", guestTvQrUrl)
        val guestTvMatrix = QrCodeEncoder.encode(guestTvQrUrl)
        assertTrue(guestTvMatrix.size in 25..37)
        assertFinderPattern(guestTvMatrix, 0, 0)
        assertFinderPattern(guestTvMatrix, guestTvMatrix.size - 7, 0)
        assertFinderPattern(guestTvMatrix, 0, guestTvMatrix.size - 7)

        val quickpayUrl = buildYooMoneyQuickpayUrl(amountRub = 250, userId = 42L)
        assertEquals("$expectedSupportOrigin/alapi/donate/pay?sum=250&type=AC&uid=42", quickpayUrl)
        val payMatrix = QrCodeEncoder.encode(quickpayUrl)
        assertTrue(payMatrix.size >= 29)
        assertFinderPattern(payMatrix, 0, 0)
        assertFinderPattern(payMatrix, payMatrix.size - 7, 0)
        assertFinderPattern(payMatrix, 0, payMatrix.size - 7)
    }

    @Test
    fun `supporter days calculation matches server contract`() {
        assertEquals(0, supporterDaysForAmount(20))
        assertEquals(8, supporterDaysForAmount(50))
        assertEquals(15, supporterDaysForAmount(100))
        assertEquals(30, supporterDaysForAmount(199))
        assertEquals(40, supporterDaysForAmount(250))
        assertEquals(90, supporterDaysForAmount(500))
        assertEquals(365, supporterDaysForAmount(1500))
        assertEquals(365, supporterDaysForAmount(2500))
    }

    private fun assertFinderPattern(m: QrCodeEncoder.QrMatrix, left: Int, top: Int) {
        // Внешний тёмный квадрат 7x7 и внутренний тёмный центр 3x3 с белым кольцом между ними
        for (i in 0..6) {
            assertTrue(m[left + i, top])
            assertTrue(m[left + i, top + 6])
            assertTrue(m[left, top + i])
            assertTrue(m[left + 6, top + i])
        }
        assertFalse(m[left + 1, top + 1])
        assertTrue(m[left + 3, top + 3])
    }
}

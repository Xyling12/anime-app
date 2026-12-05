package com.anipulse.app.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppIntegrityTest {

    private val expected = "4D534C0102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D"
    private val rogue = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

    @Test
    fun `fails closed when actual fingerprints are empty`() {
        assertFalse(AppIntegrity.isSignatureMatching(expected, emptyList()))
    }

    @Test
    fun `rejects multi-signer co-signing when any fingerprint differs`() {
        assertFalse(AppIntegrity.isSignatureMatching(expected, listOf(expected, rogue)))
        assertFalse(AppIntegrity.isSignatureMatching(expected, listOf(rogue)))
    }

    @Test
    fun `accepts matching single signer`() {
        assertTrue(AppIntegrity.isSignatureMatching(expected, listOf(expected)))
    }
}

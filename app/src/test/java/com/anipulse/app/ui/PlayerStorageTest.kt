package com.anipulse.app.ui

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class PlayerStorageTest {
    @Test fun restoredPlayerWaitsOutsideTheUiThread() = runBlocking {
        val caller = Thread.currentThread()
        assertTrue(awaitPlayerStorage { assertNotSame(caller, Thread.currentThread()) })
        assertFalse(awaitPlayerStorage { error("open") })
        assertFalse(awaitPlayerStorage { throw UnsatisfiedLinkError() })
    }

    @Test(expected = CancellationException::class)
    fun cancelledRestoreIsNotAStorageFailure() {
        runBlocking { awaitPlayerStorage { throw CancellationException() } }
    }
}

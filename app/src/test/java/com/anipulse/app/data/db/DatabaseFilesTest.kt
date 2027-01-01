package com.anipulse.app.data.db

import java.io.EOFException
import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Проверяет файловую границу миграции. Реальное открытие SQLCipher требует Android. */
class DatabaseFilesTest {
    private val source = "SQLite format 3\u0000".toByteArray() + ByteArray(128) { 1 }
    private val result = ByteArray(256) { 2 }

    private fun fixture(block: (File) -> Unit) {
        val repo = generateSequence(File("").absoluteFile) { it.parentFile }
            .first { File(it, "scripts/q1-local.cjs").isFile }
        val report = Files.createDirectories(repo.toPath().resolve("qa-report"))
        val folder = Files.createTempDirectory(report, "db-migration-")
        try {
            block(folder.resolve("fixture.db").toFile())
        } finally {
            check(folder.parent == report && folder.fileName.toString().startsWith("db-migration-"))
            check(folder.toFile().deleteRecursively())
        }
    }

    @Test
    fun `нет файла и есть ошибка чтения это разные состояния`() = fixture { db ->
        assertEquals(DatabaseFiles.Kind.ABSENT, DatabaseFiles.inspect(db))
        db.writeBytes(source)
        assertEquals(DatabaseFiles.Kind.PLAINTEXT, DatabaseFiles.inspect(db))
        db.writeBytes(result)
        assertEquals(DatabaseFiles.Kind.ENCRYPTED, DatabaseFiles.inspect(db))
        db.writeBytes(byteArrayOf(1))
        assertTrue(runCatching { DatabaseFiles.inspect(db) }.exceptionOrNull() is EOFException)
        assertEquals(1L, db.length())
    }

    @Test
    fun `совместная проверка допустима только для зашифрованной базы без активных журналов`() = fixture { db ->
        assertFalse(DatabaseFiles.canVerifyOnOpen(db))
        db.writeBytes(source)
        assertFalse(DatabaseFiles.canVerifyOnOpen(db))
        db.writeBytes(result)
        assertTrue(DatabaseFiles.canVerifyOnOpen(db))
        val index = File(db.path + "-shm")
        index.writeBytes(source)
        assertFalse(DatabaseFiles.canVerifyOnOpen(db))
        for (suffix in listOf("-wal", "-journal")) {
            val sidecar = File(db.path + suffix)
            sidecar.writeBytes(source)
            assertFalse(DatabaseFiles.canVerifyOnOpen(db))
            assertArrayEquals(source, sidecar.readBytes())
            sidecar.writeBytes(byteArrayOf())
            assertTrue(DatabaseFiles.canVerifyOnOpen(db))
        }
        assertArrayEquals(result, db.readBytes())
    }

    @Test
    fun `осиротевший журнал не допускает создания новой базы`() = fixture { db ->
        File(db.path + "-wal").writeBytes(result)
        assertTrue(runCatching { DatabaseFiles.inspect(db) }.isFailure)
        assertFalse(db.exists())
    }

    @Test
    fun `без журнала или с пустым TRUNCATE проверка всегда только на чтение`() = fixture { db ->
        db.writeBytes(result)
        val modes = mutableListOf<Boolean>()
        repeat(2) {
            DatabaseFiles.verifyWithRollback(db) { file, writable ->
                assertEquals(db, file)
                modes += writable
            }
            File(db.path + "-journal").writeBytes(byteArrayOf())
        }
        assertEquals(listOf(false, false), modes)
    }

    @Test
    fun `неверный ключ при горячем журнале не разрешает восстановление оригинала`() = fixture { db ->
        db.writeBytes(result)
        val journal = File(db.path + "-journal")
        journal.writeBytes(source)
        val failure = runCatching {
            DatabaseFiles.verifyWithRollback<Unit>(db) { copy, writable ->
                assertTrue(writable)
                assertFalse(copy == db)
                assertArrayEquals(result, copy.readBytes())
                assertArrayEquals(source, File(copy.path + "-journal").readBytes())
                // Модель отката до обнаружения ошибки ключа.
                copy.writeBytes(byteArrayOf(1))
                File(copy.path + "-journal").writeBytes(byteArrayOf())
                throw IllegalStateException()
            }
        }
        assertTrue(failure.exceptionOrNull() is IllegalStateException)
        assertArrayEquals(result, db.readBytes())
        assertArrayEquals(source, journal.readBytes())
        assertEquals(setOf(db.name, journal.name), db.parentFile!!.list()!!.toSet())
    }

    @Test
    fun `непустой журнал восстанавливается после проверки копии вместе с WAL`() = fixture { db ->
        db.writeBytes(result)
        File(db.path + "-journal").writeBytes(source)
        File(db.path + "-wal").writeBytes(byteArrayOf(5))
        val order = mutableListOf<Boolean>()
        DatabaseFiles.verifyWithRollback(db) { file, writable ->
            assertTrue(writable)
            order += file == db
            assertArrayEquals(result, file.readBytes())
            assertArrayEquals(source, File(file.path + "-journal").readBytes())
            assertArrayEquals(byteArrayOf(5), File(file.path + "-wal").readBytes())
            File(file.path + "-journal").writeBytes(byteArrayOf())
            32
        }
        assertEquals(listOf(false, true), order)
        assertEquals(0L, File(db.path + "-journal").length())
    }

    @Test
    fun `изменение журнала во время проверки прерывает восстановление оригинала`() = fixture { db ->
        db.writeBytes(result)
        val journal = File(db.path + "-journal")
        journal.writeBytes(source)
        val failure = runCatching {
            DatabaseFiles.verifyWithRollback(db) { file, _ ->
                assertFalse(file == db)
                journal.appendBytes(byteArrayOf(7))
            }
        }
        assertTrue(failure.exceptionOrNull() is IllegalStateException)
        assertArrayEquals(result, db.readBytes())
        assertArrayEquals(source + byteArrayOf(7), journal.readBytes())
    }

    @Test
    fun `ошибка экспорта или проверки копии оставляет исходные байты и устраняет временные файлы`() = fixture { db ->
        db.writeBytes(source)
        val failure = runCatching {
            DatabaseFiles.replaceVerified(db) { candidate ->
                candidate.writeBytes(result)
                File(candidate.path + "-journal").writeBytes(result)
                throw IOException()
            }
        }
        assertTrue(failure.exceptionOrNull() is IOException)
        assertArrayEquals(source, db.readBytes())
        assertEquals(listOf(db.name), db.parentFile!!.list()!!.toList())
    }

    @Test
    fun `не заменяем базу при незавершённых журналах исходника или копии`() = fixture { db ->
        db.writeBytes(source)
        for (suffix in listOf("-wal", "-shm", "-journal")) {
            val journal = File(db.path + suffix)
            journal.writeBytes(result)
            var prepared = false
            assertTrue(runCatching {
                DatabaseFiles.replaceVerified(db) { prepared = true }
            }.isFailure)
            assertFalse(prepared)
            assertArrayEquals(result, journal.readBytes())
            check(journal.delete())
            assertTrue(runCatching {
                DatabaseFiles.replaceVerified(db) {
                    it.writeBytes(result)
                    File(it.path + suffix).writeBytes(result)
                }
            }.isFailure)
            assertArrayEquals(source, db.readBytes())
        }
    }

    @Test
    fun `появившийся во время проверки WAL или изменение исходника отменяют замену`() = fixture { db ->
        db.writeBytes(source)
        val journal = File(db.path + "-wal")
        assertTrue(runCatching {
            DatabaseFiles.replaceVerified(db) {
                it.writeBytes(result)
                journal.writeBytes(result)
            }
        }.isFailure)
        assertArrayEquals(source, db.readBytes())
        assertArrayEquals(result, journal.readBytes())
        check(journal.delete())
        val extra = byteArrayOf(7)
        assertTrue(runCatching {
            DatabaseFiles.replaceVerified(db) {
                it.writeBytes(result)
                db.appendBytes(extra)
            }
        }.isFailure)
        assertArrayEquals(source + extra, db.readBytes())
    }

    @Test
    fun `замена только после успешной проверки и без открытого заголовка SQLite`() = fixture { db ->
        db.writeBytes(source)
        assertTrue(runCatching { DatabaseFiles.replaceVerified(db) { it.writeBytes(source) } }.isFailure)
        assertArrayEquals(source, db.readBytes())
        DatabaseFiles.replaceVerified(db) {
            it.writeBytes(result)
            assertArrayEquals(source, db.readBytes())
        }
        assertArrayEquals(result, db.readBytes())
        assertEquals(listOf(db.name), db.parentFile!!.list()!!.toList())
    }
}

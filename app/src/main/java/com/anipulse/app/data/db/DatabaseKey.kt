package com.anipulse.app.data.db

import android.content.Context
import androidx.sqlite.db.SupportSQLiteOpenHelper
import net.zetetic.database.DatabaseErrorHandler
import net.zetetic.database.sqlcipher.SQLiteConnection
import net.zetetic.database.sqlcipher.SQLiteDatabase
import net.zetetic.database.sqlcipher.SQLiteDatabaseHook
import net.zetetic.database.sqlcipher.SQLiteOpenHelper
import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.BasicFileAttributes

private val PASSPHRASE_REGEX = Regex("^[A-Za-z0-9+/=]{16,128}$")

/** Вызывается до открытия единственного экземпляра Room, без параллельных писателей. */
object DatabaseMigration {
    // Обработчик по умолчанию в SQLCipher удаляет файлы и повторяет открытие.
    // Исключение прерывает и этот повтор, и создание пустой БД на месте испорченной.
    private val preserveOriginal = DatabaseErrorHandler {
        throw IllegalStateException("Не удалось проверить целостность базы")
    }

    internal fun canCreateKey(context: Context, databaseName: String): Boolean {
        val original = context.getDatabasePath(databaseName)
        return when (DatabaseFiles.inspect(original)) {
            DatabaseFiles.Kind.ABSENT -> true
            DatabaseFiles.Kind.ENCRYPTED -> false
            DatabaseFiles.Kind.PLAINTEXT -> {
                // Настройки могут запросить первый ключ раньше инициализации Room.
                try {
                    System.loadLibrary("sqlcipher")
                } catch (_: LinkageError) {
                    throw IllegalStateException("Нет доступа к библиотеке базы")
                }
                verifyReadable(original, "")
                true
            }
        }
    }

    /** В SQLCipher 4.6.1 штатная SupportOpenHelperFactory передаёт null вместо
     * DatabaseErrorHandler. Сохраняем те же параметры и все обратные вызовы Room. */
    internal fun safeOpenHelperFactory(passphrase: String, verifyOnOpen: File?): SupportSQLiteOpenHelper.Factory {
        require(passphrase.isNotBlank()) { "Отсутствует ключ базы" }
        return object : SupportSQLiteOpenHelper.Factory {
            override fun create(configuration: SupportSQLiteOpenHelper.Configuration): SupportSQLiteOpenHelper {
                val callback = configuration.callback
                // SQLCipher 4.6.1 вызывает postKey до настройки журнала и локали.
                // Сначала проверяем чтение схемы тем же соединением, которое получит Room.
                val hook = verifyOnOpen?.let { original ->
                    check(configuration.context.getDatabasePath(checkNotNull(configuration.name)) == original)
                    object : SQLiteDatabaseHook {
                        override fun preKey(connection: SQLiteConnection) = Unit

                        override fun postKey(connection: SQLiteConnection) {
                            if (!connection.isPrimaryConnection) return
                            val tables = connection.executeForLong("SELECT count(*) FROM sqlite_master", null, null)
                            val version = connection.executeForLong("PRAGMA user_version", null, null)
                            if (tables == 0L || version != callback.version.toLong()) {
                                // Сюда попадает и пустой зашифрованный файл, созданный до прерывания запуска.
                                try {
                                    verifyReadable(original, passphrase)
                                } catch (_: Exception) {
                                    throw android.database.sqlite.SQLiteException("Не удалось проверить схему базы")
                                }
                            }
                        }
                    }
                }
                return object : SQLiteOpenHelper(
                    configuration.context, configuration.name, passphrase.toByteArray(Charsets.UTF_8),
                    null, callback.version, 0, preserveOriginal, hook, false,
                ) {
                    override fun onConfigure(db: SQLiteDatabase) = callback.onConfigure(db)
                    override fun onCreate(db: SQLiteDatabase) = callback.onCreate(db)
                    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) =
                        callback.onUpgrade(db, oldVersion, newVersion)
                    override fun onDowngrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) =
                        callback.onDowngrade(db, oldVersion, newVersion)
                    override fun onOpen(db: SQLiteDatabase) = callback.onOpen(db)
                    override fun onBeforeDelete(db: SQLiteDatabase) {
                        throw IllegalStateException("Автоматическое удаление базы запрещено")
                    }
                }
            }
        }
    }

    fun rekeyIfNeeded(
        context: Context,
        databaseName: String,
        oldPassphrase: String?,
        newPassphrase: String,
    ) {
        if (oldPassphrase.isNullOrBlank() || oldPassphrase == newPassphrase) return
        require(PASSPHRASE_REGEX.matches(newPassphrase)) { "Некорректный формат ключа базы" }
        val original = context.getDatabasePath(databaseName)
        if (DatabaseFiles.inspect(original) != DatabaseFiles.Kind.ENCRYPTED) return

        // Процесс мог завершиться между атомарной заменой и подтверждением в настройках.
        try {
            verifyReadable(original, newPassphrase)
            syncParent(original)
            return
        } catch (_: android.database.sqlite.SQLiteException) {
            // До любых изменений проверяем старый ключ на чтение.
        } catch (_: IllegalStateException) {
            // При NOTADB обработчик повреждения тоже может прервать открытие.
        }
        migrate(original, oldPassphrase, newPassphrase)
    }

    fun migratePlaintextIfNeeded(context: Context, databaseName: String, passphrase: String) {
        require(passphrase.isNotBlank()) { "Отсутствует ключ базы" }
        val original = context.getDatabasePath(databaseName)
        when (DatabaseFiles.inspect(original)) {
            DatabaseFiles.Kind.ABSENT -> return
            DatabaseFiles.Kind.ENCRYPTED -> verifyReadable(original, passphrase)
            DatabaseFiles.Kind.PLAINTEXT -> migrate(original, "", passphrase)
        }
    }

    // Включение локализованных сортировок создаёт android_metadata ещё до
    // sqlcipher_export, мешая импорту одноимённой таблицы из исходной базы.
    private fun open(file: File, passphrase: String, flags: Int): SQLiteDatabase =
        SQLiteDatabase.openDatabase(
            file.absolutePath, passphrase.toByteArray(Charsets.UTF_8), null,
            flags or SQLiteDatabase.NO_LOCALIZED_COLLATORS, preserveOriginal, null,
        )

    private fun verifyReadable(file: File, passphrase: String) {
        DatabaseFiles.verifyWithRollback(file) { candidate, recover ->
            val flags = if (recover) SQLiteDatabase.OPEN_READWRITE else SQLiteDatabase.OPEN_READONLY
            open(candidate, passphrase, flags).use { db ->
                if (recover) {
                    // При откате до пустого файла ключ ещё нельзя считать подтверждённым.
                    snapshot(db).also { check(it.rows.isNotEmpty()) { "Не удалось подтвердить схему базы" } }
                } else {
                    db.rawQuery("SELECT count(*) FROM sqlite_master", null).use { check(it.moveToFirst()) }
                    null
                }
            }
        }
    }

    private data class Snapshot(val version: Int, val rows: Map<String, Long>)

    private fun snapshot(db: SQLiteDatabase): Snapshot {
        db.rawQuery("PRAGMA integrity_check", null).use {
            check(it.moveToFirst() && it.getString(0) == "ok" && !it.moveToNext()) {
                "База не прошла проверку целостности"
            }
        }
        val names = mutableListOf<String>()
        db.rawQuery(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name!='android_metadata'",
            null,
        ).use { cursor ->
            while (cursor.moveToNext()) names += cursor.getString(0)
        }
        return Snapshot(db.version, names.associateWith { name ->
            val quoted = name.replace("\"", "\"\"")
            db.rawQuery("SELECT count(*) FROM \"$quoted\"", null).use {
                check(it.moveToFirst())
                it.getLong(0)
            }
        })
    }

    /** Перенос WAL выполняет сама SQLite. При занятой базе не трогаем файлы журналов. */
    private fun checkpoint(db: SQLiteDatabase) {
        db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use {
            check(it.moveToFirst() && it.getInt(0) == 0 && it.getInt(1) == it.getInt(2)) {
                "Не удалось завершить запись журнала базы"
            }
        }
    }

    private fun migrate(original: File, oldPassphrase: String, newPassphrase: String) {
        verifyReadable(original, oldPassphrase)
        val before = open(original, oldPassphrase, SQLiteDatabase.OPEN_READWRITE).use { db ->
            checkpoint(db)
            snapshot(db)
        }
        DatabaseFiles.replaceVerified(original) { staged ->
            if (oldPassphrase.isEmpty()) {
                open(staged, newPassphrase, SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY).use { db ->
                    db.execSQL("ATTACH DATABASE ? AS plaintext KEY ''", arrayOf(original.absolutePath))
                    db.rawQuery("SELECT sqlcipher_export('main', 'plaintext')", null).use { check(it.moveToFirst()) }
                    db.execSQL("DETACH DATABASE plaintext")
                    db.version = before.version
                    checkpoint(db)
                }
            } else {
                // SQLCipher меняет ключ только у копии. Ключ не попадает в текст SQL.
                original.inputStream().use { input -> staged.outputStream().use { output -> input.copyTo(output) } }
                open(staged, oldPassphrase, SQLiteDatabase.OPEN_READWRITE).use { db ->
                    db.changePassword(newPassphrase.toByteArray(Charsets.UTF_8))
                    checkpoint(db)
                }
            }
            open(staged, newPassphrase, SQLiteDatabase.OPEN_READONLY).use { db ->
                check(snapshot(db) == before) { "Не все данные перенесены" }
            }
        }
        syncParent(original)
    }

    // До снятия отметки о переносе фиксируем и саму запись каталога после rename.
    private fun syncParent(file: File) {
        val dir = android.system.Os.open(
            checkNotNull(file.parent),
            android.system.OsConstants.O_RDONLY,
            0,
        )
        try {
            android.system.Os.fsync(dir)
        } finally {
            android.system.Os.close(dir)
        }
    }
}

/** Файловые инварианты миграции. Не удаляем исходный файл, его WAL, SHM или журнал. */
internal object DatabaseFiles {
    enum class Kind { ABSENT, PLAINTEXT, ENCRYPTED }

    private val signature = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)
    private val suffixes = listOf("-wal", "-shm", "-journal")

    private fun attributes(file: File): BasicFileAttributes? = try {
        Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
            .also { if (!it.isRegularFile) throw IOException("Некорректный тип файла базы") }
    } catch (_: NoSuchFileException) {
        null
    }

    private fun sidecars(file: File) = suffixes.map { File(file.parentFile, file.name + it) }

    private data class Stamp(val size: Long, val modified: java.nio.file.attribute.FileTime, val key: Any?)

    private fun stamp(file: File) = attributes(file)?.let { Stamp(it.size(), it.lastModifiedTime(), it.fileKey()) }

    /**
     * После аварии в режиме TRUNCATE чтение может завершиться SQLITE_READONLY_ROLLBACK.
     * SQLite начинает откат до чтения схемы. Сначала даём ей проверить ключ и восстановить
     * приватную копию. Журнал оригинала может обработать только сама SQLite после проверки.
     */
    fun <T> verifyWithRollback(original: File, verify: (File, Boolean) -> T) {
        val journal = File(original.path + "-journal")
        if ((attributes(journal)?.size() ?: 0L) == 0L) {
            verify(original, false)
            return
        }
        // SHM содержит индекс и блокировки процесса. SQLite сама воссоздаст его из WAL.
        val files = listOf(original, journal, File(original.path + "-wal"))
        val before = files.associateWith(::stamp)
        check(before[original] != null && (before[journal]?.size ?: 0L) > 0L)
        val folder = Files.createTempDirectory(original.parentFile!!.toPath(), ".anipulse-recovery-")
        val candidate = folder.resolve(original.name).toFile()
        val expected = try {
            for ((file, state) in before) {
                if (state != null) Files.copy(file.toPath(), folder.resolve(file.name))
            }
            verify(candidate, true)
        } finally {
            (sidecars(candidate) + candidate).forEach { it.delete() }
            folder.toFile().delete()
        }
        check(files.associateWith(::stamp) == before) { "База изменилась во время проверки журнала" }
        val actual = verify(original, true)
        check(actual == expected) { "Откат журнала не прошёл проверку" }
    }

    fun inspect(file: File): Kind {
        if (attributes(file) == null) {
            check(sidecars(file).all { attributes(it) == null }) { "Найден журнал без основной базы" }
            return Kind.ABSENT
        }
        val header = ByteArray(signature.size)
        DataInputStream(file.inputStream()).use { it.readFully(header) }
        return if (header.contentEquals(signature)) Kind.PLAINTEXT else Kind.ENCRYPTED
    }

    // Непустой WAL или журнал отката требуют прежнего пути восстановления.
    fun canVerifyOnOpen(file: File): Boolean {
        if (inspect(file) != Kind.ENCRYPTED) return false
        val wal = attributes(File(file.path + "-wal"))
        val index = attributes(File(file.path + "-shm"))
        val rollback = attributes(File(file.path + "-journal"))
        // После успешного wal_checkpoint(TRUNCATE) файл WAL пуст, индекс остаётся до закрытия.
        if (index != null && wal == null) return false
        return (wal?.size() ?: 0L) == 0L && (rollback?.size() ?: 0L) == 0L
    }

    private fun requireCheckpointed(file: File) {
        check(sidecars(file).all { (attributes(it)?.size() ?: 0L) == 0L }) {
            "Остался незавершённый журнал базы"
        }
    }

    fun replaceVerified(original: File, prepareAndVerify: (File) -> Unit) {
        val before = checkNotNull(stamp(original))
        requireCheckpointed(original)
        val staged = Files.createTempFile(original.parentFile!!.toPath(), ".anipulse-", ".db").toFile()
        try {
            prepareAndVerify(staged)
            check(inspect(staged) == Kind.ENCRYPTED) { "Не получена зашифрованная база" }
            requireCheckpointed(staged)
            FileChannel.open(staged.toPath(), StandardOpenOption.WRITE).use { it.force(true) }
            check(before == stamp(original)) { "База изменилась во время переноса" }
            requireCheckpointed(original)
            // Без удаления и запасного неатомарного копирования при ошибке rename.
            Files.move(staged.toPath(), original.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            // Только созданные текущей попыткой временные файлы.
            (sidecars(staged) + staged).forEach { it.delete() }
        }
    }

}

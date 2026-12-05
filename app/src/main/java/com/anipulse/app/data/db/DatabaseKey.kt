package com.anipulse.app.data.db

import android.content.Context
import android.database.sqlite.SQLiteDiskIOException
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteFullException
import android.util.Log
import com.anipulse.app.BuildConfig
import net.zetetic.database.sqlcipher.SQLiteDatabase

private const val TAG = "DatabaseKey"
private val PASSPHRASE_REGEX = Regex("^[A-Za-z0-9+/=]{16,128}$")

/**
 * Перевод существующей открытой базы под шифрование SQLCipher и восстановление
 * при рассинхроне ключа (например, после сброса Android Keystore).
 */
object DatabaseMigration {

    fun rekeyIfNeeded(
        context: Context,
        databaseName: String,
        oldPassphrase: String?,
        newPassphrase: String,
    ) {
        if (oldPassphrase.isNullOrBlank() || oldPassphrase == newPassphrase) return
        require(PASSPHRASE_REGEX.matches(newPassphrase)) { "Некорректный формат пароля базы" }
        val dbFile = context.getDatabasePath(databaseName)
        if (!dbFile.exists() || isPlaintext(dbFile)) return

        runCatching {
            SQLiteDatabase.openDatabase(
                dbFile.absolutePath,
                oldPassphrase,
                null,
                SQLiteDatabase.OPEN_READWRITE,
                null,
            ).use { db ->
                db.execSQL("PRAGMA rekey = '$newPassphrase'")
            }
            if (BuildConfig.DEBUG) Log.i(TAG, "Ключ зашифрованной базы обновлён")
        }.onFailure { e ->
            if (BuildConfig.DEBUG) Log.e(TAG, "Не удалось перешифровать базу новым ключом", e)
        }
    }

    fun migratePlaintextIfNeeded(context: Context, databaseName: String, passphrase: String) {
        val dbFile = context.getDatabasePath(databaseName)
        if (!dbFile.exists()) return

        if (!isPlaintext(dbFile)) {
            verifyEncryptedOrReset(context, databaseName, passphrase)
            return
        }

        val encrypted = context.getDatabasePath("anipulse_migrating.db")
        deleteDbFiles(context, "anipulse_migrating.db")

        val migrated = runCatching {
            val schemaVersion = SQLiteDatabase
                .openDatabase(dbFile.absolutePath, "", null, SQLiteDatabase.OPEN_READONLY, null)
                .use { it.version }

            SQLiteDatabase.openDatabase(
                encrypted.absolutePath,
                passphrase,
                null,
                SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY,
                null,
            ).use { db ->
                db.execSQL("ATTACH DATABASE ? AS plaintext KEY ''", arrayOf(dbFile.absolutePath))
                db.rawQuery("SELECT sqlcipher_export('main', 'plaintext')", null).use { it.moveToFirst() }
                db.execSQL("DETACH DATABASE plaintext")
                db.execSQL("PRAGMA user_version = $schemaVersion")
            }

            // Атомарная подмена на POSIX/Android: renameTo перезаписывает целевой файл
            // без окна, когда старой базы уже нет, а новой ещё нет.
            if (!encrypted.renameTo(dbFile)) {
                check(dbFile.delete()) { "не удалось удалить открытую базу" }
                check(encrypted.renameTo(dbFile)) { "не удалось переименовать зашифрованную базу" }
            }
            deleteSidecarFiles(context, databaseName)
            deleteSidecarFiles(context, "anipulse_migrating.db")
            if (BuildConfig.DEBUG) Log.i(TAG, "База переведена под шифрование")
        }.onFailure { if (BuildConfig.DEBUG) Log.e(TAG, "Перенос содержимого не удался", it) }.isSuccess

        if (migrated) return

        if (BuildConfig.DEBUG) Log.e(TAG, "Миграция не удалась, база пересоздаётся пустой")
        deleteDbFiles(context, "anipulse_migrating.db")
        deleteDbFiles(context, databaseName)
    }

    /**
     * Если Android Keystore сбросился, SettingsStore сгенерирует новый db_passphrase,
     * а старый зашифрованный файл останется от прежнего ключа. Проверяем чтение до
     * запуска Room и при несовпадении ключа пересоздаём базу пустой вместо вечного краша.
     */
    private fun verifyEncryptedOrReset(context: Context, databaseName: String, passphrase: String) {
        val dbFile = context.getDatabasePath(databaseName)
        try {
            SQLiteDatabase.openDatabase(
                dbFile.absolutePath,
                passphrase,
                null,
                SQLiteDatabase.OPEN_READONLY,
                null,
            ).use { db ->
                db.rawQuery("SELECT count(*) FROM sqlite_master", null).use { it.moveToFirst() }
            }
        } catch (e: SQLiteDiskIOException) {
            if (BuildConfig.DEBUG) Log.w(TAG, "Временная ошибка ввода-вывода при проверке базы", e)
        } catch (e: SQLiteFullException) {
            if (BuildConfig.DEBUG) Log.w(TAG, "Недостаточно места на диске при проверке базы", e)
        } catch (e: SQLiteException) {
            if (BuildConfig.DEBUG) Log.e(TAG, "Зашифрованная база не открывается текущим ключом, пересоздаю пустой", e)
            deleteDbFiles(context, databaseName)
        }
    }

    private fun deleteSidecarFiles(context: Context, name: String) {
        context.getDatabasePath("$name-wal").delete()
        context.getDatabasePath("$name-shm").delete()
        context.getDatabasePath("$name-journal").delete()
    }

    private fun deleteDbFiles(context: Context, name: String) {
        context.getDatabasePath(name).delete()
        deleteSidecarFiles(context, name)
    }

    /**
     * Открытая база SQLite начинается с сигнатуры «SQLite format 3\0»; SQLCipher шифрует
     * файл целиком вместе с заголовком, поэтому её отсутствие и означает шифрование.
     */
    private fun isPlaintext(file: java.io.File): Boolean = runCatching {
        val signature = "SQLite format 3\u0000".toByteArray(Charsets.US_ASCII)
        val header = ByteArray(signature.size)
        file.inputStream().use { stream ->
            if (stream.read(header) != header.size) return false
        }
        header.contentEquals(signature)
    }.getOrDefault(false)
}

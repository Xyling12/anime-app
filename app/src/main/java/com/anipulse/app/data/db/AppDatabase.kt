package com.anipulse.app.data.db

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

const val DATABASE_NAME = "anipulse.db"

@Database(
    entities = [EpisodeProgress::class, Favorite::class, ContinueHidden::class, SyncDeletion::class, SyncScope::class],
    version = 5,
    exportSchema = false,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun progressDao(): ProgressDao
    abstract fun favoriteDao(): FavoriteDao
    abstract fun continueHiddenDao(): ContinueHiddenDao
    abstract fun syncDeletionDao(): SyncDeletionDao

    companion object {
        @Volatile
        private var INSTANCE: AppDatabase? = null

        /**
         * Единственная точка открытия базы: и Hilt, и виджет ходят сюда.
         *
         * Раньше их было две. Hilt открывал `anipulse.db`, а виджет — `getInstance()`
         * с именем `animelib.db` (имя до переименования приложения) и
         * `fallbackToDestructiveMigration`. То есть виджет «Продолжить просмотр» читал
         * пустую параллельную базу и не показывал реальный прогресс. Второй путь удалён,
         * а не исправлен: с шифрованием две независимые точки открытия разъехались бы
         * снова, но уже с ключами.
         */
        fun build(
            context: Context,
            passphrase: String,
            migrations: Array<Migration>,
            pendingRekeyFromPassphrase: String? = null,
            databaseName: String = DATABASE_NAME,
        ): AppDatabase {
            System.loadLibrary("sqlcipher")
            DatabaseMigration.rekeyIfNeeded(context, databaseName, pendingRekeyFromPassphrase, passphrase)
            val original = context.getDatabasePath(databaseName)
            val compactTv = !android.os.Process.is64Bit() &&
                context.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
            val verifyOnOpen = compactTv && pendingRekeyFromPassphrase == null && DatabaseFiles.canVerifyOnOpen(original)
            if (!verifyOnOpen) {
                DatabaseMigration.migratePlaintextIfNeeded(context, databaseName, passphrase)
            }
            val db = Room.databaseBuilder(context.applicationContext, AppDatabase::class.java, databaseName)
                .openHelperFactory(DatabaseMigration.safeOpenHelperFactory(passphrase, original.takeIf { verifyOnOpen }))
                .addMigrations(*migrations)
                .build()
            // build() только создаёт объект. До снятия метки переноса проверяем SQLCipher и схему Room.
            try {
                db.openHelper.writableDatabase
                return db
            } catch (failure: Exception) {
                runCatching { db.close() }
                throw failure
            }
        }

        internal fun temporary(context: Context): AppDatabase =
            Room.inMemoryDatabaseBuilder(context.applicationContext, AppDatabase::class.java)
                .addCallback(object : Callback() {
                    override fun onOpen(db: SupportSQLiteDatabase) {
                        db.execSQL("PRAGMA temp_store=MEMORY")
                    }
                })
                .build()

        /**
         * Для компонентов без внедрения зависимостей (BroadcastReceiver виджета).
         * Возвращает тот же экземпляр, что получает остальное приложение.
         */
        fun getInstance(context: Context): AppDatabase =
            INSTANCE ?: synchronized(this) {
                INSTANCE ?: com.anipulse.app.data.db.entryPointDatabase(context).also { INSTANCE = it }
            }
    }
}

/** Достаёт уже собранную Hilt базу — чтобы виджет не открывал её вторым путём. */
private fun entryPointDatabase(context: Context): AppDatabase =
    dagger.hilt.android.EntryPointAccessors.fromApplication(
        context.applicationContext,
        DatabaseEntryPoint::class.java,
    ).database()

@dagger.hilt.EntryPoint
@dagger.hilt.InstallIn(dagger.hilt.components.SingletonComponent::class)
interface DatabaseEntryPoint {
    fun database(): AppDatabase
}

package com.anipulse.app.data

import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.concurrent.CopyOnWriteArraySet

/** До завершения процесса не смешиваем временный сеанс и прежнее состояние устройства. */
internal object StorageHealth {
    private val degraded = MutableStateFlow(false)
    val temporary = degraded.asStateFlow()

    fun markTemporary() {
        degraded.value = true
        PlayerUiPrefs.activeProfileIdFlow.value = "main"
    }
}

/** Никаких файлов, фоновой записи или переноса гостевых значений в восстановленный профиль. */
internal class SessionPreferences : SharedPreferences {
    private val values = mutableMapOf<String?, Any>()
    private val listeners = CopyOnWriteArraySet<SharedPreferences.OnSharedPreferenceChangeListener>()

    private fun read(key: String?) = synchronized(values) { values[key] }

    @Suppress("UNCHECKED_CAST")
    override fun getAll(): Map<String, *> = synchronized(values) { values.toMap() as Map<String, *> }
    override fun contains(key: String?) = read(key) != null
    override fun getBoolean(key: String?, defValue: Boolean) = read(key) as? Boolean ?: defValue
    override fun getInt(key: String?, defValue: Int) = read(key) as? Int ?: defValue
    override fun getLong(key: String?, defValue: Long) = read(key) as? Long ?: defValue
    override fun getFloat(key: String?, defValue: Float) = read(key) as? Float ?: defValue
    override fun getString(key: String?, defValue: String?) = read(key) as? String ?: defValue
    @Suppress("UNCHECKED_CAST")
    override fun getStringSet(key: String?, defValues: Set<String>?) =
        (read(key) as? Set<String>)?.toSet() ?: defValues

    override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) {
        listeners.add(listener)
    }
    override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) {
        listeners.remove(listener)
    }

    override fun edit(): SharedPreferences.Editor = Editor()

    private inner class Editor : SharedPreferences.Editor {
        private val changes = mutableMapOf<String?, Any?>()
        private var clear = false

        private fun put(key: String?, value: Any?) = apply { changes[key] = value }
        override fun putBoolean(key: String?, value: Boolean) = put(key, value)
        override fun putInt(key: String?, value: Int) = put(key, value)
        override fun putLong(key: String?, value: Long) = put(key, value)
        override fun putFloat(key: String?, value: Float) = put(key, value)
        override fun putString(key: String?, value: String?) = put(key, value)
        override fun putStringSet(key: String?, values: Set<String>?) = put(key, values?.toSet())
        override fun remove(key: String?) = put(key, null)
        override fun clear() = apply { clear = true }
        override fun apply() { commit() }

        override fun commit(): Boolean {
            val changed = synchronized(values) {
                val keys = mutableSetOf<String?>()
                if (clear) {
                    keys.addAll(values.keys)
                    values.clear()
                    clear = false
                }
                for ((key, value) in changes) {
                    if (values[key] != value) keys.add(key)
                    if (value == null) values.remove(key) else values[key] = value
                }
                changes.clear()
                keys
            }
            for (key in changed) for (listener in listeners) {
                listener.onSharedPreferenceChanged(this@SessionPreferences, key)
            }
            return true
        }
    }
}

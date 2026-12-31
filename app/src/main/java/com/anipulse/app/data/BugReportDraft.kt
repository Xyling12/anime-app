package com.anipulse.app.data

import android.os.Build
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.shikimori.ShikiAnimeDetails

/** Контакт для ответа берём только из формы текущего обращения. */
internal data class BugReportDraft(
    val text: String = "",
    val contact: String = "",
) {
    fun toRequest(
        device: String? = Build.MODEL,
        osVersion: String = "Android ${Build.VERSION.RELEASE}",
        appVersion: String = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
    ) = BugReportRequest(
        text = text.trim(),
        contact = contact.trim().ifBlank { null },
        device = device,
        osVersion = osVersion,
        appVersion = appVersion,
    )

    companion object {
        fun missingVideo(animeId: Long, details: ShikiAnimeDetails): BugReportDraft {
            val title = details.russian?.ifBlank { null } ?: details.name
            return BugReportDraft(
                text = "Нет видео для тайтла #$animeId «$title» (статус: ${details.status ?: "?"}, серий: ${details.episodesAired}/${details.episodes})",
            )
        }
    }
}

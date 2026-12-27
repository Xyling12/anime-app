package com.anipulse.app.ui.player

import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Rational
import com.anipulse.app.R

internal const val ACTION_PIP_CONTROL = "com.anipulse.app.action.PIP_CONTROL"
internal const val EXTRA_PIP_COMMAND = "pip_command"
internal const val PIP_CMD_TOGGLE_PLAY = "toggle_play"
internal const val PIP_CMD_REWIND_10 = "rewind_10"
internal const val PIP_CMD_FORWARD_10 = "forward_10"

private const val PIP_REQ_REWIND = 101
private const val PIP_REQ_TOGGLE = 102
private const val PIP_REQ_FORWARD = 103

/**
 * Безопасное соотношение сторон для окна Picture-in-Picture.
 * Android отклоняет значения вне диапазона [1/2.39, 2.39/1] исключением IllegalArgumentException,
 * поэтому ограничиваем результат в [0.42, 2.38] с фолбэком 16:9 для неизвестного размера.
 */
internal fun resolvePipAspectRatioPair(videoWidth: Int, videoHeight: Int): Pair<Int, Int> {
    if (videoWidth <= 0 || videoHeight <= 0) return 16 to 9
    val ratio = videoWidth.toFloat() / videoHeight.toFloat()
    return when {
        ratio > 2.38f -> 238 to 100
        ratio < 0.42f -> 42 to 100
        else -> videoWidth to videoHeight
    }
}

internal fun resolvePipAspectRatio(videoWidth: Int, videoHeight: Int): Rational {
    val (w, h) = resolvePipAspectRatioPair(videoWidth, videoHeight)
    return Rational(w, h)
}

internal fun buildPipParams(
    context: Context,
    sourceRect: Rect?,
    videoWidth: Int,
    videoHeight: Int,
    autoEnter: Boolean,
    isPlaying: Boolean,
    includeActions: Boolean = true,
): PictureInPictureParams {
    val builder = PictureInPictureParams.Builder()
        .setAspectRatio(resolvePipAspectRatio(videoWidth, videoHeight))
    if (sourceRect != null && !sourceRect.isEmpty) {
        builder.setSourceRectHint(sourceRect)
    }
    if (includeActions) {
        builder.setActions(buildPipActions(context, isPlaying))
    } else {
        builder.setActions(emptyList())
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        builder.setAutoEnterEnabled(autoEnter)
        builder.setSeamlessResizeEnabled(true)
    }
    return builder.build()
}

private fun buildPipActions(context: Context, isPlaying: Boolean): List<RemoteAction> {
    val rewindAction = createPipAction(
        context = context,
        requestCode = PIP_REQ_REWIND,
        command = PIP_CMD_REWIND_10,
        iconRes = R.drawable.ic_pip_replay10,
        title = "Назад 10 с",
    )
    val toggleAction = createPipAction(
        context = context,
        requestCode = PIP_REQ_TOGGLE,
        command = PIP_CMD_TOGGLE_PLAY,
        iconRes = if (isPlaying) R.drawable.ic_pip_pause else R.drawable.ic_pip_play,
        title = if (isPlaying) "Пауза" else "Воспроизвести",
    )
    val forwardAction = createPipAction(
        context = context,
        requestCode = PIP_REQ_FORWARD,
        command = PIP_CMD_FORWARD_10,
        iconRes = R.drawable.ic_pip_forward10,
        title = "Вперёд 10 с",
    )
    return listOf(rewindAction, toggleAction, forwardAction)
}

private fun createPipAction(
    context: Context,
    requestCode: Int,
    command: String,
    iconRes: Int,
    title: String,
): RemoteAction {
    val intent = Intent(ACTION_PIP_CONTROL)
        .setPackage(context.packageName)
        .putExtra(EXTRA_PIP_COMMAND, command)
    val pendingIntent = PendingIntent.getBroadcast(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return RemoteAction(
        Icon.createWithResource(context, iconRes),
        title,
        title,
        pendingIntent,
    )
}

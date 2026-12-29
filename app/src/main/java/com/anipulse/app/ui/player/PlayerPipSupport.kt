package com.anipulse.app.ui.player

import android.app.Activity
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Rational
import android.view.KeyEvent as AndroidKeyEvent
import com.anipulse.app.R

internal const val ACTION_PIP_CONTROL = "com.anipulse.app.action.PIP_CONTROL"
internal const val EXTRA_PIP_COMMAND = "pip_command"
internal const val PIP_CMD_TOGGLE_PLAY = "toggle_play"
internal const val PIP_CMD_REWIND_10 = "rewind_10"
internal const val PIP_CMD_FORWARD_10 = "forward_10"

private const val PIP_REQ_REWIND = 101
private const val PIP_REQ_TOGGLE = 102
private const val PIP_REQ_FORWARD = 103

internal enum class PipEntryResult {
    ENTERED,
    NOT_SUPPORTED,
    DENIED_OR_FAILED,
}

/**
 * Проверяет поддержку Picture-in-Picture на устройстве (API 26+, наличие системной фичи
 * `FEATURE_PICTURE_IN_PICTURE` и не Android TV). На Go-сборках / бюджетных прошивках без PiP
 * скрывает кнопку мини-плеера и исключает лишние вызовы `setPictureInPictureParams`.
 */
internal fun isPipSupportedOnDevice(
    sdkInt: Int,
    hasPipFeature: Boolean,
    isTv: Boolean,
): Boolean = sdkInt >= Build.VERSION_CODES.O && hasPipFeature && !isTv

internal fun isPipSupported(context: Context, isTv: Boolean): Boolean =
    isPipSupportedOnDevice(
        sdkInt = Build.VERSION.SDK_INT,
        hasPipFeature = runCatching {
            context.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        }.getOrDefault(false),
        isTv = isTv,
    )

/**
 * На Android 8–11 (API 26–30) нет `PictureInPictureParams.Builder.setAutoEnterEnabled`,
 * поэтому авто-вход в PiP по кнопке Home выполняется через `ComponentActivity.addOnUserLeaveHintListener`
 * (без изменения защищённого `MainActivity.kt`). На API 31+ этим управляет система через `setAutoEnterEnabled`.
 */
internal fun shouldAutoEnterPipOnUserLeave(
    sdkInt: Int,
    pipSupported: Boolean,
    isPlaying: Boolean,
    isInPipMode: Boolean,
    overlayActive: Boolean,
    dialogOpen: Boolean,
): Boolean =
    sdkInt in Build.VERSION_CODES.O until Build.VERSION_CODES.S &&
        pipSupported &&
        isPlaying &&
        !isInPipMode &&
        !overlayActive &&
        !dialogOpen

/**
 * Подбирает список команд мини-плеера с учётом `Activity.maxNumPictureInPictureActions`:
 * на компактных и старых Android-устройствах с лимитом < 3 кнопка Play/Pause всегда сохраняется.
 */
internal fun selectPipActionCommands(maxActions: Int): List<String> = when {
    maxActions <= 0 -> emptyList()
    maxActions == 1 -> listOf(PIP_CMD_TOGGLE_PLAY)
    maxActions == 2 -> listOf(PIP_CMD_REWIND_10, PIP_CMD_TOGGLE_PLAY)
    else -> listOf(PIP_CMD_REWIND_10, PIP_CMD_TOGGLE_PLAY, PIP_CMD_FORWARD_10)
}

internal fun resolvePipEntryResult(
    pipSupported: Boolean,
    enterResult: Boolean?,
    threw: Boolean,
): PipEntryResult = when {
    !pipSupported -> PipEntryResult.NOT_SUPPORTED
    threw || enterResult != true -> PipEntryResult.DENIED_OR_FAILED
    else -> PipEntryResult.ENTERED
}

internal fun tryEnterPipMode(
    activity: Activity?,
    pipSupported: Boolean,
    params: PictureInPictureParams,
): PipEntryResult {
    if (!pipSupported || activity == null) return PipEntryResult.NOT_SUPPORTED
    var threw = false
    val entered = try {
        activity.enterPictureInPictureMode(params)
    } catch (_: Throwable) {
        threw = true
        false
    }
    return resolvePipEntryResult(pipSupported = true, enterResult = entered, threw = threw)
}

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

/** В мини-окне PiP всегда используем стандартный PlayerView вместо GLSurfaceView Anime4K. */
internal fun shouldRenderAnime4kSurface(
    anime4kEnabled: Boolean,
    anime4kSupported: Boolean,
    isInPipMode: Boolean,
): Boolean = anime4kEnabled && anime4kSupported && !isInPipMode

/**
 * Определяет направление перемотки для пультов Android TV / Smart TV Pro:
 * возвращает -1 (назад), +1 (вперёд) или 0 (клавиша не для перемотки).
 */
internal fun resolveTvSeekDirectionForKeyCode(
    keyCode: Int,
    controlsVisible: Boolean,
    seekBarFocused: Boolean,
    anyMenuOpen: Boolean,
): Int {
    if (anyMenuOpen) return 0
    return when (keyCode) {
        AndroidKeyEvent.KEYCODE_MEDIA_REWIND,
        AndroidKeyEvent.KEYCODE_MEDIA_STEP_BACKWARD,
        AndroidKeyEvent.KEYCODE_MEDIA_SKIP_BACKWARD,
        -> -1
        AndroidKeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
        AndroidKeyEvent.KEYCODE_MEDIA_STEP_FORWARD,
        AndroidKeyEvent.KEYCODE_MEDIA_SKIP_FORWARD,
        -> 1
        AndroidKeyEvent.KEYCODE_DPAD_LEFT -> if (!controlsVisible || seekBarFocused) -1 else 0
        AndroidKeyEvent.KEYCODE_DPAD_RIGHT -> if (!controlsVisible || seekBarFocused) 1 else 0
        else -> 0
    }
}

internal fun buildPipParams(
    context: Context,
    sourceRect: Rect?,
    videoWidth: Int,
    videoHeight: Int,
    autoEnter: Boolean,
    isPlaying: Boolean,
    includeActions: Boolean = true,
    maxActions: Int = 3,
): PictureInPictureParams {
    val builder = PictureInPictureParams.Builder()
        .setAspectRatio(resolvePipAspectRatio(videoWidth, videoHeight))
    if (sourceRect != null && !sourceRect.isEmpty) {
        builder.setSourceRectHint(sourceRect)
    }
    if (includeActions) {
        builder.setActions(buildPipActions(context, isPlaying, maxActions))
    } else {
        builder.setActions(emptyList())
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        builder.setAutoEnterEnabled(autoEnter)
        builder.setSeamlessResizeEnabled(true)
    }
    return builder.build()
}

private fun buildPipActions(context: Context, isPlaying: Boolean, maxActions: Int): List<RemoteAction> {
    return selectPipActionCommands(maxActions).map { cmd ->
        when (cmd) {
            PIP_CMD_REWIND_10 -> createPipAction(
                context = context,
                requestCode = PIP_REQ_REWIND,
                command = PIP_CMD_REWIND_10,
                iconRes = R.drawable.ic_pip_replay10,
                title = "Назад 10 с",
            )
            PIP_CMD_FORWARD_10 -> createPipAction(
                context = context,
                requestCode = PIP_REQ_FORWARD,
                command = PIP_CMD_FORWARD_10,
                iconRes = R.drawable.ic_pip_forward10,
                title = "Вперёд 10 с",
            )
            else -> createPipAction(
                context = context,
                requestCode = PIP_REQ_TOGGLE,
                command = PIP_CMD_TOGGLE_PLAY,
                iconRes = if (isPlaying) R.drawable.ic_pip_pause else R.drawable.ic_pip_play,
                title = if (isPlaying) "Пауза" else "Воспроизвести",
            )
        }
    }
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

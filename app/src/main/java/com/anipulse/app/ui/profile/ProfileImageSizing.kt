package com.anipulse.app.ui.profile

/** До 4 Мп (16 МиБ для ARGB_8888) на исходный кадр. Ограничиваем и панорамы для предпросмотра. */
internal fun profileImageSampleSize(width: Int, height: Int, maxDim: Int): Int {
    require(width > 0 && height > 0 && maxDim > 0)
    var sample = 1
    while (true) {
        val w = (width.toLong() + sample - 1) / sample
        val h = (height.toLong() + sample - 1) / sample
        if (maxOf(w, h) <= 4096 && w * h <= 4L * 1024 * 1024 && minOf(w, h) / 2 < maxDim) {
            return sample
        }
        if (sample >= (1 shl 30)) return sample
        sample *= 2
    }
}

/** Bitmap.createScaledBitmap может вернуть тот же объект. Результат нужен до конца сжатия. */
internal inline fun <T : Any> scaleProfileCrop(source: T, crop: T, release: (T) -> Unit, scale: (T) -> T): T {
    var result: T? = null
    try {
        return scale(crop).also { result = it }
    } finally {
        if (crop !== source && crop !== result) release(crop)
    }
}

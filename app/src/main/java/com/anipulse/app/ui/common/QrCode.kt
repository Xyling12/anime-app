package com.anipulse.app.ui.common

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Компактный QR-кодер ISO/IEC 18004 (Byte mode, Error Correction Level L, версии 1..10, до 271 байта)
 * без внешних зависимостей Gradle. Используется для сканируемого QR-кода оплаты на Android TV.
 */
object QrCodeEncoder {
    private data class VersionSpec(
        val version: Int,
        val totalCodewords: Int,
        val ecCodewordsPerBlock: Int,
        val blocksGroup1: Int,
        val dataCodewordsGroup1: Int,
        val blocksGroup2: Int = 0,
        val dataCodewordsGroup2: Int = 0,
        val alignCenters: IntArray = intArrayOf(),
    ) {
        val dataCapacityBytes: Int
            get() = blocksGroup1 * dataCodewordsGroup1 + blocksGroup2 * dataCodewordsGroup2
        val size: Int get() = 17 + version * 4
    }

    // Стандартные таблицы ISO/IEC 18004 для EC Level L (версии 1..10).
    private val VERSIONS = arrayOf(
        VersionSpec(1, 26, 7, 1, 19, alignCenters = intArrayOf()),
        VersionSpec(2, 44, 10, 1, 34, alignCenters = intArrayOf(6, 18)),
        VersionSpec(3, 70, 15, 1, 55, alignCenters = intArrayOf(6, 22)),
        VersionSpec(4, 100, 20, 1, 80, alignCenters = intArrayOf(6, 26)),
        VersionSpec(5, 134, 26, 1, 108, alignCenters = intArrayOf(6, 30)),
        VersionSpec(6, 172, 18, 2, 68, alignCenters = intArrayOf(6, 34)),
        VersionSpec(7, 196, 20, 2, 78, alignCenters = intArrayOf(6, 22, 38)),
        VersionSpec(8, 242, 24, 2, 97, alignCenters = intArrayOf(6, 24, 42)),
        VersionSpec(9, 292, 30, 2, 116, alignCenters = intArrayOf(6, 26, 46)),
        VersionSpec(10, 346, 18, 2, 68, 2, 69, alignCenters = intArrayOf(6, 28, 50)),
    )

    data class QrMatrix(val size: Int, val modules: BooleanArray) {
        operator fun get(x: Int, y: Int): Boolean = modules[y * size + x]
    }

    fun encode(text: String): QrMatrix {
        val bytes = text.toByteArray(Charsets.UTF_8)
        val spec = VERSIONS.firstOrNull { v ->
            val countBits = if (v.version < 10) 8 else 16
            val neededBits = 4 + countBits + bytes.size * 8
            neededBits <= v.dataCapacityBytes * 8
        } ?: error("QR payload exceeds version 10 capacity (${bytes.size} bytes)")

        val dataCodewords = buildDataCodewords(bytes, spec)
        val finalBytes = interleaveWithEc(dataCodewords, spec)
        val size = spec.size
        val isFunction = BooleanArray(size * size)
        val modules = BooleanArray(size * size)

        fun setFn(x: Int, y: Int, dark: Boolean) {
            if (x in 0 until size && y in 0 until size) {
                isFunction[y * size + x] = true
                modules[y * size + x] = dark
            }
        }

        // 1. Поисковые узоры (3 угла + разделители)
        fun drawFinder(cx: Int, cy: Int) {
            for (dy in -4..4) {
                for (dx in -4..4) {
                    val xx = cx + dx
                    val yy = cy + dy
                    if (xx !in 0 until size || yy !in 0 until size) continue
                    val dist = maxOf(kotlin.math.abs(dx), kotlin.math.abs(dy))
                    setFn(xx, yy, dist != 2 && dist != 4)
                }
            }
        }
        drawFinder(3, 3)
        drawFinder(size - 4, 3)
        drawFinder(3, size - 4)

        // 2. Линии синхронизации
        for (i in 0 until size) {
            if (!isFunction[6 * size + i]) setFn(i, 6, i % 2 == 0)
            if (!isFunction[i * size + 6]) setFn(6, i, i % 2 == 0)
        }

        // 3. Выравнивающие узоры
        val centers = spec.alignCenters
        for (cy in centers) {
            for (cx in centers) {
                if (isFunction[cy * size + cx]) continue
                for (dy in -2..2) {
                    for (dx in -2..2) {
                        val dist = maxOf(kotlin.math.abs(dx), kotlin.math.abs(dy))
                        setFn(cx + dx, cy + dy, dist != 1)
                    }
                }
            }
        }

        // 4. Резервируем формат и (для v7..10) биты версии
        for (i in 0..8) {
            if (i != 6) {
                setFn(8, i, false)
                setFn(i, 8, false)
            }
        }
        for (i in 0..7) {
            setFn(size - 1 - i, 8, false)
            setFn(8, size - 1 - i, false)
        }
        setFn(8, size - 8, true) // dark module
        if (spec.version >= 7) {
            val vBits = versionInfoBits(spec.version)
            for (i in 0 until 18) {
                val bit = ((vBits ushr i) and 1) != 0
                val a = size - 11 + (i % 3)
                val b = i / 3
                setFn(a, b, bit)
                setFn(b, a, bit)
            }
        }

        // 5. Размещение данных зигзагом снизу вверх
        var bitIdx = 0
        val totalBits = finalBytes.size * 8
        var right = size - 1
        while (right >= 1) {
            if (right == 6) right = 5
            for (vert in 0 until size) {
                val upward = ((right + 1) and 2) == 0
                val y = if (upward) size - 1 - vert else vert
                for (j in 0..1) {
                    val x = right - j
                    if (!isFunction[y * size + x]) {
                        val dark = if (bitIdx < totalBits) {
                            ((finalBytes[bitIdx ushr 3].toInt() ushr (7 - (bitIdx and 7))) and 1) != 0
                        } else {
                            false
                        }
                        modules[y * size + x] = dark
                        bitIdx++
                    }
                }
            }
            right -= 2
        }

        // 6. Выбор оптимальной маски (0..7) по штрафу за паттерны
        var bestMask = 0
        var bestScore = Int.MAX_VALUE
        var bestModules = modules
        for (mask in 0..7) {
            val candidate = modules.copyOf()
            applyMask(candidate, isFunction, size, mask)
            drawFormatBits(candidate, size, mask)
            val score = penaltyScore(candidate, size)
            if (score < bestScore) {
                bestScore = score
                bestMask = mask
                bestModules = candidate
            }
        }
        drawFormatBits(bestModules, size, bestMask)
        return QrMatrix(size, bestModules)
    }

    private fun buildDataCodewords(bytes: ByteArray, spec: VersionSpec): ByteArray {
        val bits = ArrayList<Boolean>(spec.dataCapacityBytes * 8)
        fun pushBits(value: Int, len: Int) {
            for (i in (len - 1) downTo 0) bits.add(((value ushr i) and 1) != 0)
        }
        pushBits(0b0100, 4) // Byte mode
        pushBits(bytes.size, if (spec.version < 10) 8 else 16)
        for (b in bytes) pushBits(b.toInt() and 0xFF, 8)

        val capacityBits = spec.dataCapacityBytes * 8
        val terminator = minOf(4, capacityBits - bits.size)
        repeat(terminator) { bits.add(false) }
        while (bits.size % 8 != 0) bits.add(false)

        val out = ByteArray(spec.dataCapacityBytes)
        val byteLen = bits.size / 8
        for (i in 0 until byteLen) {
            var v = 0
            for (b in 0..7) {
                v = (v shl 1) or if (bits[i * 8 + b]) 1 else 0
            }
            out[i] = v.toByte()
        }
        var padIdx = 0
        for (i in byteLen until out.size) {
            out[i] = if (padIdx % 2 == 0) 0xEC.toByte() else 0x11.toByte()
            padIdx++
        }
        return out
    }

    private fun interleaveWithEc(data: ByteArray, spec: VersionSpec): ByteArray {
        val totalBlocks = spec.blocksGroup1 + spec.blocksGroup2
        val dataBlocks = ArrayList<ByteArray>(totalBlocks)
        val ecBlocks = ArrayList<ByteArray>(totalBlocks)
        val divisor = reedSolomonDivisor(spec.ecCodewordsPerBlock)

        var offset = 0
        repeat(spec.blocksGroup1) {
            val blk = data.copyOfRange(offset, offset + spec.dataCodewordsGroup1)
            offset += spec.dataCodewordsGroup1
            dataBlocks.add(blk)
            ecBlocks.add(reedSolomonRemainder(blk, divisor))
        }
        repeat(spec.blocksGroup2) {
            val blk = data.copyOfRange(offset, offset + spec.dataCodewordsGroup2)
            offset += spec.dataCodewordsGroup2
            dataBlocks.add(blk)
            ecBlocks.add(reedSolomonRemainder(blk, divisor))
        }

        val out = ByteArray(spec.totalCodewords)
        var pos = 0
        val maxDataLen = maxOf(spec.dataCodewordsGroup1, spec.dataCodewordsGroup2)
        for (i in 0 until maxDataLen) {
            for (blk in dataBlocks) {
                if (i < blk.size) out[pos++] = blk[i]
            }
        }
        for (i in 0 until spec.ecCodewordsPerBlock) {
            for (ec in ecBlocks) {
                out[pos++] = ec[i]
            }
        }
        return out
    }

    private fun gfMultiply(a: Int, b: Int): Int {
        var x = a
        var y = b
        var r = 0
        repeat(8) {
            if ((y and 1) != 0) r = r xor x
            val hi = (x and 0x80) != 0
            x = (x shl 1) and 0xFF
            if (hi) x = x xor 0x1D
            y = y ushr 1
        }
        return r
    }

    private fun reedSolomonDivisor(degree: Int): IntArray {
        val result = IntArray(degree)
        result[degree - 1] = 1
        var root = 1
        for (i in 0 until degree) {
            for (j in result.indices) {
                result[j] = gfMultiply(result[j], root)
                if (j + 1 < degree) result[j] = result[j] xor result[j + 1]
            }
            root = gfMultiply(root, 0x02)
        }
        return result
    }

    private fun reedSolomonRemainder(data: ByteArray, divisor: IntArray): ByteArray {
        val rem = IntArray(divisor.size)
        for (b in data) {
            val factor = (b.toInt() and 0xFF) xor rem[0]
            for (i in 0 until rem.size - 1) rem[i] = rem[i + 1]
            rem[rem.size - 1] = 0
            for (i in divisor.indices) {
                rem[i] = rem[i] xor gfMultiply(divisor[i], factor)
            }
        }
        return ByteArray(rem.size) { rem[it].toByte() }
    }

    private fun versionInfoBits(version: Int): Int {
        var rem = version
        repeat(12) {
            rem = (rem shl 1) xor (((rem ushr 11) and 1) * 0x1F25)
        }
        return (version shl 12) or rem
    }

    private fun formatBits(mask: Int): Int {
        // EC Level L format indicator = 01
        val data = (0b01 shl 3) or mask
        var rem = data
        repeat(10) {
            rem = (rem shl 1) xor (((rem ushr 9) and 1) * 0x537)
        }
        return ((data shl 10) or rem) xor 0x5412
    }

    private fun drawFormatBits(modules: BooleanArray, size: Int, mask: Int) {
        val bits = formatBits(mask)
        for (i in 0..5) modules[i * size + 8] = ((bits ushr i) and 1) != 0
        modules[7 * size + 8] = ((bits ushr 6) and 1) != 0
        modules[8 * size + 8] = ((bits ushr 7) and 1) != 0
        modules[8 * size + 7] = ((bits ushr 8) and 1) != 0
        for (i in 9..14) modules[8 * size + (14 - i)] = ((bits ushr i) and 1) != 0

        for (i in 0..7) modules[8 * size + (size - 1 - i)] = ((bits ushr i) and 1) != 0
        for (i in 8..14) modules[(size - 15 + i) * size + 8] = ((bits ushr i) and 1) != 0
        modules[(size - 8) * size + 8] = true
    }

    private fun applyMask(modules: BooleanArray, isFunction: BooleanArray, size: Int, mask: Int) {
        for (y in 0 until size) {
            for (x in 0 until size) {
                if (isFunction[y * size + x]) continue
                val invert = when (mask) {
                    0 -> (x + y) % 2 == 0
                    1 -> y % 2 == 0
                    2 -> x % 3 == 0
                    3 -> (x + y) % 3 == 0
                    4 -> ((y / 2) + (x / 3)) % 2 == 0
                    5 -> ((x * y) % 2) + ((x * y) % 3) == 0
                    6 -> (((x * y) % 2) + ((x * y) % 3)) % 2 == 0
                    else -> (((x + y) % 2) + ((x * y) % 3)) % 2 == 0
                }
                if (invert) modules[y * size + x] = !modules[y * size + x]
            }
        }
    }

    private fun penaltyScore(modules: BooleanArray, size: Int): Int {
        var score = 0
        // Правило 1: длинные полосы одного цвета
        for (y in 0 until size) {
            var run = 1
            for (x in 1 until size) {
                if (modules[y * size + x] == modules[y * size + x - 1]) {
                    run++
                } else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        for (x in 0 until size) {
            var run = 1
            for (y in 1 until size) {
                if (modules[y * size + x] == modules[(y - 1) * size + x]) {
                    run++
                } else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        // Правило 2: квадраты 2×2
        for (y in 0 until size - 1) {
            for (x in 0 until size - 1) {
                val c = modules[y * size + x]
                if (c == modules[y * size + x + 1] &&
                    c == modules[(y + 1) * size + x] &&
                    c == modules[(y + 1) * size + x + 1]
                ) {
                    score += 3
                }
            }
        }
        return score
    }
}

/** Отрисовка сканируемого QR-кода с белой тихой зоной (quiet zone). */
@Composable
fun QrCodeImage(
    content: String,
    size: Dp = 188.dp,
    modifier: Modifier = Modifier,
) {
    val matrix = remember(content) { runCatching { QrCodeEncoder.encode(content) }.getOrNull() }
    if (matrix == null) return
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(14.dp))
            .background(Color.White)
            .padding(12.dp),
    ) {
        Canvas(modifier = Modifier.size(size)) {
            val cell = this.size.minDimension / matrix.size.toFloat()
            for (y in 0 until matrix.size) {
                for (x in 0 until matrix.size) {
                    if (matrix[x, y]) {
                        drawRect(
                            color = Color.Black,
                            topLeft = Offset(x * cell, y * cell),
                            size = Size(cell + 0.5f, cell + 0.5f),
                        )
                    }
                }
            }
        }
    }
}

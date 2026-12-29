package com.anipulse.app.ui.player

import android.app.ActivityManager
import android.content.Context
import android.graphics.SurfaceTexture
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Handler
import android.os.Looper
import android.view.Surface
import android.widget.FrameLayout
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.microedition.khronos.egl.EGL10
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.egl.EGLContext
import javax.microedition.khronos.egl.EGLDisplay
import javax.microedition.khronos.egl.EGLSurface
import javax.microedition.khronos.opengles.GL
import javax.microedition.khronos.opengles.GL10

/**
 * Координатор отложенной/однократной доставки сбоя EGL/OpenGL на главный поток:
 * если ошибка произошла во время инициализации до подключения слушателя, она буферизуется
 * и доставляется немедленно при вызове [attachListener]; повторные ошибки и сбои после [detach]
 * подавляются.
 */
internal class Anime4KErrorDispatch(
    private val postToMain: (() -> Unit) -> Unit,
) {
    private val lock = Any()
    private var failed = false
    private var delivered = false
    private var detached = false
    private var listener: (() -> Unit)? = null

    val hasFailed: Boolean
        get() = synchronized(lock) { failed }

    fun attachListener(onError: (() -> Unit)?) {
        val toDeliver: (() -> Unit)? = synchronized(lock) {
            if (detached) return
            listener = onError
            if (failed && !delivered && onError != null) {
                delivered = true
                onError
            } else {
                null
            }
        }
        if (toDeliver != null) {
            postToMain {
                if (!isDetached()) toDeliver()
            }
        }
    }

    fun reportFailure() {
        val toDeliver: (() -> Unit)? = synchronized(lock) {
            failed = true
            if (detached || delivered) {
                null
            } else {
                val cb = listener
                if (cb != null) {
                    delivered = true
                    cb
                } else {
                    null
                }
            }
        }
        if (toDeliver != null) {
            postToMain {
                if (!isDetached()) toDeliver()
            }
        }
    }

    fun detach() {
        synchronized(lock) {
            detached = true
            listener = null
        }
    }

    private fun isDetached(): Boolean = synchronized(lock) { detached }
}

/**
 * Кэш проверки доступности OpenGL ES 2.0 с поддержкой явной инвалидации
 * при отказе фактической EGL-инициализации (например, после выхода ТВ из сна).
 */
internal class Anime4KSupportProbeCache {
    @Volatile
    private var cached: Boolean? = null

    fun getOrProbe(probe: () -> Boolean): Boolean {
        cached?.let { return it }
        return synchronized(this) {
            cached?.let { return@synchronized it }
            val result = runCatching(probe).getOrDefault(false)
            cached = result
            result
        }
    }

    fun markUnsupported() {
        synchronized(this) {
            cached = false
        }
    }

    fun reset() {
        synchronized(this) {
            cached = null
        }
    }
}

/**
 * OpenGL ES 2.0 поверхность с однопроходным шейдером Anime4K для ExoPlayer:
 * усиливает чёткость контуров 2D-анимации и убирает мыло на 720p-потоках прямо на GPU устройства
 * без внешних библиотек и без нагрузки на сервер.
 *
 * Реализована как безопасный контейнер [FrameLayout] вокруг внутреннего [GLSurfaceView]:
 * - перед запуском GLThread повторно проверяет доступность EGL-конфига;
 * - при отказе выбора EGL-конфига, создания контекста или оконной поверхности никогда не
 *   бросает неперехваченное исключение на GLThread, а буферизует ошибку и уведомляет плеер
 *   для бесшовного отката на стандартный PlayerView.
 */
class Anime4KSurfaceView(
    context: Context,
    private val onSurfaceReady: (Surface) -> Unit,
    private val onSurfaceDestroyed: (Surface) -> Unit,
    onError: (() -> Unit)? = null,
) : FrameLayout(context) {

    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var detached = false
    private val errorDispatch = Anime4KErrorDispatch { block -> mainHandler.post(block) }
    private var glView: GLSurfaceView? = null
    private var renderer: Anime4KRenderer? = null

    val hasInitFailed: Boolean
        get() = errorDispatch.hasFailed

    init {
        if (onError != null) {
            errorDispatch.attachListener(onError)
        }
        val handleFailure: () -> Unit = {
            markUnsupported()
            errorDispatch.reportFailure()
        }
        if (!probeEglConfigAvailable(context)) {
            handleFailure()
        } else {
            runCatching {
                val inner = GLSurfaceView(context)
                inner.setEGLContextClientVersion(2)
                // 2D-шейдеру Anime4K не нужны depth/stencil-буферы. Стандартный SimpleEGLConfigChooser
                // просит 16-битный depth и падает с `No config chosen` на части ТВ-драйверов (YNDX-* и др.).
                // Собственные chooser + context/surface factories перехватывают любой сбой EGL без краша GLThread.
                inner.setEGLConfigChooser(Anime4KEglConfigChooser(handleFailure))
                inner.setEGLContextFactory(Anime4KEglContextFactory(handleFailure))
                inner.setEGLWindowSurfaceFactory(Anime4KEglWindowSurfaceFactory(handleFailure))
                val r = Anime4KRenderer(
                    mainHandler = mainHandler,
                    isDetached = { detached },
                    requestRenderCallback = {
                        if (!detached) runCatching { inner.requestRender() }
                    },
                    onSurfaceReady = onSurfaceReady,
                    onSurfaceDestroyed = onSurfaceDestroyed,
                    onError = handleFailure,
                )
                inner.setRenderer(r)
                inner.renderMode = GLSurfaceView.RENDERMODE_WHEN_DIRTY
                addView(
                    inner,
                    LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT),
                )
                glView = inner
                renderer = r
            }.onFailure {
                glView = null
                renderer = null
                handleFailure()
            }
        }
    }

    /** Подключает или обновляет обработчик ошибки; если инициализация уже упала, немедленно вызывает его. */
    fun setOnErrorListener(listener: (() -> Unit)?) {
        errorDispatch.attachListener(listener)
    }

    fun onPause() {
        if (!detached) {
            glView?.let { runCatching { it.onPause() } }
        }
    }

    fun onResume() {
        if (!detached) {
            glView?.let { runCatching { it.onResume() } }
        }
    }

    fun updateVideoGeometry(videoWidth: Int, videoHeight: Int, resizeModeIndex: Int) {
        val inner = glView ?: return
        val r = renderer ?: return
        if (detached || hasInitFailed) return
        runCatching {
            inner.queueEvent {
                r.setVideoGeometry(videoWidth, videoHeight, resizeModeIndex)
            }
            inner.requestRender()
        }
    }

    fun updateVideoGeometry(videoWidth: Int, videoHeight: Int, fillScreen: Boolean) {
        updateVideoGeometry(videoWidth, videoHeight, if (fillScreen) 1 else 0)
    }

    override fun onDetachedFromWindow() {
        detached = true
        errorDispatch.detach()
        val inner = glView
        val r = renderer
        if (r != null) {
            val surface = r.markDetachedAndGetSurface()
            if (surface != null) {
                onSurfaceDestroyed(surface)
            }
            if (inner != null) {
                val latch = CountDownLatch(1)
                val queued = runCatching {
                    inner.queueEvent {
                        try {
                            r.release()
                        } finally {
                            latch.countDown()
                        }
                    }
                    true
                }.getOrDefault(false)
                val releasedOnGl = queued && runCatching { latch.await(150, TimeUnit.MILLISECONDS) }.getOrDefault(false)
                if (!releasedOnGl) {
                    r.releaseSurfacesOnly()
                }
                runCatching { inner.onPause() }
            } else {
                r.releaseSurfacesOnly()
            }
        }
        super.onDetachedFromWindow()
    }

    companion object {
        private const val EGL_OPENGL_ES2_BIT = 4
        internal const val EGL_CONTEXT_CLIENT_VERSION = 0x3098
        private const val MAX_CONFIG_CANDIDATES = 64

        private val supportCache = Anime4KSupportProbeCache()

        /**
         * Предварительная проверка поддержки OpenGL ES 2.0 + оконного EGL-конфига
         * до монтирования GLSurfaceView в Compose (защита от крэша `No config chosen` на ТВ).
         */
        fun isSupported(context: Context): Boolean =
            supportCache.getOrProbe { probeEglConfigAvailable(context) }

        /** Сбрасывает кэш доступности в `false` после фактического отказа EGL на устройстве. */
        fun markUnsupported() {
            supportCache.markUnsupported()
        }

        private fun probeEglConfigAvailable(context: Context): Boolean = runCatching {
            val am = context.applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val glVersion = am?.deviceConfigurationInfo?.reqGlEsVersion ?: 0
            if (glVersion < 0x20000) return@runCatching false
            val egl = EGLContext.getEGL() as? EGL10 ?: return@runCatching false
            val display = egl.eglGetDisplay(EGL10.EGL_DEFAULT_DISPLAY)
            if (display == null || display == EGL10.EGL_NO_DISPLAY) return@runCatching false
            val version = IntArray(2)
            if (!egl.eglInitialize(display, version)) return@runCatching false
            chooseBestConfig(egl, display) != null
        }.getOrDefault(false)

        /** Безопасный выбор конфига: никогда не пробрасывает исключение, уведомляет [onFailure] при `null` или сбое. */
        internal fun <C : Any> selectEglConfigSafely(
            choose: () -> C?,
            onFailure: (Throwable?) -> Unit,
        ): C? {
            val picked = try {
                choose()
            } catch (t: Throwable) {
                onFailure(t)
                return null
            }
            if (picked == null) {
                onFailure(null)
            }
            return picked
        }

        internal fun chooseBestConfig(egl: EGL10, display: EGLDisplay): EGLConfig? {
            val numConfig = IntArray(1)
            val configs = arrayOfNulls<EGLConfig>(MAX_CONFIG_CANDIDATES)
            val attrVal = IntArray(1)
            return chooseBestEglConfig(
                chooseCandidates = { spec ->
                    numConfig[0] = 0
                    if (!egl.eglChooseConfig(display, spec, configs, MAX_CONFIG_CANDIDATES, numConfig)) {
                        emptyList()
                    } else {
                        val count = numConfig[0].coerceIn(0, MAX_CONFIG_CANDIDATES)
                        (0 until count).mapNotNull { configs[it] }
                    }
                },
                readAttrib = { cfg, attr ->
                    attrVal[0] = 0
                    if (egl.eglGetConfigAttrib(display, cfg, attr, attrVal)) attrVal[0] else 0
                },
            )
        }

        internal fun <T : Any> chooseBestEglConfig(
            chooseCandidates: (spec: IntArray) -> List<T>,
            readAttrib: (config: T, attr: Int) -> Int,
        ): T? {
            val attempts = listOf(
                intArrayOf(
                    EGL10.EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
                    EGL10.EGL_SURFACE_TYPE, EGL10.EGL_WINDOW_BIT,
                    EGL10.EGL_RED_SIZE, 8,
                    EGL10.EGL_GREEN_SIZE, 8,
                    EGL10.EGL_BLUE_SIZE, 8,
                    EGL10.EGL_ALPHA_SIZE, 8,
                    EGL10.EGL_DEPTH_SIZE, 0,
                    EGL10.EGL_STENCIL_SIZE, 0,
                    EGL10.EGL_NONE,
                ),
                intArrayOf(
                    EGL10.EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
                    EGL10.EGL_SURFACE_TYPE, EGL10.EGL_WINDOW_BIT,
                    EGL10.EGL_RED_SIZE, 8,
                    EGL10.EGL_GREEN_SIZE, 8,
                    EGL10.EGL_BLUE_SIZE, 8,
                    EGL10.EGL_DEPTH_SIZE, 0,
                    EGL10.EGL_STENCIL_SIZE, 0,
                    EGL10.EGL_NONE,
                ),
                intArrayOf(
                    EGL10.EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
                    EGL10.EGL_SURFACE_TYPE, EGL10.EGL_WINDOW_BIT,
                    EGL10.EGL_RED_SIZE, 5,
                    EGL10.EGL_GREEN_SIZE, 6,
                    EGL10.EGL_BLUE_SIZE, 5,
                    EGL10.EGL_DEPTH_SIZE, 0,
                    EGL10.EGL_STENCIL_SIZE, 0,
                    EGL10.EGL_NONE,
                ),
                intArrayOf(
                    EGL10.EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
                    EGL10.EGL_SURFACE_TYPE, EGL10.EGL_WINDOW_BIT,
                    EGL10.EGL_DEPTH_SIZE, 0,
                    EGL10.EGL_STENCIL_SIZE, 0,
                    EGL10.EGL_NONE,
                ),
            )

            var fallbackSlow: T? = null
            var fallbackSlowScore = Int.MIN_VALUE

            for (spec in attempts) {
                val candidates = chooseCandidates(spec)
                if (candidates.isEmpty()) continue

                var bestHardware: T? = null
                var bestHardwareScore = Int.MIN_VALUE
                for (cfg in candidates) {
                    val surfaceType = readAttrib(cfg, EGL10.EGL_SURFACE_TYPE)
                    val renderable = readAttrib(cfg, EGL10.EGL_RENDERABLE_TYPE)
                    if ((surfaceType and EGL10.EGL_WINDOW_BIT) == 0) continue
                    if ((renderable and EGL_OPENGL_ES2_BIT) == 0) continue

                    val caveat = readAttrib(cfg, EGL10.EGL_CONFIG_CAVEAT)
                    val depth = readAttrib(cfg, EGL10.EGL_DEPTH_SIZE)
                    val stencil = readAttrib(cfg, EGL10.EGL_STENCIL_SIZE)
                    val r = readAttrib(cfg, EGL10.EGL_RED_SIZE)
                    val g = readAttrib(cfg, EGL10.EGL_GREEN_SIZE)
                    val b = readAttrib(cfg, EGL10.EGL_BLUE_SIZE)
                    val a = readAttrib(cfg, EGL10.EGL_ALPHA_SIZE)

                    var score = 0
                    val isSlow = caveat == EGL10.EGL_SLOW_CONFIG
                    if (!isSlow) score += 1000
                    if (caveat != EGL10.EGL_NON_CONFORMANT_CONFIG) score += 500
                    if (depth == 0 && stencil == 0) score += 200
                    score += (r + g + b).coerceAtMost(24) * 4
                    if (a == 8) score += 16

                    if (isSlow) {
                        if (score > fallbackSlowScore) {
                            fallbackSlowScore = score
                            fallbackSlow = cfg
                        }
                    } else if (score > bestHardwareScore) {
                        bestHardwareScore = score
                        bestHardware = cfg
                    }
                }
                if (bestHardware != null) return bestHardware
            }
            return fallbackSlow
        }
    }
}

/**
 * Сентинельные EGL-объекты: позволяют мягко прервать запуск `GLSurfaceView.EglHelper`
 * (возвращая `null` в `createWindowSurface`), не допуская неперехваченного исключения на GLThread,
 * и никогда не передаются в нативные вызовы `eglCreateContext` / `eglDestroyContext`.
 */
private object FailedEglConfig : EGLConfig()

private object FailedEglContext : EGLContext() {
    override fun getGL(): GL {
        throw UnsupportedOperationException("FailedEglContext has no GL instance")
    }
}

/**
 * Отказоустойчивый подбор EGL-конфига для OpenGL ES 2.0 без depth/stencil-буферов:
 * строго требует `EGL_WINDOW_BIT` и `EGL_OPENGL_ES2_BIT`, предпочитает аппаратные конфиги
 * и при полном отсутствии конфига уведомляет [onEglFailure] без броска исключения на GLThread.
 */
private class Anime4KEglConfigChooser(
    private val onEglFailure: () -> Unit,
) : GLSurfaceView.EGLConfigChooser {
    override fun chooseConfig(egl: EGL10, display: EGLDisplay): EGLConfig =
        Anime4KSurfaceView.selectEglConfigSafely(
            choose = { Anime4KSurfaceView.chooseBestConfig(egl, display) },
            onFailure = { onEglFailure() },
        ) ?: FailedEglConfig
}

private class Anime4KEglContextFactory(
    private val onEglFailure: () -> Unit,
) : GLSurfaceView.EGLContextFactory {
    override fun createContext(egl: EGL10, display: EGLDisplay, eglConfig: EGLConfig?): EGLContext {
        if (eglConfig == null || eglConfig === FailedEglConfig) {
            onEglFailure()
            return FailedEglContext
        }
        val attrs = intArrayOf(Anime4KSurfaceView.EGL_CONTEXT_CLIENT_VERSION, 2, EGL10.EGL_NONE)
        val created = runCatching {
            egl.eglCreateContext(display, eglConfig, EGL10.EGL_NO_CONTEXT, attrs)
        }.getOrNull()
        if (created == null || created === EGL10.EGL_NO_CONTEXT) {
            onEglFailure()
            return FailedEglContext
        }
        return created
    }

    override fun destroyContext(egl: EGL10, display: EGLDisplay, context: EGLContext?) {
        if (context == null || context === FailedEglContext || context === EGL10.EGL_NO_CONTEXT) return
        runCatching { egl.eglDestroyContext(display, context) }
    }
}

private class Anime4KEglWindowSurfaceFactory(
    private val onEglFailure: () -> Unit,
) : GLSurfaceView.EGLWindowSurfaceFactory {
    override fun createWindowSurface(
        egl: EGL10,
        display: EGLDisplay,
        config: EGLConfig?,
        nativeWindow: Any?,
    ): EGLSurface? {
        if (config == null || config === FailedEglConfig || nativeWindow == null) {
            onEglFailure()
            return null
        }
        val surface = runCatching {
            egl.eglCreateWindowSurface(display, config, nativeWindow, null)
        }.getOrNull()
        if (surface == null || surface === EGL10.EGL_NO_SURFACE) {
            onEglFailure()
            return null
        }
        return surface
    }

    override fun destroySurface(egl: EGL10, display: EGLDisplay, surface: EGLSurface?) {
        if (surface == null || surface === EGL10.EGL_NO_SURFACE) return
        runCatching { egl.eglDestroySurface(display, surface) }
    }
}

private class Anime4KRenderer(
    private val mainHandler: Handler,
    private val isDetached: () -> Boolean,
    private val requestRenderCallback: () -> Unit,
    private val onSurfaceReady: (Surface) -> Unit,
    private val onSurfaceDestroyed: (Surface) -> Unit,
    private val onError: () -> Unit,
) : GLSurfaceView.Renderer {

    private var program = 0
    private var textureId = 0
    private var posHandle = 0
    private var uvHandle = 0
    private var texMatrixHandle = 0
    private var texelHandle = 0

    private val surfaceLock = Any()
    @Volatile private var rendererDetached = false
    private var surfaceTexture: SurfaceTexture? = null
    private var videoSurface: Surface? = null
    @Volatile private var frameAvailable = false

    private fun checkDetached(): Boolean = rendererDetached || isDetached()

    fun markDetachedAndGetSurface(): Surface? = synchronized(surfaceLock) {
        rendererDetached = true
        videoSurface
    }

    private fun isCurrentSurface(surface: Surface): Boolean = synchronized(surfaceLock) {
        !rendererDetached && videoSurface === surface
    }

    private fun detachSurfacesLocked(): Pair<Surface?, SurfaceTexture?> = synchronized(surfaceLock) {
        val pair = videoSurface to surfaceTexture
        videoSurface = null
        surfaceTexture = null
        pair
    }

    private var viewWidth = 1
    private var viewHeight = 1
    private var videoWidth = 1280
    private var videoHeight = 720
    // 0 = FIT, 1 = ZOOM, 2 = FILL
    private var resizeModeIndex = 0

    private val stMatrix = FloatArray(16)
    private val quadBuffer: FloatBuffer = ByteBuffer
        .allocateDirect(4 * 4 * 4)
        .order(ByteOrder.nativeOrder())
        .asFloatBuffer()
        .apply {
            put(
                floatArrayOf(
                    -1f, -1f, 0f, 0f,
                     1f, -1f, 1f, 0f,
                    -1f,  1f, 0f, 1f,
                     1f,  1f, 1f, 1f,
                )
            )
            position(0)
        }

    fun setVideoGeometry(w: Int, h: Int, modeIndex: Int) {
        if (w > 0 && h > 0) {
            videoWidth = w
            videoHeight = h
        }
        resizeModeIndex = modeIndex.coerceIn(0, 2)
    }

    override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
        // Освобождаем прошлую поверхность при пересоздании EGL-контекста (поворот/фон):
        // сначала отцепляем ExoPlayer на главном потоке и только после этого освобождаем старый
        // Surface/SurfaceTexture, чтобы MediaCodec не писал в брошенный BufferQueue.
        val (oldSurface, oldSt) = detachSurfacesLocked()
        releaseGlObjects()
        if (oldSurface != null || oldSt != null) {
            val detachLatch = CountDownLatch(1)
            val posted = mainHandler.post {
                try {
                    if (oldSurface != null) {
                        onSurfaceDestroyed(oldSurface)
                    }
                } finally {
                    runCatching { oldSurface?.release() }
                    runCatching { oldSt?.release() }
                    detachLatch.countDown()
                }
            }
            if (posted) {
                runCatching { detachLatch.await(100, TimeUnit.MILLISECONDS) }
            } else {
                runCatching { oldSurface?.release() }
                runCatching { oldSt?.release() }
            }
        }

        if (checkDetached()) return

        val vs = compileShader(GLES20.GL_VERTEX_SHADER, VERT_SHADER)
        val fs = compileShader(GLES20.GL_FRAGMENT_SHADER, FRAG_SHADER)
        if (vs == 0 || fs == 0) {
            if (vs != 0) GLES20.glDeleteShader(vs)
            if (fs != 0) GLES20.glDeleteShader(fs)
            if (!checkDetached()) onError()
            return
        }

        val p = GLES20.glCreateProgram()
        if (p == 0) {
            GLES20.glDeleteShader(vs)
            GLES20.glDeleteShader(fs)
            if (!checkDetached()) onError()
            return
        }
        GLES20.glAttachShader(p, vs)
        GLES20.glAttachShader(p, fs)
        GLES20.glLinkProgram(p)
        val linkStatus = IntArray(1)
        GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, linkStatus, 0)
        GLES20.glDetachShader(p, vs)
        GLES20.glDetachShader(p, fs)
        GLES20.glDeleteShader(vs)
        GLES20.glDeleteShader(fs)
        if (linkStatus[0] == 0) {
            GLES20.glDeleteProgram(p)
            program = 0
            if (!checkDetached()) onError()
            return
        }

        program = p
        posHandle = GLES20.glGetAttribLocation(program, "aPos")
        uvHandle = GLES20.glGetAttribLocation(program, "aUv")
        texMatrixHandle = GLES20.glGetUniformLocation(program, "uTexMatrix")
        texelHandle = GLES20.glGetUniformLocation(program, "uTexel")

        val textures = IntArray(1)
        GLES20.glGenTextures(1, textures, 0)
        textureId = textures[0]
        if (textureId == 0) {
            releaseGlObjects()
            if (!checkDetached()) onError()
            return
        }
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

        val st = SurfaceTexture(textureId)
        st.setOnFrameAvailableListener {
            if (!checkDetached()) {
                frameAvailable = true
                requestRenderCallback()
            }
        }
        val surface = Surface(st)
        val published = synchronized(surfaceLock) {
            if (checkDetached()) {
                runCatching { surface.release() }
                runCatching { st.release() }
                false
            } else {
                surfaceTexture = st
                videoSurface = surface
                true
            }
        }
        if (!published) {
            releaseGlObjects()
            return
        }
        mainHandler.post {
            if (!checkDetached() && isCurrentSurface(surface) && surface.isValid) {
                onSurfaceReady(surface)
            }
        }
    }

    override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
        viewWidth = width.coerceAtLeast(1)
        viewHeight = height.coerceAtLeast(1)
    }

    override fun onDrawFrame(gl: GL10?) {
        if (checkDetached() || program == 0 || textureId == 0) return
        val hasFrame = synchronized(surfaceLock) {
            val st = surfaceTexture ?: return@synchronized false
            if (frameAvailable) {
                frameAvailable = false
                runCatching { st.updateTexImage() }
            }
            st.getTransformMatrix(stMatrix)
            true
        }
        if (!hasFrame) return

        GLES20.glViewport(0, 0, viewWidth, viewHeight)
        GLES20.glClearColor(0f, 0f, 0f, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)

        val videoAspect = videoWidth.toFloat() / videoHeight.coerceAtLeast(1).toFloat()
        val viewAspect = viewWidth.toFloat() / viewHeight.coerceAtLeast(1).toFloat()
        var vpW = viewWidth
        var vpH = viewHeight
        when (resizeModeIndex) {
            1 -> { // ZOOM
                if (videoAspect > viewAspect) vpW = (viewHeight * videoAspect).toInt()
                else vpH = (viewWidth / videoAspect).toInt()
            }
            2 -> { // FILL
                vpW = viewWidth
                vpH = viewHeight
            }
            else -> { // FIT
                if (videoAspect > viewAspect) vpH = (viewWidth / videoAspect).toInt()
                else vpW = (viewHeight * videoAspect).toInt()
            }
        }
        val vpX = (viewWidth - vpW) / 2
        val vpY = (viewHeight - vpH) / 2
        GLES20.glViewport(vpX, vpY, vpW.coerceAtLeast(1), vpH.coerceAtLeast(1))

        GLES20.glUseProgram(program)
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)

        GLES20.glUniformMatrix4fv(texMatrixHandle, 1, false, stMatrix, 0)
        GLES20.glUniform2f(texelHandle, 1f / videoWidth.coerceAtLeast(1), 1f / videoHeight.coerceAtLeast(1))

        quadBuffer.position(0)
        GLES20.glEnableVertexAttribArray(posHandle)
        GLES20.glVertexAttribPointer(posHandle, 2, GLES20.GL_FLOAT, false, 16, quadBuffer)

        quadBuffer.position(2)
        GLES20.glEnableVertexAttribArray(uvHandle)
        GLES20.glVertexAttribPointer(uvHandle, 2, GLES20.GL_FLOAT, false, 16, quadBuffer)

        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    }

    fun release() {
        releaseSurfacesOnly()
        releaseGlObjects()
    }

    private fun releaseGlObjects() {
        if (program != 0) {
            runCatching { GLES20.glDeleteProgram(program) }
            program = 0
        }
        if (textureId != 0) {
            runCatching { GLES20.glDeleteTextures(1, intArrayOf(textureId), 0) }
            textureId = 0
        }
    }

    fun releaseSurfacesOnly() {
        synchronized(surfaceLock) {
            val s = videoSurface
            val st = surfaceTexture
            videoSurface = null
            surfaceTexture = null
            runCatching { s?.release() }
            runCatching { st?.release() }
        }
    }

    private fun compileShader(type: Int, src: String): Int {
        val shader = GLES20.glCreateShader(type)
        if (shader == 0) return 0
        GLES20.glShaderSource(shader, src)
        GLES20.glCompileShader(shader)
        val status = IntArray(1)
        GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0)
        if (status[0] == 0) {
            GLES20.glDeleteShader(shader)
            return 0
        }
        return shader
    }

    private companion object {
        const val VERT_SHADER = """
            attribute vec2 aPos;
            attribute vec2 aUv;
            uniform mat4 uTexMatrix;
            varying vec2 vUv;
            void main() {
                vUv = (uTexMatrix * vec4(aUv, 0.0, 1.0)).xy;
                gl_Position = vec4(aPos, 0.0, 1.0);
            }
        """

        const val FRAG_SHADER = """
            #extension GL_OES_EGL_image_external : require
            precision mediump float;
            uniform samplerExternalOES uTex;
            uniform vec2 uTexel;
            varying vec2 vUv;

            float luma(vec3 c) {
                return dot(c, vec3(0.299, 0.587, 0.114));
            }

            void main() {
                vec3 c  = texture2D(uTex, vUv).rgb;
                vec3 tl = texture2D(uTex, vUv + vec2(-uTexel.x, -uTexel.y)).rgb;
                vec3 tc = texture2D(uTex, vUv + vec2(0.0,       -uTexel.y)).rgb;
                vec3 tr = texture2D(uTex, vUv + vec2( uTexel.x, -uTexel.y)).rgb;
                vec3 ml = texture2D(uTex, vUv + vec2(-uTexel.x,  0.0)).rgb;
                vec3 mr = texture2D(uTex, vUv + vec2( uTexel.x,  0.0)).rgb;
                vec3 bl = texture2D(uTex, vUv + vec2(-uTexel.x,  uTexel.y)).rgb;
                vec3 bc = texture2D(uTex, vUv + vec2(0.0,        uTexel.y)).rgb;
                vec3 br = texture2D(uTex, vUv + vec2( uTexel.x,  uTexel.y)).rgb;

                float lC  = luma(c);
                float lTL = luma(tl); float lTC = luma(tc); float lTR = luma(tr);
                float lML = luma(ml);                       float lMR = luma(mr);
                float lBL = luma(bl); float lBC = luma(bc); float lBR = luma(br);

                float gx = -lTL - 2.0 * lML - lBL + lTR + 2.0 * lMR + lBR;
                float gy = -lTL - 2.0 * lTC - lTR + lBL + 2.0 * lBC + lBR;
                float edge = clamp(sqrt(gx * gx + gy * gy) * 1.45, 0.0, 1.0);

                vec3 blur = (tl + tr + bl + br) * 0.0625 + (tc + bc + ml + mr) * 0.125 + c * 0.25;
                vec3 detail = c - blur;

                float minNbr = min(min(min(lTC, lBC), min(lML, lMR)), lC);
                float darkLine = clamp((lC - minNbr) * 1.6, 0.0, 0.14) * edge;

                vec3 sharpened = c + detail * (0.45 + 0.75 * edge) - vec3(darkLine);
                vec3 minC = min(min(min(tc, bc), min(ml, mr)), c);
                vec3 maxC = max(max(max(tc, bc), max(ml, mr)), c);
                vec3 outC = clamp(sharpened, minC - vec3(0.04), maxC + vec3(0.04));

                gl_FragColor = vec4(clamp(outC, 0.0, 1.0), 1.0);
            }
        """
    }
}

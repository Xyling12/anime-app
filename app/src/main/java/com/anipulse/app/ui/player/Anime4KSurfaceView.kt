package com.anipulse.app.ui.player

import android.content.Context
import android.graphics.SurfaceTexture
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import javax.microedition.khronos.egl.EGL10
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.egl.EGLDisplay
import javax.microedition.khronos.opengles.GL10

/**
 * OpenGL ES 2.0 поверхность с однопроходным шейдером Anime4K для ExoPlayer:
 * усиливает чёткость контуров 2D-анимации и убирает мыло на 720p-потоках прямо на GPU устройства
 * без внешних библиотек и без нагрузки на сервер.
 */
class Anime4KSurfaceView(
    context: Context,
    private val onSurfaceReady: (Surface) -> Unit,
    private val onSurfaceDestroyed: (Surface) -> Unit,
) : GLSurfaceView(context) {

    private val renderer: Anime4KRenderer

    init {
        setEGLContextClientVersion(2)
        // 2D-шейдеру Anime4K не нужны depth/stencil-буферы. Стандартный SimpleEGLConfigChooser
        // просит 16-битный depth и падает с `No config chosen` на части ТВ-драйверов (YNDX-* и др.).
        setEGLConfigChooser(Anime4KEglConfigChooser())
        renderer = Anime4KRenderer(
            requestRenderCallback = { requestRender() },
            onSurfaceReady = onSurfaceReady,
        )
        setRenderer(renderer)
        renderMode = RENDERMODE_WHEN_DIRTY
    }

    fun updateVideoGeometry(videoWidth: Int, videoHeight: Int, fillScreen: Boolean) {
        queueEvent {
            renderer.setVideoGeometry(videoWidth, videoHeight, fillScreen)
        }
        requestRender()
    }

    override fun onDetachedFromWindow() {
        val surface = renderer.currentSurface()
        if (surface != null) {
            onSurfaceDestroyed(surface)
        }
        onPause()
        queueEvent { renderer.release() }
        super.onDetachedFromWindow()
    }
}

/**
 * Отказоустойчивый подбор EGL-конфига для OpenGL ES 2.0 без depth/stencil-буферов:
 * последовательно пробует RGBA8888 → RGB888 → RGB565 → любой ES2-конфиг, чтобы избежать
 * краша `IllegalArgumentException: No config chosen` на Android TV и бюджетных GPU.
 */
private class Anime4KEglConfigChooser : GLSurfaceView.EGLConfigChooser {
    override fun chooseConfig(egl: EGL10, display: EGLDisplay): EGLConfig {
        val es2Bit = 4 // EGL_OPENGL_ES2_BIT
        val attempts = listOf(
            intArrayOf(
                EGL10.EGL_RENDERABLE_TYPE, es2Bit,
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
                EGL10.EGL_RENDERABLE_TYPE, es2Bit,
                EGL10.EGL_SURFACE_TYPE, EGL10.EGL_WINDOW_BIT,
                EGL10.EGL_RED_SIZE, 8,
                EGL10.EGL_GREEN_SIZE, 8,
                EGL10.EGL_BLUE_SIZE, 8,
                EGL10.EGL_DEPTH_SIZE, 0,
                EGL10.EGL_STENCIL_SIZE, 0,
                EGL10.EGL_NONE,
            ),
            intArrayOf(
                EGL10.EGL_RENDERABLE_TYPE, es2Bit,
                EGL10.EGL_SURFACE_TYPE, EGL10.EGL_WINDOW_BIT,
                EGL10.EGL_RED_SIZE, 5,
                EGL10.EGL_GREEN_SIZE, 6,
                EGL10.EGL_BLUE_SIZE, 5,
                EGL10.EGL_DEPTH_SIZE, 0,
                EGL10.EGL_STENCIL_SIZE, 0,
                EGL10.EGL_NONE,
            ),
            intArrayOf(
                EGL10.EGL_RENDERABLE_TYPE, es2Bit,
                EGL10.EGL_NONE,
            ),
            intArrayOf(EGL10.EGL_NONE),
        )
        val numConfig = IntArray(1)
        val configs = arrayOfNulls<EGLConfig>(1)
        for (spec in attempts) {
            if (egl.eglChooseConfig(display, spec, configs, 1, numConfig) && numConfig[0] > 0) {
                configs[0]?.let { return it }
            }
        }
        throw IllegalArgumentException("No supported OpenGL ES 2.0 EGLConfig found")
    }
}

private class Anime4KRenderer(
    private val requestRenderCallback: () -> Unit,
    private val onSurfaceReady: (Surface) -> Unit,
) : GLSurfaceView.Renderer {

    private var program = 0
    private var textureId = 0
    private var posHandle = 0
    private var uvHandle = 0
    private var texMatrixHandle = 0
    private var texelHandle = 0

    @Volatile private var surfaceTexture: SurfaceTexture? = null
    @Volatile private var videoSurface: Surface? = null
    @Volatile private var frameAvailable = false

    fun currentSurface(): Surface? = videoSurface

    private var viewWidth = 1
    private var viewHeight = 1
    private var videoWidth = 1280
    private var videoHeight = 720
    private var fillScreen = false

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

    fun setVideoGeometry(w: Int, h: Int, fill: Boolean) {
        if (w > 0 && h > 0) {
            videoWidth = w
            videoHeight = h
        }
        fillScreen = fill
    }

    override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
        // Освобождаем прошлую поверхность при пересоздании EGL-контекста (поворот/фон).
        release()
        val vs = compileShader(GLES20.GL_VERTEX_SHADER, VERT_SHADER)
        val fs = compileShader(GLES20.GL_FRAGMENT_SHADER, FRAG_SHADER)
        program = GLES20.glCreateProgram().also { p ->
            GLES20.glAttachShader(p, vs)
            GLES20.glAttachShader(p, fs)
            GLES20.glLinkProgram(p)
        }
        posHandle = GLES20.glGetAttribLocation(program, "aPos")
        uvHandle = GLES20.glGetAttribLocation(program, "aUv")
        texMatrixHandle = GLES20.glGetUniformLocation(program, "uTexMatrix")
        texelHandle = GLES20.glGetUniformLocation(program, "uTexel")

        val textures = IntArray(1)
        GLES20.glGenTextures(1, textures, 0)
        textureId = textures[0]
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

        val st = SurfaceTexture(textureId)
        st.setOnFrameAvailableListener {
            frameAvailable = true
            requestRenderCallback()
        }
        surfaceTexture = st
        val surface = Surface(st)
        videoSurface = surface
        onSurfaceReady(surface)
    }

    override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
        viewWidth = width.coerceAtLeast(1)
        viewHeight = height.coerceAtLeast(1)
    }

    override fun onDrawFrame(gl: GL10?) {
        val st = surfaceTexture ?: return
        if (frameAvailable) {
            frameAvailable = false
            runCatching { st.updateTexImage() }
        }
        st.getTransformMatrix(stMatrix)

        GLES20.glViewport(0, 0, viewWidth, viewHeight)
        GLES20.glClearColor(0f, 0f, 0f, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)

        val videoAspect = videoWidth.toFloat() / videoHeight.coerceAtLeast(1).toFloat()
        val viewAspect = viewWidth.toFloat() / viewHeight.coerceAtLeast(1).toFloat()
        var vpW = viewWidth
        var vpH = viewHeight
        if (fillScreen) {
            if (videoAspect > viewAspect) vpW = (viewHeight * videoAspect).toInt()
            else vpH = (viewWidth / videoAspect).toInt()
        } else {
            if (videoAspect > viewAspect) vpH = (viewWidth / videoAspect).toInt()
            else vpW = (viewHeight * videoAspect).toInt()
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
        runCatching { videoSurface?.release() }
        runCatching { surfaceTexture?.release() }
        videoSurface = null
        surfaceTexture = null
    }

    private fun compileShader(type: Int, src: String): Int {
        val shader = GLES20.glCreateShader(type)
        GLES20.glShaderSource(shader, src)
        GLES20.glCompileShader(shader)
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

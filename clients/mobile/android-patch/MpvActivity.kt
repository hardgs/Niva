package app.niva.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.os.Bundle
import android.util.Base64
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.WindowManager
import dev.jdtech.mpv.MPVLib
import java.io.File
import java.security.KeyStore
import java.security.cert.X509Certificate

/** libmpv (in-process) fallback for files the device's codecs cannot decode. */
class MpvActivity : Activity(), SurfaceHolder.Callback {
    private var mpv: MPVLib? = null
    private var loaded = false
    private lateinit var view: SurfaceView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val player = MPVLib.create(this)!!
        mpv = player
        mapOf("vo" to "gpu", "gpu-context" to "android", "opengl-es" to "yes",
            "hwdec" to "mediacodec-copy", "ao" to "audiotrack",
            "tls-verify" to "yes", "tls-ca-file" to caFile()).forEach { player.setOptionString(it.key, it.value) }
        intent.getStringExtra(PlayerActivity.EXTRA_SUBTITLE)?.takeIf { it.isNotEmpty() }
            ?.let { player.setOptionString("sub-files-append", it) }
        player.init()
        view = SurfaceView(this)
        view.holder.addCallback(this)
        setContentView(view)
    }

    /** FFmpeg cannot read Android's trust store, so export it as PEM. */
    private fun caFile(): String {
        val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
        val file = File(cacheDir, "ca.pem")
        file.writeText(store.aliases().toList().joinToString("") {
            val cert = store.getCertificate(it) as X509Certificate
            "-----BEGIN CERTIFICATE-----\n" + Base64.encodeToString(cert.encoded, Base64.DEFAULT) + "-----END CERTIFICATE-----\n"
        })
        return file.path
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        val player = mpv ?: return
        player.attachSurface(holder.surface)
        player.setOptionString("force-window", "yes")
        if (!loaded) {
            val url = intent.getStringExtra(PlayerActivity.EXTRA_URL) ?: return finish()
            player.command(arrayOf("loadfile", url))
            loaded = true
        } else player.setPropertyString("vo", "gpu")
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        mpv?.setPropertyString("android-surface-size", "${width}x$height")
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        mpv?.setPropertyString("vo", "null")
        mpv?.detachSurface()
    }

    // Tap left or right third to seek 10 s, middle to pause.
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.action != MotionEvent.ACTION_UP) return true
        val third = view.width / 3
        if (event.x < third) mpv?.command(arrayOf("seek", "-10"))
        else if (event.x > third * 2) mpv?.command(arrayOf("seek", "10"))
        else mpv?.command(arrayOf("cycle", "pause"))
        mpv?.command(arrayOf("show-progress"))
        return true
    }

    override fun onPause() {
        super.onPause()
        mpv?.setPropertyString("pause", "yes")
    }

    override fun onDestroy() {
        super.onDestroy()
        view.holder.removeCallback(this)
        mpv?.destroy()
        mpv = null
    }
}

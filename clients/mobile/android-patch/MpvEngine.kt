package app.niva.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.util.Base64
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import dev.jdtech.mpv.MPVLib
import java.io.File
import java.security.KeyStore
import java.security.cert.X509Certificate

/** libmpv draws on a surface behind the transparent WebView; the web UI controls it. */
class MpvEngine(private val activity: Activity, private val web: WebView) {
    @Volatile private var mpv: MPVLib? = null
    private var view: SurfaceView? = null

    @JavascriptInterface
    fun open(url: String, sub: String, start: Double) = activity.runOnUiThread {
        close()
        val player = MPVLib.create(activity)!!
        mapOf("vo" to "gpu", "gpu-context" to "android", "opengl-es" to "yes", "hwdec" to "mediacodec-copy",
            "ao" to "audiotrack", "keep-open" to "yes", "start" to start.toString(),
            "tls-verify" to "yes", "tls-ca-file" to caFile()).forEach { player.setOptionString(it.key, it.value) }
        if (sub.isNotEmpty()) player.setOptionString("sub-files-append", sub)
        player.init()
        val surface = SurfaceView(activity)
        var loaded = false
        surface.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) {
                player.attachSurface(holder.surface)
                player.setOptionString("force-window", "yes")
                if (loaded) player.setPropertyString("vo", "gpu") else player.command(arrayOf("loadfile", url))
                loaded = true
            }
            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                player.setPropertyString("android-surface-size", "${width}x$height")
            }
            override fun surfaceDestroyed(holder: SurfaceHolder) {
                if (mpv !== player) return
                player.setPropertyString("vo", "null")
                player.detachSurface()
            }
        })
        mpv = player
        view = surface
        (web.parent as ViewGroup).addView(surface, 0, ViewGroup.LayoutParams(-1, -1))
        web.setBackgroundColor(Color.TRANSPARENT)
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        web.keepScreenOn = true
    }

    /** args is a JSON array, for example ["seek","10"]. */
    @JavascriptInterface
    fun cmd(args: String) {
        val a = org.json.JSONArray(args)
        mpv?.command(Array(a.length()) { a.getString(it) })
    }

    @JavascriptInterface
    fun state(): String {
        val p = mpv ?: return "[0,0,false]"
        val pos = p.getPropertyString("time-pos")?.toDoubleOrNull() ?: 0.0
        val dur = p.getPropertyString("duration")?.toDoubleOrNull() ?: 0.0
        return "[$pos,$dur,${p.getPropertyString("pause") == "yes"}]"
    }

    @JavascriptInterface
    fun stop() = activity.runOnUiThread { close() }

    private fun close() {
        val player = mpv ?: return
        mpv = null
        view?.let { (it.parent as? ViewGroup)?.removeView(it) }
        view = null
        player.detachSurface()
        player.destroy()
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        web.keepScreenOn = false
    }

    /** FFmpeg cannot read Android's trust store, so export it as PEM. */
    private fun caFile(): String {
        val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
        val file = File(activity.cacheDir, "ca.pem")
        file.writeText(store.aliases().toList().joinToString("") {
            val cert = store.getCertificate(it) as X509Certificate
            "-----BEGIN CERTIFICATE-----\n" + Base64.encodeToString(cert.encoded, Base64.DEFAULT) + "-----END CERTIFICATE-----\n"
        })
        return file.path
    }
}

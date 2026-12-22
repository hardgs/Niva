package app.niva.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Build
import android.util.Base64
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import dev.jdtech.mpv.MPVLib
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.concurrent.atomic.AtomicReference

/**
 * libmpv draws on a surface behind the transparent WebView; the web UI
 * controls it. v47:
 *  - LIFECYCLE: [close] now also runs from the Activity's onDestroy path —
 *    previously pressing Home/backgrounding leaked the player (audio kept
 *    playing) and activity recreation leaked the JS-interface-held Activity.
 *  - RACE FIXES: every surface callback guards `mpv === player` (a stale
 *    surface from a previous playback could attach into a destroyed player
 *    and crash the JNI bridge), and [cmd] survives malformed input.
 *  - FULLSCREEN: real immersive mode (system bars hidden) while playing,
 *    restored on stop — before, "fullscreen" was only a landscape rotation.
 *  - DOWNLOADS (native offline): [download] streams the signed /stream URL
 *    to the app-private external dir with Range resume + progress callbacks
 *    into the web UI; [openFile] plays a downloaded file through mpv. The
 *    app-specific dir needs NO storage permission and is wiped on uninstall.
 */
class MpvEngine(private val activity: Activity, private val web: WebView) {
    @Volatile private var mpv: MPVLib? = null
    private var view: SurfaceView? = null
    private val currentDownload = AtomicReference<DownloadTask?>(null)

    @JavascriptInterface
    fun open(url: String, sub: String, start: Double) = activity.runOnUiThread {
        close()
        val player = MPVLib.create(activity) ?: return@runOnUiThread
        mapOf("vo" to "gpu", "gpu-context" to "android", "opengl-es" to "yes", "hwdec" to "mediacodec-copy",
            "ao" to "audiotrack", "keep-open" to "yes", "start" to start.toString(),
            "tls-verify" to "yes", "tls-ca-file" to caFile()).forEach { player.setOptionString(it.key, it.value) }
        if (sub.isNotEmpty()) player.setOptionString("sub-files-append", sub)
        player.init()
        val surface = SurfaceView(activity)
        val thisPlayer = player
        var loaded = false
        surface.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) {
                if (mpv !== thisPlayer) return  // stale surface from a closed playback
                thisPlayer.attachSurface(holder.surface)
                thisPlayer.setOptionString("force-window", "yes")
                if (loaded) thisPlayer.setPropertyString("vo", "gpu") else thisPlayer.command(arrayOf("loadfile", url))
                loaded = true
            }
            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                if (mpv !== thisPlayer) return
                thisPlayer.setPropertyString("android-surface-size", "${width}x$height")
            }
            override fun surfaceDestroyed(holder: SurfaceHolder) {
                if (mpv !== thisPlayer) return
                thisPlayer.setPropertyString("vo", "null")
                thisPlayer.detachSurface()
            }
        })
        mpv = player
        view = surface
        (web.parent as? ViewGroup)?.addView(surface, 0, ViewGroup.LayoutParams(-1, -1))
        web.setBackgroundColor(Color.TRANSPARENT)
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        web.keepScreenOn = true
        enterImmersive()
    }

    /** args is a JSON array, for example ["seek","10"]. Malformed input is
     *  swallowed (the bridge thread must never crash the app). */
    @JavascriptInterface
    fun cmd(args: String) {
        try {
            val a = org.json.JSONArray(args)
            val parts = Array(a.length()) { a.getString(it) }
            mpv?.command(parts)
        } catch (_: Exception) {
            // Ignore — the JS side shows its own errors.
        }
    }

    @JavascriptInterface
    fun state(): String {
        val p = mpv ?: return "[0,0,false]"
        return try {
            val pos = p.getPropertyString("time-pos")?.toDoubleOrNull() ?: 0.0
            val dur = p.getPropertyString("duration")?.toDoubleOrNull() ?: 0.0
            "[$pos,$dur,${p.getPropertyString("pause") == "yes"}]"
        } catch (_: Exception) {
            "[0,0,false]"
        }
    }

    @JavascriptInterface
    fun stop() = activity.runOnUiThread { close() }

    // ------------------------------------------------------------------ offline downloads (v47)

    /**
     * Streams `url` (a signed /stream link, already carrying ?t=…&dl=1) into
     * the app-private offline dir. Resumes a partial file via Range; emits
     * progress as `window.__nivaDlProgress(id, fraction, totalBytes)` on the
     * UI thread. One download at a time — a second call cancels the first.
     */
    @JavascriptInterface
    fun download(url: String, name: String, id: String) {
        val safeName = name.replace(Regex("[/\\\\:*?\"<>|]"), "_").ifBlank { "media.bin" }
        val task = DownloadTask(url, safeName, id)
        if (!currentDownload.compareAndSet(null, task)) {
            currentDownload.get()?.cancel()
            currentDownload.set(task)
        }
        Thread {
            val dir = activity.getExternalFilesDir(null) ?: activity.filesDir
            val out = File(dir, safeName)
            try {
                var done = out.length()
                val conn = openConnection(url)
                if (done > 0) {
                    conn.setRequestProperty("Range", "bytes=$done-")
                }
                val code = conn.responseCode
                if (done > 0 && code != 206) {
                    // Server cannot resume — restart from scratch.
                    conn.disconnect()
                    done = 0
                    out.delete()
                    val fresh = openConnection(url)
                    copyBody(fresh, out, 0, task)
                } else {
                    copyBody(conn, out, done, task)
                }
                task.error?.let { err ->
                    currentDownload.set(null)
                    notify(id, -1.0, 0, err)
                } ?: run {
                    currentDownload.set(null)
                    notify(id, 1.0, out.length(), null)
                }
            } catch (e: Exception) {
                currentDownload.compareAndSet(task, null)
                val message = if (task.cancelled) "cancelled" else (e.message ?: "download failed")
                notify(id, -1.0, 0, message)
            }
        }.start()
    }

    /** Absolute path of the offline download dir (the UI lists it). */
    @JavascriptInterface
    fun downloadsDir(): String {
        val dir = activity.getExternalFilesDir(null) ?: activity.filesDir
        return dir.absolutePath
    }

    /** Play an offline file through mpv (streamed UI identical to network). */
    @JavascriptInterface
    fun openFile(path: String, sub: String, start: Double) = activity.runOnUiThread {
        val f = File(path)
        if (f.exists()) open(f.toURI().toString(), sub, start)
    }

    /** Cancel the running download (if any). */
    @JavascriptInterface
    fun cancelDownload() {
        currentDownload.get()?.cancel()
    }

    /** Delete one offline file (app-private dir only — the guard keeps the
     *  bridge from becoming a delete-arbitrary-file primitive). */
    @JavascriptInterface
    fun removeFile(path: String): Boolean {
        return try {
            val dir = (activity.getExternalFilesDir(null) ?: activity.filesDir).canonicalPath
            val target = File(path).canonicalPath
            target.startsWith(dir) && File(target).delete()
        } catch (_: Exception) {
            false
        }
    }

    private class DownloadTask(val url: String, val name: String, val id: String) {
        @Volatile var cancelled = false
        @Volatile var error: String? = null
        fun cancel() {
            cancelled = true
            error = "cancelled"
        }
    }

    private fun openConnection(url: String): HttpURLConnection {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 20_000
        conn.readTimeout = 60_000
        conn.instanceFollowRedirects = true
        return conn
    }

    private fun copyBody(conn: HttpURLConnection, out: File, alreadyHave: Long, task: DownloadTask) {
        val code = conn.responseCode
        if (code !in 200..299) throw java.io.IOException("HTTP $code")
        val total = if (code == 206) {
            val range = conn.getHeaderField("content-range") ?: ""
            range.substringAfter('/').toLongOrNull() ?: -1
        } else conn.contentLengthLong.let { if (it > 0) it else -1 }
        conn.inputStream.use { input ->
            java.io.FileOutputStream(out, alreadyHave > 0).use { fos ->
                val buf = ByteArray(256 * 1024)
                var received = alreadyHave
                while (true) {
                    if (task.cancelled) throw java.io.IOException("cancelled")
                    val n = input.read(buf)
                    if (n <= 0) break
                    fos.write(buf, 0, n)
                    received += n
                    if (total > 0) notify(task.id, received.toDouble() / total, received, null)
                }
                fos.flush()
            }
        }
    }

    private fun notify(id: String, fraction: Double, bytes: Long, error: String?) {
        activity.runOnUiThread {
            val payload = buildString {
                append("window.__nivaDlProgress && window.__nivaDlProgress(")
                append(json(id)).append(',').append(fraction).append(',').append(bytes)
                if (error != null) append(',').append(json(error))
                append(")")
            }
            web.evaluateJavascript(payload, null)
        }
    }

    private fun json(s: String): String =
        org.json.JSONStringer().value(s).toString()

    // ------------------------------------------------------------------ internals

    private fun enterImmersive() {
        try {
            val window = activity.window
            WindowCompat.setDecorFitsSystemWindows(window, false)
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.hide(WindowInsetsCompat.Type.systemBars())
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        } catch (_: Exception) {
            // Older webview/activity combos — landscape rotation still applies.
        }
    }

    private fun exitImmersive() {
        try {
            val window = activity.window
            val controller = WindowInsetsControllerCompat(window, window.decorView)
            controller.show(WindowInsetsCompat.Type.systemBars())
            WindowCompat.setDecorFitsSystemWindows(window, true)
        } catch (_: Exception) {
        }
    }

    /** Called by MainActivity on destroy — releases mpv + the surface so a
     *  backgrounded app stops playing audio and the Activity is not leaked
     *  through the JS bridge. */
    fun destroy() {
        close()
    }

    private fun close() {
        val player = mpv ?: return
        mpv = null
        view?.let { (it.parent as? ViewGroup)?.removeView(it) }
        view = null
        try {
            player.setPropertyString("vo", "null")
            player.detachSurface()
        } catch (_: Exception) {
        }
        try {
            player.destroy()
        } catch (_: Exception) {
        }
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        web.keepScreenOn = false
        exitImmersive()
        web.setBackgroundColor(Color.WHITE)
    }

    /** FFmpeg cannot read Android's trust store, so export it as PEM — once
     *  per install (the previous code rewrote ~150 certs on EVERY open). */
    private fun caFile(): String {
        val file = File(activity.cacheDir, "ca.pem")
        if (file.exists() && file.length() > 0) return file.path
        try {
            val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
            val pem = StringBuilder()
            store.aliases().toList().forEach {
                val cert = store.getCertificate(it) as? X509Certificate ?: return@forEach
                pem.append("-----BEGIN CERTIFICATE-----\n")
                    .append(Base64.encodeToString(cert.encoded, Base64.DEFAULT))
                    .append("-----END CERTIFICATE-----\n")
            }
            file.writeText(pem.toString())
        } catch (_: Exception) {
            // Fall through — mpv fails the TLS handshake with a visible error
            // instead of crashing the bridge.
        }
        return file.path
    }
}

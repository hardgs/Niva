package app.niva.mobile

import android.content.Intent
import android.webkit.JavascriptInterface
import android.widget.Toast

/**
 * JS bridge exposed to the webview as `window.NivaAndroid`.
 *
 *  - play(url, title, subUrl) — full-screen ExoPlayer playback of a signed
 *    stream URL (`/stream/<titleId>/<file>?t=<token>`); subUrl is an optional
 *    subtitle sidecar (VTT) streamed the same way.
 *  - toast(msg) — lightweight feedback from the webview.
 */
class NivaBridge(private val activity: MainActivity) {

    @JavascriptInterface
    fun play(url: String, title: String, subUrl: String) {
        activity.runOnUiThread {
            val intent = Intent(activity, PlayerActivity::class.java)
            intent.putExtra(PlayerActivity.EXTRA_URL, url)
            intent.putExtra(PlayerActivity.EXTRA_TITLE, title)
            if (subUrl.isNotEmpty()) intent.putExtra(PlayerActivity.EXTRA_SUBTITLE, subUrl)
            activity.startActivity(intent)
        }
    }

    @JavascriptInterface
    fun toast(msg: String) {
        activity.runOnUiThread {
            Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show()
        }
    }
}

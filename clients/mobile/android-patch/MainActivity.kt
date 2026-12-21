package app.niva.mobile

import android.webkit.WebView
import app.tauri.TauriActivity

/**
 * Niva Android — the Tauri entry activity.
 *
 * Extends the Tauri-generated activity so the Wry webview boots exactly as
 * `tauri android init` generated it, then installs the `NivaAndroid` JS
 * bridge as soon as the WebView exists. The shared UI (ui-dist) calls
 * `window.NivaAndroid.play(url, title, subUrl)` for playback — the actual
 * playback is Media3/ExoPlayer (PlayerActivity), never libmpv.
 */
class MainActivity : TauriActivity() {
    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        webView.addJavascriptInterface(NivaBridge(this), "NivaAndroid")
    }
}

package app.niva.mobile

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

/**
 * Niva Android — the Tauri entry activity.
 *
 * VERIFIED FACTS (diffed against the actual tauri + wry crates, 2.0.0 → 2.13.0):
 * `TauriActivity` has NEVER lived in the `app.tauri` Gradle library in any
 * Tauri 2.x release — it ships as a codegen template
 * (tauri crate `mobile/android-codegen/TauriActivity.kt`, `package {{package}}`)
 * that the tauri crate's build.rs renders into the APP'S OWN package
 * (`app.niva.mobile.generated`, via `WRY_ANDROID_KOTLIN_FILES_OUT_DIR`) during
 * the Android Rust build, extending wry's codegen'd `WryActivity`
 * (`open fun onWebViewCreate` exists there — our override is valid).
 * The official tauri-cli MainActivity template is exactly this shape: NO
 * import, same package. `import app.tauri.TauriActivity` is a guaranteed
 * `Unresolved reference` in `:app:compile*ReleaseKotlin` — that was the v17
 * CI failure.
 *
 * The WebView boots exactly as the generated template does (edge-to-edge),
 * then installs the `NivaMpv` bridge: libmpv is the only video engine.
 */
class MainActivity : TauriActivity() {
    private var mpvEngine: MpvEngine? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        val engine = MpvEngine(this, webView)
        mpvEngine = engine
        webView.addJavascriptInterface(engine, "NivaMpv")
    }

    override fun onDestroy() {
        // v47: release the player + surface + JS bridge on destroy — a
        // backgrounded app used to keep playing audio and the Activity
        // leaked through the JavascriptInterface.
        mpvEngine?.destroy()
        mpvEngine = null
        super.onDestroy()
    }
}

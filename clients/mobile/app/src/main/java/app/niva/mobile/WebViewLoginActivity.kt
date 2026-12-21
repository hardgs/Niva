package app.niva.mobile

import android.annotation.SuppressLint
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity

/**
 * One-click OAuth login inside a WebView.
 *
 * The Worker's device flow redirects to
 *   /device.html?at=<access>&rt=<refresh>
 * after the OAuth click; this activity intercepts that navigation,
 * stores the token pair and finishes. No manual credential handling.
 */
class WebViewLoginActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var server: String = ""
    private var provider: String = "google"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)

        server = intent.getStringExtra(MainActivity.EXTRA_SERVER) ?: ""
        provider = intent.getStringExtra(MainActivity.EXTRA_PROVIDER) ?: "google"
        if (server.isBlank()) {
            finish()
            return
        }

        webView = findViewById(R.id.webView)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        CookieManager.getInstance().setAcceptCookie(true)

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                // device.html?at=...&rt=... → capture and close.
                if (url.contains("device.html") && (url.contains("at=") || url.contains("rt="))) {
                    val fragmentOrQuery = url.substringAfter("device.html")
                    val params = parseParams(fragmentOrQuery)
                    val at = params["at"] ?: ""
                    val rt = params["rt"] ?: ""
                    if (at.isNotBlank()) {
                        getSharedPreferences("niva", MODE_PRIVATE).edit()
                            .putString(MainActivity.KEY_AT, at)
                            .putString(MainActivity.KEY_RT, rt)
                            .putString(MainActivity.KEY_SERVER, server)
                            .apply()
                    }
                    setResult(RESULT_OK)
                    finish()
                    return true
                }
                return false
            }
        }

        webView.loadUrl("$server/auth/$provider?flow=device")
    }

    private fun parseParams(raw: String): Map<String, String> {
        val flat = raw.removePrefix("?").removePrefix("#").removePrefix("/")
        return flat.split('&')
            .mapNotNull { pair ->
                val idx = pair.indexOf('=')
                if (idx <= 0) null else {
                    val k = pair.substring(0, idx)
                    @Suppress("DEPRECATION")
                    val v = java.net.URLDecoder.decode(pair.substring(idx + 1), "UTF-8")
                    k to v
                }
            }
            .toMap()
    }

    override fun onBackPressed() {
        if (this::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        if (this::webView.isInitialized) webView.destroy()
        super.onDestroy()
    }
}

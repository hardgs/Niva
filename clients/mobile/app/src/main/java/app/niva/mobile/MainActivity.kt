package app.niva.mobile

import android.annotation.SuppressLint
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.ListView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Library browser. Holds the token pair, browses titles and hands
 * releases to [PlayerActivity].
 */
class MainActivity : AppCompatActivity() {

    private lateinit var prefs: SharedPreferences
    private lateinit var serverInput: EditText
    private lateinit var list: ListView
    private var titles: List<org.json.JSONObject> = emptyList()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        prefs = getSharedPreferences("niva", MODE_PRIVATE)

        serverInput = findViewById(R.id.serverInput)
        list = findViewById(R.id.titleList)

        serverInput.setText(prefs.getString(KEY_SERVER, "https://niva.your-name.workers.dev"))

        findViewById<Button>(R.id.btnGoogle).setOnClickListener {
            startLogin("google")
        }
        findViewById<Button>(R.id.btnGithub).setOnClickListener {
            startLogin("github")
        }
        findViewById<Button>(R.id.btnRefresh).setOnClickListener {
            loadLibrary()
        }
        findViewById<Button>(R.id.btnLogout).setOnClickListener {
            prefs.edit().remove(KEY_AT).remove(KEY_RT).apply()
            toast("Logged out")
        }

        // Deep links (UPDATE 6c/6d + 11): niva://watch/<titleId>?t=… and
        // niva://handoff/<code> open straight into the player.
        handleDeepLink(intent)

        loadLibrary()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleDeepLink(intent)
    }

    private fun handleDeepLink(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "niva") return
        when (data.host) {
            "watch" -> {
                val titleId = data.pathSegments.firstOrNull() ?: return
                openTitleById(titleId, data.getQueryParameter("t")?.toDoubleOrNull() ?: 0.0)
            }
            "handoff" -> {
                val code = data.pathSegments.firstOrNull() ?: return
                claimHandoff(code)
            }
        }
    }

    /** UPDATE 11 — claim a handoff created on another device and resume there. */
    private fun claimHandoff(code: String) {
        thread {
            try {
                val server = currentServer()
                val res = NivaApi(server, prefs.getString(KEY_AT, null))
                    .call("ClaimHandoff", JSONObject().put("code", code).put("deviceId", deviceId()))
                val titleId = res.optString("titleId")
                val state = res.optJSONObject("state") ?: JSONObject()
                if (titleId.isNotBlank()) {
                    runOnUiThread {
                        toast("Continued from another device")
                        openTitleById(titleId, state.optDouble("position_seconds", 0.0))
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { toast("Handoff failed: ${e.message}") }
            }
        }
    }

    private fun deviceId(): String {
        val stored = prefs.getString(KEY_DEVICE, null)
        if (stored != null) return stored
        val id = "android-" + android.provider.Settings.Secure.getString(contentResolver, android.provider.Settings.Secure.ANDROID_ID)
        prefs.edit().putString(KEY_DEVICE, id).apply()
        return id
    }

    private fun openTitleById(titleId: String, startAtSeconds: Double) {
        thread {
            try {
                val title = callAuthed("GetTitle", JSONObject().put("id", titleId))
                runOnUiThread { openTitle(title, startAtSeconds) }
            } catch (e: Exception) {
                runOnUiThread { toast("Open failed: ${e.message}") }
            }
        }
    }

    private fun startLogin(provider: String) {
        val server = currentServer()
        if (server.isBlank()) {
            toast("Enter the server URL first")
            return
        }
        prefs.edit().putString(KEY_SERVER, server).apply()
        val intent = Intent(this, WebViewLoginActivity::class.java)
            .putExtra(EXTRA_SERVER, server)
            .putExtra(EXTRA_PROVIDER, provider)
        loginLauncher.launch(intent)
    }

    private val loginLauncher =
        registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK) {
                toast("Signed in")
                loadLibrary()
            }
        }

    private fun currentServer(): String = serverInput.text.toString().trim().trimEnd('/')

    private fun api(): NivaApi = NivaApi(currentServer(), prefs.getString(KEY_AT, null))

    /** Calls the API; on 401 rotates the refresh token once, stores the new pair, retries. */
    private fun callAuthed(method: String, body: org.json.JSONObject): org.json.JSONObject {
        try {
            return api().call(method, body)
        } catch (e: NivaApi.Unauthorized) {
            val rt = prefs.getString(KEY_RT, null)
            val pair = if (rt.isNullOrBlank()) null else NivaApi(currentServer()).refresh(rt)
            if (pair == null) {
                prefs.edit().remove(KEY_AT).remove(KEY_RT).apply()
                throw java.io.IOException("Session expired — sign in again")
            }
            prefs.edit().putString(KEY_AT, pair.first).putString(KEY_RT, pair.second).apply()
            return api().call(method, body)
        }
    }

    private fun loadLibrary() {
        val server = currentServer()
        if (server.isBlank()) {
            toast("Enter the server URL first")
            return
        }
        if (prefs.getString(KEY_AT, null).isNullOrBlank()) {
            toast("Sign in first (one-click OAuth)")
            return
        }
        thread {
            try {
                val res = callAuthed("ListTitles", org.json.JSONObject().put("limit", 200))
                val arr = res.optJSONArray("titles")
                titles = (0 until (arr?.length() ?: 0)).map { arr!!.getJSONObject(it) }
                runOnUiThread { renderList() }
            } catch (e: Exception) {
                runOnUiThread { toast("Load failed: ${e.message}") }
            }
        }
    }

    private fun renderList() {
        val rows = titles.map { t ->
            val releases = t.optJSONArray("releases")?.length() ?: 0
            val ready = (0 until (t.optJSONArray("releases")?.length() ?: 0)).count {
                t.getJSONArray("releases").getJSONObject(it).optString("file").isNotBlank()
            }
            "${t.optString("name")} (${t.optInt("year")}) · $ready/$releases ready"
        }
        list.adapter = ArrayAdapter(
            this,
            android.R.layout.simple_list_item_1,
            rows.ifEmpty { listOf("Library empty — add media from the website") },
        )
        list.setOnItemClickListener { _, _, pos, _ ->
            if (pos < titles.size) openTitle(titles[pos])
        }
    }

    private fun openTitle(title: org.json.JSONObject, startAtSeconds: Double = 0.0) {
        val releases = title.optJSONArray("releases")
        if (releases == null || releases.length() == 0) {
            toast("No releases for this title yet")
            return
        }
        // Prefer the first release that finished uploading to Drive (has "file").
        var chosen = releases.getJSONObject(0)
        for (i in 0 until releases.length()) {
            val r = releases.getJSONObject(i)
            if (r.optString("file").isNotBlank()) {
                chosen = r
                break
            }
        }
        thread {
            try {
                val token = callAuthed(
                    "GetStreamToken",
                    org.json.JSONObject()
                        .put("titleId", title.getString("id"))
                        .put("file", chosen.optString("file", "")),
                )
                val url = NivaApi.streamUrl(
                    currentServer(),
                    token.optString("url"),
                    token.optString("token"),
                )
                // Skip segments (UPDATE 3c) for the Skip Intro button + deep links.
                var segments: String? = null
                val imdbId = title.optString("imdbId")
                if (imdbId.isNotBlank()) {
                    try {
                        val duration = title.optInt("runtimeMinutes", 90) * 60
                        segments = api().rest("/api/skip/$imdbId?duration=$duration")
                            .optJSONArray("segments")?.toString()
                    } catch (e: Exception) {
                        // Graceful miss: no button, no error.
                    }
                }
                runOnUiThread {
                    startActivity(
                        Intent(this, PlayerActivity::class.java)
                            .putExtra(EXTRA_URL, url)
                            .putExtra(EXTRA_TITLE_ID, title.getString("id"))
                            .putExtra(EXTRA_FILE, chosen.optString("file"))
                            .putExtra(EXTRA_NAME, title.optString("name"))
                            .putExtra(EXTRA_T, startAtSeconds)
                            .putExtra(EXTRA_SEGMENTS, segments),
                    )
                }
            } catch (e: Exception) {
                runOnUiThread { toast("Stream failed: ${e.message}") }
            }
        }
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }

    companion object {
        const val KEY_SERVER = "server"
        const val KEY_AT = "access_token"
        const val KEY_RT = "refresh_token"
        const val KEY_DEVICE = "device_id"
        const val EXTRA_SERVER = "server"
        const val EXTRA_PROVIDER = "provider"
        const val EXTRA_URL = "url"
        const val EXTRA_TITLE_ID = "titleId"
        const val EXTRA_FILE = "file"
        const val EXTRA_NAME = "name"
        const val EXTRA_T = "t"
        const val EXTRA_SKIP = "skip"
        const val EXTRA_MUTE = "mute"
        const val EXTRA_SEGMENTS = "segments"
    }
}

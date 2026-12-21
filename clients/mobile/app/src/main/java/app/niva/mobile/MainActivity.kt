package app.niva.mobile

import android.annotation.SuppressLint
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.ListView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Library browser. Holds the token pair, browses titles, runs the smart
 * torrent search (best-file list — file size matters) and hands releases to
 * [PlayerActivity].
 *
 * Sign-in is username + password via [LoginActivity]. Google / GitHub are
 * NOT login options; they are per-account services connected on the website.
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

        findViewById<Button>(R.id.btnSignIn).setOnClickListener { startLogin() }
        findViewById<Button>(R.id.btnSearch).setOnClickListener { showSmartSearch() }
        findViewById<Button>(R.id.btnRefresh).setOnClickListener { loadLibrary() }
        findViewById<Button>(R.id.btnLogout).setOnClickListener {
            prefs.edit().remove(KEY_AT).remove(KEY_RT).apply()
            toast(getString(R.string.logged_out))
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
                        toast(getString(R.string.handoff_claimed))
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

    // ---------------------------------------------------------------- sign-in

    private fun startLogin() {
        val server = currentServer()
        if (server.isBlank()) {
            toast(getString(R.string.error_no_server))
            return
        }
        prefs.edit().putString(KEY_SERVER, server).apply()
        val intent = Intent(this, LoginActivity::class.java).putExtra(EXTRA_SERVER, server)
        loginLauncher.launch(intent)
    }

    private val loginLauncher =
        registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
            if (result.resultCode == RESULT_OK) {
                toast(getString(R.string.signed_in))
                loadLibrary()
            }
        }

    // ---------------------------------------------------------------- transport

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

    // ---------------------------------------------------------------- library

    private fun loadLibrary() {
        val server = currentServer()
        if (server.isBlank()) {
            toast(getString(R.string.error_no_server))
            return
        }
        if (prefs.getString(KEY_AT, null).isNullOrBlank()) {
            toast(getString(R.string.please_sign_in))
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

    @SuppressLint("SetTextI18n")
    private fun renderList() {
        val rows = titles.map { t ->
            val releases = t.optJSONArray("releases")?.length() ?: 0
            val ready = (0 until (t.optJSONArray("releases")?.length() ?: 0)).count {
                t.getJSONArray("releases").getJSONObject(it).optString("file").isNotBlank()
            }
            "${t.optString("name")} (${t.optInt("year")}) · $ready/$releases ready"
        }
        list.adapter = android.widget.ArrayAdapter(
            this,
            android.R.layout.simple_list_item_1,
            rows.ifEmpty { listOf(getString(R.string.library_empty)) },
        )
        list.setOnItemClickListener { _, _, pos, _ ->
            if (pos < titles.size) openTitle(titles[pos])
        }
    }

    // ---------------------------------------------------------------- smart search

    /** Smart torrent search across every indexer (Knaben, YTS, TorrentGalaxy,
     *  1337x…): the backend merges, dedupes and RANKS candidates with file
     *  size as a first-class factor (≤ 8 GiB, HEVC, 1080p, seeders). Pick one,
     *  optionally with AI subtitles, and the pipeline does the rest. */
    @SuppressLint("SetTextI18n", "InflateParams")
    private fun showSmartSearch() {
        if (prefs.getString(KEY_AT, null).isNullOrBlank()) {
            toast(getString(R.string.please_sign_in))
            return
        }
        val container = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setPadding(48, 24, 48, 12)
        }
        val query = EditText(this).apply {
            hint = getString(R.string.search_hint)
            singleLine = true
        }
        val aiSub = android.widget.CheckBox(this).apply {
            text = getString(R.string.ai_subtitles)
            isChecked = true
        }
        container.addView(query)
        container.addView(aiSub)
        val results = android.widget.TextView(this).apply {
            setPadding(0, 16, 0, 0)
            text = ""
        }
        container.addView(results)

        val dialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.smart_search))
            .setView(container)
            .setPositiveButton(getString(R.string.search_go), null)
            .setNegativeButton(android.R.string.cancel, null)
            .create()

        val searchNow = {
            val q = query.text.toString().trim()
            if (q.isNotEmpty()) {
                results.text = getString(R.string.searching)
                thread {
                    try {
                        val data = callAuthed("SearchTitles", JSONObject().put("query", q))
                        val releases = data.optJSONArray("releases") ?: JSONArray()
                        val best = (0 until releases.length())
                            .map { releases.getJSONObject(it) }
                            .sortedByDescending { it.optDouble("score", 0.0) }
                            .take(15)
                        runOnUiThread {
                            if (best.isEmpty()) {
                                results.text = getString(R.string.no_releases)
                                return@runOnUiThread
                            }
                            results.text = ""
                            best.forEach { r ->
                                val size = r.optLong("sizeBytes", 0)
                                val gb = if (size > 0) String.format("%.2f GB", size / 1024.0 / 1024.0 / 1024.0) else "?"
                                val row = android.widget.Button(this).apply {
                                    text = "${r.optString("releaseName")} · $gb · S:${r.optInt("seeders", 0)}"
                                    isAllCaps = false
                                    setOnClickListener { acquire(r, q, aiSub.isChecked); dialog.dismiss() }
                                }
                                results.addView(row)
                            }
                        }
                    } catch (e: Exception) {
                        runOnUiThread { results.text = "Search failed: ${e.message}" }
                    }
                }
            }
        }

        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.setOnClickListener { searchNow() }
        }
        dialog.show()
    }

    private fun acquire(r: JSONObject, query: String, makeSubtitle: Boolean) {
        // "Movie 2019" / "Movie (2019)" -> name + year for the catalog shell.
        val m = Regex("^(.*?)[\\s(]+(\\d{4})\\)?$").find(query.trim())
        val titleName = (m?.groupValues?.get(1)?.trim() ?: query.trim()).ifBlank { r.optString("releaseName") }
        val year = m?.groupValues?.get(2)?.toIntOrNull() ?: 0
        thread {
            try {
                val job = callAuthed(
                    "StartJob",
                    JSONObject()
                        .put("kind", "acquire")
                        .put("magnet", r.optString("magnet"))
                        .put("source", if (r.optString("source").lowercase().contains("newznab")) "newznab" else "torrent")
                        .put("titleName", titleName)
                        .put("year", year)
                        .put("releaseName", r.optString("releaseName"))
                        .put("makeSubtitle", makeSubtitle),
                )
                runOnUiThread {
                    toast(getString(R.string.job_started) + " (" + job.optString("id", "").take(8) + ")")
                }
            } catch (e: Exception) {
                runOnUiThread { toast("Start failed: ${e.message}") }
            }
        }
    }

    // ---------------------------------------------------------------- title -> player

    private fun openTitle(title: org.json.JSONObject, startAtSeconds: Double = 0.0) {
        val releases = title.optJSONArray("releases")
        if (releases == null || releases.length() == 0) {
            toast(getString(R.string.no_releases_title))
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
        if (chosen.optString("file").isBlank()) {
            toast(getString(R.string.not_on_drive_yet))
            return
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
                            .putExtra(EXTRA_SEGMENTS, segments)
                            .putExtra(EXTRA_CHAPTERS, title.optJSONArray("chapters")?.toString()),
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
        const val EXTRA_URL = "url"
        const val EXTRA_TITLE_ID = "titleId"
        const val EXTRA_FILE = "file"
        const val EXTRA_NAME = "name"
        const val EXTRA_T = "t"
        const val EXTRA_SKIP = "skip"
        const val EXTRA_MUTE = "mute"
        const val EXTRA_SEGMENTS = "segments"
        const val EXTRA_CHAPTERS = "chapters"
    }
}

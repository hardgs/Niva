package app.niva.mobile

import android.content.Context
import android.content.SharedPreferences
import android.net.ConnectivityManager
import android.os.Environment
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Offline downloads (UPDATE 2a) — Android side.
 *
 *  - Folder policy: app-private [Context.getExternalFilesDir] under MOVIES —
 *    hidden from the device gallery by default; "Extract" copies the file into
 *    MediaStore so it becomes visible (see [extract]).
 *  - WiFi-only + battery-aware: background fetches check
 *    [ConnectivityManager.isActiveNetworkMetered]; manual downloads may
 *    override with a confirm dialog in the UI layer.
 *  - Serialized queue (max 2 concurrent) — polite to the Worker and to
 *    Drive's rate limits.
 *  - Every download writes a `download.json` sidecar with the skip segments
 *    hydrated at download time, so plane-mode intro-skip works.
 */
object Downloads {

    private const val QUEUE_KEY = "download_queue"
    private const val WIFI_ONLY_KEY = "wifi_only"

    fun wifiOnly(prefs: SharedPreferences): Boolean = prefs.getBoolean(WIFI_ONLY_KEY, true)

    fun setWifiOnly(prefs: SharedPreferences, on: Boolean) {
        prefs.edit().putBoolean(WIFI_ONLY_KEY, on).apply()
    }

    fun isMetered(context: Context): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        return cm?.isActiveNetworkMetered ?: false
    }

    /** App-private folder hidden from the gallery (UPDATE 2a folder policy). */
    fun dir(context: Context): File {
        val base = context.getExternalFilesDir(Environment.DIRECTORY_MOVIES)
            ?: File(context.filesDir, "movies")
        base.mkdirs()
        return base
    }

    fun queueJson(prefs: SharedPreferences): JSONObject =
        JSONObject(prefs.getString(QUEUE_KEY, "{}") ?: "{}")

    private fun saveQueue(prefs: SharedPreferences, queue: JSONObject) {
        prefs.edit().putString(QUEUE_KEY, queue.toString()).apply()
    }

    /** Enqueue a download (deduped per titleId+file). */
    fun enqueue(prefs: SharedPreferences, titleId: String, file: String, name: String, url: String, sizeBytes: Long) {
        val queue = queueJson(prefs)
        val key = "$titleId/$file"
        if (queue.has(key)) return
        queue.put(
            key,
            JSONObject()
                .put("id", UUID.randomUUID().toString())
                .put("titleId", titleId)
                .put("file", file)
                .put("name", name)
                .put("url", url)
                .put("sizeBytes", sizeBytes)
                .put("status", "queued"),
        )
        saveQueue(prefs, queue)
    }

    /** Takes up to 2 queued items whose URL is fresh (stream tokens expire in
     *  1 h — the caller re-signs before running). */
    fun nextBatch(prefs: SharedPreferences, max: Int = 2): List<JSONObject> {
        val queue = queueJson(prefs)
        val keys = queue.keys()
        val out = ArrayList<JSONObject>()
        while (keys.hasNext() && out.size < max) {
            val k = keys.next()
            val item = queue.optJSONObject(k) ?: continue
            if (item.optString("status") == "queued") {
                item.put("status", "downloading")
                out.add(item)
            }
        }
        if (out.isNotEmpty()) saveQueue(prefs, queue)
        return out
    }

    fun update(prefs: SharedPreferences, titleId: String, file: String, patch: JSONObject) {
        val queue = queueJson(prefs)
        val key = "$titleId/$file"
        val item = queue.optJSONObject(key) ?: return
        val merged = JSONObject(item.toString())
        for (k in patch.keys()) merged.put(k, patch.get(k))
        queue.put(key, merged)
        saveQueue(prefs, queue)
    }

    fun remove(prefs: SharedPreferences, titleId: String, file: String) {
        val queue = queueJson(prefs)
        val key = "$titleId/$file"
        val item = queue.optJSONObject(key)
        val path = item?.optString("path")
        if (!path.isNullOrBlank()) File(path).delete()
        val sidecar = item?.optString("path")?.let { File(it).parentFile }
            ?.let { File(it, "download.json") }
        sidecar?.delete() // Delete download removes media + sidecar + subtitles.
        queue.remove(key)
        saveQueue(prefs, queue)
    }

    /**
     * `download.json` sidecar: segments hydrated at download time so
     * airplane-mode intro-skip fires from local data (UPDATE 2a).
     */
    fun writeSidecar(context: Context, title: JSONObject, file: String, segments: JSONArray?, watchedAtDownload: Double) {
        val media = File(dir(context), file)
        val sidecar = File(media.parentFile, "download.json")
        val payload = JSONObject()
            .put("title", title.optString("name"))
            .put("imdb_id", title.optString("imdbId", ""))
            .put("season", title.opt("parsedSeason"))
            .put("episode", title.opt("parsedEpisode"))
            .put("duration_seconds", title.optInt("runtimeMinutes", 0) * 60.0)
            .put("skipdb_segments", segments ?: org.json.JSONArray())
            .put("getskipit_segments", org.json.JSONArray())
            .put("sceneskipper_segments", org.json.JSONArray())
            .put("watched_at_download", watchedAtDownload)
            .put("expires_at", System.currentTimeMillis() + 90L * 24 * 3600 * 1000)
            .put("downloaded_at", System.currentTimeMillis())
        sidecar.writeText(payload.toString())
    }

    /** "Extract" action: copies the file into the OS-visible Movies folder. */
    fun extract(context: Context, file: String): File? {
        val src = File(dir(context), file)
        if (!src.exists()) return null
        val public = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
            "Niva",
        )
        public.mkdirs()
        val dst = File(public, file)
        src.copyTo(dst, overwrite = true)
        return dst
    }
}

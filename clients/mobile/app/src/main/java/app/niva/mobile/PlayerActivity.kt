package app.niva.mobile

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackParameters
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Native playback with Media3 / ExoPlayer.
 *
 * UPDATE 3a — watch positions flow through the event log
 * (UpdateWatchPosition RPC, idempotent on event_id) with an offline queue in
 * SharedPreferences that flushes on reconnect. Conflict rule:
 * last-write-wins per (profile, title, season, episode) by event_at.
 *
 * UPDATE 6 — deep links (?t= seconds, ?skip=intro, ?mute=1), pitch-preserving
 * speed (PlaybackParameters(speed, pitch = 1.0)) and the skip-silence toggle.
 */
class PlayerActivity : AppCompatActivity() {

    private var player: ExoPlayer? = null
    private lateinit var playerView: PlayerView
    private var url: String = ""
    private var titleId: String = ""
    private var file: String = ""
    private var name: String = ""
    private var startAtSeconds: Double = 0.0
    private var autoSkipCategory: String = ""
    private var startMuted: Boolean = false
    private val handler = Handler(Looper.getMainLooper())
    private var lastSaved = 0L
    private var deviceId: String = ""

    private val progressSaver = object : Runnable {
        override fun run() {
            saveProgress()
            handler.postDelayed(this, 10_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_player)

        url = intent.getStringExtra(MainActivity.EXTRA_URL) ?: ""
        titleId = intent.getStringExtra(MainActivity.EXTRA_TITLE_ID) ?: ""
        file = intent.getStringExtra(MainActivity.EXTRA_FILE) ?: ""
        name = intent.getStringExtra(MainActivity.EXTRA_NAME) ?: ""
        // Deep links (UPDATE 6c/6d): t = start position, skip = category to
        // skip immediately, mute = start muted.
        startAtSeconds = intent.getDoubleExtra(MainActivity.EXTRA_T, 0.0)
        autoSkipCategory = intent.getStringExtra(MainActivity.EXTRA_SKIP) ?: ""
        startMuted = intent.getBooleanExtra(MainActivity.EXTRA_MUTE, false)
        deviceId = getSharedPreferences("niva", MODE_PRIVATE).getString("device_id", null)
            ?: android.provider.Settings.Secure.getString(contentResolver, android.provider.Settings.Secure.ANDROID_ID)
                ?.let { "android-$it" } ?: "android-unknown"
        getSharedPreferences("niva", MODE_PRIVATE).edit().putString("device_id", deviceId).apply()
        supportActionBar?.title = name

        if (url.isBlank()) {
            finish()
            return
        }

        playerView = findViewById(R.id.playerView)
        val player = ExoPlayer.Builder(this).build()
        this.player = player
        playerView.player = player

        val mimeType = if (url.substringBefore('?').endsWith(".m3u8")) MimeTypes.APPLICATION_M3U8 else null
        val item = MediaItem.Builder().setUri(url).apply {
            if (mimeType != null) setMimeType(mimeType)
        }.build()
        player.setMediaItem(item)
        player.prepare()
        player.playWhenReady = true
        player.volume = if (startMuted) 0f else 1f

        if (startAtSeconds > 0) {
            player.seekTo((startAtSeconds * 1000).toLong())
        }

        // Skip-intro deep link: apply the category once segments are known
        // (segments are fetched by the caller and passed via EXTRA_SEGMENTS).
        val segments = intent.getStringExtra(MainActivity.EXTRA_SEGMENTS)?.let {
            runCatching { JSONArray(it) }.getOrNull()
        }
        if (segments != null && autoSkipCategory.isNotBlank()) {
            applyAutoSkip(segments, autoSkipCategory)
        }

        handler.postDelayed(progressSaver, 10_000)
        flushWatchQueue()
    }

    /** UPDATE 6d — ?skip=intro applies the segment immediately on load. */
    private fun applyAutoSkip(segments: JSONArray, category: String) {
        val p = player ?: return
        for (i in 0 until segments.length()) {
            val seg = segments.optJSONObject(i) ?: continue
            if (seg.optString("type") == category) {
                p.seekTo((seg.optDouble("endSeconds") * 1000).toLong())
                break
            }
        }
    }

    /** Pitch-preserving speed (UPDATE 6h): pitch stays 1.0 at any speed —
     *  2× must never sound like chipmunks. */
    fun setSpeed(speed: Float) {
        player?.playbackParameters = PlaybackParameters(speed, 1.0f)
    }

    private fun saveProgress() {
        val p = player ?: return
        if (!p.isPlaying || titleId.isBlank() || file.isBlank()) return
        val position = p.currentPosition / 1000.0
        if (position - lastSaved < 8) return
        lastSaved = position.toLong()
        val duration = p.duration.takeIf { it > 0 }?.let { it / 1000.0 } ?: 0.0
        queueWatchEvent(position, duration)
        flushWatchQueue()
    }

    // ------------------------------------------------------------------ offline queue (UPDATE 3a)

    private fun queueWatchEvent(position: Double, duration: Double) {
        val prefs = getSharedPreferences("niva", MODE_PRIVATE)
        val queue = JSONArray(prefs.getString("watch_queue", "[]") ?: "[]")
        queue.put(
            JSONObject()
                .put("event_id", "android-${System.currentTimeMillis()}-${queue.length()}")
                .put("title_id", titleId)
                .put("position_seconds", position)
                .put("duration_seconds", duration)
                .put("event_at", System.currentTimeMillis())
                .put("device_id", deviceId),
        )
        // Bounded local queue — the server is idempotent on event_id.
        while (queue.length() > 300) queue.remove(0)
        prefs.edit().putString("watch_queue", queue.toString()).apply()
    }

    private fun flushWatchQueue() {
        val prefs = getSharedPreferences("niva", MODE_PRIVATE)
        val server = prefs.getString(MainActivity.KEY_SERVER, "") ?: ""
        val token = prefs.getString(MainActivity.KEY_AT, null)
        if (server.isBlank() || token.isNullOrBlank()) return
        val queue = JSONArray(prefs.getString("watch_queue", "[]") ?: "[]")
        if (queue.length() == 0) return
        val batch = JSONArray()
        for (i in 0 until queue.length()) batch.put(queue.get(i))
        thread {
            try {
                NivaApi(server, token).call("UpdateWatchPosition", JSONObject().put("batch", batch))
                // Duplicates are answered 200 OK — safe to drop the batch.
                prefs.edit().putString("watch_queue", "[]").apply()
            } catch (e: Exception) {
                // Offline — the queue stays local and retries on next flush.
            }
        }
    }

    override fun onRestart() {
        super.onRestart()
        flushWatchQueue()
    }

    override fun onStop() {
        super.onStop()
        saveProgress()
        player?.pause()
    }

    override fun onDestroy() {
        handler.removeCallbacks(progressSaver)
        player?.release()
        player = null
        super.onDestroy()
    }
}

package app.niva.mobile

import android.view.View
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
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
 * v6 player surface — ExoPlayer owns the controls, with first-class extras:
 *   • Skip Intro / Skip Recap buttons driven by the skip segments
 *   • chapter prev/next (title.chapters from the catalog)
 *   • cycle speed 1× → 1.25× → 1.5× → 2× (pitch stays 1.0)
 *
 * The offline flush sends at most 100 events per batch (the server consumes
 * 100) and removes exactly the events it sent — the old code cleared the
 * whole 300-event queue and could silently drop up to 200 events.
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
    private var segments: JSONArray = JSONArray()
    private var chapters: JSONArray = JSONArray()
    private var skipButton: Button? = null
    private val speeds = floatArrayOf(1.0f, 1.25f, 1.5f, 2.0f)
    private var speedIndex = 0

    private val progressSaver = object : Runnable {
        override fun run() {
            saveProgress()
            updateSkipButton()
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
        segments = intent.getStringExtra(MainActivity.EXTRA_SEGMENTS)?.let {
            runCatching { JSONArray(it) }.getOrNull()
        } ?: JSONArray()
        chapters = intent.getStringExtra(MainActivity.EXTRA_CHAPTERS)?.let {
            runCatching { JSONArray(it) }.getOrNull()
        } ?: JSONArray()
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

        wireNativeControls()

        // Skip-intro deep link: apply the category once on load.
        if (autoSkipCategory.isNotBlank()) {
            applyAutoSkip(autoSkipCategory)
        }

        handler.postDelayed(progressSaver, 10_000)
        flushWatchQueue()
    }

    /** Native overlay controls: skip intro/recap, chapters, speed. */
    private fun wireNativeControls() {
        skipButton = findViewById(R.id.btnSkip)
        skipButton?.setOnClickListener {
            val seg = currentSegment() ?: return@setOnClickListener
            player?.seekTo((seg.optDouble("endSeconds") * 1000).toLong())
        }
        findViewById<Button>(R.id.btnChapterPrev)?.setOnClickListener { hopChapter(-1) }
        findViewById<Button>(R.id.btnChapterNext)?.setOnClickListener { hopChapter(1) }
        val speedBtn = findViewById<Button>(R.id.btnSpeed)
        speedBtn?.setOnClickListener {
            speedIndex = (speedIndex + 1) % speeds.size
            setSpeed(speeds[speedIndex])
            speedBtn.text = String.format("%.2f×", speeds[speedIndex])
        }
        findViewById<Button>(R.id.btnChaptersList)?.setOnClickListener { showChapters() }
        updateSkipButton()
    }

    /** UPDATE 6d — ?skip=<category> applies the segment immediately on load. */
    private fun applyAutoSkip(category: String) {
        val p = player ?: return
        for (i in 0 until segments.length()) {
            val seg = segments.optJSONObject(i) ?: continue
            if (seg.optString("type") == category) {
                p.seekTo((seg.optDouble("endSeconds") * 1000).toLong())
                break
            }
        }
    }

    private fun currentSegment(): JSONObject? {
        val pos = (player?.currentPosition ?: 0) / 1000.0
        for (i in 0 until segments.length()) {
            val seg = segments.optJSONObject(i) ?: continue
            if (pos >= seg.optDouble("startSeconds", 0.0) && pos < seg.optDouble("endSeconds", 0.0)) return seg
        }
        return null
    }

    private fun updateSkipButton() {
        val seg = currentSegment() ?: run {
            skipButton?.visibility = View.GONE
            return
        }
        skipButton?.visibility = View.VISIBLE
        val type = seg.optString("type", "intro").replace('_', ' ')
        skipButton?.text = getString(R.string.skip_segment_fmt, type)
    }

    /** Jump to the previous / next chapter boundary (from title.chapters). */
    private fun hopChapter(direction: Int) {
        val p = player ?: return
        if (chapters.length() == 0) return
        val posSec = p.currentPosition / 1000.0
        val bounds = (0 until chapters.length())
            .mapNotNull { chapters.optJSONObject(it) }
            .mapNotNull { c ->
                val start = when {
                    c.has("startSeconds") -> c.optDouble("startSeconds", 0.0)
                    c.has("start") -> c.optDouble("start", 0.0)
                    else -> c.optDouble("start_seconds", Double.NaN)
                }
                if (start.isNaN()) null else start to c.optString("name", "")
            }
            .sortedBy { it.first }
        if (bounds.isEmpty()) return
        val target = if (direction > 0) {
            bounds.firstOrNull { it.first > posSec + 1.0 }?.first
        } else {
            bounds.lastOrNull { it.first < posSec - 3.0 }?.first
        } ?: return
        p.seekTo((target * 1000).toLong())
    }

    private fun showChapters() {
        if (chapters.length() == 0) {
            android.widget.Toast.makeText(this, getString(R.string.no_chapters), android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        val names = (0 until chapters.length()).mapNotNull { chapters.optJSONObject(it) }.map { c ->
            val start = when {
                c.has("startSeconds") -> c.optDouble("startSeconds", 0.0)
                else -> c.optDouble("start", 0.0)
            }
            val mm = (start / 60).toInt()
            val ss = (start % 60).toInt()
            String.format("%02d:%02d · %s", mm, ss, c.optString("name", "?"))
        }
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(getString(R.string.chapters))
            .setItems(names.toTypedArray()) { _, which ->
                val c = chapters.optJSONObject(which) ?: return@setItems
                val start = when {
                    c.has("startSeconds") -> c.optDouble("startSeconds", 0.0)
                    else -> c.optDouble("start", 0.0)
                }
                player?.seekTo((start * 1000).toLong())
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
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

    /**
     * Flush the offline queue. BUGFIX (v6): the server consumes at most 100
     * events per call, so send the FIRST 100 and remove exactly those — the
     * old code posted the whole queue (up to 300) and then cleared it, so up
     * to 200 events could be dropped when the queue had piled up offline.
     */
    private fun flushWatchQueue() {
        val prefs = getSharedPreferences("niva", MODE_PRIVATE)
        val server = prefs.getString(MainActivity.KEY_SERVER, "") ?: ""
        val token = prefs.getString(MainActivity.KEY_AT, null)
        if (server.isBlank() || token.isNullOrBlank()) return
        val queue = JSONArray(prefs.getString("watch_queue", "[]") ?: "[]")
        if (queue.length() == 0) return
        val batchSize = minOf(queue.length(), 100)
        val batch = JSONArray()
        val sentIds = HashSet<String>()
        for (i in 0 until batchSize) {
            val ev = queue.optJSONObject(i) ?: continue
            batch.put(ev)
            sentIds.add(ev.optString("event_id"))
        }
        if (batch.length() == 0) return
        thread {
            try {
                NivaApi(server, token).call("UpdateWatchPosition", JSONObject().put("batch", batch))
                // Drop exactly the events the server accepted (idempotent on
                // event_id — duplicates would answer 200 OK anyway).
                val remaining = JSONArray()
                for (i in 0 until queue.length()) {
                    val ev = queue.optJSONObject(i) ?: continue
                    if (i >= batchSize || !sentIds.contains(ev.optString("event_id"))) remaining.put(ev)
                }
                prefs.edit().putString("watch_queue", remaining.toString()).apply()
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

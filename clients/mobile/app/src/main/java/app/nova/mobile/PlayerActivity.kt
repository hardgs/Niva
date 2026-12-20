package app.nova.mobile

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import kotlin.concurrent.thread

/**
 * Native playback with Media3 / ExoPlayer (progressive MP4/MKV and HLS).
 * Persists watch position to the backend every 10 seconds.
 */
class PlayerActivity : AppCompatActivity() {

    private var player: ExoPlayer? = null
    private lateinit var playerView: PlayerView
    private var url: String = ""
    private var titleId: String = ""
    private var file: String = ""
    private var name: String = ""
    private val handler = Handler(Looper.getMainLooper())
    private var lastSaved = 0L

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
        handler.postDelayed(progressSaver, 10_000)
    }

    private fun saveProgress() {
        val p = player ?: return
        if (!p.isPlaying || titleId.isBlank() || file.isBlank()) return
        val position = p.currentPosition / 1000.0
        if (position - lastSaved < 8) return
        lastSaved = position.toLong()
        val duration = p.duration.takeIf { it > 0 }?.let { it / 1000.0 } ?: 0.0
        val prefs = getSharedPreferences("nova", MODE_PRIVATE)
        val server = prefs.getString(MainActivity.KEY_SERVER, "") ?: ""
        val token = prefs.getString(MainActivity.KEY_AT, null)
        if (server.isBlank() || token.isNullOrBlank()) return
        thread {
            try {
                val body = org.json.JSONObject()
                    .put("titleId", titleId)
                    .put("file", file)
                    .put("positionSeconds", position)
                    .put("durationSeconds", duration)
                    .put("profileId", "")
                try {
                    NovaApi(server, token).call("UpsertHistory", body)
                } catch (e: NovaApi.Unauthorized) {
                    val rt = prefs.getString(MainActivity.KEY_RT, null) ?: return@thread
                    val pair = NovaApi(server).refresh(rt) ?: return@thread
                    prefs.edit()
                        .putString(MainActivity.KEY_AT, pair.first)
                        .putString(MainActivity.KEY_RT, pair.second)
                        .apply()
                    NovaApi(server, pair.first).call("UpsertHistory", body)
                }
            } catch (e: Exception) {
                // Progress sync is best-effort; playback continues offline.
            }
        }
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

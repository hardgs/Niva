package app.niva.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

/**
 * Niva Android playback — Media3 / ExoPlayer (per the product decision:
 * Android does NOT use libmpv; the desktop keeps mpv).
 *
 * Plays a signed stream URL from the Worker (`/stream/...?t=<token>`), with
 * an optional external subtitle sidecar (also a signed /stream URL, served
 * as VTT). Hardware codecs, HDR passthrough and background-audio behavior
 * come straight from ExoPlayer defaults — no transcoding anywhere.
 */
class PlayerActivity : Activity() {

    private var player: ExoPlayer? = null
    private var playerView: PlayerView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val url = intent.getStringExtra(EXTRA_URL)
        if (url.isNullOrEmpty()) {
            finish()
            return
        }
        val title = intent.getStringExtra(EXTRA_TITLE) ?: "Niva"
        val subtitle = intent.getStringExtra(EXTRA_SUBTITLE) ?: ""

        val view = PlayerView(this)
        playerView = view
        setContentView(view)

        val builder = MediaItem.Builder().setUri(Uri.parse(url))
        if (subtitle.isNotEmpty()) {
            val subConfig = MediaItem.SubtitleConfiguration.Builder(Uri.parse(subtitle))
                .setMimeType(MimeTypes.TEXT_VTT)
                .setLanguage("en")
                .setLabel("Subtitles")
                .build()
            builder.setSubtitleConfigurations(listOf(subConfig))
        }
        val item = builder
            .setMediaMetadata(MediaMetadata.Builder().setTitle(title).build())
            .build()

        val exo = ExoPlayer.Builder(this).build()
        player = exo
        view.player = exo
        exo.apply {
            setMediaItem(item)
            prepare()
            playWhenReady = true
        }
    }

    override fun onPause() {
        super.onPause()
        player?.playWhenReady = false
    }

    override fun onDestroy() {
        super.onDestroy()
        playerView?.player = null
        playerView = null
        player?.release()
        player = null
    }

    companion object {
        const val EXTRA_URL = "niva.url"
        const val EXTRA_TITLE = "niva.title"
        const val EXTRA_SUBTITLE = "niva.subtitle"
    }
}

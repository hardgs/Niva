package app.niva.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.Toast
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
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
 *
 * Audio is handled properly (v12): audio focus is requested automatically
 * (other apps duck/pause), headphones-unplug pauses playback, and player
 * errors surface as a toast instead of a silent black screen.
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
                .setMimeType(if (subtitle.substringBefore("?").endsWith(".vtt")) MimeTypes.TEXT_VTT else MimeTypes.APPLICATION_SUBRIP)
                .setLanguage("en")
                .setLabel("Subtitles")
                .build()
            builder.setSubtitleConfigurations(listOf(subConfig))
        }
        val item = builder
            .setMediaMetadata(MediaMetadata.Builder().setTitle(title).build())
            .build()

        val exo = ExoPlayer.Builder(this)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build(),
                /* handleAudioFocus = */ true,
            )
            .setHandleAudioBecomingNoisy(true)
            .build()
        player = exo
        view.player = exo
        exo.apply {
            addListener(object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) {
                    // A missing subtitle file must not kill the video: retry once without it.
                    val current = exo.currentMediaItem
                    if (current?.localConfiguration?.subtitleConfigurations?.isNotEmpty() == true) {
                        exo.setMediaItem(current.buildUpon().setSubtitleConfigurations(emptyList()).build(), exo.currentPosition)
                        exo.prepare()
                        return
                    }
                    // 4xxx = decoder errors (e.g. 10-bit HEVC): hand over to libmpv.
                    if (error.errorCode in 4000..4999) {
                        startActivity(android.content.Intent(this@PlayerActivity, MpvActivity::class.java).putExtras(intent))
                        finish()
                        return
                    }
                    val http = (error.cause as? androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException)?.responseCode
                    val why = if (http != null) "server answered HTTP $http" else error.errorCodeName
                    Toast.makeText(this@PlayerActivity, "Playback error: $why", Toast.LENGTH_LONG).show()
                    finish()
                }
            })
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

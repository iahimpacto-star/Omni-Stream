package com.omnistream.app.player

import android.content.Context
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import com.omnistream.app.domain.model.MediaSource
import com.omnistream.app.domain.playback.PlaybackDecisionEngine

enum class BufferProfile {
    AUTO,
    FAST_START,
    BALANCED,
    UNSTABLE,
}

data class PlayerAnalyticsSnapshot(
    val provider: String,
    val serverLabel: String,
    val resolution: String,
    val videoCodec: String,
    val audioCodec: String,
    val bitrateKbps: Int,
    val fps: Float,
    val droppedFrames: Long,
    val bufferMs: Long,
    val directPlay: Boolean,
    val startupMs: Long,
    val bufferProfile: BufferProfile,
    val sanitizedLastError: String? = null,
)

/**
 * Single-instance AndroidX Media3 ExoPlayer controller.
 * - Prefers Castilian Spanish ("es-ES", "es") audio automatically.
 * - Subtitles disabled by default.
 * - Cleanly stops & releases buffers on channel zapping (never opens streams on EPG focus).
 * - Separate DefaultLoadControl profiles for Live TV vs VOD (AUTO, FAST_START, BALANCED, UNSTABLE).
 * - Performs automatic hierarchical failover preserving playback position when edition/duration matches.
 * - Exposes sanitized playback diagnostics without leaking tokens, passwords, or private URLs.
 */
class OmniPlayerController(
    context: Context,
    initialProfile: BufferProfile = BufferProfile.AUTO,
    private val onFailoverChanged: (MediaSource) -> Unit = {},
    private val onPlaybackFatal: (String) -> Unit = {},
) {
    private val appContext: Context = context.applicationContext
    private var currentProfile: BufferProfile = initialProfile
    private var currentIsLive: Boolean = false

    var player: ExoPlayer = createExoPlayer(isLive = false, profile = initialProfile)
        private set

    private var failoverQueue: List<MediaSource> = emptyList()
    private val failedSourceIds = mutableSetOf<String>()
    private var activeSource: MediaSource? = null
    private var droppedFramesTotal: Long = 0L
    private var loadStartedAtMs: Long = 0L
    private var lastStartupMs: Long = 0L
    private var lastSanitizedError: String? = null

    private val playerListener = object : Player.Listener {
        override fun onPlayerError(error: PlaybackException) {
            val safeReason = redactSensitive(error.localizedMessage ?: "Error de reproducción")
            lastSanitizedError = safeReason
            attemptFailover(safeReason)
        }
    }

    @OptIn(UnstableApi::class)
    private val analyticsListener = object : AnalyticsListener {
        override fun onDroppedVideoFrames(
            eventTime: AnalyticsListener.EventTime,
            droppedFrames: Int,
            elapsedMs: Long,
        ) {
            droppedFramesTotal += droppedFrames.toLong()
        }

        override fun onRenderedFirstFrame(
            eventTime: AnalyticsListener.EventTime,
            output: Any,
            renderTimeMs: Long,
        ) {
            if (loadStartedAtMs > 0L && lastStartupMs == 0L) {
                lastStartupMs = (SystemClock.elapsedRealtime() - loadStartedAtMs).coerceAtLeast(0L)
            }
        }
    }

    init {
        attachListeners(player)
    }

    @OptIn(UnstableApi::class)
    private fun createExoPlayer(isLive: Boolean, profile: BufferProfile): ExoPlayer {
        val loadControl = buildLoadControl(isLive = isLive, profile = profile)
        val renderersFactory = DefaultRenderersFactory(appContext)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
            .setEnableDecoderFallback(true)
        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()
        return ExoPlayer.Builder(appContext, renderersFactory)
            .setLoadControl(loadControl)
            .setAudioAttributes(audioAttrs, true)
            .setHandleAudioBecomingNoisy(true)
            .build()
            .apply {
                applyCastilianDefaults(this)
            }
    }

    @OptIn(UnstableApi::class)
    private fun attachListeners(exo: ExoPlayer) {
        exo.addListener(playerListener)
        exo.addAnalyticsListener(analyticsListener)
    }

    @OptIn(UnstableApi::class)
    private fun ensurePlayerForMode(isLive: Boolean, profile: BufferProfile = currentProfile) {
        if (isLive == currentIsLive && profile == currentProfile) return
        val previous = player
        previous.removeListener(playerListener)
        previous.removeAnalyticsListener(analyticsListener)
        previous.stop()
        previous.release()

        currentIsLive = isLive
        currentProfile = profile
        player = createExoPlayer(isLive = isLive, profile = profile)
        attachListeners(player)
    }

    fun setBufferProfile(profile: BufferProfile) {
        if (profile == currentProfile) return
        ensurePlayerForMode(isLive = currentIsLive, profile = profile)
    }

    @OptIn(UnstableApi::class)
    private fun applyCastilianDefaults(exo: ExoPlayer) {
        val params = exo.trackSelectionParameters.buildUpon()
            .setPreferredAudioLanguages("es-ES", "es")
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true) // Subtitles OFF by default
            .build()
        exo.trackSelectionParameters = params
    }

    fun playVodWithFailover(
        primary: MediaSource,
        orderedFailover: List<MediaSource>,
        startPositionMs: Long = 0L,
    ) {
        ensurePlayerForMode(isLive = false)
        failedSourceIds.clear()
        failoverQueue = orderedFailover
        activeSource = primary
        droppedFramesTotal = 0L
        lastStartupMs = 0L
        lastSanitizedError = null
        loadStartedAtMs = SystemClock.elapsedRealtime()

        player.stop()
        player.clearMediaItems()
        player.setMediaItem(MediaItem.fromUri(primary.streamUrl))
        if (startPositionMs > 0L) {
            player.seekTo(startPositionMs)
        }
        player.prepare()
        player.playWhenReady = true
    }

    fun playLiveChannel(streamUrl: String) {
        ensurePlayerForMode(isLive = true)
        failedSourceIds.clear()
        failoverQueue = emptyList()
        activeSource = null
        droppedFramesTotal = 0L
        lastStartupMs = 0L
        lastSanitizedError = null
        loadStartedAtMs = SystemClock.elapsedRealtime()

        // Strict single-player teardown before opening next channel
        player.stop()
        player.clearMediaItems()
        player.setMediaItem(MediaItem.fromUri(streamUrl))
        player.prepare()
        player.playWhenReady = true
    }

    @OptIn(UnstableApi::class)
    fun getAnalyticsSnapshot(): PlayerAnalyticsSnapshot {
        val videoFormat = player.videoFormat
        val audioFormat = player.audioFormat
        val resolution = if (videoFormat != null && videoFormat.width > 0 && videoFormat.height > 0) {
            "${videoFormat.width}x${videoFormat.height}"
        } else {
            "Desconocida"
        }
        val bitrateKbps = ((videoFormat?.bitrate ?: 0).coerceAtLeast(0)) / 1000
        val bufferedMs = (player.bufferedPosition - player.currentPosition).coerceAtLeast(0L)
        val source = activeSource

        return PlayerAnalyticsSnapshot(
            provider = source?.provider?.name ?: if (currentIsLive) "IPTV_LIVE" else "DESCONOCIDO",
            serverLabel = source?.serverName ?: if (currentIsLive) "TV en directo" else "Sin servidor",
            resolution = resolution,
            videoCodec = videoFormat?.codecs ?: videoFormat?.sampleMimeType ?: "N/D",
            audioCodec = audioFormat?.codecs ?: audioFormat?.sampleMimeType ?: "N/D",
            bitrateKbps = bitrateKbps,
            fps = videoFormat?.frameRate?.takeIf { it > 0f } ?: 0f,
            droppedFrames = droppedFramesTotal,
            bufferMs = bufferedMs,
            directPlay = true,
            startupMs = lastStartupMs,
            bufferProfile = currentProfile,
            sanitizedLastError = lastSanitizedError,
        )
    }

    private fun attemptFailover(reason: String) {
        val current = activeSource ?: run {
            onPlaybackFatal(reason)
            return
        }
        failedSourceIds.add(current.id)
        val next = PlaybackDecisionEngine.nextFailoverSource(failoverQueue, failedSourceIds)
        if (next == null) {
            onPlaybackFatal(reason)
            return
        }
        val preservePos = PlaybackDecisionEngine.canPreservePosition(current, next)
        val resumePos = if (preservePos && player.currentPosition > 5_000L) player.currentPosition else 0L
        activeSource = next
        loadStartedAtMs = SystemClock.elapsedRealtime()
        lastStartupMs = 0L
        onFailoverChanged(next)
        player.stop()
        player.clearMediaItems()
        player.setMediaItem(MediaItem.fromUri(next.streamUrl))
        if (resumePos > 0L) {
            player.seekTo(resumePos)
        }
        player.prepare()
        player.playWhenReady = true
    }

    @OptIn(UnstableApi::class)
    fun release() {
        player.removeListener(playerListener)
        player.removeAnalyticsListener(analyticsListener)
        player.stop()
        player.release()
    }

    companion object {
        @OptIn(UnstableApi::class)
        fun buildLoadControl(isLive: Boolean, profile: BufferProfile): DefaultLoadControl {
            val (minBufferMs, maxBufferMs, playbackMs, rebufferMs) = if (isLive) {
                when (profile) {
                    BufferProfile.FAST_START -> Quad(3_000, 10_000, 750, 1_500)
                    BufferProfile.BALANCED, BufferProfile.AUTO -> Quad(5_000, 15_000, 1_200, 2_500)
                    BufferProfile.UNSTABLE -> Quad(10_000, 25_000, 2_500, 5_000)
                }
            } else {
                when (profile) {
                    BufferProfile.FAST_START -> Quad(10_000, 30_000, 1_200, 2_500)
                    BufferProfile.BALANCED, BufferProfile.AUTO -> Quad(15_000, 50_000, 2_500, 5_000)
                    BufferProfile.UNSTABLE -> Quad(25_000, 90_000, 4_000, 8_000)
                }
            }

            return DefaultLoadControl.Builder()
                .setBufferDurationsMs(minBufferMs, maxBufferMs, playbackMs, rebufferMs)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build()
        }

        private data class Quad(val a: Int, val b: Int, val c: Int, val d: Int)

        private val sensitiveParamRegex = Regex(
            "(?i)(x-plex-token|token|password|passwd|pass|authkey|apikey|api_key|secret)=([^&\\s]+)"
        )
        private val urlCredsRegex = Regex("(https?://)([^/@\\s]+):([^/@\\s]+)@")

        fun redactSensitive(raw: String): String {
            return raw
                .replace(sensitiveParamRegex, "$1=[REDACTED]")
                .replace(urlCredsRegex, "$1[REDACTED]:[REDACTED]@")
        }
    }
}


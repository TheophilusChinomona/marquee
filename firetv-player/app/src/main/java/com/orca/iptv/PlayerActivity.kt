package com.orca.iptv

import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.ImageButton
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.C
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel

class PlayerActivity : AppCompatActivity() {

    private var player: ExoPlayer? = null
    private var triedAlternate = false
    private var currentUrl: String? = null
    private var itemId = ""
    private var itemMode = -1
    private var itemIcon = ""
    private var itemCategory = ""
    private var itemExt = ""
    private var seriesId = ""
    private var episodeLabel = ""
    private var episodeId = ""
    private val episodes = ArrayList<QueuedEpisode>()
    private var episodeIndex = -1
    private var advancing = false
    private var resolving = false
    private var startPositionMs = 0L
    private var isLive = false
    private val liveScope = MainScope()
    private var liveListings: LiveListings? = null
    private lateinit var upNext: TextView
    private var liveMinute = -1L
    private lateinit var viewingProfile: String
    private var manualSubtitles = false
    private val viewingSession = java.util.UUID.randomUUID().toString()
    private var actualPlayedMs = 0L
    private var playingSinceMs = 0L
    private lateinit var watchLedger: WatchLedger
    private var viewingEpoch = 0
    private var viewingYear = 0
    private var isReplay = false
    private val metrics = PlaybackBuffer.Metrics { SystemClock.elapsedRealtime() }
    private var bufferHint: TextView? = null
    private var failed = false
    private val showBufferHint = Runnable {
        bufferHint?.apply { text = "Buffering…"; visibility = View.VISIBLE }
        handler.postDelayed(slowBufferHint, 7_000L)
    }
    private val slowBufferHint = Runnable {
        bufferHint?.apply { if (visibility == View.VISIBLE && !failed) text = "Still buffering… slow connection" }
    }

    private lateinit var overlay: FrameLayout
    private lateinit var playPause: ImageButton
    private lateinit var stateLabel: TextView
    private lateinit var remaining: TextView
    private var scrubbing = false
    private lateinit var seek: SeekBar
    private lateinit var timeLabel: TextView
    private lateinit var titleLabel: TextView
    private lateinit var nowPlaying: TextView
    private var controlIndex = 0
    private var defaultIndex = 0
    private lateinit var bottom: LinearLayout
    private val controlActions = ArrayList<Pair<View, () -> Unit>>()

    private var episodePanel: EpisodeDrawer? = null
    private var trackPanel: View? = null
    private var controlsVisible = false

    private val handler = Handler(Looper.getMainLooper())
    private val hideRunnable = Runnable { hideControls() }
    private val tickRunnable = object : Runnable {
        override fun run() {
            updateProgress()
            if (controlsVisible) handler.postDelayed(this, 500L)
        }
    }
    private val progressSaver = object : Runnable {
        override fun run() {
            saveProgress()
            handler.postDelayed(this, 10_000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        viewingProfile = ProfileStore.activeId(this)
        watchLedger = WatchLedger(applicationContext)
        viewingEpoch = watchLedger.epoch(viewingProfile)
        setContentView(R.layout.activity_player)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val url = intent.getStringExtra(EXTRA_URL) ?: run {
            finish()
            return
        }
        // Strip provider decorations ("[MULTI-SUB]", "- 2025") so the overlay
        // and the watch history show the title the rails already show.
        val rawName = intent.getStringExtra(EXTRA_NAME).orEmpty()
        viewingYear = ProviderTitleIndex.yearOf(rawName)
        title = Catalog.displayName(rawName).ifBlank { rawName }
        itemId = intent.getStringExtra(EXTRA_ID).orEmpty()
        itemMode = intent.getIntExtra(EXTRA_MODE, -1)
        itemIcon = intent.getStringExtra(EXTRA_ICON).orEmpty()
        itemCategory = intent.getStringExtra(EXTRA_CATEGORY).orEmpty()
        itemExt = intent.getStringExtra(EXTRA_EXT).orEmpty()
        seriesId = intent.getStringExtra(EXTRA_SERIES_ID).orEmpty()
        episodeLabel = intent.getStringExtra(EXTRA_EPISODE).orEmpty()
        episodeId = intent.getStringExtra(EXTRA_EPISODE_ID).orEmpty()
        episodes.addAll(QueuedEpisode.parse(intent.getStringExtra(EXTRA_EPISODES)))
        if (episodes.isEmpty()) {
            // Older callers only sent what was left to play.
            episodes.addAll(QueuedEpisode.parse(intent.getStringExtra(EXTRA_QUEUE)))
        } else {
            episodeIndex = intent.getIntExtra(EXTRA_INDEX, -1)
        }
        startPositionMs = intent.getLongExtra(EXTRA_START, 0L)
        // Replay ids ("replay:…") behave as normal VOD even if routed via live paths.
        isReplay = PlaybackBuffer.isReplayId(itemId)
        isLive = !isReplay && (itemMode == MODE_LIVE || url.contains("/live/"))

        buildOverlay()
        buildBufferHint()
        if (isLive && itemId.isNotBlank()) {
            Prefs.load(this)?.let { creds ->
                liveListings = LiveListings(liveScope, XtreamClient(creds.server, creds.user, creds.pass)) {
                    updateLiveInfo(System.currentTimeMillis())
                }
            }
        }

        val view = findViewById<PlayerView>(R.id.player_view)
        val builder = ExoPlayer.Builder(this)
        resolverMediaFactory(this, url)?.let { builder.setMediaSourceFactory(it) }
        if (!isLive && url.startsWith("http", ignoreCase = true)) {
            // Remote movies and series: start quickly, then read ahead (2-5 min when the
            // heap allows). Byte cap always wins so low-memory Fire TV heaps stay safe.
            val plan = PlaybackBuffer.plan(Runtime.getRuntime().maxMemory(), itemMode == MODE_SERIES)
            builder.setLoadControl(androidx.media3.exoplayer.DefaultLoadControl.Builder()
                .setBufferDurationsMs(plan.minBufferMs, plan.maxBufferMs, plan.playbackMs, plan.rebufferMs)
                .setTargetBufferBytes(plan.targetBytes)
                .setPrioritizeTimeOverSizeThresholds(false)
                .setBackBuffer(plan.backBufferMs, false)
                .build())
            android.util.Log.i(TAG, "buffer plan max=${plan.maxBufferMs / 1000}s bytes=${plan.targetBytes shr 20}MiB series=${itemMode == MODE_SERIES}")
        }
        val exo = builder.build()
        val preferredLanguage = ProfileStore.subtitleLanguage(this, viewingProfile)
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        player = exo
        view.player = exo
        exo.addListener(object : Player.Listener {
            override fun onTracksChanged(tracks: Tracks) {
                if (manualSubtitles || preferredLanguage.isEmpty() || tracks.groups.isEmpty()) return
                val choices = buildList {
                    for (group in tracks.groups) {
                        if (group.type != C.TRACK_TYPE_TEXT) continue
                        for (i in 0 until group.length) {
                            if (!group.isTrackSupported(i)) continue
                            val format = group.getTrackFormat(i)
                            add(SubtitleChoice(TrackSelectionOverride(group.mediaTrackGroup, i),
                                subtitleLanguage(format.language, format.label),
                                forcedSubtitle(format.selectionFlags and C.SELECTION_FLAG_FORCED != 0, format.label)))
                        }
                    }
                }
                val choice = preferredSubtitle(preferredLanguage, choices)
                val current = exo.trackSelectionParameters
                val updated = current.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, choice == null)
                    .apply { if (choice != null) setOverrideForType(choice) }.build()
                if (updated != current) exo.trackSelectionParameters = updated
            }

            override fun onPlayerError(error: PlaybackException) {
                handleError(error)
            }

            override fun onIsPlayingChanged(playing: Boolean) {
                accountPlayingTime()
                playingSinceMs = if (playing) SystemClock.elapsedRealtime() else 0L
                updatePlayPause()
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                updateProgress()
                when (playbackState) {
                    Player.STATE_BUFFERING -> {
                        val rebuffer = metrics.onBuffering()
                        if (!failed) {
                            handler.removeCallbacks(showBufferHint)
                            handler.postDelayed(showBufferHint, if (rebuffer) 400L else 1_200L)
                        }
                    }
                    Player.STATE_READY -> {
                        val first = metrics.startupMs < 0L
                        metrics.onReady()
                        clearBufferHint()
                        failed = false
                        if (first) android.util.Log.i(TAG, "started startup=${metrics.startupMs}ms live=$isLive")
                        else if (metrics.lastWaitWasRebuffer) android.util.Log.i(TAG,
                            "rebuffer #${metrics.rebuffers} wait=${metrics.lastWaitMs}ms")
                    }
                    else -> clearBufferHint()
                }
                if (playbackState == Player.STATE_ENDED) advanceToNext()
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int
            ) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK) metrics.onSeek()
            }
        })
        play(url)
        showControls()
        handler.postDelayed(progressSaver, 10_000L)
    }

    private fun buildOverlay() {
        val root = findViewById<FrameLayout>(R.id.player_root)
        overlay = FrameLayout(this).apply {
            visibility = View.GONE
            clipChildren = false
            isFocusable = true
            isFocusableInTouchMode = true
            descendantFocusability = FrameLayout.FOCUS_AFTER_DESCENDANTS
        }
        root.addView(overlay, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))

        overlay.addView(View(this).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(0xE6000000.toInt(), 0x00000000)
            )
        }, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(122)
        ).apply { gravity = Gravity.TOP })

        overlay.addView(View(this).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.BOTTOM_TOP,
                intArrayOf(0xFA000000.toInt(), 0xB3000000.toInt(), 0x00000000)
            )
        }, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(290)
        ).apply { gravity = Gravity.BOTTOM })

        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(48), dp(32), dp(48), 0)
        }
        top.addView(MarqueeUi.wordmark(this))
        top.addView(android.widget.Space(this), LinearLayout.LayoutParams(0, 1, 1f))
        stateLabel = MarqueeUi.text(this, "", 18f, MarqueeUi.INK, MarqueeUi.medium())
        top.addView(stateLabel)
        if (isLive) top.addView(MarqueeUi.badge(this, "LIVE", live = true),
            LinearLayout.LayoutParams(-2, dp(26)).apply { marginStart = dp(12) })
        overlay.addView(top, FrameLayout.LayoutParams(-1, dp(72), Gravity.TOP))

        bottom = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(42), 0, dp(42), dp(28))
            clipChildren = false
            clipToPadding = false
        }
        titleLabel = MarqueeUi.text(this, title?.toString().orEmpty(), 38f, MarqueeUi.INK, MarqueeUi.display()).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
        }
        bottom.addView(titleLabel)
        seek = SeekBar(this).apply {
            isFocusable = false
            isFocusableInTouchMode = false
            max = 1000
            progressTintList = ColorStateList.valueOf(MarqueeUi.BULB)
            progressBackgroundTintList = ColorStateList.valueOf(0x66FFFFFF)
            thumbTintList = ColorStateList.valueOf(MarqueeUi.INK)
            visibility = if (isLive) View.GONE else View.VISIBLE
            setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(bar: SeekBar?, progress: Int, fromUser: Boolean) {
                    if (!fromUser) return
                    val duration = player?.duration ?: 0L
                    if (duration > 0L) {
                        player?.seekTo(duration * progress / 1000L)
                        updateProgress()
                    }
                }

                override fun onStartTrackingTouch(bar: SeekBar?) {
                    handler.removeCallbacks(hideRunnable)
                }

                override fun onStopTrackingTouch(bar: SeekBar?) {
                    showControls()
                }
            })
        }
        val upcoming = nextEpisode()
        nowPlaying = MarqueeUi.text(
            this,
            currentEpisode?.let { episodeLabelOf(it) }.orEmpty(),
            if (isLive) 22f else 20f,
            MarqueeUi.INK,
            MarqueeUi.medium()
        ).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            visibility = if (currentEpisode == null) View.GONE else View.VISIBLE
            setPadding(0, dp(2), 0, 0)
        }
        bottom.addView(nowPlaying, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ))

        upNext = MarqueeUi.text(
            this,
            upcoming?.let { "Up next · ${episodeLabelOf(it)}" }.orEmpty(),
            16f,
            MarqueeUi.SAND,
            MarqueeUi.body()
        ).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            visibility = if (upcoming == null) View.GONE else View.VISIBLE
            setPadding(0, dp(2), 0, dp(4))
        }
        bottom.addView(upNext, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ))

        val timeline = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            visibility = if (isLive) View.GONE else View.VISIBLE
        }
        timeLabel = MarqueeUi.text(this, "0:00", 17f, MarqueeUi.INK, MarqueeUi.medium())
        remaining = MarqueeUi.text(this, "", 17f, MarqueeUi.INK, MarqueeUi.medium())
        timeline.addView(timeLabel)
        timeline.addView(seek, LinearLayout.LayoutParams(0, dp(38), 1f))
        timeline.addView(remaining)
        bottom.addView(timeline, LinearLayout.LayoutParams(-1, dp(44)))

        val controls = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
        }
        fun action(view: View, width: Int, block: () -> Unit) {
            view.setOnClickListener { block() }
            controlActions.add(view to block)
            controls.addView(view, LinearLayout.LayoutParams(width, dp(48)).apply { marginEnd = dp(8) })
        }
        fun transport(label: String, icon: Int) = ImageButton(this).apply {
            contentDescription = label
            isFocusable = true
            setImageResource(icon)
            imageTintList = MarqueeUi.textColors(MarqueeUi.INK, MarqueeUi.GROUND)
            background = MarqueeUi.focusSelector(this@PlayerActivity, 0x30000000, MarqueeUi.INK, 24)
        }
        fun choice(label: String, block: () -> Unit) {
            val button = MarqueeUi.button(this, label).apply {
                setPadding(dp(14), 0, dp(14), 0)
                textSize = 17f
                background = MarqueeUi.focusSelector(this@PlayerActivity, 0x33000000, MarqueeUi.INK, 8)
            }
            action(button, -2, block)
        }
        if (!isLive) action(transport("Back 10 seconds", R.drawable.replay_ten), dp(48)) { seekBy(-10_000L) }
        defaultIndex = controlActions.size
        playPause = transport("Play", R.drawable.transport_play)
        action(playPause, dp(48)) { togglePlay() }
        if (!isLive) action(transport("Forward 10 seconds", R.drawable.forward_ten), dp(48)) { seekBy(10_000L) }
        controls.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
        if (hasPrevious) choice("Previous") { playEpisodeAt(episodeIndex - 1) }
        if (episodes.size > 1) choice("Episodes") { toggleEpisodePanel() }
        choice("Audio & Subtitles") { chooseTracks() }
        if (hasNext) choice("Next episode  ›") { playEpisodeAt(episodeIndex + 1) }
        bottom.addView(controls, LinearLayout.LayoutParams(-1, dp(54)).apply { topMargin = dp(6) })

        overlay.addView(bottom, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM
        ))

    }

    private fun chooseTracks() {
        val exo = player ?: return
        handler.removeCallbacks(hideRunnable)
        val names = mutableListOf<String>()
        val actions = mutableListOf<() -> Unit>()
        for (type in listOf(C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_TEXT)) {
            val groups = exo.currentTracks.groups.filter { it.type == type }
            if (type == C.TRACK_TYPE_TEXT) {
                if (groups.none { group -> (0 until group.length).any { group.isTrackSupported(it) } }) {
                    names.add("No subtitles available")
                    actions.add {}
                    continue
                }
                names.add("Subtitles off" + if (groups.none { it.isSelected }) "   ✓" else "")
                actions.add {
                    manualSubtitles = true
                    ProfileStore.setSubtitleLanguage(this, viewingProfile, "")
                    exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                        .clearOverridesOfType(type).setTrackTypeDisabled(type, true).build()
                }
            }
            groups.forEach { group ->
                for (i in 0 until group.length) {
                    if (!group.isTrackSupported(i)) continue
                    val format = group.getTrackFormat(i)
                    val kind = if (type == C.TRACK_TYPE_AUDIO) "Audio" else "Subtitles"
                    val label = format.label?.takeIf { it.isNotBlank() } ?: format.language?.let { java.util.Locale.forLanguageTag(it).displayLanguage }?.takeIf { it.isNotBlank() }
                        ?: "Track ${names.size + 1}"
                    val forced = type == C.TRACK_TYPE_TEXT && format.selectionFlags and C.SELECTION_FLAG_FORCED != 0
                    val suffix = if (forced && !label.contains("forced", ignoreCase = true)) " (forced)" else ""
                    names.add("$kind   ·   $label$suffix" + if (group.isTrackSelected(i)) "   ✓" else "")
                    actions.add {
                        if (type == C.TRACK_TYPE_TEXT) {
                            manualSubtitles = true
                            subtitleLanguage(format.language, format.label)?.let {
                                ProfileStore.setSubtitleLanguage(this, viewingProfile, it)
                            }
                        }
                        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                            .setTrackTypeDisabled(type, false)
                            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, i)).build()
                    }
                }
            }
        }
        val pane = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(MarqueeUi.BOOTH)
            setPadding(dp(24), dp(42), dp(32), dp(32))
        }
        pane.addView(MarqueeUi.text(this, "Audio & Subtitles", 30f, MarqueeUi.INK, MarqueeUi.display()))
        val options = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = android.widget.ScrollView(this).apply {
            isFocusable = false
            addView(options)
        }
        pane.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = dp(20) })
        if (names.isEmpty()) names.add("No tracks available   ·   Back")
        names.forEachIndexed { i, name ->
            val row = MarqueeUi.text(this, name, 18f, MarqueeUi.INK, MarqueeUi.medium()).apply {
                isFocusable = true
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), 0, dp(16), 0)
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
                background = MarqueeUi.focusSelector(this@PlayerActivity, 0, MarqueeUi.VELVET2, 8, 2, MarqueeUi.INK, false)
                setOnClickListener {
                    actions.getOrNull(i)?.invoke()
                    closeTracks()
                }
            }
            options.addView(row, LinearLayout.LayoutParams(-1, dp(56)))
        }
        bottom.visibility = View.INVISIBLE
        trackPanel = pane
        overlay.addView(pane, FrameLayout.LayoutParams(dp(410), -1, Gravity.END))
        options.getChildAt(names.indexOfFirst { it.endsWith("✓") }.coerceAtLeast(0)).requestFocus()
    }

    private fun closeTracks() {
        val panel = trackPanel ?: return
        overlay.removeView(panel)
        trackPanel = null
        bottom.visibility = View.VISIBLE
        controlActions[controlIndex].first.requestFocus()
        resetHideTimer()
    }

    /**
     * Jump straight to another episode, whether the viewer pressed Next, Prev or
     * picked one from the list. The player handles a single episode, so a fresh
     * activity takes over, carrying the whole list so the buttons stay available.
     */
    private fun playEpisodeAt(index: Int) {
        if (advancing) return
        if (index == episodeIndex) { hideEpisodePanel(); return }
        val target = episodes.getOrNull(index) ?: return
        if (target.url.isBlank() && target.fx.isNotBlank()) {
            resolveAndPlay(index, target)
            return
        }
        advancing = true
        saveProgress()
        startEpisode(index, target.url)
    }

    private fun startEpisode(index: Int, url: String) {
        startActivity(
            PlayerActivity.intent(
                this,
                url,
                title?.toString().orEmpty(),
                id = itemId,
                mode = itemMode,
                icon = itemIcon,
                categoryId = itemCategory,
                ext = itemExt,
                seriesId = seriesId,
                episode = episodes.getOrNull(index)?.title.orEmpty(),
                episodeId = episodes.getOrNull(index)?.id.orEmpty(),
                episodesJson = QueuedEpisode.toJson(episodes),
                episodeIndex = index
            )
        )
        finish()
    }

    /**
     * Online episodes carry coordinates instead of a link, because their streams are
     * minted per request. Resolving one takes a few seconds, so it happens here on a
     * worker thread with the current episode still playing behind it.
     */
    private fun resolveAndPlay(index: Int, target: QueuedEpisode) {
        if (resolving) return
        resolving = true
        Toast.makeText(this, "Finding episode…", Toast.LENGTH_SHORT).show()
        Thread {
            val playback = runCatching { Online.resolveSpec(this@PlayerActivity, target.fx) }.getOrNull()
            runOnUiThread {
                resolving = false
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (playback == null) {
                    Toast.makeText(
                        this,
                        "No working stream for that episode",
                        Toast.LENGTH_LONG
                    ).show()
                    return@runOnUiThread
                }
                episodes[index] = target.copy(url = playback.url, fx = "")
                advancing = true
                saveProgress()
                startEpisode(index, playback.url)
            }
        }.start()
    }

    private fun toggleEpisodePanel() {
        val panel = episodePanel ?: buildEpisodePanel().also {
            episodePanel = it
            overlay.addView(it, FrameLayout.LayoutParams(-1, -1))
        }
        if (panel.visibility == View.VISIBLE) {
            hideEpisodePanel()
            return
        }
        bottom.visibility = View.INVISIBLE
        panel.visibility = View.VISIBLE
        handler.removeCallbacks(hideRunnable)
        panel.focusCurrent()
    }

    private fun hideEpisodePanel() {
        val panel = episodePanel ?: return
        panel.visibility = View.GONE
        bottom.visibility = View.VISIBLE
        controlActions[controlIndex].first.requestFocus()
        resetHideTimer()
    }

    private fun buildEpisodePanel(): EpisodeDrawer = EpisodeDrawer(
        this, title.toString(), episodes, episodeIndex, itemIcon,
        ::episodeLabelOf, ::playEpisodeAt
    )

    private val hasPrevious: Boolean get() = episodeIndex > 0
    private val hasNext: Boolean get() = episodeIndex >= 0 && episodeIndex + 1 < episodes.size
    private val currentEpisode: QueuedEpisode? get() = episodes.getOrNull(episodeIndex)

    private fun nextEpisode(): QueuedEpisode? = episodes.getOrNull(episodeIndex + 1)

    private fun moveControl(delta: Int) {
        if (controlActions.isEmpty()) return
        controlIndex = (controlIndex + delta).coerceIn(0, controlActions.size - 1)
        controlActions[controlIndex].first.requestFocus()
    }

    private fun activateControl() {
        controlActions.getOrNull(controlIndex)?.second?.invoke()
    }

    private fun episodeLabelOf(episode: QueuedEpisode) =
        episodeCaption(episode.season, episode.number, episode.title)

    private fun buildBufferHint() {
        val root = findViewById<FrameLayout>(R.id.player_root)
        val hint = MarqueeUi.text(this, "", 16f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            visibility = View.GONE
            gravity = Gravity.CENTER
            setPadding(dp(16), dp(8), dp(16), dp(8))
            background = GradientDrawable().apply {
                setColor(0x99000000.toInt()); cornerRadius = dp(18).toFloat()
            }
        }
        bufferHint = hint
        root.addView(hint, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END).apply {
            topMargin = dp(28); marginEnd = dp(36)
        })
    }

    private fun clearBufferHint() {
        handler.removeCallbacks(showBufferHint)
        handler.removeCallbacks(slowBufferHint)
        if (!failed) bufferHint?.visibility = View.GONE
    }

    private fun retryPlayback() {
        val url = currentUrl ?: return
        failed = false
        bufferHint?.visibility = View.GONE
        player?.let { if (it.currentPosition > 0L) startPositionMs = it.currentPosition }
        play(url)
    }

    private fun play(url: String) {
        currentUrl = url
        metrics.onPrepare()
        player?.apply {
            setMediaItem(MediaItem.fromUri(url))
            if (startPositionMs > 0L) seekTo(startPositionMs)
            prepare()
            playWhenReady = true
        }
        updatePlayPause()
    }

    /** Roll on when an episode ends. */
    private fun advanceToNext() {
        if (advancing || !hasNext) return
        playEpisodeAt(episodeIndex + 1)
    }

    private fun togglePlay() {
        val exo = player ?: return
        if (exo.isPlaying) exo.pause() else exo.play()
        updatePlayPause()
        showControls()
    }

    private fun seekBy(deltaMs: Long) {
        val exo = player ?: return
        val duration = exo.duration
        if (duration <= 0L) return
        val target = (exo.currentPosition + deltaMs).coerceIn(0L, duration)
        exo.seekTo(target)
        updateProgress()
    }

    private fun updatePlayPause() {
        if (!::playPause.isInitialized) return
        val playing = player?.playWhenReady == true
        playPause.setImageResource(if (playing) R.drawable.transport_pause else R.drawable.transport_play)
        playPause.contentDescription = if (playing) "Pause" else "Play"
        stateLabel.text = if (playing) "" else "Paused"
    }

    private fun updateLiveInfo(now: Long) {
        val schedule = liveListings?.get(itemId) ?: return
        val current = schedule.current(now)
        nowPlaying.text = current?.let { "${it.title}   ·   ${guideTime(it.startMs)} – ${guideTime(it.endMs)}" }
        nowPlaying.visibility = if (current == null) View.GONE else View.VISIBLE
        upNext.text = schedule.upcoming(now)
        upNext.visibility = if (upNext.text.isBlank()) View.GONE else View.VISIBLE
    }

    private fun updateProgress() {
        if (!::seek.isInitialized) return
        if (isLive) {
            val now = System.currentTimeMillis()
            if (controlsVisible && now / 60_000L != liveMinute) {
                liveMinute = now / 60_000L
                liveListings?.request(itemId, now)
                updateLiveInfo(now)
            }
            return
        }
        val exo = player ?: return
        val duration = exo.duration
        if (duration <= 0L) return
        val position = exo.currentPosition.coerceIn(0L, duration)
        seek.progress = (position * 1000L / duration).toInt()
        timeLabel.text = formatTime(position)
        remaining.text = "−${formatTime(duration - position)}"
    }

    private fun resetHideTimer() {
        handler.removeCallbacks(hideRunnable)
        if (player?.playWhenReady == true && trackPanel == null && episodePanel?.visibility != View.VISIBLE) {
            handler.postDelayed(hideRunnable, 4500L)
        }
    }

    private fun setScrubbing(enabled: Boolean) {
        scrubbing = enabled
        seek.scaleY = if (enabled) 1.45f else 1f
        seek.thumbTintList = ColorStateList.valueOf(if (enabled) MarqueeUi.BULB else MarqueeUi.INK)
        if (enabled) {
            overlay.descendantFocusability = FrameLayout.FOCUS_BEFORE_DESCENDANTS
            overlay.requestFocus()
        } else {
            overlay.descendantFocusability = FrameLayout.FOCUS_AFTER_DESCENDANTS
            controlActions[controlIndex].first.requestFocus()
        }
        stateLabel.text = if (enabled) "Seek   −10s  /  +10s" else if (player?.playWhenReady == true) "" else "Paused"
    }

    private fun showControls() {
        if (!::overlay.isInitialized) return
        val opening = !controlsVisible
        overlay.visibility = View.VISIBLE
        controlsVisible = true
        resetHideTimer()
        handler.removeCallbacks(tickRunnable)
        handler.post(tickRunnable)
        if (opening) {
            controlIndex = defaultIndex
            setScrubbing(false)
        }
        updatePlayPause()
        updateProgress()
    }

    private fun hideControls() {
        if (!::overlay.isInitialized) return
        closeTracks()
        if (episodePanel?.visibility == View.VISIBLE) hideEpisodePanel()
        overlay.visibility = View.GONE
        controlsVisible = false
        handler.removeCallbacks(hideRunnable)
        handler.removeCallbacks(tickRunnable)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        val key = event.keyCode
        if (failed && event.repeatCount == 0 && (key == KeyEvent.KEYCODE_DPAD_CENTER ||
                key == KeyEvent.KEYCODE_ENTER || key == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)) {
            retryPlayback()
            return true
        }
        if (trackPanel != null || episodePanel?.visibility == View.VISIBLE) {
            if (key == KeyEvent.KEYCODE_BACK) {
                if (trackPanel != null) closeTracks() else hideEpisodePanel()
                return true
            }
            return super.dispatchKeyEvent(event)
        }
        if (controlsVisible) resetHideTimer()
        when (key) {
            KeyEvent.KEYCODE_BACK -> if (controlsVisible) hideControls() else return super.dispatchKeyEvent(event)
            KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                if (event.repeatCount == 0) {
                    if (scrubbing) setScrubbing(false)
                    togglePlay()
                }
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                if (event.repeatCount != 0) return true
                if (!controlsVisible) showControls()
                else if (scrubbing) setScrubbing(false)
                else activateControl()
            }
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_MEDIA_REWIND, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                val right = key == KeyEvent.KEYCODE_DPAD_RIGHT || key == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD
                val transport = key == KeyEvent.KEYCODE_MEDIA_REWIND || key == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD
                if (!controlsVisible || transport) {
                    showControls()
                    if (!isLive) setScrubbing(true)
                }
                if (scrubbing) seekBy((if (right) 1 else -1) * if (event.repeatCount > 5) 30_000L else 10_000L)
                else if (!transport) moveControl(if (right) 1 else -1)
            }
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (!controlsVisible) showControls()
                if (!isLive) setScrubbing(key == KeyEvent.KEYCODE_DPAD_UP)
            }
            else -> return super.dispatchKeyEvent(event)
        }
        return true
    }

    private fun handleError(error: PlaybackException) {
        android.util.Log.e("FireIPTV", "playback error ${error.errorCodeName}", error)
        metrics.onError(error.errorCodeName)
        // Redacted: symbolic code only, never the message or cause (may carry URLs).
        android.util.Log.i(TAG, "error code=${error.errorCodeName} ${metrics.summary()}")
        val url = currentUrl ?: return
        if (!triedAlternate) {
            val alternate = when {
                url.endsWith(".ts") -> url.removeSuffix(".ts") + ".m3u8"
                url.endsWith(".m3u8") -> url.removeSuffix(".m3u8") + ".ts"
                else -> null
            }
            if (alternate != null) {
                triedAlternate = true
                play(alternate)
                return
            }
        }
        failed = true
        handler.removeCallbacks(showBufferHint)
        handler.removeCallbacks(slowBufferHint)
        bufferHint?.apply { text = "Playback failed · press OK to retry"; visibility = View.VISIBLE }
        Toast.makeText(this, "Playback failed: ${error.errorCodeName}", Toast.LENGTH_LONG).show()
    }

    /** One upcoming episode: the player only needs a ready URL and a label. */
    data class QueuedEpisode(
        val id: String,
        val url: String,
        val title: String,
        val season: Int,
        val number: Int,
        /** Set when [url] is blank: "fx:tv:1396|1|2", resolved on demand. */
        val fx: String = "",
        val image: String = "",
        val duration: String = ""
    ) {
        companion object {
            fun parse(raw: String?): List<QueuedEpisode> {
                if (raw.isNullOrBlank()) return emptyList()
                val out = ArrayList<QueuedEpisode>()
                runCatching {
                    val array = org.json.JSONArray(raw)
                    for (i in 0 until array.length()) {
                        val o = array.optJSONObject(i) ?: continue
                        val url = o.optString("url")
                        val fx = o.optString("fx")
                        if (url.isBlank() && fx.isBlank()) continue
                        out.add(
                            QueuedEpisode(
                                id = o.optString("id"),
                                url = url,
                                title = o.optString("title"),
                                season = o.optInt("season"),
                                number = o.optInt("number"),
                                image = o.optString("image"),
                                duration = o.optString("duration"),
                                fx = fx
                            )
                        )
                    }
                }
                return out
            }

            fun toJson(items: List<QueuedEpisode>): String {
                val array = org.json.JSONArray()
                items.forEach { item ->
                    array.put(
                        org.json.JSONObject()
                            .put("id", item.id)
                            .put("url", item.url)
                            .put("fx", item.fx)
                            .put("image", item.image)
                            .put("duration", item.duration)
                            .put("title", item.title)
                            .put("season", item.season)
                            .put("number", item.number)
                    )
                }
                return array.toString()
            }
        }
    }

    private fun formatTime(ms: Long): String {
        val total = (ms / 1000L).coerceAtLeast(0L)
        val hours = total / 3600L
        val minutes = (total % 3600L) / 60L
        val seconds = total % 60L
        return if (hours > 0) {
            String.format("%d:%02d:%02d", hours, minutes, seconds)
        } else {
            String.format("%d:%02d", minutes, seconds)
        }
    }

    override fun onPause() {
        saveProgress()
        hideControls()
        super.onPause()
    }

    private fun saveProgress() {
        val exo = player ?: return
        if (isLive || itemId.isBlank() || itemMode < 0) return
        val duration = exo.duration
        val position = exo.currentPosition
        accountPlayingTime()
        // Replays keep resume history below but never seed recommendations.
        if (actualPlayedMs > 0L && PlaybackBuffer.reportsAsRecommendationSeed(itemId)) {
            watchLedger.record(viewingProfile, viewingSession, title?.toString().orEmpty(),
                seriesId.ifBlank { itemId }, if (itemMode == MODE_SERIES) "tv" else "movie", actualPlayedMs, duration.coerceAtLeast(0),
                year = viewingYear, expectedEpoch = viewingEpoch)
        }
        if (duration <= 0L || position <= 0L) return
        HistoryStore.record(
            context = this,
            profileId = viewingProfile,
            itemId = itemId,
            name = title?.toString().orEmpty(),
            icon = itemIcon,
            ext = itemExt,
            categoryId = itemCategory,
            mode = itemMode,
            seriesId = seriesId,
            episode = episodeLabel,
            episodeId = episodeId,
            positionMs = position,
            durationMs = duration
        )
    }

    private fun accountPlayingTime() {
        if (playingSinceMs != 0L) {
            val now = SystemClock.elapsedRealtime()
            actualPlayedMs += (now - playingSinceMs).coerceAtLeast(0)
            playingSinceMs = now
        }
    }

    override fun onDestroy() {
        liveScope.cancel()
        handler.removeCallbacksAndMessages(null)
        android.util.Log.i(TAG, "session ${metrics.summary()}")
        saveProgress()
        player?.release()
        player = null
        if (::watchLedger.isInitialized) watchLedger.close()
        super.onDestroy()
    }

    private fun dp(value: Int): Int = MarqueeUi.dp(this, value)

    companion object {
        private const val TAG = "MarqueePlayback"
        private const val EXTRA_URL = "url"
        private const val EXTRA_NAME = "name"
        private const val EXTRA_ID = "id"
        private const val EXTRA_MODE = "mode"
        private const val EXTRA_ICON = "icon"
        private const val EXTRA_CATEGORY = "category"
        private const val EXTRA_EXT = "ext"
        private const val EXTRA_SERIES_ID = "series_id"
        private const val EXTRA_EPISODE = "episode"
        private const val EXTRA_EPISODE_ID = "episode_id"
        private const val EXTRA_QUEUE = "next_queue"
        private const val EXTRA_EPISODES = "episodes"
        private const val EXTRA_INDEX = "episode_index"
        private const val EXTRA_START = "start_position"

        fun liveIntent(context: Context, client: XtreamClient, id: String, name: String): Intent =
            intent(context, client.liveUrl(id), channelLabel(name), id, MODE_LIVE)

        fun intent(
            context: Context,
            url: String,
            name: String,
            id: String = "",
            mode: Int = -1,
            icon: String = "",
            categoryId: String = "",
            ext: String = "",
            seriesId: String = "",
            episode: String = "",
            episodeId: String = "",
            queueJson: String = "",
            episodesJson: String = "",
            episodeIndex: Int = -1,
            startPositionMs: Long = 0L
        ): Intent =
            Intent(context, PlayerActivity::class.java)
                .putExtra(EXTRA_URL, url)
                .putExtra(EXTRA_NAME, name)
                .putExtra(EXTRA_ID, id)
                .putExtra(EXTRA_MODE, mode)
                .putExtra(EXTRA_ICON, icon)
                .putExtra(EXTRA_CATEGORY, categoryId)
                .putExtra(EXTRA_EXT, ext)
                .putExtra(EXTRA_SERIES_ID, seriesId)
                .putExtra(EXTRA_EPISODE, episode)
                .putExtra(EXTRA_EPISODE_ID, episodeId)
                .putExtra(EXTRA_QUEUE, queueJson)
                .putExtra(EXTRA_EPISODES, episodesJson)
                .putExtra(EXTRA_INDEX, episodeIndex)
                .putExtra(EXTRA_START, startPositionMs)
    }
}

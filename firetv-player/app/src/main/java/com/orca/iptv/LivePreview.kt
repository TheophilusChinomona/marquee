package com.orca.iptv

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView

/** One muted player for the entire channel browser, never one per recycled row. */
internal class LivePreview(
    context: Context,
    private val client: XtreamClient,
    onWatch: () -> Unit,
    onGuide: () -> Unit,
    onReturn: () -> Unit
) : FrameLayout(context) {
    private fun dp(n: Int) = MarqueeUi.dp(context, n)
    private val video = PlayerView(context).apply {
        useController = false
        resizeMode = AspectRatioFrameLayout.RESIZE_MODE_ZOOM
        isFocusable = false
        descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    }
    private val logo = ImageView(context).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
    private val badge = MarqueeUi.badge(context, "● LIVE", live = true)
    private val station = MarqueeUi.text(context, "", 17f, MarqueeUi.INK, MarqueeUi.medium())
    private val title = MarqueeUi.text(context, "", 46f, MarqueeUi.INK, MarqueeUi.display())
    private val next = MarqueeUi.text(context, "", 18f, MarqueeUi.INK, MarqueeUi.medium())
    private val description = MarqueeUi.text(context, "", 18f, MarqueeUi.INK)
    private val start = MarqueeUi.text(context, "", 16f, MarqueeUi.INK)
    private val end = MarqueeUi.text(context, "", 16f, MarqueeUi.INK)
    private val bar = MarqueeUi.progress(context, 0f)
    private val timing = LinearLayout(context)
    private val details = LinearLayout(context)
    val watch = MarqueeUi.button(context, "▶   Watch live").apply { id = View.generateViewId() }
    private val guide = MarqueeUi.button(context, "Guide").apply { id = View.generateViewId() }
    private var channel: Catalog.Item? = null
    private var player: ExoPlayer? = null
    private var active = false
    private var alternate = false

    init {
        setBackgroundColor(MarqueeUi.BOOTH)
        addView(video, LayoutParams(-1, -1))
        addView(logo, LayoutParams(dp(200), dp(116), Gravity.END or Gravity.TOP).apply {
            marginEnd = dp(110)
            topMargin = dp(106)
        })
        fun shade(direction: GradientDrawable.Orientation, vararg colors: Int) {
            addView(View(context).apply {
                background = GradientDrawable(direction, colors)
            }, LayoutParams(-1, -1))
        }
        shade(GradientDrawable.Orientation.LEFT_RIGHT, MarqueeUi.GROUND, 0xEE000000.toInt(), 0xB3000000.toInt(), 0x33000000, 0, 0)
        shade(GradientDrawable.Orientation.BOTTOM_TOP, 0xFA000000.toInt(), 0x99000000.toInt(), 0, 0, 0xAA000000.toInt())
        details.orientation = LinearLayout.VERTICAL
        details.visibility = GONE
        val byline = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        byline.addView(badge)
        byline.addView(station, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(12) })
        details.addView(byline)
        listOf(title, station, next).forEach {
            it.ellipsize = TextUtils.TruncateAt.END
            it.maxLines = if (it === title) 2 else 1
        }
        details.addView(title, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
        description.maxLines = 2
        description.ellipsize = TextUtils.TruncateAt.END
        details.addView(description, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
        timing.gravity = Gravity.CENTER_VERTICAL
        timing.addView(start)
        timing.addView(bar, LinearLayout.LayoutParams(0, dp(10), 1f).apply {
            marginStart = dp(12)
            marginEnd = dp(12)
        })
        timing.addView(end)
        details.addView(timing, LinearLayout.LayoutParams(-1, dp(32)))
        details.addView(next)
        val actions = LinearLayout(context)
        watch.setOnClickListener { onWatch() }
        guide.setOnClickListener { onGuide() }
        watch.nextFocusRightId = guide.id
        guide.nextFocusLeftId = watch.id
        watch.setOnKeyListener { _, key, event ->
            if (event.action == KeyEvent.ACTION_DOWN && key == KeyEvent.KEYCODE_DPAD_LEFT) {
                onReturn()
                true
            } else false
        }
        actions.addView(watch, LinearLayout.LayoutParams(-2, dp(46)))
        actions.addView(guide, LinearLayout.LayoutParams(-2, dp(46)).apply { marginStart = dp(12) })
        details.addView(actions, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })
        addView(details, LayoutParams(-1, -2, Gravity.BOTTOM).apply {
            leftMargin = dp(382)
            rightMargin = dp(42)
            bottomMargin = dp(42)
        })
    }

    fun bind(item: Catalog.Item, schedule: LiveSchedule?, now: Long) {
        details.visibility = VISIBLE
        val current = schedule?.current(now)
        val name = channelLabel(item.name)
        val game = LiveChoices.game(item.name, now)
        badge.text = when {
            game == null -> "● LIVE"
            current != null && game.tip?.let { it <= now } != false -> "ON NOW"
            else -> "NBA"
        }
        station.text = if (game != null) game.label(now) else if (current == null) {
            Catalog.liveSections.firstOrNull { it.id == item.categoryId }
                ?.let { CategoryNames.parse(it.name).line } ?: "Live TV"
        } else name
        title.text = game?.teams ?: current?.title ?: name
        description.text = current?.description?.trim().orEmpty().ifBlank {
            when {
                current != null -> ""
                schedule == null -> "Checking programme times…"
                schedule.next(now) != null -> ""
                game != null -> "Hold OK on a channel to save it"
                else -> "No programme times available"
            }
        }
        description.visibility = if (description.text.isBlank()) GONE else VISIBLE
        timing.visibility = if (current == null) GONE else VISIBLE
        if (current != null) {
            start.text = guideTime(current.startMs)
            end.text = guideTime(current.endMs)
            bar.progress = ((now - current.startMs) * 1000 / (current.endMs - current.startMs)).toInt()
        }
        next.text = schedule?.upcoming(now)
        next.visibility = if (next.text.isBlank()) GONE else VISIBLE
        if (channel?.id == item.id) return
        channel = item
        player?.stop()
        video.visibility = INVISIBLE
        logo.visibility = VISIBLE
        ImageLoader.load(item.icon, logo)
        schedulePreview()
    }

    fun clear() {
        channel = null
        removeCallbacks(tune)
        player?.stop()
        video.visibility = INVISIBLE
        logo.visibility = GONE
        details.visibility = GONE
    }

    private fun schedulePreview() {
        removeCallbacks(tune)
        if (active && channel != null) postDelayed(tune, 700L)
    }

    private val tune = Runnable {
        val item = channel ?: return@Runnable
        if (!active) return@Runnable
        val exo = player ?: ExoPlayer.Builder(context).build().also {
            player = it
            video.player = it
            it.volume = 0f
            it.addListener(object : Player.Listener {
                override fun onRenderedFirstFrame() {
                    if (active && player?.currentMediaItem?.mediaId == channel?.id) logo.visibility = GONE
                }

                override fun onPlayerError(error: PlaybackException) {
                    val current = channel ?: return
                    val engine = player ?: return
                    if (!active || engine.currentMediaItem?.mediaId != current.id) return
                    if (!alternate) {
                        alternate = true
                        startVideo(engine, current, client.liveUrl(current.id).removeSuffix(".ts") + ".m3u8")
                    } else {
                        video.visibility = INVISIBLE
                        logo.visibility = VISIBLE
                    }
                }
            })
        }
        alternate = false
        video.visibility = VISIBLE
        startVideo(exo, item, client.liveUrl(item.id))
    }

    private fun startVideo(exo: ExoPlayer, item: Catalog.Item, url: String) {
        exo.setMediaItem(MediaItem.Builder().setMediaId(item.id).setUri(url).build())
        exo.prepare()
        exo.playWhenReady = true
    }

    fun resumePreview() {
        if (active) return
        active = true
        schedulePreview()
    }

    fun stopPreview() {
        active = false
        removeCallbacks(tune)
        video.player = null
        player?.release()
        player = null
        video.visibility = INVISIBLE
        logo.visibility = VISIBLE
    }
}

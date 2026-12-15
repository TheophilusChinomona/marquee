package com.orca.iptv

import android.content.Context
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView

/** Keep only visible thumbnails mounted, including on shows with hundreds of episodes. */
internal class EpisodeDrawer(
    context: Context,
    title: String,
    private val episodes: List<PlayerActivity.QueuedEpisode>,
    private val current: Int,
    private val poster: String,
    private val label: (PlayerActivity.QueuedEpisode) -> String,
    private val select: (Int) -> Unit
) : FrameLayout(context) {
    private fun dp(n: Int) = MarqueeUi.dp(context, n)
    private val manager = LinearLayoutManager(context)
    private val list = RecyclerView(context)
    private val heading = MarqueeUi.text(context, "", 17f, MarqueeUi.SAND, MarqueeUi.medium())

    init {
        visibility = GONE
        setBackgroundColor(0x33000000)
        val caption = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(MarqueeUi.text(context, title, 32f, MarqueeUi.INK, MarqueeUi.display()).apply {
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            })
            episodes.getOrNull(current)?.let {
                addView(MarqueeUi.text(context, "Playing   ·   ${label(it)}", 18f, MarqueeUi.INK))
            }
        }
        addView(caption, LayoutParams(-1, -2, Gravity.BOTTOM).apply {
            leftMargin = dp(42)
            rightMargin = dp(498)
            bottomMargin = dp(42)
        })
        val pane = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(MarqueeUi.BOOTH)
            setPadding(dp(20), dp(24), dp(24), dp(16))
        }
        val header = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        header.addView(MarqueeUi.text(context, "Episodes", 30f, MarqueeUi.INK, MarqueeUi.display()),
            LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(heading)
        pane.addView(header, LinearLayout.LayoutParams(-1, dp(56)))
        list.layoutManager = manager
        list.itemAnimator = null
        list.adapter = object : RecyclerView.Adapter<Row>() {
            override fun getItemCount() = episodes.size
            override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = Row(LinearLayout(context))
            override fun onBindViewHolder(holder: Row, position: Int) = holder.bind(position)
        }
        pane.addView(list, LinearLayout.LayoutParams(-1, 0, 1f))
        addView(pane, LayoutParams(dp(470), -1, Gravity.END))
    }

    fun focusCurrent() {
        val index = current.coerceAtLeast(0)
        manager.scrollToPositionWithOffset(index, dp(104))
        list.post { manager.findViewByPosition(index)?.requestFocus() ?: list.requestFocus() }
    }

    private inner class Row(val row: LinearLayout) : RecyclerView.ViewHolder(row) {
        val still = ImageView(context).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
        val name = MarqueeUi.text(context, "", 18f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        val status = MarqueeUi.text(context, "", 16f, MarqueeUi.SAND)
        init {
            row.layoutParams = RecyclerView.LayoutParams(-1, dp(102)).apply { bottomMargin = dp(6) }
            row.isFocusable = true
            row.isClickable = true
            row.gravity = Gravity.CENTER_VERTICAL
            row.background = MarqueeUi.focusSelector(context, 0, MarqueeUi.VELVET2, 8, 2, MarqueeUi.INK, false)
            row.setPadding(dp(10), 0, dp(10), 0)
            row.addView(still, LinearLayout.LayoutParams(dp(138), dp(78)))
            val copy = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(name)
                addView(status, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(5) })
            }
            row.addView(copy, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(14) })
        }
        fun bind(index: Int) {
            val episode = episodes[index]
            ImageLoader.load(episode.image.ifBlank { poster }, still)
            name.text = label(episode)
            status.text = if (index == current) "●  Playing" else episode.duration
            status.setTextColor(if (index == current) 0xFFFF525B.toInt() else MarqueeUi.SAND)
            status.visibility = if (status.text.isBlank()) GONE else VISIBLE
            row.setOnFocusChangeListener { _, focused ->
                if (focused) heading.text = if (episode.season > 0) "Season ${episode.season}" else "${episodes.size} episodes"
            }
            row.setOnClickListener { select(index) }
        }
    }
}

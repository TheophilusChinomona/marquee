package com.orca.iptv

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.appcompat.widget.AppCompatTextView
import androidx.core.widget.TextViewCompat

internal class BrowseBanner(
    private val context: Context, host: FrameLayout, nav: MarqueeNav, movies: Boolean
) {
    private fun dp(n: Int) = MarqueeUi.dp(context, n)
    private val art = BillboardArt(context)
    private val meta = MarqueeUi.text(context, "", 15f, MarqueeUi.INK, MarqueeUi.medium())
    private val title = AppCompatTextView(context).apply {
        typeface = MarqueeUi.display()
        includeFontPadding = false
        setTextColor(MarqueeUi.INK)
    }
    private val description = MarqueeUi.text(context, "", 18f, 0xffdedede.toInt())
    private val action = if (movies) "OK for details" else "OK for episodes"

    init {
        host.addView(art, -1, -1)
        fun fade(direction: GradientDrawable.Orientation, vararg colors: Int) {
            host.addView(View(context).apply { background = GradientDrawable(direction, colors) }, -1, -1)
        }
        fade(GradientDrawable.Orientation.LEFT_RIGHT, Color.BLACK, Color.BLACK, Color.BLACK, 0xe5000000.toInt(), 0x67000000, 0x21000000, 0)
        fade(GradientDrawable.Orientation.TOP_BOTTOM, 0xed000000.toInt(), 0x53000000, 0, 0x22000000, Color.BLACK)
        val column = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        host.addView(column, FrameLayout.LayoutParams(dp(575), -2).apply {
            marginStart = dp(48)
            topMargin = dp(92)
        })
        val line = LinearLayout(context)
        line.addView(MarqueeUi.text(context, if (movies) "MOVIE" else "SERIES", 14f,
            0xffff3741.toInt(), MarqueeUi.medium()).apply { letterSpacing = .15f })
        line.addView(meta, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(20) })
        column.addView(line)
        column.addView(title, LinearLayout.LayoutParams(-1, dp(48)).apply { topMargin = dp(8) })
        TextViewCompat.setAutoSizeTextTypeUniformWithConfiguration(title, 22, 38, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
        title.gravity = android.view.Gravity.CENTER_VERTICAL
        description.setLineSpacing(dp(2).toFloat(), 1f)
        column.addView(description, LinearLayout.LayoutParams(dp(540), -2).apply { topMargin = dp(8) })
        for (view in listOf(meta, title, description)) {
            view.maxLines = if (view == description) 2 else 1
            view.ellipsize = TextUtils.TruncateAt.END
        }
        host.addView(nav, -1, dp(72))
    }

    fun clear(label: String) {
        art.tag = null
        art.setImageDrawable(null)
        title.text = label
        meta.text = ""
        description.text = ""
    }

    fun show(item: XtreamClient.Stream) {
        val info = item.summary
        title.text = Catalog.displayName(item.name).removeSuffix(" (${info.year})")
        val stars = ratingText(info.rating)?.let { "★ $it" }.orEmpty()
        meta.text = listOf(info.year, stars, info.genre).filter(String::isNotBlank).joinToString("    ·    ")
        description.text = info.plot.ifBlank { "$action     ·     Hold OK to change My List" }
        ImageLoader.load(info.backdrop.ifBlank { item.icon }, art, item.icon)
    }
}

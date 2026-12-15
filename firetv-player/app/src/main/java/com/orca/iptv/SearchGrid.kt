package com.orca.iptv

import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView

internal class SearchGridAdapter(
    private val onClick: (SearchResult) -> Unit,
    private val onLongClick: (SearchResult) -> Unit,
    private val onFocus: (Int) -> Unit
) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    private var rows = emptyList<SearchResult>()
    private var favorites = emptySet<String>()

    fun submit(items: List<SearchResult>) {
        if (items == rows) return
        val oldCount = itemCount
        val append = rows.isNotEmpty() && items.size > rows.size && items.take(rows.size) == rows
        rows = items
        heading = rows.indexOfFirst { Online.isOnline(it.item.id) }.takeIf { it > 0 } ?: -1
        if (append) notifyItemRangeInserted(oldCount, itemCount - oldCount) else notifyDataSetChanged()
    }

    fun updateFavorites(keys: Set<String>) {
        if (favorites == keys) return
        favorites = keys
        notifyItemRangeChanged(0, itemCount, "favorites")
    }

    private var heading = -1
    fun isHeading(position: Int) = position >= 0 && position == heading
    private fun row(position: Int) = rows[if (heading >= 0 && position > heading) position - 1 else position]
    override fun getItemViewType(position: Int) = if (isHeading(position)) 1 else 0
    override fun getItemCount() = rows.size + if (heading >= 0) 1 else 0
    override fun onCreateViewHolder(parent: ViewGroup, type: Int): RecyclerView.ViewHolder {
        val context = parent.context
        fun dp(value: Int) = MarqueeUi.dp(context, value)
        if (type == 1) {
            val title = MarqueeUi.text(context, "Online sources", 19f, MarqueeUi.INK, MarqueeUi.medium())
            title.setPadding(dp(8), dp(12), 0, dp(6))
            return object : RecyclerView.ViewHolder(title) {}
        }
        val root = LinearLayout(context).apply {
            layoutParams = RecyclerView.LayoutParams(-1, -2)
            orientation = LinearLayout.VERTICAL
            isFocusable = true
            setPadding(dp(4), dp(3), dp(4), dp(4))
        }
        val frame = FrameLayout(context).apply {
            setPadding(dp(4), dp(4), dp(4), dp(4))
        }
        val art = ImageView(context).apply {
            background = MarqueeUi.fill(context, MarqueeUi.VELVET, 5)
            clipToOutline = true
        }
        frame.addView(art, FrameLayout.LayoutParams(-1, -1))
        val fallback = MarqueeUi.text(context, "", 16f, MarqueeUi.INK, MarqueeUi.display()).apply {
            gravity = Gravity.CENTER
            maxLines = 4
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(6), dp(4), dp(6), dp(22))
        }
        frame.addView(fallback, FrameLayout.LayoutParams(-1, -1))
        val tag = MarqueeUi.text(context, "", 11f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            gravity = Gravity.CENTER
            setPadding(dp(6), 0, dp(6), 0)
        }
        frame.addView(tag, FrameLayout.LayoutParams(-2, dp(20), Gravity.BOTTOM or Gravity.START).apply {
            bottomMargin = dp(4)
            marginStart = dp(4)
        })
        root.addView(frame, LinearLayout.LayoutParams(-1, dp(136)))
        val name = MarqueeUi.text(context, "", 14f, MarqueeUi.SAND, MarqueeUi.medium()).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(4), dp(3), dp(3), 0)
        }
        root.addView(name, LinearLayout.LayoutParams(-1, dp(38)))
        return Holder(root, frame, art, tag, name, fallback)
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int, payloads: MutableList<Any>) {
        if (payloads.isEmpty()) onBindViewHolder(holder, position)
        else if (holder is Holder) holder.label(row(position))
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        if (holder !is Holder) return
        val result = row(position)
        val channel = result.mode == MODE_LIVE
        holder.label(result)
        holder.art.scaleType = if (channel) ImageView.ScaleType.FIT_CENTER else ImageView.ScaleType.CENTER_CROP
        val online = Online.isOnline(result.item.id)
        val year = YEAR.find(result.item.name)?.groupValues?.get(1)
        val missing = online && result.item.icon.isBlank()
        holder.fallback.visibility = if (missing) View.VISIBLE else View.GONE
        if (missing) {
            holder.fallback.text = Catalog.displayName(result.item.name)
            holder.fallback.background = android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(0xff53202d.toInt(), 0xff17141a.toInt())
            ).apply { cornerRadius = MarqueeUi.dp(holder.itemView.context, 5).toFloat() }
        }
        holder.tag.text = when {
            channel -> "LIVE TV"
            online -> if (year != null) "ONLINE  $year" else "ONLINE"
            result.mode == MODE_SERIES -> "SERIES"
            else -> ""
        }
        holder.tag.visibility = if (holder.tag.text.isEmpty()) View.GONE else View.VISIBLE
        holder.tag.background = MarqueeUi.fill(holder.itemView.context,
            if (channel) MarqueeUi.BULB else 0xe6000000.toInt(), 3)
        ImageLoader.load(result.item.icon, holder.art)
        holder.itemView.setOnClickListener { onClick(result) }
        holder.itemView.setOnLongClickListener { onLongClick(result); true }
        holder.paint(holder.itemView.isFocused)
    }

    override fun onViewRecycled(holder: RecyclerView.ViewHolder) {
        if (holder !is Holder) return
        holder.art.tag = null
        holder.art.setImageDrawable(null)
    }

    inner class Holder(root: View, private val frame: FrameLayout, val art: ImageView,
                       val tag: TextView, private val name: TextView, val fallback: TextView) : RecyclerView.ViewHolder(root) {
        private val ring = MarqueeUi.fill(root.context, 0, 8, 3, MarqueeUi.INK)
        init {
            root.setOnFocusChangeListener { _, focused ->
                paint(focused)
                if (focused && bindingAdapterPosition >= 0) onFocus(bindingAdapterPosition)
            }
        }
        fun paint(focused: Boolean) {
            frame.background = if (focused) ring else null
            name.setTextColor(if (focused) MarqueeUi.INK else MarqueeUi.SAND)
        }
        fun label(result: SearchResult) {
            val raw = result.item.name
            val title = if (result.mode == MODE_LIVE) channelLabel(raw)
                else Catalog.displayName(raw) + (YEAR.find(raw)?.let { " (${it.groupValues[1]})" } ?: "")
            name.text = if ("${result.mode}:${result.item.id}" in favorites) "★ $title" else title
        }
    }
    private companion object {
        val YEAR = Regex(" - ((?:19|20)[0-9]{2})(?= +\\[|$)")
    }
}

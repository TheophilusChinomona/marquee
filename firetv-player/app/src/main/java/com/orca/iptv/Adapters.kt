package com.orca.iptv

import android.content.Context
import android.graphics.Color
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView

internal class CategoryAdapter(
    private val onClick: (XtreamClient.Category) -> Unit
) : RecyclerView.Adapter<CategoryAdapter.Holder>() {
    private var items = emptyList<XtreamClient.Category>()
    private var selected: String? = null
    private var showPrefix = true

    fun submit(categories: List<XtreamClient.Category>, active: String?, filtered: Boolean) {
        items = categories
        selected = active
        showPrefix = !filtered
        notifyDataSetChanged()
    }

    fun activeIndex() = items.indexOfFirst { it.id == selected }.coerceAtLeast(0)
    override fun getItemCount() = items.size
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val context = parent.context
        val text = MarqueeUi.text(context, "", 18f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            layoutParams = RecyclerView.LayoutParams(-1, MarqueeUi.dp(context, 52))
            gravity = Gravity.CENTER_VERTICAL
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            isFocusable = true
            setPadding(MarqueeUi.dp(context, 14), 0, MarqueeUi.dp(context, 10), 0)
            background = MarqueeUi.focusSelector(context, Color.TRANSPARENT, MarqueeUi.INK, 7)
            setTextColor(MarqueeUi.textColors(MarqueeUi.SAND, MarqueeUi.GROUND, MarqueeUi.INK))
        }
        return Holder(text)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val category = items[position]
        val label = CategoryNames.parse(category.name)
        holder.text.apply {
            isSelected = category.id == selected
            text = (if (isSelected) "✓   " else "") + if (showPrefix) label.line else label.shelf
            setOnClickListener { onClick(category) }
        }
    }

    class Holder(val text: TextView) : RecyclerView.ViewHolder(text)
}

internal class StreamAdapter(
    private val onFocus: (XtreamClient.Stream, Int) -> Unit,
    private val onClick: (XtreamClient.Stream) -> Unit,
    private val onLongClick: (XtreamClient.Stream) -> Unit
) : RecyclerView.Adapter<StreamAdapter.Holder>() {
    private var items = emptyList<XtreamClient.Stream>()
    private var favorites = emptySet<String>()
    private var history = emptyMap<String, HistoryEntry>()

    fun submit(streams: List<XtreamClient.Stream>) {
        items = streams
        notifyDataSetChanged()
    }

    fun refresh(saved: Set<String>, watched: Map<String, HistoryEntry>) {
        favorites = saved
        history = watched
        notifyItemRangeChanged(0, itemCount, "state")
    }

    override fun getItemCount() = items.size
    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = Holder(parent.context)

    override fun onViewRecycled(holder: Holder) {
        holder.art.tag = null
        holder.art.setImageDrawable(null)
        super.onViewRecycled(holder)
    }
    override fun onBindViewHolder(holder: Holder, position: Int, payloads: MutableList<Any>) {
        if (payloads.isEmpty()) onBindViewHolder(holder, position)
        else holder.updateState(items[position])
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val stream = items[position]
        holder.name.text = Catalog.displayName(stream.name)
        holder.itemView.contentDescription = holder.name.text
        ImageLoader.load(stream.icon, holder.art, placeholder = 0)
        holder.updateState(stream)
        holder.itemView.setOnClickListener { onClick(stream) }
        holder.itemView.setOnLongClickListener { onLongClick(stream); true }
        holder.itemView.setOnFocusChangeListener { _, focused ->
            holder.applyFocus(focused)
            val index = holder.bindingAdapterPosition
            if (focused && index != RecyclerView.NO_POSITION) onFocus(stream, index)
        }
        holder.applyFocus(holder.itemView.isFocused)
    }

    inner class Holder(context: Context) : RecyclerView.ViewHolder(FrameLayout(context)) {
        private fun dp(value: Int) = MarqueeUi.dp(itemView.context, value)
        private val poster = FrameLayout(context)
        private val ring = MarqueeUi.fill(context, Color.TRANSPARENT, 8, 3, MarqueeUi.INK)
        val art = ImageView(context).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
        private val saved = MarqueeUi.badge(context, "✓", fill = true).apply { setPadding(0, 0, 0, 0) }
        private val progress = MarqueeUi.progress(context, 0f)
        val name = MarqueeUi.text(context, "", 18f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            gravity = Gravity.CENTER
            maxLines = 6
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(8), 0, dp(8), 0)
            background = MarqueeUi.fill(context, MarqueeUi.VELVET, 6)
        }

        init {
            (itemView as FrameLayout).apply {
                isFocusable = true
                isFocusableInTouchMode = true
                // Keep one complete row inside the TV safe area, including the focus ring.
                layoutParams = RecyclerView.LayoutParams(-1, -1)
                setPadding(dp(15), 0, dp(15), 0)
                addView(poster, FrameLayout.LayoutParams(-1, -1))
            }
            poster.setPadding(dp(4), dp(4), dp(4), dp(4))
            // The title remains visible under missing or pending artwork.
            poster.addView(name, FrameLayout.LayoutParams(-1, -1))
            art.outlineProvider = object : android.view.ViewOutlineProvider() {
                override fun getOutline(view: View, outline: android.graphics.Outline) {
                    outline.setRoundRect(0, 0, view.width, view.height, dp(6).toFloat())
                }
            }
            art.clipToOutline = true
            poster.addView(art, FrameLayout.LayoutParams(-1, -1))
            poster.addView(saved, FrameLayout.LayoutParams(dp(28), dp(25), Gravity.TOP or Gravity.END).apply {
                topMargin = dp(6)
                marginEnd = dp(6)
            })
            poster.addView(progress, FrameLayout.LayoutParams(-1, dp(7), Gravity.BOTTOM))
        }

        fun updateState(item: XtreamClient.Stream) {
            saved.visibility = if (item.id in favorites) View.VISIBLE else View.GONE
            val fraction = history[item.id]?.progress ?: 0f
            progress.visibility = if (fraction > 0f) View.VISIBLE else View.GONE
            progress.progress = (fraction * progress.max).toInt()
        }

        fun applyFocus(focused: Boolean) {
            poster.background = if (focused) ring else null
            name.setTextColor(if (focused) MarqueeUi.INK else MarqueeUi.SAND)
        }
    }
}

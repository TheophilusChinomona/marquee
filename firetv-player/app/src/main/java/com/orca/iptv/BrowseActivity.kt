package com.orca.iptv

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.text.TextUtils
import android.view.*
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.doOnNextLayout
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.withPermit

class BrowseActivity : AppCompatActivity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var request: Job? = null
    private var enrichment: Job? = null
    private val previewSlot = kotlinx.coroutines.sync.Semaphore(1)
    private var movingRow = false
    private lateinit var client: XtreamClient
    private val mode by lazy { intent.getIntExtra(EXTRA_MODE, MODE_LIVE) }
    private val movies get() = mode == MODE_VOD
    private val section get() = if (movies) "Movies" else "Series"
    private lateinit var nav: MarqueeNav
    private lateinit var grid: RecyclerView
    private lateinit var drawer: View
    private lateinit var categories: RecyclerView
    private lateinit var categoryButton: TextView
    private lateinit var sort: TextView
    private lateinit var heading: TextView
    private lateinit var count: TextView
    private lateinit var status: TextView
    private lateinit var banner: BrowseBanner
    private val shelves = CategoryAdapter {
        closeDrawer()
        if (it != category || titles.isEmpty()) loadTitles(it) else focusTitle()
    }
    private val cards = StreamAdapter(::preview, ::open, ::toggleFavorite)
    private var all = emptyList<XtreamClient.Category>()
    private var category: XtreamClient.Category? = null
    private var titles = emptyList<XtreamClient.Stream>()
    private var focused: XtreamClient.Stream? = null
    private var index = 0
    private var alphabetical = false
    private var language = CategoryLabel.ALL
    private var watched = emptyMap<String, HistoryEntry>()
    private fun dp(n: Int) = MarqueeUi.dp(this, n)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (mode == MODE_LIVE) {
            startActivity(LiveGuideActivity.intent(this))
            finish()
            return
        }
        val creds = Prefs.load(this) ?: return finish()
        client = XtreamClient(creds.server, creds.user, creds.pass)
        setContentView(R.layout.activity_browse)
        val active = section.lowercase()
        nav = MarqueeNav(this, active) { if (it != active) MarqueeNav.navigate(this, it) }
        banner = BrowseBanner(this, findViewById(R.id.billboard), nav, movies)
        status = findViewById(R.id.status)
        status.background = MarqueeUi.focusSelector(this, MarqueeUi.VELVET, MarqueeUi.INK, 6)
        status.setTextColor(MarqueeUi.textColors(MarqueeUi.INK, Color.BLACK))
        grid = findViewById(R.id.streams)
        grid.layoutManager = GridLayoutManager(this, COLUMNS)
        grid.adapter = cards
        grid.itemAnimator = null
        drawer = findViewById(R.id.categoryOverlay)
        categories = findViewById(R.id.categories)
        categories.layoutManager = LinearLayoutManager(this)
        categories.adapter = shelves
        findViewById<TextView>(R.id.categoryHeading).text = if (movies) "Movie categories" else "Series categories"
        heading = MarqueeUi.text(this, section, 24f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        count = MarqueeUi.text(this, "", 16f, MarqueeUi.SAND, MarqueeUi.body())
        categoryButton = button("Categories  ▾") { openDrawer() }
        sort = button("Sort   ·   Default") {
            alphabetical = !alphabetical
            sort.text = if (alphabetical) "Sort   ·   A–Z" else "Sort   ·   Default"
            displayTitles()
        }
        findViewById<LinearLayout>(R.id.browseToolbar).apply {
            addView(heading, LinearLayout.LayoutParams(0, -2, 1f))
            addView(count, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(10) })
            addView(categoryButton)
            addView(sort)
        }
        categoryButton.requestFocus()
        loadCategories()
    }

    private fun button(label: String, click: () -> Unit) =
        MarqueeUi.text(this, label, 16f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            layoutParams = LinearLayout.LayoutParams(-2, dp(38)).apply { marginStart = dp(16) }
            gravity = Gravity.CENTER
            isFocusable = true
            background = MarqueeUi.focusSelector(context, MarqueeUi.VELVET2, MarqueeUi.INK, 6)
            setTextColor(MarqueeUi.textColors(MarqueeUi.INK, Color.BLACK, 0xffff6267.toInt()))
            setPadding(dp(18), 0, dp(18), 0)
            setOnClickListener { click() }
        }

    private fun loadCategories() {
        loading()
        request = scope.launch {
            all = withContext(Dispatchers.IO) {
                runCatching { client.categories(if (movies) "get_vod_categories" else "get_series_categories") }
            }.getOrElse { return@launch message("Couldn’t load categories. Press OK to retry.", ::loadCategories) }
            val selected = all.find { it.id == intent.getStringExtra(EXTRA_CATEGORY) }
                ?: all.firstOrNull() ?: return@launch message("No categories. Press OK to refresh.", ::loadCategories)
            val chips = all.map { CategoryNames.parse(it.name).chip }.distinct()
                .filter { it != CategoryLabel.ALL }.sortedBy(CategoryNames::sortKey)
            findViewById<View>(R.id.languages).visibility = if (chips.isEmpty()) View.GONE else View.VISIBLE
            val row = findViewById<LinearLayout>(R.id.chipRow)
            for (chip in listOf(CategoryLabel.ALL) + chips) {
                row.addView(button(chip) { filter(chip) }.apply {
                    if (row.childCount == 0) (layoutParams as LinearLayout.LayoutParams).marginStart = 0
                })
            }
            categoryButton.isEnabled = true
            loadTitles(selected)
        }
    }

    private fun filter(chip: String) {
        language = chip
        val row = findViewById<LinearLayout>(R.id.chipRow)
        for (i in 0 until row.childCount) {
            val child = row.getChildAt(i) as TextView
            child.isSelected = child.text == chip
        }
        val filtered = chip != CategoryLabel.ALL
        val list = if (filtered) all.filter { CategoryNames.parse(it.name).chip == chip } else all
        shelves.submit(list, category?.id, filtered)
        categories.scrollToPosition(shelves.activeIndex())
    }

    private fun openDrawer() {
        if (all.isEmpty()) return
        findViewById<ViewGroup>(R.id.libraryContent).descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        drawer.visibility = View.VISIBLE
        filter(language)
        categories.doOnNextLayout { categories.layoutManager?.findViewByPosition(shelves.activeIndex())?.requestFocus() }
    }

    private fun closeDrawer() {
        drawer.visibility = View.GONE
        findViewById<ViewGroup>(R.id.libraryContent).descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
        categoryButton.requestFocus()
    }

    override fun onBackPressed() {
        if (::drawer.isInitialized && drawer.isShown) closeDrawer() else super.onBackPressed()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (::drawer.isInitialized && event.action == KeyEvent.ACTION_DOWN) {
            if (event.keyCode == KeyEvent.KEYCODE_MENU) {
                if (event.repeatCount == 0) {
                    if (drawer.isShown) closeDrawer() else openDrawer()
                }
                return true
            }
            if (drawer.isShown && categories.hasFocus() && event.keyCode == KeyEvent.KEYCODE_DPAD_UP &&
                categories.findFocus()?.let { categories.getChildAdapterPosition(it) } == 0) {
                val row = findViewById<LinearLayout>(R.id.chipRow)
                for (i in 0 until row.childCount) {
                    val child = row.getChildAt(i)
                    if (child.isSelected) return child.requestFocus()
                }
            }
            if (!drawer.isShown) {
                if (movingRow && event.keyCode in KeyEvent.KEYCODE_DPAD_UP..KeyEvent.KEYCODE_DPAD_CENTER) return true
                val toolbar = categoryButton.isFocused || sort.isFocused
                when (event.keyCode) {
                    KeyEvent.KEYCODE_DPAD_UP -> {
                        if (toolbar) return nav.focusActiveTab()
                        if (status.isFocused || (grid.hasFocus() && index < COLUMNS)) {
                            if (event.repeatCount == 0) categoryButton.requestFocus()
                            return true
                        }
                        if (grid.hasFocus()) return moveRow(false)
                    }
                    KeyEvent.KEYCODE_DPAD_DOWN -> {
                        if (nav.hasFocus()) return categoryButton.requestFocus()
                        if (toolbar) { focusTitle(); return true }
                        if (grid.hasFocus()) return moveRow(true)
                    }
                    KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                        if (movies && grid.hasFocus()) {
                            if (event.repeatCount == 0) focused?.let {
                                startActivity(PlayerActivity.intent(this, client.vodUrl(it.id, it.ext), it.name,
                                    it.id, mode, it.icon, category?.id.orEmpty(), it.ext,
                                    startPositionMs = watched[it.id]?.positionMs ?: 0L))
                            }
                            return true
                        }
                    }
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    // A row may be entirely off screen. Park focus on the grid while its children
    // are recycled so Android never chooses the first nav tab as a fallback.
    private fun moveRow(down: Boolean): Boolean {
        val target = adjacentRow(index, cards.itemCount, COLUMNS, down)
        if (target == index) return true
        val layout = grid.layoutManager as GridLayoutManager
        movingRow = true
        grid.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        grid.requestFocus()
        layout.scrollToPositionWithOffset(target, 0)
        grid.doOnNextLayout {
            grid.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
            movingRow = false
            if (!drawer.isShown) {
                val view = layout.findViewByPosition(target) ?: grid.getChildAt(0)
                view?.requestFocus()
            }
        }
        return true
    }

    private fun loading() {
        enrichment?.cancel()
        status.visibility = View.GONE
        findViewById<View>(R.id.progress).visibility = View.VISIBLE
        sort.isEnabled = false
        count.text = ""
        focused = null
        titles = emptyList()
        cards.submit(titles)
        banner.clear(heading.text.toString())
    }

    private fun message(label: String, action: () -> Unit) {
        findViewById<View>(R.id.progress).visibility = View.GONE
        status.text = label
        status.visibility = View.VISIBLE
        status.isFocusable = true
        status.setOnClickListener { action() }
        if (!drawer.isShown) status.requestFocus()
    }

    private fun loadTitles(shelf: XtreamClient.Category) {
        request?.cancel()
        category = shelf
        heading.text = CategoryNames.parse(shelf.name).shelf
        loading()
        request = scope.launch {
            titles = withContext(Dispatchers.IO) {
                runCatching { if (movies) client.streams("get_vod_streams", shelf.id) else client.series(shelf.id) }
            }.getOrElse { return@launch message("Couldn’t load titles. Press OK to retry.") { loadTitles(shelf) } }
            if (titles.isEmpty()) return@launch message("No titles here. Choose another category.", ::openDrawer)
            findViewById<View>(R.id.progress).visibility = View.GONE
            sort.isEnabled = true
            displayTitles()
        }
    }

    private fun displayTitles() {
        if (titles.isEmpty()) return
        val list = if (alphabetical) titles.sortedBy { Catalog.displayName(it.name).lowercase() } else titles
        cards.submit(list)
        preview(list.first(), 0)
        (grid.layoutManager as GridLayoutManager).scrollToPositionWithOffset(0, 0)
        grid.doOnNextLayout { if (!drawer.isShown && !nav.hasFocus()) focusTitle() }
    }

    private fun focusTitle() {
        if (status.isShown) status.requestFocus()
        else grid.layoutManager?.findViewByPosition(index)?.requestFocus()
    }

    private fun preview(item: XtreamClient.Stream, position: Int) {
        index = position
        count.text = "${position + 1} of ${titles.size}"
        if (focused != item) {
            focused = item
            banner.show(item)
            enrichment?.cancel()
            enrichment = scope.launch {
                // Skip transient selections and share the result with the detail screen.
                delay(if (movies) 350L else 650L)
                val info = item.summary
                if (movies && info.plot.isNotBlank() && info.backdrop.isNotBlank()) return@launch
                val extra = previewSlot.withPermit {
                    withContext(Dispatchers.IO) {
                        runCatching {
                            if (movies) client.movieDetails(item.id).let {
                                XtreamClient.Summary(it.backdrop, it.plot, it.genre, it.releaseDate.take(4), it.rating)
                            } else client.seriesDetails(item.id).let {
                                XtreamClient.Summary(it.backdrop, it.plot, it.genre, it.releaseDate.take(4), it.rating)
                            }
                        }.getOrNull()
                    }
                } ?: return@launch
                if (focused != item) return@launch
                banner.show(item.copy(summary = XtreamClient.Summary(
                    info.backdrop.ifBlank { extra.backdrop.takeIf { it.startsWith("http") }.orEmpty() },
                    info.plot.ifBlank { extra.plot }, info.genre.ifBlank { extra.genre },
                    info.year.ifBlank { extra.year }, ratingText(info.rating) ?: extra.rating
                )))
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (!::nav.isInitialized) return
        nav.refreshProfile()
        refreshState()
    }

    private fun refreshState() {
        val profile = ProfileStore.activeId(this)
        watched = HistoryStore.all(this, profile).filter { it.mode == mode }
            .associateBy { it.seriesId.ifBlank { it.id } }
        val saved = FavoriteStore.all(this, profile).filter { it.mode == mode }.map { it.id }.toSet()
        cards.refresh(saved, watched)
    }

    private fun toggleFavorite(item: XtreamClient.Stream) {
        val added = FavoriteStore.toggle(this, ProfileStore.activeId(this),
            Catalog.Item(item.id, item.name, category?.id.orEmpty(), item.icon, item.ext), mode)
        refreshState()
        Toast.makeText(this, if (added) "Added to My List" else "Removed from My List", Toast.LENGTH_SHORT).show()
    }

    private fun open(item: XtreamClient.Stream) {
        startActivity(if (movies) DetailActivity.intent(this, item.id, item.name, item.icon,
            item.ext, mode, category?.id.orEmpty()) else SeriesActivity.intent(this, item.id, item.name))
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val COLUMNS = 5
        private const val EXTRA_MODE = "mode"
        private const val EXTRA_CATEGORY = "category"

        fun intent(context: Context, mode: Int, categoryId: String): Intent =
            Intent(context, BrowseActivity::class.java)
                .putExtra(EXTRA_MODE, mode)
                .putExtra(EXTRA_CATEGORY, categoryId)
    }
}

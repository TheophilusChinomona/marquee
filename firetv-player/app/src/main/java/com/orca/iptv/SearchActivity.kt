package com.orca.iptv

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.KeyEvent
import android.text.TextUtils
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class SearchActivity : AppCompatActivity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var client: XtreamClient
    private lateinit var queryView: TextView
    private lateinit var header: TextView
    private lateinit var resultsView: RecyclerView
    private lateinit var status: TextView
    private lateinit var progress: ProgressBar
    private lateinit var nav: MarqueeNav
    private lateinit var keypad: LinearLayout
    private lateinit var filters: LinearLayout
    private lateinit var empty: TextView
    private var lastKey: View? = null
    private var position = 0
    private var selected = 0
    private var localJob: Job? = null
    private lateinit var recentRow: LinearLayout
    private val adapter = SearchGridAdapter(
        onClick = { result -> open(result) },
        onLongClick = { result -> toggleFavorite(result) },
        onFocus = { position = it }
    )
    private val gridColumns = 5
    private var query = ""
    private var catalogReady = false
    private var refreshing = false
    private var renderToken = 0
    private var lastSections: List<Pair<String, List<SearchResult>>> = emptyList()
    private var onlineHits: List<SearchResult> = emptyList()
    private var onlinePending = false
    private var onlineJob: Job? = null
    @Volatile
    private var index: SearchIndex? = null
    private data class SearchIndex(
        val vod: List<SearchHit>,
        val series: List<SearchHit>,
        val live: List<SearchHit>,
        val source: List<Catalog.Item>,
        val seriesSource: List<Catalog.Item>,
        val liveSource: List<Catalog.Item>
    )

    private data class SearchHit(
        val item: Catalog.Item,
        val mode: Int,
        val index: Int,
        val length: Int,
        val name: String
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val creds = Prefs.load(this) ?: run {
            finish()
            return
        }
        client = XtreamClient(creds.server, creds.user, creds.pass)
        buildUi()
        loadCatalog()
        refreshIfStale()
    }

    private fun buildUi() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(MarqueeUi.GROUND)
        }

        nav = MarqueeNav(this, "search") { tab ->
            if (tab != "search") MarqueeNav.navigate(this, tab)
        }
        root.addView(nav, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            dp(80)
        ))

        val body = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            clipChildren = false
        }
        root.addView(body, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            0,
            1f
        ))

        val left = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(40), dp(13), dp(16), dp(10))
        }
        body.addView(left, LinearLayout.LayoutParams(dp(357), -1))
        queryView = MarqueeUi.text(this, "", 23f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            gravity = Gravity.CENTER_VERTICAL
            setSingleLine()
            ellipsize = TextUtils.TruncateAt.START
            setPadding(dp(12), 0, dp(12), 0)
            background = MarqueeUi.fill(context, MarqueeUi.VELVET, 7)
        }
        left.addView(queryView, LinearLayout.LayoutParams(-1, dp(49)))
        left.addView(View(this).apply { setBackgroundColor(MarqueeUi.BULB) },
            LinearLayout.LayoutParams(-1, dp(2)))
        keypad = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        left.addView(keypad, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(11) })
        for (letters in "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890".chunked(6)) {
            val row = LinearLayout(this)
            letters.forEach { letter ->
                row.addView(button(letter.toString(), 20f) { setQuery(query + letter.lowercaseChar()) },
                    keyParams(1f))
            }
            keypad.addView(row)
        }
        val actions = LinearLayout(this)
        actions.addView(button("Space") { if (query.isNotEmpty() && !query.endsWith(' ')) setQuery("$query ") }, keyParams(1.25f))
        actions.addView(button("⌫", 21f) { setQuery(query.dropLast(1)) }.apply {
            contentDescription = "Delete"
            setOnLongClickListener { setQuery(""); true }
        }, keyParams(.85f))
        actions.addView(button("Clear") { setQuery("") }, keyParams(1f))
        actions.addView(button("Results  ›") { jumpToResults() }, keyParams(1.6f))
        keypad.addView(actions)
        recentRow = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        left.addView(HorizontalScrollView(this).apply {
            isFocusable = false
            isHorizontalScrollBarEnabled = false
            addView(recentRow)
        }, LinearLayout.LayoutParams(-1, dp(39)).apply { topMargin = dp(7) })

        val right = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(13), dp(34), 0)
        }
        body.addView(right, LinearLayout.LayoutParams(0, -1, 1f))
        val heading = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        header = MarqueeUi.text(this, "", 23f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        heading.addView(header, LinearLayout.LayoutParams(0, -2, 1f))
        status = MarqueeUi.text(this, "", 14f, MarqueeUi.SAND).apply {
            maxLines = 1
            maxWidth = dp(238)
            ellipsize = TextUtils.TruncateAt.END
        }
        heading.addView(status)
        progress = ProgressBar(this)
        heading.addView(progress, LinearLayout.LayoutParams(dp(22), dp(22)))
        right.addView(heading, LinearLayout.LayoutParams(-1, dp(32)).apply {
            marginStart = dp(8)
            marginEnd = dp(8)
        })
        filters = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        (listOf("All", "Movies", "Series", "Live TV") +
            if (Prefs.onlineEnabled(this)) listOf("Online") else emptyList()).forEachIndexed { i, label ->
            val chip = button(label) {
                if (selected != i) {
                    val previous = selected
                    selected = i
                    if (i == 3) {
                        onlineJob?.cancel()
                        onlinePending = false
                    }
                    updateFilters()
                    if (catalogReady) {
                        if (query.isBlank()) renderTrending()
                        else if (previous == 3) render() else renderRows(query.trim())
                    }
                } else jumpToResults()
            }
            chip.setPadding(dp(18), 0, dp(18), 0)
            filters.addView(chip, LinearLayout.LayoutParams(-2, dp(32)).apply { marginStart = dp(8) })
        }
        updateFilters()
        right.addView(filters, LinearLayout.LayoutParams(-1, dp(45)))
        resultsView = RecyclerView(this).apply {
            layoutManager = GridLayoutManager(this@SearchActivity, gridColumns).apply {
                spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
                    override fun getSpanSize(position: Int) =
                        if (this@SearchActivity.adapter.isHeading(position)) gridColumns else 1
                }
            }
            adapter = this@SearchActivity.adapter
            itemAnimator = null
            overScrollMode = View.OVER_SCROLL_NEVER
        }
        right.addView(resultsView, LinearLayout.LayoutParams(-1, 0, 1f))
        empty = MarqueeUi.text(this, "", 18f, MarqueeUi.SAND).apply {
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        right.addView(empty, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
        header.text = "Explore"
        updateQueryView()
        firstKey().requestFocus()
    }

    private fun firstKey() = (keypad.getChildAt(0) as LinearLayout).getChildAt(0)

    private fun keyParams(weight: Float) = LinearLayout.LayoutParams(0, dp(40), weight).apply {
        setMargins(dp(2), dp(3), dp(2), dp(3))
    }

    private fun button(label: String, size: Float = 16f, click: () -> Unit) =
        MarqueeUi.text(this, label, size, MarqueeUi.INK, MarqueeUi.medium()).apply {
            gravity = Gravity.CENTER
            isFocusable = true
            maxLines = 1
            background = MarqueeUi.focusSelector(context, MarqueeUi.VELVET, MarqueeUi.INK, 6)
            setTextColor(MarqueeUi.textColors(MarqueeUi.INK, MarqueeUi.GROUND))
            setOnClickListener { click() }
        }

    private fun updateFilters() {
        for (i in 0 until filters.childCount) {
            filters.getChildAt(i).background = MarqueeUi.focusSelector(this,
                if (i == selected) MarqueeUi.BULB else MarqueeUi.VELVET, MarqueeUi.INK, 6)
        }
    }

    private fun jumpToResults() {
        if (adapter.itemCount == 0) filters.getChildAt(selected).requestFocus()
        else {
            val layout = resultsView.layoutManager as GridLayoutManager
            val start = layout.findFirstCompletelyVisibleItemPosition().coerceAtLeast(0)
            layout.findViewByPosition(if (adapter.isHeading(start)) start + 1 else start)?.requestFocus()
        }
    }

    private fun group(index: Int) = (resultsView.layoutManager as GridLayoutManager)
        .spanSizeLookup.getSpanGroupIndex(index, gridColumns)

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_DOWN && ::keypad.isInitialized) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_DEL -> { setQuery(query.dropLast(1)); return true }
                KeyEvent.KEYCODE_SEARCH -> { jumpToResults(); return true }
                KeyEvent.KEYCODE_DPAD_DOWN -> {
                    if (nav.hasFocus()) return firstKey().requestFocus()
                    if (filters.hasFocus()) { jumpToResults(); return true }
                    if (resultsView.hasFocus() && adapter.itemCount > 0 && group(position) == group(adapter.itemCount - 1)) return true
                }
                KeyEvent.KEYCODE_DPAD_UP -> {
                    if (filters.hasFocus()) return nav.focusActiveTab()
                    if (resultsView.hasFocus() && group(position) == 0) return filters.getChildAt(selected).requestFocus()
                }
                KeyEvent.KEYCODE_DPAD_LEFT -> if (resultsView.hasFocus() && (position == 0 || group(position) != group(position - 1)))
                    return lastKey?.requestFocus() ?: firstKey().requestFocus()
                KeyEvent.KEYCODE_DPAD_RIGHT -> if (keypad.hasFocus()) {
                    val key = currentFocus
                    val row = key?.parent as? LinearLayout
                    if (row != null && row.indexOfChild(key) == row.childCount - 1) {
                        lastKey = key
                        jumpToResults()
                        return true
                    }
                }
                else -> {
                    val c = event.unicodeChar.toChar()
                    if (c.isLetterOrDigit() || c == ' ') {
                        setQuery(query + c.lowercaseChar())
                        return true
                    }
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun loadCatalog() {
        progress.visibility = View.VISIBLE
        scope.launch {
            withContext(Dispatchers.IO) { Catalog.ensureSearch(applicationContext) }
            catalogReady = true
            progress.visibility = View.GONE
            render()
            // Prepare the search index while the screen sits idle, so the first
            // letter typed does not have to wait for 58k titles to be normalised.
            withContext(Dispatchers.Default) { ensureIndex() }
        }
    }

    /**
     * Titles the provider added after this app was built only appear once the
     * catalogue is refreshed. It runs behind the UI: searching keeps working against
     * the previous copy while the download happens.
     */
    private fun refreshIfStale() {
        if (refreshing || !CatalogSync.isStale(this)) return
        refreshing = true
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                CatalogSync.refresh(
                    applicationContext,
                    client,
                    onProgress = { label ->
                        scope.launch {
                            if (query.trim().isEmpty()) status.text = "Updating library · $label"
                        }
                    },
                    shouldContinue = { !isFinishing }
                )
            }
            refreshing = false
            if (ok) {
                // Reloading here would hold two catalogues at once on a 1 GB stick;
                // the next screen to open picks the refreshed copy up instead.
                Catalog.invalidate()
                if (query.trim().isEmpty()) status.text = "Library updated"
            } else if (!isFinishing && query.trim().isEmpty()) {
                status.text = "Could not update the library"
            }
        }
    }

    private fun setQuery(value: String) {
        query = value.take(40)
        updateQueryView()
        if (catalogReady) render()
    }

    private fun updateQueryView() {
        if (!::queryView.isInitialized) return
        if (query.isBlank()) {
            queryView.textSize = 17f
            queryView.text = "Search titles or channels"
            queryView.setTextColor(MarqueeUi.DUST)
        } else {
            queryView.textSize = 23f
            queryView.text = query + "│"
            queryView.setTextColor(MarqueeUi.INK)
        }
    }

    private fun render() {
        localJob?.cancel()
        onlineJob?.cancel()
        refreshFavorites()
        val text = query.trim()
        if (text.isEmpty()) {
            renderTrending()
            return
        }

        // Matching 58k titles takes a moment; keep it off the UI thread so typing
        // stays responsive, and drop results the user has already typed past.
        val token = ++renderToken
        status.text = "Searching…"
        localJob = scope.launch {
            delay(85)
            val sections = withContext(Dispatchers.Default) { filter(text) }
            if (token != renderToken || isFinishing) return@launch
            showSections(text, sections)
        }
    }

    private fun renderTrending() {
        renderToken++
        onlineJob?.cancel()
        onlinePending = false
        onlineHits = emptyList()
        lastSections = emptyList()
        if (selected == 4) {
            header.text = "Online sources"
            status.text = ""
            empty.text = "Enter at least 3 characters to search online."
            display(emptyList())
            return
        }
        header.text = listOf("Explore", "Movies", "Series", "Live TV")[selected]
        status.text = "Hold OK to save"
        renderRecents()
        fun sample(sections: List<Catalog.Section>, mode: Int) = sections.asSequence()
            .flatMap { it.items.asSequence() }.distinctBy { it.id }.take(20)
            .map { SearchResult(it, mode) }.toList()
        val movies = sample(Catalog.vodSections, MODE_VOD)
        val series = sample(Catalog.seriesSections, MODE_SERIES)
        val live = sample(Catalog.liveSections, MODE_LIVE)
        val items = when (selected) {
            1 -> movies
            2 -> series
            3 -> live
            else -> movies.take(5) + series.take(5) + live.take(5)
        }
        display(items)
    }

    private fun showSections(text: String, sections: List<Pair<String, List<SearchResult>>>) {
        recentRow.visibility = View.GONE
        lastSections = sections
        onlineHits = emptyList()
        onlinePending = false
        renderRows(text)
        searchOnline(text)
    }

    private fun display(items: List<SearchResult>) {
        val oldFocus = resultsView.hasFocus()
        if (oldFocus && items.isEmpty()) filters.getChildAt(selected).requestFocus()
        adapter.submit(items)
        empty.visibility = if (items.isEmpty()) View.VISIBLE else View.GONE
        resultsView.visibility = if (items.isEmpty()) View.GONE else View.VISIBLE
        if (!oldFocus) (resultsView.layoutManager as GridLayoutManager).scrollToPositionWithOffset(0, 0)
    }

    private fun renderRows(text: String) {
        header.text = "Results for “$text”"
        val mode = listOf(null, MODE_VOD, MODE_SERIES, MODE_LIVE, null)[selected]
        val local = lastSections.flatMap { it.second }
        val matches = (if (selected == 4) onlineHits else local).filter { mode == null || it.mode == mode }
            .distinctBy { it.mode to it.item.id }
        val needle = normalise(text)
        val ordered = matches.sortedBy {
            val name = normalise(if (it.mode == MODE_LIVE) channelLabel(it.item.name) else Catalog.displayName(it.item.name))
            when {
                name == needle -> 0
                name.startsWith(needle) -> 1
                name.contains(" $needle") -> 2
                else -> 3
            }
        }
        val remote = if (selected == 4) emptyList() else onlineHits
            .filter { mode == null || it.mode == mode }.distinctBy { it.mode to it.item.id }
        val total = ordered.size + remote.size
        val capped = selected != 4 && lastSections.any { it.second.size == LIMIT && (mode == null || it.second.first().mode == mode) }
        status.text = when {
            onlinePending -> "Searching online…"
            total == 0 -> ""
            remote.isNotEmpty() -> "${ordered.size} local  /  ${remote.size} online"
            capped -> "Top ${ordered.size} matches"
            ordered.size == 1 -> "1 match"
            else -> "${ordered.size} matches"
        }
        empty.text = when {
            onlinePending -> "Looking for more titles…"
            selected == 4 && text.length < 3 -> "Enter at least 3 characters to search online."
            mode != null && local.isNotEmpty() -> "No matches in this filter. Try All."
            else -> "No matches. Try fewer letters or a different spelling."
        }
        display(ordered + remote)
    }

    private fun searchOnline(text: String) {
        onlineJob?.cancel()
        if (!shouldSearchOnline(Prefs.onlineEnabled(this), text, selected == 3)) return

        val token = renderToken
        onlinePending = true
        renderRows(text)
        onlineJob = scope.launch {
            delay(450)
            val hits = withContext(Dispatchers.IO) {
                runCatching { Online.search(this@SearchActivity, text) }.getOrDefault(emptyList())
            }
            if (isFinishing || token != renderToken) return@launch
            onlinePending = false
            val artwork = lastSections.flatMap { it.second }.associateBy {
                Triple(it.mode, normalise(Catalog.displayName(it.item.name)), ProviderTitleIndex.yearOf(it.item.name))
            }
            onlineHits = hits.map { hit ->
                val year = hit.year.toIntOrNull()?.takeIf { it in 1900..2099 }
                val poster = hit.poster.ifBlank {
                    if (year == null) "" else artwork[Triple(hit.mode, normalise(hit.name), year)]?.item?.icon.orEmpty()
                }
                SearchResult(
                    Catalog.Item(hit.id, hit.name + year?.let { " - $it" }.orEmpty(), ONLINE_CATEGORY, poster, "hls"),
                    hit.mode
                )
            }
            renderRows(text)
        }
    }

    /** One read per render, not one per result. */
    private fun refreshFavorites() {
        val profile = ProfileStore.activeId(this)
        val favoriteKeys = FavoriteStore.all(this, profile)
            .map { "${it.mode}:${it.id}" }
            .toHashSet()
        adapter.updateFavorites(favoriteKeys)
    }

    override fun onResume() {
        super.onResume()
        if (::nav.isInitialized) {
            nav.refreshProfile()
            refreshFavorites()
        }
    }

    private fun renderRecents() {
        val recents = Prefs.recents(this)
        recentRow.removeAllViews()
        if (recents.isEmpty()) {
            recentRow.addView(MarqueeUi.text(this, "Hold ⌫ to clear your search", 14f, MarqueeUi.SAND))
        } else {
            recentRow.addView(MarqueeUi.text(this, "Recent", 14f, MarqueeUi.SAND))
            for (value in recents) {
                val chip = button(value, 14f) {
                    firstKey().requestFocus()
                    setQuery(value)
                }.apply {
                    maxWidth = dp(166)
                    ellipsize = TextUtils.TruncateAt.END
                    setPadding(dp(12), 0, dp(12), 0)
                }
                recentRow.addView(chip, LinearLayout.LayoutParams(-2, dp(33)).apply { marginStart = dp(7) })
            }
        }
        recentRow.visibility = View.VISIBLE
    }

    /**
     * Accent- and punctuation-insensitive matching, so "greys" finds "Grey's" and
     * "documentarios" finds "Documentários". Prefix hits rank above mid-word hits.
     */
    private fun filter(text: String): List<Pair<String, List<SearchResult>>> {
        val needle = normalise(text)
        if (needle.isEmpty()) return emptyList()
        val index = ensureIndex()
        return listOf(
            "Movies" to rank(index.vod, MODE_VOD, needle),
            "Series" to rank(index.series, MODE_SERIES, needle),
            "Channels" to rank(index.live, MODE_LIVE, needle)
        )
    }

    /**
     * Normalising 58k titles with two regexes each, on every keystroke, is what made
     * typing freeze once search covered the whole library. Do it once, off the UI
     * thread, and keep the prepared names; a catalogue refresh rebuilds it.
     */
    @Synchronized
    private fun ensureIndex(): SearchIndex {
        val current = index
        if (current != null && current.source === Catalog.searchVodItems &&
            current.seriesSource === Catalog.searchSeriesItems && current.liveSource === Catalog.liveItems) return current

        fun prepare(items: List<Catalog.Item>, mode: Int): List<SearchHit> =
            items.map { item ->
                // Matching runs on the raw name: stripping quality tags and language
                // prefixes costs four regex passes per title and buys nothing here,
                // because a substring search finds "greys" inside "EN - Grey's" anyway.
                val name = normalise(item.name)
                SearchHit(item, mode, 0, name.length, name)
            }

        // Reuse the existing index when only one list changed.
        val vod = current?.vod?.takeIf { current.source === Catalog.searchVodItems }
            ?: prepare(Catalog.searchVodItems, MODE_VOD)
        val series = current?.series?.takeIf { current.seriesSource === Catalog.searchSeriesItems }
            ?: prepare(Catalog.searchSeriesItems, MODE_SERIES)
        val live = current?.live?.takeIf { current.liveSource === Catalog.liveItems }
            ?: prepare(Catalog.liveItems.filter { LiveChoices.visible(it, System.currentTimeMillis()) }, MODE_LIVE)

        val built = SearchIndex(
            vod = vod,
            series = series,
            live = live,
            source = Catalog.searchVodItems,
            seriesSource = Catalog.searchSeriesItems,
            liveSource = Catalog.liveItems
        )
        index = built
        return built
    }

    /**
     * Keeps the best [LIMIT] matches in order instead of sorting every candidate:
     * a single letter matches tens of thousands of titles, and sorting that list
     * cost more than the scan did.
     */
    private fun rank(entries: List<SearchHit>, mode: Int, needle: String): List<SearchResult> {
        val chosen = ArrayList<SearchHit>(LIMIT)
        var worstAt = Int.MAX_VALUE

        entries.forEach { entry ->
            val at = entry.name.indexOf(needle)
            if (at < 0) return@forEach
            if (chosen.size == LIMIT && at > worstAt) return@forEach

            var low = 0
            var high = chosen.size
            while (low < high) {
                val mid = (low + high) / 2
                val other = chosen[mid]
                if (other.index < at || (other.index == at && other.length <= entry.length)) {
                    low = mid + 1
                } else {
                    high = mid
                }
            }
            chosen.add(low, entry.copy(index = at))
            if (chosen.size > LIMIT) chosen.removeAt(LIMIT)
            worstAt = chosen[chosen.size - 1].index
        }

        return chosen.map { SearchResult(it.item, mode) }
    }

    private fun normalise(value: String): String {
        var plain = true
        var i = 0
        while (i < value.length) {
            if (value[i].code > 127) {
                plain = false
                break
            }
            i++
        }
        if (plain) return asciiFold(value)
        return asciiFold(
            java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFD)
                .replace(MARKS, "")
        )
    }

    /** Lowercase, non-alphanumerics to spaces, no regex and no allocation churn. */
    private fun asciiFold(value: String): String {
        val out = StringBuilder(value.length)
        var space = true
        value.forEach { char ->
            val folded = if (char in 'A'..'Z') char + 32 else char
            val keep = folded in 'a'..'z' || folded in '0'..'9'
            if (folded == '\'' || folded == '’') return@forEach
            if (keep) {
                out.append(folded)
                space = false
            } else if (!space) {
                out.append(' ')
                space = true
            }
        }
        while (out.isNotEmpty() && out[out.length - 1] == ' ') out.deleteCharAt(out.length - 1)
        return out.toString()
    }

    private fun toggleFavorite(result: SearchResult) {
        val added = FavoriteStore.toggle(
            this,
            ProfileStore.activeId(this),
            result.item,
            result.mode
        )
        android.widget.Toast.makeText(
            this,
            if (added) "Added to My List" else "Removed from My List",
            android.widget.Toast.LENGTH_SHORT
        ).show()
        refreshFavorites()
    }

    private fun open(result: SearchResult) {
        Prefs.addRecent(this, query)
        if (Online.isOnline(result.item.id)) {
            if (result.mode == MODE_SERIES) {
                startActivity(SeriesActivity.intent(this, result.item.id, result.item.name))
            } else {
                startActivity(
                    DetailActivity.intent(
                        this,
                        result.item.id,
                        result.item.name,
                        result.item.icon,
                        "hls",
                        MODE_VOD,
                        ONLINE_CATEGORY
                    )
                )
            }
            return
        }
        when (result.mode) {
            MODE_LIVE -> startActivity(
                PlayerActivity.liveIntent(this, client, result.item.id, result.item.name)
            )
            MODE_VOD -> startActivity(DetailActivity.intent(this, result.item.id, result.item.name,
                result.item.icon, result.item.ext, MODE_VOD, result.item.categoryId))
            else -> startActivity(
                SeriesActivity.intent(this, result.item.id, result.item.name)
            )
        }
    }

    private fun dp(value: Int): Int = MarqueeUi.dp(this, value)

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val LIMIT = 40
        private const val ONLINE_CATEGORY = "online"
        private val MARKS = Regex("\\p{Mn}+")

        fun intent(context: Context) = Intent(context, SearchActivity::class.java)
    }
}


internal fun shouldSearchOnline(enabled: Boolean, text: String, liveOnly: Boolean): Boolean =
    enabled && !liveOnly && text.trim().length >= 3

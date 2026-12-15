package com.orca.iptv

import android.content.Intent
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.widget.NestedScrollView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class HomeActivity : AppCompatActivity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var client: XtreamClient
    private lateinit var root: FrameLayout
    private lateinit var scroll: NestedScrollView
    private lateinit var content: LinearLayout
    private lateinit var nav: MarqueeNav
    private lateinit var progress: ProgressBar
    private lateinit var status: TextView
    private var hero: MarqueeHeroView? = null
    private var myListRail: MarqueeRailView? = null
    private var catalogReady = false
    private var requestedTab: String? = null
    private var recommendationJob: Job? = null
    private var recommendationHost: LinearLayout? = null
    private var recommendationPage: RecommendationPage? = null
    private var recommendationProfile = ""
    private var screenVisible = false
    private var basketballJob: Job? = null
    private var basketballGames: List<BasketballGame>? = null
    private var basketballProfile = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val creds = Prefs.load(this) ?: run {
            finish()
            return
        }
        client = XtreamClient(creds.server, creds.user, creds.pass)
        requestedTab = intent.getStringExtra(EXTRA_TAB)
        buildUi()
        loadCatalog()
        UpdatePrompt.showIfAvailable(this, scope)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        requestedTab = intent.getStringExtra(EXTRA_TAB)
        if (requestedTab == "list") scrollToMyList()
    }

    override fun onResume() {
        super.onResume()
        screenVisible = true
        if (::nav.isInitialized) nav.refreshProfile()
        if (catalogReady) { render(); refreshRecommendations() }
        UpdatePrompt.refocus()
    }

    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        if (event.action == android.view.KeyEvent.ACTION_DOWN &&
            event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_UP && hero?.hasFocus() == true
        ) {
            scroll.scrollTo(0, 0)
            return nav.focusActiveTab()
        }
        return super.dispatchKeyEvent(event)
    }

    private fun buildUi() {
        root = FrameLayout(this).apply {
            setBackgroundColor(MarqueeUi.GROUND)
        }

        scroll = NestedScrollView(this).apply {
            isFillViewport = true
            overScrollMode = View.OVER_SCROLL_NEVER
            clipToPadding = false
            isFocusable = false
        }
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 0, 0, dp(48))
        }
        scroll.addView(content, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT
        ))

        root.addView(scroll, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))

        root.addView(View(this).apply {
            background = MarqueeUi.verticalGradient(
                intArrayOf(MarqueeUi.GROUND, 0xCC000000.toInt(), 0x00000000),
                android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM
            )
            alpha = 0.95f
        }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(126)))

        nav = MarqueeNav(this, "home") { tab -> onNav(tab) }
        root.addView(nav, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            dp(80)
        ))

        progress = ProgressBar(this).apply {
            visibility = View.GONE
        }
        root.addView(progress, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        ))

        status = MarqueeUi.text(this, "", 16f, MarqueeUi.SAND, MarqueeUi.body()).apply {
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(16), dp(24), dp(16))
            visibility = View.GONE
        }
        root.addView(status, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        ))

        setContentView(root)
    }

    private fun loadCatalog() {
        progress.visibility = View.VISIBLE
        scope.launch {
            try {
                withContext(Dispatchers.IO) { Catalog.ensureHome(applicationContext) }
                catalogReady = true
                render()
                refreshRecommendations()
            } catch (error: Exception) {
                status.text = "Could not load catalog: ${error.message}"
                status.visibility = View.VISIBLE
            } finally {
                progress.visibility = View.GONE
            }
        }
    }

    private fun render() {
        content.removeAllViews()
        hero = null
        myListRail = null

        val profileId = ProfileStore.activeId(this)
        val profileName = ProfileStore.active(this).name
        val history = HistoryStore.all(this, profileId).filterNot { it.id.startsWith("replay:") }
        val favorites = FavoriteStore.all(this, profileId)
        if (recommendationProfile != profileId) {
            recommendationProfile = profileId
        }
        recommendationPage = RecommendationClient(this).cached(profileId)

        val featured = Catalog.vodSections.firstOrNull()?.items?.firstOrNull()
            ?: Catalog.seriesSections.firstOrNull()?.items?.firstOrNull()
        if (featured != null) {
            val isSeries = Catalog.vodSections.none { section ->
                section.items.any { it.id == featured.id }
            }
            val mode = if (isSeries) MODE_SERIES else MODE_VOD
            val view = MarqueeHeroView(
                this,
                onPlay = { item ->
                    if (mode == MODE_SERIES) openSeries(item)
                    else playVod(item, history.firstOrNull { it.mode == mode && it.id == item.id }?.positionMs ?: 0L)
                },
                onDetails = { item ->
                    if (mode == MODE_SERIES) openSeries(item)
                    else openDetails(item)
                },
                onList = { item ->
                    val inList = FavoriteStore.isFavorite(this, profileId, item.id, mode)
                    if (!inList) {
                        FavoriteStore.toggle(this, profileId, item, mode)
                    } else {
                        FavoriteStore.remove(this, profileId, item.id, mode)
                    }
                    hero?.setInList(!inList)
                    if (myListRail != null) render()
                }
            )
            hero = view
            content.addView(view, LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(352)
            ))
            view.bind(featured, null, mode)
            view.post { view.requestDefaultFocus() }
            content.addView(View(this), LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(10)
            ))
            if (mode == MODE_VOD) loadHeroDetails(featured, view)
        }

        val continueCards = history.mapNotNull { entry ->
            val item = Catalog.find(entry.mode, entry.id) ?: entry.toItem()
            MarqueeCardItem(
                item = item,
                mode = entry.mode,
                progress = entry.progress,
                meta = entry.episode.takeIf { it.isNotBlank() } ?: "Continue watching",
                positionMs = entry.positionMs
            )
        }
        addRail("Continue Watching", null, continueCards, MarqueeCardKind.LANDSCAPE)

        val pins = LiveChoices.preferred(this, Catalog.liveSections)
        val savedChannels = favorites.filter { it.mode == MODE_LIVE && isChannel(it.name) }.map { it.toItem() }
        val liveHost = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content.addView(liveHost)
        val nba = pins.firstOrNull(LiveChoices::nba)
        fun liveRail(fresh: List<Catalog.Item>?) {
            val now = System.currentTimeMillis()
            val preferred = pins.flatMap { section ->
                if (!LiveChoices.nba(section)) section.items
                else {
                    val rows = fresh ?: section.items
                    LiveChoices.games(rows, now) + rows.filter { it.name.contains("NBA TV", true) }
                }
            }
            val saved = savedChannels.mapNotNull { saved ->
                if (fresh != null && LiveChoices.eventSlot(saved.name)) fresh.find { it.id == saved.id } else saved
            }
            val personal = (saved + preferred).filter { LiveChoices.visible(it, now) }.distinctBy { it.id }
            val rows = personal.ifEmpty { Catalog.liveSections.maxByOrNull { it.items.size }?.items.orEmpty()
                .filter { LiveChoices.visible(it, now) } }
            val liveCards = rows.take(14).map {
                val game = LiveChoices.game(it.name, now)
                MarqueeCardItem(it, MODE_LIVE, badge = if (game == null) "LIVE" else "NBA",
                    meta = game?.label(now) ?: "Live TV")
            }
            liveHost.removeAllViews()
            addRail(if (personal.isEmpty()) "Live Now" else "My channels", null, liveCards, MarqueeCardKind.LIVE, liveHost)
        }
        liveRail(null)
        if (nba != null) scope.launch {
            val rows = withContext(Dispatchers.IO) { runCatching { client.sportsChannels(nba.id) }.getOrNull() }
            if (rows != null && liveHost.parent === content && !liveHost.hasFocus()) liveRail(rows)
        }

        val basketballHost = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content.addView(basketballHost)
        renderBasketball(basketballHost, profileId)
        loadBasketball(basketballHost, profileId)

        val forYou = Recommendations.forYou(this, profileId)
        recommendationHost =LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content.addView(recommendationHost)
        renderRecommendations(profileName, forYou.map { MarqueeCardItem(it.item, it.mode) })

        addRail(
            "Explore your library",
            "More to discover",
            forYou.take(10).mapIndexed { index, rec ->
                MarqueeCardItem(
                    item = rec.item,
                    mode = rec.mode,
                    number = index + 1
                )
            },
            MarqueeCardKind.TOP
        )

        val newSection = Catalog.vodSections.drop(1).lastOrNull()
            ?: Catalog.vodSections.lastOrNull()
        val newCards = newSection?.items.orEmpty().take(14)
            .map { MarqueeCardItem(it, MODE_VOD, badge = "NEW") }
        addRail("New Releases", null, newCards, MarqueeCardKind.POSTER)

        val listCards = favorites.map {
            MarqueeCardItem(
                item = it.toItem(),
                mode = it.mode,
                badge = "★",
                meta = when (it.mode) {
                    MODE_LIVE -> "Live TV"
                    MODE_SERIES -> "Series"
                    else -> "Movie"
                }
            )
        }
        myListRail = addRail("My List", profileName, listCards, MarqueeCardKind.POSTER)

        if (content.childCount == 0) {
            status.text = "No content available."
            status.visibility = View.VISIBLE
        } else {
            status.visibility = View.GONE
        }

        if (requestedTab == "list") {
            content.post { scrollToMyList() }
        }
    }

    private fun addRail(
        title: String,
        subtitle: String?,
        cards: List<MarqueeCardItem>,
        kind: MarqueeCardKind,
        parent: LinearLayout = content
    ): MarqueeRailView? {
        if (cards.isEmpty()) return null
        val rail = MarqueeRailView(
            this,
            title,
            subtitle,
            cards,
            kind,
            onItem = { openCard(it) },
            onLongItem = { toggleFavorite(it) }
        )
        parent.addView(rail, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ))
        return rail
    }

    private fun openCard(card: MarqueeCardItem) {
        when (card.mode) {
            MODE_LIVE -> startActivity(
                PlayerActivity.liveIntent(this, client, card.item.id, card.item.name)
            )
            MODE_SERIES -> openSeries(card.item)
            else -> playVod(card.item, card.positionMs)
        }
    }

    private fun openSeries(item: Catalog.Item) {
        startActivity(SeriesActivity.intent(this, item.id, item.name))
    }

    private fun playVod(item: Catalog.Item, startPositionMs: Long = 0L) {
        // An online title has no standing URL; its detail page mints one on Play.
        if (Online.isOnline(item.id)) {
            openDetails(item)
            return
        }
        startActivity(
            PlayerActivity.intent(
                this,
                client.vodUrl(item.id, item.ext),
                item.name,
                item.id,
                MODE_VOD,
                item.icon,
                item.categoryId,
                startPositionMs = startPositionMs
            )
        )
    }

    private fun openDetails(item: Catalog.Item) {
        startActivity(DetailActivity.intent(this, item.id, item.name, item.icon, item.ext, MODE_VOD, item.categoryId))
    }

    private fun toggleFavorite(card: MarqueeCardItem) {
        val profileId = ProfileStore.activeId(this)
        val added = FavoriteStore.toggle(this, profileId, card.item, card.mode)
        Toast.makeText(
            this,
            if (added) "Added to My List" else "Removed from My List",
            Toast.LENGTH_SHORT
        ).show()
        hero?.setInList(FavoriteStore.all(this, profileId).any { it.id == card.item.id && it.mode == card.mode })
        if (myListRail != null) render()
    }

    private fun loadHeroDetails(item: Catalog.Item, view: MarqueeHeroView) {
        scope.launch {
            val info = withContext(Dispatchers.IO) {
                runCatching { client.movieDetails(item.id) }.getOrNull()
            }
            if (info != null && hero === view) view.bind(item, info, MODE_VOD)
        }
    }

    private fun renderRecommendations(profileName: String, fallback: List<MarqueeCardItem>? = null) {
        val host = recommendationHost ?: return
        host.removeAllViews()
        val cards = recommendationPage?.cards.orEmpty().filter { Prefs.onlineEnabled(this) || !Online.isOnline(it.item.id) }
        if (cards.isNotEmpty()) {
            addRail("For $profileName", "Based on what you watched", cards.take(20), MarqueeCardKind.POSTER, host)
        } else {
            val discovery = fallback ?: Recommendations.forYou(this, ProfileStore.activeId(this)).map { MarqueeCardItem(it.item, it.mode) }
            addRail("Discover", when (recommendationPage?.state) {
                "pending", "refreshing" -> "Finding matches for your viewing"
                "cold_start" -> "Watch a few titles to personalise your picks"
                else -> "Explore your library"
            }, discovery, MarqueeCardKind.POSTER, host)
        }
        host.addView(MarqueeUi.text(this, "Metadata credits", 12f, MarqueeUi.SAND, MarqueeUi.body()).apply { setPadding(dp(48), dp(4), dp(48), dp(4)) })
        host.addView(android.widget.ImageView(this).apply {
            setImageResource(R.drawable.tmdb_logo)
            contentDescription = "The Movie Database"
            scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
        }, LinearLayout.LayoutParams(dp(92), dp(12)).apply { marginStart = dp(48) })
        host.addView(MarqueeUi.text(this, "This product uses the TMDB API but is not endorsed or certified by TMDB.", 11f, MarqueeUi.SAND, MarqueeUi.body()).apply {
            setPadding(dp(48), dp(4), dp(48), dp(4))
        })
    }

    private fun basketballEnabled(): Boolean =
        Prefs.onlineEnabled(this) && Prefs.resolverBase(this).isNotBlank()

    /** Fetches off the main thread; swaps the row in only when it won't steal focus. */
    private fun loadBasketball(host: LinearLayout, profileId: String) {
        basketballJob?.cancel()
        if (!basketballEnabled()) return
        basketballJob = scope.launch {
            val games = try {
                withContext(Dispatchers.IO) { BasketballStore.games(applicationContext) }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                return@launch
            }
            if (ProfileStore.activeId(this@HomeActivity) != profileId) return@launch
            basketballGames = games
            basketballProfile = profileId
            // A focused row is left alone; the cache is picked up on the next render.
            if (host.parent === content && !host.hasFocus() && basketballEnabled()) {
                renderBasketball(host, profileId)
            }
        }
    }

    private fun renderBasketball(host: LinearLayout, profileId: String) {
        host.removeAllViews()
        if (!basketballEnabled() || basketballProfile != profileId) return
        val games = basketballGames.orEmpty().filter { it.playable }.take(12)
        if (games.isEmpty()) return

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(48), dp(8), dp(48), dp(8))
        }
        header.addView(MarqueeUi.text(this, "Basketball replays", 22f, MarqueeUi.INK, MarqueeUi.medium()))
        header.addView(MarqueeUi.text(this, "Spoiler-free", 16f, MarqueeUi.SAND, MarqueeUi.body()),
            LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(16) })
        header.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
        val seeAll = chip("See all") { startActivity(BasketballActivity.intent(this)) }.apply {
            id = View.generateViewId()
        }
        header.addView(seeAll,
            LinearLayout.LayoutParams(-2, dp(34)))
        host.addView(header, LinearLayout.LayoutParams(-1, -2))

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(44), dp(4), dp(44), dp(10))
            clipChildren = false
        }
        games.forEach { game ->
            val card = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_VERTICAL
                isFocusable = true
                id = View.generateViewId()
                nextFocusUpId = seeAll.id
                setPadding(dp(14), dp(10), dp(14), dp(10))
                background = MarqueeUi.focusSelector(context, MarqueeUi.VELVET, MarqueeUi.VELVET2, 8, 2, MarqueeUi.INK, strokeOnNormal = false)
                setOnFocusChangeListener { v, focused ->
                    if (focused) seeAll.nextFocusDownId = v.id
                    MarqueeUi.scaleOnFocus(v, 1.025f) }
                setOnClickListener { BasketballActivity.play(this@HomeActivity, game) }
                setOnLongClickListener {
                    val saved = runCatching { BasketballStore.favorite(this@HomeActivity, game) }.getOrNull()
                    if (saved != null) Toast.makeText(this@HomeActivity,
                        if (saved) "Saved to favourites" else "Removed from favourites", Toast.LENGTH_SHORT).show()
                    true
                }
            }
            val sub = listOf(game.league, BasketballActivity.shortDate(game.date)).filter { it.isNotBlank() }.joinToString("  ·  ")
            val tag = MarqueeUi.text(this, sub, 13f, MarqueeUi.SAND, MarqueeUi.medium()).apply {
                maxLines = 1
            }
            val title = MarqueeUi.text(this, spoilerFree(game.matchup), 17f, MarqueeUi.INK, MarqueeUi.medium()).apply {
                maxLines = 2
                ellipsize = android.text.TextUtils.TruncateAt.END
            }
            card.addView(tag)
            card.addView(title, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(6) })
            row.addView(card, LinearLayout.LayoutParams(dp(220), dp(96)).apply { marginEnd = dp(8) })
        }
        val scroller = android.widget.HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            isFocusable = false
            clipChildren = false
            clipToPadding = false
            addView(row)
        }
        host.addView(scroller, LinearLayout.LayoutParams(-1, -2))
    }

    private fun chip(label: String, click: () -> Unit): TextView =
        MarqueeUi.text(this, label, 15f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            gravity = Gravity.CENTER
            isFocusable = true
            setPadding(dp(14), 0, dp(14), 0)
            background = MarqueeUi.focusSelector(context, 0xCC252525.toInt(), MarqueeUi.INK, 6)
            setTextColor(MarqueeUi.textColors(MarqueeUi.INK, MarqueeUi.GROUND))
            setOnFocusChangeListener { v, _ -> MarqueeUi.scaleOnFocus(v, 1.04f) }
            setOnClickListener { click() }
        }

    /** Drops anything score-shaped ("102-99") so a card never gives the result away. */
    private fun spoilerFree(matchup: String): String =
        matchup.replace(Regex("""\(?\b\d{1,3}\s*[-–:]\s*\d{1,3}\b\)?"""), "").replace(Regex("\\s{2,}"), " ").trim()

    private fun refreshRecommendations() {
        recommendationJob?.cancel()
        if (!screenVisible || !Prefs.onlineEnabled(this) || Prefs.resolverBase(this).isBlank()) return
        val profile = ProfileStore.activeId(this)
        recommendationJob = scope.launch {
            val api = RecommendationClient(applicationContext)
            val budget = RecommendationBudget()
            repeat(10) {
                val result = try { withContext(Dispatchers.IO) { api.refresh(profile, budget) } }
                    catch (e: kotlinx.coroutines.CancellationException) { throw e }
                    catch (_: Exception) { return@launch }
                if (!isActive || !screenVisible || ProfileStore.activeId(this@HomeActivity) != profile) return@launch
                // A cold/reset profile clears stale cards; a pending refresh keeps its last page.
                if (result.cards.isNotEmpty() || result.state in listOf("cold_start", "reset", "ready")) {
                    recommendationPage = result
                    renderRecommendations(ProfileStore.active(this@HomeActivity).name)
                }
                if (result.state !in listOf("pending", "refreshing", "reset") || budget.remaining <= 0) return@launch
                delay(result.retryAfterS.coerceAtLeast(15) * 1000)
            }
        }
    }

    override fun onStop() {
        screenVisible = false
        recommendationJob?.cancel()
        basketballJob?.cancel()
        super.onStop()
    }

    private fun onNav(tab: String) {
        when (tab) {
            "home" -> scroll.smoothScrollTo(0, 0)
            "list" -> startActivity(MyListActivity.intent(this))
            else -> MarqueeNav.navigate(this, tab)
        }
    }

    private fun scrollToMyList() {
        val rail = myListRail ?: return
        scroll.post { scroll.smoothScrollTo(0, rail.top) }
    }

    private fun dp(value: Int): Int = MarqueeUi.dp(this, value)

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        private const val EXTRA_TAB = "marquee_tab"

        fun intent(context: android.content.Context, tab: String? = null): Intent =
            Intent(context, HomeActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                if (tab != null) putExtra(EXTRA_TAB, tab)
            }
    }
}

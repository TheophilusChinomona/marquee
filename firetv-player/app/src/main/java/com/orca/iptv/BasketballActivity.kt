package com.orca.iptv

import android.content.Context
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Spoiler-free full-game basketball replays. Shows only date, league and
 * matchup — never scores, results or the source page. Long press (or MENU /
 * yellow / bookmark key) on a game manages favourite teams for the active profile.
 */
class BasketballActivity : AppCompatActivity() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var loadJob: Job? = null
    private var playJob: Job? = null

    private lateinit var list: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var status: LinearLayout
    private lateinit var filters: LinearLayout
    private lateinit var profileLine: TextView

    private var games: List<BasketballGame> = emptyList()
    private var filter = FILTER_ALL
    private var focusId: String? = null
    private var profileAtLoad = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        filter = savedInstanceState?.getString(STATE_FILTER) ?: FILTER_ALL
        focusId = savedInstanceState?.getString(STATE_FOCUS)
        setContentView(buildScreen())
        load(force = false)
    }

    override fun onResume() {
        super.onResume()
        // Returning from the player: refresh resume bars; profile may also have changed.
        val profile = ProfileStore.activeId(this)
        if (profileAtLoad.isNotEmpty() && profile != profileAtLoad) {
            profileAtLoad = profile
            games = BasketballStore.cached(this)
        }
        if (games.isNotEmpty()) render()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_FILTER, filter)
        (currentFocus?.tag as? String)?.let { outState.putString(STATE_FOCUS, it) }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    // ---- Layout -----------------------------------------------------------

    private fun buildScreen(): View {
        val root = FrameLayout(this).apply { setBackgroundColor(MarqueeUi.GROUND) }
        root.addView(View(this).apply {
            background = MarqueeUi.verticalGradient(
                intArrayOf(0x66E50914, 0x22140000, MarqueeUi.GROUND),
                GradientDrawable.Orientation.TL_BR
            )
        }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(260)))

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(56), dp(32), dp(56), 0)
        }
        column.addView(MarqueeUi.text(this, "Basketball Replays", 34f, MarqueeUi.INK, MarqueeUi.display()))
        profileLine = MarqueeUi.text(this, "", 15f, MarqueeUi.SAND).apply { setPadding(0, dp(8), 0, 0) }
        column.addView(profileLine)

        filters = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(20), 0, dp(12))
            clipChildren = false
            clipToPadding = false
        }
        column.addView(filters)

        status = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            visibility = View.GONE
        }
        column.addView(status, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        scroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            clipToPadding = false
            setPadding(0, dp(6), 0, dp(48))
        }
        list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            clipChildren = false
            clipToPadding = false
            setPadding(dp(8), 0, dp(8), 0)
        }
        scroll.addView(list)
        column.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        updateProfileLine()
        buildFilters()
        return root
    }

    private fun updateProfileLine() {
        val name = runCatching { ProfileStore.active(this).name }.getOrDefault("")
        val count = BasketballStore.favoriteTeams(this).size
        val favs = if (count == 0) "Hold OK on a game to follow its teams"
            else "$count favourite team${if (count == 1) "" else "s"} first"
        profileLine.text = listOf("Full games · no scores shown", name.takeIf { it.isNotBlank() }?.let { "Profile: $it" }, favs)
            .filterNotNull().joinToString("  ·  ")
    }

    private fun buildFilters() {
        filters.removeAllViews()
        val leagues = games.map { it.league }.distinct().sorted()
        val options = listOf(FILTER_ALL, FILTER_FAV) + leagues
        options.forEach { option ->
            val label = when (option) { FILTER_ALL -> "All"; FILTER_FAV -> "★ Favourites"; else -> option }
            val chip = MarqueeUi.button(this, label, primary = option == filter).apply {
                minHeight = dp(40)
                setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 16f)
                setOnClickListener {
                    filter = option
                    buildFilters()
                    render()
                    this@BasketballActivity.filters.findViewWithTag<View>("f:$option")?.requestFocus()
                }
                tag = "f:$option"
            }
            filters.addView(chip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                .apply { marginEnd = dp(12) })
        }
        val refresh = MarqueeUi.button(this, "↻ Refresh").apply {
            minHeight = dp(40)
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 16f)
            setOnClickListener { load(force = true) }
        }
        filters.addView(refresh)
    }

    // ---- Loading / states -------------------------------------------------

    private fun load(force: Boolean) {
        loadJob?.cancel()
        profileAtLoad = ProfileStore.activeId(this)
        val stale = BasketballStore.cached(this)
        if (games.isEmpty() && stale.isNotEmpty()) { games = stale; buildFilters(); render() }
        if (games.isEmpty()) showLoading()
        loadJob = scope.launch {
            try {
                games = BasketballStore.games(this@BasketballActivity, force)
                buildFilters()
                if (games.isEmpty()) showMessage("No replays posted yet", "New full games usually appear the day after tip-off.")
                else render()
                if (force) toast("Replays updated")
            } catch (e: BasketballException) {
                if (games.isEmpty()) showMessage("Replays are unavailable", e.friendly) else toast(e.friendly)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (games.isEmpty()) showMessage("Something went wrong", "We couldn't load replays. Please try again.")
                else toast("Couldn't refresh replays")
            }
        }
    }

    private fun showLoading() {
        scroll.visibility = View.GONE
        status.visibility = View.VISIBLE
        status.removeAllViews()
        status.addView(ProgressBar(this).apply {
            indeterminateTintList = android.content.res.ColorStateList.valueOf(MarqueeUi.BULB)
        }, LinearLayout.LayoutParams(dp(48), dp(48)))
        status.addView(MarqueeUi.text(this, "Finding full-game replays…", 18f, MarqueeUi.SAND).apply {
            setPadding(0, dp(16), 0, 0)
        })
    }

    private fun showMessage(title: String, detail: String) {
        scroll.visibility = View.GONE
        status.visibility = View.VISIBLE
        status.removeAllViews()
        status.addView(MarqueeUi.text(this, title, 26f, MarqueeUi.INK, MarqueeUi.display()).apply { gravity = Gravity.CENTER })
        status.addView(MarqueeUi.text(this, detail, 17f, MarqueeUi.SAND).apply {
            gravity = Gravity.CENTER
            setPadding(0, dp(10), 0, dp(24))
            maxWidth = dp(560)
        })
        val retry = MarqueeUi.button(this, "Try again", primary = true).apply { setOnClickListener { load(force = true) } }
        status.addView(retry)
        retry.post { retry.requestFocus() }
    }

    // ---- Rendering --------------------------------------------------------

    private fun visibleGames(): List<BasketballGame> = when (filter) {
        FILTER_ALL -> games
        FILTER_FAV -> games.filter { BasketballStore.isFavorite(this, it) }
        else -> games.filter { it.league == filter }
    }

    private fun render() {
        updateProfileLine()
        val shown = visibleGames()
        if (shown.isEmpty()) {
            if (filter == FILTER_FAV) {
                showMessage("No favourite teams yet", "Hold OK (or press MENU) on any game to follow a team. Their games will appear first.")
                status.getChildAt(status.childCount - 1)?.let { (it as TextView).text = "Show all games"; it.setOnClickListener { filter = FILTER_ALL; buildFilters(); render() } }
            } else {
                showMessage("Nothing here yet", "No ${if (filter == FILTER_ALL) "" else "$filter "}replays are posted right now.")
            }
            return
        }
        status.visibility = View.GONE
        scroll.visibility = View.VISIBLE
        val previousFocus = (currentFocus?.tag as? String) ?: focusId
        list.removeAllViews()

        val favourites = shown.filter { BasketballStore.isFavorite(this, it) }
        val rest = shown.filterNot { it in favourites }
        if (favourites.isNotEmpty() && filter != FILTER_FAV) {
            list.addView(sectionHeader("★  Your teams", null))
            favourites.forEach { list.addView(row(it, showDate = true)) }
        }
        val groups = (if (filter == FILTER_FAV) favourites else rest).groupBy { it.date }
        groups.keys.sortedDescending().forEach { date ->
            list.addView(sectionHeader(friendlyDate(date), relativeDay(date)))
            groups.getValue(date).forEach { list.addView(row(it, showDate = false)) }
        }

        val target = previousFocus?.let { list.findViewWithTag<View>(it) } ?: firstRow()
        focusId = null
        target?.post { target.requestFocus() }
    }

    private fun firstRow(): View? = list.getFocusables(View.FOCUS_DOWN).firstOrNull()

    private fun sectionHeader(title: String, hint: String?): View = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(0, dp(22), 0, dp(10))
        addView(MarqueeUi.text(context, title, 20f, MarqueeUi.INK, MarqueeUi.display()))
        if (hint != null) addView(MarqueeUi.badge(context, hint, fill = true), LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(12) })
    }

    private fun row(game: BasketballGame, showDate: Boolean): View {
        val resume = BasketballStore.resume(this, game)
        val favourite = BasketballStore.isFavorite(this, game)
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            isFocusable = true
            isFocusableInTouchMode = true
            tag = "g:${game.id}"
            setPadding(dp(22), dp(16), dp(22), dp(14))
            background = MarqueeUi.focusSelector(context, MarqueeUi.VELVET, MarqueeUi.VELVET2, 10, 2, MarqueeUi.INK, strokeOnNormal = false)
            alpha = if (game.playable) 1f else 0.6f
            setOnFocusChangeListener { v, _ -> MarqueeUi.scaleOnFocus(v, 1.0f) }
            setOnClickListener { openGame(game, resume) }
            setOnLongClickListener { showActions(game); true }
            setOnKeyListener { _, keyCode, event ->
                if (event.action != KeyEvent.ACTION_UP) return@setOnKeyListener false
                when (keyCode) {
                    KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_PROG_YELLOW, KeyEvent.KEYCODE_BOOKMARK -> { showActions(game); true }
                    else -> false
                }
            }
        }
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        top.addView(MarqueeUi.badge(this, game.league, live = game.league == "NBA"))
        top.addView(MarqueeUi.text(this, game.matchup, 22f, MarqueeUi.INK, MarqueeUi.medium()).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(14), 0, dp(14), 0)
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (favourite) top.addView(MarqueeUi.text(this, "★", 22f, 0xFFFFC94D.toInt()).apply { setPadding(0, 0, dp(12), 0) })
        val state = when {
            !game.playable -> "Not available yet"
            resume != null -> "Resume · ${remaining(resume)} left"
            else -> "Full game"
        }
        top.addView(MarqueeUi.badge(this, state, fill = game.playable))
        card.addView(top)

        val meta = buildString {
            if (showDate) append(friendlyDate(game.date)).append("  ·  ")
            append(if (game.playable) "OK to ${if (resume != null) "resume" else "play"}" else "We'll show it here once it's ready")
            append("  ·  Hold OK for teams")
        }
        card.addView(MarqueeUi.text(this, meta, 14f, MarqueeUi.DUST).apply { setPadding(0, dp(8), 0, 0) })
        if (resume != null) {
            card.addView(MarqueeUi.progress(this, resume.progress), LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(4)).apply { topMargin = dp(10) })
        }
        return LinearLayout(this).apply {
            setPadding(0, dp(5), 0, dp(5))
            clipChildren = false
            addView(card, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }.let { wrapper ->
            // Keep the focusable view tagged; wrapper is only spacing.
            wrapper.isFocusable = false
            wrapper
        }
    }

    // ---- Actions ----------------------------------------------------------

    private fun openGame(game: BasketballGame, resume: HistoryEntry?) {
        if (!game.playable) {
            toast("This replay isn't available yet. Check back later.")
            return
        }
        if (resume == null) { startPlayback(game, 0L); return }
        AlertDialog.Builder(this)
            .setTitle(game.matchup)
            .setItems(arrayOf("Resume (${remaining(resume)} left)", "Start from tip-off")) { _, which ->
                startPlayback(game, if (which == 0) resume.positionMs else 0L)
            }
            .show()
    }

    private fun showActions(game: BasketballGame) {
        val labels = ArrayList<String>()
        val actions = ArrayList<() -> Unit>()
        val resume = BasketballStore.resume(this, game)
        if (game.playable) {
            if (resume != null) {
                labels += "Resume (${remaining(resume)} left)"; actions += { startPlayback(game, resume.positionMs) }
                labels += "Start from tip-off"; actions += { startPlayback(game, 0L) }
            } else {
                labels += "Play full game"; actions += { startPlayback(game, 0L) }
            }
        }
        game.teams.forEach { team ->
            val on = BasketballStore.isTeamFavorite(this, team)
            labels += if (on) "★ Unfollow $team" else "☆ Follow $team"
            actions += {
                val now = BasketballStore.toggleTeam(this, team)
                toast(if (now) "Following $team" else "Unfollowed $team")
                focusId = "g:${game.id}"
                games = BasketballStore.cached(this).ifEmpty { games }
                render()
            }
        }
        if (game.teams.size < 2) {
            val on = BasketballStore.isFavorite(this, game)
            labels += if (on) "★ Remove favourite" else "☆ Add favourite"
            actions += { BasketballStore.favorite(this, game); focusId = "g:${game.id}"; games = BasketballStore.cached(this).ifEmpty { games }; render() }
        }
        AlertDialog.Builder(this)
            .setTitle("${game.league} · ${game.matchup}")
            .setItems(labels.toTypedArray()) { _, which -> actions[which]() }
            .setNegativeButton("Close", null)
            .show()
    }

    private fun startPlayback(game: BasketballGame, startMs: Long) {
        playJob?.cancel()
        toast("Getting the replay ready…")
        playJob = scope.launch { launchPlayer(this@BasketballActivity, game, startMs, retryable = true) }
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_UP && event.keyCode == KeyEvent.KEYCODE_PROG_RED) {
            load(force = true); return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun dp(value: Int) = MarqueeUi.dp(this, value)

    companion object {
        private const val FILTER_ALL = "*all"
        private const val FILTER_FAV = "*fav"
        private const val STATE_FILTER = "filter"
        private const val STATE_FOCUS = "focus"
        private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

        fun intent(context: Context): Intent = Intent(context, BasketballActivity::class.java)

        /** Resolves and plays [game], resuming from this profile's history when available. */
        fun play(context: Context, game: BasketballGame) {
            if (!game.playable) {
                Toast.makeText(context, "This replay isn't available yet. Check back later.", Toast.LENGTH_SHORT).show()
                return
            }
            val start = BasketballStore.resume(context, game)?.positionMs ?: 0L
            if (context is BasketballActivity) { context.startPlayback(game, start); return }
            Toast.makeText(context, "Getting the replay ready…", Toast.LENGTH_SHORT).show()
            appScope.launch { launchPlayer(context, game, start, retryable = false) }
        }

        private suspend fun launchPlayer(context: Context, game: BasketballGame, startMs: Long, retryable: Boolean) {
            try {
                val stream = BasketballStore.resolve(context, game)
                val intent = PlayerActivity.intent(
                    context = context,
                    url = stream.url,
                    name = "${game.matchup} · ${game.league}",
                    id = game.itemId,
                    mode = MODE_VOD,
                    categoryId = "basketball",
                    ext = stream.container,
                    startPositionMs = startMs
                )
                if (context !is android.app.Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (context is android.app.Activity && (context.isFinishing || context.isDestroyed || !context.hasWindowFocus())) return
                context.startActivity(intent)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                val message = (e as? BasketballException)?.friendly ?: "This replay couldn't be started. Please try again."
                val activity = context as? BasketballActivity
                if (retryable && activity != null && !activity.isFinishing && !activity.isDestroyed) {
                    AlertDialog.Builder(activity)
                        .setTitle("Couldn't start replay")
                        .setMessage(message)
                        .setPositiveButton("Retry") { _, _ -> activity.startPlayback(game, startMs) }
                        .setNegativeButton("Back", null)
                        .show()
                } else {
                    Toast.makeText(context.applicationContext, message, Toast.LENGTH_LONG).show()
                }
            }
        }

        private fun parseDate(date: String): java.util.Date? = runCatching {
            SimpleDateFormat("yyyy-MM-dd", Locale.UK).apply { timeZone = TimeZone.getTimeZone("UTC"); isLenient = false }.parse(date)
        }.getOrNull()

        internal fun shortDate(date: String): String {
            val parsed = parseDate(date) ?: return date
            return SimpleDateFormat("d MMM yyyy", Locale.UK).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(parsed)
        }

        internal fun friendlyDate(date: String): String {
            val parsed = parseDate(date) ?: return date
            return SimpleDateFormat("EEEE d MMMM yyyy", Locale.UK).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(parsed)
        }

        internal fun relativeDay(date: String): String? {
            val parsed = parseDate(date) ?: return null
            val today = Calendar.getInstance()
            val utcToday = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
                clear(); set(today.get(Calendar.YEAR), today.get(Calendar.MONTH), today.get(Calendar.DAY_OF_MONTH))
            }.timeInMillis
            return when (((utcToday - parsed.time) / 86_400_000L).toInt()) {
                0 -> "Today"; 1 -> "Yesterday"; in 2..6 -> "This week"; else -> null
            }
        }

        private fun remaining(entry: HistoryEntry): String {
            val mins = ((entry.durationMs - entry.positionMs).coerceAtLeast(0L) / 60_000L).toInt()
            return if (mins >= 60) "${mins / 60}h ${mins % 60}m" else "${mins.coerceAtLeast(1)}m"
        }
    }
}

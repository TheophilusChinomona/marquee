package com.orca.iptv

import android.content.Context
import android.util.Log
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/** One full-game replay. Deliberately carries no score, result or source page. */
data class BasketballGame(
    val id: String,
    val date: String,
    val league: String,
    val matchup: String,
    val playable: Boolean
) {
    /** "Lakers vs. Celtics" -> ["Lakers", "Celtics"]. */
    val teams: List<String>
        get() = matchup.split(Regex("\\s+vs\\.?\\s+", RegexOption.IGNORE_CASE))
            .map { it.trim() }.filter { it.isNotEmpty() }.take(2)

    val itemId: String get() = BasketballStore.ITEM_PREFIX + id
}

class BasketballException(val friendly: String, cause: Throwable? = null) : IOException(friendly, cause)

/** Resolved, policy-checked playback. [url] is always the resolver's own signed stream URL. */
data class BasketballStream(val url: String, val container: String)

object BasketballStore {
    const val ITEM_PREFIX = "replay:"
    private const val TAG = "BasketballStore"
    private const val FILE = "basketball"
    private const val KEY_CACHE = "games_cache"
    private const val KEY_CACHE_AT = "games_cache_at"
    private const val FRESH_MS = 10 * 60 * 1000L
    private const val MAX_ITEMS = 60

    private val lock = Mutex()
    @Volatile private var memory: List<BasketballGame>? = null
    @Volatile private var memoryAt = 0L

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    // ---- Listings ---------------------------------------------------------

    /**
     * Cached replay listings, newest first, with games featuring the active
     * profile's favourite teams floated to the top. Falls back to the last good
     * list when the network fails; throws [BasketballException] only when there
     * is nothing at all to show.
     */
    suspend fun games(context: Context): List<BasketballGame> = games(context, force = false)

    suspend fun games(context: Context, force: Boolean): List<BasketballGame> {
        val app = context.applicationContext
        val raw = lock.withLock {
            val now = System.currentTimeMillis()
            val cached = memory ?: readDisk(app)?.also { (list, at) -> memory = list; memoryAt = at }?.first
            if (!force && cached != null && now - memoryAt < FRESH_MS) {
                cached
            } else {
                try {
                    val fresh = withContext(Dispatchers.IO) { fetch(app) }
                    memory = fresh
                    memoryAt = now
                    writeDisk(app, fresh, now)
                    fresh
                } catch (e: BasketballException) {
                    if (cached.isNullOrEmpty()) throw e
                    Log.w(TAG, "using cached listings: ${e.friendly}")
                    cached
                }
            }
        }
        return order(app, raw)
    }

    /** Last known list without touching the network (may be stale or empty). */
    fun cached(context: Context): List<BasketballGame> =
        order(context, memory ?: readDisk(context.applicationContext)?.first.orEmpty())

    private fun order(context: Context, list: List<BasketballGame>): List<BasketballGame> {
        val teams = favoriteTeams(context)
        return list.sortedWith(
            compareByDescending<BasketballGame> { g -> g.teams.any { norm(it) in teams } }
                .thenByDescending { it.date }
                .thenBy { it.league }
                .thenBy { it.matchup }
        )
    }

    private fun fetch(context: Context): List<BasketballGame> {
        val json = request(context, "/replays/basketball", readTimeoutMs = 20_000)
        val array = json.optJSONArray("items") ?: throw BasketballException("Replays aren't available right now.")
        val out = LinkedHashMap<String, BasketballGame>()
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            val id = o.optString("id").trim()
            val date = o.optString("date").trim()
            val league = o.optString("league").trim().uppercase()
            val matchup = o.optString("matchup").trim().replace(Regex("\\s+"), " ")
            // pageUrl is intentionally ignored: we never surface external pages.
            if (id.isEmpty() || id.length > 512 || matchup.isEmpty() || matchup.length > 120) continue
            if (!Regex("\\d{4}-\\d{2}-\\d{2}").matches(date)) continue
            if (league.isEmpty() || league.length > 12) continue
            out.putIfAbsent(id, BasketballGame(id, date, league, matchup, o.optBoolean("playable", false)))
            if (out.size >= MAX_ITEMS) break
        }
        return out.values.toList()
    }

    // ---- Resolve ----------------------------------------------------------

    /**
     * Asks the resolver for a signed stream. Only the exact signed `/stream`
     * URL on the resolver host is accepted; anything else is reported as
     * unavailable rather than played.
     */
    suspend fun resolve(context: Context, game: BasketballGame): BasketballStream =
        withContext(Dispatchers.IO) {
            if (!game.playable) throw BasketballException("This replay isn't playable yet. Check back later.")
            val app = context.applicationContext
            val json = request(app, "/replays/basketball/resolve?id=" + URLEncoder.encode(game.id, "UTF-8"),
                readTimeoutMs = 110_000)
            val url = json.optString("streamUrl").trim()
            val container = json.optString("container").trim().lowercase()
            val base = Prefs.resolverBase(app).trim().trimEnd('/').toHttpUrlOrNull()
            val target = url.toHttpUrlOrNull()
            if (base == null || target == null || !isResolverStream(base, target) || target.toString() != url) {
                throw BasketballException("This replay is unavailable right now.")
            }
            if (container != "mp4" && container != "hls") {
                throw BasketballException("This replay uses a format we can't play.")
            }
            // Media3 can't infer HLS from an extensionless relay; be honest instead of failing mid-play.
            if (container == "hls" && !target.encodedPath.endsWith(".m3u8")) {
                throw BasketballException("This replay is unavailable right now.")
            }
            BasketballStream(url, container)
        }

    private fun request(context: Context, path: String, readTimeoutMs: Int): JSONObject {
        val root = Prefs.resolverBase(context).trim().trimEnd('/')
        if (root.isBlank()) throw BasketballException("Replays need a resolver. Add one in Settings.")
        val conn = try {
            URL(root + path).openConnection() as HttpURLConnection
        } catch (e: Exception) {
            throw BasketballException("The resolver address looks wrong. Check it in Settings.", e)
        }
        try {
            conn.connectTimeout = 6_000
            conn.readTimeout = readTimeoutMs
            conn.setRequestProperty("Accept", "application/json")
            try {
                applyResolverAuth(conn, Prefs.resolverKey(context))
            } catch (e: IOException) {
                throw BasketballException("Resolver credentials need HTTPS. Check Settings.", e)
            }
            val code = conn.responseCode
            when {
                code == 401 || code == 403 -> throw BasketballException("The resolver refused access. Check your key in Settings.")
                code == 404 -> throw BasketballException("This replay is no longer available.")
                code in 300..399 -> throw BasketballException("Replays aren't available right now.")
                code !in 200..299 -> throw BasketballException("Replays aren't available right now. Try again shortly.")
            }
            val body = conn.inputStream.use { stream ->
                val bytes = stream.readBytes()
                if (bytes.size > 2 * 1024 * 1024) throw BasketballException("Replays aren't available right now.")
                String(bytes, Charsets.UTF_8)
            }
            return JSONObject(body)
        } catch (e: BasketballException) {
            throw e
        } catch (e: java.net.SocketTimeoutException) {
            throw BasketballException("The resolver took too long to answer. Try again.", e)
        } catch (e: IOException) {
            throw BasketballException("Can't reach the resolver. Check your connection.", e)
        } catch (e: Exception) {
            Log.w(TAG, "bad resolver response for ${path.substringBefore('?')}", e)
            throw BasketballException("Replays aren't available right now.", e)
        } finally {
            conn.disconnect()
        }
    }

    // ---- Favourite teams (per active profile) -----------------------------

    private fun favKey(context: Context) = "teams_" + ProfileStore.activeId(context)

    private fun norm(team: String) = team.trim().lowercase().replace(Regex("\\s+"), " ")

    fun favoriteTeams(context: Context): Set<String> =
        prefs(context).getStringSet(favKey(context), emptySet()).orEmpty().toSet()

    fun isTeamFavorite(context: Context, team: String): Boolean = norm(team) in favoriteTeams(context)

    fun isFavorite(context: Context, game: BasketballGame): Boolean {
        val teams = favoriteTeams(context)
        return game.teams.any { norm(it) in teams }
    }

    /** Toggles one team; returns the new state. */
    fun toggleTeam(context: Context, team: String): Boolean {
        val key = norm(team)
        if (key.isEmpty()) return false
        val set = favoriteTeams(context).toMutableSet()
        val now = if (!set.remove(key)) { set.add(key); true } else false
        prefs(context).edit().putStringSet(favKey(context), set).apply()
        return now
    }

    /**
     * Toggles the game's teams as favourites: if any team is already a
     * favourite, both are cleared; otherwise both are added. Returns whether
     * the game now counts as a favourite.
     */
    fun favorite(context: Context, game: BasketballGame): Boolean {
        val set = favoriteTeams(context).toMutableSet()
        val keys = game.teams.map(::norm).filter { it.isNotEmpty() }
        if (keys.isEmpty()) return false
        val wasFavorite = keys.any { it in set }
        if (wasFavorite) set.removeAll(keys.toSet()) else set.addAll(keys)
        prefs(context).edit().putStringSet(favKey(context), set).apply()
        return !wasFavorite
    }

    // ---- Resume -----------------------------------------------------------

    fun resume(context: Context, game: BasketballGame): HistoryEntry? =
        HistoryStore.all(context, ProfileStore.activeId(context))
            .firstOrNull { it.id == game.itemId && it.mode == MODE_VOD && it.positionMs > 0L }

    // ---- Disk cache -------------------------------------------------------

    private fun readDisk(context: Context): Pair<List<BasketballGame>, Long>? {
        val p = prefs(context)
        val raw = p.getString(KEY_CACHE, null) ?: return null
        return runCatching {
            val a = JSONArray(raw)
            val list = (0 until a.length()).mapNotNull { i ->
                val o = a.optJSONObject(i) ?: return@mapNotNull null
                val id = o.optString("id")
                if (id.isBlank()) null else BasketballGame(id, o.optString("date"), o.optString("league"),
                    o.optString("matchup"), o.optBoolean("playable"))
            }
            list to p.getLong(KEY_CACHE_AT, 0L)
        }.getOrNull()
    }

    private fun writeDisk(context: Context, list: List<BasketballGame>, at: Long) {
        val a = JSONArray()
        list.forEach {
            a.put(JSONObject().put("id", it.id).put("date", it.date).put("league", it.league)
                .put("matchup", it.matchup).put("playable", it.playable))
        }
        prefs(context).edit().putString(KEY_CACHE, a.toString()).putLong(KEY_CACHE_AT, at).apply()
    }
}

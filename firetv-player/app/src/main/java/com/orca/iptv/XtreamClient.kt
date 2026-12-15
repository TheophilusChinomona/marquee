package com.orca.iptv

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale

class XtreamClient(server: String, private val user: String, private val pass: String) {

    data class Category(val id: String, val name: String)
    data class Stream(
        val id: String, val name: String, val icon: String, val ext: String,
        val summary: Summary = Summary()
    )

    data class Summary(
        val backdrop: String = "", val plot: String = "", val genre: String = "",
        val year: String = "", val rating: String = ""
    )

    private fun summary(item: JSONObject): Summary {
        fun field(key: String) = item.optString(key).trim().takeUnless { it == "null" }.orEmpty()
        val images = item.optJSONArray("backdrop_path")
        val backdrop = images?.optString(0) ?: field("backdrop_path")
        return Summary(
            backdrop.takeIf { it.startsWith("http") }.orEmpty(), field("plot"), field("genre"),
            field("year").ifBlank { field("releaseDate") }.ifBlank { field("release_date") }.take(4),
            field("rating")
        )
    }
    data class EpisodeDetails(
        val id: String,
        val season: Int,
        val number: Int,
        val title: String,
        val ext: String,
        val image: String,
        val plot: String,
        val duration: String,
        val durationSeconds: Int,
        val rating: String
    )

    data class SeasonDetails(
        val number: Int,
        val episodes: List<EpisodeDetails>
    )

    data class MovieDetails(
        val name: String,
        val backdrop: String,
        val poster: String,
        val plot: String,
        val genre: String,
        val releaseDate: String,
        val rating: String,
        val durationMinutes: Int
    )

    data class EpgProgram(
        val id: String,
        val title: String,
        val description: String,
        val startMs: Long,
        val endMs: Long,
        val hasArchive: Boolean
    )

    data class SeriesDetails(
        val name: String,
        val backdrop: String,
        val poster: String,
        val plot: String,
        val genre: String,
        val releaseDate: String,
        val rating: String,
        val runtimeMinutes: Int,
        val seasons: List<SeasonDetails>
    )

    private val account = Creds(server, user, pass)
    private companion object {
        val sports = ProviderCache<List<Catalog.Item>>(1, 90_000)
        val shows = ProviderCache<SeriesDetails>(3, 180_000) { it.seasons.isNotEmpty() }
        val movies = ProviderCache<MovieDetails>(32, 300_000)
        val seriesShelves = ProviderCache<List<Stream>>(1, 120_000)
    }

    private val base = server.trim().trimEnd('/')
    private val auth = "username=${enc(user)}&password=${enc(pass)}"

    fun accountInfo(): JSONObject = JSONObject(fetch("$base/player_api.php?$auth"))

    fun sportsChannels(categoryId: String): List<Catalog.Item> = sports.get(account, categoryId) {
        streams("get_live_streams", categoryId).filter { isChannel(it.name) }
            .map { Catalog.Item(it.id, it.name, categoryId, it.icon, it.ext) }
    }

    fun categories(action: String): List<Category> {
        val arr = JSONArray(fetch("$base/player_api.php?$auth&action=$action"))
        val out = ArrayList<Category>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("category_id")
            if (id.isBlank()) continue
            out.add(Category(id, o.optString("category_name").ifBlank { id }))
        }
        return out
    }

    fun streams(action: String, categoryId: String): List<Stream> {
        val url = "$base/player_api.php?$auth&action=$action&category_id=${enc(categoryId)}"
        val arr = JSONArray(fetch(url))
        val out = ArrayList<Stream>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (action == "get_live_streams" && o.optString("category_id").let { it.isNotBlank() && it != categoryId }) continue
            val id = o.optString("stream_id")
            if (id.isBlank()) continue
            out.add(
                Stream(
                    id = id,
                    name = o.optString("name").ifBlank { "Channel" },
                    icon = o.optString("stream_icon"),
                    ext = o.optString("container_extension", "mp4").ifBlank { "mp4" },
                    summary = summary(o)
                )
            )
        }
        return out
    }

    fun series(categoryId: String): List<Stream> =
        seriesShelves.get(account, categoryId) { fetchSeries(categoryId) }

    private fun fetchSeries(categoryId: String): List<Stream> {
        val url = "$base/player_api.php?$auth&action=get_series&category_id=${enc(categoryId)}"
        val arr = JSONArray(fetch(url))
        val out = ArrayList<Stream>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("series_id")
            if (id.isBlank()) continue
            out.add(
                Stream(
                    id = id,
                    name = o.optString("name").ifBlank { "Series" },
                    icon = o.optString("cover"),
                    ext = "",
                    summary = summary(o)
                )
            )
        }
        return out
    }

    fun seriesDetails(seriesId: String): SeriesDetails =
        shows.get(account, seriesId) { fetchSeriesDetails(seriesId) }

    private fun fetchSeriesDetails(seriesId: String): SeriesDetails {
        val url = "$base/player_api.php?$auth&action=get_series_info&series_id=${enc(seriesId)}"
        val root = JSONObject(fetch(url))
        val info = root.optJSONObject("info") ?: JSONObject()
        // Some servers encode consecutive season keys as arrays, others as objects.
        val grouped = linkedMapOf<Int, JSONArray>()
        fun collect(raw: Any?, fallback: Int) {
            when (raw) {
                is JSONArray -> for (i in 0 until raw.length()) {
                    val child = raw.opt(i)
                    collect(child, if (child is JSONArray) i else fallback)
                }
                is JSONObject -> if (raw.has("id")) {
                    grouped.getOrPut(raw.optInt("season", fallback)) { JSONArray() }.put(raw)
                } else {
                    for (key in raw.keys()) {
                        val child = raw.opt(key)
                        collect(child, if (child is JSONObject && child.has("id")) fallback else key.toIntOrNull() ?: fallback)
                    }
                }
            }
        }
        collect(root.opt("episodes"), 1)
        val seasons = ArrayList<SeasonDetails>()
        for ((seasonNumber, array) in grouped) {
            val list = ArrayList<EpisodeDetails>(array.length())
            for (i in 0 until array.length()) {
                val o = array.optJSONObject(i) ?: continue
                val id = o.optString("id")
                if (id.isBlank()) continue
                val episodeInfo = o.optJSONObject("info") ?: JSONObject()
                list.add(
                    EpisodeDetails(
                        id = id,
                        season = o.optInt("season", seasonNumber),
                        number = o.optInt("episode_num", i + 1),
                        title = o.optString("title"),
                        ext = o.optString("container_extension", "mp4").ifBlank { "mp4" },
                        image = episodeInfo.optString("movie_image"),
                        plot = episodeInfo.optString("plot"),
                        duration = episodeInfo.optString("duration"),
                        durationSeconds = episodeInfo.optInt("duration_secs"),
                        rating = episodeInfo.opt("rating")?.toString().orEmpty()
                    )
                )
            }
            if (list.isNotEmpty()) {
                seasons.add(SeasonDetails(seasonNumber, list.sortedBy { it.number }))
            }
        }
        seasons.sortBy { it.number }

        val backdrop = when (val raw = info.opt("backdrop_path")) {
            is JSONArray -> if (raw.length() > 0) raw.optString(0) else ""
            is String -> raw
            else -> ""
        }.ifBlank { info.optString("cover") }

        val genre = when (val raw = info.opt("genre")) {
            is JSONArray -> (0 until raw.length()).joinToString(", ") { raw.optString(it) }
            else -> info.optString("genre")
        }

        return SeriesDetails(
            name = info.optString("name"),
            backdrop = backdrop,
            poster = info.optString("cover"),
            plot = info.optString("plot"),
            genre = genre,
            releaseDate = info.optString("releaseDate"),
            rating = info.opt("rating")?.toString().orEmpty(),
            runtimeMinutes = info.optInt("episode_run_time"),
            seasons = seasons
        )
    }

    fun movieDetails(vodId: String): MovieDetails =
        movies.get(account, vodId) { fetchMovieDetails(vodId) }

    private fun fetchMovieDetails(vodId: String): MovieDetails {
        val url = "$base/player_api.php?$auth&action=get_vod_info&vod_id=${enc(vodId)}"
        val root = JSONObject(fetch(url))
        val info = root.optJSONObject("info") ?: JSONObject()
        val backdrop = when (val raw = info.opt("backdrop_path")) {
            is JSONArray -> if (raw.length() > 0) raw.optString(0) else ""
            is String -> raw
            else -> ""
        }.ifBlank {
            root.optJSONObject("movie_data")?.optString("stream_icon").orEmpty()
        }.ifBlank { info.optString("movie_image") }
        val duration = info.optInt("duration_secs", 0)
        return MovieDetails(
            name = info.optString("name"),
            backdrop = backdrop,
            poster = info.optString("movie_image"),
            plot = info.optString("plot").ifBlank { info.optString("description") },
            genre = info.optString("genre"),
            releaseDate = info.optString("releasedate")
                .ifBlank { info.optString("release_date") }
                .ifBlank { info.optString("year") },
            rating = info.opt("rating")?.toString().orEmpty(),
            durationMinutes = if (duration > 0) duration / 60 else info.optInt("duration", 0)
        )
    }

    fun shortEpg(streamId: String, limit: Int = 8): List<EpgProgram> {
        val url = "$base/player_api.php?$auth&action=get_short_epg&stream_id=${enc(streamId)}&limit=$limit"
        val text = fetch(url)
        val arr = if (text.trimStart().startsWith("[")) {
            JSONArray(text)
        } else {
            JSONObject(text).optJSONArray("epg_listings") ?: JSONArray()
        }
        val out = ArrayList<EpgProgram>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val startMs = timestamp(o, "start_timestamp", "start")
            val endMs = timestamp(o, "stop_timestamp", "end")
            if (startMs <= 0L || endMs <= startMs) continue
            val title = epgText(o.optString("title")).ifBlank { "Live programme" }
            val id = o.optString("id").ifBlank { "${streamId}_$startMs" }
            out.add(
                EpgProgram(
                    id = id,
                    title = title,
                    description = epgText(o.optString("description")),
                    startMs = startMs,
                    endMs = endMs,
                    hasArchive = o.optInt("has_archive", 0) == 1
                )
            )
        }
        return out.sortedBy { it.startMs }
    }

    private fun timestamp(o: JSONObject, timestampKey: String, textKey: String): Long {
        val raw = o.optLong(timestampKey, 0L)
        if (raw > 0L) return raw * 1000L
        val text = o.optString(textKey).trim()
        if (text.isEmpty()) return 0L
        text.toLongOrNull()?.let { return it * 1000L }
        return runCatching {
            SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).parse(text)?.time ?: 0L
        }.getOrDefault(0L)
    }

    private fun epgText(raw: String): String {
        val value = raw.trim()
        if (value.length < 4 || !value.matches(Regex("^[A-Za-z0-9+/=\\s]+$"))) return raw.trim()
        val decoded = runCatching {
            String(Base64.decode(value, Base64.DEFAULT), Charsets.UTF_8)
        }.getOrNull() ?: return raw.trim()
        val printable = decoded.all { it.code == 9 || it.code == 10 || it.code == 13 || it.code >= 32 }
        return if (printable && decoded.isNotBlank()) decoded.trim() else raw.trim()
    }

    fun liveUrl(id: String) = "$base/live/$user/$pass/$id.ts"
    fun liveHlsUrl(id: String) = "$base/live/$user/$pass/$id.m3u8"
    fun vodUrl(id: String, ext: String) = "$base/movie/$user/$pass/$id.$ext"
    fun seriesUrl(id: String, ext: String) = "$base/series/$user/$pass/$id.$ext"

    private fun fetch(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 15000
            conn.readTimeout = 30000
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("User-Agent", "IPTVSmartersPlayer")
            conn.setRequestProperty("Accept", "application/json")
            val code = conn.responseCode
            if (code !in 200..299) throw IOException("HTTP $code")
            val bytes = conn.inputStream.use { it.readBytes() }
            return decode(bytes).trim()
        } finally {
            conn.disconnect()
        }
    }

    private fun enc(value: String) = URLEncoder.encode(value, "UTF-8")

    /**
     * Some providers send Windows-1252 bytes under a UTF-8 content type, which turns
     * accented category names into "DOCUMENT?RIOS". Decode as UTF-8 and fall back only
     * when that produced replacement characters.
     */
    private fun decode(bytes: ByteArray): String {
        val utf8 = String(bytes, Charsets.UTF_8)
        if (!utf8.contains('�')) return utf8
        return runCatching { String(bytes, charset("windows-1252")) }.getOrDefault(utf8)
    }
}

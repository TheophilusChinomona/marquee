package com.orca.iptv

import android.content.Context
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

internal object LiveChoices {
    private val nbaName = Regex("\\bUSA\\s+NBA\\b", RegexOption.IGNORE_CASE)
    private val slot = Regex("\\bW?NBA\\s+(?:LIVE|GAME)\\s*(?:\\[[^]]*]\\s*)?\\d+\\s*(?:\\[([^]]*)])?", RegexOption.IGNORE_CASE)
    private val versus = Regex("\\s+(?:vs?\\.?|at|@)\\s+", RegexOption.IGNORE_CASE)
    private val date = Regex("(?:@\\s*)?([A-Za-z]{3}\\s+\\d{1,2}\\s+\\d{1,2}:\\d\\d\\s*[AP]M|\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d)", RegexOption.IGNORE_CASE)
    private val compactTime = Regex("(?i)\\s*([ap]m)$")
    private val eastern = TimeZone.getTimeZone("America/New_York")
    fun nba(section: Catalog.Section?) = section != null && nbaName.containsMatchIn(section.name)
    fun eventSlot(name: String) = slot.containsMatchIn(name)

    data class Game(val teams: String, val tip: Long?) {
        fun scheduledNow(now: Long) = tip != null && now - tip in 0L..14_400_000L
        fun currentWindow(now: Long) = tip == null || now - tip in -86_400_000L..14_400_000L
        fun label(now: Long) = when {
            tip == null -> "Game time unknown"
            tip > now -> SimpleDateFormat("EEE HH:mm", Locale.getDefault()).format(java.util.Date(tip))
            now - tip <= 14_400_000L -> "Scheduled from " + guideTime(tip)
            else -> "Earlier game"
        }
    }

    // Some feeds supply US Eastern month/day times without a year. Use the nearest
    // calendar year across New Year and treat these as schedule hints, never proof of play.
    fun game(name: String, now: Long): Game? {
        val value = slot.find(name)?.groupValues?.get(1)?.trim() ?: return null
        val teams = value.substringBefore(" (").replace(date, "").trim()
        if (!versus.containsMatchIn(teams)) return null
        val stamp = date.find(value)?.groupValues?.get(1) ?: return Game(teams, null)
        val pattern = if (stamp.first().isDigit()) "yyyy-MM-dd HH:mm:ss" else "MMM d h:mm a yyyy"
        val format = SimpleDateFormat(pattern, Locale.US).apply { timeZone = eastern; isLenient = false }
        val year = Calendar.getInstance(eastern).apply { timeInMillis = now }.get(Calendar.YEAR)
        val times = if (stamp.first().isDigit()) listOf(stamp) else
            (year - 1..year + 1).map { stamp.replace(compactTime, " $1") + " $it" }
        return Game(teams, times.mapNotNull { runCatching { format.parse(it)?.time }.getOrNull() }
            .minByOrNull { kotlin.math.abs(it - now) })
    }

    fun games(items: List<Catalog.Item>, now: Long, schedule: Boolean = false): List<Catalog.Item> = items.mapNotNull { item ->
        game(item.name, now)?.takeIf { if (schedule) it.currentWindow(now) else it.scheduledNow(now) }?.let { item to it }
    }.sortedBy { it.second.tip ?: Long.MAX_VALUE }.map { it.first }

    fun visible(item: Catalog.Item, now: Long): Boolean =
        !eventSlot(item.name) || game(item.name, now)?.currentWindow(now) == true

    fun clear(context: Context, profile: String) {
        prefs(context).edit().remove(profile).apply()
    }

    private fun prefs(context: Context) = context.getSharedPreferences("live_pins", Context.MODE_PRIVATE)
    fun pins(context: Context): List<String> = prefs(context).getString(ProfileStore.activeId(context), "")
        .orEmpty().split(',').filter { it.isNotBlank() }

    fun toggle(context: Context, id: String): Boolean {
        val current = pins(context)
        val add = id !in current
        val updated = if (add) listOf(id) + current else current - id
        prefs(context).edit().putString(ProfileStore.activeId(context), updated.joinToString(",")).apply()
        return add
    }

    fun preferred(context: Context, sections: List<Catalog.Section>) =
        pins(context).mapNotNull { id -> sections.find { it.id == id } }
}

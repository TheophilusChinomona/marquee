package com.orca.iptv

import java.util.Locale

internal fun ratingText(raw: String?): String? = raw?.trim()?.toDoubleOrNull()
    ?.takeIf { it > 0 && it.isFinite() }
    ?.let { String.format(Locale.US, "%.1f", it) }

private val episodePrefix = Regex("^(?:s(?:eason)?\\s*0*(\\d+)\\s*[-.:·]?\\s*)?e(?:p(?:isode)?)?\\.?\\s*0*(\\d+)\\b\\s*[-.:·–—]*\\s*", RegexOption.IGNORE_CASE)

internal fun episodeName(season: Int, number: Int, raw: String): String {
    var name = raw.trim()
    while (number > 0) {
        val match = episodePrefix.find(name) ?: break
        val s = match.groupValues[1].toIntOrNull()
        if ((s != null && season > 0 && s != season) || match.groupValues[2].toIntOrNull() != number) break
        name = name.drop(match.value.length)
    }
    return name
}

internal fun episodeCaption(season: Int, number: Int, raw: String): String {
    if (number <= 0) return raw.trim()
    val code = if (season > 0) "S$season E$number" else "E$number"
    return listOf(code, episodeName(season, number, raw)).filter { it.isNotBlank() }.joinToString(" · ")
}

private val separator = Regex("^[^\\p{L}\\p{N}]+|[^\\p{L}\\p{N}]+$")
private val accountLabel = Regex("^(?:my )?account (?:information|info|details)$", RegexOption.IGNORE_CASE)

internal fun channelLabel(raw: String) = LiveChoices.game(raw, System.currentTimeMillis())?.teams
    ?: Catalog.displayName(raw).replace(separator, "").trim()
internal fun isChannel(raw: String): Boolean {
    // Provider category markers use a matching decorative frame.
    val label = raw.trim()
    if (label.startsWith("✦●✦") && label.endsWith("✦●✦")) return false
    val name = Catalog.displayName(raw).replace(separator, "").trim()
    return name.isNotEmpty() && !accountLabel.matches(name)
}

// Clamp the last partial row without ever handing Down to the global focus search.
internal fun adjacentRow(index: Int, size: Int, columns: Int, down: Boolean): Int {
    if (!down) return if (index < columns) index else index - columns
    if ((index / columns + 1) * columns >= size) return index
    return minOf(index + columns, size - 1)
}

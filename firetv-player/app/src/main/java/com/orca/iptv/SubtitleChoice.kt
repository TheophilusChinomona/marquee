package com.orca.iptv

private val englishLabel = Regex("(?i)^(english|eng|en)\\b")
private val forcedLabel = Regex("(?i)\\bforced\\b")

internal fun forcedSubtitle(flagged: Boolean, label: String?) =
    flagged || forcedLabel.containsMatchIn(label.orEmpty())

internal fun subtitleLanguage(tag: String?, label: String?): String? {
    val code = tag.orEmpty().trim().lowercase().substringBefore('-').substringBefore('_')
    return when (code) {
        "en", "eng", "english" -> "en"
        "", "und" -> if (englishLabel.containsMatchIn(label.orEmpty().trim())) "en" else null
        else -> code
    }
}

internal data class SubtitleChoice<T>(val track: T, val language: String?, val forced: Boolean)

// A forced track usually translates just signs or foreign dialogue.
internal fun <T> preferredSubtitle(language: String, choices: List<SubtitleChoice<T>>): T? =
    choices.filter { language.isNotEmpty() && it.language == language }
        .minByOrNull { if (it.forced) 1 else 0 }?.track

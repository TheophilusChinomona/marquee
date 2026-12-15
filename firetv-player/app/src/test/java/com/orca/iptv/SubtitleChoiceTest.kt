package com.orca.iptv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SubtitleChoiceTest {
    private val choices = listOf(
        SubtitleChoice(0, "en", forcedSubtitle(false, "English (Forced)")),
        SubtitleChoice(1, "fr", false),
        SubtitleChoice(2, "en", false)
    )

    @Test fun recognizesEnglishVariantsAndMissingTags() {
        for (tag in listOf("en", "eng", "EN-us", "en_GB")) {
            assertEquals("en", subtitleLanguage(tag, null))
        }
        assertEquals("en", subtitleLanguage("und", "English [CC]"))
        assertEquals("fr", subtitleLanguage("fr", "English"))
        assertNull(subtitleLanguage(null, "Track 1"))
    }

    @Test fun prefersFullCaptionsButAllowsForcedFallback() {
        assertEquals(2, preferredSubtitle("en", choices))
        assertEquals(0, preferredSubtitle("en", choices.take(1)))
        assertEquals(1, preferredSubtitle("fr", choices))
    }

    @Test fun noUnrelatedLanguageWhenOffOrUnavailable() {
        assertNull(preferredSubtitle("", choices))
        assertNull(preferredSubtitle("es", choices))
        assertNull(preferredSubtitle("en", choices.drop(3)))
    }
}

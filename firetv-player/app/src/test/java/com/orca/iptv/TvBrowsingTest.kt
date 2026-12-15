package com.orca.iptv

import org.junit.Assert.*
import org.junit.Test

class TvBrowsingTest {
    @Test fun rowBoundariesAndIncompleteRows() {
        assertEquals(9, adjacentRow(4, 14, 5, true))
        assertEquals(13, adjacentRow(9, 14, 5, true))
        assertEquals(13, adjacentRow(13, 14, 5, true))
        assertEquals(8, adjacentRow(13, 14, 5, false))
        assertEquals(13, adjacentRow(11, 14, 6, true))
        assertEquals(13, adjacentRow(13, 14, 6, true))
        assertEquals(7, adjacentRow(13, 14, 6, false))
        assertEquals(0, adjacentRow(0, 1, 6, true))
        assertEquals(1101, adjacentRow(1101, 1102, 6, true))
    }

    @Test fun labelsPreserveDistinctNames() {
        for (label in listOf("Episode 1", "EP 01", "S01E01", "S1 E1 · Episode 1", "")) {
            assertEquals("S1 E1", episodeCaption(1, 1, label))
        }
        assertEquals("S2 E3 · Arrival", episodeCaption(2, 3, "Episode 03: Arrival"))
        assertEquals("S1 E1 · Episode 10", episodeCaption(1, 1, "Episode 10"))
        assertEquals("4.3", ratingText("4.333"))
        assertNull(ratingText("0.00"))
        assertNull(ratingText("NaN"))
    }

    @Test fun separateMetadataFromStations() {
        assertFalse(isChannel("Account Information"))
        assertFalse(isChannel("◆◆◆"))
        assertFalse(isChannel("✦●✦ FIFA WC-REPLAYS ✦●✦"))
        assertEquals("FIFA WC-REPLAYS", channelLabel("◆◆ FIFA WC-REPLAYS ◆◆"))
        assertTrue(isChannel("FIFA WC 26 FINALS"))
    }

    @Test fun nbaSlotsAndTimes() {
        val time = java.time.Instant.parse("2026-11-07T01:00:00Z").toEpochMilli()
        val name = "US| NBA LIVE [KM] 01 [Atlanta Hawks vs Washington Wizards @ Nov 6 7:00 PM]"
        val game = LiveChoices.game(name, time)!!
        assertEquals("Atlanta Hawks vs Washington Wizards", channelLabel(name))
        assertEquals(time - 3_600_000L, game.tip)
        assertTrue(game.currentWindow(time))
        assertTrue(game.scheduledNow(time))
        assertFalse(game.scheduledNow(time - 7_200_000))
        assertFalse(game.scheduledNow(time + 14_400_000))
        assertFalse(LiveChoices.Game("A vs B", null).scheduledNow(time))
        assertFalse(game.currentWindow(time + 86_400_000L))
        assertEquals("Cavaliers vs 76ers", channelLabel("US| NBA LIVE [BG] 01 [Cavaliers vs 76ers (76ers In_Arena) (2026-11-06 19:30:00)]"))
        assertTrue(LiveChoices.eventSlot("US| NBA LIVE [KM] 10 [EVENT ONLY]"))
        assertNull(LiveChoices.game("US| NBA LIVE [KM] 10 [EVENT ONLY]", time))
        assertNull(LiveChoices.game("US| WNBA GAME 02 [name]", time))
        assertFalse(LiveChoices.eventSlot("US| NBA TV FHD"))
    }

    @Test fun allowRetryWhenProviderHasNoEpisodes() {
        val account = Creds("server", "user", "pass")
        val cache = ProviderCache<String>(1, 60_000) { it.isNotEmpty() }
        assertEquals("", cache.get(account, "1") { "" })
        assertEquals("episodes", cache.get(account, "1") { "episodes" })
    }

    @Test fun cacheSeparatesAccountsAndRetriesFailures() {
        val cache = ProviderCache<String>(1, 60_000)
        val account = Creds("server", "user", "pass")
        assertTrue(runCatching { cache.get(account, "1") { error("offline") } }.isFailure)
        assertEquals("first", cache.get(account, "1") { "first" })
        assertEquals("first", cache.get(account, "1") { error("should be cached") })
        assertEquals("other", cache.get(account.copy(user = "other"), "1") { "other" })
        assertEquals("new", cache.get(account, "1") { "new" })
    }
}

package com.orca.iptv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackBufferTest {
    private val mib = 1L shl 20

    @Test fun largeHeapReachesTwoToFiveMinutesForSeries() {
        val p = PlaybackBuffer.plan(512 * mib, series = true)
        assertTrue(p.maxBufferMs in 120_000..300_000)
        assertEquals(96 * mib, p.targetBytes.toLong())
    }

    @Test fun smallHeapStaysConservative() {
        val p = PlaybackBuffer.plan(64 * mib, series = false)
        assertEquals(PlaybackBuffer.MIN_TARGET_MS, p.maxBufferMs)
        assertEquals(16 * mib, p.targetBytes.toLong())
    }

    @Test fun durationsAreOrdered() {
        for (heap in listOf(16L, 96L, 192L, 256L, 1024L)) for (series in listOf(true, false)) {
            val p = PlaybackBuffer.plan(heap * mib, series)
            assertTrue(p.playbackMs <= p.minBufferMs)
            assertTrue(p.rebufferMs <= p.minBufferMs)
            assertTrue(p.minBufferMs <= p.maxBufferMs)
        }
    }

    @Test fun replayIds() {
        assertTrue(PlaybackBuffer.isReplayId("replay:42"))
        assertTrue(PlaybackBuffer.isReplayId("REPLAY_42"))
        assertFalse(PlaybackBuffer.isReplayId("42"))
        assertFalse(PlaybackBuffer.isReplayId("replayer9"))
        assertFalse(PlaybackBuffer.reportsAsRecommendationSeed("replay:42"))
        assertTrue(PlaybackBuffer.reportsAsRecommendationSeed("42"))
    }

    @Test fun metricsCountRebuffersNotStartupOrSeeks() {
        var now = 0L
        val m = PlaybackBuffer.Metrics { now }
        m.onPrepare()
        assertFalse(m.onBuffering())
        now = 800; m.onReady()
        assertEquals(800L, m.startupMs)
        assertEquals(0, m.rebuffers)
        now = 5_000; m.onSeek()
        now = 5_100; assertFalse(m.onBuffering())
        now = 5_600; m.onReady()
        assertEquals(0, m.rebuffers)
        now = 20_000; assertTrue(m.onBuffering())
        now = 22_500; m.onReady()
        assertEquals(1, m.rebuffers)
        assertEquals(2_500L, m.rebufferMs)
        m.onError("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED")
        assertEquals(1, m.errors)
        assertTrue(m.summary().contains("rebuffers=1"))
    }

    @Test fun errorNameIsSanitised() {
        val m = PlaybackBuffer.Metrics { 0L }
        m.onError("http://host/x?pass=1")
        assertFalse(m.lastError.contains("/"))
        assertFalse(m.lastError.contains(":"))
    }
}

package com.orca.iptv

import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackUrlTest {
    private val direct = "https://media.example/live.m3u8"
    private val legacy = "http://resolver.example/stream?t=token"
    private val playlist = "http://resolver.example/stream.m3u8?t=token"

    @Test fun preferTypedHlsAndProgressiveRelays() {
        assertEquals(playlist, playbackUrl(direct, playlist, "hls"))
        assertEquals(legacy, playbackUrl("https://media.example/movie.mp4", legacy, "mp4"))
    }

    @Test fun fallBackForMissingOrLegacyHlsRelays() {
        assertEquals(direct, playbackUrl(direct, legacy, "hls"))
        assertEquals(direct, playbackUrl(direct, "", "hls"))
        assertEquals(direct, playbackUrl(direct, "null", "hls"))
    }
}

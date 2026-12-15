package com.orca.iptv

import org.junit.Assert.*
import org.junit.Test

class OnlineSearchTest {
    @Test fun queryEligibility() {
        assertTrue(shouldSearchOnline(true, "abc", false))
        assertFalse(shouldSearchOnline(true, " ab ", false))
        assertFalse(shouldSearchOnline(false, "abc", false))
        assertFalse(shouldSearchOnline(true, "abc", true))
    }
}

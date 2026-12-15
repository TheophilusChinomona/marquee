package com.orca.iptv

import java.util.Calendar
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LiveScheduleTest {
    private fun slot(id: String, start: Long, end: Long) =
        XtreamClient.EpgProgram(id, id, "", start, end, false)

    @Test fun programmeBoundariesAreExclusiveAtEnd() {
        val first = slot("First", 100, 200)
        val second = slot("Second", 200, 300)
        val schedule = LiveSchedule(listOf(first, second))
        assertEquals(first, schedule.current(100))
        assertEquals(second, schedule.next(199))
        assertEquals(second, schedule.current(200))
        assertNull(schedule.next(200))
        assertNull(schedule.current(300))
    }

    @Test fun gapsDoNotLabelFutureProgrammesAsLive() {
        val future = slot("Later", 300, 500)
        val schedule = LiveSchedule(listOf(slot("Earlier", 100, 200), future))
        assertNull(schedule.current(250))
        assertEquals(future, schedule.next(250))
        assertEquals("", LiveSchedule(emptyList()).upcoming(100))
    }

    @Test fun guideWindowRollsAtLocalHalfHour() {
        val boundary = Calendar.getInstance().apply {
            clear()
            set(2026, Calendar.JUNE, 10, 14, 30)
        }.timeInMillis
        assertEquals(boundary - 60 * 60_000L, guideStart(boundary - 1))
        assertEquals(boundary - 30 * 60_000L, guideStart(boundary))
    }
}

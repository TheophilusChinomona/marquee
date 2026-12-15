package com.orca.iptv

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** One half-hour of context before the current slot, in the viewer's local time. */
internal fun guideStart(now: Long): Long {
    val minute = Calendar.getInstance().apply { timeInMillis = now }.get(Calendar.MINUTE)
    return now - now % 60_000L - (30 + minute % 30) * 60_000L
}

internal fun guideTime(value: Long): String =
    SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(value))

internal class LiveSchedule(val programmes: List<XtreamClient.EpgProgram>) {
    fun current(now: Long) = programmes.firstOrNull { now >= it.startMs && now < it.endMs }
    fun next(now: Long) = programmes.firstOrNull { it.startMs > now }

    fun upcoming(now: Long): String = next(now)?.let {
        "Next   ${guideTime(it.startMs)}   ·   ${it.title}"
    }.orEmpty()
}

/** Main-thread cache scoped to one screen. Keep stale listings during transient failures. */
internal class LiveListings(
    private val scope: CoroutineScope,
    private val client: XtreamClient,
    private val onChange: (String) -> Unit
) {
    private data class CacheRecord(val schedule: LiveSchedule, val refreshAt: Long)
    private val cache = object : LinkedHashMap<String, CacheRecord>(128, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CacheRecord>?) = size > 128
    }
    private val pending = mutableSetOf<String>()
    private val permits = Semaphore(6)

    operator fun get(id: String) = cache[id]?.schedule

    fun request(id: String, now: Long) {
        if (id.isBlank() || (cache[id]?.refreshAt ?: 0L) > now || !pending.add(id)) return
        scope.launch {
            try {
                val result = permits.withPermit {
                    withContext(Dispatchers.IO) { runCatching { client.shortEpg(id, 12) }.getOrNull() }
                }
                val schedule = result?.let { LiveSchedule(it) } ?: get(id) ?: LiveSchedule(emptyList())
                val fetched = System.currentTimeMillis()
                val retry = when {
                    result == null -> 60_000L
                    result.none { it.endMs > fetched } -> 300_000L
                    else -> 900_000L
                }
                cache[id] = CacheRecord(schedule, fetched + retry)
                onChange(id)
            } finally {
                pending.remove(id)
            }
        }
    }
}

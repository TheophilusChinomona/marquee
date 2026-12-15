package com.orca.iptv

import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask

/** IO threads share a pending provider request when OK follows a preview. */
internal class ProviderCache<T>(private val capacity: Int, private val lifetimeMs: Long,
    private val keep: (T) -> Boolean = { true }
) {
    private data class Entry<T>(val started: Long, val task: FutureTask<T>)
    private val entries = LinkedHashMap<Pair<Creds, String>, Entry<T>>(capacity, .75f, true)

    fun get(account: Creds, id: String, fetch: () -> T): T {
        val key = account to id
        val entry = synchronized(entries) {
            val now = System.nanoTime() / 1_000_000
            entries[key]?.takeIf { now - it.started < lifetimeMs } ?: Entry(now, FutureTask { fetch() }).also {
                entries[key] = it
                if (entries.size > capacity) entries.remove(entries.keys.first())
            }
        }
        entry.task.run()
        try {
            val result = entry.task.get()
            if (!keep(result)) synchronized(entries) { if (entries[key] === entry) entries.remove(key) }
            return result
        } catch (error: ExecutionException) {
            synchronized(entries) { if (entries[key] === entry) entries.remove(key) }
            throw error.cause ?: error
        }
    }
}

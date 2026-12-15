package com.orca.iptv

/**
 * Pure (Android-free) helpers for remote VOD buffering, replay ids and redacted
 * playback metrics. Nothing here ever sees a URL, title or credential.
 */
object PlaybackBuffer {

    /** Buffer sizing for ExoPlayer's DefaultLoadControl. All durations in ms. */
    data class Plan(
        val minBufferMs: Int,
        val maxBufferMs: Int,
        val playbackMs: Int,
        val rebufferMs: Int,
        val targetBytes: Int,
        val backBufferMs: Int
    )

    private const val MIB = 1L shl 20
    const val MIN_TARGET_MS = 30_000
    const val GOAL_MIN_MS = 120_000   // 2 min
    const val GOAL_MAX_MS = 300_000   // 5 min

    // Conservative sustained-bitrate guesses in bytes/second (unknown until tracks load).
    private const val MOVIE_BYTES_PER_SEC = 750_000L   // ~6 Mbps
    private const val SERIES_BYTES_PER_SEC = 500_000L  // ~4 Mbps

    /**
     * Heap-aware plan. The byte budget is a quarter of the max heap (12..96 MiB);
     * the time target is whatever that budget holds at the assumed bitrate, clamped
     * to 2..5 minutes when feasible and never below 30s on small heaps.
     * Time never overrides the byte cap, so low-memory devices stay safe.
     */
    fun plan(maxHeapBytes: Long, series: Boolean): Plan {
        val budget = (maxHeapBytes / 4).coerceIn(12 * MIB, 96 * MIB)
        val rate = if (series) SERIES_BYTES_PER_SEC else MOVIE_BYTES_PER_SEC
        val feasibleMs = (budget * 1000L / rate).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        val maxMs = feasibleMs.coerceIn(MIN_TARGET_MS, GOAL_MAX_MS)
        val minMs = (maxMs - 20_000).coerceAtLeast(15_000).coerceAtMost(maxMs)
        return Plan(
            minBufferMs = minMs,
            maxBufferMs = maxMs,
            playbackMs = 1_500,
            rebufferMs = 5_000,
            targetBytes = budget.toInt(),
            backBufferMs = 15_000
        )
    }

    private val replayPrefix = Regex("^replay[:_-]", RegexOption.IGNORE_CASE)

    /** Ids like "replay:123" are replays of earlier items: VOD behaviour, not live. */
    fun isReplayId(id: String): Boolean = replayPrefix.containsMatchIn(id)

    /**
     * Replays keep resume history but must not seed TMDB recommendations
     * (the user is re-watching, which says little about new taste).
     */
    fun reportsAsRecommendationSeed(id: String): Boolean = !isReplayId(id)

    /** Tracks startup, rebuffers and errors with an injectable clock. */
    class Metrics(private val clock: () -> Long) {
        var startupMs = -1L; private set
        var rebuffers = 0; private set
        var rebufferMs = 0L; private set
        var errors = 0; private set
        var lastError = ""; private set
        var lastWaitMs = 0L; private set
        var lastWaitWasRebuffer = false; private set

        private var preparedAt = -1L
        private var started = false
        private var waitingSince = -1L
        private var waitIsRebuffer = false
        private var seekAt = -1L

        fun onPrepare() {
            preparedAt = clock(); started = false; waitingSince = -1L; seekAt = -1L
        }

        fun onSeek() { if (started) seekAt = clock() }

        /** Returns true if this wait is a genuine rebuffer (not startup or a seek). */
        fun onBuffering(): Boolean {
            if (waitingSince >= 0L) return waitIsRebuffer
            val now = clock()
            waitingSince = now
            val seeking = seekAt >= 0L && now - seekAt < 3_000L
            waitIsRebuffer = started && !seeking
            if (waitIsRebuffer) rebuffers++
            return waitIsRebuffer
        }

        fun onReady() {
            val now = clock()
            if (!started && preparedAt >= 0L) {
                started = true
                startupMs = (now - preparedAt).coerceAtLeast(0L)
            }
            if (waitingSince >= 0L) {
                lastWaitMs = (now - waitingSince).coerceAtLeast(0L)
                lastWaitWasRebuffer = waitIsRebuffer
                if (waitIsRebuffer) rebufferMs += lastWaitMs
                waitingSince = -1L
            }
        }

        /** [code] must be a symbolic error name only, never a message. */
        fun onError(code: String) {
            errors++
            lastError = code.filter { it.isLetterOrDigit() || it == '_' }.take(48)
            waitingSince = -1L
        }

        fun summary(): String =
            "startup=${startupMs}ms rebuffers=$rebuffers stall=${rebufferMs}ms errors=$errors" +
                if (lastError.isEmpty()) "" else " last=$lastError"
    }
}

'use strict';

/**
 * stream-cache.js - two independent caches for the resolver. Node 22 builtins only.
 *
 * 1) createStreamCache({ dir, maxEntries, now, maxTtlMs })
 *    Sync, disk-backed cache of *verified* playback resolves (metadata only, never
 *    movie bytes). One JSON file, dir 0700 / file 0600, atomic tmp+rename writes.
 *    Keys are stored as SHA-256 hashes. Any I/O failure degrades to in-memory.
 *
 *      const cache = createStreamCache({ dir: join(dataDir, 'stream-cache') });
 *      const hit = cache.get(id);                 // playback | null
 *      cache.put(id, playback, 2 * 60 * 60_000);  // true if stored
 *      cache.invalidate(playback.url);            // e.g. after upstream 403
 *
 * 2) createRangeCache({ maxBytes, maxEntryBytes, maxEntries, maxTtlMs, fetch, now })
 *    Bounded in-memory LRU for small, exact, explicitly cacheable 206 responses.
 *    `fetchRange(url, options)` is a drop-in for fetch() in streamUpstream:
 *
 *      const rangeCache = createRangeCache();
 *      upstream = await rangeCache.fetchRange(target.url, { headers, redirect: 'follow', signal });
 *
 *    Anything not provably safe (no Range, open/multi range, non-206, no explicit
 *    freshness, no-store/private/no-cache, Set-Cookie, Vary, encodings, length or
 *    Content-Range mismatch, credentials in headers) passes straight through to fetch.
 *
 * Nothing in this module logs; stats() exposes counters only (no URLs, no keys).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'stream-cache.json';
const FILE_VERSION = 1;
const DEFAULT_MAX_TTL_MS = 6 * 60 * 60_000; // cap: signed CDN links rarely live longer
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_KEY_LENGTH = 2048;
const MAX_FIELD_LENGTH = 8192;
const CLOCK_SKEW_MS = 60_000;

function hashKey(key) {
  return crypto.createHash('sha256').update(String(key), 'utf8').digest('hex');
}

function isHttpUrl(value, { allowEmpty = false } = {}) {
  if (value === '' && allowEmpty) return true;
  if (typeof value !== 'string' || !value || value.length > MAX_FIELD_LENGTH) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false; // never persist basic-auth creds
    return true;
  } catch {
    return false;
  }
}

/** Returns a clean copy of a verified playback, or null when it is not cacheable. */
function sanitizePlayback(playback) {
  if (!playback || typeof playback !== 'object') return null;
  const { url, referer = '', host = '', container = '', status } = playback;
  if (![200, 206].includes(status)) return null; // only recently verified resolves
  if (!isHttpUrl(url)) return null;
  if (typeof referer !== 'string' || !isHttpUrl(referer, { allowEmpty: true })) return null;
  if (typeof host !== 'string' || host.length > 256) return null;
  if (typeof container !== 'string' || container.length > 32) return null;
  return { url, referer, host, container, status };
}

function createStreamCache({ dir, maxEntries = 500, now = Date.now, maxTtlMs = DEFAULT_MAX_TTL_MS } = {}) {
  const limit = Math.max(1, Math.floor(Number(maxEntries) || 500));
  const ttlCap = Math.max(1, Number(maxTtlMs) || DEFAULT_MAX_TTL_MS);
  const file = dir ? path.join(dir, FILE_NAME) : null;
  const counters = { hits: 0, misses: 0, puts: 0, rejected: 0, expired: 0, evictions: 0, invalidations: 0, ioErrors: 0 };
  /** @type {Map<string, {p: object, exp: number, at: number}>} */
  let entries = new Map();
  let persistent = Boolean(file);

  function load() {
    if (!file) return;
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return; // refuse symlinks / oversized files
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!data || data.v !== FILE_VERSION || typeof data.entries !== 'object') return;
      const t = now();
      for (const [k, e] of Object.entries(data.entries)) {
        if (!/^[0-9a-f]{64}$/.test(k) || !e || typeof e !== 'object') continue;
        const p = sanitizePlayback(e.p);
        if (!p || !Number.isFinite(e.exp) || !Number.isFinite(e.at)) continue;
        if (e.exp <= t || e.at > t + CLOCK_SKEW_MS || e.exp - e.at > ttlCap) continue;
        entries.set(k, { p, exp: e.exp, at: e.at });
      }
      while (entries.size > limit) entries.delete(entries.keys().next().value);
    } catch (error) {
      if (error && error.code !== 'ENOENT') counters.ioErrors++;
      entries = new Map(entries); // keep whatever loaded cleanly
    }
  }

  function persist() {
    if (!persistent) return;
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch { /* best effort (e.g. Windows) */ }
      const body = JSON.stringify({ v: FILE_VERSION, entries: Object.fromEntries(entries) });
      fs.writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
      try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    } catch {
      counters.ioErrors++;
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
  }

  function validKey(key) {
    return (typeof key === 'string' || typeof key === 'number') && String(key).length > 0 && String(key).length <= MAX_KEY_LENGTH;
  }

  function get(key) {
    if (!validKey(key)) return null;
    const k = hashKey(key);
    const e = entries.get(k);
    if (!e) { counters.misses++; return null; }
    const t = now();
    if (e.exp <= t || e.at > t + CLOCK_SKEW_MS) {
      entries.delete(k);
      counters.expired++;
      counters.misses++;
      persist();
      return null;
    }
    counters.hits++;
    return { ...e.p };
  }

  function put(key, playback, ttlMs) {
    const p = sanitizePlayback(playback);
    const ttl = Number(ttlMs);
    if (!validKey(key) || !p || !Number.isFinite(ttl) || ttl <= 0) { counters.rejected++; return false; }
    const k = hashKey(key);
    const t = now();
    entries.delete(k); // refresh insertion order
    entries.set(k, { p, exp: t + Math.min(ttl, ttlCap), at: t });
    // Evict expired first, then oldest insertion.
    if (entries.size > limit) {
      for (const [ek, e] of entries) if (e.exp <= t) { entries.delete(ek); counters.expired++; }
    }
    while (entries.size > limit) { entries.delete(entries.keys().next().value); counters.evictions++; }
    counters.puts++;
    persist();
    return true;
  }

  function invalidate(url) {
    if (typeof url !== 'string' || !url) return 0;
    let removed = 0;
    for (const [k, e] of entries) if (e.p.url === url) { entries.delete(k); removed++; }
    if (removed) { counters.invalidations += removed; persist(); }
    return removed;
  }

  function stats() {
    return { ...counters, entries: entries.size, maxEntries: limit, maxTtlMs: ttlCap, persistent };
  }

  load();
  return { get, put, invalidate, stats };
}

// ---------------------------------------------------------------------------
// Range cache
// ---------------------------------------------------------------------------

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

function abortError(signal) {
  const reason = signal && signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException('This operation was aborted', 'AbortError');
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) if (String(k).toLowerCase() === name) return v;
    return null;
  }
  for (const k of Object.keys(headers)) if (k.toLowerCase() === name) return headers[k];
  return null;
}

/** Parses `bytes=a-b` (single closed range only). */
function parseRequestRange(value) {
  const m = /^bytes=(\d{1,15})-(\d{1,15})$/.exec(String(value || '').trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  return { start, end, length: end - start + 1 };
}

/** Freshness lifetime in ms from explicit headers, or 0 when not cacheable. */
function freshnessMs(headers, nowMs) {
  const cc = (headers.get('cache-control') || '').toLowerCase();
  if (!cc) return 0; // unknown => not cacheable
  const directives = new Map();
  for (const part of cc.split(',')) {
    const [rawName, rawValue] = part.trim().split('=');
    if (rawName) directives.set(rawName.trim(), rawValue ? rawValue.trim().replace(/^"|"$/g, '') : '');
  }
  for (const bad of ['no-store', 'private', 'no-cache', 'no-transform']) if (directives.has(bad)) return 0;
  let maxAge = null;
  for (const name of ['s-maxage', 'max-age']) {
    if (directives.has(name) && /^\d+$/.test(directives.get(name))) { maxAge = Number(directives.get(name)); break; }
  }
  if (maxAge === null) {
    const expires = Date.parse(headers.get('expires') || '');
    const date = Date.parse(headers.get('date') || '') || nowMs;
    if (!Number.isFinite(expires)) return 0;
    return Math.max(0, expires - date);
  }
  const age = Number(headers.get('age') || 0);
  return Math.max(0, (maxAge - (Number.isFinite(age) ? age : 0)) * 1000);
}

function createRangeCache({
  maxBytes = 8 * 1024 * 1024,
  maxEntryBytes = 256 * 1024,
  maxEntries = 256,
  maxTtlMs = 5 * 60_000,
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now
} = {}) {
  const byteCap = Math.max(0, Number(maxBytes) || 0);
  const entryCap = Math.min(byteCap, Math.max(0, Number(maxEntryBytes) || 0));
  const countCap = Math.max(1, Math.floor(Number(maxEntries) || 1));
  const ttlCap = Math.max(0, Number(maxTtlMs) || 0);
  /** @type {Map<string, {url:string, body:Uint8Array, status:number, statusText:string, headers:Array<[string,string]>, exp:number}>} */
  const lru = new Map();
  /** @type {Map<string, {promise: Promise<any>, waiters: number, controller: AbortController}>} */
  const inflight = new Map();
  let bytes = 0;
  const counters = { hits: 0, misses: 0, stores: 0, bypass: 0, uncacheable: 0, evictions: 0, expired: 0, dedups: 0, aborts: 0, errors: 0 };

  function drop(key) {
    const e = lru.get(key);
    if (!e) return;
    bytes -= e.body.byteLength;
    lru.delete(key);
  }

  function store(key, entry) {
    drop(key);
    if (entry.body.byteLength > entryCap) return;
    lru.set(key, entry);
    bytes += entry.body.byteLength;
    while (bytes > byteCap || lru.size > countCap) {
      drop(lru.keys().next().value);
      counters.evictions++;
    }
    counters.stores++;
  }

  function toResponse(entry) {
    // Fresh copy per caller so one consumer can never affect another.
    return new Response(entry.body.slice(), { status: entry.status, statusText: entry.statusText, headers: entry.headers });
  }

  /** Validates a response and buffers it if strictly cacheable; otherwise returns null without touching the body. */
  function eligible(response, range) {
    if (response.status !== 206 || !response.body) return 0;
    const h = response.headers;
    if (h.get('set-cookie') || h.get('vary')) return 0;
    const enc = (h.get('content-encoding') || 'identity').toLowerCase();
    if (enc !== 'identity') return 0;
    const cr = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec((h.get('content-range') || '').trim());
    if (!cr || Number(cr[1]) !== range.start || Number(cr[2]) !== range.end) return 0;
    if (cr[3] !== '*' && Number(cr[3]) <= range.end) return 0;
    const cl = h.get('content-length');
    if (cl !== null && Number(cl) !== range.length) return 0;
    if (/mpegurl/i.test(h.get('content-type') || '')) return 0; // playlists are rewritten, never cached
    return Math.min(freshnessMs(h, now()), ttlCap);
  }

  async function readExact(body, expected) {
    const reader = body.getReader();
    const out = new Uint8Array(expected);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > expected) { await reader.cancel().catch(() => {}); return null; }
        out.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    return offset === expected ? out : null;
  }

  function raceSignal(promise, signal) {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError(signal));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
        (e) => { signal.removeEventListener('abort', onAbort); reject(e); }
      );
    });
  }

  async function fetchRange(url, options = {}) {
    const signal = options.signal || null;
    if (signal && signal.aborted) throw abortError(signal);
    const headers = options.headers;
    const method = String(options.method || 'GET').toUpperCase();
    const range = parseRequestRange(readHeader(headers, 'range'));
    const credentialed = readHeader(headers, 'authorization') || readHeader(headers, 'cookie');
    if (method !== 'GET' || options.body || !range || credentialed || range.length > entryCap || ttlCap <= 0) {
      counters.bypass++;
      return fetchImpl(url, options);
    }
    const referer = String(readHeader(headers, 'referer') || '');
    const ua = String(readHeader(headers, 'user-agent') || '');
    const key = hashKey(`${url}\n${referer}\n${ua}\n${range.start}-${range.end}`);

    const hit = lru.get(key);
    if (hit) {
      if (hit.exp > now()) {
        lru.delete(key); lru.set(key, hit); // LRU touch
        counters.hits++;
        return toResponse(hit);
      }
      drop(key);
      counters.expired++;
    }
    counters.misses++;

    let flight = inflight.get(key);
    const leader = !flight;
    if (leader) {
      const controller = new AbortController();
      flight = { waiters: 0, controller, promise: null };
      flight.promise = (async () => {
        const response = await fetchImpl(url, { ...options, signal: controller.signal });
        const ttl = eligible(response, range);
        if (ttl <= 0) { counters.uncacheable++; return { response }; }
        const body = await readExact(response.body, range.length);
        if (!body) { counters.uncacheable++; return { mismatch: true }; }
        const out = [];
        for (const name of PASS_HEADERS) {
          const v = response.headers.get(name);
          if (v) out.push([name, v]);
        }
        if (!out.some(([n]) => n === 'content-length')) out.push(['content-length', String(range.length)]);
        const entry = { url, body, status: 206, statusText: response.statusText, headers: out, exp: now() + ttl };
        store(key, entry);
        return { entry };
      })();
      inflight.set(key, flight);
      flight.promise.then(
        (r) => {
          flight.settled = true;
          // Leader cancelled while followers kept the request alive: nobody owns the raw body.
          if (r.response && flight.leaderGone) r.response.body?.cancel().catch(() => {});
        },
        () => { flight.settled = true; counters.errors++; }
      ).finally(() => {
        if (inflight.get(key) === flight) inflight.delete(key);
      });
    } else {
      counters.dedups++;
    }

    flight.waiters++;
    const onAbort = () => {
      counters.aborts++;
      if (leader) flight.leaderGone = true;
      // Only abort the shared request while it is still pending and nobody else waits.
      if (--flight.waiters === 0 && !flight.settled) flight.controller.abort(abortError(signal));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    let result;
    try {
      result = await raceSignal(flight.promise, signal);
    } catch (error) {
      if (signal && signal.aborted) throw abortError(signal);
      if (!leader) return fetchImpl(url, options); // shared attempt failed; try independently
      throw error;
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    if (!(signal && signal.aborted)) flight.waiters--;

    if (result.entry) return toResponse(result.entry);
    if (result.response && leader) {
      // Unbuffered passthrough belongs to the leader; tie its lifetime to the leader's signal.
      if (signal) signal.addEventListener('abort', () => flight.controller.abort(abortError(signal)), { once: true });
      return result.response;
    }
    // Uncacheable or mismatched: followers (and a leader whose bytes were rejected) fetch on their own.
    return fetchImpl(url, options);
  }

  function invalidate(url) {
    let removed = 0;
    for (const [k, e] of lru) if (e.url === url) { drop(k); removed++; }
    return removed;
  }

  function clear() {
    lru.clear();
    bytes = 0;
  }

  function stats() {
    return { ...counters, entries: lru.size, bytes, maxBytes: byteCap, maxEntryBytes: entryCap, inflight: inflight.size };
  }

  return { fetchRange, invalidate, clear, stats };
}

module.exports = { createStreamCache, createRangeCache, sanitizePlayback, parseRequestRange, freshnessMs };

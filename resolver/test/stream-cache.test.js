'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createStreamCache, createRangeCache, parseRequestRange, freshnessMs } = require('../lib/stream-cache');

const playback = {
  url: 'https://cdn.example/video.mp4?sig=SECRET123',
  referer: 'https://web.example/',
  host: 'example',
  container: 'mp4',
  status: 206
};

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stream-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

// ---------------------------------------------------------------- stream cache

test('stream cache stores verified playback and survives restart', (t) => {
  const dir = tempDir(t);
  const c = clock();
  const a = createStreamCache({ dir, now: c.now });
  assert.equal(a.put('movie-1', { ...playback, extra: 'dropped' }, 60_000), true);
  assert.deepEqual(a.get('movie-1'), playback);

  const b = createStreamCache({ dir, now: c.now });
  assert.deepEqual(b.get('movie-1'), playback);
  assert.equal(b.stats().entries, 1);

  const raw = readFileSync(join(dir, 'stream-cache.json'), 'utf8');
  assert.ok(!raw.includes('movie-1'), 'keys are hashed on disk');
  assert.ok(raw.length < 2048, 'metadata only, no media bytes');
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(dir, 'stream-cache.json')).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  }
  assert.deepEqual(readdirSync(dir), ['stream-cache.json'], 'no temp files left behind');
});

test('stream cache expires entries and caps TTL', (t) => {
  const dir = tempDir(t);
  const c = clock();
  const cache = createStreamCache({ dir, now: c.now, maxTtlMs: 10_000 });
  cache.put('a', playback, 5_000);
  cache.put('b', playback, 999_999_999);
  c.t += 5_001;
  assert.equal(cache.get('a'), null);
  assert.deepEqual(cache.get('b'), playback);
  c.t += 5_000;
  assert.equal(cache.get('b'), null, 'TTL capped at maxTtlMs');
  assert.equal(createStreamCache({ dir, now: c.now }).stats().entries, 0);
});

test('stream cache rejects unverified or unsafe playback', (t) => {
  const cache = createStreamCache({ dir: tempDir(t) });
  assert.equal(cache.put('x', { ...playback, status: 'pending' }, 1000), false);
  assert.equal(cache.put('x', { ...playback, url: 'file:///etc/passwd' }, 1000), false);
  assert.equal(cache.put('x', { ...playback, url: 'https://u:p@cdn.example/a' }, 1000), false);
  assert.equal(cache.put('x', { ...playback, referer: 'javascript:alert(1)' }, 1000), false);
  assert.equal(cache.put('x', playback, 0), false);
  assert.equal(cache.put('', playback, 1000), false);
  assert.equal(cache.stats().rejected, 6);
  assert.equal(cache.get('x'), null);
});

test('stream cache invalidates by url and enforces maxEntries', (t) => {
  const dir = tempDir(t);
  const cache = createStreamCache({ dir, maxEntries: 2 });
  cache.put('a', playback, 60_000);
  cache.put('b', { ...playback, url: 'https://cdn.example/b.mp4' }, 60_000);
  cache.put('c', { ...playback, url: 'https://cdn.example/c.mp4' }, 60_000);
  assert.equal(cache.get('a'), null, 'oldest evicted');
  assert.equal(cache.invalidate('https://cdn.example/b.mp4'), 1);
  assert.equal(cache.get('b'), null);
  assert.ok(cache.get('c'));
  assert.equal(createStreamCache({ dir }).stats().entries, 1);
});

test('stream cache fails gracefully on corrupt file and unwritable dir', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'stream-cache.json'), '{not json');
  const cache = createStreamCache({ dir });
  assert.equal(cache.get('a'), null);
  assert.equal(cache.put('a', playback, 1000), true);
  assert.deepEqual(createStreamCache({ dir }).get('a'), playback, 'corrupt file replaced');

  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x');
  const broken = createStreamCache({ dir: join(blocker, 'sub') });
  assert.equal(broken.put('a', playback, 1000), true, 'still works in memory');
  assert.deepEqual(broken.get('a'), playback);
  assert.ok(broken.stats().ioErrors >= 1);
});

// ---------------------------------------------------------------- range cache

function fakeUpstream({ status = 206, headers = {}, total = 1000, delayMs = 0, body } = {}) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    const range = parseRequestRange(options.headers?.Range);
    if (delayMs) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        options.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
      });
    }
    const bytes = body ?? Buffer.alloc(range ? range.length : total, range ? range.start % 251 : 7);
    const h = {
      'content-type': 'video/mp4',
      'content-length': String(bytes.length),
      'cache-control': 'public, max-age=60',
      ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${total}` } : {}),
      ...headers
    };
    for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k];
    return new Response(bytes, { status, headers: h });
  };
  return { fetch, calls };
}

const req = (range, referer = 'https://web.example/', extra = {}) => ({
  headers: { 'User-Agent': 'ua', Referer: referer, Range: range },
  redirect: 'follow',
  ...extra
});

test('range cache serves exact cacheable 206 responses from memory', async () => {
  const up = fakeUpstream();
  const cache = createRangeCache({ fetch: up.fetch });
  const first = await cache.fetchRange('https://cdn/x', req('bytes=0-99'));
  const a = Buffer.from(await first.arrayBuffer());
  const second = await cache.fetchRange('https://cdn/x', req('bytes=0-99'));
  assert.equal(second.status, 206);
  assert.equal(second.headers.get('content-range'), 'bytes 0-99/1000');
  assert.equal(second.headers.get('content-length'), '100');
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), a);
  assert.equal(up.calls.length, 1);
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().bytes, 100);
});

test('range cache never caches no-store, private, no-cache or unknown freshness', async () => {
  for (const cc of ['no-store', 'private, max-age=60', 'no-cache', undefined, 'public']) {
    const up = fakeUpstream({ headers: { 'cache-control': cc } });
    const cache = createRangeCache({ fetch: up.fetch });
    for (let i = 0; i < 2; i++) await (await cache.fetchRange('https://cdn/x', req('bytes=0-9'))).arrayBuffer();
    assert.equal(up.calls.length, 2, `cache-control=${cc}`);
    assert.equal(cache.stats().entries, 0);
  }
});

test('range cache rejects range mismatches, set-cookie, vary and non-206', async () => {
  const cases = [
    { headers: { 'content-range': 'bytes 0-19/1000' } },
    { headers: { 'content-length': '5' }, body: Buffer.alloc(10) },
    { body: Buffer.alloc(9) }, // short body with matching headers: length check on read
    { headers: { 'set-cookie': 'a=b' } },
    { headers: { vary: 'origin' } },
    { status: 200 }
  ];
  for (const opts of cases) {
    const up = fakeUpstream(opts);
    const cache = createRangeCache({ fetch: up.fetch });
    for (let i = 0; i < 2; i++) {
      try { await (await cache.fetchRange('https://cdn/x', req('bytes=0-9'))).arrayBuffer(); } catch { /* invalid fixture */ }
    }
    assert.equal(cache.stats().entries, 0, JSON.stringify(opts));
    assert.equal(cache.stats().stores, 0);
  }
});

test('range cache bypasses open, multi, oversized and credentialed requests', async () => {
  const up = fakeUpstream();
  const cache = createRangeCache({ fetch: up.fetch, maxEntryBytes: 50 });
  for (const range of ['bytes=0-', 'bytes=0-9,20-29', 'bytes=-10', 'bytes=0-99', undefined]) {
    await cache.fetchRange('https://cdn/x', req(range));
  }
  await cache.fetchRange('https://cdn/x', { headers: { Range: 'bytes=0-9', Cookie: 'sid=1' } });
  assert.equal(cache.stats().bypass, 6);
  assert.equal(cache.stats().entries, 0);
});

test('range cache isolates referers', async () => {
  const up = fakeUpstream();
  const cache = createRangeCache({ fetch: up.fetch });
  await (await cache.fetchRange('https://cdn/x', req('bytes=0-9', 'https://a/'))).arrayBuffer();
  await (await cache.fetchRange('https://cdn/x', req('bytes=0-9', 'https://b/'))).arrayBuffer();
  assert.equal(up.calls.length, 2);
  assert.equal(cache.stats().entries, 2);
});

test('range cache expires by upstream max-age and caps memory', async () => {
  const c = clock();
  const up = fakeUpstream({ headers: { 'cache-control': 'max-age=1' } });
  const cache = createRangeCache({ fetch: up.fetch, now: c.now, maxBytes: 250, maxEntryBytes: 100 });
  for (const r of ['bytes=0-99', 'bytes=100-199', 'bytes=200-299']) {
    await (await cache.fetchRange('https://cdn/x', req(r))).arrayBuffer();
  }
  assert.equal(cache.stats().entries, 2);
  assert.ok(cache.stats().bytes <= 250);
  assert.ok(cache.stats().evictions >= 1);
  c.t += 1001;
  await (await cache.fetchRange('https://cdn/x', req('bytes=200-299'))).arrayBuffer();
  assert.equal(up.calls.length, 4);
  assert.equal(cache.stats().expired, 1);
});

test('range cache dedups concurrent identical requests', async () => {
  const up = fakeUpstream({ delayMs: 20 });
  const cache = createRangeCache({ fetch: up.fetch });
  const responses = await Promise.all([1, 2, 3].map(() => cache.fetchRange('https://cdn/x', req('bytes=0-9'))));
  const bodies = await Promise.all(responses.map((r) => r.arrayBuffer()));
  assert.equal(up.calls.length, 1);
  assert.equal(cache.stats().dedups, 2);
  for (const b of bodies) assert.equal(b.byteLength, 10);
});

test('one cancelled waiter does not cancel the shared fetch; all cancelled aborts it', async () => {
  const up = fakeUpstream({ delayMs: 30 });
  const cache = createRangeCache({ fetch: up.fetch });
  const ac = new AbortController();
  const cancelled = cache.fetchRange('https://cdn/x', req('bytes=0-9', undefined, { signal: ac.signal }));
  const kept = cache.fetchRange('https://cdn/x', req('bytes=0-9'));
  ac.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal((await (await kept).arrayBuffer()).byteLength, 10);
  assert.equal(up.calls.length, 1);

  const up2 = fakeUpstream({ delayMs: 30 });
  const cache2 = createRangeCache({ fetch: up2.fetch });
  const a = new AbortController();
  const p = cache2.fetchRange('https://cdn/y', req('bytes=0-9', undefined, { signal: a.signal }));
  a.abort();
  await assert.rejects(p, { name: 'AbortError' });
  assert.ok(up2.calls[0].options.signal.aborted, 'shared upstream request aborted');
  await new Promise((r) => setImmediate(r));
  assert.equal(cache2.stats().inflight, 0);
});

test('followers refetch independently when the shared response is uncacheable', async () => {
  const up = fakeUpstream({ delayMs: 10, headers: { 'cache-control': 'no-store' } });
  const cache = createRangeCache({ fetch: up.fetch });
  const [a, b] = await Promise.all([1, 2].map(() => cache.fetchRange('https://cdn/x', req('bytes=0-9'))));
  assert.equal((await a.arrayBuffer()).byteLength, 10);
  assert.equal((await b.arrayBuffer()).byteLength, 10);
  assert.equal(up.calls.length, 2);
});

test('helpers parse ranges and freshness strictly', () => {
  assert.deepEqual(parseRequestRange('bytes=5-9'), { start: 5, end: 9, length: 5 });
  assert.equal(parseRequestRange('bytes=9-5'), null);
  assert.equal(parseRequestRange('bytes=0-'), null);
  const h = (o) => new Headers(o);
  assert.equal(freshnessMs(h({ 'cache-control': 'max-age=10', age: '4' }), 0), 6000);
  assert.equal(freshnessMs(h({ 'cache-control': 'public, max-age=10, private' }), 0), 0);
  assert.equal(freshnessMs(h({}), 0), 0);
});

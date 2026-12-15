'use strict';

const http = require('node:http');
const { URL } = require('node:url');
const { Readable } = require('node:stream');
const crypto = require('node:crypto');
const { rewriteHlsPlaylist, readHlsPlaylist } = require('./lib/hls');
const goojara = require('./resolvers/goojara');
const { createReplays } = require('./resolvers/replays');
const { createStreamCache, createRangeCache } = require('./lib/stream-cache');
const { startMedia } = require('./lib/media-tls');
const { shutdown } = require('./lib/browser');
const { join } = require('node:path');
const { Store } = require('./recommendations/store');
const { Metadata } = require('./recommendations/metadata');
const { RecommendationService } = require('./recommendations/service');
const { createRecommendationHandler } = require('./recommendations/http');

/**
 * Marquee's own streaming API. One job: given a title (or an episode), answer with
 * a URL the TV can play right now. Everything else - the site scraping, the session
 * dance, the headless browser - stays on this box so the Fire TV only ever sees a
 * small JSON document and a plain MP4/HLS link.
 *
 *   GET /health
 *   GET /search?q=apartment        -> { results: [{ id, name, year, kind, poster }] }
 *   GET /show?id=/tYOM5N           -> { id, kind, name, seasons: [{ number, episodes: [...] }] }
 *   GET /resolve?id=/eYOBgQ        -> { url, container, host, referer, cached }
 *   GET /resolve?id=/tYOM5N&season=2&episode=3
 */

const PORT = Number(process.env.RESOLVER_PORT || 8099);
const HOST = process.env.RESOLVER_HOST || '0.0.0.0';
const TOKEN = process.env.RESOLVER_TOKEN || '';
const CACHE_TTL_MS = Number(process.env.RESOLVER_CACHE_MS || 20 * 60 * 1000);
const DEADLINE_MS = Number(process.env.RESOLVER_TIMEOUT_MS || 90_000);

const streams = createStreamCache({dir:process.env.MARQUEE_STREAM_CACHE, maxEntries:128});
const health = require('./lib/media-health').mediaHealth();
const ranges = createRangeCache({fetch: health.fetch});
const cache = new Map();
const inflight = new Map();

/**
 * A public hostname is an open door, and behind it is a browser on a home machine.
 * The budget is deliberately generous for a household (a TV asks a handful of times
 * per episode) and useless for a scraper.
 */
const RATE_WINDOW_MS = Number(process.env.RESOLVER_RATE_WINDOW_MS || 10 * 60 * 1000);
const RATE_MAX = Number(process.env.RESOLVER_RATE_MAX || 60);
const rate = new Map();

function clientIp(req) {
  // Behind Cloudflare the socket is always the tunnel, so the real caller is here.
  const forwarded = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function allow(ip) {
  const now = Date.now();
  const entry = rate.get(ip);
  if (!entry || entry.resetAt <= now) {
    rate.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    if (rate.size > 1000) {
      for (const [key, value] of rate) if (value.resetAt <= now) rate.delete(key);
    }
    return { ok: true, remaining: RATE_MAX - 1 };
  }
  if (entry.count >= RATE_MAX) {
    return { ok: false, remaining: 0, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count++;
  return { ok: true, remaining: RATE_MAX - entry.count };
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cachePut(key, value, ttlMs = CACHE_TTL_MS) {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (cache.size > 500) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
    if (oldest) cache.delete(oldest[0]);
  }
}

/** One resolve per key at a time: two viewers on the same episode share the work. */
async function once(key, work) {
  const running = inflight.get(key);
  if (running) return running;
  const task = work().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

/** A hung scrape must not hold a request (or the queue behind it) forever. */
function withDeadline(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

/**
 * The signed URLs these hosts mint only answer to the IP that minted them, so a
 * TV on another network (or a desktop on a different ISP) gets 403 even though the
 * resolve itself succeeded. `/stream` fetches the file from this box - the minting
 * IP - and pipes the bytes back, which removes the IP binding for the viewer.
 *
 * The token is an HMAC over the upstream URL, so this is never an open proxy: only
 * URLs this resolver itself resolved can be streamed, and the secret dies with the
 * process unless RESOLVER_STREAM_SECRET is set.
 */
const STREAM_SECRET =
  process.env.RESOLVER_STREAM_SECRET || TOKEN || crypto.randomBytes(32).toString('hex');
const STREAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/124.0.0.0 Safari/537.36';

function streamToken(url, referer) {
  const body = Buffer.from(JSON.stringify({ u: url, r: referer || '', exp: Date.now()+6*3600000 }), 'utf8').toString('base64url');
  const mac = crypto.createHmac('sha256', STREAM_SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function readStreamToken(token) {
  const dot = String(token || '').lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'utf8');
  const mac = Buffer.from(
    crypto.createHmac('sha256', STREAM_SECRET).update(body).digest('base64url'),
    'utf8'
  );
  if (given.length !== mac.length || !crypto.timingSafeEqual(given, mac)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!Number.isSafeInteger(payload.exp) || payload.exp < Date.now()) return null;
    const parsed = new URL(payload.u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return { url: parsed.toString(), referer: typeof payload.r === 'string' ? payload.r : '' };
  } catch {
    return null;
  }
}

/**
 * The URL a client used to reach us, so `/stream` links work over the LAN, a
 * Cloudflare tunnel or Tailscale without configuration. Forwarded headers win
 * because a tunnel terminates TLS in front of us.
 */
function publicBase(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost')
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

/**
 * Streams an upstream file back to the caller with Range passthrough, so seeking
 * works and memory stays flat. The upstream sees this box's IP - the minting IP -
 * which is the whole point.
 */
async function streamUpstream(req, res, target) {
  // Use the same HTTP client as the replay probe that received this signed link.
  const replay = target.referer?.startsWith('https://ok.ru/videoembed/');
  const headers = replay ? { Referer: target.referer } :
    { 'User-Agent': STREAM_UA, Referer: target.referer || 'https://web.wootly.ch/' };
  if (req.headers.range) headers.Range = req.headers.range;
  // Bound connection time without cutting off a healthy movie after 30 seconds.
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 30_000);
  res.once('close', () => {
    clearTimeout(deadline);
    if (!res.writableFinished) controller.abort();
  });
  let upstream;
  try {
    upstream = await ranges.fetchRange(target.url, {
      headers,
      redirect: replay ? 'error' : 'follow',
      signal: controller.signal
    });
  } catch (error) {
    return json(res, 502, { error: 'upstream unavailable' });
  }
  if (!upstream.ok || !upstream.body) {
    await upstream.body?.cancel().catch(() => {});
    // 403 here means the CDN no longer accepts this box's IP for that link; that is
    // a resolver-side problem the viewer cannot fix, so report it honestly.
    if ([400,401,403,404,410].includes(upstream.status)) {
      streams.invalidate(target.url);
      ranges.invalidate(target.url);
    }
    if (upstream.status === 429) {
      res.setHeader('Retry-After', upstream.headers.get('retry-after') || '60');
      return json(res,429,{error:'Source busy'});
    }
    return json(res, 502, { error: `upstream returned ${upstream.status}` });
  }
  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  const isHls = contentType.includes('mpegurl') || /\.m3u8(?:$|[?#])/i.test(upstream.url || target.url);
  if (isHls) {
    let playlist;
    try {
      playlist = await readHlsPlaylist(upstream.body);
    } catch {
      return json(res, 502, { error: 'upstream playlist unavailable' });
    }
    const base = publicBase(req);
    const rewritten = rewriteHlsPlaylist(playlist, upstream.url || target.url, (url) =>
      `${base}/stream?t=${encodeURIComponent(streamToken(url, target.referer))}`
    );
    const body = Buffer.from(rewritten, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/vnd.apple.mpegurl',
      'Content-Length': body.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    });
    return res.end(body);
  }
  clearTimeout(deadline);
  const passthrough = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];
  const out = {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  };
  for (const name of passthrough) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
  res.writeHead(upstream.status === 206 ? 206 : 200, out);
  Readable.fromWeb(upstream.body)
    .on('error', () => res.destroy())
    .pipe(res);
}

const recommendationStore = new Store(join(process.env.MARQUEE_DATA_DIR || join(__dirname, 'data'), 'marquee.sqlite'));
const recommendationService = new RecommendationService(recommendationStore, new Metadata(recommendationStore), query =>
  withDeadline(goojara.search(query), DEADLINE_MS, 'availability search'));
const recommendationHandler = createRecommendationHandler({ store: recommendationStore, service: recommendationService, json });

/**
 * A TV remote is a bad keyboard, so the token can also live in the path:
 * `https://host/t/<token>/search?q=…`. The app only ever stores one string, and a
 * proxy in front needs no knowledge of it.
 */
function splitTokenPath(pathname) {
  const match = pathname.match(/^\/t\/([^/]+)(\/.*)?$/);
  if (!match) return { path: pathname, token: '' };
  return { path: match[2] || '/', token: decodeURIComponent(match[1]) };
}

function authorised(req, url, pathToken) {
  if (!TOKEN) return true;
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  return bearer === TOKEN || url.searchParams.get('token') === TOKEN || pathToken === TOKEN;
}

// The episode picker and playback share one listing, including in-flight loads.
async function loadShow(id) {
  const key = 'show:' + id;
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };
  return once(key, async () => {
    const data = await withDeadline(goojara.show(id), DEADLINE_MS, 'show');
    if (data.kind === 'movie' || data.seasons?.some(s => s.episodes?.length)) {
      cachePut(key, data, 6 * 60 * 60 * 1000);
    }
    return data;
  });
}

async function findEpisode(showId, season, episode) {
  const data = await loadShow(showId);
  const seasons = data.seasons || [];
  const wanted = seasons.find((row) => Number(row.number) === Number(season));
  return wanted?.episodes.find((row) => Number(row.number) === Number(episode));
}

async function playbackFor(key, resolve) {
  const saved = streams.get(key);
  if (saved) return saved;
  return once(key, async () => {
    const value = await withDeadline(resolve(), DEADLINE_MS, 'resolve');
    streams.put(key,value,CACHE_TTL_MS);
    return value;
  });
}
function signedUrl(req,p) {
  return publicBase(req) + (p.container === 'hls' ? '/stream.m3u8?t=' : '/stream?t=') + streamToken(p.url,p.referer);
}
const replays=createReplays({cacheGet,cachePut,once,playbackFor,sign:signedUrl,json});
const media=startMedia(async (req,res)=>{
  const target=readStreamToken(new URL(req.url,'https://localhost').searchParams.get('t'));
  if(!target) return json(res,403,{error:'Invalid or expired stream'});
  return streamUpstream(req,res,target);
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const split = splitTokenPath(url.pathname);
  const path = split.path.replace(/\/+$/, '') || '/';

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization,content-type',
        'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS'
      });
      return res.end();
    }

    if (path === '/' || path === '/health') {
      return json(res, 200, {
        status: 'ok',
        service: 'marquee-resolver',
        version: require('./package.json').version,
        uptimeS: Math.round(process.uptime()),
        cached: cache.size
      });
    }

    // /stream is authenticated by its own HMAC token and a video request makes many
    // Range fetches, so it bypasses the bearer token and the coarse rate limiter.
    if (path === '/stream' || path === '/stream.m3u8') {
      const target = readStreamToken(url.searchParams.get('t'));
      if (!target) return json(res, 400, { error: "missing or invalid 't'" });
      return streamUpstream(req, res, target);
    }

    if (!authorised(req, url, split.token)) return json(res, 401, { error: 'unauthorised' });

    const quota = allow(clientIp(req));
    if (!quota.ok) {
      res.setHeader('Retry-After', String(quota.retryAfter || 60));
      return json(res, 429, { error: 'too many requests', retryAfterS: quota.retryAfter });
    }

    if (path === '/v1/media-route' && media) return json(res,200,media.config);
    if (path === '/v1/media-stats') return json(res,200,{streams:streams.stats(),ranges:ranges.stats(),health:health.stats()});
    if (['/replays/basketball','/replays/basketball/resolve'].includes(path) && process.env.MARQUEE_REPLAY_LISTINGS === '1')
      return await replays(req,res,url,path);

    if (await recommendationHandler(req, res, url, path)) return;

    if (path === '/search') {
      const query = (url.searchParams.get('q') || '').trim();
      if (query.length < 2) return json(res, 400, { error: "missing 'q'" });
      const key = 'search:' + query.toLowerCase();
      const cached = cacheGet(key);
      if (cached) return json(res, 200, { results: cached, cached: true });
      const results = await once(key, () =>
        withDeadline(goojara.search(query), DEADLINE_MS, 'search')
      );
      cachePut(key, results, 10 * 60 * 1000);
      return json(res, 200, { results });
    }

    if (path === '/show') {
      const id = url.searchParams.get('id') || '';
      if (!id) return json(res, 400, { error: "missing 'id'" });
      return json(res, 200, await loadShow(id));
    }

    if (path === '/resolve') {
      const id = url.searchParams.get('id') || '';
      const season = url.searchParams.get('season');
      const episode = url.searchParams.get('episode');
      const host = url.searchParams.get('host') || null;
      if (!id) return json(res, 400, { error: "missing 'id'" });

      let episodeId = id;
      let label = '';
      if (season !== null || episode !== null) {
        const found = await findEpisode(id, season ?? 1, episode ?? 1);
        if (!found) return json(res, 404, { error: 'requested episode unavailable' });
        episodeId = found.id;
        label = `${found.season}x${found.number} ${found.name}`;
      }

      const key = `resolve:${episodeId}:${host || 'auto'}`;
      const cached = streams.get(key);
      const playback = cached || await playbackFor(key, () => goojara.resolve(episodeId,{preferred:host}));
      const payload = {
        id: episodeId,
        label,
        ...playback,
        // Absolute, served from the same base the client used. Prefer `streamUrl`
        // when the viewer is not on the resolver's own network.
        streamUrl: publicBase(req) + (playback.container === 'hls' ? '/stream.m3u8?t=' : '/stream?t=') +
          streamToken(playback.url, playback.referer)
      };
      if (cached) payload.cached = true;
      return json(res, 200, payload);
    }

    return json(res, 404, { error: 'not found', paths: ['/health', '/search', '/show', '/resolve', '/stream'] });
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return json(res, 502, { error: message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`marquee-resolver listening on http://${HOST}:${server.address().port}`);
  if (process.send) process.send({ port: server.address().port });
  console.log(`  source: ${goojara.BASE}`);
  if (TOKEN) console.log('  auth: bearer token required');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`\n${signal}: shutting down`);
    media?.server.close();
    server.close();
    await shutdown();
    recommendationStore.close();
    process.exit(0);
  });
}

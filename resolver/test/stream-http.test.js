'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('Media3 can identify the signed HLS path and follow nested media links', async (t) => {
  const source = createServer((req, res) => {
    if (req.url === '/master.m3u8') return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000\nlow/list.m3u8');
    if (req.url === '/low/list.m3u8') return res.end('#EXTM3U\n#EXTINF:4,\npart.ts');
    if (req.url === '/low/part.ts' && req.headers.range === 'bytes=0-2') {
      res.writeHead(206, { 'Content-Range': 'bytes 0-2/10' });
      return res.end('abc');
    }
    res.writeHead(404).end();
  });
  source.listen(0, '127.0.0.1');
  await once(source, 'listening');
  const dir = mkdtempSync(join(tmpdir(), 'marquee-stream-'));
  const child = fork(join(__dirname, '../server.js'), [], {
    silent: true,
    execArgv: ['--require', join(__dirname, 'fixtures/local-playback.js')],
    env: {
      ...process.env, RESOLVER_PORT: '0', RESOLVER_HOST: '127.0.0.1', RESOLVER_TOKEN: 'local-test',
      MARQUEE_DATA_DIR: dir, TEST_PLAYLIST: `http://127.0.0.1:${source.address().port}/master.m3u8`
    }
  });
  t.after(async () => {
    source.close();
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(10000) });
  const base = `http://127.0.0.1:${ready.port}`;
  const headers = { Authorization: 'Bearer local-test' };
  for (const pair of ['season=1&episode=3', 'season=2&episode=4']) {
    const missing = await fetch(base + '/resolve?id=show&' + pair, { headers });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).streamUrl, undefined);
  }
  const exact = await fetch(base + '/resolve?id=show&season=2&episode=3', { headers });
  assert.equal((await exact.json()).id, '/e12345');
  const listing = await fetch(base + '/show?id=show', { headers });
  assert.equal((await listing.json()).cached, true);
  const response = await fetch(base + '/resolve?id=fixture', { headers: { Authorization: 'Bearer local-test' } });
  assert.equal(response.status, 200);
  const { streamUrl } = await response.json();
  assert.equal(new URL(streamUrl).pathname, '/stream.m3u8');
  assert.equal((await fetch(base + '/stream.m3u8?t=invalid')).status, 400);
  let url = streamUrl;
  for (let i = 0; i < 2; i++) {
    const manifest = await fetch(url);
    assert.equal(manifest.headers.get('content-type'), 'application/vnd.apple.mpegurl');
    url = (await manifest.text()).trim().split('\n').at(-1);
    assert.equal(new URL(url).origin, base);
  }
  const segment = await fetch(url, { headers: { Range: 'bytes=0-2' } });
  assert.equal(segment.status, 206);
  assert.equal(segment.headers.get('content-range'), 'bytes 0-2/10');
  assert.equal(await segment.text(), 'abc');
});

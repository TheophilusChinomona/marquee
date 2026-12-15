'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rewriteHlsPlaylist, readHlsPlaylist } = require('../lib/hls');

test('rewrites segment, variant and URI attribute links against the final playlist URL', () => {
  const targets = [];
  const input = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=AES-128,URI="../keys/key.bin?sig=abc"',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",URI="audio/index.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000',
    'variants/720p.m3u8?token=x',
    '#EXTINF:4.0,',
    '../segments/0001.ts?sig=y'
  ].join('\n');

  const output = rewriteHlsPlaylist(
    input,
    'https://cdn.example/watch/master.m3u8',
    (url) => {
      targets.push(url);
      return `https://resolver.example/stream?t=${encodeURIComponent(url)}`;
    }
  );

  assert.deepEqual(targets, [
    'https://cdn.example/keys/key.bin?sig=abc',
    'https://cdn.example/watch/init.mp4',
    'https://cdn.example/watch/audio/index.m3u8',
    'https://cdn.example/watch/variants/720p.m3u8?token=x',
    'https://cdn.example/segments/0001.ts?sig=y'
  ]);
  assert.match(output, /#EXT-X-KEY:METHOD=AES-128,URI="https:\/\/resolver\.example\/stream\?t=/);
  assert.match(output, /#EXT-X-STREAM-INF:BANDWIDTH=1000000\nhttps:\/\/resolver\.example\/stream\?t=/);
});

test('leaves inline and non-URL tag data unchanged', () => {
  const input = '#EXTM3U\n#EXT-X-KEY:METHOD=NONE,URI="data:text/plain,abc"\n#EXTINF:4,\nsegment.ts';
  const output = rewriteHlsPlaylist(input, 'https://cdn.example/list.m3u8', (url) => `/stream?${url}`);
  assert.equal(output, '#EXTM3U\n#EXT-X-KEY:METHOD=NONE,URI="data:text/plain,abc"\n#EXTINF:4,\n/stream?https://cdn.example/segment.ts');
});

test('does not sign external, non-http, or credential-bearing child URLs', () => {
  const signed = [];
  const output = rewriteHlsPlaylist(
    '#EXTM3U\nhttps://keys.example/key.bin\n//cdn.example/segment.ts\nhttps://user:pass@cdn.example/secret.ts\nftp://cdn.example/old.ts\nlocal.ts',
    'https://cdn.example/list.m3u8',
    (url) => {
      signed.push(url);
      return `/stream?t=${encodeURIComponent(url)}`;
    }
  );

  assert.deepEqual(signed, ['https://cdn.example/segment.ts', 'https://cdn.example/local.ts']);
  assert.match(output, /https:\/\/keys\.example\/key\.bin/);
  assert.match(output, /\/stream\?t=https%3A%2F%2Fcdn\.example%2Fsegment\.ts/);
  assert.match(output, /https:\/\/user:pass@cdn\.example\/secret\.ts/);
  assert.match(output, /ftp:\/\/cdn\.example\/old\.ts/);
});

test('reads HLS playlists within a byte limit and cancels oversized bodies', async () => {
  const playlist = await readHlsPlaylist(new Response('#EXTM3U\nsegment.ts').body, 64);
  assert.equal(playlist, '#EXTM3U\nsegment.ts');

  await assert.rejects(
    readHlsPlaylist(new Response('x'.repeat(65)).body, 64),
    { code: 'ERR_HLS_PLAYLIST_TOO_LARGE' }
  );
});

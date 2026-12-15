'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pressPlay } = require('../lib/browser');
const { looksLikeMedia } = require('../lib/verify');

test('the embedded playback form gets one click and no duplicate submissions', async () => {
  let clicks = 0;
  const frame = {
    url: () => 'https://web.wootly.ch/player',
    locator: (selector) => ({ count: async () => selector === '#jgb' ? 1 : 0 }),
    frameElement: async () => ({ click: async () => { clicks++; } })
  };
  await pressPlay({ frames: () => [frame] });
  assert.equal(clicks, 1);
});

test('an error page at a media URL is not playable', () => {
  assert.equal(looksLikeMedia('https://example.org/a.mp4', 'text/html; charset=utf-8'), false);
  assert.equal(looksLikeMedia('https://example.org/a.m3u8', 'application/json'), false);
  assert.equal(looksLikeMedia('https://example.org/a.mp4', 'application/octet-stream'), true);
  assert.equal(looksLikeMedia('https://example.org/a', 'video/mp4'), true);
});

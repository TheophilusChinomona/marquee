'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mediaHealth} = require('../lib/media-health');
test('relay pauses only the throttled origin until Retry-After', async () => {
  for (const value of ['60', new Date(60000).toUTCString(), 'invalid']) {
    let time = 0, calls = 0;
    const relay = mediaHealth(async () => ++calls === 1 ?
      new Response(null,{status:429,headers:{'Retry-After':value}}) : new Response(), () => time);
    await relay.fetch('https://example.org/a');
    time = 15000;
    assert.equal((await relay.fetch('https://example.org/b')).headers.get('retry-after'),'45');
    assert.equal((await relay.fetch('https://example.net/a')).status,200);
    assert.deepEqual(relay.stats(),{paused:1,avoided:1,throttles:1});
    time = 60000;
    assert.equal((await relay.fetch('https://example.org/b')).status,200);
    assert.equal(calls,3);
  }
});

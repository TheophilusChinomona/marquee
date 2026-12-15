'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {verify} = require('../lib/verify');

test('a transient media failure retries once with the same range', async t => {
  for (const failure of [0, 502, 504]) {
    let n = 0;
    const mock = t.mock.method(globalThis, 'fetch', async (_, opts) => {
      assert.equal(opts.headers.Range, 'bytes=0-1023');
      if (++n === 1) {
        if (!failure) throw new Error('connection lost');
        return new Response(null,{status:failure});
      }
      return new Response(null,{status:206,headers:{'Content-Type':'video/mp4'}});
    });
    assert.equal((await verify('https://media.example/video')).ok,true);
    assert.equal(n,2);
    mock.mock.restore();
  }
});

test('probes respect permanent errors, rate limits and a two-attempt maximum', async t => {
  for (const status of [403,404,410,429,503]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null,{status}));
    assert.equal((await verify('https://media.example/video')).ok,false);
    assert.equal(mock.mock.callCount(), status === 503 ? 2 : 1);
    mock.mock.restore();
  }
});

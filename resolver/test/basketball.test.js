'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseListings } = require('../resolvers/basketball');

const heading = '<h3><a href="/sixers-vs-magic">Philadelphia 76ers vs Orlando Magic - NBA - Full Game Replay - December 14, 2026</a></h3>';

test('basketball headings yield dated, deduplicated game pages in newest-first order', () => {
  const older = heading.replace('14,', '12,').replace('- NBA -', '- WNBA -');
  const items = parseListings(older + heading + heading);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    league: 'NBA', date: '2026-12-14', matchup: 'Philadelphia 76ers vs Orlando Magic',
    pageUrl: 'https://basketball-video.com/sixers-vs-magic'
  });
  assert.equal(items[1].league, 'WNBA');
});

test('ignore unrelated links, embeds and highlights', () => {
  for (const value of ['https://example.org/redirect', '//example.org', '/a?url=b', '/a#fragment']) {
    assert.deepEqual(parseListings(heading.replace('/sixers-vs-magic', value)), []);
  }
  assert.deepEqual(parseListings(heading.replace('Full Game Replay', 'Highlights')), []);
  assert.deepEqual(parseListings('<iframe src="https://example.org/"></iframe>'), []);
});

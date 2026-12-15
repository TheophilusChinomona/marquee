'use strict';

// Exercise the real HTTP server and relay without launching a browser or contacting a provider.
require('../../resolvers/goojara').show = async () => ({
  seasons: [{ number: 2, episodes: [{ id: '/e12345', season: 2, number: 3, name: 'Fixture' }] }]
});
require('../../resolvers/goojara').resolve = async () => ({
  url: process.env.TEST_PLAYLIST,
  container: 'hls'
});

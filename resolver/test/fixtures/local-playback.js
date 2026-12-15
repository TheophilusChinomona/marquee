'use strict';

// Exercise the real HTTP server and relay without launching a browser or contacting a provider.
require('../../resolvers/goojara').resolve = async () => ({
  url: process.env.TEST_PLAYLIST,
  container: 'hls'
});

'use strict';

// Keep the relay quiet across concurrent players after a provider asks us to pause.
function mediaHealth(request = globalThis.fetch, now = Date.now) {
  const pauses = new Map();
  let throttles = 0, avoided = 0;
  async function fetch(url, options) {
    const origin = new URL(url).origin;
    const until = pauses.get(origin);
    if (until > now()) {
      avoided++;
      return new Response(null, { status: 429, headers: {
        'Retry-After': String(Math.ceil((until - now()) / 1000))
      } });
    }
    pauses.delete(origin);
    const response = await request(url, options);
    if (response.status === 429) {
      throttles++;
      const raw = response.headers.get('retry-after') || '';
      const time = /^\d+$/.test(raw) ? now() + Number(raw) * 1000 : Date.parse(raw);
      const end = Number.isSafeInteger(time) && time > now() ? time : now() + 60000;
      pauses.set(origin, Math.max(pauses.get(origin) || 0, end));
      if (pauses.size > 256) pauses.delete(pauses.keys().next().value);
    }
    return response;
  }
  return { fetch, stats: () => ({
    throttles, avoided, paused: [...pauses.values()].filter(t => t > now()).length
  }) };
}
module.exports = { mediaHealth };

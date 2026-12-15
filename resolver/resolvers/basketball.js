'use strict';

const source = 'https://basketball-video.com/';

// Only the homepage's dated matchup headings. Never expose arbitrary embeds,
// score summaries or untrusted off-site destinations from the page.
function parseListings(html) {
  const items = new Map();
  const heading = /<h3>\s*<a\s+href="(\/[a-z0-9-]{1,240})"[^>]*>([^<]{1,260})<\/a>/gi;
  for (const [, path, raw] of html.matchAll(heading)) {
    const parts = raw.trim().split(/\s+-\s+/);
    if (parts.length !== 4 || !/^(NBA|WNBA)$/i.test(parts[1]) ||
        !/^Full Game Replay$/i.test(parts[2]) || !/^[a-z0-9 .'-]+ vs\.? [a-z0-9 .'-]+$/i.test(parts[0]) ||
        !/^[a-z]+ \d{1,2}, \d{4}$/i.test(parts[3])) continue;
    const time = Date.parse(parts[3] + ' UTC');
    if (!Number.isFinite(time)) continue;
    const date = new Date(time).toISOString().slice(0, 10);
    const league = parts[1].toUpperCase();
    const matchup = parts[0].replace(/\s+/g, ' ');
    items.set([date, league, matchup].join('|'), { date, league, matchup, pageUrl: new URL(path, source).href });
    if (items.size === 25) break;
  }
  return [...items.values()].sort((a, b) => b.date.localeCompare(a.date));
}

async function basketballListings() {
  const response = await fetch(source, { signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!response.ok) throw new Error('basketball listings unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('basketball page too large');
    chunks.push(chunk);
  }
  const items = parseListings(Buffer.concat(chunks).toString('utf8'));
  if (!items.length) throw new Error('no dated basketball listings found');
  return { source, fetchedAt: new Date().toISOString(), items };
}

module.exports = { parseListings, basketballListings };

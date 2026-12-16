import type { MediaItem } from '../api/types';

/* ---------- NBA matchup parsing (parity with Fire TV LiveChoices.kt) ---------- */

const HOUR_MS = 3_600_000;
const GAME_LENGTH_MS = 4 * HOUR_MS;
const NBA_CATEGORY = /\bUSA\s+NBA\b/i;
const EVENT_SLOT = /\bW?NBA\s+(?:LIVE|GAME)\s*(?:\[[^\]]*\]\s*)?\d+\s*(?:\[([^\]]*)\])?/i;
const VERSUS = /\s+(?:vs?\.?|at|@)\s+/i;
const VERSUS_GLOBAL = /\s+(?:vs?\.?|at|@)\s+/gi;
const DATE_TEXT =
  /(?:@\s*)?([A-Za-z]{3}\s+\d{1,2}\s+\d{1,2}:\d\d\s*[AP]M|\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/i;
const DATE_TEXT_GLOBAL = new RegExp(DATE_TEXT.source, 'gi');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function isNbaCategoryName(name: string | undefined): boolean {
  return !!name && NBA_CATEGORY.test(name);
}

export function isEventSlot(name: string): boolean {
  return EVENT_SLOT.test(name);
}

/** Offset (ms) of America/New_York from UTC at the given instant. */
function easternOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

function easternToUtc(y: number, mo: number, d: number, h: number, mi: number, s = 0): number {
  const naive = Date.UTC(y, mo, d, h, mi, s);
  let result = naive - easternOffsetMs(naive);
  result = naive - easternOffsetMs(result);
  return result;
}

function validParts(y: number, mo: number, d: number, h: number, mi: number): boolean {
  const probe = new Date(Date.UTC(y, mo, d, h, mi));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === mo &&
    probe.getUTCDate() === d &&
    h < 24 &&
    mi < 60
  );
}

/** Stamps without a year are US Eastern; choose the nearest calendar year to `now`. */
function parseStamp(stamp: string, now: number): number | null {
  const iso = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(stamp);
  if (iso) {
    const [y, mo, d, h, mi, s] = iso.slice(1).map(Number);
    return validParts(y, mo - 1, d, h, mi) ? easternToUtc(y, mo - 1, d, h, mi, s) : null;
  }
  const m = /^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d\d)\s*([AP]M)$/i.exec(stamp.trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const day = Number(m[2]);
  const minute = Number(m[4]);
  let hour = Number(m[3]);
  if (hour < 1 || hour > 12) return null;
  hour = (hour % 12) + (m[5].toUpperCase() === 'PM' ? 12 : 0);
  const year = new Date(now).getUTCFullYear();
  let best: number | null = null;
  for (const y of [year - 1, year, year + 1]) {
    if (!validParts(y, month, day, hour, minute)) continue;
    const t = easternToUtc(y, month, day, hour, minute);
    if (best === null || Math.abs(t - now) < Math.abs(best - now)) best = t;
  }
  return best;
}

export interface LiveGame {
  teams: string;
  tip: number | null;
}

/** Scheduled start is within the last four hours. */
export function gameScheduledNow(game: LiveGame, now: number): boolean {
  return game.tip !== null && now - game.tip >= 0 && now - game.tip <= GAME_LENGTH_MS;
}

/** Tip-off is unknown, up to a day away, or still inside its four-hour window. */
export function gameInCurrentWindow(game: LiveGame, now: number): boolean {
  return game.tip === null || (now - game.tip >= -24 * HOUR_MS && now - game.tip <= GAME_LENGTH_MS);
}

export function gameLabel(game: LiveGame, now: number): string {
  const tip = game.tip;
  if (tip === null) return 'Game time unknown';
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (tip > now) {
    return `${new Date(tip).toLocaleDateString([], { weekday: 'short' })} ${time(tip)}`;
  }
  if (now - tip <= GAME_LENGTH_MS) return `Scheduled from ${time(tip)}`;
  return 'Earlier game';
}

function normaliseTeams(raw: string): string {
  return raw
    .replace(DATE_TEXT_GLOBAL, '')
    .replace(VERSUS_GLOBAL, (sep) => (/at|@/i.test(sep) ? ' at ' : ' vs '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extracts "Team vs Team" and a tip-off time from provider names such as "NBA LIVE 03 [Lakers vs Celtics @ Dec 16 7:30 PM]". */
export function parseGame(name: string, now: number): LiveGame | null {
  const value = EVENT_SLOT.exec(name)?.[1]?.trim();
  if (!value) return null;
  const teams = normaliseTeams(value.split(' (')[0]);
  if (!VERSUS.test(teams)) return null;
  const stamp = DATE_TEXT.exec(value)?.[1];
  return { teams, tip: stamp ? parseStamp(stamp, now) : null };
}

/** Event channels in the NBA categories stay visible only inside their game window. */
export function isVisibleEvent(name: string, now: number): boolean {
  if (!isEventSlot(name)) return true;
  const game = parseGame(name, now);
  return !!game && gameInCurrentWindow(game, now);
}

/* ---------- Per-profile channel stars ---------- */

export const STAR_KEY_PREFIX = 'marquee.live.stars.';

export function starKey(scope: string): string {
  return STAR_KEY_PREFIX + scope;
}

export function readStars(scope: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(starKey(scope)) || '[]');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Returns false when device storage is unavailable (stars stay in memory only). */
export function writeStars(scope: string, ids: string[]): boolean {
  try {
    localStorage.setItem(starKey(scope), JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
}

/* ---------- Browsing model ---------- */

export interface GuideChannel {
  item: MediaItem;
  /** Cleaned title for display (NBA matchups collapse to "Team vs Team"). */
  title: string;
  game: LiveGame | null;
  starred: boolean;
}

export interface BrowseOptions {
  query: string;
  starredOnly: boolean;
  activeGamesOnly: boolean;
  nba: boolean;
  now: number;
}

export interface BrowseResult {
  channels: GuideChannel[];
  /** True when "active games" was requested but nothing was live, so everything is shown. */
  gameFallback: boolean;
}

/**
 * Builds the full, ordered channel list: starred first (original provider order within
 * each group), searched, optionally restricted to games that are on now. Works over the
 * whole loaded category so favourites and late-page games are never missed.
 */
export function browseChannels(
  items: MediaItem[],
  stars: ReadonlySet<string>,
  { query, starredOnly, activeGamesOnly, nba, now }: BrowseOptions,
): BrowseResult {
  const needle = query.trim().toLowerCase();
  let base: GuideChannel[] = [];
  for (const item of items) {
    const inNba = nba || isNbaCategoryName(item.categoryName);
    if (inNba && !isVisibleEvent(item.name, now)) continue;
    const game = inNba ? parseGame(item.name, now) : null;
    base.push({ item, title: game?.teams ?? item.name, game, starred: stars.has(item.ref.id) });
  }

  let gameFallback = false;
  if (nba && activeGamesOnly) {
    const live = base.filter((c) => c.game && gameScheduledNow(c.game, now));
    if (live.length > 0) {
      live.sort((a, b) => (a.game?.tip ?? Infinity) - (b.game?.tip ?? Infinity));
      base = live;
    } else {
      gameFallback = true;
    }
  }

  if (needle) {
    base = base.filter(
      (c) => c.title.toLowerCase().includes(needle) || c.item.name.toLowerCase().includes(needle),
    );
  }
  if (starredOnly) base = base.filter((c) => c.starred);

  const ordered = [...base.filter((c) => c.starred), ...base.filter((c) => !c.starred)];
  return { channels: ordered, gameFallback };
}

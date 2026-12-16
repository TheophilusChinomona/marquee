import type { QueueItem, TrackInfo } from '../api/types';

/** Formats milliseconds as m:ss or h:mm:ss. */
export function formatClock(ms: number): string {
  const totalSecs = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/** Clamps a volume (0-100) after applying a delta. */
export function nextVolume(current: number, delta: number): number {
  return Math.min(100, Math.max(0, Math.round(current + delta)));
}

const EPISODE_PREFIX =
  /^(?:s\d+\s*[-·.]?\s*e\d+|season\s*\d+\s*[,\-·.]?\s*episode\s*\d+|episode\s*\d+|ep\.?\s*\d+|e\d+)[\s\-–—:·.|]*/i;
const GENERIC_EPISODE = /^(?:episode|ep\.?)(?:\s*\d+)?$/i;

/**
 * Removes "S1 E2", "Episode 2" style prefixes and placeholder names so an episode label is not
 * repeated next to its title. Returns an empty string when nothing meaningful remains.
 */
export function cleanEpisodeTitle(title: string | undefined | null): string {
  let text = (title ?? '').trim();
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(EPISODE_PREFIX, '').trim();
  }
  if (!text || GENERIC_EPISODE.test(text)) return '';
  return text;
}

export function episodeLabel(season: number, number: number): string {
  return `S${season} · E${number}`;
}

export interface EpisodeText {
  /** e.g. "S1 · E2", or empty when unknown. */
  label: string;
  /** Meaningful episode title, or empty when it would only repeat the label. */
  title: string;
}

/** Combines the live snapshot episode title and its queue entry into one non-duplicated description. */
export function describeEpisode(
  episodeTitle: string | undefined,
  item: QueueItem | undefined,
  seriesName?: string,
): EpisodeText {
  let label = '';
  if (item) {
    label = episodeLabel(item.season, item.number);
  } else if (episodeTitle) {
    const parsed = /^s(\d+)\s*[-·.]?\s*e(\d+)/i.exec(episodeTitle.trim());
    if (parsed) label = episodeLabel(Number(parsed[1]), Number(parsed[2]));
  }
  let title = cleanEpisodeTitle(episodeTitle) || (episodeTitle ? '' : cleanEpisodeTitle(item?.title));
  if (title && seriesName && title.toLowerCase() === seriesName.trim().toLowerCase()) title = '';
  return { label, title };
}

export function trackLabel(track: TrackInfo): string {
  const title = track.title?.trim();
  const lang = track.lang?.trim();
  if (title && lang && !title.toLowerCase().includes(lang.toLowerCase())) return `${title} · ${lang.toUpperCase()}`;
  return title || (lang ? lang.toUpperCase() : `Track ${track.id}`);
}

/** Splits a queue into per-season groups, preserving order. */
export function groupBySeason(queue: QueueItem[]): { season: number; items: QueueItem[] }[] {
  const groups: { season: number; items: QueueItem[] }[] = [];
  for (const item of queue) {
    const last = groups[groups.length - 1];
    if (last && last.season === item.season) last.items.push(item);
    else groups.push({ season: item.season, items: [item] });
  }
  return groups;
}

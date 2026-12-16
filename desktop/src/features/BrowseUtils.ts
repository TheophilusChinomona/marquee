import type { CatalogSort, MediaItem } from '../api/types';
import { isSafeImageUrl } from '../components/TitleCard';

export const BROWSE_PAGE_LIMIT = 60;
export const SPOTLIGHT_MAX = 5;

export const SORT_OPTIONS: ReadonlyArray<{ value: CatalogSort; label: string }> = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'added', label: 'Recently added' },
  { value: 'year', label: 'Release year' },
  { value: 'title', label: 'Title A–Z' },
];

export function isCatalogSort(value: string): value is CatalogSort {
  return SORT_OPTIONS.some((option) => option.value === value);
}

/** Art for a spotlight slide: a wide backdrop when one exists, otherwise the poster. */
export function spotlightArt(item: MediaItem): { url: string; kind: 'backdrop' | 'poster' } | null {
  if (isSafeImageUrl(item.backdropUrl)) return { url: item.backdropUrl!, kind: 'backdrop' };
  if (isSafeImageUrl(item.posterUrl)) return { url: item.posterUrl!, kind: 'poster' };
  return null;
}

/**
 * Choose real titles from a loaded catalogue page to feature. Titles that have art win
 * (wide backdrops first); the original catalogue order is kept within each group.
 */
export function pickSpotlight(items: MediaItem[], max = SPOTLIGHT_MAX): MediaItem[] {
  const withBackdrop: MediaItem[] = [];
  const withPoster: MediaItem[] = [];
  for (const item of items) {
    const art = spotlightArt(item);
    if (art?.kind === 'backdrop') withBackdrop.push(item);
    else if (art) withPoster.push(item);
  }
  return [...withBackdrop, ...withPoster].slice(0, max);
}

/** 1-based page numbers to render, with `null` marking a collapsed run. */
export function pageWindow(current: number, total: number, siblings = 1): Array<number | null> {
  if (total <= 1) return [1];
  const pages = new Set<number>([1, total]);
  for (let p = current - siblings; p <= current + siblings; p++) {
    if (p >= 1 && p <= total) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const out: Array<number | null> = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined) {
      if (p - prev === 2) out.push(prev + 1);
      else if (p - prev > 2) out.push(null);
    }
    out.push(p);
  });
  return out;
}

export function pageCount(total: number, limit = BROWSE_PAGE_LIMIT): number {
  return Math.max(1, Math.ceil(total / limit));
}

/** Offset of the last page that still contains items. */
export function lastPageOffset(total: number, limit = BROWSE_PAGE_LIMIT): number {
  return (pageCount(total, limit) - 1) * limit;
}

export interface BrowseMemory {
  category: string;
  sort: CatalogSort;
  offset: number;
}

const DEFAULT_MEMORY: BrowseMemory = { category: '', sort: 'recommended', offset: 0 };
const memory = new Map<string, BrowseMemory>();

/** Browsing position survives Browse being unmounted (e.g. switching tabs) for this session. */
export function readBrowseMemory(key: string): BrowseMemory {
  return memory.get(key) ?? DEFAULT_MEMORY;
}

export function writeBrowseMemory(key: string, value: BrowseMemory): void {
  memory.set(key, value);
}

export function clearBrowseMemory(): void {
  memory.clear();
}

export function formatRuntime(ms?: number, minutes?: number): string | null {
  const total = ms && ms > 0 ? Math.round(ms / 60000) : minutes && minutes > 0 ? Math.round(minutes) : 0;
  if (!total) return null;
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

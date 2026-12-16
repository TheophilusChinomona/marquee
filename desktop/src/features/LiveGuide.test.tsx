import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Category, DesktopApi, EpgProgram, MediaItem } from '../api/types';
import LiveGuide, { selectCurrentAndNextProgram } from './LiveGuide';
import {
  browseChannels,
  isNbaCategoryName,
  parseGame,
  readStars,
  starKey,
} from './LiveGuideUtils';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// 2026-12-17 02:00 UTC = 21:00 US Eastern on 16 Dec.
const NOW = Date.UTC(2026, 11, 17, 2, 0);
const nowProvider = () => NOW;

const channel = (id: string, name: string, categoryId = 'all', categoryName?: string): MediaItem => ({
  ref: { kind: 'live', id },
  name,
  categoryId,
  categoryName,
});

const category = (id: string, name: string, count: number): Category => ({ id, name, kind: 'live', count });

function makeApi(
  items: MediaItem[],
  opts: { categories?: Category[]; epg?: Record<string, EpgProgram[]> } = {},
) {
  const catalogQuery = vi.fn(async (args: { categoryId?: string; offset?: number; limit?: number }) => {
    const pool = args.categoryId ? items.filter((i) => i.categoryId === args.categoryId) : items;
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 50;
    return { items: pool.slice(offset, offset + limit), total: pool.length, offset, limit };
  });
  const epgQuery = vi.fn(async (args: { channelIds: string[] }) => ({
    channels: Object.fromEntries(args.channelIds.map((id) => [id, opts.epg?.[id] ?? []])),
  }));
  const api = {
    catalogQuery,
    epgQuery,
    catalogCategories: async () => opts.categories ?? [],
  } as unknown as DesktopApi;
  return { api, catalogQuery, epgQuery };
}

function renderGuide(api: DesktopApi, extra: Partial<Parameters<typeof LiveGuide>[0]> = {}) {
  const props = {
    api,
    scope: 'p1',
    refreshStamp: 0,
    nowProvider,
    onPlayChannel: vi.fn(),
    onNotify: vi.fn(),
    ...extra,
  };
  render(<LiveGuide {...props} />);
  return props;
}

const guide = () => screen.getByRole('region', { name: 'TV programme guide' });
const rowNames = () =>
  Array.from(guide().querySelectorAll('.lg-channel-name')).map((n) => n.textContent);

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => channel(`c${i + 1}`, `Channel ${String(i + 1).padStart(3, '0')}`));

test('selectCurrentAndNextProgram picks the latest active programme and the following one', () => {
  const p = (id: string, startMs: number, endMs: number): EpgProgram => ({
    id,
    channelId: 'c',
    title: id,
    startMs,
    endMs,
  });
  const result = selectCurrentAndNextProgram([p('b', 200, 300), p('a', 100, 200)], 150);
  expect(result.current?.id).toBe('a');
  expect(result.next?.id).toBe('b');
  expect(result.progressPct).toBe(50);
});

test('parseGame cleans NBA slot names and reads Eastern tip-off times', () => {
  expect(isNbaCategoryName('USA NBA League Pass')).toBe(true);
  expect(isNbaCategoryName('UK Sports')).toBe(false);

  const game = parseGame('NBA LIVE 04 [Lakers vs Celtics @ 2026-12-16 20:00:00]', NOW);
  expect(game?.teams).toBe('Lakers vs Celtics');
  // 20:00 EST = 01:00 UTC next day.
  expect(game?.tip).toBe(Date.UTC(2026, 11, 17, 1, 0));

  const compact = parseGame('NBA GAME 7 [Knicks @ Nets Dec 16 7:30PM (HD)]', NOW);
  expect(compact?.teams).toBe('Knicks at Nets');
  expect(compact?.tip).toBe(Date.UTC(2026, 11, 17, 0, 30));

  expect(parseGame('NBA LIVE 12 [No game scheduled]', NOW)).toBeNull();
  expect(parseGame('ESPN HD', NOW)).toBeNull();
});

test('browseChannels puts stars first, searches the whole list and falls back when no game is live', () => {
  const items = [
    channel('a', 'Alpha'),
    channel('b', 'Bravo'),
    channel('z', 'Zulu'),
  ];
  const { channels } = browseChannels(items, new Set(['z']), {
    query: '',
    starredOnly: false,
    activeGamesOnly: false,
    nba: false,
    now: NOW,
  });
  expect(channels.map((c) => c.item.ref.id)).toEqual(['z', 'a', 'b']);

  const old = channel('g', 'NBA LIVE 01 [Heat vs Bulls @ 2026-12-01 20:00:00]', 'nba', 'USA NBA');
  const fallback = browseChannels([old, channel('h', 'NBA Lounge', 'nba', 'USA NBA')], new Set(), {
    query: '',
    starredOnly: false,
    activeGamesOnly: true,
    nba: true,
    now: NOW,
  });
  expect(fallback.gameFallback).toBe(true);
  // Stale game is hidden, ordinary channels remain.
  expect(fallback.channels.map((c) => c.item.ref.id)).toEqual(['h']);
});

test('starred channels from later pages are listed first and read from the scoped store', async () => {
  localStorage.setItem(starKey('p1'), JSON.stringify(['c130']));
  localStorage.setItem(starKey('other'), JSON.stringify(['c5']));
  const { api, catalogQuery } = makeApi(many(130));
  renderGuide(api);

  await waitFor(() => expect(rowNames()[0]).toBe('Channel 130'));
  expect(rowNames()[1]).toBe('Channel 001');
  expect(rowNames()).toHaveLength(50);
  // Whole category was fetched in bounded chunks, not just the first page.
  expect(catalogQuery.mock.calls.every(([a]) => (a.limit ?? 0) <= 200)).toBe(true);
  expect(screen.getByText('Page 1 of 3')).toBeTruthy();
});

test('starring a channel persists per profile and moves it to the top', async () => {
  const { api } = makeApi(many(4));
  const props = renderGuide(api);

  const star = await screen.findByRole('button', { name: 'Star Channel 003' });
  fireEvent.click(star);

  await waitFor(() => expect(rowNames()[0]).toBe('Channel 003'));
  expect(readStars('p1')).toEqual(['c3']);
  expect(readStars('p2')).toEqual([]);
  expect(screen.getByRole('button', { name: 'Unstar Channel 003' }).getAttribute('aria-pressed')).toBe('true');
  expect(props.onNotify).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Unstar Channel 003' }));
  await waitFor(() => expect(rowNames()[0]).toBe('Channel 001'));
  expect(readStars('p1')).toEqual([]);
});

test('channel search reaches channels on later pages and the starred filter narrows the list', async () => {
  localStorage.setItem(starKey('p1'), JSON.stringify(['c2']));
  const { api } = makeApi(many(120));
  renderGuide(api);

  await screen.findByRole('region', { name: 'TV programme guide' });
  fireEvent.change(screen.getByLabelText('Search channels'), { target: { value: '118' } });
  await waitFor(() => expect(rowNames()).toEqual(['Channel 118']));

  fireEvent.change(screen.getByLabelText('Search channels'), { target: { value: 'zzz' } });
  expect(await screen.findByText('No matching channels')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }));
  await waitFor(() => expect(rowNames()[0]).toBe('Channel 002'));

  fireEvent.click(screen.getByRole('button', { name: /^Starred/ }));
  await waitFor(() => expect(rowNames()).toEqual(['Channel 002']));
});

test('NBA category shows cleaned live matchups only, then falls back to every channel', async () => {
  const nba = (id: string, name: string) => channel(id, name, 'nba', 'USA NBA');
  const items = [
    nba('g1', 'NBA LIVE 01 [Lakers vs Celtics @ 2026-12-16 20:00:00]'),
    nba('g2', 'NBA LIVE 02 [Heat vs Bulls @ 2026-12-17 20:00:00]'),
    nba('g3', 'NBA LIVE 03 [Suns vs Jazz @ 2026-12-01 20:00:00]'),
    nba('lounge', 'NBA Lounge'),
  ];
  const { api } = makeApi(items, { categories: [category('nba', 'USA NBA', 4)] });
  renderGuide(api);

  fireEvent.click(await screen.findByRole('button', { name: 'USA NBA' }));
  await waitFor(() => expect(rowNames()).toEqual(['Lakers vs Celtics']));

  // Turning the filter off shows upcoming games and plain channels, still hiding the stale game.
  fireEvent.click(screen.getByRole('button', { name: 'Live games only' }));
  await waitFor(() => expect(rowNames()).toEqual(['Lakers vs Celtics', 'Heat vs Bulls', 'NBA Lounge']));
});

test('active-game filter falls back to all channels with a notice when nothing is live', async () => {
  const items = [
    channel('g2', 'NBA LIVE 02 [Heat vs Bulls @ 2026-12-17 20:00:00]', 'nba', 'USA NBA'),
    channel('lounge', 'NBA Lounge', 'nba', 'USA NBA'),
  ];
  const { api } = makeApi(items, { categories: [category('nba', 'USA NBA', 2)] });
  renderGuide(api);

  fireEvent.click(await screen.findByRole('button', { name: 'USA NBA' }));
  expect(await screen.findByText(/No games are scheduled live right now/)).toBeTruthy();
  expect(rowNames()).toEqual(['Heat vs Bulls', 'NBA Lounge']);
});

test('shows current and next programme from the guide and plays the selected channel', async () => {
  const epg: Record<string, EpgProgram[]> = {
    c1: [
      { id: 'p1', channelId: 'c1', title: 'Evening News', startMs: NOW - 600_000, endMs: NOW + 1_200_000 },
      { id: 'p2', channelId: 'c1', title: 'Late Film', startMs: NOW + 1_200_000, endMs: NOW + 6_000_000 },
    ],
  };
  const { api, epgQuery } = makeApi(many(2), { epg });
  const props = renderGuide(api);

  const row = await screen.findByRole('region', { name: 'TV programme guide' });
  await waitFor(() => expect(within(row).getByText('Evening News')).toBeTruthy());
  expect(within(row).getByText('Late Film')).toBeTruthy();
  expect(epgQuery).toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Watch channel' }));
  expect(props.onPlayChannel).toHaveBeenCalledWith(expect.objectContaining({ ref: { kind: 'live', id: 'c1' } }));

  fireEvent.click(within(row).getByText('Late Film'));
  expect(props.onNotify).toHaveBeenCalledWith(expect.stringContaining('Late Film starts at'));
});

test('shows an empty state when the provider has no live channels', async () => {
  const { api } = makeApi([]);
  renderGuide(api);
  expect(await screen.findByText('No live channels available')).toBeTruthy();
});

test('surfaces a load failure', async () => {
  const api = {
    catalogQuery: async () => {
      throw new Error('boom');
    },
  } as unknown as DesktopApi;
  renderGuide(api);
  expect(await screen.findByRole('alert')).toBeTruthy();
});

test('offers basketball replays when provided', async () => {
  const { api } = makeApi(many(1));
  const onReplays = vi.fn();
  renderGuide(api, { onReplays });
  fireEvent.click(await screen.findByRole('button', { name: 'Basketball replays' }));
  expect(onReplays).toHaveBeenCalled();
});

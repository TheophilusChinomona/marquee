import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { DesktopApi, HomeSectionsResponse, MediaItem } from '../api/types';
import Home from './Home';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const movie = (id: string, name: string, extra: Partial<MediaItem> = {}): MediaItem => ({
  ref: { kind: 'movie', id },
  name,
  categoryId: '1',
  ...extra,
});

const cacheStatus = {
  hasCatalogue: true,
  stale: false,
  liveCount: 0,
  movieCount: 10,
  seriesCount: 0,
  refreshing: false,
};

function renderHome(data: HomeSectionsResponse, overrides: Partial<Parameters<typeof Home>[0]> = {}) {
  const props = {
    api: { homeSections: async () => data } as DesktopApi,
    profileId: 'p1',
    refreshStamp: 0,
    connected: false,
    savedKeys: new Set<string>(),
    onSelect: vi.fn(),
    onPlay: vi.fn(),
    onToggleSave: vi.fn(),
    onNavigate: vi.fn(),
    onRefreshLibrary: vi.fn(),
    ...overrides,
  };
  render(<Home {...props} />);
  return props;
}

test('spotlight carousel cycles through heroes and plays, opens and saves the current title', async () => {
  const heroes = [
    movie('a', 'Solstice', { year: '2026', categoryName: 'Sci-Fi', durationMs: 134 * 60000 }),
    movie('b', 'Low Tide'),
  ];
  const props = renderHome({ hero: heroes, sections: [], cacheStatus });

  expect(await screen.findByRole('heading', { level: 1, name: 'Solstice' })).toBeTruthy();
  expect(screen.getByText('2h 14m')).toBeTruthy();
  expect(screen.getByText('01 / 02')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Watch now' }));
  expect(props.onPlay).toHaveBeenCalledWith(heroes[0], true);
  fireEvent.click(screen.getByRole('button', { name: 'More info' }));
  expect(props.onSelect).toHaveBeenCalledWith(heroes[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Add to My List' }));
  expect(props.onToggleSave).toHaveBeenCalledWith(heroes[0]);

  fireEvent.click(screen.getByRole('button', { name: 'Next spotlight' }));
  expect(screen.getByRole('heading', { level: 1, name: 'Low Tide' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next spotlight' }));
  expect(screen.getByRole('heading', { level: 1, name: 'Solstice' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Previous spotlight' }));
  expect(screen.getByText('02 / 02')).toBeTruthy();
});

test('continue watching shows time left and rails expose see all', async () => {
  const resume = movie('c', 'The Minister', { progress: 0.4, positionMs: 16 * 60000, durationMs: 40 * 60000 });
  const many = Array.from({ length: 7 }, (_, i) => movie(`r${i}`, `Pick ${i}`));
  const props = renderHome(
    {
      hero: [],
      sections: [
        { id: 'continue', kind: 'continue', title: 'Continue watching', items: [resume] },
        { id: 'because', kind: 'because', title: 'Because you watched Arrival', items: many },
        { id: 'mine', kind: 'myList', title: 'My List', items: [movie('m', 'Saved')] },
      ],
      cacheStatus,
    },
  );

  expect(await screen.findByRole('heading', { name: 'Continue watching' })).toBeTruthy();
  expect(screen.getByText('24m left')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'View The Minister' }));
  expect(props.onSelect).toHaveBeenCalledWith(resume);

  const expand = screen.getByRole('button', { name: 'See all: Because you watched Arrival' });
  expect(expand.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(expand);
  expect(screen.getByRole('button', { name: 'Show less: Because you watched Arrival' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'See all: My List' }));
  expect(props.onNavigate).toHaveBeenCalledWith('My List');
});

test('cards without artwork or metadata fall back gracefully', async () => {
  renderHome({
    hero: [movie('x', 'Bare Title', { posterUrl: 'file:///unsafe.jpg' })],
    sections: [{ id: 'new', kind: 'newReleases', title: 'New releases', items: [movie('y', 'Plain')] }],
    cacheStatus,
  });
  expect(await screen.findByRole('heading', { level: 1, name: 'Bare Title' })).toBeTruthy();
  expect(screen.getByText('Film')).toBeTruthy();
  expect(document.querySelector('.home img')).toBeNull();
  expect(screen.queryByText('01 / 01')).toBeNull();
});

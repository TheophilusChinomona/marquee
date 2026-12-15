import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { DesktopApi, MediaDetails } from '../api/types';
import Details from './Details';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const movie: MediaDetails = {
  ref: { kind: 'movie', id: 'm1' },
  name: 'Solstice',
  categoryId: 'c1',
  categoryName: 'Sci-Fi',
  genre: 'Sci-Fi, Adventure',
  year: '2026',
  rating: 8.4,
  durationMinutes: 134,
  plot: 'A lone pilot follows a distress signal.',
  cast: 'Elara Voss, Jonas Reed',
  related: [{ ref: { kind: 'movie', id: 'm2' }, name: 'Perihelion', categoryId: 'c1' }],
  inMyList: false,
  resumePositionMs: 46 * 60_000,
  resumeDurationMs: 134 * 60_000,
};

const series: MediaDetails = {
  ref: { kind: 'series', id: 's1' },
  name: 'Tidewater',
  categoryId: 'c2',
  related: [],
  inMyList: false,
  resumeEpisodeId: 'e21',
  resumePositionMs: 60_000,
  seasons: [
    { number: 1, episodes: [{ id: 'e11', season: 1, number: 1, title: 'Low Tide' }] },
    { number: 2, episodes: [{ id: 'e21', season: 2, number: 1, title: 'High Water', durationMinutes: 48 }] },
  ],
};

function setup(details: MediaDetails) {
  const api = { mediaDetails: async () => details } as unknown as DesktopApi;
  const onPlay = vi.fn();
  const onToggleSave = vi.fn();
  const onSelect = vi.fn();
  render(
    <Details
      api={api}
      itemRef={details.ref}
      backLabel="Movies"
      savedKeys={new Set()}
      onBack={() => {}}
      onSelect={onSelect}
      onPlay={onPlay}
      onToggleSave={onToggleSave}
    />,
  );
  return { onPlay, onToggleSave, onSelect };
}

test('movie shows resume state, overview facts and switchable tabs', async () => {
  const { onPlay, onToggleSave } = setup(movie);
  expect(await screen.findByRole('heading', { level: 1, name: 'Solstice' })).toBeTruthy();
  expect(screen.getByText('1h 28m left')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByText('Elara Voss')).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Episodes' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
  expect(onPlay).toHaveBeenLastCalledWith(movie.ref, undefined, true);
  fireEvent.click(screen.getByRole('button', { name: /Start over/ }));
  expect(onPlay).toHaveBeenLastCalledWith(movie.ref, undefined, false);
  fireEvent.click(screen.getByLabelText('Add to My List'));
  expect(onToggleSave).toHaveBeenCalledWith(expect.objectContaining({ ref: movie.ref }));

  fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' });
  expect(screen.getByRole('tab', { name: 'More like this' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('button', { name: 'View Perihelion' })).toBeTruthy();
});

test('series opens on the resume season and plays episodes', async () => {
  const { onPlay } = setup(series);
  expect(await screen.findByRole('tab', { name: 'Episodes', selected: true })).toBeTruthy();
  expect((screen.getByLabelText('Season') as HTMLSelectElement).value).toBe('2');
  fireEvent.click(screen.getByLabelText('Play episode 1: High Water'));
  expect(onPlay).toHaveBeenLastCalledWith(series.ref, 'e21', true);

  fireEvent.change(screen.getByLabelText('Season'), { target: { value: '1' } });
  fireEvent.click(screen.getByLabelText('Play episode 1: Low Tide'));
  expect(onPlay).toHaveBeenLastCalledWith(series.ref, 'e11', true);
  expect(screen.queryByRole('tab', { name: 'Cast & crew' })).toBeNull();
});

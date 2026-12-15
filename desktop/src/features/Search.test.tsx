import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { DesktopApi, MediaItem } from '../api/types';
import Search from './Search';

afterEach(cleanup);

function setup() {
  const film: MediaItem = { ref: { id: 'film', kind: 'movie' }, name: 'Night Flight', categoryId: 'film' };
  const game = (id: string, playable: boolean) => ({
    media: { ...film, ref: { ...film.ref, id }, name: id }, league: 'NBA', date: '2026-04-15', playable,
  });
  const onlineSearch = vi.fn(async () => []);
  const basketballReplays = vi.fn(async () => [game('Offline', false), game('Finals', true)]);
  const onPlayMovie = vi.fn();
  const api: DesktopApi = {
    bootstrap: vi.fn(),
    catalogQuery: async () => ({ items: [film], total: 1, limit: 60, offset: 0 }),
    onlineSearch,
    basketballReplays,
  };
  render(<Search api={api} onlineEnabled dense={false} savedKeys={new Set()}
    onSelect={vi.fn()} onPlayMovie={onPlayMovie} onPlayLive={vi.fn()} onToggleSave={vi.fn()} />);
  return { onlineSearch, basketballReplays, onPlayMovie };
}

test('My library keeps searches local and plays the top match', async () => {
  const { onlineSearch, basketballReplays, onPlayMovie } = setup();
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'library' } });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Night' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
  expect(onPlayMovie).toHaveBeenCalledWith(expect.objectContaining({ name: 'Night Flight' }));
  await new Promise(resolve => setTimeout(resolve, 400));
  expect(onlineSearch).not.toHaveBeenCalled();
  expect(basketballReplays).not.toHaveBeenCalled();
});

test('replay results only offer playable games and open playback directly', async () => {
  const { onPlayMovie } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Replays' }));
  fireEvent.click(await screen.findByRole('button', { name: 'View Finals' }));
  expect(screen.queryByRole('button', { name: 'View Offline' })).toBeNull();
  expect(onPlayMovie).toHaveBeenCalledWith(expect.objectContaining({ name: 'Finals' }));
});

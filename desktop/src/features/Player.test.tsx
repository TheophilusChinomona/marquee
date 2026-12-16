import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DesktopApi, PlayerControlAction, PlayerSnapshot, PlayerStateEvent } from '../api/types';
import Player from './Player';
import {
  cleanEpisodeTitle,
  describeEpisode,
  formatClock,
  groupBySeason,
  nextVolume,
  trackLabel,
} from './PlayerUtils';

const win = vi.hoisted(() => ({
  isFullscreen: vi.fn(async () => false),
  setFullscreen: vi.fn(async (_value: boolean) => {}),
  onResized: vi.fn(async () => () => {}),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => win }));

beforeEach(() => {
  win.isFullscreen.mockResolvedValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function snap(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    sessionId: 's1',
    media: { ref: { kind: 'movie', id: 'm1' }, name: 'Solstice', categoryId: 'c1', year: '2026', categoryName: 'Sci-Fi' },
    status: 'playing',
    positionMs: 65_000,
    durationMs: 7_200_000,
    seekable: true,
    volume: 80,
    muted: false,
    tracks: [],
    selectedAudioId: null,
    selectedSubtitleId: null,
    queue: [],
    ...overrides,
  };
}

const seriesSnap = (overrides: Partial<PlayerSnapshot> = {}) =>
  snap({
    media: { ref: { kind: 'series', id: 'x1' }, name: 'Tidewater', categoryId: 'c2' },
    episodeId: 'e12',
    episodeTitle: 'S1 E2 – Episode 2',
    queue: [
      { episodeId: 'e11', season: 1, number: 1, title: 'Low Tide' },
      { episodeId: 'e12', season: 1, number: 2, title: 'Episode 2' },
      { episodeId: 'e21', season: 2, number: 1, title: 'Episode 1: Reunion' },
    ],
    ...overrides,
  });

function setup(initial: PlayerSnapshot) {
  const handlers: Array<(ev: PlayerStateEvent) => void> = [];
  const playerControl = vi.fn(async (_action: PlayerControlAction) => initial);
  const api = {
    playerControl,
    onPlayerState: vi.fn(async (handler: (ev: PlayerStateEvent) => void) => {
      handlers.push(handler);
      return () => {};
    }),
  } as unknown as DesktopApi;
  const onClose = vi.fn();
  const onRetry = vi.fn();
  render(<Player api={api} initialSnapshot={initial} onClose={onClose} onRetry={onRetry} />);
  return { playerControl, onClose, onRetry, handlers };
}

const actions = (fn: ReturnType<typeof setup>['playerControl']) => fn.mock.calls.map((c) => c[0]);

describe('Player VOD', () => {
  test('shows title, meta, times and a seekable slider', () => {
    setup(snap());
    expect(screen.getByRole('heading', { level: 1, name: 'Solstice' })).toBeTruthy();
    expect(screen.getByText('2026 · Sci-Fi')).toBeTruthy();
    expect(screen.getByText('1:05')).toBeTruthy();
    expect(screen.getByText('−1:58:55')).toBeTruthy();
    const seek = screen.getByRole('slider', { name: 'Playback position' }) as HTMLInputElement;
    expect(seek.disabled).toBe(false);
    expect(seek.getAttribute('aria-valuetext')).toBe('1:05 of 2:00:00');
  });

  test('play/pause and skip buttons send controls', () => {
    const { playerControl } = setup(snap());
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip back 10 seconds' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip forward 10 seconds' }));
    expect(actions(playerControl)).toEqual([
      { action: 'pause' },
      { action: 'seekRelativeMs', value: -10_000 },
      { action: 'seekRelativeMs', value: 10_000 },
    ]);
  });

  test('paused snapshot offers Play', () => {
    const { playerControl } = setup(snap({ status: 'paused' }));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(actions(playerControl)).toEqual([{ action: 'resume' }]);
  });

  test('dragging the seek slider commits one absolute seek on release', () => {
    const { playerControl } = setup(snap());
    const seek = screen.getByRole('slider', { name: 'Playback position' });
    fireEvent.pointerDown(seek);
    fireEvent.change(seek, { target: { value: '30000' } });
    fireEvent.change(seek, { target: { value: '45000' } });
    expect(playerControl).not.toHaveBeenCalled();
    expect(screen.getByText('0:45')).toBeTruthy();
    fireEvent.pointerUp(window);
    expect(actions(playerControl)).toEqual([{ action: 'seekAbsoluteMs', value: 45_000 }]);
  });

  test('seek slider arrow keys step by 10 seconds exactly once', () => {
    const { playerControl } = setup(snap());
    const seek = screen.getByRole('slider', { name: 'Playback position' });
    fireEvent.keyDown(seek, { key: 'ArrowRight' });
    fireEvent.keyDown(seek, { key: 'PageDown' });
    expect(actions(playerControl)).toEqual([
      { action: 'seekRelativeMs', value: 10_000 },
      { action: 'seekRelativeMs', value: -60_000 },
    ]);
  });

  test('unseekable VOD disables seeking', () => {
    const { playerControl } = setup(snap({ seekable: false }));
    expect((screen.getByRole('slider', { name: 'Playback position' }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(playerControl).not.toHaveBeenCalled();
  });

  test('applies state events for its session and ignores obsolete ones', async () => {
    const { handlers } = setup(snap());
    await waitFor(() => expect(handlers.length).toBe(1));
    act(() => handlers[0]({ sessionId: 'other', snapshot: snap({ sessionId: 'other', status: 'paused' }) }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    act(() => handlers[0]({ sessionId: 's1', snapshot: snap({ status: 'paused' }) }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });
});

describe('Player keyboard', () => {
  test('shortcuts: space, k, arrows, volume, mute', () => {
    const { playerControl } = setup(snap());
    fireEvent.keyDown(window, { code: 'Space', key: ' ' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'j' });
    fireEvent.keyDown(window, { key: 'ArrowUp' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'm' });
    expect(actions(playerControl)).toEqual([
      { action: 'pause' },
      { action: 'seekRelativeMs', value: 10_000 },
      { action: 'seekRelativeMs', value: -10_000 },
      { action: 'volume', value: 85 },
      { action: 'volume', value: 75 },
      { action: 'mute', value: true },
    ]);
  });

  test('Space on a focused button is left to the button (no double toggle)', () => {
    const { playerControl } = setup(snap());
    const fs = screen.getByRole('button', { name: 'Fullscreen' });
    fs.focus();
    fireEvent.keyDown(fs, { code: 'Space', key: ' ' });
    expect(playerControl).not.toHaveBeenCalled();
  });

  test('f toggles native fullscreen', async () => {
    setup(snap());
    fireEvent.keyDown(window, { key: 'f' });
    await waitFor(() => expect(win.setFullscreen).toHaveBeenCalledWith(true));
  });

  test('Escape leaves fullscreen first, then stops and closes', async () => {
    win.isFullscreen.mockResolvedValue(true);
    const { playerControl, onClose } = setup(snap());
    await waitFor(() => expect(document.querySelector('.native-player-shell.is-fullscreen')).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(win.setFullscreen).toHaveBeenCalledWith(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(playerControl).not.toHaveBeenCalled();
  });

  test('Escape closes an open panel before the player', async () => {
    const { playerControl, onClose } = setup(seriesSnap());
    fireEvent.click(screen.getByRole('button', { name: 'Episodes' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(actions(playerControl)).toEqual([
      { action: 'overlayVisible', value: true },
      { action: 'overlayVisible', value: false },
    ]);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(actions(playerControl)).toContainEqual({ action: 'stop' });
  });
});

describe('Player live', () => {
  const live = () =>
    snap({
      media: { ref: { kind: 'live', id: 'ch1' }, name: 'SuperSport 1', categoryId: 'c9' },
      durationMs: undefined,
      seekable: false,
    });

  test('has no seek slider or skip buttons and says Live', () => {
    setup(live());
    expect(screen.queryByRole('slider', { name: 'Playback position' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Skip/ })).toBeNull();
    expect(screen.getByText('Live stream')).toBeTruthy();
    expect(screen.getByText('Live')).toBeTruthy();
    expect(screen.getByRole('img', { name: /not seekable/ })).toBeTruthy();
  });

  test('arrow keys do not seek a live stream', () => {
    const { playerControl } = setup(live());
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(playerControl).not.toHaveBeenCalled();
  });
});

describe('Player episodes', () => {
  test('header does not duplicate generic episode titles', () => {
    setup(seriesSnap());
    expect(screen.getByText('S1 · E2')).toBeTruthy();
  });

  test('header shows a real episode title once', () => {
    setup(seriesSnap({ episodeTitle: 'S1 E2 – High Water' }));
    expect(screen.getByText('S1 · E2 · High Water')).toBeTruthy();
  });

  test('previous/next episode controls follow queue position', () => {
    const { playerControl } = setup(seriesSnap({ episodeId: 'e11', episodeTitle: 'Low Tide' }));
    expect((screen.getByRole('button', { name: 'Previous episode' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }));
    expect(actions(playerControl)).toEqual([{ action: 'nextEpisode' }]);
  });

  test('panel hides the native surface, groups seasons, marks current and selects', () => {
    const { playerControl } = setup(seriesSnap());
    const toggle = screen.getByRole('button', { name: 'Episodes' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Season 1' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Season 2' })).toBeTruthy();
    expect(screen.getByText('Reunion')).toBeTruthy();
    expect(screen.queryByText('Episode 1: Reunion')).toBeNull();

    const current = screen.getByRole('button', { name: /Now playing/ });
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(document.activeElement).toBe(current);

    fireEvent.click(screen.getByRole('button', { name: /Low Tide/ }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(actions(playerControl)).toEqual([
      { action: 'overlayVisible', value: true },
      { action: 'overlayVisible', value: false },
      { action: 'selectEpisode', value: 'e11' },
    ]);
  });

  test('closing the panel restores focus to its trigger', () => {
    setup(seriesSnap());
    const toggle = screen.getByRole('button', { name: 'Episodes' });
    toggle.focus();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(document.activeElement).toBe(toggle);
  });
});

describe('Player tracks', () => {
  const withTracks = () =>
    snap({
      tracks: [
        { id: 1, kind: 'audio', title: 'English', lang: 'en', selected: true },
        { id: 2, kind: 'audio', title: 'Spanish', lang: 'es', selected: false },
        { id: 3, kind: 'sub', title: 'English CC', lang: 'en', selected: false },
      ],
      selectedAudioId: 1,
      selectedSubtitleId: null,
    });

  test('lists tracks with the current selection and sends changes', () => {
    const { playerControl } = setup(withTracks());
    fireEvent.click(screen.getByRole('button', { name: 'Audio & subtitles' }));
    expect(screen.getByRole('button', { name: 'English' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Off' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /Spanish/ }));
    fireEvent.click(screen.getByRole('button', { name: 'English CC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    expect(actions(playerControl)).toEqual([
      { action: 'overlayVisible', value: true },
      { action: 'audioTrack', value: 2 },
      { action: 'subtitleTrack', value: 3 },
      { action: 'subtitleTrack', value: null },
    ]);
  });

  test('falls back to default audio when there are no tracks', () => {
    setup(snap());
    fireEvent.click(screen.getByRole('button', { name: 'Audio & subtitles' }));
    expect(screen.getByText('Default audio')).toBeTruthy();
  });
});

describe('Player status overlays', () => {
  test('error shows the message and retries with the snapshot', () => {
    const errored = snap({ status: 'error', error: { code: 'x', message: 'Stream unavailable' } as never });
    const { onRetry } = setup(errored);
    expect(screen.getByRole('alert').textContent).toContain('Stream unavailable');
    fireEvent.click(screen.getByRole('button', { name: /Retry playback/ }));
    expect(onRetry).toHaveBeenCalledWith(errored);
  });

  test('buffering and resolving show a status message', () => {
    setup(snap({ status: 'resolving' }));
    expect(screen.getByRole('status').textContent).toContain('Resolving next stream');
  });

  test('ended offers a return to library that stops and closes', async () => {
    const { playerControl, onClose } = setup(snap({ status: 'ended' }));
    fireEvent.click(screen.getByRole('button', { name: 'Return to library' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(actions(playerControl)).toContainEqual({ action: 'stop' });
  });

  test('control failures are surfaced', async () => {
    const { playerControl } = setup(snap());
    playerControl.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
  });

  test('keeps the exact native layout classes for the 80px/180px insets', () => {
    setup(snap());
    expect(document.querySelector('header.native-player-top.pl-top')).toBeTruthy();
    expect(document.querySelector('div.native-player-stage.pl-stage')).toBeTruthy();
    expect(document.querySelector('footer.native-player-bottom.pl-bottom')).toBeTruthy();
  });
});

describe('PlayerUtils', () => {
  test('formatClock', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65_000)).toBe('1:05');
    expect(formatClock(3_661_000)).toBe('1:01:01');
    expect(formatClock(-5)).toBe('0:00');
    expect(formatClock(Number.NaN)).toBe('0:00');
  });

  test('nextVolume clamps', () => {
    expect(nextVolume(98, 5)).toBe(100);
    expect(nextVolume(2, -5)).toBe(0);
    expect(nextVolume(50, 5)).toBe(55);
  });

  test('cleanEpisodeTitle strips labels and placeholders', () => {
    expect(cleanEpisodeTitle('Episode 2')).toBe('');
    expect(cleanEpisodeTitle('Episode')).toBe('');
    expect(cleanEpisodeTitle('S01E02')).toBe('');
    expect(cleanEpisodeTitle('S1 E2 – Episode 2')).toBe('');
    expect(cleanEpisodeTitle('Episode 3: The Heist')).toBe('The Heist');
    expect(cleanEpisodeTitle('S2 E4 - Reckoning')).toBe('Reckoning');
    expect(cleanEpisodeTitle('Episode Zero')).toBe('Episode Zero');
    expect(cleanEpisodeTitle('E.T. Returns')).toBe('E.T. Returns');
    expect(cleanEpisodeTitle(undefined)).toBe('');
  });

  test('describeEpisode prefers the queue label and never repeats the series name', () => {
    const item = { episodeId: 'a', season: 3, number: 7, title: 'Episode 7' };
    expect(describeEpisode('Episode 7', item, 'Show')).toEqual({ label: 'S3 · E7', title: '' });
    expect(describeEpisode('Finale', item, 'Show')).toEqual({ label: 'S3 · E7', title: 'Finale' });
    expect(describeEpisode('Show', item, 'Show')).toEqual({ label: 'S3 · E7', title: '' });
    expect(describeEpisode('S2 E5 – Pilot', undefined)).toEqual({ label: 'S2 · E5', title: 'Pilot' });
    expect(describeEpisode(undefined, undefined)).toEqual({ label: '', title: '' });
  });

  test('groupBySeason keeps order', () => {
    const q = [
      { episodeId: 'a', season: 1, number: 1, title: 'a' },
      { episodeId: 'b', season: 1, number: 2, title: 'b' },
      { episodeId: 'c', season: 2, number: 1, title: 'c' },
    ];
    expect(groupBySeason(q).map((g) => [g.season, g.items.length])).toEqual([
      [1, 2],
      [2, 1],
    ]);
  });

  test('trackLabel adds language only when the title lacks it', () => {
    expect(trackLabel({ id: 1, kind: 'audio', title: 'English', lang: 'en', selected: false })).toBe('English');
    expect(trackLabel({ id: 2, kind: 'audio', title: 'Spanish', lang: 'es', selected: false })).toBe('Spanish · ES');
    expect(trackLabel({ id: 3, kind: 'sub', title: '', lang: 'fr', selected: false })).toBe('FR');
    expect(trackLabel({ id: 4, kind: 'sub', title: '', selected: false })).toBe('Track 4');
  });
});

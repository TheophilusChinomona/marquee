import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ListVideo,
  Maximize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  extractAppError,
  type DesktopApi,
  type PlayerControlAction,
  type PlayerSnapshot,
  type PlayerStatus,
} from '../api/types';
import {
  describeEpisode,
  cleanEpisodeTitle,
  formatClock,
  groupBySeason,
  nextVolume,
  trackLabel,
} from './PlayerUtils';
import './Player.css';

const SEEK_STEP_MS = 10_000;
const SEEK_PAGE_MS = 60_000;
const VOLUME_STEP = 5;

const STATUS_LABELS: Record<PlayerStatus, string> = {
  resolving: 'Resolving',
  loading: 'Loading',
  playing: 'Playing',
  paused: 'Paused',
  buffering: 'Buffering',
  ended: 'Ended',
  stopped: 'Stopped',
  error: 'Error',
};

type PanelKind = 'tracks' | 'episodes';

interface PlayerProps {
  api: DesktopApi;
  initialSnapshot: PlayerSnapshot;
  onClose: () => void;
  onRetry: (snapshot: PlayerSnapshot) => void;
}

export default function Player({ api, initialSnapshot, onClose, onRetry }: PlayerProps) {
  const [snapshot, setSnapshot] = useState<PlayerSnapshot>(initialSnapshot);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const scrubRef = useRef<number | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const panelOpenerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setSnapshot(initialSnapshot);
    setControlError(null);
  }, [initialSnapshot.sessionId, initialSnapshot]);

  // Listen to native player-state events, ignoring obsolete session IDs.
  useEffect(() => {
    if (!api.onPlayerState) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    api
      .onPlayerState((ev) => {
        if (disposed) return;
        if (ev.sessionId && snapshot.sessionId && ev.sessionId !== snapshot.sessionId) {
          return;
        }
        setSnapshot(ev.snapshot);
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else unlistenFn = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, [api, snapshot.sessionId]);

  const sendControl = useCallback(
    async (action: PlayerControlAction) => {
      if (!api.playerControl) return;
      setControlError(null);
      try {
        const next = await api.playerControl(action);
        setSnapshot(next);
      } catch (err) {
        setControlError(extractAppError(err, 'The player could not perform that action.').message);
      }
    },
    [api],
  );

  // Hide the native child video surface while a React overlay drawer is open so it is never occluded.
  const togglePanel = useCallback(
    (next: PanelKind | null) => {
      if (next !== null && panelOpenerRef.current === null) {
        const active = document.activeElement;
        panelOpenerRef.current = active instanceof HTMLElement ? active : null;
      }
      setPanel(next);
      if (api.playerControl) {
        void api.playerControl({ action: 'overlayVisible', value: next !== null }).catch(() => {});
      }
    },
    [api],
  );

  // Move focus into the drawer when it opens and back to its trigger when it closes.
  useEffect(() => {
    if (panel) {
      const root = panelRef.current;
      const target =
        root?.querySelector<HTMLElement>('[aria-current="true"], [aria-pressed="true"]') ??
        root?.querySelector<HTMLElement>('button');
      target?.focus();
      target?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const opener = panelOpenerRef.current;
    panelOpenerRef.current = null;
    if (opener && opener.isConnected) opener.focus();
  }, [panel]);

  const [fullscreen, setFullscreen] = useState(false);

  const syncFullscreen = useCallback(async () => {
    try {
      setFullscreen(await getCurrentWindow().isFullscreen());
    } catch {
      // Non-native test environment
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void syncFullscreen();
    try {
      getCurrentWindow()
        .onResized(() => {
          if (!disposed) void syncFullscreen();
        })
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // Non-native test environment
    }
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [syncFullscreen]);

  const toggleFullscreen = useCallback(async () => {
    try {
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen());
      await win.setFullscreen(next);
      setFullscreen(next);
    } catch {
      // Non-native test environment
    }
  }, []);

  const handleClose = useCallback(async () => {
    try {
      const win = getCurrentWindow();
      if (await win.isFullscreen()) {
        await win.setFullscreen(false);
      }
    } catch {
      // Ignore in test environment
    }
    await sendControl({ action: 'stop' });
    onClose();
  }, [onClose, sendControl]);

  const isPaused = snapshot.status === 'paused' || snapshot.status === 'ended';
  const isLive = snapshot.media?.ref.kind === 'live';
  const canSeek = snapshot.seekable && !isLive && Boolean(snapshot.durationMs && snapshot.durationMs > 0);
  const durationMs = snapshot.durationMs ?? 0;
  const livePositionMs = Math.min(snapshot.positionMs, durationMs || snapshot.positionMs);
  const positionMs = scrubMs ?? livePositionMs;
  const progressPct = durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;
  const volume = snapshot.muted ? 0 : Math.round(snapshot.volume);
  const isMuted = snapshot.muted || snapshot.volume === 0;
  const volumeFill = `${Math.max(0, Math.min(100, volume))}%`;

  const currentEpIndex = snapshot.episodeId
    ? snapshot.queue.findIndex((q) => q.episodeId === snapshot.episodeId)
    : -1;
  const currentEpisode = currentEpIndex >= 0 ? snapshot.queue[currentEpIndex] : undefined;
  const hasPrevEpisode = currentEpIndex > 0;
  const hasNextEpisode = currentEpIndex >= 0 && currentEpIndex < snapshot.queue.length - 1;

  const audioTracks = snapshot.tracks.filter((t) => t.kind === 'audio');
  const subtitleTracks = snapshot.tracks.filter((t) => t.kind === 'sub');
  const selectedAudioId = snapshot.selectedAudioId ?? audioTracks.find((t) => t.selected)?.id ?? null;
  const selectedSubtitleId = snapshot.selectedSubtitleId ?? subtitleTracks.find((t) => t.selected)?.id ?? null;

  const mediaName = snapshot.media?.name ?? 'Now Playing';
  const episodeText = describeEpisode(snapshot.episodeTitle, currentEpisode, snapshot.media?.name);
  const episodeLine = [episodeText.label, episodeText.title].filter(Boolean).join(' · ');
  const metaLine = episodeLine
    ? episodeLine
    : [snapshot.media?.year, snapshot.media?.categoryName].filter(Boolean).join(' · ');
  const statusText = isLive ? 'Live' : STATUS_LABELS[snapshot.status];
  const seasons = groupBySeason(snapshot.queue);
  const showSeasonHeadings = seasons.length > 1;

  const commitScrub = useCallback(() => {
    draggingRef.current = false;
    window.removeEventListener('pointerup', commitScrub);
    window.removeEventListener('pointercancel', commitScrub);
    const value = scrubRef.current;
    scrubRef.current = null;
    setScrubMs(null);
    if (value !== null) void sendControl({ action: 'seekAbsoluteMs', value });
  }, [sendControl]);

  useEffect(
    () => () => {
      window.removeEventListener('pointerup', commitScrub);
      window.removeEventListener('pointercancel', commitScrub);
    },
    [commitScrub],
  );

  const beginScrub = () => {
    draggingRef.current = true;
    window.addEventListener('pointerup', commitScrub);
    window.addEventListener('pointercancel', commitScrub);
  };

  const onSeekChange = (value: number) => {
    if (draggingRef.current) {
      scrubRef.current = value;
      setScrubMs(value);
    } else {
      void sendControl({ action: 'seekAbsoluteMs', value });
    }
  };

  // The range input's native arrow step is one second; use the same 10s/60s steps as the global shortcuts.
  const onSeekKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    let delta = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = SEEK_STEP_MS;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -SEEK_STEP_MS;
    else if (e.key === 'PageUp') delta = SEEK_PAGE_MS;
    else if (e.key === 'PageDown') delta = -SEEK_PAGE_MS;
    if (delta === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void sendControl({ action: 'seekRelativeMs', value: delta });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const isRange = tag === 'INPUT' && (target as HTMLInputElement).type === 'range';
      if (tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && !isRange)) return;
      const isArrow = e.key.startsWith('Arrow');
      // Native range sliders own their arrow keys; focused buttons own Space/Enter.
      if (isRange && isArrow) return;
      if (tag === 'BUTTON' && (e.code === 'Space' || e.key === 'Enter')) return;
      const key = e.key.toLowerCase();

      if (e.code === 'Space' || key === 'k') {
        e.preventDefault();
        void sendControl({ action: isPaused ? 'resume' : 'pause' });
      } else if ((e.key === 'ArrowRight' || key === 'l') && canSeek) {
        e.preventDefault();
        void sendControl({ action: 'seekRelativeMs', value: SEEK_STEP_MS });
      } else if ((e.key === 'ArrowLeft' || key === 'j') && canSeek) {
        e.preventDefault();
        void sendControl({ action: 'seekRelativeMs', value: -SEEK_STEP_MS });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        void sendControl({ action: 'volume', value: nextVolume(snapshot.volume, VOLUME_STEP) });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        void sendControl({ action: 'volume', value: nextVolume(snapshot.volume, -VOLUME_STEP) });
      } else if (key === 'm') {
        e.preventDefault();
        void sendControl({ action: 'mute', value: !snapshot.muted });
      } else if (key === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (key === 'n' && hasNextEpisode) {
        e.preventDefault();
        void sendControl({ action: 'nextEpisode' });
      } else if (key === 'p' && hasPrevEpisode) {
        e.preventDefault();
        void sendControl({ action: 'previousEpisode' });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (fullscreen) {
          void toggleFullscreen();
        } else if (panel) {
          togglePanel(null);
        } else {
          void handleClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    canSeek,
    fullscreen,
    handleClose,
    hasNextEpisode,
    hasPrevEpisode,
    isPaused,
    panel,
    sendControl,
    snapshot.muted,
    snapshot.volume,
    toggleFullscreen,
    togglePanel,
  ]);

  const busy = snapshot.status === 'loading' || snapshot.status === 'buffering' || snapshot.status === 'resolving';

  return (
    <div
      className={`native-player-shell pl-shell${fullscreen ? ' is-fullscreen' : ''}${panel ? ' is-panel-open' : ''}`}
      role="dialog"
      aria-label="Video player"
    >
      <header className="native-player-top pl-top">
        <button type="button" className="pl-back" aria-label="Back to browse" onClick={() => void handleClose()}>
          <ArrowLeft size={20} aria-hidden="true" />
          <span>Back to browse</span>
        </button>
        <div className="pl-title">
          <h1 title={mediaName}>{mediaName}</h1>
          {metaLine && <p>{metaLine}</p>}
        </div>
        <span
          className={`pl-status-chip${isLive ? ' is-live' : ''}${snapshot.status === 'error' ? ' is-error' : ''}`}
          data-status={snapshot.status}
        >
          {isLive && <i aria-hidden="true" />}
          {statusText}
        </span>
      </header>

      <div className="native-player-stage pl-stage" aria-label="Embedded native video">
        {busy && (
          <div className="pl-overlay" role="status">
            <span className="pl-spinner" aria-hidden="true" />
            <p>
              {snapshot.status === 'resolving'
                ? 'Resolving next stream…'
                : snapshot.status === 'loading'
                  ? 'Starting stream…'
                  : 'Buffering…'}
            </p>
          </div>
        )}
        {snapshot.status === 'error' && (
          <div className="pl-overlay" role="alert">
            <p>{snapshot.error?.message ?? 'Playback failed. Please try again.'}</p>
            <button type="button" className="pl-btn pl-btn--primary" onClick={() => onRetry(snapshot)}>
              <RefreshCw size={15} aria-hidden="true" /> Retry playback
            </button>
          </div>
        )}
        {snapshot.status === 'ended' && (
          <div className="pl-overlay" role="status">
            <p>Playback finished.</p>
            <button type="button" className="pl-btn pl-btn--ghost" onClick={() => void handleClose()}>
              Return to library
            </button>
          </div>
        )}
      </div>

      <footer className="native-player-bottom pl-bottom">
        {controlError && (
          <p role="alert" className="pl-control-error">
            {controlError}
          </p>
        )}

        <div className="pl-timeline">
          {isLive ? (
            <div className="pl-live-bar" role="img" aria-label="Live stream, not seekable">
              <span />
            </div>
          ) : (
            <input
              type="range"
              className="pl-seek"
              min="0"
              max={durationMs > 0 ? durationMs : 1}
              step="1000"
              value={canSeek ? positionMs : 0}
              disabled={!canSeek}
              aria-label="Playback position"
              aria-valuetext={
                canSeek ? `${formatClock(positionMs)} of ${formatClock(durationMs)}` : undefined
              }
              style={{ '--pl-fill': `${canSeek ? progressPct : 0}%` } as CSSProperties}
              onPointerDown={beginScrub}
              onKeyDown={onSeekKeyDown}
              onChange={(e) => onSeekChange(Number(e.target.value))}
            />
          )}
          <div className="pl-times">
            {isLive ? (
              <span className="pl-live-label">
                <i aria-hidden="true" /> Live stream
              </span>
            ) : (
              <>
                <span>{formatClock(positionMs)}</span>
                <span>{durationMs > 0 ? `−${formatClock(Math.max(0, durationMs - positionMs))}` : '--:--'}</span>
              </>
            )}
          </div>
        </div>

        <div className="pl-toolbar">
          <div className="pl-cluster">
            <button
              type="button"
              className="pl-play"
              aria-label={isPaused ? 'Play' : 'Pause'}
              title={`${isPaused ? 'Play' : 'Pause'} (Space)`}
              onClick={() => void sendControl({ action: isPaused ? 'resume' : 'pause' })}
            >
              {isPaused ? <Play size={22} fill="currentColor" /> : <Pause size={22} fill="currentColor" />}
            </button>

            {!isLive && (
              <>
                <button
                  type="button"
                  className="pl-icon pl-skip"
                  aria-label="Skip back 10 seconds"
                  title="Back 10 seconds (←)"
                  disabled={!canSeek}
                  onClick={() => void sendControl({ action: 'seekRelativeMs', value: -SEEK_STEP_MS })}
                >
                  <RotateCcw size={24} aria-hidden="true" />
                  <b aria-hidden="true">10</b>
                </button>
                <button
                  type="button"
                  className="pl-icon pl-skip"
                  aria-label="Skip forward 10 seconds"
                  title="Forward 10 seconds (→)"
                  disabled={!canSeek}
                  onClick={() => void sendControl({ action: 'seekRelativeMs', value: SEEK_STEP_MS })}
                >
                  <RotateCw size={24} aria-hidden="true" />
                  <b aria-hidden="true">10</b>
                </button>
              </>
            )}

            {snapshot.queue.length > 1 && (
              <>
                <span className="pl-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="pl-icon"
                  aria-label="Previous episode"
                  title="Previous episode (P)"
                  disabled={!hasPrevEpisode}
                  onClick={() => void sendControl({ action: 'previousEpisode' })}
                >
                  <ChevronLeft size={22} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="pl-icon"
                  aria-label="Next episode"
                  title="Next episode (N)"
                  disabled={!hasNextEpisode}
                  onClick={() => void sendControl({ action: 'nextEpisode' })}
                >
                  <ChevronRight size={22} aria-hidden="true" />
                </button>
              </>
            )}

            <span className="pl-divider" aria-hidden="true" />
            <button
              type="button"
              className="pl-icon"
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              title={`${isMuted ? 'Unmute' : 'Mute'} (M)`}
              onClick={() => void sendControl({ action: 'mute', value: !snapshot.muted })}
            >
              {isMuted ? <VolumeX size={21} aria-hidden="true" /> : <Volume2 size={21} aria-hidden="true" />}
            </button>
            <input
              className="pl-volume"
              aria-label="Volume"
              aria-valuetext={`${volume}%`}
              type="range"
              min="0"
              max="100"
              step="5"
              value={volume}
              style={{ '--pl-fill': volumeFill } as CSSProperties}
              onChange={(e) => void sendControl({ action: 'volume', value: Number(e.target.value) })}
            />
          </div>

          <div className="pl-cluster">
            {snapshot.queue.length > 0 && (
              <button
                type="button"
                className={`pl-text-btn${panel === 'episodes' ? ' is-active' : ''}`}
                aria-label="Episodes"
                aria-expanded={panel === 'episodes'}
                aria-controls="pl-panel"
                onClick={() => togglePanel(panel === 'episodes' ? null : 'episodes')}
              >
                <ListVideo size={20} aria-hidden="true" />
                <span className="pl-label">Episodes</span>
              </button>
            )}
            <button
              type="button"
              className={`pl-text-btn${panel === 'tracks' ? ' is-active' : ''}`}
              aria-label="Audio & subtitles"
              aria-expanded={panel === 'tracks'}
              aria-controls="pl-panel"
              onClick={() => togglePanel(panel === 'tracks' ? null : 'tracks')}
            >
              <Subtitles size={20} aria-hidden="true" />
              <span className="pl-label">Audio &amp; subtitles</span>
            </button>
            <button
              type="button"
              className="pl-icon"
              aria-label="Fullscreen"
              title="Fullscreen (F)"
              onClick={() => void toggleFullscreen()}
            >
              <Maximize size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
      </footer>

      {panel && (
        <aside
          className="pl-panel"
          id="pl-panel"
          ref={panelRef}
          aria-label={panel === 'tracks' ? 'Audio & subtitles' : 'Episodes'}
        >
          <div className="pl-panel-head">
            <h2>{panel === 'tracks' ? 'Audio & subtitles' : 'Episodes'}</h2>
            <button type="button" className="pl-icon" aria-label="Close panel" onClick={() => togglePanel(null)}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          {panel === 'tracks' ? (
            <div className="pl-tracks">
              <section aria-labelledby="pl-audio-heading">
                <h3 id="pl-audio-heading" className="pl-eyebrow">Audio</h3>
                {audioTracks.length > 0 ? (
                  audioTracks.map((t) => (
                    <button
                      type="button"
                      className="pl-option"
                      key={t.id}
                      aria-pressed={selectedAudioId === t.id}
                      onClick={() => void sendControl({ action: 'audioTrack', value: t.id })}
                    >
                      <span>{trackLabel(t)}</span>
                      {selectedAudioId === t.id && <Check size={16} aria-hidden="true" />}
                    </button>
                  ))
                ) : (
                  <p className="pl-muted">Default audio</p>
                )}
              </section>
              <section aria-labelledby="pl-sub-heading">
                <h3 id="pl-sub-heading" className="pl-eyebrow">Subtitles</h3>
                <button
                  type="button"
                  className="pl-option"
                  aria-pressed={selectedSubtitleId === null}
                  onClick={() => void sendControl({ action: 'subtitleTrack', value: null })}
                >
                  <span>Off</span>
                  {selectedSubtitleId === null && <Check size={16} aria-hidden="true" />}
                </button>
                {subtitleTracks.map((t) => (
                  <button
                    type="button"
                    className="pl-option"
                    key={t.id}
                    aria-pressed={selectedSubtitleId === t.id}
                    onClick={() => void sendControl({ action: 'subtitleTrack', value: t.id })}
                  >
                    <span>{trackLabel(t)}</span>
                    {selectedSubtitleId === t.id && <Check size={16} aria-hidden="true" />}
                  </button>
                ))}
              </section>
            </div>
          ) : (
            <div className="pl-episodes">
              {seasons.map((group) => (
                <Fragment key={group.season}>
                  {showSeasonHeadings && <h3 className="pl-eyebrow pl-season">Season {group.season}</h3>}
                  <ul>
                    {group.items.map((ep) => {
                      const current = snapshot.episodeId === ep.episodeId;
                      const title = cleanEpisodeTitle(ep.title);
                      return (
                        <li key={ep.episodeId}>
                          <button
                            type="button"
                            className={`pl-episode${current ? ' is-current' : ''}`}
                            aria-current={current ? 'true' : undefined}
                            onClick={() => {
                              togglePanel(null);
                              void sendControl({ action: 'selectEpisode', value: ep.episodeId });
                            }}
                          >
                            <span className="pl-episode-num">{title && ep.number}</span>
                            <span className="pl-episode-copy">
                              <strong>{title || `Episode ${ep.number}`}</strong>
                            </span>
                            {current ? (
                              <em>
                                <Check size={14} aria-hidden="true" /> Now playing
                              </em>
                            ) : (
                              <Play size={14} aria-hidden="true" />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </Fragment>
              ))}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

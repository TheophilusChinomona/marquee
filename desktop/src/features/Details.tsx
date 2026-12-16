import { cleanEpisodeTitle } from './PlayerUtils';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Check, ChevronLeft, Play, Plus, RotateCcw, Star } from 'lucide-react';
import {
  extractAppError,
  type DesktopApi,
  type MediaDetails,
  type MediaItem,
  type MediaRef,
} from '../api/types';
import { ErrorBanner } from '../components/StatusView';
import TitleCard, { isSafeImageUrl, mediaKey } from '../components/TitleCard';
import { useLatestRequest } from '../hooks/useLatestRequest';
import './Details.css';

interface DetailsProps {
  api: DesktopApi;
  itemRef: MediaRef;
  backLabel: string;
  savedKeys: Set<string>;
  onBack: () => void;
  onSelect: (item: MediaItem) => void;
  onPlay: (ref: MediaRef, episodeId?: string, resume?: boolean) => void;
  onToggleSave: (item: MediaItem) => void;
}

type TabId = 'overview' | 'episodes' | 'cast' | 'related';

const TAB_LABELS: Record<TabId, string> = {
  overview: 'Overview',
  episodes: 'Episodes',
  cast: 'Cast & crew',
  related: 'More like this',
};

function formatMinutes(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function splitList(value?: string): string[] {
  if (!value) return [];
  return value
    .split(/\s*[,/|]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
  return (first + last).toUpperCase();
}

function avatarHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}

function formatReleaseDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const parsed = /^\d{4}-\d{2}-\d{2}/.test(raw) ? new Date(`${raw.slice(0, 10)}T00:00:00`) : null;
  if (parsed && !Number.isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  return raw;
}

function CastAvatar({ name }: { name: string }) {
  return (
    <li className="dt-cast-member">
      <span
        className="dt-cast-avatar"
        aria-hidden="true"
        style={{ '--dt-hue': avatarHue(name) } as CSSProperties}
      >
        {initials(name)}
      </span>
      <span className="dt-cast-name">{name}</span>
    </li>
  );
}

export default function Details({
  api,
  itemRef,
  backLabel,
  savedKeys,
  onBack,
  onSelect,
  onPlay,
  onToggleSave,
}: DetailsProps) {
  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [season, setSeason] = useState<number>(1);
  const [tab, setTab] = useState<TabId>('overview');
  const [reloadCount, setReloadCount] = useState(0);
  const req = useLatestRequest();
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (!api.mediaDetails) {
      setLoading(false);
      return;
    }
    const token = req.begin();
    setLoading(true);
    setError(null);
    api
      .mediaDetails({ ref: itemRef })
      .then((res) => {
        if (!req.isCurrent(token)) return;
        setDetails(res);
        const hasSeasons = Boolean(res.seasons && res.seasons.length > 0);
        if (res.seasons && hasSeasons) {
          const resumeSeason = res.resumeEpisodeId
            ? res.seasons.find((s) => s.episodes.some((ep) => ep.id === res.resumeEpisodeId))
            : undefined;
          setSeason(resumeSeason ? resumeSeason.number : res.seasons[0].number);
        }
        setTab(res.ref.kind === 'series' && hasSeasons ? 'episodes' : 'overview');
        setLoading(false);
      })
      .catch((err) => {
        if (!req.isCurrent(token)) return;
        setError(extractAppError(err, 'Unable to load title details.').message);
        setLoading(false);
      });
  }, [api, itemRef.kind, itemRef.id, reloadCount, req]);

  const backButton = (
    <button type="button" className="dt-back" onClick={onBack}>
      <ChevronLeft size={18} aria-hidden="true" /> Back to {backLabel}
    </button>
  );

  if (loading && !details) {
    return (
      <section className="dt-page dt-status">
        {backButton}
        <div className="dt-status-body">
          <p role="status">Loading title details…</p>
        </div>
      </section>
    );
  }

  if (error || !details) {
    return (
      <section className="dt-page dt-status">
        {backButton}
        <div className="dt-status-body">
          <ErrorBanner
            message={error ?? 'Title details could not be loaded.'}
            retryable
            onRetry={() => setReloadCount((c) => c + 1)}
          />
        </div>
      </section>
    );
  }

  const rawArt = details.backdropUrl || details.posterUrl;
  const art = isSafeImageUrl(rawArt) ? rawArt : undefined;
  const isSaved = savedKeys.has(mediaKey(details.ref));
  const asMediaItem: MediaItem = {
    ref: details.ref,
    name: details.name,
    categoryId: details.categoryId,
    categoryName: details.categoryName,
    posterUrl: details.posterUrl,
    backdropUrl: details.backdropUrl,
    year: details.year,
    rating: details.rating,
  };

  const seasons = details.seasons ?? [];
  const isSeries = details.ref.kind === 'series';
  const activeSeason = seasons.find((s) => s.number === season) ?? seasons[0];
  const episodeCount = seasons.reduce((sum, s) => sum + s.episodes.length, 0);
  const hasResume = Boolean(details.resumePositionMs && details.resumePositionMs > 0);
  const resumeEpisode = details.resumeEpisodeId
    ? seasons.flatMap((s) => s.episodes).find((ep) => ep.id === details.resumeEpisodeId)
    : undefined;

  const resumeDurationMs =
    details.resumeDurationMs && details.resumeDurationMs > 0
      ? details.resumeDurationMs
      : resumeEpisode?.durationMs && resumeEpisode.durationMs > 0
        ? resumeEpisode.durationMs
        : !isSeries && details.durationMinutes
          ? details.durationMinutes * 60_000
          : undefined;
  const progressPct =
    hasResume && resumeDurationMs
      ? Math.max(0, Math.min(100, ((details.resumePositionMs ?? 0) / resumeDurationMs) * 100))
      : null;
  const remainingLabel =
    hasResume && resumeDurationMs
      ? `${formatMinutes((resumeDurationMs - (details.resumePositionMs ?? 0)) / 60_000)} left`
      : null;
  const resumePrefix = resumeEpisode ? `S${resumeEpisode.season}:E${resumeEpisode.number}` : null;

  const genres = splitList(details.genre);
  if (genres.length === 0 && details.categoryName) genres.push(details.categoryName);
  const cast = splitList(details.cast);
  const hasRating = Boolean(details.rating && details.rating > 0);
  const runtime =
    details.durationMinutes && details.durationMinutes > 0
      ? formatMinutes(details.durationMinutes)
      : undefined;
  const seasonLabel =
    seasons.length > 0 ? `${seasons.length} ${seasons.length === 1 ? 'season' : 'seasons'}` : undefined;
  const releaseDate = formatReleaseDate(details.releaseDate);

  const facts: Array<[string, string]> = [];
  if (genres.length > 0) facts.push(['Genre', genres.join(', ')]);
  if (releaseDate) facts.push(['Released', releaseDate]);
  else if (details.year) facts.push(['Year', details.year]);
  if (isSeries && seasonLabel) {
    facts.push(['Seasons', `${seasonLabel} · ${episodeCount} ${episodeCount === 1 ? 'episode' : 'episodes'}`]);
  } else if (runtime) {
    facts.push(['Runtime', runtime]);
  }
  if (hasRating) facts.push(['Rating', `${details.rating!.toFixed(1)} / 10`]);
  if (details.categoryName && !genres.includes(details.categoryName)) {
    facts.push(['Category', details.categoryName]);
  }

  const tabs: TabId[] = ['overview'];
  if (isSeries && seasons.length > 0) tabs.push('episodes');
  if (cast.length > 0) tabs.push('cast');
  if (details.related.length > 0) tabs.push('related');
  const activeTab = tabs.includes(tab) ? tab : 'overview';

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.indexOf(activeTab);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    e.preventDefault();
    setTab(tabs[next]);
    tabRefs.current[tabs[next]]?.focus();
  };

  const overviewCast = cast.slice(0, 5);

  return (
    <div className="dt-page">
      <section className={`dt-hero ${art ? '' : 'dt-hero--no-art'}`}>
        {art && (
          <div
            className="dt-hero-art"
            style={{ backgroundImage: `url("${art}")` }}
            aria-hidden="true"
          />
        )}
        <div className="dt-hero-shade" aria-hidden="true" />

        <div className="dt-hero-inner">
          {backButton}

          <div className="dt-hero-copy">
            <h1 className="dt-title" data-compact={details.name.length <= 16}>{details.name}</h1>

            <div className="dt-meta">
              {details.year && <span>{details.year}</span>}
              {isSeries ? seasonLabel && <span>{seasonLabel}</span> : runtime && <span>{runtime}</span>}
              {hasRating && (
                <span className="dt-rating" aria-label={`Rated ${details.rating!.toFixed(1)}`}>
                  <Star size={18} fill="currentColor" aria-hidden="true" />
                  {details.rating!.toFixed(1)}
                </span>
              )}
            </div>

            {genres.length > 0 && (
              <ul className="dt-genres" aria-label="Genres">
                {genres.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            )}

            {details.plot && <p className="dt-plot">{details.plot}</p>}

            {progressPct !== null && (
              <div className="dt-progress">
                <span
                  className="dt-progress-track"
                  role="progressbar"
                  aria-label="Watched"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progressPct)}
                >
                  <span style={{ width: `${progressPct}%` }} />
                </span>
                <span className="dt-progress-label">
                  {resumePrefix && <strong>{resumePrefix}</strong>}
                  {remainingLabel}
                </span>
              </div>
            )}

            <div className="dt-actions">
              <button
                type="button"
                className="dt-btn dt-btn--primary"
                onClick={() => onPlay(details.ref, details.resumeEpisodeId, true)}
              >
                <Play size={20} fill="currentColor" aria-hidden="true" />
                {hasResume ? 'Resume' : 'Play'}
              </button>
              {hasResume && (
                <button
                  type="button"
                  className="dt-btn dt-btn--ghost"
                  onClick={() => onPlay(details.ref, details.resumeEpisodeId, false)}
                >
                  <RotateCcw size={19} aria-hidden="true" />
                  Start over
                </button>
              )}
              <button
                type="button"
                className={`dt-round ${isSaved ? 'is-active' : ''}`}
                onClick={() => onToggleSave(asMediaItem)}
                aria-label={isSaved ? 'Remove from My List' : 'Add to My List'}
                aria-pressed={isSaved}
              >
                {isSaved ? <Check size={22} aria-hidden="true" /> : <Plus size={22} aria-hidden="true" />}
              </button>
            </div>
          </div>

          <div className="dt-tabs" role="tablist" aria-label="Title sections" onKeyDown={onTabKeyDown}>
            {tabs.map((id) => (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[id] = el;
                }}
                type="button"
                role="tab"
                id={`dt-tab-${id}`}
                aria-selected={activeTab === id}
                aria-controls={`dt-panel-${id}`}
                tabIndex={activeTab === id ? 0 : -1}
                className={`dt-tab ${activeTab === id ? 'is-active' : ''}`}
                onClick={() => setTab(id)}
              >
                {TAB_LABELS[id]}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section
        className="dt-panel"
        role="tabpanel"
        id={`dt-panel-${activeTab}`}
        aria-labelledby={`dt-tab-${activeTab}`}
      >
        {activeTab === 'overview' && (
          <div className={`dt-overview ${overviewCast.length === 0 ? 'dt-overview--single' : ''}`}>
            {overviewCast.length > 0 && (
              <div className="dt-overview-cast">
                <h2 className="dt-heading">Cast</h2>
                <ul className="dt-cast-row">
                  {overviewCast.map((name) => (
                    <CastAvatar key={name} name={name} />
                  ))}
                </ul>
                {cast.length > overviewCast.length && (
                  <button type="button" className="dt-link" onClick={() => setTab('cast')}>
                    See all {cast.length} cast members
                  </button>
                )}
              </div>
            )}
            <div className="dt-overview-facts">
              <h2 className="dt-heading">Details</h2>
              {facts.length > 0 ? (
                <dl className="dt-facts">
                  {facts.map(([label, value]) => (
                    <div key={label} className="dt-fact">
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="dt-empty">No further details are available for this title.</p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'episodes' && activeSeason && (
          <div className="dt-episodes">
            <div className="dt-episodes-head">
              <h2 className="dt-heading">
                Season {activeSeason.number}
                <span className="dt-count">
                  {activeSeason.episodes.length}{' '}
                  {activeSeason.episodes.length === 1 ? 'episode' : 'episodes'}
                </span>
              </h2>
              {seasons.length > 1 && (
                <label className="dt-season-select">
                  <select
                    aria-label="Season"
                    value={activeSeason.number}
                    onChange={(e) => setSeason(Number(e.target.value))}
                  >
                    {seasons.map((s) => (
                      <option key={s.number} value={s.number}>
                        Season {s.number}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {activeSeason.episodes.length === 0 ? (
              <p className="dt-empty">No episodes are available for this season yet.</p>
            ) : (
              <ol className="dt-episode-list">
                {activeSeason.episodes.map((ep) => {
                  const rawEpArt = ep.imageUrl || details.backdropUrl || details.posterUrl;
                  const epArt = isSafeImageUrl(rawEpArt) ? rawEpArt : undefined;
                  const epPct =
                    ep.progress !== undefined
                      ? Math.round(Math.max(0, Math.min(1, ep.progress)) * 100)
                      : null;
                  const epMinutes =
                    ep.durationMinutes && ep.durationMinutes > 0
                      ? ep.durationMinutes
                      : ep.durationMs && ep.durationMs > 0
                        ? Math.round(ep.durationMs / 60_000)
                        : undefined;
                  const title = cleanEpisodeTitle(ep.title);
                  const generic = !title;
                  const label = title || `Episode ${ep.number}`;
                  const isCurrent = ep.id === details.resumeEpisodeId;
                  return (
                    <li key={ep.id}>
                      <button
                        type="button"
                        className={`dt-episode ${isCurrent ? 'is-current' : ''}`}
                        onClick={() => onPlay(details.ref, ep.id, true)}
                        aria-label={generic ? `Play episode ${ep.number}` : `Play episode ${ep.number}: ${label}`}
                      >
                        <span className="dt-episode-number">{!generic && String(ep.number).padStart(2, '0')}</span>
                        <span className="dt-episode-thumb">
                          {epArt && <img src={epArt} alt="" loading="lazy" />}
                          <span className="dt-episode-play" aria-hidden="true">
                            <Play size={18} fill="currentColor" />
                          </span>
                          {epPct !== null && epPct > 0 && (
                            <span className="dt-episode-progress">
                              <span style={{ width: `${epPct}%` }} />
                            </span>
                          )}
                        </span>
                        <span className="dt-episode-copy">
                          <strong>{label}</strong>
                          {ep.plot && <span>{ep.plot}</span>}
                        </span>
                        <span className="dt-episode-duration">
                          {isCurrent && <em>Continue</em>}
                          {epMinutes ? formatMinutes(epMinutes) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}

        {activeTab === 'cast' && (
          <div className="dt-cast-all">
            <h2 className="dt-heading">Cast</h2>
            <ul className="dt-cast-grid">
              {cast.map((name) => (
                <CastAvatar key={name} name={name} />
              ))}
            </ul>
          </div>
        )}

        {activeTab === 'related' && (
          <div className="dt-related">
            <h2 className="dt-heading">More like this</h2>
            <div className="dt-related-grid">
              {details.related.map((item) => (
                <TitleCard
                  key={mediaKey(item.ref)}
                  item={item}
                  mode="poster"
                  saved={savedKeys.has(mediaKey(item.ref))}
                  onSelect={onSelect}
                  onToggleSave={onToggleSave}
                />
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

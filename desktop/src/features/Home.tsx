import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Film,
  Play,
  Plus,
  Radio,
  Search,
  RefreshCw,
  Tv,
} from 'lucide-react';
import {
  extractAppError,
  type DesktopApi,
  type HomeSection,
  type HomeSectionsResponse,
  type MediaItem,
  type MediaDetails,
  type OnlineStatus,
} from '../api/types';
import Replays from './Replays';
import { EmptyState, ErrorBanner } from '../components/StatusView';
import { isSafeImageUrl, mediaKey } from '../components/TitleCard';
import { useLatestRequest } from '../hooks/useLatestRequest';
import type { NavPage } from '../components/Header';
import { useHousehold } from './Household';
import './Home.css';

interface HomeProps {
  providerId?: string | null;
  visible?: boolean;
  api: DesktopApi;
  profileId: string | null;
  refreshStamp: number;
  connected: boolean;
  online?: OnlineStatus;
  savedKeys: Set<string>;
  onSelect: (item: MediaItem) => void;
  onPlay: (item: MediaItem, resume: boolean) => void;
  onToggleSave: (item: MediaItem) => void;
  onNavigate: (page: NavPage) => void;
  onRefreshLibrary: () => void;
}

const SPOTLIGHT_INTERVAL_MS = 9000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function clampProgress(p?: number): number | null {
  if (p === undefined || Number.isNaN(p)) return null;
  return Math.max(0, Math.min(1, p));
}

function remainingLabel(item: MediaItem): string | null {
  if (item.durationMs && item.durationMs > 0 && item.positionMs !== undefined) {
    return `${formatDuration(Math.max(0, item.durationMs - item.positionMs))} left`;
  }
  const p = clampProgress(item.progress);
  return p !== null ? `${Math.round(p * 100)}% watched` : null;
}

function kindLabel(item: MediaItem): string {
  return item.ref.kind === 'series' ? 'Series' : item.ref.kind === 'live' ? 'Live' : 'Film';
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/* ---------------------------------------------------------------- Spotlight */

interface SpotlightProps {
  api: DesktopApi;
  visible: boolean;
  heroes: MediaItem[];
  index: number;
  onIndex: (idx: number) => void;
  savedKeys: Set<string>;
  stale: boolean;
  connected: boolean;
  onPlay: (item: MediaItem, resume: boolean) => void;
  onSelect: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
  onRefreshLibrary: () => void;
}

function Spotlight({
  api,
  visible,
  heroes,
  index,
  onIndex,
  savedKeys,
  stale,
  connected,
  onPlay,
  onSelect,
  onToggleSave,
  onRefreshLibrary,
}: SpotlightProps) {
  const [paused, setPaused] = useState(false);
  const [failedArt, setFailedArt] = useState<Set<string>>(() => new Set());
  const count = heroes.length;
  const current = Math.min(index, Math.max(0, count - 1));
  const spotlight = heroes[current];
  const key = mediaKey(spotlight.ref);
  type Summary = Pick<MediaDetails, 'plot' | 'genre' | 'durationMinutes' | 'posterUrl' | 'backdropUrl'>;
  const [summaries, setSummaries] = useState<Record<string, Summary | null>>({});
  const detail = summaries[key];

  // Wait for navigation to settle and request each visible slide at most once per mount.
  useEffect(() => {
    if (!visible || !connected || !api.mediaDetails || detail !== undefined ||
        spotlight.ref.kind === 'live' || spotlight.ref.id.startsWith('online:')) return;
    const timer = window.setTimeout(() => {
      api.mediaDetails!({ ref: spotlight.ref })
        .then(({ plot, genre, durationMinutes, posterUrl, backdropUrl }) => {
          setSummaries((prev) => ({ ...prev, [key]: { plot, genre, durationMinutes, posterUrl, backdropUrl } }));
        })
        .catch(() => setSummaries((prev) => ({ ...prev, [key]: null })));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [api, connected, detail, key, spotlight, visible]);

  const go = useCallback(
    (delta: number) => onIndex((current + delta + count) % count),
    [current, count, onIndex],
  );

  useEffect(() => {
    if (!visible || count < 2 || paused || prefersReducedMotion()) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      onIndex((current + 1) % count);
    }, SPOTLIGHT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [count, current, paused, onIndex, visible]);

  const art = [spotlight.backdropUrl, detail?.backdropUrl, spotlight.posterUrl, detail?.posterUrl]
    .find((url) => url && isSafeImageUrl(url) && !failedArt.has(url));
  const saved = savedKeys.has(mediaKey(spotlight.ref));
  const progress = clampProgress(spotlight.progress);
  const inProgress = progress !== null && progress > 0;

  const meta: string[] = [];
  if (spotlight.year) meta.push(spotlight.year);
  const genre = detail?.genre || spotlight.categoryName;
  if (genre) meta.push(genre);
  if (spotlight.durationMs && spotlight.durationMs > 0) meta.push(formatDuration(spotlight.durationMs));
  else if (detail?.durationMinutes) meta.push(formatDuration(detail.durationMinutes * 60000));
  if (spotlight.rating && spotlight.rating > 0) meta.push(`★ ${spotlight.rating.toFixed(1)}`);
  if (meta.length === 0) meta.push(kindLabel(spotlight));
  const left = inProgress ? remainingLabel(spotlight) : null;

  return (
    <section
      className="home-spotlight"
      aria-roledescription="carousel"
      aria-label="In the spotlight"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
      onKeyDown={(e) => {
        if (count < 2 || (e.target as HTMLElement).tagName === 'INPUT') return;
        if (e.key === 'ArrowLeft') go(-1);
        if (e.key === 'ArrowRight') go(1);
      }}
    >
      <div className="home-spotlight-art" aria-hidden="true">
        {art ? (
          <img
            key={art}
            src={art}
            alt=""
            onError={() => setFailedArt((prev) => new Set(prev).add(art))}
          />
        ) : (
          <div key={mediaKey(spotlight.ref)} className="home-spotlight-fallback" />
        )}
      </div>
      <div className="home-spotlight-shade" aria-hidden="true" />

      <div
        className="home-spotlight-content"
        key={mediaKey(spotlight.ref)}
        aria-live={paused ? 'polite' : 'off'}
      >
        <div className="home-eyebrow">
          <span className="home-eyebrow-line" /> In the spotlight
        </div>
        <h1 className="home-spotlight-title" data-compact={spotlight.name.length <= 16}>{spotlight.name}</h1>
        <ul className="home-spotlight-meta">
          {meta.map((m) => (
            <li key={m}>{m}</li>
          ))}
          {left && <li className="home-spotlight-left">{left}</li>}
        </ul>
        {detail?.plot && <p className="home-synopsis">{detail.plot}</p>}
        {inProgress && (
          <div className="home-spotlight-progress" aria-hidden="true">
            <span style={{ width: `${Math.round(progress! * 100)}%` }} />
          </div>
        )}
        <div className="home-spotlight-actions">
          <button
            type="button"
            className="home-btn home-btn-primary"
            onClick={() => onPlay(spotlight, true)}
          >
            <Play size={18} fill="currentColor" /> {inProgress ? 'Resume watching' : 'Watch now'}
          </button>
          <button
            type="button"
            className="home-btn home-btn-secondary"
            onClick={() => onSelect(spotlight)}
          >
            More info
          </button>
          {spotlight.ref.kind !== 'live' && (
            <button
              type="button"
              className={`home-btn-round ${saved ? 'is-saved' : ''}`}
              onClick={() => onToggleSave(spotlight)}
              aria-label={saved ? 'Remove from My List' : 'Add to My List'}
              aria-pressed={saved}
            >
              {saved ? <Check size={20} /> : <Plus size={20} />}
            </button>
          )}
        </div>
      </div>

      <div className="home-spotlight-pager">
        {stale && connected && (
          <button type="button" className="home-refresh" onClick={onRefreshLibrary}>
            <RefreshCw size={13} /> Refresh library
          </button>
        )}
        {count > 1 && (
          <>
            <span className="home-spotlight-count" aria-label={`Slide ${current + 1} of ${count}`}>
              {pad2(current + 1)} / {pad2(count)}
            </span>
            <button
              type="button"
              className="home-circle"
              aria-label="Previous spotlight"
              onClick={() => go(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="home-circle"
              aria-label="Next spotlight"
              onClick={() => go(1)}
            >
              <ChevronRight size={18} />
            </button>
          </>
        )}
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------- Card */

interface CardProps {
  item: MediaItem;
  variant: 'continue' | 'rail';
  saved: boolean;
  onOpen: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
}

function HomeCard({ item, variant, saved, onOpen, onToggleSave }: CardProps) {
  const [failed, setFailed] = useState(false);
  const src = item.backdropUrl || item.posterUrl;
  const showImage = Boolean(src && isSafeImageUrl(src) && !failed);
  const isLive = item.ref.kind === 'live';
  const discovery = item.ref.id.startsWith('discover:');
  const progress = clampProgress(item.progress);
  const left = variant === 'continue' ? remainingLabel(item) : null;
  const Fallback = isLive ? Radio : item.ref.kind === 'series' ? Tv : Film;

  const sub: string[] = [];
  if (variant === 'rail') {
    if (item.year) sub.push(item.year);
    if (item.categoryName) sub.push(item.categoryName);
    if (item.rating && item.rating > 0) sub.push(`★ ${item.rating.toFixed(1)}`);
  }

  return (
    <article className={`home-card home-card-${variant} ${isLive ? 'is-live' : ''}`}>
      <button
        type="button"
        className="home-card-hit"
        onClick={() => onOpen(item)}
        aria-label={discovery ? `Search for ${item.name}` : isLive ? `Watch ${item.name}` : `View ${item.name}`}
      >
        {showImage ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            draggable={false}
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="home-card-fallback" aria-hidden="true">
            <Fallback size={28} strokeWidth={1.25} />
          </span>
        )}
        <span className="home-card-shade" aria-hidden="true" />
        <span className="home-card-play" aria-hidden="true">
          {discovery ? <Search size={20} /> : <Play size={20} fill="currentColor" />}
        </span>
        {item.rank !== undefined && <span className="home-card-rank">{item.rank}</span>}
        {isLive && <span className="home-card-live">Live</span>}
        {discovery && <span className="home-card-live">Search</span>}
        <span className="home-card-body">
          <span className="home-card-title">{item.name}</span>
          {sub.length > 0 && <span className="home-card-sub">{sub.join(' · ')}</span>}
          {variant === 'continue' && (progress !== null || left) && (
            <span className="home-card-progress-row">
              <span className="home-card-track" aria-hidden="true">
                <span style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
              </span>
              {left && <span className="home-card-left">{left}</span>}
            </span>
          )}
        </span>
      </button>
      {!isLive && !discovery && (
        <button
          type="button"
          className={`home-card-save ${saved ? 'is-saved' : ''}`}
          aria-label={`${saved ? 'Remove' : 'Add'} ${item.name} ${saved ? 'from' : 'to'} My List`}
          aria-pressed={saved}
          onClick={() => onToggleSave(item)}
        >
          {saved ? <Check size={15} /> : <Plus size={15} />}
        </button>
      )}
    </article>
  );
}

/* --------------------------------------------------------------------- Rail */

interface HomeRailProps {
  section: HomeSection;
  savedKeys: Set<string>;
  onOpen: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
  onSeeAll?: () => void;
}

function HomeRail({ section, savedKeys, onOpen, onToggleSave, onSeeAll }: HomeRailProps) {
  const variant = section.kind === 'continue' ? 'continue' : 'rail';
  const cols = variant === 'continue' ? 4 : 5;
  const trackRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [edges, setEdges] = useState({ start: true, end: section.items.length <= cols });
  const overflows = section.items.length > cols;

  const updateEdges = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges({ start: el.scrollLeft <= 2, end: max <= 0 || el.scrollLeft >= max - 2 });
  }, []);

  useEffect(() => {
    updateEdges();
  }, [updateEdges, section.items.length, expanded]);

  const page = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: dir * el.clientWidth, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    } else {
      el.scrollLeft += dir * el.clientWidth;
      updateEdges();
    }
  };

  const seeAll = onSeeAll ?? (overflows ? () => setExpanded((v) => !v) : undefined);
  const seeAllLabel = !onSeeAll && expanded ? 'Show less' : 'See all';
  const headingId = `home-rail-${section.id}`;

  if (section.items.length === 0) return null;

  return (
    <section
      className={`home-rail home-rail-${variant} ${expanded ? 'is-expanded' : ''}`}
      aria-labelledby={headingId}
      style={{ '--cols': cols } as React.CSSProperties}
    >
      <div className="home-rail-head">
        <h2 id={headingId}>{section.title}</h2>
        {seeAll && (
          <button
            type="button"
            className="home-see-all"
            onClick={seeAll}
            aria-expanded={onSeeAll ? undefined : expanded}
            aria-label={`${seeAllLabel}: ${section.title}`}
          >
            {seeAllLabel} <ChevronRight size={15} />
          </button>
        )}
      </div>
      <div className="home-rail-viewport">
        {overflows && !expanded && !edges.start && (
          <button
            type="button"
            className="home-rail-arrow is-prev"
            aria-label={`Previous ${section.title}`}
            onClick={() => page(-1)}
          >
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="home-rail-track" ref={trackRef} onScroll={updateEdges}>
          {section.items.map((item) => (
            <HomeCard
              key={mediaKey(item.ref)}
              item={item}
              variant={variant}
              saved={savedKeys.has(mediaKey(item.ref))}
              onOpen={onOpen}
              onToggleSave={onToggleSave}
            />
          ))}
        </div>
        {overflows && !expanded && !edges.end && (
          <button
            type="button"
            className="home-rail-arrow is-next"
            aria-label={`Next ${section.title}`}
            onClick={() => page(1)}
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------- Home */

export default function Home({
  providerId = null,
  visible = true,
  api,
  profileId,
  refreshStamp,
  connected,
  online,
  savedKeys,
  onSelect,
  onPlay,
  onToggleSave,
  onNavigate,
  onRefreshLibrary,
}: HomeProps) {
  const household = useHousehold(api, {
    baseUrl: online?.connected ? online.baseUrl || '' : '',
    localId: profileId || '', providerId,
  }, refreshStamp, visible);
  const [data, setData] = useState<HomeSectionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [heroIndex, setHeroIndex] = useState(0);
  const [reloadCount, setReloadCount] = useState(0);
  const req = useLatestRequest();

  useEffect(() => {
    setData(null);
    setHeroIndex(0);
  }, [profileId]);

  useEffect(() => {
    if (!api.homeSections) {
      setLoading(false);
      return;
    }
    const token = req.begin();
    setLoading(true);
    setError(null);
    api
      .homeSections()
      .then((res) => {
        if (!req.isCurrent(token)) return;
        setData(res);
        setHeroIndex((idx) => idx < res.hero.length ? idx : 0);
        setLoading(false);
      })
      .catch((err) => {
        if (!req.isCurrent(token)) return;
        setError(extractAppError(err, 'Unable to load your home screen.').message);
        setLoading(false);
      });
  }, [api, profileId, refreshStamp, reloadCount, req]);

  if (loading && !data) {
    return (
      <div className="home home-loading" aria-busy="true">
        <div className="home-skeleton-hero">
          <p role="status">Loading your library…</p>
        </div>
        <div className="home-skeleton-row" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} />
          ))}
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="home">
        <div className="home-gutter home-status">
          <ErrorBanner
            message={error}
            retryable
            onRetry={() => setReloadCount((c) => c + 1)}
          />
        </div>
      </div>
    );
  }

  const sections = [...(data?.sections ?? [])];
  if (household?.items.length) {
    sections.splice(sections[0]?.kind === 'continue' ? 1 : 0, 0, {
      id: 'household', kind: 'household', title: 'Household picks', items: household.items,
    });
  }
  const householdStatus = household && !household.items.length ? (
    <p className="home-gutter home-status" role="status">
      {household.state === 'cold_start' ? 'Your household profile needs more viewing history.'
        : ['pending', 'refreshing'].includes(household.state) ? 'Preparing household picks…'
        : 'No household picks available. Check Online Library settings.'}
    </p>
  ) : null;
  const hasItems = Boolean(data && (data.hero.length > 0 || sections.length > 0));
  const replays = online?.connected && (
    <Replays
      refreshStamp={refreshStamp}
      api={api}
      profile={profileId || ''}
      onPlay={onPlay}
      onExpand={() => onNavigate('Replays')}
    />
  );

  if (!hasItems && online?.baseUrl) {
    return (
      <>
        {householdStatus}
        {replays}
        <section className="section-pad">
          <EmptyState
            title={online.connected ? 'Find something to watch online' : 'Reconnect your online library'}
            description={
              online.connected
                ? 'Search for a movie or series, then settle in. Save favourites to build your library.'
                : 'Your saved titles and watch progress stay here. Reconnect to search and watch.'
            }
            action={online.connected ? 'Search online library' : 'Connect online library'}
            onAction={() => onNavigate(online.connected ? 'Search' : 'Connect')}
          />
        </section>
      </>
    );
  }
  if (!hasItems) {
    return (
      <section className="section-pad">
        <EmptyState
          title={
            data?.cacheStatus.hasCatalogue
              ? 'Your provider returned no titles'
              : 'Synchronize your library'
          }
          description={
            data?.cacheStatus.hasCatalogue
              ? 'Refresh your library or check your provider account if you expected movies, series, or live channels.'
              : connected
                ? 'Load movies, series, and live channels from your provider to populate Home.'
                : 'Reconnect your provider to refresh and load your library.'
          }
          action={connected ? 'Refresh library' : 'Connect provider'}
          onAction={connected ? onRefreshLibrary : () => onNavigate('Connect')}
        />
      </section>
    );
  }

  const heroes = data!.hero;
  const openItem = (item: MediaItem) =>
    item.ref.kind === 'live' ? onPlay(item, false) : onSelect(item);
  const seeAllFor = (section: HomeSection): (() => void) | undefined =>
    section.kind === 'myList'
      ? () => onNavigate('My List')
      : section.kind === 'live'
        ? () => onNavigate('Live TV')
        : undefined;

  return (
    <div className={`home ${heroes.length === 0 ? 'no-spotlight' : ''}`}>
      {heroes.length > 0 && (
        <Spotlight
          key={profileId}
          api={api}
          visible={visible}
          heroes={heroes}
          index={heroIndex}
          onIndex={setHeroIndex}
          savedKeys={savedKeys}
          stale={data!.cacheStatus.stale}
          connected={connected}
          onPlay={onPlay}
          onSelect={onSelect}
          onToggleSave={onToggleSave}
          onRefreshLibrary={onRefreshLibrary}
        />
      )}

      {error && (
        <div className="home-gutter home-status">
          <ErrorBanner message={error} retryable onRetry={() => setReloadCount((c) => c + 1)} />
        </div>
      )}

      {heroes.length === 0 && data!.cacheStatus.stale && connected && (
        <div className="home-gutter home-status">
          <button type="button" className="home-refresh" onClick={onRefreshLibrary}>
            <RefreshCw size={13} /> Refresh library
          </button>
        </div>
      )}

      {householdStatus}
      <div className="home-rails">
        {sections.map((section, idx) => (
          <div key={section.id}>
            <HomeRail
              section={section}
              savedKeys={savedKeys}
              onOpen={openItem}
              onToggleSave={onToggleSave}
              onSeeAll={seeAllFor(section)}
            />
            {idx === Math.min(1, sections.length - 1) && replays && <div className="home-replays">{replays}</div>}
            {idx === sections.length - 1 && online?.baseUrl && (
              <div className="home-gutter home-online">
                <div>
                  <strong>Online Library</strong>
                  <p>
                    {online.connected
                      ? 'Find more movies and series by title.'
                      : 'Reconnect your online library to watch saved titles.'}
                  </p>
                </div>
                <button
                  className="home-btn home-btn-secondary home-btn-compact"
                  type="button"
                  onClick={() => onNavigate(online.connected ? 'Search' : 'Connect')}
                >
                  {online.connected ? 'Search online library' : 'Reconnect online library'}
                </button>
              </div>
            )}
            {idx === 1 && connected && (
              <section className="home-gutter home-live-banner">
                <span className="home-live-icon" aria-hidden="true">
                  <Radio size={22} />
                </span>
                <div>
                  <span className="home-live-eyebrow">Something good is on</span>
                  <h2>A world of live television.</h2>
                  <p>Browse your provider’s live channels and programme guide in one place.</p>
                </div>
                <button
                  type="button"
                  className="home-btn home-btn-secondary home-btn-compact"
                  onClick={() => onNavigate('Live TV')}
                >
                  Explore live TV <ArrowRight size={16} />
                </button>
              </section>
            )}
          </div>
        ))}
        {sections.length === 0 && replays}
      </div>
    </div>
  );
}

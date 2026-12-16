import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Play, Plus, Search as SearchIcon, X } from 'lucide-react';
import {
  extractAppError,
  type DesktopApi,
  type MediaItem,
  type MediaKind,
  type Page,
  type Replay,
} from '../api/types';
import { EmptyState, ErrorBanner } from '../components/StatusView';
import TitleCard, { isSafeImageUrl, mediaKey } from '../components/TitleCard';
import { useLatestRequest } from '../hooks/useLatestRequest';
import './Search.css';

const SEARCH_LIMIT = 60;

type KindFilter = MediaKind | 'all' | 'replay';
type SourceFilter = 'all' | 'library' | 'online';

interface SearchProps {
  initialQuery?: string;
  api: DesktopApi;
  onlineEnabled?: boolean;
  localEnabled?: boolean;
  dense: boolean;
  savedKeys: Set<string>;
  onSelect: (item: MediaItem) => void;
  onPlayLive: (item: MediaItem) => void;
  onPlayMovie?: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
}

export default function Search({
  initialQuery = '',
  api,
  onlineEnabled = false,
  localEnabled = true,
  dense,
  savedKeys,
  onSelect,
  onPlayLive,
  onPlayMovie,
  onToggleSave,
}: SearchProps) {
  const [replays, setReplays] = useState<Replay[]>([]);
  const [replaysPending, setReplaysPending] = useState(false);
  const [replaysError, setReplaysError] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [onlineItems, setOnlineItems] = useState<MediaItem[]>([]);
  const [onlinePending, setOnlinePending] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [onlineRetry, setOnlineRetry] = useState(0);
  const [query, setQuery] = useState(initialQuery);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<Page<MediaItem> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const req = useLatestRequest();
  const trimmedQuery = query.trim();
  const showReplays = onlineEnabled && sourceFilter !== 'library' && (kindFilter === 'all' ? trimmedQuery.length > 0 : kindFilter === 'replay');
  const showLocal = localEnabled && kindFilter !== 'replay' && sourceFilter !== 'online';
  const showOnline = onlineEnabled && kindFilter !== 'live' && kindFilter !== 'replay' && sourceFilter !== 'library';

  useEffect(() => {
    req.invalidate();
    setError(null);
    setResult(null);
    if (!showLocal || !api.catalogQuery) {
      setLoading(false);
      return;
    }
    const trimmed = query.trim();
    const token = req.begin();
    setLoading(true);
    api
      .catalogQuery({
        kind: kindFilter === 'all' ? undefined : kindFilter,
        query: trimmed || undefined,
        offset,
        limit: SEARCH_LIMIT,
        sort: 'recommended',
      })
      .then((res) => {
        if (!req.isCurrent(token)) return;
        setResult(res);
        setLoading(false);
      })
      .catch((err) => {
        if (!req.isCurrent(token)) return;
        setError(extractAppError(err, 'Unable to search your library.').message);
        setLoading(false);
      });
  }, [api, query, kindFilter, offset, req, showLocal]);

  useEffect(() => {
    let current = true;
    setOnlineItems([]);
    setOnlineError(null);
    const trimmed = query.trim();
    if (!showOnline || !api.onlineSearch || trimmed.length < 3) {
      setOnlinePending(false);
      return;
    }
    setOnlinePending(true);
    const timeout = setTimeout(() => {
      void api.onlineSearch!({ query: trimmed }).then((items) => {
        if (current) { setOnlineItems(items); setOnlinePending(false); }
      }).catch((err) => {
        if (current) { setOnlineError(extractAppError(err, 'Unable to search online.').message); setOnlinePending(false); }
      });
    }, 350);
    return () => { current = false; clearTimeout(timeout); };
  }, [api, showOnline, query, onlineRetry]);

  useEffect(() => {
    if (!showReplays || !api.basketballReplays) { setReplays([]); setReplaysPending(false); setReplaysError(false); return; }
    let current = true;
    setReplaysPending(true);
    setReplaysError(false);
    api.basketballReplays().then((rows) => {
      if (current) { setReplays(Array.isArray(rows) ? rows : []); setReplaysPending(false); }
    }).catch(() => {
      if (current) { setReplays([]); setReplaysError(true); setReplaysPending(false); }
    });
    return () => { current = false; };
  }, [api, showReplays]);

  const visibleOnline = onlineItems.filter((item) => kindFilter === 'all' || item.ref.kind === kindFilter);
  const total = result?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / SEARCH_LIMIT));
  const currentPage = Math.floor(offset / SEARCH_LIMIT) + 1;


  const replayMatches = replays
    .filter((g) => g.playable)
    .filter((g) => !trimmedQuery || `${g.media.name} ${g.league}`.toLowerCase().includes(trimmedQuery.toLowerCase()))
    .map((g) => g.media);
  const localItems = showLocal && result ? result.items : [];
  const heroCandidate: MediaItem | undefined = trimmedQuery
    ? (offset === 0 ? localItems[0] : undefined) ??
      (showOnline ? visibleOnline[0] : undefined) ??
      (showReplays ? replayMatches[0] : undefined)
    : undefined;
  const hero = heroCandidate;
  const heroReplay = !!hero && hero === replayMatches[0];
  const moreLocal = hero && hero === localItems[0] ? localItems.slice(1) : localItems;
  const moreOnline = hero && hero === visibleOnline[0] ? visibleOnline.slice(1) : visibleOnline;
  const moreReplays = hero && hero === replayMatches[0] ? replayMatches.slice(1) : replayMatches;

  const playHero = (item: MediaItem) => {
    if (item.ref.kind === 'live') onPlayLive(item);
    else if (item.ref.kind === 'movie' && onPlayMovie) onPlayMovie(item);
    else onSelect(item);
  };
  const select = (it: MediaItem) => (it.ref.kind === 'live' ? onPlayLive(it) : onSelect(it));
  const selectReplay = (it: MediaItem) => (onPlayMovie ? onPlayMovie(it) : select(it));
  const heroArt = hero && [hero.backdropUrl, hero.posterUrl].find((u) => isSafeImageUrl(u));
  const heroMeta = hero
    ? [
        hero.year,
        heroReplay ? 'Replay' : hero.ref.kind === 'series' ? 'Series' : hero.ref.kind === 'live' ? 'Live TV' : 'Movie',
        hero.categoryName,
      ].filter(Boolean).join(' · ')
    : '';
  const heroSaved = hero ? savedKeys.has(mediaKey(hero.ref)) : false;
  const showLiveTab = localEnabled && sourceFilter !== 'online';
  const tabs: ReadonlyArray<readonly [KindFilter, string]> = [
    ['all', 'All'],
    ['movie', 'Movies'],
    ['series', 'Series'],
    ...(showLiveTab ? ([['live', 'Live TV']] as const) : []),
    ...(onlineEnabled && sourceFilter !== 'library' ? ([['replay', 'Replays']] as const) : []),
  ];

  return (
    <div className="search-page sr">
      <h1 className="sr-title">Search</h1>

      <div className="sr-field">
        <SearchIcon size={24} aria-hidden="true" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOffset(0);
          }}
          placeholder="Search movies, series, or channels…"
          aria-label="Search your library"
        />
        {query && (
          <button
            type="button"
            className="sr-clear"
            aria-label="Clear search"
            onClick={() => {
              setQuery('');
              setOffset(0);
            }}
          >
            <X size={18} />
          </button>
        )}
      </div>

      <div className="sr-filters">
        <div className="sr-tabs" role="group" aria-label="Filter by type">
          {tabs.map(([val, label]) => (
            <button
              type="button"
              key={val}
              className="sr-tab"
              aria-pressed={kindFilter === val}
              onClick={() => {
                setKindFilter(val);
                setOffset(0);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {onlineEnabled && localEnabled && (
          <select
            className="sr-source"
            aria-label="Source"
            value={sourceFilter}
            onChange={(e) => {
              const source = e.target.value as SourceFilter;
              setSourceFilter(source);
              if ((source === 'online' && kindFilter === 'live') ||
                  (source === 'library' && kindFilter === 'replay')) setKindFilter('all');
              setOffset(0);
            }}
          >
            <option value="all">All sources</option>
            <option value="library">My library</option>
            <option value="online">Online</option>
          </select>
        )}
      </div>

      {error && <ErrorBanner message={error} />}

      {hero && (
        <section className="sr-section sr-top" aria-label="Top match" style={{ marginTop: 0 }}>
          <h2 className="sr-heading">Top match</h2>
          <div className="sr-hero">
            {heroArt && <div className="sr-hero-art" style={{ backgroundImage: `url("${heroArt}")` }} />}
            <button type="button" className="sr-hero-detail" aria-label={`View ${hero.name}`} onClick={() => heroReplay ? selectReplay(hero) : select(hero)} />
            <div className="sr-hero-body">
              <h2>{hero.name}</h2>
              {heroMeta && <p className="sr-hero-meta">{heroMeta}</p>}
              <div className="sr-hero-actions">
                <button type="button" className="sr-play" onClick={() => playHero(hero)}>
                  <Play size={16} fill="currentColor" /> {hero.ref.kind === 'live' ? 'Watch live' : hero.ref.kind === 'series' ? 'View' : 'Play'}
                </button>
                {!heroReplay && hero.ref.kind !== 'live' && (
                  <button
                    type="button"
                    className={`sr-add ${heroSaved ? 'is-saved' : ''}`}
                    aria-label={`${heroSaved ? 'Remove' : 'Add'} ${hero.name} ${heroSaved ? 'from' : 'to'} My List`}
                    onClick={() => onToggleSave(hero)}
                  >
                    {heroSaved ? <Check size={26} /> : <Plus size={26} />}
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {showLocal && (loading || moreLocal.length > 0) && (
        <div className={`sr-heading ${hero ? 'sr-section' : ''}`}>
          <h2 style={{ margin: 0, font: 'inherit' }}>
            {trimmedQuery ? (hero ? 'More results' : `Results for “${trimmedQuery}”`) : 'Popular in your library'}
          </h2>
          <span className="sr-count">{(total - (hero && hero === localItems[0] ? 1 : 0)).toLocaleString()}</span>
          {loading && <span className="sr-status">Searching…</span>}
        </div>
      )}
      {showLocal && result && result.items.length > 0 ? (
        <>
          <div className={`sr-grid ${dense ? 'dense' : ''}`}>
            {moreLocal.map((item) => (
              <TitleCard
                key={mediaKey(item.ref)}
                item={item}
                saved={savedKeys.has(mediaKey(item.ref))}
                onSelect={select}
                onToggleSave={onToggleSave}
              />
            ))}
          </div>

          {totalPages > 1 && (
            <div className="sr-pager" aria-label="Search pagination">
              <button
                type="button"
                className="button secondary compact"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - SEARCH_LIMIT))}
              >
                <ChevronLeft size={14} /> Previous
              </button>
              <span className="subtle">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                className="button secondary compact"
                disabled={offset + SEARCH_LIMIT >= total}
                onClick={() => setOffset(offset + SEARCH_LIMIT)}
              >
                Next <ChevronRight size={14} />
              </button>
            </div>
          )}
        </>
      ) : showLocal && !loading && !showOnline && !error ? (
        <EmptyState
          title="Nothing by that name. Yet."
          description="Try a different title or broaden your filter."
          action={query ? 'Clear search' : undefined}
          onAction={query ? () => setQuery('') : undefined}
        />
      ) : null}
      {showReplays && (kindFilter === 'replay' || moreReplays.length > 0) && (
        <section className="sr-section" aria-label="Replay results">
          <div className="sr-heading">
            <h2 style={{ margin: 0, font: 'inherit' }}>Replays</h2>
            <span className="sr-count">{replayMatches.length}</span>
            {replaysPending && <span className="sr-status" role="status">Loading replays…</span>}
          </div>
          {replaysError && <p className="sr-note" role="alert">Replays unavailable right now.</p>}
          <div className={`sr-grid ${dense ? 'dense' : ''}`}>
            {moreReplays.map((item) => (
              <TitleCard key={mediaKey(item.ref)} item={item} onSelect={selectReplay} />
            ))}
          </div>
          {!replaysPending && !replaysError && replayMatches.length === 0 && <p className="sr-note">No replays match your search.</p>}
        </section>
      )}
      {showOnline && (moreOnline.length > 0 || !hero || onlinePending || onlineError) && <section className="sr-section" aria-label="Online library results">
        <div className="sr-heading"><h2 style={{ margin: 0, font: 'inherit' }}>Online Library</h2><span className="sr-count">{visibleOnline.length}</span>{onlinePending && <span className="sr-status" role="status">Searching online...</span>}</div>
        {onlineError && <ErrorBanner message={onlineError} retryable onRetry={() => setOnlineRetry((value) => value + 1)} />}
        <div className={`sr-grid ${dense ? 'dense' : ''}`}>{moreOnline.map((item) => <TitleCard key={mediaKey(item.ref)} item={item} saved={savedKeys.has(mediaKey(item.ref))} onSelect={onSelect} onToggleSave={onToggleSave} />)}</div>
        {!onlinePending && !onlineError && visibleOnline.length === 0 && <p className="sr-note">{query.trim().length < 3 ? 'Enter at least 3 characters to search movies and series online.' : 'No online titles found. Try another title.'}</p>}
      </section>}
    </div>
  );
}

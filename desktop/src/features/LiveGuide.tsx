import CategoryPicker from '../components/CategoryPicker';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Globe, Play, Radio, Search, Star, X } from 'lucide-react';
import {
  extractAppError,
  type Category,
  type DesktopApi,
  type EpgProgram,
  type MediaItem,
} from '../api/types';
import { EmptyState, ErrorBanner } from '../components/StatusView';
import { isSafeImageUrl } from '../components/TitleCard';
import { useLatestRequest } from '../hooks/useLatestRequest';
import {
  browseChannels,
  gameLabel,
  isNbaCategoryName,
  readStars,
  writeStars,
  type GuideChannel,
} from './LiveGuideUtils';
import './LiveGuide.css';

const CHANNELS_PER_PAGE = 50;
const FETCH_PAGE_SIZE = 200;
const clock = () => Date.now();
const SLOT_MS = 30 * 60 * 1000;
const WINDOW_SLOTS = 4;

export function roundDownHalfHour(ms: number): number {
  return Math.floor(ms / SLOT_MS) * SLOT_MS;
}

export function formatLocalTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatLocalHeaderClock(ms: number): string {
  const date = new Date(ms);
  const day = date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  const time = formatLocalTime(ms);
  return `${day} · ${time}`;
}

export function selectCurrentAndNextProgram(
  programs: EpgProgram[],
  nowMs: number,
): { current: EpgProgram | null; next: EpgProgram | null; progressPct: number } {
  const valid = programs
    .filter((p) => Number.isFinite(p.startMs) && Number.isFinite(p.endMs) && p.endMs > p.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  // If programmes overlap at nowMs, pick the latest-started active programme.
  let current: EpgProgram | null = null;
  for (const prog of valid) {
    if (prog.startMs <= nowMs && prog.endMs > nowMs) {
      current = prog;
    }
  }

  const next =
    valid.find((p) =>
      current ? p.startMs >= current.endMs || (p.startMs > nowMs && p.id !== current.id) : p.startMs > nowMs,
    ) ?? null;

  const progressPct = current
    ? Math.max(0, Math.min(100, ((nowMs - current.startMs) / (current.endMs - current.startMs)) * 100))
    : 0;

  return { current, next, progressPct };
}

interface LiveGuideProps {
  onReplays?: () => void;
  scope?: string;
  api: DesktopApi;
  refreshStamp: number;
  nowProvider?: () => number;
  onPlayChannel: (channel: MediaItem) => void;
  onNotify: (message: string) => void;
}

export default function LiveGuide({
  onReplays,
  scope = 'default',
  api,
  refreshStamp,
  nowProvider = clock,
  onPlayChannel,
  onNotify,
}: LiveGuideProps) {
  const [nowMs, setNowMs] = useState<number>(() => nowProvider());
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [page, setPage] = useState(0);
  const [allItems, setAllItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [epgByChannel, setEpgByChannel] = useState<Record<string, EpgProgram[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [activeGamesOnly, setActiveGamesOnly] = useState(true);
  const [starIds, setStarIds] = useState<string[]>(() => readStars(scope));
  const starScope = useRef(scope);

  const catReq = useLatestRequest();
  const listReq = useLatestRequest();
  const epgReq = useLatestRequest();

  // Stars belong to a profile/provider scope: reload them whenever the scope changes.
  useEffect(() => {
    if (starScope.current === scope) return;
    starScope.current = scope;
    setStarIds(readStars(scope));
    setSelectedCategory('');
    setAllItems([]);
    setQuery('');
    setStarredOnly(false);
    setPage(0);
  }, [scope]);

  // Keep the local clock & now marker live every 60s, cleanly unsubscribed on unmount.
  useEffect(() => {
    const id = setInterval(() => setNowMs(nowProvider()), 60_000);
    return () => clearInterval(id);
  }, [nowProvider]);

  useEffect(() => {
    if (!api.catalogCategories) return;
    const token = catReq.begin();
    api
      .catalogCategories({ kind: 'live' })
      .then((cats) => {
        if (catReq.isCurrent(token)) setCategories(cats);
      })
      .catch(() => {
        if (catReq.isCurrent(token)) setCategories([]);
      });
  }, [api, refreshStamp, catReq, scope]);

  // Load the whole selected category in bounded chunks. The first chunk renders at once;
  // the rest stream in so favourites and late-page games are never missed.
  useEffect(() => {
    if (!api.catalogQuery) {
      setLoading(false);
      return;
    }
    const token = listReq.begin();
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    const catalogQuery = api.catalogQuery.bind(api);
    void (async () => {
      const loaded: MediaItem[] = [];
      let offset = 0;
      try {
        // Resolve stars by indexed ID even when they are on the last page.
        const ids = readStars(scope);
        const pinned = ids.length && api.liveStars
          ? (await api.liveStars(ids.slice(0, 50)).catch(() => [])).filter(c => !selectedCategory || c.categoryId === selectedCategory)
          : [];
        if (!listReq.isCurrent(token)) return;
        if (pinned.length) {
          setAllItems(pinned);
          setLoading(false);
        }
        let expected = Infinity;
        let nextPaint = 0;
        while (offset < expected) {
          const res = await catalogQuery({
            kind: 'live',
            categoryId: selectedCategory || undefined,
            offset,
            limit: FETCH_PAGE_SIZE,
            sort: 'title',
          });
          if (!listReq.isCurrent(token)) return;
          loaded.push(...res.items);
          offset += res.items.length;
          expected = Math.min(expected, res.total);
          const complete = !res.items.length || offset >= expected;
          if (complete || Date.now() >= nextPaint) {
            const combined = complete ? loaded : [...new Map([...pinned, ...loaded].map(c => [c.ref.id, c])).values()];
            setAllItems(combined);
            setTotal(Math.max(res.total, loaded.length));
            setLoading(false);
            nextPaint = Date.now() + 350;
          }
          if (complete) break;
          setLoadingMore(true);
        }
        if (listReq.isCurrent(token)) setLoadingMore(false);
      } catch (err) {
        if (!listReq.isCurrent(token)) return;
        setError(extractAppError(err, 'Unable to load live channels.').message);
        setLoading(false);
        setLoadingMore(false);
      }
    })();
  }, [api, selectedCategory, refreshStamp, listReq, scope]);

  const windowStartMs = useMemo(() => roundDownHalfHour(nowMs), [nowMs]);
  const windowEndMs = windowStartMs + WINDOW_SLOTS * SLOT_MS;

  const stars = useMemo(() => new Set(starIds), [starIds]);
  const selectedCategoryName = categories.find((c) => c.id === selectedCategory)?.name;
  const nbaCategory = isNbaCategoryName(selectedCategoryName);

  const browse = useMemo(
    () =>
      browseChannels(allItems, stars, {
        query,
        starredOnly,
        activeGamesOnly,
        nba: nbaCategory,
        now: nowMs,
      }),
    [allItems, stars, query, starredOnly, activeGamesOnly, nbaCategory, nowMs],
  );

  const channels = browse.channels;
  const matchCount = channels.length;
  const totalPages = Math.max(1, Math.ceil(matchCount / CHANNELS_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * CHANNELS_PER_PAGE;
  const pageChannels = useMemo(
    () => channels.slice(pageStart, pageStart + CHANNELS_PER_PAGE),
    [channels, pageStart],
  );
  const pageIdKey = JSON.stringify(pageChannels.map((c) => c.item.ref.id));

  // Lazily fetch EPG for the visible bounded channel page (<= 50 channels, 2h window).
  useEffect(() => {
    const ids: string[] = JSON.parse(pageIdKey);
    epgReq.invalidate();
    if (!api.epgQuery || ids.length === 0) {
      setEpgByChannel({});
      return;
    }
    const token = epgReq.begin();
    api
      .epgQuery({ channelIds: ids, fromMs: windowStartMs, toMs: windowEndMs })
      .then((res) => {
        if (epgReq.isCurrent(token)) setEpgByChannel(res.channels);
      })
      .catch(() => {
        if (epgReq.isCurrent(token)) setEpgByChannel({});
      });
  }, [api, pageIdKey, windowStartMs, windowEndMs, refreshStamp, epgReq]);

  const toggleStar = useCallback(
    (channel: GuideChannel) => {
      const next = channel.starred
        ? starIds.filter((id) => id !== channel.item.ref.id)
        : [channel.item.ref.id, ...starIds];
      setStarIds(next);
      if (!writeStars(scope, next)) {
        onNotify('Stars are temporary because device storage is unavailable.');
      }
    },
    [starIds, scope, onNotify],
  );

  const activeChannel =
    pageChannels.find((c) => c.item.ref.id === selectedChannelId) ?? pageChannels[0] ?? null;
  const activePrograms = activeChannel ? (epgByChannel[activeChannel.item.ref.id] ?? []) : [];
  const activeGuide = selectCurrentAndNextProgram(activePrograms, nowMs);
  const activeRemainingMin = activeGuide.current
    ? Math.max(1, Math.round((activeGuide.current.endMs - nowMs) / 60_000))
    : null;
  const activeItem = activeChannel?.item ?? null;
  const activeImage = activeItem ? activeItem.backdropUrl || activeItem.posterUrl : undefined;

  const filtering = query.trim() !== '' || starredOnly;
  const hasStars = starIds.length > 0;

  function selectCategory(id: string) {
    if (id === selectedCategory) return;
    setAllItems([]);
    setTotal(0);
    setSelectedCategory(id);
    setPage(0);
  }

  function resetFilters() {
    setQuery('');
    setStarredOnly(false);
    setPage(0);
  }

  return (
    <div className="lg-page">
      <header className="lg-heading">
        <div className="lg-heading-copy">

          <h1 className="lg-title">
            Live TV{' '}
            <span className="lg-pill">
              <span aria-hidden="true" /> LIVE
            </span>
          </h1>
        </div>
        <div className="lg-heading-side">
          {onReplays && (
            <button type="button" className="lg-ghost" onClick={onReplays}>
              Basketball replays
            </button>
          )}
          <span className="lg-clock">
            <Globe size={14} aria-hidden="true" /> {formatLocalHeaderClock(nowMs)}
          </span>
        </div>
      </header>

      {error && (
        <div className="lg-pad">
          <ErrorBanner message={error} />
        </div>
      )}

      {activeChannel && activeItem && (
        <section className="lg-feature" aria-label="Selected channel">
          <div className="lg-picture">
            {isSafeImageUrl(activeImage) ? (
              <img src={activeImage} alt={activeChannel.title} />
            ) : (
              <div className="lg-picture-fallback" aria-hidden="true">
                <Radio size={32} strokeWidth={1.2} />
                <span>{activeChannel.title}</span>
              </div>
            )}
            <span className="lg-picture-label">
              <span className="lg-pill">
                <span aria-hidden="true" /> LIVE
              </span>{' '}
              {activeChannel.title}
            </span>
            <button
              type="button"
              className="lg-bigplay"
              aria-label={`Watch ${activeItem.name}`}
              onClick={() => onPlayChannel(activeItem)}
            >
              <Play size={28} fill="currentColor" />
            </button>
          </div>

          <div className="lg-info">
            <div className="lg-brand">{activeChannel.title}</div>
            <span className="lg-eyebrow">
              {activeChannel.game && (activeChannel.game.tip !== null || !activeGuide.current)
                ? gameLabel(activeChannel.game, nowMs)
                : activeGuide.current
                  ? `On now · ${formatLocalTime(activeGuide.current.startMs)} – ${formatLocalTime(activeGuide.current.endMs)}`
                  : 'Channel'}
            </span>
            <h2 className="lg-now">{activeGuide.current?.title ?? activeChannel.title}</h2>
            <p className="lg-desc">
              {activeGuide.current?.description ||
                (activeGuide.current
                  ? 'Live broadcast from your provider.'
                  : 'No programme guide information is available for this channel.')}
            </p>
            {activeGuide.current && (
              <>
                <div className="lg-progress" aria-hidden="true">
                  <span style={{ width: `${activeGuide.progressPct}%` }} />
                </div>
                {activeRemainingMin !== null && (
                  <span className="lg-muted">{activeRemainingMin} minutes remaining</span>
                )}
              </>
            )}
            {activeGuide.next && (
              <span className="lg-muted">
                Next · {formatLocalTime(activeGuide.next.startMs)} · {activeGuide.next.title}
              </span>
            )}
            <div className="lg-actions">
              <button type="button" className="lg-primary" onClick={() => onPlayChannel(activeItem)}>
                <Play size={16} fill="currentColor" /> Watch channel
              </button>
              <button
                type="button"
                className="lg-ghost"
                aria-pressed={activeChannel.starred}
                onClick={() => toggleStar(activeChannel)}
              >
                <Star size={15} fill={activeChannel.starred ? 'currentColor' : 'none'} />
                {activeChannel.starred ? 'Remove star' : 'Star channel'}
              </button>
            </div>
          </div>
        </section>
      )}

      <div className="lg-toolbar">
        <label className="lg-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search channels"
            placeholder="Search channels"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
          {query && (
            <button type="button" aria-label="Clear channel search" onClick={() => { setQuery(''); setPage(0); }}>
              <X size={15} />
            </button>
          )}
        </label>
        <button
          type="button"
          className={`lg-toggle${starredOnly ? ' on' : ''}`}
          aria-pressed={starredOnly}
          onClick={() => {
            if (!starredOnly && selectedCategory) selectCategory('');
            setStarredOnly((v) => !v);
            setPage(0);
          }}
        >
          <Star size={14} fill={starredOnly ? 'currentColor' : 'none'} /> Starred
          {hasStars && <small>{starIds.length}</small>}
        </button>
        {nbaCategory && (
          <button
            type="button"
            className={`lg-toggle${activeGamesOnly ? ' on' : ''}`}
            aria-pressed={activeGamesOnly}
            onClick={() => {
              setActiveGamesOnly((v) => !v);
              setPage(0);
            }}
          >
            Live games only
          </button>
        )}
      </div>

      {categories.length > 0 && (
        <CategoryPicker
          key={scope}
          scope={scope}
          categories={categories}
          selected={selectedCategory}
          onSelect={selectCategory}
          live
        />
      )}

      <section className="lg-guide-wrap" aria-busy={loading || loadingMore}>
        {browse.gameFallback && (
          <p className="lg-note" role="status">
            No games are scheduled live right now, so every channel in this category is shown.
          </p>
        )}
        {loading && allItems.length === 0 ? (
          <div className="lg-empty">
            <p role="status">Loading live channels…</p>
          </div>
        ) : matchCount === 0 ? (
          <EmptyState
            title={filtering ? 'No matching channels' : 'No live channels available'}
            description={
              filtering
                ? 'Try a different search or show all channels.'
                : selectedCategory
                  ? 'Try selecting another channel category.'
                  : 'Refresh your library once connected to load live channels.'
            }
            action={filtering ? 'Clear filters' : selectedCategory ? 'Show all channels' : undefined}
            onAction={
              filtering
                ? resetFilters
                : selectedCategory
                  ? () => selectCategory('')
                  : undefined
            }
          />
        ) : (
          <>
            <div className="lg-guide" role="region" aria-label="TV programme guide">
              <div className="lg-guide-head" aria-hidden="true">
                <div className="lg-head-channel">
                  CHANNEL <span>{matchCount.toLocaleString()}</span>
                </div>
                <div>ON NOW</div>
                <div>UP NEXT</div>
              </div>

              {pageChannels.map((channel, index) => {
                const id = channel.item.ref.id;
                const { current, next, progressPct } = selectCurrentAndNextProgram(
                  epgByChannel[id] ?? [],
                  nowMs,
                );
                const isSelected = activeChannel?.item.ref.id === id;
                return (
                  <div className={`lg-row${isSelected ? ' active' : ''}`} key={id}>
                    <div className="lg-channel-cell">
                      <button
                        type="button"
                        className="lg-star"
                        aria-label={`${channel.starred ? 'Unstar' : 'Star'} ${channel.title}`}
                        aria-pressed={channel.starred}
                        onClick={() => toggleStar(channel)}
                      >
                        <Star size={16} fill={channel.starred ? 'currentColor' : 'none'} />
                      </button>
                      <button
                        type="button"
                        className="lg-channel"
                        aria-pressed={isSelected}
                        onClick={() => setSelectedChannelId(id)}
                        onDoubleClick={() => onPlayChannel(channel.item)}
                      >
                        <span className="lg-number">
                          {String(pageStart + index + 1).padStart(2, '0')}
                        </span>
                        {isSafeImageUrl(channel.item.posterUrl) ? (
                          <img
                            className="lg-logo"
                            src={channel.item.posterUrl}
                            alt=""
                            loading="lazy"
                          />
                        ) : (
                          <Radio size={15} aria-hidden="true" />
                        )}
                        <span className="lg-channel-name">{channel.title}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      className="lg-programme lg-on-now"
                      onClick={() => {
                        setSelectedChannelId(id);
                        onPlayChannel(channel.item);
                      }}
                    >
                      <strong>
                        {channel.game ? (current?.title ?? channel.title) : (current?.title ?? 'No guide data available')}
                      </strong>
                      <span>
                        {channel.game && (channel.game.tip !== null || !current)
                          ? gameLabel(channel.game, nowMs)
                          : current
                            ? `${formatLocalTime(current.startMs)} – ${formatLocalTime(current.endMs)}`
                            : 'Click to watch channel'}
                      </span>
                      {current && <i style={{ width: `${progressPct}%` }} />}
                    </button>

                    <button
                      type="button"
                      className="lg-programme lg-upcoming"
                      onClick={() => {
                        setSelectedChannelId(id);
                        onNotify(
                          next
                            ? `${next.title} starts at ${formatLocalTime(next.startMs)}`
                            : 'No upcoming schedule available for this channel.',
                        );
                      }}
                    >
                      <strong>{next?.title ?? 'No upcoming listing'}</strong>
                      <span>
                        {next
                          ? `${formatLocalTime(next.startMs)} – ${formatLocalTime(next.endMs)}`
                          : 'Guide unavailable'}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>

            {loadingMore && (
              <p className="lg-note" role="status">
                Loading more channels… {allItems.length.toLocaleString()} of {total.toLocaleString()}
              </p>
            )}

            {totalPages > 1 && (
              <nav className="lg-pager" aria-label="Channels pagination">
                <button
                  type="button"
                  className="lg-ghost"
                  disabled={safePage === 0}
                  onClick={() => setPage(safePage - 1)}
                >
                  <ChevronLeft size={14} /> Previous
                </button>
                <span className="lg-muted">
                  Page {safePage + 1} of {totalPages}
                </span>
                <button
                  type="button"
                  className="lg-ghost"
                  disabled={safePage + 1 >= totalPages}
                  onClick={() => setPage(safePage + 1)}
                >
                  Next <ChevronRight size={14} />
                </button>
              </nav>
            )}
          </>
        )}
      </section>
    </div>
  );
}

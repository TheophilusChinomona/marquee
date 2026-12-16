import CategoryPicker from '../components/CategoryPicker';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Film,
  Play,
  Plus,
  SlidersHorizontal,
  Tv,
} from 'lucide-react';
import {
  extractAppError,
  type CatalogSort,
  type Category,
  type DesktopApi,
  type MediaDetails,
  type MediaItem,
  type MediaKind,
  type Page,
} from '../api/types';
import { EmptyState, ErrorBanner } from '../components/StatusView';
import { isSafeImageUrl, mediaKey } from '../components/TitleCard';
import { useLatestRequest } from '../hooks/useLatestRequest';
import {
  BROWSE_PAGE_LIMIT as PAGE_LIMIT,
  SORT_OPTIONS,
  formatRuntime,
  isCatalogSort,
  lastPageOffset,
  pageCount,
  pageWindow,
  pickSpotlight,
  readBrowseMemory,
  spotlightArt,
  writeBrowseMemory,
} from './BrowseUtils';
import './Browse.css';

const SPOTLIGHT_INTERVAL_MS = 9000;

interface BrowseProps {
  onPlay?: (item: MediaItem) => void;
  scope?: string;
  api: DesktopApi;
  kind: Extract<MediaKind, 'movie' | 'series'>;
  dense: boolean;
  refreshStamp: number;
  savedKeys: Set<string>;
  onSelect: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

/* ---------------------------------------------------------------- Spotlight */

type Summary = Pick<MediaDetails, 'plot' | 'genre' | 'durationMinutes'>;

interface SpotlightProps {
  onPlay?: (item: MediaItem) => void;
  api: DesktopApi;
  kind: 'movie' | 'series';
  items: MediaItem[];
  savedKeys: Set<string>;
  onSelect: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
}

function BrowseSpotlight({ onPlay, api, kind, items, savedKeys, onSelect, onToggleSave }: SpotlightProps) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [failedArt, setFailedArt] = useState<Set<string>>(() => new Set());
  const [summaries, setSummaries] = useState<Record<string, Summary | null>>({});
  const rootRef = useRef<HTMLElement>(null);
  const count = items.length;
  const current = Math.min(index, count - 1);
  const item = items[current];
  const key = mediaKey(item.ref);
  const detail = summaries[key];

  // Enrich the visible slide once with a synopsis, after navigation settles.
  useEffect(() => {
    if (!api.mediaDetails || detail !== undefined || item.ref.id.startsWith('online:')) return;
    const timer = window.setTimeout(() => {
      api
        .mediaDetails!({ ref: item.ref })
        .then(({ plot, genre, durationMinutes }) =>
          setSummaries((prev) => ({ ...prev, [key]: { plot, genre, durationMinutes } })),
        )
        .catch(() => setSummaries((prev) => ({ ...prev, [key]: null })));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [api, detail, item.ref, key]);

  const go = useCallback((delta: number) => setIndex((current + delta + count) % count), [current, count]);

  useEffect(() => {
    if (count < 2 || paused || prefersReducedMotion()) return;
    const id = window.setInterval(() => {
      const el = rootRef.current;
      // Skip while the tab, or the whole Browse view (title details open), is not on screen.
      if (document.hidden || !el || el.getClientRects().length === 0) return;
      setIndex((current + 1) % count);
    }, SPOTLIGHT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [count, current, paused]);

  const art = spotlightArt(item);
  const artOk = art && !failedArt.has(art.url) ? art : null;
  const saved = savedKeys.has(key);
  const meta: string[] = [];
  if (item.year) meta.push(item.year);
  const genre = detail?.genre || item.categoryName;
  if (genre) meta.push(genre);
  const runtime = formatRuntime(item.durationMs, detail?.durationMinutes);
  if (runtime) meta.push(runtime);
  if (item.rating && item.rating > 0) meta.push(`★ ${item.rating.toFixed(1)}`);
  if (meta.length === 0) meta.push(kind === 'series' ? 'Series' : 'Film');

  return (
    <section
      ref={rootRef}
      className="bw-spotlight"
      aria-roledescription="carousel"
      aria-label={kind === 'series' ? 'Featured series' : 'Featured movies'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
      onKeyDown={(e) => {
        if (count < 2) return;
        if (e.key === 'ArrowLeft') go(-1);
        if (e.key === 'ArrowRight') go(1);
      }}
    >
      <div className={`bw-spotlight-art ${artOk?.kind === 'poster' ? 'is-poster' : ''}`} aria-hidden="true">
        {artOk ? (
          <>
            <img
              key={artOk.url}
              className="bw-spotlight-img"
              src={artOk.url}
              alt=""
              onError={() => setFailedArt((prev) => new Set(prev).add(artOk.url))}
            />
            {artOk.kind === 'poster' && (
              <img key={`${artOk.url}:sharp`} className="bw-spotlight-poster" src={artOk.url} alt="" />
            )}
          </>
        ) : (
          <div key={key} className="bw-spotlight-fallback" />
        )}
      </div>
      <div className="bw-spotlight-shade" aria-hidden="true" />

      <div className="bw-spotlight-copy" key={key} aria-live={paused ? 'polite' : 'off'}>
        <div className="bw-eyebrow">
          <span className="bw-eyebrow-line" aria-hidden="true" />
          {kind === 'series' ? 'Featured series' : 'Featured film'}
        </div>
        <h2 className="bw-spotlight-title" data-compact={item.name.length <= 16}>{item.name}</h2>
        <ul className="bw-spotlight-meta">
          {meta.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
        {detail?.plot && <p className="bw-synopsis">{detail.plot}</p>}
        <div className="bw-spotlight-actions">
          {onPlay && kind === 'movie' && <button type="button" className="bw-btn bw-btn-primary" onClick={() => onPlay(item)}>
            <Play size={18} fill="currentColor" aria-hidden="true" /> Watch now
          </button>}
          <button type="button" className={onPlay && kind === 'movie' ? 'bw-btn bw-secondary' : 'bw-btn bw-btn-primary'} onClick={() => onSelect(item)}>
            View details
          </button>
          <button
            type="button"
            className={`bw-round ${saved ? 'is-saved' : ''}`}
            onClick={() => onToggleSave(item)}
            aria-label={saved ? 'Remove from My List' : 'Add to My List'}
            aria-pressed={saved}
          >
            {saved ? <Check size={20} /> : <Plus size={20} />}
          </button>
        </div>
      </div>

      {count > 1 && (
        <div className="bw-spotlight-pager">
          <span className="bw-spotlight-count" aria-label={`Slide ${current + 1} of ${count}`}>
            {String(current + 1).padStart(2, '0')} / {String(count).padStart(2, '0')}
          </span>
          <button type="button" className="bw-circle" aria-label="Previous featured title" onClick={() => go(-1)}>
            <ChevronLeft size={18} />
          </button>
          <button type="button" className="bw-circle" aria-label="Next featured title" onClick={() => go(1)}>
            <ChevronRight size={18} />
          </button>
        </div>
      )}
    </section>
  );
}

/* --------------------------------------------------------------------- Card */

interface CardProps {
  item: MediaItem;
  saved: boolean;
  onSelect: (item: MediaItem) => void;
  onToggleSave: (item: MediaItem) => void;
}

function BrowseCard({ item, saved, onSelect, onToggleSave }: CardProps) {
  const [failed, setFailed] = useState(false);
  const src = item.posterUrl || item.backdropUrl;
  const showImage = Boolean(src && isSafeImageUrl(src) && !failed);
  const Fallback = item.ref.kind === 'series' ? Tv : Film;
  const sub: string[] = [];
  if (item.year) sub.push(item.year);
  if (item.categoryName) sub.push(item.categoryName);
  if (item.rating && item.rating > 0) sub.push(`★ ${item.rating.toFixed(1)}`);

  return (
    <li className="bw-card">
      <div className="bw-card-art">
        <button
          type="button"
          className="bw-card-hit"
          onClick={() => onSelect(item)}
          aria-label={`View ${item.name}`}
        >
          {showImage ? (
            <img src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
          ) : (
            <span className="bw-card-fallback" aria-hidden="true">
              <Fallback size={26} strokeWidth={1.25} />
              <span>{item.name}</span>
            </span>
          )}
          <span className="bw-card-shade" aria-hidden="true" />
          <span className="bw-card-play" aria-hidden="true">
            <Play size={20} fill="currentColor" />
          </span>
        </button>
        <button
          type="button"
          className={`bw-card-save ${saved ? 'is-saved' : ''}`}
          aria-label={`${saved ? 'Remove' : 'Add'} ${item.name} ${saved ? 'from' : 'to'} My List`}
          aria-pressed={saved}
          onClick={() => onToggleSave(item)}
        >
          {saved ? <Check size={15} /> : <Plus size={15} />}
        </button>
      </div>
      <div className="bw-card-caption">
        <h3 title={item.name}>{item.name}</h3>
        {sub.length > 0 && <p>{sub.join(' · ')}</p>}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------- Browse */

export default function Browse({
  scope = 'default',
  api,
  kind,
  dense,
  onPlay,
  refreshStamp,
  savedKeys,
  onSelect,
  onToggleSave,
}: BrowseProps) {
  const memoryKey = `${scope}|${kind}`;
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>(() => readBrowseMemory(memoryKey).category);
  const [sort, setSort] = useState<CatalogSort>(() => readBrowseMemory(memoryKey).sort);
  const [offset, setOffset] = useState(() => readBrowseMemory(memoryKey).offset);
  const [page, setPage] = useState<Page<MediaItem> | null>(null);
  const [featured, setFeatured] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);

  const catReq = useLatestRequest();
  const listReq = useLatestRequest();
  const rootRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const pagerRef = useRef<HTMLElement>(null);
  const userPagedRef = useRef(false);
  const lastKeyRef = useRef(memoryKey);
  const skipWriteRef = useRef(false);
  const sortId = useId();

  // A different profile, provider or kind has its own remembered position.
  useEffect(() => {
    if (lastKeyRef.current === memoryKey) return;
    lastKeyRef.current = memoryKey;
    const saved = readBrowseMemory(memoryKey);
    setSelectedCategory(saved.category);
    setSort(saved.sort);
    setOffset(saved.offset);
    setPage(null);
    setFeatured([]);
    skipWriteRef.current = true;
  }, [memoryKey]);

  useEffect(() => {
    if (skipWriteRef.current) {
      // This commit still holds the previous key's state; don't overwrite what was just restored.
      skipWriteRef.current = false;
      return;
    }
    writeBrowseMemory(memoryKey, { category: selectedCategory, sort, offset });
  }, [memoryKey, selectedCategory, sort, offset]);

  useEffect(() => {
    if (!api.catalogCategories) return;
    const token = catReq.begin();
    api
      .catalogCategories({ kind })
      .then((cats) => {
        if (catReq.isCurrent(token)) setCategories(cats);
      })
      .catch(() => {
        if (catReq.isCurrent(token)) setCategories([]);
      });
  }, [api, kind, refreshStamp, catReq]);

  useEffect(() => {
    if (!api.catalogQuery) {
      setLoading(false);
      return;
    }
    const token = listReq.begin();
    setLoading(true);
    setError(null);
    api
      .catalogQuery({
        kind,
        categoryId: selectedCategory || undefined,
        offset,
        limit: PAGE_LIMIT,
        sort,
      })
      .then((res) => {
        if (!listReq.isCurrent(token)) return;
        // The catalogue shrank (refresh, category change): land on the last real page.
        if (res.items.length === 0 && res.total > 0 && offset > 0) {
          setOffset(lastPageOffset(res.total));
          return;
        }
        setPage(res);
        setLoading(false);
        setFeatured((prev) => (offset === 0 || prev.length === 0 ? pickSpotlight(res.items) : prev));
      })
      .catch((err) => {
        if (!listReq.isCurrent(token)) return;
        setError(extractAppError(err, 'Unable to load titles.').message);
        setLoading(false);
      });
  }, [api, kind, selectedCategory, offset, sort, refreshStamp, reloadCount, listReq]);

  // Title details hide the whole scroll pane instead of unmounting Browse: put the reader back where they were.
  useEffect(() => {
    const scroller = rootRef.current?.closest<HTMLElement>('.main-scroll');
    if (!scroller) return;
    let saved = scroller.scrollTop;
    const onScroll = () => {
      if (!scroller.hidden) saved = scroller.scrollTop;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const observer =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(() => {
            if (!scroller.hidden && Math.abs(scroller.scrollTop - saved) > 2) scroller.scrollTop = saved;
          });
    observer?.observe(scroller, { attributes: true, attributeFilter: ['hidden'] });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      observer?.disconnect();
    };
  }, []);

  // After a user-initiated page change, bring the grid into view and never strand keyboard focus.
  useEffect(() => {
    if (!userPagedRef.current || loading) return;
    userPagedRef.current = false;
    const head = headRef.current;
    if (head && typeof head.scrollIntoView === 'function') {
      head.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
    const active = document.activeElement;
    if (!active || active === document.body || (active as HTMLButtonElement).disabled) {
      pagerRef.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true });
    }
  }, [loading, page]);

  const goToOffset = (next: number) => {
    userPagedRef.current = true;
    setOffset(Math.max(0, next));
  };

  const heading = kind === 'series' ? 'Series' : 'Movies';
  const activeCatName =
    categories.find((c) => c.id === selectedCategory)?.name ?? `All ${heading.toLowerCase()}`;
  const total = page?.total ?? 0;
  const totalPages = pageCount(total);
  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;
  const showingTo = Math.min(offset + (page?.items.length ?? PAGE_LIMIT), total);

  return (
    <div className="bw browse-page" ref={rootRef}>
      {featured.length > 0 && (
        <BrowseSpotlight
          onPlay={onPlay}
          key={`${memoryKey}:${selectedCategory}:${sort}`}
          api={api}
          kind={kind}
          items={featured}
          savedKeys={savedKeys}
          onSelect={onSelect}
          onToggleSave={onToggleSave}
        />
      )}

      <div className="bw-head" ref={headRef}>
        <div className="bw-head-copy">
          <h1>{heading}</h1>
        </div>
        <div className="bw-sort">
          <SlidersHorizontal size={15} aria-hidden="true" />
          <label htmlFor={sortId}>Sort</label>
          <select
            id={sortId}
            aria-label="Sort titles"
            value={sort}
            onChange={(e) => {
              if (!isCatalogSort(e.target.value)) return;
              setSort(e.target.value);
              setOffset(0);
            }}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {categories.length > 0 && (
        <div className="bw-categories">
          <CategoryPicker
            key={scope}
            scope={scope}
            categories={categories}
            selected={selectedCategory}
            onSelect={(id) => {
              setSelectedCategory(id);
              setOffset(0);
            }}
          />
        </div>
      )}

      <section className="bw-results" aria-labelledby={`${sortId}-results`}>
        {error && (
          <ErrorBanner message={error} retryable onRetry={() => setReloadCount((c) => c + 1)} />
        )}

        <div className="bw-results-head">
          <h2 id={`${sortId}-results`}>
            {activeCatName}
            <span className="bw-count">{total.toLocaleString()}</span>
          </h2>
          {total > PAGE_LIMIT && page && (
            <span className="bw-range">
              Showing {(offset + 1).toLocaleString()}–{showingTo.toLocaleString()} of{' '}
              {total.toLocaleString()}
            </span>
          )}
        </div>

        {loading && !page ? (
          <div className="bw-loading" aria-busy="true">
            <p role="status">Loading {heading.toLowerCase()}…</p>
            <div className="bw-grid" aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <span key={i} className="bw-skeleton" />
              ))}
            </div>
          </div>
        ) : page && page.items.length > 0 ? (
          <>
            <ul className={`bw-grid ${dense ? 'is-dense' : ''}`} aria-busy={loading}>
              {page.items.map((item) => (
                <BrowseCard
                  key={mediaKey(item.ref)}
                  item={item}
                  saved={savedKeys.has(mediaKey(item.ref))}
                  onSelect={onSelect}
                  onToggleSave={onToggleSave}
                />
              ))}
            </ul>
            <div className="bw-sr" aria-live="polite">
              {`Page ${currentPage} of ${totalPages}, ${total.toLocaleString()} titles`}
            </div>

            {totalPages > 1 && (
              <nav className="bw-pager" aria-label="Pagination" ref={pagerRef}>
                <button
                  type="button"
                  className="bw-page-btn bw-page-step"
                  disabled={offset === 0}
                  onClick={() => goToOffset(offset - PAGE_LIMIT)}
                >
                  <ChevronLeft size={15} aria-hidden="true" /> Previous
                </button>
                <ol className="bw-pages">
                  {pageWindow(currentPage, totalPages).map((p, i) =>
                    p === null ? (
                      <li key={`gap-${i}`} className="bw-gap" aria-hidden="true">
                        …
                      </li>
                    ) : (
                      <li key={p}>
                        <button
                          type="button"
                          className={`bw-page-btn bw-page-num ${p === currentPage ? 'is-current' : ''}`}
                          aria-label={`Page ${p}`}
                          aria-current={p === currentPage ? 'page' : undefined}
                          onClick={() => p !== currentPage && goToOffset((p - 1) * PAGE_LIMIT)}
                        >
                          {p}
                        </button>
                      </li>
                    ),
                  )}
                </ol>
                <span className="bw-page-status">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  className="bw-page-btn bw-page-step"
                  disabled={offset + PAGE_LIMIT >= total}
                  onClick={() => goToOffset(offset + PAGE_LIMIT)}
                >
                  Next <ChevronRight size={15} aria-hidden="true" />
                </button>
              </nav>
            )}
          </>
        ) : (
          <EmptyState
            title="A little quiet in this category"
            description={
              selectedCategory
                ? 'Try another category to find something to watch.'
                : 'No titles are available in your library yet.'
            }
            action={selectedCategory ? 'See all titles' : undefined}
            onAction={
              selectedCategory
                ? () => {
                    setSelectedCategory('');
                    setOffset(0);
                  }
                : undefined
            }
          />
        )}
      </section>
    </div>
  );
}

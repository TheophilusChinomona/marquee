import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CatalogQueryArgs, DesktopApi, MediaItem, Page } from '../api/types';
import Browse from './Browse';
import { clearBrowseMemory, pageWindow, pickSpotlight } from './BrowseUtils';

let scopeCount = 0;
let scope = 'scope-0';

beforeEach(() => {
  scope = `scope-${++scopeCount}`;
});

afterEach(() => {
  cleanup();
  clearBrowseMemory();
  vi.restoreAllMocks();
});

const film = (n: number, extra: Partial<MediaItem> = {}): MediaItem => ({
  ref: { kind: 'movie', id: `m${n}` },
  name: `Film ${n}`,
  categoryId: 'c1',
  posterUrl: `https://img.test/poster-${n}.jpg`,
  ...extra,
});

function catalogue(total: number, make: (n: number) => MediaItem = film) {
  return vi.fn(async (args: CatalogQueryArgs): Promise<Page<MediaItem>> => {
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 60;
    const count = Math.max(0, Math.min(limit, total - offset));
    return {
      items: Array.from({ length: count }, (_, i) => make(offset + i + 1)),
      total,
      offset,
      limit,
    };
  });
}

function setup(
  catalogQuery: DesktopApi['catalogQuery'],
  overrides: Partial<Parameters<typeof Browse>[0]> = {},
  extraApi: Partial<DesktopApi> = {},
) {
  const props = {
    scope,
    api: {
      bootstrap: vi.fn(),
      catalogQuery,
      catalogCategories: async () => [
        { id: 'c1', name: 'Action', kind: 'movie' as const, count: 100 },
        { id: 'c2', name: 'Drama', kind: 'movie' as const, count: 50 },
      ],
      ...extraApi,
    } as DesktopApi,
    kind: 'movie' as const,
    dense: false,
    refreshStamp: 0,
    savedKeys: new Set<string>(),
    onSelect: vi.fn(),
    onToggleSave: vi.fn(),
    ...overrides,
  };
  const view = render(<Browse {...props} />);
  return { props, view };
}

describe('spotlight', () => {
  test('features real titles from the catalogue and opens or saves the current one', async () => {
    const query = catalogue(10, (n) =>
      film(n, n === 1 ? { posterUrl: undefined } : { backdropUrl: `https://img.test/back-${n}.jpg`, year: '2025' }),
    );
    const { props } = setup(query);

    // Film 1 has no art, so the first title with a backdrop leads.
    const title = await screen.findByRole('heading', { level: 2, name: 'Film 2' });
    expect(title).toBeTruthy();
    expect(screen.getByText('01 / 05')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(props.onSelect).toHaveBeenCalledWith(expect.objectContaining({ name: 'Film 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to My List' }));
    expect(props.onToggleSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Film 2' }));

    fireEvent.click(screen.getByRole('button', { name: 'Next featured title' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Film 3' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous featured title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous featured title' }));
    expect(screen.getByText('05 / 05')).toBeTruthy();
  });

  test('adds a synopsis from title details and shows saved state', async () => {
    const mediaDetails = vi.fn(async () => ({
      ref: { kind: 'movie' as const, id: 'm1' },
      name: 'Film 1',
      categoryId: 'c1',
      plot: 'A lighthouse keeper hears the sea answer back.',
      genre: 'Thriller',
      related: [],
      inMyList: false,
    }));
    setup(catalogue(3), { savedKeys: new Set(['movie:m1']) }, { mediaDetails });

    expect(await screen.findByText('A lighthouse keeper hears the sea answer back.')).toBeTruthy();
    expect(mediaDetails).toHaveBeenCalledWith({ ref: { kind: 'movie', id: 'm1' } });
    const save = screen.getByRole('button', { name: 'Remove from My List' });
    expect(save.getAttribute('aria-pressed')).toBe('true');
  });

  test('is omitted when no title has usable art', async () => {
    setup(catalogue(3, (n) => film(n, { posterUrl: undefined })));
    expect(await screen.findByRole('heading', { level: 1, name: 'Movies' })).toBeTruthy();
    await screen.findByRole('button', { name: 'View Film 1' });
    expect(screen.queryByRole('heading', { level: 2, name: 'Film 1' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'View details' })).toBeNull();
  });
});

describe('grid', () => {
  test('renders cards that open details and toggle My List', async () => {
    const { props } = setup(catalogue(3), { savedKeys: new Set(['movie:m2']) });
    fireEvent.click(await screen.findByRole('button', { name: 'View Film 3' }));
    expect(props.onSelect).toHaveBeenCalledWith(expect.objectContaining({ name: 'Film 3' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add Film 1 to My List' }));
    expect(props.onToggleSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Film 1' }));
    expect(screen.getByRole('button', { name: 'Remove Film 2 from My List' })).toBeTruthy();
  });

  test('uses the series heading and kind', async () => {
    const query = catalogue(2);
    setup(query, { kind: 'series' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Series' })).toBeTruthy();
    await waitFor(() => expect(query).toHaveBeenCalledWith(expect.objectContaining({ kind: 'series' })));
  });

  test('shows a friendly empty state', async () => {
    setup(catalogue(0));
    expect(await screen.findByText('A little quiet in this category')).toBeTruthy();
    expect(screen.getByText('No titles are available in your library yet.')).toBeTruthy();
  });

  test('reports an error and retries', async () => {
    const query = vi
      .fn<NonNullable<DesktopApi['catalogQuery']>>()
      .mockRejectedValueOnce({ code: 'x', message: 'Provider unreachable', retryable: true })
      .mockImplementation(catalogue(2));
    setup(query);

    expect(await screen.findByText('Provider unreachable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByRole('button', { name: 'View Film 1' })).toBeTruthy();
    expect(screen.queryByText('Provider unreachable')).toBeNull();
  });
});

describe('sorting and categories', () => {
  test('sort resets to the first page and is sent to the catalogue', async () => {
    const query = catalogue(150);
    setup(query);
    await screen.findByRole('button', { name: 'View Film 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('button', { name: 'View Film 61' });

    fireEvent.change(screen.getByLabelText('Sort titles'), { target: { value: 'title' } });
    await waitFor(() =>
      expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'title', offset: 0 })),
    );
    expect(await screen.findByRole('button', { name: 'View Film 1' })).toBeTruthy();
  });

  test('choosing a category filters, resets the offset and can be cleared', async () => {
    const query = catalogue(150);
    setup(query);
    await screen.findByRole('button', { name: 'View Film 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('button', { name: 'View Film 61' });

    const group = await screen.findByRole('group', { name: 'Categories' });
    // The quick chip precedes the same category inside the (closed) picker dialog.
    fireEvent.click(within(group).getAllByRole('button', { name: 'Drama' })[0]);
    await waitFor(() =>
      expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: 'c2', offset: 0 })),
    );
    expect(await screen.findByRole('heading', { level: 2, name: /Drama/ })).toBeTruthy();

    fireEvent.click(within(group).getByRole('button', { name: 'All categories' }));
    await waitFor(() =>
      expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: undefined, offset: 0 })),
    );
  });
});

describe('pagination', () => {
  test('walks pages, labels the current one and keeps focus on the control used', async () => {
    const query = catalogue(150);
    setup(query);
    await screen.findByRole('button', { name: 'View Film 1' });

    expect(screen.getByText('Page 1 of 3')).toBeTruthy();
    expect(screen.getByText('Showing 1–60 of 150')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Pagination' });
    expect((within(nav).getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true);

    const next = within(nav).getByRole('button', { name: 'Next' });
    next.focus();
    fireEvent.click(next);
    expect(await screen.findByRole('button', { name: 'View Film 61' })).toBeTruthy();
    expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 60, limit: 60 }));
    expect(screen.getByText('Page 2 of 3')).toBeTruthy();
    expect(document.activeElement).toBe(next);

    fireEvent.click(within(nav).getByRole('button', { name: 'Page 3' }));
    expect(await screen.findByRole('button', { name: 'View Film 121' })).toBeTruthy();
    expect(screen.getByText('Showing 121–150 of 150')).toBeTruthy();
    expect(within(nav).getByRole('button', { name: 'Page 3' }).getAttribute('aria-current')).toBe('page');
  });

  test('does not strand focus when the focused button becomes disabled', async () => {
    setup(catalogue(100));
    await screen.findByRole('button', { name: 'View Film 1' });
    const next = screen.getByRole('button', { name: 'Next' });
    next.focus();
    fireEvent.click(next);
    await screen.findByRole('button', { name: 'View Film 61' });

    expect((next as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => {
      const active = document.activeElement as HTMLElement;
      expect(active.getAttribute('aria-current')).toBe('page');
    });
  });

  test('keeps the current titles on screen while the next page loads', async () => {
    let release: (page: Page<MediaItem>) => void = () => {};
    const first = catalogue(150);
    const query = vi
      .fn<NonNullable<DesktopApi['catalogQuery']>>()
      .mockImplementationOnce(first)
      .mockImplementationOnce(() => new Promise<Page<MediaItem>>((resolve) => (release = resolve)));
    setup(query);
    await screen.findByRole('button', { name: 'View Film 1' });

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('button', { name: 'View Film 1' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeTruthy();

    await act(async () => {
      release(await first({ offset: 60, limit: 60 }));
    });
    expect(await screen.findByRole('button', { name: 'View Film 61' })).toBeTruthy();
  });

  test('moves to the last real page when the catalogue shrinks under the saved offset', async () => {
    const query = vi
      .fn<NonNullable<DesktopApi['catalogQuery']>>()
      .mockImplementation(async (args) =>
        (args.offset ?? 0) >= 120
          ? { items: [], total: 70, offset: args.offset ?? 0, limit: 60 }
          : catalogue(70)(args),
      );
    const { props, view } = setup(query);
    await screen.findByRole('button', { name: 'View Film 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('button', { name: 'View Film 61' });
    view.unmount();

    // Simulate a refreshed (smaller) library with a remembered offset beyond the end.
    const { writeBrowseMemory } = await import('./BrowseUtils');
    writeBrowseMemory(`${props.scope}|movie`, { category: '', sort: 'recommended', offset: 120 });
    render(<Browse {...props} />);
    expect(await screen.findByRole('button', { name: 'View Film 61' })).toBeTruthy();
    expect(screen.getByText('Page 2 of 2')).toBeTruthy();
  });

  test('refetches in place without remounting cards when the library refreshes', async () => {
    const query = catalogue(150);
    const { props, view } = setup(query);
    const card = await screen.findByRole('button', { name: 'View Film 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('button', { name: 'View Film 61' });
    const nextCard = screen.getByRole('button', { name: 'View Film 61' });
    nextCard.focus();

    view.rerender(<Browse {...props} refreshStamp={1} />);
    await waitFor(() => expect(query.mock.calls.length).toBeGreaterThan(2));
    expect(screen.getByRole('button', { name: 'View Film 61' })).toBe(nextCard);
    expect(document.activeElement).toBe(nextCard);
    expect(card.isConnected).toBe(false);
  });

  test('remembers page, sort and category when returning to Browse', async () => {
    const query = catalogue(150);
    const { props, view } = setup(query);
    await screen.findByRole('button', { name: 'View Film 1' });
    fireEvent.change(screen.getByLabelText('Sort titles'), { target: { value: 'year' } });
    await waitFor(() => expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'year' })));
    fireEvent.click(await screen.findByRole('button', { name: 'Page 2' }));
    await screen.findByRole('button', { name: 'View Film 61' });
    view.unmount();

    query.mockClear();
    render(<Browse {...props} />);
    await screen.findByRole('button', { name: 'View Film 61' });
    expect(query.mock.calls[0][0]).toEqual(expect.objectContaining({ offset: 60, sort: 'year' }));
    expect((screen.getByLabelText('Sort titles') as HTMLSelectElement).value).toBe('year');
    expect(screen.getByText('Page 2 of 3')).toBeTruthy();
  });

  test('restores the scroll position when the hidden pane is shown again', async () => {
    const pane = document.createElement('main');
    pane.className = 'main-scroll';
    // jsdom does not implement scrolling; give the pane a writable scrollTop.
    Object.defineProperty(pane, 'scrollTop', { value: 0, writable: true, configurable: true });
    document.body.appendChild(pane);
    const query = catalogue(10);
    const props = {
      scope,
      api: { bootstrap: vi.fn(), catalogQuery: query } as DesktopApi,
      kind: 'movie' as const,
      dense: false,
      refreshStamp: 0,
      savedKeys: new Set<string>(),
      onSelect: vi.fn(),
      onToggleSave: vi.fn(),
    };
    render(<Browse {...props} />, { container: pane.appendChild(document.createElement('div')) });
    await screen.findByRole('button', { name: 'View Film 1' });

    pane.scrollTop = 640;
    fireEvent.scroll(pane);
    pane.hidden = true;
    pane.scrollTop = 0; // what a display:none round-trip may do
    fireEvent.scroll(pane);
    pane.hidden = false;
    await waitFor(() => expect(pane.scrollTop).toBe(640));
    pane.remove();
  });
});

describe('helpers', () => {
  test('pageWindow collapses long runs and keeps the ends and neighbours', () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(2, 4)).toEqual([1, 2, 3, 4]);
    expect(pageWindow(1, 10)).toEqual([1, 2, null, 10]);
    expect(pageWindow(5, 10)).toEqual([1, null, 4, 5, 6, null, 10]);
    expect(pageWindow(10, 10)).toEqual([1, null, 9, 10]);
    expect(pageWindow(4, 10)).toEqual([1, 2, 3, 4, 5, null, 10]);
  });

  test('pickSpotlight prefers backdrops, skips unsafe or missing art and caps the count', () => {
    const items = [
      film(1, { posterUrl: undefined }),
      film(2, { posterUrl: 'javascript:alert(1)' }),
      film(3),
      film(4, { backdropUrl: 'https://img.test/b4.jpg' }),
      film(5, { backdropUrl: 'https://img.test/b5.jpg' }),
    ];
    expect(pickSpotlight(items).map((i) => i.name)).toEqual(['Film 4', 'Film 5', 'Film 3']);
    expect(pickSpotlight(items, 2).map((i) => i.name)).toEqual(['Film 4', 'Film 5']);
  });
});

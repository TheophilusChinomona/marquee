import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, RefreshCw } from 'lucide-react';
import { isNative, nativeApi } from './api/client';
import {
  extractAppError,
  type AppSettings,
  type Bootstrap,
  type CatalogProgressEvent,
  type DesktopApi,
  type MediaItem,
  type MediaRef,
  type PlayerSnapshot,
  type Profile,
} from './api/types';
import Header, { type NavPage } from './components/Header';
import { EmptyState } from './components/StatusView';
import { mediaKey } from './components/TitleCard';
import Replays from './features/Replays';
import Browse from './features/Browse';
import Connect from './features/Connect';
import Details from './features/Details';
import Home from './features/Home';
import LiveGuide from './features/LiveGuide';
import MyList from './features/MyList';
import NativePlayer from './features/NativePlayer';
import Player from './features/Player';
import Profiles from './features/Profiles';
import Search from './features/Search';
import Settings from './features/Settings';
import { UpdatesProvider, UpdateNotice } from './features/DesktopUpdates';
import { useLatestRequest } from './hooks/useLatestRequest';
import './App.css';
import './shell.css';

const PreviewApp = lazy(() => import('./PreviewApp'));

export function NativeApp({ api = nativeApi }: { api?: DesktopApi }) {
  const [state, setState] = useState<Bootstrap | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [searchSeed, setSearchSeed] = useState('');
  const [page, setPage] = useState<NavPage>('Home');
  const [connectMode, setConnectMode] = useState<'iptv' | 'online'>();
  const [resolving, setResolving] = useState(false);
  const [selectedRef, setSelectedRef] = useState<MediaRef | null>(null);
  const [settingsTab, setSettingsTab] = useState('General');
  const [profileMenu, setProfileMenu] = useState(false);
  const [toast, setToast] = useState('');
  const [savedKeys, setSavedKeys] = useState<Set<string>>(() => new Set());
  const [listVersion, setListVersion] = useState(0);
  const [refreshStamp, setRefreshStamp] = useState(0);
  const [refreshProgress, setRefreshProgress] = useState<CatalogProgressEvent | null>(null);
  const [activePlayer, setActivePlayer] = useState<PlayerSnapshot | null>(null);
  const [lastPlayArgs, setLastPlayArgs] = useState<{
    ref: MediaRef;
    episodeId?: string;
    resume: boolean;
  } | null>(null);
  const activeRefreshIdRef = useRef<string | null>(null);
  const favReq = useLatestRequest();
  const origin = useRef<HTMLElement | null>(null);
  const detailPane = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLElement>(null);

  useEffect(() => {
    if (selectedRef) {
      detailPane.current?.focus({ preventScroll: true });
    } else if (origin.current) {
      origin.current.focus({ preventScroll: true });
      origin.current = null;
    }
  }, [selectedRef]);

  const notify = useCallback((message: string) => setToast(message), []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const loadFavoritesSnapshot = useCallback(async () => {
    const token = favReq.begin();
    setSavedKeys(new Set());
    if (!api.favoritesList) return;
    try {
      const res = await api.favoritesList({ offset: 0, limit: 200 });
      if (favReq.isCurrent(token)) {
        setSavedKeys(new Set(res.items.map((item) => mediaKey(item.ref))));
      }
    } catch {
      if (favReq.isCurrent(token)) {
        setSavedKeys(new Set());
      }
    }
  }, [api, favReq]);

  const loadBootstrap = useCallback(async () => {
    setFailed(false);
    try {
      const value = await api.bootstrap();
      setState(value);
      if (!value.connected && !value.cacheStatus?.hasCatalogue && !value.online?.baseUrl) {
        setPage('Connect');
      }
      if ((value.activeProviderId || value.online?.baseUrl) && value.activeProfileId) {
        await loadFavoritesSnapshot();
      } else {
        favReq.invalidate();
        setSavedKeys(new Set());
      }
    } catch {
      setFailed(true);
    }
  }, [api, favReq, loadFavoritesSnapshot]);

  useEffect(() => {
    let active = true;
    setFailed(false);
    api
      .bootstrap()
      .then((value) => {
        if (!active) return;
        setState(value);
        if (!value.connected && !value.cacheStatus?.hasCatalogue && !value.online?.baseUrl) {
          setPage('Connect');
        }
        if ((value.activeProviderId || value.online?.baseUrl) && value.activeProfileId) {
          void loadFavoritesSnapshot();
        }
        if (api.playerSnapshot) {
          void api
            .playerSnapshot()
            .then((snap) => {
              if (active && snap.media && snap.status !== 'stopped') {
                setActivePlayer(snap);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [api, attempt, loadFavoritesSnapshot]);

  // Subscribe to catalog-progress events before triggering refreshes, unlisten on teardown.
  useEffect(() => {
    if (!api.onCatalogProgress) return;
    let disposed = false;
    let unlistenFn: (() => void) | null = null;
    api
      .onCatalogProgress((ev) => {
        if (disposed) return;
        if (!activeRefreshIdRef.current && ev.refreshId) {
          activeRefreshIdRef.current = ev.refreshId;
        }
        if (activeRefreshIdRef.current && ev.refreshId !== activeRefreshIdRef.current) {
          return;
        }
        setRefreshProgress(ev);
        if (ev.status === 'completed') {
          activeRefreshIdRef.current = null;
          setRefreshStamp((s) => s + 1);
          void loadBootstrap();
          notify('Library updated.');
        } else if (ev.status === 'failed' || ev.status === 'cancelled') {
          activeRefreshIdRef.current = null;
          if (ev.status === 'failed') {
            notify(ev.error?.message ?? 'Library refresh failed. Keeping previous catalogue.');
          }
          void loadBootstrap();
        }
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, [api, loadBootstrap, notify]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (activePlayer) return;
      if (event.key === 'Escape') {
        setSelectedRef(null);
        setProfileMenu(false);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        go('Search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activePlayer]);

  const triggerRefresh = useCallback(async () => {
    if (!api.catalogRefresh) {
      notify('Library refresh is unavailable.');
      return;
    }
    activeRefreshIdRef.current = null;
    setState((prev) =>
      prev ? { ...prev, cacheStatus: { ...prev.cacheStatus, refreshing: true } } : prev,
    );
    try {
      const refreshId = await api.catalogRefresh();
      activeRefreshIdRef.current = refreshId;
      setRefreshStamp((s) => s + 1);
      await loadBootstrap();
    } catch (err) {
      activeRefreshIdRef.current = null;
      notify(extractAppError(err, 'Unable to refresh library.').message);
      await loadBootstrap();
    }
  }, [api, loadBootstrap, notify]);

  const handleToggleSave = useCallback(
    async (item: MediaItem) => {
      if (!api.favoriteSet) return;
      const key = mediaKey(item.ref);
      const currentlySaved = savedKeys.has(key);
      const nextSaved = !currentlySaved;
      setSavedKeys((prev) => {
        const next = new Set(prev);
        if (nextSaved) next.add(key);
        else next.delete(key);
        return next;
      });
      try {
        await api.favoriteSet({ ref: item.ref, saved: nextSaved });
        setListVersion((v) => v + 1);
        setRefreshStamp((s) => s + 1);
        notify(nextSaved ? 'Added to My List' : 'Removed from My List');
      } catch (err) {
        // Revert optimistic update on error
        setSavedKeys((prev) => {
          const next = new Set(prev);
          if (currentlySaved) next.add(key);
          else next.delete(key);
          return next;
        });
        notify(extractAppError(err, 'Unable to update My List.').message);
      }
    },
    [api, savedKeys, notify],
  );

  if (state?.developmentPlayer) return <NativePlayer />;

  if (failed) {
    return (
      <main className="native-start">
        <div className="native-brand">
          MARQUEE<span>DESKTOP</span>
        </div>
        <h1>Unable to open your library</h1>
        <p>Marquee could not load local state. Please try again.</p>
        <button type="button" className="button primary" onClick={() => setAttempt((v) => v + 1)}>
          Retry
        </button>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="native-start">
        <div className="native-brand">
          MARQUEE<span>DESKTOP</span>
        </div>
        <p role="status">Opening your library…</p>
      </main>
    );
  }

  const hasAccountOrCache = state.connected || state.cacheStatus?.hasCatalogue || Boolean(state.online?.baseUrl);
  const activeProfile =
    state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0];

  function go(next: NavPage) {
    origin.current = null;
    if (next === 'Search') {
      requestAnimationFrame(() => scroller.current?.querySelector<HTMLInputElement>('input')?.focus());
    }
    if (next !== 'Search') setSearchSeed('');
    setPage(next);
    setSelectedRef(null);
    setProfileMenu(false);
    scroller.current?.scrollTo({ top: 0 });
  }

  function handleConnected(next: Bootstrap) {
    setState(next);
    setSelectedRef(null);
    setPage('Home');
    setRefreshStamp((stamp) => stamp + 1);
    setActivePlayer(null);
    void loadFavoritesSnapshot();
    if (next.credentialWarning) {
      notify(next.credentialWarning);
    } else {
      notify(next.online?.warning ?? (next.connected ? 'Connected to provider.' : 'Connected to online library.'));
    }
    if (next.connected && (!next.cacheStatus.hasCatalogue || next.cacheStatus.stale)) {
      void triggerRefresh();
    }
  }

  function handleProfilesChanged(
    profiles: Profile[],
    activeProfileId: string | null,
    activated?: boolean,
  ) {
    setState((prev) => (prev ? { ...prev, profiles, activeProfileId } : prev));
    setSelectedRef(null);
    setListVersion((v) => v + 1);
    setRefreshStamp((s) => s + 1);
    void loadFavoritesSnapshot();
    if (activated) go('Home');
  }

  function handleSettingsChanged(settings: AppSettings) {
    setState((prev) => (prev ? { ...prev, settings } : prev));
  }

  function handleSelectItem(item: MediaItem) {
    if (item.ref.id.startsWith('discover:')) {
      setSearchSeed(item.name);
      go('Search');
      return;
    }
    if (!selectedRef && document.activeElement instanceof HTMLElement) {
      origin.current = document.activeElement;
    }
    setSelectedRef(item.ref);
  }

  function handleStartPlayback(ref: MediaRef, episodeId?: string, resume = true) {
    if (ref.id.startsWith('online:') ? !state?.online?.connected : !state?.connected) {
      notify(ref.id.startsWith('online:') ? 'Reconnect your online library to start playback.' : 'Reconnect your provider to start playback.');
      return;
    }
    if (!api.playerStart) {
      notify('Playback is unavailable in this mode.');
      return;
    }
    if (resolving) return;
    setResolving(true);
    setLastPlayArgs({ ref, episodeId, resume });
    void api
      .playerStart({ ref, episodeId, resume })
      .then((snap) => {
        setActivePlayer(snap);
      })
      .catch((err) => notify(extractAppError(err, 'Unable to start playback.').message))
      .finally(() => setResolving(false));
  }

  if (!hasAccountOrCache && page === 'Connect') {
    return (
      <div className="desktop-app">
        <main className="main-scroll">
          <Connect
            api={api}
            initialUrl={state.providerUrl}
            onlineUrl={state.online?.baseUrl}
            developmentImport={state.online?.developmentImport}
            initialMode={connectMode ?? (state.online?.baseUrl && !state.connected ? 'online' : 'iptv')}
            canGoBack={false}
            onConnected={handleConnected}
          />
        </main>
        {toast && (
          <div className="toast" role="status">
            <Check size={17} />
            {toast}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="desktop-app">
      <Header
        onlineAvailable={state.online?.connected}
        iptvAvailable={Boolean(state.connected || state.cacheStatus.hasCatalogue)}
        page={page}
        activeProfile={activeProfile}
        profileMenuOpen={profileMenu}
        onToggleProfileMenu={() => setProfileMenu((v) => !v)}
        onNavigate={go}
      />

      {!state.connected && state.cacheStatus?.hasCatalogue && (
        <div className="offline-banner" role="status">
          <span>
            Disconnected · Browsing cached library offline. Reconnect to refresh or start playback.
          </span>
          <button type="button" className="button secondary compact" onClick={() => go('Connect')}>
            Reconnect <ArrowRight size={13} />
          </button>
        </div>
      )}

      {state.credentialWarning && state.connected && (
        <div className="offline-banner" role="status">
          <span>{state.credentialWarning}</span>
        </div>
      )}

      {refreshProgress && refreshProgress.status === 'running' && (
        <div className="refresh-banner" role="status">
          <RefreshCw size={14} />
          <span>
            Synchronizing {refreshProgress.stage}
            {refreshProgress.totalCategories > 0
              ? ` (${refreshProgress.completedCategories}/${refreshProgress.totalCategories})`
              : '…'}
          </span>
        </div>
      )}

      {selectedRef && (
        <main key={mediaKey(selectedRef)} ref={detailPane} tabIndex={-1} className="main-scroll detail-pane">
          <Details
            api={api}
            itemRef={selectedRef}
            backLabel={page}
            savedKeys={savedKeys}
            onBack={() => setSelectedRef(null)}
            onSelect={handleSelectItem}
            onPlay={handleStartPlayback}
            onToggleSave={(item) => void handleToggleSave(item)}
          />
        </main>
      )}
      <main ref={scroller} className="main-scroll" hidden={!!selectedRef}>
        {page === 'Home' ? (
          <Home
            providerId={state.activeProviderId ?? null}
            visible={!selectedRef && !activePlayer}
            api={api}
            profileId={state.activeProfileId}
            refreshStamp={refreshStamp}
            online={state.online}
            connected={state.connected}
            savedKeys={savedKeys}
            onSelect={handleSelectItem}
            onPlay={(item, resume) => handleStartPlayback(item.ref, item.episodeId, resume)}
            onToggleSave={(item) => void handleToggleSave(item)}
            onNavigate={go}
            onRefreshLibrary={() => void triggerRefresh()}
          />
        ) : (page === 'Movies' || page === 'Series') && !(state.connected || state.cacheStatus.hasCatalogue) ? (
          <section className="section-pad"><EmptyState title="Search the online library" description="Find movies and series by title." action="Search online library" onAction={() => go('Search')} /></section>
        ) : page === 'Movies' || page === 'Series' ? (
          <Browse
            onPlay={(item) => handleStartPlayback(item.ref, undefined, true)}
            scope={JSON.stringify([state.activeProfileId, state.activeProviderId, page])}
            key={page}
            api={api}
            kind={page === 'Series' ? 'series' : 'movie'}
            dense={state.settings.compactLibrary}
            refreshStamp={refreshStamp}
            savedKeys={savedKeys}
            onSelect={handleSelectItem}
            onToggleSave={(item) => void handleToggleSave(item)}
          />
        ) : page === 'Search' ? (
          <Search
            initialQuery={searchSeed}
            key={`${state.online?.baseUrl}:${state.online?.connected}`}
            onlineEnabled={Boolean(state.online?.connected)}
            localEnabled={Boolean(state.activeProviderId)}
            api={api}
            dense={state.settings.compactLibrary}
            savedKeys={savedKeys}
            onSelect={handleSelectItem}
            onPlayMovie={(item) => handleStartPlayback(item.ref, undefined, true)}
            onPlayLive={(item) => handleStartPlayback(item.ref, undefined, false)}
            onToggleSave={(item) => void handleToggleSave(item)}
          />
        ) : page === 'My List' ? (
          <MyList
            api={api}
            profileId={state.activeProfileId}
            listVersion={listVersion}
            dense={state.settings.compactLibrary}
            savedKeys={savedKeys}
            onSelect={handleSelectItem}
            onToggleSave={(item) => void handleToggleSave(item)}
            onExploreMovies={() => go(state.connected || state.cacheStatus.hasCatalogue ? 'Movies' : 'Search')}
          />
        ) : page === 'Connect' ? (
          <Connect
            api={api}
            initialUrl={state.providerUrl}
            onlineUrl={state.online?.baseUrl}
            developmentImport={state.online?.developmentImport}
            initialMode={connectMode ?? (state.online?.baseUrl && !state.connected ? 'online' : 'iptv')}
            canGoBack={hasAccountOrCache}
            onBack={() => go('Settings')}
            onConnected={handleConnected}
          />
        ) : page === 'Profiles' ? (
          <Profiles
            api={api}
            profiles={state.profiles}
            activeProfileId={state.activeProfileId}
            onChanged={handleProfilesChanged}
            onNotify={notify}
          />
        ) : page === 'Settings' ? (
          <Settings
            api={api}
            bootstrap={state}
            initialTab={settingsTab}
            refreshProgress={refreshProgress}
            onGoProfiles={() => go('Profiles')}
            onGoOnline={() => { setConnectMode('online'); go('Connect'); }}
            onGoConnect={() => { setConnectMode('iptv'); go('Connect'); }}
            onRefreshLibrary={() => void triggerRefresh()}
            onDisconnected={() => void loadBootstrap()}
            onSettingsChanged={handleSettingsChanged}
            onNotify={notify}
          />
        ) : page === 'Replays' ? (
          <Replays refreshStamp={refreshStamp} api={api} profile={state.activeProfileId || ''} onPlay={(item, resume) => handleStartPlayback(item.ref, undefined, resume)} />
        ) : page === 'Live TV' ? (
          <LiveGuide
            scope={JSON.stringify([state.activeProfileId, state.activeProviderId, page])}
            onReplays={state.online?.connected ? () => go('Replays') : undefined}
            api={api}
            refreshStamp={refreshStamp}
            onPlayChannel={(channel) => handleStartPlayback(channel.ref, undefined, false)}
            onNotify={notify}
          />
        ) : (
          <section className="section-pad">
            <EmptyState
              title="Ready to watch"
              description="Choose a section above to browse your library."
              action="Go to Home"
              onAction={() => go('Home')}
            />
          </section>
        )}

        <footer className="app-footer">
          <span className="footer-brand">MARQUEE</span>
          <span>Your seat. Your stories.</span>
          <div>
            <span className="footer-dot" />{' '}
            {state.online?.connected ? 'Online library connected' : state.connected ? 'Provider connected' : 'Offline cache'}
            <span className="footer-separator">/</span>
            <button
              type="button"
              onClick={() => {
                setSettingsTab('About Marquee');
                go('Settings');
              }}
            >
              About <ArrowRight size={12} />
            </button>
          </div>
        </footer>
      </main>

      {toast && (
        <div className="toast" role="status">
          <Check size={17} />
          {toast}
        </div>
      )}

      {resolving && <div className="resolving-overlay" role="status"><div className="playback-start"><span aria-hidden="true" />{lastPlayArgs?.ref.id.includes(':/replay') ? 'Preparing game replay...' : lastPlayArgs?.ref.id.startsWith('online:') ? 'Finding a stream...' : 'Starting playback...'}</div></div>}

      {activePlayer && (
        <Player
          api={api}
          initialSnapshot={activePlayer}
          onClose={() => {
            setActivePlayer(null);
            setRefreshStamp((s) => s + 1);
          }}
          onRetry={(snapshot) => {
            if (snapshot.media) {
              handleStartPlayback(snapshot.media.ref, snapshot.episodeId, true);
            } else if (lastPlayArgs) {
              handleStartPlayback(lastPlayArgs.ref, lastPlayArgs.episodeId, true);
            }
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  return isNative() ? (
    <UpdatesProvider><NativeApp /><UpdateNotice /></UpdatesProvider>
  ) : (
    <Suspense fallback={<p>Opening preview…</p>}>
      <PreviewApp />
    </Suspense>
  );
}

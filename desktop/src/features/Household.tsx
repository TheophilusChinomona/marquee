import { useEffect, useState } from 'react';
import type { DesktopApi, HouseholdPage, HouseholdProfile } from '../api/types';

type Scope = { baseUrl: string; localId: string; providerId: string | null };
type Choice = { remoteId: string; sync: boolean };
const off = { remoteId: '', sync: false };

function key(scope: Scope) {
  return 'marquee.picks.' + JSON.stringify([scope.baseUrl, scope.localId, scope.providerId]);
}

function read(scope: Scope): Choice {
  try {
    const value = JSON.parse(localStorage.getItem(key(scope)) || 'null');
    if (typeof value?.remoteId === 'string') return { remoteId: value.remoteId, sync: value.sync === true };
  } catch { /* No sharing when preference storage is unavailable. */ }
  return off;
}

export function HouseholdSettings({ api, scope, name }: { api: DesktopApi; scope: Scope; name: string }) {
  const [profiles, setProfiles] = useState<HouseholdProfile[]>([]);
  const [choice, setChoice] = useState(() => read(scope));
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    api.householdProfiles?.().then(rows => {
      if (active) setProfiles(rows);
    }).catch(() => {
      if (active) setStatus('Could not load household profiles. Check your resolver connection.');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api]);

  function save() {
    try {
      localStorage.setItem(key(scope), JSON.stringify(choice));
      setStatus(choice.remoteId ? 'Saved. Open Home to load your picks.' : 'Household recommendations are off.');
    } catch { setStatus('Unable to save the recommendation preference.'); }
  }
  return <section className="household-settings">
    <h3>Household recommendations for {name}</h3>
    <p>Choose a profile from this resolver to see its picks on Home. Local recommendations stay available.</p>
    <select aria-label="Household profile" value={choice.remoteId} onChange={e => {
      setChoice({ remoteId: e.target.value, sync: false });
      setStatus('');
    }}>
      <option value="">Off</option>
      {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name} · {profile.id.slice(-6)}</option>)}
      {choice.remoteId && choice.remoteId !== 'new' && !profiles.some(p => p.id === choice.remoteId) &&
        <option value={choice.remoteId}>{loading ? 'Loading profile…' : 'Unavailable profile'}</option>}
      <option value="new">Create a separate desktop profile</option>
    </select>
    {choice.remoteId && <label>
      <input type="checkbox" checked={choice.sync} onChange={e => {
        setChoice({ ...choice, sync: e.target.checked });
        setStatus('');
      }}/>
      Share recent movie and series titles, years and viewing progress from {name} with this resolver.
      {choice.remoteId === 'new' && ' Creating a profile also shares its name and requires history sharing.'}
    </label>}
    <button type="button" className="button secondary compact" disabled={choice.remoteId === 'new' && !choice.sync} onClick={save}>Save preferences</button>
    {status && <p role="status">{status}</p>}
  </section>;
}

export function useHousehold(api: DesktopApi, scope: Scope, refresh: number, visible: boolean) {
  const [page, setPage] = useState<{ key: string; data: HouseholdPage }>();
  const { baseUrl, localId, providerId } = scope;
  const id = key(scope);
  useEffect(() => {
    const choice = read({ baseUrl, localId, providerId });
    const fetchPicks = api.householdPicks;
    if (!visible || !baseUrl || !localId || !choice.remoteId || !fetchPicks) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load(retries: number) {
      try {
        const data = await fetchPicks!({ baseUrl, localId, providerId, ...choice });
        if (cancelled) return;
        setPage({ key: id, data });
        if (retries && ['pending', 'refreshing'].includes(data.state)) {
          timer = setTimeout(() => void load(retries - 1), Math.max(15, data.retryAfterS) * 1000);
        }
      } catch {
        if (!cancelled) setPage({ key: id, data: { state: 'error', items: [], retryAfterS: 60 } });
      }
    }
    timer = setTimeout(() => void load(2), 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [api, baseUrl, localId, providerId, id, refresh, visible]);
  return page?.key === id ? page.data : undefined;
}

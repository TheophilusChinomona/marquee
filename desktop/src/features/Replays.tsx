import { useEffect, useState } from 'react';
import { ArrowRight, Play, RefreshCw, Star } from 'lucide-react';
import type { DesktopApi, MediaItem, Replay } from '../api/types';
import './replays.css';

interface Props {
  api: DesktopApi;
  refreshStamp?: number;
  profile: string;
  onPlay: (item: MediaItem, resume: boolean) => void;
  onExpand?: () => void;
}

const teams = (game: Replay) => game.media.name.split(/\s+vs\.?\s+/i);
const format = new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
function dateLabel(date: string) {
  const when = new Date(date);
  return Number.isFinite(when.getTime()) ? format.format(when) : date;
}

export default function Replays(props: Props) {
  return <ReplayList key={props.profile} {...props} />;
}

function ReplayList({api, profile, onPlay, onExpand, refreshStamp}: Props) {
  const key = 'marquee.teams.' + profile;
  const [saved, setSaved] = useState<string[]>(() => {
    try {
      const names: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(names) ? names.filter(n => typeof n === 'string') : [];
    } catch { return []; }
  });
  const [filter, setFilter] = useState('All games');
  const [games, setGames] = useState<Replay[]>([]);
  const [reload, setReload] = useState(0);
  const [status, setStatus] = useState<'loading'|'ready'|'error'>('loading');
  const [storageError, setStorageError] = useState(false);
  useEffect(() => {
    let alive = true;
    setStatus('loading');
    if (!api.basketballReplays) { setStatus('error'); return; }
    api.basketballReplays().then(rows => {
      if (alive) { setGames(rows); setStatus('ready'); }
    }, () => { if (alive) setStatus('error'); });
    return () => { alive = false; };
  }, [api, reload, refreshStamp]);

  function follow(team: string) {
    const next = saved.includes(team) ? saved.filter(t => t !== team) : [...saved, team];
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify(next)); setStorageError(false); }
    catch { setStorageError(true); }
  }

  const followed = (g: Replay) => teams(g).some(t => saved.includes(t));
  const options = ['All games', 'Following', ...new Set(games.map(g => g.league))];
  const selected = options.includes(filter) ? filter : 'All games';
  const visible = games.filter(g => selected === 'All games' || (selected === 'Following' ? followed(g) : selected === g.league))
    .sort((a,b) => Number(followed(b)) - Number(followed(a)) || b.date.localeCompare(a.date));
  if (onExpand && !games.length) return null;
  return <section className={'section-pad courtside' + (onExpand ? ' courtside-mini' : '')} aria-label="Basketball replays">
    <div className="court-heading">
      <div><div className="court-kicker">Full games · Spoiler-free</div><h2>Basketball replays</h2></div>
      {onExpand ? <button className="button secondary compact" onClick={onExpand}>All games <ArrowRight size={15}/></button> :
        <button className="button secondary compact" disabled={status==='loading'} onClick={() => setReload(r=>r+1)}><RefreshCw size={15}/> Refresh</button>}
    </div>
    {!onExpand && <div className="court-tabs">{options.map(option=><button key={option} aria-pressed={option===selected} onClick={()=>setFilter(option)}>{option}</button>)}</div>}
    {storageError && <p role="alert">Team changes will only last for this session.</p>}
    {status==='loading' && <p role="status">Loading games…</p>}
    {status==='error' && <p role="alert">Replays unavailable. Check your online connection and enable basketball listings on your resolver.</p>}
    {status==='ready' && !visible.length && <p>{selected==='Following' ? 'Star a team in All games to follow it here.' : 'No games available today.'}</p>}
    <div className="court-grid">{visible.slice(0,onExpand ? 3 : undefined).map(game=>{
      const {media} = game;
      const position = media.positionMs || 0;
      const progress = Math.min(100, 100*position/(media.durationMs || 1));
      return <article className="court-game" key={media.ref.id}>
        <div className="court-date"><b>{game.league}</b>{dateLabel(game.date)}</div>
        {teams(game).map(team=><button key={team} className="court-team" aria-label={'Follow '+team} aria-pressed={saved.includes(team)} onClick={()=>follow(team)}>
          <span>{team}</span><Star size={17} fill={saved.includes(team)?'currentColor':'none'}/>
        </button>)}
        <button className="court-play" disabled={!game.playable} onClick={()=>onPlay(media,position>0)}>
          <Play size={15} fill="currentColor"/>{!game.playable ? 'Unavailable' : position ? 'Resume game' : 'Watch game'}
          {game.playable && position>0 && <span>{Math.max(1,Math.ceil(((media.durationMs||0)-position)/60000))} min left</span>}
        </button>
        {position>0 && <div className="court-progress" style={{width:progress+'%'}}/>}
      </article>;
    })}</div>
  </section>;
}

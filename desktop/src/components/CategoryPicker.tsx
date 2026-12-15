import { useRef, useState } from 'react';
import { ChevronDown, Search, Star, X } from 'lucide-react';
import type { Category } from '../api/types';
import './categories.css';

interface Props {
  categories: Category[];
  selected: string;
  scope: string;
  onSelect: (id: string) => void;
  live?: boolean;
}

export default function CategoryPicker({ categories, selected, scope, onSelect, live }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [filter,setFilter] = useState('');
  const key = 'marquee.categories.' + scope;
  const [pins,setPins] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
    } catch { return []; }
  });
  const [unsaved,setUnsaved] = useState(false);
  const pinned = new Set(pins);
  const ordered = [...categories].sort((a,b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
  const visible = ordered.filter(c=>c.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const quick = ordered.slice(0,5);
  const current = ordered.find(c=>c.id===selected);
  if (current && !quick.includes(current)) quick[4] = current;

  function toggle(id:string) {
    const next = pinned.has(id) ? pins.filter(p=>p!==id) : [...pins,id];
    setPins(next);
    try { localStorage.setItem(key,JSON.stringify(next)); setUnsaved(false); }
    catch { setUnsaved(true); }
  }

  return <div className="chips section-pad category-strip" role="group" aria-label={live ? 'Channel categories' : 'Categories'}>
    <button className="chip category-open" onClick={()=>{
      setFilter('');
      dialog.current?.showModal();
      input.current?.focus();
    }}><Search size={14}/> Categories <ChevronDown size={14}/></button>
    <button className={'chip'+(!selected?' selected':'')} onClick={()=>onSelect('')}>{live?'All channels':'All categories'}</button>
    {quick.map(cat=><button key={cat.id} className={'chip'+(selected===cat.id?' selected':'')} onClick={()=>onSelect(cat.id)}>
      {pinned.has(cat.id) && <Star size={12} fill="currentColor"/>}{cat.name}
    </button>)}
    <dialog ref={dialog} aria-label="Browse categories" className="category-dialog">
      <div className="category-top"><h2>Categories</h2><button aria-label="Close categories" onClick={()=>dialog.current?.close()}><X/></button></div>
      <label><Search size={17}/><input ref={input} type="search" aria-label="Filter categories" placeholder="Find a category" value={filter} onChange={e=>setFilter(e.target.value)}/></label>
      <p>{unsaved ? 'Pins are temporary because device storage is unavailable.' : 'Star categories to keep them first on this profile.'}</p>
      <div className="category-results">
        {!visible.length && <p>No matching categories.</p>}
        {visible.map(cat=><div key={cat.id}>
          <button aria-pressed={cat.id===selected} onClick={()=>{dialog.current?.close();onSelect(cat.id)}}>{cat.name}<small>{cat.count.toLocaleString()}</small></button>
          <button aria-label={'Pin '+cat.name} aria-pressed={pinned.has(cat.id)} onClick={()=>toggle(cat.id)}><Star size={18} fill={pinned.has(cat.id)?'currentColor':'none'}/></button>
        </div>)}
      </div>
    </dialog>
  </div>;
}

import {cleanup, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import CategoryPicker from '../components/CategoryPicker';
import type {Category, DesktopApi, Replay} from '../api/types';
import Replays from './Replays';

afterEach(()=>{cleanup();localStorage.clear();vi.restoreAllMocks()});

const game: Replay = {date:'2026-12-14',league:'NBA',playable:true,
  media:{ref:{kind:'movie',id:'online:demo'},name:'Detroit Pistons vs. Brooklyn Nets',categoryId:'online',positionMs:10000,durationMs:70000}};
test('replays follow the active profile, resume and expose no score',async()=>{
  const api={basketballReplays: async()=>[game]} as DesktopApi;
  const play=vi.fn();
  const view=render(<Replays api={api} profile="p1" onPlay={play}/>);
  fireEvent.click(await screen.findByLabelText('Follow Detroit Pistons'));
  fireEvent.click(screen.getByText('Following'));
  fireEvent.click(screen.getByText('Resume game'));
  expect(play).toHaveBeenCalledWith(game.media,true);
  view.rerender(<Replays api={api} profile="p2" onPlay={play}/>);
  expect((await screen.findByLabelText('Follow Detroit Pistons')).getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(screen.getByText('Following'));
  expect(screen.getByText(/Star a team/)).toBeTruthy();
  view.rerender(<Replays api={api} profile="p1" onPlay={play}/>);
  expect((await screen.findByLabelText('Follow Detroit Pistons')).getAttribute('aria-pressed')).toBe('true');
});

test('unavailable games cannot start a playback request',async()=>{
  const api={basketballReplays: async()=>[{...game,playable:false}]} as DesktopApi;
  const play=vi.fn();
  render(<Replays api={api} profile="p1" onPlay={play}/>);
  fireEvent.click(await screen.findByText('Unavailable'));
  expect(play).not.toHaveBeenCalled();
});

test('find and pin a live category outside the first 40',()=>{
  const categories:Category[]=Array.from({length:100},(_,i)=>({id:String(i),name:i===89?'USA NBA':'Channel '+i,kind:'live',count:i}));
  const pick=vi.fn();
  render(<CategoryPicker live scope="profile" categories={categories} selected="" onSelect={pick}/>);
  const modal=document.querySelector('dialog')!;
  const show=vi.fn(()=>{modal.open=true;});
  modal.showModal=show;
  modal.close=()=>{modal.open=false;};
  fireEvent.click(screen.getByRole('button',{name:'Categories'}));
  expect(show).toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Filter categories'),{target:{value:'nba'}});
  const dialog=within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByLabelText('Pin USA NBA'));
  fireEvent.click(dialog.getByText('USA NBA'));
  expect(pick).toHaveBeenCalledWith('89');
  expect(screen.getByRole('button',{name:'USA NBA'})).toBeTruthy();
});

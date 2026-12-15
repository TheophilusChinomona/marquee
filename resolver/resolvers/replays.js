'use strict';
const {createHash} = require('node:crypto');
const {basketballListings} = require('./basketball');

// Only follow listed games and supported public embeds. No client-supplied URLs.
const gameId = game => createHash('sha256').update(game.pageUrl).digest('hex').slice(0,24);
async function page(url, signal) {
  const r = await fetch(url, {signal, redirect:'error'});
  if (!r.ok) { await r.body?.cancel(); throw Error('Replay page unavailable'); }
  const chunks = [];
  let size = 0;
  for await (const part of r.body) {
    size += part.length;
    if (size > 2097152) throw Error('Oversized replay page');
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function links(html) {
  return [...new Set([...html.matchAll(/href=["'](https:\/\/nhlgamestoday\.com\/[a-z0-9-]{1,180}\/?)["']/gi)].map(m=>m[1]))].slice(0,3);
}
function embeds(html) {
  return [...new Set([...html.matchAll(/<iframe\b[^>]*?\bsrc=["'](?:https:)?\/\/ok\.ru\/videoembed\/(\d{5,20})(?:\?[^"']*)?["']/gi)].map(m=>m[1]))].slice(0,3);
}
function sources(html) {
  const quality = ['hd','sd','full','low'];
  for (const [,raw] of html.matchAll(/data-options="([^"]+)"/g)) {
    if (!raw.includes('metadata')) continue;
    try {
      const options = JSON.parse(raw.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
      const meta = options.flashvars.metadata;
      if (!(Number(meta.movie.duration) >= 1800)) continue;
      return meta.videos.filter(v=> quality.includes(v.name) &&
        /^https:\/\/[a-z0-9-]+\.vkuser\.net\//i.test(v.url))
        .sort((a,b)=>quality.indexOf(a.name)-quality.indexOf(b.name)).map(v=>v.url);
    } catch { /* unsupported player */ }
  }
  return [];
}

async function resolveReplay(game) {
  const signal = AbortSignal.timeout(50000);
  const html = await page(game.pageUrl, signal);
  const ids = embeds(html);
  for (const url of links(html)) {
    if (ids.length) break;
    ids.push(...embeds(await page(url, signal)));
  }
  for (const id of ids) {
    const referer = 'https://ok.ru/videoembed/'+id;
    const videos = sources(await page(referer, signal));
    for (const url of videos.slice(0,2)) {
      try {
        const r = await fetch(url,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(7000)]),
          headers:{Range:'bytes=0-127', Referer:referer}});
        await r.body?.cancel();
        if (r.status === 429) throw Error('Rate limited');
        if (r.status===206 && r.headers.get('content-type')?.startsWith('video/mp4'))
          return {url,referer,host:'ok.ru',container:'mp4',status:206};
      } catch (e) { if(signal.aborted || e.message==='Rate limited') throw e; }
    }
  }
  throw Error('Replay currently unavailable');
}

function createReplays({cacheGet,cachePut,once,playbackFor,sign,json}) {
  async function listings() {
    const key = 'replays:basketball';
    const hit = cacheGet(key);
    if (hit) return hit;
    const data = await once(key,basketballListings);
    cachePut(key,data,15*60000);
    return data;
  }
  return async (req,res,url,path) => {
    if(req.method!=='GET') return json(res,405,{error:'method not allowed'});
    const data = await listings();
    if (path==='/replays/basketball') {
      return json(res,200,{...data, items:data.items.map(game=>{
        const id=gameId(game);
        return {...game,id,playable:!cacheGet('unavailable:'+id)};
      })});
    }
    const id=url.searchParams.get('id');
    const game=data.items.find(g=>gameId(g)===id);
    if(!game)return json(res,404,{error:'Game no longer listed'});
    try {
      const playback=await playbackFor('game:'+id,()=>resolveReplay(game));
      return json(res,200,{container:'mp4',streamUrl:sign(req,playback)});
    } catch {
      cachePut('unavailable:'+id,true,60000);
      return json(res,503,{error:'Replay currently unavailable'});
    }
  };
}
module.exports={createReplays,gameId,links,embeds,sources,resolveReplay};

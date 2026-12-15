'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {links,embeds,sources,gameId}=require('../resolvers/replays');

test('replay player follows only supported game pages and numeric embeds',()=>{
  assert.deepEqual(links('<a href="https://nhlgamestoday.com/game-a">'),['https://nhlgamestoday.com/game-a']);
  assert.deepEqual(links('<a href="https://nhlgamestoday.com.fake.org/a">'),[]);
  assert.deepEqual(embeds('<iframe src="//ok.ru/videoembed/1234567"></iframe>'),['1234567']);
  assert.deepEqual(embeds('<iframe src="https://localhost/videoembed/1234567"></iframe>'),[]);
  assert.match(gameId({pageUrl:'https://example.org/a'}),/^[0-9a-f]{24}$/);
});
test('replay sources exclude offsite links and short clips and prefer HD',()=>{
  function html(duration) {
    const videos=['sd','hd','full'].map(name=>({name,url:'https://media.vkuser.net/'+name}));
    videos.push({name:'hd',url:'https://localhost/hidden'});
    return 'data-options="'+JSON.stringify({flashvars:{metadata:{movie:{duration},videos}}}).replaceAll('"','&quot;')+'"';
  }
  assert.deepEqual(sources(html(60)),[]);
  assert.deepEqual(sources(html(4500)),['hd','sd','full'].map(v=>'https://media.vkuser.net/'+v));
});

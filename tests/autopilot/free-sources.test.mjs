import test from 'node:test';
import assert from 'node:assert/strict';
import {parseList,parseFeed,matchPost,smallwebCandidates} from '../../scripts/autopilot/smallweb.mjs';
import {noteFeeAsker,feeAskerReason,feeAskerCounts} from '../../scripts/autopilot/fee-askers.mjs';
import {fromMastodon,fetchRequests} from '../../scripts/autopilot/journo.mjs';
import {placementSeller} from '../../scripts/autopilot/prospect.mjs';

const SITES=[{domain:'efficientgptprompts.com',topic:'AI prompt engineering tools'},{domain:'gearuptogrow.com',topic:'study skills spaced repetition'}];
const ASSETS=[{site:'efficientgptprompts.com',url:'https://efficientgptprompts.com/system-prompts/',title:'System Prompts for Claude and GPT',h1:'System Prompts for Claude and GPT'},
  {site:'gearuptogrow.com',url:'https://gearuptogrow.com/pomodoro/',title:'Pomodoro Technique Study Timer',h1:'Pomodoro Technique Study Timer'}];
const rss=items=>`<?xml version="1.0"?><rss><channel><title>Blog</title>${items.map(([t,l,d,desc=''])=>`<item><title><![CDATA[${t}]]></title><link>${l}</link><pubDate>${d}</pubDate><description>${desc}</description></item>`).join('')}</channel></rss>`;
const recent=new Date(Date.now()-5*864e5).toUTCString();

test('small web: list and feed parsing (RSS and Atom), untrusted text reduced to words',()=>{
  assert.deepEqual(parseList('https://a.example/feed.xml\n\nnot a url\nhttps://a.example/feed.xml\nhttp://b.example/rss\n'),['https://a.example/feed.xml','http://b.example/rss']);
  const r=parseFeed(rss([['Writing &amp; testing system prompts','https://blog.example/posts/system-prompts',recent,'<p>How I write <b>system prompts</b></p>']]),'https://blog.example/feed.xml');
  assert.equal(r.length,1);assert.equal(r[0].title,'Writing & testing system prompts');assert.equal(r[0].url,'https://blog.example/posts/system-prompts');
  assert.match(r[0].summary,/How I write system prompts/);assert.ok(r[0].at>0);
  const atom='<feed><entry><title>Pomodoro study timer build</title><link rel="replies" href="https://x.example/c"/><link rel="alternate" href="https://x.example/2026/pomodoro-timer"/><updated>2026-11-15T10:00:00Z</updated></entry></feed>';
  assert.equal(parseFeed(atom,'https://x.example/atom.xml')[0].url,'https://x.example/2026/pomodoro-timer');
});

test('small web: a post matches only when its own title names our page\'s subject',()=>{
  const by=new Map(SITES.map(s=>[s.domain,s]));
  const hit=matchPost({title:'My system prompts for Claude',url:'https://b.example/system-prompts',summary:''},ASSETS,by);
  assert.equal(hit?.asset.url,'https://efficientgptprompts.com/system-prompts/');
  // The subject only in the summary: not enough. Nor a single shared word in the title ("Magic systems").
  assert.equal(matchPost({title:'Weekend notes',url:'https://b.example/notes',summary:'system prompts for claude and gpt'},ASSETS,by),null);
  assert.equal(matchPost({title:'Miserable little piles of magic systems',url:'https://b.example/magic',summary:'prompts'},ASSETS,by),null);
});

test('small web: one slice per cycle, one candidate per blog, cursor advances, own sites and bad URLs dropped',async()=>{
  const feeds=['https://one.example/feed.xml','https://two.example/feed.xml','https://efficientgptprompts.com/feed/','https://three.example/feed.xml'];
  const bodies={
    'https://one.example/feed.xml':rss([['System prompts for Claude, explained','https://one.example/system-prompts-claude',recent],['Gardening','https://one.example/garden',recent]]),
    'https://two.example/feed.xml':rss([['Pomodoro timer for study sessions','https://two.example/pomodoro-study-timer',recent],['Pomodoro technique study notes','https://two.example/pomodoro-notes',recent]]),
    'https://three.example/feed.xml':rss([['Cats','https://three.example/cats',recent]]),
  };
  const calls=[];
  const fetchImpl=async(url)=>{calls.push(url);const body=url.endsWith('smallweb.txt')?feeds.join('\n'):bodies[url];
    return new Response(body??'nope',{status:body?200:404,headers:{'content-type':url.endsWith('.txt')?'text/plain':'application/rss+xml'}})};
  const state={smallweb:{cursor:0}};
  const r=await smallwebCandidates({state,sites:SITES,assets:ASSETS,fetchImpl,maxFeeds:3,listUrl:'https://list.example/smallweb.txt'});
  assert.deepEqual(r.candidates.map(c=>[c.site,c.domain,c.kind]).sort(),[['efficientgptprompts.com','one.example','smallweb'],['gearuptogrow.com','two.example','smallweb']]);
  assert.ok(r.candidates.every(c=>c.etv===null&&c.query==='smallweb'));
  assert.ok(!calls.includes('https://efficientgptprompts.com/feed/'),'our own feed is never fetched');
  assert.equal(state.smallweb.cursor,3);assert.equal(state.smallweb.total,4);
  const r2=await smallwebCandidates({state,sites:SITES,assets:ASSETS,fetchImpl,maxFeeds:3,listUrl:'https://list.example/smallweb.txt'});
  assert.equal(r2.candidates.length,2,'the next slice wraps around the list (three, one, two)');assert.equal(state.smallweb.pass,1);
  // admission is the shared one
  const r3=await smallwebCandidates({state:{},sites:SITES,assets:ASSETS,fetchImpl,maxFeeds:4,admit:()=>false,listUrl:'https://list.example/smallweb.txt'});
  assert.equal(r3.candidates.length,0);
  // the list unreachable: nothing, and the cycle goes on
  const r4=await smallwebCandidates({state:{},sites:SITES,assets:ASSETS,fetchImpl:async()=>new Response('',{status:503}),listUrl:'https://list.example/smallweb.txt'});
  assert.equal(r4.candidates.length,0);assert.equal(r4.stats.errors,1);
});

test('fee askers: the publisher and the agency that answered for it are never pitched again',()=>{
  const state={prospects:{}};
  const p={domain:'www.healthworkscollective.com',page_url:'https://www.healthworkscollective.com/x/'};
  assert.deepEqual(noteFeeAsker(state,p,{from:'Shawn <shawn@rankmedia.co>'}),{site:'healthworkscollective.com',agent:'rankmedia.co'});
  assert.equal(feeAskerReason(state,{domain:'healthworkscollective.com'}),'Asked us for a fee before');
  assert.match(feeAskerReason(state,{domain:'smartdatacollective.com',email:'editor@rankmedia.co'}),/link agency/);
  assert.match(feeAskerReason(state,{domain:'bluegreen.example',html:'<footer>Advertise: <a href="mailto:sales@rankmedia.co">sales</a></footer>'}),/link agency/);
  assert.match(feeAskerReason(state,{domain:'bluegreen.example',html:'<a href="https://www.rankmedia.co/">Managed by</a>'}),/link agency/);
  assert.equal(feeAskerReason(state,{domain:'other.example',email:'jo@other.example',html:'<p>notrankmedia.com is unrelated</p>'}),null);
  // a webmail reply is never an agency
  assert.equal(noteFeeAsker(state,{domain:'blog.example'},{from:'owner@gmail.com'}).agent,null);
  assert.deepEqual(feeAskerCounts(state),{domains:2,agents:1});
});

test('placement sellers: collaborative and contributed posts and sponsored categories',()=>{
  assert.match(placementSeller('<p>This is a collaborative post.</p>','https://b.example/p'),/Sells placements/);
  assert.match(placementSeller('<p>Contributed post</p>','https://b.example/p'),/Sells placements/);
  assert.match(placementSeller('<a href="/category/sponsored-posts/">More</a>','https://b.example/p'),/Sells placements/);
  assert.equal(placementSeller('<p>We collaborate with readers.</p><a href="/category/recipes/">x</a>','https://b.example/p'),null);
});

test('journalist requests: Mastodon posts are read without login and kept once across servers',async()=>{
  const st={uri:'https://journa.host/users/jo/statuses/1',url:'https://journa.host/@jo/1',created_at:new Date().toISOString(),
    content:'<p>Looking for a <a href="https://journa.host/tags/journorequest" class="mention hashtag">#<span>JournoRequest</span></a> houseplant expert<br>email jo@paper.example</p><p><a href="https://paper.example/brief">brief</a></p>',
    account:{acct:'jo',display_name:'Jo Smith'}};
  const q=fromMastodon(st,'https://journa.host');
  assert.equal(q.platform,'Mastodon');assert.equal(q.handle,'jo@journa.host');assert.deepEqual(q.emails,['jo@paper.example']);
  assert.deepEqual(q.links,['https://paper.example/brief']);assert.match(q.text,/houseplant expert\nemail/);
  const fetchImpl=async url=>new Response(JSON.stringify(/bsky/.test(url)?{posts:[]}:[st]),{status:200});
  const all=await fetchRequests({fetchImpl});
  assert.equal(all.length,1);
});

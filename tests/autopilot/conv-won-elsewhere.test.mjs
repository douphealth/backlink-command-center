// CONV-3: a link an engaged publisher adds to another of its pages is found. Only for prospects that answered (positive or
// neutral) or got a pasted contact-form message, and only when the pitched page shows no link:
// pages named in their replies first, then one request to their own WordPress search (free, no key) and at most 3 results,
// within their robots.txt. A link to the pitched site counts only on a page changed since our first contact; otherwise it
// is recorded as existing. No sitemap crawl, no new alert, no paid call.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkLinks,engaged,pageChangedAt} from '../../scripts/autopilot/outreach.mjs';

const DAY=864e5,iso=ms=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
const OURS=['gearuptofit.com','gearuptogrow.com'];
const html=(body,{modified=null,published=null,nav=false}={})=>`<html><head><title>T</title>${modified?`<meta property="article:modified_time" content="${modified}">`:''}${published?`<script type="application/ld+json">${JSON.stringify({'@type':'BlogPosting',datePublished:published})}</script>`:''}</head><body>${nav?'<nav><a href="https://gearuptofit.com/">blogroll</a></nav>':''}<article><h1>Post</h1><p>${body}</p></article></body></html>`;
const toA='<a href="https://gearuptofit.com/shoe-finder/">Shoe Finder</a>',toC='<a href="https://gearuptogrow.com/srs/">SRS</a>';
/** pages: url (no trailing slash) -> body | {status} | {json}; robots: the publisher's robots.txt. Every request is recorded. */
const web=(pages,{robots='User-agent: *\nAllow: /\n'}={})=>{const f=async url=>{const u=String(url);f.calls.push(u);
  if(u.endsWith('/robots.txt'))return new Response(robots,{status:200,headers:{'content-type':'text/plain'}});
  const k=u.replace(/\/$/,''),v=pages[k]??pages[u];
  if(v==null)return new Response('nf',{status:404,headers:{'content-type':'text/html'}});
  if(v.json)return new Response(JSON.stringify(v.json),{status:200,headers:{'content-type':'application/json'}});
  return new Response(v,{status:200,headers:{'content-type':'text/html; charset=utf-8'}})};f.calls=[];return f};
const prospect=(extra={})=>({id:'p1',site:'gearuptofit.com',domain:'pub.example',page_url:'https://pub.example/running-guide',title:'Running guide',status:'positive',
  history:[{type:'initial',at:ago(10),mode:'send'},{type:'reply',at:ago(8),sentiment:'positive',excerpt:'Thanks, great tool, I will add it.'}],...extra});
const SEARCH='https://pub.example/wp-json/wp/v2/search?search=gearuptofit.com&per_page=5&_fields=url';
const run=(state,fetchImpl,o={})=>{const logs=[];return checkLinks({state,ourDomains:OURS,fetchImpl,log:m=>logs.push(m),...o}).then(stats=>({stats,logs}))};

test('an engaged publisher\'s link on another page, changed since our first contact, is won there; an older one is only recorded',async()=>{
  const f=web({'https://pub.example/running-guide':html('No link here.'),
    [SEARCH]:{json:[{url:'https://pub.example/old-roundup/'},{url:'https://pub.example/new-roundup/'},{url:'https://pub.example/running-guide/'}]},
    'https://pub.example/old-roundup':html(`Old list ${toA}`,{modified:ago(40)}),
    'https://pub.example/new-roundup':html(`New list ${toA}`,{modified:ago(2)})});
  const state={prospects:{p1:prospect()}};
  const {stats,logs}=await run(state,f);
  const p=state.prospects.p1;
  assert.equal(p.status,'won');assert.equal(p.won.kind,'won_elsewhere');assert.equal(p.won.page_url,'https://pub.example/new-roundup');
  assert.equal(p.won.target,'https://gearuptofit.com/shoe-finder');assert.equal(p.history.at(-1).type,'won');assert.equal(p.history.at(-1).page_url,'https://pub.example/new-roundup');
  assert.equal(stats.won,1);assert.equal(stats.won_elsewhere,1);
  assert.deepEqual(f.calls,['https://pub.example/running-guide','https://pub.example/robots.txt',SEARCH,'https://pub.example/old-roundup/','https://pub.example/new-roundup/'],
    'the pitched page, robots.txt, one search and the result pages (the pitched page is not read twice)');
  assert.match(logs[0],/1 new links won \(1 on another page of the publisher's site\)/);
  assert.doesNotMatch(JSON.stringify([stats,logs]),/pub\.example|https?:|@/,'counts only');
  // Next check (14 days later): the page it was won on is the one read, and only a link to the pitched site counts there.
  p.won.checked_at=ago(15);p.next_link_check=ago(11);f.calls.length=0; // v8 BL-4: 15 real days pass the next check date too
  const onlyC=()=>web({'https://pub.example/new-roundup':html(`New list ${toC}`,{modified:ago(1)})});
  await run(state,onlyC());
  // v8 BL-3: a first miss marks the link missing; a second one 3+ days later makes it lost.
  assert.equal(p.status,'won');assert.ok(p.won.missing_since);
  p.won.missing_since=ago(4);p.next_link_check=ago(0.01);
  await run(state,onlyC());
  assert.equal(p.status,'lost');assert.equal(p.history.at(-1).type,'lost');assert.equal(p.history.at(-1).page_url,'https://pub.example/new-roundup');
});

test('older or undated pages with the link are existing links, never wins',async()=>{
  for(const meta of [{modified:ago(30)},{},{published:ago(60)}]){
    const f=web({'https://pub.example/running-guide':html('No link.'),[SEARCH]:{json:[{url:'https://pub.example/list/'}]},'https://pub.example/list':html(`List ${toA}`,meta)});
    const state={prospects:{p1:prospect()}};
    const {stats}=await run(state,f);
    const p=state.prospects.p1;
    assert.equal(p.status,'positive',JSON.stringify(meta));assert.equal(p.won,undefined);assert.equal(stats.won,0);
    assert.equal(p.existing_elsewhere.page_url,'https://pub.example/list');assert.equal(stats.existing_elsewhere,1);
  }
  // A page published after our first contact (no modified date) counts.
  const f=web({'https://pub.example/running-guide':html('No link.'),[SEARCH]:{json:[{url:'https://pub.example/list/'}]},'https://pub.example/list':html(`List ${toA}`,{published:ago(3)})});
  const state={prospects:{p1:prospect()}};await run(state,f);assert.equal(state.prospects.p1.won?.kind,'won_elsewhere');
});

test('only a link to the pitched site in the page content counts: another of our sites, a sidebar link or a third party does not',async()=>{
  const f=web({'https://pub.example/running-guide':html('No link.'),[SEARCH]:{json:[{url:'https://pub.example/a/'},{url:'https://pub.example/b/'},{url:'https://other.example/c/'}]},
    'https://pub.example/a':html(`Our other site ${toC}`,{modified:ago(1)}),'https://pub.example/b':html('Only the menu links to A.',{modified:ago(1),nav:true}),'https://other.example/c':html(toA,{modified:ago(1)})});
  const state={prospects:{p1:prospect()}};
  const {stats}=await run(state,f);
  assert.equal(state.prospects.p1.status,'positive');assert.equal(stats.won,0);
  assert.ok(!f.calls.includes('https://other.example/c/'),'a result on another host is never fetched');
});

test('not engaged, or the pitched page links already: no site-wide request at all',async()=>{
  for(const extra of [{status:'sent',history:[{type:'initial',at:ago(10),mode:'send'}]},
    {status:'replied',history:[{type:'initial',at:ago(10),mode:'send'},{type:'reply',at:ago(8),sentiment:'negative',excerpt:'no'}]}]){
    const f=web({'https://pub.example/running-guide':html('No link.')});
    const state={prospects:{p1:prospect(extra)}};
    await run(state,f);
    assert.deepEqual(f.calls,['https://pub.example/running-guide'],extra.status);
  }
  const f=web({'https://pub.example/running-guide':html(`Linked ${toA}`)});
  const state={prospects:{p1:prospect()}};await run(state,f);
  assert.deepEqual(f.calls,['https://pub.example/running-guide']);assert.equal(state.prospects.p1.won.kind,undefined,'won on the pitched page as before');
  assert.equal(engaged({status:'form_submitted'}),true);assert.equal(engaged({exchange:{status:'accepted'}}),false,'a legacy exchange record alone is not engagement (exchanges retired)');
  assert.equal(engaged({history:[{type:'reply',sentiment:'neutral'}]}),true);assert.equal(engaged({history:[{type:'reply',sentiment:'negative'}]}),false);
  assert.equal(engaged({status:'sent',history:[{type:'initial'}]}),false);
});

test('pages on their own site named in a reply are read first; third-party URLs in it are ignored',async()=>{
  const reply={type:'reply',at:ago(2),sentiment:'neutral',excerpt:'Added it to https://pub.example/gear-list/ (see also https://spam.example/x and https://pub.example/running-guide).'};
  const f=web({'https://pub.example/running-guide':html('No link.'),'https://pub.example/gear-list':html(`Gear ${toA}`,{modified:ago(1)})});
  const state={prospects:{p1:prospect({status:'replied',history:[{type:'initial',at:ago(10),mode:'send'},reply]})}};
  await run(state,f);
  assert.equal(state.prospects.p1.won.page_url,'https://pub.example/gear-list');
  assert.deepEqual(f.calls,['https://pub.example/running-guide','https://pub.example/robots.txt','https://pub.example/gear-list/'],'no search needed, nothing third-party');
});

test('robots.txt is honoured: a disallowed search or page is never requested',async()=>{
  const f=web({'https://pub.example/running-guide':html('No link.'),[SEARCH]:{json:[{url:'https://pub.example/a/'}]},'https://pub.example/a':html(toA,{modified:ago(1)})},
    {robots:'User-agent: *\nDisallow: /wp-json/\n'});
  const state={prospects:{p1:prospect()}};
  await run(state,f);
  assert.equal(state.prospects.p1.status,'positive');
  assert.ok(!f.calls.some(u=>u.includes('/wp-json/')),'the search endpoint is disallowed');
});

test('bounded: at most 3 result pages per publisher and `siteWide` publishers per cycle',async()=>{
  const pages={[SEARCH]:{json:[1,2,3,4,5].map(i=>({url:`https://pub.example/r${i}/`}))}};
  for(let i=1;i<=5;i++)pages[`https://pub.example/r${i}`]=html('nothing');
  const ps={};for(let i=0;i<4;i++){ps['p'+i]=prospect({id:'p'+i,page_url:`https://pub.example/running-guide-${i}`});pages[`https://pub.example/running-guide-${i}`]=html('No link.')}
  const f=web(pages);const state={prospects:ps};
  const {stats}=await run(state,f,{siteWide:2});
  assert.equal(stats.site_checks,2);
  assert.equal(f.calls.filter(u=>u.includes('/wp-json/')).length,2);
  assert.equal(f.calls.filter(u=>/\/r\d\/$/.test(u)).length,6,'3 result pages for each of the 2 publishers');
});

test('a positive publisher with a legacy 3-way exchange record: its link on another page is won; the legacy record is left untouched',async()=>{
  const f=web({'https://pub.example/running-guide':html('No link.'),[SEARCH]:{json:[{url:'https://pub.example/new/'}]},'https://pub.example/new':html(`New ${toA}`,{modified:ago(1)})});
  const exchange={partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/p',their_url:'https://pub.example/running-guide',status:'accepted',offered_at:ago(10),accepted_at:ago(5),via:'email'};
  const state={prospects:{p1:prospect({status:'positive',exchange})}};
  await run(state,f);
  assert.equal(state.prospects.p1.won.kind,'won_elsewhere');assert.deepEqual(state.prospects.p1.exchange,exchange,'no obligation is started (exchanges retired)');
});

test('page change dates: modified first, else published; none is NaN',()=>{
  assert.equal(pageChangedAt(html('x',{modified:'2026-11-20T10:00:00Z',published:'2025-01-01'})),Date.parse('2026-11-20T10:00:00Z'));
  assert.equal(pageChangedAt(html('x',{published:'2026-10-01'})),Date.parse('2026-10-01'));
  assert.ok(Number.isNaN(pageChangedAt(html('x'))));
});

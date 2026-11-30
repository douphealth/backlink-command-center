import test from 'node:test';
import assert from 'node:assert/strict';
import {plainQuery,hnQueries,hnPlan,hnTune,hnCandidates,hnSettle,HN_API} from '../../scripts/autopilot/hn.mjs';
import {discoverProspects} from '../../scripts/autopilot/prospect.mjs';

const DAY=86400e3,NOW=Date.parse('2026-11-30T12:00:00Z'),ago=d=>new Date(NOW-d*DAY).toISOString();
const json=(o,status=200)=>new Response(JSON.stringify(o),{status,headers:{'content-type':'application/json; charset=utf-8'}});
const html=b=>new Response(b,{headers:{'content-type':'text/html; charset=utf-8'}});
const mk=i=>({domain:`s${i}.com`,topic:`topic${i} widgets`,assets:[],competitors:[]});
const assetOf=i=>({site:`s${i}.com`,url:`https://s${i}.com/planner/`,title:`Gadget${i} Planner`,h1:`Gadget${i} Planner`,type:'interactive_tool',terms:[`alpha${i} beta`,'planner']});
const hnUrl=u=>{try{return new URL(u).hostname==='hn.algolia.com'}catch{return false}};

test('HN searches are plain words built from the site topic and each pitchable page, never search operators',()=>{
  assert.equal(plainQuery('intitle:resources "houseplant care" -site:x.com'),'houseplant care');
  assert.equal(plainQuery('Free Browser Image Compression Tools'),'browser image compression');
  assert.equal(plainQuery('AI prompt engineering tools'),'ai prompt engineering','short but meaningful words like "ai" are kept');
  assert.equal(plainQuery('red green blue cyan teal pink'),'red green blue cyan','at most four words');
  assert.equal(plainQuery('the 2026 best'),'','nothing searchable is left');
  const site={domain:'gearuptogrow.com',topic:'study skills spaced repetition'};
  const lead={site:site.domain,url:'https://gearuptogrow.com/learning/spaced-repetition/',title:'Spaced Repetition: The Complete Guide | GearUpToGrow',terms:['spaced repetition','forgetting curve','retrieval practice','study skills','anki']};
  const other={site:site.domain,url:'https://gearuptogrow.com/learning/interleaving/',title:'Interleaving Practice Planner',terms:['interleaved practice','blocked practice']};
  const q=hnQueries(site,[lead,other,{...lead,site:'elsewhere.com'}]);
  assert.deepEqual(q.map(x=>x.q),['study skills spaced repetition','forgetting curve','retrieval practice','spaced repetition','interleaved practice','blocked practice','interleaving practice planner','study skills']);
  assert.ok(q.every(x=>!/[:"]|(^|\s)-/.test(x.q)&&x.q.split(' ').length<=4));
  assert.equal(q[0].asset.url,lead.url,'a topic search pitches the lead page');
  assert.equal(q.find(x=>x.q==='blocked practice').asset.url,other.url,'a page phrase pitches the page it came from');
  assert.deepEqual(hnQueries(site,[]),[],'a site with nothing pitchable is never searched');
});

test('rotation: least recently searched sites first, one search per site per round, each search once per 30 days, at most 8',()=>{
  const sites=[1,2,3].map(mk),assets=[1,2,3].map(assetOf);
  const state={hn_queries:{'s1.com|topic1 widgets':ago(1),'s2.com|topic2 widgets':ago(31)}};
  const plan=hnPlan(state,sites,assets,{now:NOW});
  assert.deepEqual(plan.map(j=>`${j.site.domain}|${j.q}`),['s3.com|topic3 widgets','s2.com|topic2 widgets','s1.com|alpha1 beta',
    's3.com|alpha3 beta','s2.com|alpha2 beta','s1.com|gadget1 planner','s3.com|gadget3 planner','s2.com|gadget2 planner']);
  assert.ok(!plan.some(j=>j.q==='topic1 widgets'),'a search used 1 day ago waits; one used 31 days ago runs again');
  assert.ok(plan.every(j=>j.asset.site===j.site.domain));
  const many=Array.from({length:12},(_,i)=>i+1);
  const p2=hnPlan({},many.map(mk),many.map(assetOf),{now:NOW});
  assert.equal(p2.length,8);assert.equal(new Set(p2.map(j=>j.site.domain)).size,8,'eight different sites before any site gets a second search');
  const p3=hnPlan({hn_queries:Object.fromEntries([1,2,3,4,5,6,7,8].map(i=>[`s${i}.com|topic${i} widgets`,ago(2)]))},many.map(mk),many.map(assetOf),{now:NOW});
  assert.deepEqual(p3.slice(0,4).map(j=>j.site.domain),['s9.com','s10.com','s11.com','s12.com'],'sites not searched yet come next');
});

test('self-tuning: a site whose last 6 HN searches qualified nothing rests 30 days; qualified, pending or too few searches keep it on',()=>{
  const sites=['a','b','c','d','e','f'].map(x=>({domain:`${x}.com`,topic:`${x} topic`}));
  const six=(d,start=1)=>Object.fromEntries(Array.from({length:6},(_,i)=>[`${d}|q${i}`,ago(start+i)]));
  const state={hn_queries:{...six('a.com'),...six('b.com'),...six('c.com'),...six('d.com'),...Object.fromEntries(Object.entries(six('e.com')).slice(0,5)),...six('f.com')},
    prospects:{
      b1:{id:'b1',site:'b.com',kind:'hn',query:'hn:q3',status:'contact_form',found_at:ago(3.9)},
      c1:{id:'c1',site:'c.com',kind:'hn',query:'hn:q0',status:'rejected',found_at:ago(0.5)},
      f1:{id:'f1',site:'f.com',kind:'hn',query:'hn:q2',status:'ready',found_at:ago(40)},
      x1:{id:'x1',site:'a.com',kind:'neighbor',query:'neighbor:z',status:'ready',found_at:ago(1)}},
    candidate_queue:[{site:'d.com',kind:'hn',domain:'later.org'}]};
  assert.equal(hnTune(state,sites,{now:NOW}),3);
  assert.deepEqual(Object.keys(state.hn_yield).sort(),['a.com','c.com','f.com'],'rejected and older finds do not count as yield; other sources never count');
  assert.equal(state.hn_yield['a.com'].skip_until,new Date(NOW+30*DAY).toISOString());
  const assets=sites.map(s=>({site:s.domain,url:`https://${s.domain}/x`,title:'Planner Thing',terms:[]}));
  const planned=new Set(hnPlan(state,sites,assets,{now:NOW}).map(j=>j.site.domain));
  assert.ok(!planned.has('a.com')&&!planned.has('c.com')&&!planned.has('f.com')&&planned.has('b.com')&&planned.has('d.com')&&planned.has('e.com'));
  const fresh={hn_queries:six('a.com')};
  assert.equal(hnTune(fresh,[sites[0]],{now:NOW,queued:[{kind:'hn',site:'a.com'}]}),0,'HN candidates still waiting to be qualified keep the decision open');
  // After the rest, only searches run since then count: the site gets a fresh trial of 6.
  const later=NOW+31*DAY;
  assert.equal(hnTune(state,[sites[0]],{now:later}),0);
  assert.ok(hnPlan(state,[sites[0]],assets,{now:later}).length>0);
});

/** A fake HN Search API: `pages[q]` = hits for that query; every request is recorded. */
const fakeHn=(pages,{page}={})=>{const calls=[];const f=async(url,opts)=>{calls.push({url,opts});
  if(hnUrl(url)){const q=new URL(url).searchParams.get('query');return json({hits:pages[q]||[],nbHits:(pages[q]||[]).length})}
  return page?page(url):html('<p>x</p>')};return {f,calls}};

test('candidates: story URLs only, no HN items, launches, homepages, files, platforms, giants or our own sites; deduped and paired',async()=>{
  const sites=[mk(1),mk(2)],assets=[assetOf(1),assetOf(2)];
  const hits=[{title:'Ask HN: anyone?',url:null,_tags:['story','ask_hn']},
    {title:'Discussion',url:'https://news.ycombinator.com/item?id=1',_tags:['story']},
    {title:'Show HN: my app',url:'https://myapp.io/features',_tags:['story','show_hn']},
    {title:'Launch HN: Foo (YC W25)',url:'https://foo.dev/blog/launch',_tags:['story']},
    {title:'A startup',url:'https://somestartup.com/',_tags:['story']},
    {title:'Paper',url:'https://researchblog.net/paper.pdf',_tags:['story']},
    {title:'Video',url:'https://www.youtube.com/watch?v=1',_tags:['story']},
    {title:'Media',url:'https://www.theverge.com/2026/1/1/widgets',_tags:['story']},
    {title:'Preprint',url:'https://arxiv.org/abs/2601.00001',_tags:['story']},
    {title:'Ours',url:'https://blog.s2.com/post',_tags:['story']},
    {title:'Good post',url:'https://www.indieblog.net/2026/widget-notes?utm_source=hn',_tags:['story']},
    {title:'Same blog',url:'https://indieblog.net/other-post',_tags:['story']},
    {title:'Not admitted',url:'https://known.org/post',_tags:['story']}];
  const {f,calls}=fakeHn({'topic1 widgets':hits,'topic2 widgets':[{title:'Again',url:'https://indieblog.net/widget-notes-2',_tags:['story']},{title:'Other',url:'https://second.blog/widgets/',_tags:['story']}]});
  const admitted=[];const admit=(s,d,p)=>{admitted.push(`${s.domain}|${d}|${p}`);return d!=='known.org'};
  const state={};const {candidates,stats}=await hnCandidates({state,sites,assets,admit,fetchImpl:f,now:()=>NOW,maxQueries:2});
  assert.deepEqual(candidates.map(c=>c.url),['https://www.indieblog.net/2026/widget-notes','https://second.blog/widgets'],'tracking parameters are dropped');
  const c=candidates[0];
  assert.deepEqual({site:c.site,domain:c.domain,kind:c.kind,footprint:c.footprint,query:c.query,etv:c.etv,asset:c.asset.url,title:c.serp_title},
    {site:'s1.com',domain:'indieblog.net',kind:'hn',footprint:'hn',query:'hn:topic1 widgets',etv:null,asset:assets[0].url,title:'Good post'});
  assert.equal(candidates[1].asset.url,assets[1].url,'paired with the page of the site whose search found it');
  assert.deepEqual(stats.filtered,{no_url:1,hn_item:1,hn_post:2,homepage:1,not_a_page:1,platform_or_giant:3,own_site:1,duplicate:2});
  assert.deepEqual(admitted,['s1.com|indieblog.net|/2026/widget-notes','s1.com|known.org|/post','s2.com|second.blog|/widgets'],'shared admission rules run on every new publisher');
  assert.deepEqual({queries:stats.queries,hits:stats.hits,candidates:stats.candidates,errors:stats.errors},{queries:2,hits:15,candidates:2,errors:0});
  // The request: Algolia's documented parameters, no key, the shared user agent.
  assert.equal(calls.length,2);
  const u=new URL(calls[0].url);
  assert.equal(`${u.origin}${u.pathname}`,HN_API);
  assert.deepEqual([...u.searchParams.keys()].sort(),['hitsPerPage','numericFilters','query','tags']);
  assert.equal(u.searchParams.get('tags'),'story');assert.equal(u.searchParams.get('hitsPerPage'),'50');
  assert.match(u.searchParams.get('numericFilters'),/^created_at_i>\d+$/);
  assert.match(calls[0].opts.headers['User-Agent'],/LinkForgeAutopilot/);assert.ok(calls[0].opts.signal,'every request has a timeout');
  assert.equal(state.hn_queries['s1.com|topic1 widgets'],new Date(NOW).toISOString());
});

test('at most 40 candidates per cycle, shared fairly across searches, and never more than the room discovery has left',async()=>{
  const n=12,ids=Array.from({length:n},(_,i)=>i+1);
  const pages=Object.fromEntries(ids.map(i=>[`topic${i} widgets`,Array.from({length:50},(_,k)=>({title:'t',url:`https://pub${i}-${k}.org/post`,_tags:['story']}))]));
  const {f,calls}=fakeHn(pages);
  const r=await hnCandidates({state:{},sites:ids.map(mk),assets:ids.map(assetOf),fetchImpl:f,now:()=>NOW,maxQueries:20,maxCandidates:500});
  assert.equal(calls.length,8,'never more than 8 searches a cycle');
  // The next 80 usable stories are queued for the next cycle (discovery saves them), the rest are counted as over the cap.
  assert.equal(r.candidates.length,40);assert.equal(r.overflow.length,80);assert.equal(r.stats.queued,80);assert.equal(r.stats.filtered.over_cycle_cap,280);
  const per=new Map();for(const c of r.candidates)per.set(c.site,(per.get(c.site)||0)+1);
  assert.deepEqual([...per.values()],[5,5,5,5,5,5,5,5],'each search contributes its best results');
  const small=await hnCandidates({state:{},sites:ids.map(mk),assets:ids.map(assetOf),fetchImpl:fakeHn(pages).f,now:()=>NOW,maxCandidates:7});
  assert.equal(small.candidates.length,7);
  const none=fakeHn(pages);
  assert.equal((await hnCandidates({state:{},sites:ids.map(mk),assets:ids.map(assetOf),fetchImpl:none.f,now:()=>NOW,maxCandidates:0})).candidates.length,0);
  assert.equal(none.calls.length,0,'no room: no searches at all');
  const past=Date.now()-1000;
  const late=fakeHn(pages);
  assert.equal((await hnCandidates({state:{},sites:ids.map(mk),assets:ids.map(assetOf),fetchImpl:late.f,deadline:past})).stats.queries,0);
  assert.equal(late.calls.length,0,'past the deadline: nothing is fetched');
});

test('timeouts and HTTP errors are counted, never retried in a loop, never thrown; a rate limit stops the cycle',async()=>{
  const sites=[1,2,3,4].map(mk),assets=[1,2,3,4].map(assetOf);
  let n=0;const timeoutThen500=async url=>{n++;if(n===1)throw new DOMException('slow','TimeoutError');return new Response('err',{status:500})};
  const state={};const r=await hnCandidates({state,sites,assets,fetchImpl:timeoutThen500,now:()=>NOW});
  assert.equal(n,2,'two failures in a row end HN searching for this cycle');
  assert.deepEqual({queries:r.stats.queries,errors:r.stats.errors,timeouts:r.stats.timeouts,candidates:r.candidates.length},{queries:0,errors:2,timeouts:1,candidates:0});
  assert.deepEqual(state.hn_queries,{},'a failed search is not marked as used: it runs again next cycle');
  let m=0;const limited=async()=>{m++;return new Response('slow down',{status:429})};
  const r2=await hnCandidates({state:{},sites,assets,fetchImpl:limited,now:()=>NOW});
  assert.equal(m,1);assert.equal(r2.stats.errors,1);
  let k=0;const flaky=async url=>{k++;if(k===1)return new Response('{"hits":[',{headers:{'content-type':'application/json'}});if(k===2)throw new TypeError('fetch failed');
    return json({hits:[{title:'ok',url:`https://fine${k}.org/post`,_tags:['story']}]})};
  const r3=await hnCandidates({state:{},sites,assets,fetchImpl:flaky,now:()=>NOW,maxQueries:4});
  assert.deepEqual({queries:r3.stats.queries,errors:r3.stats.errors,candidates:r3.candidates.length},{queries:0,errors:2,candidates:0},'malformed JSON and network errors count as failures');
  const broken=await hnCandidates({state:null,sites,assets,fetchImpl:limited});
  assert.deepEqual({errors:broken.stats.errors,candidates:broken.candidates.length},{errors:1,candidates:0},'even an internal error never fails the stage');
  let j=0;const recover=async()=>{j++;return j===1?new Response('bad',{status:503}):json({hits:[{title:'ok',url:`https://fine${j}.org/post`,_tags:['story']}]})};
  const r4=await hnCandidates({state:{},sites,assets,fetchImpl:recover,now:()=>NOW,maxQueries:4});
  assert.deepEqual({queries:r4.stats.queries,errors:r4.stats.errors,candidates:r4.candidates.length},{queries:3,errors:1,candidates:3},'one failure does not stop the next search');
});

const words='Spaced repetition helps students remember what they study. This article explains how a review schedule works, why the forgetting curve matters, and how to plan short daily sessions. We compare flashcard apps, paper systems and simple calendars, and we share the study routine our readers liked most. ';
const article=`<html lang="en"><head><title>Spaced repetition notes from a year of studying</title></head><body><main><article><h1>Spaced repetition notes from a year of studying</h1><h2>Study skills that stuck</h2><p>${words.repeat(8)} 2026</p>
${Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">reference ${i}</a>`).join(' ')}</article></main></body></html>`;

test('discovery: HN candidates go through the same admission and qualification, report result.sources.hn, never trigger paid sizing, and log counts only',async()=>{
  const site={domain:'gearuptogrow.com',topic:'study skills spaced repetition',assets:[],competitors:[]};
  const asset={site:site.domain,url:'https://gearuptogrow.com/learning/spaced-repetition/',title:'Spaced Repetition Study Planner',h1:'Spaced Repetition Study Planner',type:'interactive_tool',terms:['spaced repetition','study skills']};
  const page=async url=>{const u=new URL(url);
    if(u.hostname==='studynotes.blog'&&u.pathname.startsWith('/spaced-repetition-notes'))return html(article);
    if(u.hostname==='studynotes.blog'&&u.pathname==='/contact')return html('<p>Write to <a href="mailto:editor@studynotes.blog">editor@studynotes.blog</a></p>');
    if(u.hostname==='studynotes.blog')return html('<html><body><p>A small blog about studying.</p></body></html>');
    if(/^ref\d\.org$/.test(u.hostname))return html('<p>ok</p>');
    return new Response('nf',{status:404})};
  const {f,calls}=fakeHn({'study skills spaced repetition':[
    {title:'Spaced repetition notes from a year of studying',url:'https://studynotes.blog/spaced-repetition-notes/',_tags:['story']},
    {title:'Forum thread',url:'https://studyforum.org/threads/123',_tags:['story']},
    {title:'Big media',url:'https://www.wired.com/story/spaced-repetition',_tags:['story']}]},{page});
  // DataForSEO could pay for sizing, yet HN candidates never cause a paid call.
  const dfs={enabled:true,canSpend:k=>k==='traffic',affordable:()=>0,serp:async()=>{throw Error('paid search must not run')},domainTraffic:async()=>{throw Error('paid sizing must not run for HN candidates')}};
  const lines=[],state={};
  const stats=await discoverProspects({assets:[asset],sites:[site],state,dfs,fetchImpl:f,resolveHost:async()=>{},perAsset:0,linkGapCalls:0,neighborPages:0,log:l=>lines.push(l)});
  const p=Object.values(state.prospects).find(x=>x.domain==='studynotes.blog');
  assert.ok(p,JSON.stringify(stats));
  assert.equal(p.kind,'hn');assert.equal(p.footprint,'hn');assert.equal(p.status,'ready',p.reason);assert.equal(p.email,'editor@studynotes.blog');assert.equal(p.asset_url,asset.url);
  assert.equal(stats.filtered.forum_or_ugc,1,'shared UGC rule applies');
  assert.deepEqual(stats.sources.hn,{queries:3,hits:3,candidates:1,qualified:1,with_email:1,errors:0,timeouts:0,filtered:{platform_or_giant:1}});
  assert.equal(stats.with_email,1,'the total still counts every source');
  const asked=calls.filter(c=>hnUrl(c.url)).map(c=>new URL(c.url).searchParams.get('query'));
  assert.deepEqual(asked,['study skills spaced repetition','spaced repetition study','study skills'],'one site alone gets each of its searches once');
  const hnLine=lines.find(l=>/^hacker news \(free\)/.test(l));
  assert.equal(hnLine,'hacker news (free): 3 searches, 3 stories, 1 candidates, 1 qualified, 1 with a usable email');
  assert.ok(!lines.some(l=>/studynotes|studyforum|wired|editor@|spaced repetition notes/i.test(l)),'logs never name publishers, URLs or addresses');
  assert.equal(JSON.stringify(stats).includes('studynotes'),false,'the published stage result carries counts only');
  // Next cycle: the domain is evaluated, the search is in its 30-day rest.
  const again=fakeHn({'study skills spaced repetition':[{title:'x',url:'https://studynotes.blog/spaced-repetition-notes/',_tags:['story']}]},{page});
  const s2=await discoverProspects({assets:[asset],sites:[site],state,dfs,fetchImpl:again.f,resolveHost:async()=>{},perAsset:0,linkGapCalls:0,neighborPages:0});
  assert.equal(again.calls.filter(c=>hnUrl(c.url)).length,0,'a search is used at most once per 30 days');
  assert.equal(s2.sources.hn.queries,0);assert.equal(s2.sources.hn.candidates,0);
  // Off by configuration: no HN request at all.
  const off=fakeHn({});await discoverProspects({assets:[asset],sites:[site],state:{},dfs,fetchImpl:off.f,perAsset:0,linkGapCalls:0,neighborPages:0,hnQueries:0});
  assert.equal(off.calls.filter(c=>hnUrl(c.url)).length,0);
});

test('settle counts HN outcomes from the qualification output only',()=>{
  const stats={sources:{hn:{queries:2,hits:9,candidates:3,qualified:0,with_email:0,errors:0,timeouts:0}}};
  const out=[];
  hnSettle(stats,[{kind:'hn',status:'ready'},{kind:'hn',status:'contact_form'},{kind:'hn',status:'rejected'},{kind:'neighbor',status:'ready'},{deferred:{kind:'hn'}},null],l=>out.push(l));
  assert.equal(stats.sources.hn.qualified,2);assert.equal(stats.sources.hn.with_email,1);assert.equal(out.length,1);
  const none={};assert.equal(hnSettle(none,[{kind:'neighbor',status:'ready'}]),null);assert.equal(none.sources,undefined,'nothing to report when HN neither ran nor had queued candidates');
});

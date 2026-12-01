// Free inflow sources: deep-dive slugs are ranked by what the site covers (not by common words of a tagline title), a
// publisher cut short by the request budget or a passing robots.txt failure is not rested 90 days, HN plans no more searches
// than the room can take and queues usable stories beyond it, tagline titles give no HN search, and every source's "found"
// count counts a candidate once. No network: fetch is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {slugScore,deepDive,deepdiveCandidates,stem,DEEPDIVE} from '../../scripts/autopilot/deepdive.mjs';
import {hnQueries,hnCandidates,hnTune,titleQuery} from '../../scripts/autopilot/hn.mjs';
import {discoverProspects} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,iso=ms=>new Date(ms).toISOString();
const resp=(body,{status=200,type='text/html; charset=utf-8'}={})=>new Response(body,{status,headers:{'content-type':type}});
const json=o=>resp(JSON.stringify(o),{type:'application/json'});
const site=d=>SITES.find(s=>s.domain===d);
// The live pitchable pages of these sites (public summary, 2026-11-30): tagline titles, no terms.
const A=(d,...titles)=>titles.map((t,i)=>({site:d,url:`https://${d}/p${i}/`,title:t,h1:t,terms:[]}));

test('deep-dive slugs: topic words count at least as much as a page\'s words; common words and plurals no longer decide',()=>{
  const score=(d,assets,u)=>slugScore(`https://pub.blog${u}`,site(d),assets).score,ok=x=>x>=DEEPDIVE.minScore;
  const sig=A('signalroom.store','Some signals need attention.','Real-Time Infrastructure Telemetry & Dependency Watchlist');
  assert.ok(score('signalroom.store',sig,'/status-page-best-practices/')>score('signalroom.store',sig,'/attention-is-all-you-need-explained/'));
  assert.ok(score('signalroom.store',sig,'/status-pages-compared/')>score('signalroom.store',sig,'/some-lessons-from-10-years-of-saas/'));
  const fit=A('gearuptofit.com','How Many Hours Should I Fast for Weight Loss? 2026 Guide','Running Shoe Finder Quiz: Find the Right Running Shoes for Your Feet, Mileage, Terrain and Budget','Sleep Efficiency Calculator | Measure Sleep Quality (2026)');
  assert.ok(score('gearuptofit.com',fit,'/best-running-shoes-for-flat-feet/')>score('gearuptofit.com',fit,'/how-many-hours-should-a-teen-sleep/'));
  assert.ok(score('gearuptofit.com',fit,'/running-shoe-reviews/')>score('gearuptofit.com',fit,'/find-the-right-mattress/'));
  assert.equal(score('gearuptofit.com',fit,'/find-the-right-mattress/'),0,'"find" and "right" are common words');
  const stain=A('stainsolver.shop','Start with the spill.');
  for(const u of ['/how-to-remove-coffee-stains/','/remove-red-wine-stains-from-carpet/','/ink-stains-on-leather/'])assert.ok(ok(score('stainsolver.shop',stain,u)),u);
  for(const u of ['/start-here/','/start-a-cleaning-routine/'])assert.equal(score('stainsolver.shop',stain,u),0,u);
  const tag=A('checkthetag.shop','Read the tag. Save the sweater.');
  assert.equal(score('checkthetag.shop',tag,'/read-this-before-you-save/'),0);assert.equal(score('checkthetag.shop',tag,'/save-money-on-groceries/'),0);
  assert.ok(score('checkthetag.shop',tag,'/laundry-care-symbols-chart/')>score('checkthetag.shop',tag,'/wash-wool-sweater/'));
  const sun=A('solarpayback.shop','Know when your roof pays you back.');
  assert.equal(score('solarpayback.shop',sun,'/back-to-school-tips/'),0);
  // A common topic word ("rights") alone does not make a URL eligible.
  assert.equal(score('fixorrefund.shop',[],'/find-the-right-mattress/'),0);assert.ok(ok(score('fixorrefund.shop',[],'/consumer-rights-guide/')));
  assert.deepEqual(['stains','removal','remove','removing','pages','status','saas','shoes','running','boxes','berries'].map(stem),['stain','remov','remov','remov','page','status','saas','shoe','runn','box','berry']);
});

const pageSite={domain:'plantastichaven.com',topic:'houseplant care'};
const asset={site:pageSite.domain,url:'https://plantastichaven.com/spider-plants/',title:'Plants that look like spider plants',h1:'Plants that look like spider plants',terms:['spider','plants']};
const stateFor=ds=>({domains:Object.fromEntries(ds.map(d=>[`${pageSite.domain}|${d}`,'old-'+d])),prospects:{},
  domain_rejections:Object.fromEntries(ds.map(d=>[`${pageSite.domain}|${d}`,{at:iso(Date.now()-3*DAY),kind:'page',code:'weak_match'}]))});
const indexWeb=(log=[])=>async url=>{const u=new URL(url);log.push(u.pathname);
  if(u.pathname==='/robots.txt')return resp(`User-agent: *\nDisallow:\nSitemap: https://${u.hostname}/sitemap_index.xml\n`,{type:'text/plain'});
  if(u.pathname==='/sitemap_index.xml')return resp(`<sitemapindex><sitemap><loc>https://${u.hostname}/post-sitemap.xml</loc></sitemap></sitemapindex>`,{type:'application/xml'});
  if(u.pathname==='/post-sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/spider-plant-care-guide/</loc></url></urlset>`,{type:'application/xml'});
  return resp('',{status:404})};

test('deep-dive: a publisher the budget cut short before any page was scored is tried again next cycle, not rested 90 days',async()=>{
  for(const fetches of [3,4]){
    const st=stateFor(['pub.blog']),log=[];
    const r=await deepDive({state:st,sites:[pageSite],pitchList:()=>[asset],fetchImpl:indexWeb(log),fetches});
    assert.deepEqual(log,['/robots.txt','/sitemap_index.xml'],String(fetches));assert.equal(r.candidates.length,0);assert.equal(r.stats.starved,1);
    assert.equal(st.deepdive['pub.blog'],undefined,'not marked');assert.equal(deepdiveCandidates(st,[pageSite],{pitchable:()=>true}).length,1,'chosen again next cycle');
  }
  const full=stateFor(['pub.blog']),r=await deepDive({state:full,sites:[pageSite],pitchList:()=>[asset],fetchImpl:indexWeb(),fetches:6});
  assert.equal(r.candidates.length,1);assert.equal(full.deepdive['pub.blog'].found,1);
});

test('deep-dive: robots.txt timeouts, 429 and 5xx retry after 7 days; an unreadable body still rests 90 days',async()=>{
  const T=Date.parse('2026-11-30T12:00:00Z');
  for(const [why,f] of [['timeout',async()=>{throw Object.assign(Error('t'),{name:'TimeoutError'})}],['503',async()=>resp('',{status:503})],['429',async()=>resp('',{status:429})]]){
    const st=stateFor(['pub.blog']);
    await deepDive({state:st,sites:[pageSite],pitchList:()=>[asset],fetchImpl:f,now:()=>T});
    assert.equal(st.deepdive['pub.blog'].retry_at,iso(T+7*DAY),why);
    assert.equal(deepdiveCandidates(st,[pageSite],{now:T+6*DAY,pitchable:()=>true}).length,0,why);
    assert.equal(deepdiveCandidates(st,[pageSite],{now:T+8*DAY,pitchable:()=>true}).length,1,why);
  }
  const st=stateFor(['pub.blog']);
  await deepDive({state:st,sites:[pageSite],pitchList:()=>[asset],fetchImpl:async()=>resp('\x00\x01',{type:'application/octet-stream'}),now:()=>T});
  assert.equal(st.deepdive['pub.blog'].retry_at,undefined);assert.equal(deepdiveCandidates(st,[pageSite],{now:T+30*DAY,pitchable:()=>true}).length,0);
});

test('HN: tagline and brand titles give no search; a site with fewer than 6 searches rests once all of them ran',()=>{
  const q=(d,...t)=>hnQueries(site(d),A(d,...t)).map(x=>x.q);
  assert.deepEqual(q('stopthat.shop','STOP THAT !'),['notification settings']);
  assert.deepEqual(q('stainsolver.shop','Start with the spill.'),['stain removal']);
  assert.deepEqual(q('solarpayback.shop','Know when your roof pays you back.'),['solar payback']);
  assert.deepEqual(q('checkthetag.shop','Read the tag. Save the sweater.'),['laundry care symbols','laundry care']);
  assert.deepEqual(q('buyonce.site','BuyOnce'),['smart home subscriptions','smart home']);
  assert.ok(!q('cabinvolt.shop','Can this power bank fly?').some(x=>/\b(can|this)\b/.test(x)));
  assert.ok(!q('signalroom.store','Some signals need attention.').some(x=>/\b(some|need)\b/.test(x)));
  // A title that says what the page covers is still searched.
  assert.equal(titleQuery({site:'gearuptofit.com',url:'https://gearuptofit.com/x/',title:'Heart Rate Zone Calculator: Karvonen HRR',terms:[]},site('gearuptofit.com')),'heart rate zone');
  assert.equal(titleQuery({site:'gearuptofit.com',url:'https://gearuptofit.com/x/',title:'Creatine for Runners',terms:['protein','loading']},site('gearuptofit.com')),'','2 words, none among the page\'s terms or the topic');
  // stopthat.shop has one search: once it ran (and found nothing) the site rests, instead of repeating it every 30 days forever.
  const NOW=Date.parse('2026-11-30T12:00:00Z'),st={hn_queries:{'stopthat.shop|notification settings':iso(NOW-2*DAY)},prospects:{}};
  const sites=[site('stopthat.shop')],assets=A('stopthat.shop','STOP THAT !');
  assert.equal(hnTune(st,sites,{now:NOW,assets}),1);assert.equal(st.hn_yield['stopthat.shop'].queries,1);
  assert.equal(hnTune({hn_queries:{'stopthat.shop|notification settings':iso(NOW-2*DAY)},prospects:{}},sites,{now:NOW}),0,'without assets the old 6-search window applies');
});

const NOW=Date.parse('2026-11-30T12:00:00Z');
const mk=i=>({domain:`s${i}.com`,topic:`topic${i} widgets`,assets:[],competitors:[]});
const assetOf=i=>({site:`s${i}.com`,url:`https://s${i}.com/planner/`,title:`Gadget${i} Planner`,h1:`Gadget${i} Planner`,type:'interactive_tool',terms:[`alpha${i} beta`,'planner']});
const stories=(i,n)=>Array.from({length:n},(_,k)=>({title:'t',url:`https://pub${i}-${k}.org/post`,_tags:['story']}));

test('HN: no more searches than the room can take; usable stories beyond it are kept for the next cycle',async()=>{
  const ids=[1,2,3,4,5,6,7,8],calls=[];
  const f=async url=>{calls.push(url);const q=new URL(url).searchParams.get('query');const i=Number(q.match(/\d+/)?.[0]);return json({hits:stories(i,20)})};
  const st={};
  const r=await hnCandidates({state:st,sites:ids.map(mk),assets:ids.map(assetOf),fetchImpl:f,now:()=>NOW,maxCandidates:5});
  assert.equal(calls.length,1,'room for 5: one search, not 8');assert.equal(Object.keys(st.hn_queries).length,1,'only that search waits 30 days');
  assert.equal(r.candidates.length,5);assert.equal(r.overflow.length,15);assert.equal(r.stats.filtered?.over_cycle_cap,undefined);
});

test('discovery: HN stories beyond the room are queued, then qualified next cycle; "found" counts each candidate once',async()=>{
  const s1={domain:'s1.com',topic:'topic1 widgets',assets:[],competitors:[]},a1=assetOf(1);
  const f=async url=>{const u=new URL(url);if(u.hostname==='hn.algolia.com')return json({hits:u.searchParams.get('query')==='topic1 widgets'?stories(1,12):[]});return resp('<html><body><p>short</p></body></html>')};
  const noFunds={enabled:false,canSpend:()=>false,affordable:()=>0,serp:async()=>null,domainTraffic:async()=>null};
  const st={queries:{'s1.com|"s1" OR "s1.com" -site:s1.com':iso(Date.now())},mentions_at:{'s1.com':iso(Date.now())}};
  const opts={assets:[a1],sites:[s1],state:st,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,citedPerSite:0,deepdivePublishers:0,maxNewPerRun:4};
  const c1=await discoverProspects(opts);
  assert.equal(c1.sources.hn.candidates,10,'8 evaluated now (the room) and 2 kept for the next cycle (half a cycle\'s new candidates): all found this cycle');
  assert.equal(c1.sources.hn.filtered.over_cycle_cap,2);
  assert.equal(st.candidate_queue.length,2);assert.ok(st.candidate_queue.every(c=>c.kind==='hn'&&c.queued_at));
  const c2=await discoverProspects(opts);
  assert.equal(c2.from_queue,2);assert.equal(c2.sources.hn.candidates,0,'taken from the queue: already counted');assert.equal(st.candidate_queue.length,0);
  assert.equal(c1.sources.hn.candidates+c2.sources.hn.candidates,new Set(Object.values(st.prospects).map(p=>p.domain)).size,'one count per publisher');
  // A cycle that starts from a long queue keeps no HN leftovers (they would crowd out the other sources).
  const st2={queries:st.queries,mentions_at:st.mentions_at,candidate_queue:Array.from({length:3},(_,i)=>({site:'s1.com',domain:`q${i}.org`,url:`https://q${i}.org/p`,kind:'neighbor',asset:a1,queued_at:new Date().toISOString()}))};
  await discoverProspects({...opts,state:st2});assert.ok(st2.candidate_queue.every(c=>c.kind!=='hn'),'no HN overflow queued');
});

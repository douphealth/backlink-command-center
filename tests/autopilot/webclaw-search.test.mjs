// Webclaw, the preferred prospect search provider (scripts/autopilot/search.mjs). Every request here goes to a mocked fetch:
// no test ever calls Webclaw, and the first real request is the owner's next normal (not dry) cycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebclawSearch,WEBCLAW_CREDITS_PER_SEARCH,WEBCLAW_RESULTS,webclawResultUrl} from '../../scripts/autopilot/search.mjs';
import {discoverProspects} from '../../scripts/autopilot/prospect.mjs';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';

const json=(o,status=200,headers={})=>new Response(typeof o==='string'?o:JSON.stringify(o),{status,headers:{'content-type':'application/json',...headers}});
const T=Date.parse('2026-11-30T12:00:00Z'); // the last day of the month: the whole remaining monthly budget is today's
const KEY='wc_live_SECRET123456';

test('Webclaw request: POST with a Bearer key, exactly {query,num_results,scrape:false,country,lang}, operators kept, real links mapped',async()=>{
  const seen=[],logs=[],state={};
  const w=new WebclawSearch({apiKey:' Bearer wc_test_SECRETKEY123 ',state,monthlyCredits:4000,gapMs:0,now:()=>T,log:m=>logs.push(m),fetchImpl:async(u,o)=>{seen.push([u,o]);
    return json({query:'x',scrape:false,results:[{title:'Leafy',url:'https://www.leafyhome.blog/guide#top',snippet:'s',position:1},{title:'G',url:'https://www.google.com/url?q=https://x.example',position:2},
      {title:'ftp',url:'ftp://files.example/x',position:3},{title:'none',position:4},{title:'dup',url:'https://www.leafyhome.blog/guide',position:5},
      {title:'Blog',url:'http://plantnotes.example/list',snippet:'d',position:6},{title:'cred',url:'https://u:p@evil.example/',position:7}]})}});
  const q='houseplant care inurl:resources "useful links" -site:plantastichaven.com';
  const r=await w.serp(q,{depth:50,location:2826,language:'en'});
  assert.deepEqual(r,[{url:'https://www.leafyhome.blog/guide',domain:'leafyhome.blog',title:'Leafy',description:'s',rank:1},{url:'http://plantnotes.example/list',domain:'plantnotes.example',title:'Blog',description:'d',rank:6}],
    'fragment dropped; Google wrapper, ftp:, a missing url, a duplicate and a user:pass@ link dropped; rank from position');
  assert.equal(seen.length,1);assert.equal(seen[0][0],'https://api.webclaw.io/v1/search');assert.equal(seen[0][1].method,'POST');
  assert.equal(seen[0][1].headers.Authorization,'Bearer wc_test_SECRETKEY123','a pasted "Bearer " prefix and spaces are stripped');
  assert.deepEqual(JSON.parse(seen[0][1].body),{query:q,num_results:10,scrape:false,country:'gb',lang:'en'},'depth 50 asks for 10; the query goes out unchanged');
  assert.equal(WEBCLAW_RESULTS,10);assert.equal(WEBCLAW_CREDITS_PER_SEARCH,10);
  assert.equal(state.webclaw_usage['2026-11'],10);assert.equal(state.webclaw_days['2026-11-30'],10);assert.equal(w.calls,1);assert.equal(w.credits,10);
  assert.ok(!logs.join('\n').includes('SECRET'),'the key is never logged');
  // An unknown market and an odd language fall back to us/en; `snippet` or `description`; titles and snippets are bounded.
  const s2=[];const w2=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,fetchImpl:async(u,o)=>{s2.push(JSON.parse(o.body));return json({results:[{url:'https://a.example/x',title:'t'.repeat(400),description:'d'.repeat(600)}]})}});
  const r2=await w2.serp('q',{location:9999,language:'english'});
  assert.deepEqual(s2[0],{query:'q',num_results:10,scrape:false,country:'us',lang:'en'});
  assert.equal(r2[0].title.length,300);assert.equal(r2[0].description.length,500);assert.equal(r2[0].rank,1,'rank falls back to the position in the list');
});

test('webclawResultUrl keeps only usable http(s) links',()=>{
  assert.equal(webclawResultUrl('https://pub.example/a?b=1#frag'),'https://pub.example/a?b=1');
  for(const bad of ['','not a url','javascript:alert(1)','mailto:x@pub.example','ftp://pub.example/','https://user:pw@pub.example/','https://www.google.co.uk/url?q=x','https://google.com/goto?url=y',
    'https://pub.example/'+'a'.repeat(2100)])assert.equal(webclawResultUrl(bad),null,bad.slice(0,40));
});

test('Webclaw credits: the monthly cap, paced per day, counted at 10 a search; no key means no request',async()=>{
  let t=Date.parse('2026-11-01T10:00:00Z'),calls=0;const state={};
  const w=new WebclawSearch({apiKey:'k',state,monthlyCredits:300,gapMs:0,now:()=>t,fetchImpl:async()=>{calls++;return json({results:[]})}});
  assert.equal(w.dailyAllowance(),10);assert.equal(w.remaining(),1);
  assert.deepEqual(await w.serp('q'),[],'a real empty answer is [] (the query is done)');
  assert.equal(w.remaining(),0);assert.equal(w.canSearch(),false);
  assert.equal(await w.serp('q2'),null,'no budget: null and no request');assert.equal(calls,1);
  // The month's last day: 25 credits left, but never above the steady daily rate (W2SPE-2), which is at least one search.
  assert.equal(new WebclawSearch({apiKey:'k',state:{},monthlyCredits:25,now:()=>T}).remaining(),1);
  assert.equal(new WebclawSearch({apiKey:'k',state:{},monthlyCredits:9,now:()=>T}).remaining(),0,'under one search of credit');
  let none=0;const off=new WebclawSearch({apiKey:'',state:{},now:()=>T,fetchImpl:async()=>{none++;return json({results:[]})}});
  assert.equal(off.enabled,false);assert.equal(off.remaining(),0);assert.equal(await off.serp('q'),null);assert.equal(await off.checkBalance(),null);assert.equal(none,0);
  // Old monthly and daily counts are pruned (a year of months, about 40 days).
  const old={webclaw_usage:Object.fromEntries(Array.from({length:20},(_,i)=>[`2025-${String(i%12+1).padStart(2,'0')}-${i}`,1])),webclaw_days:Object.fromEntries(Array.from({length:60},(_,i)=>[`2026-09-${String(i).padStart(3,'0')}`,1]))};
  new WebclawSearch({apiKey:'k',state:old,now:()=>T});assert.equal(Object.keys(old.webclaw_usage).length,13);assert.equal(Object.keys(old.webclaw_days).length,40);
});

test('Webclaw balance: only the plan\'s own credits count, never purchased packs; any failure leaves the cap in charge',async()=>{
  const mk=resp=>{const seen=[];const w=new WebclawSearch({apiKey:'k',state:{},monthlyCredits:4000,gapMs:0,now:()=>T,fetchImpl:async(u,o)=>{seen.push([u,o]);return resp()}});return {w,seen}};
  let {w,seen}=mk(()=>json({credits_remaining:35,purchased_credits:20,credits_used:65}));
  assert.equal(await w.checkBalance(),15);assert.equal(w.balance,15);assert.equal(w.remaining(),1,'15 plan credits: one search');
  assert.equal(seen[0][0],'https://api.webclaw.io/v1/usage');assert.equal(seen[0][1].method,undefined,'a GET');assert.equal(seen[0][1].headers.Authorization,'Bearer k');
  ({w}=mk(()=>json({error:'scope'},403)));assert.equal(await w.checkBalance(),null);assert.equal(w.blocked,null);assert.ok(w.remaining()>0,'403 on the balance does not stop searches');
  ({w}=mk(()=>json({},401)));assert.equal(await w.checkBalance(),null);assert.equal(w.blocked,null,'a 401 on the (unverified) balance read stops nothing: the search decides');assert.ok(w.remaining()>0);
  ({w}=mk(()=>json({},402)));await w.checkBalance();assert.equal(w.blocked,'no_credits');assert.equal(w.remaining(),0);
  ({w}=mk(()=>json({credits_remaining:null})));assert.equal(await w.checkBalance(),null);assert.equal(w.balance,null);assert.ok(w.remaining()>0);
  ({w}=mk(()=>json('not json')));assert.equal(await w.checkBalance(),null);assert.ok(w.remaining()>0);
  ({w}=mk(()=>{throw Error('net')}));assert.equal(await w.checkBalance(),null);assert.equal(w.blocked,null);assert.ok(w.remaining()>0);
  // A balance read lowers as searches are charged.
  ({w}=mk(()=>json({credits_remaining:30,purchased_credits:0})));await w.checkBalance();assert.equal(w.remaining(),3);
  w.fetch=async()=>json({results:[]});await w.serp('q');assert.equal(w.balance,20);assert.equal(w.remaining(),2);
});

test('Webclaw errors stop it for the cycle after one request; 429 waits for Retry-After (at most 6 h); failures are null, never []',async()=>{
  const one=async(status,body={},headers={},state={})=>{let n=0;const logs=[];
    const w=new WebclawSearch({apiKey:KEY,state,gapMs:0,now:()=>T,log:m=>logs.push(m),fetchImpl:async()=>{n++;return json(body,status,headers)}});
    const r=await w.serp('secretquery phrase'),r2=await w.serp('secretquery two');return {w,r,r2,n,logs,state}};
  for(const [st,code] of [[401,'rejected'],[403,'not_allowed'],[402,'no_credits'],[404,'refused']]){
    const x=await one(st);assert.equal(x.r,null,`${st}`);assert.equal(x.r2,null);assert.equal(x.w.blocked,code,`${st}`);assert.equal(x.n,1,`${st}: one request only`);assert.equal(x.w.remaining(),0);
  }
  let x=await one(429,{},{'retry-after':'120'});assert.equal(x.r,null);assert.equal(x.w.blocked,'rate_limited');assert.equal(x.n,1);
  assert.equal(x.state.webclaw_retry_at,new Date(T+120e3).toISOString());
  assert.equal(new WebclawSearch({apiKey:'k',state:x.state,now:()=>T+60e3}).remaining(),0,'a later cycle waits until then');
  assert.ok(new WebclawSearch({apiKey:'k',state:x.state,now:()=>T+121e3}).remaining()>0,'and searches again after it');
  x=await one(429,{},{'retry-after':'999999'});assert.equal(x.state.webclaw_retry_at,new Date(T+6*3600e3).toISOString(),'capped at 6 h');
  x=await one(429);assert.equal(x.w.blocked,'rate_limited');assert.equal(x.state.webclaw_retry_at,undefined,'no Retry-After: only this cycle stops');
  x=await one(500);assert.equal(x.n,2,'a server error is tried once more in the cycle');assert.equal(x.w.blocked,'unavailable');assert.equal(x.r,null);assert.equal(x.r2,null);
  x=await one(200,'not json');assert.equal(x.w.blocked,'bad_response');assert.equal(x.r,null);assert.equal(x.n,1);
  x=await one(200,{foo:1});assert.equal(x.w.blocked,'bad_response');assert.equal(x.r,null);
  x=await one(200,{scrape:true,results:[{url:'https://a.example/x',title:'a'}]});
  assert.equal(x.r.length,1,'the results still count');assert.equal(x.w.blocked,'bad_response','but pages fetched against scrape:false stop Webclaw');
  assert.equal(x.w.credits,20,'the fetched pages are counted too');assert.equal(x.n,1);
  // A network failure: null, retried next cycle; the second one in a cycle stops it.
  let n=0;const net=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,fetchImpl:async()=>{n++;throw Error('ECONNRESET')}});
  assert.equal(await net.serp('a'),null);assert.equal(net.blocked,null);assert.equal(await net.serp('b'),null);assert.equal(net.blocked,'unavailable');assert.equal(await net.serp('c'),null);assert.equal(n,2);
  // One good answer between two failures resets the count.
  let k=0;const mixed=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,fetchImpl:async()=>(++k===2?json({results:[]}):json({},503))});
  await mixed.serp('a');await mixed.serp('b');await mixed.serp('c');assert.equal(mixed.blocked,null);assert.equal(k,3);
});

test('no Webclaw log line carries the query or the key, even when the answer echoes them',async()=>{
  const logs=[];
  for(const st of [401,402,403,429,400,500,503]){
    const w=new WebclawSearch({apiKey:KEY,state:{},gapMs:0,now:()=>T,log:m=>logs.push(m),fetchImpl:async()=>json({error:`secretquery phrase ${KEY}`},st,{'retry-after':'5'})});
    await w.checkBalance();await w.serp('secretquery phrase');await w.serp('secretquery phrase');
  }
  const thrower=new WebclawSearch({apiKey:KEY,state:{},gapMs:0,now:()=>T,log:m=>logs.push(m),fetchImpl:async()=>{throw Error(`secretquery phrase ${KEY}`)}});
  await thrower.checkBalance();await thrower.serp('secretquery phrase');await thrower.serp('secretquery phrase');
  const all=logs.join('\n');assert.ok(logs.length>=10,'every error path logs');assert.ok(!/secretquery|SECRET/.test(all),all);
  for(const l of logs)assert.match(l,/^webclaw: /);
});

test('Webclaw runs one request at a time, however many searches a batch asks for',async()=>{
  let inflight=0,max=0,calls=0;
  const w=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,fetchImpl:async()=>{calls++;inflight++;max=Math.max(max,inflight);await new Promise(r=>setTimeout(r,5));inflight--;return json({results:[]})}});
  const r=await Promise.all([1,2,3,4].map(i=>w.serp('q'+i)));
  assert.equal(max,1);assert.equal(calls,4);assert.deepEqual(r,[[],[],[],[]]);
});

// ---- The search order in discoverProspects: Webclaw while it has budget, then DataForSEO within its caps, then Brave ----
const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
const asset={site:site.domain,url:'https://plantastichaven.com/plant-care-plan/',title:'Houseplant Care Plan Generator',h1:'Houseplant Care Plan Generator',type:'interactive_tool',terms:['houseplant','care','watering']};
const quiet=state=>{state.queries={[`${site.domain}|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com`]:new Date().toISOString()};state.mentions_at={[site.domain]:new Date().toISOString()};return state};
const page=async()=>new Response('<p>home</p>',{headers:{'content-type':'text/html'}});
const provider=rem=>{const calls=[];let left=rem;return {calls,canSearch:()=>left>0,remaining:()=>left,serp:async q=>{calls.push(q);left--;return []}}};
const dataforseo=funded=>{const calls=[];return {calls,enabled:true,canSpend:()=>funded,affordable:()=>funded?4:0,serp:async q=>{calls.push(q);return []},domainTraffic:async()=>({})}};
const discover=(o)=>discoverProspects({assets:[asset],sites:[site],fetchImpl:page,perAsset:3,linkGapCalls:0,neighborPages:0,hnQueries:0,...o});

test('search order: Webclaw serves every search while it has budget; DataForSEO and Brave are not called',async()=>{
  const p=provider(50),d=dataforseo(true),a=provider(50);
  const st=await discover({state:quiet({}),dfs:d,altSearch:a,primarySearch:p});
  assert.ok(p.calls.length>=2,`${p.calls.length} Webclaw searches`);assert.equal(d.calls.length,0);assert.equal(a.calls.length,0);
  assert.equal(st.webclaw_queries,p.calls.length);assert.equal(st.queries,p.calls.length);assert.equal(st.fallback_queries,undefined,'fallback_queries still means Brave only');
});

test('search order: once Webclaw has no budget left, DataForSEO serves the rest within its caps',async()=>{
  const p=provider(1),d=dataforseo(true),a=provider(50);
  const st=await discover({state:quiet({}),dfs:d,altSearch:a,primarySearch:p});
  assert.equal(p.calls.length,1);assert.equal(st.webclaw_queries,1);assert.ok(d.calls.length>=1);assert.equal(d.calls.length,st.queries-1);assert.equal(a.calls.length,0);
});

test('search order: with neither Webclaw budget nor DataForSEO funds, Brave is the last fallback',async()=>{
  const p=provider(0),d=dataforseo(false),a=provider(50);
  const st=await discover({state:quiet({}),dfs:d,altSearch:a,primarySearch:p});
  assert.equal(p.calls.length,0);assert.equal(d.calls.length,0);assert.ok(a.calls.length>=1);assert.equal(st.fallback_queries,a.calls.length);assert.equal(st.webclaw_queries,undefined);
});

test('search order: the paid-search pause stops DataForSEO, not Webclaw',async()=>{
  const p=provider(50),d=dataforseo(true);
  const st=await discover({state:quiet({paid_serp_paused_until:new Date(Date.now()+3*864e5).toISOString()}),dfs:d,primarySearch:p});
  assert.ok(p.calls.length>0);assert.equal(d.calls.length,0);assert.equal(st.paid_serp_paused,true);assert.equal(st.webclaw_queries,p.calls.length);
});

test('a Webclaw search that could not run is counted as failed and retried next cycle, never marked done',async()=>{
  const nul={canSearch:()=>true,remaining:()=>4,serp:async()=>null},state=quiet({}),before=Object.keys(state.queries).length;
  const st=await discoverProspects({assets:[asset],sites:[site],state,dfs:dataforseo(false),primarySearch:nul,fetchImpl:page,perAsset:1,linkGapCalls:0,neighborPages:0,hnQueries:0});
  assert.equal(st.queries,0);assert.ok(st.failed_queries>=1);assert.equal(Object.keys(state.queries).length,before,'the query is not burned for 45 days');
});

// ---- A whole cycle with a Webclaw key (mocked): counts only in public, the key and the queries never published ----
test('cycle: Webclaw serves the searches and publishes counts and fixed codes only; a dry run checks the key with the free balance read and never searches',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-webclaw-'));
  try{
    const run=async argv=>{
      const calls=[],fetchImpl=async(url,o={})=>{const u=new URL(String(url));calls.push({host:u.hostname,path:u.pathname,body:o.body,auth:o.headers?.Authorization});
        if(u.hostname==='api.webclaw.io'&&u.pathname==='/v1/usage')return json({credits_remaining:500,purchased_credits:0});
        if(u.hostname==='api.webclaw.io'&&u.pathname==='/v1/search')return json({results:[{title:'Plant links',url:'https://plantlinks.example/resources#top',snippet:'s',position:1},{title:'Blog',url:'https://www.leafnotes.example/blogroll',position:2}]});
        return new Response('',{status:404})};
      const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString(),SENDER_NAME:'Alex',WEBCLAW_API_KEY:KEY},
        argv,fetchImpl,write:false,useCache:false,paths:{summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')}});
      return {summary,calls};
    };
    const {summary,calls}=await run([]);
    const searches=calls.filter(c=>c.host==='api.webclaw.io'&&c.path==='/v1/search');
    assert.ok(searches.length>=1,'Webclaw ran the searches');
    assert.equal(calls.filter(c=>c.path==='/v1/usage').length,1,'the balance is read once a cycle');
    for(const c of calls.filter(c=>c.host==='api.webclaw.io'))assert.equal(c.auth,`Bearer ${KEY}`);
    assert.ok(!calls.some(c=>c.host==='api.dataforseo.com'||c.host==='api.search.brave.com'),'no other paid search');
    const pr=summary.stages.prospects;assert.equal(pr.ok,true);assert.equal(pr.result.webclaw_queries,searches.length);
    const wc=summary.spend.webclaw;assert.ok(wc,'spend.webclaw is published');
    const KEYS=['credits_this_month','credits_today','monthly_cap','credits_per_search','credits_this_run','searches_this_run','plan_credits_left','balance_read','blocked','paused','stopped_cycles'];
    for(const [k,v] of Object.entries(wc)){assert.ok(KEYS.includes(k),k);assert.ok(typeof v==='number'||(k==='balance_read'&&v===false)||((k==='blocked'||k==='paused')&&/^[a-z_]+$/.test(v)),`${k}: ${v}`)}
    assert.equal(wc.credits_today,10*searches.length);
    assert.equal(wc.searches_this_run,searches.length);assert.equal(wc.credits_this_run,10*searches.length);assert.equal(wc.credits_per_search,10);assert.equal(wc.monthly_cap,4000);
    assert.equal(wc.plan_credits_left,500-10*searches.length);
    const text=JSON.stringify(summary);
    assert.ok(!text.includes(KEY)&&!text.includes('SECRET123456'),'the key is never published');
    for(const c of searches){const q=JSON.parse(c.body).query;assert.ok(q.length>8);assert.ok(!text.includes(q)&&!text.includes(JSON.stringify(q).slice(1,-1)),'no search query is published')}
    assert.ok(!text.includes('webclaw.io'),'no published text names the host');
    assert.ok(summary.setup.some(r=>r.key==='WEBCLAW_API_KEY'&&r.done),'the setup row says the key is saved');
    assert.ok(!summary.setup.some(r=>r.key==='BRAVE_SEARCH_API_KEY'),'the Brave row is hidden while only a Webclaw key is saved');
    assert.ok(!('webclaw' in summary.capabilities.connections),'Webclaw is not a connection (a rejected key never fails the connections stage)');
    // A dry run saves no count (SPEND-1): it checks the key with the free balance read only and never searches with Webclaw,
    // however many dry runs are started, so WEBCLAW_MONTHLY_CREDITS stays a hard bound. One counts-only line gives the result.
    const strip=l=>String(l).replace(/^\d\d:\d\d:\d\d /,'');
    const check=sum=>sum.log.map(strip).filter(l=>/^webclaw: dry run key check: /.test(l));
    const dryRun=async(fetchFor,env={})=>{const calls=[];const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString(),SENDER_NAME:'Alex',WEBCLAW_API_KEY:KEY,...env},
      argv:['--dry-run'],write:false,useCache:false,paths:{summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')},
      fetchImpl:async(url,o={})=>{const u=new URL(String(url));calls.push({host:u.hostname,path:u.pathname});return u.hostname==='api.webclaw.io'?fetchFor(u.pathname):new Response('',{status:404})}});return {summary,calls}};
    const ok=await dryRun(path=>path==='/v1/usage'?json({credits_remaining:8361,purchased_credits:0}):json({results:[{url:'https://a.example/x'}]}));
    assert.equal(ok.calls.filter(c=>c.path==='/v1/search').length,0,'a dry run never searches with Webclaw');
    assert.equal(ok.calls.filter(c=>c.path==='/v1/usage').length,1,'it reads the balance once');
    assert.deepEqual(check(ok.summary),['webclaw: dry run key check: the key is accepted, 8361 plan credits left (the free balance read only; a dry run never searches with Webclaw)']);
    assert.equal(ok.summary.spend.webclaw.searches_this_run,0);assert.equal(ok.summary.spend.webclaw.credits_this_run,0);
    assert.ok(!JSON.stringify(ok.summary).includes(KEY),'the key is never published');
    const no=await dryRun(()=>json({error:'unauthorized'},401));
    assert.equal(no.calls.filter(c=>c.path==='/v1/search').length,0);
    assert.deepEqual(check(no.summary),['webclaw: dry run key check: not proven, the balance read answered HTTP 401 (a wrong key, or a key that may not read it); the first live cycle\'s search decides (the free balance read only; a dry run never searches with Webclaw)']);
    const none=await dryRun(()=>json({error:'no credits'},402));
    assert.deepEqual(check(none.summary),['webclaw: dry run key check: Webclaw stopped (no_credits) (the free balance read only; a dry run never searches with Webclaw)']);
    const down=await dryRun(()=>new Response('oops',{status:503}));
    assert.deepEqual(check(down.summary),['webclaw: dry run key check: not proven, the balance read answered HTTP 503 (the free balance read only; a dry run never searches with Webclaw)']);
    const thrown=await dryRun(()=>{throw new Error('ECONNRESET')});
    assert.deepEqual(check(thrown.summary),['webclaw: dry run key check: not proven, the balance could not be reached (the free balance read only; a dry run never searches with Webclaw)']);
    const off=await dryRun(()=>json({}),{WEBCLAW_MONTHLY_CREDITS:'0'});
    assert.equal(off.calls.filter(c=>c.host==='api.webclaw.io').length,0,'Webclaw off: nothing is sent');
    assert.deepEqual(check(off.summary),['webclaw: dry run key check: not checked, Webclaw is off (WEBCLAW_MONTHLY_CREDITS is below one search) (the free balance read only; a dry run never searches with Webclaw)']);
    const bad=await dryRun(()=>json({}),{WEBCLAW_API_KEY:'wc key with spaces'});
    assert.equal(bad.calls.filter(c=>c.host==='api.webclaw.io').length,0,'not a key: nothing is sent');
    assert.deepEqual(check(bad.summary),['webclaw: dry run key check: Webclaw stopped (not_a_key) (the free balance read only; a dry run never searches with Webclaw)']);
    // The vault cannot be opened: no read, and the line says so instead of promising a check that never runs.
    const locked=await (async()=>{const calls=[];const {summary}=await runAutopilot({env:{SENDER_NAME:'Alex',WEBCLAW_API_KEY:KEY},argv:['--dry-run'],write:false,useCache:false,
      paths:{summary:join(dir,'nosuch.json'),vault:join(dir,'nosuch-vault.json'),cache:join(dir,'crawl.json')},
      fetchImpl:async(url)=>{const u=new URL(String(url));calls.push(u.hostname);return new Response('',{status:404})}});return {summary,calls}})();
    assert.ok(!locked.calls.includes('api.webclaw.io'));
    assert.deepEqual(check(locked.summary),['webclaw: dry run key check: not checked, the vault could not be opened (the free balance read only; a dry run never searches with Webclaw)']);
  }finally{await rm(dir,{recursive:true,force:true})}
});

// ---- Review round 1 (W1*): the usage read is advisory, per-query refusals, unusable answers, counts that survive a lost vault ----
const mkw=({usage=()=>json({credits_remaining:2000,purchased_credits:0}),search=()=>json({results:[{url:'https://pub.example/a',title:'a'}]}),state={},now=()=>T,monthlyCredits=4000}={})=>{
  const seen=[],logs=[];
  const w=new WebclawSearch({apiKey:'k_abcdefghijkl',state,monthlyCredits,gapMs:0,now,log:m=>logs.push(m),fetchImpl:async(u,o)=>{const p=new URL(u).pathname;seen.push(p);return p==='/v1/usage'?usage():search(JSON.parse(o.body||'{}'))}});
  return {w,seen,logs,state};
};

test('W1API-2(b): a 401 from the balance read stops nothing; the search\'s own status decides',async()=>{
  let x=mkw({usage:()=>json({},401)});
  assert.equal(await x.w.checkBalance(),null);assert.equal(x.w.blocked,null,'not blocked by the unverified usage endpoint');assert.equal(x.w.balance,null);assert.ok(x.w.canSearch());
  assert.equal((await x.w.serp('q')).length,1,'the search runs');assert.deepEqual(x.seen,['/v1/usage','/v1/search']);
  assert.ok(x.logs.some(l=>/HTTP 401/.test(l)),'the 401 is logged');
  x=mkw({usage:()=>json({},401),search:()=>json({},401)});await x.w.checkBalance();
  assert.equal(await x.w.serp('q'),null);assert.equal(x.w.blocked,'rejected','a 401 from the search itself stops Webclaw');
  x=mkw({usage:()=>json({},402)});await x.w.checkBalance();assert.equal(x.w.blocked,'no_credits','a 402 on the balance still stops it (it can only spend less)');
});

test('W1SPE-5 + W1API-5: a 429 on the balance read stops the cycle and is honoured; no request at all inside the Retry-After wait',async()=>{
  const x=mkw({usage:()=>json({},429,{'retry-after':'3600'})});
  assert.equal(await x.w.checkBalance(),null);assert.equal(x.w.blocked,'rate_limited');assert.equal(x.state.webclaw_retry_at,new Date(T+3600e3).toISOString());
  assert.equal(await x.w.serp('q'),null);assert.deepEqual(x.seen,['/v1/usage'],'no search after the 429');
  const later=mkw({state:x.state,now:()=>T+20*60e3});
  assert.equal(later.w.waiting(),true);assert.equal(await later.w.checkBalance(),null);assert.equal(await later.w.serp('q'),null);
  assert.deepEqual(later.seen,[],'inside the wait nothing is sent, not even the balance read');
  const after=mkw({state:x.state,now:()=>T+3601e3});await after.w.checkBalance();assert.deepEqual(after.seen,['/v1/usage'],'after it, the balance is read again');
});

test('W1API-2(a): an unreadable balance is published as such; W1API-2(c) + W1INT-1: a budget that cannot search is a fixed pause code',async()=>{
  for(const usage of [()=>json({},404),()=>json({plan:'starter',used:10}),()=>json({},503),()=>{throw Error('net')}]){
    const x=mkw({usage});await x.w.checkBalance();assert.equal(x.w.balance,null);assert.equal(x.w.balanceRead,false);assert.ok(x.w.canSearch());
    assert.ok(x.logs.some(l=>/purchased credit packs are not excluded/.test(l)),'the log says the guard is off');
  }
  let x=mkw();await x.w.checkBalance();assert.equal(x.w.balanceRead,true);assert.equal(x.w.paused(),null);
  // Every credit left is a purchased pack: never spent, and said so (a code, a log line), never a silent stop.
  x=mkw({usage:()=>json({credits_remaining:4000,purchased_credits:5000})});await x.w.checkBalance();
  assert.equal(x.w.balance,0,'purchased packs stay unspent');assert.equal(x.w.canSearch(),false);assert.equal(x.w.blocked,null);assert.equal(x.w.paused(),'plan_credits');
  assert.ok(x.logs.some(l=>/purchased/.test(l)&&/never spent/.test(l)),x.logs.join('|'));
  x=mkw({state:{webclaw_usage:{'2026-11':4000}}});assert.equal(x.w.paused(),'monthly_cap');
  x=mkw({monthlyCredits:0});assert.equal(x.w.paused(),'off','a cap under one search is Webclaw switched off (W2INT-2)');
  x=mkw({state:{webclaw_retry_at:new Date(T+60e3).toISOString()}});assert.equal(x.w.paused(),'rate_limited');
  // Today's paced share used up is not a pause (it renews tomorrow); a stopped Webclaw has its blocked code instead.
  x=mkw({now:()=>Date.parse('2026-11-01T10:00:00Z'),monthlyCredits:300,state:{webclaw_days:{'2026-11-01':10},webclaw_usage:{'2026-11':10}}});assert.equal(x.w.canSearch(),false);assert.equal(x.w.paused(),null);
  x=mkw({usage:()=>json({},402)});await x.w.checkBalance();assert.equal(x.w.paused(),null);
});

test('W1API-3: one refused query (HTTP 400/413/422) never stops Webclaw; two in a cycle do; a 404 still stops it at once',async()=>{
  let x=mkw({search:b=>b.query==='bad one'?json({error:'invalid'},400):json({results:[{url:'https://pub.example/a',title:'a'}]})});
  assert.equal(await x.w.serp('bad one'),null);assert.equal(x.w.blocked,null);assert.ok(x.w.refused.has('bad one'));
  assert.equal((await x.w.serp('good one')).length,1,'the next query is searched');
  for(const st of [413,422]){x=mkw({search:()=>json({},st)});await x.w.serp('a');assert.equal(x.w.blocked,null,`${st}`);await x.w.serp('b');assert.equal(x.w.blocked,'refused',`${st}: two refusals`);assert.equal(await x.w.serp('c'),null);assert.equal(x.seen.length,2)}
  x=mkw({search:()=>json({},404)});await x.w.serp('a');assert.equal(x.w.blocked,'refused','404: the endpoint itself, so the account-level stop');assert.equal(x.w.refused.size,0);
});

test('W1API-3: a query Webclaw refuses is retried once, then never sent to it again; the searches behind it are served every cycle',async()=>{
  const state=quiet({});let bad='';const sent=[];
  const cycle=async()=>{const w=new WebclawSearch({apiKey:'k',state,gapMs:0,fetchImpl:async(u,o)=>{const q=JSON.parse(o.body).query;bad||=q;sent.push(q);
    return q===bad?json({error:'invalid query'},400):json({results:[{url:`https://pub${sent.length}.example/links`,title:'t'}]})}});
    return discover({state,dfs:dataforseo(false),primarySearch:w})};
  const c1=await cycle();
  assert.ok(sent.length>=2,'the other queries were searched');assert.equal(c1.refused_queries,1);assert.ok(!c1.failed_queries,'a refusal is not a provider error');
  const key=Object.keys(state.queries).find(k=>k.endsWith('|'+bad));assert.equal(key,undefined,'not burned after one refusal');
  sent.length=0;const c2=await cycle();
  assert.equal(sent[0],bad,'retried first next cycle');assert.equal(c2.refused_queries,1);
  // W2E2E-2: with no other provider to run it, it is never marked searched (no provider ran it), but Webclaw never gets it again.
  assert.ok(!Object.keys(state.queries).some(k=>k.endsWith('|'+bad)),'not on cooldown: nobody ran it');
  assert.equal(Object.entries(state.search_refused).find(([k])=>k.endsWith('|'+bad))?.[1],2,'refused twice');
  sent.length=0;await cycle();assert.ok(!sent.includes(bad),'not sent again');
});

test('W1E2E-1: a 2xx answer with 3+ results and none usable is a bad answer (null, Webclaw stopped), never an empty search; `link` is read too',async()=>{
  const wrapped=Array.from({length:10},(_,i)=>({title:`t${i}`,url:`https://www.google.com/url?q=https://pub${i}.example/`,position:i+1}));
  let x=mkw({search:()=>json({results:wrapped})});
  assert.equal(await x.w.serp('q'),null,'retried next cycle, not marked done');assert.equal(x.w.blocked,'bad_response');
  x=mkw({search:()=>json({results:[{title:'a',link:'https://pub.example/links',snippet:'s',position:1},{title:'b',link:'https://two.example/x',position:2},{title:'c',link:'https://three.example/y',position:3}]})});
  const r=await x.w.serp('q');assert.equal(r.length,3,'results keyed `link` (the OSS client\'s field) are used');assert.equal(r[0].url,'https://pub.example/links');assert.equal(x.w.blocked,null);
  x=mkw({search:()=>json({results:[{title:'g',url:'https://www.google.com/search?q=x'}]})});assert.deepEqual(await x.w.serp('q'),[],'one or two unusable results are a real (empty) answer');
});

test('W1E2E-2 + W1SPE-2 + W2SPE-3: a batch Webclaw stopped partway counts only what it sent; the searches it did not answer go to DataForSEO, which alone feeds the breaker',async()=>{
  const state=quiet({});let n=0;
  const w=new WebclawSearch({apiKey:'k',state,gapMs:0,fetchImpl:async()=>{n++;return json({},429)}});
  const d=dataforseo(true);
  const st=await discover({state,dfs:d,primarySearch:w});
  assert.equal(n,1,'one request sent');assert.equal(w.blocked,'rate_limited');
  assert.ok(!st.webclaw_queries,'no Webclaw search returned a result');assert.ok(!st.failed_queries,'the sent search that stopped Webclaw went to DataForSEO too (W2SPE-3)');
  assert.ok(d.calls.length>=2,`DataForSEO served the unsent ones (${d.calls.length})`);assert.equal(st.queries,d.calls.length);
  assert.equal(st.paid_queries,d.calls.length,'DataForSEO searches counted by provider');
  const {recordDiscovery}=await import('../../scripts/autopilot/health.mjs');
  assert.equal(recordDiscovery({},{stages:{prospects:{ok:true,result:st}}}).paid_queries,d.calls.length);
});

test('W1SPE-4: while paid search is paused, the candidates Webclaw finds are not sized by a paid DataForSEO lookup',async()=>{
  const go=async paused=>{let traffic=0;const d={...dataforseo(true),domainTraffic:async()=>{traffic++;return {}}};
    const p={calls:[],canSearch:()=>true,remaining:()=>4,serp:async q=>{p.calls.push(q);return [{url:`https://indiegarden${p.calls.length}.example/resources/`,domain:`indiegarden${p.calls.length}.example`,title:'Houseplant resources',rank:1}]}};
    const st=await discover({state:quiet(paused?{paid_serp_paused_until:new Date(Date.now()+3*864e5).toISOString()}:{}),dfs:d,primarySearch:p});
    return {traffic,st}};
  const on=await go(true);assert.ok(on.st.candidates>=1,'the candidates are still admitted');assert.equal(on.traffic,0,'no paid lookup during the pause');
  const off=await go(false);assert.ok(off.traffic>=1,'outside a pause they are sized as before');
});

test('W1SPE-1 + W1PRI-2: the month\'s and today\'s counts carry over from the last published summary, so a lost or new vault never restarts the cap',()=>{
  const at=new Date(T-3600e3).toISOString();
  let x=mkw();x.w.carry({credits_this_month:3990,credits_today:120},at);
  assert.equal(x.w.used(),3990);assert.equal(x.w.usedToday(),120);assert.equal(x.w.remaining(),1,'only what the cap leaves');
  x=mkw({state:{webclaw_usage:{'2026-11':500},webclaw_days:{'2026-11-30':50}}});x.w.carry({credits_this_month:200,credits_today:20},at);
  assert.equal(x.w.used(),500,'never lowered');assert.equal(x.w.usedToday(),50);
  x=mkw();x.w.carry({credits_this_month:300},new Date(T-2*86400e3).toISOString());assert.equal(x.w.used(),300);assert.equal(x.w.usedToday(),0,'an earlier day: the month only');
  x=mkw();x.w.carry({credits_this_month:300},at);assert.equal(x.w.usedToday(),300,'no daily count published: the month\'s is taken as today\'s (fewer searches, never more)');
  x=mkw();x.w.carry({credits_this_month:3000},'2026-10-31T23:00:00Z');assert.equal(x.w.used(),0,'last month\'s summary does not count');
  for(const bad of [null,{},{credits_this_month:'x'},{credits_this_month:-5}]){x=mkw();x.w.carry(bad,at);assert.equal(x.w.used(),0)}
});

test('W1SPE-1 + W1PRI-2 (cycle): a fresh vault starts from the published month count, not from zero',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-webclaw-carry-'));
  try{
    const now=new Date().toISOString();
    await writeFile(join(dir,'autopilot.json'),JSON.stringify({generated_at:now,spend:{webclaw:{credits_this_month:4000,monthly_cap:4000,credits_today:130},brave:{requests_this_month:900,monthly_cap:900}}}));
    const calls=[],fetchImpl=async(url,o={})=>{const u=new URL(String(url));calls.push(u.hostname+u.pathname);
      if(u.hostname==='api.webclaw.io'&&u.pathname==='/v1/usage')return json({credits_remaining:900,purchased_credits:0});
      if(u.hostname==='api.webclaw.io')return json({results:[{title:'x',url:'https://pub.example/a'}]});
      if(u.hostname==='api.search.brave.com')return json({web:{results:[]}});
      return new Response('',{status:404})};
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString(),SENDER_NAME:'Alex',WEBCLAW_API_KEY:KEY,BRAVE_SEARCH_API_KEY:'brave_key_123456'},
      argv:[],fetchImpl,write:false,useCache:false,paths:{summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')}});
    assert.ok(!calls.includes('api.webclaw.io/v1/search'),'the cap was already used: no Webclaw search');
    assert.ok(!calls.some(c=>c.startsWith('api.search.brave.com')),'Brave\'s month is used up too');
    assert.equal(summary.spend.webclaw.credits_this_month,4000);assert.equal(summary.spend.webclaw.paused,'monthly_cap');
    assert.equal(summary.spend.brave.requests_this_month,900);
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('W1PRI-1 (engine backstop): a vault key or GitHub token saved as the Webclaw key is never sent to Webclaw',async()=>{
  for(const k of ['k'.repeat(24),'github_pat_11ABCDEFG0123456789_abcdefghijklmnop','ghp_abcdefghijklmnopqrstuvwxyz0123456789','0123456789abcdef0123456789abcdef0123456789abcdef']){
    const dir=await mkdtemp(join(tmpdir(),'lf-webclaw-key-'));
    try{
      const calls=[],fetchImpl=async url=>{const u=new URL(String(url));calls.push(u.hostname);return new Response('',{status:404})};
      const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString(),SENDER_NAME:'Alex',WEBCLAW_API_KEY:`Bearer ${k}`},
        argv:[],fetchImpl,write:false,useCache:false,paths:{summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')}});
      assert.ok(!calls.includes('api.webclaw.io'),`${k.slice(0,6)}: nothing sent to Webclaw`);
      assert.equal(summary.spend.webclaw.blocked,'not_a_key');assert.ok(!JSON.stringify(summary).includes(k),'and the value is never published');
    }finally{await rm(dir,{recursive:true,force:true})}
  }
});

test('maxSearches bounds one run\'s searches below every other limit',async()=>{
  const {w,seen}=(()=>{const seen=[];const w=new WebclawSearch({apiKey:'k_abcdefghijkl',state:{},monthlyCredits:4000,maxSearches:2,gapMs:0,now:()=>T,
    fetchImpl:async(u)=>{seen.push(new URL(u).pathname);return json({results:[{url:'https://a.example/x'},{url:'https://b.example/y'},{url:'https://b.example/y'}]})}});return {w,seen}})();
  assert.equal(w.remaining(),2);
  assert.equal((await w.serp('a')).length,2);assert.equal((await w.serp('b')).length,2);
  assert.equal(await w.serp('c'),null,'the third search is never sent');assert.equal(seen.length,2);
  assert.equal(w.remaining(),0);assert.equal(w.blocked,null,'a run limit is not a stop');
  const u=new WebclawSearch({apiKey:'k_abcdefghijkl',state:{},monthlyCredits:4000,gapMs:0,now:()=>T,fetchImpl:async()=>json({})});
  assert.equal(u.maxSearches,Infinity,'no run limit unless one is given');
  for(const v of [0,-3,NaN,'x',null])assert.equal(new WebclawSearch({apiKey:'k_abcdefghijkl',state:{},maxSearches:v}).maxSearches,0,`maxSearches ${String(v)} means none, never no limit`);
});

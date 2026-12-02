// Webclaw, the preferred prospect search provider (scripts/autopilot/search.mjs). Every request here goes to a mocked fetch:
// no test ever calls Webclaw, and the first real request is the owner's next normal (not dry) cycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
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
  assert.equal(new WebclawSearch({apiKey:'k',state:{},monthlyCredits:25,now:()=>T}).remaining(),2);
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
  ({w}=mk(()=>json({},401)));assert.equal(await w.checkBalance(),null);assert.equal(w.blocked,'rejected');assert.equal(w.remaining(),0);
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
  for(const [st,code] of [[401,'rejected'],[403,'not_allowed'],[402,'no_credits'],[400,'refused']]){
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
test('cycle: Webclaw serves the searches, publishes counts and fixed codes only, and is never used in a dry run',async()=>{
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
    const KEYS=['credits_this_month','monthly_cap','credits_per_search','credits_this_run','searches_this_run','plan_credits_left','blocked'];
    for(const [k,v] of Object.entries(wc)){assert.ok(KEYS.includes(k),k);assert.ok(typeof v==='number'||(k==='blocked'&&/^[a-z_]+$/.test(v)),`${k}: ${v}`)}
    assert.equal(wc.searches_this_run,searches.length);assert.equal(wc.credits_this_run,10*searches.length);assert.equal(wc.credits_per_search,10);assert.equal(wc.monthly_cap,4000);
    assert.equal(wc.plan_credits_left,500-10*searches.length);
    const text=JSON.stringify(summary);
    assert.ok(!text.includes(KEY)&&!text.includes('SECRET123456'),'the key is never published');
    for(const c of searches){const q=JSON.parse(c.body).query;assert.ok(q.length>8);assert.ok(!text.includes(q)&&!text.includes(JSON.stringify(q).slice(1,-1)),'no search query is published')}
    assert.ok(!text.includes('webclaw.io'),'no published text names the host');
    assert.ok(summary.setup.some(r=>r.key==='WEBCLAW_API_KEY'&&r.done),'the setup row says the key is saved');
    assert.ok(!summary.setup.some(r=>r.key==='BRAVE_SEARCH_API_KEY'),'the Brave row is hidden while only a Webclaw key is saved');
    assert.ok(!('webclaw' in summary.capabilities.connections),'Webclaw is not a connection (a rejected key never fails the connections stage)');
    const dry=await run(['--dry-run']);
    assert.ok(!dry.calls.some(c=>c.host==='api.webclaw.io'),'a dry run never calls Webclaw');
    assert.equal(dry.summary.spend.webclaw,undefined);assert.ok(dry.summary.log.some(l=>/webclaw: not used in a dry run/.test(l)));
  }finally{await rm(dir,{recursive:true,force:true})}
});

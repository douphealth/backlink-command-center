// Webclaw review round 2 (W2*): the cap over any billing month, keys no HTTP header can carry, answers cut off mid-body, a cap
// under one search, the job that stopped Webclaw, refused and repeated queries, cycles that never published, and the owner-facing
// texts. Every request goes to a mocked fetch: no test ever calls Webclaw.
import test from 'node:test';
import assert from 'node:assert/strict';
import {WebclawSearch,BraveSearch,WEBCLAW_CREDITS_PER_SEARCH} from '../../scripts/autopilot/search.mjs';
import {diagnose} from '../../scripts/autopilot/health.mjs';

const json=(o,status=200,headers={})=>new Response(typeof o==='string'?o:JSON.stringify(o),{status,headers:{'content-type':'application/json',...headers}});
const T=Date.parse('2026-12-02T12:00:00Z');
const RESULT={results:[{url:'https://pub.example/a',title:'a'}]};

// ---- W2API-1 + W2SPE-2: WEBCLAW_MONTHLY_CREDITS holds over any 31 days in a row, so over any billing month ----
// A plan's monthly credits run per billing month, from the subscription date; the cap was counted per UTC calendar month and the
// pacing crammed a month's unused budget into its last days. Simulated with the balance unreadable (GET /v1/usage 404, as with the
// published SDK), 6 cycles a day of up to 24 searches: demand always above the paced share.
const DAY=864e5,iso=t=>new Date(t).toISOString().slice(0,10);
const simulate=async({start,end,cap=4000,cpd=6,spc=24,off=()=>false})=>{
  const state={},perDay={};
  const fetchImpl=async u=>new URL(u).pathname==='/v1/usage'?json({error:'not found'},404):json(RESULT);
  for(let t=Date.parse(start+'T00:00:00Z');t<=Date.parse(end+'T00:00:00Z');t+=DAY){const day=iso(t);perDay[day]=0;if(off(day))continue;
    for(let c=0;c<cpd;c++){const now=t+(1+c*4)*3600e3;
      const w=new WebclawSearch({apiKey:'wc_test_key_123456',state,monthlyCredits:cap,gapMs:0,now:()=>now,fetchImpl});
      await w.checkBalance();for(let n=0;n<spc&&w.canSearch();n++)await w.serp('q'+n);
      perDay[day]+=w.credits}}
  return perDay;
};
const between=(perDay,from,to)=>Object.entries(perDay).filter(([d])=>d>=from&&d<=to).reduce((s,[,v])=>s+v,0);
const maxWindow=(perDay,len=31)=>Math.max(...Object.keys(perDay).map(d=>between(perDay,d,iso(Date.parse(d)+(len-1)*DAY)))); // every window of len days

test('W2API-1: a key saved mid-month never lets one billing month take more than WEBCLAW_MONTHLY_CREDITS',async()=>{
  const d=await simulate({start:'2026-12-15',end:'2027-02-14'});
  assert.ok(between(d,'2026-12-15','2027-01-14')<=4000,`billing month Dec 15 - Jan 14: ${between(d,'2026-12-15','2027-01-14')} credits`);
  assert.ok(between(d,'2027-01-15','2027-02-14')<=4000,`billing month Jan 15 - Feb 14: ${between(d,'2027-01-15','2027-02-14')}`);
  assert.ok(maxWindow(d)<=4000,`any 31 days: ${maxWindow(d)}`);
  for(const m of ['2026-12','2027-01'])assert.ok(between(d,m+'-01',m+'-31')<=4000,`calendar month ${m}`);
  // OPERATIONS' advice for a small plan: the cap set to the plan's own figure keeps the billing month inside the plan.
  const small=await simulate({start:'2026-12-15',end:'2027-01-14',cap:2000});
  assert.ok(between(small,'2026-12-15','2027-01-14')<=2000,`plan 2,000: ${between(small,'2026-12-15','2027-01-14')}`);
});

test('W2SPE-2: unused days are never crammed into the month\'s end; any 31 days stay within the cap and every day keeps searching',async()=>{
  const d=await simulate({start:'2026-12-20',end:'2027-01-31'});
  assert.ok(maxWindow(d)<=4000,`largest 31-day window: ${maxWindow(d)}`);
  const steady=Math.ceil(4000/31);
  for(const [day,v] of Object.entries(d))assert.ok(v<=steady,`${day}: ${v} credits, above the steady ${steady} a day`);
  for(let t=Date.parse('2027-01-01');t<=Date.parse('2027-01-31');t+=DAY)assert.ok(d[iso(t)]>0,`${iso(t)} still searches (no drought after a late start)`);
  // A stretch without Webclaw (a rejected key fixed days later) is given up, not spent at the month's end.
  const gap=await simulate({start:'2026-12-01',end:'2026-12-31',off:day=>day>='2026-12-05'&&day<='2026-12-20'});
  assert.ok(Math.max(...Object.values(gap))<=steady,`after the gap: ${Math.max(...Object.values(gap))} a day`);
  // A cap under one search a day (200 a month) still searches, one search a day once enough is left, and stays within any 31 days.
  const tiny=await simulate({start:'2026-12-01',end:'2027-01-31',cap:200});
  assert.ok(between(tiny,'2026-12-01','2026-12-31')>=150,`December: ${between(tiny,'2026-12-01','2026-12-31')}`);assert.ok(maxWindow(tiny)<=200,`any 31 days: ${maxWindow(tiny)}`);
  assert.ok(Math.max(...Object.values(tiny))<=10,'at most one search a day');
});

test('W2API-1 (control): in steady state a 31-day month still gets about the whole cap',async()=>{
  const d=await simulate({start:'2026-11-01',end:'2027-01-31',cpd:4});
  for(const m of ['2026-12','2027-01']){const v=between(d,m+'-01',m+'-31');assert.ok(v<=4000&&v>=3800,`${m}: ${v}`)}
  assert.ok(maxWindow(d)<=4000,`any 31 days: ${maxWindow(d)}`);
});

test('W2API-1: the 31-day count survives a fresh vault through the carried month count',()=>{
  // Late November spent 3,000 (the old pacing's month-end catch-up); on Dec 20 a new vault holds no December day counts, but the
  // published month count (carried) is 900. The days of this month in the window count at least that, so only 100 credits are left.
  const state={webclaw_days:{'2026-11-21':1500,'2026-11-30':1500}};
  const w=new WebclawSearch({apiKey:'k',state,monthlyCredits:4000,gapMs:0,now:()=>Date.parse('2026-12-20T12:00:00Z')});
  w.carry({credits_this_month:900,credits_today:0},'2026-12-19T11:00:00Z');
  assert.equal(w.usedWindow(),3000+900,'November\'s days in the window plus the carried month');
  assert.equal(w.remaining(),Math.floor((4000-3900)/WEBCLAW_CREDITS_PER_SEARCH),'only what the 31 days leave');
  assert.ok(w.dailyAllowance()/WEBCLAW_CREDITS_PER_SEARCH>w.remaining(),'the window binds, not the day');
});

// ---- W2API-2: a key with a character no HTTP header may carry is not a key: nothing is sent, and it is said so ----
test('W2API-2: a key with an invisible character or a typographic dash is stopped as not_a_key before any request',async()=>{
  for(const key of ['wc_live_abcdefghij​','wc–live_abcdefghij','wc_live_abc•defghij','wc_live abcdefghij']){
    let n=0;const logs=[];
    const w=new WebclawSearch({apiKey:key,state:{},gapMs:0,now:()=>T,log:m=>logs.push(m),fetchImpl:async()=>{n++;return json(RESULT)}});
    assert.equal(w.blocked,'not_a_key',JSON.stringify(key));assert.equal(w.remaining(),0);
    assert.equal(await w.checkBalance(),null);assert.equal(await w.serp('q'),null);assert.equal(n,0,'nothing sent');
    assert.ok(logs.some(l=>/not a Webclaw key|character no API key has/.test(l)),logs.join('|'));assert.ok(!logs.join('').includes('abcdefghij'),'the key is never logged');
    assert.equal(w.trouble(),0);
  }
  assert.equal(new WebclawSearch({apiKey:'wc_live_abcdefghij',state:{}}).blocked,null,'a printable ASCII key is fine');
  const a=diagnose({capabilities:{verifier:{ready:true}},funnel:{ready:30},spend:{webclaw:{blocked:'not_a_key'}}}).find(x=>x.code==='webclaw_rejected');
  assert.match(a.message,/character no API key has/);assert.match(a.message,/nothing was sent to Webclaw/);
});

// ---- W2API-3: an answer cut off mid-body is a network failure (tried once more), not a changed API ----
const cut=()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"results":[{"url":"https://pub.ex'));c.error(new DOMException('The operation was aborted due to timeout','TimeoutError'))}}),
  {status:200,headers:{'content-type':'application/json'}});
test('W2API-3: a 2xx body that cannot be read to the end counts like a failed request, never as bad_response',async()=>{
  let n=0;const logs=[];
  const w=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,log:m=>logs.push(m),fetchImpl:async()=>{n++;return cut()}});
  assert.equal(await w.serp('a'),null);assert.equal(w.blocked,null,'one cut answer does not stop Webclaw');
  assert.ok(logs.some(l=>/could not be reached/.test(l)),logs.join('|'));
  assert.equal(await w.serp('b'),null);assert.equal(w.blocked,'unavailable','the second in a cycle does');assert.equal(n,2);
  assert.equal(w.trouble(),0,'never counted toward webclaw_format');
  let k=0;const mixed=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,fetchImpl:async()=>(++k===1?cut():json(RESULT))});
  assert.equal(await mixed.serp('a'),null);assert.equal((await mixed.serp('b')).length,1,'the next search runs');assert.equal(mixed.blocked,null);
  // A body read in full that is not JSON, or has no result list, is still an unexpected answer.
  const bad=new WebclawSearch({apiKey:'k',state:{},gapMs:0,now:()=>T,fetchImpl:async()=>json('not json')});await bad.serp('a');assert.equal(bad.blocked,'bad_response');
});

// ---- W2INT-2: a cap under one search turns Webclaw off: said so, and nothing is sent ----
test('W2INT-2: WEBCLAW_MONTHLY_CREDITS under one search is "off": no balance read, and no note that it resumes next month',async()=>{
  for(const cap of [0,5,9]){
    let n=0;const w=new WebclawSearch({apiKey:'k_abcdefghij',state:{},monthlyCredits:cap,gapMs:0,now:()=>Date.parse('2027-01-01T00:05:00Z'),fetchImpl:async()=>{n++;return json({credits_remaining:900})}});
    assert.equal(w.paused(),'off',`${cap}`);assert.equal(await w.checkBalance(),null);assert.equal(await w.serp('q'),null);assert.equal(n,0,`${cap}: nothing sent, not even the balance read`);
  }
  assert.equal(new WebclawSearch({apiKey:'k',state:{},monthlyCredits:10,now:()=>T}).paused(),null,'one search of credit is on');
  const a=diagnose({capabilities:{verifier:{ready:true}},funnel:{ready:30},spend:{webclaw:{credits_this_month:0,monthly_cap:0,paused:'off'}}}).find(x=>x.code==='webclaw_paused');
  assert.equal(a.level,'info');assert.match(a.message,/below one search/);assert.doesNotMatch(a.message,/resume next month/);
});

// ---- W2INT-1: the paid-search breaker pauses DataForSEO only; while Webclaw searches, the texts say so ----
const breaker={capabilities:{verifier:{ready:true}},funnel:{ready:30},signals:{now:'2026-12-02T12:00:00Z',paid_discovery:{dead:true,cycles:3,queries:24,spend_usd:0.15,paused_until:'2026-12-05T12:00:00.000Z'}}};
test('W2INT-1: paid_discovery_dead names DataForSEO and says Webclaw keeps searching while it can; unchanged without Webclaw',()=>{
  const go=webclaw=>diagnose({...breaker,spend:webclaw?{webclaw}:{}}).find(x=>x.code==='paid_discovery_dead');
  const on=go({credits_this_month:400,monthly_cap:4000});
  assert.match(on.message,/^DataForSEO searches in the last 3 cycles \(24 queries, 0\.15 USD\) found 0 new sites, so DataForSEO searches are paused until 2026-12-05 12:00 UTC; Webclaw searches and the free sources continue\./);
  assert.doesNotMatch(on.message,/paid search is paused/);assert.match(on.fix,/DataForSEO searches resume by themselves after the pause/);
  for(const w of [null,{blocked:'rejected'},{paused:'monthly_cap'},{paused:'off'}]){const a=go(w);
    assert.match(a.message,/found 0 new sites, so paid search is paused until 2026-12-05 12:00 UTC; free sources continue/,JSON.stringify(w));assert.doesNotMatch(a.message,/Webclaw/)}
});

// ---- W2INT-4 + W2API-2 + W2INT-2 (dashboard) ----
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
test('W2INT-4: the to-do title for webclaw_rejected is true whether Webclaw refused the key or nothing was sent',()=>{
  for(const blocked of ['rejected','not_allowed','not_a_key']){
    const s={generated_at:new Date().toISOString(),spend:{webclaw:{blocked}},attention:diagnose({capabilities:{verifier:{ready:true}},funnel:{ready:30},spend:{webclaw:{blocked}}})};
    const item=view.todoItems(s,{now:Date.now()}).items.find(t=>t.key==='alert:webclaw_rejected');assert.ok(item,blocked);
    assert.doesNotMatch(item.title,/refused/,`${blocked}: ${item.title}`);assert.match(item.title,/Webclaw API key/);
  }
});
test('W2API-2: the Settings form refuses a Webclaw key with a character no API key has; nothing is saved',()=>{
  for(const v of ['wc_live_abcdefghij​','wc–live_abcdefghij','“wc_live_abcdefghij”','wc_live_abcédefghij'])
    assert.match(view.apiKeyProblem('WEBCLAW_API_KEY',v),/Nothing was saved/,JSON.stringify(v));
  assert.equal(view.apiKeyProblem('WEBCLAW_API_KEY','wc_live_abcdefghij'),'');assert.equal(view.apiKeyProblem('WEBCLAW_API_KEY','Bearer wc_live_abc-def.ghi~jk'),'');
});
test('W2INT-2: the engine room says Webclaw is off when its cap is under one search',()=>{
  const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(u,l)=>`<a href="${escapeHTML(u)}">${escapeHTML(l||u)}</a>`,niceTime:t=>String(t||''),statusTag:s=>escapeHTML(s),
    panel:(t,sub,body)=>`<section><h2>${escapeHTML(t)}</h2>${body}</section>`,table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>escapeHTML(t)};
  const html=view.engineRoom({setup:[],capabilities:{},stages:{},attention:[],funnel:{},outreach:{},spend:{today_usd:0,month_usd:0,daily_cap_usd:1,monthly_cap_usd:10,webclaw:{credits_this_month:0,monthly_cap:0,credits_per_search:10,paused:'off'}}},h,{now:Date.now()});
  assert.match(html,/paused: off \(WEBCLAW_MONTHLY_CREDITS is below one search\)/);assert.doesNotMatch(html,/plan balance not readable/);
});

// ---- W2INT-5: balance_read:false only when a balance read was sent and could not be read ----
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
const KEY='wc_live_SECRET123456';
const cycle=async({env={},vault=null,summary=null,usage=()=>json({},404)}={})=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-webclaw-r2-'));
  try{
    if(vault)await writeFile(join(dir,'vault.json'),JSON.stringify(vault));
    if(summary)await writeFile(join(dir,'autopilot.json'),JSON.stringify(summary));
    const calls=[],fetchImpl=async(url,o={})=>{const u=new URL(String(url));calls.push(u.hostname+u.pathname);
      if(u.hostname==='api.webclaw.io'&&u.pathname==='/v1/usage')return usage();
      if(u.hostname==='api.webclaw.io')return json({results:[{title:'x',url:'https://pub.example/a'}]});
      return new Response('',{status:404})};
    const {summary:s}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),SENDER_NAME:'Alex',WEBCLAW_API_KEY:KEY,...(vault?{}:{LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString()}),...env},
      argv:[],fetchImpl,write:false,useCache:false,paths:{summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')}});
    return {summary:s,calls};
  }finally{await rm(dir,{recursive:true,force:true})}
};
test('W2INT-5: a cycle that never sent the balance read publishes no balance_read (locked vault, not a key, a rate-limit wait)',async()=>{
  const locked=await cycle({vault:{alg:'AES-256-GCM',iv:'AAAA',tag:'AAAA',ct:'AAAA',sealed_at:new Date().toISOString()}});
  assert.ok(!locked.calls.some(c=>c.startsWith('api.webclaw.io')),'a locked vault sends nothing to Webclaw');
  assert.equal(locked.summary.spend.webclaw.balance_read,undefined,'nothing was read, so nothing is said about it');
  const notKey=await cycle({env:{WEBCLAW_API_KEY:'wc_live_abcdefghij​'}});
  assert.ok(!notKey.calls.some(c=>c.startsWith('api.webclaw.io')));assert.equal(notKey.summary.spend.webclaw.blocked,'not_a_key');assert.equal(notKey.summary.spend.webclaw.balance_read,undefined);
  const read=await cycle();assert.equal(read.summary.spend.webclaw.balance_read,false,'a read that was sent and failed is still published');
  let n=0;const wait=new WebclawSearch({apiKey:'k',state:{webclaw_retry_at:new Date(T+600e3).toISOString()},now:()=>T,fetchImpl:async()=>{n++;return json({},404)}});
  await wait.checkBalance();assert.equal(n,0);assert.equal(wait.balanceTried,false,'inside a Retry-After wait no read is sent, so none is reported');
});

// ---- The search order in discoverProspects (W2SPE-3, W2E2E-2, W2E2E-3) ----
import {discoverProspects,pickQueries} from '../../scripts/autopilot/prospect.mjs';
const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
const assetA={site:site.domain,url:'https://plantastichaven.com/plant-care-plan/',title:'Houseplant Care Plan Generator',h1:'Houseplant Care Plan Generator',type:'interactive_tool',terms:['houseplant','care','watering']};
const MENTION='"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com';
const page=async()=>new Response('<p>home</p>',{headers:{'content-type':'text/html'}});
const dfsMock=(funded=true)=>{const calls=[];return {calls,enabled:true,canSpend:()=>funded,affordable:()=>funded?4:0,serp:async q=>{calls.push(q);return []},domainTraffic:async()=>({})}};
const discover=o=>discoverProspects({assets:[assetA],sites:[site],fetchImpl:page,perAsset:3,linkGapCalls:0,neighborPages:0,hnQueries:0,...o});
const webclawAnswering=(state,answer)=>{const sent=[];
  const w=new WebclawSearch({apiKey:'k_abcdefghij',state,gapMs:0,fetchImpl:async(u,o)=>{if(new URL(u).pathname==='/v1/usage')return json({},404);const q=JSON.parse(o.body).query;sent.push(q);return answer(q)}});
  return {w,sent}};

test('W2SPE-3: the search whose request stopped Webclaw goes to DataForSEO in the same cycle, so the brand mention is never sacrificed',async()=>{
  for(const [why,answer] of [['402',()=>json({},402)],['401',()=>json({},401)],['429',()=>json({},429)],['bad_response',()=>json({foo:1})],['5xx twice',()=>json({},503)],['network twice',()=>{throw Error('ECONNRESET')}]]){
    const state={};
    for(let c=1;c<=2;c++){
      const {w,sent}=webclawAnswering(state,answer),d=dfsMock(true);
      const st=await discover({state,dfs:d,primarySearch:w});
      assert.ok(sent.length>=1&&sent.length<=2,`${why}: Webclaw stopped after ${sent.length}`);
      if(c===1){assert.equal(sent[0],MENTION,`${why}: the mention went to Webclaw first`);assert.ok(d.calls.includes(MENTION),`${why}: DataForSEO ran the brand mention in the same cycle`);
        assert.ok(state.mentions_at?.[site.domain],`${why}: the mention is done`);assert.ok(!st.failed_queries,`${why}: nothing left failed (${st.failed_queries})`);assert.equal(st.queries,d.calls.length)}
      else assert.ok(!d.calls.includes(MENTION)&&!sent.includes(MENTION),`${why}: the mention is not searched again for 14 days`);
    }
  }
  // A first transient failure while Webclaw keeps searching is still retried next cycle, not handed to DataForSEO.
  let k=0;const state={},{w}=webclawAnswering(state,()=>++k===1?json({},503):json(RESULT)),d=dfsMock(true);
  const st=await discover({state,dfs:d,primarySearch:w});assert.equal(st.failed_queries,1);assert.equal(d.calls.length,0,'Webclaw served the rest');
});

test('W2E2E-2: a query Webclaw refused goes to DataForSEO (or Brave) in the same cycle, and is never marked searched unless one ran it',async()=>{
  // DataForSEO funded: Webclaw refuses the mention query (HTTP 422) only; DataForSEO runs it in the same cycle.
  let state={};let x=webclawAnswering(state,q=>q===MENTION?json({error:'invalid'},422):json(RESULT));let d=dfsMock(true);
  let st=await discover({state,dfs:d,primarySearch:x.w});
  assert.deepEqual(d.calls,[MENTION],'only the refused query went to DataForSEO');assert.equal(st.refused_queries,1);assert.ok(state.mentions_at?.[site.domain],'the mention ran');
  assert.ok(x.sent.length>=2&&x.sent.filter(q=>q===MENTION).length===1,'Webclaw served the others and got the mention once');assert.equal(x.w.blocked,null);
  // Brave as the next provider when DataForSEO cannot run it.
  state={};x=webclawAnswering(state,q=>q===MENTION?json({error:'invalid'},400):json(RESULT));
  const brave=[];const alt={calls:brave,canSearch:()=>true,remaining:()=>10,serp:async q=>{brave.push(q);return []}};
  st=await discover({state,dfs:dfsMock(false),primarySearch:x.w,altSearch:alt});assert.deepEqual(brave,[MENTION]);assert.ok(state.mentions_at?.[site.domain]);
  // No other provider: never marked searched; Webclaw tries it once more next cycle, then never again, and it waits unmarked.
  state={};const key=`${site.domain}|${MENTION}`;
  for(let c=1;c<=3;c++){x=webclawAnswering(state,q=>q===MENTION?json({error:'invalid'},422):json(RESULT));st=await discover({state,dfs:dfsMock(false),primarySearch:x.w});
    assert.equal(state.queries[key],undefined,`cycle ${c}: not marked searched`);assert.equal(x.sent.includes(MENTION),c<=2,`cycle ${c}: sent to Webclaw ${c<=2?'':'no more'}`);
    assert.ok(x.sent.length>=2,`cycle ${c}: the other searches are served`)}
  assert.equal(state.search_refused[key],2);
  // Once DataForSEO has funds again, it runs the query Webclaw will not, and the refusal count is cleared.
  x=webclawAnswering(state,()=>json(RESULT));d=dfsMock(true);await discover({state,dfs:d,primarySearch:x.w});
  assert.ok(d.calls.includes(MENTION)&&!x.sent.includes(MENTION));assert.ok(state.queries[key]);assert.equal(state.search_refused[key],undefined);
});

test('W2E2E-3: two assets of one site never search the same query in one cycle; the later asset gets its next unused query',()=>{
  const b={...assetA,url:'https://plantastichaven.com/watering-calendar/',title:'Houseplant Watering Calendar',h1:'Houseplant Watering Calendar',terms:['houseplant','watering']},
    c={...assetA,url:'https://plantastichaven.com/light-guide/',title:'Houseplant Light Guide',h1:'Houseplant Light Guide',type:'methodology',terms:['houseplant','light']};
  const jobs=pickQueries([assetA,b,c],[site],{},{perAsset:3});
  const keys=jobs.map(j=>`${j.asset.site}|${j.query}`);assert.equal(new Set(keys).size,keys.length,keys.join('\n'));
  assert.equal(jobs.length,9,'every asset still gets its full share');
  for(const a of [assetA,b,c])assert.equal(jobs.filter(j=>j.asset.url===a.url).length,3);
});

// ---- W2SPE-1 + W2PRI-1: a live cycle that never published (cancelled, failed, timed out) is counted by the next one ----
import {unpublishedCycles,LIVE_CYCLE_STEP} from '../../scripts/autopilot/unpublished.mjs';
import {workflow,step} from './workflow-yaml.mjs';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,chmodSync,mkdirSync} from 'node:fs';
const SINCE='2026-12-02T09:15:00Z';
const ghJob=(run_id,run_attempt,name,conclusion,steps=[])=>({run_id,run_attempt,name,status:'completed',conclusion,steps});
const marker=(conclusion,started_at)=>({name:LIVE_CYCLE_STEP,status:'completed',conclusion,started_at,completed_at:started_at});
const RUNS=[
  {id:900,run_attempt:2,status:'in_progress',conclusion:null,head_branch:'main',updated_at:'2026-12-02T11:00:00Z'}, // this run, attempt 2
  {id:899,run_attempt:1,status:'completed',conclusion:'cancelled',head_branch:'main',updated_at:'2026-12-02T10:05:00Z'}, // cancelled after its searches
  {id:898,run_attempt:1,status:'completed',conclusion:'success',head_branch:'main',updated_at:'2026-12-02T10:00:00Z'}, // not due (or published)
  {id:897,run_attempt:1,status:'completed',conclusion:'failure',head_branch:'main',updated_at:'2026-12-02T09:50:00Z'}, // failed before the cycle
  {id:896,run_attempt:1,status:'completed',conclusion:'cancelled',head_branch:'main',updated_at:'2026-12-02T09:00:00Z'}, // before the last published cycle
  {id:895,run_attempt:1,status:'completed',conclusion:'cancelled',head_branch:'main',updated_at:'2026-12-02T09:45:00Z'}, // a dry run
  {id:894,run_attempt:1,status:'completed',conclusion:'timed_out',head_branch:'main',updated_at:'2026-12-02T09:40:00Z'}, // timed out, publish never ran
];
const JOBS={
  900:[ghJob(900,1,'autopilot','cancelled',[marker('success','2026-12-02T10:30:00Z')]),ghJob(900,1,'publish','skipped'),ghJob(900,2,'autopilot',null,[marker('success','2026-12-02T10:50:00Z')])],
  899:[ghJob(899,1,'autopilot','cancelled',[marker('success','2026-12-02T09:40:00Z')]),ghJob(899,1,'publish','skipped')],
  897:[ghJob(897,1,'autopilot','failure',[marker('skipped',null)])],
  895:[ghJob(895,1,'autopilot','cancelled',[marker('skipped',null)])],
  894:[ghJob(894,1,'autopilot','failure',[marker('success','2026-12-02T09:20:00Z')]),ghJob(894,1,'publish','skipped')],
  896:[ghJob(896,1,'autopilot','cancelled',[marker('success','2026-12-02T08:40:00Z')])],
};
test('W2SPE-1: live cycles since the last published one that never published are counted from GitHub\'s run records',()=>{
  const asked=[];const jobs=id=>{asked.push(id);return JOBS[id]||[]};
  assert.equal(unpublishedCycles({since:SINCE,runs:RUNS,jobs,runId:900,runAttempt:2}),3,'899, 894 and this run\'s own first attempt');
  assert.deepEqual(asked.sort(),[894,895,897,899,900].sort(),'only runs that ended after the last published cycle without success (and this run\'s earlier attempts)');
  // A live cycle whose publish job succeeded is in the published counts already.
  const pub={...JOBS,899:[...JOBS[899].slice(0,1),ghJob(899,1,'publish','success')]};
  assert.equal(unpublishedCycles({since:SINCE,runs:RUNS,jobs:id=>pub[id]||[],runId:900,runAttempt:2}),2);
  assert.equal(unpublishedCycles({since:SINCE,runs:RUNS.slice(2),jobs:id=>JOBS[id]||[],runId:900,runAttempt:1}),1,'only 894 left');
  assert.equal(unpublishedCycles({since:'',runs:RUNS,jobs:id=>JOBS[id]||[],runId:900,runAttempt:1}),3,'no published cycle known: every one counts (899, 894, 896)');
});

const noShell=spawnSync('sh',['-c','exit 0']).status!==0&&'sh is not available';
test('W2SPE-1: the workflow step looks the runs up with the read-only token and passes only a number (or unknown) to the cycle',{skip:noShell},()=>{
  const ap=workflow('autopilot.yml').jobs.autopilot,at=name=>ap.steps.findIndex(x=>x.name===name),s=step(ap,LIVE_CYCLE_STEP);
  assert.ok(s,'the step exists');assert.equal(s.id,'unpublished');
  assert.equal(s.if,"steps.due.outputs.due == 'true' && !inputs.dry_run",'live cycles only: a dry run saves nothing (its Webclaw check is bounded instead) and never marks itself');
  assert.equal(at(LIVE_CYCLE_STEP)+1,at('Run Autopilot cycle'),'right before the cycle, so a run that marked itself went on to search');
  assert.deepEqual(s.env,{GH_TOKEN:'${{ github.token }}',REPO:'${{ github.repository }}'},'no secret');assert.equal(s['continue-on-error'],true);
  assert.match(s.run,/node scripts\/autopilot\/unpublished\.mjs/);
  assert.equal(step(ap,'Run Autopilot cycle').env.LINKFORGE_UNPUBLISHED_CYCLES,"${{ inputs.dry_run && '0' || steps.unpublished.outputs.count || 'unknown' }}",'a failed lookup is unknown, never 0');
  assert.ok(ap.permissions.actions==='read');
  // Run the script with a fake gh on PATH.
  const dir=mkdtempSync(join(tmpdir(),'unpub-'));
  try{
    mkdirSync(join(dir,'public/data'),{recursive:true});writeFileSync(join(dir,'public/data/autopilot.json'),JSON.stringify({generated_at:SINCE}));
    mkdirSync(join(dir,'scripts/autopilot'),{recursive:true});writeFileSync(join(dir,'scripts/autopilot/unpublished.mjs'),readFileSync('scripts/autopilot/unpublished.mjs'));
    writeFileSync(join(dir,'fixtures.json'),JSON.stringify({runs:{total_count:RUNS.length,workflow_runs:RUNS},jobs:Object.fromEntries(Object.entries(JOBS).map(([k,v])=>[k,{total_count:v.length,jobs:v}]))}));
    const fake=fail=>{writeFileSync(join(dir,'gh'),`#!/usr/bin/env node
const fs=require('fs'),a=process.argv.slice(2).join(' ');fs.appendFileSync(${JSON.stringify(join(dir,'calls'))},a+'\\n');
${fail?'process.exit(1);':''}const f=JSON.parse(fs.readFileSync(${JSON.stringify(join(dir,'fixtures.json'))},'utf8'));
const m=a.match(/actions\\/runs\\/(\\d+)\\/jobs/);process.stdout.write(JSON.stringify(m?f.jobs[m[1]]||{jobs:[]}:f.runs));`);chmodSync(join(dir,'gh'),0o755)};
    const run=fail=>{fake(fail);writeFileSync(join(dir,'out'),'');writeFileSync(join(dir,'calls'),'');
      const r=spawnSync('sh',['-c',s.run],{cwd:dir,env:{...process.env,PATH:`${dir}:${process.env.PATH}`,GH_TOKEN:'t',REPO:'o/r',GITHUB_RUN_ID:'900',GITHUB_RUN_ATTEMPT:'2',GITHUB_OUTPUT:join(dir,'out'),LINKFORGE_GH_RETRY_MS:'0'},encoding:'utf8'});
      return {r,out:readFileSync(join(dir,'out'),'utf8'),calls:readFileSync(join(dir,'calls'),'utf8')}};
    let x=run(false);assert.equal(x.r.status,0,x.r.stderr);assert.equal(x.out,'count=3\n');
    assert.match(x.calls,/^api repos\/o\/r\/actions\/workflows\/autopilot\.yml\/runs\?branch=main&per_page=100$/m);assert.match(x.calls,/actions\/runs\/899\/jobs\?filter=all&per_page=100/);
    assert.match(x.r.stdout,/3 earlier live cycles? since the last published one never published/);
    x=run(true);assert.equal(x.r.status,0,'a failed lookup never fails the step');assert.equal(x.out,'count=unknown\n');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('W2SPE-1 + W2PRI-1: a cycle after an unpublished one counts the rest of today\'s Webclaw and Brave share as spent before searching',async()=>{
  const at=new Date().toISOString(),summary={generated_at:at,spend:{webclaw:{credits_this_month:0,credits_today:0,monthly_cap:4000},brave:{requests_this_month:0,requests_today:0,monthly_cap:900}}};
  const env={BRAVE_SEARCH_API_KEY:'brave_key_123456'};
  // The first cycle runs from main's files and is cancelled before publishing: what it spent reaches no count.
  const first=await cycle({summary,env});const spent=first.calls.filter(c=>c==='api.webclaw.io/v1/search').length;assert.ok(spent>=1,'it searched');
  // Every redispatch starts from the same files; told that a live cycle went unpublished, it sends no search.
  for(const flag of ['1','3','unknown','garbage']){
    const next=await cycle({summary,env:{...env,LINKFORGE_UNPUBLISHED_CYCLES:flag}});
    assert.ok(!next.calls.includes('api.webclaw.io/v1/search'),`${flag}: no Webclaw search`);assert.ok(!next.calls.some(c=>c.startsWith('api.search.brave.com')),`${flag}: no Brave search`);
    const wc=next.summary.spend.webclaw;assert.equal(wc.searches_this_run,0);assert.ok(wc.credits_today>=10*spent,`${flag}: today counts ${wc.credits_today}, at least the ${10*spent} the cancelled cycle spent`);
    assert.equal(wc.credits_this_month,wc.credits_today);assert.ok(next.summary.log.some(l=>/webclaw: .*(never published|could not be checked).*counted as spent/.test(l)),flag);
  }
  // Nothing unpublished (or run outside GitHub Actions): searches as before.
  for(const flag of ['0',undefined]){const ok=await cycle({summary,env:flag==null?env:{...env,LINKFORGE_UNPUBLISHED_CYCLES:flag}});assert.ok(ok.calls.includes('api.webclaw.io/v1/search'),String(flag))}
});

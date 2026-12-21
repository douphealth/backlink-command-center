// Dec 2026 audit, round 2: paid-discovery backpressure and a funnel of distinct states. Offline only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {paidDiscoveryGate,holdAcquisition,backlogDays,BACKLOG_DAYS_DEFAULT} from '../../scripts/autopilot/discovery-gate.mjs';
import {diagnose} from '../../scripts/autopilot/health.mjs';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');

test('the gate holds paid discovery while delivery is blocked by a missing postal address',()=>{
  const g=paidDiscoveryGate({mode:'send',postalMissing:true,sendable:5,cap:12});
  assert.equal(g.hold,true);assert.equal(g.reason,'delivery_blocked');assert.match(g.why,/postal address/);
  assert.equal(paidDiscoveryGate({mode:'draft',postalMissing:true,sendable:5,cap:12}).hold,false,'drafts need no postal address');
});

test('the gate holds paid discovery once the queue holds 7 days of sending (production on 2026-12-09: 98 sendable at 12 a day)',()=>{
  const g=paidDiscoveryGate({mode:'send',sendable:98,cap:12});
  assert.equal(g.hold,true);assert.equal(g.reason,'backlog_full');assert.match(g.why,/98 sendable prospects already queued, 8 days at today's cap of 12/);
  assert.equal(paidDiscoveryGate({mode:'send',sendable:83,cap:12}).hold,false,'just under 7 days');
  assert.equal(paidDiscoveryGate({mode:'send',sendable:500,cap:12,days:0}).hold,false,'0 turns the backlog rule off');
  assert.equal(paidDiscoveryGate({mode:'send',sendable:500,cap:0}).hold,false,'no cap known: never held on backlog');
  assert.equal(backlogDays({}),BACKLOG_DAYS_DEFAULT);assert.equal(backlogDays({PAID_DISCOVERY_BACKLOG_DAYS:'0'}),0);
  assert.equal(backlogDays({PAID_DISCOVERY_BACKLOG_DAYS:'999'}),60);assert.equal(backlogDays({PAID_DISCOVERY_BACKLOG_DAYS:'x'}),7);
});

test('holdAcquisition closes SERP and Backlinks spend only; traffic sizing and every other method still work',async()=>{
  const calls=[];
  const dfs={enabled:true,canSpend:k=>{calls.push(k);return true},affordable:()=>9,domainTraffic:async d=>({[d[0]]:100}),release(){this.released=true},serp:async()=>{throw Error('no search while held')}};
  const held=holdAcquisition(dfs);
  assert.equal(held.canSpend('serp'),false);assert.equal(held.canSpend('backlinks'),false);assert.equal(held.affordable('serp'),0);
  assert.equal(held.canSpend('traffic'),true);assert.deepEqual(await held.domainTraffic(['a.example']),{'a.example':100});
  held.release('backlinks');assert.equal(dfs.released,true,'methods keep their own object');assert.equal(held.enabled,true);
  assert.deepEqual(calls,['traffic'],'the real budget is consulted only for what stays open');
});

test('the cycle tells the owner why paid search is held, instead of "spend cap reached"',()=>{
  const base={stages:{prospects:{ok:true,result:{queries:0},paid_held:{reason:'delivery_blocked',why:'hands-free sending is paused until the postal address is set, so the 98 sendable prospects already queued wait; paid search resumes once mail can go out'}}},
    funnel:{ready:106},outreach:{},spend:{daily_cap_usd:0.5,today_usd:0.5},capabilities:{},sender:{}};
  const a=diagnose(base);const held=a.find(x=>x.code==='paid_discovery_held');
  assert.ok(held,'held is reported');assert.match(held.fix,/postal address/);assert.equal(a.some(x=>x.code==='spend_cap'),false);
});

test('the funnel shows distinct states, each from its own count, and never invents one an older summary lacks',()=>{
  const s={funnel:{prospects_evaluated:10331,qualified:1480,contacted:161,replied:9,won:0},outreach:{sendable_now:98,verified_ready:0,retry_later:6,held_permanent:2,held_owner:0},
    backlinks:{live:9},link_impact:{observed:0}};
  assert.deepEqual(view.funnelRows(s).map(r=>[r.key,r.value]),[['evaluated',10331],['qualified',1480],['eligible',98],['verified',0],['blocked',8],['emailed',161],['replied',9],['won',0],['retained',9],['measured',0]]);
  assert.deepEqual(view.funnelRows({funnel:{prospects_evaluated:5,qualified:2,contacted:1,replied:0,won:0}}).map(r=>r.key),['evaluated','qualified','emailed','replied','won']);
  assert.deepEqual(view.funnelRows({}),[]);
  for(const r of view.funnelRows(s))assert.ok(r.means.length>10,r.key);
});

test('a whole cycle with hands-free sending paused for the postal address makes no DataForSEO search or Backlinks call, and says why',async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const {runAutopilot}=await import('../../scripts/autopilot/run.mjs'),{seal}=await import('../../scripts/autopilot/vault.mjs');
  const resp=(body,{status=200,type='text/html'}={})=>new Response(body,{status,headers:{'content-type':type}});
  const paid=[];
  const web=async url=>{const u=new URL(url);
    if(u.hostname==='api.dataforseo.com'){paid.push(u.pathname);
      if(u.pathname.endsWith('/appendix/user_data'))return resp(JSON.stringify({status_code:20000,tasks:[{status_code:20000,result:[{money:{balance:40}}]}]}),{type:'application/json'});
      return resp(JSON.stringify({status_code:20000,cost:0.002,tasks:[{status_code:20000,result:[{items:[]}]}]}),{type:'application/json'})}
    if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url></urlset>`,{type:'application/xml'});
    if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});
    return resp(`<html><head><title>Guide</title></head><body><main><h1>Guide</h1><p>${'word '.repeat(900)}</p></main></body></html>`)};
  const mailer={check:async()=>({status:'connected'}),send:async()=>{throw Error('must not send')},draft:async()=>{},close:async()=>{},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const dir=await mkdtemp(join(tmpdir(),'lf-gate-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')},KEY='k'.repeat(24);
  await writeFile(paths.vault,JSON.stringify(await seal({prospects:{}},KEY)));
  try{
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',GMAIL_APP_PASSWORD:'x',OUTREACH_MODE:'send',
      DATAFORSEO_LOGIN:'a@b.com',DATAFORSEO_PASSWORD:'p'},argv:[],fetchImpl:web,mailer,write:false,useCache:false,paths});
    assert.equal(summary.stages.prospects.ok,true);
    assert.equal(summary.stages.prospects.paid_held?.reason,'delivery_blocked');
    assert.deepEqual(paid.filter(p=>/\/serp\/|\/backlinks\//.test(p)),[],'no paid acquisition call');
    assert.ok(summary.attention.some(a=>a.code==='paid_discovery_held'));
    assert.ok(summary.log.some(l=>/paid discovery held: hands-free sending is paused/.test(l)));
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('a provider failure in the connections stage raises its own alert, not an empty "stage failed"',()=>{
  const base={stages:{connections:{ok:false,result:{dataforseo:{ok:false,status:401}}}},funnel:{},outreach:{},spend:{},capabilities:{},sender:{}};
  assert.equal(diagnose(base).some(x=>x.code==='stage_connections'),false);
  base.stages.connections={ok:false,error:'boom'};
  assert.match(diagnose(base).find(x=>x.code==='stage_connections').title||JSON.stringify(diagnose(base).find(x=>x.code==='stage_connections')),/boom/);
});

test('paidDiscoveryGate counts catch-all backlog at its daily cap and excludes failing/deindexed sites so link-gap is not starved',async()=>{
  const {outreachStatus}=await import('../../scripts/autopilot/outreach.mjs');
  // 287 sendable: 222 catch-all (capped at 3/day => 21 usable in 7d) + 30 on deindexed sites + 35 normal => 56 effective < 140.
  const open=paidDiscoveryGate({mode:'send',sendable:287,catchAllSendable:222,catchAllCap:3,siteHeldSendable:30,cap:20});
  assert.equal(open.hold,false);assert.equal(open.effective_backlog,56);
  // Once normal + usable catch-all reaches 7*20=140, backpressure engages.
  const held=paidDiscoveryGate({mode:'send',sendable:347,catchAllSendable:222,catchAllCap:3,siteHeldSendable:0,cap:20});
  assert.equal(held.hold,true);assert.equal(held.reason,'backlog_full');assert.equal(held.effective_backlog,146);
  // outreachStatus reports catch_all_sendable and site_held_sendable while preserving sendable_now + holds === ready.
  const state={prospects:{
    n:{id:'n',site:'live.example',domain:'a.example',email:'ed@a.example',status:'ready',qv:99},
    c:{id:'c',site:'live.example',domain:'b.example',email:'ed@b.example',status:'ready',qv:99,catch_all_revived_at:'2026-12-21T00:00:00Z'},
    h:{id:'h',site:'deindexed.example',domain:'c.example',email:'ed@c.example',status:'ready',qv:99},
  },suppression:{},contacted:{}};
  const st=outreachStatus(state,{limit:20,mode:'send',qualifyVersion:99,failing:new Set(['deindexed.example'])});
  assert.equal(st.sendable_now,3);assert.equal(st.normal_sendable,1);assert.equal(st.catch_all_sendable,1);assert.equal(st.site_held_sendable,1);
  assert.equal(st.sendable_now+st.retry_later+st.held_permanent+st.held_owner,st.ready);
});

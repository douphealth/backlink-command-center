// A dashboard dispatch carries every action no published run has acknowledged, not only the unsent ones: GitHub cancels a run
// waiting behind another as soon as a newer one is queued, so a second tap during a cycle used to cancel the run that carried
// the first (a Pause tapped, then "Mark sent" a minute later: the cycle ran unpaused). Replays are rejected or no-ops by tap
// time. Hacker News waits up to 20 s for Algolia (it answered in 7-12 s on 2026-12-01) inside a 3-minute share of the stage.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const {applyOwnerActions}=await import('../../scripts/autopilot/owner-actions.mjs');
const {HN_LIMITS,hnCandidates}=await import('../../scripts/autopilot/hn.mjs');

const iso=t=>new Date(t).toISOString(),T=Date.now()-36e5; // in the past: a tap time in the future is clamped to now
const pause={x:{site:'gearuptofit.com',a:'pause_site',at:iso(T)},at:iso(T),sent:true,d:'aaaa000011112222',sent_at:iso(T+2e3)};
const form={x:{id:'p1',a:'form_sent',at:iso(T+60e3)},at:iso(T+60e3),sent:false};

test('a new dispatch carries the earlier tap whose waiting run a newer one would cancel',()=>{
  const marks={'site|gearuptofit.com':pause,'p1|form_sent':form};
  assert.deepEqual(view.unsentMarks(marks).map(m=>m.x.a),['form_sent'],'only the new tap starts a dispatch');
  assert.deepEqual(view.carryMarks(marks).map(m=>m.x.a),['pause_site','form_sent'],'but the dispatch carries both, oldest first');
  // Once a run published that it applied the Pause's dispatch, the Pause is no longer carried.
  const summary={owner_actions:{recent:[{input:'aaaa000011112222'}]}};
  assert.deepEqual(view.carryMarks(marks,summary).map(m=>m.x.a),['form_sent']);
  // At most 50, the newest kept.
  const many=Object.fromEntries(Array.from({length:60},(_,i)=>[`k${i}`,{x:{id:'p'+i,a:'decided',at:iso(T+i*1e3)},at:iso(T+i*1e3),sent:false}]));
  const c=view.carryMarks(many);assert.equal(c.length,50);assert.equal(c[0].x.id,'p10');assert.equal(c.at(-1).x.id,'p59');
});

test('replaying a carried pause after a newer resume changes nothing (tap time decides)',()=>{
  const state={prospects:{},site_actions:{}};
  const sites=['gearuptofit.com'];
  applyOwnerActions(state,[{site:'gearuptofit.com',a:'pause_site',at:iso(T)}],{sites});
  applyOwnerActions(state,[{site:'gearuptofit.com',a:'resume_site',at:iso(T+5*60e3)}],{sites});
  const r=applyOwnerActions(state,[{site:'gearuptofit.com',a:'pause_site',at:iso(T)}],{sites});
  assert.ok(!Object.hasOwn(state.paused_sites||{},'gearuptofit.com'),'still resumed');
  assert.equal(r.applied,0);
});

test('Hacker News waits 20 s per search and gets at most 3 minutes of the prospects stage',async()=>{
  assert.equal(HN_LIMITS.timeout,20000);assert.equal(HN_LIMITS.budgetMs,180000);
  // A slow answer (12 s) is read, not dropped as a timeout.
  let calls=0;
  const fetchImpl=async(url,opts)=>{calls++;await new Promise((res,rej)=>{const t=setTimeout(res,30);opts?.signal?.addEventListener?.('abort',()=>{clearTimeout(t);rej(Object.assign(new Error('aborted'),{name:'AbortError'}))})});
    return new Response(JSON.stringify({hits:[]}),{status:200,headers:{'content-type':'application/json'}})};
  const sites=[{domain:'gearuptofit.com',topic:'fitness'}],assets=[{site:'gearuptofit.com',url:'https://gearuptofit.com/a/',title:'Best running shoes for flat feet',h1:'Running shoes for flat feet'}];
  const r=await hnCandidates({state:{},sites,assets,fetchImpl,admit:()=>true,queued:[],maxQueries:2,maxCandidates:10,deadline:Date.now()+60e3});
  assert.equal(r.stats.timeouts||0,0);assert.ok(calls>=1);
});

// v8 wave-2 review fix F8: a won page is read once per re-check period, not twice (checkLinks at 14 d and the ledger re-check at
// 14 d +/- 1 d). A fake clock runs daily cycles the way run.mjs does (link_checks, then backlink_recheck); no network.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
const Real=Date;let fake=Real.parse('2026-12-01T12:00:00Z');
globalThis.Date=class extends Real{constructor(...a){a.length?super(...a):super(fake)}static now(){return fake}};
after(()=>{globalThis.Date=Real});
const {checkLinks,linkCheckSoon}=await import('../../scripts/autopilot/outreach.mjs');
const {recheckLedger}=await import('../../scripts/autopilot/backlinks.mjs');
const DAY=864e5,A='gearuptofit.com',T=`https://${A}/tool/`,iso=t=>new Real(t).toISOString();
const page=(link=true)=>new Response(`<html><head><title>P</title></head><body><main><article><h1>P</h1><p>${'Words. '.repeat(80)}${link?`<a href="${T}">tool</a>`:''}</p></article></main></body></html>`,{status:200,headers:{'content-type':'text/html'}});
const wonState=(src,t)=>({prospects:{w:{id:'w',site:A,domain:new URL(src).hostname,status:'won',page_url:src,found_at:iso(t-90*DAY),history:[{type:'initial',at:iso(t-90*DAY),mode:'send'}],
  won:{target:T,anchor:'tool',rel:'follow',found_at:iso(t-60*DAY),checked_at:iso(t-15*DAY)}}}});
/** One cycle as run.mjs runs it: link checks, then the ledger re-check of what they did not read (and will not read within 2 days). */
async function runCycle(state,reads,link=true){
  const read=new Set(),f=who=>async u=>{reads.push({who,at:fake});return page(link)};
  await checkLinks({state,ourDomains:[A],fetchImpl:f('checkLinks'),read});
  await recheckLedger({state,fetchImpl:f('recheckLedger'),ourDomains:[A],skip:new Set([...read,...linkCheckSoon(state)]),now:fake});
}

test('F8: over 90 days of daily cycles a won page is read once per 14-day period (never by both checks within days)',async()=>{
  try{
    for(const sign of [-1,1]){ // a link whose ledger jitter is negative (the double read) and one whose jitter is positive
      const t0=fake=Real.parse('2026-12-01T12:00:00Z');let state,src;
      for(let i=0;i<80;i++){src=`https://pub${i}.example/post`;state=wonState(src,t0);fake=t0;
        await checkLinks({state,ourDomains:[A],fetchImpl:async()=>page(),read:new Set()});
        const off=Real.parse(Object.values(state.backlinks)[0].next_check)-(t0+14*DAY);if(sign*off>6*3600e3)break}
      const reads=[];
      for(let d=1;d<=90;d++){fake=t0+d*DAY;await runCycle(state,reads)}
      const gaps=reads.map((r,i)=>i?(r.at-reads[i-1].at)/DAY:null).slice(1);
      assert.ok(reads.length>=5&&reads.length<=7,`about one read per 14 days: ${reads.length} (${reads.map(r=>r.who+'@'+((r.at-t0)/DAY)).join(', ')})`);
      assert.ok(gaps.every(g=>g>=12),`no two reads within days of each other: ${gaps.join(', ')} (${reads.map(r=>r.who+'@'+((r.at-t0)/DAY)).join(', ')})`);
      assert.ok(reads.every(r=>r.who==='checkLinks'),'the prospect\'s own check reads it; the ledger re-check follows from that read');
      const e=Object.values(state.backlinks)[0];assert.equal(e.state,'live');assert.ok(fake-Real.parse(e.last_checked)<15*DAY,'the ledger entry stays fresh');
    }
  }finally{fake=Real.now()}
});
test('F8: a page checkLinks cannot get to (overdue by more than 2 days) is still read by the ledger re-check, and a lost link is still found',async()=>{
  try{
    const t0=fake=Real.parse('2026-12-01T12:00:00Z'),src='https://pubx.example/post',state=wonState(src,t0);
    await checkLinks({state,ourDomains:[A],fetchImpl:async()=>page(),read:new Set()});
    // checkLinks is starved (max 0) for 20 days: the ledger reads the page once its own re-check is due.
    const reads=[];
    for(let d=1;d<=20;d++){fake=t0+d*DAY;const read=new Set();
      await checkLinks({state,ourDomains:[A],fetchImpl:async()=>{reads.push('checkLinks');return page()},read,max:0});
      await recheckLedger({state,fetchImpl:async()=>{reads.push('recheckLedger@'+d);return page()},ourDomains:[A],skip:new Set([...read,...linkCheckSoon(state)]),now:fake})}
    assert.ok(reads.some(r=>r.startsWith('recheckLedger')),reads.join(','));assert.ok(!reads.includes('checkLinks'));
    // The link goes away: the prospect's check still sees it (first miss, then lost 3+ days later).
    const t1=fake;const reads2=[];
    for(let d=1;d<=30;d++){fake=t1+d*DAY;await runCycle(state,reads2,false)}
    assert.equal(state.prospects.w.status,'lost');assert.equal(Object.values(state.backlinks)[0].state,'lost');
  }finally{fake=Real.now()}
});

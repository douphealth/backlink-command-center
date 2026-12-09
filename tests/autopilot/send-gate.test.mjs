// v8 send-time gates in runOutreach and prepareForms, before any verification credit is spent or a word is written.
// AEO-2: an owned site in an outage (config.failingSites, from the indexation report) gets no first pitch, follow-up or
// contact-form message: the prospect keeps its place and its clock, and goes out once the site answers again.
// No network: the mailer, the recipient proof and fetch are injected, and the in-memory mailer cannot send mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {prepareForms} from '../../scripts/autopilot/forms.mjs';
import {PitchWriter} from '../../scripts/autopilot/pitch.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
const site={domain:'gearuptofit.com',topic:'running shoes'},other={domain:'plantastichaven.com',topic:'houseplant care'};
const asset={url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder | GearUpToFit',type:'interactive_tool',interactive:true,words:1900,
  description:'Answer six questions and get matched to running shoes by gait and terrain.',reasons:['2 data tables']};
const verdict=email=>hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,Date.now());
const proof=q=>({ok:true,email:q.email,evidence:{source:`https://${q.domain}/contact/`,email:q.email,rank:95,observed_at:iso()},verification:verdict(q.email)});
/** One ready prospect, a counting writer, a counting verifier and an in-memory mailer. */
function fixture({prospect={},failing=[]}={}){
  const pr={id:'a',domain:'pub.example',site:'gearuptofit.com',page_url:'https://pub.example/resources/',title:'Resources for New Runners',author:'Jane Doe',asset_url:asset.url,
    email:'editor@pub.example',email_source:'https://pub.example/contact/',qv:QUALIFY_VERSION,status:'ready',history:[],...prospect};
  const sent=[],n={verify:0,write:0},state={prospects:{a:pr},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{},first_send_at:ago(20)};
  const pw=new PitchWriter({senderName:'Alex'}),writer={write:(...a)=>{n.write++;return pw.write(...a)}};
  const args={state,assets:[asset],sites:[site,other],writer,log:()=>{},
    mailer:{authorizeRecipient:async q=>{n.verify++;return proof(q)},send:async m=>sent.push(m),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Alex',gapMs:()=>0,sendWindow:false,failingSites:new Set(failing)}};
  return {pr,sent,n,state,args};
}

test('AEO-2: a first pitch to a page on a site in an outage waits: no verification credit, no writing, no send, nothing changed',async()=>{
  for(const failing of [['gearuptofit.com'],['www.GearUpToFit.com']]){
    const f=fixture({failing}),before=JSON.stringify(f.pr),r=await runOutreach(f.args);delete f.pr.likelihood; // the ranking score every ready prospect gets
    assert.equal(r.asset_site_failing,1,String(failing));assert.equal(r.sent,0);
    assert.deepEqual([f.n.verify,f.n.write,f.sent.length],[0,0,0]);
    assert.equal(JSON.stringify(f.pr),before,'status, history and proof unchanged: it stays queued');
    assert.deepEqual(f.state.contacted,{});
  }
});

test('AEO-2: with no failing site (or another site failing) the same prospect follows the normal path',async()=>{
  for(const failing of [[],['plantastichaven.com']]){
    const f=fixture({failing}),r=await runOutreach(f.args);
    assert.equal(r.sent,1);assert.equal(r.asset_site_failing,undefined);assert.equal(f.pr.status,'sent');assert.equal(f.n.verify,1);
  }
});

test('AEO-2: a due follow-up is held while the site is down (clock unchanged), then sent the next cycle once it recovers',async()=>{
  const prospect={status:'sent',history:[{type:'initial',at:ago(8),to:'editor@pub.example',mode:'send',message_id:'<sg-1@gmail.com>',subject:'Resources for New Runners',sender_name:'Alex',variant:'template:broken_link'}]};
  const f=fixture({prospect,failing:['gearuptofit.com']}),before=JSON.stringify(f.pr),r=await runOutreach(f.args);
  assert.equal(r.asset_site_failing,1);assert.equal(r.followups,0);assert.deepEqual([f.n.verify,f.n.write,f.sent.length],[0,0,0]);
  assert.equal(JSON.stringify(f.pr),before,'no follow-up mark, no retirement, no expiry');
  f.args.config.failingSites=new Set();
  const again=await runOutreach(f.args);
  assert.equal(again.followups,1);assert.equal(f.sent.length,1);assert.equal(f.pr.history.filter(h=>h.type==='followup').length,1);
});

test('AEO-2: a contact-form message for a site in an outage is not prepared (asset_site_failing) and the form page is not fetched',async()=>{
  const T0=Date.parse('2026-11-30T15:00:00Z');
  const mk=()=>({id:'f1',site:'gearuptofit.com',domain:'formpub.example',page_url:'https://formpub.example/running-shoes/',title:'Running shoes for beginners',status:'contact_form',
    contact_form:'https://formpub.example/contact/',qv:QUALIFY_VERSION,score:60,asset_url:asset.url,asset_title:asset.title,found_at:iso(T0-5*DAY),history:[]});
  const run=async failingSites=>{let fetched=0;const p=mk(),state={prospects:{f1:p},contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso(T0)},sent_reconciled_at:iso(T0)};
    const fetchImpl=async()=>{fetched++;return new Response('<html><body><h1>Contact</h1><form method="post"><input name="email"><textarea name="message"></textarea></form></body></html>',{status:200,headers:{'content-type':'text/html'}})};
    const stats=await prepareForms({state,config:{daily:5,fromAddress:'owner@gmail.com',senderName:'Alex',senderNames:{},allowDach:false,...(failingSites?{failingSites}:{})},
      sites:[site,other],assets:[{...asset,site:'gearuptofit.com'}],fetchImpl,now:()=>new Date(T0)});
    return {p,stats,fetched,state}};
  const down=await run(new Set(['gearuptofit.com']));
  assert.equal(down.stats.prepared,0);assert.equal(down.stats.skipped_by?.asset_site_failing,1);assert.equal(down.fetched,0);
  assert.equal(down.p.status,'contact_form');assert.deepEqual(down.state.contacted,{});
  for(const f of [undefined,new Set(['plantastichaven.com']),['plantastichaven.com']]){const up=await run(f);assert.equal(up.stats.prepared,1);assert.equal(up.p.status,'form_ready')}
});

// v8 CV-3: the page to pitch is chosen before the address is verified (it does not depend on the address): a prospect whose
// site has nothing worth pitching costs no verification credit.
test('CV-3: no pitchable page means no verification credit (no_pitchable_page); a re-paired page still goes out after the proof',async()=>{
  const f=fixture();f.args.config.pickAsset=()=>null;const r=await runOutreach(f.args);
  assert.equal(r.no_pitchable_page,1);assert.deepEqual([f.n.verify,f.n.write,f.sent.length],[0,0,0]);assert.equal(f.pr.status,'ready');
  const other={...asset,url:'https://gearuptofit.com/trail-shoes/',title:'Trail Shoe Guide'};
  const g=fixture();g.args.assets.push(other);g.args.config.pickAsset=()=>({asset:other});const q=await runOutreach(g.args);
  assert.equal(q.sent,1);assert.equal(q.repaired,1);assert.equal(g.pr.asset_url,other.url);assert.equal(g.pr.asset_repaired_from,asset.url);assert.equal(g.n.verify,1);
  // a pinned dead-link replacement that is still pitchable stays the page, as before
  const h=fixture({prospect:{broken_link:{url:'https://dead.example/x',asset_url:asset.url}}});h.args.assets.push(other);
  h.args.config.pickAsset=(p)=>p.asset_url===asset.url?undefined:{asset:other};h.args.config.recheckBroken=async()=>({dead:true});
  const z=await runOutreach(h.args);assert.equal(z.sent,1);assert.equal(h.pr.asset_url,asset.url);assert.ok(h.pr.broken_link);
});

// Review fix W1T2-S3: preverify runs after the send loop in the same cycle. While our site is in an outage it buys no proof for
// a first pitch or a follow-up the send loop is holding (each would expire unused): the failing set is passed in, or else taken
// from this cycle's send loop for the same state.
import {preverify} from '../../scripts/autopilot/outreach.mjs';
// The latest Wednesday 05:00 UTC up to now: the send loop reads the real clock, so a fixed date would age past FOLLOWUP_MAX_DAYS.
const lastWednesday=()=>{const d=new Date();d.setUTCHours(5,0,0,0);while(d.getUTCDay()!==3||d.getTime()>Date.now())d.setUTCDate(d.getUTCDate()-1);return d.getTime()};
test('S3: during an outage preverify buys no proof for held first pitches or follow-ups (passed in, or from this cycle)',async()=>{
  const at=lastWednesday(),fu={status:'sent',email:'editor@fu.example',domain:'fu.example',history:[{type:'initial',at:iso(at-7*DAY),to:'editor@fu.example',mode:'send',message_id:'<sg-2@gmail.com>'}]};
  const mkState=()=>{const f=fixture({failing:['gearuptofit.com']});f.state.prospects.f={...f.pr,...fu,id:'f',page_url:'https://fu.example/r/'};delete f.state.prospects.a.likelihood;return f};
  const rec=()=>{const asked=[];return {asked,mailer:{authorizeRecipient:async(q,o)=>{asked.push((o.followup?'fu:':'')+q.id);return proof(q)}}}};
  // from this cycle's send loop (run.mjs passes nothing yet)
  const f=mkState();const r=await runOutreach(f.args);assert.equal(r.asset_site_failing,2);
  const a=rec(),s=await preverify({state:f.state,mailer:a.mailer,max:10,cap:5,now:()=>new Date(at)});
  assert.deepEqual(a.asked,[]);assert.equal(s.asset_site_failing,2);assert.equal(s.verified,0);
  // passed in explicitly, with no send loop this cycle
  const g=mkState(),b=rec(),t=await preverify({state:g.state,mailer:b.mailer,max:10,cap:5,now:()=>new Date(at),failingSites:['www.gearuptofit.com']});
  assert.deepEqual(b.asked,[]);assert.equal(t.asset_site_failing,2);
  // no outage: both are checked, as before
  const h=mkState(),c=rec();await preverify({state:h.state,mailer:c.mailer,max:10,cap:5,now:()=>new Date(at)});assert.deepEqual(c.asked,['fu:f','a']);
});

// Owner actions from the dashboard (owner-actions.mjs): every action, validation, idempotency and count-only output.
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyOwnerActions,parseOwnerActions,ownerHold,pausedSites,MAX_OWNER_ACTIONS} from '../../scripts/autopilot/owner-actions.mjs';
import {SITES} from '../../functions/_lib/sites.js';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};


const T='2026-11-30T15:00:00.000Z',T2='2026-11-30T18:00:00.000Z',DAY=864e5;
const OURS=[{domain:'gearuptofit.com'},{domain:'gearuptogrow.com'}];
const mk=(id,extra={})=>({id,site:'gearuptofit.com',domain:`${id}.example`,email:`ed@${id}.example`,status:'ready',history:[],...extra});
const fresh=()=>({prospects:{
  r1:mk('r1'),
  own:mk('own',{status:'positive',needs_owner:true,condition:'paid',awaiting_us:true}),
  f1:mk('f1',{status:'form_ready',contact_form:'https://f1.example/contact/',form_message:{at:T},history:[{type:'form_prepared',at:T}],
    exchange:{partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/x/',their_url:'https://f1.example/a/',status:'offered',offered_at:T,via:'form'}}),
  f2:mk('f2',{status:'form_ready',form_message:{at:T},history:[{type:'form_prepared',at:T}],
    exchange:{partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/y/',their_url:'https://f2.example/a/',status:'offered',offered_at:T,via:'form'}}),
  x1:mk('x1',{status:'won',exchange:{partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/z/',their_url:'https://x1.example/a/',status:'their_link_live',owed_by:T}}),
  x2:mk('x2',{status:'positive',exchange:{status:'accepted'}}),
  x3:mk('x3',{status:'sent',exchange:{status:'offered'}}),
  w1:mk('w1',{status:'won'})},contacted:{},suppression:{}});
const apply=(state,list,at=T)=>applyOwnerActions(state,keyed(list),{key:TKEY,sites:OURS,now:()=>new Date(at)});

test('decided records the dashboard decision and clears awaiting_us; needs_owner stays as history',()=>{
  const s=fresh(),r=apply(s,[{id:'own',a:'decided'}]),p=s.prospects.own;
  assert.deepEqual(r,{applied:1,rejected:0,actions:{decided:1}});
  assert.equal(p.owner_decided_at,T);assert.equal(p.owner_decision,'dashboard');assert.equal(p.awaiting_us,false);assert.equal(p.needs_owner,true);
  // An earlier decision (the owner answered in Gmail) is kept; only the waiting flag is cleared.
  const q=fresh();Object.assign(q.prospects.own,{owner_decided_at:'2026-11-29T00:00:00Z',owner_decision:'answered_in_gmail'});
  apply(q,[{id:'own',a:'decided'}]);assert.equal(q.prospects.own.owner_decision,'answered_in_gmail');assert.equal(q.prospects.own.awaiting_us,false);
});

test('skip retires the prospect and its publisher domain for every path, without suppressing any address',()=>{
  const s=fresh(),r=apply(s,[{id:'r1',a:'skip'}]),p=s.prospects.r1;
  assert.equal(r.applied,1);assert.equal(p.status,'owner_skipped');assert.equal(p.skipped_from,'ready');assert.equal(p.owner_skipped_at,T);
  assert.deepEqual(s.owner_skipped,{'r1.example':T});assert.deepEqual(s.suppression,{},'skip is not an opt-out');
  assert.equal(ownerHold(s,p),'owner_skipped');
  // Another of our sites' prospect at the same publisher is held too, by domain.
  assert.equal(ownerHold(s,mk('r1b',{domain:'r1.example',site:'gearuptogrow.com'})),'owner_skipped');
  assert.equal(ownerHold(s,mk('other')),'');
  // A won link stays on record (status kept); the publisher is still never contacted again.
  const w=fresh();apply(w,[{id:'w1',a:'skip'}]);assert.equal(w.prospects.w1.status,'won');assert.ok(w.owner_skipped['w1.example']);assert.equal(ownerHold(w,w.prospects.w1),'owner_skipped');
});

test('form_sent: form_ready becomes form_submitted, the domain is contacted now, the link check is scheduled, the offer stays offered',()=>{
  const s=fresh(),r=apply(s,[{id:'f1',a:'form_sent'}]),p=s.prospects.f1;
  assert.equal(r.applied,1);assert.equal(p.status,'form_submitted');
  assert.deepEqual(p.history.at(-1),{type:'form_submitted',at:T});assert.equal(s.contacted['f1.example'],T);
  assert.equal(p.next_link_check,new Date(Date.parse(T)+5*DAY).toISOString());assert.equal(p.exchange.status,'offered');
  // Only a prepared message can be marked sent.
  const q=fresh(),bad=apply(q,[{id:'r1',a:'form_sent'}]);
  assert.deepEqual(bad,{applied:0,rejected:1,rejected_by:{not_applicable:1}});assert.equal(q.prospects.r1.status,'ready');assert.deepEqual(q.contacted,{});
});

test('form_skip: form_ready becomes form_skipped and the offer the unsent message carried lapses',()=>{
  const s=fresh(),r=apply(s,[{id:'f2',a:'form_skip'}]),p=s.prospects.f2;
  assert.equal(r.applied,1);assert.equal(p.status,'form_skipped');assert.equal(p.form_skipped_at,T);
  assert.equal(p.exchange.status,'lapsed');assert.equal(p.exchange.lapse_reason,'form_skipped');
  assert.equal(apply(fresh(),[{id:'w1',a:'form_skip'}]).rejected,1,'only a prepared message');
});

test('link_placed flags a live or accepted exchange for a check this cycle; anything else is rejected',()=>{
  const s=fresh(),r=apply(s,[{id:'x1',a:'link_placed'},{id:'x2',a:'link_placed'},{id:'x3',a:'link_placed'},{id:'r1',a:'link_placed'}]);
  assert.equal(s.prospects.x1.exchange.verify_now,true);assert.equal(s.prospects.x2.exchange.verify_now,true);
  assert.equal(s.prospects.x3.exchange.verify_now,undefined);assert.equal(s.prospects.r1.exchange,undefined);
  assert.equal(r.applied,2);assert.equal(r.rejected,2);assert.deepEqual(r.rejected_by,{not_applicable:2});
});

test('pause_site and resume_site: only our own sites; the last action per site decides',()=>{
  const s=fresh();
  let r=apply(s,[{site:'gearuptofit.com',a:'pause_site'},{site:'GearUpToGrow.com',a:'pause_site'}]);
  assert.equal(r.applied,2);assert.deepEqual(s.paused_sites,{'gearuptofit.com':T,'gearuptogrow.com':T});
  assert.equal(ownerHold(s,s.prospects.r1),'site_paused');assert.deepEqual(pausedSites(s,{sites:OURS}),['gearuptofit.com','gearuptogrow.com']);
  r=apply(s,[{site:'gearuptofit.com',a:'resume_site'}],T2);assert.equal(r.applied,1);assert.deepEqual(s.paused_sites,{'gearuptogrow.com':T});
  assert.equal(ownerHold(s,s.prospects.r1),'');
  // A publisher's domain, or any other site, is never accepted (and so never stored).
  r=apply(s,[{site:'r1.example',a:'pause_site'},{site:'evil.example',a:'resume_site'},{site:42,a:'pause_site'}]);
  assert.deepEqual(r,{applied:0,rejected:3,rejected_by:{unknown_site:3}});assert.deepEqual(Object.keys(s.paused_sites),['gearuptogrow.com']);
  // Pause then resume in one list ends resumed, however often the list is applied.
  const q=fresh(),list=[{site:'gearuptofit.com',a:'resume_site'},{site:'gearuptofit.com',a:'pause_site'}];
  apply(q,list);const once=JSON.stringify(q);r=apply(q,list,T2);
  assert.equal(JSON.stringify(q),once,'nothing more changes');assert.equal(r.unchanged,2);assert.equal(q.paused_sites['gearuptofit.com'],T);
  // The real portfolio is the default.
  const real=fresh();assert.equal(applyOwnerActions(real,keyed([{site:SITES[0].domain,a:'pause_site'}]),{key:TKEY}).applied,1);assert.ok(real.paused_sites[SITES[0].domain]);
  assert.deepEqual(pausedSites({paused_sites:{[SITES[0].domain]:T,'gone.example':T}}),[SITES[0].domain],'only domains still in the portfolio are published');
});

test('validation: JSON array of at most 50 known actions on known prospects; nothing ever throws',()=>{
  const s=fresh();
  assert.deepEqual(apply(s,''),{applied:0,rejected:0});assert.deepEqual(apply(s,undefined),{applied:0,rejected:0});assert.deepEqual(apply(s,'[]'),{applied:0,rejected:0});
  assert.deepEqual(apply(s,'not json'),{applied:0,rejected:1,rejected_by:{bad_json:1}});
  assert.deepEqual(apply(s,'{"id":"r1","a":"skip"}'),{applied:0,rejected:1,rejected_by:{not_array:1}});
  assert.deepEqual(apply(s,'"x".repeat'),{applied:0,rejected:1,rejected_by:{bad_json:1}});
  assert.deepEqual(apply(s,'['+'1,'.repeat(40000)+'1]'),{applied:0,rejected:1,rejected_by:{bad_input:1}},'oversized input is not parsed');
  const r=apply(s,JSON.stringify([null,7,'skip',[],{a:'skip'},{id:'nope',a:'skip'},{id:'__proto__',a:'skip'},{id:'constructor',a:'decided'},{id:'toString',a:'decided'},
    {id:'r1',a:'delete'},{id:'r1',a:'pause_site'},{id:'r1'},{id:7,a:'skip'}]));
  assert.equal(r.applied,0);assert.equal(r.rejected,13);
  // A non-string id is a bare id like any other: rejected as legacy_id, never looked up (R4R2-P-1).
  assert.deepEqual(r.rejected_by,{malformed:5,unknown_id:5,legacy_id:1,unknown_site:1,unknown_action:1});
  assert.equal(Object.prototype.status,undefined,'prototype keys are never treated as prospects');
  assert.equal(s.prospects.r1.status,'ready');assert.equal(s.owner_skipped,undefined);
  // At most 50: the rest are rejected and counted, the first 50 applied.
  const many=Array.from({length:MAX_OWNER_ACTIONS+3},()=>({id:'own',a:'decided'}));
  const m=apply(fresh(),many);assert.equal(m.applied,50);assert.equal(m.rejected,3);assert.deepEqual(m.rejected_by,{too_many:3});
  // An already-parsed array works too; a closed vault rejects everything.
  assert.equal(apply(fresh(),[{id:'r1',a:'skip'}]).applied,1);
  assert.deepEqual(applyOwnerActions(null,keyed('[{"id":"r1","a":"skip"},{"site":"gearuptofit.com","a":"pause_site"}]'),{key:TKEY,sites:OURS}),{applied:0,rejected:2,rejected_by:{vault_closed:2}});
  assert.deepEqual(parseOwnerActions(' [1] '),{list:[1]});
});

test('idempotent: applying the same list twice changes nothing more',()=>{
  const list=JSON.stringify([{id:'own',a:'decided'},{id:'r1',a:'skip'},{id:'f1',a:'form_sent'},{id:'f2',a:'form_skip'},{id:'x1',a:'link_placed'},
    {site:'gearuptofit.com',a:'pause_site'},{site:'gearuptogrow.com',a:'resume_site'},{id:'f1',a:'form_skip'}]);
  const s=fresh(),r1=apply(s,list),once=JSON.stringify(s),r2=apply(s,list,T2);
  assert.equal(JSON.stringify(s),once);
  assert.equal(r1.applied,7);assert.equal(r1.rejected,1,'form_skip after form_sent no longer applies');
  assert.equal(r2.applied,7);assert.equal(r2.rejected,1);assert.equal(r2.unchanged,7);
  assert.equal(r1.unchanged,1,'resuming a site that was not paused changes nothing');
});

test('the result is counts only: never an id, a domain or an address',()=>{
  const s=fresh(),r=apply(s,JSON.stringify([{id:'r1',a:'skip'},{id:'missing-id',a:'skip'},{site:'r1.example',a:'pause_site'},{id:'f1',a:'form_sent'},{site:'gearuptofit.com',a:'pause_site'}]));
  const out=JSON.stringify(r);
  assert.doesNotMatch(out,/r1|f1|missing|example|gearup|@/);
  for(const v of Object.values(r))assert.ok(typeof v==='number'||Object.values(v).every(n=>typeof n==='number'));
});

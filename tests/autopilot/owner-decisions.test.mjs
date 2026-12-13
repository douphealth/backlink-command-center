// One-tap owner decisions on partnership and restoration proposals (Dec 2026 growth-OS pass): approve / reject a draft-only
// partnership proposal, and "I applied it" / "Leave as is" on a restoration fix, which the next run validates on the live page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyOwnerActions,ownerActionToken} from '../../scripts/autopilot/owner-actions.mjs';
import {planPartnerships} from '../../scripts/autopilot/partnership.mjs';
import {validateOwnerFixes,restorationCounts} from '../../scripts/autopilot/restoration.mjs';

const KEY='test-vault-key',DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString();
const tok=id=>ownerActionToken(KEY,id);
const apply=(state,list)=>applyOwnerActions(state,list,{key:KEY,sites:[{domain:'own-site.example'}]});

// ---- owner actions ----
test('partner_approve / partner_reject change only the named proposal, keyed with the vault key, never by a bare id',()=>{
  const state={prospects:{p1:{id:'p1'}},partnerships:{pa:{id:'pa',status:'proposed'},pb:{id:'pb',status:'proposed'},pc:{id:'pc',status:'sent'}}};
  let r=apply(state,[{t:tok('pa'),a:'partner_approve',at:ago(0)}]);
  assert.equal(r.applied,1);assert.equal(state.partnerships.pa.status,'approved');assert.equal(state.partnerships.pa.owner_approval,'approved');
  assert.ok(state.partnerships.pa.approved_at);assert.equal(state.partnerships.pb.status,'proposed');
  assert.equal(apply(state,[{t:tok('pa'),a:'partner_approve'}]).unchanged,1,'applying twice changes nothing more');
  r=apply(state,[{t:tok('pa'),a:'partner_reject'}]);assert.equal(state.partnerships.pa.status,'rejected','an approval can be withdrawn before it is sent');
  assert.equal(apply(state,[{t:tok('pc'),a:'partner_reject'}]).rejected_by.not_applicable,1,'a sent proposal is history');
  assert.equal(apply(state,[{id:'pb',a:'partner_approve'}]).rejected_by.legacy_id,1);
  assert.equal(apply(state,[{t:tok('p1'),a:'partner_approve'}]).rejected_by.unknown_id,1,'a prospect token never names a proposal');
  assert.equal(apply(state,[{t:tok('pb'),a:'partner_approve'}],{key:''}).applied,1);
  assert.equal(applyOwnerActions(state,[{t:tok('pb'),a:'partner_reject'}],{key:'other-key'}).rejected_by.unknown_id,1,'another key maps nothing');
});

test('restore_applied queues a live check (never resolves on trust); restore_dismiss closes the proposal',()=>{
  const state={restorations:{r1:{id:'r1',status:'proposed',side:'ours'},r2:{id:'r2',status:'proposed',side:'ours'},r3:{id:'r3',status:'resolved'}}};
  apply(state,[{t:tok('r1'),a:'restore_applied',at:ago(0)},{t:tok('r2'),a:'restore_dismiss'}]);
  assert.equal(state.restorations.r1.status,'proposed','still open until the check passes');
  assert.equal(state.restorations.r1.verify_now,true);assert.ok(state.restorations.r1.owner_applied_at);
  assert.equal(state.restorations.r2.status,'dismissed');
  assert.equal(apply(state,[{t:tok('r3'),a:'restore_applied'}]).rejected_by.not_applicable,1);
  assert.equal(apply(state,[{t:tok('r1'),a:'partner_approve'}]).rejected_by.unknown_id,1,'a restoration token never names a partnership');
});

// ---- partnership lifecycle ----
const SITE={domain:'own-site.example',topic:'running'};
const TOOL={url:'https://own-site.example/pace-calculator/',site:SITE.domain,title:'Running Pace Calculator',type:'interactive_tool',interactive:true};
const prospect=(id,extra={})=>({id,site:SITE.domain,domain:`${id}.example`,email:`ed@${id}.example`,page_url:`https://${id}.example/guide/`,title:'Beginner running guide',
  status:'ready',score:80,found_at:ago(5),asset_url:TOOL.url,history:[],broken_link:{anchor:'old pace chart',host:'dead.example',reason:'not_found'},...extra});
const plan=(state,o={})=>planPartnerships({state,sites:[SITE],assets:[TOOL],blocked:new Set(),paused:[],senderName:'Alex',now:new Date(),...o});

test('an approved proposal is kept as approved, closes as sent when the owner sends it by hand, and is withdrawn on opt-out',()=>{
  const state={prospects:{'pub-a':prospect('pub-a'),'pub-b':prospect('pub-b')},suppression:{}};
  plan(state);const [ea,eb]=['pub-a','pub-b'].map(k=>Object.values(state.partnerships).find(e=>e.prospect_id===k));
  assert.equal(ea.status,'proposed');
  apply(state,[{t:tok(ea.id),a:'partner_approve'},{t:tok(eb.id),a:'partner_approve'}]);
  const draft=ea.draft;plan(state);
  assert.equal(ea.status,'approved');assert.equal(ea.draft,draft,'an approved draft is never rewritten');
  // The owner sends a's draft from Gmail (the Sent-folder check records it, reconciled).
  state.prospects['pub-a'].history.push({type:'initial',at:new Date().toISOString(),reconciled:true});state.prospects['pub-a'].status='sent';
  // b opts out before the owner sent it.
  state.suppression['ed@pub-b.example']={reason:'Opt-out'};
  const r=plan(state);
  assert.equal(ea.status,'sent');assert.equal(ea.attribution,'owner_gmail');
  assert.equal(eb.status,'withdrawn');assert.equal(eb.withdrawn_reason,'suppressed');assert.equal(eb.owner_approval,'approved','the decision stays on record');
  assert.equal(r.approved_withdrawn,1);
});

test('a rejected publisher is never proposed again, through any of its prospects',()=>{
  const state={prospects:{'pub-a':prospect('pub-a')},suppression:{}};
  plan(state);const e=Object.values(state.partnerships)[0];
  apply(state,[{t:tok(e.id),a:'partner_reject'}]);
  state.prospects.a2={...prospect('pub-a'),id:'a2',page_url:'https://pub-a.example/other/'};
  const r=plan(state);
  assert.equal(Object.values(state.partnerships).filter(x=>x.status==='proposed').length,0);
  assert.equal(r.rejected.duplicate_publisher,1);assert.equal(e.status,'rejected');
});

// ---- post-change validation ----
const res=(status,headers={},body='')=>({status,headers:new Headers(headers),body:null,text:async()=>body});
const fake=routes=>{const calls=[];const f=async url=>{calls.push(url);const r=routes[url];if(!r)throw Error('unexpected '+url);return r()};f.calls=calls;return f};
const R=(id,extra={})=>({id,status:'proposed',side:'ours',target_url:'https://own-site.example/old/',owner_applied_at:ago(0),verify_now:true,...extra});

test('a 301 counts only when the live page redirects permanently to the proposed page and that page answers 200',async()=>{
  const state={restorations:{ok:R('ok',{redirect:{from:'/old/',to:'https://own-site.example/new/',code:301}})}};
  const f=fake({'https://own-site.example/old/':()=>res(301,{location:'/new/'}),'https://own-site.example/new/':()=>res(200,{'content-type':'text/html'},'<html><title>x</title></html>')});
  const out=await validateOwnerFixes({state,ourDomains:['own-site.example'],fetchImpl:f});
  assert.deepEqual(out,{checked:1,passed:1,failed:0,waiting:0});
  const r=state.restorations.ok;assert.equal(r.status,'resolved');assert.equal(r.resolved_by,'owner_fix_validated');assert.equal(r.validation.first_hop,301);
  assert.equal(restorationCounts(state).validated_30d,1);
});

test('a fix not in place stays open with what the check saw: still 404, a 302, the wrong page, a noindex',async()=>{
  const to='https://own-site.example/new/',html=b=>()=>res(200,{'content-type':'text/html'},b);
  const cases=[
    ['still404',{redirect:{to}},{'https://own-site.example/old/':()=>res(404,{'content-type':'text/html'})},/HTTP 404/],
    ['temp',{redirect:{to}},{'https://own-site.example/old/':()=>res(302,{location:to}),[to]:html('<p>x</p>')},/302, not 301/],
    ['wrong',{redirect:{to}},{'https://own-site.example/old/':()=>res(301,{location:'/'}),'https://own-site.example/':html('<p>x</p>')},/other than the proposed/],
    ['noidx',{issue:'noindex'},{'https://own-site.example/old/':html('<meta name="robots" content="noindex,follow">')},/not to be indexed/],
    ['canonical',{issue:'canonical_elsewhere'},{'https://own-site.example/old/':html('<html><head><link rel="canonical" href="https://own-site.example/other/"></head><body>content</body></html>')},/canonical points elsewhere/],
    ['chain',{redirect:{to}},{'https://own-site.example/old/':()=>res(301,{location:'/middle/'}),'https://own-site.example/middle/':()=>res(301,{location:to}),[to]:html('<p>x</p>')},/single permanent hop/],
    ['external',{redirect:{to}},{'https://own-site.example/old/':()=>res(301,{location:'https://elsewhere.example/x/'})},/could not be fetched/],
  ];
  for(const [id,extra,routes,why] of cases){
    const state={restorations:{[id]:R(id,extra)}};
    const out=await validateOwnerFixes({state,ourDomains:['own-site.example'],fetchImpl:fake(routes)});
    const r=state.restorations[id];
    assert.equal(out.failed,1,id);assert.equal(r.status,'proposed',id);assert.equal(r.verify_now,false,id);assert.match(r.validation.why,why,id);
    assert.equal(restorationCounts(state).validation_failed,1,id);
  }
});

test('only our own pages are fetched, a failed check is retried once a day for 14 days, and a dismissed one never',async()=>{
  const f=fake({});
  const state={restorations:{
    foreign:R('foreign',{target_url:'https://elsewhere.example/x/'}),
    source:R('source',{side:'source'}),
    recent:R('recent',{verify_now:false,validation:{at:ago(0.5),ok:false}}),
    old:R('old',{verify_now:false,owner_applied_at:ago(20),validation:{at:ago(5),ok:false}}),
    dismissed:R('dismissed',{status:'dismissed'})}};
  const out=await validateOwnerFixes({state,ourDomains:['own-site.example'],fetchImpl:f});
  assert.equal(out.checked,0);assert.deepEqual(f.calls,[]);
});

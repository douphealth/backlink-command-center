import test from 'node:test';
import assert from 'node:assert/strict';
import {RecipientVerifier,usableVerification,setCatchAllPolicy,catchAllOpen,catchAllProof,CATCH_ALL_PAUSE_DAYS} from '../../scripts/autopilot/recipient-policy.mjs';
import {preverify,applyProof} from '../../scripts/autopilot/outreach.mjs';

const now=Date.parse('2026-11-05T09:00:00Z'),DAY=864e5;
const email='editor@journal.example';
const html='<h1>Editorial inquiries and resource suggestions</h1><a href="mailto:editor@journal.example">Contact our editor</a>';
const prospect={domain:'journal.example',page_url:'https://journal.example/resources/',email_source:'https://journal.example/contact/',email,history:[]};
const env={EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'10',VERIFALIA_USERNAME:'lf-user',VERIFALIA_PASSWORD:'not-a-real-secret'};
const json=(status,body)=>({status,json:async()=>body});
function fixture({state={},body=html,catchAll=true}={}){
  const calls=[];
  const fetchImpl=async(u,o={})=>{calls.push({u,method:o.method||'GET'});
    if(u.endsWith('/credits/balance'))return json(200,{creditPacks:0,freeCredits:25,freeCreditsResetIn:'08:00:00'});
    if(o.method==='POST'){const e=JSON.parse(o.body).entries[0].inputData;return json(200,{overview:{id:'job-1',status:'Completed'},entries:{data:[{inputData:e,emailAddress:e,
      ...(catchAll?{classification:'Risky',status:'ServerIsCatchAll'}:{classification:'Deliverable',status:'Success'}),isDisposableEmailAddress:false}],meta:{isTruncated:false}}})}
    if(o.method==='DELETE')return json(200,{});return json(404,{});
  };
  const v=new RecipientVerifier({state,env,now:()=>now,fetchImpl,fetchPage:async u=>({status:200,url:u,body}),resolveMx:async()=>[{priority:10,exchange:'mx.journal.example'}]});
  return {v,state,posts:()=>calls.filter(c=>c.method==='POST').length};
}
const on=t=>{setCatchAllPolicy({OUTREACH_CATCH_ALL:'published',OUTREACH_CATCH_ALL_DAILY:'2'});t.after(()=>setCatchAllPolicy({}))};

test('off by default: a catch-all answer never passes, and a catch-all proof is refused everywhere',async()=>{
  setCatchAllPolicy({});
  const f=fixture(),r=await f.v.verify(prospect);assert.equal(r.ok,false);
  assert.equal(usableVerification(catchAllProof(email,{now}),email,now),false);
});

test('on: a published address at their own catch-all domain passes on a catch-all proof; a known catch-all domain costs no credit',async t=>{
  on(t);
  const f=fixture(),r=await f.v.verify(prospect);
  assert.equal(r.ok,true);assert.equal(r.verification.provider,'catch_all_published');assert.ok(usableVerification(r.verification,email,now));
  assert.equal(f.posts(),1);assert.ok(f.state.catch_all_domains['journal.example']);
  const again=fixture({state:f.state}),r2=await again.v.verify(prospect);
  assert.equal(r2.ok,true);assert.equal(again.posts(),0,'known catch-all domain: no credit spent');
  // the daily limit (2 here) holds the third as an our-side wait, not a retirement
  const third=fixture({state:f.state}),r3=await third.v.verify(prospect);
  assert.equal(r3.ok,false);assert.equal(r3.detail,'catch_all_daily_cap');
  // turned off: the same proof stops passing at once (the SMTP boundary uses this same check)
  setCatchAllPolicy({});assert.equal(usableVerification(r.verification,email,now),false);
});

test('on: an address at another domain (a webmail or an agency) never gets a catch-all proof',async t=>{
  on(t);
  const body='<h1>Editorial inquiries</h1><a href="mailto:journal.editor@gmail.com">Contact our editor</a>';
  const f=fixture({body}),r=await f.v.verify({...prospect,email:'journal.editor@gmail.com'});
  assert.equal(r.ok,false);
});

test('a bounce from any catch-all send closes the option for 30 days',t=>{
  on(t);
  const state={prospects:{a:{history:[{type:'initial',at:new Date(now-5*DAY).toISOString(),to:'x@a.example',proof:'catch_all_published'},
    {type:'bounce',at:new Date(now-4*DAY).toISOString(),to:'x@a.example'}]}}};
  const r=catchAllOpen(state,now);assert.equal(r.open,false);assert.equal(r.reason,'bounced');
  assert.equal(Date.parse(state.catch_all_paused_until),now+CATCH_ALL_PAUSE_DAYS*DAY);
  // a bounce before the catch-all send does not count
  const old={prospects:{a:{history:[{type:'bounce',at:new Date(now-9*DAY).toISOString(),to:'x@a.example'},{type:'initial',at:new Date(now-5*DAY).toISOString(),to:'x@a.example',proof:'catch_all_published'}]}}};
  assert.equal(catchAllOpen(old,now).open,true);
});

test('on: publishers retired only for a catch-all server come back to the queue; anyone already contacted stays out',async t=>{
  on(t);
  const held=d=>({status:'contact_unverifiable',email:`editor@${d}`,domain:d,page_url:`https://${d}/r/`,contact_quality:{status:'held',detail:'mailbox_accept_all'},history:[]});
  const state={prospects:{a:held('a.example'),b:{...held('b.example'),history:[{type:'form_prepared',at:new Date().toISOString()}]},
    c:{...held('c.example'),contact_quality:{status:'held',detail:'mailbox_invalid'}}},suppression:{},contacted:{}};
  const r=await preverify({state,mailer:{authorizeRecipient:async()=>({ok:false})},max:0});
  assert.equal(state.prospects.a.status,'ready');assert.ok(state.prospects.a.catch_all_revived_at);
  assert.equal(state.prospects.b.status,'contact_unverifiable','a contact-form message was prepared: already contacted');
  assert.equal(state.prospects.c.status,'contact_unverifiable','an invalid inbox is not a catch-all');
  assert.equal(r.catch_all_revived,1);
  // a catch-all hold no longer retires while the option is open
  const p={status:'ready',email:'e@d.example',domain:'d.example',page_url:'https://d.example/'},s2={suppression:{},prospects:{p}};
  applyProof(s2,p,{ok:false,reason:'no_verified_mailbox',detail:'catch_all_domain'});assert.equal(p.status,'ready');
});

import {runOutreach} from '../../scripts/autopilot/outreach.mjs';
test('on: a pitch goes out on a catch-all proof, counts toward the daily cap, and its record says so (for the bounce brake)',async t=>{
  on(t);
  const iso=()=>new Date().toISOString(),p={id:'a',domain:'pub.example',site:'owned.example',page_url:'https://pub.example/resources/',asset_url:'https://owned.example/tool',email:'editor@pub.example',qv:2,status:'ready',history:[]};
  const sent=[],state={prospects:{a:p},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const proof=x=>({ok:true,email:x.email,evidence:{source:'https://pub.example/contact/',email:x.email,rank:95,observed_at:iso()},verification:catchAllProof(x.email)});
  const r=await runOutreach({state,assets:[{url:'https://owned.example/tool',title:'Tool'}],sites:[{domain:'owned.example',topic:'tools'}],
    mailer:{authorizeRecipient:async x=>proof(x),send:async m=>sent.push(m),draft:async()=>{}},writer:{write:async()=>({subject:'Resource suggestion',body:'A useful resource'})},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@owned.example',senderName:'Owner',gapMs:()=>0}});
  assert.equal(r.sent,1);assert.equal(sent.length,1);assert.equal(p.history.find(h=>h.type==='initial').proof,'catch_all_published');
  setCatchAllPolicy({});
  const p2={...p,id:'b',domain:'pub2.example',page_url:'https://pub2.example/r/',email:'editor@pub2.example',history:[],status:'ready'},s2={...state,prospects:{b:p2}};
  const sent2=[];await runOutreach({state:s2,assets:[{url:'https://owned.example/tool',title:'Tool'}],sites:[{domain:'owned.example',topic:'tools'}],
    mailer:{authorizeRecipient:async x=>({...proof(x),evidence:{...proof(x).evidence,source:'https://pub2.example/contact/'}}),send:async m=>sent2.push(m),draft:async()=>{}},writer:{write:async()=>({subject:'x',body:'y'})},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@owned.example',senderName:'Owner',gapMs:()=>0}});
  assert.equal(sent2.length,0,'option off: the same proof sends nothing');
});

test('a pre-verified catch-all proof is reused at send time without double-counting or hitting the daily cap',async t=>{
  on(t); // daily cap = 2
  const t0=Date.now(),day=new Date(t0).toISOString().slice(0,10);
  const mk=d=>({domain:d,page_url:`https://${d}/resources/`,email_source:`https://${d}/contact/`,email:`editor@${d}`,history:[]});
  const p1=mk('one.example'),p2=mk('two.example');
  const state={catch_all_domains:{'one.example':new Date(t0).toISOString(),'two.example':new Date(t0).toISOString()},suppression:{},contacted:{}};
  const makeV=()=>new RecipientVerifier({state,env,now:()=>t0,fetchImpl:async()=>json(404,{}),
    fetchPage:async u=>({status:200,url:u,body:`<h1>Editorial inquiries</h1><a href="mailto:editor@${new URL(u).hostname}">Contact our editor</a>`}),
    resolveMx:async()=>[{priority:10,exchange:'mx.example'}]});
  // Cycle 1 (preverify): issues both daily catch-all proofs, filling the daily cap (2/2).
  const v1=makeV();
  const r1=await v1.verify(p1);assert.equal(r1.ok,true);assert.equal(applyProof(state,p1,r1),true);
  const r2=await v1.verify(p2);assert.equal(r2.ok,true);assert.equal(applyProof(state,p2,r2),true);
  assert.equal(state.catch_all_issued[day],2);
  // Cycle 2 (runOutreach): re-authorizes both pre-verified prospects for SMTP without double-counting or hitting cap.
  const v2=makeV();
  const s1=await v2.verify(p1);assert.equal(s1.ok,true,'first pre-verified catch-all proof still authorizes at cap');
  const s2=await v2.verify(p2);assert.equal(s2.ok,true,'second pre-verified catch-all proof still authorizes at cap');
  assert.equal(state.catch_all_issued[day],2,'daily count was not incremented twice');
  // A third brand-new catch-all publisher is still stopped by the cap.
  const s3=await v2.verify(mk('three.example'));
  assert.equal(s3.ok,false);
  // A bounce pauses reuse immediately too.
  state.catch_all_paused_until=new Date(t0+DAY).toISOString();
  const s4=await makeV().verify(p1);assert.equal(s4.ok,false,'bounce pause stops reuse at once');
});

test('when Verifalia has 0 credits left, preverify and runOutreach still authorize and send free known catch-all publishers (and revive them immediately)',async t=>{
  on(t); // daily cap = 2
  const iso=()=>new Date().toISOString();
  const normal={id:'n',domain:'norm.example',site:'owned.example',page_url:'https://norm.example/r/',asset_url:'https://owned.example/tool',email:'editor@norm.example',qv:2,score:90,status:'ready',history:[]};
  const retiredCa={id:'c',domain:'ca.example',site:'owned.example',page_url:'https://ca.example/r/',asset_url:'https://owned.example/tool',email:'editor@ca.example',email_source:'https://ca.example/contact/',qv:2,score:50,status:'contact_unverifiable',contact_quality:{status:'held',detail:'mailbox_accept_all'},history:[]};
  // 1) preverify with 0 credits skips normal inbox but still authorizes the known catch-all publisher.
  const st1={prospects:{n:{...normal},c:{...retiredCa}},catch_all_domains:{'ca.example':iso()},suppression:{},contacted:{}};
  const asked=[];
  const mailer1={
    verifierCredits:async()=>0,
    authorizeRecipient:async p=>{asked.push(p.id);return p.id==='c'?{ok:true,email:p.email,evidence:{source:p.email_source,email:p.email,rank:95,observed_at:iso()},verification:catchAllProof(p.email)}:{ok:false,reason:'no_verified_mailbox',detail:'mailbox_verifalia_free_credits_used_up'}}
  };
  const pr=await preverify({state:st1,mailer:mailer1,max:5,now:()=>new Date('2026-11-25T12:00:00Z')});
  assert.equal(pr.catch_all_revived,1);assert.deepEqual(asked,['c'],'known catch-all authorized at 0 credits; normal inbox skipped');
  assert.equal(pr.verified,1);assert.equal(pr.out_of_credits,true);
  // 2) runOutreach revives retired catch-all immediately and still sends it after a normal inbox hits NO_CREDITS.
  const st2={prospects:{n:{...normal},c:{...retiredCa}},catch_all_domains:{'ca.example':iso()},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const sent=[];
  const or=await runOutreach({state:st2,assets:[{url:'https://owned.example/tool',title:'Tool'}],sites:[{domain:'owned.example',topic:'tools'}],
    mailer:{authorizeRecipient:async p=>p.id==='c'?{ok:true,email:p.email,evidence:{source:p.email_source,email:p.email,rank:95,observed_at:iso()},verification:catchAllProof(p.email)}:{ok:false,reason:'no_verified_mailbox',detail:'mailbox_verifalia_free_credits_used_up'},
      send:async m=>sent.push(m.to),draft:async()=>{}},
    writer:{write:async()=>({subject:'Resource suggestion',body:'A useful resource'})},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@owned.example',senderName:'Owner',gapMs:()=>0}});
  assert.equal(or.catch_all_revived,1,'revived inside runOutreach on the first cycle');
  assert.equal(or.out_of_credits,true);assert.equal(or.sent,1,'free catch-all pitch still went out after NO_CREDITS');
  assert.deepEqual(sent,['editor@ca.example']);
});

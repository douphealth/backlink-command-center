import test from 'node:test';
import assert from 'node:assert/strict';
import {preverify,creditValue,gmailTransport,applyProof,setSendPolicy,runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {PitchWriter} from '../../scripts/autopilot/pitch.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {RecipientVerifier,verifaliaVerdict,usableVerification} from '../../scripts/autopilot/recipient-policy.mjs';
import {normUrl} from '../../scripts/autopilot/util.mjs';

const iso=ms=>new Date(ms).toISOString();
const mk=(id,extra={})=>({id,status:'ready',email:`editor@${id}.com`,domain:`${id}.com`,page_url:`https://${id}.com/a`,qv:2,score:60,history:[],...extra});
const proofFor=p=>({ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:iso(Date.now())},
  verification:verifaliaVerdict({inputData:p.email,emailAddress:p.email,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false},p.email,Date.now())});
/** A mailer that records what was asked; `answer(p,o)` decides the result (default: verified). */
const recorder=({answer=p=>proofFor(p),credits,screen}={})=>{const asked=[];return {asked,mailer:{
  authorizeRecipient:async(p,o)=>{asked.push((o.followup?'fu:':'')+p.id);return answer(p,o)},
  ...(credits?{verifierCredits:async o=>credits(o)}:{}),
  ...(screen?{prescreenRecipient:async p=>{asked.push('screen:'+p.id);return screen(p)}}:{})}}};

test('due follow-ups are verified first (followup:true), then new prospects',async()=>{
  const at=Date.parse('2026-11-25T05:00:00Z'); // Wednesday: EU window opens 07:00, US 13:00
  const state={prospects:{
    n1:mk('n1',{score:95}),n2:mk('n2',{score:90}),
    fu:mk('fu',{status:'sent',domain:'fu.co.uk',email:'editor@fu.co.uk',history:[{type:'initial',at:iso(at-7*864e5),mode:'send',to:'editor@fu.co.uk',message_id:'<lf-a-b@sender.example>'}]}),
    // Restored from the Sent folder (no message id): never followed up, so no credit is spent on it.
    unthreaded:mk('unthreaded',{status:'sent',domain:'un.co.uk',email:'editor@un.co.uk',history:[{type:'initial',at:iso(at-8*864e5),mode:'send',to:'editor@un.co.uk',reconciled:true}]}),
    early:mk('early',{status:'sent',history:[{type:'initial',at:iso(at-2*864e5),mode:'send'}]}), // not due for days
    replied:mk('replied',{status:'sent',replied_at:iso(at),history:[{type:'initial',at:iso(at-9*864e5),mode:'send'}]})}};
  const {asked,mailer}=recorder();
  const r=await preverify({state,mailer,max:5,now:()=>new Date(at)});
  assert.deepEqual(asked,['fu:fu','n1','n2']);assert.equal(r.followups_checked,1);assert.equal(r.followups_verified,1);
  assert.equal(state.prospects.fu.status,'sent','a follow-up proof never changes the conversation');assert.ok(usableVerification(state.prospects.fu.recipient_proof.verification,'editor@fu.co.uk'));
  const off=recorder();state.prospects.fu.recipient_proof=undefined;
  await preverify({state:{prospects:{fu:state.prospects.fu}},mailer:off.mailer,max:5,followups:false,now:()=>new Date(at)});
  assert.deepEqual(off.asked,[],'no follow-up proofs while follow-ups are not being sent');
});

test('checking stops once proofs fill the day\'s remaining sending capacity',async()=>{
  const at=Date.parse('2026-11-25T05:00:00Z');
  const fresh=()=>({prospects:{a:mk('a',{score:99}),b:mk('b',{score:90}),c:mk('c',{score:80})}});
  let s=fresh(),{asked,mailer}=recorder();
  const r=await preverify({state:s,mailer,max:10,cap:2,now:()=>new Date(at)});
  assert.deepEqual(asked,['a','b']);assert.equal(r.capacity_full,1,'a third proof would expire unused');
  // Proofs already in hand count, and so do today's sends.
  s=fresh();s.prospects.a.recipient_proof=proofFor(s.prospects.a);s.prospects.sent=mk('sent',{status:'sent',history:[{type:'initial',at:iso(at-3600e3),mode:'send'}]});
  ({asked,mailer}=recorder());await preverify({state:s,mailer,max:10,cap:3,now:()=>new Date(at)});
  assert.deepEqual(asked,['b'],'cap 3 - 1 sent today - 1 proof in hand = 1 more');
  // A failed check does not use up a slot.
  s=fresh();({asked,mailer}=recorder({answer:p=>p.id==='a'?{ok:false,reason:'no_verified_mailbox',detail:'mailbox_unknown'}:proofFor(p)}));
  await preverify({state:s,mailer,max:10,cap:1,now:()=>new Date(at)});assert.deepEqual(asked,['a','b']);
  // Today full (cap reached): plan for tomorrow's window, if it is within the horizon.
  s=fresh();s.prospects.x=mk('x',{status:'sent',history:[1,2].map(i=>({type:'initial',at:iso(Date.parse('2026-11-25T14:00:00Z')-i*60e3),mode:'send'}))});
  ({asked,mailer}=recorder());const late=await preverify({state:s,mailer,max:10,cap:2,now:()=>new Date('2026-11-25T15:00:00Z')});
  assert.deepEqual(asked,[],'US inboxes open again tomorrow 13:00 (22 h away): a proof bought now would expire');assert.equal(late.capacity_full,3);
  s=fresh();for(const p of Object.values(s.prospects)){p.domain=p.id+'.co.uk';p.email=`editor@${p.domain}`}
  s.prospects.x=mk('x',{status:'sent',history:[1,2].map(i=>({type:'initial',at:iso(Date.parse('2026-11-25T14:00:00Z')-i*60e3),mode:'send'}))});
  ({asked,mailer}=recorder());await preverify({state:s,mailer,max:10,cap:2,now:()=>new Date('2026-11-25T15:00:00Z')});
  assert.deepEqual(asked,['a','b'],'EU inboxes: tomorrow 07:00 is within the horizon and tomorrow has a fresh cap');
});

test('a follow-up due later today keeps a credit reserved',async()=>{
  const at=Date.parse('2026-11-25T00:30:00Z'); // horizon ends 20:30; the follow-up is due 20:45 (US window open until 21:00)
  const state={prospects:{n:mk('n'),fu:mk('fu',{status:'sent',history:[{type:'initial',at:'2026-11-19T20:45:00.000Z',mode:'send',message_id:'<lf-a-b@sender.example>'}]})}};
  let {asked,mailer}=recorder({credits:()=>1});
  let r=await preverify({state,mailer,max:5,now:()=>new Date(at)});
  assert.deepEqual(asked,[],'the last credit is kept for the follow-up');assert.equal(r.reserved_for_followups,1);assert.equal(r.out_of_credits,true);
  ({asked,mailer}=recorder({credits:()=>2}));r=await preverify({state,mailer,max:5,now:()=>new Date(at)});
  assert.deepEqual(asked,['n']);
  // Three hours later the follow-up is inside the horizon and is verified first.
  ({asked,mailer}=recorder({credits:()=>2}));await preverify({state,mailer,max:5,now:()=>new Date(at+3*3600e3)});
  assert.deepEqual(asked,['fu:fu']);
});

test('weekend: leftover credits screen the queue, and a screen never becomes a send proof',async()=>{
  const sat=Date.parse('2026-11-28T19:00:00Z'); // Saturday evening: the Saturday-morning windows have closed, Monday is beyond the horizon
  const state={prospects:{a:mk('a',{score:40}),b:mk('b'),c:mk('c'),d:mk('d'),e:mk('e'),fu:mk('fu',{status:'sent',history:[{type:'initial',at:iso(sat-8*864e5),mode:'send',message_id:'<lf-a-b@sender.example>'}]})}};
  const results={a:{ok:false,reason:'screen_only',screened:'valid',email:'editor@a.com'},b:{ok:false,reason:'screen_only',screened:'invalid',detail:'mailbox_invalid'},
    c:{ok:false,reason:'screen_only',screened:'catch_all',detail:'mailbox_accept_all'},d:{ok:false,reason:'screen_only',screened:'unknown',detail:'mailbox_verification_unavailable'},
    e:{ok:false,reason:'jurisdiction_consent_required',detail:'jurisdiction_consent_required'}};
  const {asked,mailer}=recorder({screen:p=>results[p.id],credits:o=>o.screen?10:10});
  const r=await preverify({state,mailer,max:10,now:()=>new Date(sat)});
  assert.ok(asked.every(x=>x.startsWith('screen:')),'no send-proof check once Saturday\'s windows have closed');assert.ok(!asked.includes('screen:fu'),'follow-ups are not screened');
  const {a,b,c,d,e}=state.prospects;
  assert.equal(a.prescreen.result,'valid');assert.equal(a.status,'ready');assert.equal(a.recipient_proof,undefined);assert.equal(a.contact_quality,undefined);
  assert.equal(b.status,'contact_unverifiable');assert.equal(c.status,'contact_unverifiable');assert.equal(d.prescreen,undefined,'no answer: screened again later');
  assert.deepEqual([e.status,e.contact_quality.detail,e.prescreen],['ready','jurisdiction_consent_required',undefined],'a free rule failed before any check: an ordinary hold');
  assert.deepEqual([r.screened,r.prescreen_valid,r.prescreen_retired,r.checked],[3,1,2,0]);
  // Monday: the screened inbox ranks first in its window, and still needs a fresh, real check before any send.
  assert.ok(creditValue({},a,50,sat)>creditValue({},mk('x'),100,sat));
  const mon=recorder();await preverify({state:{prospects:{a,x:mk('x',{score:90})}},mailer:mon.mailer,max:1,now:()=>new Date('2026-11-30T05:00:00Z')});
  assert.deepEqual(mon.asked,['a']);
  // Nothing screened again within a week, and nothing without credits.
  const again=recorder({screen:p=>results[p.id]});await preverify({state:{prospects:{a}},mailer:again.mailer,max:5,now:()=>new Date(sat+3600e3)});assert.deepEqual(again.asked,[]);
  const broke=recorder({screen:p=>results[p.id],credits:()=>0});const br=await preverify({state:{prospects:{x:mk('x')}},mailer:broke.mailer,max:5,now:()=>new Date(sat)});
  assert.deepEqual(broke.asked,[]);assert.equal(br.out_of_credits,true);
});

test('screening runs only when the credits would otherwise expire',async()=>{
  const state=()=>({prospects:{a:mk('a'),uk:mk('uk',{domain:'uk.co.uk',email:'editor@uk.co.uk'})}});
  // Friday night verifies for Saturday morning (EU 08:00, US 14:00 UTC); Saturday 13:00 verifies for the US window only;
  // Saturday evening screens; Sunday morning saves credits for Monday; Sunday noon verifies for Monday 07:00.
  for(const [when,expect] of [['2026-11-27T22:00:00Z',['a','uk']],['2026-11-28T13:00:00Z',['a']],['2026-11-28T19:00:00Z',['screen:a','screen:uk']],['2026-11-29T09:00:00Z',[]],['2026-11-29T12:00:00Z',['uk']]]){
    const {asked,mailer}=recorder({screen:()=>({ok:false,reason:'screen_only',screened:'valid'})});
    await preverify({state:state(),mailer,max:5,now:()=>new Date(when)});
    assert.deepEqual(asked.sort(),expect,when);
  }
  // Saturday sending off: Friday night screens again, as before.
  try{setSendPolicy({saturday:false});
    const {asked,mailer}=recorder({screen:()=>({ok:false,reason:'screen_only',screened:'valid'})});
    await preverify({state:state(),mailer,max:5,now:()=>new Date('2026-11-27T22:00:00Z')});
    assert.deepEqual(asked.sort(),['screen:a','screen:uk']);
  }finally{setSendPolicy({saturday:true})}
});

test('a real weekend screen with the verifier: stored as screen-only, refused by every send gate, re-bought before a send',async()=>{
  const email='editor@pub.example',calls=[];let now=Date.parse('2026-11-28T10:00:00Z');
  const state={};
  const fetchImpl=async(u,o={})=>{calls.push({u,method:o.method||'GET'});
    if(u.endsWith('/credits/balance'))return {status:200,json:async()=>({freeCredits:20})};
    if(o.method==='POST')return {status:200,json:async()=>({overview:{id:'j',status:'Completed'},entries:{data:[{inputData:email,emailAddress:email,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false}]}})};
    return {status:200,json:async()=>({})}};
  const make=()=>new RecipientVerifier({state,now:()=>now,fetchImpl,resolveMx:async()=>[{exchange:'mx.pub.example'}],
    env:{EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25',VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',HUNTER_API_KEY:'real-looking-key',HUNTER_DAILY_LIMIT:'5'},
    fetchPage:async u=>({status:200,url:u,body:`<h1>Editorial inquiries</h1><a href="mailto:${email}">Editor</a>`})});
  const p={id:'p',domain:'pub.example',page_url:'https://pub.example/guide/',email_source:'https://pub.example/contact/',email,status:'ready',history:[]};
  const r=await make().verify(p,{prescreen:true});
  assert.equal(r.ok,false);assert.equal(r.screened,'valid');assert.equal(r.verification,undefined);
  assert.equal(applyProof(state,p,{...r,ok:true}),false,'even a forged ok cannot pass without a usable verification');
  const stored=Object.values(state.email_verifications)[0];assert.equal(stored.screen_only,true);assert.equal(usableVerification(stored,email,now),false);
  assert.equal(calls.filter(c=>c.u.includes('hunter')).length,0,'screening never spends Hunter budget');
  assert.deepEqual(state.verify_ledger.map(x=>[x.checks,x.credits,x.screen_only,x.valid]),[[1,1,1,1]]);
  // The SMTP gate refuses it too: the same verdict made a minute ago on the real clock is refused only because it is a screen.
  const checked=Date.now()-60e3;
  const fresh={...stored,checked_at:new Date(checked).toISOString(),expires_at:new Date(checked+864e5).toISOString()};
  assert.equal(usableVerification({...fresh,screen_only:undefined},email),true);assert.equal(usableVerification(fresh,email),false);
  const transport=gmailTransport({GMAIL_ADDRESS:'me@example.com',GMAIL_APP_PASSWORD:'not-real'});
  await assert.rejects(transport.send({to:email,raw:'x',recipientProof:{email,verification:fresh,evidence:{source:'https://pub.example/contact/'},publisher_domain:'pub.example'}}),/SMTP blocked/);
  // Sunday 22 h later, still under 24 h: the cached screen is not reused; a fresh check is bought and that one is a proof.
  now+=22*3600e3;const posts=calls.filter(c=>c.method==='POST').length;
  const real=await make().verify(p);assert.equal(real.ok,true);assert.equal(calls.filter(c=>c.method==='POST').length,posts+1);
  assert.equal(real.verification.screen_only,undefined);assert.ok(usableVerification(real.verification,email,now));
});

test('existing catch-all holds leave the ready queue at once',async()=>{
  const t=iso(Date.now()),state={prospects:{a:mk('a',{contact_quality:{status:'held',detail:'catch_all_domain',checked_at:t}}),b:mk('b',{contact_quality:{status:'held',detail:'mailbox_accept_all',checked_at:t}}),
    c:mk('c',{contact_quality:{status:'held',detail:'mailbox_unknown',checked_at:t}})}};
  const {mailer}=recorder();const r=await preverify({state,mailer,max:0,now:()=>new Date('2026-11-25T05:00:00Z')});
  assert.equal(r.catch_all_retired,2);assert.deepEqual(Object.values(state.prospects).map(p=>p.status),['contact_unverifiable','contact_unverifiable','ready']);
});

// v8 CV-1: one send proof per publisher family (the domain, its parent or a subdomain). Only one of them could ever be
// emailed within 90 days, so a second proof would waste a credit or a day's sending slot.
const AT=Date.parse('2026-11-25T05:00:00Z'); // Wednesday
const fam=(id,domain,extra={})=>mk(id,{domain,email:`editor@${domain}`,page_url:`https://${domain}/${id}`,...extra});
test('CV-1: a publisher reached through two of our sites gets one proof; the next publisher gets the other slot',async()=>{
  const state={prospects:{a:fam('a','pub.com',{site:'site-a.com',score:99}),b:fam('b','pub.com',{site:'site-b.com',score:95,email:'news@pub.com'}),c:fam('c','other.com',{score:80})}};
  const {asked,mailer}=recorder(),r=await preverify({state,mailer,max:10,cap:2,now:()=>new Date(AT)});
  assert.deepEqual(asked,['a','c']);assert.equal(r.same_publisher,1);assert.equal(r.capacity_full,undefined);
  assert.equal(state.prospects.b.status,'ready','the sibling stays queued (not retired, not marked duplicate)');assert.equal(state.prospects.b.recipient_proof,undefined);
  // the same address on both prospects: still one check
  const same={prospects:{a:fam('a','pub.com',{score:99}),b:fam('b','pub.com',{score:95,site:'site-b.com'}),c:fam('c','other.com',{score:80})}},s=recorder();
  await preverify({state:same,mailer:s.mailer,max:10,cap:2,now:()=>new Date(AT)});assert.deepEqual(s.asked,['a','c']);
});
test('CV-1: blog.pub.com and pub.com are one family; sibling subdomains on a shared host are not',async()=>{
  const state={prospects:{a:fam('a','blog.pub.com',{score:99}),b:fam('b','pub.com',{score:95}),c:fam('c','other.com',{score:80})}};
  const one=recorder();const r=await preverify({state,mailer:one.mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(one.asked,['a','c']);assert.equal(r.same_publisher,1);
  const sub={prospects:{j:fam('j','jane.substack.com',{score:99}),k:fam('k','bob.substack.com',{score:95})}},two=recorder();
  const q=await preverify({state:sub,mailer:two.mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(two.asked,['j','k']);assert.equal(q.same_publisher,undefined);
});
test('CV-1: a sibling already holding a usable proof means no check for the other; a held top sibling leaves the next its turn',async()=>{
  const held=fam('a','pub.com',{score:99});held.recipient_proof=proofFor(held);
  const state={prospects:{a:held,b:fam('b','pub.com',{score:95,email:'news@pub.com'}),c:fam('c','other.com',{score:80})}};
  const {asked,mailer}=recorder(),r=await preverify({state,mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(asked,['c']);assert.equal(r.same_publisher,1);
  // the first sibling's check fails: the publisher has no proof, so its other address may be checked in the same pass
  const s2={prospects:{a:fam('a','pub.com',{score:99}),b:fam('b','pub.com',{score:95,email:'news@pub.com'})}};
  const h=recorder({answer:p=>p.id==='a'?{ok:false,reason:'no_verified_mailbox',detail:'mailbox_invalid'}:proofFor(p)});
  const q=await preverify({state:s2,mailer:h.mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(h.asked,['a','b']);assert.equal(q.same_publisher,undefined);assert.equal(q.verified,1);
});
test('CV-1 runOutreach: while a verified sibling waits (its page has its emails for today), the other buys no proof and stays queued',async()=>{
  const now=new Date().toISOString(),site={domain:'gearuptofit.com',topic:'running shoes'};
  const A={url:'https://gearuptofit.com/a/',title:'Shoe Finder',type:'interactive_tool',interactive:true,words:1500,description:'Find running shoes by gait.'};
  const B={url:'https://gearuptofit.com/b/',title:'Trail Shoe Guide',type:'practical_guide',words:1500,description:'Pick trail running shoes.'};
  const pr=(id,domain,asset,x={})=>({id,domain,site:site.domain,page_url:`https://${domain}/${id}`,title:'Running shoes',email:`editor@${domain}`,email_source:`https://${domain}/contact/`,
    qv:QUALIFY_VERSION,status:'ready',history:[],asset_url:asset.url,...x});
  const v=pr('v','pub.com',A,{score:90}),w=pr('w','blog.pub.com',B,{score:95,email:'news@blog.pub.com',email_source:'https://blog.pub.com/contact/'});v.recipient_proof=proofFor(v);
  // the page of the verified sibling already has its PER_ASSET_DAILY first emails today
  const done=id=>({id,domain:`${id}.org`,status:'sent',asset_url:A.url,history:[{type:'initial',at:now,mode:'send',to:`x@${id}.org`,message_id:`<${id}@x>`}]});
  const state={prospects:{v,w,d1:done('d1'),d2:done('d2')},reply_health:{status:'ok',checked_at:now},sent_reconciled_at:now,suppression:{},contacted:{}};
  const asked=[],sent=[];
  const r=await runOutreach({state,assets:[A,B],sites:[site],writer:new PitchWriter({senderName:'Alex'}),log:()=>{},
    mailer:{authorizeRecipient:async q=>{asked.push(q.id);return q.id==='v'?q.recipient_proof&&{ok:true,...q.recipient_proof}:proofFor(q)},send:async m=>sent.push(m),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Alex',gapMs:()=>0,sendWindow:false}});
  assert.deepEqual(asked,[],'no credit for the sibling');assert.equal(sent.length,0);assert.equal(r.same_publisher_deferred,1);
  assert.equal(w.status,'ready','not marked skipped_duplicate: the verified sibling may still be held');assert.equal(w.recipient_proof,undefined);
});

// v8 CV-3: preverify buys no proof for a prospect the send loop would skip anyway (eligible: our site known, its page not
// blocked, the site has a pitchable page). v8 CV-7: no send proofs while the send stage is known blocked (Gmail login,
// SENDER_NAME, Sent-folder check); only credits that would expire are used, on screens that are never a proof.
test('CV-3: preverify never asks a prospect the send loop could not use (not_sendable), and without the filter nothing changes',async()=>{
  const state={prospects:{a:mk('a',{score:99}),blocked:mk('blocked',{score:98}),c:mk('c',{score:80})}};
  const {asked,mailer}=recorder(),r=await preverify({state,mailer,max:10,cap:5,now:()=>new Date(AT),eligible:p=>p.id!=='blocked'});
  assert.deepEqual(asked,['a','c']);assert.equal(r.not_sendable,1);assert.equal(state.prospects.blocked.status,'ready');
  const s={prospects:{a:mk('a',{score:99}),blocked:mk('blocked',{score:98})}},all=recorder();
  const q=await preverify({state:s,mailer:all.mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(all.asked,['a','blocked']);assert.equal(q.not_sendable,undefined);
  // a filter that throws is fail-safe: the prospect is just not pre-verified (the send loop still checks it before any send)
  const t={prospects:{a:mk('a')}},th=recorder();await preverify({state:t,mailer:th.mailer,max:10,cap:5,now:()=>new Date(AT),eligible:()=>{throw Error('x')}});
  assert.deepEqual(th.asked,[]);
});
test('CV-7: while sending is blocked, preverify buys no proof; in the last hours before the reset it only screens',async()=>{
  const fresh=()=>({prospects:{a:mk('a',{score:99}),b:mk('b',{score:90})}});
  const morning=fresh(),m=recorder({screen:p=>({ok:false,reason:'screen_only',screened:'valid',email:p.email})});
  const r=await preverify({state:morning,mailer:m.mailer,max:10,cap:5,now:()=>new Date('2026-11-25T10:00:00Z'),sendBlocked:true});
  assert.deepEqual(m.asked,[]);assert.equal(r.send_blocked,true);assert.equal(r.checked,0);
  const evening=fresh(),e=recorder({screen:p=>({ok:false,reason:'screen_only',screened:'valid',email:p.email})});
  const q=await preverify({state:evening,mailer:e.mailer,max:10,cap:5,now:()=>new Date('2026-11-25T20:00:00Z'),sendBlocked:true});
  assert.ok(e.asked.length>0);assert.ok(e.asked.every(x=>x.startsWith('screen:')),e.asked.join());assert.equal(q.send_blocked,true);
  for(const p of Object.values(evening.prospects))assert.equal(p.recipient_proof,undefined,'no proof written');
  // not blocked: the same evening buys proofs as before
  const open=fresh(),o=recorder();await preverify({state:open,mailer:o.mailer,max:10,cap:5,now:()=>new Date('2026-11-25T20:00:00Z')});
  assert.ok(o.asked.some(x=>!x.startsWith('screen:')));
});

// Review fix W1-T2-C2 / W1T2-S2: a sibling's proof defers the others only while that sibling can still be sent. One the send
// loop can never use (no pitchable page, blocked page, its site in an outage, a site we no longer run, an owner hold) neither
// starves the publisher in runOutreach nor covers it in the next preverify, and it gets no new credit there.
const SH={domain:'gearuptofit.com',topic:'running shoes'},NP={domain:'nopitch.com',topic:'running shoes'};
const SA={url:'https://gearuptofit.com/a/',title:'Shoe Finder',type:'interactive_tool',interactive:true,words:1500,description:'Find running shoes by gait.'};
const SN={url:'https://nopitch.com/n/',title:'Shoe Notes',type:'practical_guide',words:1500,description:'Notes on running shoes.'};
const spr=(id,domain,site,asset,x={})=>({id,domain,site:site.domain,page_url:`https://${domain}/${id}`,title:'Running shoes',email:`editor@${domain}`,email_source:`https://${domain}/contact/`,
  qv:QUALIFY_VERSION,status:'ready',history:[],asset_url:asset.url,...x});
const starve=({stuck='no_pitchable_page',qProof=true}={})=>{const now=new Date().toISOString();
  const q=spr('q','pub.com',stuck==='stale_asset'?{domain:'gone.com'}:NP,SN,{score:99}),p=spr('p','blog.pub.com',SH,SA,{score:50,email:'news@blog.pub.com',email_source:'https://blog.pub.com/contact/'});
  if(qProof)q.recipient_proof=proofFor(q);
  const state={prospects:{q,p},reply_health:{status:'ok',checked_at:now},sent_reconciled_at:now,suppression:{},contacted:{},...(stuck==='owner_held'?{paused_sites:{'nopitch.com':{at:now}}}:{})};
  const asked=[],sent=[],config={mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Alex',gapMs:()=>0,sendWindow:false,
    pickAsset:(x,site)=>stuck==='no_pitchable_page'&&site.domain==='nopitch.com'?null:undefined,
    ...(stuck==='asset_not_indexable'?{blockedAssets:new Set([normUrl(SN.url)])}:{}),...(stuck==='asset_site_failing'?{failingSites:new Set(['nopitch.com'])}:{})};
  const mailer={authorizeRecipient:async x=>{asked.push(x.id);return x.recipient_proof&&usableVerification(x.recipient_proof.verification,x.email)?{ok:true,...x.recipient_proof}:proofFor(x)},send:async m=>sent.push(m),draft:async()=>{}};
  return {q,p,state,asked,sent,args:{state,assets:[SA,SN],sites:[SH,NP],writer:new PitchWriter({senderName:'Alex'}),log:()=>{},mailer,config}}};
test('C2/S2: a verified sibling the send loop can never use does not hold back the sendable one (it is verified and sent this cycle)',async()=>{
  for(const stuck of ['no_pitchable_page','asset_not_indexable','asset_site_failing','stale_asset','owner_held']){
    const f=starve({stuck}),r=await runOutreach(f.args);
    assert.equal(r.same_publisher_deferred,undefined,stuck);assert.equal(r.sent,1,stuck);assert.equal(f.p.status,'sent',stuck);assert.deepEqual(f.asked,['p'],stuck);
  }
});
test('C2/S2: preverify after the send loop: a stuck holder covers nothing and buys no credit; the sendable sibling is checked',async()=>{
  const f=starve();delete f.p;delete f.state.prospects.p; // the cycle's send loop sees only the stuck one
  await runOutreach(f.args);assert.equal(f.q.status,'ready');
  const sib=spr('p','blog.pub.com',SH,SA,{score:50,email:'news@blog.pub.com'});f.state.prospects.p=sib;delete f.q.recipient_proof; // its proof expired
  const {asked,mailer}=recorder(),r=await preverify({state:f.state,mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(asked,['p']);assert.equal(r.same_publisher,undefined);assert.equal(r.not_sendable,1);
  // a holder with a proof that is still usable does not cover the publisher either
  const g=starve();delete g.state.prospects.p;await runOutreach(g.args);g.state.prospects.p=spr('p','blog.pub.com',SH,SA,{score:50,email:'news@blog.pub.com'});
  const h=recorder(),s=await preverify({state:g.state,mailer:h.mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(h.asked,['p']);assert.equal(s.same_publisher,undefined);
  // without a send loop this cycle (another state), preverify is as before: the top sibling is checked, the other covered
  const k=starve({qProof:false}),m=recorder(),t=await preverify({state:k.state,mailer:m.mailer,max:10,cap:5,now:()=>new Date(AT)});
  assert.deepEqual(m.asked,['q']);assert.equal(t.same_publisher,1);
});

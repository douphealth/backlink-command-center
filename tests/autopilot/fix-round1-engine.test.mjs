// Fix round 1 (engine): answers to publisher replies and the recipient, privacy and log rules around them.
//  - R4X-1  the no-fee 3-way counter goes only to the first fee request of a conversation the owner has not handled
//  - R4X-2  a reply that rules out swaps (curly apostrophes and the usual wordings) never gets the swap offer
//  - R4X-5  a counter-offer draft the owner sent settles the fee flag, so a plain yes to it is confirmed
//  - R4X-6  an old reply is never answered automatically (a draft instead)
//  - R4R1-E2E-1  an automatic answer sent by a cycle that was never published is found in Sent: never sent twice
//  - R4R1-E2E-2  automatic answers keep the recipient's business hours (never on Sunday or at night), spaced like pitches
//  - R4R1-E2E-3  a fee request waiting for its automatic answer is not an owner decision
//  - R4R1-S2  free-webmail and third-party addresses are never a recipient, also on a "useful contacts" directory
//  - R4R1-S3  an unmatched reply from webmail with our exact subject stops the follow-up of the prospect it names
//  - R4P-1  the link-gap stage logs counts only, and never mines a publisher we pitched, queued or suppressed
//  - R4P-2  the pitch writer never quotes the model's or provider's text in the public log
// No network and no paid call: mail, verification, DNS and providers are in-memory fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {processReplies,reconcileSent,runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {answerReplies,rulesOutSwaps,ownerDecisionPending} from '../../scripts/autopilot/replies.mjs';
import {applyOwnerActions} from '../../scripts/autopilot/owner-actions.mjs';
import {hunterVerdict,extractEditorialCandidates,pageKind} from '../../scripts/autopilot/recipient-policy.mjs';
import {replySignals,diagnose} from '../../scripts/autopilot/health.mjs';
import {funnel} from '../../scripts/autopilot/run.mjs';
import {linkGapTargets,discoverProspects,findContact} from '../../scripts/autopilot/prospect.mjs';
import {PitchWriter} from '../../scripts/autopilot/pitch.mjs';
import {SITES} from '../../functions/_lib/sites.js';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};


const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),older=(d=8)=>iso(Date.now()-d*DAY);
const MID='<lf-fee1@owned.example>',C=SITES[1].domain;
const OFFER={partner_site:C,partner_page:`https://${C}/plants-that-look-like-spider-plants/`,partner_title:'Plants That Look Like Spider Plants',
  their_url:'https://pub.example/r/',their_title:'Houseplant resources',score:9};
const ASSET={url:'https://owned.example/tool/',title:'Mouse Proofing Planner | Owned',description:'A free planner that shows which gaps to seal first, room by room.'};
const pros=(extra={})=>({id:'a',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',title:'Houseplant resources',email:'ed@pub.example',author:'Jane Doe',status:'sent',qv:99,
  asset_url:ASSET.url,asset_title:'Mouse Proofing Planner',last_subject:'Resource for your page',
  history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older(3),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}],...extra});
const inbox=(...msgs)=>({recentHeaders:async()=>Object.assign(msgs,{complete:true,cursor:{mailbox:'x',uidvalidity:'1',uid:msgs.length}})});
let n=0;
const msg=(body,extra={})=>({uid:String(++n),messageId:`<f${n}z@pub.example>`,from:'ed@pub.example',subject:'Re: Resource for your page',
  date:new Date().toUTCString(),inReplyTo:MID,references:MID,autoSubmitted:'',body,...extra});
const stateOf=(...ps)=>({prospects:Object.fromEntries(ps.map(p=>[p.id,p])),suppression:{},contacted:{}});
const decode=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8').replace(/\r\n/g,'\n')};
const idOf=raw=>raw.match(/^Message-ID:\s*(<[^>]+>)/mi)?.[1];
function proof(q){const t=Date.now(),email=q.email;return {ok:true,email,evidence:{source:`https://${q.domain}/contact/`,email,rank:95,observed_at:iso(t)},
  verification:hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,t)}}
const transport=(auth=proof)=>{const m={drafts:[],sent:[],checks:0};m.draft=async r=>{m.drafts.push(r)};m.send=async x=>{m.sent.push(x)};m.authorizeRecipient=async q=>{m.checks++;return auth(q)};return m};
// sendWindow:false: these tests are about other gates (the send-window gate has its own tests below).
const CFG={replyMode:'draft',mode:'send',fromAddress:'me@owned.example',senderName:'Sam',sendWindow:false,exchange:{scope:'pitches',mode:'abc',replies:'send',perPartnerPage:2}};
const current=(state,t=Date.now())=>Object.assign(state,{reply_health:{status:'ok',checked_at:iso(t)},sent_reconciled_at:iso(t)});
const partner=(o=OFFER)=>async()=>o?{...o}:null;
const theirs=async p=>({...OFFER,their_url:p.page_url}); // the offer for whichever publisher is answered
const answer=(state,m,{config={},exchangePartner=partner(),now}={})=>answerReplies({state:current(state,now?now():Date.now()),mailer:m,writer:null,assets:[ASSET],
  config:{...CFG,...config,exchange:{...CFG.exchange,...config.exchange}},exchangePartner,...(now?{now}:{})});
const sentFolder=list=>({sentRecipients:async()=>Object.assign(list,{complete:true})});

// ---------- R4X-1 ----------
test('R4X-1: no automatic counter once the owner handled the fee request in Gmail, or after an earlier fee request',async()=>{
  for(const [first,label] of [['We charge $80 for a link.','no related page in the first cycle'],['Our fee is $80; we do not do swaps.','their first reply ruled out swaps']]){
    const p=pros(),state=stateOf(p);
    await processReplies({state,imap:inbox(msg(first,{date:new Date(Date.now()-2*3600e3).toUTCString()}))});
    await reconcileSent({state,imap:sentFolder([])});
    const m1=transport();await answer(state,m1,{exchangePartner:partner(null)});
    assert.equal(m1.sent.length,0,label);
    // The owner answers by hand in Gmail (no id of ours): settled, and the conversation is theirs.
    const owner=[{to:'ed@pub.example',at:iso(Date.now()-3600e3),message_id:'<CAF123@mail.gmail.com>'}];
    await reconcileSent({state,imap:sentFolder(owner)});
    assert.equal(p.owner_decision,'answered_in_gmail',label);
    await processReplies({state,imap:inbox(msg('Here is the PayPal invoice for the $80 as agreed.'))});
    await reconcileSent({state,imap:sentFolder(owner)});
    const m=transport(),r=await answer(state,m);
    assert.equal(m.sent.length,0,`${label}: no automatic counter inside a negotiation the owner handles`);
    assert.equal(m.drafts.length,0,label);assert.ok(!p.paid_counter_at,label);assert.notEqual(p.owner_decision,'fee_declined_exchange_offered',label);
    assert.equal(p.reply_draft.reason,'paid_placement',label);assert.equal(r.owner_needed,1,label);
  }
});

test('R4X-1: the owner answered before the first cycle: the publisher\'s next payment message gets no counter',async()=>{
  const p=pros(),state=stateOf(p),owner=[{to:'ed@pub.example',at:iso(Date.now()-2*3600e3),message_id:'<CAF9@mail.gmail.com>'}];
  await processReplies({state,imap:inbox(msg('We charge $80 for a link.',{date:new Date(Date.now()-3*3600e3).toUTCString()}))});
  await reconcileSent({state,imap:sentFolder(owner)});
  const m=transport();await answer(state,m);assert.equal(m.sent.length+m.drafts.length,0,'answered by the owner: nothing to answer');
  await processReplies({state,imap:inbox(msg('Great, here is the PayPal invoice for the $80.'))});
  await reconcileSent({state,imap:sentFolder(owner)});
  const m2=transport();await answer(state,m2);
  assert.equal(m2.sent.length,0);assert.equal(p.reply_draft.reason,'paid_placement');assert.ok(p.needs_owner&&!p.owner_decided_at);
});

test('R4X-1: "Mark handled" on the dashboard is remembered when a later fee message re-opens the flag',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('We charge $80 for a link.',{date:new Date(Date.now()-3*3600e3).toUTCString()}))});
  const m0=transport();await answer(state,m0,{exchangePartner:partner(null)});assert.equal(m0.sent.length,0);
  const r=applyOwnerActions(state,keyed([{a:'decided',id:'a',at:iso()}]),{key:TKEY,now:()=>new Date(Date.now()+60e3)});
  assert.equal(r.applied,1,JSON.stringify(r));assert.ok(p.owner_settled_at,'kept apart from owner_decided_at');
  await processReplies({state,imap:inbox(msg('Following up: our fee for the link is $80.'))});
  assert.ok(p.needs_owner&&!p.owner_decided_at,'a new fee message re-opens the flag');
  const m=transport();await answer(state,m);assert.equal(m.sent.length+m.drafts.length,0);assert.equal(p.reply_draft.reason,'paid_placement');
});

test('R4X-1: the first fee request still gets the counter, also one flagged before the rule existed',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a do-follow link. Payment via PayPal.'))});
  const m=transport();await answer(state,m);assert.equal(m.sent.length,1);assert.equal(p.history.at(-1).kind,'paid_counter');
  const q=pros({needs_owner:true,condition:'paid',awaiting_us:true}),s2=stateOf(q);
  q.history.push({type:'reply',at:older(2),from:'ed@pub.example',sentiment:'neutral',condition:'paid',message_id:'<old1@pub.example>',subject:'Re: Resource for your page',excerpt:'We charge 150 USD per link.'});
  q.reply_draft={for:'<old1@pub.example>',at:older(2),mode:'none',reason:'paid_placement'};
  const m2=transport();await answer(s2,m2);assert.equal(m2.sent.length,1,'the reply being answered is the first fee request');
});

// ---------- R4X-2 ----------
test('R4X-2: a reply that rules out swaps, in any of the usual wordings, never gets the swap offer',async()=>{
  const held=['Our fee is $80; we don’t do swaps.','Our fee is $80, we won’t do reciprocal links.','We only do paid placements, not link exchanges. It is $100 per post.',
    'Link exchanges aren\'t something we do; our rate is $80 per link.','Sorry, we are not open to swaps. Our fee for a link is $90.','Paid links only ($75), we stopped doing exchanges a while ago.',
    'Swaps are not something we do. The fee is $60.','Our fee is $80; we don\'t do swaps.','We do not offer link exchanges. Price: $70.'];
  for(const body of held){
    assert.equal(rulesOutSwaps(body),true,body);
    const p=pros(),state=stateOf(p);await processReplies({state,imap:inbox(msg(body))});
    const m=transport(),r=await answer(state,m);
    assert.equal(m.sent.length+m.drafts.length,0,body);assert.ok(!p.exchange&&!p.paid_counter_at,body);
    if(p.awaiting_us){assert.equal(p.reply_draft.reason,'paid_placement',body);assert.equal(r.owner_needed,1,body)}
  }
  for(const body of ['We charge $120 for a do-follow link. Payment via PayPal.','Our price is $90 per link, happy to discuss.'])assert.equal(rulesOutSwaps(body),false,body);
});

test('R4X-2: an earlier reply in the conversation that ruled out swaps still counts',async()=>{
  const p=pros(),state=stateOf(p);state.migrations={reply_status_v2:older(30),reply_class_v4:older(30)};
  p.history.push({type:'reply',at:older(1),from:'ed@pub.example',sentiment:'positive',message_id:'<s1@pub.example>',subject:'Re: Resource for your page',excerpt:'Thanks, it looks useful. Just so you know, we don’t do link swaps.'});
  p.reply_draft={for:'<s1@pub.example>',at:older(1),mode:'draft'};
  await processReplies({state,imap:inbox(msg('Our fee for a link is $80.'))});
  const m=transport();await answer(state,m);assert.equal(m.sent.length+m.drafts.length,0);assert.equal(p.reply_draft.reason,'paid_placement');
});

// ---------- R4X-5 ----------
test('R4X-5: the owner sent the counter-offer draft and the publisher said yes before the next cycle: the yes is confirmed',async()=>{
  for(const [label,config] of [['EXCHANGE_REPLIES=draft',{exchange:{replies:'draft'}}],['send-gated draft',{mode:'draft'}]]){
    const p=pros(),state=stateOf(p);
    await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a link. Payment via PayPal.',{date:new Date(Date.now()-3*3600e3).toUTCString()}))});
    const m=transport();await answer(state,m,{config});const d=p.history.at(-1);
    assert.equal(d.kind,'paid_counter',label);assert.equal(d.via,'draft',label);
    await processReplies({state,imap:inbox(msg('Sure, deal.',{inReplyTo:d.message_id,references:`${MID} ${d.message_id}`,date:new Date(Date.now()-3600e3).toUTCString()}))});
    assert.equal(p.exchange?.status,'accepted',label);
    assert.ok(p.owner_decided_at,`${label}: sending the counter-offer settled the fee request`);assert.equal(p.owner_decision,'fee_declined_exchange_offered',label);
    await reconcileSent({state,imap:sentFolder([{to:'ed@pub.example',at:iso(Date.now()-2*3600e3),message_id:d.message_id}])});
    const m2=transport(),r=await answer(state,m2,{config});
    assert.equal(r.owner_needed,0,label);assert.equal(m2.sent.length+m2.drafts.length,1,`${label}: ${JSON.stringify(r)}`);assert.equal(p.history.at(-1).kind,'exchange',label);
    assert.ok(!ownerDecisionPending(p),label);
  }
});

test('R4X-5: a second fee request after the counter-offer draft is not settled by sending the draft',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('We charge $120 for a link.',{date:new Date(Date.now()-5*3600e3).toUTCString()}))});
  const m=transport();await answer(state,m,{config:{exchange:{replies:'draft'}}});const d=p.history.at(-1);
  await new Promise(r=>setTimeout(r,5));
  // The owner sends the draft; their next message, written after it, asks for the fee again.
  await processReplies({state,imap:inbox(msg('Any news? The fee is still $120.',{date:new Date(Date.now()-3600e3).toUTCString()}))});
  await reconcileSent({state,imap:sentFolder([{to:'ed@pub.example',at:iso(Date.now()-2*3600e3),message_id:d.message_id}])});
  assert.equal(p.exchange?.status,'offered');assert.ok(p.needs_owner&&!p.owner_decided_at,'the newer fee request still waits for the owner');
});

// ---------- R4X-6 ----------
test('R4X-6: a reply weeks old is never answered automatically: a draft for the owner instead',async()=>{
  for(const days of [85,40,15]){
    const p=pros({needs_owner:true,condition:'paid',awaiting_us:true,history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older(days+35),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}]}),state=stateOf(p);
    p.history.push({type:'reply',at:older(days),written_at:older(days),from:'ed@pub.example',sentiment:'neutral',condition:'paid',message_id:`<old${days}@pub.example>`,subject:'Re: Resource for your page',excerpt:'We charge 150 USD per link.'});
    p.reply_draft={for:`<old${days}@pub.example>`,at:older(days),mode:'none',reason:'paid_placement'};
    const m=transport();await answer(state,m);
    assert.equal(m.sent.length,0,`${days} days`);assert.equal(m.drafts.length,1,`${days} days`);assert.equal(p.reply_draft.reason,'stale_reply',`${days} days`);
    assert.equal(m.checks,0,'no verification credit for it');
  }
  const p=pros(),state=stateOf(p);await processReplies({state,imap:inbox(msg('Sure, the fee is $50.'))});
  const m=transport();await answer(state,m);assert.equal(m.sent.length,1,'a fresh one still goes out');
});

// ---------- R4R1-E2E-1 ----------
test('R4R1-E2E-1: an automatic answer from a cycle that was never published is restored from Sent: no second answer',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a do-follow link. Payment via PayPal.',{date:new Date(Date.now()-3600e3).toUTCString()}))});
  const snapshot=JSON.stringify(state);
  const m=transport();await answer(state,m);assert.equal(m.sent.length,1);const id=idOf(m.sent[0].raw);assert.ok(id);
  // The cycle's results were never committed: the next cycle starts from the old vault.
  const st=JSON.parse(snapshot),q=st.prospects.a;
  const index=new Map();
  const rs=await reconcileSent({state:st,index,imap:sentFolder([{to:'ed@pub.example',at:older(3),message_id:MID},{to:'ed@pub.example',at:iso(),message_id:id}])});
  assert.equal(q.awaiting_us,false,'our own answer closes the conversation');assert.ok(!q.owner_answered_at,'it is not the owner\'s answer');
  assert.ok(q.paid_counter_at,'a fee request answered by us counts as countered');assert.equal(rs.answers_restored,1);
  const h=q.history.find(x=>x.type==='answer');assert.equal(h.via,'send');assert.equal(h.reconciled,true);assert.equal(h.message_id,id);
  const m2=transport();await answer(st,m2,{config:{sentIndex:index}});assert.equal(m2.sent.length,0);assert.equal(m2.drafts.length,0);
});

test('R4R1-E2E-1: an automatic send is refused when this cycle\'s Sent index shows mail to them after their reply',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a link.',{date:new Date(Date.now()-3600e3).toUTCString()}))});
  const index=new Map([['ed@pub.example',Date.now()-60e3]]);
  const m=transport();await answer(state,m,{config:{sentIndex:index}});
  assert.equal(m.sent.length,0);assert.equal(p.reply_draft.reason,'sent_after_reply');assert.equal(m.checks,0);
});

// ---------- R4R1-E2E-2 ----------
const replyAt=(p,t,body='Thanks! We charge $120 for a link. Payment via PayPal.')=>{p.needs_owner=true;p.condition='paid';p.awaiting_us=true;p.last_reply_at=iso(t);
  p.history.push({type:'reply',at:iso(t),written_at:iso(t),from:'ed@pub.example',sentiment:'neutral',condition:'paid',message_id:`<w${t}@pub.example>`,subject:'Re: Resource for your page',excerpt:body})};
test('R4R1-E2E-2: automatic answers wait for the recipient\'s business hours (never on Sunday or at night), then go out',async()=>{
  for(const [domain,when] of [['pub.co.uk','2026-11-29T10:00:00Z'],['pub.com','2026-12-02T02:00:00Z'],['pub.com','2026-11-28T20:00:00Z']]){
    const T=Date.parse(when),p=pros({domain,email:`ed@${domain}`,page_url:`https://${domain}/r/`,history:[{type:'initial',mode:'send',to:`ed@${domain}`,at:iso(T-3*DAY),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}]}),state=stateOf(p);
    replyAt(p,T-3600e3);p.history.at(-1).from=`ed@${domain}`;
    const m=transport(),r=await answer(state,m,{config:{sendWindow:true},now:()=>T,exchangePartner:theirs});
    assert.equal(m.sent.length,0,`${domain} at ${when}`);assert.equal(m.drafts.length,0,'waits: no draft');assert.equal(m.checks,0,'no credit spent outside the window');
    assert.equal(r.waiting_for_window,1);assert.equal(p.awaiting_us,true);assert.ok(!ownerDecisionPending(p,T),'not an owner decision while it waits');
  }
  // Monday 15:00 UTC: inside the US window, the answer goes out.
  const T=Date.parse('2026-11-30T15:00:00Z'),p=pros({domain:'pub.com',email:'ed@pub.com',page_url:'https://pub.com/r/',history:[{type:'initial',mode:'send',to:'ed@pub.com',at:iso(T-3*DAY),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}]}),state=stateOf(p);
  replyAt(p,T-3600e3);p.history.at(-1).from='ed@pub.com';
  const m=transport();await answer(state,m,{config:{sendWindow:true},now:()=>T,exchangePartner:theirs});assert.equal(m.sent.length,1);
});

test('R4R1-E2E-2: production config keeps the gate on, and consecutive automatic answers are spaced',async()=>{
  const {loadConfig}=await import('../../scripts/autopilot/run.mjs');
  const cfg=loadConfig({},[]);assert.equal(cfg.outreach.sendWindow,true);assert.equal(typeof cfg.outreach.gapMs,'function');
  const ps=[0,1].map(i=>pros({id:`p${i}`,domain:`pub${i}.example`,email:`ed@pub${i}.example`,page_url:`https://pub${i}.example/r/`,history:[{type:'initial',mode:'send',to:`ed@pub${i}.example`,at:older(3),message_id:`<lf-g${i}@owned.example>`,sender_name:'Alex',subject:'Resource'}]}));
  const state=stateOf(...ps);for(const p of ps){replyAt(p,Date.now()-3600e3);p.history.at(-1).from=p.email}
  const gaps=[];const m=transport();
  await answerReplies({state:current(state),mailer:m,writer:null,assets:[ASSET],config:{...CFG,gapMs:()=>{gaps.push(1);return 1}},exchangePartner:theirs});
  assert.equal(m.sent.length,2);assert.equal(gaps.length,1,'one gap between two automatic answers');
});

// ---------- R4R1-E2E-3 ----------
test('R4R1-E2E-3: a fee request waiting for tomorrow\'s credits raises no owner decision; after the wait it does',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a link. Payment via PayPal.'))});
  const m=transport(()=>({ok:false,reason:'mailbox_verifalia_free_credits_used_up'})),r=await answer(state,m);
  assert.equal(r.waiting_for_credits,1);assert.equal(m.sent.length+m.drafts.length,0);
  assert.equal(funnel(state).needs_owner,0);assert.deepEqual(replySignals(state).owner_conditions,{});assert.equal(replySignals(state).replies_unanswered,0);
  assert.equal(replySignals(state).answers_due,1);
  const codes=diagnose({funnel:funnel(state),signals:replySignals(state)}).map(x=>x.code);
  assert.ok(!codes.includes('owner_decision_pending'),codes.join());assert.ok(!codes.includes('replies_waiting'),codes.join());
  // A week later the answer is no longer due: the reply is the owner's again.
  assert.equal(ownerDecisionPending(p,Date.now()+8*DAY),true);
  // Credits are back: the answer goes out and nothing is due any more.
  const m2=transport();await answer(state,m2);assert.equal(m2.sent.length,1);assert.equal(p.answer_due,undefined);
});

// ---------- R4R1-S3 ----------
test('R4R1-S3: an unmatched reply from webmail with our exact subject stops the follow-up of the prospect it names',async()=>{
  const SUBJ='Raised bed guide for your soil page',G='<lf-abc123-x1@owned.example>';
  const state={prospects:{g1:{id:'g1',site:'owned.example',domain:'gardenblog.net',page_url:'https://gardenblog.net/raised-beds/',email:'ed@gardenblog.net',status:'sent',qv:99,
    history:[{type:'initial',mode:'send',to:'ed@gardenblog.net',at:older(6.5),message_id:G,subject:SUBJ}]}},suppression:{},contacted:{'gardenblog.net':older(6.5)},
    migrations:{reply_status_v2:iso(0),reply_class_v4:iso(0)}};
  const r=await processReplies({state,imap:inbox({uid:'1',messageId:'<r1@mail.gmail.com>',from:'jane.gardens@gmail.com',subject:'Re: '+SUBJ,date:new Date().toUTCString(),inReplyTo:'',references:'',autoSubmitted:'',body:'I will add it to the soil page this week.'})});
  assert.deepEqual(r.unmatched_replies_by_tie,{our_subject:1});assert.equal(r.followups_stopped,1);
  assert.equal(state.prospects.g1.no_followup,true);assert.equal(state.prospects.g1.no_followup_reason,'unmatched_reply');
});

// ---------- R4R1-S2 ----------
test('R4R1-S2: free-webmail and third-party addresses are never a candidate, on a "useful contacts" directory or anywhere',()=>{
  const domain='villagenews.net',dir='<html><body><main><h1>Useful contacts</h1><ul><li>Parish magazine (editor: Jane Smith): janeparish@gmail.com</li><li>Newsletter contributions: villagenewsletter@gmail.com</li><li>Council office: info@council.gov.uk</li></ul></main></body></html>';
  for(const path of ['/contacts/','/useful-contacts/','/contact/','/about/'])
    assert.deepEqual(extractEditorialCandidates(dir,`https://${domain}${path}`,{domain,source:pageKind(`https://${domain}${path}`)}),[],path);
  // A named author's webmail is webmail too (RECIPIENT-SAFETY rule 2).
  assert.deepEqual(extractEditorialCandidates('<p>Written by Jane Smith. Email me: janesmith@gmail.com</p>','https://janesblog.example/author/jane-smith/',{domain:'janesblog.example',author:'Jane Smith',source:'author'}),[]);
  // The publisher's own addresses still count.
  const own=extractEditorialCandidates('<p>Editorial submissions: editor@villagenews.net</p>',`https://${domain}/contacts/`,{domain,source:'contact'});
  assert.deepEqual(own.map(c=>c.email),['editor@villagenews.net']);
});

test('R4R1-S2: contact discovery following a "Useful contacts" link finds the publisher\'s own inbox, never the directory\'s webmail',async()=>{
  const B='villagenews.net',resp=b=>new Response(b,{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
  const web=async url=>{const u=new URL(url);
    if(/^\/contacts\/?$/.test(u.pathname))return resp('<html><body><main><h1>Useful contacts</h1><ul><li>Parish magazine (editor: Jane Smith): janeparish@gmail.com</li></ul></main></body></html>');
    if(/^\/contact\/?$/.test(u.pathname))return resp('<html><body><main><h1>Contact us</h1><p>Say hello: hello@villagenews.net</p></main></body></html>');
    return resp('<html><body><main><h1>Village news</h1><a href="/contacts/">Useful contacts</a> <a href="/contact/">Contact</a></main></body></html>')};
  const r=await findContact(`https://${B}/fete-2026/`,'<html><body><main><p>Village fete</p><a href="/contacts/">Useful contacts</a> <a href="/contact/">Contact</a></main></body></html>',{fetchImpl:web});
  assert.notEqual(r?.email,'janeparish@gmail.com');assert.doesNotMatch(JSON.stringify(r||{}),/gmail/);
});

// ---------- R4P-1 ----------
test('R4P-1: automatic link-gap targets never include a publisher we pitched, queued, suppressed or skipped',()=>{
  const site={domain:'micegoneguide.com',competitors:['victorpest.com']};
  const state={linkgap:{'micegoneguide.com|victorpest.com':{at:older(10),offset:10,total:10}},contacted:{'pitched.example':older(3)},suppression:{'opted.example':{reason:'Opt-out',at:older(9)}},
    owner_skipped:{'skipped.example':older(2)},prospects:{q:{id:'q',site:'micegoneguide.com',domain:'blog.queued.example',status:'ready'}},
    serp_hosts:{'micegoneguide.com':{'pitched.example':3,'opted.example':3,'skipped.example':3,'queued.example':3,'rival.example':2}}};
  assert.deepEqual(linkGapTargets([site],state,{max:5}).map(j=>j.target),['rival.example']);
});

test('R4P-1: the link-gap log line names no target host, only counts and our own site',async()=>{
  const logs=[],site={domain:'micegoneguide.com',topic:'mice',competitors:['victorpest.com']};
  const state={queries:{},domains:{},prospects:{},suppression:{},contacted:{},linkgap:{},serp_hosts:{}};
  const dfs={enabled:true,canSpend:()=>true,backlinks:async()=>({items:[],total:0}),serp:async()=>({items:[]})};
  await discoverProspects({state,sites:[site],dfs,assets:[],log:m=>logs.push(m),linkgapCalls:1,queriesPerRun:0,fetchImpl:async()=>new Response('',{status:404})}).catch(()=>{});
  const line=logs.find(l=>/^link gap/.test(l));
  assert.ok(line,logs.join('\n'));assert.doesNotMatch(line,/victorpest/);assert.match(line,/micegoneguide\.com/);
});

// ---------- R4P-2 ----------
test('R4P-2: a model answer outside the format, a non-JSON body or an HTTP error is never quoted in the log',async()=>{
  const facts=/Rosalind|Greenleaf|Snake Plant|rosalinds-plants|janes/i;
  for(const [status,type,body] of [[200,'application/json',JSON.stringify({choices:[{message:{content:'Hi Rosalind Greenleaf, I just read "Rosalind\'s Snake Plant Care Diary" on rosalinds-plants.example and loved it.'}}]})],
    [200,'text/plain','Rosalind Greenleaf snake plant diary at rosalinds-plants.example'],[500,'text/plain','upstream failed while writing to Rosalind Greenleaf at rosalinds-plants.example']]){
    const logs=[];
    const fetchImpl=async url=>String(url).endsWith('/models')?new Response(JSON.stringify({data:[{id:'test-model'}]}),{status:200,headers:{'content-type':'application/json'}})
      :new Response(body,{status,headers:{'content-type':type}});
    const w=new PitchWriter({senderName:'Alex',providers:[{name:'groq',label:'Groq',base:'https://api.groq.example/openai/v1',key:'k',model:'test-model'}],fetchImpl,log:m=>logs.push(String(m)),sleep:async()=>{}});
    const p={id:'p1',site:'plantastichaven.com',domain:'rosalinds-plants.example',page_url:'https://rosalinds-plants.example/snake-plant-care/',title:"Rosalind's Snake Plant Care Diary",author:'Rosalind Greenleaf',kind:'resource'};
    const out=await w.write(p,{url:'https://plantastichaven.com/snake-plant-watering-calculator/',title:'Snake plant watering calculator',site:'plantastichaven.com'},{domain:'plantastichaven.com'},{});
    assert.equal(out.writer,'template');
    assert.ok(logs.length>0);for(const l of logs)assert.doesNotMatch(l,facts,l);
  }
});

test('R4R1-E2E-1, R4R1-E2E-2: the cycle hands the answer stage its Sent-folder index and the outreach config (send window, gap)',async()=>{
  const {readFile}=await import('node:fs/promises');
  const run=await readFile(new URL('../../scripts/autopilot/run.mjs',import.meta.url),'utf8');
  const stage=run.slice(run.indexOf("stage('reply_drafts'"),run.indexOf("stage('forms'"));
  assert.match(stage,/answerReplies\(\{state,writer,mailer,config:\{\.\.\.cfg\.outreach,[^}]*sentIndex\}/);
  assert.ok(run.indexOf('const sentIndex=new Map()')<run.indexOf("stage('reply_drafts'"),'the index is filled by the Sent-folder check first');
});

// A publisher who asks for money gets the owner's standing answer once: no fee, a 3-way exchange instead (a link to their
// article from a related page on another of our sites, C). It goes out by itself under every recipient gate (EXCHANGE_REPLIES
// 'send', the default, even with REPLY_MODE=draft), or as a draft. A second fee request, a reply that rules out swaps, a held
// prospect or no related page leaves it with the owner. A plain yes to the offer is then confirmed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {processReplies} from '../../scripts/autopilot/outreach.mjs';
import {answerReplies,templateAnswer} from '../../scripts/autopilot/replies.mjs';
import {relevance,LOOSE} from '../../scripts/autopilot/exchange.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const iso=(ms=Date.now())=>new Date(ms).toISOString(),older=(d=8)=>iso(Date.now()-d*864e5);
const MID='<lf-fee1@owned.example>',C=SITES[1].domain;
const OFFER={partner_site:C,partner_page:`https://${C}/plants-that-look-like-spider-plants/`,partner_title:'Plants That Look Like Spider Plants',
  their_url:'https://pub.example/r/',their_title:'Houseplant resources',score:9};
const ASSET={url:'https://owned.example/tool/',title:'Mouse Proofing Planner | Owned',description:'A free planner that shows which gaps to seal first, room by room.'};
const pros=(extra={})=>({id:'a',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',title:'Houseplant resources',email:'ed@pub.example',author:'Jane Doe',status:'sent',qv:99,
  asset_url:ASSET.url,asset_title:'Mouse Proofing Planner',last_subject:'Resource for your page',
  history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older(3),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}],...extra});
const inbox=(...msgs)=>({recentHeaders:async()=>Object.assign(msgs,{complete:true,cursor:{mailbox:'x',uidvalidity:'1',uid:msgs.length}})});
let n=0;
const msg=(body,extra={})=>({uid:String(++n),messageId:`<r${n}x@pub.example>`,from:'ed@pub.example',subject:'Re: Resource for your page',
  date:new Date().toUTCString(),inReplyTo:MID,references:MID,autoSubmitted:'',body,...extra});
const stateOf=(...ps)=>({prospects:Object.fromEntries(ps.map(p=>[p.id,p])),suppression:{},contacted:{}});
const decode=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8').replace(/\r\n/g,'\n')};
function proof(q){const t=Date.now(),email=q.email;return {ok:true,email,evidence:{source:`https://${q.domain}/contact/`,email,rank:95,observed_at:iso(t)},
  verification:hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,t)}}
const transport=(auth=proof)=>{const m={drafts:[],sent:[],checks:0};m.draft=async r=>{m.drafts.push(r)};m.send=async x=>{m.sent.push(x)};m.authorizeRecipient=async q=>{m.checks++;return auth(q)};return m};
// sendWindow:false: these tests are about other gates (the send window has its own tests in fix-round1-engine.test.mjs).
const CFG={replyMode:'draft',mode:'send',fromAddress:'me@owned.example',senderName:'Sam',sendWindow:false,exchange:{scope:'pitches',mode:'abc',replies:'send',perPartnerPage:2}};
const current=state=>Object.assign(state,{reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso()});
const partner=(o=OFFER)=>{const calls=[];const f=async(p,site,opts)=>{calls.push(opts||{});return o?{...o}:null};f.calls=calls;return f};
const answer=(state,m,{config={},exchangePartner=partner()}={})=>answerReplies({state:current(state),mailer:m,writer:null,assets:[ASSET],config:{...CFG,...config,exchange:{...CFG.exchange,...config.exchange}},exchangePartner});
const feeReply=async(p,state,body='Thanks! We charge $120 for a do-follow link in an existing article. Payment via PayPal.')=>{await processReplies({state,imap:inbox(msg(body))});return p};

test('a fee request gets the no-fee 3-way offer automatically, even with REPLY_MODE=draft, and the offer is on record',async()=>{
  const p=pros(),state=stateOf(p);await feeReply(p,state);
  assert.equal(p.needs_owner,true);assert.equal(p.condition,'paid');assert.equal(p.awaiting_us,true);
  const m=transport(),ex=partner(),r=await answer(state,m,{exchangePartner:ex});
  assert.equal(m.sent.length,1,JSON.stringify(r));assert.equal(m.drafts.length,0);assert.equal(r.paid_countered,1);
  assert.deepEqual(ex.calls[0],{loose:true},'a fee request is matched with the wider topical rule');
  const body=decode(m.sent[0].raw);
  assert.match(body,/I don't pay for links or sponsored placements/);assert.match(body,new RegExp(OFFER.partner_page.replace(/[.?/]/g,'\\$&')));
  assert.match(body,/https:\/\/owned\.example\/tool\//);assert.ok(!/\$|120|paypal/i.test(body),'never repeats or prices their fee');
  assert.equal(p.exchange.status,'offered');assert.equal(p.exchange.partner_page,OFFER.partner_page);assert.ok(p.paid_counter_at);
  assert.equal(p.owner_decision,'fee_declined_exchange_offered');assert.ok(p.owner_decided_at);assert.equal(p.awaiting_us,false);
  assert.equal(p.history.at(-1).kind,'paid_counter');assert.equal(p.history.at(-1).via,'send');
});

test('a plain yes to the counter-offer is confirmed automatically (the second and last automatic answer)',async()=>{
  const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport();await answer(state,m);
  const ourId=p.history.at(-1).message_id;
  await processReplies({state,imap:inbox(msg('Sure, deal.',{inReplyTo:ourId,references:`${MID} ${ourId}`}))});
  assert.equal(p.exchange.status,'accepted');assert.equal(p.awaiting_us,true);assert.ok(!(p.needs_owner&&!p.owner_decided_at),'no owner flag for a yes');
  const r=await answer(state,m);assert.equal(m.sent.length,2,JSON.stringify(r));assert.equal(p.history.at(-1).kind,'exchange');
  assert.match(decode(m.sent[1].raw),/To confirm the details/);
});

test('a second fee request after the counter-offer goes to the owner, unanswered',async()=>{
  const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport();await answer(state,m);
  const ourId=p.history.at(-1).message_id;
  await processReplies({state,imap:inbox(msg('Sorry, we only do paid placements. The fee is $90.',{inReplyTo:ourId,references:`${MID} ${ourId}`}))});
  assert.equal(p.needs_owner,true);assert.ok(!p.owner_decided_at,'the new fee request is the owner\'s again');
  const r=await answer(state,m);assert.equal(m.sent.length,1);assert.equal(m.drafts.length,0);assert.equal(r.owner_needed,1);
  assert.equal(p.reply_draft.reason,'paid_placement');
});

test('no counter-offer when their reply rules out swaps, for a held prospect, or without a related page',async()=>{
  for(const body of ['We charge $50 per link. No link exchanges, sorry.','Our fee is $80; we do not do swaps.']){
    const p=pros(),state=stateOf(p);await feeReply(p,state,body);const m=transport(),r=await answer(state,m);
    // (The first also reads as a refusal: never answered at all.)
    assert.equal(m.sent.length+m.drafts.length,0,body);assert.ok(!p.paid_counter_at&&!p.exchange,body);
    if(p.awaiting_us){assert.equal(p.reply_draft.reason,'paid_placement',body);assert.equal(r.owner_needed,1)}
  }
  {const p=pros(),state=stateOf(p);await feeReply(p,state);state.paused_sites={'owned.example':iso()};const m=transport();await answer(state,m);
   assert.equal(m.sent.length+m.drafts.length,0,'paused site');assert.ok(!p.exchange)}
  {const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport(),r=await answer(state,m,{exchangePartner:partner(null)});
   assert.equal(m.sent.length+m.drafts.length,0,'no partner page');assert.equal(r.paid_no_partner,1);assert.equal(p.needs_owner,true)}
});

test('EXCHANGE_REPLIES=draft saves the counter-offer as a draft (held until sent); off leaves it flag-only',async()=>{
  {const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport(),r=await answer(state,m,{config:{exchange:{replies:'draft'}}});
   assert.equal(m.sent.length,0);assert.equal(m.drafts.length,1);assert.equal(r.paid_counter_drafts,1);assert.ok(p.exchange_draft,'the offer holds its page');
   assert.ok(!p.exchange,'on record only once sent');assert.equal(p.needs_owner,true);assert.match(decode(m.drafts[0]),/I don't pay for links/);
   // Never drafted twice.
   const again=await answer(state,m,{config:{exchange:{replies:'draft'}}});assert.equal(m.drafts.length,1,JSON.stringify(again))}
  {const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport();await answer(state,m,{config:{exchange:{replies:'off'}}});
   assert.equal(m.sent.length+m.drafts.length,0);assert.equal(p.reply_draft.reason,'paid_placement')}
});

test('every recipient gate still holds: another address, Stop/outreach off, no verification, out of credits waits',async()=>{
  {const p=pros(),state=stateOf(p);await processReplies({state,imap:inbox(msg('Our price is $100.',{from:'sales@pub.example'}))});
   const m=transport(),r=await answer(state,m);assert.equal(m.sent.length,0,'a reply from another address is never answered automatically');
   assert.equal(m.drafts.length,1);assert.equal(p.reply_draft.reason,'different_address',JSON.stringify(r))}
  {const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport();await answer(state,m,{config:{mode:'draft'}});
   assert.equal(m.sent.length,0);assert.equal(p.reply_draft.reason,'outreach_not_sending')}
  {const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport(()=>({ok:false,reason:'catch_all'}));await answer(state,m);
   assert.equal(m.sent.length,0);assert.equal(p.reply_draft.reason,'recipient_not_verified')}
  {const p=pros(),state=stateOf(p);await feeReply(p,state);const m=transport(()=>({ok:false,reason:'verification_budget_exhausted'}));const r=await answer(state,m);
   assert.equal(m.sent.length+m.drafts.length,0,'waits for tomorrow\'s credits');assert.equal(r.waiting_for_credits,1);assert.equal(p.awaiting_us,true);
   const m2=transport(),r2=await answer(state,m2);assert.equal(m2.sent.length,1,JSON.stringify(r2))}
  {const p=pros(),state=stateOf(p);await feeReply(p,state);state.suppression['ed@pub.example']={reason:'opt-out',at:iso()};const m=transport();await answer(state,m);
   assert.equal(m.sent.length+m.drafts.length,0,'suppressed')}
});

test('a fee request flagged before this rule existed gets the counter-offer once; an open 3-way offer is restated',async()=>{
  const p=pros({needs_owner:true,condition:'paid',awaiting_us:true}),state=stateOf(p);
  p.history.push({type:'reply',at:older(2),from:'ed@pub.example',sentiment:'neutral',condition:'paid',message_id:'<old1@pub.example>',subject:'Re: Resource for your page',excerpt:'We charge 150 USD per link.'});
  p.reply_draft={for:'<old1@pub.example>',at:older(2),mode:'none',reason:'paid_placement'};
  const m=transport();await answer(state,m);assert.equal(m.sent.length,1);assert.equal(p.history.at(-1).kind,'paid_counter');
  await answer(state,m);assert.equal(m.sent.length,1,'once');
  const q=pros({exchange:{...OFFER,status:'offered',offered_at:older(3),via:'email'}}),s2=stateOf(q);await feeReply(q,s2);
  const m2=transport(),ex=partner();await answer(s2,m2,{exchangePartner:ex});
  assert.equal(m2.sent.length,1);assert.equal(ex.calls.length,0,'the open offer is restated, no new pick');assert.ok(q.exchange.paid_counter_at);
});

test('the counter-offer text names no price and promises only the 3-way link; LOOSE widens the topical match a little',()=>{
  const t=templateAnswer('paid_counter',{anchor:'Mouse Proofing Planner',url:ASSET.url,offer:OFFER});
  assert.ok(!/\d+\s?(?:usd|\$|eur)|\$\d/i.test(t));assert.match(t,/separate site I run/);assert.match(t,/Would that work for you\?/);
  // Their article is about C's subject (both words of "spider plant" are in it): too few shared words for a cold pitch, enough for a
  // fee counter (LOOSE, R4X2-3).
  const c={head:['spider','plant'],body:['houseplant','light'],phrases:[]},want={head:new Set(['plant','houseplant']),ctx:new Set(['plant','houseplant','spider']),pairs:new Set()};
  assert.equal(relevance(c,want),0,'too thin for a cold pitch');assert.ok(relevance(c,want,LOOSE)>0,'enough for a fee counter');
  // C's own subject is missing from their article ("spider" is nowhere in it): never related, however many section words meet.
  assert.equal(relevance(c,{head:new Set(['plant','houseplant']),ctx:new Set(['plant','houseplant','light']),pairs:new Set()},LOOSE),0,'the title core is not covered');
  assert.equal(relevance(c,{head:new Set(['plant']),ctx:new Set(['plant','houseplant','light']),pairs:new Set()},LOOSE),0,'one subject word');
});

test('a first pitch with no closely related page still offers the exchange from one with the wider match',async()=>{
  const {runOutreach}=await import('../../scripts/autopilot/outreach.mjs');
  const calls=[],exchangePartner=(p,site,o={})=>{calls.push(!!o.loose);return o.loose?{...OFFER,their_url:p.page_url,their_title:p.title}:null};
  const p={id:'z',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',title:'Houseplant resources',email:'ed@pub.example',status:'ready',qv:99,score:5,asset_url:ASSET.url,asset_title:'Guide',history:[]};
  const state={prospects:{z:p},contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),ramp_started_at:older(30)};
  const writes=[];const writer={write:async(q,a,s,o)=>{writes.push(o);return {subject:'s',body:'b',...(o.exchange?{exchange:o.exchange,body:`b ${o.exchange.partner_site}`}:{})}}};
  await runOutreach({state,assets:[ASSET],sites:[{domain:'owned.example',topic:'mice'},...SITES],writer,mailer:{send:async()=>{},draft:async()=>{}},
    config:{mode:'send',dailyLimit:5,followupDays:6,fromAddress:'me@x.example',senderName:'A',gapMs:()=>0,sendWindow:false,exchange:{scope:'pitches',mode:'abc'},exchangePartner}});
  assert.deepEqual(calls,[false,true]);assert.ok(writes[0]?.exchange,'the pitch carries the offer');
});

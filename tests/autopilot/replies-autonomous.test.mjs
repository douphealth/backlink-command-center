// Autonomous answers (REPLY_MODE=send, the default since Dec 2026): what goes out by itself, what stays a draft, and drafts that
// are only reported when Gmail Drafts really holds them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {answerReplies,verifyDrafts} from '../../scripts/autopilot/replies.mjs';
import {replySignals} from '../../scripts/autopilot/health.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';

const iso=(ms=Date.now())=>new Date(ms).toISOString(),older=iso(Date.now()-8*864e5);
const decode=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8').replace(/\r\n/g,'\n')};
const proof=p=>{const t=Date.now(),email=p.email;return {ok:true,email,evidence:{source:'https://'+p.domain+'/contact/',email,rank:95,observed_at:iso(t)},
  verification:hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,t)}};
const ASSET={url:'https://owned.example/tool/',title:'Mouse Proofing Planner | Owned',description:'A free planner that shows which gaps to seal first, room by room, with a printable checklist.'};
const conv=(reply={},extra={})=>({id:'a',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',email:'ed@pub.example',author:'Jane Doe',status:'replied',asset_url:ASSET.url,asset_title:'Mouse Proofing Planner',awaiting_us:true,last_subject:'Resource for your page',
  history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older,message_id:'<lf-1@owned.example>',sender_name:'Alex'},
    {type:'reply',at:iso(),from:'ed@pub.example',sentiment:'neutral',question:false,message_id:'<their-1@pub.example>',in_reply_to:'<lf-1@owned.example>',subject:'Re: Resource for your page',excerpt:'Thanks for sending this.',...reply}],...extra});
const stateOf=(...ps)=>({prospects:Object.fromEntries(ps.map((p,i)=>[p.id+i,p])),suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso()});
const transport=()=>{const m={drafts:[],sent:[]};m.draft=async raw=>{m.drafts.push(raw)};m.send=async x=>{m.sent.push(x)};m.authorizeRecipient=async p=>proof(p);return m};
const CONFIG={replyMode:'send',mode:'send',fromAddress:'me@owned.example',senderName:'Sam',sendWindow:false,postalAddress:'PO Box 1, Town'};
const go=(state,m,writer=null,config={})=>answerReplies({state,mailer:m,writer,assets:[ASSET],config:{...CONFIG,...config}});
const writerSays=text=>({complete:async({check})=>{const why=check?.(text);return why?{why}:{text,writer:'ai'}}});

test('a fee request gets one polite no by itself, nothing priced or offered, and the conversation closes',async()=>{
  const p=conv({sentiment:'positive',condition:'paid',question:true,excerpt:'Sure, we can add it. Our fee is $80, is that OK?'}),m=transport();
  const r=await go(stateOf(p),m);
  assert.equal(m.sent.length,1);assert.equal(m.drafts.length,0);assert.equal(r.fee_declined,1);
  const body=decode(m.sent[0].raw);
  assert.match(body,/I don't pay for links or sponsored placements, so I'll leave it there\./);assert.ok(body.includes(ASSET.url));
  assert.doesNotMatch(body,/\$|in return|exchange|guest post|happy to pay/i);
  assert.deepEqual([p.awaiting_us,p.no_followup,!!p.fee_declined_at],[false,true,true]);
  // Once only: a second fee message in the same conversation is the owner's.
  p.awaiting_us=true;p.history.push({type:'reply',at:iso(),from:'ed@pub.example',sentiment:'neutral',condition:'paid',message_id:'<their-2@pub.example>',subject:'Re: x',excerpt:'OK, $60 then?'});
  const m2=transport();await go(stateOf(p),m2);assert.equal(m2.sent.length,0);assert.equal(p.reply_draft.reason,'paid_placement');
  // With REPLY_MODE=draft nothing goes out: the owner is flagged.
  const q=conv({condition:'paid',excerpt:'Our fee is $80.'}),m3=transport();await go(stateOf(q),m3,null,{replyMode:'draft'});
  assert.equal(m3.sent.length+m3.drafts.length,0);assert.equal(q.needs_owner,true);
});

test('a neutral reply or a question goes out by itself only as a checked AI answer that puts nothing off',async()=>{
  const ok=`Thanks for taking a look. The planner shows which gaps to seal first, room by room, with a printable checklist: ${ASSET.url}`;
  const p=conv({question:true,excerpt:'What does the planner cover?'}),m=transport();
  await go(stateOf(p),m,writerSays(ok));
  assert.equal(m.sent.length,1,'answered from the facts, checked');assert.ok(decode(m.sent[0].raw).includes('room by room'));
  // An answer that defers ("I'll check and come back") is a draft for the owner.
  const q=conv({question:true,excerpt:'Do you have data on rats too?'}),m2=transport();
  await go(stateOf(q),m2,writerSays(`I'll check whether we cover rats and get back to you soon. The planner is here: ${ASSET.url}`));
  assert.equal(m2.sent.length,0);assert.equal(m2.drafts.length,1);assert.equal(q.reply_draft.reason,'question');
  // A model answer that fails its checks (money) falls back to the template: a draft, never sent.
  const n=conv(),m3=transport();await go(stateOf(n),m3,writerSays(`Thanks! It costs nothing and we can pay for placement: ${ASSET.url}`));
  assert.equal(m3.sent.length,0);assert.equal(m3.drafts.length,1);
  // No writer at all: template, draft.
  const z=conv(),m4=transport();await go(stateOf(z),m4);assert.equal(m4.sent.length,0);assert.equal(m4.drafts.length,1);
  // A plain yes still goes out by itself.
  const y=conv({sentiment:'positive',excerpt:'Sure, happy to add it.'}),m5=transport();await go(stateOf(y),m5);assert.equal(m5.sent.length,1);
});

test('drafts are reported only when Gmail Drafts holds them; a vanished unsent draft is answered again, once',async()=>{
  const p=conv(),state=stateOf(p),m=transport();
  await go(state,m,null,{replyMode:'draft'});
  const mid=p.history.at(-1).message_id.toLowerCase();assert.equal(p.reply_draft.mode,'draft');
  // In Gmail Drafts: verified.
  let v=verifyDrafts(state,{drafts:Object.assign([{messageId:mid,inReplyTo:'',to:''}],{complete:true})});
  assert.deepEqual([v.present,v.gone],[1,0]);assert.ok(p.reply_draft.verified_at);
  // Unreadable: nothing is claimed.
  v=verifyDrafts(state,{drafts:null});assert.equal(v.unverified,1);assert.equal(p.reply_draft.verified_at,undefined);
  const later=Date.now()+3*36e5;
  assert.equal(replySignals(state,new Date(later)).replies_drafted,0,'an unverified draft is not reported as drafted');
  // Gone, nothing sent: handled again (here in send mode, so it can go out by itself; a neutral template stays a draft).
  v=verifyDrafts(state,{drafts:Object.assign([],{complete:true})});assert.equal(v.gone,1);
  const m2=transport();await go(state,m2);assert.equal(m2.drafts.length,1,'drafted again');assert.ok(p.reply_draft.gone_at);
  // Gone a second time: the owner's choice, left alone.
  v=verifyDrafts(state,{drafts:Object.assign([],{complete:true})});assert.equal(v.gone,0);const m3=transport();await go(state,m3);assert.equal(m3.drafts.length,0);
  // Sent by the owner (the Sent folder shows mail to them after the draft): the wait ends.
  const q=conv({message_id:'<their-9@pub.example>'}),s2=stateOf(q),m4=transport();await go(s2,m4,null,{replyMode:'draft'});
  v=verifyDrafts(s2,{drafts:Object.assign([],{complete:true}),sentIndex:new Map([['ed@pub.example',Date.now()+3600e3]])});
  assert.equal(v.sent_by_owner,1);assert.equal(q.awaiting_us,false);
});

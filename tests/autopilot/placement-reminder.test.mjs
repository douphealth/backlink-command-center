import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach,placementReminderDue,REMIND} from '../../scripts/autopilot/outreach.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {OPT_OUT} from '../../scripts/autopilot/pitch.mjs';
const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),iso=()=>new Date().toISOString();
const yes=(over={})=>({id:'y',domain:'pub.example',site:'owned.example',page_url:'https://pub.example/resources/',title:'Best Free Tools for Writers | Pub',
  asset_url:'https://owned.example/tool',asset_title:'Free Word Counter',email:'editor@pub.example',author:'Jo Smith',qv:2,status:'positive',
  history:[{type:'initial',mode:'send',at:ago(20),message_id:'<lf-1@owned.example>',subject:'A tool for your list',sender_name:'Owner'},
    {type:'reply',at:ago(12),sentiment:'positive',message_id:'<r1@pub.example>',excerpt:'Sure, I will add it this week.'},
    {type:'answer',via:'send',at:ago(12),message_id:'<lf-2@owned.example>'}],...over});
function proof(p){return {ok:true,email:p.email,evidence:{source:'https://pub.example/contact/',email:p.email,rank:95,observed_at:iso()},
  verification:hunterVerdict({data:{email:p.email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false,score:95}},p.email,Date.now())}}
const page=(withLink=false)=>`<html><head><title>Best Free Tools for Writers</title></head><body><main><h1>Best Free Tools for Writers</h1><p>${'Useful tools for writers. '.repeat(40)}</p><ul><li><a href="https://other.example/x">Other</a></li>${withLink?'<li><a href="https://owned.example/tool">Free Word Counter</a></li>':''}</ul></main></body></html>`;
function fixture(p,{linked=false}={}){
  const sent=[],state={prospects:{y:p},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  return {sent,state,args:{state,assets:[{url:'https://owned.example/tool',title:'Free Word Counter | Owned'}],sites:[{domain:'owned.example',topic:'writing tools'}],
    mailer:{authorizeRecipient:async x=>proof(x),send:async m=>sent.push(m),draft:async()=>{}},writer:{write:async()=>({subject:'x',body:'x'})},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@owned.example',senderName:'Owner',gapMs:()=>0,
      fetchImpl:async()=>new Response(page(linked),{status:200,headers:{'content-type':'text/html'}})}}};
}
const text=raw=>{const [h,b]=raw.split('\r\n\r\n');return /base64/i.test(h)?Buffer.from(b.replace(/\r\n/g,''),'base64').toString('utf8'):b};

test('a plain yes with no link after 10 days gets one reminder in their thread, with the URL and link text',async()=>{
  const p=yes(),f=fixture(p);const r=await runOutreach(f.args);
  assert.equal(r.placement_reminders,1);assert.equal(f.sent.length,1);
  const raw=f.sent[0].raw;assert.match(raw,/^In-Reply-To: <r1@pub\.example>/m);assert.match(raw,/^To: <editor@pub\.example>/m);
  const t=text(raw);assert.match(t,/^Hi Jo,/);assert.match(t,/Link: https:\/\/owned\.example\/tool/);assert.match(t,/Link text: Free Word Counter\r?\n/);assert.ok(t.includes(OPT_OUT));
  assert.match(t,/"Best Free Tools for Writers"/);assert.doesNotMatch(t,/…|\.\.\.|\| Owned/);
  assert.equal(p.status,'positive');assert.ok(p.placement_reminder_at);
  // Never twice.
  const again=await runOutreach(f.args);assert.equal(f.sent.length,1);assert.ok(!again.placement_reminders);
});

test('a link already on their page is left to the link check; no reminder',async()=>{
  const p=yes(),f=fixture(p,{linked:true});const r=await runOutreach(f.args);
  assert.equal(f.sent.length,0);assert.equal(r.reminder_link_found,1);assert.ok(p.next_link_check);
});

test('no reminder too early, too late, for a conditional yes, an owner-handled thread, or before we answered',()=>{
  assert.ok(placementReminderDue(yes()));
  const early=yes();early.history[1].at=ago(REMIND.afterDays-1);early.history[2].at=ago(REMIND.afterDays-1);assert.equal(placementReminderDue(early),false);
  const late=yes();late.history[1].at=ago(REMIND.maxDays+1);late.history[2].at=ago(REMIND.maxDays+1);assert.equal(placementReminderDue(late),false);
  const paid=yes();paid.history[1].condition='paid';assert.equal(placementReminderDue(paid),false);
  assert.equal(placementReminderDue(yes({condition:'reciprocal'})),false);
  assert.equal(placementReminderDue(yes({owner_answered_at:ago(11)})),false);
  assert.equal(placementReminderDue(yes({awaiting_us:true})),false);
  const unanswered=yes();unanswered.history.pop();assert.equal(placementReminderDue(unanswered),false);
  assert.equal(placementReminderDue(yes({status:'won'})),false);
  const later=yes();later.history.push({type:'reply',at:ago(11),sentiment:'neutral',excerpt:'Will do soon'});assert.equal(placementReminderDue(later),false);
});

test('every recipient gate still applies: suppression, no verification, owner switch-off',async()=>{
  {const f=fixture(yes());f.state.suppression['editor@pub.example']={reason:'opt-out'};await runOutreach(f.args);assert.equal(f.sent.length,0)}
  {const f=fixture(yes());f.args.mailer.authorizeRecipient=async()=>({ok:false,reason:'no_verified_mailbox'});await runOutreach(f.args);assert.equal(f.sent.length,0)}
  {const f=fixture(yes());f.args.config.placementReminders=false;await runOutreach(f.args);assert.equal(f.sent.length,0)}
});

import {assetStats,linkLikelihood,MIN_KIND_SENDS} from '../../scripts/autopilot/learn.mjs';
test('the queue learns which kinds of prospect answer: link gap up, unanswered resource pages down',()=>{
  const prospects={};let i=0;
  const add=(kind,n,{replied=0,positive=0}={})=>{for(let k=0;k<n;k++){const id=`${kind}${i++}`;prospects[id]={id,kind,asset_url:'https://owned.example/a',status:k<positive?'positive':'sent',
    ...(k<replied?{replied_at:'2026-12-01T00:00:00Z'}:{}),history:[{type:'initial',at:'2026-11-20T00:00:00Z'}]}}};
  add('linkgap',18,{replied:4,positive:2});add('resource',60,{replied:3});add('hn',MIN_KIND_SENDS-1);
  const m=assetStats({prospects});
  assert.ok(m.kinds.get('linkgap').lift>1.2);assert.ok(m.kinds.get('resource').lift<1);assert.equal(m.kinds.get('hn').lift,1,'too few to judge');
  const base={score:60,email:'editor@pub.example',domain:'pub.example',asset_url:'https://owned.example/b'};
  const gap=linkLikelihood({...base,kind:'linkgap'},{assets:m}),res=linkLikelihood({...base,kind:'resource'},{assets:m}),plain=linkLikelihood({...base,kind:'resource'},{assets:new Map()});
  assert.ok(gap>res);assert.ok(res<plain,'a kind that never answers moves down');
});

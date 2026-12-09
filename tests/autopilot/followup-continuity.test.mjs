// Follow-ups (VC-6, CONV-4): the step that draws most replies. One transient answer (an "unknown", a DNS timeout) cools a
// follow-up for 3 days instead of cancelling it; only an answer no wait can change (catch-all, invalid, no usable MX, a second
// unknown, the address no longer published) retires it, in pre-verification as in the send loop; and no follow-up goes out
// weeks after the pitch. Every follow-up still needs its own fresh positive mailbox check under 24 hours.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach,preverify,outreachStatus,retireFollowup,followupMaxDays} from '../../scripts/autopilot/outreach.mjs';
import {templatePitch} from '../../scripts/autopilot/pitch.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';

const iso=(ms=Date.now())=>new Date(ms).toISOString(),older=d=>iso(Date.now()-d*864e5);
const site={domain:'owned.example',topic:'gardening'};
const asset={url:'https://owned.example/planner/',title:'Garden Planner',type:'interactive_tool',interactive:true,description:'Plan beds by sun and season.',reasons:[]};
const fu=(id,{days=7,...o}={})=>({id,domain:`${id}.co.uk`,site:'owned.example',page_url:`https://${id}.co.uk/resources/`,title:'Garden resources',asset_url:asset.url,
  email:`editor@${id}.co.uk`,email_source:`https://${id}.co.uk/contact/`,qv:QUALIFY_VERSION,status:'sent',score:70,
  history:[{type:'initial',at:older(days),mode:'send',to:`editor@${id}.co.uk`,subject:'Garden Planner',message_id:`<lf-${id}@owned.example>`}],...o});
const proofOf=q=>{const t=Date.now();return {ok:true,email:q.email,evidence:{source:`https://${q.domain}/contact/`,email:q.email,rank:95,observed_at:iso(t)},
  verification:hunterVerdict({data:{email:q.email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},q.email,t)}};
const held=(detail,extra={})=>({ok:false,reason:'no_verified_mailbox',detail,...extra});
function fixture(prospects,{authorize=q=>proofOf(q),config={}}={}){
  const sent=[],checks=[],state={prospects,reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const writer={write:async(p,a,s,o={})=>templatePitch(p,a,{senderName:o.senderName,site:s})};
  const f={sent,checks,state,authorize};
  f.args={state,assets:[asset],sites:[site],writer,
    mailer:{authorizeRecipient:async q=>{checks.push(q.id);return f.authorize(q)},send:async m=>sent.push(m.to),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@owned.example',senderName:'Owner',gapMs:()=>0,sendWindow:false,...config}};
  return f;
}

test('CONV-4: one unknown answer or DNS timeout cools a follow-up for 3 days instead of cancelling it',async()=>{
  for(const [detail,extra] of [['mailbox_unknown'],['mx_dns_unverified'],['mailbox_unknown_server',{retry_after:iso(Date.now()+3*864e5)}],['jurisdiction_consent_required']]){
    const p=fu('blog'),f=fixture({p},{authorize:()=>held(detail,extra)});
    const r=await runOutreach(f.args);
    assert.equal(p.no_followup,undefined,detail);assert.equal(r.followups_retired,undefined,detail);assert.equal(p.contact_quality.status,'held',detail);assert.equal(r.followups,0);
    // The next cycles do not re-check it while the hold stands: no check slot, no page fetch, no credit.
    const again=await runOutreach(f.args);
    assert.deepEqual(f.checks,['blog'],detail);assert.equal(again.followup_cooling,1,detail);
    // Three days later it is checked again, and a fresh positive check sends it in the same thread.
    p.contact_quality.checked_at=older(3.1);delete p.contact_quality.retry_after;f.authorize=q=>proofOf(q);
    const later=await runOutreach(f.args);
    assert.equal(later.followups,1,detail);assert.equal(p.status,'followed_up',detail);assert.deepEqual(f.sent,['editor@blog.co.uk'],detail);
  }
});

test('CONV-4/VC-6: an answer no wait can change retires the follow-up, counted by reason',async()=>{
  const permanent=['mailbox_invalid','mailbox_accept_all','catch_all_domain','mx_null_mx','mx_no_explicit_mx','no_email_published','only_non_editorial_inbox_published','publisher_mismatch','mailbox_unknown_repeated'];
  for(const detail of permanent){
    const p=fu('blog'),f=fixture({p},{authorize:()=>held(detail)});
    const r=await runOutreach(f.args);
    assert.equal(p.no_followup,true,detail);assert.match(p.no_followup_reason,new RegExp(detail),detail);
    assert.equal(r.followups_retired,1,detail);assert.deepEqual(r.followups_retired_by,{[detail]:1},detail);
    await runOutreach(f.args);assert.equal(f.checks.length,1,'never checked again');
  }
  // Our side (credits, login, outage, time) never retires one, and the shared helper agrees.
  for(const detail of ['mailbox_verifalia_free_credits_used_up','mailbox_verification_unavailable','time_budget','publisher_pages_unreachable','email_source_unreachable','mailbox_unknown','mx_dns_unverified'])
    assert.equal(retireFollowup({},detail),false,detail);
  // Counts only, published with the outreach status (older records read from their reason).
  const state={prospects:{a:fu('a',{no_followup:true,no_followup_detail:'mailbox_invalid'}),b:fu('b',{no_followup:true,no_followup_reason:'Recipient no longer verifiable (mx_null_mx)'}),
    c:fu('c',{no_followup:true,no_followup_reason:'Received a duplicate email'}),d:fu('d',{no_followup:true,no_followup_detail:'followup_window_passed',no_followup_reason:'followup_window_passed'})}};
  const o=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:QUALIFY_VERSION});
  assert.deepEqual(o.followups_retired_by_detail,{mailbox_invalid:1,mx_null_mx:1,followup_window_passed:1});assert.doesNotMatch(JSON.stringify(o),/@/);
});

// The latest Wednesday 05:00 UTC up to now: the send loop reads the real clock, so a fixed date would age past FOLLOWUP_MAX_DAYS.
const lastWednesday=()=>{const d=new Date();d.setUTCHours(5,0,0,0);while(d.getUTCDay()!==3||d.getTime()>Date.now())d.setUTCDate(d.getUTCDate()-1);return d.getTime()};
test('VC-6: pre-verification retires a follow-up on such an answer, and a transient one waits; the send loop never bypasses it',async()=>{
  const at=lastWednesday(); // Wednesday: the UK window opens at 07:00
  const mk=id=>fu(id,{history:[{type:'initial',at:iso(at-7*864e5),mode:'send',to:`editor@${id}.co.uk`,message_id:`<lf-${id}@owned.example>`}]});
  // A permanent answer in pre-verification: retired there, so the send loop spends nothing on it.
  let p=mk('gone');const asked=[];let answer=()=>held('mailbox_invalid');
  const mailer={authorizeRecipient:async(q,o)=>{asked.push((o.followup?'fu:':'')+q.id);return answer(q)}};
  let s=await preverify({state:{prospects:{p}},mailer,max:5,now:()=>new Date(at)});
  assert.deepEqual(asked,['fu:gone']);assert.equal(p.no_followup,true);assert.equal(s.followups_retired,1);assert.deepEqual(s.followups_retired_by,{mailbox_invalid:1});
  const f=fixture({p});await runOutreach(f.args);assert.deepEqual(f.checks,[]);
  // A first "unknown": kept. The send loop does not re-check it during the hold (its re-check would only read the cached answer).
  p=mk('maybe');answer=()=>held('mailbox_unknown');asked.length=0;
  s=await preverify({state:{prospects:{p}},mailer,max:5,now:()=>new Date(at)});
  assert.equal(p.no_followup,undefined);assert.equal(s.followups_retired,undefined);
  const g=fixture({p},{authorize:()=>held('mailbox_recently_inconclusive')});const r=await runOutreach(g.args);
  assert.deepEqual(g.checks,[]);assert.equal(r.followup_cooling,1);
  // Three days on, the second unknown for that inbox retires it.
  p.contact_quality.checked_at=older(3.1);answer=()=>held('mailbox_unknown_repeated');
  await preverify({state:{prospects:{p}},mailer,max:5,now:()=>new Date(at)});
  assert.deepEqual(asked,['fu:maybe','fu:maybe']);assert.equal(p.no_followup,true);assert.match(p.no_followup_reason,/mailbox_unknown_repeated/);
});

test('CONV-4: no follow-up weeks after the pitch: past FOLLOWUP_MAX_DAYS it is retired without a check or a credit',async()=>{
  assert.equal(followupMaxDays(6),21,'default: 21 days after the first email');assert.equal(followupMaxDays(6,30),30);
  assert.equal(followupMaxDays(20),27,'never less than a week after the follow-up falls due');assert.equal(followupMaxDays(6,3),13);
  const p=fu('late',{days:22}),q=fu('ontime',{days:20}),f=fixture({p,q});
  const r=await runOutreach(f.args);
  assert.deepEqual(f.checks,['ontime']);assert.equal(r.followups,1);
  assert.equal(p.no_followup,true);assert.equal(p.no_followup_reason,'followup_window_passed');assert.equal(r.followups_expired,1);
  const g=fixture({x:fu('x',{days:22})},{config:{followupMaxDays:30}});await runOutreach(g.args);assert.deepEqual(g.checks,['x'],'FOLLOWUP_MAX_DAYS=30');
  // Pre-verification spends no credit on it either.
  const at=lastWednesday(),asked=[];
  const old={id:'old',...fu('old'),history:[{type:'initial',at:iso(at-22*864e5),mode:'send',to:'editor@old.co.uk',message_id:'<lf-old@owned.example>'}]};
  const s=await preverify({state:{prospects:{old}},mailer:{authorizeRecipient:async x=>{asked.push(x.id);return proofOf(x)}},max:5,now:()=>new Date(at)});
  assert.deepEqual(asked,[]);assert.equal(old.no_followup,true);assert.equal(old.no_followup_reason,'followup_window_passed');assert.equal(s.followups_expired,1);
  assert.equal(s.reserved_for_followups,undefined,'and keeps no credit for it');
});

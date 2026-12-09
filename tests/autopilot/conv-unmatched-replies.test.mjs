// CONV-7: a human answer (positive or neutral) that matches no prospect is no longer dropped without a trace. It is kept only
// with a strong tie to our outreach (one of our message ids, an id restored from Sent, our exact subject, or a publisher we
// emailed), in the vault for 60 days; the publisher it is tied to gets no follow-up; the public summary and the alert carry
// counts only. A bare Re:/Fwd: subject or our address quoted in the body is not enough (other mail has those too).
// Unmatched opt-outs are also counted by tie type, to tell real answers from weak ties.
import test from 'node:test';
import assert from 'node:assert/strict';
import {processReplies,runOutreach,outreachStatus,unmatchedReplyCounts,STRONG_TIES} from '../../scripts/autopilot/outreach.mjs';
import {diagnose} from '../../scripts/autopilot/health.mjs';
import {WARN_CODES,alertsOf} from '../../scripts/autopilot/notify.mjs';

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
const SITE='mysite.example',ME='me@mysite.example';
const pitched=(id,host,extra={})=>({id,site:SITE,domain:host,page_url:`https://${host}/post/`,email:`ed@${host}`,status:'sent',qv:99,asset_url:`https://${SITE}/guide/`,asset_title:'Guide',
  history:[{type:'initial',mode:'send',to:`ed@${host}`,at:ago(8),message_id:`<lf-${id}@mysite.example>`,subject:'A guide for your readers',sender_name:'Sam'}],...extra});
let n=0;
const mail=o=>({uid:String(++n),messageId:`<m${n}@mail.example>`,from:'someone@elsewhere.example',subject:'Hello',date:new Date().toUTCString(),inReplyTo:'',references:'',autoSubmitted:'',body:'Sounds great, happy to add it next week.',...o});
const run=(state,msgs)=>{const logs=[];return processReplies({state,imap:{recentHeaders:async()=>Object.assign(msgs,{complete:true})},self:ME,log:l=>logs.push(l)}).then(stats=>({stats,logs}))};
const base=()=>({prospects:{p1:pitched('p1','pub.example'),p2:pitched('p2','other.example')},contacted:{'pub.example':ago(8),'other.example':ago(8)},suppression:{}});

test('strong ties: a positive or neutral answer that matches no prospect is kept (vault), counted and stops the follow-up to its publisher',async()=>{
  const state=base();
  // A colleague at the publisher we emailed answers in a new thread (different subject): tied by the publisher.
  const colleague=mail({from:'jane@pub.example',subject:'Your guide',body:'Hi, I run the blog with Ed. Happy to add your guide!'});
  // Someone answers a forwarded copy that quotes our message id, from a webmail address.
  const forwarded=mail({from:'writer@gmail.com',subject:'Fwd: something',body:'Thanks, I will look at it. > Message-ID: <lf-gone@mysite.example>'});
  // Our exact subject from an unknown address, sent to two publishers (so no single prospect can be picked).
  state.prospects.p3=pitched('p3','third.example');state.prospects.p3.history[0].subject='Our exact subject line';
  state.prospects.p4=pitched('p4','fourth.example');state.prospects.p4.history[0].subject='Our exact subject line';
  const subj=mail({from:'x@unknown.example',subject:'Re: Our exact subject line',body:'Thanks, maybe later this month.'});
  const {stats,logs}=await run(state,[colleague,forwarded,subj]);
  assert.equal(stats.unmatched_replies,3);
  assert.deepEqual(stats.unmatched_replies_by_tie,{publisher_family:1,our_message_id:1,our_subject:1});
  assert.equal(state.unmatched_replies.length,3);
  const kept=state.unmatched_replies[0];
  assert.deepEqual(Object.keys(kept).sort(),['at','excerpt','from_domain','sentiment','subject','tie','written_at']);
  assert.equal(kept.from_domain,'pub.example');assert.equal(kept.tie,'publisher_family');assert.ok(kept.excerpt.length<=300);assert.ok(!('from' in kept),'no address kept');
  assert.equal(state.prospects.p1.no_followup,true);assert.equal(state.prospects.p1.no_followup_reason,'unmatched_reply');
  assert.equal(state.prospects.p2.no_followup,undefined,'another publisher keeps its follow-up');
  // Our exact subject names every prospect that got it: all of them stop (stopping is the safe side, R4R1-S3).
  for(const id of ['p3','p4']){assert.equal(state.prospects[id].no_followup,true,id);assert.equal(state.prospects[id].no_followup_reason,'unmatched_reply',id)}
  assert.equal(state.prospects.p1.status,'sent','not matched: the conversation itself is unchanged');
  assert.equal(Object.keys(state.suppression).length,0,'an answer is not an opt-out');
  assert.match(logs[0],/3 replies to our outreach not matched to a prospect \(kept for you; 3 follow-ups stopped\)/);
  assert.doesNotMatch(JSON.stringify([stats,logs]),/@|pub\.example|gmail/,'counts only');
  // The same messages read again (a cursor reset) are not kept twice.
  const again=await run(state,[colleague,forwarded,subj]);
  assert.equal(again.stats.unmatched_replies,undefined);assert.equal(state.unmatched_replies.length,3);
  // And the follow-up really does not go out.
  state.reply_health={status:'ok',checked_at:iso()};state.sent_reconciled_at=iso();const sent=[];
  await runOutreach({state,assets:[{url:`https://${SITE}/guide/`,title:'Guide'}],sites:[{domain:SITE,topic:'guides'}],writer:{write:async()=>({subject:'s',body:'hello'})},
    mailer:{send:async m=>sent.push(m.to),draft:async()=>{}},config:{mode:'send',dailyLimit:20,followupDays:6,fromAddress:ME,senderName:'Sam',gapMs:()=>0,sendWindow:false}});
  assert.ok(!sent.includes('ed@pub.example'));
});

test('weak ties only (a bare Re:/Fwd: subject, our address in the body) or no tie: nothing is kept and nothing changes',async()=>{
  const state=base();
  const msgs=[mail({from:'friend@gmail.com',subject:'Re: dinner on friday',body:'Sounds great, see you then!'}),
    mail({from:'notify@github.example',subject:'Fwd: build passed',body:`All checks passed for ${ME}. Great work.`}),
    mail({from:'news@shop.example',subject:'Weekly deals',body:'Great prices this week.'})];
  const {stats}=await run(state,msgs);
  assert.equal(stats.unmatched_replies,undefined);assert.equal(state.unmatched_replies,undefined);
  assert.equal(state.prospects.p1.no_followup,undefined);assert.equal(state.prospects.p2.no_followup,undefined);
  for(const t of ['reply_subject','our_address','unsubscribe_subject'])assert.equal(STRONG_TIES.has(t),false,t);
});

test('unmatched opt-outs are still honoured and are now counted by tie type',async()=>{
  const state=base();
  const msgs=[mail({from:'reader@gmail.com',subject:'Re: whatever',body:'No thanks, please stop.'}),
    mail({from:'boss@pub.example',subject:'unsubscribe',body:'Please unsubscribe us.'})];
  const {stats}=await run(state,msgs);
  assert.equal(stats.unmatched_optouts,1,'the colleague at pub.example matches its prospect; the webmail one does not');
  assert.deepEqual(stats.unmatched_optouts_by_tie,{reply_subject:1});
  assert.ok(state.suppression['reader@gmail.com'],'the sender is suppressed as before');
});

test('kept 60 days; public counts by window and tie; the owner is warned (counts only) and an issue opens',async()=>{
  const now=Date.now();
  const state={...base(),unmatched_replies:[{at:iso(now-2*DAY),tie:'publisher_family',from_domain:'pub.example',subject:'s',excerpt:'e',sentiment:'positive'},
    {at:iso(now-10*DAY),tie:'our_subject',from_domain:'x.example',subject:'s',excerpt:'e',sentiment:'neutral'},
    {at:iso(now-70*DAY),tie:'our_message_id',from_domain:'y.example',subject:'s',excerpt:'e',sentiment:'neutral'}]};
  assert.deepEqual(unmatchedReplyCounts(state,now),{last_7d:1,last_60d:2,by_tie:{publisher_family:1,our_subject:1}});
  await run(state,[]);
  assert.equal(state.unmatched_replies.length,2,'older than 60 days: pruned from the vault');
  const out=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:1});
  assert.deepEqual(out.unmatched_replies,{last_7d:1,last_60d:2,by_tie:{publisher_family:1,our_subject:1}});
  const att=diagnose({held:false,outreach:out,signals:{now:iso(now)}}).find(a=>a.code==='replies_unmatched');
  assert.equal(att.level,'warn');assert.match(att.message,/^1 reply to your outreach in the last 7 days could not be tied to a publisher Autopilot pitched/);
  assert.doesNotMatch(att.message+att.fix,/@|pub\.example/,'counts only');
  assert.ok(WARN_CODES.has('replies_unmatched'));
  assert.ok(alertsOf({attention:[att]}).has('replies_unmatched'),'GitHub issue (counts only)');
  const quiet=diagnose({held:false,outreach:{unmatched_replies:{last_7d:0,last_60d:2,by_tie:{}}},signals:{now:iso(now)}});
  assert.ok(!quiet.some(a=>a.code==='replies_unmatched'),'nothing new this week: no warning');
});

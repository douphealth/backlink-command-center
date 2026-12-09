// Owner decisions of Dec 2026 (growth review): follow-ups proven by our own delivered first email, a person's own address on
// the publisher's contact/about/author page as a contact route, and Webclaw counted at what a search really costs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveredProof,usableVerification,extractEditorialCandidates,RecipientVerifier,verifyLedger,PERSON_MAX,
  DELIVERED_MIN_DAYS,DELIVERED_MAX_DAYS} from '../../scripts/autopilot/recipient-policy.mjs';
import {applyProof,reviveFollowup} from '../../scripts/autopilot/outreach.mjs';
import {WebclawSearch,webclawRate,WEBCLAW_CREDITS_PER_SEARCH,WEBCLAW_CALIBRATE_AFTER} from '../../scripts/autopilot/search.mjs';

const DAY=864e5,NOW=Date.parse('2026-12-08T12:00:00Z');
const sent=(days,extra={})=>({id:'p1',domain:'plantblog.com',page_url:'https://plantblog.com/guide/',email:'sarah@plantblog.com',email_source:'https://plantblog.com/contact/',
  email_rank:65,status:'sent',history:[{type:'initial',mode:'send',at:new Date(NOW-days*DAY).toISOString(),to:'sarah@plantblog.com',message_id:'<a1@mail.example>',verified:true}],...extra});

test('a follow-up is proven by our delivered first email: no credit, and the proof passes every send check',()=>{
  const p=sent(6),proof=deliveredProof(p,{state:{},now:NOW});
  assert.equal(proof.ok,true);assert.equal(proof.email,'sarah@plantblog.com');
  assert.equal(proof.verification.provider,'delivery_history');assert.equal(proof.verification.message_id,'<a1@mail.example>');
  assert.equal(usableVerification(proof.verification,'sarah@plantblog.com',NOW),true,'usable at SMTP');
  assert.equal(usableVerification(proof.verification,'sarah@plantblog.com',NOW+DAY+1),false,'a day, like any proof');
  // applyProof is the same gate as for a bought check (real clock, so built for now).
  const live=sent(6),liveProof=deliveredProof(live,{state:{}});
  assert.equal(applyProof({},live,liveProof,{followup:true}),true);assert.equal(live.recipient_proof.verification.provider,'delivery_history');
  assert.equal(live.email_source,'https://plantblog.com/contact/');
  // A delivery-history verdict without the message it rests on is never usable.
  const forged={...proof.verification};delete forged.message_id;assert.equal(usableVerification(forged,'sarah@plantblog.com',NOW),false);
});

test('no delivery proof when the first email cannot vouch for the address',()=>{
  const none=(p,state={})=>assert.equal(deliveredProof(p,{state,now:NOW}),null);
  none(sent(DELIVERED_MIN_DAYS-1),{});                                                     // too soon for a bounce to have arrived
  none(sent(DELIVERED_MAX_DAYS+1));                                                        // too old
  none({...sent(6),email:'other@plantblog.com'});                                          // another address than the one we wrote to
  none(sent(6),{suppression:{'sarah@plantblog.com':{reason:'Delivery failure'}}});         // bounced or opted out (suppressed)
  none(sent(6),{suppression:{'plantblog.com':{reason:'Opt-out'}}});
  none({...sent(6),status:'bounced'});
  none({...sent(6),replied_at:new Date(NOW).toISOString()});
  const fu=sent(9);fu.history.push({type:'followup',mode:'send',at:new Date(NOW-DAY).toISOString(),to:'sarah@plantblog.com',message_id:'<a2@x>'});none(fu); // one follow-up only
  const unverified=sent(6);unverified.history[0].verified=false;none(unverified);
  const noId=sent(6);delete noId.history[0].message_id;none(noId);
  none({...sent(6),email_source:'https://elsewhere.example/contact/'});                     // not the publisher's own page
  const drafted=sent(6);drafted.history[0].mode='draft';none(drafted);
});

test('the verifier answers a provable follow-up from history: no page is read and no credit is spent',async()=>{
  let pages=0,calls=0;
  const v=new RecipientVerifier({state:{},env:{VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p'},now:()=>NOW,fetchPage:async()=>{pages++;return {status:404,url:'',body:''}},
    resolveMx:async()=>{calls++;return []},fetchImpl:async()=>{calls++;throw Error('no network in tests')}});
  const r=await v.verify(sent(6),{followup:true});
  assert.equal(r.ok,true);assert.equal(r.verification.provider,'delivery_history');assert.equal(pages,0);assert.equal(calls,0);
  // A first pitch is never proven this way.
  const first=await v.verify({...sent(6),status:'ready',history:[]},{followup:false});assert.notEqual(first.verification?.provider,'delivery_history');
});

test('follow-ups retired only because a re-check could not pass come back; an invalid inbox never does',()=>{
  for(const d of ['catch_all_domain','mailbox_accept_all','mailbox_unknown_repeated','no_email_published','only_non_editorial_inbox_published']){
    const p={...sent(8),no_followup:true,no_followup_reason:`Recipient no longer verifiable (${d})`,no_followup_detail:d};
    assert.equal(reviveFollowup(p,{},NOW),true,d);assert.equal(p.no_followup,undefined);assert.ok(p.followup_revived_at);
  }
  for(const d of ['mailbox_invalid','suppressed','mx_null_mx','publisher_mismatch','followup_window_passed']){
    const p={...sent(8),no_followup:true,no_followup_detail:d};assert.equal(reviveFollowup(p,{},NOW),false,d);assert.equal(p.no_followup,true);
  }
  const bounced={...sent(8),no_followup:true,no_followup_detail:'catch_all_domain'};
  assert.equal(reviveFollowup(bounced,{suppression:{'sarah@plantblog.com':{}}},NOW),false,'a suppressed address stays retired');
});

test('a delivery-history proof that expires unused is not counted as a wasted credit',()=>{
  const p=sent(6),proof=deliveredProof(p,{state:{},now:NOW-2*DAY});p.recipient_proof={...proof,publisher_domain:p.domain};
  const state={prospects:{p1:p},verify_ledger:[]};verifyLedger(state,{now:NOW});
  assert.equal(p.recipient_proof,undefined,'the expired proof is removed');
  assert.equal((state.verify_ledger||[]).reduce((n,r)=>n+(r.proofs_unused||0),0),0);
});

test('a person\'s own address on the publisher\'s contact, about or author page is a contact route; role inboxes and staff lists are not',()=>{
  const x=(html,url,source='contact')=>extractEditorialCandidates(html,url,{domain:'plantblog.com',source}).map(c=>[c.email,c.role,c.rank]);
  assert.deepEqual(x('<p>Hi, I am Sarah. Email me: sarah@plantblog.com</p>','https://plantblog.com/contact/'),[['sarah@plantblog.com','contact_page_person',65]]);
  assert.deepEqual(x('<p>Founder Sarah Jenkins: sarah.jenkins@plantblog.com or hello@plantblog.com</p>','https://plantblog.com/about/'),
    [['sarah.jenkins@plantblog.com','contact_page_person',65],['hello@plantblog.com','contact_page_inbox',60]],'a person before a general inbox');
  assert.deepEqual(x('<p>Write to me: maria@plantblog.com</p>','https://plantblog.com/author/maria/','author'),[['maria@plantblog.com','contact_page_person',65]]);
  assert.deepEqual(x('<p>admin@plantblog.com webmaster@plantblog.com orders@plantblog.com accounts@plantblog.com marketing@plantblog.com</p>','https://plantblog.com/contact/'),[],'role inboxes');
  assert.deepEqual(x('<p>sales@plantblog.com support@plantblog.com</p>','https://plantblog.com/contact/'),[],'still excluded (BAD_LOCAL)');
  const staff=['ann','bob','carl','dina'].slice(0,PERSON_MAX+1).map(n=>`${n}@plantblog.com`).join(' ');
  assert.deepEqual(x(`<p>Our team: ${staff}</p>`,'https://plantblog.com/team/'),[],'a staff directory: nobody is picked');
  assert.deepEqual(x('<p>Our team: ann@plantblog.com bob@plantblog.com</p>','https://plantblog.com/team/').length,PERSON_MAX);
  assert.deepEqual(x('<p>sarah@plantblog.com</p>','https://plantblog.com/my-post/','page'),[],'only on the contact, about or author page');
  assert.deepEqual(x('<p>sarah@gmail.com</p>','https://plantblog.com/contact/'),[],'webmail stays excluded');
  assert.deepEqual(x('<p>sarah@otherblog.com</p>','https://plantblog.com/contact/'),[],'another domain stays excluded');
  assert.deepEqual(x('<p>We do not accept unsolicited pitches. sarah@plantblog.com</p>','https://plantblog.com/contact/'),[],'a do-not-pitch notice still wins');
  assert.deepEqual(extractEditorialCandidates('<p>E-Mail: maria@laufblog.de</p>','https://laufblog.de/impressum/',{domain:'laufblog.de',source:'page'}),[],'impressum pages are not contact pages');
});

const json=(o,status=200)=>new Response(JSON.stringify(o),{status,headers:{'content-type':'application/json'}});
test('Webclaw searches are counted at what Webclaw actually charged, measured from two balance reads',async()=>{
  assert.equal(webclawRate(1000,990,WEBCLAW_CALIBRATE_AFTER),2);
  assert.equal(webclawRate(1000,999,WEBCLAW_CALIBRATE_AFTER),1,'at least 1');
  assert.equal(webclawRate(1000,0,WEBCLAW_CALIBRATE_AFTER),WEBCLAW_CREDITS_PER_SEARCH,'never above the documented maximum');
  assert.equal(webclawRate(1000,1010,WEBCLAW_CALIBRATE_AFTER),null,'a balance that rose (monthly reset, top-up) measures nothing');
  assert.equal(webclawRate(1000,990,WEBCLAW_CALIBRATE_AFTER-1),null,'too few searches');
  let balance=8275;const state={},T=Date.parse('2026-12-08T09:00:00Z');
  const mk=()=>new WebclawSearch({apiKey:'wc_test_key',state,monthlyCredits:4000,gapMs:0,now:()=>T,fetchImpl:async u=>{
    if(String(u).endsWith('/usage'))return json({credits_remaining:balance,purchased_credits:0});
    balance-=2;return json({results:[{url:'https://example.org/a',title:'A'}]})}});
  const first=mk();await first.checkBalance();assert.equal(first.perSearch,WEBCLAW_CREDITS_PER_SEARCH,'unmeasured: the documented maximum');
  const before=first.remaining();for(let i=0;i<WEBCLAW_CALIBRATE_AFTER;i++)assert.ok(await first.serp('q'+i));
  const second=mk();await second.checkBalance();
  assert.equal(second.perSearch,2,'measured: 10 credits over 5 searches');assert.equal(state.webclaw_rate.credits,2);
  assert.ok(second.remaining()>before,'the same daily share now buys more searches');
  // The measurement is kept, and the cap still holds in credits.
  assert.equal(mk().perSearch,2);assert.ok(second.dailyAllowance()<=Math.ceil(4000/31)+2);
});

// DataForSEO, Dec 2026: the balance can never run out, and the link gap (the best-yielding lookup) always gets its share first.
import {DataForSEO,RUNWAY_DAYS,RESERVE,MIN_BALANCE} from '../../scripts/autopilot/dataforseo.mjs';
import {dfsDemand} from '../../scripts/autopilot/demand.mjs';
const today=()=>new Date().toISOString().slice(0,10);
test('DataForSEO: no day spends more than a thirtieth of the balance, so a top-up always lasts',async()=>{
  const at=b=>new DataForSEO({login:'l',password:'p',state:{ledger:[],dfs_day_balance:{date:today(),usd:b}},dailyUsd:0.5,monthlyUsd:10});
  assert.ok(Math.abs(at(3.05).dayCap-(3.05-MIN_BALANCE)/RUNWAY_DAYS)<1e-9,'a small balance lowers the day\'s cap');
  assert.equal(at(100).dayCap,0.5,'a large balance: the configured cap');assert.equal(at(0.01).dayCap,0,'nothing left: nothing spent');
  assert.equal(new DataForSEO({login:'l',password:'p',state:{ledger:[]},dailyUsd:0.5}).dayCap,0.5,'balance unknown: the configured cap');
  assert.equal(at(0.5).canSpend('backlinks'),false,'$0.015 a day cannot pay one link-gap call');
  // The day's first balance read is kept, so the day's own lookups do not shrink its cap.
  const state={ledger:[]};let balance=20;
  const mk=()=>new DataForSEO({login:'l',password:'p',state,fetchImpl:async()=>new Response(JSON.stringify({tasks:[{result:[{money:{balance}}]}]}),{status:200})});
  await mk().verify();balance=19.5;await mk().verify();assert.deepEqual(state.dfs_day_balance,{date:today(),usd:20});
});
test('DataForSEO: the link gap keeps its share of the day; other lookups get the rest, and all of it when the link gap has nothing due',()=>{
  const now=new Date().toISOString(),state={ledger:[]};
  const d=new DataForSEO({login:'l',password:'p',state,dailyUsd:0.5,monthlyUsd:10});
  assert.equal(RESERVE.backlinks,0.6);
  assert.ok(Math.abs(d.roomFor('relevant_pages')-0.2)<1e-9);assert.ok(Math.abs(d.roomFor('backlinks')-0.5)<1e-9);
  state.ledger.push({at:now,kind:'relevant_pages',cost:0.19});
  assert.equal(d.canSpend('relevant_pages'),false,'demand lookups stop at what the reservation leaves');assert.equal(d.canSpend('backlinks'),true);
  state.ledger.push({at:now,kind:'backlinks',cost:0.3});
  assert.ok(Math.abs(d.roomFor('serp')-0.01)<1e-9,'once the link gap has used its share, the rest is shared');
  const e=new DataForSEO({login:'l',password:'p',state:{ledger:[{at:now,kind:'relevant_pages',cost:0.19}]},dailyUsd:0.5});
  e.release('backlinks');assert.equal(e.canSpend('relevant_pages'),true,'no competitor profile due: its share goes back');
});
test('demand lookups: every 14 days, at most 2 sites a cycle, the stalest first',async()=>{
  const ago=d=>new Date(Date.now()-d*864e5).toISOString(),asked=[];
  const state={demand_cache:{'a.com':{at:ago(20),items:[]},'b.com':{at:ago(40),items:[]},'c.com':{at:ago(3),items:[]}}};
  await dfsDemand(['a.com','b.com','c.com','d.com'].map(domain=>({domain})),{canSpend:()=>true,relevantPages:async x=>{asked.push(x);return []}},state);
  assert.deepEqual(asked,['b.com','d.com'],'never-looked-up and the oldest first; a 3-day-old cache waits');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {RecipientVerifier,usableVerification,verifyLedger,jurisdictionHold,serverUnknown,verifaliaVerdict,checkMx} from '../../scripts/autopilot/recipient-policy.mjs';
import {applyProof,publisherHold,preverify,coolingDown,setSendPolicy,retireFollowup} from '../../scripts/autopilot/outreach.mjs';

const now=Date.parse('2026-11-25T09:00:00Z'),today='2026-11-25'; // a Wednesday
const env={EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25',VERIFALIA_USERNAME:'lf-user',VERIFALIA_PASSWORD:'not-a-real-secret'};
const json=(status,body)=>({status,json:async()=>body});
const editorial=(...emails)=>'<h1>Editorial inquiries and resource suggestions</h1>'+emails.map(e=>`<p><a href="mailto:${e}">Write to our editors</a></p>`).join('');
const prospect=(extra={})=>({id:'p',domain:'pub.example',page_url:'https://pub.example/guide/',email_source:'https://pub.example/contact/',email:'editor@pub.example',status:'ready',history:[],...extra});
/** Verifalia (and optionally Hunter) mocked per address: `results[email]` overrides the Verifalia entry, `hunter[email]` the Hunter data. */
function rig({free=25,results={},hunter={},envChange={},state={},html=editorial('editor@pub.example'),pages,clock=()=>now}={}){
  const calls=[],fetched=[];
  const fetchImpl=async(u,o={})=>{const c={u,method:o.method||'GET',body:o.body};calls.push(c);
    if(u.includes('api.hunter.io')){const e=new URL(u).searchParams.get('email');c.email=e;
      return json(200,{data:{email:e,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false,...(hunter[e]||{})}})}
    if(u.endsWith('/credits/balance'))return json(200,{freeCredits:free,freeCreditsResetIn:'08:00:00'});
    if(c.method==='POST'){const e=JSON.parse(o.body).entries[0].inputData;c.email=e;
      return json(200,{overview:{id:'job',status:'Completed'},entries:{data:[{inputData:e,emailAddress:e,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false,...(results[e]||{})}]}})}
    if(c.method==='DELETE')return json(200,{});
    return json(404,{});
  };
  const v=new RecipientVerifier({state,env:{...env,...envChange},now:clock,fetchImpl,
    fetchPage:async u=>{fetched.push(u);const body=pages?pages(u):html;return body?{status:200,url:u,body}:{status:404,url:u,body:''}},resolveMx:async()=>[{priority:10,exchange:'mx.pub.example'}]});
  return {v,state,calls,fetched,posts:()=>calls.filter(c=>c.method==='POST').map(c=>c.email),hunterCalls:()=>calls.filter(c=>c.u.includes('api.hunter.io')).map(c=>c.email)};
}
const UNKNOWN={classification:'Unknown',status:'MailboxTemporarilyUnavailable'};

test('each day spends min(owner daily limit, live free credits); paid credits stay blocked',async()=>{
  const few=rig({free:3});assert.equal(await few.v.creditsLeft(),3);
  for(const e of ['a','b','c'])assert.equal((await few.v.mailbox(e+'@pub.example')).status,'valid');
  assert.equal((await few.v.mailbox('d@pub.example')).reason,'verifalia_free_credits_used_up');assert.equal(few.posts().length,3);
  assert.equal(await few.v.creditsLeft(),0);
  const capped=rig({free:25,envChange:{EMAIL_VERIFY_DAILY_LIMIT:'2'}});assert.equal(await capped.v.creditsLeft(),2);
  await capped.v.mailbox('a@pub.example');await capped.v.mailbox('b@pub.example');
  assert.equal((await capped.v.mailbox('c@pub.example')).reason,'verification_budget_exhausted');assert.equal(capped.posts().length,2);
  const empty=rig({free:0});assert.equal(await empty.v.creditsLeft(),0);assert.equal((await empty.v.mailbox('a@pub.example')).reason,'verifalia_free_credits_used_up');
  assert.equal(empty.posts().length,0,'no paid submission without VERIFALIA_ALLOW_PAID=YES');
  const high=rig({free:5,envChange:{VERIFALIA_QUALITY:'High'}});assert.equal(await high.v.creditsLeft(),2,'High costs 2 credits a check');
  assert.equal(high.calls.filter(c=>c.u.endsWith('/credits/balance')).length,1,'reading the balance is a free GET, done once');
});

test('Hunter is never used at its default budget of 0, whatever Verifalia answers',async()=>{
  const unknown=rig({results:{'editor@pub.example':UNKNOWN},envChange:{HUNTER_API_KEY:'real-looking-key'}});
  assert.equal((await unknown.v.mailbox('editor@pub.example')).status,'unknown');assert.deepEqual(unknown.hunterCalls(),[]);
  const usedUp=rig({free:0,envChange:{HUNTER_API_KEY:'real-looking-key'}});
  assert.equal((await usedUp.v.mailbox('editor@pub.example')).reason,'verifalia_free_credits_used_up');assert.deepEqual(usedUp.hunterCalls(),[]);
  assert.equal(await usedUp.v.creditsLeft(),0,'a zero Hunter budget adds no checks');
  const only=rig({envChange:{VERIFALIA_USERNAME:'',VERIFALIA_PASSWORD:'',HUNTER_API_KEY:'real-looking-key',HUNTER_DAILY_LIMIT:'0'}});
  assert.equal((await only.v.verify(prospect())).reason,'verifier_not_configured');assert.equal(only.calls.length,0);
});

test('Hunter: a second opinion only on an undecided Verifalia answer, its own counter, and only valid + not accept-all passes',async()=>{
  const e='editor@pub.example',hk={HUNTER_API_KEY:'real-looking-key',HUNTER_DAILY_LIMIT:'2'};
  const second=rig({results:{[e]:{classification:'Unknown',status:'MailboxValidationTimeout'}},envChange:hk});
  const v=await second.v.mailbox(e);assert.equal(v.provider,'hunter');assert.ok(usableVerification(v,e,now));
  assert.equal(second.state.email_verifier_usage[today],1,'Verifalia counter: its own check only');assert.equal(second.state.hunter_usage[today],1,'Hunter counts on its own budget');
  for(const r of [{status:'ServerIsCatchAll',classification:'Risky'},{classification:'Risky',status:'Success'},{classification:'Undeliverable',status:'MailboxDoesNotExist'}]){
    const f=rig({results:{[e]:r},envChange:hk});const out=await f.v.mailbox(e);
    assert.deepEqual(f.hunterCalls(),[],JSON.stringify(r));assert.equal(usableVerification(out,e,now),false);
  }
  const acceptAll=rig({results:{[e]:UNKNOWN},hunter:{[e]:{status:'accept_all',accept_all:true}},envChange:hk});
  assert.equal(usableVerification(await acceptAll.v.mailbox(e),e,now),false);assert.ok(acceptAll.state.catch_all_domains['pub.example'],'Hunter accept-all marks the domain catch-all');
  const budget=rig({results:{'a@pub.example':UNKNOWN,'b@pub.example':UNKNOWN,'c@pub.example':UNKNOWN},envChange:hk});
  for(const x of ['a','b','c'])await budget.v.mailbox(x+'@pub.example');
  assert.deepEqual(budget.hunterCalls(),['a@pub.example','b@pub.example'],'stops at its own daily budget');assert.equal(budget.state.email_verifier_usage[today],3);
  const fallback=rig({free:0,envChange:hk});const fb=await fallback.v.mailbox(e);
  assert.equal(fb.provider,'hunter');assert.deepEqual(fallback.posts(),[],'fallback when Verifalia\'s free credits are used up, never a paid Verifalia check');
  assert.equal(await fallback.v.creditsLeft(),1,'Hunter\'s remaining budget');assert.equal(await fallback.v.creditsLeft({screen:true}),0,'screening never uses Hunter');
});

test('after a server-level unknown no more credits go to that mail domain this cycle',async()=>{
  const html=editorial('editor@pub.example','submissions@pub.example');
  const down=rig({html,results:{'editor@pub.example':{classification:'Unknown',status:'SmtpConnectionTimeout'}}});
  const r=await down.v.verify(prospect());
  assert.deepEqual(down.posts(),['editor@pub.example'],'the second address on the same server is not checked');
  assert.equal(r.detail,'mailbox_unknown_server');assert.equal(publisherHold(r.detail),false,'our-side style hold: re-checked later');
  const other=await down.v.verify(prospect({id:'q',email:'submissions@pub.example'}));
  assert.equal(other.detail,'mailbox_unknown_server');assert.deepEqual(down.posts(),['editor@pub.example'],'no spend for another prospect on that domain either');
  const p=prospect();applyProof(down.state,p,r);applyProof(down.state,p,r);assert.equal(p.status,'ready','never retired for a server problem');
  // Next cycle (new verifier): the server may be back, so the other address is checked.
  const next=rig({html,state:down.state});await next.v.verify(prospect());assert.deepEqual(next.posts(),['submissions@pub.example']);
  // A mailbox-level unknown says nothing about the server: the next address is still checked.
  const box=rig({html,results:{'editor@pub.example':UNKNOWN}});await box.v.verify(prospect());
  assert.deepEqual(box.posts(),['editor@pub.example','submissions@pub.example']);
  assert.equal(serverUnknown({status:'unknown',provider_status:'DnsQueryTimeout'}),true);assert.equal(serverUnknown({status:'unknown',provider_status:'ServerIsCatchAll',catch_all:true}),false);
  assert.equal(serverUnknown({status:'unknown',provider_status:'SmtpConnectionFailure',reason:'recently_inconclusive'}),false,'a cached answer from an earlier cycle does not block the domain');
});

test('DE/AT/CH and Impressum-sourced addresses are held before any page fetch or credit unless the owner opts in',async()=>{
  for(const p of [prospect({domain:'blog.de',page_url:'https://blog.de/a/',email_source:'https://blog.de/contact/',email:'editor@blog.de'}),
    prospect({domain:'zeitung.at',page_url:'https://zeitung.at/a/',email_source:'https://zeitung.at/kontakt/',email:'editor@zeitung.at'}),
    prospect({email_source:'https://pub.example/impressum'})]){
    const f=rig();const r=await f.v.verify(p);
    assert.equal(r.detail,'jurisdiction_consent_required',p.domain);assert.equal(f.calls.length,0,'no credit, no balance call');assert.equal(f.fetched.length,0,'no page fetch');
  }
  // The only published contact sits on the Impressum page: held for that address, without a credit.
  const pages=u=>/impressum/.test(u)?editorial('editor@pub.example'):'<p>Read more on our <a href="/impressum">contact and imprint</a> page.</p>';
  const imp=rig({pages});const r=await imp.v.verify(prospect({email_source:'https://pub.example/guide/'}));
  assert.equal(r.detail,'jurisdiction_consent_required');assert.equal(imp.calls.length,0);
  const optIn=rig({pages,envChange:{OUTREACH_DACH:'YES'}});assert.equal((await optIn.v.verify(prospect({email_source:'https://pub.example/guide/'}))).ok,true);
  assert.equal(jurisdictionHold({email:'ed@verlag.ch'}),true);assert.equal(jurisdictionHold({domain:'pub.example',email:'ed@pub.example',source:'https://pub.example/contact/'}),false);
  // Publisher-side: retired after two strikes, like other publisher-side holds.
  const p=prospect();applyProof({},p,r);assert.equal(p.status,'ready');applyProof({},p,r);assert.equal(p.status,'contact_unverifiable');
});

test('catch-all holds retire on the first strike; publisher mismatch now retires after two',async()=>{
  for(const detail of ['mailbox_accept_all','catch_all_domain']){
    const p=prospect();applyProof({},p,{ok:false,reason:'no_verified_mailbox',detail});assert.equal(p.status,'contact_unverifiable',detail);
    const f=prospect({status:'sent'});applyProof({},f,{ok:false,reason:'no_verified_mailbox',detail},{followup:true});assert.equal(f.status,'sent','follow-ups keep their own rule');
  }
  const ca=rig({results:{'editor@pub.example':{status:'ServerIsCatchAll',classification:'Risky'}}});const r=await ca.v.verify(prospect());
  assert.equal(r.detail,'mailbox_accept_all');assert.deepEqual(ca.state.verify_stats.other,{n:1,valid:0,catch_all:1},'the mail host learns it was catch-all');
  const cp=prospect();applyProof(ca.state,cp,r);assert.equal(cp.status,'contact_unverifiable');
  // A webmail address next to it is never a candidate (R4R1-S2): the publisher's catch-all inbox decides alone, and every other
  // candidate is on the same (catch-all) mail server.
  const mixed=rig({html:editorial('editor@pub.example','editor.pub@gmail.com'),results:{'editor@pub.example':{status:'ServerIsCatchAll',classification:'Risky'},'editor.pub@gmail.com':UNKNOWN}});
  const m=await mixed.v.verify(prospect());assert.equal(m.detail,'mailbox_accept_all');const mp=prospect();applyProof({},mp,m);assert.equal(mp.status,'contact_unverifiable');
  const mm=rig();const mis=await mm.v.verify(prospect({page_url:'https://elsewhere.example/a'}));assert.equal(mis.detail,'publisher_mismatch');
  const q=prospect();applyProof({},q,mis);assert.equal(q.status,'ready');applyProof({},q,mis);assert.equal(q.status,'contact_unverifiable');
});

test('mail-host learning also counts catch-all answers',async()=>{
  const f=rig({results:{'editor@pub.example':{status:'ServerIsCatchAll',classification:'Risky'}}});
  await f.v.mailbox('editor@pub.example',{mxClass:'google'});await f.v.mailbox('ok@other.example',{mxClass:'google'});
  assert.deepEqual(f.state.verify_stats.google,{n:2,valid:1,catch_all:1});
});

test('ledger: every check, credit and outcome is counted per day, with emails sent from the history',async()=>{
  const e=x=>x+'@pub.example';
  const f=rig({results:{[e('b')]:{classification:'Undeliverable',status:'MailboxDoesNotExist'},[e('c')]:{status:'ServerIsCatchAll',classification:'Risky'},[e('d')]:UNKNOWN,[e('x')]:UNKNOWN},
    envChange:{HUNTER_API_KEY:'real-looking-key',HUNTER_DAILY_LIMIT:'1'},hunter:{[e('x')]:{status:'unknown',smtp_check:false}}});
  for(const x of ['a','b','c','d','x'])await f.v.mailbox(e(x));
  await f.v.mailbox(e('a')); // cached proof: no request, not counted
  await f.v.verify(prospect({email_source:'https://pub.example/impressum'})); // held for free: not counted
  assert.deepEqual(f.state.verify_ledger,[{date:today,checks:6,credits:5,valid:2,invalid:1,catch_all:1,unknown:1,unknown_server:0,no_answer:0,hunter_checks:1,screen_only:0,emails_sent:0,rechecks:0,recheck_valid:0}]);
  const day=n=>new Date(now-n*864e5).toISOString();
  const state={...f.state,prospects:{
    s:{history:[{type:'initial',at:day(0),mode:'send',to:'editor@pub.example'},{type:'followup',at:day(0),mode:'send'},{type:'initial',at:day(0),mode:'draft'},{type:'reply',at:day(0)}]},
    t:{history:[{type:'initial',at:day(3),mode:'send'},{type:'initial',at:day(40),mode:'send'}]}},
    email_verifier_usage:{[day(40).slice(0,10)]:5,[today]:5},hunter_usage:{[day(31).slice(0,10)]:1}};
  state.verify_ledger.push({date:day(20).slice(0,10),checks:9,credits:9,email:'leak@pub.example'},{date:day(40).slice(0,10),checks:3,credits:3});
  const out=verifyLedger(state,{now});
  assert.deepEqual(out.ledger.map(x=>[x.date,x.credits,x.emails_sent]),[[day(3).slice(0,10),0,1],[today,5,2]],'last 14 days only');
  assert.equal(out.credits_per_email,1.67,'5 credits / 3 emails over the last 7 days');
  assert.deepEqual(state.verify_ledger.map(x=>x.date),[day(20).slice(0,10),day(3).slice(0,10),today],'30 days kept in the vault');
  assert.equal(state.verify_ledger[0].email,undefined,'only counts are kept');assert.doesNotMatch(JSON.stringify(out),/@/);
  assert.deepEqual(Object.keys(state.email_verifier_usage),[today]);assert.deepEqual(state.hunter_usage,{});
  assert.equal(verifyLedger({prospects:{}},{now}).credits_per_email,null,'no emails: no ratio');
});

// VC-2: an "unknown" never authorises a send, and a second one for the same inbox (server-level or mailbox-level; the cache
// keeps the two at least 3 days apart) ends the prospect, so one inbox costs at most two credits instead of one every 3-24 days.
const SERVER={classification:'Unknown',status:'SmtpConnectionTimeout'};
test('VC-2: server-level unknown, then unknown again: retired on the second answer',async()=>{
  let t=now;const clock=()=>t,state={};
  const first=rig({state,clock,results:{'editor@pub.example':SERVER}});
  const r1=await first.v.verify(prospect());
  assert.equal(r1.detail,'mailbox_unknown_server');assert.equal(r1.retry_after,new Date(now+3*864e5).toISOString(),'a fresh server-level unknown cools for 3 days');
  const p=prospect();applyProof(state,p,r1);applyProof(state,p,r1);assert.equal(p.status,'ready','one server problem is never a strike');
  t=now+3*864e5;
  const second=rig({state,clock,results:{'editor@pub.example':UNKNOWN}});
  const r2=await second.v.verify(prospect());
  assert.deepEqual(second.posts(),['editor@pub.example'],'bought again once the wait is over');
  assert.equal(r2.detail,'mailbox_unknown_repeated');assert.equal(publisherHold(r2.detail),true);
  applyProof(state,p,r2);assert.equal(p.status,'contact_unverifiable','retired at once on the repeated answer');
  // Never re-bought after that.
  t=now+40*864e5;const third=rig({state,clock,results:{'editor@pub.example':UNKNOWN}});await third.v.verify(prospect());
  assert.deepEqual(third.posts(),['editor@pub.example'],'the verifier itself still answers a direct call');
});

test('VC-2: mailbox-level unknown, then a server-level one: retired as well',async()=>{
  let t=now;const clock=()=>t,state={};
  const r1=await rig({state,clock,results:{'editor@pub.example':UNKNOWN}}).v.verify(prospect());
  assert.equal(r1.detail,'mailbox_unknown');const p=prospect();applyProof(state,p,r1);assert.equal(p.status,'ready');
  t=now+3*864e5;
  const r2=await rig({state,clock,results:{'editor@pub.example':SERVER}}).v.verify(prospect());
  assert.equal(r2.detail,'mailbox_unknown_repeated','a server-level second answer counts too (it no longer resets the strike)');
  applyProof(state,p,r2);assert.equal(p.status,'contact_unverifiable');
  // A sibling inbox with only one unknown answer keeps the prospect: only an inbox that can never pass ends it.
  t=now;const s2={};await rig({state:s2,clock,results:{'editor@pub.example':UNKNOWN}}).v.verify(prospect());
  t=now+3*864e5;
  const sib=rig({state:s2,clock,html:editorial('editor@pub.example','other@pub.example'),results:{'editor@pub.example':UNKNOWN,'other@pub.example':UNKNOWN}});
  const mixed=await sib.v.verify(prospect());
  assert.deepEqual(sib.posts(),['editor@pub.example','other@pub.example']);
  assert.equal(mixed.detail,'mailbox_unknown','other@ has had one answer only: not retired yet');
  const q=prospect();applyProof(s2,q,mixed);assert.equal(q.status,'ready');
});

test('VC-2: a fresh server-level unknown cools the prospect at once: the next cycle neither selects it nor spends a credit',async()=>{
  // The verifier runs on the real clock (applyProof records a retry time only while it is in the future).
  const t0=Date.now(),state={prospects:{p:prospect({qv:2,score:80})}};
  const f=rig({state,clock:()=>t0,results:{'editor@pub.example':SERVER}}),asked=[];
  const mailer={authorizeRecipient:async(q,o)=>{asked.push(q.id);return f.v.verify(q,o)},verifierCredits:async o=>f.v.creditsLeft(o)};
  const wed=Date.parse('2026-11-25T12:00:00Z'); // the US window opens at 13:00
  await preverify({state,mailer,max:5,now:()=>new Date(wed)});
  assert.deepEqual(asked,['p']);assert.equal(f.posts().length,1);
  const p=state.prospects.p;assert.equal(p.contact_quality.detail,'mailbox_unknown_server');assert.ok(Date.parse(p.contact_quality.retry_after)>Date.now()+2.9*864e5);
  assert.equal(coolingDown(p,wed+5*3600e3),true);
  await preverify({state,mailer,max:5,now:()=>new Date(wed+5*3600e3)});
  assert.deepEqual(asked,['p'],'no zero-credit revisit for the cached answer');assert.equal(f.posts().length,1);assert.equal(p.status,'ready');
});

test('VC-2: the three server-wide Verifalia statuses are server-level: no further credit on that mail server this cycle',async()=>{
  for(const status of ['CatchAllConnectionFailure','CatchAllValidationTimeout','LocalEndPointRejected']){
    assert.equal(serverUnknown({status:'unknown',provider_status:status}),true,status);
    const f=rig({html:editorial('editor@pub.example','submissions@pub.example'),results:{'editor@pub.example':{classification:'Unknown',status}}});
    const r=await f.v.verify(prospect());
    assert.deepEqual(f.posts(),['editor@pub.example'],status);assert.equal(r.detail,'mailbox_unknown_server',status);
  }
  assert.equal(serverUnknown({status:'unknown',provider_status:'MailboxTemporarilyUnavailable'}),false,'a mailbox-level status stays mailbox-level');
});

// VC-1: free credits left at the end of the UTC day expire. The per-cycle cap counts credits spent (not visits), the last
// cycles before the reset may spend every remaining free credit, and what no send can use is spent on screens (never a proof).
const iso=ms=>new Date(ms).toISOString();
const queued=(n,{tld='co.uk',free=[]}={})=>({prospects:Object.fromEntries(Array.from({length:n},(_,i)=>{const id='q'+String(i).padStart(2,'0'),domain=`${id}-blog.${tld}`;
  return [id,{id,status:'ready',email:`editor@${domain}`,domain,page_url:`https://${domain}/a`,qv:2,score:free.includes(id)?95:60-i,history:[]}]}))});
/** A mailer on a credit counter: a check costs one credit unless its prospect is in `free` (a cached answer, a page-level hold). */
function counted({credits=25,free=[],answer}={}){
  let left=credits;const asked=[];
  return {asked,left:()=>left,mailer:{
    verifierCredits:async()=>left,
    authorizeRecipient:async(p,o)=>{asked.push((o.followup?'fu:':'')+p.id);
      if(free.includes(p.id))return {ok:false,reason:'no_verified_mailbox',detail:'mailbox_recently_inconclusive'};
      left--;return answer?answer(p):{ok:false,reason:'no_verified_mailbox',detail:'mailbox_unknown'}},
    prescreenRecipient:async p=>{asked.push('screen:'+p.id);left--;return {ok:false,reason:'screen_only',screened:'valid',email:p.email}}}};
}
const proofOf=p=>({ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:iso(Date.now())},
  verification:verifaliaVerdict({inputData:p.email,emailAddress:p.email,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false},p.email,Date.now())});

test('VC-1: an evening cycle spends every remaining free credit, past the per-cycle cap of 10',async()=>{
  const c=counted({credits:15}),state=queued(20);
  const r=await preverify({state,mailer:c.mailer,max:10,cap:12,now:()=>new Date('2026-11-25T18:00:00Z')}); // 6 h before the reset
  assert.equal(c.asked.length,15);assert.equal(c.left(),0,'nothing left to expire at midnight');assert.equal(r.credits,15);
});

test('VC-1: a morning cycle keeps the per-cycle pacing',async()=>{
  const c=counted({credits:25}),state=queued(20);
  const r=await preverify({state,mailer:c.mailer,max:10,cap:12,now:()=>new Date('2026-11-25T05:00:00Z')});
  assert.equal(c.asked.length,10);assert.equal(c.left(),15,'the rest stays for later cycles and same-day arrivals');assert.equal(r.credits,10);
});

test('VC-1: visits that cost no credit do not use up the cap, and are bounded on their own',async()=>{
  const free=['q00','q01','q02','q03'],c=counted({credits:25,free}),state=queued(12,{free});
  const r=await preverify({state,mailer:c.mailer,max:5,cap:12,now:()=>new Date('2026-11-25T05:00:00Z')});
  assert.deepEqual(c.asked.slice(0,4),free,'the cached answers rank first here');
  assert.equal(c.asked.length,9,'4 free visits + 5 checks that spent a credit');assert.equal(r.credits,5);assert.equal(r.checked,9);
  const all=queued(30,{free:Array.from({length:30},(_,i)=>'q'+String(i).padStart(2,'0'))}),z=counted({credits:25,free:Object.keys(all.prospects)});
  await preverify({state:all,mailer:z.mailer,max:5,cap:40,now:()=>new Date('2026-11-25T05:00:00Z')});
  assert.equal(z.asked.length,10,'at most 2 x the cap of visits that cost nothing');
  // Without a credit reading (an older transport), every visit counts, as before.
  const plain={authorizeRecipient:c.mailer.authorizeRecipient},s=queued(12,{free}),before=c.asked.length;
  await preverify({state:s,mailer:plain,max:5,cap:12,now:()=>new Date('2026-11-25T05:00:00Z')});
  assert.equal(c.asked.length-before,5);
});

test('VC-1: a Sunday-evening cycle with Monday\'s capacity covered screens the queue instead of letting the credits expire',async()=>{
  setSendPolicy({saturday:true});
  const make=()=>{const s=queued(5);for(const id of ['v1','v2']){const domain=`${id}-blog.co.uk`,p={id,status:'ready',email:`editor@${domain}`,domain,page_url:`https://${domain}/a`,qv:2,score:99,history:[]};
    p.recipient_proof={...proofOf(p),publisher_domain:domain};p.contact_quality={status:'verified',checked_at:iso(Date.now())};s.prospects[id]=p}return s};
  let c=counted({credits:10}),state=make();
  const r=await preverify({state,mailer:c.mailer,max:10,cap:2,now:()=>new Date('2026-11-29T20:00:00Z')}); // 4 h before the reset
  assert.deepEqual(c.asked.sort(),['screen:q00','screen:q01','screen:q02','screen:q03','screen:q04'],'no send-proof check: Monday is full');
  assert.equal(r.capacity_full,5);assert.equal(r.screened,5);
  for(const id of ['q00','q01','q02','q03','q04']){const p=state.prospects[id];assert.equal(p.prescreen.result,'valid');assert.equal(p.recipient_proof,undefined,'a screen is never a send proof');assert.equal(p.status,'ready')}
  // Earlier on Sunday the credits are kept (later cycles may still use them for Monday's windows).
  c=counted({credits:10});state=make();await preverify({state,mailer:c.mailer,max:10,cap:2,now:()=>new Date('2026-11-29T15:00:00Z')});
  assert.deepEqual(c.asked,[]);
  // A weekday evening with tomorrow's sends covered: the same.
  c=counted({credits:10});state=make();await preverify({state,mailer:c.mailer,max:10,cap:2,now:()=>new Date('2026-11-25T20:30:00Z')});
  assert.equal(c.asked.filter(x=>x.startsWith('screen:')).length,5);assert.equal(c.asked.length,5);
  // Without credits nothing is screened, and follow-ups are never screened.
  c=counted({credits:0});state=make();await preverify({state,mailer:c.mailer,max:10,cap:2,now:()=>new Date('2026-11-29T20:00:00Z')});assert.deepEqual(c.asked,[]);
});

test('VC-1: with paid credits allowed, a check still lowers the free balance screens may use (screens never spend paid credits)',async()=>{
  const f=rig({free:1,envChange:{VERIFALIA_ALLOW_PAID:'YES'}});
  assert.equal(await f.v.creditsLeft({screen:true}),1);
  await f.v.mailbox('a@pub.example'); // Verifalia takes the free credit first
  assert.equal(await f.v.creditsLeft({screen:true}),0,'no screen left: the next one would be paid');
  assert.equal((await f.v.mailbox('b@pub.example',{screen:true})).reason,'verifalia_free_credits_used_up');
  assert.deepEqual(f.posts(),['a@pub.example']);
});

// v8 CV-2: the other inboxes on a mail server that just gave a server-level unknown wait as long as the one checked, so a
// publisher with two published inboxes cools at once too instead of costing a credit on the next cycle.
test('CV-2: with two inboxes on the server, the skipped one inherits the retry time and the prospect cools for 3 days',async()=>{
  const t0=Date.now(),state={prospects:{p:prospect({qv:2,score:80})}};
  const f=rig({state,clock:()=>t0,html:editorial('editor@pub.example','submissions@pub.example'),results:{'editor@pub.example':SERVER}}),asked=[];
  const direct=await f.v.verify(prospect());
  const first=Object.values(state.email_verifications)[0]; // the one inbox checked (stored under a hash)
  assert.equal(direct.detail,'mailbox_unknown_server');assert.deepEqual(f.posts(),['editor@pub.example']);
  assert.equal(direct.retry_after,new Date(Date.parse(first.checked_at)+3*864e5).toISOString(),'the first inbox\'s checked_at + 3 days');
  const g=rig({state:{prospects:{p:prospect({qv:2,score:80})}},clock:()=>t0,html:editorial('editor@pub.example','submissions@pub.example'),results:{'editor@pub.example':SERVER}});
  const mailer={authorizeRecipient:async(q,o)=>{asked.push(q.id);return g.v.verify(q,o)},verifierCredits:async o=>g.v.creditsLeft(o)};
  const wed=Date.parse('2026-11-25T12:00:00Z'),p=g.state.prospects.p;
  await preverify({state:g.state,mailer,max:5,now:()=>new Date(wed)});
  assert.deepEqual(asked,['p']);assert.equal(g.posts().length,1);assert.ok(Date.parse(p.contact_quality.retry_after)>Date.now()+2.9*864e5);
  assert.equal(coolingDown(p,wed+5*3600e3),true);
  await preverify({state:g.state,mailer,max:5,now:()=>new Date(wed+5*3600e3)});
  assert.deepEqual(asked,['p'],'no visit, no credit on the second inbox');assert.equal(g.posts().length,1);assert.equal(p.status,'ready');
});

// v8 CV-5: the MX gate tells our own resolver's failures from a publisher with no mail host, and looks a domain up once a run.
const dnsErr=code=>Object.assign(Error(`query ${code}`),{code});
test('CV-5: checkMx: resolver timeouts and refusals are dns_timeout (our side), NXDOMAIN/no records are no_explicit_mx, the rest dns_unverified',async()=>{
  for(const code of ['ETIMEOUT','ECONNREFUSED','EREFUSED','ECANCELLED','ECONNRESET','EBADRESP'])
    assert.deepEqual(await checkMx('pub.example',async()=>{throw dnsErr(code)}),{ok:false,reason:'dns_timeout'},code);
  for(const code of ['ENODATA','ENOTFOUND'])assert.deepEqual(await checkMx('pub.example',async()=>{throw dnsErr(code)}),{ok:false,reason:'no_explicit_mx'},code);
  for(const code of ['ESERVFAIL','EFORMERR',undefined])assert.deepEqual(await checkMx('pub.example',async()=>{throw dnsErr(code)}),{ok:false,reason:'dns_unverified'},String(code));
  assert.equal((await checkMx('pub.example',async()=>[{priority:10,exchange:'mx.pub.example'}])).ok,true);
  // our-side: a timeout neither holds the publisher for 3 days nor retires it; no MX still means no credit and no send
  assert.equal(publisherHold('mx_dns_timeout'),false);assert.equal(publisherHold('mx_dns_unverified'),true);
  const p=prospect({qv:2}),r={ok:false,reason:'no_verified_mailbox',detail:'mx_dns_timeout'};
  applyProof({},p,r);applyProof({},p,r);assert.equal(p.status,'ready');
  const f=rig();f.v.resolveMx=async()=>{throw dnsErr('ETIMEOUT')};
  const out=await f.v.verify(prospect());assert.equal(out.ok,false);assert.equal(out.detail,'mx_dns_timeout');assert.deepEqual(f.posts(),[],'no credit without a usable MX');
  assert.equal(await f.v.mxClassOf('editor@pub.example'),null,'a timeout says nothing about the mail host');
  // a follow-up with no MX at all is retired (PERMANENT_HOLD); a timeout only waits
  const fu=()=>prospect({status:'sent',history:[{type:'initial',at:new Date(now).toISOString(),mode:'send',message_id:'<x@y>'}]});
  const a=fu();assert.equal(retireFollowup(a,'mx_no_explicit_mx'),true);const b=fu();assert.equal(retireFollowup(b,'mx_dns_timeout'),false);
});
test('CV-5: one MX lookup per mail domain per run, shared by the queue ranking and the gate of every inbox',async()=>{
  const f=rig({html:editorial('editor@pub.example','submissions@pub.example','tips@pub.example'),results:Object.fromEntries(['editor','submissions','tips'].map(x=>[x+'@pub.example',{classification:'Undeliverable',status:'MailboxDoesNotExist'}]))});
  let n=0;f.v.resolveMx=async()=>{n++;return [{priority:10,exchange:'aspmx.l.google.com'}]};
  assert.equal(await f.v.mxClassOf('editor@pub.example'),'google');
  const r=await f.v.verify(prospect());assert.equal(r.ok,false);assert.equal(f.posts().length,3);
  assert.equal(n,1,'1 lookup instead of 1 + 3');
  const g=rig();let m=0;g.v.resolveMx=async()=>{m++;throw dnsErr('ETIMEOUT')};
  await g.v.mxClassOf('editor@pub.example');await g.v.verify(prospect());assert.equal(m,1,'a failed lookup is not repeated within the run either');
});

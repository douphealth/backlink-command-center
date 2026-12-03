// Where verification credits go (VC-4), counts only: the published holds no longer hide inboxes cooling on a stored answer,
// the daily ledger tells a credit that bought no answer (pending, provider failure) from an "unknown" verdict and counts the
// server-level unknowns, and pre-verification reports credits spent next to inboxes visited, with the reasons for its holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import {outreachStatus,preverify} from '../../scripts/autopilot/outreach.mjs';
import {RecipientVerifier,LEDGER_KEYS,verifyLedger,verifaliaVerdict} from '../../scripts/autopilot/recipient-policy.mjs';

const iso=ms=>new Date(ms).toISOString();
const mk=(id,extra={})=>({id,status:'ready',email:`editor@${id}.co.uk`,domain:`${id}.co.uk`,page_url:`https://${id}.co.uk/a`,qv:2,score:60,history:[],...extra});

test('VC-4: holds published by reason include inboxes cooling on a stored answer; only stale verifier-access holds are hidden',()=>{
  const t=Date.now(),old=iso(t-3600e3),future=iso(t+2*864e5),hold=(detail,extra={})=>({contact_quality:{status:'held',reason:'no_verified_mailbox',detail,checked_at:old,...extra}});
  const state={verifier_balance:{provider:'verifalia',free_credits:3,checked_at:iso(t)},prospects:{
    a:mk('a',hold('mailbox_recently_inconclusive',{retry_after:future})),b:mk('b',hold('mailbox_unknown_server',{retry_after:future})),
    c:mk('c',hold('time_budget')),d:mk('d',hold('mailbox_verifalia_login_rejected')),e:mk('e',hold('mailbox_verification_budget_exhausted')),
    f:mk('f',hold('no_email_published')),g:mk('g',hold('mailbox_verifier_not_configured'))}};
  const o=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:2,now:new Date(t)});
  assert.deepEqual(o.holds,{mailbox_recently_inconclusive:1,mailbox_unknown_server:1,time_budget:1,no_email_published:1});
  assert.equal(o.retry_later,3,'a, b (cooling) and f (publisher hold under 3 days)');
  const cooling=Object.entries(o.holds).filter(([k])=>/recently_inconclusive|unknown_server/.test(k)).reduce((n,[,c])=>n+c,0);
  assert.ok(cooling<=o.retry_later,'every inbox waiting on a stored answer is visible in the holds');
});

const env={EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25',VERIFALIA_USERNAME:'lf-user',VERIFALIA_PASSWORD:'not-a-real-secret'};
const json=(status,body)=>({status,json:async()=>body});
function verifier(results,{now=Date.parse('2026-11-25T09:00:00Z')}={}){
  const state={};
  const v=new RecipientVerifier({state,env,now:()=>now,resolveMx:async()=>[{exchange:'mx.pub.example'}],fetchPage:async()=>({status:404}),
    fetchImpl:async(u,o={})=>{
      if(u.endsWith('/credits/balance'))return json(200,{freeCredits:25});
      if(o.method==='POST'){const e=JSON.parse(o.body).entries[0].inputData,r=results[e];
        return r==='pending'?json(202,{overview:{id:'job-'+e.length,status:'InProgress'}}):json(200,{overview:{id:'j',status:'Completed'},entries:{data:[{inputData:e,emailAddress:e,...r}]}})}
      if(o.method==='DELETE')return json(200,{});
      return json(202,{overview:{id:'j',status:'InProgress'}}); // still pending when polled
    }});
  return {v,state};
}

test('VC-4: the ledger counts a credit that bought no answer apart from an "unknown", and the server-level unknowns',async()=>{
  assert.ok(LEDGER_KEYS.includes('no_answer')&&LEDGER_KEYS.includes('unknown_server'));
  const {v,state}=verifier({'a@pub.example':'pending','b@pub.example':{classification:'Unknown',status:'SmtpConnectionTimeout'},
    'c@pub.example':{classification:'Unknown',status:'MailboxTemporarilyUnavailable'},'d@pub.example':{classification:'Deliverable',status:'Success',isDisposableEmailAddress:false}});
  assert.equal((await v.mailbox('a@pub.example')).reason,'verification_pending');
  for(const e of ['b','c','d'])await v.mailbox(e+'@pub.example');
  assert.deepEqual(state.verify_ledger,[{date:'2026-11-25',checks:4,credits:4,valid:1,invalid:0,catch_all:0,unknown:2,unknown_server:1,no_answer:1,hunter_checks:0,screen_only:0,emails_sent:0,rechecks:0,recheck_valid:0}]);
  // Older rows (before these keys) read as 0, and the published ledger stays counts only.
  state.verify_ledger.unshift({date:'2026-11-24',checks:3,credits:3,unknown:3});
  const out=verifyLedger(state,{now:Date.parse('2026-11-25T09:00:00Z')});
  assert.deepEqual([out.ledger[0].no_answer,out.ledger[0].unknown_server,out.ledger[0].unknown],[0,0,3]);assert.doesNotMatch(JSON.stringify(out),/@/);
});

test('VC-4: pre-verification reports credits spent next to inboxes visited, and why the rest were held (counts only)',async()=>{
  const at=Date.parse('2026-11-25T05:00:00Z'),logs=[];let left=10;
  const state={prospects:{ok:mk('ok',{score:90}),unk:mk('unk',{score:80}),cached:mk('cached',{score:70}),srv:mk('srv',{score:65})}};
  const answers={ok:p=>({ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:iso(Date.now())},
      verification:verifaliaVerdict({inputData:p.email,emailAddress:p.email,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false},p.email,Date.now())}),
    unk:()=>({ok:false,reason:'no_verified_mailbox',detail:'mailbox_unknown'}),srv:()=>({ok:false,reason:'no_verified_mailbox',detail:'mailbox_unknown_server'}),
    cached:()=>({ok:false,reason:'no_verified_mailbox',detail:'mailbox_recently_inconclusive'})};
  const mailer={verifierCredits:async()=>left,authorizeRecipient:async p=>{if(p.id!=='cached')left--;return answers[p.id](p)}};
  const r=await preverify({state,mailer,max:10,now:()=>new Date(at),log:m=>logs.push(m)});
  assert.equal(r.checked,4);assert.equal(r.credits,3,'the cached answer cost nothing');assert.equal(r.verified,1);
  assert.deepEqual(r.held_by,{mailbox_unknown:1,mailbox_recently_inconclusive:1,mailbox_unknown_server:1});
  const line=logs.find(l=>l.startsWith('pre-verify'));
  assert.match(line,/4 inboxes visited, 3 credits spent/);assert.match(line,/3 held \(/);assert.match(line,/mailbox unknown server 1/);
  assert.doesNotMatch(line+JSON.stringify(r),/@|co\.uk/,'no address or domain in the log or the published result');
});

test('VC-4: the Sending card shows the server-level unknowns and the credits that bought no answer',async()=>{
  const mem=new Map();
  globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
  globalThis.location??={hash:'',pathname:'/',hostname:'localhost',host:'localhost'};globalThis.history??={replaceState(){}};
  globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
  const view=await import('../../public/autopilot-view.js');
  const e=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const h={escapeHTML:e,n:x=>Number(x||0).toLocaleString('en-US'),niceTime:t=>String(t||''),panel:(t,s,b)=>`<section><h2>${e(t)}</h2>${b}</section>`};
  const today=new Date().toISOString().slice(0,10);
  const html=view.sendingPanel({capabilities:{outreach_mode:'send',verifier:{ready:true,daily_limit:25,used_today:25,ledger:[{date:today,checks:25,credits:25,valid:4,invalid:1,catch_all:2,unknown:16,unknown_server:14,no_answer:2,screen_only:0,emails_sent:9}]}},outreach:{}},h);
  for(const head of ['Unknown','Server unknown','No answer'])assert.ok(html.includes(`<th>${head}</th>`),head);
  assert.match(html,/<td>16<\/td><td>14<\/td><td>2<\/td>/);assert.match(html,/a second unknown from the same inbox retires it/);
});

// ---- v8 CV-6: proof utilisation and credits saved, counts only ----
const NOW6=Date.parse('2026-11-25T09:00:00Z'),iso6=ms=>new Date(ms).toISOString(),H=36e5;
const proof=(email,checkedMs)=>({publisher_domain:email.split('@')[1],evidence:{source:`https://${email.split('@')[1]}/contact/`,email},
  verification:{status:'valid',email,smtp_check:true,accept_all:false,block:false,disposable:false,checked_at:iso6(checkedMs),expires_at:iso6(checkedMs+24*H)}});

test('CV-6: an expired proof that backed no email is counted once on its expiry day and removed; one followed by a send is not counted',()=>{
  assert.ok(['proofs_unused','catch_all_skipped','server_skipped'].every(k=>LEDGER_KEYS.includes(k)));
  const unusedAt=NOW6-30*H,usedAt=NOW6-40*H,freshAt=NOW6-2*H;
  const state={prospects:{
    unused:mk('unused',{recipient_proof:proof('editor@unused.co.uk',unusedAt)}),
    used:mk('used',{status:'sent',recipient_proof:proof('editor@used.co.uk',usedAt),history:[{type:'initial',at:iso6(usedAt+H),to:'editor@used.co.uk',mode:'send'}]}),
    drafted:mk('drafted',{recipient_proof:proof('editor@drafted.co.uk',unusedAt),history:[{type:'initial',at:iso6(unusedAt+H),to:'editor@drafted.co.uk',mode:'draft'}]}),
    fresh:mk('fresh',{recipient_proof:proof('editor@fresh.co.uk',freshAt)})}};
  const out=verifyLedger(state,{now:NOW6});
  const day=iso6(unusedAt+24*H).slice(0,10),row=out.ledger.find(x=>x.date===day);
  assert.equal(row.proofs_unused,2,'the unused proof and the one that only backed a draft');
  assert.equal(out.ledger.reduce((n,x)=>n+x.proofs_unused,0),2,'the proof followed by a real send is not counted');
  for(const id of ['unused','used','drafted'])assert.equal(state.prospects[id].recipient_proof,undefined,`${id}: the expired proof is removed`);
  assert.ok(state.prospects.fresh.recipient_proof,'an unexpired proof is kept');
  const again=verifyLedger(state,{now:NOW6});
  assert.equal(again.ledger.reduce((n,x)=>n+x.proofs_unused,0),2,'counted once: a second pass adds nothing');
  assert.doesNotMatch(JSON.stringify(again),/@|co\.uk/,'the published ledger holds no address or domain');
});

test('CV-6: catch-all domains are forgotten after 90 days; a skip for a known catch-all domain or a server that did not answer is tallied',async()=>{
  const t=NOW6,state={catch_all_domains:{'old.example':iso6(t-91*864e5),'recent.example':iso6(t-10*864e5)}};
  verifyLedger(state,{now:t});
  assert.deepEqual(Object.keys(state.catch_all_domains),['recent.example']);
  // verify(): a candidate on a known catch-all domain costs no credit and is tallied as catch_all_skipped.
  const page=email=>`<h1>Editorial inquiries</h1><p><a href="mailto:${email}">Write to our editors</a></p>`;
  const mkV=(st,email)=>new RecipientVerifier({state:st,env,now:()=>t,resolveMx:async()=>[{exchange:'mx.pub.example'}],
    fetchPage:async u=>({status:200,url:u,body:page(email)}),fetchImpl:async(u,o={})=>{if(u.endsWith('/credits/balance'))return json(200,{freeCredits:25});throw Error('no credit may be spent: '+(o.method||'GET'))}});
  const ca={catch_all_domains:{'recent.example':iso6(t-864e5)}};
  const r=await mkV(ca,'editor@recent.example').verify({id:'c',domain:'recent.example',page_url:'https://recent.example/a',email:'editor@recent.example',email_source:'https://recent.example/contact/',status:'ready',history:[]});
  assert.equal(r.detail,'catch_all_domain');assert.equal(ca.verify_ledger[0].catch_all_skipped,1);assert.equal(ca.verify_ledger[0].credits,0);
  const sd={};const v=mkV(sd,'editor@down.example');v.serverDown.add('down.example');
  const s=await v.verify({id:'d',domain:'down.example',page_url:'https://down.example/a',email:'editor@down.example',email_source:'https://down.example/contact/',status:'ready',history:[]});
  assert.equal(s.detail,'mailbox_unknown_server');assert.equal(sd.verify_ledger[0].server_skipped,1);
  // Rows written before these keys read 0 once published.
  assert.equal(verifyLedger({verify_ledger:[{date:'2026-11-25',checks:1}]},{now:t}).ledger[0].proofs_unused,0);
});

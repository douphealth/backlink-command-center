// Fix round 2 (engine): mail sent by a cycle whose results were never published, and the answers, offers and logs around it.
//  - R4R2-S1  a lost automatic answer is found in Sent by our own clock, never by the time we re-read their reply: one answer only
//  - R4R2-S2  a lost follow-up is found in Sent and recorded: only one follow-up is ever sent
// No network and no paid call: mail, verification, DNS and providers are in-memory fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {processReplies,reconcileSent,runOutreach,preverify} from '../../scripts/autopilot/outreach.mjs';
import {answerReplies} from '../../scripts/autopilot/replies.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {templatePitch} from '../../scripts/autopilot/pitch.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),older=(d=8)=>iso(Date.now()-d*DAY);
const MID='<lf-fee1@owned.example>',C=SITES[1].domain;
const OFFER={partner_site:C,partner_page:`https://${C}/plants-that-look-like-spider-plants/`,partner_title:'Plants That Look Like Spider Plants',
  their_url:'https://pub.example/r/',their_title:'Houseplant resources',score:9};
const ASSET={url:'https://owned.example/tool/',title:'Mouse Proofing Planner | Owned',description:'A free planner that shows which gaps to seal first, room by room.'};
const pros=(extra={})=>({id:'a',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',title:'Houseplant resources',email:'ed@pub.example',author:'Jane Doe',status:'sent',qv:QUALIFY_VERSION,
  asset_url:ASSET.url,asset_title:'Mouse Proofing Planner',last_subject:'Resource for your page',
  history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older(3),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}],...extra});
const inbox=(...msgs)=>({recentHeaders:async()=>Object.assign(msgs,{complete:true,cursor:{mailbox:'x',uidvalidity:'1',uid:msgs.length}})});
let n=0;
const msg=(body,extra={})=>({uid:String(++n),messageId:`<f${n}z@pub.example>`,from:'ed@pub.example',subject:'Re: Resource for your page',
  date:new Date().toUTCString(),inReplyTo:MID,references:MID,autoSubmitted:'',body,...extra});
const stateOf=(...ps)=>({prospects:Object.fromEntries(ps.map(p=>[p.id,p])),suppression:{},contacted:{}});
const idOf=raw=>raw.match(/^Message-ID:\s*(<[^>]+>)/mi)?.[1];
function proof(q){const t=Date.now(),email=q.email;return {ok:true,email,evidence:{source:`https://${q.domain}/contact/`,email,rank:95,observed_at:iso(t)},
  verification:hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,t)}}
const transport=(auth=proof)=>{const m={drafts:[],sent:[],checks:0};m.draft=async r=>{m.drafts.push(r)};m.send=async x=>{m.sent.push({...x,at:iso()})};m.authorizeRecipient=async q=>{m.checks++;return auth(q)};return m};
const CFG={replyMode:'draft',mode:'send',fromAddress:'me@owned.example',senderName:'Sam',sendWindow:false,exchange:{scope:'pitches',mode:'abc',replies:'send',perPartnerPage:2}};
const current=(state,t=Date.now())=>Object.assign(state,{reply_health:{status:'ok',checked_at:iso(t)},sent_reconciled_at:iso(t)});
const partner=(o=OFFER)=>async()=>o?{...o}:null;
const answer=(state,m,{config={},exchangePartner=partner()}={})=>answerReplies({state:current(state),mailer:m,writer:null,assets:[ASSET],
  config:{...CFG,...config,exchange:{...CFG.exchange,...config.exchange}},exchangePartner});
const sentFolder=list=>({sentRecipients:async()=>Object.assign(list,{complete:true})});

// ---------- R4R2-S1 ----------
// Cycle 1 reads a fee request and answers it automatically; its vault is never published (■ Stop, a failed push or publish job,
// the leak guard, the time limit). Cycle 2 starts from the vault as it was before cycle 1 and reads the same reply again.
async function lostAnswer({date,answerAgo=2*3600e3}){
  const vault0=JSON.stringify(stateOf(pros()));
  const reply=()=>msg('Thanks! Our fee for a link placement in an existing article is $60.',{messageId:'<fee-1@pub.example>',date});
  const s1=JSON.parse(vault0);await processReplies({state:s1,imap:inbox(reply())});await reconcileSent({state:s1,imap:sentFolder([{to:'ed@pub.example',at:older(3),message_id:MID}])});
  const m1=transport();await answer(s1,m1);assert.equal(m1.sent.length,1,'cycle 1 answers the fee request');
  const id=idOf(m1.sent[0].raw);
  // Cycle 2: the old vault, the same reply read again, and Gmail's Sent folder shows the answer (our own Date, sent earlier).
  const s2=JSON.parse(vault0),index=new Map();
  await processReplies({state:s2,imap:inbox(reply())});
  const rs=await reconcileSent({state:s2,index,imap:sentFolder([{to:'ed@pub.example',at:older(3),message_id:MID},{to:'ed@pub.example',at:iso(Date.now()-answerAgo),message_id:id}])});
  const m2=transport();await answer(s2,m2,{config:{sentIndex:index}});
  return {rs,m2,p:s2.prospects.a,id};
}
test('R4R2-S1: a lost automatic answer is restored and never sent again when their Date header is ahead of our clock',async()=>{
  const {rs,m2,p,id}=await lostAnswer({date:new Date(Date.now()+36*60e3).toUTCString()});
  assert.equal(rs.answers_restored,1,'found in Sent by our own clock');assert.equal(p.awaiting_us,false);
  assert.equal(m2.sent.length,0,'no second automatic answer');assert.equal(m2.drafts.length,0);
  const h=p.history.find(x=>x.type==='answer');assert.equal(h.message_id,id);assert.equal(h.reconciled,true);assert.ok(p.paid_counter_at);
});
test('R4R2-S1: a lost automatic answer is restored when their reply has no Date header',async()=>{
  const {rs,m2,p}=await lostAnswer({date:''});
  assert.equal(rs.answers_restored,1);assert.equal(p.awaiting_us,false);assert.equal(m2.sent.length,0);
});
test('R4R2-S1: the automatic send is refused when the Sent folder shows mail to them that is on record nowhere, whatever their reply time',async()=>{
  // Sent shows an email to them 2 h ago that no record holds (the owner's, or a lost cycle's without our id); their reply is
  // stamped "now" (a re-read, or a Date header ahead of our clock).
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a link.',{date:new Date(Date.now()+3600e3).toUTCString()}))});
  const index=new Map([['ed@pub.example',Date.now()-2*3600e3]]);
  const m=transport();await answer(state,m,{config:{sentIndex:index}});
  assert.equal(m.sent.length,0);assert.equal(p.reply_draft.reason,'sent_after_reply');assert.equal(m.checks,0,'no credit spent');
  // Mail on record (our pitch, minutes before the Sent folder's own copy) is not "after": a fresh conversation is answered.
  const q=pros({id:'b'}),st=stateOf(q);
  await processReplies({state:st,imap:inbox(msg('Thanks! We charge $120 for a link.'))});
  const m2=transport();await answer(st,m2,{config:{sentIndex:new Map([['ed@pub.example',Date.parse(q.history[0].at)+60e3]])}});
  assert.equal(m2.sent.length,1);
});
test('R4R2-S1: our answers carry an answer mark in their id, pitches and follow-ups a pitch mark',async()=>{
  const {lfKind}=await import('../../scripts/autopilot/mail.mjs');
  const p=pros(),state=stateOf(p);await processReplies({state,imap:inbox(msg('Thanks! We charge $120 for a link.'))});
  const m=transport();await answer(state,m);assert.equal(lfKind(idOf(m.sent[0].raw)),'a');
  const f=fuFixture();await runOutreach(f.args);assert.equal(lfKind(idOf(f.raws[0])),'p');
  assert.equal(lfKind('<lf-mi0abc-k3y5z8q1@owned.example>'),'','an older id has no mark');
});

// ---------- R4R2-S2 ----------
const site={domain:'owned.example',topic:'gardening'};
const asset={url:'https://owned.example/planner/',title:'Garden Planner',type:'interactive_tool',interactive:true,description:'Plan beds by sun and season.',reasons:[]};
const fuPros=()=>({id:'g1',domain:'blog.co.uk',site:'owned.example',page_url:'https://blog.co.uk/resources/',title:'Garden resources',asset_url:asset.url,
  email:'editor@blog.co.uk',email_source:'https://blog.co.uk/contact/',qv:QUALIFY_VERSION,status:'sent',score:70,
  history:[{type:'initial',at:older(6.5),mode:'send',to:'editor@blog.co.uk',subject:'Garden Planner',message_id:'<lf-g1@owned.example>'}]});
function fuFixture(state={prospects:{g1:fuPros()},suppression:{},contacted:{}},config={}){
  state.reply_health={status:'ok',checked_at:iso()};state.sent_reconciled_at=iso();
  const raws=[],sent=[],checks=[],writer={write:async(p,a,s,o={})=>templatePitch(p,a,{senderName:o.senderName,site:s})};
  return {raws,sent,checks,state,args:{state,assets:[asset],sites:[site],writer,
    mailer:{authorizeRecipient:async q=>{checks.push(q.id);return proof(q)},send:async m=>{sent.push(m.to);raws.push(m.raw)},draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@owned.example',senderName:'Owner',gapMs:()=>0,sendWindow:false,...config}}};
}
test('R4R2-S2: a follow-up sent by a cycle that was never published is restored from Sent: no second follow-up',async()=>{
  const vault0=JSON.stringify({prospects:{g1:fuPros()},suppression:{},contacted:{}});
  const f1=fuFixture(JSON.parse(vault0));const r1=await runOutreach(f1.args);assert.equal(r1.followups,1,'cycle 1 sends the follow-up');
  const id=idOf(f1.raws[0]);
  for(const gap of [2*3600e3,30*3600e3]){ // the next cycle 2 hours later, or more than a day later (no "two within 24 h" pair)
    const s2=JSON.parse(vault0),index=new Map();
    const rs=await reconcileSent({state:s2,index,imap:sentFolder([{to:'editor@blog.co.uk',at:older(6.5),message_id:'<lf-g1@owned.example>'},{to:'editor@blog.co.uk',at:iso(Date.now()-gap),message_id:id}])});
    const p=s2.prospects.g1;
    assert.equal(rs.followups_restored,1,'found in Sent and recorded');assert.equal(p.status,'followed_up');assert.equal(p.no_followup,true);
    const h=p.history.find(x=>x.type==='followup');assert.equal(h.message_id,id);assert.equal(h.reconciled,true);assert.equal(h.mode,'send');
    const pv=await preverify({state:s2,mailer:{authorizeRecipient:async()=>{throw Error('no credit for it')}},sentIndex:index,followupDays:6});assert.equal(pv.checked,0);
    const f2=fuFixture(s2,{sentIndex:index});const r2=await runOutreach(f2.args);
    assert.equal(r2.followups,0,'no second follow-up');assert.deepEqual(f2.sent,[]);assert.deepEqual(f2.checks,[],'no verification credit either');
  }
});
test('R4R2-S2: the follow-up loop and pre-verification skip an inbox the Sent folder shows was emailed after our last record',async()=>{
  // Mail without our id (sent by hand from Gmail) after the first pitch: the Sent index is the last word, never a second email.
  for(const where of ['outreach','preverify']){
    const s=fuFixture().state,index=new Map([['editor@blog.co.uk',Date.now()-3*3600e3]]);
    if(where==='outreach'){const f=fuFixture(s,{sentIndex:index});const r=await runOutreach(f.args);assert.equal(r.followups,0);assert.deepEqual(f.checks,[]);assert.equal(r.followups_sent_elsewhere,1)}
    else{const pv=await preverify({state:s,mailer:{authorizeRecipient:async()=>{throw Error('no credit for it')}},sentIndex:index,followupDays:6});assert.equal(pv.checked,0)}
    assert.equal(s.prospects.g1.no_followup,true,where);
  }
  // Mail on record (the first pitch's own Sent copy) never stops it.
  const f=fuFixture(undefined,{sentIndex:new Map([['editor@blog.co.uk',Date.now()-6.5*DAY]])});const r=await runOutreach(f.args);assert.equal(r.followups,1);
});
test('R4R2-S2: a follow-up lost before their reply arrived is recorded as the follow-up; their reply still gets its answer',async()=>{
  // Cycle 1 sends the follow-up (unpublished); they answer it; cycle 2 reads the reply (it names our follow-up's id) and the Sent folder.
  const vault0=JSON.stringify({prospects:{g1:fuPros()},suppression:{},contacted:{}});
  const f1=fuFixture(JSON.parse(vault0));await runOutreach(f1.args);const id=idOf(f1.raws[0]);
  const s2=JSON.parse(vault0);
  await processReplies({state:s2,imap:inbox(msg('Sure, sounds good, I will add it.',{from:'editor@blog.co.uk',inReplyTo:id,references:`<lf-g1@owned.example> ${id}`}))});
  const rs=await reconcileSent({state:s2,imap:sentFolder([{to:'editor@blog.co.uk',at:older(6.5),message_id:'<lf-g1@owned.example>'},{to:'editor@blog.co.uk',at:iso(Date.now()-2*3600e3),message_id:id}])});
  const p=s2.prospects.g1;assert.equal(rs.followups_restored,1);assert.equal(rs.answers_restored,undefined);
  assert.equal(p.awaiting_us,true,'their reply still waits for an answer');assert.ok(p.history.some(h=>h.type==='followup'&&h.message_id===id));
});
test('R4R2-S1/S2: an older id without a mark is a lost answer when a reply on record does not name it, else the follow-up',async()=>{
  const OLD='<lf-mi0abc-k3y5z8q1@owned.example>';
  for(const [named,expect] of [[true,'followup'],[false,'answer']]){
    const s=JSON.parse(JSON.stringify({prospects:{g1:fuPros()},suppression:{},contacted:{}}));
    await processReplies({state:s,imap:inbox(msg('Sure, sounds good, I will add it.',{from:'editor@blog.co.uk',inReplyTo:named?OLD:'<lf-g1@owned.example>',references:named?`<lf-g1@owned.example> ${OLD}`:'<lf-g1@owned.example>'}))});
    const rs=await reconcileSent({state:s,imap:sentFolder([{to:'editor@blog.co.uk',at:older(6.5),message_id:'<lf-g1@owned.example>'},{to:'editor@blog.co.uk',at:iso(Date.now()-3600e3),message_id:OLD}])});
    const p=s.prospects.g1;assert.ok(p.history.some(h=>h.type===expect&&h.message_id===OLD&&h.reconciled),expect);
    assert.equal(expect==='answer'?rs.answers_restored:rs.followups_restored,1);assert.equal(p.awaiting_us,expect!=='answer');
  }
});

// ---------- R2E2E-1 ----------
test('R2E2E-1: a mailbox-check limit of 0 set as a variable (or by the setup script) turns verification and sending off',async()=>{
  const {loadConfig}=await import('../../scripts/autopilot/run.mjs');
  const login={VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',OUTREACH_MODE:'send'};
  const v=env=>{const c=loadConfig({...login,...env},[]).verifier;return [c.enabled,c.dailyLimit]};
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'NO',EMAIL_VERIFY_DAILY_LIMIT:'0'}),[false,0],'the setup script answered 0');
  assert.deepEqual(v({EMAIL_VERIFY_DAILY_LIMIT:'0'}),[false,0],'a limit of 0 alone');
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'NO'}),[false,0],'NO alone');
  assert.deepEqual(v({}),[true,25],'nothing set: the opt-in default');
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'',EMAIL_VERIFY_DAILY_LIMIT:''}),[true,25],'empty values are unset');
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'YES'}),[true,25],'YES without a limit: 25');
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'10'}),[true,10]);
  assert.deepEqual(v({EMAIL_VERIFY_DAILY_LIMIT:'10'}),[true,10],'a limit alone');
  // Settings still win over variables, both ways.
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'20',LINKFORGE_SETTINGS:JSON.stringify({EMAIL_VERIFICATION_ENABLED:'NO',EMAIL_VERIFY_DAILY_LIMIT:'0'})}),[false,0]);
  assert.deepEqual(v({EMAIL_VERIFICATION_ENABLED:'NO',EMAIL_VERIFY_DAILY_LIMIT:'0',LINKFORGE_SETTINGS:JSON.stringify({EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'12'})}),[true,12]);
  // Paid credits allowed: no automatic opt-in, and no automatic 25 either.
  assert.deepEqual(v({VERIFALIA_ALLOW_PAID:'YES'}),[false,0]);assert.deepEqual(v({VERIFALIA_ALLOW_PAID:'YES',EMAIL_VERIFICATION_ENABLED:'YES'}),[true,0]);
});
test('R2E2E-1: the workflow passes the verification variables as set, with no fallback that hides a NO or a 0',async()=>{
  const {readFileSync}=await import('node:fs');const yml=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
  assert.match(yml,/^\s+EMAIL_VERIFICATION_ENABLED: \$\{\{ vars\.EMAIL_VERIFICATION_ENABLED \}\}$/m);
  assert.match(yml,/^\s+EMAIL_VERIFY_DAILY_LIMIT: \$\{\{ vars\.EMAIL_VERIFY_DAILY_LIMIT \}\}$/m);
});

// ---------- R2E2E-2 ----------
test('R2E2E-2: a live cycle runs only on main; another branch gets a dry run at most, and publishes and alerts nothing',async()=>{
  const {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');const {spawnSync}=await import('node:child_process');
  const {join,dirname}=await import('node:path');const {tmpdir}=await import('node:os');
  const YML=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
  const lines=YML.split('\n');let i=lines.findIndex(l=>l.trim()==='- name: Is a cycle due?');assert.ok(i>=0);
  const envStart=i;while(!/^\s+run: \|\s*$/.test(lines[i]))i++;
  assert.match(lines.slice(envStart,i).join('\n'),/\n\s+REF: \$\{\{ github\.ref \}\}/,'the step reads the ref');
  const ind=lines[i].match(/^\s*/)[0].length,body=[];for(i++;i<lines.length;i++){const l=lines[i];if(l.trim()&&l.match(/^\s*/)[0].length<=ind)break;body.push(l)}
  const cut=Math.min(...body.filter(l=>l.trim()).map(l=>l.match(/^\s*/)[0].length)),script=body.map(l=>l.slice(cut)).join('\n');
  if(spawnSync('bash',['-c','exit 0']).status!==0)return;
  const dir=mkdtempSync(join(tmpdir(),'due-ref-'));
  try{
    mkdirSync(join(dir,'public/data'),{recursive:true});writeFileSync(join(dir,'public/data/autopilot.json'),JSON.stringify({generated_at:new Date(Date.now()-6*36e5).toISOString()}));
    const due=(REF,DRY_RUN='0',OWNER_ACTIONS='')=>{writeFileSync(join(dir,'out'),'');
      const r=spawnSync('bash',['-e','-c',script],{cwd:dir,encoding:'utf8',env:{PATH:`${dirname(process.execPath)}:/usr/bin:/bin`,GITHUB_OUTPUT:join(dir,'out'),WORKFLOW_STATE:'active',EVENT:'workflow_dispatch',DRY_RUN,MIN_HOURS:'5',REF,OWNER_ACTIONS}});
      assert.equal(r.status,0,r.stderr);return readFileSync(join(dir,'out'),'utf8').trim()};
    assert.equal(due('refs/heads/main'),'due=true');
    assert.equal(due('refs/heads/claude/old-branch'),'due=false','a live run off main');
    assert.equal(due('refs/heads/claude/old-branch','0',JSON.stringify([{site:'gearuptofit.com',a:'pause_site'}])),'due=false','owner actions off main either');
    assert.equal(due('',''),'due=false','no ref: no cycle');
    assert.equal(due('refs/heads/claude/old-branch','1'),'due=true','a dry run still works on a branch');
  }finally{rmSync(dir,{recursive:true,force:true})}
  for(const job of ['publish','alert']){const j=YML.slice(YML.indexOf(`\n  ${job}:\n`));assert.match(j.slice(0,j.indexOf('runs-on:')),/github\.ref == 'refs\/heads\/main'/,job)}
});

// ---------- R4R2-P-1 ----------
test('R4R2-P-1: a bare prospect id is rejected without a lookup: a guessed page and a real one publish the same counts and log',async()=>{
  const {runAutopilot}=await import('../../scripts/autopilot/run.mjs');const {sealJson,open}=await import('../../scripts/autopilot/vault.mjs');
  const {hashId}=await import('../../scripts/autopilot/util.mjs');const {applyOwnerActions,ownerActionToken}=await import('../../scripts/autopilot/owner-actions.mjs');
  const {mkdtemp,writeFile,readFile,rm}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');
  const KEY='round2-owner-id-key-'.repeat(2),SITE=SITES[0].domain,REAL='https://realpub.example/guide/',id=hashId(`${SITE}|${REAL}`);
  const pros0={id,site:SITE,domain:'realpub.example',page_url:REAL,title:'Guide',status:'rejected',reason:'Weak topical match',found_at:older(3),history:[]};
  // The engine alone: the same answer whatever the vault holds, and nothing changes.
  for(const pid of [id,hashId(`${SITE}|https://guessed.example/page/`)]){
    const st={prospects:{[id]:{...pros0}}};
    assert.deepEqual(applyOwnerActions(st,[{id:pid,a:'form_skip'}],{key:KEY}),{applied:0,rejected:1,rejected_by:{legacy_id:1}});
    assert.deepEqual(applyOwnerActions(st,[{id:pid,a:'skip'}],{key:KEY}),{applied:0,rejected:1,rejected_by:{legacy_id:1}});
    assert.equal(st.prospects[id].status,'rejected');assert.equal(st.owner_skipped,undefined);
  }
  // A keyed token still works.
  const st={prospects:{[id]:{...pros0}}};assert.equal(applyOwnerActions(st,[{t:ownerActionToken(KEY,id),a:'skip'}],{key:KEY}).applied,1);
  // Whole cycles, through the workflow input and through a pending slot: the public summary and log cannot tell the two apart.
  const web=async url=>new Response(/\.(xml|txt)$/.test(new URL(url).pathname)?'':'<html><body><main><h1>x</h1></main></body></html>',{status:/\.(xml|txt)$/.test(new URL(url).pathname)?404:200,headers:{'content-type':'text/html; charset=utf-8'}});
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('no sends')},draft:async()=>{},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const seen=[];
  for(const via of ['input','slot'])for(const pid of [id,hashId(`${SITE}|https://guessed.example/page/`)]){
    const dir=await mkdtemp(join(tmpdir(),'r2p1-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
    try{
      await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify({v:2,created_at:older(60),suppression:{},queries:{},ledger:[],contacted:{},domains:{},sent_rebuilt_at:older(30),prospects:{[id]:{...pros0}}}),KEY)));
      const list=JSON.stringify([{id:pid,a:'form_skip'}]);
      const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off',...(via==='input'?{OWNER_ACTIONS:list}:{LINKFORGE_OWNER_PENDING_1:list})},argv:[],fetchImpl:web,mailer,useCache:false,paths});
      const oa=summary.owner_actions||{};
      seen.push(JSON.stringify([via,oa.applied,oa.rejected,oa.rejected_by,(summary.log||[]).filter(l=>/owner actions/.test(l)).map(l=>l.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g,'T').replace(/^\d\d:\d\d:\d\d /,''))]));
      const s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);assert.equal(s.prospects[id].status,'rejected','the prospect is unchanged');
    }finally{await rm(dir,{recursive:true,force:true})}
  }
  assert.equal(seen[0],seen[1],'input: a real and a guessed page look the same');assert.equal(seen[2],seen[3],'slot: a real and a guessed page look the same');
  assert.match(seen[0],/legacy_id/);
});

// ---------- R4R2-P-2 ----------
test('R4R2-P-2: a provider error that quotes the request (401, 403, 400, 404, 422) is never quoted in the log',async()=>{
  const {PitchWriter}=await import('../../scripts/autopilot/pitch.mjs');
  const facts=/Rosalind|Greenleaf|Snake Plant|rosalinds-plants|editor_page|Write the email/i;
  const p={id:'p1',site:'plantastichaven.com',domain:'rosalinds-plants.example',page_url:'https://rosalinds-plants.example/snake-plant-care/',title:"Rosalind's Snake Plant Care Diary",author:'Rosalind Greenleaf',kind:'resource'};
  const asset={url:'https://plantastichaven.com/snake-plant-watering-calculator/',title:'Snake plant watering calculator',site:'plantastichaven.com'};
  for(const status of [401,403,400,404,422])for(const keyWords of [false,true]){
    const logs=[];
    // The error body starts by quoting the request (a pydantic 422 "input", a moderation 403 "flagged_input"), sometimes with key words.
    const fetchImpl=async(url,init={})=>String(url).endsWith('/models')?new Response(JSON.stringify({data:[{id:'m1'}]}),{status:200,headers:{'content-type':'application/json'}})
      :new Response(JSON.stringify({error:`${keyWords?'invalid api key for ':''}input: ${(()=>{try{return JSON.parse(init.body).messages.at(-1).content}catch{return ''}})().slice(0,400)}`}),{status,headers:{'content-type':'application/json'}});
    const w=new PitchWriter({senderName:'Alex',providers:[{name:'custom',label:'llm.selfhosted.invalid',base:'https://llm.selfhosted.invalid/v1',key:'k',model:'m1'}],fetchImpl,log:m=>logs.push(String(m)),sleep:async()=>{}});
    const out=await w.write(p,asset,{domain:'plantastichaven.com'},{});assert.equal(out.writer,'template');
    const w2=new PitchWriter({senderName:'Alex',providers:[{name:'custom',label:'llm.selfhosted.invalid',base:'https://llm.selfhosted.invalid/v1',key:'k',model:'m1'}],fetchImpl,log:m=>logs.push(String(m)),sleep:async()=>{}});
    await w2.complete({system:'x',user:'Write the reply from these facts (JSON):\n'+JSON.stringify({their_reply:'Rosalind Greenleaf here',our_page:{title:'Snake Plant'}}),maxTokens:100,check:()=>null}).catch(()=>null);
    assert.ok(logs.some(l=>l.includes(`HTTP ${status}`)),`${status}: ${logs.join(' | ')}`);for(const l of logs)assert.doesNotMatch(l,facts,`${status}: ${l}`);
  }
});

// ---------- R4X2: the owner's standing 3-way answers ----------
const {buildPartnerIndex,pickPartner}=await import('../../scripts/autopilot/exchange.mjs');
const answerAt=(state,m,later,{config={},exchangePartner=partner()}={})=>{state.reply_health={status:'ok',checked_at:iso(later)};state.sent_reconciled_at=iso(later);state.sent_reconciled_at=iso(later);
  return answerReplies({state,mailer:m,writer:null,assets:[ASSET],config:{...CFG,...config,exchange:{...CFG.exchange,...config.exchange}},exchangePartner,now:()=>later})};
test('R4X2-1: no standing answer steps into a conversation the owner answered in Gmail: a link-back request gets a draft',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('Hi, interesting. What exactly is the tool about?'))});
  const at=iso(Date.now()+30*60e3);
  await reconcileSent({state,imap:sentFolder([{to:'ed@pub.example',at:p.history[0].at,message_id:MID},{to:'ed@pub.example',at,message_id:'<CAF123@mail.gmail.com>'}]),now:()=>Date.now()+31*60e3});
  assert.ok(p.owner_answered_at);
  await processReplies({state,imap:inbox(msg('Thanks for explaining. Would you link back to us in return?',{inReplyTo:'<CAF123@mail.gmail.com>',references:`${MID} <CAF123@mail.gmail.com>`}))});
  const ex=partner();let picks=0;const m=transport();await answer(state,m,{exchangePartner:async(...a)=>{picks++;return ex(...a)}});
  assert.equal(m.sent.length,0,'no automatic answer');assert.equal(m.drafts.length,1,'a questions-only draft for the owner');
  assert.equal(p.history.at(-1).kind,'reciprocal');assert.equal(p.exchange,undefined);assert.equal(picks,0,'no partner picked for it');
});
test('R4X2-1: after the owner negotiated in Gmail, a plain yes gets a draft confirmation, never an automatic one',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('We charge $80 for a link.'))});
  const m=transport();await answer(state,m);const c=p.history.at(-1);assert.equal(m.sent.length,1);
  await processReplies({state,imap:inbox(msg('Yes, but the link back must be dofollow.',{inReplyTo:c.message_id,references:`${MID} ${c.message_id}`}))});
  await answer(state,m);assert.equal(m.sent.length,1);
  const later=Date.now()+27*3600e3;
  await reconcileSent({state,imap:sentFolder([{to:'ed@pub.example',at:p.history[0].at,message_id:MID},{to:'ed@pub.example',at:c.at,message_id:c.message_id},{to:'ed@pub.example',at:iso(Date.now()+26*3600e3),message_id:'<CAOWNER@mail.gmail.com>'}]),now:()=>later});
  assert.ok(p.owner_answered_at);
  await processReplies({state,imap:inbox(msg('Yes, done! The link is live now.',{inReplyTo:'<CAOWNER@mail.gmail.com>',references:`${MID} <CAOWNER@mail.gmail.com>`}))});
  const r=await answerAt(state,m,later);
  assert.equal(m.sent.length,1,'no automatic confirmation');assert.equal(p.reply_draft.reason,'owner_handles');assert.equal(r.drafted,1);
});
test('R4X2-2: a reused draft offer is not sent by itself while new offers are paused or its partner site is at its monthly cap',async()=>{
  const crawl=[{site:C,pages:[{url:OFFER.partner_page,status:200,words:1400,canonical:OFFER.partner_page,title:OFFER.partner_title,h1:OFFER.partner_title,h2:['Houseplant care'],terms:['houseplant'],external_links:[],external_hosts:[]}]}];
  const index=buildPartnerIndex(crawl,SITES);
  const owed=i=>({id:'o'+i,site:'owned.example',domain:`pub${i}.example`,page_url:`https://pub${i}.example/x/`,email:`e@pub${i}.example`,status:'won',history:[],
    exchange:{partner_site:SITES[2].domain,partner_page:`https://${SITES[2].domain}/p${i}/`,their_url:`https://pub${i}.example/x/`,status:'their_link_live',offered_at:older(40),their_link_at:older(20),owed_by:older(13)}});
  const cOffer=i=>({id:'c'+i,site:'owned.example',domain:`cpub${i}.example`,page_url:`https://cpub${i}.example/x/`,email:`e@cpub${i}.example`,status:'sent',history:[],
    exchange:{partner_site:C,partner_page:`https://${C}/other${i}/`,their_url:`https://cpub${i}.example/x/`,status:'offered',offered_at:older(5)}});
  const withDraft=()=>pros({history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older(45),message_id:MID,sender_name:'Alex',subject:'Resource for your page'},
    {type:'reply',at:older(40),from:'ed@pub.example',sentiment:'neutral',condition:'reciprocal',message_id:'<old@pub.example>',subject:'Re: Resource for your page',excerpt:'Could you link back to us?'},
    {type:'answer',at:older(40),message_id:'<lf-d1@owned.example>',to:'ed@pub.example',via:'draft',kind:'exchange_offer',answers:'<old@pub.example>'}],
    exchange_draft:{...OFFER,message_id:'<lf-d1@owned.example>',at:older(40),kind:'exchange_offer'},reply_draft:{for:'<old@pub.example>',at:older(40),mode:'draft'},needs_owner:true,condition:'reciprocal'});
  for(const [label,others] of [['3 return links overdue',[owed(1),owed(2),owed(3)]],['6 offers on C this month',[1,2,3,4,5,6].map(cOffer)]]){
    const p=withDraft(),state=stateOf(p,...others);
    const ex=(q,site,o={})=>pickPartner(q,site,{index,state,cfg:{mode:'abc',perPartnerPage:2,perPartnerSiteMonth:6},loose:!!o.loose});
    await processReplies({state,imap:inbox(msg('Hi again, following up on the link back I asked about. Would you link back to us?'))});
    const m=transport();await answer(state,m,{exchangePartner:ex});
    assert.equal(m.sent.length,0,label);assert.equal(p.exchange,undefined,label);
  }
  // Within the caps the reused offer still goes out by itself.
  const p=withDraft(),state=stateOf(p);
  const ex=(q,site,o={})=>pickPartner(q,site,{index,state,cfg:{mode:'abc',perPartnerPage:2,perPartnerSiteMonth:6},loose:!!o.loose});
  await processReplies({state,imap:inbox(msg('Hi again, following up on the link back I asked about. Would you link back to us?'))});
  const m=transport();await answer(state,m,{exchangePartner:ex});assert.equal(m.sent.length,1);assert.equal(p.exchange?.status,'offered');
});
test('R4X2-3: the wider match never offers a page on one shared homonym title word plus incidental body words',()=>{
  const url='https://micegoneguide.com/best-ultrasonic-mouse-repellers/';
  const index=buildPartnerIndex([{site:'micegoneguide.com',pages:[{url,status:200,words:1400,canonical:url,title:'Best Ultrasonic Mouse Repellers (Tested)',h1:'Best Ultrasonic Mouse Repellers (Tested)',h2:['Battery life','Price'],terms:[],external_links:[],external_hosts:[]}]}],SITES);
  const p={id:'b',site:'imagealchemy.app',domain:'photoblog.example',page_url:'https://photoblog.example/best-mouse-for-photo-editing/',title:'Best Mouse for Photo Editing',
    excerpt:'We compared ergonomic mice for retouching: battery life, DPI, price and our hands-on review of each model.'};
  assert.equal(pickPartner(p,'imagealchemy.app',{index,state:{prospects:{b:p}},cfg:{mode:'abc'},loose:true}),null);
  // A genuinely related page (two subject words) is still found by the wider match.
  const u2='https://plantastichaven.com/houseplant-watering-schedule/';
  const i2=buildPartnerIndex([{site:'plantastichaven.com',pages:[{url:u2,status:200,words:1400,canonical:u2,title:'Houseplant Watering Schedule',h1:'Houseplant Watering Schedule',h2:['Snake plant','Pothos'],terms:[],external_links:[],external_hosts:[]}]}],SITES);
  const q={id:'q',site:'imagealchemy.app',domain:'plantblog.example',page_url:'https://plantblog.example/houseplant-care/',title:'Houseplant Care for Busy People',excerpt:'Watering a snake plant and a pothos without overdoing it.'};
  assert.ok(pickPartner(q,'imagealchemy.app',{index:i2,state:{prospects:{q}},cfg:{mode:'abc'},loose:true}));
});
test('R4X2-4: an automatic offer whose delivery is uncertain is on record once Gmail\'s Sent folder shows it',async()=>{
  for(const [kind,body] of [['paid_counter','Thanks! We charge $120 for a link.'],['exchange_offer','Would you link back to us in return?']]){
    const p=pros(),state=stateOf(p);
    await processReplies({state,imap:inbox(msg(body))});
    const m=transport();m.send=async()=>{throw Object.assign(new Error('Connection closed after DATA'),{code:'ETIMEDOUT',stage:'data'})};
    await answer(state,m);const h=p.history.at(-1);assert.equal(h.kind,kind);assert.equal(h.delivery_uncertain,true);
    if(kind==='paid_counter')assert.ok(p.paid_counter_at,'a second automatic counter never follows');
    await reconcileSent({state,imap:sentFolder([{to:'ed@pub.example',at:p.history[0].at,message_id:MID},{to:'ed@pub.example',at:iso(),message_id:h.message_id}])});
    assert.equal(p.exchange?.status,'offered',kind);
  }
});
test('R4X2-5: a fee request left to the owner (no related page then) is not countered automatically days later',async()=>{
  const p=pros(),state=stateOf(p);
  await processReplies({state,imap:inbox(msg('We charge $120 for a link.'))});
  const m=transport();const r=await answer(state,m,{exchangePartner:partner(null)});assert.equal(r.paid_no_partner,1);
  const r2=await answerAt(state,m,Date.now()+2*DAY);
  assert.equal(m.sent.length,0);assert.equal(r2.paid_countered,undefined);assert.ok(p.needs_owner&&!p.owner_decided_at,'still the owner\'s');
  // A fee request flagged before the standing answer existed (no rule mark) still gets it once.
  const q=pros({id:'b'}),st=stateOf(q);await processReplies({state:st,imap:inbox(msg('We charge $90 for a link.'))});
  const key=q.history.at(-1).message_id;q.needs_owner=true;q.condition='paid';q.reply_draft={for:key,at:iso(),mode:'none',reason:'paid_placement'};
  const m3=transport();await answer(st,m3);assert.equal(m3.sent.length,1);
});
test('R4X2-6: answers waiting for the send window or credits do not use up the cycle\'s answers: other replies still get drafts',async()=>{
  const now=Date.parse('2026-12-06T15:00:00Z'); // Sunday
  const mk=(i,body,cond)=>({id:'p'+i,site:'owned.example',domain:`pub${i}.com`,page_url:`https://pub${i}.com/r/`,title:'Houseplant resources',email:`ed@pub${i}.com`,author:'Jane Doe',status:'replied',qv:99,
    asset_url:ASSET.url,asset_title:'Mouse Proofing Planner',awaiting_us:true,needs_owner:!!cond,...(cond?{condition:cond}:{}),
    history:[{type:'initial',mode:'send',to:`ed@pub${i}.com`,at:iso(now-5*DAY),message_id:`<lf-${i}@owned.example>`,sender_name:'Alex',subject:'Resource'},
     {type:'reply',at:iso(now-3600e3),from:`ed@pub${i}.com`,sentiment:cond?'neutral':'positive',...(cond?{condition:cond}:{}),question:false,message_id:`<r${i}@pub${i}.com>`,subject:'Re: Resource',excerpt:body}]});
  const ps=[...Array.from({length:12},(_,i)=>mk(i,'We charge $50 per link.','paid')),mk(99,'Sure, I will add it.',null)];
  const state={prospects:Object.fromEntries(ps.map(p=>[p.id,p])),suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso(now)},sent_reconciled_at:iso(now)};
  const m=transport();
  const r=await answerReplies({state,mailer:m,writer:null,assets:[ASSET],config:{...CFG,sendWindow:true},exchangePartner:async q=>({...OFFER,their_url:q.page_url}),now:()=>now});
  assert.equal(r.waiting_for_window,12);assert.equal(m.drafts.length,1,'the plain yes got its draft');
  // Out of credits: the first waiting answer costs a check, the rest of the cycle's standing answers wait without one.
  const now2=Date.parse('2026-12-07T15:00:00Z'),ps2=[...Array.from({length:12},(_,i)=>mk(i,'We charge $50 per link.','paid')),mk(99,'Sure, I will add it.',null)];
  for(const p of ps2)for(const h of p.history)h.at=iso(Date.parse(h.at)+DAY);
  const st2={prospects:Object.fromEntries(ps2.map(p=>[p.id,p])),suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso(now2)},sent_reconciled_at:iso(now2)};
  const m2=transport(()=>({ok:false,reason:'no_verified_mailbox',detail:'mailbox_verifalia_free_credits_used_up'}));
  const r2=await answerReplies({state:st2,mailer:m2,writer:null,assets:[ASSET],config:{...CFG,sendWindow:true},exchangePartner:async q=>({...OFFER,their_url:q.page_url}),now:()=>now2});
  assert.equal(r2.waiting_for_credits,12);assert.equal(m2.checks,1,'one check found the credits used up');assert.equal(m2.drafts.length,1);
});

// ---------- R2E2E-4 ----------
test('R2E2E-4: "sending now" leaves out verified inboxes whose page already has its 2 first emails today',async()=>{
  const {outreachStatus,PER_ASSET_DAILY}=await import('../../scripts/autopilot/outreach.mjs');
  const T=new Date('2026-12-01T10:00:00Z'),today=iso(T.getTime()-3600e3),ASSET_URL='https://owned.example/planner/';
  const ready=(id,asset)=>{const email=`ed@${id}.co.uk`,q={id,domain:`${id}.co.uk`,email,status:'ready',qv:QUALIFY_VERSION,asset_url:asset};q.recipient_proof=proof(q);return q};
  const sent=(id,asset)=>({id,domain:`${id}.co.uk`,email:`ed@${id}.co.uk`,status:'sent',asset_url:asset,history:[{type:'initial',mode:'send',at:today,to:`ed@${id}.co.uk`}]});
  const st=(...ps)=>({prospects:Object.fromEntries(ps.map(p=>[p.id,p])),suppression:{},contacted:{},ramp_started_at:iso(T.getTime()-30*DAY)});
  const full=Array.from({length:PER_ASSET_DAILY},(_,i)=>sent('s'+i,ASSET_URL));
  const realNow=Date.now;Date.now=()=>T.getTime();
  try{
    const s1=outreachStatus(st(ready('uk1',ASSET_URL),...full),{limit:12,mode:'send',qualifyVersion:QUALIFY_VERSION,now:T});
    assert.equal(s1.sending_now,false,'its page is full today: nothing can go out this cycle');
    assert.ok(Date.parse(s1.next_send_at)>=Date.parse('2026-12-02T00:00:00Z'),'the next send is not "now"');
    const s2=outreachStatus(st(ready('uk1','https://owned.example/other/'),...full),{limit:12,mode:'send',qualifyVersion:QUALIFY_VERSION,now:T});
    assert.equal(s2.sending_now,true,'a page with room sends now');
  }finally{Date.now=realNow}
});

// ---------- R2E2E-5 ----------
test('R2E2E-5: templates_only never claims every pitch was a template when AI-written pitches went out',async()=>{
  const {diagnose}=await import('../../scripts/autopilot/health.mjs');
  const base={capabilities:{verifier:{ready:true},claude:false,ai_writer:null},funnel:{contacted:65,replied:9},repoKb:1};
  const w=diagnose({...base,outreach:{by_writer:{claude:{sent:40},cloudflare:{sent:20},template:{sent:5}}}}).find(x=>x.code==='templates_only');
  assert.ok(w,'still warned: no AI writer is connected now');assert.doesNotMatch(w.message,/All \d+ pitches so far were fixed templates/);
  assert.match(w.message,/No AI writer is connected now/);
  const all=diagnose({...base,outreach:{by_writer:{template:{sent:65}}}}).find(x=>x.code==='templates_only');
  assert.match(all.message,/All 65 pitches so far were fixed templates/);
});

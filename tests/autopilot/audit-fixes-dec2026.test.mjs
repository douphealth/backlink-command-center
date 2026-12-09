// Regression tests for the defects found in the Dec 2026 engineering audit. No network: fetch, Gmail and the verifier are
// injected. Each test fails on the code before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutopilot,sentCheckPassed,httpCounter,guardMailer,stageRunner,StageCancelled} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const KEY='audit-fixes-test-key-'.repeat(2),DAY=864e5,iso=ms=>new Date(ms).toISOString();
const SITE=SITES[0].domain,ASSET=`https://${SITE}/guide/`;
const resp=(body,{status=200,type='text/html; charset=utf-8'}={})=>new Response(body,{status,headers:{'content-type':type}});
const web=async url=>{const u=new URL(url);
  if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url></urlset>`,{type:'application/xml'});
  if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});
  return resp(`<html><head><title>Guide</title></head><body><main><h1>Guide</h1><p>${'mice home seal gaps '.repeat(200)}</p></main></body></html>`)};
const folder=async()=>{const dir=await mkdtemp(join(tmpdir(),'lf-audit-'));return {dir,paths:{vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')}}};
const ready=id=>({id,site:SITE,domain:`${id}.example`,page_url:`https://${id}.example/resources/`,title:'Home resources',email:`editor@${id}.example`,
  status:'ready',qv:QUALIFY_VERSION,score:80,asset_url:ASSET,asset_title:'Guide',found_at:iso(Date.now()-2*DAY),history:[]});

// ---- Sent-folder reconciliation fails closed ----
test('sentCheckPassed: only a check that ran and completed allows delivery (skipped and failed both block)',()=>{
  assert.equal(sentCheckPassed({ok:true,ms:5}),true);
  assert.equal(sentCheckPassed({ok:false,error:'x'}),false);
  assert.equal(sentCheckPassed({ok:null,skipped:'transport cannot read the Sent folder'}),false);
  assert.equal(sentCheckPassed(undefined),false);
});

test('cycle: a transport that cannot read Sent sends nothing, spends no credit and an earlier reconciliation never passes for this one',async()=>{
  const {dir,paths}=await folder();
  try{
    const recent=iso(Date.now()-5*60e3); // a previous cycle 5 minutes ago: inside the 25-minute freshness window
    const state0={v:1,created_at:iso(Date.now()-30*DAY),suppression:{},queries:{},ledger:[],contacted:{},domains:{},
      reply_health:{status:'ok',checked_at:recent},sent_reconciled_at:recent,first_send_at:iso(Date.now()-20*DAY),
      prospects:{a:ready('pubone'),b:ready('pubtwo')}};
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
    const sent=[],verified=[];
    const mailer={check:async()=>({status:'connected'}),close:async()=>{},
      send:async m=>{sent.push(m);throw Error('must not send')},draft:async()=>{},
      authorizeRecipient:async p=>{verified.push(p.id);return {ok:false,reason:'no_verified_mailbox',detail:'mailbox_unknown'}},
      imap:{recentHeaders:async()=>Object.assign([],{complete:true})}}; // no sentRecipients: the Sent folder cannot be read
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',SENDER_POSTAL_ADDRESS:'PO Box 1, Athens',GMAIL_ADDRESS:'me@owned.example',
      OUTREACH_MODE:'send',REPLY_MODE:'send',VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25'},
      argv:[],fetchImpl:web,mailer,useCache:false,paths});
    assert.equal(summary.stages.sent_check.ok,null);
    assert.equal(summary.stages.outreach.ok,null);assert.match(summary.stages.outreach.skipped,/Sent-folder check did not complete/);
    assert.notEqual(summary.stages.preverify?.result?.checked,1);assert.equal(verified.length,0,'no verification credit while delivery is blocked');
    assert.equal(sent.length,0);
    const s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    assert.equal(s.sent_reconciled_at,undefined,'the previous cycle\'s reconciliation is cleared, so automatic answers wait too');
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('runOutreach (send mode, production transport): without this cycle\'s complete Sent check nothing is verified or sent',async()=>{
  for(const sentAt of [undefined,iso(Date.now()-40*60e3)]){
    const calls=[];
    const state={prospects:{a:ready('pubone')},reply_health:{status:'ok',checked_at:iso(Date.now())},...(sentAt?{sent_reconciled_at:sentAt}:{})};
    const stats=await runOutreach({state,assets:[{url:ASSET,title:'Guide',site:SITE}],sites:SITES,writer:{write:async()=>{throw Error('must not write')}},
      mailer:{authorizeRecipient:async()=>{calls.push('verify');return {ok:false}},send:async()=>{calls.push('send')}},config:{mode:'send',dailyLimit:12}});
    assert.equal(stats.blocked_reason,'sent_check_not_current_and_complete',String(sentAt));
    assert.deepEqual(calls,[]);
  }
});

// ---- Stage timeouts cancel cooperatively: nothing acts after its stage was stopped ----
const tick=ms=>new Promise(r=>setTimeout(r,ms));
test('a stage past its time budget is cancelled: no request, send or state change happens after it returns',async()=>{
  const calls=[],state={pages:0,sent:0};
  const http=httpCounter(async(url,o)=>{calls.push(url);await tick(30);if(o?.signal?.aborted)throw o.signal.reason;return new Response('ok')});
  const mailer=guardMailer({send:async()=>{state.sent++}},http.guard);
  const stages={},{stage,unsettled}=stageRunner({http,stages,graceMs:2000});
  const r=await stage('crawlish',true,async()=>{for(let i=0;i<1000;i++){await http.fetch(`https://p.example/${i}`);state.pages++;await mailer.send({})}},'',{until:Date.now()});
  assert.equal(r,null);assert.equal(stages.crawlish.ok,false);assert.equal(stages.crawlish.cancelled,true);assert.equal(stages.crawlish.unsettled,undefined);
  assert.equal(unsettled.size,0,'the work settled within its grace period');
  const snapshot={calls:calls.length,...state};
  await tick(300);
  assert.deepEqual({calls:calls.length,...state},snapshot,'no late request, send or mutation after the stage was stopped');
  assert.ok(snapshot.calls<1000);
});
test('a request in flight when the stage is stopped is aborted (the signal reaches fetch)',async()=>{
  let seen=null;
  const http=httpCounter((url,o)=>new Promise((res,rej)=>{seen=o?.signal;o?.signal?.addEventListener('abort',()=>rej(o.signal.reason))}));
  const stages={},{stage}=stageRunner({http,stages,graceMs:2000});
  await stage('hang',true,()=>http.fetch('https://slow.example/'),'',{until:Date.now()});
  assert.equal(seen?.aborted,true);assert.equal(stages.hang.cancelled,true);
});
test('a stage that ignores cancellation is held as unsettled: delivery waits, and the runner reports it',async()=>{
  const http=httpCounter(async()=>new Response('ok'));
  const stages={},logs=[],{stage,unsettled}=stageRunner({http,stages,log:m=>logs.push(m),graceMs:50});
  let release;const stuck=new Promise(r=>{release=r});
  await stage('stubborn',true,()=>stuck,'',{until:Date.now()});
  assert.equal(stages.stubborn.unsettled,true);assert.equal(unsettled.size,1);assert.match(logs.join('\n'),/nothing is delivered for the rest of this cycle/);
  release();await tick(10);
  assert.equal(unsettled.size,0,'it leaves the set once it settles');
});
test('guardMailer: after cancellation no email, draft, verification or IMAP read starts; data and missing methods read through',async()=>{
  const http=httpCounter(async()=>new Response('ok'));const ac=new AbortController();
  const raw={sent:[],send:async m=>{raw.sent.push(m)},authorizeRecipient:async()=>({ok:true}),imap:{sentRecipients:async()=>[]},fromAddress:'me@x.example'};
  const m=guardMailer(raw,http.guard);
  assert.equal(m.fromAddress,'me@x.example');assert.equal(m.draft,undefined);assert.equal(typeof m.imap.recentHeaders,'undefined');
  await http.run('s',async()=>{await m.send(1);ac.abort();
    await assert.rejects(m.send(2),StageCancelled);await assert.rejects(m.authorizeRecipient({}),StageCancelled);await assert.rejects(m.imap.sentRecipients(),StageCancelled);
    await assert.rejects(http.fetch('https://x.example/'),StageCancelled)},ac.signal);
  assert.deepEqual(raw.sent,[1]);
  assert.deepEqual(await m.imap.sentRecipients(),[],'outside a cancelled stage the call goes through');
});

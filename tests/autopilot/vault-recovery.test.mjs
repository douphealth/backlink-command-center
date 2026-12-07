// Automatic vault unlock (public/vault-recovery.js, scripts/autopilot/vault-bootstrap.mjs, .github/workflows/vault-bootstrap.yml).
// Real cryptography end to end: the browser side is WebCrypto (Node's), the workflow side is the real wrapKeys, the vault is a
// real sealed vault opened by the dashboard's own reader. Only GitHub's REST API is a fake, injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRecovery,requestStore,trustedRun,openEnvelope,REPO,REPO_ID,OWNER_ID,WORKFLOW_PATH,RUN_TITLE,ENVELOPE_TITLE,FAIL_BACKOFF} from '../../public/vault-recovery.js';
import {wrapKeys,ownerRequest,WORKFLOW_REF} from '../../scripts/autopilot/vault-bootstrap.mjs';
import {sealJson} from '../../scripts/autopilot/vault.mjs';
import {openVault} from '../../public/vault-open.js';
import {createKeystore} from '../../public/keystore.js';

const KEY='recovery-test-vault-key-0123456789',NEXT='recovery-test-next-key-9876543210',OTHER='someone-elses-vault-key-000000';
const VAULT={v:1,prospects:{p1:{id:'p1',domain:'kept.example',status:'sent',history:[{type:'initial'}]}},suppression:{'x@kept.example':{reason:'opt_out'}}};
const boxWith=async k=>JSON.parse(JSON.stringify(await sealJson(JSON.stringify(VAULT),k)));
const OWNER={id:OWNER_ID,login:'douphealth'},REPOSITORY={id:REPO_ID,full_name:REPO,owner:{id:OWNER_ID,login:'douphealth'}};
const err=(status,message='x',extra={})=>Object.assign(Error(message),{status,...extra});

/** A fake GitHub: /user, the repository, the dispatch, the run list, the jobs, the annotations (made by the real wrapKeys). */
function fakeGitHub({me=OWNER,repo=REPOSITORY,keys=[KEY],conclusion='success',neverCompletes=false,runPatch={},userStatus=0,dispatchStatus=0,
  annotation=null,annotationsAuthDenied=false,clock}={}){
  const g={runs:[],dispatches:0,deleted:[],calls:[],writes:[]};
  g.api=async(path,{method='GET',body,auth=true}={})=>{
    g.calls.push(`${method} ${path}${auth?'':' (anonymous)'}`);
    if(method!=='GET'&&!/\/dispatches$|\/actions\/runs\/\d+$/.test(path))g.writes.push(`${method} ${path}`);
    if(path==='/user'){if(userStatus)throw err(userStatus);return me}
    if(path==='/repos/'+REPO)return repo;
    if(path===`/repos/${REPO}/actions/workflows/vault-bootstrap.yml`)return {id:55,path:WORKFLOW_PATH,state:'active'};
    if(path.endsWith('/actions/workflows/vault-bootstrap.yml/dispatches')&&method==='POST'){
      if(dispatchStatus)throw err(dispatchStatus,'refused',{permission:dispatchStatus===403});
      g.dispatches++;const id=7000+g.dispatches;
      g.runs.push({id,inputs:body.inputs,polls:0,run:{id,workflow_id:55,display_title:RUN_TITLE+body.inputs.nonce,path:WORKFLOW_PATH,head_branch:'main',event:'workflow_dispatch',
        repository:{id:REPO_ID,full_name:REPO},actor:{id:OWNER_ID},triggering_actor:{id:OWNER_ID},created_at:new Date(clock.now()).toISOString(),status:'queued',conclusion:null,...runPatch}});
      return {}}
    if(/\/actions\/workflows\/vault-bootstrap\.yml\/runs\?/.test(path)){
      for(const r of g.runs){r.polls++;if(r.polls>=2&&!neverCompletes)Object.assign(r.run,{status:'completed',conclusion})}
      return {workflow_runs:g.runs.map(r=>({...r.run}))}}
    const jobs=path.match(/\/actions\/runs\/(\d+)\/jobs$/);
    if(jobs){const id=Number(jobs[1]);return {jobs:[{name:'envelope',run_id:id,conclusion,check_run_url:`https://api.github.com/repos/${REPO}/check-runs/${id+50000}`}]}}
    const notes=path.match(/\/check-runs\/(\d+)\/annotations$/);
    if(notes){if(annotationsAuthDenied&&auth)throw err(403,'Resource not accessible by personal access token',{permission:true});
      const r=g.runs.find(x=>x.id+50000===Number(notes[1]));
      const message=wrapKeys(r.inputs.public_key,r.inputs.nonce,keys,{runId:r.id,now:new Date(clock.now())});
      return [{title:ENVELOPE_TITLE,annotation_level:'notice',message:annotation?annotation(message,r):message}]}
    const del=path.match(/\/actions\/runs\/(\d+)$/);if(del&&method==='DELETE'){g.deleted.push(Number(del[1]));return {}}
    throw err(404,'Not Found');
  };
  return g;
}
const clockAt=(t=Date.parse('2026-12-07T12:00:00Z'))=>({t,now(){return this.t},sleep(ms){this.t+=ms;return Promise.resolve()}});
/** Web Locks with ifAvailable, shared by the "tabs" of one test. */
function fakeLocks(){const held=new Map();
  return {request:async(name,opts,fn)=>{if(typeof opts==='function'){fn=opts;opts={}}
    if(held.has(name)){if(opts.ifAvailable)return fn(null);await held.get(name)}
    let done;held.set(name,new Promise(r=>{done=r}));try{return await fn({name})}finally{held.delete(name);done()}}}}
function setup(over={},{box,store=requestStore(null),locks=fakeLocks(),keystore=createKeystore({backend:null})}={}){
  const clock=over.clock||clockAt(),gh=fakeGitHub({clock,...over});
  const states=[];
  const r=createRecovery({api:gh.api,hasToken:()=>over.noToken?false:true,keystore,fetchBox:async()=>box,openVault,store,locks,
    now:()=>clock.now(),sleep:ms=>clock.sleep(ms),onChange:s=>states.push(s.state),pollEvery:4000});
  return {r,gh,keystore,store,states,clock};
}

test('authorized owner: the vault unlocks without the key typed; the key opens the vault; request forgotten; run deleted',async()=>{
  const box=await boxWith(KEY),{r,gh,keystore,store,states}=setup({},{box});
  assert.equal(await r.start(),true);
  assert.equal(r.state.state,'unlocked');assert.deepEqual(states.slice(0,2),['authenticating','recovering']);
  assert.ok(await keystore.matches(KEY),'the keystore holds the vault key (non-extractable, like a pasted key)');
  assert.equal(keystore.passphrase(),KEY,'Copy vault key works in this tab');
  assert.equal((await openVault(box,(await keystore.keys()))).prospects.p1.domain,'kept.example');
  assert.equal(gh.dispatches,1);assert.deepEqual(gh.deleted,[7001]);assert.equal(await store.get(),null);
  const d=gh.runs[0].inputs;assert.match(d.nonce,/^[a-f0-9]{32}$/);assert.ok(d.public_key.length<1024);
  assert.deepEqual(gh.writes,[],'no secret, variable or file is written: existing data and keys stay as they are');
});

test('unauthorized user, wrong repository, no token, expired or revoked token: nothing is requested, nothing unlocked',async()=>{
  const box=await boxWith(KEY);
  for(const [over,state,re] of [
    [{me:{id:999,login:'mallory'}},'not_owner',/mallory, not the repository owner/],
    [{repo:{...REPOSITORY,id:1}},'failed',/not the expected repository/],
    [{repo:{...REPOSITORY,owner:{id:999}}},'failed',/not the expected repository/],
    [{noToken:true},'auth_required',/Authentication required/],
    [{userStatus:401},'auth_required',/expired or revoked/],
  ]){
    const {r,gh,keystore}=setup(over,{box});
    assert.equal(await r.start({manual:true}),false);assert.equal(r.state.state,state,JSON.stringify(over));assert.match(r.state.message,re);
    assert.equal(gh.dispatches,0);assert.equal(await keystore.keys(),null);
  }
  // A token that may not start workflows: authentication is asked for, the request is dropped.
  const {r,gh,store}=setup({dispatchStatus:403},{box});await r.start({manual:true});
  assert.equal(r.state.state,'auth_required');assert.match(r.state.message,/Actions: read and write/);assert.equal(gh.dispatches,0);assert.equal(await store.get(),null);
});

test('wrong workflow, branch, event, actor or repository on the answering run: rejected before anything is read',async()=>{
  const box=await boxWith(KEY);
  for(const runPatch of [{path:'.github/workflows/evil.yml'},{head_branch:'feature'},{event:'push'},{actor:{id:999}},{triggering_actor:{id:999}},
    {repository:{id:REPO_ID,full_name:'mallory/backlink-command-center'}},{workflow_id:56},{repository:{id:42,full_name:REPO}},{created_at:'2026-12-07T11:00:00Z'}]){
    const {r,gh,keystore}=setup({runPatch},{box});
    assert.equal(await r.start({manual:true}),false);assert.equal(r.state.state,'failed',JSON.stringify(runPatch));
    assert.match(r.state.message,/did not pass the ownership checks/);
    assert.ok(!gh.calls.some(c=>/\/jobs$|annotations/.test(c)),'no answer is read');assert.equal(await keystore.keys(),null);
  }
  // The workflow skipped its job (its own owner check): reported as not the owner.
  const {r}=setup({conclusion:'skipped'},{box});await r.start({manual:true});assert.equal(r.state.state,'not_owner');
});

test('tampered or foreign envelope, replay, expired answer: integrity checks fail closed',async()=>{
  const box=await boxWith(KEY);
  const flip=m=>{const j=JSON.parse(Buffer.from(m,'base64url'));const ct=Buffer.from(j.ct,'base64');ct[3]^=1;j.ct=ct.toString('base64');return Buffer.from(JSON.stringify(j)).toString('base64url')};
  const rebind=m=>{const j=JSON.parse(Buffer.from(m,'base64url'));j.run_id='1';return Buffer.from(JSON.stringify(j)).toString('base64url')};
  for(const [annotation,re] of [[flip,/integrity check/],[rebind,/does not belong to this request/],[()=>'not base64!',/not readable/]]){
    const {r,keystore,store}=setup({annotation},{box});
    assert.equal(await r.start({manual:true}),false);assert.match(r.state.message,re);assert.equal(await keystore.keys(),null);
    assert.equal(await store.get(),null,'the request is used once');
  }
  // Replay: an envelope made for an earlier request (another nonce and key pair) cannot be opened by the next request.
  let first=null;
  const {r,keystore}=setup({annotation:(m,run)=>{first??=m;return first}},{box});
  const {r:r1}=setup({annotation:(m)=>{first=m;return m}},{box});await r1.start({manual:true});
  assert.equal(await r.start({manual:true}),false);assert.equal(r.state.state,'failed');assert.equal(await keystore.keys(),null);
  // An answer older than 15 minutes is refused even with every binding right.
  const clock=clockAt(),{r:old}=setup({clock,annotation:(m,run)=>wrapKeys(run.inputs.public_key,run.inputs.nonce,[KEY],{runId:run.id,now:new Date(clock.now()-20*60e3)})},{box});
  assert.equal(await old.start({manual:true}),false);assert.match(old.state.message,/expired/);
});

test('wrong key: an envelope whose key does not open the published vault is never accepted',async()=>{
  const box=await boxWith(KEY),{r,keystore,gh}=setup({keys:[OTHER]},{box});
  assert.equal(await r.start({manual:true}),false);assert.match(r.state.message,/does not open the published vault/);
  assert.equal(await keystore.keys(),null);assert.deepEqual(gh.deleted,[],'the run is kept for inspection');
});

test('key rotation: with LINKFORGE_DATA_KEY_NEXT both keys come back and the one that opens the vault is used; nothing is rotated',async()=>{
  for(const sealed of [KEY,NEXT]){
    const box=await boxWith(sealed),{r,keystore,gh}=setup({keys:[KEY,NEXT]},{box});
    assert.equal(await r.start({manual:true}),true);assert.ok(await keystore.matches(sealed),`sealed with ${sealed===KEY?'the current':'the next'} key`);
    assert.deepEqual(gh.writes,[]);
  }
});

test('workflow failure and timeout: bounded, reported, retried only by hand within 30 minutes',async()=>{
  const box=await boxWith(KEY);
  const {r:f}=setup({conclusion:'failure'},{box});await f.start({manual:true});assert.equal(f.state.state,'failed');assert.match(f.state.message,/ended with "failure"/);
  const clock=clockAt(),{r,gh}=setup({neverCompletes:true,clock},{box});
  const t0=clock.now();assert.equal(await r.start({manual:true}),false);
  assert.match(r.state.message,/did not finish the vault access run in time/);assert.ok(clock.now()-t0<=7*60e3,'polling stops after six minutes');
  const polls=gh.calls.filter(c=>c.includes('/runs?')).length;assert.ok(polls>=10&&polls<=100,`bounded polling (${polls})`);
  assert.equal(await r.start(),false,'not by itself within 30 minutes of a failure');assert.equal(gh.dispatches,1);
  clock.t+=FAIL_BACKOFF+1;assert.ok(!r.recentFailure());
});

test('browser refresh mid-recovery resumes the same request; the unlocked key survives a refresh (persistent keystore)',async()=>{
  const box=await boxWith(KEY),store=requestStore(null),clock=clockAt();
  // Tab 1 dispatches and is closed before the answer (the run never completes for it).
  const a={gh:fakeGitHub({neverCompletes:true,clock})};
  // Its page goes away while it waits: its poll never wakes again.
  createRecovery({api:a.gh.api,hasToken:()=>true,keystore:createKeystore({backend:null}),fetchBox:async()=>box,openVault,store,locks:fakeLocks(),
    now:()=>clock.now(),sleep:()=>new Promise(()=>{})}).start({manual:true});
  for(let i=0;i<500&&!(await store.get())?.dispatched;i++)await new Promise(r=>setTimeout(r,10)); // RSA key generation takes real time
  const pending=await store.get();assert.ok(pending?.dispatched,'the request is stored with its private key');
  assert.equal(pending.privateKey.extractable,false,'the private key cannot be exported');
  // The reloaded page (a new controller on the same store) answers that request: no second dispatch.
  const gh=fakeGitHub({clock});gh.runs=a.gh.runs;gh.dispatches=a.gh.dispatches;for(const x of gh.runs)x.polls=1;
  const ks=createKeystore({backend:null});
  const b=createRecovery({api:gh.api,hasToken:()=>true,keystore:ks,fetchBox:async()=>box,openVault,store,locks:fakeLocks(),now:()=>clock.now(),sleep:ms=>clock.sleep(ms)});
  assert.equal(await b.start({manual:true}),true);assert.equal(gh.dispatches,1);assert.ok(await ks.matches(KEY));
});

test('several tabs at once: one request, one dispatch; the other tab waits for it',async()=>{
  const box=await boxWith(KEY),store=requestStore(null),locks=fakeLocks(),keystore=createKeystore({backend:null}),clock=clockAt();
  const gh=fakeGitHub({clock});
  const mk=()=>createRecovery({api:gh.api,hasToken:()=>true,keystore,fetchBox:async()=>box,openVault,store,locks,now:()=>clock.now(),sleep:ms=>clock.sleep(ms)});
  const t1=mk(),t2=mk();
  const [x,y]=await Promise.all([t1.start({manual:true}),t2.start({manual:true})]);
  assert.equal(gh.dispatches,1,'one dispatch');assert.deepEqual([x,y],[true,true],'the waiting tab reports the unlock too');
  assert.ok(await keystore.matches(KEY));
  assert.equal(t1.start({manual:true})!==t1.start({manual:true}),false,'one run per tab at a time');
});

test('annotations are read anonymously when the token may not read checks (public repository)',async()=>{
  const box=await boxWith(KEY),{r,gh}=setup({annotationsAuthDenied:true},{box});
  assert.equal(await r.start({manual:true}),true);assert.ok(gh.calls.some(c=>c.endsWith('annotations (anonymous)')));
});

test('openEnvelope and trustedRun on their own',async()=>{
  const pair=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['decrypt','encrypt']);
  const spki=Buffer.from(await crypto.subtle.exportKey('spki',pair.publicKey)).toString('base64'),nonce='ab'.repeat(16),now=Date.now();
  const m=wrapKeys(spki,nonce,[KEY],{runId:55,now:new Date(now)});
  assert.deepEqual(await openEnvelope(m,{privateKey:pair.privateKey,nonce,runId:55,startedAt:now-1000,now}),[KEY]);
  await assert.rejects(openEnvelope(m,{privateKey:pair.privateKey,nonce:'cd'.repeat(16),runId:55,startedAt:now,now}),/does not belong/);
  await assert.rejects(openEnvelope(m,{privateKey:pair.privateKey,nonce,runId:56,startedAt:now,now}),/does not belong/);
  const run={id:55,workflow_id:55,display_title:RUN_TITLE+nonce,path:WORKFLOW_PATH,head_branch:'main',event:'workflow_dispatch',repository:{id:REPO_ID,full_name:REPO},actor:{id:OWNER_ID},triggering_actor:{id:OWNER_ID},created_at:new Date(now).toISOString()};
  assert.ok(trustedRun(run,{nonce,startedAt:now,workflowId:55}));assert.ok(trustedRun({...run,path:WORKFLOW_PATH+'@main'},{nonce,startedAt:now,workflowId:55}));
  assert.ok(!trustedRun({...run,display_title:RUN_TITLE+'x'},{nonce,startedAt:now,workflowId:55}));assert.ok(!trustedRun(run,{nonce,startedAt:now}),'no workflow id: refused');
  assert.ok(!trustedRun({...run,path:WORKFLOW_PATH+'@dev'},{nonce,startedAt:now,workflowId:55}));
});

test('workflow script: only the owner\'s dispatch of this workflow on main; inputs validated; no plaintext output',()=>{
  const ok={GITHUB_REPOSITORY:REPO,GITHUB_REPOSITORY_ID:String(REPO_ID),GITHUB_REPOSITORY_OWNER_ID:String(OWNER_ID),GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',
    GITHUB_WORKFLOW_REF:WORKFLOW_REF,GITHUB_ACTOR_ID:String(OWNER_ID),GITHUB_ACTOR:'douphealth',GITHUB_TRIGGERING_ACTOR:'douphealth',GITHUB_RUN_ID:'123'};
  assert.equal(ownerRequest(ok),true);
  for(const [k,v] of [['GITHUB_REPOSITORY','mallory/x'],['GITHUB_REPOSITORY_ID','1'],['GITHUB_REPOSITORY_OWNER_ID','1'],['GITHUB_REF','refs/heads/dev'],['GITHUB_EVENT_NAME','push'],
    ['GITHUB_WORKFLOW_REF',WORKFLOW_REF.replace('main','dev')],['GITHUB_ACTOR_ID','1'],['GITHUB_ACTOR','mallory'],['GITHUB_TRIGGERING_ACTOR','mallory'],['GITHUB_RUN_ID','x']])
    assert.equal(ownerRequest({...ok,[k]:v}),false,k);
  assert.throws(()=>wrapKeys('AAAA','ab'.repeat(16),[KEY],{runId:1}),/Invalid public key|Invalid request|DECODER|asn1|error/i);
  assert.throws(()=>wrapKeys('AAAA','not-a-nonce',[KEY],{runId:1}),/Invalid request/);
  const wf=readFileSync(new URL('../../.github/workflows/vault-bootstrap.yml',import.meta.url),'utf8');
  assert.doesNotMatch(wf,/^\s*-?\s*uses:/m,'no third-party action');
  assert.match(wf,/^permissions:\n  contents: none$/m);assert.match(wf,/    permissions:\n      contents: none/);
  assert.match(wf,/github\.ref == 'refs\/heads\/main'/);assert.match(wf,/github\.actor_id == '258463698'/);assert.match(wf,/github\.triggering_actor == 'douphealth'/);
  assert.doesNotMatch(wf,/run:[^\n]*\$\{\{\s*(?:inputs|secrets)\./,'inputs and secrets only through env, never in a shell line');
  assert.equal((wf.match(/secrets\./g)||[]).length,2,'only the two vault keys');
  const script=readFileSync(new URL('../../scripts/autopilot/vault-bootstrap.mjs',import.meta.url),'utf8');
  assert.equal((script.match(/console\.(log|error)/g)||[]).length,2);assert.doesNotMatch(script,/writeFileSync|LINKFORGE_DATA_KEY[^_N]*\)\s*\)/);
});

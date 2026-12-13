// Remote control end to end: the dashboard dispatches autopilot.yml with owner_actions (github-control.js), the workflow
// treats such a run as due and hands the input to the cycle through the environment, and run.mjs applies it right after the
// vault opens and publishes counts plus our paused domains only. No network: fetch, Gmail and the clock are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
import {sealJson} from '../../scripts/autopilot/vault.mjs';
import {ownerActionToken} from '../../scripts/autopilot/owner-actions.mjs';
import {QUALIFY_VERSION,CONTACT_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const H=36e5,DAY=864e5,iso=ms=>new Date(ms).toISOString();
const YML=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
function stepScript(name){
  const lines=YML.split('\n');let i=lines.findIndex(l=>l.trim()==='- name: '+name);assert.ok(i>=0,name);
  while(!/^\s+run: \|\s*$/.test(lines[i]))i++;
  const ind=lines[i].match(/^\s*/)[0].length,body=[];
  for(i++;i<lines.length;i++){const l=lines[i];if(l.trim()&&l.match(/^\s*/)[0].length<=ind)break;body.push(l)}
  const cut=Math.min(...body.filter(l=>l.trim()).map(l=>l.match(/^\s*/)[0].length));
  return body.map(l=>l.slice(cut)).join('\n');
}
/** The env block of a named step, as {NAME: expression}. */
function stepEnv(name){
  const lines=YML.split('\n');let i=lines.findIndex(l=>l.trim()==='- name: '+name);assert.ok(i>=0,name);
  while(!/^\s+env:\s*$/.test(lines[i]))i++;
  const ind=lines[i].match(/^\s*/)[0].length,out={};
  for(i++;i<lines.length;i++){const l=lines[i];if(!l.trim()||l.trim().startsWith('#'))continue;if(l.match(/^\s*/)[0].length<=ind)break;const m=l.match(/^\s*([A-Z_]+):\s*(.*)$/);if(m)out[m[1]]=m[2]}
  return out;
}
const noBash=spawnSync('bash',['-c','exit 0']).status!==0&&'bash is not available';

test('workflow: an owner_actions input exists, reaches the due check and the cycle only through the environment',()=>{
  assert.match(YML,/workflow_dispatch:\n\s+inputs:[\s\S]*?\n\s+owner_actions:\n\s+description: '[^'\n]*'\n\s+type: string\n\s+default: ''/);
  assert.equal(stepEnv('Is a cycle due?').OWNER_ACTIONS,'${{ inputs.owner_actions }}');
  assert.equal(stepEnv('Run Autopilot cycle').OWNER_ACTIONS,'${{ inputs.owner_actions }}');
  // Never interpolated into a script (that would let the input run as code).
  for(const name of ['Is a cycle due?','Run Autopilot cycle','Guard against leaking private data','Commit results (data only, no Pages rebuild)'])
    assert.doesNotMatch(stepScript(name),/inputs\.owner_actions|github\.event\.inputs/,name);
});

test('"Is a cycle due?": a run with owner actions is always due; without them the old rules hold',{skip:noBash},()=>{
  const script=stepScript('Is a cycle due?'),dir=mkdtempSync(join(tmpdir(),'due-owner-'));
  writeFileSync(join(dir,'clock.cjs'),"const T=Date.parse(process.env.FAKE_NOW),R=Date;globalThis.Date=class extends R{constructor(...a){super(...(a.length?a:[T]))}static now(){return T}};");
  mkdirSync(join(dir,'public/data'),{recursive:true});
  const due=(now,{ago=2.5,event='workflow_dispatch',owner='',send_readiness}={})=>{
    writeFileSync(join(dir,'public/data/autopilot.json'),JSON.stringify({generated_at:iso(Date.parse(now)-ago*H),sender:{saturday:true},send_readiness}));
    writeFileSync(join(dir,'out'),'');
    const r=spawnSync('bash',['-e','-c',script],{cwd:dir,encoding:'utf8',env:{PATH:`${dirname(process.execPath)}:/usr/bin:/bin`,GITHUB_OUTPUT:join(dir,'out'),
      WORKFLOW_STATE:'active',EVENT:event,DRY_RUN:'0',MIN_HOURS:'5',REF:'refs/heads/main',OWNER_ACTIONS:owner,FAKE_NOW:now,NODE_OPTIONS:`--require ${join(dir,'clock.cjs')}`}});
    assert.equal(r.status,0,r.stderr);return {out:readFileSync(join(dir,'out'),'utf8').trim(),log:r.stdout};
  };
  const acts=JSON.stringify([{id:'abc123',a:'skip'},{site:SITES[0].domain,a:'pause_site'}]);
  try{
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.05}).out,'due=false','a dispatched run within 10 minutes of a cycle is normally a duplicate');
    const d=due('2026-11-29T10:00:00Z',{ago:0.05,owner:acts});
    assert.equal(d.out,'due=true','with owner actions it is always due, even minutes after a cycle on a Sunday');
    assert.match(d.log,/owner actions: 2; due: true/);assert.doesNotMatch(d.log,/abc123|pause_site|skip/,'only the count is logged');
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.05,owner:'[]'}).out,'due=false','an empty list is no action');
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.05,owner:'garbage'}).out,'due=false','unreadable input is no action');
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.05,owner:'{"a":"skip"}'}).out,'due=false');
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.5}).out,'due=true','a started run after 10 minutes, as before');
    const blocked={effective:'blocked',blockers:[{code:'postal_address_missing'}]};
    assert.equal(due('2026-11-30T12:00:00Z',{ago:2.5,event:'schedule',send_readiness:blocked}).out,'due=false','owner block suppresses busy window');
    assert.equal(due('2026-11-30T12:00:00Z',{ago:5,event:'schedule',send_readiness:blocked}).out,'due=true','keepalive remains');
    assert.equal(due('2026-11-30T12:00:00Z',{ago:2.5,event:'schedule',send_readiness:{effective:'blocked',blockers:[{code:'sent_check_incomplete'}]}}).out,'due=true','self-clearing blocker keeps busy window');
    // A schedule event has no inputs; the stray variable never forces it.
    assert.equal(due('2026-11-29T10:00:00Z',{ago:1,event:'schedule',owner:acts}).out,'due=false');
    // A quote or a backtick in the input cannot break out of the script: it is data in the environment.
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.05,owner:'[{"id":"a\\"; process.exit(3); //","a":"skip"}]'}).out,'due=true');
    assert.equal(due('2026-11-29T10:00:00Z',{ago:0.05,owner:"[{\"id\":\"$(touch pwned)`touch pwned`\",\"a\":\"skip\"}]"}).out,'due=true');
    assert.throws(()=>readFileSync(join(dir,'pwned')),'no shell expansion of the input');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

// ---- github-control.js: ownerActions dispatches autopilot.yml with the list (mock fetch) ----
const mem=new Map();
globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
const control=await import('../../public/github-control.js');
function mockGitHub({wf='active'}={}){
  const calls=[],state={wf};
  globalThis.fetch=async(url,init={})=>{
    const path=new URL(url).pathname,method=init.method||'GET';calls.push({method,path,body:init.body?JSON.parse(init.body):null,auth:init.headers?.Authorization});
    const json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});
    if(init.headers?.Authorization!=='Bearer tok'&&method!=='GET')return json({message:'Bad credentials'},401);
    if(path.endsWith('/workflows/autopilot.yml'))return json({state:state.wf});
    if(path.endsWith('/workflows/autopilot.yml/runs'))return json({workflow_runs:[]});
    if(path.endsWith('/enable')){state.wf='active';return new Response(null,{status:204})}
    if(path.endsWith('/dispatches'))return new Response(null,{status:204});
    return json({message:'unexpected '+path},500);
  };
  return {calls,state};
}

const KEYV='vault-key-for-remote-tests-0123';
test('ownerActions dispatches autopilot.yml on main with keyed tokens and our domains only, and never switches a stopped Autopilot on',async()=>{
  const {ownerActionToken,ownerInputDigest}=await import('../../scripts/autopilot/owner-actions.mjs');
  const gh=mockGitHub();control.token.set('tok');
  const list=[{id:'k3y5z8q',a:'skip',at:'2026-11-30T10:00:00Z'},{id:'k3y5z8q',a:'skip',at:'2026-11-30T10:00:00Z'},{site:SITES[0].domain,a:'pause_site'},{id:'abc',a:'decided',email:'ed@pub.example',domain:'pub.example'}];
  const r=await control.ownerActions(list,{key:KEYV});
  assert.equal(r.count,3);assert.ok(Date.parse(r.at)>0);
  assert.ok(!gh.calls.some(c=>c.path.endsWith('/enable')),'an active workflow is not re-enabled');
  const d=gh.calls.find(c=>c.path.endsWith('/dispatches'));
  assert.equal(d.method,'POST');assert.equal(d.path,'/repos/douphealth/backlink-command-center/actions/workflows/autopilot.yml/dispatches');assert.equal(d.auth,'Bearer tok');
  assert.equal(d.body.ref,'main');assert.deepEqual(Object.keys(d.body.inputs),['owner_actions']);
  // The input is public (Actions UI, run log): a prospect is a token keyed with the vault key, never its recomputable id (P1, S6).
  const input=d.body.inputs.owner_actions;
  assert.deepEqual(JSON.parse(input),[{t:ownerActionToken(KEYV,'k3y5z8q'),a:'skip',at:'2026-11-30T10:00:00.000Z'},{site:SITES[0].domain,a:'pause_site'},{t:ownerActionToken(KEYV,'abc'),a:'decided'}]);
  assert.doesNotMatch(input,/@|pub\.example|k3y5z8q|"id"/);
  assert.equal(r.digest,ownerInputDigest(input),'the digest the run publishes for this exact input');
  // A prospect action without the vault key is refused before anything is sent.
  const nokey=mockGitHub();await assert.rejects(control.ownerActions([{id:'abc',a:'decided'}]),/Unlock the vault/);assert.equal(nokey.calls.length,0);
  // Stopped (■ Stop disabled the workflow): nothing is enabled or dispatched; the caller keeps the actions for ▶ Run (S3, P2, UX-1).
  const stopped=mockGitHub({wf:'disabled_manually'});
  await assert.rejects(control.ownerActions([{site:SITES[0].domain,a:'pause_site'}],{key:KEYV}),e=>e.stopped===true&&/stopped/.test(e.message));
  assert.ok(!stopped.calls.some(c=>c.method!=='GET'),'only reads: no PUT /enable, no POST /dispatches');assert.equal(stopped.state.wf,'disabled_manually');
  // GitHub's state unknown: nothing is dispatched either.
  globalThis.fetch=async()=>{throw Error('offline')};
  await assert.rejects(control.ownerActions([{site:SITES[0].domain,a:'pause_site'}],{key:KEYV}),e=>e.unknown===true);
  // ▶ Run switches the schedule back on and carries the kept actions; a prospect action without the key stays behind.
  const run=mockGitHub({wf:'disabled_manually'});
  const rr=await control.run({pending:[{site:SITES[0].domain,a:'pause_site'},{id:'abc',a:'link_placed'}],key:'',enable:true});
  const en=run.calls.findIndex(c=>c.path.endsWith('/enable')),dp=run.calls.findIndex(c=>c.path.endsWith('/dispatches'));
  assert.ok(en>=0&&dp>en);assert.deepEqual(JSON.parse(run.calls[dp].body.inputs.owner_actions),[{site:SITES[0].domain,a:'pause_site'}]);
  assert.equal(rr.count,1);assert.deepEqual(rr.sent,[{site:SITES[0].domain,a:'pause_site'}]);
  const plain=mockGitHub();await control.run();assert.deepEqual(plain.calls.find(c=>c.path.endsWith('/dispatches')).body,{ref:'main'},'a plain Run carries no input');
});

test('ownerActions refuses a bad list before calling GitHub',async()=>{
  const gh=mockGitHub();control.token.set('tok');
  for(const bad of [[],null,'[{"id":"a","a":"skip"}]',[{id:'a',a:'delete'}],[{id:'a b',a:'skip'}],[{site:'https://pub.example/x',a:'pause_site'}],[{site:'pub.example',a:'skip'}],
    Array.from({length:51},(_,i)=>({id:'p'+i,a:'decided'}))])
    await assert.rejects(control.ownerActions(bad,{key:KEYV}),/Nothing to send|not one Autopilot knows|At most 50/);
  assert.equal(gh.calls.length,0);
  // GitHub's own refusal comes back as the usual clear message.
  globalThis.fetch=async(url,init={})=>new URL(url).pathname.endsWith('/dispatches')?new Response(JSON.stringify({message:'Resource not accessible by personal access token'}),{status:403,headers:{'content-type':'application/json'}})
    :new Response(JSON.stringify({state:'active',workflow_runs:[]}),{status:200,headers:{'content-type':'application/json'}});
  await assert.rejects(control.ownerActions([{id:'a',a:'skip'}],{key:KEYV}),/missing a permission/);
});

// ---- run.mjs: applied right after the vault opens, before any stage; public output is counts and our own domains ----
const KEY='remote-control-test-key-'.repeat(2),SITE=SITES[0].domain,SITE2=SITES[1].domain;
const resp=(body,{status=200,type='text/html; charset=utf-8'}={})=>new Response(body,{status,headers:{'content-type':type}});
const web=async url=>{const u=new URL(url);
  if(u.hostname.endsWith('.example')&&u.pathname==='/contact/')return resp('<html><body><h1>Contact</h1><form method="post"><input name="email"><textarea name="message"></textarea></form></body></html>');
  if(u.hostname===SITE&&u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${SITE}/shoe-finder/</loc></url></urlset>`,{type:'application/xml'});
  if(u.hostname===SITE&&u.pathname==='/shoe-finder/')return resp(`<!doctype html><html><head><title>Shoe Finder</title></head><body><main><h1>Shoe Finder</h1><p>${'Find running shoes that fit your gait and mileage. '.repeat(120)}</p></main></body></html>`);
  if(u.pathname==='/sitemap.xml')return resp('<urlset></urlset>',{type:'application/xml'});
  return resp('',{status:404})};
const gmail=()=>({drafts:[],check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('nothing may be sent in this test')},draft:async function(raw){this.drafts.push(raw)},
  imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}});
const formProspect=(id,o={})=>({id,site:SITE,domain:`${id}pub.example`,page_url:`https://${id}pub.example/guide/`,title:'Running shoes for beginners',status:'contact_form',contact_form:`https://${id}pub.example/contact/`,
  qv:QUALIFY_VERSION,contact_v:CONTACT_VERSION,contact_checked_at:iso(Date.now()),broken_checked_at:iso(Date.now()),score:70,asset_url:`https://${SITE}/shoe-finder/`,asset_title:'Shoe Finder',found_at:iso(Date.now()-2*DAY),history:[],...o});

test('a cycle applies owner actions before any stage and publishes counts plus our paused domains only',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-remote-'));
  try{
    const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
    const prospects={f1:formProspect('f1'),f2:formProspect('f2'),wait:formProspect('wait',{status:'positive',needs_owner:true,awaiting_us:true,condition:'paid'})};
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify({v:1,created_at:iso(Date.now()-30*DAY),prospects,domains:{},suppression:{},contacted:{},queries:{},ledger:[]}),KEY)));
    const env={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'draft',
      OWNER_ACTIONS:JSON.stringify([{site:SITE,a:'pause_site'},{t:ownerActionToken(KEY,'wait'),a:'decided'},{t:ownerActionToken(KEY,'f2'),a:'skip'},{t:ownerActionToken(KEY,'nobody'),a:'skip'},{site:'f1pub.example',a:'pause_site'}])};
    const c=await runAutopilot({env,argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.deepEqual(c.summary.owner_actions.applied,3);assert.equal(c.summary.owner_actions.rejected,2);
    assert.deepEqual(c.summary.owner_actions.rejected_by,{unknown_id:1,unknown_site:1});assert.ok(Date.parse(c.summary.owner_actions.at)>0);
    assert.deepEqual(c.summary.paused_sites,[SITE]);
    // Applied before the forms stage: the paused site prepares nothing, the skipped publisher is out, the decision is recorded.
    assert.equal(c.summary.stages.forms.ok,true);assert.equal(c.summary.stages.forms.result.prepared,0);assert.equal(c.summary.stages.forms.result.skipped_by?.site_paused,1);
    assert.equal(c.state.prospects.f1.status,'contact_form');assert.equal(c.state.prospects.f2.status,'owner_skipped');assert.ok(c.state.owner_skipped['f2pub.example']);
    assert.equal(c.state.prospects.wait.owner_decision,'dashboard');assert.equal(c.summary.funnel.needs_owner,0);assert.equal(c.summary.funnel.awaiting_reply,0);
    const pub=readFileSync(paths.summary,'utf8');
    assert.doesNotMatch(pub,/pub\.example|@|nobody|Running shoes/,'no publisher, address or id-like input in the public file');
    assert.match(pub,/owner actions: 3 applied, 2 rejected \(unknown_id x1, unknown_site x1\)/);
    // The next cycle without actions keeps the pause from the vault and the last result with its time; resuming sends again.
    const next=await runAutopilot({env:{...env,OWNER_ACTIONS:''},argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.deepEqual(next.summary.paused_sites,[SITE]);assert.equal(next.summary.owner_actions.at,c.summary.owner_actions.at);
    assert.equal(next.summary.stages.forms.result.skipped_by?.site_paused,1);
    const resumed=await runAutopilot({env:{...env,OWNER_ACTIONS:JSON.stringify([{site:SITE,a:'resume_site'}])},argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.deepEqual(resumed.summary.paused_sites,[]);assert.equal(resumed.summary.stages.forms.result.prepared,1);assert.equal(resumed.state.prospects.f1.status,'form_ready');
    // A vault that cannot be opened applies nothing. The list is held, not acknowledged (DOA-2): its digest is published under
    // `held`, never in `recent`, so the dashboard keeps the tap; the last real result stays.
    const closedInput=JSON.stringify([{site:SITE2,a:'pause_site'}]);
    const closed=await runAutopilot({env:{...env,LINKFORGE_DATA_KEY:'wrong-key-'.repeat(3),OWNER_ACTIONS:closedInput},argv:[],fetchImpl:web,mailer:gmail(),write:false,useCache:false,paths});
    const {ownerInputDigest}=await import('../../scripts/autopilot/owner-actions.mjs');
    assert.deepEqual(closed.summary.owner_actions.held.map(x=>[x.input,x.why]),[[ownerInputDigest(closedInput),'vault_closed']]);
    assert.ok(!closed.summary.owner_actions.recent.some(r=>r.input===ownerInputDigest(closedInput)),'not acknowledged');
    assert.equal(closed.summary.owner_actions.at,resumed.summary.owner_actions.at);assert.equal(closed.summary.owner_actions.rejected_by,undefined);
    assert.deepEqual(closed.summary.paused_sites,[],'republished from the last real cycle');
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('pausing every site counts as a deliberate hold, never a stall',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-remote-all-'));
  try{
    const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify({v:1,created_at:iso(Date.now()-30*DAY),prospects:{},domains:{},suppression:{},contacted:{},queries:{},ledger:[]}),KEY)));
    const c=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'draft',
      OWNER_ACTIONS:JSON.stringify(SITES.map(s=>({site:s.domain,a:'pause_site'})))},argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.equal(c.summary.owner_actions.applied,SITES.length);assert.equal(c.summary.paused_sites.length,SITES.length);
    assert.equal(c.summary.watchdog.reason,'hold','the outcome watchdog stays quiet, as for OUTREACH_HOLD');
    assert.ok(!c.summary.attention.some(a=>['sending_stalled','low_throughput'].includes(a.code)));
    // One site still running is not a hold.
    const one=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'draft',
      OWNER_ACTIONS:JSON.stringify([{site:SITE,a:'resume_site'}])},argv:[],fetchImpl:web,mailer:gmail(),write:false,useCache:false,paths});
    assert.equal(one.summary.paused_sites.length,SITES.length-1);assert.notEqual(one.summary.watchdog.reason,'hold');
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('a cycle maps keyed tokens back with the vault key and publishes the input digest, so the dashboard knows its dispatch ran',async()=>{
  const {ownerActionToken,ownerInputDigest}=await import('../../scripts/autopilot/owner-actions.mjs');
  const dir=await mkdtemp(join(tmpdir(),'lf-remote-tok-'));
  try{
    const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
    const prospects={wait:formProspect('wait',{status:'positive',needs_owner:true,awaiting_us:true,condition:'paid',last_reply_at:iso(Date.now()-3*H)})};
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify({v:1,created_at:iso(Date.now()-30*DAY),prospects,domains:{},suppression:{},contacted:{},queries:{},ledger:[]}),KEY)));
    const env={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'draft'};
    const input=JSON.stringify([{t:ownerActionToken(KEY,'wait'),a:'decided',at:iso(Date.now()-60e3)}]);
    const c=await runAutopilot({env:{...env,OWNER_ACTIONS:input},argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.equal(c.summary.owner_actions.applied,1);assert.equal(c.state.prospects.wait.owner_decision,'dashboard');
    assert.deepEqual(c.summary.owner_actions.recent.map(r=>r.input),[ownerInputDigest(input)]);assert.equal(c.summary.owner_actions.input,ownerInputDigest(input));
    // The next cycle (no input) keeps the list; a later dispatch is added to it.
    const next=await runAutopilot({env,argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.deepEqual(next.summary.owner_actions.recent.map(r=>r.input),[ownerInputDigest(input)]);
    const input2=JSON.stringify([{site:SITE,a:'pause_site',at:iso(Date.now())}]);
    const third=await runAutopilot({env:{...env,OWNER_ACTIONS:input2},argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths});
    assert.deepEqual(third.summary.owner_actions.recent.map(r=>r.input),[ownerInputDigest(input),ownerInputDigest(input2)]);
    assert.doesNotMatch(readFileSync(paths.summary,'utf8'),new RegExp(ownerActionToken(KEY,'wait')),'the token itself is not republished');
  }finally{await rm(dir,{recursive:true,force:true})}
});

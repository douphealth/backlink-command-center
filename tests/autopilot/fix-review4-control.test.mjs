// Review 4, remote control: ■ Stop stays stopped. stop() cancels every run that has not finished (a run waiting in the
// concurrency group as "pending" included), and a run that starts anyway while the workflow is disabled does nothing (the
// "Is a cycle due?" step needs the workflow to be active). No network: GitHub is a stateful mock with its concurrency rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const mem=new Map();
globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
const control=await import('../../public/github-control.js');
const YML=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
function stepScript(name){
  const lines=YML.split('\n');let i=lines.findIndex(l=>l.trim()==='- name: '+name);assert.ok(i>=0,name);
  while(!/^\s+run: \|\s*$/.test(lines[i]))i++;
  const ind=lines[i].match(/^\s*/)[0].length,body=[];
  for(i++;i<lines.length;i++){const l=lines[i];if(l.trim()&&l.match(/^\s*/)[0].length<=ind)break;body.push(l)}
  const cut=Math.min(...body.filter(l=>l.trim()).map(l=>l.match(/^\s*/)[0].length));
  return body.map(l=>l.slice(cut)).join('\n');
}
function stepEnv(name){
  const lines=YML.split('\n');let i=lines.findIndex(l=>l.trim()==='- name: '+name);assert.ok(i>=0,name);
  while(!/^\s+env:\s*$/.test(lines[i]))i++;
  const ind=lines[i].match(/^\s*/)[0].length,out={};
  for(i++;i<lines.length;i++){const l=lines[i];if(!l.trim()||l.trim().startsWith('#'))continue;if(l.match(/^\s*/)[0].length<=ind)break;const m=l.match(/^\s*([A-Z_]+):\s*(.*)$/);if(m)out[m[1]]=m[2]}
  return out;
}
const noBash=spawnSync('bash',['-c','exit 0']).status!==0&&'bash is not available';

/** GitHub with one concurrency group: one run in progress, a second one waits as "pending"; cancelling the running one starts it. */
function concurrentGitHub(){
  const st={wf:'active',seq:200,runs:[{id:199,status:'in_progress',inputs:{}}],listed:[]};
  const promote=()=>{if(!st.runs.some(r=>r.status==='in_progress')){const p=st.runs.find(r=>r.status==='pending'||r.status==='queued');if(p)p.status='in_progress'}};
  globalThis.fetch=async(url,init={})=>{
    const u=new URL(url),path=u.pathname,json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});
    if(path.endsWith('/workflows/autopilot.yml'))return json({state:st.wf});
    if(path.endsWith('/workflows/autopilot.yml/runs')){const s=u.searchParams.get('status');st.listed.push(s);return json({workflow_runs:st.runs.filter(r=>!s||r.status===s)})}
    if(path.endsWith('/dispatches')){if(st.wf!=='active')return json({message:'Workflow is disabled'},422);
      const b=JSON.parse(init.body);st.runs.push({id:++st.seq,status:st.runs.some(r=>r.status==='in_progress')?'pending':'queued',inputs:b.inputs||{}});return new Response(null,{status:204})}
    if(path.endsWith('/disable')){st.wf='disabled_manually';return new Response(null,{status:204})}
    const m=path.match(/\/runs\/(\d+)\/cancel$/);
    if(m){const r=st.runs.find(x=>x.id===Number(m[1]));if(r.status==='completed')return json({message:'Cannot cancel a completed run'},409);
      r.status='completed';r.conclusion='cancelled';setTimeout(promote,20);return json({},202)}
    return json({message:'unexpected '+path},500);
  };
  return st;
}

test('R4S-1: Stop cancels a run waiting in the concurrency group, so nothing runs after Stop',async()=>{
  const gh=concurrentGitHub();control.token.set('tok');
  // A cycle runs; the owner pauses a site (the dispatch waits as "pending"), then presses Stop.
  await control.ownerActions([{site:'gearuptofit.com',a:'pause_site',at:new Date().toISOString()}]);
  assert.equal(gh.runs.at(-1).status,'pending');
  await control.stop({settle:60});
  await new Promise(r=>setTimeout(r,80));
  assert.equal(gh.wf,'disabled_manually');
  assert.deepEqual(gh.runs.map(r=>[r.id,r.status,r.conclusion]),[[199,'completed','cancelled'],[201,'completed','cancelled']],'no run is live after Stop');
  for(const s of ['in_progress','queued','pending','waiting','requested'])assert.ok(gh.listed.includes(s),`runs with status ${s} are listed`);
  assert.deepEqual(control.LIVE_RUN_STATUSES,['in_progress','queued','pending','waiting','requested']);
});

test('R4S-1: a pending run promoted between the two sweeps is cancelled by the second one',async()=>{
  const gh=concurrentGitHub();control.token.set('tok');
  // A run turns up as queued only after the first sweep listed "queued" (a race the first pass cannot see).
  const real=globalThis.fetch;let flipped=false;
  gh.runs.push({id:300,status:'requested',inputs:{}});
  globalThis.fetch=async(url,init)=>{const r=await real(url,init);
    if(!flipped&&new URL(url).searchParams.get('status')==='requested'){flipped=true;gh.runs.push({id:301,status:'queued',inputs:{}})}
    return r};
  await control.stop({settle:30});
  assert.ok(flipped);assert.ok(gh.runs.every(r=>r.status==='completed'),JSON.stringify(gh.runs));
});

test('R4S-1: Stop says so when GitHub lists no runs, but the schedule is off either way',async()=>{
  let wf='active';
  globalThis.fetch=async(url,init={})=>{const path=new URL(url).pathname;
    if(path.endsWith('/disable')){wf='disabled_manually';return new Response(null,{status:204})}
    return new Response(JSON.stringify({message:'Server Error'}),{status:502,headers:{'content-type':'application/json'}})};
  await assert.rejects(control.stop({settle:0}),/schedule is stopped, but GitHub did not list the runs/);
  assert.equal(wf,'disabled_manually');
});

test('R4S-1: the workflow reads its own state with the run token, and the due check needs it active',()=>{
  const env=stepEnv('Is Autopilot switched on?');
  assert.equal(env.GH_TOKEN,'${{ github.token }}');
  assert.match(stepScript('Is Autopilot switched on?'),/gh api "repos\/\$REPO\/actions\/workflows\/autopilot\.yml" --jq \.state/);
  assert.equal(stepEnv('Is a cycle due?').WORKFLOW_STATE,'${{ steps.state.outputs.state }}');
  // The state step comes first and the job may read Actions (nothing more).
  assert.ok(YML.indexOf('- name: Is Autopilot switched on?')<YML.indexOf('- name: Is a cycle due?'));
  const job=YML.slice(YML.indexOf('  autopilot:'),YML.indexOf('    steps:'));
  assert.match(job,/\n\s+actions: read\b/);assert.doesNotMatch(job,/actions: write/);
});

test('R4S-1: "Is a cycle due?" never starts a cycle while the workflow is not active, owner actions and dry runs included',{skip:noBash},()=>{
  const script=stepScript('Is a cycle due?'),dir=mkdtempSync(join(tmpdir(),'due-stop-'));
  try{
    mkdirSync(join(dir,'public/data'),{recursive:true});
    // The cancelled cycle never published: the last summary is 3 h old.
    writeFileSync(join(dir,'public/data/autopilot.json'),JSON.stringify({generated_at:new Date(Date.now()-3*36e5).toISOString()}));
    const due=env=>{writeFileSync(join(dir,'out'),'');
      const r=spawnSync('bash',['-e','-c',script],{cwd:dir,encoding:'utf8',env:{PATH:`${dirname(process.execPath)}:/usr/bin:/bin`,GITHUB_OUTPUT:join(dir,'out'),EVENT:'workflow_dispatch',DRY_RUN:'0',MIN_HOURS:'5',REF:'refs/heads/main',OWNER_ACTIONS:'',...env}});
      assert.equal(r.status,0,r.stderr);return {out:readFileSync(join(dir,'out'),'utf8').trim(),log:r.stdout}};
    const acts=JSON.stringify([{site:'gearuptofit.com',a:'pause_site'}]);
    const stopped=due({WORKFLOW_STATE:'disabled_manually',OWNER_ACTIONS:acts});
    assert.equal(stopped.out,'due=false');assert.match(stopped.log,/Autopilot is stopped \(workflow disabled_manually\): no cycle/);
    assert.equal(due({WORKFLOW_STATE:'disabled_manually'}).out,'due=false','a plain dispatched run either');
    assert.equal(due({WORKFLOW_STATE:'disabled_manually',DRY_RUN:'1'}).out,'due=false','a dry run either');
    assert.equal(due({WORKFLOW_STATE:'unknown',OWNER_ACTIONS:acts}).out,'due=false','state unreadable: no cycle');
    assert.equal(due({OWNER_ACTIONS:acts}).out,'due=false','state missing: no cycle');
    assert.equal(due({WORKFLOW_STATE:'active',OWNER_ACTIONS:acts}).out,'due=true','switched on: the old rules hold');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('R4S-1: "Is Autopilot switched on?" writes the state GitHub reports, and "unknown" when it cannot be read',{skip:noBash},()=>{
  const script=stepScript('Is Autopilot switched on?'),dir=mkdtempSync(join(tmpdir(),'wf-state-'));
  try{
    mkdirSync(join(dir,'bin'));
    // A stand-in for the gh CLI (and a sleep that does not wait): the answer is chosen by GH_ANSWER.
    writeFileSync(join(dir,'bin','gh'),'#!/bin/sh\necho "$@" >> "$CALLS"\n[ "$GH_ANSWER" = fail ] && exit 1\necho "$GH_ANSWER"\n',{mode:0o755});
    writeFileSync(join(dir,'bin','sleep'),'#!/bin/sh\nexit 0\n',{mode:0o755});
    const run=answer=>{writeFileSync(join(dir,'out'),'');writeFileSync(join(dir,'calls'),'');
      const r=spawnSync('bash',['-e','-c',script],{cwd:dir,encoding:'utf8',env:{PATH:`${join(dir,'bin')}:/usr/bin:/bin`,GITHUB_OUTPUT:join(dir,'out'),CALLS:join(dir,'calls'),GH_ANSWER:answer,REPO:'owner/repo',GH_TOKEN:'t'}});
      assert.equal(r.status,0,r.stderr);return {out:readFileSync(join(dir,'out'),'utf8').trim(),calls:readFileSync(join(dir,'calls'),'utf8').trim().split('\n')}};
    const on=run('active');assert.equal(on.out,'state=active');assert.deepEqual(on.calls,['api repos/owner/repo/actions/workflows/autopilot.yml --jq .state']);
    assert.equal(run('disabled_manually').out,'state=disabled_manually');
    const down=run('fail');assert.equal(down.out,'state=unknown');assert.equal(down.calls.length,3,'three tries');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

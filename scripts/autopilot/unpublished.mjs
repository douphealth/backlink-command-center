/**
 * Live cycles that never published (W2SPE-1, W2PRI-1). Webclaw's and Brave's month and day counts live in the vault and in the
 * published summary, and only the publish job commits them: a run cancelled after its searches (the owner's ■ Stop, or anyone
 * holding the control token, which may cancel runs), or one that failed or timed out, publishes neither, and the next run
 * starts from the same counts. GitHub's own run records, which the token cannot change, show such runs: the workflow step of
 * the same name (LIVE_CYCLE_STEP) counts them, and the cycle then counts the rest of today's Webclaw and Brave share as spent
 * before it searches (run.mjs), so at most one day's share goes uncounted however many runs are cancelled.
 *
 * The step runs for live cycles only, right before "Run Autopilot cycle": a run whose step succeeded went on to the cycle. It
 * writes count=<n> to GITHUB_OUTPUT, or count=unknown when GitHub could not be read (the cycle then counts as if one was
 * found). It never fails the step, and logs a number only.
 */
import {execFileSync} from 'node:child_process';
import {readFileSync,appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const LIVE_CYCLE_STEP='Count earlier live cycles that never published';

/**
 * Live cycles since the summary this run starts from (`since`, its generated_at) that never published: run attempts whose
 * autopilot job passed LIVE_CYCLE_STEP after `since`, with no successful publish job in the same attempt. Runs are serialized
 * (one concurrency group), so any such cycle came after the published one. Only runs that ended after `since` without success
 * (and this run's own earlier attempts) are looked into; `jobs(id)` returns a run's jobs of every attempt.
 */
export function unpublishedCycles({since,runs,jobs,runId,runAttempt=1}){
  const t=Number.isFinite(Date.parse(since||''))?Date.parse(since):0; // no published cycle known: every live cycle counts
  const after=v=>Number.isFinite(Date.parse(v||''))&&Date.parse(v)>t;
  let n=0;
  for(const r of runs||[]){
    const self=String(r?.id)===String(runId);
    // A run that succeeded published (or was no live cycle); one that ended before the published cycle is in its counts.
    if(self?Number(runAttempt)<=1:r?.status!=='completed'||r?.conclusion==='success'||!after(r?.updated_at))continue;
    const by=new Map();
    for(const j of jobs(r.id)||[]){const a=Number(j?.run_attempt)||1;if(self&&a>=Number(runAttempt))continue;(by.get(a)??by.set(a,[]).get(a)).push(j)}
    for(const list of by.values()){
      const live=list.some(j=>j?.name==='autopilot'&&(j.steps||[]).some(s=>s?.name===LIVE_CYCLE_STEP&&s.conclusion==='success'&&after(s.started_at)));
      if(live&&!list.some(j=>j?.name==='publish'&&j.conclusion==='success'))n++;
    }
  }
  return n;
}

/** LINKFORGE_UNPUBLISHED_CYCLES as the cycle reads it: unset or empty is 0 (a run outside GitHub Actions), a count, else null (unknown). */
export const unpublishedFlag=v=>{const s=String(v??'').trim();return s===''?0:/^\d{1,6}$/.test(s)?Number(s):null};

const pause=ms=>{if(ms>0)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms)};
/** One GitHub API read through the gh CLI (the job's read-only token), tried 3 times. */
function gh(path){
  for(let i=0;;i++){
    try{return JSON.parse(execFileSync('gh',['api',path],{encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:64<<20}))}
    catch(e){if(i>=2)throw e;pause(Number(process.env.LINKFORGE_GH_RETRY_MS??5000))}
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let count='unknown';
  try{
    let since='';try{since=String(JSON.parse(readFileSync('public/data/autopilot.json','utf8'))?.generated_at||'')}catch{}
    const repo=String(process.env.REPO||''),runs=gh(`repos/${repo}/actions/workflows/autopilot.yml/runs?branch=main&per_page=100`)?.workflow_runs;
    if(!Array.isArray(runs))throw Error('no run list');
    count=String(unpublishedCycles({since,runs,runId:process.env.GITHUB_RUN_ID,runAttempt:process.env.GITHUB_RUN_ATTEMPT,
      jobs:id=>{const j=gh(`repos/${repo}/actions/runs/${Number(id)}/jobs?filter=all&per_page=100`)?.jobs;if(!Array.isArray(j))throw Error('no job list');return j}}));
  }catch{}
  console.log(count==='unknown'?'Earlier live cycles could not be looked up: this cycle counts as if one never published.'
    :`${count} earlier live cycle${count==='1'?'':'s'} since the last published one never published.`);
  try{appendFileSync(process.env.GITHUB_OUTPUT,`count=${count}\n`)}catch{}
}

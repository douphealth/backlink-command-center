// RC-9 (short term): every cycle commits the sealed vault again, and git cannot compress it against earlier versions, so
// the repository grows by roughly 15 MB a day. The workflow reads the size GitHub reports before each cycle, and the
// self-diagnosis warns from 1 GB (GitHub's recommendation) and asks for action from 4 GB (before the 5 GB limit).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {diagnose,repoSizeKb,REPO_WARN_KB,REPO_ACTION_KB} from '../../scripts/autopilot/health.mjs';
import {WARN_CODES,alertsOf} from '../../scripts/autopilot/notify.mjs';
import {workflow,step} from './workflow-yaml.mjs';

const repoAlert=kb=>diagnose({repoKb:kb}).find(a=>a.code==='repo_size');
const noBash=spawnSync('bash',['-c','exit 0']).status!==0&&'bash is not available';

test('repo_size: quiet under 1 GB, a warning from 1 GB, an action from 4 GB; counts only',()=>{
  assert.equal(REPO_WARN_KB,1e6);assert.equal(REPO_ACTION_KB,4e6);
  for(const kb of [null,0,591053,999999])assert.equal(repoAlert(kb),undefined,String(kb));
  const warn=repoAlert(1e6);
  assert.equal(warn.level,'warn');assert.match(warn.message,/1\.00 GB/);assert.match(warn.message,/GitHub recommends/);
  assert.match(warn.fix,/OPERATIONS\.md/);assert.match(warn.fix,/outreach keeps running/i);
  assert.equal(repoAlert(3999999).level,'warn');
  const act=repoAlert(4.2e6);assert.equal(act.level,'action');assert.match(act.message,/4\.20 GB/);
  // The warning reaches the owner as a GitHub issue too (one issue, escalated in place).
  assert.ok(WARN_CODES.has('repo_size'));assert.ok(alertsOf({attention:[warn]}).has('repo_size'));
});

test('the size comes from the workflow (LINKFORGE_REPO_SIZE_KB through GITHUB_ENV); anything unreadable means unknown',()=>{
  assert.equal(repoSizeKb({}),null);assert.equal(repoSizeKb({LINKFORGE_REPO_SIZE_KB:''}),null);
  assert.equal(repoSizeKb({LINKFORGE_REPO_SIZE_KB:'abc'}),null);assert.equal(repoSizeKb({LINKFORGE_REPO_SIZE_KB:'-5'}),null);
  assert.equal(repoSizeKb({LINKFORGE_REPO_SIZE_KB:'1.5'}),null);assert.equal(repoSizeKb({LINKFORGE_REPO_SIZE_KB:' 591053 '}),591053);
  const before=process.env.LINKFORGE_REPO_SIZE_KB;
  try{
    process.env.LINKFORGE_REPO_SIZE_KB='1500000';assert.equal(diagnose({}).find(a=>a.code==='repo_size')?.level,'warn','read by default');
    delete process.env.LINKFORGE_REPO_SIZE_KB;assert.equal(diagnose({}).find(a=>a.code==='repo_size'),undefined);
  }finally{if(before===undefined)delete process.env.LINKFORGE_REPO_SIZE_KB;else process.env.LINKFORGE_REPO_SIZE_KB=before}
});

test('the workflow measures the size before the cycle, with a read-only token, and only ever passes a number on',{skip:noBash},()=>{
  const ap=workflow('autopilot.yml').jobs.autopilot,s=step(ap,'Measure the repository size');
  const at=name=>ap.steps.findIndex(x=>x.name===name);
  assert.ok(at('Measure the repository size')<at('Run Autopilot cycle'));
  assert.equal(s.if,"steps.due.outputs.due == 'true'");assert.equal(s['continue-on-error'],true,'a failed lookup never stops the cycle');
  assert.deepEqual(s.env,{GH_TOKEN:'${{ github.token }}',REPO:'${{ github.repository }}'});
  assert.equal(step(ap,'Run Autopilot cycle').env.LINKFORGE_REPO_SIZE_KB,undefined,'the cycle reads it from GITHUB_ENV');
  const dir=mkdtempSync(join(tmpdir(),'repo-size-'));
  const run=reply=>{
    writeFileSync(join(dir,'gh'),`#!/bin/sh\necho "$*" >> "${join(dir,'calls')}"\n${reply}\n`);chmodSync(join(dir,'gh'),0o755);
    writeFileSync(join(dir,'env'),'');
    const r=spawnSync('bash',['-e','-c',s.run],{cwd:dir,encoding:'utf8',env:{PATH:`${dir}:${dirname(process.execPath)}:/usr/bin:/bin`,GITHUB_ENV:join(dir,'env'),REPO:'owner/repo',GH_TOKEN:'t'}});
    assert.equal(r.status,0,r.stderr);return {env:readFileSync(join(dir,'env'),'utf8'),log:r.stdout};
  };
  try{
    let r=run('echo 1048576');assert.equal(r.env,'LINKFORGE_REPO_SIZE_KB=1048576\n');assert.match(r.log,/Repository size: 1048576 KB/);
    assert.match(readFileSync(join(dir,'calls'),'utf8'),/^api repos\/owner\/repo --jq \.size$/m);
    for(const reply of ['echo "1048576\nX=1"','echo "LINKFORGE_DATA_KEY=x"','echo ""','exit 1','echo 12abc']){
      r=run(reply);assert.equal(r.env,'',reply);assert.match(r.log,/Repository size unknown/);
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
});

// RC-8: scripts that are not part of Autopilot say so. The standalone Python GSC collector stays (the owner must first
// confirm that no external cron still runs it) but is no longer presented as part of Autopilot, and a script that no
// workflow runs no longer claims that GitHub Actions runs it daily.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {workflow} from './workflow-yaml.mjs';

const read=p=>readFileSync(new URL(`../../${p}`,import.meta.url),'utf8');
const workflows=readdirSync(new URL('../../.github/workflows/',import.meta.url)).filter(f=>/\.ya?ml$/.test(f));

test('the standalone Python GSC collector is kept, tested, and labelled as not part of Autopilot',()=>{
  assert.ok(existsSync(new URL('../../scripts/direct_gsc_opportunities.py',import.meta.url)),'kept until the owner confirms no external cron runs it');
  const doc=read('DIRECT-GSC-OUTREACH.md');
  assert.match(doc.split('\n').slice(0,8).join('\n'),/not part of Autopilot/i,'said at the top of its document');
  assert.match(doc,/searchconsole\.mjs/);
  const steps=workflow('ci.yml').jobs.test.steps.filter(s=>/tests\/gsc/.test(String(s.run||'')));
  assert.equal(steps.length,1,'still tested in CI');assert.match(steps[0].name,/not part of Autopilot/);
  for(const f of workflows.filter(f=>f!=='ci.yml'))assert.doesNotMatch(read(`.github/workflows/${f}`),/direct_gsc_opportunities|tests\/gsc/,f);
  assert.doesNotMatch(read('README.md'),/direct_gsc_opportunities/,'the Autopilot README does not list it');
});

test('no script claims a schedule that no workflow runs',()=>{
  const all=workflows.map(f=>read(`.github/workflows/${f}`)).join('\n');
  assert.doesNotMatch(all,/refresh-public-intelligence/,'no workflow runs it');
  assert.doesNotMatch(read('scripts/refresh-public-intelligence.mjs'),/GitHub Actions runs it/);
});

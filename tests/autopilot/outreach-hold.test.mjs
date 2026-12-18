// RC-4: the emergency brake, as RECIPIENT-SAFETY.md's Rule → code → test table states it. With repository variable
// OUTREACH_HOLD=YES, the workflow's "Run Autopilot cycle" step forces the outreach mode to off before the cycle reads its
// configuration, whatever ⚙ Settings (LINKFORGE_SETTINGS) say, and keeps every other saved setting. This runs the step's own
// script from .github/workflows/autopilot.yml, with the cycle itself replaced by a read of the configuration it would use.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {workflow} from './workflow-yaml.mjs';

const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const step=workflow('autopilot.yml').jobs.autopilot.steps.find(s=>s.name==='Run Autopilot cycle');
const RUN="const {runAutopilot}=await import('./scripts/autopilot/run.mjs');";

/** The step's script, with the cycle replaced by printing the outreach configuration loadConfig would give it. */
function brakeScript(){
  const src=String(step.run);
  assert.ok(src.includes(RUN)&&src.includes('await runAutopilot();'),'the step still starts the cycle this way');
  const inline=src.match(/node --input-type=module -e "([\s\S]*)"\s*$/)?.[1];assert.ok(inline,'the step runs an inline module');
  const runMjs=pathToFileURL(`${ROOT}scripts/autopilot/run.mjs`).href;
  return inline.replace(RUN,`const {loadConfig}=await import('${runMjs}');`)
    .replace('await runAutopilot();','const c=loadConfig(process.env,[]);console.log(JSON.stringify({mode:c.outreach.mode,reply:c.outreach.replyMode,daily:c.outreach.dailyLimit}));');
}
function cycleConfig(env){
  const r=spawnSync(process.execPath,['--input-type=module','-e',brakeScript()],{cwd:ROOT,encoding:'utf8',env:{PATH:process.env.PATH,...env}});
  assert.equal(r.status,0,r.stderr);
  const lines=r.stdout.trim().split('\n');
  return {held:lines.includes('OUTREACH_HOLD=YES: outbound email is held'),...JSON.parse(lines.at(-1))};
}

test('OUTREACH_HOLD=YES forces the outreach mode off over ⚙ Settings and keeps every other setting',()=>{
  // Saved by today's dashboard (stamped after autopilot-settings.json's set_at), so its daily limit stands over the committed one.
  const saved=JSON.stringify({OUTREACH_MODE:'send',REPLY_MODE:'send',OUTREACH_DAILY_LIMIT:'30',SENDER_NAME:'Alex',SETTINGS_SAVED_AT:'2099-01-01T00:00:00Z'});
  const on=cycleConfig({LINKFORGE_SETTINGS:saved,GMAIL_ADDRESS:'me@owned.example',GMAIL_APP_PASSWORD:'x',OUTREACH_HOLD:'YES'});
  assert.deepEqual(on,{held:true,mode:'off',reply:'send',daily:30},'the brake wins; the rest of the saved settings stay');
  const off=cycleConfig({LINKFORGE_SETTINGS:saved,GMAIL_ADDRESS:'me@owned.example',GMAIL_APP_PASSWORD:'x'});
  assert.deepEqual(off,{held:false,mode:'send',reply:'send',daily:30},'without the brake ⚙ Settings decide');
  // An unreadable settings secret, or none at all, is no way around the brake.
  for(const LINKFORGE_SETTINGS of ['{not json','']){
    const r=cycleConfig({LINKFORGE_SETTINGS,OUTREACH_MODE:'send',GMAIL_ADDRESS:'me@owned.example',GMAIL_APP_PASSWORD:'x',OUTREACH_HOLD:'YES'});
    assert.equal(r.mode,'off',`settings ${JSON.stringify(LINKFORGE_SETTINGS)}`);
  }
  // The committed file sets numbers, never the mode: with an older save it changes the daily limit and the brake still wins.
  const old=JSON.stringify({OUTREACH_MODE:'send',REPLY_MODE:'send',OUTREACH_DAILY_LIMIT:'30'});
  assert.deepEqual(cycleConfig({LINKFORGE_SETTINGS:old,GMAIL_ADDRESS:'me@owned.example',GMAIL_APP_PASSWORD:'x',OUTREACH_HOLD:'YES'}),{held:true,mode:'off',reply:'send',daily:20});
  // Only YES is the brake.
  assert.equal(cycleConfig({LINKFORGE_SETTINGS:saved,OUTREACH_HOLD:'yes please'}).mode,'send');
});

test('the brake comes from a repository variable the cycle step alone receives, never from ⚙ Settings',()=>{
  assert.equal(step.env.OUTREACH_HOLD,'${{ vars.OUTREACH_HOLD }}');
  assert.match(String(step.env.LINKFORGE_SETTINGS),/secrets\.LINKFORGE_SETTINGS/);
  // A brake saved inside the settings secret would be a setting the dashboard (or a stolen control token) could lift.
  assert.equal(cycleConfig({LINKFORGE_SETTINGS:JSON.stringify({OUTREACH_MODE:'send',OUTREACH_HOLD:'YES'})}).mode,'send');
});

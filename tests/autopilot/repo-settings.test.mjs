// Owner settings committed to the repository (autopilot-settings.json): numbers only, never the outreach mode, the sender's
// identity or a credential; they win over the LINKFORGE_SETTINGS secret and the repository variable until a later dashboard save.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadConfig,repoSettings,senderSummary,withDashboardSettings,useRepoSettingsFile,REPO_SETTINGS} from '../../scripts/autopilot/run.mjs';

const FILE=readFileSync(new URL('../../autopilot-settings.json',import.meta.url),'utf8');
const file=(settings,set_at='2026-12-18T09:00:00Z')=>JSON.stringify({set_at,settings});
const dash=x=>JSON.stringify(x);

test('the committed file sets the daily pitch limit to 20, over the secret and the variable',()=>{
  assert.equal(JSON.parse(FILE).settings.OUTREACH_DAILY_LIMIT,'20');
  assert.equal(loadConfig({},[]).outreach.dailyLimit,12,'without the file the default stands');
  assert.equal(loadConfig({LINKFORGE_REPO_SETTINGS:FILE},[]).outreach.dailyLimit,20);
  assert.equal(loadConfig({LINKFORGE_REPO_SETTINGS:FILE,OUTREACH_DAILY_LIMIT:'12',LINKFORGE_SETTINGS:dash({OUTREACH_DAILY_LIMIT:'12'})},[]).outreach.dailyLimit,20,
    'a secret saved before the dashboard stamped its saves has no time: the file wins');
  const s=senderSummary(loadConfig({LINKFORGE_REPO_SETTINGS:FILE},[]));
  assert.equal(s.outreach_daily_limit,20);assert.deepEqual(s.from_repo,['OUTREACH_DAILY_LIMIT','OUTREACH_CATCH_ALL','OUTREACH_CATCH_ALL_DAILY','OUTREACH_CATCH_ALL_RAMP']);
  assert.equal(senderSummary(loadConfig({},[])).from_repo,undefined);
});

test('a dashboard save after set_at wins; one before it does not',()=>{
  const env=at=>({LINKFORGE_REPO_SETTINGS:file({OUTREACH_DAILY_LIMIT:'20'}),LINKFORGE_SETTINGS:dash({OUTREACH_DAILY_LIMIT:'15',SETTINGS_SAVED_AT:at})});
  assert.equal(loadConfig(env('2026-12-19T00:00:00Z'),[]).outreach.dailyLimit,15);
  assert.equal(loadConfig(env('2026-12-17T00:00:00Z'),[]).outreach.dailyLimit,20);
  assert.equal(loadConfig(env('not a date'),[]).outreach.dailyLimit,20);
});

test('only whole numbers for the listed keys: never the mode (the OUTREACH_HOLD brake keeps winning), identity or credentials',()=>{
  assert.deepEqual(REPO_SETTINGS,['OUTREACH_DAILY_LIMIT','FORM_QUEUE_DAILY','FORM_QUEUE_BACKLOG','OUTREACH_CATCH_ALL','OUTREACH_CATCH_ALL_DAILY','OUTREACH_CATCH_ALL_RAMP']);
  const f=file({OUTREACH_MODE:'send',SENDER_NAME:'X',GMAIL_APP_PASSWORD:'secret',OUTREACH_DAILY_LIMIT:'20; rm',FORM_QUEUE_DAILY:'7',FORM_QUEUE_BACKLOG:-3});
  assert.deepEqual(repoSettings({LINKFORGE_REPO_SETTINGS:f}),{FORM_QUEUE_DAILY:'7'});
  const held=withDashboardSettings({LINKFORGE_REPO_SETTINGS:f,LINKFORGE_SETTINGS:dash({OUTREACH_MODE:'off'})});
  assert.equal(held.OUTREACH_MODE,'off');assert.equal(held.GMAIL_APP_PASSWORD,undefined);assert.equal(held.SENDER_NAME,undefined);
  assert.equal(loadConfig({LINKFORGE_REPO_SETTINGS:file({OUTREACH_DAILY_LIMIT:'999'})},[]).outreach.dailyLimit,100,'clamped to the range like any value');
});

test('a missing, broken or undated file changes nothing',()=>{
  for(const v of [undefined,'','{not json',JSON.stringify({settings:{OUTREACH_DAILY_LIMIT:'20'}}),JSON.stringify({set_at:'2026-12-18T09:00:00Z'}),'null'])
    assert.equal(loadConfig(v===undefined?{}:{LINKFORGE_REPO_SETTINGS:v},[]).outreach.dailyLimit,12,String(v));
});

test('the workflow\'s cycle step and the CLI read the committed file; a value already in the environment is kept',()=>{
  const wf=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
  assert.match(wf,/\.useRepoSettingsFile\(\);[^\n]*\n\s*await runAutopilot\(\);/);
  assert.ok(wf.indexOf("OUTREACH_MODE:'off'")<wf.indexOf('.useRepoSettingsFile();'),'the hold is applied first, and the file cannot set the mode anyway');
  assert.equal(useRepoSettingsFile({}).LINKFORGE_REPO_SETTINGS,FILE);
  assert.equal(useRepoSettingsFile({LINKFORGE_REPO_SETTINGS:'x'}).LINKFORGE_REPO_SETTINGS,'x');
  assert.equal(loadConfig(useRepoSettingsFile({}),[]).outreach.dailyLimit,20);
});

test('the committed file opens the catch-all opt-in at 3 a day; only its own two words and 1-10 are accepted',async()=>{
  const {setCatchAllPolicy}=await import('../../scripts/autopilot/recipient-policy.mjs');
  assert.deepEqual(setCatchAllPolicy(withDashboardSettings({LINKFORGE_REPO_SETTINGS:FILE})),{mode:'published',daily:3});
  assert.deepEqual(setCatchAllPolicy(withDashboardSettings({})),{mode:'off',daily:0},'without the file it stays off');
  assert.deepEqual(repoSettings({LINKFORGE_REPO_SETTINGS:file({OUTREACH_CATCH_ALL:'yes',OUTREACH_CATCH_ALL_DAILY:'11'})}),{});
  assert.deepEqual(repoSettings({LINKFORGE_REPO_SETTINGS:file({OUTREACH_CATCH_ALL:'off',OUTREACH_CATCH_ALL_DAILY:'10',OUTREACH_DAILY_LIMIT:'published'})}),
    {OUTREACH_CATCH_ALL:'off',OUTREACH_CATCH_ALL_DAILY:'10'});
  const later=withDashboardSettings({LINKFORGE_REPO_SETTINGS:FILE,LINKFORGE_SETTINGS:dash({OUTREACH_CATCH_ALL:'off',SETTINGS_SAVED_AT:'2027-01-01T00:00:00Z'})});
  assert.equal(later.OUTREACH_CATCH_ALL,'off','a later dashboard save turns it off again');
  setCatchAllPolicy({});
});

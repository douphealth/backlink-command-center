// RC-5 (code part): which settings the cycle reads, in what order, and within which bounds.
//  - Knobs nothing sets in production (the workflow passes none of them) are no longer read from the environment.
//  - The remaining numeric knobs are clamped, so a typo cannot hang the cycle, spend more or send more than intended.
//  - Precedence: dashboard ⚙ Settings (LINKFORGE_SETTINGS, a fixed list of keys) > repository variable/secret > default;
//    ⚙ Settings can never raise a spend cap or switch on paid verification.
//  - The dashboard states the real verification capacity: 25 checks a day by default, not "about 12".
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig} from '../../scripts/autopilot/run.mjs';
import {workflow} from './workflow-yaml.mjs';

const mem=new Map();
globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location??={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history??={replaceState(){}};
globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const {FIELDS}=await import('../../public/autopilot-view.js');

test('knobs only tests used are no longer read from the environment; the cycle always fits the job timeout',()=>{
  const base=loadConfig({},[]);
  const set=loadConfig({AUTOPILOT_MINUTES:'500',AUTOPILOT_MAX_URLS_PER_SITE:'99999',AUTOPILOT_ASSETS_PER_SITE:'50',AUTOPILOT_QUERIES_PER_ASSET:'50',
    AUTOPILOT_MAX_NEW_PROSPECTS:'5000',AUTOPILOT_MAX_QUERIES:'500',AUTOPILOT_SERP_DEPTH:'100',AUTOPILOT_SEND_WINDOW:'off'},[]);
  for(const k of ['minutes','maxUrlsPerSite','assetsPerSite','queriesPerAsset','maxNewProspects','maxQueries','serpDepth'])assert.equal(set[k],base[k],k);
  assert.deepEqual({minutes:set.minutes,maxUrlsPerSite:set.maxUrlsPerSite,assetsPerSite:set.assetsPerSite,queriesPerAsset:set.queriesPerAsset,maxNewProspects:set.maxNewProspects,maxQueries:set.maxQueries,serpDepth:set.serpDepth},
    {minutes:22,maxUrlsPerSite:300,assetsPerSite:3,queriesPerAsset:3,maxNewProspects:60,maxQueries:null,serpDepth:50});
  assert.equal(set.outreach.sendWindow,true,'sending always waits for the recipient\'s business hours');
  // The cycle plus the guard and the hand-over must fit the job's timeout with room to spare.
  const timeout=Number(workflow('autopilot.yml').jobs.autopilot['timeout-minutes']);
  assert.ok(set.minutes<=25&&timeout-set.minutes>=10,`cycle ${set.minutes} min in a ${timeout} min job`);
});

test('the remaining numeric knobs are clamped to safe ranges',()=>{
  const cfg=env=>loadConfig(env,[]);
  const cases=[
    ['AUTOPILOT_NEIGHBOR_PAGES',c=>c.neighborPages,{def:12,min:0,max:40}],
    ['AUTOPILOT_LINKGAP_CALLS',c=>c.linkGapCalls,{def:2,min:0,max:4}],
    ['AUTOPILOT_SECOND_LOOK',c=>c.secondLook,{def:60,min:0,max:200}],
    ['AUTOPILOT_PREVERIFY',c=>c.preverifyMax,{def:10,min:0,max:50}],
    ['OUTREACH_DAILY_LIMIT',c=>c.outreach.dailyLimit,{def:12,min:0,max:100}],
    ['FOLLOWUP_DAYS',c=>c.outreach.followupDays,{def:6,min:2,max:30}],
    ['WEBCLAW_MONTHLY_CREDITS',c=>c.webclaw.monthlyCredits,{def:4000,min:0,max:500000}],
    ['BRAVE_MONTHLY_REQUESTS',c=>c.brave.monthlyRequests,{def:900,min:0,max:Infinity}],
    ['DATAFORSEO_DAILY_USD',c=>c.dfs.dailyUsd,{def:0.5,min:0,max:Infinity,fraction:true}],
    ['DATAFORSEO_MONTHLY_USD',c=>c.dfs.monthlyUsd,{def:10,min:0,max:Infinity,fraction:true}],
  ];
  for(const [name,get,{def,min,max,fraction}] of cases){
    assert.equal(get(cfg({})),def,`${name} default`);
    assert.equal(get(cfg({[name]:''})),def,`${name} empty falls back to the default`);
    assert.equal(get(cfg({[name]:'abc'})),def,`${name} unreadable falls back to the default`);
    assert.equal(get(cfg({[name]:'-5'})),min,`${name} floor`);
    if(Number.isFinite(max))assert.equal(get(cfg({[name]:'1e9'})),max,`${name} ceiling`);
    const v=get(cfg({[name]:'2.7'}));assert.ok(v>=min&&v<=max,`${name} in range`);
    if(!fraction)assert.ok(Number.isInteger(v),`${name} is a whole number`);
  }
});

test('precedence: ⚙ Settings beat repository variables, which beat defaults; Settings can never raise spend or pay for checks',()=>{
  assert.equal(loadConfig({OUTREACH_MODE:'draft'},[]).outreach.mode,'draft');
  assert.equal(loadConfig({OUTREACH_MODE:'draft',LINKFORGE_SETTINGS:JSON.stringify({OUTREACH_MODE:'send'})},[]).outreach.mode,'send');
  assert.equal(loadConfig({OUTREACH_DAILY_LIMIT:'8',LINKFORGE_SETTINGS:JSON.stringify({OUTREACH_DAILY_LIMIT:'500'})},[]).outreach.dailyLimit,100,'clamped after the merge too');
  assert.equal(loadConfig({OUTREACH_MODE:'send',LINKFORGE_SETTINGS:'{not json'},[]).outreach.mode,'send','unreadable settings change nothing');
  const c=loadConfig({LINKFORGE_SETTINGS:JSON.stringify({DATAFORSEO_DAILY_USD:'100',DATAFORSEO_MONTHLY_USD:'900',VERIFALIA_ALLOW_PAID:'YES',BRAVE_MONTHLY_REQUESTS:'99999',WEBCLAW_MONTHLY_CREDITS:'99999',WEBCLAW_API_KEY:'x',
    AUTOPILOT_LINKGAP_CALLS:'4',AUTOPILOT_PREVERIFY:'50',AUTOPILOT_SEND_WINDOW:'off',VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p'})},[]);
  assert.equal(c.dfs.dailyUsd,0.5);assert.equal(c.dfs.monthlyUsd,10);assert.equal(c.brave.monthlyRequests,900);
  assert.equal(c.webclaw.monthlyCredits,4000,'the Webclaw cap never comes from ⚙ Settings');assert.equal(c.webclaw.apiKey,'','nor its key');
  assert.equal(c.linkGapCalls,2);assert.equal(c.preverifyMax,10);assert.equal(c.outreach.sendWindow,true);
  assert.deepEqual(c.verifier.providers,[],'credentials are secrets, never read from the settings blob');
});

test('the dashboard states the real verification capacity: 25 checks a day by default',()=>{
  const v=loadConfig({VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p'},[]).verifier;
  assert.equal(v.enabled,true,'saving the login is the opt-in');assert.equal(v.dailyLimit,25);
  const help=FIELDS.find(f=>f.name==='VERIFALIA_USERNAME').help;
  assert.doesNotMatch(help,/about 12/);assert.match(help,/25 inbox checks a day/);
  assert.match(FIELDS.find(f=>f.name==='EMAIL_VERIFY_DAILY_LIMIT').placeholder,/^25 /);
});

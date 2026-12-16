// Dec 2026 audit fixes: sites Google has dropped are not pitched; free sources that find nothing run a probe budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import {indexHoldSites,indexHoldSummary,QUALITY_REJECTED,INDEX_GUARD} from '../../scripts/autopilot/index-guard.mjs';
import {sourceBudget,diagnose} from '../../scripts/autopilot/health.mjs';

const iso=d=>new Date(Date.now()-d*864e5).toISOString();
const verdicts=(site,n,indexed,{age=1,cls='unknown'}={})=>Object.fromEntries(Array.from({length:n},(_,i)=>[`https://${site}/p${i}/`,{site,class:i<indexed?'indexed':cls,checked_at:iso(age)}]));

test('a site with under 10% of 30+ recent verdicts indexed is held; healthy, thinly checked or stale sites are not',()=>{
  const state={index_status:{...verdicts('gearuptofit.com',480,1),...verdicts('plantastichaven.com',100,60),...verdicts('small.com',20,0),...verdicts('old.com',50,0,{age:45})}};
  const held=indexHoldSites(state);
  assert.deepEqual([...held.keys()],['gearuptofit.com']);
  assert.deepEqual(held.get('gearuptofit.com'),{checked:480,indexed:1,share:0.002});
  assert.deepEqual(indexHoldSummary(held),[{site:'gearuptofit.com',checked:480,indexed:1,share:0.002}]);
  assert.equal(indexHoldSites({index_status:verdicts('www.x.com',40,3)}).has('x.com'),true,'www. is the same site');
  assert.equal(indexHoldSites({index_status:verdicts('x.com',40,4)}).size,0,'exactly 10% is not under the threshold');
  assert.equal(indexHoldSites({}).size,0);assert.equal(INDEX_GUARD.minChecked,30);
});
test('only a quality rejection blocks a page; pages Google has not found yet stay pitchable',()=>{
  assert.ok(QUALITY_REJECTED.has('crawled_not_indexed'));
  for(const c of ['unknown','discovered_not_indexed','indexed','unchecked'])assert.equal(QUALITY_REJECTED.has(c),false,c);
});
test('the held site raises an action alert naming it, with the Search Console checks to run',()=>{
  const a=diagnose({signals:{index_hold:[{site:'gearuptofit.com',checked:480,indexed:1,share:0.002}]},repoKb:0}).find(x=>x.code==='site_not_indexed');
  assert.equal(a.level,'action');assert.match(a.message,/gearuptofit\.com: only 1 of 480/);assert.match(a.fix,/Manual actions/);
  assert.equal(diagnose({signals:{},repoKb:0}).some(x=>x.code==='site_not_indexed'),false);
});
test('a free source with 100+ pages and under 1% addresses in 7 days runs a 25% probe; others keep their budget',()=>{
  const w={second_look:{candidates:113,qualified:0,with_email:0},neighbour:{candidates:142,with_email:1},deepdive:{candidates:318,with_email:9},hn:{candidates:33,with_email:0}};
  assert.deepEqual(sourceBudget(w,'second_look',60),{budget:15,reduced:true,candidates:113,with_email:0});
  assert.deepEqual(sourceBudget(w,'neighbour',12),{budget:3,reduced:true,candidates:142,with_email:1});
  assert.deepEqual(sourceBudget(w,'deepdive',8),{budget:8,reduced:false},'2.8% keeps its budget');
  assert.deepEqual(sourceBudget(w,'hn',8),{budget:8,reduced:false},'too few pages to judge');
  assert.deepEqual(sourceBudget(null,'second_look',60),{budget:60,reduced:false},'no history: full budget');
  assert.deepEqual(sourceBudget(w,'neighbour',1),{budget:1,reduced:true,candidates:142,with_email:1},'never switched off for good');
  assert.deepEqual(sourceBudget(w,'second_look',0),{budget:0,reduced:false},'an owner setting of 0 stays 0');
});

test('cycle: index verdicts in the vault hold the site, publish the hold (counts only) and raise the alert',async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const {runAutopilot}=await import('../../scripts/autopilot/run.mjs'),{sealJson}=await import('../../scripts/autopilot/vault.mjs'),{SITES}=await import('../../functions/_lib/sites.js');
  const KEY='index-guard-test-key-'.repeat(2),SITE=SITES[0].domain,dir=await mkdtemp(join(tmpdir(),'lf-ig-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  try{
    const state0={v:1,created_at:iso(30),suppression:{},queries:{},ledger:[],contacted:{},domains:{},prospects:{},index_status:verdicts(SITE,40,1)};
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
    const logs=[],web=async()=>new Response('',{status:404});
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,OUTREACH_MODE:'off'},argv:[],fetchImpl:web,useCache:false,paths,log:m=>logs.push(String(m))});
    assert.deepEqual(summary.google_index.index_hold,[{site:SITE,checked:40,indexed:1,share:0.025}]);
    assert.ok(summary.attention.some(a=>a.code==='site_not_indexed'&&a.level==='action'),JSON.stringify(summary.attention.map(a=>a.code)));
    assert.doesNotMatch(JSON.stringify(summary.google_index.index_hold),/https?:/,'no page URL in the hold');
  }finally{await rm(dir,{recursive:true,force:true})}
});

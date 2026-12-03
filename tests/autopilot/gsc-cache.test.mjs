// CC-6 / GA-6 / ACT-4: one Search Console client per cycle, Search Analytics asked once per UTC day (cache keyed by endDate),
// startRow pagination up to 25,000 rows, and at most 4 sites in flight. Mocked fetch only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,readdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gscClient,searchPerformance,queryAll,gscEndDate} from '../../scripts/autopilot/searchconsole.mjs';
import {gscDemand} from '../../scripts/autopilot/demand.mjs';

const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const env={GSC_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',client_email:'sa@p.iam.gserviceaccount.com',private_key:privateKey.export({type:'pkcs8',format:'pem'})})};
const DOMAINS=Array.from({length:21},(_,i)=>`s${i}.com`),GRANTED=DOMAINS.slice(0,18);
const SITES=DOMAINS.map(domain=>({domain,assets:[]}));
const realNow=Date.now;
const at=iso=>{const t=Date.parse(iso);Date.now=()=>t};
test.afterEach(()=>{Date.now=realNow});

function google({rowsFor=()=>2,delay=0,failQueries=false,failWhen=()=>false,clicks=5}={}){
  const n={oauth:0,sites:0,query:0},bodies=[];let inflight=0,peak=0;
  const fetchImpl=async(u,o={})=>{u=String(u);
    if(u.includes('oauth2')){n.oauth++;return Response.json({access_token:'tok'})}
    if(u.endsWith('/sites')){n.sites++;return Response.json({siteEntry:GRANTED.map(d=>({siteUrl:'sc-domain:'+d,permissionLevel:'siteOwner'}))})}
    if(u.includes('searchAnalytics')){n.query++;const b=JSON.parse(o.body);bodies.push(b);
      inflight++;peak=Math.max(peak,inflight);if(delay)await new Promise(r=>setTimeout(r,delay));inflight--;
      if(failQueries||failWhen(b))return Response.json({error:{status:'UNAVAILABLE'}},{status:503});
      const site=decodeURIComponent(u.split('/sites/')[1].split('/')[0]).slice(10);
      if(!b.dimensions)return Response.json({rows:[{clicks,impressions:100,ctr:.05,position:9}]});
      const total=rowsFor(site),from=b.startRow||0,count=Math.max(0,Math.min(b.rowLimit,total-from));
      return Response.json({rows:Array.from({length:count},(_,i)=>({keys:[`https://${site}/p${from+i}`],clicks:1,impressions:20,ctr:.05,position:8}))});
    }
    return new Response('',{status:404});
  };
  return {n,bodies,fetchImpl,get peak(){return peak}};
}
/** One connected cycle the way run.mjs wires it in wave 2: one client for demand and search performance. */
async function cycle(g,dir,{write=true,logs=[]}={}){
  const client=await gscClient(env,{fetchImpl:g.fetchImpl,cacheDir:dir,cacheWrite:write});
  const demand=await gscDemand(SITES,env,m=>logs.push(m),{client});
  const perf=await searchPerformance({client,sites:SITES,log:m=>logs.push(m)});
  return {demand,perf,client};
}
const tmp=()=>mkdtemp(join(tmpdir(),'gsc-cache-'));

test('first cycle of the day: 1 token, 1 /sites, 3 queries per granted site; a second cycle the same day: 0 queries, same data',async()=>{
  const dir=await tmp();at('2026-12-03T08:00:00Z');
  const g1=google(),one=await cycle(g1,dir);
  assert.deepEqual(g1.n,{oauth:1,sites:1,query:3*GRANTED.length});
  assert.deepEqual(await readdir(dir),['gsc-2026-11-30.json']);
  at('2026-12-03T21:00:00Z');
  const g2=google(),two=await cycle(g2,dir);
  assert.deepEqual(g2.n,{oauth:1,sites:1,query:0});
  assert.deepEqual(two.demand,one.demand);assert.deepEqual(two.perf,one.perf);
  assert.equal(two.client.stats.cached,3*GRANTED.length);
  at('2026-12-04T01:00:00Z');
  const g3=google(),three=await cycle(g3,dir);
  assert.equal(g3.n.query,3*GRANTED.length,'a new UTC day (new endDate) queries again');
  assert.equal(three.perf[0].to,'2026-12-01');
  await rm(dir,{recursive:true});
});

test('without a cache directory every cycle queries live (the default until run.mjs passes one)',async()=>{
  at('2026-12-03T08:00:00Z');
  const g=google();
  for(let i=0;i<2;i++){const c=await gscClient(env,{fetchImpl:g.fetchImpl});await searchPerformance({client:c,sites:SITES})}
  assert.equal(g.n.query,4*GRANTED.length);
});

test('a failed live query falls back to the previous day and says which dates it covers',async()=>{
  const dir=await tmp();at('2026-12-03T08:00:00Z');await cycle(google(),dir);
  at('2026-12-04T08:00:00Z');
  const logs=[],g=google({failQueries:true}),r=await cycle(g,dir,{logs});
  assert.equal(r.perf.length,GRANTED.length);
  assert.deepEqual({from:r.perf[0].from,to:r.perf[0].to,clicks:r.perf[0].clicks},{from:'2026-11-24',to:'2026-11-30',clicks:5});
  assert.equal(Object.keys(r.demand).length,2*GRANTED.length);
  assert.ok(logs.some(l=>/using the answer for 2026-11-24 to 2026-11-30/.test(l)));
  assert.ok(logs.some(l=>/live query failed; data to 2026-11-30/.test(l)));
  assert.deepEqual((await readdir(dir)).sort(),['gsc-2026-11-30.json'],'a stale answer is not saved as today\'s');
  await rm(dir,{recursive:true});
});

test('a corrupt cache file means live queries; dry runs read the cache but never write it; old days are pruned',async()=>{
  const dir=await tmp();at('2026-12-03T08:00:00Z');
  await writeFile(join(dir,'gsc-2026-11-30.json'),'{not json');
  const g=google();await cycle(g,dir);assert.equal(g.n.query,3*GRANTED.length);
  assert.ok(JSON.parse(await readFile(join(dir,'gsc-2026-11-30.json'),'utf8')).entries);
  at('2026-12-04T08:00:00Z');
  const dry=google();await cycle(dry,dir,{write:false});assert.equal(dry.n.query,3*GRANTED.length);
  assert.deepEqual(await readdir(dir),['gsc-2026-11-30.json'],'a dry run writes nothing');
  await writeFile(join(dir,'gsc-2026-11-20.json'),'{}');
  await cycle(google(),dir);at('2026-12-04T09:00:00Z');
  const dry2=google();await cycle(dry2,dir,{write:false});assert.equal(dry2.n.query,0,'a dry run reads the day\'s cache');
  assert.deepEqual((await readdir(dir)).sort(),['gsc-2026-11-30.json','gsc-2026-12-01.json']);
  await rm(dir,{recursive:true});
});

test('pagination: every row up to 25,000; a 12,000-row site reads 3 pages of 5,000 or 1 request of 25,000',async()=>{
  at('2026-12-03T08:00:00Z');
  const g=google({rowsFor:s=>s==='s0.com'?12000:30000}),c=await gscClient(env,{fetchImpl:g.fetchImpl});
  const body={startDate:'2026-09-02',endDate:'2026-11-30',dimensions:['page'],type:'web'};
  const paged=await queryAll(c,'sc-domain:s0.com',body,{pageSize:5000});
  assert.equal(paged.length,12000);assert.deepEqual(g.bodies.map(b=>[b.startRow||0,b.rowLimit]),[[0,5000],[5000,5000],[10000,5000]]);
  assert.equal((await queryAll(c,'sc-domain:s0.com',body)).length,12000);assert.equal(g.n.query,4);
  assert.equal((await queryAll(c,'sc-domain:s1.com',body)).length,25000,'capped at 25,000 rows');
  const demand=await gscDemand([{domain:'s0.com'}],env,()=>{},{client:c});
  assert.equal(Object.keys(demand).length,12000,'demand reads every page, not the first 5,000');
});

test('sites run 4 at a time: never more than 4 queries in flight, and more than 1',async()=>{
  at('2026-12-03T08:00:00Z');
  const g=google({delay:15});await cycle(g,null);
  assert.ok(g.peak<=4&&g.peak>1,'peak in flight '+g.peak);
});

test('the cache key is the endDate three days back',()=>{
  assert.equal(gscEndDate(Date.parse('2026-12-03T00:00:01Z')),'2026-11-30');
  assert.equal(gscEndDate(Date.parse('2026-12-03T23:59:59Z')),'2026-11-30');
});

// T6-C3 / W1-T6-S1: a row's numbers and its from/to come from one window. When one of the two queries falls back to the
// previous day, the other is read from the previous day too; when it cannot be, the site is left out for the cycle.
test('search performance never mixes a live query with a stale one: both stale, or the site is dropped',async()=>{
  const dir=await tmp(),sites=[{domain:'s0.com'}],perf=async(g,logs=[])=>searchPerformance({client:await gscClient(env,{fetchImpl:g.fetchImpl,cacheDir:dir}),sites,log:m=>logs.push(m)});
  at('2026-12-03T08:00:00Z');await perf(google());
  at('2026-12-04T08:00:00Z');
  const logs=[],pagesFail=await perf(google({clicks:999,rowsFor:()=>7,failWhen:b=>!!b.dimensions}),logs);
  assert.deepEqual(pagesFail.map(r=>[r.clicks,r.impressions,r.pages_with_impressions,r.from,r.to]),[[5,100,2,'2026-11-24','2026-11-30']],'live totals are not labelled with the stale dates');
  assert.ok(logs.some(l=>/using the answer for 2026-11-24 to 2026-11-30/.test(l)));
  const later=await perf(google({clicks:999,rowsFor:()=>7}));
  assert.deepEqual(later.map(r=>[r.clicks,r.pages_with_impressions,r.from,r.to]),[[999,7,'2026-11-25','2026-12-01']],'a later cycle that answers live is all live');
  await rm(dir,{recursive:true});
  const dir1=await tmp(),perf1=async g=>searchPerformance({client:await gscClient(env,{fetchImpl:g.fetchImpl,cacheDir:dir1}),sites});
  at('2026-12-03T08:00:00Z');await perf1(google());
  at('2026-12-04T08:00:00Z');
  const totalsFail=await perf1(google({clicks:999,rowsFor:()=>7,failWhen:b=>!b.dimensions}));
  assert.deepEqual(totalsFail.map(r=>[r.clicks,r.pages_with_impressions,r.from,r.to]),[[5,2,'2026-11-24','2026-11-30']],'live pages are not labelled with the stale dates');
  await rm(dir1,{recursive:true});
  // No previous-day totals to pair with the stale pages: the site is left out rather than mixed.
  const dir2=await tmp(),perf2=async g=>searchPerformance({client:await gscClient(env,{fetchImpl:g.fetchImpl,cacheDir:dir2}),sites});
  at('2026-12-03T08:00:00Z');assert.deepEqual(await perf2(google({failWhen:b=>!b.dimensions})),[]);
  at('2026-12-04T08:00:00Z');assert.deepEqual(await perf2(google({clicks:999,failWhen:b=>!!b.dimensions})),[]);
  await rm(dir2,{recursive:true});
});
test('a paged query is all live or all from the previous day, never some pages of each',async()=>{
  const dir=await tmp(),body={startDate:'2026-09-02',endDate:'2026-11-30',dimensions:['page'],type:'web'};
  at('2026-12-03T08:00:00Z');
  let c=await gscClient(env,{fetchImpl:google({rowsFor:()=>12000}).fetchImpl,cacheDir:dir});
  assert.equal((await queryAll(c,'sc-domain:s0.com',body,{pageSize:5000})).length,12000);await c.flush();
  at('2026-12-04T08:00:00Z');
  c=await gscClient(env,{fetchImpl:google({rowsFor:()=>13000,failWhen:b=>b.startRow===5000}).fetchImpl,cacheDir:dir});
  const rows=await queryAll(c,'sc-domain:s0.com',{...body,startDate:'2026-09-03',endDate:'2026-12-01'},{pageSize:5000});
  assert.equal(rows.length,12000,'every page from the previous day');assert.deepEqual(rows.stale,{from:'2026-09-02',to:'2026-11-30',error:'http_503'});
  await rm(dir,{recursive:true});
});

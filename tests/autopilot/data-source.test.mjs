// Data publishing separated from code deploys (Dec 2026): cycle commits skip the Pages build, so the dashboard reads the newest
// committed data from GitHub's copy on main and falls back to the deployed copy. Mocked fetch only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {fetchData,readsFromGitHub,GITHUB_DATA}=await import('../../public/data-source.js?t='+Date.now());

const res=(body,status=200,headers={})=>new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const SUM={generated_at:'2026-12-13T05:08:47Z'},OLD={generated_at:'2026-12-10T00:00:00Z'},BOX={alg:'AES-256-GCM',v:2,ct:'x'};
const mock=routes=>{const calls=[];const f=async(url,init)=>{calls.push({url,init});const r=routes[url];if(r instanceof Error)throw r;return typeof r==='function'?r():r??res('',404)};f.calls=calls;return f};

test('the production site reads GitHub\'s copy on main first, raw, revalidated, with no preflight-triggering header',async()=>{
  const f=mock({[GITHUB_DATA('autopilot.json')]:()=>res(SUM),'/data/autopilot.json':()=>res(OLD)});
  const d=await fetchData('autopilot.json',{fetchImpl:f,host:'backlink-command-center.pages.dev'});
  assert.deepEqual(d,{json:SUM,source:'github'});assert.equal(f.calls.length,1,'the deployed copy is not asked');
  assert.equal(f.calls[0].url,'https://api.github.com/repos/douphealth/backlink-command-center/contents/public/data/autopilot.json?ref=main');
  assert.equal(f.calls[0].init.cache,'no-cache');assert.deepEqual(Object.keys(f.calls[0].init.headers),['Accept']);
  assert.ok(readsFromGitHub('60609e46.backlink-command-center.pages.dev'),'a preview deployment too');
});

test('anything but a well-formed file from GitHub falls back to the deployed copy; other hosts never ask GitHub',async()=>{
  for(const gh of [res({message:'Not Found'},404),res({state:'active'}),res('<html>',200,{'content-type':'text/html'}),new TypeError('Failed to fetch')]){
    const f=mock({[GITHUB_DATA('vault.json')]:gh,'/data/vault.json':()=>res(BOX)});
    assert.deepEqual(await fetchData('vault.json',{fetchImpl:f,host:'backlink-command-center.pages.dev'}),{json:BOX,source:'deployed'});
  }
  const f=mock({'/data/autopilot.json':()=>res(OLD)});
  for(const host of ['localhost','127.0.0.1','backlink-command-center.pages.dev.evil.example','evil-backlink-command-center.pages.dev'])
    assert.deepEqual(await fetchData('autopilot.json',{fetchImpl:f,host}),{json:OLD,source:'deployed'},host);
  assert.ok(f.calls.every(c=>c.url==='/data/autopilot.json'));
  await assert.rejects(fetchData('../secrets.json',{fetchImpl:f}),/unknown data file/);
});

test('a summary hash binds its exact vault; mismatched current or fallback bytes never unlock',async()=>{
  const {createHash}=await import('node:crypto'),expectedSha256=createHash('sha256').update(JSON.stringify(BOX)).digest('hex'),host='backlink-command-center.pages.dev';
  const wrong={...BOX,ct:'other'},f=mock({[GITHUB_DATA('vault.json')]:()=>res(wrong),'/data/vault.json':()=>res(BOX)});
  assert.deepEqual(await fetchData('vault.json',{fetchImpl:f,host,expectedSha256}),{json:BOX,source:'deployed'});
  const bad=mock({[GITHUB_DATA('vault.json')]:()=>res(wrong),'/data/vault.json':()=>res(wrong)});
  assert.equal(await fetchData('vault.json',{fetchImpl:bad,host,expectedSha256}),null);
});

test('rate-limited: GitHub is not asked again until the reset; both unreachable is "offline"',async()=>{
  const reset=String(Math.floor(Date.now()/1000)+600);
  const f=mock({[GITHUB_DATA('autopilot.json')]:()=>res({message:'API rate limit exceeded'},403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':reset}),'/data/autopilot.json':()=>res(OLD)});
  const host='backlink-command-center.pages.dev';
  assert.equal((await fetchData('autopilot.json',{fetchImpl:f,host})).source,'deployed');
  await fetchData('autopilot.json',{fetchImpl:f,host});
  assert.equal(f.calls.filter(c=>c.url.startsWith('https://api.github.com/')).length,1);
  const down=mock({'/data/autopilot.json':new TypeError('Failed to fetch')});
  await assert.rejects(fetchData('autopilot.json',{fetchImpl:down,host:'localhost'}),e=>e.offline===true);
});

test('the cycle commit skips the Cloudflare Pages build (data only); the CSP already allows the GitHub read',()=>{
  const yml=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
  assert.match(yml,/git commit -m "\[CF-Pages-Skip\] autopilot: \$\(date -u \+%Y-%m-%dT%H:%MZ\) cycle"/);
  assert.doesNotMatch(yml,/\[skip ci\]|\[ci skip\]|\[no ci\]|\[skip actions\]/i,'no GitHub Actions skip keyword: checks on main still run');
  const add=yml.slice(yml.indexOf('cp "$R/autopilot.json"'),yml.indexOf('git commit -m "[CF-Pages-Skip]'));
  assert.deepEqual([...add.matchAll(/git add (\S+)/g)].map(m=>m[1]),['public/data/autopilot.json','public/data/vault.json'],'only data files are in a skipped commit');
  assert.match(readFileSync(new URL('../../public/_headers',import.meta.url),'utf8'),/connect-src 'self' https:\/\/api\.github\.com/);
});

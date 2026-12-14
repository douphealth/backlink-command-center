// Data publishing separated from code deploys (Dec 2026): cycle commits skip the Pages build, so the dashboard reads the newest
// committed data from GitHub's copy on main and falls back to the deployed copy. Mocked fetch only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {fetchData,readsFromGitHub,GITHUB_DATA,GITHUB_HEAD,RAW_DATA,resetDataSource}=await import('../../public/data-source.js?t='+Date.now());
const SHA='2578cc77acfb87c2614b5aadb7e4ace0ea8b65ca',text=(b,status=200,headers={})=>new Response(b,{status,headers:{'content-type':'application/vnd.github.sha; charset=utf-8',...headers}});
test.beforeEach(()=>resetDataSource());

const res=(body,status=200,headers={})=>new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const SUM={generated_at:'2026-12-13T05:08:47Z'},OLD={generated_at:'2026-12-10T00:00:00Z'},BOX={alg:'AES-256-GCM',v:2,ct:'x'};
const mock=routes=>{const calls=[];const f=async(url,init)=>{calls.push({url,init});const r=routes[url];if(r instanceof Error)throw r;return typeof r==='function'?r():r??res('',404)};f.calls=calls;return f};

test('the production site reads main\'s commit id, then the compressed raw file at that commit; summary and vault share it',async()=>{
  const f=mock({[GITHUB_HEAD]:()=>text(SHA),[RAW_DATA(SHA,'autopilot.json')]:()=>res(SUM),[RAW_DATA(SHA,'vault.json')]:()=>res(BOX),'/data/autopilot.json':()=>res(OLD)});
  const host='backlink-command-center.pages.dev';
  assert.deepEqual(await fetchData('autopilot.json',{fetchImpl:f,host}),{json:SUM,source:'github'});
  assert.deepEqual(await fetchData('vault.json',{fetchImpl:f,host}),{json:BOX,source:'github'});
  assert.deepEqual(f.calls.map(c=>c.url),[GITHUB_HEAD,RAW_DATA(SHA,'autopilot.json'),RAW_DATA(SHA,'vault.json')],'one commit lookup for both files; the deployed copy is not asked');
  assert.equal(RAW_DATA(SHA,'vault.json'),`https://raw.githubusercontent.com/douphealth/backlink-command-center/${SHA}/public/data/vault.json`);
  assert.equal(f.calls[0].init.cache,'no-cache');assert.deepEqual(f.calls[0].init.headers,{Accept:'application/vnd.github.sha'},'a safelisted header only: no preflight');
  assert.equal(f.calls[1].init.headers,undefined,'the raw read sends no header at all');
  assert.ok(readsFromGitHub('60609e46.backlink-command-center.pages.dev'),'a preview deployment too');
});

test('the raw host failing falls back to the contents API on main; a malformed commit id is never used in a URL',async()=>{
  const host='backlink-command-center.pages.dev';
  const f=mock({[GITHUB_HEAD]:()=>text(SHA),[RAW_DATA(SHA,'autopilot.json')]:new TypeError('Failed to fetch'),[GITHUB_DATA('autopilot.json')]:()=>res(SUM)});
  assert.deepEqual(await fetchData('autopilot.json',{fetchImpl:f,host}),{json:SUM,source:'github'});
  assert.equal(f.calls.at(-1).url,GITHUB_DATA('autopilot.json'));assert.deepEqual(Object.keys(f.calls.at(-1).init.headers),['Accept']);
  resetDataSource();
  const g=mock({[GITHUB_HEAD]:()=>text('../../evil'),[GITHUB_DATA('autopilot.json')]:()=>res(SUM)});
  assert.deepEqual(await fetchData('autopilot.json',{fetchImpl:g,host}),{json:SUM,source:'github'});
  assert.ok(g.calls.every(c=>!c.url.includes('raw.githubusercontent.com')));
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
  assert.equal(f.calls.filter(c=>c.url.startsWith('https://api.github.com/')).length,2,'the commit lookup and the contents read, once each');
  const down=mock({'/data/autopilot.json':new TypeError('Failed to fetch')});
  await assert.rejects(fetchData('autopilot.json',{fetchImpl:down,host:'localhost'}),e=>e.offline===true);
});

test('the cycle commit skips the Cloudflare Pages build (data only); the CSP already allows the GitHub read',()=>{
  const yml=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
  assert.match(yml,/git commit -m "\[CF-Pages-Skip\] autopilot: \$\(date -u \+%Y-%m-%dT%H:%MZ\) cycle"/);
  assert.doesNotMatch(yml,/\[skip ci\]|\[ci skip\]|\[no ci\]|\[skip actions\]/i,'no GitHub Actions skip keyword: checks on main still run');
  const add=yml.slice(yml.indexOf('cp "$R/autopilot.json"'),yml.indexOf('git commit -m "[CF-Pages-Skip]'));
  assert.deepEqual([...add.matchAll(/git add (\S+)/g)].map(m=>m[1]),['public/data/autopilot.json','public/data/vault.json'],'only data files are in a skipped commit');
  assert.match(readFileSync(new URL('../../public/_headers',import.meta.url),'utf8'),/connect-src 'self' https:\/\/api\.github\.com https:\/\/raw\.githubusercontent\.com /);
});

// ACT-3: outbound HTTP requests counted per cycle stage (integers only, no host or URL), published as stages.<name>.http and
// summary.http_total. The counter is a transparent pass-through: same response, same error. Mocked fetch only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutopilot,httpCounter} from '../../scripts/autopilot/run.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const resp=(body,{status=200,type='text/html; charset=utf-8',headers={}}={})=>new Response(body,{status,headers:{'content-type':type,...headers}});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const ZERO={requests:0,ok:0,redirect:0,client_error:0,server_error:0,failed:0};

test('the counter passes every answer and error through unchanged and buckets them by stage',async()=>{
  const answers={'/ok':()=>resp('x'),'/moved':()=>new Response(null,{status:301,headers:{location:'/ok'}}),'/nm':()=>new Response(null,{status:304}),
    '/gone':()=>resp('',{status:404}),'/down':()=>resp('',{status:503}),'/boom':()=>{throw new TypeError('fetch failed')}};
  const raw=async url=>answers[new URL(url).pathname]();
  const c=httpCounter(raw);
  const r=await c.run('crawl',()=>c.fetch('https://a.com/ok'));assert.equal(await r.text(),'x');
  await c.run('crawl',async()=>{for(const p of ['/moved','/nm','/gone','/down'])await c.fetch('https://a.com'+p)});
  await assert.rejects(c.run('crawl',()=>c.fetch('https://a.com/boom')),/fetch failed/,'errors are rethrown as they are');
  await c.fetch('https://a.com/ok'); // outside any stage
  assert.deepEqual(c.by.crawl,{requests:6,ok:1,redirect:2,client_error:1,server_error:1,failed:1});
  assert.deepEqual(c.by.other,{...ZERO,requests:1,ok:1});
});

test('a request a stage makes after its time budget ran out still counts for that stage',async()=>{
  const c=httpCounter(async()=>resp('x'));
  let late;
  // The stage returns (its `until` race is lost) while its work goes on and fetches later.
  await c.run('broken_links',async()=>{late=wait(30).then(()=>c.fetch('https://a.com/late'));});
  await c.run('exchanges',()=>c.fetch('https://a.com/now'));
  await late;
  assert.equal(c.by.broken_links.requests,1);assert.equal(c.by.exchanges.requests,1);assert.equal(c.by.other,undefined);
});

test('a whole cycle publishes per-stage request counts and a total, numbers only',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-http-'));
  try{
    const paths={summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')};
    await writeFile(paths.summary,'{}');
    const own=SITES.map(s=>s.domain),ours=h=>own.some(d=>h===d||h.endsWith('.'+d));let ownCalls=0,all=0;
    const f=async url=>{all++;const u=new URL(url);if(ours(u.hostname))ownCalls++;
      if(u.pathname==='/robots.txt')return resp('',{status:404});
      if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url></urlset>`,{type:'application/xml'});
      if(/\.xml$/.test(u.pathname))return resp('',{status:404});
      return resp(`<html><head><title>G</title></head><body><main><p>${'word '.repeat(400)}</p></main></body></html>`);};
    const {summary}=await runAutopilot({env:{SENDER_NAME:'Alex'},argv:[],fetchImpl:f,paths});
    const h=summary.stages.crawl.http;
    assert.equal(h.requests,ownCalls,'every request to our sites in this cycle is the crawl\'s');
    assert.equal(h.ok+h.redirect+h.client_error+h.server_error+h.failed,h.requests);
    assert.ok(h.client_error>0&&h.ok>0);
    assert.equal(summary.http_total.requests,all,'the total covers every request, in a stage or not');
    for(const [name,s] of Object.entries(summary.stages))if(s.http)for(const [k,v] of Object.entries(s.http))assert.ok(Number.isInteger(v)&&v>=0,`${name}.${k}`);
    for(const [k,v] of Object.entries(summary.http_total))assert.ok(Number.isInteger(v)&&v>=0,k);
    assert.equal(summary.stages.prospects.http,undefined,'a skipped stage has no counts');
  }finally{await rm(dir,{recursive:true,force:true})}
});

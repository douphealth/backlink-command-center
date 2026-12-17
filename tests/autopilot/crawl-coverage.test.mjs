// CC-1 / CC-3: progressive sitemap coverage. Each cycle fetches a bounded, rotating share of every site's sitemap (configured
// assets and failing pages first, then pages whose lastmod changed, then pages never fetched, then the oldest), and the crawl
// cache is merged across cycles instead of being replaced by one fixed slice. Mocked fetch and a mocked clock only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {crawlPortfolio,discoverSite,planCrawl,lastmodMs,siteBudget,mergeCrawlCache,CRAWL_BUDGET} from '../../scripts/autopilot/crawl.mjs';

const DAY=864e5,T0=Date.parse('2026-12-01T00:00:00Z');
const resp=(body,{status=200,type='text/html; charset=utf-8'}={})=>new Response(body,{status,headers:{'content-type':type}});
const page=path=>`<html><head><title>T ${path}</title><link rel="canonical" href="https://SITE${path}"></head><body><main><h1>H</h1><p>${'word '.repeat(350)}</p></main></body></html>`;
/** A site whose one sitemap lists `entries` ([{path,lastmod}]); counts every page request by path. */
function siteMock(domain,entries,hits=new Map()){
  const xml=()=>`<urlset>${entries.map(e=>`<url><loc>https://${domain}${e.path}</loc>${e.lastmod?`<lastmod>${e.lastmod}</lastmod>`:''}</url>`).join('')}</urlset>`;
  return {hits,entries,fetch:async url=>{
    const u=new URL(url);if(u.hostname!==domain)return null;
    if(u.pathname==='/robots.txt')return resp(`Sitemap: https://${domain}/sitemap.xml`,{type:'text/plain'});
    if(u.pathname==='/sitemap.xml')return resp(xml(),{type:'application/xml'});
    if(/\.xml$/.test(u.pathname))return resp('nope',{status:404});
    hits.set(u.pathname,(hits.get(u.pathname)||0)+1);return resp(page(u.pathname).replace('SITE',domain));
  }};
}
const combine=mocks=>async url=>{for(const m of mocks){const r=await m.fetch(url);if(r)return r}return resp('nope',{status:404})};
/** Runs `cycles` crawl cycles, `stepMs` apart, merging the cache the way run.mjs does. */
async function cycles(t,sites,fetchImpl,{n,stepMs=DAY/10,opts={}}){
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache={};const out=[];
  for(let i=0;i<n;i++){
    t.mock.timers.setTime(T0+i*stepMs);
    const crawl=await crawlPortfolio(sites,{cache,fetchImpl,retryMs:0,...opts});
    cache=mergeCrawlCache(cache,crawl,{now:Date.now()});out.push(crawl);
  }
  return {cache,out};
}

test('CC-3: lastmod is compared as a date, not as a string (UTC offsets, date-only, invalid)',()=>{
  // fetched 12:00Z, lastmod 10:00-05:00 = 15:00Z: changed after the fetch (the string compare said unchanged).
  assert.ok(lastmodMs('2026-12-03T10:00:00-05:00')>Date.parse('2026-12-03T12:00:00Z'));
  assert.equal('2026-12-03T12:00:00Z'<'2026-12-03T10:00:00-05:00',false,'the old string comparison missed this change');
  // fetched 09:00Z, lastmod 10:00+02:00 = 08:00Z: unchanged since the fetch (the string compare said changed).
  assert.ok(lastmodMs('2026-12-03T10:00:00+02:00')<Date.parse('2026-12-03T09:00:00Z'));
  assert.equal('2026-12-03T09:00:00Z'<'2026-12-03T10:00:00+02:00',true,'the old string comparison wasted a fetch here');
  // date-only: 00:00Z that day, as before.
  assert.equal(lastmodMs('2026-12-03'),Date.parse('2026-12-03T00:00:00Z'));
  assert.equal(lastmodMs('2026-12-03T10:00:00'),Date.parse('2026-12-03T10:00:00Z'),'no offset is read as UTC, never as the runner\'s local time');
  for(const bad of ['',null,undefined,'yesterday','12/03/2026','2026-13-45','<x>'])assert.ok(Number.isNaN(lastmodMs(bad)),String(bad));
  // The three cases through planCrawl: a missed change, a wasted fetch, and a date-only lastmod.
  const now=Date.parse('2026-12-03T16:00:00Z'),rec=at=>({status:200,canonical:'x',fetched_at:at});
  const list=[{url:'https://a.com/1',lastmod:'2026-12-03T10:00:00-05:00'},{url:'https://a.com/2',lastmod:'2026-12-03T10:00:00+02:00'},{url:'https://a.com/3',lastmod:'2026-12-03'}];
  const cache={'https://a.com/1':rec('2026-12-03T12:00:00Z'),'https://a.com/2':rec('2026-12-03T09:00:00Z'),'https://a.com/3':rec('2026-12-03T05:00:00Z')};
  const {due,reuse}=planCrawl(list,cache,{now,budget:60});
  assert.deepEqual(due.map(x=>x.url),['https://a.com/1']);assert.deepEqual(reuse.map(x=>x.url).sort(),['https://a.com/2','https://a.com/3']);
});

test('CC-1: the per-site budget grows with the sitemap, within 60..250 per cycle',()=>{
  assert.deepEqual([0,30,1800,1801,6242,7500,9000,50000].map(n=>siteBudget(n)),[60,60,60,61,209,250,250,250]);
  assert.equal(CRAWL_BUDGET.cycleCap,1500);
});

test('CC-1 (a): a 1,000-URL sitemap with a budget of 100 is fully fetched in 10 cycles, each URL exactly once',async t=>{
  const entries=Array.from({length:1000},(_,i)=>({path:`/p/${i}`,lastmod:new Date(T0-(i+1)*36e5).toISOString()}));
  const m=siteMock('rotate.com',entries);
  const {cache,out}=await cycles(t,[{domain:'rotate.com',assets:[]}],m.fetch,{n:10,opts:{perSite:100}});
  assert.equal(m.hits.size,1000,'every URL fetched');assert.ok([...m.hits.values()].every(v=>v===1),'none twice');
  assert.equal(Object.keys(cache).length,1000,'the cache keeps every record');
  const last=out.at(-1)[0];
  assert.equal(last.pages.length,1000,'the crawl result carries every known record');
  assert.deepEqual(last.coverage,{discovered:1000,known:1000,fresh_14d:1000,never:0,fetched_now:100,oldest_days:0.9});
  assert.equal(out[0][0].coverage.never,900);assert.equal(out[0][0].coverage.fetched_now,100);
  // Newest lastmod first on the first pass.
  assert.ok(out[0][0].pages.every(p=>Number(p.url.split('/').pop())<100));
});

test('CC-1 (b): pages without lastmod (hubs) are reached within one pass of the sitemap, not starved',async t=>{
  const entries=[...Array.from({length:50},(_,i)=>({path:`/hub/${i}`})),...Array.from({length:900},(_,i)=>({path:`/t/${i}`,lastmod:new Date(T0-i*36e5).toISOString()}))];
  const m=siteMock('mixed.com',entries),budget=100;
  await cycles(t,[{domain:'mixed.com',assets:[]}],m.fetch,{n:Math.ceil(950/budget),opts:{perSite:budget}});
  for(let i=0;i<50;i++)assert.equal(m.hits.get(`/hub/${i}`),1,`hub ${i}`);
  assert.equal(m.hits.size,950);
});

test('CC-1 (c): a changed lastmod (with an offset) is refetched next cycle ahead of never-fetched URLs, within half the budget',async t=>{
  const entries=Array.from({length:600},(_,i)=>({path:`/p/${i}`,lastmod:'2026-11-01T00:00:00+02:00'}));
  const m=siteMock('changed.com',entries);
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache={};const run=async()=>{const crawl=await crawlPortfolio([{domain:'changed.com',assets:[]}],{cache,fetchImpl:m.fetch,retryMs:0,perSite:100});cache=mergeCrawlCache(cache,crawl,{now:Date.now()});return crawl[0]};
  await run();assert.equal(m.hits.size,100);
  // 80 of the fetched pages change, 2 hours after the fetch, in a +02:00 lastmod.
  t.mock.timers.setTime(T0+4*36e5);
  for(let i=0;i<80;i++)entries[i].lastmod='2026-12-01T04:00:00+02:00'; // 02:00Z, after the 00:00Z fetch
  m.hits.clear();await run();
  const changedRefetched=[...m.hits.keys()].filter(p=>Number(p.split('/').pop())<80).length;
  assert.equal(changedRefetched,50,'changed pages take at most half the budget');
  assert.equal(m.hits.size,100,'the rest of the budget goes to never-fetched pages');
  m.hits.clear();t.mock.timers.setTime(T0+8*36e5);await run();
  assert.equal([...m.hits.keys()].filter(p=>Number(p.split('/').pop())<80).length,30,'the remaining changed pages come next cycle');
  // An unchanged page is never refetched for its lastmod alone, whatever its offset.
  const plan=planCrawl([{url:'https://changed.com/p/599',lastmod:'2026-12-01T01:00:00+02:00'}],{'https://changed.com/p/599':{status:200,canonical:'x',fetched_at:'2026-12-01T00:00:00Z'}},{now:T0+DAY,budget:100});
  assert.equal(plan.due.length,0);
});

test('CC-1 (d): fetches per cycle stay within the global cap across sites',async t=>{
  const domains=['one.com','two.com','three.com','four.com'],sites=domains.map(domain=>({domain,assets:[]}));
  const mocks=domains.map(d=>siteMock(d,Array.from({length:200},(_,i)=>({path:`/p/${i}`,lastmod:'2026-11-01'}))));
  const total=()=>mocks.reduce((n,m)=>n+[...m.hits.values()].reduce((a,b)=>a+b,0),0);
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache={},before=0;
  for(let i=0;i<4;i++){
    t.mock.timers.setTime(T0+i*DAY/10);
    const crawl=await crawlPortfolio(sites,{cache,fetchImpl:combine(mocks),retryMs:0,budget:{...CRAWL_BUDGET,cycleCap:150}});
    cache=mergeCrawlCache(cache,crawl,{now:Date.now()});
    const n=total()-before;before=total();
    assert.ok(n<=150,`cycle ${i}: ${n} fetches`);assert.equal(crawl.reduce((a,s)=>a+s.coverage.fetched_now,0),n);
  }
  assert.equal(before,600,'the cap is used in full every cycle');
});

test('CC-1 (e): past the deadline nothing more is fetched and cached records are reused',async t=>{
  const entries=Array.from({length:120},(_,i)=>({path:`/p/${i}`,lastmod:'2026-11-01'}));
  const m=siteMock('late.com',entries);
  t.mock.timers.enable({apis:['Date'],now:T0});
  const first=await crawlPortfolio([{domain:'late.com',assets:[]}],{fetchImpl:m.fetch,retryMs:0,perSite:60});
  const cache=mergeCrawlCache({},first,{now:Date.now()});m.hits.clear();
  t.mock.timers.setTime(T0+20*DAY);
  const [s]=await crawlPortfolio([{domain:'late.com',assets:[]}],{cache,fetchImpl:m.fetch,retryMs:0,perSite:60,deadline:Date.now()-1});
  assert.equal(m.hits.size,0,'no page requested after the deadline');
  assert.equal(s.pages.length,60,'every cached record is still in the result');assert.equal(s.coverage.fetched_now,0);assert.equal(s.coverage.fresh_14d,0);
});

test('CC-1: discovery returns the whole sitemap, not the first 900 URLs',async()=>{
  const entries=Array.from({length:6300},(_,i)=>({path:`/tender/${i}`,lastmod:i%2?'2026-11-02':undefined}));
  const m=siteMock('big.com',entries);
  const r=await discoverSite({domain:'big.com',assets:[]},{fetchImpl:m.fetch,retryMs:0});
  assert.equal(r.urls.length,6300);assert.equal(r.discovered,6300);assert.equal(r.truncated,undefined);
  const capped=await discoverSite({domain:'big.com',assets:[]},{fetchImpl:m.fetch,retryMs:0,maxUrls:1000});
  assert.equal(capped.urls.length,1000);assert.equal(capped.truncated,true);
});

test('CC-1: a whole cycle merges the crawl cache, and publishes coverage counts per site and in total',async()=>{
  const {mkdtemp,readFile,writeFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const {runAutopilot}=await import('../../scripts/autopilot/run.mjs');
  const dir=await mkdtemp(join(tmpdir(),'lf-crawl-cycle-'));
  try{
    const paths={summary:join(dir,'autopilot.json'),vault:join(dir,'vault.json'),cache:join(dir,'crawl.json')};
    await writeFile(paths.summary,JSON.stringify({funnel:{}}));
    let pageHits=0;
    const f=async url=>{const u=new URL(url);
      if(u.pathname==='/robots.txt')return resp('',{status:404});
      if(u.pathname==='/sitemap.xml')return resp(`<urlset>${Array.from({length:70},(_,i)=>`<url><loc>https://${u.hostname}/guide-${i}/</loc><lastmod>2026-11-0${1+i%9}</lastmod></url>`).join('')}</urlset>`,{type:'application/xml'});
      if(/\.xml$/.test(u.pathname))return resp('',{status:404});
      pageHits++;return resp(page(u.pathname).replace('SITE',u.hostname));};
    // A stale record of a URL no sitemap lists any more, and one listed 40 days ago: the second is dropped by the merge.
    const old=new Date(Date.now()-40*DAY).toISOString();
    const {SITES}=await import('../../functions/_lib/sites.js');const d=SITES[0].domain;
    await writeFile(paths.cache,JSON.stringify({[`https://${d}/retired`]:{site:d,url:`https://${d}/retired`,status:200,fetched_at:old,last_listed:old}}));
    const {summary}=await runAutopilot({env:{SENDER_NAME:'Alex'},argv:[],fetchImpl:f,paths});
    const site=summary.sites.find(s=>s.domain===d);
    assert.deepEqual(Object.keys(site.coverage).sort(),['discovered','fetched_now','fresh_14d','known','never','oldest_days']);
    assert.ok(Object.values(site.coverage).every(v=>typeof v==='number'),'counts only');
    const n=70+(SITES[0].assets||[]).length; // the sitemap plus the site's configured assets
    assert.equal(site.coverage.discovered,n);assert.equal(site.coverage.fetched_now,60,'60 a cycle for a small site');assert.equal(site.coverage.never,n-60);
    assert.equal(summary.totals.crawl_fetched,pageHits);assert.equal(summary.totals.pages_crawled,summary.sites.reduce((n,s)=>n+s.coverage.fresh_14d,0));
    assert.equal(summary.stages.crawl.result.fetched,pageHits);
    const day=summary.history.at(-1);assert.equal(typeof day.crawl_coverage_pct,'number');assert.ok(day.crawl_coverage_pct>80&&day.crawl_coverage_pct<90,String(day.crawl_coverage_pct));
    const cache=JSON.parse(await readFile(paths.cache,'utf8'));
    assert.equal(cache[`https://${d}/retired`],undefined,'a URL unlisted for 40 days is dropped');
    assert.equal(Object.values(cache).filter(r=>r.site===d).length,60);
    assert.ok(Object.values(cache).every(r=>r.last_listed),'every record says when a sitemap last listed it');
    // The next cycle fetches the rest and refetches nothing.
    pageHits=0;const second=(await runAutopilot({env:{SENDER_NAME:'Alex'},argv:[],fetchImpl:f,paths})).summary;
    assert.equal(second.sites.find(s=>s.domain===d).coverage.fetched_now,n-60);assert.equal(second.sites.find(s=>s.domain===d).coverage.never,0);
    assert.equal(Object.values(JSON.parse(await readFile(paths.cache,'utf8'))).filter(r=>r.site===d).length,n);
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('a sitemap refused by an edge firewall names it and says it blocks Autopilot, not necessarily Google (headers only, no bypass)',async()=>{
  const {firewallOf,discoverSite}=await import('../../scripts/autopilot/crawl.mjs');
  const {sitemapProblem}=await import('../../scripts/autopilot/indexation.mjs');
  const r=(status,h={})=>({status,headers:new Headers(h)});
  assert.equal(firewallOf(r(403,{'cf-mitigated':'challenge',server:'cloudflare'})),'cloudflare_challenge');
  assert.equal(firewallOf(r(403,{server:'cloudflare','cf-ray':'x'})),'cloudflare');
  assert.equal(firewallOf(r(403,{'x-sucuri-id':'1'})),'sucuri');
  assert.equal(firewallOf(r(403,{server:'nginx'})),null);assert.equal(firewallOf(r(200,{server:'cloudflare'})),null);
  const calls=[];
  const fetchImpl=async url=>{calls.push(url);
    if(url.endsWith('/robots.txt'))return new Response('Sitemap: https://ph.example/sitemap_index.xml\n',{status:200,headers:{'content-type':'text/plain'}});
    return new Response('',{status:403,headers:{server:'cloudflare','cf-ray':'abc'}})};
  const out=await discoverSite({domain:'ph.example'},{fetchImpl,retryMs:0});
  const e=out.sitemap_errors.find(x=>x.url==='https://ph.example/sitemap_index.xml');
  assert.equal(e.reason,'forbidden');assert.equal(e.firewall,'cloudflare');
  assert.match(sitemapProblem(e),/HTTP 403 from Cloudflare to Autopilot's crawler.*not necessarily Google/);
  assert.equal(calls.filter(u=>u==='https://ph.example/sitemap_index.xml').length,1,'a refusal is not retried around');
  assert.equal(sitemapProblem({status:403,reason:'forbidden'}),'answered HTTP 403','unchanged without a known firewall');
});

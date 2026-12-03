// ACT-1 / CC-4 / ACT-5 / CC-10: the crawl cache survives failed or partial sitemap reads, guessed sitemap URLs are asked for
// only when robots.txt names none that work, and the cache file is replaced atomically. Mocked fetch and clock; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crawlPortfolio,discoverSite,mergeCrawlCache,writeCacheAtomic} from '../../scripts/autopilot/crawl.mjs';

const DAY=864e5,T0=Date.parse('2026-12-01T00:00:00Z'),iso=ms=>new Date(ms).toISOString();
const resp=(body,{status=200,type='text/html; charset=utf-8',headers={}}={})=>new Response(body,{status,headers:{'content-type':type,...headers}});
const xml=b=>resp(b,{type:'application/xml'});
const urlset=(d,paths)=>`<urlset>${paths.map(p=>`<url><loc>https://${d}${p}</loc><lastmod>2026-11-01</lastmod></url>`).join('')}</urlset>`;
const page=(d,p)=>`<html><head><title>T</title><link rel="canonical" href="https://${d}${p}"></head><body><main><p>${'word '.repeat(400)}</p></main></body></html>`;
const timeout=()=>{throw new DOMException('The operation was aborted due to timeout','TimeoutError')};
const posts=Array.from({length:276},(_,i)=>`/post/${i}`),pages=Array.from({length:24},(_,i)=>`/guide/${i}`);
/** A Yoast-style site: robots names the index, which names a post and a page sitemap. `fail` maps a path to a failing answer. */
function yoast(d,{fail={},robots=`Sitemap: https://${d}/sitemap_index.xml`}={}){
  const calls=[],hits=new Map();
  const f=async url=>{
    const u=new URL(url);calls.push(u.pathname);
    if(fail[u.pathname])return fail[u.pathname]();
    if(u.pathname==='/robots.txt')return resp(robots,{type:'text/plain'});
    if(u.pathname==='/sitemap_index.xml')return xml(`<sitemapindex><sitemap><loc>https://${d}/post-sitemap.xml</loc></sitemap><sitemap><loc>https://${d}/page-sitemap.xml</loc></sitemap></sitemapindex>`);
    if(u.pathname==='/sitemap.xml'||u.pathname==='/wp-sitemap.xml')return new Response(null,{status:301,headers:{location:`https://${d}/sitemap_index.xml`}});
    if(u.pathname==='/post-sitemap.xml')return xml(urlset(d,posts));
    if(u.pathname==='/page-sitemap.xml')return xml(urlset(d,pages));
    if(/\.xml$/.test(u.pathname))return resp('nope',{status:404});
    hits.set(u.pathname,(hits.get(u.pathname)||0)+1);return resp(page(d,u.pathname));
  };
  return {f,calls,hits};
}
const SITE={domain:'retain.com',assets:[]};
const crawlOnce=(cache,fetchImpl,o={})=>crawlPortfolio([SITE],{cache,fetchImpl,retryMs:0,perSite:300,...o});

test('ACT-1 (1): a child sitemap that times out keeps its known pages, records status 0, and costs no page refetch',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  const ok=yoast('retain.com');
  let crawl=await crawlOnce({},ok.f);let cache=mergeCrawlCache({},crawl,{now:Date.now()});
  assert.equal(crawl[0].pages.length,300);assert.equal(ok.hits.size,300);
  t.mock.timers.setTime(T0+3*36e5);
  const bad=yoast('retain.com',{fail:{'/post-sitemap.xml':timeout}});
  crawl=await crawlOnce(cache,bad.f);
  const [s]=crawl;
  assert.equal(s.pages.length,300,'the 276 posts are still known');
  assert.equal(bad.hits.size,0,'no page is requested again');
  assert.deepEqual(s.sitemap_errors.map(e=>[e.status,e.reason]),[[0,'timeout']]);
  assert.equal(s.reused_known,276);assert.equal(s.sitemap_failed,1);
  cache=mergeCrawlCache(cache,crawl,{now:Date.now()});assert.equal(Object.keys(cache).length,300,'nothing evicted');
  // The posts were not listed this cycle: their last_listed stays at the last good read.
  assert.equal(cache['https://retain.com/post/0'].last_listed,iso(T0));assert.equal(cache['https://retain.com/guide/0'].last_listed,iso(T0+3*36e5));
});

test('ACT-1 (2): a robots-listed sitemap answering 403 keeps the known URLs',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache=mergeCrawlCache({},await crawlOnce({},yoast('retain.com').f),{now:Date.now()});
  t.mock.timers.setTime(T0+DAY);
  const bad=yoast('retain.com',{fail:{'/sitemap_index.xml':()=>resp('forbidden',{status:403})}});
  const [s]=await crawlOnce(cache,bad.f);
  assert.equal(s.pages.length,300);assert.equal(bad.hits.size,0);
  assert.deepEqual(s.sitemap_errors.map(e=>[e.status,e.reason]),[[403,'forbidden']]);
  // The guesses were tried (robots' sitemap gave nothing) and 404/301-to-the-failing-index add no error of their own.
  assert.ok(bad.calls.includes('/wp-sitemap.xml'));
});

test('ACT-1: a 200 answer that is not a sitemap is a failure too (not_xml)',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache=mergeCrawlCache({},await crawlOnce({},yoast('retain.com').f),{now:Date.now()});
  t.mock.timers.setTime(T0+DAY);
  const [s]=await crawlOnce(cache,yoast('retain.com',{fail:{'/page-sitemap.xml':()=>resp('<html>maintenance</html>')}}).f);
  assert.deepEqual(s.sitemap_errors.map(e=>e.reason),['not_xml']);assert.equal(s.pages.length,300);assert.equal(s.reused_known,24);
});

test('ACT-1 (3): a 503 sitemap keeps its behaviour (retried once, then known URLs checked)',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache=mergeCrawlCache({},await crawlOnce({},yoast('retain.com').f),{now:Date.now()});
  t.mock.timers.setTime(T0+DAY);
  const bad=yoast('retain.com',{fail:{'/sitemap_index.xml':()=>resp('busy',{status:503})}});
  const logs=[];const [s]=await crawlOnce(cache,bad.f,{log:m=>logs.push(m)});
  assert.equal(bad.calls.filter(p=>p==='/sitemap_index.xml').length,4,'listed once and retried once; each guess redirects to it once and is not retried');
  assert.equal(s.sitemap_errors[0].status,503);assert.equal(s.sitemap_errors[0].reason,'server');assert.equal(s.pages.length,300);
  assert.match(logs[0],/sitemap answered HTTP 503; 300 URLs known from earlier cycles are checked instead/);
});

test('ACT-1 (4): known records not listed for over 7 days are not kept alive by a failing sitemap',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  let cache=mergeCrawlCache({},await crawlOnce({},yoast('retain.com').f),{now:Date.now()});
  t.mock.timers.setTime(T0+8*DAY);
  const bad=yoast('retain.com',{fail:{'/post-sitemap.xml':timeout}});
  const [s]=await crawlOnce(cache,bad.f);
  assert.equal(s.reused_known??0,0);assert.equal(s.pages.length,24,'only the pages still listed');
  assert.equal(bad.hits.size,0,'the listed pages are still fresh (14-day interval)');
});

test('ACT-1 (5): a site with no cache whose guessed sitemaps all 404 behaves as before (no error, configured assets only)',async()=>{
  const f=async url=>{const u=new URL(url);if(u.pathname==='/robots.txt')return resp('User-agent: *',{type:'text/plain'});
    if(/\.xml$/.test(u.pathname))return resp('nope',{status:404});return resp(page('retain.com',u.pathname))};
  const [s]=await crawlPortfolio([{domain:'retain.com',assets:['https://retain.com/tool']}],{fetchImpl:f,retryMs:0});
  assert.equal(s.sitemap_errors,undefined);assert.deepEqual(s.pages.map(p=>p.url),['https://retain.com/tool']);assert.equal(s.sitemap_failed,undefined);
});

test('CC-4 / ACT-5: guessed sitemap URLs are asked for only when robots.txt names none that yields URLs',async()=>{
  const listed=yoast('guess.com');
  const r=await discoverSite({domain:'guess.com',assets:[]},{fetchImpl:listed.f,retryMs:0});
  assert.deepEqual(listed.calls,['/robots.txt','/sitemap_index.xml','/post-sitemap.xml','/page-sitemap.xml'],'a Yoast site: 4 requests (8 before)');
  assert.equal(r.discovered,300);
  const none=yoast('guess.com',{robots:'User-agent: *\nDisallow:'});
  const r2=await discoverSite({domain:'guess.com',assets:[]},{fetchImpl:none.f,retryMs:0});
  assert.ok(none.calls.includes('/sitemap_index.xml')&&none.calls.includes('/sitemap.xml')&&none.calls.includes('/wp-sitemap.xml'),'no Sitemap line: the guesses are used');
  assert.equal(r2.discovered,300);
  assert.equal(none.calls.filter(p=>p==='/post-sitemap.xml').length,1,'a guess that redirects to a sitemap already read is not parsed again');
  const gone=yoast('guess.com',{robots:'Sitemap: https://guess.com/old-sitemap.xml'});
  const r3=await discoverSite({domain:'guess.com',assets:[]},{fetchImpl:gone.f,retryMs:0});
  assert.ok(gone.calls.includes('/sitemap_index.xml'),'the listed sitemap is 404: the guesses are used');
  assert.equal(r3.discovered,300);
  // A sitemap robots.txt names that is gone is a failure (only a guessed URL may be missing): T1-C1.
  assert.deepEqual(r3.sitemap_errors,[{url:'https://guess.com/old-sitemap.xml',status:404,reason:'not_found'}]);
});

test('ACT-5: a listed sitemap that redirects to one already read is not parsed twice',async()=>{
  const m=yoast('dup.com',{robots:'Sitemap: https://dup.com/sitemap_index.xml\nSitemap: https://dup.com/sitemap.xml'});
  const r=await discoverSite({domain:'dup.com',assets:[]},{fetchImpl:m.f,retryMs:0});
  assert.equal(m.calls.filter(p=>p==='/sitemap_index.xml').length,2,'the redirect is followed once');
  assert.equal(m.calls.filter(p=>p==='/post-sitemap.xml').length,1);assert.equal(r.discovered,300);
  assert.deepEqual(r.sitemaps,['https://dup.com/sitemap_index.xml','https://dup.com/post-sitemap.xml','https://dup.com/page-sitemap.xml']);
});

test('CC-1 (f): the cache merge keeps unfetched records and drops URLs not listed for over 30 days',()=>{
  const now=T0+40*DAY,r=(site,url,listed,extra={})=>({site,url,status:200,fetched_at:iso(T0),...(listed?{last_listed:iso(listed)}:{}),...extra});
  const prev={
    'https://a.com/kept':r('a.com','https://a.com/kept',T0+20*DAY),
    'https://a.com/gone':r('a.com','https://a.com/gone',T0+5*DAY),
    'https://a.com/legacy':r('a.com','https://a.com/legacy',null),
    'https://down.com/old':r('down.com','https://down.com/old',T0),
  };
  const crawl=[{site:'a.com',pages:[r('a.com','https://a.com/new',now,{fetched_at:iso(now)})]},{site:'down.com',pages:[]}];
  const next=mergeCrawlCache(prev,crawl,{now});
  assert.deepEqual(Object.keys(next).sort(),['https://a.com/kept','https://a.com/legacy','https://a.com/new','https://down.com/old']);
  assert.equal(next['https://a.com/legacy'].last_listed,iso(now),'a record from before last_listed existed starts its 30 days now');
  assert.equal(next['https://down.com/old'].last_listed,iso(T0),'a site whose crawl returned nothing keeps every record');
  assert.equal(prev['https://a.com/legacy'].last_listed,undefined,'the previous cache is not modified');
});

test('CC-10: the cache file is replaced atomically; a crash before the rename leaves the old cache readable',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-crawl-cache-'));
  try{
    const file=join(dir,'crawl.json');
    await writeCacheAtomic(file,{'https://a.com/x':{url:'https://a.com/x'}});
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file,'utf8'))),['https://a.com/x']);
    await assert.rejects(writeCacheAtomic(file,{'https://a.com/y':{}},{rename:async()=>{throw Error('killed')}}),/killed/);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(file,'utf8'))),['https://a.com/x'],'the old cache is intact');
    assert.deepEqual(await readdir(dir),['crawl.json'],'no temporary file is left behind');
    await writeFile(file,'{"trunc');
    await writeCacheAtomic(file,{'https://a.com/z':{}});assert.deepEqual(Object.keys(JSON.parse(await readFile(file,'utf8'))),['https://a.com/z']);
  }finally{await rm(dir,{recursive:true,force:true})}
});

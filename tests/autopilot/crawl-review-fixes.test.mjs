// v8 W1-T1 review fixes: sitemap failures that must (and must not) keep a site's known URLs, a recovered site that is no
// longer reported failing, sitemap slots spent on redirects, lastmod formats, stale indexation rows and the partner index
// built from the cache. Mocked fetch and clock; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {crawlPortfolio,discoverSite,mergeCrawlCache,lastmodMs,listedCache} from '../../scripts/autopilot/crawl.mjs';
import {indexationReport} from '../../scripts/autopilot/indexation.mjs';
import {failingSites,buildPartnerIndex} from '../../scripts/autopilot/exchange.mjs';

const DAY=864e5,T0=Date.parse('2026-12-01T00:00:00Z');
const resp=(body,{status=200,type='text/html; charset=utf-8',headers={}}={})=>new Response(body,{status,headers:{'content-type':type,...headers}});
const xml=b=>resp(b,{type:'application/xml'});
const urlset=(d,paths)=>`<urlset>${paths.map(p=>`<url><loc>https://${d}${p}</loc><lastmod>2026-11-01</lastmod></url>`).join('')}</urlset>`;
const page=(d,p)=>`<html><head><title>Garden soil guide ${p}</title><link rel="canonical" href="https://${d}${p}"></head><body><main><h1>Garden soil compost guide</h1><h2>Compost basics</h2><p>${'compost soil garden nutrients mulch '.repeat(150)}</p></main></body></html>`;
const posts=Array.from({length:276},(_,i)=>`/post/${i}`),pages=Array.from({length:24},(_,i)=>`/guide/${i}`);
function yoast(d,{fail={}}={}){
  const calls=[],hits=new Map();
  const f=async url=>{
    const u=new URL(url);calls.push(u.pathname);
    if(fail[u.pathname])return fail[u.pathname]();
    if(u.pathname==='/robots.txt')return resp(`Sitemap: https://${d}/sitemap_index.xml`,{type:'text/plain'});
    if(u.pathname==='/sitemap_index.xml')return xml(`<sitemapindex><sitemap><loc>https://${d}/post-sitemap.xml</loc></sitemap><sitemap><loc>https://${d}/page-sitemap.xml</loc></sitemap></sitemapindex>`);
    if(u.pathname==='/post-sitemap.xml')return xml(urlset(d,posts));
    if(u.pathname==='/page-sitemap.xml')return xml(urlset(d,pages));
    if(/\.xml$/.test(u.pathname))return resp('nope',{status:404});
    hits.set(u.pathname,(hits.get(u.pathname)||0)+1);return resp(page(d,u.pathname));
  };
  return {f,calls,hits};
}
const SITE={domain:'retain.com',assets:[]};

test('T1-C1: a child sitemap the index lists that answers 404 keeps the site\'s known pages',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  const ok=yoast('retain.com');
  let crawl=await crawlPortfolio([SITE],{fetchImpl:ok.f,retryMs:0,perSite:300});
  const cache=mergeCrawlCache({},crawl,{now:Date.now()});assert.equal(crawl[0].pages.length,300);
  t.mock.timers.setTime(T0+3*36e5);
  const bad=yoast('retain.com',{fail:{'/post-sitemap.xml':()=>resp('not found',{status:404})}});
  crawl=await crawlPortfolio([SITE],{cache,fetchImpl:bad.f,retryMs:0,perSite:300});
  const [s]=crawl;
  assert.equal(s.pages.length,300,'the 276 posts are still in the cycle');
  assert.deepEqual(s.sitemap_errors.map(e=>[e.status,e.reason]),[[404,'not_found']]);
  assert.equal(s.reused_known,276);assert.equal(bad.hits.size,0,'no page is requested again');
  assert.equal(indexationReport(crawl).sites[0].checked,300);
});

test('T1-C2: a guessed sitemap URL that answers 403 is no failure when another guess yields the sitemap',async()=>{
  const d='noline.com',ps=Array.from({length:50},(_,i)=>`/guide/${i}`);
  const site=(blockIndex=false)=>async url=>{const u=new URL(url);
    if(u.pathname==='/robots.txt')return resp('User-agent: *\nDisallow:',{type:'text/plain'});
    if(u.pathname==='/sitemap_index.xml')return blockIndex?resp('blocked',{status:403}):xml(urlset(d,ps));
    if(u.pathname==='/sitemap.xml')return resp('nope',{status:404});
    if(u.pathname==='/wp-sitemap.xml')return resp('blocked',{status:403});
    return resp(page(d,u.pathname))};
  const logs=[];const crawl=await crawlPortfolio([{domain:d,assets:[]}],{fetchImpl:site(),retryMs:0,log:m=>logs.push(m)});
  assert.equal(crawl[0].discovered,50);assert.equal(crawl[0].sitemap_errors,undefined);assert.equal(crawl[0].sitemap_failed,undefined);
  assert.ok(!logs.some(m=>/sitemap answered/.test(m)));assert.equal(indexationReport(crawl).sites[0].alert,undefined);
  // Every guess blocked and nothing found: that is still a failure, so known URLs are kept.
  const r=await discoverSite({domain:d,assets:[]},{fetchImpl:site(true),retryMs:0});
  assert.deepEqual(r.sitemap_errors.map(e=>[e.url.replace(`https://${d}/`,''),e.reason]),[['sitemap_index.xml','forbidden'],['wp-sitemap.xml','forbidden']]);
});

test('T1-C3: a sitemap URL that answers a page instead of XML is reported as such, not as "HTTP 200"',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  const cache=mergeCrawlCache({},await crawlPortfolio([SITE],{fetchImpl:yoast('retain.com').f,retryMs:0,perSite:300}),{now:Date.now()});
  t.mock.timers.setTime(T0+DAY);
  const logs=[];
  const crawl=await crawlPortfolio([SITE],{cache,fetchImpl:yoast('retain.com',{fail:{'/page-sitemap.xml':()=>resp('<html>maintenance</html>')}}).f,retryMs:0,perSite:300,log:m=>logs.push(m)});
  const alert=indexationReport(crawl).sites[0].alert;
  assert.match(alert,/^the sitemap answered with a page instead of sitemap XML \(HTTP 200\), so 24 URLs known/);
  assert.match(logs[0],/sitemap answered with a page instead of sitemap XML \(HTTP 200\); 24 URLs known/);
  // The other wordings are unchanged.
  const one=e=>indexationReport([{site:'x.com',pages:[],sitemap_errors:[e]}]).sites[0].alert;
  assert.equal(one({status:503,reason:'server'}),'the sitemap answered HTTP 503.');
  assert.equal(one({status:0,reason:'timeout'}),'the sitemap read failed (timeout).');
});

test('T1-C4: common non-W3C lastmod forms are read as dates (UTC when no offset)',()=>{
  assert.equal(lastmodMs('2026-12-03 10:00:00'),Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(lastmodMs('2026-12-03 10:00'),Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(lastmodMs('2026-12-03 10:00:00+02:00'),Date.parse('2026-12-03T08:00:00Z'));
  assert.equal(lastmodMs('2026-12-03 10:00:00 +0200'),Date.parse('2026-12-03T08:00:00Z'));
  assert.equal(lastmodMs('2026-12'),Date.parse('2026-12-01T00:00:00Z'),'W3C year-month');
  assert.equal(lastmodMs('2026'),Date.parse('2026-01-01T00:00:00Z'),'W3C year');
  for(const bad of ['2026-13','2026-02-30 10:00','2026-12-03 25:00','yesterday','12/03/2026'])assert.ok(Number.isNaN(lastmodMs(bad)),bad);
});

test('T1-C5: stale problem rows are kept apart from the live issue list the dashboard renders',()=>{
  const now=Date.parse('2026-12-03T12:00:00Z'),at=h=>new Date(now-h*36e5).toISOString();
  const old=Array.from({length:12},(_,i)=>({url:`https://old.com/t/${i}`,status:503,technical_status:'origin_or_edge_error',fetched_at:at(5*24)}));
  const r=indexationReport([{site:'old.com',pages:[...old,{url:'https://old.com/gone',status:404,fetched_at:at(1)}]}],{now});
  assert.deepEqual(r.issues.map(x=>x.issue),['not_found'],'only live problems in issues');
  assert.equal(r.stale_issues.length,12);assert.ok(r.stale_issues.every(x=>x.stale&&x.checked_at===at(5*24)));
  assert.equal(r.stale,12);assert.equal(r.total_issues,1);
});

test('T1-SAFE-1: a site that recovers from an outage is checked again next cycle and no longer reported failing',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  const d='retain.com',paths=Array.from({length:300},(_,i)=>`/post/${i}`);let down=true;const hits=new Map();
  const f=async url=>{const u=new URL(url);
    if(u.pathname==='/robots.txt')return resp(`Sitemap: https://${d}/s.xml`,{type:'text/plain'});
    if(u.pathname==='/s.xml')return xml(urlset(d,paths));
    hits.set(u.pathname,(hits.get(u.pathname)||0)+1);
    return down?resp('Service Unavailable',{status:503}):resp(page(d,u.pathname))};
  let crawl=await crawlPortfolio([{domain:d,assets:[]}],{fetchImpl:f,retryMs:0});
  assert.equal(crawl[0].outage.stopped,true);let cache=mergeCrawlCache({},crawl,{now:Date.now()});
  assert.equal(crawl[0].pages.filter(p=>p.status===503).length,12);
  down=false;t.mock.timers.setTime(T0+2.4*36e5);hits.clear();
  crawl=await crawlPortfolio([{domain:d,assets:[]}],{cache,fetchImpl:f,retryMs:0});
  const ix=indexationReport(crawl,{now:Date.now()});
  assert.equal(crawl[0].pages.filter(p=>p.status===503).length,0,'the failed pages were asked for again');
  assert.equal(ix.sites[0].server_error,0);assert.equal(ix.sites[0].alert,undefined);assert.deepEqual([...failingSites(ix)],[]);
  // A page that is simply gone (404) waits a day before it is asked for again.
  cache=mergeCrawlCache(cache,crawl,{now:Date.now()});
  const gone='https://retain.com/post/0';cache[gone]={...cache[gone],status:404,fetched_at:new Date(Date.now()).toISOString()};
  t.mock.timers.setTime(T0+5*36e5);hits.clear();
  await crawlPortfolio([{domain:d,assets:[]}],{cache,fetchImpl:f,retryMs:0});
  assert.equal(hits.get('/post/0'),undefined);
});

test('T1-SAFE-2: child sitemaps that redirect use one of the maxSitemaps slots, not two',async()=>{
  const d='retain.com',N=25,PER=10;
  const f=async url=>{const u=new URL(url);
    if(u.pathname==='/robots.txt')return resp(`Sitemap: https://${d}/sitemap_index.xml`,{type:'text/plain'});
    if(u.protocol==='http:')return new Response(null,{status:301,headers:{location:'https://'+u.host+u.pathname}});
    if(u.pathname==='/sitemap_index.xml')return xml(`<sitemapindex>${Array.from({length:N},(_,i)=>`<sitemap><loc>http://${d}/post-sitemap${i}.xml</loc></sitemap>`).join('')}</sitemapindex>`);
    const m=u.pathname.match(/post-sitemap(\d+)\.xml/);
    if(m)return xml(`<urlset>${Array.from({length:PER},(_,j)=>`<url><loc>https://${d}/p${m[1]}-${j}/</loc></url>`).join('')}</urlset>`);
    return resp('no',{status:404})};
  const r=await discoverSite({domain:d,assets:[]},{fetchImpl:f,retryMs:0});
  assert.equal(r.discovered,250);assert.equal(r.sitemaps.length,26);
});

test('T1-SAFE-3: without a crawl this cycle, the cache offers only pages its sitemap still listed',async t=>{
  t.mock.timers.enable({apis:['Date'],now:T0});
  const d='retain.com';let paths=['/guide/keep-me-alpha-beta','/guide/removed-page-gamma-delta'];
  const f=async url=>{const u=new URL(url);
    if(u.pathname==='/robots.txt')return resp(`Sitemap: https://${d}/s.xml`,{type:'text/plain'});
    if(u.pathname==='/s.xml')return xml(urlset(d,paths));
    if(/\.xml$/.test(u.pathname))return resp('no',{status:404});
    if(!paths.includes(u.pathname))return resp('gone',{status:404});
    return resp(page(d,u.pathname))};
  const S=[{domain:d,assets:[]}];
  let cache=mergeCrawlCache({},await crawlPortfolio(S,{fetchImpl:f,retryMs:0}),{now:Date.now()});
  paths=['/guide/keep-me-alpha-beta'];
  for(let day=1;day<=20;day++){t.mock.timers.setTime(T0+day*DAY);cache=mergeCrawlCache(cache,await crawlPortfolio(S,{cache,fetchImpl:f,retryMs:0}),{now:Date.now()})}
  assert.ok(cache[`https://${d}/guide/removed-page-gamma-delta`],'the merged cache still holds the delisted record (30-day retention)');
  const urls=idx=>(idx.sites.get(d)||[]).map(e=>e.url);
  assert.deepEqual(urls(buildPartnerIndex(listedCache(cache),S)),[`https://${d}/guide/keep-me-alpha-beta`]);
  // A cache from before last_listed existed is used as it is (it was the previous cycle's crawl).
  const legacy={[`https://${d}/a`]:{site:d,url:`https://${d}/a`,status:200}};
  assert.deepEqual(Object.keys(listedCache(legacy)),[`https://${d}/a`]);
  // A site whose crawl failed for days keeps the pages its last good read listed.
  const at=ms=>new Date(ms).toISOString();
  const older={x:{site:'b.com',url:'https://b.com/x',last_listed:at(T0-9*DAY)},y:{site:'b.com',url:'https://b.com/y',last_listed:at(T0-9*DAY-36e5)},z:{site:'b.com',url:'https://b.com/z',last_listed:at(T0-12*DAY)}};
  assert.deepEqual(Object.keys(listedCache(older)).sort(),['x','y']);
});

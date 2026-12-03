import test from 'node:test';
import assert from 'node:assert/strict';
import {crawlPortfolio,discoverSite} from '../../scripts/autopilot/crawl.mjs';
import {rankPortfolio,eligiblePage} from '../../scripts/autopilot/score.mjs';
import {indexationReport,BLOCKING,ISSUES,pageIssue} from '../../scripts/autopilot/indexation.mjs';

const SITE='own.example.com';
const page=u=>`<html><head><title>Pothos watering calculator</title><link rel="canonical" href="${u}"></head><body><main><h1>Pothos watering calculator</h1>${'<p>'+'word '.repeat(1600)+'</p>'}<input><input><input></main></body></html>`;
const SM='<urlset><url><loc>https://own.example.com/private/pothos-watering-calculator</loc></url><url><loc>https://own.example.com/public/pothos-watering-calculator-2</loc></url></urlset>';
function server(robots,{robotsStatus=200}={}){
  const calls=[];
  const fetchImpl=async url=>{const u=String(url);calls.push(u);
    const r=(body,type='text/html',status=200)=>new Response(body,{status,headers:{'content-type':type}});
    if(u.endsWith('/robots.txt'))return robotsStatus===200?r(robots,'text/plain'):r('',  'text/plain',robotsStatus);
    if(u.endsWith('/sitemap_index.xml'))return r(SM,'application/xml');
    if(/sitemap/.test(u))return r('',undefined,404);
    return r(page(u));};
  return {fetchImpl,calls};
}
const crawlWith=async(robots,opts)=>{const s=server(robots,opts);const crawl=await crawlPortfolio([{domain:SITE,assets:[]}],{fetchImpl:s.fetchImpl,retryMs:1});return {crawl,calls:s.calls}};
const PRIVATE='https://own.example.com/private/pothos-watering-calculator',PUBLIC='https://own.example.com/public/pothos-watering-calculator-2';

test('AEO-3: a page robots.txt disallows for Googlebot is not ranked and is reported as robots_blocked; no extra requests',async()=>{
  const {crawl,calls}=await crawlWith('User-agent: *\nAllow: /\n\nUser-agent: Googlebot\nDisallow: /private/\n');
  assert.equal(calls.length,6,'robots.txt, 3 sitemap URLs, 2 pages: the robots.txt already fetched is reused');
  const pages=crawl[0].pages,priv=pages.find(p=>p.url===PRIVATE),pub=pages.find(p=>p.url===PUBLIC);
  assert.deepEqual(priv.robots_blocked,['googlebot']);assert.equal(pub.robots_blocked,undefined);
  assert.equal(eligiblePage(priv),false);assert.equal(eligiblePage(pub),true);
  assert.deepEqual(rankPortfolio(crawl,{topics:new Map()}).map(a=>a.url),[PUBLIC]);
  assert.ok(BLOCKING.includes('robots_blocked'));assert.equal(ISSUES.robots_blocked.severity,3);
  const ix=indexationReport(crawl);
  assert.deepEqual(ix.issues.filter(i=>i.issue==='robots_blocked').map(i=>i.url),[PRIVATE]);
  assert.equal(ix.sites[0].robots_blocked,1);assert.equal(ix.sites[0].critical,1);
  assert.deepEqual(crawl[0].robots_access,{status:'ok',http:200,blocked:{googlebot:1,bingbot:0,'oai-searchbot':0,perplexitybot:0}});
});

test('AEO-3: a Googlebot group overrides "*"; Googlebot-Image and Google-Extended do not apply to Google Search',async()=>{
  const {crawl}=await crawlWith('User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n\nUser-agent: Google-Extended\nDisallow: /\n\nUser-agent: Googlebot-Image\nDisallow: /\n');
  const by=Object.fromEntries(crawl[0].pages.map(p=>[p.url,p.robots_blocked]));
  assert.deepEqual(by[PRIVATE],['bingbot','oai-searchbot','perplexitybot'],'"*" still applies to the other agents');
  assert.equal(rankPortfolio(crawl,{topics:new Map()}).length,2,'Googlebot is allowed: both pages ranked');
  assert.equal(indexationReport(crawl).sites[0].robots_blocked,0);
});

test('AEO-3: robots.txt 503 or unreachable excludes nothing (access unknown) and adds a site note; 404 allows all',async()=>{
  for(const status of [503,0]){
    const s=server('',{robotsStatus:status===0?500:status});
    const fetchImpl=status===0?async url=>{if(String(url).endsWith('/robots.txt'))throw new TypeError('fetch failed');return s.fetchImpl(url)}:s.fetchImpl;
    // A stale robots_blocked from an earlier cycle must not gate either.
    const cache={[PRIVATE]:{site:SITE,url:PRIVATE,status:200,robots_blocked:['googlebot'],fetched_at:new Date().toISOString(),last_listed:new Date().toISOString(),title:'Pothos watering calculator',technical_status:'technically_eligible',words:1600,canonical:PRIVATE}};
    const crawl=await crawlPortfolio([{domain:SITE,assets:[]}],{fetchImpl,retryMs:1,cache});
    assert.equal(crawl[0].robots_access.status,'unknown');
    assert.ok(crawl[0].pages.every(p=>p.robots_blocked===undefined));
    assert.equal(rankPortfolio(crawl,{topics:new Map()}).length,2);
    const ix=indexationReport(crawl);
    assert.equal(ix.sites[0].robots_blocked,0);
    assert.match(ix.sites[0].alert,/robots\.txt/);assert.match(ix.sites[0].alert,/unknown/);
  }
  const {crawl}=await crawlWith('',{robotsStatus:404});
  assert.equal(crawl[0].robots_access.status,'none');
  assert.equal(rankPortfolio(crawl,{topics:new Map()}).length,2);
  assert.equal(indexationReport(crawl).sites[0].alert,undefined);
});

test('AEO-3: disallowing only an AI-search bot is an informational count; the page stays ranked',async()=>{
  const {crawl}=await crawlWith('User-agent: OAI-SearchBot\nDisallow: /private/\n\nUser-agent: PerplexityBot\nDisallow: /\n');
  const priv=crawl[0].pages.find(p=>p.url===PRIVATE);
  assert.deepEqual(priv.robots_blocked,['oai-searchbot','perplexitybot']);
  assert.equal(pageIssue(priv),null,'not an indexation issue');
  assert.equal(rankPortfolio(crawl,{topics:new Map()}).length,2);
  const s=indexationReport(crawl).sites[0];
  assert.equal(s.ai_search_blocked,2);assert.equal(s.robots_blocked,0);assert.equal(s.critical,0);
});

test('AEO-3: discoverSite returns the sitemaps robots.txt names (robots_sitemaps) and the parsed access',async()=>{
  const fetchImpl=async url=>{const u=String(url);
    if(u.endsWith('/robots.txt'))return new Response('Sitemap: https://own.example.com/my-map.xml\nUser-agent: *\nDisallow: /x/\n',{headers:{'content-type':'text/plain'}});
    if(u.endsWith('/my-map.xml'))return new Response(SM,{headers:{'content-type':'application/xml'}});
    return new Response('',{status:404})};
  const d=await discoverSite({domain:SITE,assets:[]},{fetchImpl,retryMs:1});
  assert.deepEqual(d.robots_sitemaps,['https://own.example.com/my-map.xml']);
  assert.equal(d.robots.status,'ok');
  const crawl=await crawlPortfolio([{domain:SITE,assets:[]}],{fetchImpl,retryMs:1});
  assert.deepEqual(crawl[0].robots_sitemaps,['https://own.example.com/my-map.xml']);
  assert.equal(JSON.stringify(crawl).includes('"rules"'),false,'parsed rules stay internal');
});

test('AEO-3: robots-blocked records are not refetched daily (no extra crawl cost)',async()=>{
  const {crawl,calls}=await crawlWith('User-agent: Googlebot\nDisallow: /private/\n');
  const twoDays=new Date(Date.now()-2*864e5).toISOString();
  const cache=Object.fromEntries(crawl[0].pages.map(p=>[p.url,{...p,fetched_at:twoDays}]));
  const s=server('User-agent: Googlebot\nDisallow: /private/\n');
  const again=await crawlPortfolio([{domain:SITE,assets:[]}],{fetchImpl:s.fetchImpl,retryMs:1,cache});
  assert.equal(s.calls.filter(u=>/pothos/.test(u)).length,0,'a blocked page checked 2 days ago is not refetched: robots.txt, read every cycle, decides');
  assert.deepEqual(again[0].pages.find(p=>p.url===PRIVATE).robots_blocked,['googlebot'],'reused records get the current robots verdict');
  assert.ok(calls.length);
});

test('AEO-3 review: a robots.txt cut at the read limit never blocks more than it says (the cut last line is dropped)',async()=>{
  // Served in 16 KB chunks, as a network does: the body read stops after a chunk boundary, which here falls inside
  // 'Disallow: /private-other/'. Its cut prefix ('/priv…') would otherwise disallow /private/ too.
  const head='User-agent: Googlebot\n',line='Disallow: /private-other/\n',cutAt=16384*25; // a chunk boundary, 13 characters into `line` ('Disallow: /pr')
  const robots=head+'# '+'x'.repeat(cutAt-13-head.length-3)+'\n'+line+'# '+'y'.repeat(200000)+'\n';
  assert.equal(robots.slice(cutAt-13,cutAt),'Disallow: /pr');
  const chunked=body=>{const b=new TextEncoder().encode(body);let i=0;return new ReadableStream({pull(c){if(i>=b.length)return c.close();c.enqueue(b.slice(i,i+=16384))}})};
  const s=server('');
  const fetchImpl=async url=>String(url).endsWith('/robots.txt')?new Response(chunked(robots),{headers:{'content-type':'text/plain'}}):s.fetchImpl(url);
  const crawl=await crawlPortfolio([{domain:SITE,assets:[]}],{fetchImpl,retryMs:1});
  assert.equal(crawl[0].robots_access.status,'ok');
  assert.equal(crawl[0].pages.find(p=>p.url===PRIVATE).robots_blocked,undefined);
  assert.equal(rankPortfolio(crawl,{topics:new Map()}).length,2);
});

test('AEO-3 review: robots_sitemaps is published only when robots.txt names a sitemap (sitemapReport then falls back to the sitemaps read)',async()=>{
  const {crawl}=await crawlWith('User-agent: *\nAllow: /\n');
  assert.equal('robots_sitemaps' in crawl[0],false);
  assert.ok(crawl[0].sitemaps.length);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {indexClass,monitorIndex,indexReport,searchPerformance,gscClient,sitemapStatus,sitemapReport} from '../../scripts/autopilot/searchconsole.mjs';
import {submitToBing,bingCandidates,bingStatus} from '../../scripts/autopilot/bing.mjs';

const sites=[{domain:'a.com',assets:['https://a.com/tool']},{domain:'b.com',assets:[]}];
const page=(url,extra={})=>({url,final_url:url,status:200,canonical:url,lastmod:'2026-11-10',...extra});
const crawl=[{site:'a.com',pages:[page('https://a.com/tool'),page('https://a.com/new',{lastmod:'2026-11-12'}),page('https://a.com/old',{lastmod:'2025-01-01'}),page('https://a.com/blocked',{noindex:true})]}];
// Real coverage strings returned by the URL Inspection API in production (2026-11-12).
const LIVE={'https://a.com/tool':{verdict:'NEUTRAL',coverageState:'Crawled - currently not indexed'},'https://a.com/new':{verdict:'NEUTRAL',coverageState:'URL is unknown to Google'},'https://a.com/old':{verdict:'PASS',coverageState:'Submitted and indexed',lastCrawlTime:'2026-11-11T00:00:00Z'}};
const fakeGsc=(calls=[])=>({property:d=>d==='a.com'?'sc-domain:a.com':null,inspect:async(prop,url)=>{calls.push(url);return {inspectionResult:{indexStatusResult:LIVE[url]||{verdict:'NEUTRAL',coverageState:'Discovered - currently not indexed'}}}},
  query:async(prop,body)=>body.dimensions?{rows:[{keys:['x'],position:7,impressions:40},{keys:['y'],position:30,impressions:90}]}:{rows:[{clicks:12,impressions:900,ctr:0.0133,position:18.2}]}});

test('Google coverage states map to actionable classes',()=>{
  assert.deepEqual(['Submitted and indexed','URL is unknown to Google','Discovered - currently not indexed','Crawled - currently not indexed',"Excluded by 'noindex' tag",'Duplicate, Google chose different canonical than user','Page with redirect','Not found (404)'].map((c,i)=>indexClass({verdict:i?'NEUTRAL':'PASS',coverageState:c})),
    ['indexed','unknown','discovered_not_indexed','crawled_not_indexed','noindex','canonical_elsewhere','redirect','not_found']);
});
test('index monitor inspects priority pages first, skips noindex and sites without access, respects the daily share',async()=>{
  const state={},calls=[];
  const r=await monitorIndex({state,client:fakeGsc(calls),sites,priority:new Map([['a.com',['https://a.com/tool']]]),crawl,perSiteDaily:3});
  assert.equal(calls[0],'https://a.com/tool');assert.equal(calls.length,3);assert.ok(!calls.includes('https://a.com/blocked'));
  assert.deepEqual(r.no_property,['b.com']);assert.equal(state.index_status['https://a.com/tool'].class,'crawled_not_indexed');
  assert.equal((await monitorIndex({state,client:fakeGsc(calls),sites,crawl,perSiteDaily:3})).inspected,0,'daily share used up');
});
test('index report lists the most valuable ignored pages with the exact fix',()=>{
  const state={index_status:{'https://a.com/tool':{site:'a.com',class:'crawled_not_indexed',coverage:'Crawled - currently not indexed',checked_at:'x'},'https://a.com/old':{site:'a.com',class:'indexed',checked_at:'x'}}};
  const r=indexReport(state,sites,[{url:'https://a.com/tool',promotion:80,title:'Tool'}]);
  assert.deepEqual(r.sites[0],{site:'a.com',checked:2,indexed:1,not_indexed:1,crawled_not_indexed:1});
  assert.equal(r.pages[0].title,'Tool');assert.match(r.pages[0].fix,/chose not to index/);
});
test('search performance gives 7-day totals and striking-distance counts per site',async()=>{
  const [x]=await searchPerformance({client:fakeGsc(),sites});
  assert.deepEqual({site:x.site,clicks:x.clicks,impressions:x.impressions,position:x.position,striking:x.striking_distance},{site:'a.com',clicks:12,impressions:900,position:18.2,striking:1});
});
test('bing candidates: non-indexed first, then never-submitted, changed pages resubmitted, noindex never',()=>{
  const index={'https://a.com/old':{class:'unknown'}};
  const c=bingCandidates({site:'a.com',crawl,submitted:{'https://a.com/tool':{at:new Date().toISOString(),lastmod:'2026-11-10'}},indexStatus:index});
  assert.deepEqual(c.map(x=>x.url),['https://a.com/old','https://a.com/new']); // tool unchanged since submission; blocked is noindex
});
function bingFake({quota=10,submitStatus=200,lowerOnly=false}={}){
  const calls=[];
  const fetchImpl=async(u,o={})=>{const url=new URL(u);calls.push({path:url.pathname.split('/').pop(),site:url.searchParams.get('siteUrl'),body:o.body&&JSON.parse(o.body),hasKey:url.searchParams.get('apikey')==='k-123'});
    const m=url.pathname.split('/').pop();
    if(m==='GetUrlSubmissionQuota')return new Response(JSON.stringify(url.searchParams.get('siteUrl')==='https://a.com/'?{d:{DailyQuota:quota,MonthlyQuota:quota*30}}:{ErrorCode:14,Message:'NotAuthorized k-123'}),{status:url.searchParams.get('siteUrl')==='https://a.com/'?200:400});
    if(lowerOnly&&m==='SubmitUrlBatch')return new Response('',{status:404});
    return new Response(JSON.stringify(submitStatus===200?{d:null}:{ErrorCode:2,Message:'InvalidApiKey k-123'}),{status:submitStatus});};
  return {calls,fetchImpl};
}
test('bing submission: quota-bounded, once a day, key never leaks into errors',async()=>{
  const state={index_status:{}},f=bingFake({quota:2});
  const r=await submitToBing({state,env:{BING_WEBMASTER_API_KEY:'k-123'},sites,crawl,fetchImpl:f.fetchImpl});
  assert.equal(r.submitted,2);const sub=f.calls.find(c=>c.path==='SubmitUrlBatch');assert.equal(sub.body.siteUrl,'https://a.com/');assert.equal(sub.body.urlList.length,2);
  assert.ok(f.calls.every(c=>c.hasKey));assert.ok(r.errors['b.com']);assert.doesNotMatch(JSON.stringify(state.bing.errors),/k-123/);
  const again=await submitToBing({state,env:{BING_WEBMASTER_API_KEY:'k-123'},sites,crawl,fetchImpl:f.fetchImpl});assert.equal(again.submitted,0);
});
test('bing submission falls back to the alternate method spelling and keeps failed batches for retry',async()=>{
  const ok=bingFake({lowerOnly:true}),state={};await submitToBing({state,env:{BING_WEBMASTER_API_KEY:'k-123'},sites:[sites[0]],crawl,fetchImpl:ok.fetchImpl});
  assert.ok(ok.calls.some(c=>c.path==='SubmitUrlbatch'));assert.equal(Object.keys(state.bing.submitted).length,3);
  const bad=bingFake({submitStatus:400}),st2={};const r=await submitToBing({state:st2,env:{BING_WEBMASTER_API_KEY:'k-123'},sites:[sites[0]],crawl,fetchImpl:bad.fetchImpl});
  assert.equal(r.submitted,0);assert.equal(Object.keys(st2.bing.submitted).length,0);assert.equal(st2.bing.days['a.com'],undefined,'a failed day is retried next cycle');
  assert.doesNotMatch(r.errors['a.com'],/k-123/);
  assert.deepEqual(await submitToBing({state:{},env:{},sites,crawl}),{skipped:'BING_WEBMASTER_API_KEY not set'});
});

test('Google and Bing get the exact published URL (trailing slash kept); lookups use the normalised key',async()=>{
  const c=[{site:'a.com',pages:[{url:'https://a.com/guide',final_url:'https://a.com/guide/',canonical:'https://a.com/guide/',status:200,lastmod:'2026-11-10'}]}];
  const calls=[],state={};await monitorIndex({state,client:fakeGsc(calls),sites:[sites[0]],priority:new Map([['a.com',['https://a.com/guide/']]]),crawl:c,perSiteDaily:5});
  assert.deepEqual(calls,['https://a.com/guide/']);assert.equal(state.index_status['https://a.com/guide'].url,'https://a.com/guide/');
  assert.deepEqual(bingCandidates({site:'a.com',crawl:c}).map(x=>x.url),['https://a.com/guide/']);
});

// CC-3: lastmod values are compared as times, so UTC offsets neither hide a change nor fake one.
test('bing resubmits on a real lastmod change only: offsets compared as times, date-only and unreadable values as before',()=>{
  const at=new Date().toISOString();
  const cases=[ // [submitted lastmod, sitemap lastmod now, changed?]
    ['2026-12-03T12:00:00Z','2026-12-03T10:00:00-05:00',true],   // 15:00Z: a change the string comparison missed
    ['2026-12-03T09:00:00Z','2026-12-03T10:00:00+02:00',false],  // 08:00Z: older, the string comparison resubmitted it
    ['2026-11-10','2026-11-10',false],['2026-11-10','2026-11-11',true],
    ['','2026-11-10',true],['not a date','not a date',false],
  ];
  const wrong=cases.filter(([prev,now,changed])=>{
    const c=[{site:'a.com',pages:[page('https://a.com/x',{lastmod:now})]}];
    return (bingCandidates({site:'a.com',crawl:c,submitted:{'https://a.com/x':{at,lastmod:prev}}}).length===1)!==changed;
  });
  assert.deepEqual(wrong,[]);
});
test('the index monitor checks the most recently changed page first, whatever the lastmod offset',async()=>{
  const c=[{site:'a.com',pages:[page('https://a.com/utc',{lastmod:'2026-12-03T12:00:00Z'}),page('https://a.com/est',{lastmod:'2026-12-03T10:00:00-05:00'}),page('https://a.com/none',{lastmod:'junk'}),page('https://a.com/day',{lastmod:'2026-12-02'})]}];
  const calls=[];await monitorIndex({state:{},client:fakeGsc(calls),sites:[{domain:'a.com'}],crawl:c,perSiteDaily:4});
  assert.deepEqual(calls,['https://a.com/est','https://a.com/utc','https://a.com/day','https://a.com/none']);
});

// CC-5 (Bing part): the quota reads say which of our sites Bing does not know, for the connection status wave 2 publishes.
test('bing status: sites whose quota read fails are missing; all failing means the key is rejected; codes and own domains only',async()=>{
  const env={BING_WEBMASTER_API_KEY:'k-123'};
  assert.deepEqual(bingStatus({state:{},env:{},sites}),{key:false,status:'missing',sites_ok:0,missing:[]});
  assert.deepEqual(bingStatus({state:{},env,sites}),{key:true,status:'unchecked',sites_ok:0,missing:[]});
  const state={},r=await submitToBing({state,env,sites,crawl,fetchImpl:bingFake().fetchImpl});
  assert.deepEqual(r.missing,['b.com']);assert.equal(state.bing.errors['b.com'].stage,'quota');
  assert.deepEqual(bingStatus({state,env,sites}),{key:true,status:'partial',sites_ok:1,missing:['b.com']});
  const st2={};await submitToBing({state:st2,env,sites:[sites[1]],crawl,fetchImpl:bingFake().fetchImpl});
  assert.equal(bingStatus({state:st2,env,sites:[sites[1]]}).status,'rejected');
  const st3={};await submitToBing({state:st3,env,sites:[sites[0]],crawl,fetchImpl:bingFake({submitStatus:400}).fetchImpl});
  assert.deepEqual(bingStatus({state:st3,env,sites:[sites[0]]}),{key:true,status:'connected',sites_ok:1,missing:[]},'a failed submission is not a missing site');
  assert.doesNotMatch(JSON.stringify(bingStatus({state,env,sites})),/k-123/);
});

// T6-C2: a Bing outage (5xx, 429, network failure) says nothing about the key or the sites: it is 'unreachable', and the
// sites verified before stay verified. Only a definite answer (4xx with an error, 200 without data) marks a site missing.
test('bing status: an outage or network failure is unreachable, not a rejected key or missing sites',async()=>{
  const env={BING_WEBMASTER_API_KEY:'k-123'},two=[{domain:'a.com'},{domain:'b.com'}],c2=two.map(s=>({site:s.domain,pages:[page(`https://${s.domain}/x`)]}));
  const state={},ok=async u=>Response.json(String(u).includes('Quota')?{d:{DailyQuota:10}}:{d:null});
  await submitToBing({state,env,sites:two,crawl:c2,fetchImpl:ok});
  assert.deepEqual(bingStatus({state,env,sites:two}),{key:true,status:'connected',sites_ok:2,missing:[]});
  for(const down of [async()=>new Response('Service Unavailable',{status:503}),async()=>new Response('{}',{status:429}),async()=>{throw new TypeError('fetch failed k-123')}]){
    state.bing.days={};const r=await submitToBing({state,env,sites:two,crawl:c2,fetchImpl:down});
    assert.deepEqual(r.missing,[]);assert.deepEqual(r.unreachable,['a.com','b.com']);
    assert.deepEqual(Object.keys(state.bing.verified).sort(),['a.com','b.com'],'verified sites are not forgotten during an outage');
    assert.deepEqual(bingStatus({state,env,sites:two}),{key:true,status:'unreachable',sites_ok:0,missing:[],unreachable:['a.com','b.com']});
    assert.equal(state.bing.days['a.com'],undefined,'retried next cycle');
  }
  assert.doesNotMatch(JSON.stringify(state.bing),/k-123/);
  // One site answers, the other is down: connected, with the down one listed as unreachable.
  state.bing.days={};await submitToBing({state,env,sites:two,crawl:c2,fetchImpl:async u=>String(u).includes('a.com')?ok(u):new Response('',{status:502})});
  assert.deepEqual(bingStatus({state,env,sites:two}),{key:true,status:'connected',sites_ok:1,missing:[],unreachable:['b.com']});
  // A definite answer still marks the site missing; 200 without data too.
  state.bing.days={};await submitToBing({state,env,sites:two,crawl:c2,fetchImpl:async u=>String(u).includes('a.com')?ok(u):Response.json({d:null})});
  assert.deepEqual(bingStatus({state,env,sites:two}),{key:true,status:'partial',sites_ok:1,missing:['b.com']});
});

// CC-9: read-only check that the sitemaps we find are the ones Google has, and what Google says about them.
function gscSitemapsFake(){
  const n={oauth:0,sitemaps:0},urls=[];
  const old=new Date(Date.now()-5*864e5).toISOString(),fresh=new Date(Date.now()-864e5).toISOString();
  const fetchImpl=async(u,o={})=>{u=String(u);
    if(u.includes('oauth2')){n.oauth++;return Response.json({access_token:'t'})}
    if(u.endsWith('/webmasters/v3/sites'))return Response.json({siteEntry:[{siteUrl:'sc-domain:a.com',permissionLevel:'siteRestrictedUser'}]});
    if(u.includes('/sitemaps')){n.sitemaps++;urls.push(u);assert.equal(o.method,'GET');
      if(u.includes('sitemapIndex='))return Response.json({sitemap:[{path:'https://a.com/post-sitemap.xml',errors:'0',warnings:'0',lastDownloaded:fresh}]});
      return Response.json({sitemap:[{path:'https://a.com/sitemap_index.xml',isSitemapsIndex:true,isPending:false,errors:'2',warnings:'1',lastDownloaded:old},{path:'https://a.com/old.xml',errors:'0',warnings:'0',isPending:true}]});}
    return new Response('',{status:404});
  };
  return {n,urls,fetchImpl};
}
test('sitemap status: a found sitemap Google does not have is flagged; Google\'s error and warning counts surface; no property is skipped',async()=>{
  const g=gscSitemapsFake(),client=await gscClient({GSC_SERVICE_ACCOUNT_JSON:'x'},{fetchImpl:g.fetchImpl,session:{call:async(u,b)=>{const r=await g.fetchImpl(u,{method:b?'POST':'GET'});return r.json()}}});
  const found=['https://a.com/sitemap_index.xml','https://a.com/post-sitemap.xml','https://a.com/news-sitemap.xml'];
  const r=await sitemapStatus(client,'a.com',found);
  assert.deepEqual({submitted:r.submitted,checked:r.checked,not_submitted:r.not_submitted,errors:r.errors,warnings:r.warnings,pending:r.pending,oldest_download_days:r.oldest_download_days},
    {submitted:2,checked:3,not_submitted:['https://a.com/news-sitemap.xml'],errors:2,warnings:1,pending:1,oldest_download_days:5});
  assert.ok(g.urls.every(u=>/\/sites\/sc-domain%3Aa\.com\/sitemaps/.test(u)));
  assert.deepEqual(await sitemapStatus(client,'b.com',['https://b.com/sitemap.xml']),{site:'b.com',skipped:'no_property'});
});
test('sitemap report: once a day per site (cached), from the crawl\'s sitemaps, 0 calls for sites without a property',async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'sm-')),crawl=[{site:'a.com',sitemaps:['https://a.com/sitemap_index.xml','https://a.com/news-sitemap.xml'],pages:[]},{site:'b.com',sitemaps:['https://b.com/sitemap.xml'],pages:[]}];
  const g=gscSitemapsFake(),session={call:async(u,b)=>(await g.fetchImpl(u,{method:b?'POST':'GET'})).json()};
  const one=await sitemapReport({client:await gscClient({GSC_SERVICE_ACCOUNT_JSON:'x'},{session,cacheDir:dir}),sites,crawl});
  assert.equal(g.n.sitemaps,2,'1 list + 1 index expansion');
  assert.deepEqual(one.map(x=>[x.site,x.not_submitted||x.skipped]),[['a.com',['https://a.com/news-sitemap.xml']],['b.com','no_property']]);
  const two=await sitemapReport({client:await gscClient({GSC_SERVICE_ACCOUNT_JSON:'x'},{session,cacheDir:dir}),sites,crawl});
  assert.equal(g.n.sitemaps,2,'the same UTC day reads the cache');assert.deepEqual(two,one);
  await rm(dir,{recursive:true});
});

// T6-C1: only sitemaps the site declares are checked when the crawl says which they are; otherwise the crawl's guessed
// aliases (/sitemap_index.xml, /sitemap.xml, /wp-sitemap.xml) and www/scheme variants of a submitted sitemap are not flagged.
test('sitemap status: www and guessed-alias forms of a submitted sitemap are not "not submitted"; declared sitemaps are checked when known',async()=>{
  const list={sitemap:[{path:'https://www.a.com/sitemap_index.xml',isSitemapsIndex:true,errors:'0',warnings:'0',lastDownloaded:'2026-12-01T00:00:00Z'}]};
  const client={property:d=>d==='a.com'?'https://www.a.com/':null,sitemaps:async(p,{sitemapIndex}={})=>sitemapIndex?{sitemap:[{path:'https://www.a.com/post-sitemap.xml'}]}:list};
  // What discoverSite returns for a Yoast site on www whose bare-domain guesses 301 to the index.
  const crawled=['https://www.a.com/sitemap_index.xml','https://a.com/sitemap_index.xml','https://a.com/sitemap.xml','https://a.com/wp-sitemap.xml','https://www.a.com/post-sitemap.xml'];
  const r=await sitemapStatus(client,'a.com',crawled);
  assert.deepEqual(r.not_submitted,[]);
  assert.deepEqual((await sitemapStatus(client,'a.com',[...crawled,'http://a.com/news-sitemap.xml'])).not_submitted,['http://a.com/news-sitemap.xml'],'a real sitemap Google lacks is still flagged');
  // Nothing submitted at all: everything found is flagged, aliases included.
  const none={property:()=>'sc-domain:b.com',sitemaps:async()=>({})};
  assert.deepEqual((await sitemapStatus(none,'b.com',['https://b.com/sitemap.xml','https://www.b.com/sitemap.xml'])).not_submitted,['https://b.com/sitemap.xml']);
  // The robots.txt list (crawl robots_sitemaps) is checked as given: a declared /sitemap.xml Google lacks is flagged.
  const report=await sitemapReport({client,sites:[{domain:'a.com'}],crawl:[{site:'a.com',sitemaps:crawled,robots_sitemaps:['https://www.a.com/sitemap_index.xml','https://a.com/sitemap.xml']}]});
  assert.deepEqual([report[0].checked,report[0].not_submitted],[2,['https://a.com/sitemap.xml']]);
});
// T6-C5: when the live sitemaps GET fails and the previous day's answer is used, the row says so and from when.
test('sitemap status: a previous-day fallback is labelled with the day it was fetched and the error code',async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'sm-')),real=Date.now;
  try{
    const mk=fail=>({call:async u=>{u=String(u);if(u.endsWith('/sites'))return {siteEntry:[{siteUrl:'sc-domain:a.com',permissionLevel:'siteOwner'}]};
      if(fail){const {GoogleError}=await import('../../scripts/autopilot/google.mjs');throw new GoogleError('http_503',503)}
      return {sitemap:[{path:'https://a.com/sitemap.xml',errors:'7',warnings:'0',lastDownloaded:'2026-11-30T00:00:00Z'}]}}});
    const disc=new Map([['a.com',['https://a.com/sitemap.xml']]]),logs=[];
    let t=Date.parse('2026-12-01T08:00:00Z');Date.now=()=>t;
    const one=await sitemapReport({client:await gscClient({GSC_SERVICE_ACCOUNT_JSON:'x'},{session:mk(false),cacheDir:dir,now:t}),sites:[{domain:'a.com'}],discovered:disc});
    assert.equal(one[0].stale,undefined);
    t=Date.parse('2026-12-03T08:00:00Z');
    const three=await sitemapReport({client:await gscClient({GSC_SERVICE_ACCOUNT_JSON:'x'},{session:mk(true),cacheDir:dir,now:t}),sites:[{domain:'a.com'}],discovered:disc,log:m=>logs.push(m)});
    assert.equal(three[0].errors,7);assert.deepEqual(three[0].stale,{fetched:'2026-12-01',error:'http_503'});
    assert.ok(logs.some(l=>/a\.com: live check failed \(http_503\); using the answer from 2026-12-01/.test(l)),logs.join('\n'));
  }finally{Date.now=real;await rm(dir,{recursive:true})}
});

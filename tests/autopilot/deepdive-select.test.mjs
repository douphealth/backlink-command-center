import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRobots,robotsAllows,sitemapEntries} from '../../scripts/autopilot/util.mjs';
import {deepdiveCandidates,deepDive,reopenable,queueDeepDive,slugScore,DEEPDIVE} from '../../scripts/autopilot/deepdive.mjs';

const T=Date.parse('2026-11-30T12:00:00Z'),DAY=864e5,ago=d=>new Date(T-d*DAY).toISOString(),now=()=>T;
const txt=(b,status=200)=>new Response(b,{status,headers:{'content-type':'text/plain'}});
const xml=b=>new Response(b,{headers:{'content-type':'application/xml'}});
const nf=()=>new Response('nf',{status:404,headers:{'content-type':'text/html'}});
const urlset=paths=>`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(u=>`<url><loc>${u}</loc><lastmod>2026-10-01</lastmod></url>`).join('')}</urlset>`;
const index=maps=>`<sitemapindex>${maps.map(u=>`<sitemap><loc>${u}</loc></sitemap>`).join('')}</sitemapindex>`;
const site={domain:'plantastichaven.com',topic:'houseplant care'};
const snake={site:site.domain,url:'https://plantastichaven.com/snake-plant-watering/',title:'Snake Plant Watering Calculator',h1:'Snake Plant Watering Calculator',type:'interactive_tool',terms:['snake','plant','watering','calculator']};
const pageRejected=(state,s,d,code='weak_match',extra={})=>{const id='old-'+d;state.domains[`${s}|${d}`]=id;state.domain_rejections[`${s}|${d}`]={at:ago(3),kind:'page',code};
  if(extra.record!==false)state.prospects[id]={id,site:s,domain:d,page_url:`https://${d}/old-page`,status:'rejected',reason:'Weak topical match',...extra};return state};
const empty=()=>({domains:{},domain_rejections:{},prospects:{},suppression:{},contacted:{}});

test('robots.txt: our own group beats "*", longest rule wins, Allow wins a tie, * and $ patterns, sitemaps listed',()=>{
  const r=parseRobots(`# comment\nUser-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nUser-agent: LinkForgeAutopilot\nDisallow: /private/\nDisallow: /*.pdf$\nAllow: /private/open\nDisallow: /tmp\nAllow: /tmp\nCrawl-delay: 5\nSitemap: https://pub.org/sitemap_index.xml\n`);
  assert.deepEqual(r.sitemaps,['https://pub.org/sitemap_index.xml']);
  assert.equal(robotsAllows(r,'https://pub.org/houseplant-guide/'),true,'our group applies, not the "*" Disallow: /');
  assert.equal(robotsAllows(r,'https://pub.org/private/notes'),false);assert.equal(robotsAllows(r,'https://pub.org/private/open-letter'),true,'longer Allow wins');
  assert.equal(robotsAllows(r,'https://pub.org/files/a.pdf'),false);assert.equal(robotsAllows(r,'https://pub.org/files/a.pdf?x=1'),true,'$ anchors the end');
  assert.equal(robotsAllows(r,'https://pub.org/tmp/x'),true,'equal length: Allow wins');
  const star=parseRobots('User-agent: *\nDisallow: /wp-admin/\nDisallow:\n');
  assert.equal(robotsAllows(star,'https://pub.org/wp-admin/x'),false);assert.equal(robotsAllows(star,'https://pub.org/post'),true,'an empty Disallow blocks nothing');
  assert.equal(robotsAllows(parseRobots(''),'https://pub.org/x'),true,'no robots.txt rules: allowed');
  assert.equal(robotsAllows(parseRobots('User-agent: otherbot\nDisallow: /\n'),'https://pub.org/x'),true,'another crawler\'s group does not apply to us');
});

test('sitemaps: index and urlset are told apart; CDATA, entities and lastmod read; anything else is not a sitemap',()=>{
  const i=sitemapEntries(index(['https://pub.org/post-sitemap.xml','https://pub.org/category-sitemap.xml']));
  assert.equal(i.index,true);assert.deepEqual(i.locs.map(x=>x.loc),['https://pub.org/post-sitemap.xml','https://pub.org/category-sitemap.xml']);
  const u=sitemapEntries(`<urlset><url><loc><![CDATA[https://pub.org/a?x=1&amp;y=2]]></loc><lastmod> 2026-11-01 </lastmod><image:image><image:loc>https://pub.org/i.png</image:loc></image:image></url><url><loc>https://pub.org/b</loc></url></urlset>`);
  assert.equal(u.index,false);assert.deepEqual(u.locs,[{loc:'https://pub.org/a?x=1&y=2',lastmod:'2026-11-01'},{loc:'https://pub.org/b',lastmod:null}],'image locs are not pages');
  assert.equal(sitemapEntries('<html><body>Not found</body></html>'),null);assert.equal(sitemapEntries(''),null);
});

test('candidates: page-level rejections only, never contacted, suppressed, owner-skipped, active, publisher-rejected, hacked, recently dived, paused or unpitchable',()=>{
  const sites=[{domain:'s1.com',topic:'houseplant care'},{domain:'s2.com',topic:'running shoes'},{domain:'paused.com',topic:'x'},{domain:'empty.com',topic:'y'}];
  const st=empty();
  pageRejected(st,'s1.com','near.org','low_fit',{score:44});pageRejected(st,'s1.com','far.org','store_page',{record:false});
  pageRejected(st,'s1.com','vendor.org','thin');st.domain_rejections['s2.com|vendor.org']={at:ago(9),kind:'publisher',code:'vendor'};st.domains['s2.com|vendor.org']='v2';
  pageRejected(st,'s1.com','talked.org');st.contacted['talked.org']=ago(200);
  pageRejected(st,'s1.com','optout.org');st.suppression['optout.org']={reason:'Opt-out'};
  pageRejected(st,'s1.com','blog.optout2.org');st.suppression['optout2.org']={reason:'Opt-out'};
  pageRejected(st,'s1.com','skipped.org');st.owner_skipped={'skipped.org':ago(1)};
  pageRejected(st,'s1.com','busy.org');st.prospects.b2={id:'b2',site:'s2.com',domain:'busy.org',status:'ready'};
  pageRejected(st,'s1.com','dived.org');pageRejected(st,'s1.com','olddive.org','thin',{record:false});st.deepdive={'dived.org':{at:ago(30),checked:9,found:0},'olddive.org':{at:ago(100),checked:9,found:0}};
  pageRejected(st,'s1.com','hacked.org','compromised');
  st.domain_rejections['s1.com|flaky.org']={at:ago(2),kind:'transient',code:'http_5xx'};st.domains['s1.com|flaky.org']='f';
  pageRejected(st,'paused.com','p.org');st.paused_sites={'paused.com':ago(1)};pageRejected(st,'empty.com','e.org');
  pageRejected(st,'s1.com','youtube.com');
  pageRejected(st,'s1.com','both.org','thin',{record:false});pageRejected(st,'s2.com','both.org','weak_match',{record:false});
  pageRejected(st,'s1.com','queued.org','store_page',{record:false});st.deepdive_queue=[{site:'s1.com',domain:'queued.org',at:ago(1)},{site:'s1.com',domain:'stale.org',at:ago(40)}];
  for(let i=0;i<8;i++)st.prospects['r'+i]={id:'r'+i,site:'s1.com',domain:`r${i}.org`,status:'ready'};
  const got=deepdiveCandidates(st,sites,{now:T,blocked:(s,d)=>/youtube/.test(d),pitchable:d=>d!=='empty.com'});
  assert.deepEqual(got.map(c=>`${c.site}|${c.domain}`),['s2.com|both.org','s1.com|near.org','s1.com|queued.org','s1.com|olddive.org','s1.com|far.org'],
    'the site with no ready prospects and the page closest to qualifying lead; a publisher an editor recommended again moves up; one site per publisher');
  assert.equal(got[1].old_id,'old-near.org');assert.equal(got[1].old_url,'https://near.org/old-page');
  assert.deepEqual(st.deepdive_queue.map(x=>x.domain),['queued.org'],'queue entries older than 30 days are dropped');
  assert.equal(deepdiveCandidates(st,sites,{now:T,max:2,pitchable:()=>true}).length,2);
});

test('reopenable and the deep-dive queue only ever concern page-level rejections',()=>{
  const st=pageRejected(empty(),'s1.com','pub.org','thin');
  assert.equal(reopenable(st,'s1.com','pub.org'),true);assert.equal(reopenable(st,'s1.com','never-seen.org'),true);
  st.domain_rejections['s1.com|pub.org'].kind='publisher';assert.equal(reopenable(st,'s1.com','pub.org'),false);
  st.domain_rejections['s1.com|pub.org']={kind:'page',code:'thin'};st.prospects['old-pub.org'].status='ready';assert.equal(reopenable(st,'s1.com','pub.org'),false,'an active prospect is never replaced');
  delete st.domain_rejections['s1.com|pub.org'];assert.equal(reopenable(st,'s1.com','pub.org'),false,'evaluated without a page-level rejection');
  const q=pageRejected(empty(),'s1.com','a.org');q.domain_rejections['s1.com|b.org']={kind:'transient',code:'timeout'};
  assert.equal(queueDeepDive(q,'s1.com','a.org',T),true);assert.equal(queueDeepDive(q,'s1.com','a.org',T),false,'once');assert.equal(queueDeepDive(q,'s1.com','b.org',T),false);
  assert.deepEqual(q.deepdive_queue,[{site:'s1.com',domain:'a.org',at:new Date(T).toISOString()}]);
});

test('slug scoring: topic words, specific words of a pitchable page and resource-style slugs',()=>{
  const s=u=>slugScore(u,site,[snake]).score;
  assert.equal(s('https://pub.org/snake-plant-watering-tips/'),4);assert.equal(slugScore('https://pub.org/snake-plant-watering-tips/',site,[snake]).asset,snake);
  // Topic words count as much as a page's specific words (2; a generic one such as "care" 1): an on-topic slug is eligible.
  assert.equal(s('https://pub.org/houseplant-care-resources/'),4);assert.equal(s('https://pub.org/best-houseplant-blogs/'),3);
  assert.equal(s('https://pub.org/my-trip-to-paris/'),0);assert.equal(s('https://pub.org/houseplant-pests/'),DEEPDIVE.minScore);
  assert.equal(s('https://pub.org/best-care-resources/'),0,'a generic topic word and a resource slug alone are not a match');
});

const assetsFor=d=>d===site.domain?[snake]:[];
test('deep-dive follows robots.txt -> sitemap index -> post sitemap, honours Disallow, and picks the 2 best pages',async()=>{
  const st=pageRejected(empty(),site.domain,'leafyhome.blog','weak_match',{score:38});const calls=[];
  const f=async url=>{const u=new URL(url);calls.push(u.pathname);
    if(u.pathname==='/robots.txt')return txt('User-agent: *\nDisallow: /private/\nSitemap: https://leafyhome.blog/sitemap_index.xml\nSitemap: https://cdn.other.net/sitemap.xml');
    if(u.pathname==='/sitemap_index.xml')return xml(index(['https://leafyhome.blog/category-sitemap.xml','https://leafyhome.blog/author-sitemap.xml','https://leafyhome.blog/post-sitemap.xml']));
    if(u.pathname==='/post-sitemap.xml')return xml(urlset(['https://leafyhome.blog/private/snake-plant-watering-resources/','https://leafyhome.blog/snake-plant-watering-tips/',
      'https://leafyhome.blog/houseplant-care-resources/','https://leafyhome.blog/old-page','https://leafyhome.blog/my-trip-to-paris/','https://leafyhome.blog/category/houseplants/',
      'https://leafyhome.blog/','https://shop.leafyhome.blog/snake-plant-watering-kit/','https://leafyhome.blog/snake-plant-watering-chart.pdf']));
    return nf()};
  const {candidates,stats}=await deepDive({state:st,sites:[site],pitchList:assetsFor,fetchImpl:f,now});
  assert.deepEqual(calls,['/robots.txt','/sitemap_index.xml','/post-sitemap.xml'],'taxonomy/author sitemaps, other hosts and fallback paths are not fetched once a sitemap is read');
  assert.equal(candidates.length,1);const c=candidates[0];
  // The URL as the sitemap lists it (INF4-2: a Disallow may name the trailing '/', and the site redirects to it).
  assert.equal(c.url,'https://leafyhome.blog/snake-plant-watering-tips/');assert.equal(c.alt,'https://leafyhome.blog/houseplant-care-resources/');
  assert.equal(c.kind,'deepdive');assert.equal(c.footprint,'deepdive');assert.equal(c.query,'deepdive:leafyhome.blog');assert.equal(c.asset.url,snake.url);
  assert.ok('etv' in c,'carries etv so no paid traffic lookup sizes it');
  assert.equal(stats.robots_skipped,1,'the disallowed /private/ page is never picked');assert.equal(stats.sitemaps,2);assert.equal(stats.urls,5,'the homepage, taxonomy, file and subdomain URLs are not kept (the old page is kept but never picked)');
  assert.equal(stats.fetches,5,'robots + 2 sitemaps + 2 reserved page fetches');
  assert.deepEqual(st.deepdive['leafyhome.blog'],{at:new Date(T).toISOString(),checked:5,found:2});
});

test('deep-dive without a robots.txt sitemap tries the usual paths, at most 3 sitemap files, and skips .gz',async()=>{
  const st=pageRejected(empty(),site.domain,'pub.org');const calls=[];
  const f=async url=>{const u=new URL(url);calls.push(u.pathname);
    if(u.pathname==='/robots.txt')return nf();
    if(u.pathname==='/sitemap_index.xml')return xml(index(['https://pub.org/post-sitemap.xml.gz','https://pub.org/page-sitemap.xml','https://pub.org/post-sitemap.xml']));
    if(u.pathname==='/post-sitemap.xml'||u.pathname==='/page-sitemap.xml')return xml(urlset(['https://pub.org/snake-plant-watering-guide/']));
    return nf()};
  const {candidates,stats}=await deepDive({state:st,sites:[site],pitchList:assetsFor,fetchImpl:f,now});
  assert.deepEqual(calls,['/robots.txt','/sitemap.xml','/sitemap_index.xml','/post-sitemap.xml'],'post sitemaps first, 3 sitemap requests at most');
  assert.equal(stats.sitemaps,2);assert.equal(candidates[0].url,'https://pub.org/snake-plant-watering-guide/');assert.equal(candidates[0].alt,null);
});

test('deep-dive: robots.txt that cannot be read, or that disallows us, means no sitemap or page is fetched',async()=>{
  for(const [robots,why] of [[()=>txt('down',503),'unreachable'],[()=>txt('User-agent: LinkForgeAutopilot\nDisallow: /\n\nUser-agent: *\nAllow: /\n'),'disallowed']]){
    const st=pageRejected(empty(),site.domain,'pub.org');const calls=[];
    const f=async url=>{const u=new URL(url);calls.push(u.pathname);if(u.pathname==='/robots.txt')return robots();return xml(urlset(['https://pub.org/snake-plant-watering-guide/']))};
    const {candidates,stats}=await deepDive({state:st,sites:[site],pitchList:assetsFor,fetchImpl:f,now});
    assert.deepEqual(calls,['/robots.txt'],why);assert.equal(candidates.length,0,why);assert.ok(st.deepdive['pub.org'],'the publisher rests for 90 days: '+why);
    if(why==='unreachable')assert.equal(stats.robots_unreachable,1);else assert.ok(stats.robots_skipped>=4);
  }
  // A domain whose robots.txt redirects to another site has moved: nothing of the other site is read for it.
  const st=pageRejected(empty(),site.domain,'pub.org');const calls=[];
  const moved=async url=>{const u=new URL(url);calls.push(u.hostname+u.pathname);
    return u.hostname==='pub.org'?new Response('',{status:301,headers:{location:'https://newowner.net/robots.txt'}}):txt('User-agent: *\nAllow: /\n')};
  const r=await deepDive({state:st,sites:[site],pitchList:assetsFor,fetchImpl:moved,now});
  assert.deepEqual(calls,['pub.org/robots.txt','newowner.net/robots.txt']);assert.equal(r.stats.moved,1);assert.equal(r.candidates.length,0);
});

test('deep-dive bounds: at most 15 publishers and 60 requests per cycle, 3,000 URLs per publisher; deadline stops cleanly',async()=>{
  const st=empty();for(let i=0;i<20;i++)pageRejected(st,site.domain,`pub${i}.org`,'low_fit',{record:false});
  let calls=0;const f=async url=>{calls++;const u=new URL(url);if(u.pathname==='/robots.txt')return txt('');
    if(u.pathname==='/sitemap.xml')return xml(urlset([`https://${u.hostname}/snake-plant-watering-guide/`,`https://${u.hostname}/houseplant-care-resources/`]));return nf()};
  const r=await deepDive({state:st,sites:[site],pitchList:assetsFor,fetchImpl:f,now});
  assert.equal(r.stats.publishers,15);assert.equal(r.candidates.length,15);assert.equal(calls,30,'robots + one sitemap each');assert.equal(r.stats.fetches,60,'plus 2 reserved page fetches each');
  assert.equal(Object.keys(st.deepdive).length,15);
  const st2=empty();for(let i=0;i<20;i++)pageRejected(st2,site.domain,`pub${i}.org`,'low_fit',{record:false});
  const r2=await deepDive({state:st2,sites:[site],pitchList:assetsFor,fetchImpl:f,now,fetches:21});
  assert.ok(r2.stats.fetches<=21,String(r2.stats.fetches));assert.equal(r2.candidates.length,5);
  // One huge sitemap: only the first 3,000 URLs are kept.
  const st3=pageRejected(empty(),site.domain,'big.org');
  const big=Array.from({length:5000},(_,i)=>`https://big.org/houseplant-care-note-${i}/`);
  const r3=await deepDive({state:st3,sites:[site],pitchList:assetsFor,fetchImpl:async url=>new URL(url).pathname==='/robots.txt'?txt(''):xml(urlset(big)),now});
  assert.equal(r3.stats.urls,DEEPDIVE.urls);assert.equal(r3.candidates.length,1);
  // Past the deadline nothing is fetched and nothing is marked as dived (tried again next cycle).
  const st4=pageRejected(empty(),site.domain,'late.org');let late=0;
  const r4=await deepDive({state:st4,sites:[site],pitchList:assetsFor,fetchImpl:async()=>{late++;return nf()},now,deadline:T-1});
  assert.equal(late,0);assert.equal(r4.candidates.length,0);assert.equal(st4.deepdive['late.org'],undefined);
  // A publisher dived in the last 90 days is skipped; old marks are pruned.
  st4.deepdive={'late.org':{at:ago(10),checked:0,found:0},'gone.org':{at:ago(120),checked:0,found:0}};
  const r5=await deepDive({state:st4,sites:[site],pitchList:assetsFor,fetchImpl:async()=>{late++;return nf()},now});
  assert.equal(late,0);assert.equal(r5.stats.publishers,0);assert.deepEqual(Object.keys(st4.deepdive),['late.org']);
});

// Publisher-controlled sitemaps and robots.txt are parsed synchronously, so no deadline can stop a slow parse: both run in
// linear time on hostile input (an unclosed <loc>, a rule full of wildcards), stay bounded in size, and robots rules are
// compared percent-encoded on both sides (RFC 9309 2.2.2). No network: fetch is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {sitemapEntries,parseRobots,robotsAllows,robotsMatch,robotsPath,ROBOTS_LIMITS,SITEMAP_BLOCK_MAX} from '../../scripts/autopilot/util.mjs';
import {deepDive} from '../../scripts/autopilot/deepdive.mjs';
import {discoverProspects} from '../../scripts/autopilot/prospect.mjs';

const txt=b=>new Response(b,{headers:{'content-type':'text/plain'}}),xml=b=>new Response(b,{headers:{'content-type':'application/xml'}});
const html=b=>new Response(b,{headers:{'content-type':'text/html; charset=utf-8'}});
const ago=d=>new Date(Date.now()-d*864e5).toISOString();
const timed=fn=>{const t=process.hrtime.bigint(),r=fn();return {r,ms:Number(process.hrtime.bigint()-t)/1e6}};

test('sitemap: an unclosed <loc> in 1 MB of spaces parses in linear time and yields nothing',()=>{
  for(const n of [5000,100000,1_000_000]){
    const {r,ms}=timed(()=>sitemapEntries('<urlset><url><loc>'+' '.repeat(n)+'</url></urlset>'));
    assert.deepEqual(r,{index:false,locs:[]});assert.ok(ms<300,`${n} spaces took ${ms} ms`);
  }
  // Unclosed blocks, many openings, a stray </urlset>: still linear.
  const {ms}=timed(()=>sitemapEntries('<urlset>'+'<url><loc>x'.repeat(100000)+'</urlset>'));assert.ok(ms<500,`${ms} ms`);
  const {ms:ms2}=timed(()=>sitemapEntries('<sitemapindex>'+'<sitemap> '.repeat(100000)));assert.ok(ms2<500,`${ms2} ms`);
});

test('sitemap: a real 1 MB urlset still reads every entry; a block over 4 KB is skipped, an unclosed one ends the scan',()=>{
  const big='<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+Array.from({length:9000},(_,i)=>`  <url>\n    <loc> https://pub.example/post-${i}/ </loc>\n    <LastMod>2026-11-01</LastMod>\n  </url >`).join('\n')+'\n</urlset>';
  const {r,ms}=timed(()=>sitemapEntries(big));
  assert.equal(r.locs.length,9000);assert.deepEqual(r.locs[5],{loc:'https://pub.example/post-5/',lastmod:'2026-11-01'});assert.ok(ms<500,`${ms} ms`);
  const fat=`<urlset><url><loc>https://pub.example/a</loc></url><url><loc>https://pub.example/b</loc><x>${'y'.repeat(SITEMAP_BLOCK_MAX)}</x></url><url><loc>https://pub.example/c</loc></url><url><loc>https://pub.example/d</loc></urlset>`;
  assert.deepEqual(sitemapEntries(fat).locs.map(x=>x.loc),['https://pub.example/a','https://pub.example/c']);
  // <urlset> and <sitemapindex> are never read as a <url> or <sitemap> block; namespaced children are not <loc>.
  const idx=sitemapEntries('<sitemapindex><sitemap><loc>https://pub.example/post-sitemap.xml</loc></sitemap><sitemap ><loc><![CDATA[https://pub.example/page-sitemap.xml?a=1&amp;b=2]]></loc></sitemap></sitemapindex>');
  assert.deepEqual(idx,{index:true,locs:[{loc:'https://pub.example/post-sitemap.xml',lastmod:null},{loc:'https://pub.example/page-sitemap.xml?a=1&b=2',lastmod:null}]});
  assert.deepEqual(sitemapEntries('<urlset><url><image:image><image:loc>https://pub.example/i.png</image:loc></image:image></url></urlset>').locs,[]);
});

test('robots: a rule full of wildcards is matched in linear time (no RegExp on publisher text)',()=>{
  const r=parseRobots('User-agent: *\nDisallow: /'+'*a'.repeat(15)+'*b\n');
  const path='https://pub.example/'+'a'.repeat(4000);
  const {r:ok,ms}=timed(()=>robotsAllows(r,path));assert.equal(ok,true);assert.ok(ms<50,`${ms} ms`);
  assert.equal(robotsAllows(r,'https://pub.example/'+'a'.repeat(40)+'b'),false);
  // More wildcards than the limit, or more rules than the limit: the group reads as "disallow everything".
  const many=parseRobots('User-agent: *\nDisallow: /'+'*a'.repeat(ROBOTS_LIMITS.wildcards+1)+'\n');
  assert.equal(many.over,true);assert.equal(robotsAllows(many,'https://pub.example/houseplants/'),false);
  const lots=parseRobots('User-agent: *\n'+Array.from({length:ROBOTS_LIMITS.rules+1},(_,i)=>`Allow: /p${i}\n`).join(''));
  assert.equal(robotsAllows(lots,'https://pub.example/p1'),false);
  // Another crawler's oversized group does not concern us.
  assert.equal(robotsAllows(parseRobots('User-agent: otherbot\nDisallow: /'+'*a'.repeat(40)+'\n'),'https://pub.example/x'),true);
  // A Disallow longer than 512 characters is cut to its prefix (it blocks more, never less); a long Allow is ignored.
  const long=parseRobots(`User-agent: *\nDisallow: /${'x'.repeat(600)}\nAllow: /${'x'.repeat(600)}\n`);
  assert.equal(robotsAllows(long,`https://pub.example/${'x'.repeat(520)}`),false);
  const {ms:ms2}=timed(()=>parseRobots(('User-agent: *\n'+'Disallow: /*a*a*a*a*a*a*a*a*a*a*a*a*b\n'.repeat(50)).repeat(400)));assert.ok(ms2<1000,`${ms2} ms`);
});

test('robots: the wildcard matcher agrees with the RFC semantics',()=>{
  const m=(rule,path)=>robotsMatch(parseRobots(`User-agent: *\nDisallow: ${rule}\n`).rules[0],robotsPath(path));
  assert.equal(m('/fish','/fish.html'),true);assert.equal(m('/fish','/Fish.asp'),false);assert.equal(m('/fish*','/fishheads/yummy'),true);
  assert.equal(m('/*.php','/folder/filename.php?p'),true);assert.equal(m('/*.php$','/filename.php'),true);assert.equal(m('/*.php$','/filename.php?p'),false);
  assert.equal(m('/fish*.php','/fishheads/catfish.php?p'),true);assert.equal(m('/fish*.php','/Fish.PHP'),false);
  assert.equal(m('/a*b*c','/axxbyyc'),true);assert.equal(m('/a*b*c','/axxcyyb'),false);assert.equal(m('/a*c$','/abcbc'),true);assert.equal(m('/a*bc$','/abc'),true);
  assert.equal(m('/a**b','/axb'),true);assert.equal(m('/$','/'),true);assert.equal(m('/$','/x'),false);
});

test('robots: rules with non-ASCII characters are compared percent-encoded (RFC 9309)',()=>{
  const r=parseRobots('User-agent: *\nDisallow: /café/\nDisallow: /%e2%82%ac/\n');
  assert.equal(robotsAllows(r,'https://pub.example/café/menu'),false,'the URL path is /caf%C3%A9/menu');
  assert.equal(robotsAllows(r,'https://pub.example/caf%c3%a9/menu'),false,'%xx case does not matter');
  assert.equal(robotsAllows(r,'https://pub.example/€/x'),false);assert.equal(robotsAllows(r,'https://pub.example/cafe/menu'),true);
  assert.equal(robotsPath('/ü%2f'),'/%C3%BC%2F');
});

const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
const asset={site:site.domain,url:'https://plantastichaven.com/snake-plant-watering/',title:'Snake Plant Watering Calculator',h1:'Snake Plant Watering Calculator',type:'interactive_tool',terms:['snake','plant','watering','calculator']};
const key=`${site.domain}|leafyhome.blog`;

test('deep-dive end to end: a hostile sitemap or robots.txt costs milliseconds, not the cycle',async()=>{
  // The 5 KB sitemap that took 14.8 s through a 1 s discovery deadline, now at 1 MB.
  const state={prospects:{old:{id:'old',site:site.domain,domain:'leafyhome.blog',page_url:'https://leafyhome.blog/trip',status:'rejected',score:30,found_at:ago(3),history:[]}},
    domains:{[key]:'old'},domain_rejections:{[key]:{at:ago(3),kind:'page',code:'weak_match'}},
    queries:{[`${site.domain}|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com`]:new Date().toISOString()},mentions_at:{[site.domain]:new Date().toISOString()}};
  const evil='<urlset><url><loc>'+' '.repeat(1_000_000)+'</url></urlset>';
  const f=async url=>{const u=new URL(url);if(u.pathname==='/robots.txt')return txt('User-agent: *\nAllow: /\n');if(u.pathname==='/sitemap.xml')return xml(evil);return html('<p>x</p>')};
  const noFunds={enabled:true,canSpend:()=>false,affordable:()=>0,serp:async()=>{throw Error('x')},domainTraffic:async()=>{throw Error('x')}};
  const t0=Date.now();
  await discoverProspects({assets:[asset],sites:[site],state,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,hnQueries:0,deadline:t0+1000});
  assert.ok(Date.now()-t0<1500,`${Date.now()-t0} ms`);
  // The robots.txt rule with 9 wildcards that took 4.3 s through a 500 ms deep-dive deadline.
  const st2={prospects:{},domains:{},domain_rejections:{[key]:{at:ago(3),kind:'page',code:'weak_match'}}};
  const g=async url=>{const u=new URL(url);
    if(u.pathname==='/robots.txt')return txt('User-agent: *\nDisallow: /'+'*a'.repeat(9)+'*b\n');
    if(u.pathname==='/sitemap.xml')return xml(`<urlset><url><loc>https://leafyhome.blog/houseplant-care-${'a'.repeat(4000)}/</loc></url></urlset>`);
    return new Response('',{status:404})};
  const t1=Date.now();
  await deepDive({state:st2,sites:[site],pitchList:()=>[asset],fetchImpl:g,deadline:t1+500});
  assert.ok(Date.now()-t1<500,`${Date.now()-t1} ms`);
});

test('our own crawl reads sitemaps with the same linear parser (a broken sitemap on one of our sites cannot hang the cycle)',async()=>{
  const {discoverSite}=await import('../../scripts/autopilot/crawl.mjs');
  const site={domain:'gearuptofit.com',assets:[]};
  const f=async url=>{const u=new URL(url);if(u.pathname==='/robots.txt')return txt('');
    if(u.pathname==='/sitemap_index.xml')return xml('<urlset><url><loc>'+' '.repeat(200000)+'</url><url><loc>https://gearuptofit.com/a-guide/</loc><lastmod>2026-11-01</lastmod></url></urlset>');
    return new Response('',{status:404})};
  const t=Date.now(),r=await discoverSite(site,{fetchImpl:f,retryMs:0});
  assert.ok(Date.now()-t<1000,`${Date.now()-t} ms`);assert.deepEqual(r.urls.map(x=>x.url),['https://gearuptofit.com/a-guide'],'the oversized block is skipped, the next one read');
  const g=async url=>{const u=new URL(url);if(u.pathname==='/robots.txt')return txt('');
    if(u.pathname==='/sitemap_index.xml')return xml('<urlset><url><loc>https://gearuptofit.com/a-guide/</loc><lastmod>2026-11-01</lastmod></url><url><loc>https://gearuptofit.com/b?x=1&amp;y=2</loc></url></urlset>');
    return new Response('',{status:404})};
  assert.deepEqual((await discoverSite(site,{fetchImpl:g,retryMs:0})).urls.map(x=>[x.url,x.lastmod]),[['https://gearuptofit.com/a-guide',`2026-11-01`]]);
});

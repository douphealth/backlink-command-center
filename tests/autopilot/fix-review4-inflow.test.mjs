// Review 4, free inflow (deep-dive, Hacker News): robots.txt is honoured the way RFC 9309 reads it (a Disallow with a trailing
// '/', redirects, CR line ends, product tokens, encoded characters, 500 KiB), passing failures never rest a publisher 90 days,
// a page that breaks off is retried instead of dropped, crafted robots.txt and sitemaps cost bounded work, and a competitor's
// subdomain is a competitor. No network: fetch is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {discoverProspects} from '../../scripts/autopilot/prospect.mjs';
import {deepDive,deepdiveCandidates,DEEPDIVE} from '../../scripts/autopilot/deepdive.mjs';
import {fetchPage,parseRobots,robotsAllows,robotsPath,ROBOTS_LIMITS} from '../../scripts/autopilot/util.mjs';

const html=b=>new Response(b,{headers:{'content-type':'text/html; charset=utf-8'}});
const txt=b=>new Response(b,{headers:{'content-type':'text/plain'}});
const xml=b=>new Response(b,{headers:{'content-type':'application/xml'}});
const nf=()=>new Response('nf',{status:404,headers:{'content-type':'text/html'}});
const status=s=>new Response('busy',{status:s,headers:{'content-type':'text/html'}});
const words=n=>Array.from({length:n},(_,i)=>['houseplant','care','watering','light','soil','repotting','humidity','plants'][i%8]).join(' ');
const outs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">r</a>`).join('');
const article=title=>`<html><head><title>${title}</title></head><body><main><h1>${title}</h1><h2>Watering schedule</h2><p>${words(400)} 2026</p>${outs}</main></body></html>`;
const urlset=paths=>`<urlset>${paths.map(u=>`<url><loc>${u}</loc></url>`).join('')}</urlset>`;
const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
const snake={site:site.domain,url:'https://plantastichaven.com/snake-plant-watering/',title:'Snake Plant Watering Calculator',h1:'Snake Plant Watering Calculator',type:'interactive_tool',terms:['snake','plant','watering','calculator']};
const ago=d=>new Date(Date.now()-d*86400e3).toISOString();
const key=`${site.domain}|leafyhome.blog`;
const noFunds={enabled:true,canSpend:()=>false,affordable:()=>0,serp:async()=>{throw Error('paid search must not run')},domainTraffic:async()=>{throw Error('paid sizing must not run')}};
const rejectedBefore=()=>({prospects:{old:{id:'old',site:site.domain,domain:'leafyhome.blog',page_url:'https://leafyhome.blog/my-trip-to-paris',status:'rejected',reason:'Weak topical match',score:30,found_at:ago(3),history:[]}},
  domains:{[key]:'old'},domain_rejections:{[key]:{at:ago(3),kind:'page',code:'weak_match'}},
  queries:{[`${site.domain}|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com`]:new Date().toISOString()},mentions_at:{[site.domain]:new Date().toISOString()}});
const discover=(state,f)=>discoverProspects({assets:[snake],sites:[site],state,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,hnQueries:0});

test('INF4-2: a Disallow naming the page with its trailing slash is honoured, also through the redirect to it',async()=>{
  const calls=[];
  const f=async url=>{const u=new URL(url);calls.push(u.pathname);
    if(u.pathname==='/robots.txt')return txt('User-agent: *\nDisallow: /snake-plant-watering-guide/\n');
    if(u.pathname==='/sitemap.xml')return xml(urlset(['https://leafyhome.blog/snake-plant-watering-guide/']));
    // WordPress: the slash-less URL 301s to the canonical one.
    if(u.pathname==='/snake-plant-watering-guide')return new Response(null,{status:301,headers:{location:'https://leafyhome.blog/snake-plant-watering-guide/'}});
    if(u.pathname==='/snake-plant-watering-guide/')return html(article('Snake Plant Watering Guide'));
    return nf()};
  const state=rejectedBefore(),stats=await discover(state,f);
  assert.ok(!calls.includes('/snake-plant-watering-guide/')&&!calls.includes('/snake-plant-watering-guide'),calls.join(' '));
  assert.equal(stats.sources.deepdive.candidates,0);assert.equal(stats.sources.deepdive.with_email,0);
  // The robots check also runs on every redirect the qualification fetch follows.
  const r=parseRobots('User-agent: *\nDisallow: /private/\n'),hops=[];
  const g=async url=>{hops.push(new URL(url).pathname);return url.endsWith('/open')?new Response(null,{status:301,headers:{location:'https://leafyhome.blog/private/x'}}):html('secret')};
  const res=await fetchPage('https://leafyhome.blog/open',{fetchImpl:g,allow:u=>robotsAllows(r,u)});
  assert.deepEqual([res.status,res.error,hops],[0,'robots_disallowed',['/open']],'the disallowed target is never requested');
});

test('INF4-2: the candidate is the URL as the sitemap lists it, so a trailing-slash page is fetched without a redirect',async()=>{
  const calls=[];
  const f=async url=>{const u=new URL(url);calls.push(u.pathname);
    if(u.pathname==='/robots.txt')return txt('User-agent: *\nDisallow: /drafts/\n');
    if(u.pathname==='/sitemap.xml')return xml(urlset(['https://leafyhome.blog/snake-plant-watering-guide/']));
    if(u.pathname==='/snake-plant-watering-guide/')return html(article('Snake Plant Watering Guide'));
    if(u.pathname==='/contact')return html('<a href="mailto:hello@leafyhome.blog">mail</a>');
    return nf()};
  const state=rejectedBefore(),stats=await discover(state,f);
  assert.ok(calls.includes('/snake-plant-watering-guide/'));assert.ok(!calls.includes('/snake-plant-watering-guide'));
  assert.equal(stats.sources.deepdive.with_email,1);
});

test('INF4-4 / R4-F5: sitemaps that fail for a passing reason (503, 429, no answer) are retried after 7 days, not rested 90',async()=>{
  for(const fail of [()=>status(503),()=>status(429),()=>{throw Object.assign(Error('timed out'),{name:'TimeoutError'})}]){
    const state=rejectedBefore();
    const f=async url=>{const u=new URL(url);if(u.pathname==='/robots.txt')return txt('User-agent: *\nSitemap: https://leafyhome.blog/sitemap_index.xml\n');return fail()};
    const {stats}=await deepDive({state,sites:[site],pitchList:()=>[snake],fetchImpl:f});
    assert.equal(stats.urls,0);assert.equal(stats.sitemaps_unreachable,1);
    const x=state.deepdive['leafyhome.blog'];assert.ok(x.retry_at,JSON.stringify(x));
    assert.ok(Math.abs(Date.parse(x.retry_at)-Date.now()-DEEPDIVE.retryDays*864e5)<60e3);
    assert.equal(deepdiveCandidates(state,[site],{now:Date.now()+8*864e5,pitchable:()=>true}).length,1,'a candidate again after 8 days');
  }
  // A publisher that answers 404 for every sitemap still rests 90 days (that is its answer).
  const state=rejectedBefore();
  await deepDive({state,sites:[site],pitchList:()=>[snake],fetchImpl:async url=>new URL(url).pathname==='/robots.txt'?txt('User-agent: *\n'):nf()});
  assert.equal(state.deepdive['leafyhome.blog'].retry_at,undefined);
});

test('INF4-3: a page body that stalls ends as a timeout, never a thrown error (real local server)',async()=>{
  const srv=http.createServer((q,r)=>{r.writeHead(200,{'content-type':'text/html'});r.write('<html>');const t=setInterval(()=>r.write('x'),100);r.on('close',()=>clearInterval(t))});
  await new Promise(r=>srv.listen(0,'127.0.0.1',r));
  try{
    const port=srv.address().port,real=globalThis.fetch;
    // fetchPage refuses private hosts; the request is sent to the local server under a public name.
    const viaLocal=(url,init)=>real(url.replace('https://stall.example',`http://127.0.0.1:${port}`),init);
    const t=Date.now(),res=await fetchPage('https://stall.example/page',{fetchImpl:viaLocal,timeout:600});
    assert.deepEqual([res.status,res.error],[0,'timeout']);assert.ok(Date.now()-t<3000);
  }finally{srv.closeAllConnections?.();srv.close()}
});

test('INF4-3: a deep-dive page that breaks off falls back to the second page; a check that throws is queued, not dropped',async()=>{
  const broken=()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('<html><body>'));c.error(Object.assign(Error('reset'),{name:'TypeError'}))}}),{headers:{'content-type':'text/html'}});
  const calls=[];
  const f=async url=>{const u=new URL(url);calls.push(u.pathname);
    if(u.pathname==='/robots.txt')return txt('User-agent: *\n');
    if(u.pathname==='/sitemap.xml')return xml(urlset(['https://leafyhome.blog/snake-plant-watering-guide/','https://leafyhome.blog/houseplant-care-resources/']));
    if(u.pathname==='/snake-plant-watering-guide/')return broken();
    if(u.pathname==='/houseplant-care-resources/')return html(article('Houseplant Care Resources'));
    if(u.pathname==='/contact')return html('<a href="mailto:hello@leafyhome.blog">mail</a>');
    return nf()};
  const state=rejectedBefore(),stats=await discover(state,f);
  assert.ok(calls.includes('/houseplant-care-resources/'),'the second page is tried');
  assert.equal(stats.sources.deepdive.with_email,1);
  // A worker that throws anyway (any cause) leaves its candidate in the queue for the next cycle.
  const s2=rejectedBefore();
  s2.candidate_queue=[{site:site.domain,domain:'other.example',url:'https://other.example/snake-plant-watering-tips',alt:null,serp_title:'',query:'q',footprint:'neighbor',kind:'neighbor',rank:null,
    asset:{site:snake.site,url:snake.url,title:snake.title,h1:snake.h1,type:snake.type,terms:snake.terms},etv:null,queued_at:ago(1)}];
  let thrown=0;
  const g=async url=>{const u=new URL(url);if(u.hostname==='other.example'){thrown++;return {status:200,headers:{get:()=>{throw Error('boom')}}}}return f(url)};
  const st2=await discover(s2,g);
  assert.ok(thrown>0);assert.ok(s2.candidate_queue.some(c=>c.domain==='other.example'),'requeued');assert.equal(st2.check_errors,1);
});

test('INF4-6: robots.txt is read to 500 KiB however the body is chunked, and a cut-off last line is dropped',async()=>{
  const body='# '+'x'.repeat(250_000)+'\nUser-agent: *\nDisallow: /private/\n';
  const chunked=()=>{const bytes=new TextEncoder().encode(body);let i=0;
    return new Response(new ReadableStream({pull(c){if(i>=bytes.length)return c.close();c.enqueue(bytes.slice(i,i+16384));i+=16384}}),{headers:{'content-type':'text/plain'}})};
  const f=async url=>{const u=new URL(url);
    if(u.pathname==='/robots.txt')return chunked();
    if(u.pathname==='/sitemap.xml')return xml(urlset(['https://leafyhome.blog/private/houseplant-care-resources/','https://leafyhome.blog/snake-plant-watering-tips/']));
    return nf()};
  const state=rejectedBefore(),{candidates,stats}=await deepDive({state,sites:[site],pitchList:()=>[snake],fetchImpl:f});
  assert.ok(stats.robots_skipped>=1);assert.ok(candidates.every(c=>!/private/.test(c.url)&&!/private/.test(c.alt||'')),JSON.stringify(candidates));
  // A file longer than the limit: the line cut at 512000 characters is dropped (a cut Allow never allows more).
  const long='User-agent: *\nDisallow: /\n'+'#'.repeat(ROBOTS_LIMITS.bytes-40)+'\nAllow: /private-but-long-rule-cut-here/';
  assert.equal(robotsAllows(parseRobots(long),'https://p.example/private-but-long-rule-cut-here/'),false);
});

test('INF4-7 / R4-S10: robots.txt as RFC 9309 reads it (CR line ends, product tokens, encoded characters)',()=>{
  const allows=(robots,path)=>robotsAllows(parseRobots(robots),'https://p.example'+path);
  assert.equal(allows('User-agent: *\rDisallow: /x\r','/x'),false,'CR-only line ends');
  assert.equal(allows('User-agent: *\r\nDisallow: /x\r\n','/x'),false,'CRLF');
  assert.equal(allows('User-agent:\nAllow: /\n\nUser-agent: *\nDisallow: /\n','/x'),false,'an empty User-agent is no one');
  for(const a of ['l','link','Link','linkforge'])assert.equal(allows(`User-agent: ${a}\nAllow: /\n\nUser-agent: *\nDisallow: /\n`,'/x'),false,`"${a}" is not our product token`);
  for(const a of ['LinkForgeAutopilot','linkforgeautopilot/7.0','LINKFORGEAUTOPILOT'])assert.equal(allows(`User-agent: ${a}\nAllow: /\n\nUser-agent: *\nDisallow: /\n`,'/x'),true,`"${a}" is ours`);
  const cases=[['/my page/','/my%20page/x'],['/{tmp}/','/%7Btmp%7D/x'],['/a"b','/a%22b'],['/a`b','/a%60b'],['/a<b>','/a%3Cb%3E'],['/~private/','/%7Eprivate/x'],
    ['/%7Eprivate/','/~private/x'],['/%62az','/baz'],['/café/','/caf%C3%A9/x'],['/~joe/','/~joe/x'],['/a|b','/a%7Cb'],['/a%7cb','/a|b']];
  for(const [rule,path] of cases)assert.equal(allows(`User-agent: *\nDisallow: ${rule}\n`,path),false,`${rule} vs ${path}`);
  // Reserved characters stay distinct: an encoded '/' is not a path separator.
  assert.equal(allows('User-agent: *\nDisallow: /a/b\n','/a%2Fb'),true);
  assert.equal(robotsPath('/ü%2f%7e%41'),'/%C3%BC%2F~A');
});

test('INF4-1: a crafted robots.txt and 3,000 long sitemap URLs cost bounded work, and the deadline is honoured',async()=>{
  const robots='User-agent: *\n'+Array.from({length:999},(_,i)=>`Disallow: /houseplant-care-*${'a'.repeat(40)}b${i}\n`).join('')+'Disallow: /houseplant-care-\n';
  const long=i=>`https://leafyhome.blog/houseplant-care-snake-plant-watering-${'x'.repeat(900)}-${i}/`;
  const maps=[0,1,2].map(k=>urlset(Array.from({length:1000},(_,i)=>long(k*1000+i))));
  const f=async url=>{const u=new URL(url);if(u.pathname==='/robots.txt')return txt(robots);
    if(u.pathname==='/sitemap_index.xml')return xml(`<sitemapindex>${[0,1,2].map(k=>`<sitemap><loc>https://leafyhome.blog/post-sitemap${k}.xml</loc></sitemap>`).join('')}</sitemapindex>`);
    const m=u.pathname.match(/post-sitemap(\d)\.xml/);if(m)return xml(maps[m[1]]);return nf()};
  let stall=0,last=performance.now();const iv=setInterval(()=>{const t=performance.now();stall=Math.max(stall,t-last);last=t},5);
  const state=rejectedBefore(),t=performance.now();
  const {stats}=await deepDive({state,sites:[site],pitchList:()=>[snake],fetchImpl:f});
  clearInterval(iv);
  const ms=performance.now()-t;
  assert.ok(stats.urls>=1000,JSON.stringify(stats));assert.ok(ms<2500,`${Math.round(ms)} ms (6.8 s before)`);assert.ok(stall<800,`event loop blocked ${Math.round(stall)} ms`);
  // With the deadline already passed while scoring, the publisher is not marked: it is tried again next cycle.
  const s2=rejectedBefore();let clock=Date.now();
  const r2=await deepDive({state:s2,sites:[site],pitchList:()=>[snake],fetchImpl:async u=>{const res=await f(u);if(/post-sitemap0/.test(u))clock+=3600e3;return res},now:()=>clock,deadline:Date.now()+1800e3});
  assert.equal(s2.deepdive['leafyhome.blog'],undefined);assert.equal(r2.candidates.length,0);
});

test('INF4-5: a story on a competitor\'s subdomain is the competitor: never admitted, qualified or pitched',async()=>{
  const json=o=>new Response(JSON.stringify(o),{headers:{'content-type':'application/json; charset=utf-8'}});
  const rivalSite={...site,competitors:['rival.com','www.Other-Rival.com']};
  const page=t=>`<html><head><title>${t}</title></head><body><main><h1>${t}</h1><h2>Watering schedule</h2><p>${words(400)} snake plant 2026</p>${outs}<p>Write to <a href="mailto:editor@blog.rival.com">editor@blog.rival.com</a></p></main></body></html>`;
  const day=Math.floor(Date.now()/1000)-86400;
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='hn.algolia.com')return json({hits:[{title:'Snake plant watering, measured',url:'https://blog.rival.com/snake-plant-watering-study',_tags:['story'],created_at_i:day},
      {title:'Same, on the root domain',url:'https://rival.com/snake-plant-watering-notes',_tags:['story'],created_at_i:day},
      {title:'Another rival',url:'https://news.other-rival.com/snake-plant-watering',_tags:['story'],created_at_i:day}]});
    if(/rival\.com$/.test(u.hostname))return html(page('Snake Plant Watering Study'));
    return nf()};
  const state={queries:{[`${site.domain}|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com`]:new Date().toISOString()},mentions_at:{[site.domain]:new Date().toISOString()}};
  const stats=await discoverProspects({assets:[snake],sites:[rivalSite],state,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,deepdivePublishers:0});
  assert.equal(stats.sources.hn.candidates,0,JSON.stringify(stats.sources.hn));
  assert.ok(!Object.values(state.prospects||{}).some(p=>/rival\.com$/.test(p.domain)&&p.status!=='rejected'),'no competitor prospect');
});

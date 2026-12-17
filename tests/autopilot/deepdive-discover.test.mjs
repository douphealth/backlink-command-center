import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverProspects,footprintOf} from '../../scripts/autopilot/prospect.mjs';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';

const html=b=>new Response(b,{headers:{'content-type':'text/html; charset=utf-8'}});
const txt=b=>new Response(b,{headers:{'content-type':'text/plain'}});
const xml=b=>new Response(b,{headers:{'content-type':'application/xml'}});
const nf=()=>new Response('nf',{status:404,headers:{'content-type':'text/html'}});
const words=n=>Array.from({length:n},(_,i)=>['houseplant','care','watering','light','soil','repotting','humidity','plants'][i%8]).join(' ');
const outs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">r</a>`).join('');
const article=(title,extra='')=>`<html><head><title>${title}</title></head><body><main><h1>${title}</h1><h2>Watering schedule</h2><p>${words(400)} 2026</p>${outs}${extra}</main></body></html>`;
const urlset=paths=>`<urlset>${paths.map(u=>`<url><loc>${u}</loc></url>`).join('')}</urlset>`;
const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
const snake={site:site.domain,url:'https://plantastichaven.com/snake-plant-watering/',title:'Snake Plant Watering Calculator',h1:'Snake Plant Watering Calculator',type:'interactive_tool',terms:['snake','plant','watering','calculator']};
const ago=d=>new Date(Date.now()-d*86400e3).toISOString();
const quiet=state=>{state.queries={...(state.queries||{}),[`${site.domain}|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com`]:new Date().toISOString()};state.mentions_at={[site.domain]:new Date().toISOString()};return state};
const noFunds={enabled:true,canSpend:()=>false,affordable:()=>0,serp:async()=>{throw Error('paid search must not run')},domainTraffic:async()=>{throw Error('paid sizing must not run')}};
const key=`${site.domain}|leafyhome.blog`;
const rejectedBefore=(extra={})=>quiet({prospects:{old:{id:'old',site:site.domain,domain:'leafyhome.blog',page_url:'https://leafyhome.blog/my-trip-to-paris',status:'rejected',reason:'Weak topical match',score:30,found_at:ago(3),history:[]}},
  domains:{[key]:'old'},domain_rejections:{[key]:{at:ago(3),kind:'page',code:'weak_match'}},...extra});
// A publisher once rejected for an off-topic travel post; its sitemap lists a real resource page and an editorial contact.
const publisher=({first,second,robots='User-agent: *\nDisallow: /drafts/\n'}={})=>{const calls=[];
  const f=async url=>{const u=new URL(url);calls.push(u.hostname+u.pathname);
    if(u.hostname!=='leafyhome.blog')return html('<p>home</p>');
    if(u.pathname==='/robots.txt')return txt(robots);
    if(u.pathname==='/sitemap.xml')return xml(urlset(['https://leafyhome.blog/my-trip-to-paris/','https://leafyhome.blog/drafts/snake-plant-watering-resources/',
      'https://leafyhome.blog/snake-plant-watering-guide/','https://leafyhome.blog/houseplant-care-resources/']));
    const path=u.pathname.replace(/(.)\/$/,'$1');
    if(path==='/snake-plant-watering-guide')return html(first??article('Snake Plant Watering Guide'));
    if(path==='/houseplant-care-resources')return html(second??article('Houseplant Care Resources'));
    if(u.pathname==='/contact')return html('<a href="mailto:hello@leafyhome.blog">mail</a>');
    if(u.pathname==='/')return html('<p>home</p>');
    return nf()};
  return {f,calls}};

test('a publisher rejected for one page gets its best sitemap page qualified through the same path, without any paid call',async()=>{
  const state=rejectedBefore(),{f,calls}=publisher(),logs=[];let traffic=0;
  const funded={...noFunds,canSpend:k=>k==='traffic',domainTraffic:async()=>{traffic++;return {}}};
  const stats=await discoverProspects({assets:[snake],sites:[site],state,dfs:funded,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,log:m=>logs.push(m)});
  assert.equal(traffic,0,'deep-dive candidates are never sized by a paid lookup');
  assert.ok(!calls.some(c=>c.includes('/drafts/')),'a page robots.txt disallows is never fetched');
  const p=Object.values(state.prospects).find(x=>x.domain==='leafyhome.blog'&&x.status!=='rejected');
  assert.equal(p.kind,'deepdive');assert.equal(p.footprint,'deepdive');assert.equal(p.status,'ready');assert.equal(p.email,'hello@leafyhome.blog');
  assert.equal(p.page_url,'https://leafyhome.blog/snake-plant-watering-guide');assert.ok(p.qv>=2&&p.score>=45&&p.site_kind==='publisher','qualified, read and contact-checked like any candidate');
  // Dedup: still one prospect per publisher and site, and the old rejection no longer applies to it.
  assert.equal(state.domains[key],p.id);assert.equal(state.domain_rejections[key],undefined);
  assert.equal(Object.keys(state.domains).length,1,'"prospects evaluated" does not grow from a deep-dive');
  const dd=stats.sources.deepdive;
  assert.deepEqual({publishers:dd.publishers,sitemaps:dd.sitemaps,candidates:dd.candidates,pages_checked:dd.pages_checked,qualified:dd.qualified,with_email:dd.with_email},
    {publishers:1,sitemaps:1,candidates:1,pages_checked:1,qualified:1,with_email:1},'the second page is not fetched when the first qualifies');
  assert.equal(stats.with_email,1);assert.equal(stats.with_email,Object.values(stats.sources).reduce((n,s)=>n+s.with_email,0),'with_email stays the total across sources');
  assert.ok(state.deepdive['leafyhome.blog']?.at);
  // Public log: one deep-dive line, counts only.
  const line=logs.filter(l=>/deep-dive/.test(l));assert.equal(line.length,1);assert.ok(!/leafyhome|@|https?:/.test(logs.join('\n')),line[0]);
  assert.equal(footprintOf('deepdive:x.org',site),'deepdive');
  // Next cycle: the publisher has an active prospect and rests 90 days, so nothing is fetched again.
  calls.length=0;const again=await discoverProspects({assets:[snake],sites:[site],state,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0});
  assert.equal(again.sources.deepdive.publishers,0);assert.ok(!calls.some(c=>c.startsWith('leafyhome.blog')));
});

test('the second page is read only when the best one does not qualify; a failed dive renews the page-level rejection',async()=>{
  const thin='<html><head><title>Snake plant watering</title></head><body><p>short note</p></body></html>';
  const s1=rejectedBefore(),a=publisher({first:thin});
  const st1=await discoverProspects({assets:[snake],sites:[site],state:s1,dfs:noFunds,fetchImpl:a.f,perAsset:0,linkGapCalls:0,neighborPages:0});
  const p=Object.values(s1.prospects).find(x=>x.kind==='deepdive');
  assert.equal(p.status,'ready');assert.equal(p.page_url,'https://leafyhome.blog/houseplant-care-resources');assert.equal(st1.sources.deepdive.pages_checked,2);
  assert.equal(st1.resource_pages_found,undefined,'not counted as a resource-page probe');
  // The best page is gone (404): the second one is read in its place.
  const s3=rejectedBefore(),c=publisher({first:null});const gone=async url=>/snake-plant-watering-guide/.test(url)?nf():c.f(url);
  const st3=await discoverProspects({assets:[snake],sites:[site],state:s3,dfs:noFunds,fetchImpl:gone,perAsset:0,linkGapCalls:0,neighborPages:0});
  assert.equal(st3.sources.deepdive.with_email,1);assert.equal(Object.values(s3.prospects).find(x=>x.kind==='deepdive').page_url,'https://leafyhome.blog/houseplant-care-resources');
  // Neither page qualifies: rejected again (page level), publisher still one key, dived mark set.
  const s2=rejectedBefore(),b=publisher({first:thin,second:thin});
  const st2=await discoverProspects({assets:[snake],sites:[site],state:s2,dfs:noFunds,fetchImpl:b.f,perAsset:0,linkGapCalls:0,neighborPages:0});
  assert.equal(st2.sources.deepdive.qualified,0);assert.equal(st2.rejected,1);assert.equal(s2.domain_rejections[key].kind,'page');
  assert.equal(Object.values(s2.prospects).filter(x=>x.status!=='rejected').length,0);assert.ok(s2.deepdive['leafyhome.blog']);
});

test('a deep-dive page fails the same site-kind and language rules as any candidate',async()=>{
  const vendorHome='<html><body><a href="/pricing">Pricing</a> Start your free trial today</body></html>';
  const s1=rejectedBefore(),v=publisher();const f=async url=>new URL(url).hostname==='leafyhome.blog'&&new URL(url).pathname==='/'?html(vendorHome):v.f(url);
  await discoverProspects({assets:[snake],sites:[site],state:s1,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0});
  const p=Object.values(s1.prospects).find(x=>x.kind==='deepdive');assert.equal(p.status,'rejected');assert.match(p.reason,/Software vendor/);
  assert.equal(s1.domain_rejections[key].kind,'publisher','now a publisher-level rejection: never dived again');
  const de='<html lang="de"><head><title>Schlangenpflanze gießen Ratgeber</title></head><body><main><h1>Schlangenpflanze gießen</h1><h2>Watering</h2><p>'+
    'Die Schlangenpflanze braucht im Winter deutlich weniger Wasser als im Sommer, und die Erde sollte zwischen dem Gießen vollständig austrocknen. '.repeat(30)+' houseplant care watering snake plant 2026</p>'+outs+'</main></body></html>';
  const s2=rejectedBefore(),g=publisher({first:de,second:de});
  await discoverProspects({assets:[snake],sites:[site],state:s2,dfs:noFunds,fetchImpl:g.f,perAsset:0,linkGapCalls:0,neighborPages:0});
  const q=Object.values(s2.prospects).find(x=>x.kind==='deepdive');assert.equal(q.status,'rejected');assert.match(q.reason,/not in English/);
});

test('admission is unchanged: a deep-dive never reaches contacted or suppressed publishers, and a deferred candidate keeps its place',async()=>{
  for(const extra of [{contacted:{'leafyhome.blog':ago(400)}},{suppression:{'leafyhome.blog':{reason:'Opt-out'}}},{suppression:{'blog':{reason:'parent'}}},{owner_skipped:{'leafyhome.blog':ago(1)}},{paused_sites:{[site.domain]:ago(1)}}]){
    const state=rejectedBefore(extra),{f,calls}=publisher();
    const st=await discoverProspects({assets:[snake],sites:[site],state,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0});
    assert.equal(st.sources.deepdive.publishers,0,Object.keys(extra)[0]);assert.ok(!calls.some(c=>c.startsWith('leafyhome.blog')),Object.keys(extra)[0]);
  }
  // A candidate the previous cycle could not qualify in time is not dropped as "already evaluated" from the saved queue.
  const queued={site:site.domain,domain:'leafyhome.blog',url:'https://leafyhome.blog/snake-plant-watering-guide',alt:null,serp_title:'',query:'deepdive:leafyhome.blog',footprint:'deepdive',kind:'deepdive',rank:null,
    asset:{site:snake.site,url:snake.url,title:snake.title,h1:snake.h1,type:snake.type,terms:snake.terms},etv:null,queued_at:ago(1)};
  const s1=rejectedBefore({candidate_queue:[queued],deepdive:{'leafyhome.blog':{at:ago(1),checked:4,found:1}}});
  const st1=await discoverProspects({assets:[snake],sites:[site],state:s1,dfs:noFunds,fetchImpl:publisher().f,perAsset:0,linkGapCalls:0,neighborPages:0});
  assert.equal(st1.from_queue,1);assert.equal(st1.sources.deepdive.qualified,1);assert.equal(st1.sources.deepdive.with_email,1);
  const s2=rejectedBefore({candidate_queue:[queued],contacted:{'leafyhome.blog':ago(2)}});
  assert.equal((await discoverProspects({assets:[snake],sites:[site],state:s2,dfs:noFunds,fetchImpl:publisher().f,perAsset:0,linkGapCalls:0,neighborPages:0})).from_queue,0);
});

test('the neighbour loop queues already-evaluated publishers with a page-level rejection, and every source reports its counts',async()=>{
  const source={id:'src',site:site.domain,domain:'plantlists.org',page_url:'https://plantlists.org/best-plant-blogs',asset_url:snake.url,asset_title:snake.title,status:'sent',resource_page:true,external_domains:14,score:80,history:[]};
  const state=rejectedBefore();state.prospects.src=source;state.domains[`${site.domain}|plantlists.org`]='src';
  state.domains[`${site.domain}|vendorplants.com`]='v';state.domain_rejections[`${site.domain}|vendorplants.com`]={at:ago(2),kind:'publisher',code:'vendor'};
  const {f}=publisher();
  const g=async url=>new URL(url).hostname==='plantlists.org'?html(`<main><h1>Best plant blogs</h1><p>${words(300)}</p><a href="https://leafyhome.blog/houseplant-watering-tips/">houseplant watering tips</a> <a href="https://vendorplants.com/houseplant-care">houseplant care tips</a></main>`):f(url);
  const stats=await discoverProspects({assets:[snake],sites:[site],state,dfs:noFunds,fetchImpl:g,perAsset:0,linkGapCalls:0,deepdivePublishers:0});
  assert.equal(stats.filtered.already_evaluated,2);assert.equal(stats.sources.deepdive.queued,1);
  assert.deepEqual(state.deepdive_queue.map(x=>x.domain),['leafyhome.blog'],'only the page-level rejection is queued');
  assert.deepEqual(Object.keys(stats.sources).sort(),['cited','deepdive','hn','linkgap','neighbour','search','smallweb']);
  for(const s of Object.values(stats.sources))for(const k of ['candidates','qualified','with_email'])assert.equal(typeof s[k],'number');
  // The queued publisher is dived next cycle, ahead of others (the neighbour source page rests 90 days).
  const next=await discoverProspects({assets:[snake],sites:[site],state,dfs:noFunds,fetchImpl:g,perAsset:0,linkGapCalls:0});
  assert.equal(next.sources.deepdive.publishers,1);assert.equal(next.sources.deepdive.with_email,1);assert.equal(state.deepdive_queue.length,0);
  assert.equal(next.sources.neighbour.candidates,0);
});

test('stage gate: with no DataForSEO or Brave credentials the prospects stage still runs and publishes per-source counts',async()=>{
  const resp=(body,{status=200,type='text/html'}={})=>new Response(body,{status,headers:{'content-type':type}});
  const calls=[],fetchImpl=async url=>{const u=new URL(url);calls.push(u.hostname);if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url></urlset>`,{type:'application/xml'});
    if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});return resp(`<html><head><title>Guide</title></head><body><main><h1>Guide</h1><p>${'word '.repeat(900)}</p></main></body></html>`)};
  const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString(),SENDER_NAME:'Alex'},argv:[],fetchImpl,write:false,useCache:false});
  const r=summary.stages.prospects;assert.equal(r.ok,true);assert.match(r.paid_skipped,/credentials not set/);
  for(const k of ['publishers','sitemaps','pages_checked','candidates','qualified','with_email'])assert.equal(typeof r.result.sources.deepdive[k],'number',k);
  assert.equal(r.result.with_email,Object.values(r.result.sources).reduce((n,s)=>n+s.with_email,0));
  assert.ok(!calls.includes('api.dataforseo.com')&&!calls.includes('api.search.brave.com')&&!calls.includes('api.webclaw.io'),'no paid call');
  assert.ok(!/@|https?:\/\//.test(JSON.stringify(r.result.sources)),'counts only');
});

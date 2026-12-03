// v8 ACQ-CG-1 (free competitor citation gap on every source), ACQ-BL-1 (a dead competitor link from link-gap data becomes a
// broken-link pitch) and ACQ-CI-1 (our own citations re-opened for every site, capped). Every fetch is mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverProspects,qualifyPage,citedCandidates,siteCompetitors} from '../../scripts/autopilot/prospect.mjs';
import {templatePitch,alternativePitch,namedSitesProblem,PitchWriter,aiProviders} from '../../scripts/autopilot/pitch.mjs';
import {linkLikelihood} from '../../scripts/autopilot/learn.mjs';

const resp=(b,{status=200}={})=>new Response(b,{status,headers:{'content-type':'text/html; charset=utf-8'}});
const nf=()=>resp('nf',{status:404});
const words=n=>Array.from({length:n},(_,i)=>['houseplant','care','watering','light','soil','repotting','humidity','plants'][i%8]).join(' ');
const outs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">r</a>`).join('');
const RIVAL='https://www.plantcaretoday.com/watering-schedule.html';
const page=(title,{inBody='',footer='',aside=''}={})=>`<html><head><title>${title}</title></head><body><header><a href="/">Home</a></header><main><h1>${title}</h1><h2>Watering schedule</h2><p>${words(400)} 2026 ${inBody}</p>${aside}${outs}</main><footer>${footer}</footer></body></html>`;
const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:['plantcaretoday.com']};
const snake={site:site.domain,url:'https://plantastichaven.com/snake-plant-watering/',title:'Snake Plant Watering Calculator',h1:'Snake Plant Watering Calculator',type:'interactive_tool',terms:['snake','plant','watering','calculator']};
const general={site:site.domain,url:'https://plantastichaven.com/plant-care-plan/',title:'Houseplant Care Plan Generator',h1:'Houseplant Care Plan Generator',type:'interactive_tool',terms:['houseplant','care','plan']};
const now=()=>new Date().toISOString(),ago=d=>new Date(Date.now()-d*864e5).toISOString();
const quiet=(state={})=>({...state,queries:{...(state.queries||{})},mentions_at:{[site.domain]:now()}});
const noFunds={enabled:true,canSpend:()=>false,affordable:()=>0,serp:async()=>{throw Error('paid search must not run')},domainTraffic:async()=>{throw Error('paid sizing must not run')}};
const free={dfs:noFunds,perAsset:0,linkGapCalls:0,hnQueries:0,deepdivePublishers:0};

test('qualifyPage finds the first article-body link to a competitor; a link in the footer or an aside does not count',()=>{
  const opts={asset:snake,site,ourDomains:[site.domain],competitors:['plantcaretoday.com']};
  const body=qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants',{inBody:`See the <a href="${RIVAL}">watering schedule guide</a> too.`}),opts);
  assert.deepEqual(body.competitor,{url:RIVAL,host:'plantcaretoday.com',anchor:'watering schedule guide'});
  assert.equal(qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants'),opts).competitor,null);
  const unaware=qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants',{inBody:`See the <a href="${RIVAL}">watering schedule guide</a> too.`}),{...opts,competitors:[]});
  assert.equal(body.score-unaware.score,12,'an editor who already cites a competitor gets the proven-linker bonus');
  assert.equal(qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants',{inBody:`See the <a href="${RIVAL}">watering schedule guide</a> too.`}),{...opts,provenLinker:true}).score,body.score,'counted once');
  assert.equal(qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants',{footer:`<a href="${RIVAL}">Plant Care Today</a>`}),opts).competitor,null,'footer');
  assert.equal(qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants',{aside:`<aside><a href="${RIVAL}">Plant Care Today</a></aside>`}),opts).competitor,null,'aside');
  assert.equal(qualifyPage('https://indieblog.net/snake',page('How to Water Snake Plants',{inBody:`<a href="${RIVAL}">x</a>`}),{...opts,competitors:[]}).competitor,null,'no competitors given');
});

test('competitors for the free check: configured ones plus the top ranking hosts, with the link-gap filters',()=>{
  const state={serp_hosts:{[site.domain]:{'rival-a.com':5,'rival-b.com':3,'once.com':1,'reddit.com':9,'gearuptofit.com':7,'pub.net':4}},prospects:{x:{domain:'pub.net',site:site.domain}}};
  const sites=[site,{domain:'gearuptofit.com',topic:'running shoes'}];
  assert.deepEqual(siteCompetitors(site,sites,state),['plantcaretoday.com','rival-a.com','rival-b.com'],'never a platform, our own site, a known publisher or a one-off host');
});

const neighbourRun=async(candidateHtml,{assets=[snake,general]}={})=>{
  const source={id:'src',site:site.domain,domain:'plantlists.org',page_url:'https://plantlists.org/best-plant-blogs',asset_url:general.url,asset_title:general.title,status:'sent',resource_page:true,external_domains:14,score:80,history:[]};
  const state=quiet({prospects:{src:source},domains:{[`${site.domain}|plantlists.org`]:'src'}});
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='plantlists.org')return resp(`<main><h1>Best plant blogs</h1><p>${words(300)}</p><a href="https://indieblog.net/snake-plant-watering">Snake plant watering tips</a></main>`);
    if(u.hostname==='indieblog.net'&&u.pathname==='/snake-plant-watering')return resp(candidateHtml);
    if(u.hostname==='indieblog.net'&&u.pathname==='/contact')return resp('<h1>Contact</h1><a href="mailto:editor@indieblog.net">Email the editor</a>');
    if(u.hostname==='www.plantcaretoday.com')return resp('<p>alive</p>');
    return nf()};
  const stats=await discoverProspects({assets,sites:[site],state,fetchImpl:f,...free});
  return {stats,state,p:Object.values(state.prospects).find(x=>x.domain==='indieblog.net')};
};

test('a neighbour-sourced page citing a competitor in its article gets competitor_link and the alternative pitch',async()=>{
  const {stats,p}=await neighbourRun(page('How to Water Snake Plants',{inBody:`For more, see the <a href="${RIVAL}">watering schedule guide</a>.`}));
  assert.equal(p.status,'ready',p.reason);assert.equal(p.kind,'neighbor');assert.equal(p.asset_url,snake.url);
  assert.deepEqual(p.competitor_link,{url:RIVAL,host:'plantcaretoday.com',anchor:'watering schedule guide',context:'',dead:false,match:'specific',asset_url:snake.url});
  assert.equal(stats.sources.neighbour.competitor_cited,1,'counted per source (counts only)');
  const pitch=templatePitch(p,snake,{senderName:'Alex',site});
  assert.equal(pitch.variant,'template:alternative_to_linked_resource');
  assert.match(pitch.body,/you link to "watering schedule guide" \(plantcaretoday\.com\)/);
  assert.deepEqual(pitch.body.match(/https?:\/\/\S+/g),[snake.url],'the competitor is named by anchor and host, never its URL');
  assert.equal(namedSitesProblem(pitch,snake,{site,publisher:p.domain,hosts:[p.competitor_link.host]}),null);
  // A topic-only pairing makes no same-subject claim.
  assert.doesNotMatch(alternativePitch({...p,competitor_link:{...p.competitor_link,match:'topic'}},snake,{senderName:'Alex',site}).body,/same topic/);
  // Link likelihood: +12 for a page that already cites a competitor, whatever source found it.
  const {competitor_link,...without}=p;
  assert.equal(linkLikelihood(p)-linkLikelihood(without),12);
});

test('a competitor link only in the footer or a sidebar gives no competitor_link',async()=>{
  const {stats,p}=await neighbourRun(page('How to Water Snake Plants',{footer:`<a href="${RIVAL}">Plant Care Today</a>`,aside:`<aside><a href="${RIVAL}">Plant Care Today</a></aside>`}));
  assert.equal(p.status,'ready',p.reason);assert.equal(p.competitor_link,undefined);assert.equal(stats.sources.neighbour.competitor_cited,undefined);
  assert.notEqual(templatePitch(p,snake,{senderName:'Alex',site}).variant,'template:alternative_to_linked_resource');
});

test('the competitor framing is dropped when the pitched page is not the one paired with the competitor link',async()=>{
  const p={id:'p1',kind:'neighbor',domain:'indieblog.net',page_url:'https://indieblog.net/snake',title:'How to Water Snake Plants',author:null,fit_section:'Watering schedule',
    competitor_link:{url:RIVAL,host:'plantcaretoday.com',anchor:'watering schedule guide',context:'',dead:false,match:'specific',asset_url:snake.url}};
  assert.equal(templatePitch(p,snake,{senderName:'Alex',site}).variant,'template:alternative_to_linked_resource');
  const other=templatePitch(p,general,{senderName:'Alex',site});
  assert.equal(other.variant,'template:resource_suggestion');assert.doesNotMatch(other.body,/plantcaretoday|you link to/);
  // The AI writer is told the same situation.
  const seen=[];const w=new PitchWriter({senderName:'Alex',providers:aiProviders({GROQ_API_KEY:'k'}),log:()=>{},
    fetchImpl:async(u,o)=>{if(String(u).endsWith('/models'))return new Response(JSON.stringify({data:[{id:'fixture-chat-70b'}]}),{headers:{'content-type':'application/json'}});
      const r=JSON.parse(o.body);seen.push(JSON.parse(r.messages[1].content.replace(/^[^\n]*\n/,'')));return new Response(JSON.stringify({choices:[{message:{content:'nope'}}]}),{headers:{'content-type':'application/json'}})}});
  await w.write(p,general,site);await w.write(p,snake,site);
  assert.equal(seen[0].situation,'resource_suggestion');assert.equal(seen[0].competitor_link,undefined);
  assert.equal(seen[1].situation,'alternative_to_linked_resource');assert.equal(seen[1].competitor_link.site,'plantcaretoday.com');
  // Older link-gap records (no asset_url) keep their alternative pitch.
  const {asset_url,...legacy}=p.competitor_link;
  assert.equal(templatePitch({...p,kind:'linkgap',competitor_link:legacy},general,{senderName:'Alex',site}).variant,'template:alternative_to_linked_resource');
});

// ---- ACQ-BL-1 ----
const linkgapRun=async(deadStatus,{linkOnPage=true}={})=>{
  const backlinks=async()=>({total:1,items:[{url_from:'https://plantmom.blog/watering-guide/',domain_from:'plantmom.blog',title:'How Often to Water Snake Plants',url_to:RIVAL,anchor:'snake plant watering schedule',
    text_pre:'For a full snake plant watering schedule see this',text_post:'.',location:'article',spam:2,external_links:12,broken_to:true}]});
  const checked=[];
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='plantmom.blog'&&u.pathname.startsWith('/watering-guide'))return resp(page('How Often to Water Snake Plants',{inBody:linkOnPage?`<a href="${RIVAL}">snake plant watering schedule</a>`:''}));
    if(u.hostname==='plantmom.blog'&&u.pathname==='/contact')return resp('<a href="mailto:hello@plantmom.blog">mail</a>');
    if(u.hostname==='www.plantcaretoday.com'){checked.push(url);return resp('x',{status:deadStatus})}
    return resp('<p>home</p>')};
  const state=quiet({});
  const dfs={canSpend:k=>k==='backlinks',affordable:()=>0,serp:async()=>[],backlinks,domainTraffic:async()=>({})};
  await discoverProspects({assets:[snake],pairPool:[snake],sites:[site],state,dfs,fetchImpl:f,perAsset:0,linkGapCalls:1,neighborPages:0,hnQueries:0,deepdivePublishers:0,resolveHost:async()=>['1.2.3.4']});
  return {p:Object.values(state.prospects).find(x=>x.domain==='plantmom.blog'),checked};
};
test('a link-gap page whose competitor link is confirmed dead gets a broken-link pitch; a live one stays an alternative',async()=>{
  const dead=await linkgapRun(404);
  assert.equal(dead.p.status,'ready',dead.p.reason);assert.ok(dead.checked.length>=1,'the dead flag is re-checked with a plain fetch');
  assert.deepEqual({url:dead.p.broken_link.url,anchor:dead.p.broken_link.anchor,host:dead.p.broken_link.host,reason:dead.p.broken_link.reason,status:dead.p.broken_link.status},
    {url:RIVAL,anchor:'snake plant watering schedule',host:'plantcaretoday.com',reason:'not_found',status:404});
  const pitch=templatePitch(dead.p,snake,{senderName:'Alex',site});
  assert.equal(pitch.variant,'template:broken_link_replacement');assert.match(pitch.body,/returns a "page not found" error/);
  assert.equal(dead.p.broken_link.section,'Watering schedule');
  // The link-gap data can be stale: a link the editor already removed is never reported as a dead link on their page.
  const gone=await linkgapRun(404,{linkOnPage:false});
  assert.equal(gone.p.broken_link,null);assert.equal(gone.checked.length,0,'nothing to check when the page no longer has the link');
  const live=await linkgapRun(200);
  assert.equal(live.p.broken_link,null);assert.equal(templatePitch(live.p,snake,{senderName:'Alex',site}).variant,'template:alternative_to_linked_resource');
});

// ---- ACQ-CI-1 ----
const crawlWith=links=>[{site:site.domain,pages:[{url:'https://plantastichaven.com/plant-care-plan',final_url:'https://plantastichaven.com/plant-care-plan/',status:200,external_links:links}]}];
const CITED=['a','b','c','d','e'].map(x=>({url:`https://cited-${x}.net/houseplant-care`,anchor:'houseplant care'}));
test('a site that already sends still gets cited candidates: 3 per cycle, a cited domain at most once per 90 days',async()=>{
  const sent={id:'sent',site:site.domain,domain:'x.org',status:'sent',history:[{type:'initial',mode:'send',at:ago(3)}]};
  const ready={id:'r',site:site.domain,domain:'y.org',status:'ready',email:'e@y.org',history:[]};
  const state=quiet({prospects:{sent,r:ready},domains:{[`${site.domain}|x.org`]:'sent',[`${site.domain}|y.org`]:'r'}});
  assert.equal(citedCandidates(state,[site],crawlWith(CITED),{pitchList:()=>[general]}).length,5,'no longer gated off by sends or ready prospects');
  const f=async url=>{const u=new URL(url);if(/^cited-/.test(u.hostname)&&u.pathname==='/houseplant-care')return resp(page('Houseplant Care Basics'));
    if(/^cited-/.test(u.hostname)&&u.pathname==='/contact')return resp(`<a href="mailto:editor@${u.hostname}">mail</a>`);return nf()};
  const stats=await discoverProspects({assets:[general],sites:[site],state,fetchImpl:f,crawl:crawlWith(CITED),neighborPages:0,...free});
  assert.equal(stats.cited_candidates,3);
  for(const d of ['cited-a.net','cited-b.net','cited-c.net'])assert.ok(state.queries[`${site.domain}|cited:${d}`],d);
  const p=Object.values(state.prospects).find(x=>x.domain==='cited-a.net');
  assert.equal(p.kind,'cited');assert.deepEqual(p.cited_by_us,{our_url:'https://plantastichaven.com/plant-care-plan/'});
  // The pitch states the citation as a fact only (never "in return"), and only when cited_by_us is set.
  const pitch=templatePitch(p,general,{senderName:'Alex',site});
  assert.match(pitch.body,/already links to your article\./);assert.doesNotMatch(pitch.body,/in return|return the favou?r|in exchange/i);
  const {cited_by_us,...uncited}=p;assert.doesNotMatch(templatePitch(uncited,general,{senderName:'Alex',site}).body,/already links/);
  // Next cycle: the two left; then nothing for 90 days.
  const st2=await discoverProspects({assets:[general],sites:[site],state,fetchImpl:f,crawl:crawlWith(CITED),neighborPages:0,...free});
  assert.equal(st2.cited_candidates,2);
  const st3=await discoverProspects({assets:[general],sites:[site],state,fetchImpl:f,crawl:crawlWith(CITED),neighborPages:0,...free});
  assert.equal(st3.cited_candidates,0);
  // A domain mined over 90 days ago whose page-level rejection expired is a candidate again.
  state.queries[`${site.domain}|cited:cited-a.net`]=ago(91);
  assert.deepEqual(citedCandidates(state,[site],crawlWith(CITED),{pitchList:()=>[general]}).map(c=>c.domain),['cited-a.net']);
});

test('cited candidates still pass every admission rule: suppressed, contacted and owner-skipped publishers are never admitted',async()=>{
  const sent={id:'sent',site:site.domain,domain:'x.org',status:'sent',history:[{type:'initial',mode:'send',at:ago(3)}]};
  const state=quiet({prospects:{sent},suppression:{'cited-a.net':{reason:'Opt-out'}},contacted:{'cited-b.net':ago(200)},owner_skipped:{'cited-c.net':ago(1)}});
  const fetched=[];const f=async url=>{fetched.push(new URL(url).hostname);return nf()};
  const stats=await discoverProspects({assets:[general],sites:[site],state,fetchImpl:f,crawl:crawlWith(CITED.slice(0,3)),neighborPages:0,...free});
  assert.equal(stats.cited_candidates,0);assert.ok(!fetched.some(h=>/^cited-/.test(h)),'nothing fetched for a publisher admission refuses');
  assert.equal(stats.filtered.contacted_or_suppressed,2);assert.equal(stats.filtered.owner_skipped,1);
});

test('re-opened cited candidates are never sized by a paid lookup (no new DataForSEO spend); a first-prospects site is sized as before',async()=>{
  const sized=[];const dfs={enabled:true,canSpend:k=>k==='traffic',affordable:()=>0,serp:async()=>{throw Error('no search')},domainTraffic:async ds=>{sized.push(...ds);return {}}};
  const f=async()=>nf();
  const sent={id:'sent',site:site.domain,domain:'x.org',status:'sent',history:[{type:'initial',mode:'send',at:ago(3)}]};
  await discoverProspects({assets:[general],sites:[site],state:quiet({prospects:{sent}}),dfs,fetchImpl:f,crawl:crawlWith(CITED),neighborPages:0,perAsset:0,linkGapCalls:0,hnQueries:0,deepdivePublishers:0});
  assert.deepEqual(sized,[],'a site that already sends: its cited candidates are qualified unsized');
  await discoverProspects({assets:[general],sites:[site],state:quiet({}),dfs,fetchImpl:f,crawl:crawlWith(CITED),neighborPages:0,perAsset:0,linkGapCalls:0,hnQueries:0,deepdivePublishers:0});
  assert.equal(sized.length,5,'bootstrap candidates keep the sizing they always had');
});

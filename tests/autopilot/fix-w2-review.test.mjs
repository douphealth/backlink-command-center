// v8 wave-2 review fixes (W2S-1, W2S-2/F1, F2..F7): the reviewers' reproductions as tests. No network: fetch, Google and Gmail
// are mocked, the vault is sealed with a test key in a temporary folder, and nothing is ever sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cycle,googleWeb,GSC_KEY,OWN,ago,html,json,quietMailer,assertNoSecrets} from './w2-fix-harness.mjs';
import {checkLinks,runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {contentHtml} from '../../scripts/autopilot/broken.mjs';
import * as prospect from '../../scripts/autopilot/prospect.mjs';
import {measureLinkImpact} from '../../scripts/autopilot/impact.mjs';
import {ledgerKey} from '../../scripts/autopilot/backlinks.mjs';
import {SITES} from '../../functions/_lib/sites.js';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'x.pages.dev',host:'x.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'',
  statusTag:s=>`<span>${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};
const DAY=864e5,page=body=>async()=>html(body);

// ---- W2S-1 (a): a link to us anywhere on the pitched page stops the follow-ups ----
const sidebarPage=`<!doctype html><html><body><article><h1>Best running shoes</h1><p>${'Lorem ipsum running shoes cushioning. '.repeat(40)}</p></article>
<aside class="widget"><h3>Resources</h3><ul><li><a href="https://gearuptofit.com/shoe-finder/">Shoe Finder</a></li></ul></aside></body></html>`;
const sentProspect=()=>({id:'a',status:'sent',qv:99,site:'gearuptofit.com',domain:'runblog.example',page_url:'https://runblog.example/best-shoes/',email:'ed@runblog.example',
  asset_url:'https://gearuptofit.com/shoe-finder/',asset_title:'Shoe Finder',title:'Best running shoes',next_link_check:ago(0.001),
  history:[{type:'initial',at:ago(7),mode:'send',message_id:'<m1@x>',to:'ed@runblog.example',subject:'Shoe Finder',sender_name:'Ann'}]});
test('W2S-1: an editor who linked to us only in the sidebar after the pitch gets no follow-up (it is not counted as won either)',async()=>{
  const state={contacted:{},suppression:{},reply_health:{status:'ok',checked_at:new Date().toISOString()},sent_reconciled_at:new Date().toISOString(),prospects:{a:sentProspect()}};
  const stats=await checkLinks({state,ourDomains:['gearuptofit.com'],fetchImpl:page(sidebarPage)});
  const p=state.prospects.a;
  assert.equal(stats.won,0,'a link in the furniture is not an editorial win');assert.equal(p.status,'sent');assert.equal(p.link_check.placement,'boilerplate');
  assert.equal(p.no_followup,true,'any link to us on the page stops the follow-ups');assert.match(p.no_followup_reason,/links to us/i);
  const sent=[];const mailer={send:async m=>{sent.push(m.to)},draft:async()=>{}};
  const r=await runOutreach({state,assets:[{site:'gearuptofit.com',url:'https://gearuptofit.com/shoe-finder/',title:'Shoe Finder'}],sites:[{domain:'gearuptofit.com',topic:'running shoes'}],
    writer:{write:async()=>null},mailer,config:{mode:'send',dailyLimit:10,followupDays:5,followupMaxDays:20,senderName:'Ann',fromAddress:'ann@gearuptofit.com',gapMs:()=>0,sendWindow:false},log:()=>{}});
  assert.equal(r.followups,0);assert.deepEqual(sent,[],'nothing is sent to an editor who already links to us');
  // An older record whose page check said 'boilerplate' (before this fix) is skipped by the follow-up loop as well.
  const old={...sentProspect(),link_check:{status:200,at:ago(1),placement:'boilerplate'}};const s2={contacted:{},suppression:{},reply_health:state.reply_health,prospects:{a:old}};
  const r2=await runOutreach({state:s2,assets:[{site:'gearuptofit.com',url:'https://gearuptofit.com/shoe-finder/',title:'Shoe Finder'}],sites:[{domain:'gearuptofit.com',topic:'running shoes'}],
    writer:{write:async()=>null},mailer,config:{mode:'send',dailyLimit:10,followupDays:5,followupMaxDays:20,senderName:'Ann',fromAddress:'ann@gearuptofit.com',gapMs:()=>0,sendWindow:false},log:()=>{}});
  assert.equal(r2.followups,0);assert.deepEqual(sent,[]);
});

// ---- W2S-1 (b): a layout wrapper named after its sidebar (Genesis) is not furniture when it holds the article ----
const genesis=`<html><body><div id="wrap"><div id="inner"><div id="content-sidebar-wrap"><div id="content" class="hfeed"><div class="post type-post"><h1 class="entry-title">Best running shoes</h1>
<div class="entry-content"><p>${'Cushioning and drop explained for runners. '.repeat(30)} For fit, try the <a href="https://gearuptofit.com/shoe-finder/">Shoe Finder</a>.</p></div></div></div>
<div id="sidebar" class="sidebar widget-area"><p>Popular posts <a href="https://gearuptofit.com/">GUTF</a></p></div></div></div></div></body></html>`;
test('W2S-1: Genesis layout (#content-sidebar-wrap around the post, no main/article): the post body is content, the real sidebar is not',async()=>{
  const c=contentHtml(genesis);
  assert.match(c,/Cushioning and drop/);assert.match(c,/shoe-finder/,'the editorial link is in the content');
  assert.doesNotMatch(c,/Popular posts/,'the real sidebar is still removed');
  const state={prospects:{a:{id:'a',status:'sent',site:'gearuptofit.com',domain:'runblog.example',page_url:'https://runblog.example/best-shoes/',email:'ed@runblog.example',
    history:[{type:'initial',at:ago(6),mode:'send',message_id:'<m1@x>'}],next_link_check:ago(0.001)}}};
  const stats=await checkLinks({state,ourDomains:['gearuptofit.com'],fetchImpl:page(genesis)});
  assert.equal(stats.won,1);assert.equal(state.prospects.a.status,'won');assert.equal(state.prospects.a.won.placement,'content');assert.match(state.prospects.a.won.target,/^https:\/\/gearuptofit\.com\/shoe-finder\/?$/);
  // A small widget is still furniture on a page without main/article, and a sidebar that holds most of the page's text is not kept
  // just because the article is short when the article sits outside it.
  const plain=`<html><body><div class="post"><p>${'Plain article text about shoes. '.repeat(30)}</p></div><div class="widget"><p>Partners <a href="https://gearuptofit.com/">x</a></p></div></body></html>`;
  assert.doesNotMatch(contentHtml(plain),/gearuptofit/);assert.match(contentHtml(plain),/Plain article text/);
});

// ---- W2S-2 / F1: the pre-send re-read uses the brand names qualification used ----
test('W2S-2 / F1: a mention qualified on the crawled brand name is not rejected by the pre-send re-read as "no longer mentioned"',async()=>{
  const site=SITES.find(s=>s.domain==='plantastichaven.com'),pub='https://plantblog-secret.example/best-houseplant-care-guides';
  const body=`<html><head><title>Best houseplant care guides</title></head><body><main><article><h1>Best houseplant care guides</h1>
<p>${'Houseplant care is about light, water and soil for every houseplant. '.repeat(20)}</p><p>We like the watering guide from Plantastic Haven for houseplant care beginners.</p>
<p>${'More houseplant care tips about light and water. '.repeat(20)}</p></article></main></body></html>`;
  const names=['Plantastic Haven'],state0={brand_names:{[site.domain]:names}};
  assert.equal(typeof prospect.namesFor,'function','namesFor is shared with the pre-send check');
  assert.ok(prospect.namesFor(site,state0).includes('Plantastic Haven'));assert.equal(prospect.mentionsUs(body,site,{names:prospect.namesFor(site,state0)}),true);
  const p={id:'m',kind:'mention',site:site.domain,domain:'plantblog-secret.example',status:'ready',email:'editor@plantblog-secret.example',email_source:'https://plantblog-secret.example/contact/',
    page_url:pub,title:'Best houseplant care guides',qv:99,score:80,found_at:ago(3),asset_url:`https://${site.domain}/`,history:[]};
  const {summary,vault,text,printed}=await cycle({env:{OUTREACH_MODE:'draft'},fetchImpl:async u=>String(u).startsWith(pub)?html(body):html('',404),
    mailer:{...quietMailer(),draft:async()=>{}},state0:{prospects:{m:p},...state0}});
  const r=summary.stages.outreach?.result||{};
  assert.equal(r.page_reads,1,'the page was read again before sending');assert.equal(r.mention_gone,undefined,JSON.stringify(r));
  assert.notEqual(vault.prospects.m.status,'rejected',vault.prospects.m.reason);
  assertNoSecrets(JSON.stringify(summary),text,printed);
});

// ---- F6: a won link that moves into the footer is won but degraded, in checkLinks as in the ledger ----
test('F6: a won link moved from the article into the footer stays won (degraded), so the prospect counts and the ledger agree',async()=>{
  const A=OWN[0],src='https://pub-secret.example/post',T=`https://${A}/tool/`;
  const body=`<html><head><title>Post</title></head><body><main><article><h1>Post</h1><p>${'Words about the topic. '.repeat(60)}</p></article></main><footer><a href="${T}">our tool</a></footer></body></html>`;
  const prospects={w:{id:'w',site:A,domain:'pub-secret.example',status:'won',page_url:src,found_at:ago(90),next_link_check:ago(1),link_check:{status:200,at:ago(4)},
    won:{target:T,anchor:'our tool',rel:'follow',placement:'content',found_at:ago(60),checked_at:ago(4),missing_since:ago(4),missing_reason:'boilerplate'},
    history:[{type:'initial',at:ago(90),mode:'send'},{type:'won',at:ago(60)}]}};
  const backlinks={[ledgerKey(src,T)]:{source_url:src,source_domain:'pub-secret.example',target_url:T,site:A,anchor:'our tool',rel:'follow',nofollow:false,sponsored:false,ugc:false,placement:'content',origin:'outreach',prospect_id:'w',
    first_seen:ago(60),last_seen:ago(4),last_checked:ago(4),checks:3,http_status:200,final_url:null,canonical:null,canonical_matches:true,noindex:false,page_nofollow:false,state:'live',missing_since:null,lost_at:null,lost_reason:null,recovered_at:null,etag:null,last_modified:null,next_check:ago(-10),fail_streak:0,changes:[]}};
  const {summary,vault,text,printed}=await cycle({fetchImpl:async u=>String(u).startsWith(src)?html(body):html('',404),state0:{prospects,backlinks}});
  const w=vault.prospects.w;
  assert.equal(w.status,'won',JSON.stringify(w.won));assert.equal(w.won.placement,'boilerplate');assert.equal(w.won.missing_since,undefined);assert.equal(w.won.lost_at,undefined);
  assert.ok(!w.history.some(x=>x.type==='lost'));
  const e=Object.values(vault.backlinks)[0];assert.equal(e.state,'live');assert.deepEqual(e.flags,['moved_to_boilerplate']);
  const b=summary.backlinks;assert.equal(b.lost,0);assert.equal(b.won,1);assert.equal(b.live,1);
  assert.equal(summary.stages.link_checks.result.lost,0);assert.equal(summary.link_impact.lost,0);assert.equal(summary.link_impact.won,1);
  assertNoSecrets(JSON.stringify(summary),text,printed);
});
test('F6: the degraded link keeps a 3-way exchange open (only a link that is gone cancels it)',async()=>{
  const A='gearuptofit.com',T=`https://${A}/tool/`;
  const body=`<html><body><main><article><h1>P</h1><p>${'Words. '.repeat(200)}</p></article></main><footer><a href="${T}">tool</a></footer></body></html>`;
  const state={prospects:{w:{id:'w',site:A,domain:'pub.example',status:'won',page_url:'https://pub.example/p',found_at:ago(90),history:[{type:'initial',at:ago(90),mode:'send'}],
    exchange:{status:'their_link_live',partner_site:'plantastichaven.com',offered_at:ago(80),their_link_at:ago(60),owed_by:ago(53)},
    won:{target:T,anchor:'tool',rel:'follow',placement:'content',found_at:ago(60),checked_at:ago(15)}}}};
  await checkLinks({state,ourDomains:[A],fetchImpl:page(body)});
  const p=state.prospects.w;assert.equal(p.status,'won');assert.equal(p.won.placement,'boilerplate');assert.equal(p.exchange.status,'their_link_live');
});

// ---- F7: a lost link found again (on another page of that publisher) is recovered, never a new win ----
test('F7: a lost link of an engaged publisher found again on another of their pages is counted as recovered, not won',async()=>{
  const A='gearuptofit.com',T=`https://${A}/tool/`,old='https://pub.example/old-post',moved='https://pub.example/new-post';
  const art=(link,mod)=>html(`<html><head><title>P</title><meta property="article:modified_time" content="${mod}"></head><body><main><article><h1>P</h1><p>${'Words. '.repeat(80)}${link?`<a href="${T}">tool</a>`:''}</p></article></main></body></html>`);
  const fetchImpl=async u=>{u=String(u);
    if(u.endsWith('/robots.txt'))return new Response('User-agent: *\nAllow: /\n',{status:200,headers:{'content-type':'text/plain'}});
    if(u.includes('/wp-json/wp/v2/search'))return json([{url:moved}]);
    if(u.startsWith(old))return art(false,ago(30));if(u.startsWith(moved))return art(true,ago(2));return html('',404)};
  const state={prospects:{w:{id:'w',site:A,domain:'pub.example',status:'lost',page_url:old,found_at:ago(120),
    won:{target:T,anchor:'tool',rel:'follow',found_at:ago(80),checked_at:ago(10),lost_at:ago(10),lost_reason:'link_removed'},
    history:[{type:'initial',at:ago(100),mode:'send'},{type:'reply',at:ago(95),sentiment:'positive'},{type:'won',at:ago(80)},{type:'lost',at:ago(10),reason:'link_removed'}]}}};
  const s=await checkLinks({state,ourDomains:[A],fetchImpl,read:new Set()});
  const p=state.prospects.w;
  assert.equal(s.won,0,'not a new win');assert.equal(s.recovered,1);assert.equal(s.won_elsewhere,undefined);
  assert.equal(p.status,'won');assert.equal(p.won.kind,'won_elsewhere');assert.equal(p.won.page_url,moved);assert.ok(p.won.recovered_at);
  assert.ok(Date.parse(p.won.found_at)<Date.now()-79*DAY,'the first win date is kept');
  assert.deepEqual(p.history.map(x=>x.type),['initial','reply','won','lost','recovered']);assert.equal(p.history.at(-1).page_url,moved);
});

// ---- F2: impact percentages are stored as fractions ----
test('F2: the dashboard prints link impact as percentages of the stored fractions (1 = +100%)',async()=>{
  assert.equal(view.impactLine({kind:'observed',clicks_up:true,change:{page_clicks:1,site_clicks:0.1,per:'day'}}),'Impact: page clicks +100% vs site +10% (observed around the link date)');
  assert.equal(view.impactLine({kind:'observed',clicks_up:false,change:{page_clicks:-0.254,site_clicks:0}}),'Impact: page clicks -25% vs site 0% (observed around the link date)');
  // End to end: the record impact.mjs writes for a page whose clicks doubled while the site rose 10%.
  const found=ago(60),gsc={property:d=>'sc-domain:'+d,query:async(prop,b)=>{const after=b.startDate>found.slice(0,10);
    if(b.dimensions)return {rows:[{keys:['https://ours.example/tool/'],clicks:after?56:28,impressions:500,position:5}]};
    return {rows:[{clicks:after?1100:1000,impressions:9000}]}}};
  const state={prospects:{w:{id:'w',site:'ours.example',status:'won',page_url:'https://pub.example/p',won:{target:'https://ours.example/tool/',found_at:found,checked_at:new Date().toISOString()}}}};
  await measureLinkImpact({state,gsc,sites:[{domain:'ours.example'}],now:Date.now()});
  assert.match(view.impactLine(state.prospects.w.link_impact),/page clicks \+100% vs site \+10%/);
});

// ---- F3: the sitemap panel reads the shape the engine publishes ----
test('F3: the sitemaps panel reads gsc_sitemaps as the engine publishes it ({day, sites}) and the older array',async()=>{
  const A=OWN[0],g=googleWeb({sites:OWN,sitemaps:d=>d===A?[{path:`https://${d}/sitemap.xml`,errors:'2',warnings:'1',isPending:false,lastDownloaded:ago(3.5)}]:[]});
  const {summary}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:g.fetchImpl});
  assert.equal(Array.isArray(summary.gsc_sitemaps),false);
  const panel=view.sitemapsPanel(summary,h);
  assert.doesNotMatch(panel,/Not connected/);assert.ok(panel.includes(A));assert.match(panel,/2 errors/);
  assert.match(panel,new RegExp(`checked ${summary.gsc_sitemaps.day}`),'the day of the check is shown');
  const arr=view.sitemapsPanel({gsc_sitemaps:summary.gsc_sitemaps.sites},h);assert.ok(arr.includes(A),'an array (older shape) still renders');
  assert.match(view.sitemapsPanel({gsc_sitemaps:null},h),/Not connected/);
  assert.match(view.sitemapsPanel({gsc_sitemaps:{day:'2026-12-01',sites:[]}},h),/No sitemap data yet/);
});

// ---- F4: a disabled API or a missing permission is not a refused key ----
test('F4: the Search Console API switched off is an error, not a rejected login: the dashboard does not ask for the key again',async()=>{
  const {summary,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:googleWeb({disabled:true}).fetchImpl});
  assert.deepEqual(summary.capabilities.connections.search_console,{status:'error',error:'api_disabled'});
  assert.ok(summary.attention.some(a=>a.code==='gsc_api_disabled'),'the enable-the-API alert stays');
  const rej=view.rejectedLogins(summary,{});assert.deepEqual(rej.items,[]);assert.equal(rej.fields.size,0);
  // An older summary that still says 'rejected' for these codes does not ask for the key either; a refused key still does.
  for(const error of ['api_disabled','no_permission'])assert.deepEqual(view.rejectedLogins({capabilities:{connections:{search_console:{status:'rejected',error}}}},{}).items,[]);
  assert.deepEqual(view.rejectedLogins({capabilities:{connections:{search_console:{status:'rejected',error:'oauth_rejected'}}}},{}).items,[['Search Console','oauth_rejected']]);
  const refused=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:googleWeb({token:'refused'}).fetchImpl});
  assert.equal(refused.summary.capabilities.connections.search_console.status,'rejected');assert.equal(view.rejectedLogins(refused.summary,{}).items.length,1);
  assertNoSecrets(JSON.stringify(summary),text,printed);
});

// ---- F5: link impact reads the GA4 property that has the site's data ----
test('F5: link impact asks the GA4 property ga4Daily found with data, not the first candidate',async()=>{
  const A=OWN[0],OLD='properties/111',LIVE='properties/222',referralCalls=[];
  const base=googleWeb({sites:OWN}).fetchImpl;
  const f=async(u,o)=>{const url=new URL(String(u));
    if(/^analytics(admin|data)\.googleapis\.com$/.test(url.hostname)){
      if(url.pathname.endsWith('/accountSummaries'))return json({accountSummaries:[{propertySummaries:[{property:OLD},{property:LIVE}]}]});
      if(url.pathname.endsWith('/dataStreams'))return json({dataStreams:[{webStreamData:{defaultUri:`https://${A}`}}]});
      if(url.pathname.endsWith(':runReport')){const prop=url.pathname.match(/properties\/\d+/)[0],b=JSON.parse(o.body),dims=b.dimensions.map(d=>d.name),mets=b.metrics.map(m=>m.name);
        if(b.dimensionFilter&&JSON.stringify(b.dimensionFilter).includes('referral')){referralCalls.push(prop);
          return json(prop===LIVE?{dimensionHeaders:[{name:'sessionSource'}],metricHeaders:mets.map(name=>({name})),rows:[{dimensionValues:[{value:'pub-secret.example'}],metricValues:[{value:'9'},{value:'1'}]}]}:{rows:[]})}
        if(prop===OLD||dims[0]!=='landingPage')return json({rows:[]});
        return json({dimensionHeaders:dims.map(name=>({name})),metricHeaders:mets.map(name=>({name})),rowCount:1,rows:[{dimensionValues:[{value:'/tool/'},{value:'Organic Search'}],metricValues:mets.map(()=>({value:'10'}))}]})}
      return json({},404)}
    return base(u,o)};
  const prospects={w:{id:'w',site:A,domain:'pub-secret.example',status:'won',page_url:'https://pub-secret.example/post',found_at:ago(90),next_link_check:ago(-10),
    won:{target:`https://${A}/tool/`,anchor:'x',rel:'follow',found_at:ago(60),checked_at:ago(1)},history:[{type:'initial',at:ago(90),mode:'send'},{type:'won',at:ago(60)}]}};
  const {summary,vault,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:f,state0:{prospects}});
  assert.equal(vault.ga4.by_site[A].property,LIVE);assert.equal(vault.ga4.by_site[A].tracking,true);
  assert.deepEqual([...new Set(referralCalls)],[LIVE]);
  assert.equal(vault.prospects.w.link_impact?.referral?.sessions,9);assert.equal(summary.link_impact.referral_sessions,9);
  assert.doesNotMatch(JSON.stringify(summary)+text+printed,/properties\/|pub-secret/);
});

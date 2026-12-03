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
const view=await import('../../public/autopilot-view.js');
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
  const state={contacted:{},suppression:{},reply_health:{status:'ok',checked_at:new Date().toISOString()},prospects:{a:sentProspect()}};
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


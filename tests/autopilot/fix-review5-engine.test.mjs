// Review 5, engine. No network: mail, IMAP and the web are injected.
//  R5E-1  an automatic answer never promises a return link from a partner site C the owner paused (or one failing now).
//  R5E-2  each Sent-folder message is restored on one prospect only (a lost state, a draft the owner sent).
//  R5E-5  a Sent message with its own id of ours that is on record nowhere is restored, even within 15 minutes of a sibling's.
//  R5E-3  "Mark handled" is compared with when a reply reached the dashboard (or what the dashboard showed), not when it was read.
//  R5E-4  a held prospect's answer draft that can still be sent keeps its partner page and its publisher reserved.
//  R5E-7  the deep-dive's own sitemap fetches honour robots.txt on every redirect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {answerReplies} from '../../scripts/autopilot/replies.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import * as ownerActions from '../../scripts/autopilot/owner-actions.mjs';
const {applyOwnerActions,ownerHold}=ownerActions,markRepliesShown=(...a)=>ownerActions.markRepliesShown(...a);
import {reconcileSent,runOutreach,sentToday} from '../../scripts/autopilot/outreach.mjs';
import {buildPartnerIndex,pickPartner,exchangeTally,publisherFootprint} from '../../scripts/autopilot/exchange.mjs';
import {topTerms} from '../../scripts/autopilot/util.mjs';
import {deepDive} from '../../scripts/autopilot/deepdive.mjs';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
/** A time `ms` ago, but never before the start of the current UTC day: sentToday counts today's UTC calendar day (R6E-3). */
const todayAgo=ms=>Math.max(Date.now()-ms,Date.parse(iso().slice(0,10)+'T00:00:00Z'));
const body=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8')};

// ---- R5E-1 ----
test('R5E-1: REPLY_MODE=send never answers by itself with a return link from a paused partner site C; the answer waits as a draft',async()=>{
  const A=SITES[2].domain,C=SITES[4].domain;
  const run=async({pauseC=false,failing=[]}={})=>{
    const offer={partner_site:C,partner_page:`https://${C}/some-guide/`,partner_title:'Some Guide',their_url:'https://blogger.example/post/',their_title:'Their post',score:0.7};
    const asset={url:`https://${A}/page/`,title:'Our Page Title Here',description:'A long enough description for the asset that is over thirty chars.'};
    const p={id:'p1',site:A,domain:'blogger.example',page_url:'https://blogger.example/post/',email:'jo@blogger.example',author:'Jo Smith',status:'positive',awaiting_us:true,asset_url:asset.url,asset_title:asset.title,
      exchange:{...offer,status:'accepted',offered_at:ago(4),accepted_at:iso()},
      history:[{type:'initial',mode:'send',to:'jo@blogger.example',at:ago(4),message_id:'<lf-111@me.example>',sender_name:'Pat',subject:'Hi'},
        {type:'reply',at:iso(),from:'jo@blogger.example',sentiment:'positive',exchange:'accepted',question:false,message_id:'<r1@blogger.example>',in_reply_to:'<lf-111@me.example>',subject:'Re: Hi',excerpt:'Deal, sounds good.'}]};
    const state={prospects:{p1:p},suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso()};
    if(pauseC){assert.equal(applyOwnerActions(state,keyed([{site:C,a:'pause_site',at:iso()}]),{key:TKEY,sites:SITES}).applied,1);assert.equal(ownerHold(state,p),'','A and the publisher are not held')}
    const mail={drafts:[],sent:[],draft:async r=>mail.drafts.push(r),send:async x=>mail.sent.push(x),
      authorizeRecipient:async q=>{const t=Date.now(),email=q.email;return {ok:true,email,evidence:{source:`https://${q.domain}/contact/`,email,rank:95,observed_at:iso(t)},
        verification:hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,t)}}};
    const stats=await answerReplies({state,mailer:mail,writer:null,assets:[asset],sites:SITES,config:{replyMode:'send',mode:'send',fromAddress:'me@me.example',senderName:'Pat',sendWindow:false,failingSites:failing,exchangeScope:'pitches'}});
    return {stats,p,sent:mail.sent.map(x=>body(x.raw)),drafts:mail.drafts.map(body)};
  };
  const active=await run();
  assert.equal(active.stats.sent,1,'control: C active, the plain yes is confirmed automatically');assert.match(active.sent[0],new RegExp(`on ${C.replace('.','\\.')}, a separate site I run`));
  const paused=await run({pauseC:true});
  assert.equal(paused.stats.sent,0,'no automatic email promises a link from a paused site');
  assert.equal(paused.stats.drafted,1);assert.equal(paused.p.reply_draft.reason,'partner_paused');assert.equal(paused.p.reply_draft.mode,'draft');
  const failing=await run({failing:[C]});
  assert.equal(failing.stats.sent,0,'nor from a site failing right now');assert.equal(failing.p.reply_draft.reason,'partner_failing');
});

// ---- R5E-2 / R5E-5 ----
const mk=(id,site,extra={})=>({id,site,domain:'pub.example',page_url:`https://pub.example/${id}/`,email:'editor@pub.example',status:'ready',qv:99,asset_url:`https://${site}/a/`,asset_title:'G',history:[],...extra});
const imapOf=sent=>({sentRecipients:async()=>Object.assign(sent.map(m=>({...m})),{complete:true})});
test('R5E-2: a lost state: one Sent email on record nowhere is restored on one of the two prospects for that address, never both',async()=>{
  const state={prospects:{a:mk('a','gearuptofit.com'),b:mk('b','plantastichaven.com')},contacted:{},suppression:{}};
  const T=todayAgo(2*36e5);
  const r=await reconcileSent({state,imap:imapOf([{to:'editor@pub.example',at:iso(T),message_id:'<lf-x1@owned.example>'}])});
  assert.equal(r.restored,1);assert.equal(sentToday(state),1,'one email, counted once');
  assert.deepEqual([state.prospects.a.status,state.prospects.b.status],['sent','skipped_duplicate']);
  assert.equal(state.prospects.b.history.length,0,'no pitch invented for the second site');
  // Every later cycle agrees (the restored record is on a now).
  const again=await reconcileSent({state,imap:imapOf([{to:'editor@pub.example',at:iso(T),message_id:'<lf-x1@owned.example>'}])});
  assert.equal(again.restored,0);assert.equal(sentToday(state),1);
});
test('R5E-2: drafts mode: the draft the owner sent belongs to the prospect that drafted it, not to its sibling',async()=>{
  const sites=[{domain:'gearuptofit.com',topic:'fitness'},{domain:'plantastichaven.com',topic:'plants'}];
  const state={prospects:{a:mk('a','gearuptofit.com',{score:9}),b:mk('b','plantastichaven.com',{score:5})},contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),ramp_started_at:ago(30)};
  const drafts=[];
  await runOutreach({state,assets:[{url:'https://gearuptofit.com/a/',title:'G'},{url:'https://plantastichaven.com/a/',title:'G'}],sites,writer:{write:async()=>({subject:'Resource',body:'Hello there, a resource for your page.'})},
    mailer:{draft:async raw=>drafts.push(raw),send:async()=>{throw Error('drafts mode never sends')}},config:{mode:'draft',dailyLimit:4,followupDays:6,fromAddress:'me@owned.example',senderName:'Alex',gapMs:()=>0,sendWindow:false}});
  const a=state.prospects.a,b=state.prospects.b,drafter=[a,b].find(p=>p.history.some(h=>h.type==='initial'&&h.mode==='draft')),other=drafter===a?b:a;
  assert.ok(drafter,'one draft was written');assert.equal(drafts.length,1);assert.equal(other.status,'skipped_duplicate');
  // The owner sends that draft from Gmail: the Sent folder carries its id.
  const id=drafter.history.find(h=>h.type==='initial').message_id;
  const r=await reconcileSent({state,imap:imapOf([{to:'editor@pub.example',at:iso(todayAgo(60e3)),message_id:id}])});
  assert.equal(r.restored,1);assert.equal(sentToday(state),1);
  assert.equal(drafter.status,'sent');assert.equal(other.history.length,0,'the sibling gets no invented pitch');
});
test('R5E-5: a second email of ours (its own id, on record nowhere) sent 10 minutes after a sibling\'s is restored, not merged into it',async()=>{
  // Both sends fall on today's UTC day (sentToday), however soon after midnight the suite runs: the second is up to 10 minutes later.
  const T0=todayAgo(40*60e3),T1=Math.min(T0+10*60e3,Date.now());
  const a=mk('a','gearuptofit.com',{status:'sent',history:[{type:'initial',mode:'send',to:'editor@pub.example',at:iso(T0),message_id:'<lf-1@owned.example>'}]}),b=mk('b','plantastichaven.com');
  const state={prospects:{a,b},contacted:{'pub.example':iso(T0)},suppression:{}};
  const r=await reconcileSent({state,imap:imapOf([{to:'editor@pub.example',at:iso(T0),message_id:'<lf-1@owned.example>'},{to:'editor@pub.example',at:iso(T1),message_id:'<lf-2@owned.example>'}])});
  assert.equal(r.restored,1);assert.equal(sentToday(state),2,'two emails went out today');
  assert.equal(b.status,'sent');assert.equal(b.history[0].at,iso(T1));assert.ok(b.next_link_check,'b is checked for a link like any pitch');
  assert.equal(a.history.length,1);
  // Mail without an id of ours (sent by hand, or before ids were recorded) still matches a sibling's record by address and time.
  const c=mk('c','gearuptofit.com',{status:'sent',history:[{type:'initial',mode:'send',to:'editor@pub.example',at:iso(T0),message_id:'<lf-3@owned.example>'}]}),d=mk('d','plantastichaven.com');
  const s2={prospects:{c,d},contacted:{},suppression:{}};
  const r2=await reconcileSent({state:s2,imap:imapOf([{to:'editor@pub.example',at:iso(T0+60e3),message_id:'<CAF123@mail.gmail.com>'}])});
  assert.equal(r2.restored,0);assert.equal(d.status,'skipped_duplicate');
});

// ---- R5E-3 ----
test('R5E-3: replies are stamped with when they reached the dashboard; a tap after the read but before that cycle published settles nothing',async()=>{
  const KEY='integration-test-key-'.repeat(2);
  const web=async url=>{const u=new URL(url);return new Response(/\.(xml|txt)$/.test(u.pathname)?'':'<html><body><main><h1>x</h1></main></body></html>',{status:/\.(xml|txt)$/.test(u.pathname)?404:200,headers:{'content-type':'text/html; charset=utf-8'}})};
  const dir=await mkdtemp(join(tmpdir(),'r5e3-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const SITE=SITES[0].domain,ED='jane@pubsite.example',MID='<lf-mi0abc-k3y5z8q1@owned.example>',sentAt=ago(5);
  const state0={v:2,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{'pubsite.example':sentAt},domains:{[`${SITE}|pubsite.example`]:'pub1'},sent_rebuilt_at:ago(30),
    prospects:{pub1:{id:'pub1',site:SITE,domain:'pubsite.example',page_url:'https://pubsite.example/resources/',email:ED,author:'Jane Doe',status:'sent',qv:QUALIFY_VERSION,score:80,asset_url:`https://${SITE}/guide/`,asset_title:'Guide',
      found_at:ago(10),last_subject:'Guide for your resources page',history:[{type:'initial',at:sentAt,to:ED,subject:'Guide for your resources page',message_id:MID,mode:'send',sender_name:'Alex'}]}}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  const reply=(id,text,ms)=>({uid:id,messageId:`<${id}@pubsite.example>`,from:ED,subject:'Re: Guide for your resources page',date:new Date(Date.now()-ms).toUTCString(),inReplyTo:MID,references:MID,autoSubmitted:'',body:text});
  const inbox=[];
  // The Sent-folder check runs after the replies stage; it takes a moment, as it does against Gmail.
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('no sends')},draft:async()=>{},
    imap:{recentHeaders:async()=>Object.assign([...inbox],{complete:true}),sentRecipients:async()=>{await new Promise(r=>setTimeout(r,30));return Object.assign([{to:ED,at:sentAt,message_id:MID}],{complete:true})}}};
  const env={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off'};
  const vault=async()=>open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
  const cycle=extra=>runAutopilot({env:{...env,...extra},argv:[],fetchImpl:web,mailer,useCache:false,paths});
  try{
    inbox.push(reply('r1','Happy to add it. We charge $45 per link.',3*36e5));
    const c1=await cycle();
    let s=await vault();const r1=s.prospects.pub1.history.filter(h=>h.type==='reply')[0];
    assert.equal(r1.shown_at,c1.summary.generated_at,'stamped with the cycle that published it');
    inbox.push(reply('r2','Update: our editor says the fee is now $300 per link, paid in advance.',30*60e3));
    const c2=await cycle();
    s=await vault();const r2=s.prospects.pub1.history.filter(h=>h.type==='reply').at(-1),pub2=Date.parse(c2.summary.generated_at);
    assert.equal(r2.shown_at,c2.summary.generated_at);assert.equal(s.prospects.pub1.history.filter(h=>h.type==='reply')[0].shown_at,c1.summary.generated_at,'an earlier stamp is kept');
    // The owner, still looking at the $45 reply, taps "Mark handled" after r2 was read but before cycle 2 published.
    const tap=Math.floor((Date.parse(r2.at)+pub2)/2);assert.ok(Date.parse(r2.at)<tap&&tap<pub2);
    const c3=await cycle({OWNER_ACTIONS:JSON.stringify([{t:_oat(KEY,'pub1'),a:'decided',at:iso(tap)}])});
    s=await vault();
    assert.deepEqual([c3.summary.owner_actions.applied,c3.summary.owner_actions.rejected_by],[0,{superseded:1}]);
    assert.equal(s.prospects.pub1.awaiting_us,true,'the $300 condition still waits for the owner');assert.equal(s.prospects.pub1.owner_decided_at,undefined);
    // Once the owner has seen it (a tap after cycle 2 published), it is settled.
    const c4=await cycle({OWNER_ACTIONS:JSON.stringify([{t:_oat(KEY,'pub1'),a:'decided',at:iso(pub2+1000)}])});
    assert.equal(c4.summary.owner_actions.applied,1);assert.equal((await vault()).prospects.pub1.awaiting_us,false);
  }finally{await rm(dir,{recursive:true,force:true})}
});
test('R5E-3: the dashboard says which published data it showed (seen): a reply published after that is never settled by the tap',()=>{
  const G1=Date.parse('2026-11-30T09:20:00Z'),G2=Date.parse('2026-11-30T10:25:00Z');
  const mkState=()=>({prospects:{p1:{id:'p1',site:SITES[0].domain,domain:'pub.example',status:'positive',awaiting_us:true,needs_owner:true,condition:'paid',last_reply_at:iso(G1-60*60e3),
    history:[{type:'reply',at:iso(G1-5*60e3),shown_at:iso(G1),condition:'paid',excerpt:'We charge $45'},{type:'reply',at:iso(G2-20*60e3),shown_at:iso(G2),condition:'paid',excerpt:'now $300'}]}}});
  // Tapped 10:30 (after cycle 2 published at 10:25), but the page still showed cycle 1's data (not reloaded since).
  let s=mkState();let r=applyOwnerActions(s,keyed([{id:'p1',a:'decided',at:iso(G2+5*60e3),seen:iso(G1)}]),{key:TKEY,sites:SITES,now:()=>new Date(G2+40*60e3)});
  assert.deepEqual([r.applied,r.rejected_by],[0,{superseded:1}]);assert.equal(s.prospects.p1.awaiting_us,true);
  // The page showed cycle 2's data: settled.
  s=mkState();r=applyOwnerActions(s,keyed([{id:'p1',a:'decided',at:iso(G2+5*60e3),seen:iso(G2)}]),{key:TKEY,sites:SITES,now:()=>new Date(G2+40*60e3)});
  assert.equal(r.applied,1);assert.equal(s.prospects.p1.awaiting_us,false);
  // A `seen` later than the tap never widens it.
  s=mkState();r=applyOwnerActions(s,keyed([{id:'p1',a:'decided',at:iso(G2-60e3),seen:iso(G2+60*60e3)}]),{key:TKEY,sites:SITES,now:()=>new Date(G2+40*60e3)});
  assert.equal(r.applied,0);
  // markRepliesShown stamps only replies without a stamp.
  const st={prospects:{x:{history:[{type:'reply',at:'a',shown_at:'old'},{type:'reply',at:'b'},{type:'initial',at:'c'}]}}};
  markRepliesShown(st,'2026-11-30T12:00:00.000Z');
  assert.deepEqual(st.prospects.x.history.map(h=>h.shown_at),['old','2026-11-30T12:00:00.000Z',undefined]);
  // Only replies read by this cycle: one stored before stamps existed keeps its read time (it reached the dashboard long ago).
  const s2={prospects:{x:{history:[{type:'reply',at:'2026-11-29T08:00:00Z'},{type:'reply',at:'2026-11-30T11:58:00Z'}]}}};
  markRepliesShown(s2,'2026-11-30T12:00:00.000Z',{since:'2026-11-30T11:55:00Z'});
  assert.deepEqual(s2.prospects.x.history.map(h=>h.shown_at),[undefined,'2026-11-30T12:00:00.000Z']);
});

// ---- R5E-4 ----
test('R5E-4: an answer draft that can still be sent keeps its partner page and its publisher while its site is paused',async()=>{
  const CFG={mode:'abc',perPartnerSiteMonth:6,perPartnerPage:2,fulfilDays:7};
  const rec=(site,path,{title,h1=title,words=900,h2=[],text=''}={})=>({site,url:`https://${site}${path}`,final_url:`https://${site}${path}`,status:200,technical_status:'technically_eligible',canonical:`https://${site}${path}`,noindex:false,title,h1,words,h2,terms:topTerms(`${title} ${h1} ${h1} ${h2.join(' ')} ${text}`,60),external_links:[]});
  const crawl=[{site:'lang.example',pages:[rec('lang.example','/flashcards-for-vocabulary/',{title:'How to make flashcards for vocabulary',h2:['Choosing words','Spaced review','Apps vs paper'],text:'flashcards vocabulary language learners spaced repetition review apps anki memory words'})]},
    {site:'study.example',pages:[]},{site:'stains.example',pages:[]},{site:'other.example',pages:[]}];
  const sites=[{domain:'study.example',topic:'study'},{domain:'lang.example',topic:'lang'},{domain:'stains.example',topic:'stains'},{domain:'other.example',topic:'other'}];
  const idx=buildPartnerIndex(crawl,sites);
  const B=(id,site,domain)=>({id,site,domain,page_url:`https://${domain}/spaced-repetition-apps/`,email:`ed@${domain}`,title:'The best spaced repetition apps for language learners',fit_section:'Flashcard apps compared',
    fit_excerpt:'Anki and other flashcard apps schedule reviews with spaced repetition so vocabulary sticks.',excerpt:'Spaced repetition apps like Anki show each flashcard just before you forget it.',asset_url:`https://${site}/guide/`,asset_title:'Guide',status:'ready',history:[]});
  const PAGE='https://lang.example/flashcards-for-vocabulary';
  const p=B('p','study.example','langblog.example');p.status='replied';
  p.exchange_draft={partner_site:'lang.example',partner_page:PAGE,partner_title:'How to make flashcards for vocabulary',their_url:p.page_url,their_title:p.title,score:9,message_id:'<lf-d1@x>',at:ago(2)};
  const q1=B('q1','stains.example','pub1.example'),q2=B('q2','stains.example','pub2.example'),same=B('same','other.example','langblog.example');same.page_url='https://langblog.example/other-article/';
  const state={prospects:{p,q1,q2,same},suppression:{},contacted:{}};
  applyOwnerActions(state,keyed([{site:'study.example',a:'pause_site'}]),{key:TKEY,sites});
  assert.equal(ownerHold(state,p),'site_paused');
  assert.equal(exchangeTally(state).page.get(PAGE),1,'the held draft still holds its page');
  assert.equal(publisherFootprint(state,'langblog.example',{except:same}).running,true,'and its publisher');
  const pick=x=>pickPartner(x,x.site,{index:idx,state,cfg:CFG,now:new Date()});
  const o1=pick(q1);assert.ok(o1,'one slot is left on the page');q1.exchange={...o1,status:'offered',offered_at:iso(),via:'email'};q1.status='sent';
  assert.equal(pick(q2),null,'the page cap (2) counts the held draft');
  assert.equal(pick(same),null,'no second exchange for the same publisher through another site');
  // The owner sends the old draft from Gmail: the page is at its cap, not over it.
  const r=await reconcileSent({state,imap:imapOf([{to:p.email,at:iso(),message_id:'<lf-d1@x>'}])});
  assert.equal(r.exchange_offers_sent,1);assert.equal(p.exchange.status,'offered');assert.equal(p.exchange.over_cap,undefined);
  assert.equal(exchangeTally(state).page.get(PAGE),2);
});

// ---- R5E-7 ----
test('R5E-7: a sitemap that redirects into a Disallowed path is never requested, and counts as robots-skipped',async()=>{
  const xml=b=>new Response(b,{headers:{'content-type':'application/xml'}});
  const site={domain:'breadsite.example',topic:'sourdough baking',competitors:[]};
  const asset={site:site.domain,url:'https://breadsite.example/starter-calculator/',title:'Sourdough Starter Feeding Calculator',h1:'Sourdough Starter Feeding Calculator',terms:['sourdough','starter','feeding','calculator']};
  const D='crumbjournal.blog',key=`${site.domain}|${D}`;
  const mkState=()=>({prospects:{old:{id:'old',site:site.domain,domain:D,page_url:`https://${D}/holiday`,status:'rejected',reason:'Weak topical match',found_at:ago(4),history:[]}},domains:{[key]:'old'},domain_rejections:{[key]:{at:ago(4),kind:'page',code:'weak_match'}}});
  const run=async robotsTxt=>{
    const calls=[];
    const f=async url=>{const u=new URL(url);calls.push(u.pathname);
      if(u.pathname==='/robots.txt')return new Response(robotsTxt,{headers:{'content-type':'text/plain'}});
      if(u.pathname==='/sitemap.xml')return new Response(null,{status:302,headers:{location:`https://${D}/private/sitemap.xml`}});
      if(u.pathname==='/sitemap_index.xml')return new Response(null,{status:301,headers:{location:`https://${D}/members/post-sitemap.xml`}});
      if(u.pathname==='/private/sitemap.xml'||u.pathname==='/members/post-sitemap.xml')return xml(`<urlset><url><loc>https://${D}/sourdough-starter-feeding-schedule/</loc></url></urlset>`);
      return new Response('nf',{status:404,headers:{'content-type':'text/html'}})};
    const r=await deepDive({state:mkState(),sites:[site],pitchList:()=>[asset],fetchImpl:f});
    return {...r,calls};
  };
  const blocked=await run('User-agent: *\nDisallow: /private/\nDisallow: /members/\n');
  assert.ok(!blocked.calls.includes('/private/sitemap.xml')&&!blocked.calls.includes('/members/post-sitemap.xml'),blocked.calls.join(' '));
  assert.ok(blocked.stats.robots_skipped>=2);assert.deepEqual(blocked.candidates,[]);
  // Control: allowed, the same redirect is followed and its page found.
  const open=await run('User-agent: *\nDisallow: /cart/\n');
  assert.ok(open.calls.includes('/private/sitemap.xml'));assert.equal(open.candidates.length,1);
  // A sitemap listed in robots.txt with a trailing '/' that a Disallow names is checked as listed.
  const listed=await (async()=>{const calls=[];const f=async url=>{const u=new URL(url);calls.push(u.pathname);
    if(u.pathname==='/robots.txt')return new Response(`User-agent: *\nDisallow: /maps/$\nSitemap: https://${D}/maps/\n`,{headers:{'content-type':'text/plain'}});
    return new Response('nf',{status:404,headers:{'content-type':'text/html'}})};
    const r=await deepDive({state:mkState(),sites:[site],pitchList:()=>[asset],fetchImpl:f});return {...r,calls}})();
  assert.ok(!listed.calls.includes('/maps')&&!listed.calls.includes('/maps/'),listed.calls.join(' '));
});

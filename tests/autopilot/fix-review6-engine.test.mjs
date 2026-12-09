// Review 6, engine. No network: IMAP and mail are injected.
//  R6E-1  an opt-out that matches no prospect, sent from a parent or a subdomain of the host we emailed, is that publisher's
//         opt-out: every host of it we emailed is suppressed (and the addresses we wrote to there), so no follow-up goes out.
//  R6E-2  "Never contact" holds every address of the skipped publisher (alternates, the address it was emailed at, a contact
//         form's), and an address a held prospect picks up during the cycle is held in that same cycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {processReplies,runOutreach,screenQueue} from '../../scripts/autopilot/outreach.mjs';
import {isSuppressed} from '../../scripts/autopilot/recipient-policy.mjs';
import {contactedKeys,contactedFamily} from '../../scripts/autopilot/util.mjs';
import {applyOwnerActions,ownerHold,syncOwnerSkippedEmails} from '../../scripts/autopilot/owner-actions.mjs';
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
const SITE='mysite.example';

// ---- R6E-1 ----
/** We pitched `email` on `host` 8 days ago (the follow-up is due); `from` then writes a fresh email (no thread headers). */
async function optOut({host,email=`ed@${host}`,from,subject='unsubscribe',body='Please unsubscribe us and do not contact our writers again.',extra={}}){
  const p={id:'p1',site:SITE,domain:host,page_url:`https://${host}/post/`,email,status:'sent',qv:99,asset_url:`https://${SITE}/guide/`,asset_title:'Guide',
    history:[{type:'initial',mode:'send',to:email,at:ago(8),message_id:'<lf-abc123@mysite.example>',subject:'A guide for your readers',sender_name:'Sam'}]};
  const state={prospects:{p1:p},contacted:{[host]:ago(8),...extra},suppression:{}};
  const imap={recentHeaders:async()=>Object.assign([{uid:'9',messageId:`<x1@${from.split('@')[1]}>`,from,subject,date:new Date().toUTCString(),inReplyTo:'',references:'',autoSubmitted:'',body}],{complete:true})};
  const stats=await processReplies({state,imap,self:'me@mysite.example'});
  state.reply_health={status:'ok',checked_at:iso()};state.sent_reconciled_at=iso();
  const sent=[];
  await runOutreach({state,assets:[{url:`https://${SITE}/guide/`,title:'Guide'}],sites:[{domain:SITE,topic:'guides'}],writer:{write:async()=>({subject:'s',body:'hello'})},
    mailer:{send:async m=>sent.push(m.to),draft:async()=>{}},config:{mode:'send',dailyLimit:20,followupDays:6,fromAddress:'me@mysite.example',senderName:'Sam',gapMs:()=>0,sendWindow:false}});
  return {state,p,stats,sent,held:isSuppressed(state,p.email,p.domain)};
}

test('R6E-1: control: an opt-out from the host we emailed is honoured (same-host path)',async()=>{
  const r=await optOut({host:'pub.example',from:'managing.editor@pub.example'});
  assert.equal(r.held,true);assert.deepEqual(r.sent,[]);
});

test('R6E-1: an opt-out from the parent of the host we pitched suppresses that host: no follow-up',async()=>{
  const r=await optOut({host:'blog.pub.example',from:'managing.editor@pub.example'});
  assert.equal(r.stats.unmatched_optouts,1);
  assert.equal(r.held,true,'the pitched publisher is suppressed');
  assert.deepEqual(r.sent,[],'no follow-up to ed@blog.pub.example');
  assert.ok(r.state.suppression['managing.editor@pub.example'],'the sender too');
  assert.ok(r.state.suppression['ed@blog.pub.example'],'and the address we wrote to there');
  // The parent itself is not suppressed on its own say-so: on a hosting platform the parent is not the blogger.
  assert.equal(r.state.suppression['pub.example'],undefined);
});

test('R6E-1: a plain subject ("Your emails") with an opt-out body from the parent is tied the same way',async()=>{
  const r=await optOut({host:'blog.pub.example',from:'managing.editor@pub.example',subject:'Your emails',body:'Please stop emailing our writers. Remove us from your list.'});
  assert.equal(r.held,true);assert.deepEqual(r.sent,[]);
});

test('R6E-1: an opt-out from a subdomain of the host we pitched suppresses that host',async()=>{
  const r=await optOut({host:'pub.example',from:'managing.editor@news.pub.example'});
  assert.equal(r.held,true);assert.deepEqual(r.sent,[]);
  assert.ok(r.state.suppression['pub.example']);
});

test('R6E-1: the address on the parent, page on a subdomain: the parent\'s opt-out stops the follow-up to that address',async()=>{
  const r=await optOut({host:'blog.pub.example',email:'writer@pub.example',from:'boss@pub.example',body:'Please remove us.'});
  assert.equal(r.held,true);assert.deepEqual(r.sent,[]);
  assert.ok(r.state.suppression['writer@pub.example']);
});

test('R6E-1: every host of the publisher we emailed is suppressed; a sibling subdomain stays another publisher',async()=>{
  const r=await optOut({host:'blog.pub.example',from:'managing.editor@pub.example',extra:{'shop.pub.example':ago(20)}});
  assert.ok(r.state.suppression['blog.pub.example']);assert.ok(r.state.suppression['shop.pub.example']);
  const s=await optOut({host:'jane.substack.example',from:'bob@bob.substack.example',body:'Please remove us.'});
  assert.equal(s.held,false,'bob.substack.example is not jane.substack.example');
  assert.ok(s.state.suppression['bob@bob.substack.example'],'the sender\'s own address is still suppressed');
  assert.deepEqual(s.sent,['ed@jane.substack.example']);
});

test('R6E-1: contactedKeys lists the contacted hosts of one publisher; contactedFamily reads the same set',()=>{
  const state={contacted:{'pub.example':ago(30),'blog.pub.example':ago(3),'shop.pub.example':'','other.example':ago(1),'jane.substack.example':ago(2)}};
  assert.deepEqual(contactedKeys(state,'news.pub.example').sort(),['pub.example']);
  assert.deepEqual(contactedKeys(state,'www.pub.example').sort(),['blog.pub.example','pub.example'],'an empty time is not contacted');
  assert.deepEqual(contactedKeys(state,'substack.example'),['jane.substack.example']);
  assert.deepEqual(contactedKeys(state,'bob.substack.example'),[]);
  assert.deepEqual(contactedKeys({},'pub.example'),[]);
  assert.equal(contactedFamily(state,'pub.example').last,Date.parse(state.contacted['blog.pub.example']));
});

// ---- R6E-2 ----
const S1=SITES[0].domain,S2=SITES[1].domain,JANE='jane.writer@gmail.com';
const asset=d=>`https://${d}/a/`;
const prospect=(id,site,domain,email,extra={})=>({id,site,domain,page_url:`https://${domain}/p-${id}/`,email,status:'ready',qv:99,score:5,asset_url:asset(site),asset_title:'Guide',history:[],...extra});
const pitch=async state=>{const sent=[];
  await runOutreach({state,assets:[{url:asset(S1),title:'G'},{url:asset(S2),title:'G'}],sites:[{domain:S1,topic:'a'},{domain:S2,topic:'b'}],writer:{write:async()=>({subject:'s',body:'b'})},
    mailer:{send:async m=>sent.push(m.to),draft:async()=>{}},config:{mode:'send',dailyLimit:10,followupDays:6,fromAddress:'me@x.example',senderName:'A',gapMs:()=>0,sendWindow:false}});
  return sent};
const base=prospects=>({contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),ramp_started_at:ago(30),prospects});
const skip=(state,id)=>{assert.equal(applyOwnerActions(state,keyed([{id,a:'skip'}]),{key:TKEY,sites:[S1,S2]}).applied,1);syncOwnerSkippedEmails(state)};

test('R6E-2: "Never contact" holds the skipped publisher\'s published alternate on any domain',async()=>{
  const state=base({a:prospect('a',S1,'blog-one.example','editor@blog-one.example',{alternates:[JANE]}),b:prospect('b',S2,'blog-two.example',JANE)});
  skip(state,'a');
  assert.equal(ownerHold(state,state.prospects.b),'owner_skipped','the same person, published on the skipped blog');
  assert.deepEqual(await pitch(state),[]);
});

test('R6E-2: the address the skipped publisher was emailed at, and the one it answered a form from, are held too',async()=>{
  const state=base({
    a:prospect('a',S1,'blog-one.example','contact@blog-one.example',{status:'sent',history:[{type:'initial',mode:'send',to:JANE,at:ago(100)}]}),
    f:prospect('f',S1,'form-one.example','',{status:'form_ready',form_contact:'Owner.Person@Mailbox.example'}),
    b:prospect('b',S2,'blog-two.example',JANE),c:prospect('c',S2,'blog-three.example','owner.person@mailbox.example')});
  skip(state,'a');skip(state,'f');
  assert.equal(ownerHold(state,state.prospects.b),'owner_skipped');
  assert.equal(ownerHold(state,state.prospects.c),'owner_skipped','a form-only publisher has no p.email, its answering address is held');
  assert.deepEqual(await pitch(state),[]);
  // Only the skipped publisher's own addresses: an unrelated prospect is still pitched.
  const s2=base({a:prospect('a',S1,'blog-one.example','editor@blog-one.example',{alternates:[JANE]}),d:prospect('d',S2,'blog-four.example','someone@blog-four.example')});
  skip(s2,'a');assert.deepEqual(await pitch(s2),['someone@blog-four.example']);
});

test('R6E-2: an address a held prospect of the skipped publisher picks up during the cycle is held in that same cycle',async()=>{
  const state=base({a:prospect('a',S1,'blog-one.example','editor@blog-one.example'),a2:prospect('a2',S2,'blog-one.example','info@blog-one.example'),
    b:prospect('b',S2,'blog-two.example',JANE,{score:1})});
  skip(state,'a'); // cycle start
  // Screening (free) moves the held a2 to its better published address: the same person as b.
  await screenQueue({state,mailer:{screenRecipient:async p=>({ok:true,email:p.id==='a2'?JANE:p.email,evidence:{source:p.page_url,rank:95}})}});
  assert.equal(state.prospects.a2.email,JANE);
  assert.deepEqual(await pitch(state),[],'b is not pitched this cycle');
  assert.equal(ownerHold(state,state.prospects.b),'owner_skipped');
});

test('R6E-2: a full cycle holds the address screening gave a held prospect before any later stage runs',async()=>{
  const KEY='review6-engine-test-key-'.repeat(2);
  const web=async url=>{const u=new URL(url);return new Response(/\.(xml|txt)$/.test(u.pathname)?'':'<html><body><main><h1>x</h1></main></body></html>',{status:/\.(xml|txt)$/.test(u.pathname)?404:200,headers:{'content-type':'text/html; charset=utf-8'}})};
  const dir=await mkdtemp(join(tmpdir(),'r6e2-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const p=(id,site,domain,email,extra={})=>({...prospect(id,site,domain,email),qv:QUALIFY_VERSION,found_at:ago(3),...extra});
  const state0={v:2,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{},domains:{},sent_rebuilt_at:ago(30),
    prospects:{a:p('a',S1,'blog-one.example','editor@blog-one.example'),a2:p('a2',S2,'blog-one.example','info@blog-one.example'),b:p('b',S2,'blog-two.example',JANE)}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  const seen=[];
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('no sends')},draft:async()=>{},
    screenRecipient:async q=>{seen.push(q.id);return {ok:true,email:q.id==='a2'?JANE:q.email,evidence:{source:q.page_url,rank:95}}},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  try{
    await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off',OWNER_ACTIONS:JSON.stringify([{t:_oat(KEY,'a'),a:'skip',at:iso()}])},
      argv:[],fetchImpl:web,mailer,useCache:false,paths});
    assert.ok(seen.includes('a2'),'the held prospect was screened this cycle');
    const s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    assert.equal(s.prospects.a2.email,JANE);
    assert.ok(Object.hasOwn(s.owner_skipped_emails||{},JANE),'held in the same cycle, before the sending stages');
  }finally{await rm(dir,{recursive:true,force:true})}
});

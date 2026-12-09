// One publisher, one contact per 90 days: a domain, its parent and its subdomains are one publisher (blog.pubz.co.uk and
// pubz.co.uk got two cold pitches seconds apart before). Sibling subdomains stay separate (jane.substack.com and
// bob.substack.com are different people). A publisher the owner skipped is held by its address too, on any domain.
import test from 'node:test';
import assert from 'node:assert/strict';
import {contactedFamily,wasContacted,contactedWithin} from '../../scripts/autopilot/util.mjs';
import {runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {applyOwnerActions,ownerHold,syncOwnerSkippedEmails} from '../../scripts/autopilot/owner-actions.mjs';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};


const iso=(ms=Date.now())=>new Date(ms).toISOString();
const DAYS=n=>n*864e5;

test('contactedFamily: the domain, its parents and its subdomains; never siblings',()=>{
  const state={contacted:{'pubz.co.uk':iso(Date.now()-DAYS(10)),'jane.substack.com':iso(Date.now()-DAYS(5)),'news.site.example':'not a date'}};
  assert.equal(wasContacted(state,'pubz.co.uk'),true);
  assert.equal(wasContacted(state,'blog.pubz.co.uk'),true,'a subdomain of a contacted publisher');
  assert.equal(wasContacted(state,'www.blog.pubz.co.uk'),true);
  assert.equal(wasContacted(state,'site.example'),true,'the parent of a contacted subdomain');
  assert.equal(wasContacted(state,'bob.substack.com'),false,'a sibling on a hosting platform is another person');
  assert.equal(wasContacted(state,'other.co.uk'),false);
  assert.equal(contactedWithin(state,'blog.pubz.co.uk',90),true);
  assert.equal(contactedWithin(state,'blog.pubz.co.uk',7),false);
  // An unreadable time still counts as contacted (as the exact-key test did), but never as "within" a window.
  assert.deepEqual(contactedFamily(state,'site.example').any,true);
  assert.ok(Number.isNaN(contactedFamily(state,'site.example').last));
  assert.equal(wasContacted({},'pubz.co.uk'),false);
  assert.equal(wasContacted({contacted:{['__proto__']:iso()}},'x.example'),false);
});

const mk=(id,site,domain,email,asset)=>({id,site,domain,page_url:`https://${domain}/p-${id}/`,email,status:'ready',qv:99,score:5,asset_url:asset,asset_title:'Guide',history:[]});
const sites=[{domain:'plantastichaven.com',topic:'houseplants'},{domain:'micegoneguide.com',topic:'mice'}];
const assets=[{url:'https://plantastichaven.com/a/',title:'G'},{url:'https://micegoneguide.com/a/',title:'G'}];
const config={mode:'send',dailyLimit:10,followupDays:6,fromAddress:'me@x.example',senderName:'A',gapMs:()=>0,sendWindow:false};
const outreach=async state=>{const sent=[];await runOutreach({state,assets,sites,writer:{write:async()=>({subject:'s',body:'b'})},mailer:{send:async m=>sent.push(m.to),draft:async()=>{}},config});return sent};
const base=()=>({contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),ramp_started_at:iso(Date.now()-DAYS(30))});

test('a parent domain and its subdomain never both get a cold pitch in one cycle',async()=>{
  const state={...base(),prospects:{
    a:mk('a','plantastichaven.com','pubz.co.uk','editor@pubz.co.uk',assets[0].url),
    b:mk('b','micegoneguide.com','blog.pubz.co.uk','editor@blog.pubz.co.uk',assets[1].url)}};
  const sent=await outreach(state);
  assert.equal(sent.length,1,`sent ${sent.length}`);
  assert.deepEqual(Object.values(state.prospects).map(p=>p.status).sort(),['sent','skipped_duplicate']);
});

test('a subdomain is not pitched within 90 days of a pitch to its parent; a sibling on a platform still is',async()=>{
  const state={...base(),contacted:{'pubz.co.uk':iso(Date.now()-DAYS(20)),'jane.substack.com':iso(Date.now()-DAYS(20))},prospects:{
    b:mk('b','micegoneguide.com','blog.pubz.co.uk','editor@blog.pubz.co.uk',assets[1].url),
    c:mk('c','plantastichaven.com','bob.substack.com','bob@bob.substack.com',assets[0].url)}};
  const sent=await outreach(state);
  assert.deepEqual(sent,['bob@bob.substack.com']);
  assert.equal(state.prospects.b.status,'skipped_duplicate');
});

test('"Never contact" holds the publisher address on any domain (one person, two blogs, one Gmail)',()=>{
  const state={prospects:{
    a:{id:'a',site:'plantastichaven.com',domain:'blog-one.example',email:'Person.One@gmail.com',status:'ready'},
    b:{id:'b',site:'micegoneguide.com',domain:'blog-two.example',email:'person.one@gmail.com',status:'ready'},
    c:{id:'c',site:'micegoneguide.com',domain:'blog-three.example',email:'someone.else@gmail.com',status:'ready'}}};
  applyOwnerActions(state,keyed([{id:'a',a:'skip'}]),{key:TKEY,sites:['plantastichaven.com','micegoneguide.com']});
  assert.equal(ownerHold(state,state.prospects.a),'owner_skipped');
  assert.equal(syncOwnerSkippedEmails(state),1);
  assert.equal(ownerHold(state,state.prospects.b),'owner_skipped','the same address on another domain');
  assert.equal(ownerHold(state,state.prospects.c),'','another address');
  assert.equal(syncOwnerSkippedEmails(state),0,'idempotent');
});

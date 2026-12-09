// Review 4, engine: no 3-way exchange is offered for a prospect the owner holds (its site paused, its publisher skipped), and an
// earlier answer draft's offer is not reused once its partner site is paused (E2E4-1, S9). No network: mail is injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {answerReplies} from '../../scripts/autopilot/replies.mjs';
import {exchangeTally,publisherFootprint} from '../../scripts/autopilot/exchange.mjs';
import {applyOwnerActions,ownerHold} from '../../scripts/autopilot/owner-actions.mjs';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),iso=(ms=Date.now())=>new Date(ms).toISOString();
const SITES=[{domain:'gearuptogrow.com',topic:'study skills'},{domain:'efficientgptprompts.com',topic:'prompts'},{domain:'plantastichaven.com',topic:'houseplants'}];
const ASSET={url:'https://gearuptogrow.com/learning/spaced-repetition/',title:'Spaced repetition guide',description:'How spaced repetition works.'};
const C_PAGE='https://efficientgptprompts.com/flashcards-with-chatgpt';
const body=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8')};
/** A publisher who asked for a link back, on a pitch for `site` that offered no exchange. */
const asker=(id,{site='gearuptogrow.com',domain=id+'.example',draft=null,status='replied'}={})=>({id,site,domain,page_url:`https://${domain}/a/`,email:`ed@${domain}`,status,awaiting_us:true,asset_url:ASSET.url,asset_title:ASSET.title,
  history:[{type:'initial',at:ago(20),to:`ed@${domain}`,message_id:`<lf-${id}@x>`,sender_name:'Alex',subject:'S'},{type:'reply',at:iso(),from:`ed@${domain}`,sentiment:'neutral',message_id:`<r-${id}@${domain}>`,excerpt:'We could add your page if you link back to our article.',condition:'reciprocal'}],
  ...(draft?{exchange_draft:draft}:{})});
const offer=(p,at=ago(5))=>({partner_site:'efficientgptprompts.com',partner_page:C_PAGE,partner_title:'Flashcards with ChatGPT',their_url:p.page_url,their_title:'Their article',score:9,message_id:'<lf-d@x>',at});
const config={replyMode:'draft',mode:'send',fromAddress:'me@owned.example',senderName:'Alex',exchangeMode:'abc',exchange:{mode:'abc'}};
async function answer(state){
  const drafts=[],asked=[];
  const stats=await answerReplies({state,mailer:{draft:async r=>drafts.push(r)},assets:[ASSET],sites:SITES,config,
    exchangePartner:p=>{asked.push(p.id);return {partner_site:'efficientgptprompts.com',partner_page:C_PAGE,partner_title:'Flashcards with ChatGPT',their_url:p.page_url,their_title:'Their article',score:9}}});
  return {stats,drafts:drafts.map(body),asked};
}
const base=extra=>({suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),...extra});

test('E2E4-1: a paused site and a skipped publisher get the questions-only draft, never a 3-way offer',async()=>{
  // p1 is for plantastichaven.com, which the owner pauses; p2's publisher the owner skips; p3 is the control.
  const p1=asker('p1',{site:'plantastichaven.com'}),p2=asker('p2'),p3=asker('p3');
  const state=base({prospects:{p1,p2,p3}});
  applyOwnerActions(state,keyed([{site:'plantastichaven.com',a:'pause_site'},{id:'p2',a:'skip'}]),{key:TKEY,sites:SITES});
  assert.equal(ownerHold(state,p1),'site_paused');assert.equal(ownerHold(state,p2),'owner_skipped');assert.equal(ownerHold(state,p3),'');
  const r=await answer(state);
  assert.deepEqual(r.asked,['p3'],'no partner is picked for a held prospect');
  assert.equal(r.stats.exchange_offers_drafted,1);
  assert.ok(!p1.exchange_draft&&!p2.exchange_draft,'nothing recorded for the held ones');assert.ok(p3.exchange_draft);
  assert.equal(r.drafts.length,3,'each one still gets a draft for the owner');
  assert.deepEqual(r.drafts.map(b=>/separate site I run/.test(b)),[false,false,true],'one offer only: the control prospect');
});

// Review 5 (R5E-4) reversed the second half of E2E4-1: a draft already in the owner's Gmail can still be sent, and is reused after
// a resume, so it keeps its page and its publisher reserved while its prospect is held (no new offer is made for it either way).
test('E2E4-1 / R5E-4: a held prospect\'s old draft still holds the partner page and the publisher (it can still be sent)',()=>{
  const p=asker('h',{site:'plantastichaven.com'});p.exchange_draft=offer(p,ago(1));
  const state=base({prospects:{h:p}});
  assert.equal(exchangeTally(state).page.size,1,'while not held, the draft holds its page');
  assert.equal(publisherFootprint(state,'h.example').running,true);
  state.paused_sites={'plantastichaven.com':iso()};
  assert.equal(exchangeTally(state).page.size,1);assert.equal(exchangeTally(state).site.size,1);
  assert.equal(publisherFootprint(state,'h.example').running,true);
});

test('S9: an earlier answer draft\'s offer is not reused once its partner site is paused; a partner is picked afresh',async()=>{
  const p=asker('o',{domain:'old.example'});p.exchange_draft=offer(p);
  const state=base({prospects:{o:p},paused_sites:{'efficientgptprompts.com':ago(1)}});
  const asked=[];
  const drafts=[];
  await answerReplies({state,mailer:{draft:async r=>drafts.push(r)},assets:[ASSET],sites:SITES,config,exchangePartner:x=>{asked.push(x.id);return null}});
  assert.deepEqual(asked,['o'],'pickPartner decides (it never offers a paused site)');
  assert.ok(!/efficientgptprompts/.test(body(drafts[0])),'the paused partner is not offered');
  // Not paused: the draft's offer is reused as before, without asking again.
  const q=asker('q',{domain:'new.example'});q.exchange_draft=offer(q);
  const s2=base({prospects:{q}}),asked2=[],drafts2=[];
  await answerReplies({state:s2,mailer:{draft:async r=>drafts2.push(r)},assets:[ASSET],sites:SITES,config,exchangePartner:x=>{asked2.push(x.id);return null}});
  assert.deepEqual(asked2,[]);assert.match(body(drafts2[0]),/efficientgptprompts\.com/);
});

// ---- E2E4-2: one email to an address two of our sites found is counted once ----
import {runOutreach,reconcileSent,sentToday,outreachStatus} from '../../scripts/autopilot/outreach.mjs';
test('E2E4-2: the Sent-folder check never restores, on a sibling prospect, an email already on record; mail on record nowhere still is',async()=>{
  const mk=(id,site,domain,email,extra={})=>({id,site,domain,page_url:`https://${domain}/p-${id}/`,email,status:'ready',qv:99,score:5,asset_url:`https://${site}/a/`,asset_title:'Guide',history:[],...extra});
  const sites=[{domain:'plantastichaven.com',topic:'houseplants'},{domain:'micegoneguide.com',topic:'mice'}];
  const state={prospects:{a:mk('a','plantastichaven.com','pub.example','editor@pub.example'),b:mk('b','micegoneguide.com','pub.example','editor@pub.example'),c:mk('c','plantastichaven.com','other.example','ed@other.example')},
    contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),ramp_started_at:iso(Date.now()-30*DAY)};
  const sentMail=[],mailer={send:async m=>{sentMail.push({to:m.to,at:iso(),message_id:m.messageId})},draft:async()=>{}};
  const writer={write:async()=>({subject:'Resource',body:'Hello there, a resource for your page.'})};
  const config={mode:'send',dailyLimit:4,followupDays:6,fromAddress:'me@x.example',senderName:'Alex',gapMs:()=>0,sendWindow:false};
  const assets=[{url:'https://plantastichaven.com/a/',title:'Guide'},{url:'https://micegoneguide.com/a/',title:'Guide'}];
  await runOutreach({state,assets,sites,writer,mailer,config});
  assert.equal(sentMail.length,2);assert.equal(sentToday(state),2);
  const imap={sentRecipients:async()=>Object.assign(sentMail.map(m=>({...m})),{complete:true})};
  const rs=await reconcileSent({state,imap});
  assert.equal(rs.restored,0,'nothing was missing from the records');
  assert.equal(state.prospects.b.history.length,0);assert.equal(sentToday(state),2,'2 real emails, counted 2');
  assert.equal(outreachStatus(state,{limit:4,mode:'send'}).sent_today,2);
  // A ready sibling of an address emailed for another site is skipped, never pitched or counted.
  const s2={prospects:{a:{...state.prospects.a,history:state.prospects.a.history.map(h=>({...h}))},d:mk('d','micegoneguide.com','pub.example','editor@pub.example')},contacted:{},suppression:{}};
  const r2=await reconcileSent({state:s2,imap});
  assert.equal(r2.restored,0);assert.equal(s2.prospects.d.status,'skipped_duplicate');assert.equal(s2.prospects.d.history.length,0);assert.ok(s2.contacted['pub.example']);
  // Mail on record nowhere (a lost state) is restored as before, once.
  const s3={prospects:{e:mk('e','plantastichaven.com','pub.example','editor@pub.example')},contacted:{},suppression:{}};
  const r3=await reconcileSent({state:s3,imap});
  assert.equal(r3.restored,1);assert.equal(s3.prospects.e.status,'sent');assert.equal(s3.prospects.e.history.filter(h=>h.reconciled).length,1);
});

// ---- S5: a "Mark handled" never settles a reply Autopilot read after the tap ----
import {processReplies} from '../../scripts/autopilot/outreach.mjs';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};

test('R4-S5: a fee reply written before the tap but read after it is not settled by that tap; one read before still is',async()=>{
  const H=36e5,T=Date.now()-60*60e3; // the tap, one hour ago
  const mkp=()=>({id:'fee',site:'gearuptofit.com',domain:'feepub.example',email:'ed@feepub.example',status:'positive',page_url:'https://feepub.example/r/',
    history:[{type:'initial',at:iso(T-48*H),to:'ed@feepub.example',message_id:'<lf-abc123@gearuptofit.com>',subject:'Running shoe finder for your list'},
      {type:'reply',at:iso(T-2*H),from:'ed@feepub.example',sentiment:'positive',excerpt:'Sounds good, let me look at it.'}],
    awaiting_us:true,last_reply_at:iso(T-2*H),replied_at:iso(T-2*H)});
  const p=mkp(),state={prospects:{fee:p},suppression:{},contacted:{'feepub.example':iso(T-48*H)}};
  // The cycle running when the owner tapped reads a second reply, written 30 minutes before the tap.
  const imap={recentHeaders:async()=>Object.assign([{from:'ed@feepub.example',subject:'Re: Running shoe finder for your list',date:new Date(T-30*60e3).toUTCString(),
    messageId:'<r2@feepub.example>',inReplyTo:'<lf-abc123@gearuptofit.com>',references:'<lf-abc123@gearuptofit.com>',
    body:'Happy to add it. We charge a $150 fee for each link we add to the resources page; let me know.'}],{complete:true})};
  await processReplies({state,imap});
  assert.equal(p.needs_owner,true);assert.ok(Date.parse(p.last_reply_at)<T,'written before the tap');assert.ok(Date.parse(p.history.at(-1).at)>T,'read after it');
  const r=applyOwnerActions(state,keyed([{id:'fee',a:'decided',at:iso(T)}]),{key:TKEY,sites:[{domain:'gearuptofit.com'}]});
  assert.deepEqual([r.applied,r.rejected,r.rejected_by],[0,1,{superseded:1}]);assert.equal(p.awaiting_us,true);assert.equal(p.owner_decided_at,undefined);
  // The reply the owner saw (read before the tap) is settled as before.
  const q=mkp(),s2={prospects:{fee:q},suppression:{}};
  assert.equal(applyOwnerActions(s2,keyed([{id:'fee',a:'decided',at:iso(T)}]),{key:TKEY,sites:[{domain:'gearuptofit.com'}]}).applied,1);assert.equal(q.awaiting_us,false);
});

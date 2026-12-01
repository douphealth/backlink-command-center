// Owner actions on the engine side: the public input names nobody (keyed tokens instead of recomputable prospect ids), an
// action replayed from an offline device never undoes a newer decision, "Never contact" covers the publisher's subdomains
// and parent and empties its contact-form messages, a paused site is never promised as a 3-way partner nor spends paid
// searches, owner-held inboxes never count as sendable, "I placed it" leaves a record of the check, and drafts mode reports
// what it drafted. No network: fetch, the mailer and the clock are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyOwnerActions,ownerHold,ownerSkippedDomain,ownerActionToken,ownerInputDigest} from '../../scripts/autopilot/owner-actions.mjs';
import {knownDomain} from '../../scripts/autopilot/prospect.mjs';
import {deepdiveCandidates} from '../../scripts/autopilot/deepdive.mjs';
import {buildPartnerIndex,pickPartner,trackExchanges} from '../../scripts/autopilot/exchange.mjs';
import {inSendWindow,diagnose} from '../../scripts/autopilot/health.mjs';
import {outreachStatus,setSendPolicy} from '../../scripts/autopilot/outreach.mjs';
import {planWake} from '../../scripts/autopilot/waker.mjs';
import {hashId,normUrl,topTerms} from '../../scripts/autopilot/util.mjs';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};


const DAY=864e5,iso=t=>new Date(t).toISOString(),NOW=Date.parse('2026-11-30T15:00:00Z');
const OURS=[{domain:'gearuptofit.com'},{domain:'gearuptogrow.com'}],KEY='vault-key-for-tests-0123456789';
const at=t=>({now:()=>new Date(t)});

test('prospect actions travel as keyed tokens: the public input cannot be matched to a page, the vault key maps it back',()=>{
  const page='https://runnersblog.example/best-shoe-tools/',id=hashId(`gearuptofit.com|${normUrl(page)}`);
  const state={prospects:{[id]:{id,site:'gearuptofit.com',domain:'runnersblog.example',page_url:page,status:'won',exchange:{status:'their_link_live',owed_by:iso(NOW)}}}};
  const t=ownerActionToken(KEY,id);
  assert.match(t,/^[0-9a-f]{16}$/);assert.notEqual(t,id);assert.notEqual(t,ownerActionToken('another-key-0123456789',id),'keyed');
  // An observer who hashes every backlink of ours finds the id, never the token.
  assert.notEqual(hashId(`gearuptofit.com|${normUrl(page)}`),t);
  const input=JSON.stringify([{t,a:'link_placed'}]);
  assert.deepEqual(applyOwnerActions(state,keyed(input),{sites:OURS,...at(NOW),key:KEY}),{applied:1,rejected:0,actions:{link_placed:1}});
  assert.equal(state.prospects[id].exchange.verify_now,true);
  assert.equal(applyOwnerActions(structuredClone(state),keyed(input),{sites:OURS,...at(NOW),key:'wrong-key-0123456789'}).rejected_by.unknown_id,1,'the wrong key maps to nobody');
  assert.equal(applyOwnerActions(structuredClone(state),keyed(JSON.stringify([{t:'zz',a:'skip'}])),{sites:OURS,key:KEY}).rejected_by.unknown_id,1);
  assert.equal(ownerInputDigest(input),ownerInputDigest(` ${input}\n`));assert.match(ownerInputDigest(input),/^[0-9a-f]{16}$/);
});

test('a pause or resume replayed from an offline device never undoes a newer one; an old "decided" never settles a newer reply',()=>{
  const state={prospects:{w:{id:'w',site:'gearuptofit.com',domain:'w.example',status:'positive',needs_owner:true,condition:'paid',awaiting_us:true,last_reply_at:iso(NOW-1*36e5)}}};
  // 08:00 phone: resume (never delivered). 10:00 desktop: pause (applied). 13:00 the phone sends its old resume again.
  applyOwnerActions(state,keyed([{site:'gearuptofit.com',a:'pause_site',at:iso(NOW-5*36e5)}]),{key:TKEY,sites:OURS,...at(NOW-5*36e5+60e3)});
  const r=applyOwnerActions(state,keyed([{site:'gearuptofit.com',a:'resume_site',at:iso(NOW-7*36e5)}]),{key:TKEY,sites:OURS,...at(NOW)});
  assert.deepEqual(r.rejected_by,{superseded:1});assert.ok(state.paused_sites['gearuptofit.com'],'still paused');
  assert.ok(applyOwnerActions(state,keyed([{site:'gearuptofit.com',a:'resume_site',at:iso(NOW-60e3)}]),{key:TKEY,sites:OURS,...at(NOW)}).applied===1&&!state.paused_sites['gearuptofit.com'],'a newer resume applies');
  // A device clock hours ahead cannot outrank later actions: its tap counts as "now".
  applyOwnerActions(state,keyed([{site:'gearuptofit.com',a:'pause_site',at:iso(NOW+5*36e5)}]),{key:TKEY,sites:OURS,...at(NOW)});
  assert.equal(state.site_actions['gearuptofit.com'].at,iso(NOW));
  // The fee request arrived 1 h ago; the dashboard's "decided" was tapped 3 h ago, for an earlier reply.
  assert.deepEqual(applyOwnerActions(state,keyed([{id:'w',a:'decided',at:iso(NOW-3*36e5)}]),{key:TKEY,sites:OURS,...at(NOW)}).rejected_by,{superseded:1});
  assert.equal(state.prospects.w.owner_decided_at,undefined);assert.equal(state.prospects.w.awaiting_us,true,'the new fee request stays on the to-do');
  assert.equal(applyOwnerActions(state,keyed([{id:'w',a:'decided',at:iso(NOW-60e3)}]),{key:TKEY,sites:OURS,...at(NOW)}).applied,1);assert.equal(state.prospects.w.awaiting_us,false);
});

test('"Never contact" covers the publisher\'s subdomains and its parent, like an opt-out, on every path',()=>{
  const state={prospects:{s:{id:'s',site:'gearuptofit.com',domain:'example.com',status:'ready'},
    f:{id:'f',site:'gearuptogrow.com',domain:'blog.example.com',status:'form_ready',form_message:{body:'hi'}},
    r:{id:'r',site:'gearuptogrow.com',domain:'blog.example.com',status:'ready'},o:{id:'o',site:'gearuptofit.com',domain:'notexample.com',status:'form_ready'}},
    suppression:{},contacted:{},domains:{}};
  applyOwnerActions(state,keyed([{id:'s',a:'skip'}]),{key:TKEY,sites:OURS,...at(NOW)});
  for(const d of ['example.com','blog.example.com','www.example.com','a.b.example.com'])assert.equal(ownerSkippedDomain(state,d),true,d);
  for(const d of ['notexample.com','example.org',''])assert.equal(ownerSkippedDomain(state,d),false,d);
  assert.equal(ownerHold(state,{site:'gearuptogrow.com',domain:'blog.example.com'}),'owner_skipped');
  assert.equal(knownDomain(state,'gearuptogrow.com','blog.example.com'),true,'discovery never brings a subdomain back');
  assert.equal(state.prospects.f.status,'owner_skipped','its prepared contact-form message for another site leaves the paste queue');
  assert.equal(state.prospects.r.status,'ready','other prospects stay as they are, held by ownerHold');assert.equal(state.prospects.o.status,'form_ready');
  // Skipping a subdomain holds the parent too (the same publisher).
  const st2={prospects:{b:{id:'b',site:'gearuptofit.com',domain:'blog.pub.example',status:'ready'}}};
  applyOwnerActions(st2,keyed([{id:'b',a:'skip'}]),{key:TKEY,sites:OURS,...at(NOW)});
  assert.equal(ownerSkippedDomain(st2,'pub.example'),true);assert.equal(ownerSkippedDomain(st2,'shop.pub.example'),false,'a sibling is another site');
  // The deep-dive never picks it either.
  const dd={owner_skipped:{'example.com':iso(NOW)},domains:{'gearuptofit.com|blog.example.com':'x'},prospects:{},
    domain_rejections:{'gearuptofit.com|blog.example.com':{at:iso(NOW-3*DAY),kind:'page',code:'weak_match'}}};
  assert.equal(deepdiveCandidates(dd,[{domain:'gearuptofit.com'}],{now:NOW}).length,0);
});

test('a paused site is never promised as the 3-way partner, in a pitch, a form or a reply answer',()=>{
  const rec=(site,path,{title,text})=>({site,url:`https://${site}${path}`,final_url:`https://${site}${path}`,status:200,technical_status:'technically_eligible',canonical:`https://${site}${path}`,
    noindex:false,title,h1:title,words:900,h2:[],terms:topTerms(`${title} ${title} ${text}`,60),external_links:[]});
  const crawl=[{site:'study.example',pages:[rec('study.example','/spaced-repetition/',{title:'Spaced repetition: how to remember what you study',text:'spaced repetition review flashcards memory vocabulary apps anki'})]},
    {site:'lang.example',pages:[rec('lang.example','/flashcards-for-vocabulary/',{title:'How to make flashcards for vocabulary',text:'flashcards vocabulary language learners spaced repetition review apps anki memory words'})]}];
  const SITES=[{domain:'study.example'},{domain:'lang.example'}],CFG={mode:'abc',perPartnerSiteMonth:6,perPartnerPage:2,fulfilDays:7};
  const B={id:'b1',site:'study.example',domain:'langblog.example',page_url:'https://langblog.example/spaced-repetition-apps/',title:'The best spaced repetition apps for language learners',
    fit_section:'Flashcard apps compared',fit_excerpt:'Anki and other flashcard apps schedule reviews with spaced repetition so vocabulary sticks.',excerpt:'Spaced repetition apps like Anki show each flashcard just before you forget it.'};
  const state={prospects:{b1:{...B}}},index=buildPartnerIndex(crawl,SITES);
  assert.equal(pickPartner(B,{domain:'study.example'},{index,state,cfg:CFG,now:NOW})?.partner_site,'lang.example');
  applyOwnerActions(state,keyed([{site:'lang.example',a:'pause_site'}]),{key:TKEY,sites:SITES,...at(NOW)});
  assert.equal(pickPartner(B,{domain:'study.example'},{index,state,cfg:CFG,now:NOW}),null);
  // A deal already made stands (the obligation exists); only new offers avoid the paused site.
  const made={...B,exchange:{partner_site:'lang.example',partner_page:'https://lang.example/flashcards-for-vocabulary/',status:'accepted'}};
  assert.equal(pickPartner(made,{domain:'study.example'},{index,state,cfg:CFG,now:NOW})?.partner_site,'lang.example');
});

test('"I placed it": the run records that it checked; a failed fetch keeps the check the owner asked for',async()=>{
  const x=()=>({partner_site:'lang.example',partner_page:'https://lang.example/flashcards/',their_url:'https://pub.example/a',status:'their_link_live',owed_by:iso(NOW-DAY)});
  const state={prospects:{p:{id:'p',site:'study.example',domain:'pub.example',status:'won',exchange:x()}}};
  applyOwnerActions(state,keyed([{id:'p',a:'link_placed',at:iso(NOW-60e3)}]),{key:TKEY,sites:[{domain:'study.example'}],...at(NOW)});
  assert.equal(state.prospects.p.exchange.owner_placed_at,iso(NOW-60e3));
  await trackExchanges({state,cfg:{fulfilDays:7},now:new Date(NOW),fetchImpl:async()=>new Response('',{status:503})});
  assert.equal(state.prospects.p.exchange.verify_now,true,'not read: asked again next cycle');assert.equal(state.prospects.p.exchange.verify_checked_at,undefined);
  await trackExchanges({state,cfg:{fulfilDays:7},now:new Date(NOW+36e5),fetchImpl:async()=>new Response('<html><body><main><p>No link here.</p></main></body></html>',{headers:{'content-type':'text/html'}})});
  const e=state.prospects.p.exchange;
  assert.equal(e.status,'their_link_live');assert.equal(e.verify_now,undefined);assert.equal(e.verify_checked_at,iso(NOW+36e5),'checked after the owner said so, and not found');
});

test('inboxes the owner holds never count as sendable: send windows, next send time, stall watchdog and waker',()=>{
  setSendPolicy({saturday:true});
  const tue=new Date('2026-12-01T15:00:00Z');
  const ready=(id,o={})=>({id,site:'gearuptofit.com',domain:`${id}.com`,email:`ed@${id}.com`,status:'ready',qv:9,history:[],...o});
  const state={prospects:{a:ready('a'),b:ready('b')},paused_sites:{'gearuptofit.com':iso(NOW)}};
  assert.equal(inSendWindow(state,tue),false,'only a paused site\'s inboxes are in window: not a cycle that could have sent');
  const o=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:1,now:tue});
  assert.equal(o.held_owner,2);assert.equal(o.next_send_at,null);assert.equal(o.sending_now,false);
  delete state.paused_sites;assert.equal(inSendWindow(state,tue),true);assert.ok(outreachStatus(state,{limit:12,mode:'send',qualifyVersion:1,now:tue}).next_send_at);
  // Two weekdays with windows and nothing sent, but every ready inbox belongs to a paused site: no stall alert.
  const history=[{date:'2026-11-26',contacted:10,in_window_cycles:1,sent:0,cap:12},{date:'2026-11-27',contacted:10,in_window_cycles:1,sent:0,cap:12},{date:'2026-11-30',contacted:10,in_window_cycles:1,sent:0,cap:12}];
  const args=held=>({stages:{},capabilities:{verifier:{ready:true,daily_limit:25}},outreach:{mode:'send',held_owner:held,verified_ready:0},funnel:{ready:2,contacted:10},spend:{},history,sender:{sender_name:true,postal_address:true},
    signals:{now:tue.toISOString(),mode:'send',vault:{open:true}}});
  assert.ok(!diagnose(args(2)).some(a=>a.code==='sending_stalled'));assert.ok(diagnose(args(0)).some(a=>a.code==='sending_stalled'),'the rule itself still fires');
  // The waker plans no send-window cycle for held inboxes.
  const sum={generated_at:iso(NOW),capabilities:{outreach_mode:'send'},outreach:{ready:2,held_owner:2,next_send_at:iso(NOW+3*36e5),reply_health:'ok'}};
  assert.doesNotMatch(planWake(sum,NOW).reason||'',/pitches queued/);
  assert.match(planWake({...sum,outreach:{...sum.outreach,held_owner:0}},NOW).reason,/2 pitches queued/);
});

test('every site paused: no "inflow low" warning (the free sources stop by design)',()=>{
  const args=paused=>({stages:{},capabilities:{verifier:{ready:true,daily_limit:25}},outreach:{mode:'send'},funnel:{ready:0},spend:{},history:[],sender:{sender_name:true,postal_address:true},
    signals:{now:'2026-12-01T15:00:00Z',mode:'send',hold:paused,paused_all:paused,vault:{open:true},discovery:[{with_email:0},{with_email:0},{with_email:0}]}});
  assert.ok(!diagnose(args(true)).some(a=>a.code==='prospect_inflow_low'));assert.ok(diagnose(args(false)).some(a=>a.code==='prospect_inflow_low'));
});

test('drafts mode publishes how many pitches were drafted today',()=>{
  const today=new Date().toISOString();
  const state={prospects:{a:{id:'a',status:'drafted',history:[{type:'initial',mode:'draft',at:today}]},b:{id:'b',status:'drafted',history:[{type:'initial',mode:'draft',at:today}]}}};
  const o=outreachStatus(state,{limit:12,mode:'draft',qualifyVersion:1});
  assert.equal(o.drafted_today,2);assert.equal(o.sent_today,0);
});

// Paused sites and publishers the owner skipped (owner-actions.mjs) are honoured by every sending path: pitches, follow-ups,
// pre-verification credits, the contact-form queue and automatic answers. Replies are still read; link_placed reorders checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach,preverify,processReplies,outreachStatus} from '../../scripts/autopilot/outreach.mjs';
import {prepareForms} from '../../scripts/autopilot/forms.mjs';
import {answerReplies} from '../../scripts/autopilot/replies.mjs';
import {buildPartnerIndex,trackExchanges} from '../../scripts/autopilot/exchange.mjs';
import {templatePitch} from '../../scripts/autopilot/pitch.mjs';
import {hunterVerdict,verifaliaVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {applyOwnerActions} from '../../scripts/autopilot/owner-actions.mjs';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};


const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),older=(d=8)=>iso(Date.now()-d*DAY);
const SITE={domain:'gearuptofit.com',topic:'running shoes'},OTHER={domain:'gearuptogrow.com',topic:'study skills'},OURS=[SITE,OTHER];
const FINDER={site:'gearuptofit.com',url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder',type:'interactive_tool',interactive:true,
  description:'Answer six questions and get matched to running shoes by gait and terrain.',reasons:[]};
const GROW={site:'gearuptogrow.com',url:'https://gearuptogrow.com/planner/',title:'Study Planner',type:'interactive_tool',interactive:true,description:'Plan spaced repetition sessions week by week for any exam.',reasons:[]};
const mk=(id,o={})=>({id,domain:id+'.example',site:'gearuptofit.com',page_url:`https://${id}.example/resources/`,title:'Resources for New Runners',asset_url:FINDER.url,
  email:`editor@${id}.example`,email_source:`https://www.${id}.example/contact/`,qv:QUALIFY_VERSION,status:'ready',history:[],...o});
const hunterProof=p=>{const t=Date.now();return {ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:iso(t)},
  verification:hunterVerdict({data:{email:p.email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},p.email,t)}};
const act=(state,list)=>applyOwnerActions(state,keyed(list),{key:TKEY,sites:OURS,now:()=>new Date()});

function outreachFixture(prospects){
  const sent=[],checked=[],state={prospects,reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{},first_send_at:older(30)};
  const writer={write:async(p,a,s,o={})=>o.situation==='followup'?{subject:'x',body:'Hi, just checking. '+a.url,writer:'template',variant:'template:followup_nudge',facts_used:[]}:templatePitch(p,a,{senderName:o.senderName,site:s})};
  return {sent,checked,state,args:{state,assets:[FINDER,GROW],sites:OURS,writer,
    mailer:{authorizeRecipient:async p=>{checked.push(p.id);return hunterProof(p)},send:async m=>sent.push(m.to),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Owner Name',gapMs:()=>0,sendWindow:false}}};
}
const sentPitch=(id,o={})=>mk(id,{status:'sent',history:[{type:'initial',mode:'send',at:older(),to:`editor@${id}.example`,message_id:`<lf-${id}@gmail.com>`,subject:'Pitch',sender_name:'Owner Name'}],...o});

test('outreach: a paused site sends no pitch and no follow-up, spends no verification credit, and sends again once resumed',async()=>{
  const f=outreachFixture({a:mk('a'),g:mk('g',{site:'gearuptogrow.com',asset_url:GROW.url}),fu:sentPitch('fu')});
  act(f.state,[{site:'gearuptofit.com',a:'pause_site'}]);
  const r=await runOutreach(f.args);
  assert.deepEqual(f.sent,['editor@g.example'],'only the site that is not paused sends');assert.deepEqual(f.checked,['g'],'no credit for the paused site');
  assert.equal(r.owner_held,2);assert.equal(r.followups,0);
  assert.equal(f.state.prospects.a.status,'ready','held, not retired');assert.equal(f.state.prospects.fu.status,'sent');assert.equal(f.state.contacted['a.example'],undefined);
  act(f.state,[{site:'gearuptofit.com',a:'resume_site'}]);
  const again=await runOutreach(f.args);
  assert.equal(again.sent,1);assert.equal(again.followups,1);assert.ok(f.sent.includes('editor@a.example'));assert.ok(f.sent.includes('editor@fu.example'));
});

test('outreach: a publisher the owner skipped is never pitched or followed up, whichever of our sites found it',async()=>{
  const f=outreachFixture({s:mk('s'),twin:mk('twin',{domain:'s.example',site:'gearuptogrow.com',asset_url:GROW.url,email:'other@s.example'}),
    fu:sentPitch('fu'),fu2:sentPitch('fu2',{domain:'fu.example',site:'gearuptogrow.com',asset_url:GROW.url,email:'b@fu.example'})});
  act(f.state,[{id:'s',a:'skip'},{id:'fu',a:'skip'}]);
  assert.equal(f.state.prospects.s.status,'owner_skipped');assert.equal(f.state.prospects.fu.status,'owner_skipped');
  const r=await runOutreach(f.args);
  assert.deepEqual(f.sent,[]);assert.deepEqual(f.checked,[],'no credit either');assert.equal(r.owner_held,2,'the twin pitch and the other follow-up are held');
  assert.equal(f.state.prospects.twin.status,'ready');assert.deepEqual(f.state.suppression,{},'no address is suppressed');
});

test('outreach: the last gate before sending refuses a held prospect even if it slipped past the queue',async()=>{
  const f=outreachFixture({a:mk('a')});
  // The pause lands while the email is being written (as if another path set it): deliver() still refuses it.
  const write=f.args.writer.write;f.args.writer.write=async(...x)=>{act(f.state,[{site:'gearuptofit.com',a:'pause_site'}]);return write(...x)};
  const r=await runOutreach(f.args);
  assert.deepEqual(f.sent,[]);assert.equal(r.sent,0);assert.equal(f.state.prospects.a.status,'ready');
});

test('pre-verification spends no credit on a paused site or a skipped publisher, first emails and follow-ups alike',async()=>{
  const proofFor=p=>({ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:iso()},
    verification:verifaliaVerdict({inputData:p.email,emailAddress:p.email,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false},p.email,Date.now())});
  const mkq=(id,domain,o={})=>({id,status:'ready',email:`editor@${domain}`,domain,site:'gearuptofit.com',page_url:`https://${domain}/a`,qv:2,score:60,history:[],...o});
  const at='2026-11-25T12:00:00Z';
  const state={prospects:{uk:mkq('uk','uk-blog.co.uk',{score:90}),us:mkq('us','us-blog.com',{score:80,site:'gearuptogrow.com'}),sk:mkq('sk','skip-blog.co.uk',{score:95,site:'gearuptogrow.com'}),
    fu:mkq('fu','fu-blog.co.uk',{status:'sent',history:[{type:'initial',mode:'send',at:iso(Date.parse(at)-7*DAY),message_id:'<lf-fu@x>'}]})}};
  act(state,[{site:'gearuptofit.com',a:'pause_site'},{id:'sk',a:'skip'}]);
  const asked=[];const mailer={authorizeRecipient:async(p,o)=>{asked.push((o.followup?'fu:':'')+p.id);return proofFor(p)},verifierCredits:async()=>10};
  const r=await preverify({state,mailer,max:10,now:()=>new Date(at)});
  assert.deepEqual(asked,['us']);assert.equal(r.owner_held,1,'the paused site\'s due follow-up');
});

test('contact forms: no message is prepared for a paused site or a skipped publisher (counted, never named)',async()=>{
  const T0=Date.parse('2026-11-30T15:00:00Z');
  const form=(id,o={})=>({id,site:'gearuptofit.com',domain:`${id}.com`,page_url:`https://${id}.com/running-shoes/`,title:'Running shoes for beginners',status:'contact_form',
    contact_form:`https://${id}.com/contact/`,qv:QUALIFY_VERSION,score:60,asset_url:FINDER.url,asset_title:FINDER.title,found_at:iso(T0-5*DAY),history:[],...o});
  const state={prospects:{p:form('p'),k:form('k',{site:'gearuptogrow.com',asset_url:GROW.url,asset_title:GROW.title}),
    twin:form('twin',{domain:'k.com',site:'gearuptogrow.com',asset_url:GROW.url,asset_title:GROW.title,contact_form:'https://k.com/contact/'}),
    ok:form('ok',{site:'gearuptogrow.com',asset_url:GROW.url,asset_title:GROW.title})},contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso(T0)},sent_reconciled_at:iso(T0)};
  act(state,[{site:'gearuptofit.com',a:'pause_site'},{id:'k',a:'skip'}]);
  const page='<html><body><h1>Contact</h1><form action="/send" method="post"><input name="name"><input name="email"><textarea name="message"></textarea><button>Send</button></form></body></html>';
  const fetched=[],logs=[];
  const stats=await prepareForms({state,config:{daily:5,fromAddress:'owner@gmail.com',senderName:'Alex',senderNames:{},allowDach:false},sites:OURS,assets:[FINDER,GROW],
    fetchImpl:async u=>{fetched.push(new URL(u).hostname);return new Response(page,{status:200,headers:{'content-type':'text/html'}})},now:()=>new Date(T0),log:m=>logs.push(m)});
  assert.equal(stats.prepared,1);assert.equal(state.prospects.ok.status,'form_ready');assert.deepEqual(fetched,['ok.com'],'held publishers\' pages are not even fetched');
  assert.deepEqual(stats.skipped_by,{site_paused:1,owner_skipped:1});
  assert.equal(state.prospects.p.status,'contact_form');assert.equal(state.prospects.twin.status,'contact_form');assert.equal(state.contacted['k.com'],undefined);
  assert.doesNotMatch(JSON.stringify([stats,logs]),/\.com|@/);
});

test('replies: a paused site or a skipped publisher gets a draft for the owner, never an automatic answer or a credit; opt-outs are still honoured',async()=>{
  const ASSET={url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder',description:'Answer six questions and get matched to running shoes by gait and terrain.'};
  const conv=(id,o={})=>({id,site:'gearuptofit.com',domain:`${id}.example`,page_url:`https://${id}.example/r/`,email:`ed@${id}.example`,author:'Jane Doe',status:'positive',asset_url:ASSET.url,asset_title:'Running Shoe Finder',awaiting_us:true,last_subject:'Resource',
    history:[{type:'initial',mode:'send',to:`ed@${id}.example`,at:older(),message_id:`<lf-${id}@owned.example>`,sender_name:'Alex'},
      {type:'reply',at:iso(),from:`ed@${id}.example`,sentiment:'positive',question:false,message_id:`<their-${id}@x.example>`,in_reply_to:`<lf-${id}@owned.example>`,subject:'Re: Resource',excerpt:'Sure, happy to add it.'}],...o});
  const stateOf=ps=>({prospects:ps,suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso()});
  const transport=()=>{const m={drafts:[],sent:[],checks:0};m.draft=async raw=>{m.drafts.push(raw)};m.send=async x=>{m.sent.push(x)};m.authorizeRecipient=async p=>{m.checks++;return hunterProof(p)};return m};
  const go=(state,m)=>answerReplies({state,mailer:m,writer:null,assets:[ASSET],sites:OURS,config:{replyMode:'send',mode:'send',fromAddress:'me@owned.example',senderName:'Alex',sendWindow:false}});
  // Control: the same conversation, nothing held, is answered automatically.
  const free=stateOf({c:conv('c')}),mf=transport();assert.equal((await go(free,mf)).sent,1);
  for(const [list,reason] of [[[{site:'gearuptofit.com',a:'pause_site'}],'site_paused'],[[{id:'c',a:'skip'}],'owner_skipped']]){
    const state=stateOf({c:conv('c')}),m=transport();act(state,list);
    const r=await go(state,m);
    assert.equal(r.sent,0);assert.equal(m.sent.length,0);assert.equal(m.checks,0,'no verification credit');
    assert.equal(r.drafted,1);assert.equal(m.drafts.length,1,'the owner still gets a draft to send or not');assert.equal(state.prospects.c.reply_draft.reason,reason);
  }
  // Replies of a paused site are still read, and an opt-out is still honoured.
  const p=conv('o',{status:'sent',awaiting_us:false,history:[{type:'initial',mode:'send',to:'ed@o.example',at:older(),message_id:'<lf-o@owned.example>',subject:'Resource'}]});
  const state=stateOf({o:p});act(state,[{site:'gearuptofit.com',a:'pause_site'}]);
  const imap={recentHeaders:async()=>Object.assign([{uid:1,messageId:'<r1@o.example>',from:'ed@o.example',subject:'Re: Resource',date:new Date().toUTCString(),inReplyTo:'<lf-o@owned.example>',references:'<lf-o@owned.example>',autoSubmitted:'',body:'No thanks, please remove us.'}],{complete:true})};
  await processReplies({state,imap,self:'me@owned.example'});
  assert.equal(p.status,'declined');assert.ok(state.suppression['o.example'],'the opt-out suppresses the publisher');
});

test('link_placed: the exchanges stage checks that partner page first this cycle, then clears the flag',async()=>{
  const PARTNER='https://lang.example/flashcards/';
  const ex=(id,dueIn)=>({id,site:'study.example',domain:`${id}.example`,email:`ed@${id}.example`,status:'won',history:[{type:'initial',at:older(10),mode:'send'}],
    exchange:{partner_site:'lang.example',partner_page:`https://lang.example/${id}/`,partner_title:'Flashcards',their_url:`https://${id}.example/article/`,status:'their_link_live',their_link_at:older(3),owed_by:iso(Date.now()+dueIn*DAY),offered_at:older(10),via:'email'}});
  const state={prospects:{late:ex('late',-2),...Object.fromEntries(Array.from({length:4},(_,i)=>[`n${i}`,ex(`n${i}`,1+i)])),mine:ex('mine',5)}};
  const r0=act(state,[{id:'mine',a:'link_placed'}]);assert.equal(r0.applied,1);
  const index=buildPartnerIndex([{site:'lang.example',pages:[{site:'lang.example',url:PARTNER,final_url:PARTNER,status:200,technical_status:'technically_eligible',canonical:PARTNER,title:'Flashcards',h1:'Flashcards',words:900,terms:['flashcard'],external_links:[]}]}],[{domain:'study.example'},{domain:'lang.example'}]);
  const asked=[];
  const f=async u=>{const id=new URL(u).pathname.split('/')[1];asked.push(id);
    return new Response(`<html><body><main><p>${id==='mine'?'<a href="https://mine.example/article/">a good comparison of apps</a>':'Nothing yet.'}</p></main></body></html>`,{status:200,headers:{'content-type':'text/html'}})};
  const r=await trackExchanges({state,index,cfg:{fulfilDays:7},fetchImpl:f,maxFetches:2});
  assert.deepEqual(asked,['mine','late'],'the page the owner just linked from goes first, ahead of overdue ones');
  assert.equal(state.prospects.mine.exchange.status,'fulfilled');assert.equal(state.prospects.mine.exchange.verify_now,undefined);assert.equal(r.fulfilled,1);
  // Not placed yet after all: still checked first this cycle, and the flag is cleared once checked.
  const s2={prospects:{late:ex('late',-2),mine:ex('mine',5)}};act(s2,[{id:'mine',a:'link_placed'}]);asked.length=0;
  await trackExchanges({state:s2,index,cfg:{fulfilDays:7},fetchImpl:async u=>{asked.push(new URL(u).pathname.split('/')[1]);return new Response('<html><body><main><p>none</p></main></body></html>',{status:200,headers:{'content-type':'text/html'}})},maxFetches:1});
  assert.deepEqual(asked,['mine']);assert.equal(s2.prospects.mine.exchange.status,'their_link_live');assert.equal(s2.prospects.mine.exchange.verify_now,undefined);
});

test('the public queue split counts owner-held prospects apart, so a pause never reads as sendable (or as a stall)',()=>{
  const state={prospects:{a:mk('a'),b:mk('b',{site:'gearuptogrow.com'}),c:mk('c',{site:'gearuptogrow.com'}),d:mk('d',{site:'gearuptogrow.com'})},suppression:{'d.example':{reason:'Opt-out'}},contacted:{}};
  act(state,[{site:'gearuptofit.com',a:'pause_site'},{id:'b',a:'skip'},{id:'d',a:'skip'}]);
  // b is no longer 'ready' (skipped); c's publisher is fine; d is suppressed as well: held for good wins.
  state.prospects.d.status='ready';
  const s=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:QUALIFY_VERSION});
  assert.equal(s.ready,3);assert.equal(s.held_owner,1);assert.equal(s.sendable_now,1);assert.equal(s.held_permanent,1);
  assert.equal(s.sendable_now+s.retry_later+s.held_permanent+s.held_owner,s.ready);
  assert.equal(outreachStatus({prospects:{a:mk('a')}},{limit:12,mode:'send',qualifyVersion:QUALIFY_VERSION}).held_owner,0);
});

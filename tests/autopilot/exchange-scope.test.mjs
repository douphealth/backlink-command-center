// The exchange scope. Answers only is the default (2026-12-07): run.mjs loadConfig gives the scope 'replies' for LINK_EXCHANGE
// unset, 'abc_replies' or any unknown value but 'off'. Proactive offers are an opt-in: 'abc' (or the legacy 'abc_pitches') gives
// the scope 'pitches', so first pitches, contact-form messages and follow-ups offer a return link within the caps. With the scope
// 'replies' (also what a stage given no scope falls back to) no first pitch, contact-form message or follow-up offers one, and the reactive exchange answers (a fee
// request's no-fee counter, a link-back request's offer, the confirmation of a yes) are owner-reviewed Gmail drafts, never
// sent automatically. Offers already made are still tracked, verified and honoured. No network: fetch and the mailer are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach,checkLinks,exchangeScope,sendStats} from '../../scripts/autopilot/outreach.mjs';
import {prepareForms} from '../../scripts/autopilot/forms.mjs';
import {answerReplies} from '../../scripts/autopilot/replies.mjs';
import {buildPartnerIndex,trackExchanges} from '../../scripts/autopilot/exchange.mjs';
import {PitchWriter} from '../../scripts/autopilot/pitch.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES as OWN} from '../../functions/_lib/sites.js';
import {loadConfig} from '../../scripts/autopilot/run.mjs';

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
const site={domain:'gearuptofit.com',topic:'running shoes'},partnerSite={domain:'plantastichaven.com',topic:'houseplant care'};
const asset={url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder | GearUpToFit',type:'interactive_tool',interactive:true,words:1900,
  description:'Answer six questions and get matched to running shoes by gait and terrain.',reasons:['2 data tables']};
const offer={partner_site:'plantastichaven.com',partner_page:'https://plantastichaven.com/plant-tools/',partner_title:'Best Houseplant Tools',their_url:'https://pub.example/resources/',their_title:'Resources for New Runners',score:0.7};
const OFFER_TEXT=/separate site I run|in return|plantastichaven/i;
const decode=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8').replace(/\r\n/g,'\n')};
const verdict=email=>hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,Date.now());
const proof=q=>({ok:true,email:q.email,evidence:{source:`https://${q.domain}/contact/`,email:q.email,rank:95,observed_at:iso()},verification:verdict(q.email)});
/** A ready prospect, an in-memory mailer (nothing leaves the process) and a partner picker that always has a valid offer. */
function outreachFixture({exchange={mode:'abc'},prospect={},mode='send'}={}){
  const pr={id:'a',domain:'pub.example',site:'gearuptofit.com',page_url:'https://pub.example/resources/',title:'Resources for New Runners',author:'Jane Doe',asset_url:asset.url,
    email:'editor@pub.example',email_source:'https://pub.example/contact/',qv:QUALIFY_VERSION,status:'ready',history:[],...prospect};
  const sent=[],drafts=[],calls=[],state={prospects:{a:pr},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const args={state,assets:[asset],sites:[site,partnerSite],writer:new PitchWriter({senderName:'Alex'}),log:()=>{},
    mailer:{authorizeRecipient:async q=>proof(q),send:async m=>sent.push(m),draft:async raw=>drafts.push(raw)},
    config:{mode,dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Alex',gapMs:()=>0,sendWindow:false,
      exchange:{perPartnerSiteMonth:6,perPartnerPage:2,fulfilDays:7,...exchange},exchangePartner:(q,s,o={})=>{calls.push(!!o.loose);return {...offer}}}};
  return {pr,sent,drafts,calls,state,args};
}

/** The exchange config the engine runs with for a LINK_EXCHANGE saved in the dashboard's LINKFORGE_SETTINGS (undefined: not saved). */
const saved=v=>loadConfig({LINKFORGE_SETTINGS:JSON.stringify(v===undefined?{}:{LINK_EXCHANGE:v})},[]).exchange;
const REPLIES_ONLY=saved('abc_replies');
/** A prospect whose first email (8 days ago) offered the exchange, still open: the follow-up is due. */
const openOffer=()=>({status:'sent',exchange:{...offer,status:'offered',offered_at:ago(8),via:'email'},
  history:[{type:'initial',at:ago(8),to:'editor@pub.example',mode:'send',message_id:'<lf-1@gmail.com>',subject:'Resources for New Runners',sender_name:'Alex',variant:'template:link_exchange'}]});

test('LINK_EXCHANGE saved in LINKFORGE_SETTINGS: abc gives the scope "pitches", unset and abc_replies "replies", off turns the exchange off',()=>{
  assert.equal(saved('abc').scope,'pitches','the abc an older dashboard saved now means proactive offers');assert.equal(saved('abc').mode,'abc');
  assert.equal(saved(undefined).scope,'replies','unset: answers only (the default)');assert.equal(saved(undefined).mode,'abc');
  assert.equal(saved('bogus').scope,'replies','an unknown value never turns proactive offers on');
  assert.equal(saved('abc_pitches').scope,'pitches','the legacy value still works');
  assert.equal(saved('abc_replies').scope,'replies');assert.equal(saved('abc_replies').mode,'abc');
  assert.equal(saved('off').mode,'off');
  assert.equal(loadConfig({LINK_EXCHANGE:'abc_replies'},[]).exchange.scope,'replies','a plain variable reads the same');
  // The caps and safety gates are the same in every scope.
  for(const v of [undefined,'abc','abc_replies','off'])assert.deepEqual([saved(v).perPartnerSiteMonth,saved(v).perPartnerPage,saved(v).fulfilDays],[6,2,7],String(v));
  assert.equal(exchangeScope({exchange:saved('abc')}),'pitches');assert.equal(exchangeScope({exchange:REPLIES_ONLY}),'replies');
});

test('exchangeScope: only the explicit value "pitches" turns proactive offers on; anything else (missing, bogus) is "replies" (loadConfig always sets one)',()=>{
  for(const c of [undefined,{},{exchange:{}},{exchange:{mode:'abc'}},{exchange:{mode:'abc',scope:'bogus'}},{exchange:{scope:'PITCHES'}},{exchangeScope:'yes'}])
    assert.equal(exchangeScope(c),'replies',JSON.stringify(c));
  assert.equal(exchangeScope({exchange:{mode:'abc',scope:'pitches'}}),'pitches');
  assert.equal(exchangeScope({exchangeMode:'abc',exchangeScope:'pitches'}),'pitches','the flat form a stage config may carry (forms)');
});

test('with abc_replies (or no scope given) first pitches carry no return-link offer and the picker is never asked',async()=>{
  for(const exchange of [REPLIES_ONLY,{mode:'abc'},{mode:'abc',scope:'replies'},{mode:'abc',scope:'bogus'}]){
    const f=outreachFixture({exchange}),r=await runOutreach(f.args);
    assert.equal(r.sent,1,'the value-led pitch still goes out');assert.equal(r.exchange_offered,undefined);assert.equal(r.exchange_loose,undefined);
    assert.deepEqual(f.calls,[],'no partner lookup at all');assert.equal(f.pr.exchange,undefined,'no promise on record');
    const body=decode(f.sent[0].raw);assert.doesNotMatch(body,OFFER_TEXT,JSON.stringify(exchange));
    assert.doesNotMatch(f.pr.history[0].variant,/link_exchange/);assert.equal(f.pr.history[0].base_variant,undefined);
  }
  // Draft mode too: the saved draft makes no offer.
  const d=outreachFixture({mode:'draft',exchange:REPLIES_ONLY});await runOutreach(d.args);
  assert.equal(d.drafts.length,1);assert.doesNotMatch(decode(d.drafts[0]),OFFER_TEXT);assert.equal(d.pr.exchange,undefined);
});

test('scope "pitches" keeps the earlier behaviour: the first pitch offers C and the promise is recorded once delivered',async()=>{
  const f=outreachFixture({exchange:{mode:'abc',scope:'pitches'}}),r=await runOutreach(f.args);
  assert.equal(r.sent,1);assert.equal(r.exchange_offered,1);assert.deepEqual(f.calls,[false]);
  assert.match(decode(f.sent[0].raw),/plantastichaven\.com, a separate site I run/);
  assert.equal(f.pr.exchange.status,'offered');assert.equal(f.pr.history[0].variant,'template:link_exchange');
});

test('with abc_replies a follow-up does not restate an offer, the offer stays on record, and scope "pitches" restates it',async()=>{
  const open=openOffer;
  const f=outreachFixture({prospect:open(),exchange:REPLIES_ONLY});f.state.first_send_at=ago(20);
  const r=await runOutreach(f.args);
  assert.equal(r.followups,1);assert.deepEqual(f.calls,[],'no partner lookup for a follow-up');
  const body=decode(f.sent[0].raw);assert.doesNotMatch(body,OFFER_TEXT,'the follow-up does not name the partner site');
  assert.equal(f.pr.exchange.status,'offered','the open offer is still on record (and honoured if accepted)');
  const g=outreachFixture({prospect:open(),exchange:{mode:'abc',scope:'pitches'}});g.state.first_send_at=ago(20);
  await runOutreach(g.args);assert.match(decode(g.sent[0].raw),/in return for a link to your page from plantastichaven\.com \(a separate site I run\)/);
});

const FORM_SITES=[{domain:'gearuptofit.com',topic:'running shoes'},{domain:'gearuptogrow.com',topic:'study skills spaced repetition'}];
const FORM_ASSET={site:'gearuptofit.com',url:'https://gearuptofit.com/shoe-finder/',title:'Shoe Finder',type:'interactive_tool',interactive:true,
  description:'Answer six questions and get running shoe picks matched to your gait, weight and mileage.'};
const formRun=async config=>{
  const T0=Date.parse('2026-11-30T15:00:00Z');
  const p={id:'f1',site:'gearuptofit.com',domain:'formpub.example',page_url:'https://formpub.example/running-shoes/',title:'Running shoes for beginners',status:'contact_form',
    contact_form:'https://formpub.example/contact/',qv:QUALIFY_VERSION,score:60,asset_url:FORM_ASSET.url,asset_title:FORM_ASSET.title,found_at:iso(T0-5*DAY),history:[]};
  const state={prospects:{f1:p},contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso(T0)},sent_reconciled_at:iso(T0)},calls=[];
  const fetchImpl=async()=>new Response('<html><body><h1>Contact</h1><form method="post"><input name="email"><textarea name="message"></textarea></form></body></html>',{status:200,headers:{'content-type':'text/html'}});
  const exchangePartner=(q,s,o={})=>{calls.push(!!o.loose);return {partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/learning/spaced-repetition/',partner_title:'Spaced repetition guide',
    their_url:q.page_url,their_title:q.title}};
  const stats=await prepareForms({state,config:{daily:5,fromAddress:'owner@gmail.com',senderName:'Alex',senderNames:{},allowDach:false,exchangeMode:'abc',...config},
    exchangePartner,sites:FORM_SITES,assets:[FORM_ASSET],fetchImpl,now:()=>new Date(T0)});
  return {p,stats,calls};
};
test('with abc_replies (or no scope given) contact-form messages carry no offer; scope "pitches" (nested or flat) keeps it',async()=>{
  const replies=await formRun({exchange:REPLIES_ONLY});
  assert.equal(replies.p.form_message.variant,'template:form');assert.deepEqual(replies.calls,[]);assert.equal(replies.stats.exchange_offers,undefined);
  const off=await formRun({});
  assert.equal(off.stats.prepared,1);assert.equal(off.p.form_message.variant,'template:form');assert.equal(off.p.exchange,undefined);
  assert.deepEqual(off.calls,[]);assert.equal(off.stats.exchange_offers,undefined);assert.doesNotMatch(off.p.form_message.body,/separate site I run|in return/i);
  for(const config of [{exchange:{mode:'abc',scope:'pitches'}},{exchangeScope:'pitches'}]){
    const on=await formRun(config);
    assert.equal(on.p.form_message.variant,'template:form_link_exchange',JSON.stringify(config));assert.equal(on.p.exchange?.via,'form');assert.equal(on.stats.exchange_offers,1);
  }
});

test('LINK_EXCHANGE=abc makes proactive offers: the first pitch offers C, a follow-up restates it, the form message carries it; the default makes none',async()=>{
  for(const v of ['abc','abc_pitches']){
    const f=outreachFixture({exchange:saved(v)}),r=await runOutreach(f.args);
    assert.equal(r.sent,1);assert.equal(r.exchange_offered,1,String(v));assert.deepEqual(f.calls,[false]);
    assert.match(decode(f.sent[0].raw),/plantastichaven\.com, a separate site I run/);assert.equal(f.pr.exchange.status,'offered');
    const on=await formRun({exchange:saved(v)});
    assert.equal(on.p.form_message.variant,'template:form_link_exchange',String(v));assert.equal(on.stats.exchange_offers,1);
  }
  const g=outreachFixture({prospect:openOffer(),exchange:saved('abc')});g.state.first_send_at=ago(20);
  await runOutreach(g.args);assert.match(decode(g.sent[0].raw),/in return for a link to your page from plantastichaven\.com \(a separate site I run\)/);
  for(const ex of [REPLIES_ONLY,saved(undefined)]){
    const n=outreachFixture({exchange:ex}),rn=await runOutreach(n.args);
    assert.equal(rn.sent,1);assert.equal(rn.exchange_offered,undefined);assert.deepEqual(n.calls,[]);assert.doesNotMatch(decode(n.sent[0].raw),OFFER_TEXT);
  }
});

// ---- Reactive answers: owner-reviewed drafts with abc_replies (the default), automatic under the gates with abc ----
const C=OWN[1].domain,MID='<lf-ex1@owned.example>';
const R_OFFER={partner_site:C,partner_page:`https://${C}/plants-that-look-like-spider-plants/`,partner_title:'Plants That Look Like Spider Plants',
  their_url:'https://pub.example/r/',their_title:'Houseplant resources',score:0.8};
const R_ASSET={url:'https://owned.example/tool/',title:'Mouse Proofing Planner | Owned',description:'A free planner that shows which gaps to seal first, room by room.'};
const pros=(extra={})=>({id:'a',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',email:'ed@pub.example',author:'Jane Doe',status:'replied',qv:99,
  asset_url:R_ASSET.url,asset_title:'Mouse Proofing Planner',last_subject:'Resource for your page',awaiting_us:true,
  history:[{type:'initial',mode:'send',to:'ed@pub.example',at:ago(3),message_id:MID,sender_name:'Alex',subject:'Resource for your page'}],...extra});
const reply=(excerpt,extra={})=>({type:'reply',at:iso(Date.now()-3600e3),from:'ed@pub.example',subject:'Re: Resource for your page',excerpt,message_id:`<r${Math.random().toString(36).slice(2)}@pub.example>`,in_reply_to:MID,...extra});
const transport=()=>{const m={drafts:[],sent:[],checks:0};m.draft=async r=>{m.drafts.push(r)};m.send=async x=>{m.sent.push(x)};m.authorizeRecipient=async q=>{m.checks++;return proof(q)};return m};
const RCFG={replyMode:'draft',mode:'send',fromAddress:'me@owned.example',senderName:'Sam',sendWindow:false};
const answer=(state,m,config={},exchangePartner)=>answerReplies({state:Object.assign(state,{reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso()}),mailer:m,writer:null,assets:[R_ASSET],
  config:{...RCFG,...config},exchangePartner});

test('with abc_replies a fee request gets the no-fee counter only as a Gmail draft (EXCHANGE_REPLIES=send included), with the strict partner match',async()=>{
  for(const replyMode of ['draft','send']){
    const p=pros({condition:'paid',needs_owner:true,history:[...pros().history,reply('We charge $50 for a link on this page.',{condition:'paid',sentiment:'neutral'})]});
    const state={prospects:{a:p},suppression:{},contacted:{}},m=transport(),calls=[];
    const r=await answer(state,m,{replyMode,exchange:{...REPLIES_ONLY,replies:'send'}},(q,s,o={})=>{calls.push(!!o.loose);return {...R_OFFER}});
    assert.equal(m.sent.length,0,`${replyMode}: never sent automatically`);assert.equal(m.checks,0,'no verification credit for a draft');
    assert.equal(m.drafts.length,1,replyMode);assert.match(decode(m.drafts[0]),/I don't pay for links/);
    assert.deepEqual(calls,[false],'the strict match only (no wider topical match)');
    assert.equal(r.paid_counter_drafts,1);assert.equal(r.paid_countered,undefined);
    assert.equal(p.exchange,undefined,'on record only once the owner sends the draft');assert.equal(p.exchange_draft.partner_site,C);
    assert.equal(p.history.at(-1).via,'draft');assert.equal(p.history.at(-1).kind,'paid_counter');
  }
  // Scope "pitches" (LINK_EXCHANGE=abc): the standing answer, sent by itself under every recipient gate, with the wider match.
  const p=pros({condition:'paid',needs_owner:true,history:[...pros().history,reply('We charge $50 for a link on this page.',{condition:'paid',sentiment:'neutral'})]});
  const state={prospects:{a:p},suppression:{},contacted:{}},m=transport(),calls=[];
  const r=await answer(state,m,{exchange:saved('abc')},(q,s,o={})=>{calls.push(!!o.loose);return {...R_OFFER}});
  assert.equal(m.sent.length,1,JSON.stringify(r));assert.deepEqual(calls,[true]);assert.equal(p.exchange.status,'offered');
});

test('a plain yes to an offer already made is still honoured: with abc_replies its confirmation is a draft for the owner, even with REPLY_MODE=send',async()=>{
  const mk=()=>pros({status:'positive',exchange:{...R_OFFER,status:'accepted',offered_at:ago(3),accepted_at:iso(),via:'email'},
    history:[...pros().history,reply('Deal, sounds good.',{sentiment:'positive',exchange:'accepted',question:false})]});
  const p=mk(),state={prospects:{a:p},suppression:{},contacted:{}},m=transport();
  const r=await answer(state,m,{replyMode:'send',exchange:{...REPLIES_ONLY,replies:'send'}},()=>null);
  assert.equal(m.sent.length,0);assert.equal(m.drafts.length,1);assert.equal(r.exchange_confirmations,1);
  assert.equal(p.reply_draft.mode,'draft');assert.equal(p.reply_draft.reason,'exchange_owner_review');
  const body=decode(m.drafts[0]);assert.ok(body.includes(R_OFFER.partner_page)&&/a separate site I run/.test(body),'the draft confirms the exact deal');
  assert.equal(p.exchange.status,'accepted','the obligation is unchanged');
  // Scope "pitches" (LINK_EXCHANGE=abc): the confirmation goes out by itself.
  const q=mk(),s2={prospects:{a:q},suppression:{},contacted:{}},m2=transport();
  await answer(s2,m2,{replyMode:'send',exchange:saved('abc')},()=>null);assert.equal(m2.sent.length,1);
});

test('with abc_replies a link-back request on a pitch that offered nothing is answered with a drafted offer from the strict match only',async()=>{
  const p=pros({history:[...pros().history,reply('Happy to add it if you link back to us.',{condition:'reciprocal',sentiment:'neutral'})]});
  const state={prospects:{a:p},suppression:{},contacted:{}},m=transport(),calls=[];
  const r=await answer(state,m,{exchange:{...REPLIES_ONLY,replies:'send'}},(q,s,o={})=>{calls.push(!!o.loose);return {...R_OFFER}});
  assert.deepEqual(calls,[false]);assert.equal(m.sent.length,0);assert.equal(m.drafts.length,1);assert.equal(r.exchange_offers_drafted,1);
});

test('offers made earlier are still tracked, verified and honoured: their link starts the obligation and our return link fulfils it',async()=>{
  const PARTNER='https://lang.example/flashcards-for-vocabulary';
  const p={id:'b1',site:'study.example',domain:'b1.example',email:'ed@b1.example',page_url:'https://b1.example/article/',title:'Spaced repetition apps',status:'sent',
    history:[{type:'initial',at:ago(10),to:'ed@b1.example',mode:'send',variant:'template:link_exchange'}],
    exchange:{partner_site:'lang.example',partner_page:PARTNER,partner_title:'Flashcards',their_url:'https://b1.example/article/',their_title:'Spaced repetition apps',status:'accepted',offered_at:ago(10),accepted_at:ago(2),via:'email'}};
  const state={prospects:{b1:p}};
  const page=main=>new Response(`<!doctype html><html><head><title>t</title></head><body><main>${main}</main></body></html>`,{status:200,headers:{'content-type':'text/html'}});
  await checkLinks({state,ourDomains:['study.example','lang.example'],fetchImpl:async()=>page('<p>Read <a href="https://study.example/spaced-repetition/">this guide</a>.</p>'),fulfilDays:7});
  assert.equal(p.status,'won');assert.equal(p.exchange.status,'their_link_live');assert.ok(p.exchange.owed_by);
  const index=buildPartnerIndex([{site:'lang.example',pages:[{site:'lang.example',url:PARTNER,final_url:PARTNER,status:200,technical_status:'technically_eligible',canonical:PARTNER,
    title:'How to make flashcards',h1:'How to make flashcards',words:900,terms:['flashcard'],external_links:[{url:'https://b1.example/article/',anchor:'a'}]}]}],[{domain:'study.example'},{domain:'lang.example'}]);
  // The default exchange config (no scope): the obligation is verified from the crawl of our partner page.
  await trackExchanges({state,index,cfg:{mode:'abc',replies:'send',fulfilDays:7},fetchImpl:async()=>{throw Error('no fetch expected')}});
  assert.equal(p.exchange.status,'fulfilled');
});

// v8 ACQ-EX-2: the value a first pitch led with (its situation) and whether it carried an offer, counts only.
test('sendStats publishes by_situation for first pitches: the base situation of an exchange pitch, with_offer, and replies credited to the first pitch',()=>{
  const h=(o,i)=>({type:'initial',at:ago(10-i),mode:'send',message_id:`<m${i}@x>`,...o});
  const state={prospects:{
    a:{domain:'a.example',email:'ed@a.example',status:'positive',history:[h({variant:'ai:link_exchange',base_variant:'ai:broken_link_replacement',writer:'ai'},1),
      {type:'followup',at:ago(5),mode:'send',variant:'template:followup',message_id:'<f1@x>'},{type:'reply',at:ago(4),in_reply_to:'<f1@x>',sentiment:'positive'}]},
    b:{domain:'b.example',history:[h({variant:'template:link_exchange',base_variant:'template:broken_link_replacement'},2)]},
    c:{domain:'c.example',history:[h({variant:'template:list_inclusion'},3),{type:'reply',at:ago(2),in_reply_to:'<m3@x>',sentiment:'neutral'}]},
    d:{domain:'d.example',history:[h({variant:'ai:unlinked_mention',writer:'ai'},4)]},
    e:{domain:'e.example',history:[h({},5)]},
    f:{domain:'f.example',history:[h({variant:'ai:list_inclusion',mode:'draft'},6)]}}};
  const s=sendStats(state),by=s.by_situation;
  assert.deepEqual(Object.keys(by).sort(),['broken_link_replacement','list_inclusion','unlinked_mention','unrecorded']);
  assert.deepEqual([by.broken_link_replacement.sent,by.broken_link_replacement.with_offer,by.broken_link_replacement.replied,by.broken_link_replacement.positive],[2,2,1,1]);
  assert.deepEqual([by.list_inclusion.sent,by.list_inclusion.with_offer,by.list_inclusion.replied,by.list_inclusion.positive],[1,0,1,0]);
  assert.deepEqual([by.unlinked_mention.sent,by.unlinked_mention.with_offer],[1,0]);assert.deepEqual([by.unrecorded.sent,by.unrecorded.with_offer],[1,0]);
  assert.ok(by.broken_link_replacement.reply_ci95&&'exposure_days' in by.list_inclusion);
  // reply attribution of the other dimensions is unchanged: the follow-up got the reply
  assert.equal(s.by_variant['template:followup'].replied,1);assert.equal(s.by_variant['ai:link_exchange'].replied,0);
  // keys pass the sanitiser and nothing but counts is published
  for(const k of Object.keys(by))assert.match(k,/^[a-z0-9:_.-]{1,60}$/i);
  assert.doesNotMatch(JSON.stringify(s),/example|@/);
  // a hostile variant name is sanitised like every other key
  const t=sendStats({prospects:{x:{history:[h({variant:'ai:<b>ed@x.com</b>'},1)]}}});
  for(const k of Object.keys(t.by_situation))assert.match(k,/^[a-z0-9:_.-]{1,60}$/i);
});
test('sendStats: an exchange pitch recorded without its base keeps the link_exchange situation and still counts with_offer; old states load',()=>{
  const s=sendStats({prospects:{a:{history:[{type:'initial',at:ago(3),variant:'ai:link_exchange'}]}}});
  assert.deepEqual([s.by_situation.link_exchange.sent,s.by_situation.link_exchange.with_offer],[1,1]);
  assert.deepEqual(sendStats({}).by_situation,{});
});

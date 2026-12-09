// v8 AIP-7: every first pitch records which verified context it had (a code label), and outreach.by_context gives sends,
// replies and a Wilson interval per label, so section, dead-link or mention emails can be compared with title-only ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach,sendStats,contextOf,outreachStatus} from '../../scripts/autopilot/outreach.mjs';
import {templatePitch} from '../../scripts/autopilot/pitch.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';

const iso=()=>new Date().toISOString(),ago=d=>new Date(Date.now()-d*864e5).toISOString();
const site={domain:'gearuptofit.com',topic:'running shoes'};
const finder={url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder',type:'interactive_tool',interactive:true,description:'Answer six questions.',reasons:[]};
const mk=(id,o={})=>({id,domain:id+'.example',site:'gearuptofit.com',page_url:`https://${id}.example/resources/`,title:'Resources for New Runners',asset_url:finder.url,
  email:`editor@${id}.example`,email_source:`https://www.${id}.example/contact/`,qv:2,status:'ready',history:[],...o});
function proof(p){const t=Date.now();return {ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:new Date(t).toISOString()},
  verification:hunterVerdict({data:{email:p.email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},p.email,t)}}
const fixture=prospects=>{const sent=[],state={prospects,reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const writer={write:async(p,a,s,o={})=>templatePitch(p,a,{senderName:o.senderName,site:s})};
  return {sent,state,args:{state,assets:[finder],sites:[site],writer,mailer:{authorizeRecipient:async p=>proof(p),send:async m=>sent.push(m),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Owner Name',gapMs:()=>0,sendWindow:false}}}};

test('contextOf names the verified context a pitch could use, from the stored fields',()=>{
  assert.equal(contextOf({kind:'mention',fit_section:'Shoes'}),'mention');
  assert.equal(contextOf({broken_link:{url:'https://dead.example/',host:'dead.example'},fit_section:'Shoes'}),'broken_link');
  assert.equal(contextOf({kind:'linkgap',competitor_link:{host:'rival.example'}}),'competitor_link');
  assert.equal(contextOf({kind:'linkgap',competitor_link:{}}),'title_only','no competitor host: nothing to name');
  assert.equal(contextOf({title:'15 Best Running Apps',fit_section:'Shoe tools'}),'list_section');
  assert.equal(contextOf({title:'Running links',list_page:{other_section:'Other tools'}}),'list_section');
  assert.equal(contextOf({title:'How to start running',fit_section:'Choosing shoes'}),'section');
  assert.equal(contextOf({title:'How to start running',fit_section:'Popular posts'}),'title_only','a furniture heading is not used (usableSection)');
  assert.equal(contextOf({title:'How to start running',cited_by_us:{our_url:'https://gearuptofit.com/guide/'}}),'cited_by_us');
  assert.equal(contextOf({title:'How to start running'}),'title_only');assert.equal(contextOf(null),'title_only');
});

test('a delivered first pitch records its context; a follow-up does not need one',async()=>{
  const f=fixture({a:mk('a',{fit_section:'Choosing shoes'}),b:mk('b')});
  const r=await runOutreach(f.args);assert.equal(r.sent,2);
  assert.equal(f.state.prospects.a.history[0].context,'section');assert.equal(f.state.prospects.b.history[0].context,'title_only');
  assert.deepEqual(r.context,{section:1,title_only:1},'per-cycle counts for stages.outreach (labels only)');
});

test('sendStats.by_context: first pitches per label with replies and a Wilson interval; old sends are unrecorded',()=>{
  const send=(context,extra=[])=>({status:'sent',history:[{type:'initial',at:ago(5),mode:'send',variant:'template:resource_suggestion',...(context?{context}:{})},...extra]});
  const state={prospects:{a:send('section',[{type:'reply',at:ago(4),sentiment:'positive'}]),b:send('broken_link'),c:send('title_only'),d:send(null),
    e:send('section',[{type:'followup',at:ago(1),mode:'send',variant:'ai:followup'}])}};
  const s=sendStats(state).by_context;
  assert.deepEqual(Object.keys(s).sort(),['broken_link','section','title_only','unrecorded']);
  assert.equal(s.section.sent,2,'first pitches only: the follow-up is not a second section send');assert.equal(s.section.replied,1);assert.equal(s.section.positive,1);
  assert.equal(s.section.reply_rate,0.5);assert.ok(Array.isArray(s.section.reply_ci95));assert.equal(s.broken_link.replied,0);
  for(const k of Object.keys(s))assert.match(k,/^[a-z_]+$/);
});

test('outreach.by_context in the public status is counts under code labels only',()=>{
  const state={prospects:{a:{...mk('a'),status:'sent',history:[{type:'initial',at:ago(2),mode:'send',to:'editor@a.example',subject:'Resource for your "Resources" page',context:'section'}]}}};
  const o=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:1});
  assert.deepEqual(Object.keys(o.by_context),['section']);
  assert.doesNotMatch(JSON.stringify(o.by_context),/@|https?:|example|Resources/);
});

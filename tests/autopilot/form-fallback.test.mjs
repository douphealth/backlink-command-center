// Publishers whose only address cannot be proven reach the owner's form queue through their own contact form.
import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareForms,formCandidate} from '../../scripts/autopilot/forms.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';

const DAY=864e5,T0=Date.parse('2026-11-30T15:00:00Z'),iso=ms=>new Date(ms).toISOString();
const SITES=[{domain:'gearuptofit.com',topic:'running shoes'}];
const ASSET={site:'gearuptofit.com',url:'https://gearuptofit.com/shoe-finder/',title:'Shoe Finder',type:'interactive_tool',interactive:true,
  description:'Answer six questions and get running shoe picks matched to your gait, weight and mileage.'};
const CONFIG={daily:5,fromAddress:'owner@gmail.com',senderName:'Alex',senderNames:{},allowDach:false};
const page='<html><body><h1>Contact</h1><form action="/send" method="post"><input name="name"><input name="email"><textarea name="message"></textarea><button>Send</button></form></body></html>';
const fetchImpl=async()=>new Response(page,{status:200,headers:{'content-type':'text/html'}});
const mk=(id,domain,extra={})=>({id,site:'gearuptofit.com',domain,page_url:`https://${domain}/running-shoes/`,title:'Running shoes',status:'contact_unverifiable',
  email:`info@${domain}`,contact_quality:{status:'held',detail:'mailbox_accept_all'},contact_form:`https://${domain}/contact/`,qv:QUALIFY_VERSION,score:60,
  asset_url:ASSET.url,asset_title:ASSET.title,found_at:iso(T0-5*DAY),history:[],...extra});
const state=ps=>({prospects:ps,contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso(T0)},sent_reconciled_at:iso(T0)});
const run=s=>prepareForms({state:s,config:CONFIG,sites:SITES,assets:[ASSET],fetchImpl,now:()=>new Date(T0)});

test('an unverifiable inbox with a contact form is prepared for the owner to paste',async()=>{
  const s=state({a:mk('a','pub-a.com')});const stats=await run(s);
  assert.equal(stats.prepared,1);assert.equal(s.prospects.a.status,'form_ready');assert.equal(s.prospects.a.form_message.form_url,'https://pub-a.com/contact/');
});
test('never a publisher already emailed, bounced, without a form, suppressed or on a paused site',async()=>{
  const s=state({
    e:mk('e','pub-e.com',{history:[{type:'initial',at:iso(T0-9*DAY)}]}),
    b:mk('b','pub-b.com',{history:[{type:'bounce',at:iso(T0-9*DAY)}]}),
    n:mk('n','pub-n.com',{contact_form:null}),
    s:mk('s','pub-s.com')});
  s.suppression={'pub-s.com':{at:iso(T0-DAY)}};
  for(const id of ['e','b','n'])assert.equal(formCandidate(s.prospects[id]),false,id);
  assert.equal((await run(s)).prepared,0);
  for(const id of ['e','b','n','s'])assert.equal(s.prospects[id].status,'contact_unverifiable',id);
  const paused=state({p:mk('p','pub-p.com')});paused.paused_sites={'gearuptofit.com':{at:iso(T0-DAY)}};
  assert.equal((await run(paused)).prepared,0);assert.equal(paused.prospects.p.status,'contact_unverifiable');
});
test('other statuses never enter through the fallback',()=>{
  for(const status of ['ready','sent','declined','form_skipped','form_expired','owner_skipped','no_contact'])
    assert.equal(formCandidate(mk('x','pub-x.com',{status})),false,status);
  assert.equal(formCandidate(mk('x','pub-x.com',{status:'contact_form'})),true);
});

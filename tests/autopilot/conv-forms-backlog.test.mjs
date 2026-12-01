// CONV-1: the contact-form queue is pulled, not pushed. Each prepared message retires its publisher for 90 days, so at most
// FORM_QUEUE_BACKLOG (default twice FORM_QUEUE_DAILY) wait for the owner to paste at once; a full queue holds new ones
// (owner_queue_full) without touching any publisher, expiry frees room, and the public counts split form offers from emailed
// ones and usable forms from failed form checks. Forms are still never submitted automatically.
import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareForms,formQueue,formBacklog,formBacklogCap,formUnusable,FORM_EXPIRE_DAYS,FORM_CHECK_VERSION} from '../../scripts/autopilot/forms.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {exchangeCounts} from '../../scripts/autopilot/exchange.mjs';
import {funnel,loadConfig,formsConfig} from '../../scripts/autopilot/run.mjs';
import {diagnose} from '../../scripts/autopilot/health.mjs';
import {WARN_CODES} from '../../scripts/autopilot/notify.mjs';
// The dashboard module reads browser globals at import: minimal stubs, no network.
const mem=new Map();
globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location??={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history??={replaceState(){}};
globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const DAY=864e5,T0=Date.parse('2026-11-30T15:00:00Z'),iso=ms=>new Date(ms).toISOString();
const SITES=[{domain:'gearuptofit.com',topic:'running shoes'},{domain:'gearuptogrow.com',topic:'study skills spaced repetition'}];
const ASSET={site:'gearuptofit.com',url:'https://gearuptofit.com/shoe-finder/',title:'Shoe Finder',type:'interactive_tool',interactive:true,
  description:'Answer six questions and get running shoe picks matched to your gait, weight and mileage.'};
const CONFIG={daily:5,fromAddress:'owner@gmail.com',senderName:'Alex',senderNames:{},allowDach:false};
const resp=body=>new Response(body,{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
const FORM='<html><body><h1>Contact</h1><form action="/send" method="post"><input name="name"><input name="email"><textarea name="message"></textarea><button>Send</button></form></body></html>';
const web=()=>{const f=async url=>{f.calls.push(String(url));return resp(FORM)};f.calls=[];return f};
const mk=(id,domain,extra={})=>({id,site:'gearuptofit.com',domain,page_url:`https://${domain}/running-shoes/`,title:'Running shoes for beginners',status:'contact_form',
  contact_form:`https://${domain}/contact/`,qv:QUALIFY_VERSION,score:60,asset_url:ASSET.url,asset_title:ASSET.title,found_at:iso(T0-5*DAY),history:[],...extra});
/** A message prepared `days` ago, still waiting for the owner. */
const waiting=(id,domain,days=1,extra={})=>mk(id,domain,{status:'form_ready',form_message:{subject:'Suggestion',body:'x',form_url:`https://${domain}/contact/`,at:iso(T0-days*DAY)},
  history:[{type:'form_prepared',at:iso(T0-days*DAY)}],...extra});
const fresh=(prospects,at=T0)=>({prospects,contacted:{},suppression:{},reply_health:{status:'ok',checked_at:iso(at)},sent_reconciled_at:iso(at)});
const run=(state,{at=T0,config={},...o}={})=>{const logs=[];return prepareForms({state,config:{...CONFIG,...config},sites:SITES,assets:[ASSET],now:()=>new Date(at),log:m=>logs.push(m),...o}).then(stats=>({stats,logs}))};
const queue=(n,start=0,days=1)=>Object.fromEntries(Array.from({length:n},(_,i)=>[`w${i+start}`,waiting(`w${i+start}`,`waiting${i+start}.com`,days)]));
const candidates=n=>Object.fromEntries(Array.from({length:n},(_,i)=>[`c${i}`,mk(`c${i}`,`candidate${i}.com`,{score:90-i})]));

test('a full queue (twice the daily number by default) prepares nothing: no page is read and no publisher is used up',async()=>{
  const state=fresh({...queue(10),...candidates(4)}),fetchImpl=web();
  const {stats,logs}=await run(state,{fetchImpl});
  assert.equal(stats.prepared,0);assert.equal(stats.held,'owner_queue_full');assert.equal(stats.waiting,10);
  assert.equal(fetchImpl.calls.length,0,'no form page is read while the queue is full');
  for(let i=0;i<4;i++){assert.equal(state.prospects[`c${i}`].status,'contact_form');assert.equal(state.contacted[`candidate${i}.com`],undefined,'the best publishers are kept for later')}
  assert.match(logs[0],/new messages held \(owner_queue_full\): 10 waiting for you to paste, none prepared until you mark some sent or skipped/);
  assert.match(logs[0],/never submitted automatically/);
  assert.doesNotMatch(JSON.stringify([stats,logs]),/@|https?:|candidate|waiting\d/,'counts only');
});

test('with room left, only the room is filled: min(daily left, backlog - waiting), best first',async()=>{
  const state=fresh({...queue(7),...candidates(5)}),fetchImpl=web();
  const {stats}=await run(state,{fetchImpl});
  assert.equal(stats.prepared,3);assert.equal(stats.held,undefined);
  assert.deepEqual([0,1,2,3,4].map(i=>state.prospects[`c${i}`].status),['form_ready','form_ready','form_ready','contact_form','contact_form']);
  assert.equal(formBacklog(state),10);
  // Same day, queue full now: the next run holds instead of reporting the daily limit.
  state.reply_health.checked_at=state.sent_reconciled_at=iso(T0+36e5);
  const again=await run(state,{at:T0+36e5,fetchImpl});
  assert.equal(again.stats.held,'owner_queue_full');assert.equal(again.stats.prepared,0);
});

test('an explicit backlog wins; the default is twice the daily number',async()=>{
  assert.equal(formBacklogCap({},5),10);assert.equal(formBacklogCap({backlog:3},5),3);assert.equal(formBacklogCap({backlog:''},4),8);assert.equal(formBacklogCap({backlog:'abc'},2),4);
  const state=fresh({...queue(2),...candidates(5)});
  const {stats}=await run(state,{fetchImpl:web(),config:{backlog:3}});
  assert.equal(stats.prepared,1,'3 at most may wait: 2 already do');
});

test('expiry frees the queue: messages 21+ days old without a reply expire (domain stays contacted), then new ones are prepared',async()=>{
  const old=queue(10,0,FORM_EXPIRE_DAYS+1);
  const state=fresh({...old,...candidates(6)});
  for(let i=0;i<10;i++)state.contacted[`waiting${i}.com`]=iso(T0-(FORM_EXPIRE_DAYS+1)*DAY);
  const {stats}=await run(state,{fetchImpl:web()});
  assert.equal(stats.expired,10);assert.equal(stats.prepared,5,'the daily number, now that the queue has room');
  for(let i=0;i<10;i++){assert.equal(state.prospects[`w${i}`].status,'form_expired');assert.equal(state.contacted[`waiting${i}.com`],iso(T0-(FORM_EXPIRE_DAYS+1)*DAY),'the 90-day mark is kept on expiry')}
  assert.deepEqual(formQueue(state,new Date(T0)),{ready:5,prepared_today:5,expired:10});
});

test('pasted or skipped messages free their room; a paused site\'s or a skipped publisher\'s hidden messages hold none',async()=>{
  const ps={...queue(10),...candidates(3)};
  ps.w0.status='form_submitted';ps.w1.status='form_skipped';
  ps.w2.site='gearuptogrow.com';ps.w3.domain='skipme.com';
  ps.w4.exchange={partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/p',their_url:'https://waiting4.com/a',status:'offered',via:'form'};
  const state=fresh(ps);state.paused_sites={'gearuptogrow.com':iso(T0-DAY)};state.owner_skipped={'skipme.com':iso(T0-DAY)};
  assert.equal(formBacklog(state),5,'w5..w9 are what the owner sees in the paste queue');
  const {stats}=await run(state,{fetchImpl:web()});
  assert.equal(stats.prepared,3);
});

test('settings: FORM_QUEUE_BACKLOG from a variable or the dashboard settings, default twice the daily number, bounded 1-40',()=>{
  assert.deepEqual(formsConfig({}),{daily:5,backlog:10});
  assert.deepEqual(formsConfig({FORM_QUEUE_DAILY:'3'}),{daily:3,backlog:6});
  assert.deepEqual(formsConfig({FORM_QUEUE_DAILY:'3',FORM_QUEUE_BACKLOG:'4'}),{daily:3,backlog:4});
  assert.deepEqual(formsConfig({FORM_QUEUE_BACKLOG:'500'}),{daily:5,backlog:40});
  assert.deepEqual(formsConfig({FORM_QUEUE_BACKLOG:'0'}),{daily:5,backlog:1});
  assert.equal(loadConfig({LINKFORGE_SETTINGS:JSON.stringify({FORM_QUEUE_BACKLOG:'7'})},[]).forms.backlog,7);
  assert.equal(loadConfig({},[]).forms.backlog,10);
  const F=Object.fromEntries(view.FIELDS.map(f=>[f.name,f]));
  assert.equal(F.FORM_QUEUE_BACKLOG.kind,'setting');
  assert.match(view.settingsField(F.FORM_QUEUE_BACKLOG,{},{escapeHTML}),/<input name="FORM_QUEUE_BACKLOG" type="number" min="1" max="40"[^>]*placeholder="2 × per day \(default\)"/);
});

test('public counts: exchange offers split by email and contact form; usable contact forms next to contact_form_only',()=>{
  const x=(via,status='offered')=>({exchange:{partner_site:'gearuptogrow.com',status,via,offered_at:iso(T0)}});
  const state={domains:{},prospects:{a:x('email'),b:x('email','accepted'),c:x('form'),d:x('form','lapsed'),e:x(undefined),f:{status:'sent'},
    ok:mk('ok','ok.com'),never:mk('never','never.com',{form_check:undefined}),
    down:mk('down','down.com',{form_check:{v:FORM_CHECK_VERSION,url:'https://down.com/contact/',ok:false,why:'unreachable',tries:1}}),
    noform:mk('noform','noform.com',{form_check:{v:FORM_CHECK_VERSION,url:'https://noform.com/contact/',ok:false,why:'no_form'}}),
    sales:mk('sales','sales.com',{form_check:{v:FORM_CHECK_VERSION,url:'https://sales.com/contact/',ok:false,why:'sales_form'}}),
    moved:mk('moved','moved.com',{form_check:{v:FORM_CHECK_VERSION,url:'https://moved.com/old-contact/',ok:false,why:'no_form'}})}};
  const c=exchangeCounts(state);
  assert.deepEqual([c.exchanges_offered,c.exchanges_offered_email,c.exchanges_offered_form],[5,3,2]);
  assert.equal(formUnusable(state.prospects.noform),true);assert.equal(formUnusable(state.prospects.down),false,'an unreachable page may come back');
  assert.equal(formUnusable(state.prospects.moved),false,'a check of another form URL says nothing about this one');
  const f=funnel(state);
  assert.equal(f.contact_form_only,6);assert.equal(f.contact_form_usable,4);
  assert.equal(f.exchanges_offered_form,2);assert.equal(f.exchanges_offered_email,3);
});

test('health: a full queue is said in the info-level forms_ready text and opens no issue',()=>{
  const at=(o={})=>diagnose({held:false,signals:{now:iso(T0)},...o});
  const full=at({outreach:{form_queue:{ready:10}},stages:{forms:{ok:true,result:{prepared:0,held:'owner_queue_full',waiting:10}}}}).find(z=>z.code==='forms_ready');
  assert.equal(full.level,'info');
  assert.match(full.message,/^10 contact-form messages are prepared for you to paste .* The queue is full \(10 waiting\): no new messages until you mark some sent or skipped\.$/);
  const open=at({outreach:{form_queue:{ready:3}},stages:{forms:{ok:true,result:{prepared:1}}}}).find(z=>z.code==='forms_ready');
  assert.doesNotMatch(open.message,/queue is full/);
  assert.equal(WARN_CODES.has('forms_ready'),false,'the queue stays optional: no GitHub issue');
});

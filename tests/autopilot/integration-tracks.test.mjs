// Where the audit's tracks meet (credits, conversion, remote, dashboard, hardening). Each track was built and tested on its
// own; these check that one track's change reaches the parts another track rewrote:
//  - DASH-5 x CONV-1: the contact-form backlog cap is a numeric setting, so the engine publishes it and Settings prefills it,
//    and a change made from another device never resets it to the default.
//  - SEC-1 x CONV-3: public backlinks are counts only, so the unlocked dashboard's list is where a link won on another page
//    of the publisher's site shows, with the page it is on.
//  - RC-5 x VC-6: FOLLOWUP_MAX_DAYS is clamped like every other numeric knob, and never brings a follow-up forward.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location??={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history??={replaceState(){}};
globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');
const {loadConfig,senderSummary}=await import('../../scripts/autopilot/run.mjs');
const {followupMaxDays}=await import('../../scripts/autopilot/outreach.mjs');
const F=Object.fromEntries(view.FIELDS.map(f=>[f.name,f]));

test('the contact-form backlog cap is published as a number and prefilled in Settings (DASH-5 x CONV-1)',()=>{
  const set=senderSummary(loadConfig({LINKFORGE_SETTINGS:JSON.stringify({FORM_QUEUE_DAILY:'3',FORM_QUEUE_BACKLOG:'4'})},[]));
  assert.equal(set.form_queue_daily,3);assert.equal(set.form_queue_backlog,4);
  assert.equal(senderSummary(loadConfig({},[])).form_queue_backlog,10,'default: twice the daily number');
  const live={sender:{form_queue_daily:3,form_queue_backlog:4}};
  assert.equal(view.settingValue(F.FORM_QUEUE_BACKLOG,{},live),'4','a new device shows the live value');
  assert.equal(view.settingValue(F.FORM_QUEUE_BACKLOG,{FORM_QUEUE_BACKLOG:'6'},live),'6','this browser\'s own copy wins');
  assert.match(view.settingsField(F.FORM_QUEUE_BACKLOG,{saved:{},s:live,done:true},{escapeHTML:s=>String(s??'')}),/✓ saved/);
  // Saving another setting from a device with no copy keeps the backlog the engine runs with.
  const values=view.FIELDS.map(f=>[f,view.settingValue(f,{},{...live,capabilities:{outreach_mode:'draft'}})]).filter(([,v])=>v!=='');
  const plan=view.settingsPlan({values:[...values.filter(([f])=>f.name!=='SENDER_NAME'),[F.SENDER_NAME,'Alex']],changed:new Set(['FORM_QUEUE_DAILY']),
    saved:{},summary:{...live,sender:{...live.sender,sender_name:true,per_site_names:0,postal_address:false}},configured:{secrets:new Set(['LINKFORGE_SETTINGS'])}});
  assert.ok(!plan.error,plan.error);assert.equal(plan.settings.FORM_QUEUE_BACKLOG,'4');
});

test('a link won on another page of the publisher\'s site is listed, unlocked, with the page it is on (SEC-1 x CONV-3)',()=>{
  const rows=view.backlinkRows([
    {id:'a',site:'gearuptofit.com',domain:'pub.example',status:'won',page_url:'https://pub.example/pitched',title:'The page we pitched',found_at:'2026-11-01T00:00:00Z',
      won:{kind:'won_elsewhere',page_url:'https://pub.example/new-roundup',target:'https://gearuptofit.com/tool/',anchor:'Tool',rel:'follow',found_at:'2026-11-20T00:00:00Z'}},
    {id:'b',site:'gearuptofit.com',domain:'same.example',status:'won',page_url:'https://same.example/pitched',title:'Pitched and linked',found_at:'2026-11-01T00:00:00Z',
      won:{target:'https://gearuptofit.com/',anchor:'Gear',rel:'follow',found_at:'2026-11-19T00:00:00Z'}}]);
  assert.deepEqual(rows.map(r=>[r.publisher,r.page_url,r.title]),[
    ['pub.example','https://pub.example/new-roundup',''],
    ['same.example','https://same.example/pitched','Pitched and linked']]);
});

test('FOLLOWUP_MAX_DAYS is clamped, and a follow-up still waits at least a week past due (RC-5 x VC-6)',()=>{
  const max=env=>loadConfig(env,[]).outreach.followupMaxDays;
  assert.equal(max({}),21);assert.equal(max({FOLLOWUP_MAX_DAYS:''}),21);assert.equal(max({FOLLOWUP_MAX_DAYS:'abc'}),21);
  assert.equal(max({FOLLOWUP_MAX_DAYS:'1e9'}),90,'never past the publisher\'s 90-day contact window');
  assert.equal(max({FOLLOWUP_MAX_DAYS:'30.9'}),30);
  const low=loadConfig({FOLLOWUP_MAX_DAYS:'-5',FOLLOWUP_DAYS:'6'},[]).outreach;
  assert.equal(low.followupMaxDays,1);assert.equal(followupMaxDays(low.followupDays,low.followupMaxDays),13,'a week after it falls due');
});

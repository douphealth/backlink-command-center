// DASH-5 phase 1: changing one setting from a device that has no copy of the settings never resets the others. The engine
// publishes every numeric setting it uses (numbers only, never names or addresses), Settings prefills each field with the live
// value, a setting shows "saved" only when its live value is known, and the save plan keeps every value the form showed,
// refusing a rewrite that would drop sign-offs or a postal address saved elsewhere that this device cannot read back.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const {loadConfig,senderSummary}=await import('../../scripts/autopilot/run.mjs');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML};
const F=Object.fromEntries(view.FIELDS.map(f=>[f.name,f]));
const SETTINGS='LINKFORGE_SETTINGS';

test('the engine publishes the numeric settings it uses, as numbers, and never a name or an address',()=>{
  const cfg=loadConfig({SENDER_NAME:'Alex Secretname',SENDER_POSTAL_ADDRESS:'PO Box 77, Secretville',LINKFORGE_SETTINGS:JSON.stringify({OUTREACH_DAILY_LIMIT:'9',EXCHANGE_PER_SITE_MONTH:'3',FORM_QUEUE_DAILY:'2',
    SENDER_NAMES:'gearuptofit.com = Bob Secretsign'})},[]);
  const s=senderSummary(cfg);
  assert.equal(s.outreach_daily_limit,9);assert.equal(s.exchange_per_site_month,3);assert.equal(s.form_queue_daily,2);
  assert.equal(s.sender_name,true);assert.equal(s.postal_address,true);assert.equal(s.per_site_names,1);
  assert.doesNotMatch(JSON.stringify(s),/Secret|Alex|Bob|PO Box/);
  for(const [k,v] of Object.entries(s))assert.ok(['number','boolean'].includes(typeof v)||/^(draft|send|off|abc|abc_replies|pitches|replies)$/.test(v),`${k} is a number, a flag or a fixed mode`);
  const d=senderSummary(loadConfig({},[]));
  assert.deepEqual([d.link_exchange,d.exchange_proactive,d.exchange_scope],['abc_replies',false,'replies'],'answers only by default');
  assert.equal(d.outreach_daily_limit,12);assert.equal(d.exchange_per_site_month,6);assert.equal(d.form_queue_daily,5);
});

const live={capabilities:{outreach_mode:'send',verifier:{key:true,enabled:true,ready:true,daily_limit:25,hunter_daily_limit:0}},
  sender:{sender_name:true,postal_address:false,per_site_names:0,reply_mode:'draft',allow_dach:false,list_unsubscribe:false,saturday:true,link_exchange:'abc',form_queue_daily:4,outreach_daily_limit:9,exchange_per_site_month:3}};

test('every number field is prefilled with the live value; verification stays off when it was turned off, and blank when no verifier is saved',()=>{
  assert.equal(view.settingValue(F.OUTREACH_DAILY_LIMIT,{},live),'9');
  assert.equal(view.settingValue(F.EXCHANGE_PER_SITE_MONTH,{},live),'3');
  assert.equal(view.settingValue(F.FORM_QUEUE_DAILY,{},live),'4');
  assert.equal(view.settingValue(F.HUNTER_DAILY_LIMIT,{},live),'0');
  assert.equal(view.settingValue(F.EMAIL_VERIFY_DAILY_LIMIT,{},live),'25');
  const off={...live,capabilities:{...live.capabilities,verifier:{key:true,enabled:false,ready:false,daily_limit:0,hunter_daily_limit:0}}};
  assert.equal(view.settingValue(F.EMAIL_VERIFY_DAILY_LIMIT,{},off),'0','turned off stays off');
  const none={...live,capabilities:{...live.capabilities,verifier:{key:false,enabled:false,ready:false,daily_limit:0,hunter_daily_limit:0}}};
  assert.equal(view.settingValue(F.EMAIL_VERIFY_DAILY_LIMIT,{},none),'','no verifier saved: blank, so saving a login later is the opt-in');
  assert.equal(view.settingValue(F.OUTREACH_DAILY_LIMIT,{OUTREACH_DAILY_LIMIT:'7'},live),'7','this browser\'s own copy wins');
  assert.equal(view.settingValue(F.OUTREACH_DAILY_LIMIT,{},{sender:{}}),'','unknown: blank');
  const html=view.settingsField(F.OUTREACH_DAILY_LIMIT,{saved:{},s:live,done:true},h);
  assert.match(html,/name="OUTREACH_DAILY_LIMIT"[^>]*value="9"/);assert.match(html,/✓ saved/);
  // A live value above the field's usual maximum can still be submitted unchanged.
  assert.match(view.settingsField(F.OUTREACH_DAILY_LIMIT,{saved:{},s:{sender:{outreach_daily_limit:80}},done:true},h),/max="80"/);
  // An older summary that does not publish the value: the field is not claimed as saved.
  const old=view.settingsField(F.OUTREACH_DAILY_LIMIT,{saved:{},s:{sender:{reply_mode:'draft'}},done:true},h);
  assert.doesNotMatch(old,/✓ saved/);assert.doesNotMatch(old,/Saved; type to change/);
});

/** What the form submits on a new device: every prefilled value, plus what the owner typed or changed. */
const form=(over={})=>{const v={};for(const f of view.FIELDS){const x=view.settingValue(f,{},live);if(x!=='')v[f.name]=x}return Object.entries({...v,...over}).filter(([,x])=>x!=='').map(([k,x])=>[F[k],x])};
const configured=(...extra)=>({secrets:new Set([SETTINGS,'GMAIL_ADDRESS','GMAIL_APP_PASSWORD',...extra])});

test('one setting changed from a new device (name typed) keeps every other live value',()=>{
  const plan=view.settingsPlan({values:form({SENDER_NAME:'Alex',OUTREACH_MODE:'off'}),changed:new Set(['SENDER_NAME','OUTREACH_MODE']),saved:{},summary:live,configured:configured()});
  assert.equal(plan.error,undefined,plan.error);
  assert.equal(plan.writeSettings,true);
  assert.equal(plan.settings.OUTREACH_MODE,'off');
  for(const [k,v] of [['OUTREACH_DAILY_LIMIT','9'],['EXCHANGE_PER_SITE_MONTH','3'],['FORM_QUEUE_DAILY','4'],['HUNTER_DAILY_LIMIT','0'],['EMAIL_VERIFY_DAILY_LIMIT','25'],['REPLY_MODE','draft'],['SATURDAY_SENDS','YES'],['LINK_EXCHANGE','abc']])
    assert.equal(plan.settings[k],v,k);
  assert.equal(plan.settings.EMAIL_VERIFICATION_ENABLED,'YES');
});

test('a rewrite that would drop sign-offs or a postal address saved on another device is refused; a postal secret of its own is safe',()=>{
  const names={...live,sender:{...live.sender,per_site_names:2}};
  const r=view.settingsPlan({values:form({SENDER_NAME:'Alex'}),changed:new Set(['SENDER_NAME']),saved:{},summary:names,configured:configured()});
  assert.match(r.error,/sign-offs for 2 sites/);
  assert.equal(view.settingsPlan({values:form({SENDER_NAME:'Alex',SENDER_NAMES:'a.com = A'}),changed:new Set(['SENDER_NAME','SENDER_NAMES']),saved:{},summary:names,configured:configured()}).error,undefined);
  const postal={...live,sender:{...live.sender,postal_address:true}};
  assert.match(view.settingsPlan({values:form({SENDER_NAME:'Alex'}),changed:new Set(['SENDER_NAME']),saved:{},summary:postal,configured:configured()}).error,/postal address/);
  assert.equal(view.settingsPlan({values:form({SENDER_NAME:'Alex'}),changed:new Set(['SENDER_NAME']),saved:{},summary:postal,configured:configured('SENDER_POSTAL_ADDRESS')}).error,undefined);
  assert.equal(view.settingsPlan({values:form({SENDER_NAME:'Alex'}),changed:new Set(['SENDER_NAME']),saved:{SENDER_NAME:'Alex',SENDER_POSTAL_ADDRESS:'PO Box 1'},summary:postal,configured:configured()}).error,undefined,'this device has its own copy');
});

test('without the name: a changed setting asks for it; a secret alone is saved; the prefilled values alone are nothing to save',()=>{
  const sel=view.settingsPlan({values:form({OUTREACH_MODE:'off'}),changed:new Set(['OUTREACH_MODE']),saved:{},summary:live,configured:configured()});
  assert.match(sel.error,/Enter your name too/);
  const secret=view.settingsPlan({values:form({GMAIL_APP_PASSWORD:'abcdabcdabcdabcd'}),changed:new Set(),saved:{},summary:live,configured:configured()});
  assert.equal(secret.error,undefined);assert.equal(secret.writeSettings,false);assert.equal(secret.count,1);
  assert.match(view.settingsPlan({values:form(),changed:new Set(),saved:{},summary:live,configured:configured()}).error,/Nothing to save/);
  // A postal address on its own while none is saved goes as its own secret.
  const alone=view.settingsPlan({values:form({SENDER_POSTAL_ADDRESS:'PO Box 9'}),changed:new Set(['SENDER_POSTAL_ADDRESS']),saved:{},summary:live,configured:configured()});
  assert.equal(alone.error,undefined);assert.equal(alone.alone,true);
});

test('verification turned off stays off after a save from a new device; with no verifier saved, nothing is decided for it',()=>{
  const off={...live,capabilities:{...live.capabilities,verifier:{key:true,enabled:false,daily_limit:0}}};
  const v={};for(const f of view.FIELDS){const x=view.settingValue(f,{},off);if(x!=='')v[f.name]=x}
  const plan=view.settingsPlan({values:Object.entries({...v,SENDER_NAME:'Alex'}).map(([k,x])=>[F[k],x]),changed:new Set(['SENDER_NAME']),saved:{},summary:off,configured:configured()});
  assert.equal(plan.settings.EMAIL_VERIFY_DAILY_LIMIT,'0');assert.equal(plan.settings.EMAIL_VERIFICATION_ENABLED,'NO');
  const none={...live,capabilities:{...live.capabilities,verifier:{key:false,enabled:false,daily_limit:0}}};
  const w={};for(const f of view.FIELDS){const x=view.settingValue(f,{},none);if(x!=='')w[f.name]=x}
  const p2=view.settingsPlan({values:Object.entries({...w,SENDER_NAME:'Alex'}).map(([k,x])=>[F[k],x]),changed:new Set(['SENDER_NAME']),saved:{},summary:none,configured:configured()});
  assert.equal(p2.settings.EMAIL_VERIFY_DAILY_LIMIT,undefined);assert.equal(p2.settings.EMAIL_VERIFICATION_ENABLED,undefined);
});

// R2UX-3 (fix round 2): clearing a prefilled field restores its default, as the form promises ("Leave blank for 25 a day").
test('R2UX-3: a cleared field is removed from the saved settings, so its default applies (the check limit with its opt-in flag)',()=>{
  const s={...live,generated_at:new Date().toISOString(),capabilities:{...live.capabilities,verifier:{...live.capabilities.verifier,daily_limit:10}},sender:{...(live.sender||{}),form_queue_backlog:20,form_queue_backlog_set:true}};
  const saved=view.currentSettings({},'',s);
  assert.equal(saved.EMAIL_VERIFY_DAILY_LIMIT,'10');assert.equal(saved.FORM_QUEUE_BACKLOG,'20');
  const plan=view.settingsPlan({values:[[F.SENDER_NAME,'Alex']],changed:new Set(['SENDER_NAME','EMAIL_VERIFY_DAILY_LIMIT','FORM_QUEUE_BACKLOG']),
    cleared:new Set(['EMAIL_VERIFY_DAILY_LIMIT','FORM_QUEUE_BACKLOG']),saved,summary:s,configured:configured()});
  assert.equal(plan.error,undefined);
  assert.equal('EMAIL_VERIFY_DAILY_LIMIT' in plan.settings,false);assert.equal('EMAIL_VERIFICATION_ENABLED' in plan.settings,false,'the default opt-in (25, free credits only) applies');
  assert.equal('FORM_QUEUE_BACKLOG' in plan.settings,false,'twice the daily number again');
  // Not cleared: the live value is kept as before.
  const kept=view.settingsPlan({values:[[F.SENDER_NAME,'Alex']],changed:new Set(['SENDER_NAME']),saved,summary:s,configured:configured()});
  assert.equal(kept.settings.EMAIL_VERIFY_DAILY_LIMIT,'10');assert.equal(kept.settings.FORM_QUEUE_BACKLOG,'20');
  // And the engine then runs the documented default.
  assert.deepEqual((({enabled,dailyLimit})=>[enabled,dailyLimit])(loadConfig({VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',LINKFORGE_SETTINGS:JSON.stringify(plan.settings)},[]).verifier),[true,25]);
});
test('R2UX-3: the Settings form passes the fields the owner emptied to settingsPlan as cleared',async()=>{
  const {readFile}=await import('node:fs/promises');const src=await readFile(new URL('../../public/autopilot-view.js',import.meta.url),'utf8');
  const submit=src.slice(src.indexOf("if(ev.target.id!=='ap-connect-form')return;"));
  assert.match(submit,/const cleared=new Set\(/);assert.match(submit,/settingsPlan\(\{values,changed,cleared,/);
});

test('LINK_EXCHANGE: abc (proactive, opt-in), abc_replies (answers only, the default) and off, each saying honestly when an offer is made',()=>{
  const f=F.LINK_EXCHANGE,o=Object.fromEntries(f.options);
  assert.deepEqual(f.options.map(([v])=>v),['abc','abc_replies','off']);assert.equal(f.default,'abc_replies','answers only by default; proactive offers are an opt-in');
  assert.match(o.abc,/first pitches/i);assert.match(o.abc,/contact-form/i);assert.match(o.abc,/OTHER sites, never the site they link to/);
  assert.match(o.abc,/capped per site and page/i);assert.match(o.abc,/excessive link exchanges as a link scheme/i,'names the Google spam-policy reason for the caps');
  assert.match(o.abc_replies,/only when a publisher asks/i);assert.match(o.abc_replies,/draft/i);assert.doesNotMatch(o.abc_replies,/first pitch/i);
  // The engine publishes link_exchange ('abc' | 'abc_replies' | 'off') with exchange_scope; an older engine published 'abc' with its scope.
  const v=sender=>view.settingValue(f,{},{sender});
  assert.equal(v({link_exchange:'abc'}),'abc');assert.equal(v({link_exchange:'abc',exchange_scope:'replies'}),'abc_replies');
  assert.equal(v({link_exchange:'abc',exchange_scope:'pitches'}),'abc');assert.equal(v({link_exchange:'abc_pitches'}),'abc','the legacy value shows as abc');
  assert.equal(v({link_exchange:'abc_replies',exchange_scope:'replies'}),'abc_replies');
  assert.equal(v({link_exchange:'off',exchange_scope:'pitches'}),'off');assert.equal(v({}),'abc_replies');
  assert.equal(view.settingValue(f,{LINK_EXCHANGE:'abc_replies'},{sender:{link_exchange:'abc'}}),'abc_replies','this browser\'s own copy wins');
  assert.equal(view.settingValue(f,{LINK_EXCHANGE:'abc_pitches'},{sender:{link_exchange:'abc_replies'}}),'abc','a stored legacy abc_pitches is accepted and shows as abc');
  assert.match(view.settingsField(f,{s:{sender:{link_exchange:'abc',exchange_scope:'pitches'}}},h),/<option value="abc" selected/);
  assert.match(view.settingsField(f,{saved:{LINK_EXCHANGE:'abc_pitches'}},h),/<option value="abc" selected/);
  assert.match(view.settingsField(f,{s:{sender:{link_exchange:'abc_replies'}}},h),/<option value="abc_replies" selected/);
  // EXCHANGE_REPLIES=send goes out by itself only while proactive offers are on; otherwise the engine saves it as a draft.
  assert.match(Object.fromEntries(F.EXCHANGE_REPLIES.options).send,/goes out by itself while proactive offers are on \(the default\), a draft with/i);
});

test('the 3-way exchange note says when offers are made, from the live setting',()=>{
  const n=x=>Number(x||0).toLocaleString('en-US'),f={exchanges_offered:54,exchanges_accepted:0};
  const note=sender=>view.exchangeFunnel({funnel:f,sender},{escapeHTML,n});
  for(const s of [{link_exchange:'abc_replies'},{link_exchange:'abc',exchange_scope:'replies'},{link_exchange:'abc',exchange_proactive:false}]){
    assert.doesNotMatch(note(s),/First pitches and contact-form messages offer/,'no claim that pitches offer one while they do not');
    assert.match(note(s),/only when a publisher asks/i);
  }
  for(const s of [{link_exchange:'abc'},{link_exchange:'abc',exchange_scope:'pitches'},{link_exchange:'abc_pitches'},undefined]){
    assert.match(note(s),/First pitches and contact-form messages offer a return link/,JSON.stringify(s));assert.match(note(s),/capped per site and page/);
  }
  assert.match(note({link_exchange:'off'}),/New offers are off/);
});

test('W2-D1: the live LINK_EXCHANGE value follows sender.exchange_proactive (the engine\'s published flag)',()=>{
  const f=F.LINK_EXCHANGE,v=sender=>view.settingValue(f,{},{sender});
  assert.equal(v({link_exchange:'abc',exchange_proactive:true}),'abc');
  assert.equal(v({link_exchange:'abc',exchange_proactive:false}),'abc_replies');
  assert.equal(v({link_exchange:'abc_pitches',exchange_proactive:true}),'abc');
  assert.equal(v({link_exchange:'abc_replies',exchange_proactive:false}),'abc_replies');
  assert.equal(v({link_exchange:'off',exchange_proactive:true}),'off');
  const n=x=>Number(x||0).toLocaleString('en-US');
  assert.match(view.exchangeFunnel({funnel:{exchanges_offered:3},sender:{link_exchange:'abc',exchange_proactive:true}},{escapeHTML,n}),/First pitches and contact-form messages offer/);
  // ACQ-EX-2: the history's first_pitches_with_offer, over the last 7 days.
  const hist=[{date:'2026-11-27',first_pitches_with_offer:12},{date:'2026-12-02',first_pitches_with_offer:3},{date:'2026-12-03',first_pitches_with_offer:0}];
  assert.match(view.exchangeFunnel({funnel:{exchanges_offered:3},history:hist,sender:{link_exchange:'abc'}},{escapeHTML,n}),/First pitches with a return-link offer, last 7 days: 15/);
  assert.doesNotMatch(view.exchangeFunnel({funnel:{exchanges_offered:3},sender:{link_exchange:'abc'}},{escapeHTML,n}),/last 7 days/);
});

// Fix round 1 (dashboard): Settings keeps what the owner chose and never pins what the engine only derived or what another
// device changed since; credentials whose state GitHub did not report are not demanded; the Sending panel speaks about today;
// queued notes take focus; idle pipeline rows keep readable text. (Navigation and focus in a real browser: the Playwright check
// kept with the change, screenshots under the session's shots4/fix1.)
//  - R1UX-1 stable ids on every Settings control, refusals that name their field
//  - R1UX-2 the live value of a published setting wins once a cycle that started after this browser's save has published
//  - R1UX-4 a credential whose state is unknown is neither "needed" nor required
//  - R1UX-5 queued notes (Sites, Contact forms, Never contact) carry data-queued and tabindex, so focus lands on them
//  - R1UX-6 the configured outreach mode (not the one OUTREACH_HOLD forces off) and only a backlog the owner set are prefilled
//  - R1UX-7 the Sending panel and the hero use today's counts and name the cause when no check is left
//  - R1UX-9 idle pipeline rows are not faded below WCAG AA
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');
const {senderSummary,loadConfig,configuredOutreachMode}=await import('../../scripts/autopilot/run.mjs');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};
const F=Object.fromEntries(view.FIELDS.map(f=>[f.name,f]));

test('R1UX-1: every Settings control has a stable id, so a re-render keeps what the owner typed or chose',()=>{
  for(const f of view.FIELDS){const html=view.settingsField(f,{},h);assert.match(html,new RegExp(`<(?:input|select|textarea) [^>]*id="ap-f-${f.name}"`),f.name)}
});

test('R1UX-1: a refusal names the field it is about, so that field takes focus (nothing is rebuilt)',()=>{
  const sum={sender:{sender_name:true,per_site_names:0,postal_address:false},capabilities:{outreach_mode:'send'}};
  const configured={secrets:new Set(['LINKFORGE_SETTINGS'])};
  const r=view.settingsPlan({values:[[F.OUTREACH_MODE,'draft']],changed:new Set(['OUTREACH_MODE']),saved:{},summary:sum,configured});
  assert.match(r.error,/Enter your name too/);assert.equal(r.field,'SENDER_NAME');
  assert.equal(view.settingsPlan({values:[[F.REPLY_MODE,'draft']],changed:new Set(),saved:{},summary:sum,configured:{secrets:new Set()}}).field,'SENDER_NAME');
  const r2=view.settingsPlan({values:[[F.SENDER_NAME,'Alex']],changed:new Set(),saved:{},summary:{sender:{per_site_names:2}},configured});assert.equal(r2.field,'SENDER_NAMES');
  const r3=view.settingsPlan({values:[[F.SENDER_NAME,'Alex']],changed:new Set(),saved:{},summary:{sender:{postal_address:true}},configured});assert.equal(r3.field,'SENDER_POSTAL_ADDRESS');
});

test('R1UX-1: the in-place refresh restores dropdowns as well as typed fields (app.js)',async()=>{
  const app=await readFile(new URL('../../public/app.js',import.meta.url),'utf8');
  assert.match(app,/querySelectorAll\('input\[id\],textarea\[id\],select\[id\]'\)/);
  assert.match(app,/function defaultOf\(x\)\{return x\.tagName==='SELECT'\?/);
  const view=await readFile(new URL('../../public/autopilot-view.js',import.meta.url),'utf8');
  assert.doesNotMatch(view,/ui\.err='The Search Console field must be[^;]*;return reload\(\)/,'a client-side refusal never rebuilds the form');
  assert.doesNotMatch(view,/ui\.err=bad\[0\]\.name==='GMAIL_APP_PASSWORD'/);
});

test('R1UX-2: a stale copy in this browser never undoes a newer change from another device; one just saved here stands',()=>{
  const live={generated_at:'2026-12-08T12:00:00Z',duration_s:600,capabilities:{outreach_mode:'draft'},sender:{outreach_mode:'draft',outreach_daily_limit:5,reply_mode:'draft',sender_name:true}};
  const mine={OUTREACH_MODE:'send',OUTREACH_DAILY_LIMIT:'12',SENDER_NAME:'Alex'};
  // Saved last week, before the cycle that published the phone's change: the live values win; the name (never published) stays.
  const cur=view.currentSettings(mine,'2026-12-01T09:00:00Z',live);
  assert.equal(cur.OUTREACH_MODE,'draft');assert.equal(cur.OUTREACH_DAILY_LIMIT,'5');assert.equal(cur.SENDER_NAME,'Alex');
  assert.equal(view.settingValue(F.OUTREACH_MODE,cur,live),'draft');assert.equal(view.settingValue(F.OUTREACH_DAILY_LIMIT,cur,live),'5');
  // A copy from before saves were timed: the live value wins too.
  assert.equal(view.currentSettings(mine,'',live).OUTREACH_MODE,'draft');
  // Saved here after that cycle started: the next cycle has not read it yet, so this browser's copy stands.
  assert.equal(view.currentSettings(mine,'2026-12-08T11:55:00Z',live).OUTREACH_MODE,'send');
  // Changing only "When a publisher replies" now keeps the other device's drafts and limit.
  const plan=view.settingsPlan({values:[[F.SENDER_NAME,'Alex'],[F.REPLY_MODE,'send'],[F.OUTREACH_MODE,view.settingValue(F.OUTREACH_MODE,cur,live)],[F.OUTREACH_DAILY_LIMIT,view.settingValue(F.OUTREACH_DAILY_LIMIT,cur,live)]],
    changed:new Set(['REPLY_MODE']),saved:cur,summary:live,configured:{secrets:new Set(['LINKFORGE_SETTINGS'])}});
  assert.equal(plan.settings.OUTREACH_MODE,'draft');assert.equal(plan.settings.OUTREACH_DAILY_LIMIT,'5');
});

test('R1UX-4: while GitHub has not said which secrets exist, credentials are neither "needed" nor required',()=>{
  for(const k of ['DATAFORSEO_LOGIN','DATAFORSEO_PASSWORD','GMAIL_ADDRESS','GMAIL_APP_PASSWORD']){
    const known=view.settingsField(F[k],{done:false},h),unknown=view.settingsField(F[k],{done:false,unknown:true},h);
    if(F[k].required)assert.match(known,/ required>/,k);
    assert.doesNotMatch(unknown,/ required>|ap-badge-need/,k);assert.match(unknown,/not checked: GitHub did not answer/,k);
  }
  // A setting (not a credential) still asks for what it needs.
  assert.match(view.settingsField(F.SENDER_NAME,{unknown:true,s:{sender:{sender_name:false}}},h),/ required>/);
});

test('R1UX-6: the outreach mode OUTREACH_HOLD forced off is never prefilled; the configured one is, and the field says it is held',()=>{
  const held={capabilities:{outreach_mode:'off'},sender:{hold:true,outreach_mode:'send',reply_mode:'draft'}};
  assert.equal(view.settingValue(F.OUTREACH_MODE,{},held),'send');assert.match(view.settingsField(F.OUTREACH_MODE,{s:held},h),/Held by OUTREACH_HOLD/);
  // An older summary under the hold (no configured mode published): never the forced 'off', the safe default instead.
  assert.equal(view.settingValue(F.OUTREACH_MODE,{},{capabilities:{outreach_mode:'off'},sender:{hold:true}}),'draft');
  // The engine publishes the configured mode and the hold.
  const env={OUTREACH_HOLD:'YES',LINKFORGE_HELD_OUTREACH_MODE:'send',LINKFORGE_SETTINGS:JSON.stringify({OUTREACH_MODE:'off'}),GMAIL_ADDRESS:'a@b.example',GMAIL_APP_PASSWORD:'x'.repeat(16)};
  assert.equal(configuredOutreachMode(env),'send');
  const s=senderSummary(loadConfig(env,[]),{hold:true,configuredMode:configuredOutreachMode(env)});assert.equal(s.outreach_mode,'send');assert.equal(s.hold,true);
  assert.equal(configuredOutreachMode({LINKFORGE_SETTINGS:JSON.stringify({OUTREACH_MODE:'draft'})}),'draft');
  assert.equal(configuredOutreachMode({OUTREACH_HOLD:'YES',OUTREACH_MODE:'send'}),'send','the repository variable when no setting was saved');
});

test('R1UX-6: a backlog the engine only derived (twice the daily number) is never prefilled or saved as the owner\'s',()=>{
  const derived=senderSummary(loadConfig({},[]));assert.equal(derived.form_queue_backlog,10);assert.equal(derived.form_queue_backlog_set,false);
  const set=senderSummary(loadConfig({LINKFORGE_SETTINGS:JSON.stringify({FORM_QUEUE_BACKLOG:'7'})},[]));assert.equal(set.form_queue_backlog_set,true);
  const s={generated_at:'2026-12-08T12:00:00Z',sender:derived};
  assert.equal(view.settingValue(F.FORM_QUEUE_BACKLOG,{},s),'');assert.match(view.settingsField(F.FORM_QUEUE_BACKLOG,{s},h),/placeholder="2 × per day \(default\)"/);
  assert.equal(view.currentSettings({FORM_QUEUE_BACKLOG:'10',FORM_QUEUE_DAILY:'5'},'2026-12-01T00:00:00Z',s).FORM_QUEUE_BACKLOG,undefined,'an old prefilled copy is dropped');
  assert.equal(view.settingValue(F.FORM_QUEUE_BACKLOG,{},{sender:set}),'7');
});

// ---- R1UX-7 ----
const GEN='2026-12-01T19:28:00Z';
function summary(verifier={},outreach={}){
  return {generated_at:GEN,stages:{outreach:{ok:true}},attention:[],history:[],funnel:{ready:44},sender:{saturday:true},
    capabilities:{outreach_mode:'send',daily_send_cap:12,verifier:{ready:true,key:true,enabled:true,providers:['verifalia'],daily_limit:25,used_today:25,hunter_daily_limit:0,hunter_used_today:0,
      balance:{provider:'verifalia',free_credits:0,checked_at:GEN},...verifier}},
    outreach:{mode:'send',ready:44,verified_ready:0,sendable_now:18,to_verify:18,retry_later:26,held_permanent:0,sent_today:9,cap_today:12,next_send_at:'2026-12-02T13:00:00Z',sending_now:false,...outreach}};
}
test('R1UX-7: after 00:00 UTC, before the next cycle publishes, the Sending panel shows today\'s counts, not yesterday\'s',()=>{
  const now=Date.parse('2026-12-02T07:30:00Z'),s=summary();
  const c=view.capacityToday(s,{now});assert.deepEqual([c.sameDay,c.sent,c.used,c.creditsLeft],[false,0,0,25]);
  const html=view.sendingPanel(s,h,{now});
  assert.match(html,/Sent today<\/span><strong>0 \/ 12/);assert.match(html,/Verification credits today<\/span><strong>0 \/ 25/);
  assert.doesNotMatch(html,/Used up: more after midnight UTC|9 \/ 12|25 \/ 25/);
});
test('R1UX-7: when Verifalia\'s free credits run out before the daily limit, every place says so (not "the checks are used")',()=>{
  const now=Date.parse('2026-12-01T21:00:00Z'),s=summary({used_today:10},{next_send_at:GEN});
  const c=view.capacityToday(s,{now});assert.equal(c.cause,'free_credits');assert.equal(c.freeOut,true);
  const html=view.sendingPanel(s,h,{now});
  assert.match(html,/Verification credits today<\/span><strong>10 \/ 25/);assert.match(html,/Verifalia&#39;s free credits for today are used up/);
  assert.match(html,/class="ap-meter warn"><div class="ap-meter-top"><span>Verification credits today/);
  const hero=view.heroStatus(s,{now});const next=hero.facts.find(f=>f.k==='next');
  assert.match(next.note,/Verifalia's free credits for today are used up \(10 of 25 checks made\)/);assert.doesNotMatch(next.note,/Today's 25 checks are used/);
  // The daily limit used: the old words.
  assert.match(view.heroStatus(summary({},{next_send_at:GEN}),{now}).facts.find(f=>f.k==='next').note,/Today's 25 checks are used/);
});

test('R1UX-5: queued notes (Sites, Contact forms, Never contact) can take focus: tabindex and the mark\'s key',()=>{
  const SITE='gearuptofit.com',q={x:{site:SITE,a:'pause_site',at:'2026-12-01T10:00:00Z'},at:'2026-12-01T10:00:00Z',sent:true};
  const sites=view.sitesPanel([{domain:SITE,eligible:5,sent:1,replies:0,paused:false,queued:q}],h,{vaultOpen:false,token:true});
  // Each note has a stable id too, so the page's in-place refresh keeps focus on it (R2UX-2).
  assert.match(sites,new RegExp(`<span class="st-queued" role="status" tabindex="-1" id="stq-site_${SITE.replace('.','_')}" data-queued="site:${SITE}"`));
  const p={id:'p1',status:'form_ready',domain:'pub.example',site:SITE,page_url:'https://pub.example/x',title:'X',form_message:{subject:'s',body:'b',at:'2026-12-01T09:00:00Z',form_url:'https://pub.example/contact'}};
  const forms=view.formsPanel([p],h,{},{'form:p1':{x:{id:'p1',a:'form_sent',at:'2026-12-01T10:00:00Z'},at:'2026-12-01T10:00:00Z',sent:true}},{token:true});
  assert.match(forms,/<small class="st-queued" tabindex="-1" id="apfq-p1" data-queued="form:p1">/);
  const skip=view.skipControl({id:'p2',status:'ready',domain:'pub2.example'},{'skip:p2':{x:{id:'p2',a:'skip',at:'2026-12-01T10:00:00Z'},at:'2026-12-01T10:00:00Z',sent:true}},h);
  assert.match(skip,/<small class="st-queued" tabindex="-1" id="skq-p2" data-queued="skip:p2">/);
  // The key each note carries is the key the tap is kept under (focusQueued finds it).
  assert.equal(view.pendingKey({site:SITE,a:'pause_site'}),'site:'+SITE);assert.equal(view.pendingKey({id:'p1',a:'form_sent'}),'form:p1');assert.equal(view.pendingKey({id:'p2',a:'skip'}),'skip:p2');
});

test('R1UX-9: idle pipeline rows are not faded: no opacity on their text, which keeps var(--muted)',async()=>{
  const CSS=await readFile(new URL('../../public/styles.css',import.meta.url),'utf8');
  assert.doesNotMatch(CSS,/\.pg-idle\{[^}]*opacity/);
  assert.match(CSS,/\.pg-sources li\.pg-idle \.pg-src-top strong,\.pg-sources li\.pg-idle \.pg-src-n\{color:var\(--muted\)\}/);
});

test('R1UX-3, R1UX-8: Setup buttons keep their ids across a refresh; goto-tab scrolls to the pane itself, clear of the sticky tab bar',async()=>{
  const s={setup:[{key:'GSC_SERVICE_ACCOUNT_JSON',label:'Search Console',done:false,required:false,unlocks:'x'},{key:'LINKFORGE_DATA_KEY',label:'Vault key',done:false,required:true,unlocks:'y'}]};
  const html=view.setupPanel(s,h);assert.match(html,/id="ap-setup-go-GSC_SERVICE_ACCOUNT_JSON"/);assert.match(html,/id="ap-setup-go-unlock"/);
  const src=await readFile(new URL('../../public/autopilot-view.js',import.meta.url),'utf8'),CSS=await readFile(new URL('../../public/styles.css',import.meta.url),'utf8');
  assert.match(src,/f\.matches\?\.\(':disabled'\)\|\|!!f\.closest\?\.\('fieldset'\)\?\.disabled/,'a field in the locked step counts as disabled');
  assert.doesNotMatch(src,/document\.querySelector\('\.ap-tabs'\)\?\.scrollIntoView/);assert.match(CSS,/\.ap-pane\{scroll-margin-top:80px\}/);
});

test('R4R1-E2E-3: a fee request whose automatic answer only waits (credits, business hours) is not on the owner\'s list; a week on it is',()=>{
  // (Relative to the real clock: needsOwner reads it.)
  const now=Date.now(),iso=t=>new Date(t).toISOString(),reply={type:'reply',at:iso(now-30*60e3),message_id:'<r1@pub.example>',sentiment:'neutral',condition:'paid'};
  const p={id:'a',domain:'pub.example',site:'gearuptofit.com',needs_owner:true,condition:'paid',awaiting_us:true,last_reply_at:reply.at,history:[reply],
    answer_due:{for:'<r1@pub.example>',since:iso(now-29*60e3),until:iso(now+7*864e5-30*60e3),reason:'verification_credits'}};
  assert.equal(view.answerDue(p,now),true);assert.equal(view.needsOwner(p),false);
  const todo=view.todoItems({generated_at:iso(now-20*60e3),funnel:{needs_owner:0,awaiting_reply:0},attention:[]},{prospects:[p],now});
  assert.ok(!todo.items.some(x=>x.key==='decided:a'),'no "said yes, with a condition" or "replied" card');
  // A newer reply, or the wait over: the owner's again.
  assert.equal(view.answerDue({...p,history:[reply,{...reply,message_id:'<r2@pub.example>'}]},now),false);
  assert.equal(view.answerDue(p,now+8*864e5),false);
});

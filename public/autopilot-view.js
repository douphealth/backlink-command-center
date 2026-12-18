/**
 * Autopilot view: reads the engine's public summary (/data/autopilot.json) and,
 * once unlocked with LINKFORGE_DATA_KEY, decrypts prospect details from
 * /data/vault.json entirely in this browser. The key never leaves the device.
 */
import {fetchData} from './data-source.js';
import * as control from './github-control.js';
import {createKeystore} from './keystore.js';
import {fetchBox,openVault} from './vault-open.js';
import {createRecovery,browserLocal} from './vault-recovery.js';
import {recoveryQueue} from './recovery-queue.js';
const REPO='https://github.com/'+control.REPO;
// The vault key as non-extractable keys, never as text in browser storage (DASH-P6, keystore.js).
const vaultKey=createKeystore();
// Automatic unlock for the repository owner (vault-recovery.js): started by itself once per page load in a browser, never in
// Node (tests switch it on with setRecovery). A pasted key stays the manual fallback.
const IN_BROWSER=typeof process==='undefined'||!globalThis.process?.versions?.node;
let recovery=createRecovery({api:control.api,hasToken:()=>!!control.token.get(),keystore:vaultKey,fetchBox,openVault,local:browserLocal(),
  onChange:()=>{if(reloadView)Promise.resolve(reloadView({soft:true})).catch(()=>{})}}),autoRecovery=IN_BROWSER,autoTried=false;
/** Tests: a recovery controller with injected GitHub, store and clock, and whether it starts by itself. */
export function setRecovery(r,{auto=false}={}){recovery=r;autoRecovery=auto;autoTried=false}
/** The recovery line shown with the unlock form: what is happening, and what the owner can do. */
export function recoveryLine(st,{e,busy=false,hasToken=true}={}){
  const s=st?.state||'idle',msg=st?.message||'';
  const btn=label=>`<button type="button" class="outline-btn" id="ap-recover-${label==='Retry'?'retry':'go'}" data-ap="recover">${label}</button>`;
  if(s==='authenticating'||s==='recovering'||busy)return `<p class="ap-recovery ap-recovery-busy" role="status" aria-live="polite">${e(msg||'Recovering secure access…')}</p>`;
  if(s==='unlocked')return `<p class="ap-recovery ap-recovery-ok" role="status">${e(msg)}</p>`;
  if(s==='auth_required')return `<p class="ap-recovery ap-recovery-warn" role="status">${e(msg)} <button type="button" class="linklike" data-ap="open-connect" data-field="token">Open ⚙ Settings</button> · or paste the vault key below.</p>`;
  if(s==='not_owner')return `<p class="ap-recovery ap-recovery-warn" role="status">${e(msg)} Paste the vault key below instead.</p>`;
  if(s==='failed')return `<p class="ap-recovery ap-recovery-warn" role="alert">Recovery failed: ${e(msg)} ${btn('Retry')} or paste the vault key below.</p>`;
  return hasToken?`<p class="ap-recovery">You are the owner? ${btn('Unlock automatically')} GitHub encrypts the vault key for this browser only; or paste it below.</p>`
    :`<p class="ap-recovery">Unlock automatically: save your GitHub control token once on this device. <button type="button" class="outline-btn" data-ap="open-connect" data-field="token">Open ⚙ Settings</button> Or paste the vault key below.</p>`;
}
// One-click unlock link: https://…pages.dev/#key=YOUR_KEY (hash is never sent to the server); kept like an unlock.
if(location.hash.startsWith('#key=')){vaultKey.unlock(decodeURIComponent(location.hash.slice(5))).catch(()=>{});history.replaceState(null,'',location.pathname+'#autopilot')}

/**
 * Fetch and open the vault off the main thread (DASH-P5): a module worker gets the key's PBKDF2 CryptoKey by postMessage (never
 * the text), keeps nothing, and answers with only what the page reads (vault-worker.js loadView). Without module workers, or if
 * one fails to start, the same reader runs here. The worker is terminated after each open.
 */
function readVault(keys,skipSealed='',expectedSha256=''){
  // The page's own fallback fetches the file while the worker module (its projection, vault-worker.js) loads: never preloaded.
  const here=()=>Promise.all([fetchBox(undefined,{expectedSha256}),import('./vault-worker.js')]).then(([box,w])=>w.openView(box,keys,skipSealed)).catch(()=>({box:false}));
  if(typeof Worker!=='function')return here();
  return new Promise(res=>{let w;try{w=new Worker('/vault-worker.js',{type:'module'})}catch{return res(here())}
    w.onmessage=e=>{w.terminate();res(e.data&&typeof e.data==='object'?e.data:{box:false})};
    w.onerror=e=>{e?.preventDefault?.();w.terminate();res(here())};
    w.postMessage({key:{base:keys.base},skipSealed,expectedSha256})});
}
// Revalidated, not re-downloaded (DASH-P7): an unchanged file is a 304. One retry on network failure, then a clear error the view can explain (instead of a raw "Failed to fetch").
// The summary comes from GitHub's copy on main when this is the production site (data-source.js: data-only commits no longer
// redeploy Pages), else the deployed copy; which one answered is kept on the object (not enumerable) for the freshness line.
const fetchJson=async url=>{
  for(let attempt=0;;attempt++){
    try{const d=await fetchData(String(url).replace(/^\/data\//,''));if(!d)return null;
      try{Object.defineProperty(d.json,'_source',{value:d.source,enumerable:false})}catch{}return d.json}
    catch(err){if(attempt>=1){const e=Error('offline');e.offline=true;throw e}await new Promise(r=>setTimeout(r,1200))}
  }
};
const LIVE='https://backlink-command-center.pages.dev/#autopilot';
function offlineCard(h){
  const local=!/\.pages\.dev$/.test(location.hostname);
  return h.intro('autopilot','')+`<div class="alert-warning ap-missing"><strong>This page can't reach its server right now.</strong> ${local?`You're on a local or preview copy (<code>${h.escapeHTML(location.host)}</code>) that is no longer running. Open the live dashboard instead: <a href="${LIVE}">backlink-command-center.pages.dev</a>.`:'Check your internet connection, then reload the page. Nothing you saved has been lost.'}</div>`;
}
/** A panel whose heading can take focus by a stable id (jumps and "Open Sending" move focus there: DASH-8). */
const headed=(html,id)=>String(html).replace(/<h2(?=[\s>])/,`<h2 id="${id}" tabindex="-1"`);
/** A table that becomes cards on a phone (.ap-stack, styles.css) instead of scrolling sideways: each cell is labelled with its column (DASH-M3). */
const stacked=(h,heads,rows)=>`<div class="ap-stack">${h.table(heads,rows.map(r=>{let i=0;return String(r).replace(/<td(?=[\s>])/g,()=>`<td data-th="${h.escapeHTML(heads[i++]??'')}"`)}))}</div>`;
const ago=t=>{if(!t)return 'never';const m=Math.round((Date.now()-Date.parse(t))/60000);return m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago'};

// Every status the engine sets (outreach.mjs, owner-actions.mjs, forms.mjs), live conversations first; retired ones last (DASH-6).
export const STATUS_ORDER=['positive','won','lost','replied','followed_up','sent','delivery_uncertain','drafted','ready','form_ready','form_submitted','contact_form','no_contact','contact_unverifiable','already_linked','form_expired','declined','bounced','skipped_duplicate','form_skipped','owner_skipped','stale_asset','rejected'];
const ui={filter:'active',blFilter:'all',q:'',vault:null,error:'',control:null,configured:null,tokenError:'',showConnect:false,msg:'',err:'',busy:'',settleUntil:0,open:{}};
let reloadView=null,pollTimer=null;
/** GitHub says the workflow is disabled (■ Stop): nothing may switch it back on but ▶ Run. */
const isStopped=()=>!!ui.control&&!ui.control.error&&ui.control.enabled===false;
export const FIELDS=[
  {name:'DATAFORSEO_LOGIN',label:'DataForSEO login (email)',type:'email',kind:'secret',required:true,help:'DataForSEO dashboard → API Access',link:'https://app.dataforseo.com/api-access'},
  {name:'DATAFORSEO_PASSWORD',label:'DataForSEO API password',type:'password',kind:'secret',required:true,help:'The API password, not your website login'},
  {name:'GMAIL_ADDRESS',label:'Gmail address that sends outreach',type:'email',kind:'secret',required:true},
  {name:'GMAIL_APP_PASSWORD',label:'Gmail app password (16 letters)',type:'password',kind:'secret',required:true,help:'Create one at myaccount.google.com/apppasswords (needs 2-Step Verification)',link:'https://myaccount.google.com/apppasswords'},
  {name:'SENDER_NAME',label:'Your name in emails',type:'text',kind:'setting',required:true,help:'Your own name, e.g. Alex Papas (not a site name: every site sends from this one address)'},
  {name:'SENDER_NAMES',label:'Sign-off per site (optional)',type:'textarea',kind:'setting',placeholder:'gearuptofit.com = Alex from GearUpToFit',help:'One per line, e.g. gearuptofit.com = Alex from GearUpToFit. Sites not listed use the name above'},
  {name:'SENDER_POSTAL_ADDRESS',label:'Postal address for the email footer',type:'text',kind:'setting',help:'A P.O. box or mailbox service works. Identifies the sender, as commercial-email rules such as CAN-SPAM expect'},
  {name:'OUTREACH_MODE',label:'Outreach mode',type:'select',kind:'setting',default:'draft',options:[['send','Hands-free: send pitches + 1 follow-up automatically'],['draft','Safe: write pitches into Gmail Drafts'],['off','Research only']]},
  {name:'OUTREACH_DAILY_LIMIT',label:'Max new pitches per day',type:'number',kind:'setting',help:'Starts at 5/day and ramps up by 2/day to this limit'},
  {name:'REPLY_MODE',label:'When a publisher replies',type:'select',kind:'setting',default:'send',options:[['send','Answer automatically when every check passes; a draft for the rest (recommended)'],['draft','Write every answer into Gmail Drafts for me'],['off','Only alert me']]},
  // Link exchanges are retired as an acquisition strategy (Dec 2026 audit): the engine never proposes one, whatever is saved.
  {name:'LINK_EXCHANGE',label:'3-way link exchanges (retired)',type:'select',kind:'setting',default:'abc_replies',options:[['abc_replies','Retired: never offered in pitches, form messages or answers; deals a publisher accepted earlier are still tracked and honoured'],
    ['off','Off: also stop tracking deals made earlier']]},
  {name:'EXCHANGE_REPLIES',label:'A yes to an exchange offered before the retirement',type:'select',kind:'setting',default:'draft',options:[['draft','Save its confirmation as a Gmail draft for me to send'],['off','Do nothing: show it to me']]},
  {name:'EXCHANGE_PER_SITE_MONTH',label:'Exchange links per partner site per month',type:'number',kind:'setting',min:0,max:20,placeholder:'6 (default)',help:'Caps how many return links any one of your sites gives out, so no site looks like a link farm'},
  {name:'SATURDAY_SENDS',label:'Saturday morning sending',type:'select',kind:'setting',default:'YES',options:[['YES','Yes: also send Saturday mornings (recipient\'s time)'],['NO','Weekdays only']]},
  {name:'LIST_UNSUBSCRIBE_HEADER',label:'Bulk-mail unsubscribe header',type:'select',kind:'setting',default:'off',options:[['off','Off: plain 1-to-1 email (each email still says one reply stops all email)'],['on','On: add the List-Unsubscribe header']]},
  {name:'FORM_QUEUE_DAILY',label:'Contact-form messages prepared per day',type:'number',kind:'setting',min:0,max:20,placeholder:'5 (default)',help:'For publishers with only a contact form: a ready-to-paste message appears on the dashboard. Never submitted automatically'},
  {name:'FORM_QUEUE_BACKLOG',label:'Contact-form messages waiting at most',type:'number',kind:'setting',min:1,max:40,placeholder:'2 × per day (default)',help:'Each prepared message uses up that publisher for 90 days, so no new ones are prepared while this many wait for you. Mark them sent or skipped to make room'},
  {name:'OUTREACH_DACH',label:'Germany, Austria, Switzerland',type:'select',kind:'setting',default:'NO',options:[['NO','Do not email publishers there (they need prior consent)'],['YES','Email them too (I have checked the rules)']]},
  {name:'OUTREACH_CATCH_ALL',label:'Catch-all mail servers',type:'select',kind:'setting',default:'off',options:[['off','Never email an address no checker can confirm (safest)'],['published','Email the address a publisher lists on its own site, a few a day']],help:'Some mail servers accept every address, so no checker can prove the inbox exists. With this on, only an address at the publisher\'s own domain, found on its own site, is emailed; any bounce from one pauses it for 30 days'},
  {name:'OUTREACH_CATCH_ALL_DAILY',label:'Catch-all emails per day',type:'number',kind:'setting',min:1,max:10,placeholder:'3 (default)',help:'Counted within the daily email limit, never on top of it'},
  {name:'ANTHROPIC_API_KEY',label:'Anthropic API key (optional)',type:'password',kind:'secret',help:'Claude writes a unique pitch for every page'},
  {name:'GROQ_API_KEY',label:'Groq API key (optional, free AI pitch writer)',type:'password',kind:'secret',help:'Free plan, no card. Used to write each pitch when no Anthropic key is set. console.groq.com → API Keys',link:'https://console.groq.com/keys'},
  {name:'GEMINI_API_KEY',label:'Gemini API key (optional, free AI pitch writer)',type:'password',kind:'secret',help:'Free plan from Google AI Studio. Used when no Anthropic key is set, after Groq if both are saved',link:'https://aistudio.google.com/apikey'},
  {name:'VERIFALIA_USERNAME',label:'Verifalia username (needed to send)',type:'text',kind:'secret',help:'Free plan: 25 credits every day, so 25 inbox checks a day (a Standard check costs 1 credit). Create a dedicated user in the Verifalia client area',link:'https://verifalia.com/sign-up'},
  {name:'VERIFALIA_PASSWORD',label:'Verifalia password',type:'password',kind:'secret',help:'Only free daily credits are used, so verification never costs money'},
  {name:'EMAIL_VERIFY_DAILY_LIMIT',label:'Mailbox checks per day',type:'number',kind:'setting',min:0,max:100,placeholder:'25 (default)',help:'Leave blank for 25 a day (Verifalia\'s free daily credits, Standard checks, free credits only). 0 turns verification, and so sending, off'},
  {name:'GSC_SERVICE_ACCOUNT_JSON',label:'Google access for Search Console + Analytics (sign-in or service-account JSON)',type:'textarea',kind:'secret',help:'Easiest: open Connect Google and sign in once. It gives read-only Search Console and GA4 access for every site your Google account can see, and saves this field for you. Or use a service account: enable the Google Search Console API (for GA4 also the Google Analytics Data API and Admin API), create a JSON key, add its client_email in each Search Console property → Settings → Users and permissions and in each GA4 property as a Viewer, then paste the whole JSON here. Unlocks the Google index monitor, clicks tracking, sitemaps and observed Google Analytics data',link:'/google-connect'},
  {name:'BING_WEBMASTER_API_KEY',label:'Bing Webmaster Tools API key',type:'password',kind:'secret',help:'Bing Webmaster Tools → Add site → Import from Google Search Console (verifies all your sites at once), or add and verify each https://domain/. Then Settings → API access → API key → Generate, and paste it here. New and changed pages are submitted to Bing daily',link:'https://www.bing.com/webmasters'},
  {name:'WEBCLAW_API_KEY',label:'Webclaw API key (search, preferred)',type:'password',kind:'secret',help:'Runs prospect searches first, within WEBCLAW_MONTHLY_CREDITS a month (default 4,000 credits, counted at 10 a search). Only our own search keywords are sent',link:'https://webclaw.io/dashboard'},
  {name:'BRAVE_SEARCH_API_KEY',label:'Brave Search API key (optional fallback search)',type:'password',kind:'secret',help:'Used only when neither Webclaw nor DataForSEO can run a search. Capped at 900 requests a month',link:'https://brave.com/search/api/'},
  {name:'HUNTER_API_KEY',label:'Hunter API key (optional second opinion)',type:'password',kind:'secret',help:'Used within its own daily budget below: as a second opinion when Verifalia cannot decide (unknown, not catch-all), and as the fallback when Verifalia\'s free credits for the day are used up (most weekdays). Size the budget for both. hunter.io → API keys',link:'https://hunter.io/api-keys'},
  {name:'HUNTER_DAILY_LIMIT',label:'Hunter checks per day',type:'number',kind:'setting',min:0,max:50,placeholder:'0 (off)',help:'Check your Hunter plan\'s free monthly quota first; about quota / 30'},
];
/**
 * A Webclaw key that cannot be right ('' when it may be): one word of 10 to 512 printable ASCII characters (an HTTP header can carry
 * nothing else; the engine refuses the same, WEBCLAW_KEY_CHARS), as copied from the Webclaw dashboard; a
 * pasted "Bearer " prefix is allowed (it is stripped before saving). No prefix check: the sources disagree on wc_ or wc-. Never a
 * GitHub token or a vault key (48 hex characters, what "Copy vault key" puts on the clipboard): the field is a password field, so
 * a wrong paste is invisible, and the engine would send it to Webclaw in every request (it refuses the same, NOT_A_WEBCLAW_KEY).
 */
export function apiKeyProblem(name,v){if(name!=='WEBCLAW_API_KEY')return '';const k=String(v||'').trim().replace(/^bearer\s+/i,'');
  if(/^(?:github_pat_|gh[opsur]_|[0-9a-f]{48}$)/i.test(k))return 'That is a vault key or a GitHub token, not a Webclaw key. Nothing was saved.';
  // An invisible character, a typographic dash or quote copied with the key: no HTTP request can carry it (the engine refuses it too).
  if(/[^\x20-\x7e\s]/.test(k))return 'That Webclaw API key holds a character no API key has (an invisible character, or a typographic dash or quote copied with it). Copy it again from your Webclaw dashboard. Nothing was saved.';
  return /\s/.test(k)||k.length<10||k.length>512?'That Webclaw API key does not look right (one word with no spaces, as copied from your Webclaw dashboard). Nothing was saved.':''}
/**
 * Why a secret field's value must not be saved ('' when it may be): this device's vault key or GitHub control token pasted into
 * a provider's field would go to that provider (the vault key opens every prospect, address and conversation in the published
 * vault), then the field's own check (apiKeyProblem). The message never repeats the value.
 */
export function secretProblem(f,v,{vaultKey='',token=''}={}){
  if(f?.kind!=='secret')return '';
  const x=String(v||'').trim(),bare=x.replace(/^bearer\s+/i,'').trim(),own=[vaultKey,token].map(k=>String(k||'').trim()).filter(k=>k.length>=8);
  if(own.some(k=>k===x||k===bare))return `That is your ${String(vaultKey||'').trim()===x||String(vaultKey||'').trim()===bare?'vault key':'GitHub control token'}, not a ${f.label}. Nothing was saved.`;
  return apiKeyProblem(f.name,v);
}
/**
 * Which of these values is this device's vault key ('' when none): compared by HMAC with the stored key (DASH-P6), the value
 * as pasted and without a "Bearer " prefix, so secretProblem can refuse it by name.
 */
export async function ownVaultKey(values){
  for(const v of values){const x=String(v||'').trim();for(const c of [x,x.replace(/^bearer\s+/i,'').trim()])if(await vaultKey.matches(c))return c}
  return '';
}
const REENTER='This browser keeps the vault key only in a form that cannot be read back. Press Lock, then unlock with the key once: Copy vault key works again until the page is reloaded.';
// Settings travel as one encrypted secret (no Variables permission needed); this browser remembers them for display.
const local=(k,fallback)=>({get:()=>{try{return JSON.parse(localStorage.getItem(k))??fallback}catch{return fallback}},set:v=>{try{localStorage.setItem(k,JSON.stringify(v))}catch{}}});
const savedSettings=local('linkforge-settings',{});
// When this browser last saved Settings (R1UX-2): its own copy stands only until a cycle that started after that has published.
const savedSettingsAt=local('linkforge-settings-at','');
const TAB=local('linkforge-ap-tab','overview');
const AP_TABS=['overview','pages','index','prospects','sites','learning','recover'];
let workspaceMode=false,paneFactories=new Map();
const primaryTab=k=>workspaceMode&&['pages','index'].includes(k)?'sites':k;
export function mountWorkspacePane(el,factories){if(!el||el.dataset.apDeferred!=='1')return false;const build=factories.get(el.dataset.apPane);if(!build)return false;el.innerHTML=build();delete el.dataset.apDeferred;return true}
export const currentApTab=()=>AP_TABS.includes(TAB.get())?TAB.get():'overview';
/** Show one Autopilot section: the tab bar, the panes and the sidebar all follow. Works before the page is rendered too. */
export function showApTab(k){
  if(!AP_TABS.includes(k))return;TAB.set(k);
  document.querySelectorAll('[data-ap-tab]').forEach(x=>{const on=x.dataset.apTab===primaryTab(k);x.classList.toggle('active',on);x.setAttribute('aria-selected',String(on));if(workspaceMode&&on)x.setAttribute('aria-controls','ap-pane-'+k)});
  document.querySelectorAll('[data-ap-pane]').forEach(x=>{const on=x.dataset.apPane===k;if(on&&mountWorkspacePane(x,paneFactories)){x.querySelectorAll?.('[data-w]').forEach(el=>{el.style.width=el.dataset.w+'%'});x.querySelectorAll?.('[data-l]').forEach(el=>{el.style.left=el.dataset.l+'%'})}x.classList.toggle('hidden',!on)});
  document.querySelectorAll('.hero[data-tab]').forEach(x=>{x.dataset.tab=k});
  document.querySelectorAll('.nav-link[data-tab]').forEach(x=>x.classList.toggle('active',x.dataset.tab===primaryTab(k)&&!!document.querySelector('[data-ap-pane]')));
  revealTab();
  // The quotes on Today can be measured only once their pane shows (a render while another tab was open could not: R6UI-1).
  if(k==='overview')fitQuotes();
}
/**
 * On a phone the tab strip scrolls sideways, so the tab shown is scrolled into it (DASH-M1), after a tap and after every render
 * (a refresh rebuilds the strip at its start). Only the strip scrolls, never the page.
 */
function revealTab(){
  const bar=document.querySelector('.ap-tabs'),t=bar?.querySelector?.('.ap-tab.active');if(!t||typeof bar.getBoundingClientRect!=='function')return;
  const b=bar.getBoundingClientRect(),r=t.getBoundingClientRect();
  if(r.left<b.left)bar.scrollLeft-=b.left-r.left+8;else if(r.right>b.right)bar.scrollLeft+=r.right-b.right+8;
}
/** After a render: a fresh strip starts scrolled to its start, where the first tab already shows, so only a later tab is
 *  checked, and by an IntersectionObserver: the browser reports where the tab is as part of its next frame, so the render
 *  never forces a layout of its own, and the strip is scrolled only when the tab is in fact cut off. */
let revealIO=null;
function revealAfterRender(){
  const bar=document.querySelector('.ap-tabs'),t=bar?.querySelector?.('.ap-tab.active');if(!t||t===bar.querySelector('.ap-tab'))return;
  if(typeof IntersectionObserver!=='function')return revealTab();
  revealIO?.disconnect();
  revealIO=new IntersectionObserver(([e])=>{revealIO?.disconnect();revealIO=null;const b=e?.rootBounds,r=e?.boundingClientRect;if(!b||e.intersectionRatio>=.99)return;
    if(r.left<b.left)bar.scrollLeft-=b.left-r.left+8;else if(r.right>b.right)bar.scrollLeft+=r.right-b.right+8},{root:bar,threshold:[0,1]});
  revealIO.observe(t);
}
const navCount=(id,v,warn=false)=>{const x=document.getElementById(id);if(x){x.textContent=v==null?'—':Number(v).toLocaleString('en-US');x.classList.toggle('warn',!!(warn&&v))}};
const vaultResetAt=local('linkforge-vault-reset-at','');
// The live GitHub workflow state is an optional extra: the status itself comes from the published summary. A read is reused for
// 20 s, and after a rate-limit answer nothing is asked again until the limit resets, so an anonymous visitor never spends the
// hourly allowance on a page that does not need it. Any other failure waits a minute before GitHub is asked again.
async function refreshControl({force=false}={}){
  const now=Date.now();
  if(force||(now>=(ui.ghWaitUntil||0)&&(!ui.control||ui.control.error||now-(ui.controlAt||0)>20000))){
    try{ui.control=await control.status();ui.ghWaitUntil=0;if(ui.control.enabled)ui.stopAgain=false}
    catch(err){ui.control={error:err.message};ui.ghWaitUntil=err.rateLimited?err.reset||now+15*60e3:now+60e3}
    ui.controlAt=now;
  }
  // The token check costs 2 GitHub reads; reuse it for 5 minutes unless something changed, and never while GitHub limits us.
  // A check GitHub could not answer (rate limit, connection, server error) keeps the last good diagnosis: the token is not
  // blamed for it (UX4-2); it is tried again in a minute, or once the limit resets. Whether the token may write Actions is
  // asked only when the owner saves the token or presses Check again (`probeActions`); a page load reads the verdict cached
  // for that token and writes nothing to GitHub (DASH-2).
  if(!control.token.get())ui.diag=null;
  else if((!ui.diag||ui.forceDiag||now-(ui.diagAt||0)>300000)&&!(ui.diag&&now<(ui.ghWaitUntil||0)&&!ui.forceDiag)){
    const d=await control.diagnose({probeActions:!!ui.probeActions});ui.probeActions=false;
    ui.diag=d.unknown&&ui.diag&&!ui.diag.unknown?{...ui.diag,stale:d.error,...(d.actions!=null?{actions:d.actions}:{})}:d;
    ui.diagAt=d.unknown?Date.now()-240000:Date.now();ui.forceDiag=false;
    if(d.rateLimited)ui.ghWaitUntil=Math.max(ui.ghWaitUntil||0,d.reset||now+15*60e3);
  }
  ui.configured=ui.diag?.secrets?{secrets:ui.diag.secretNames}:null;
}
function schedulePoll(){
  clearTimeout(pollTimer);
  const live=ui.control?.running||Date.now()<ui.settleUntil;
  // An action kept while Autopilot was stopped (or a lost dispatch) goes out by itself once GitHub shows Autopilot on and idle
  // (autoResend): an open page looks again every minute for it, or once a rate limit has reset (R5C-5).
  const waiting=!live&&!!control.token.get()&&resendDue(PENDING.get());
  if(!(live||waiting)||ui.showConnect||!reloadView)return;
  const ms=waiting?Math.max(60000,(ui.ghWaitUntil||0)-Date.now()):control.token.get()?15000:60000;
  // Any hash that is not another view keeps refreshing (the skip link leaves #main behind).
  pollTimer=setTimeout(()=>{if(['','#','#autopilot','#main'].includes(location.hash))reloadView()},ms);
}

/**
 * Boot on the Autopilot view (DASH-P4): its summary and GitHub's workflow state are asked for at once, in parallel with the
 * app's /api/setup and legacy store, which this view does not need. The first render uses them; it is never called while a
 * module is merely imported, so a test import fetches nothing. Only a render within PREFETCH_MS of the boot uses it (T7-C2,
 * long enough for /api/setup's 9 s limit): a later first render (a cloud sign-in, a user who left #autopilot meanwhile) asks
 * again, so neither the summary nor ▶ Run / ■ Stop shows what was true at boot.
 */
const PREFETCH_MS=15000;
let prefetched=null;
export function prefetchAutopilot(){
  if(prefetched)return;
  const summary=fetchJson('/data/autopilot.json');summary.catch(()=>{});
  prefetched={at:Date.now(),summary,control:refreshControl().catch(()=>{})};
}
export async function renderAutopilot(h,{soft=false,workspaces=false}={}){
  // `soft` (a search, a status filter, Lock: only what is shown changed, DASH-P8): the summary fetched less than a minute ago is
  // used again and GitHub is not asked. Polls, ↻ Refresh and every action render hard.
  if(soft&&lastSummary&&Date.now()-summaryAt<60000)return renderSummary(h,lastSummary,{workspaces});
  // The summary and GitHub's workflow state in parallel (the boot's prefetch once); the page waits for both, so ▶ Run and ■ Stop
  // never show a state GitHub has not confirmed.
  const pre=prefetched&&Date.now()-prefetched.at<PREFETCH_MS?prefetched:null;prefetched=null;
  const ctlRead=pre?pre.control:refreshControl().catch(()=>{});
  // A page that waits for something (a kept action, a run) keeps looking through one failed refresh: the network down after
  // a laptop wakes, or an error page from Pages (R6C-4).
  let s;try{s=await (pre?pre.summary:fetchJson('/data/autopilot.json'))}catch(err){if(err.offline){schedulePoll();return offlineCard(h)}throw err}
  lastSummary=s;summaryAt=Date.now();
  if(!s){schedulePoll();return h.intro('autopilot')+`<div class="focus-bar"><div><strong>Autopilot has not published its first run yet.</strong><p>It runs in GitHub Actions several times a day and redeploys this dashboard automatically. Start it now from GitHub.</p></div><a class="primary" target="_blank" rel="noopener" href="${REPO}/actions/workflows/autopilot.yml">Run Autopilot ↗</a></div>`}
  await ctlRead;
  return renderSummary(h,s,{workspaces});
}
/** A table's own entry for an engine code, never an inherited Object property (constructor, toString, __proto__). */
const own=(t,k)=>typeof k==='string'&&Object.hasOwn(t,k)?t[k]:undefined;
/**
 * Where a best URL's demand number comes from (v8 AEO-7/GA-5): demand_basis observed_gsc|estimate_dataforseo|imputed_prior with
 * demand_used and demand_as_of (or the GA-5 spelling demand_source gsc|dataforseo|assumed with assumed_demand). An older summary
 * has only metrics.source, and a null demand there means the ranking used the assumed prior. Plain text; the caller escapes it.
 */
export function demandLabel(a){
  const int=x=>Number.isFinite(Number(x))&&x!==null&&x!==''?Math.max(0,Math.round(Number(x))):0;
  const src=a?.demand_basis??a?.demand_source,old=a?.metrics?.source;
  const basis=['observed_gsc','gsc'].includes(src)?'gsc':['estimate_dataforseo','dataforseo'].includes(src)?'dfs':['imputed_prior','assumed'].includes(src)?'assumed'
    :src==null&&a?.demand!=null?(old==='gsc'?'gsc':old==='dataforseo'?'dfs':'unknown'):'assumed';
  if(basis==='assumed'){const v=a?.demand_basis==='imputed_prior'?a?.demand_used:a?.assumed_demand??a?.demand_used;return 'no demand data · assumed'+(v!=null&&Number.isFinite(Number(v))?' '+int(v):'')}
  const d='demand '+int(a?.demand??a?.demand_used),asOf=String(a?.demand_as_of??a?.as_of??'').slice(0,10);
  return basis==='gsc'?d+' · Search Console (observed)':basis==='dfs'?`${d} · DataForSEO estimate, ${ISO_DAY.test(asOf)?'as of '+asOf:'date unknown'}`:d+' · source not recorded';
}
/** Affiliate and sponsored links seen on the page (W2-C monetization, basis observed); '' when not measured or none recorded. */
export function monetizationLabel(a){
  const m=a?.monetization;if(!m||typeof m!=='object')return '';
  const aff=toInt(m.affiliate_links),sp=toInt(m.sponsored),net=(Array.isArray(m.networks)?m.networks:[]).map(String).filter(Boolean).slice(0,4);
  if(!aff&&!sp)return 'no affiliate or sponsored links (observed on the page)';
  return [aff&&`${aff} affiliate link${aff===1?'':'s'}`,sp&&`${sp} sponsored`,net.length&&net.join(', ')].filter(Boolean).join(' · ')+' (observed on the page)';
}
/** The readiness features' first fix (v8 AEO-6, citation.mjs RULES order); the summary carries only the feature keys. */
const CITE_FIX={answer_first:'Open with a 15-90 word direct answer before the first H2',question_headings:'Phrase 2+ section headings as the questions readers ask',
  structured:'Add a table, steps or a list where the content is a comparison or procedure',statistics:'Give concrete numbers (amounts, timings, percentages) with their source',
  cites_sources:'Cite primary or authoritative sources in the body',author:'Show a named author (byline and schema author)',dated:'Show published and updated dates (visible and in schema)'};
/** "Citation readiness N/100 (heuristic) · first fix: …": readiness only, never a claim of AI citations; '' when the summary has no field. */
export function citationLabel(a){
  if(!a||!('citation' in a))return '';
  const c=a.citation;if(c==null)return 'Citation readiness: not measured yet (the page is measured when it is next fetched)';
  if(typeof c!=='object')return '';
  const sc=Number(c.score),fix=(Array.isArray(c.missing)?c.missing:[]).map(k=>own(CITE_FIX,k)).find(Boolean);
  return `Citation readiness ${Number.isFinite(sc)?Math.max(0,Math.min(100,Math.round(sc))):0}/100 (heuristic)${fix?' · first fix: '+fix:''}`;
}
/** AEO-3 (W2-C indexation): AI-search and Bing crawlers that robots.txt keeps out, per site; for information, nothing is excluded for it. */
const crawlerNote=x=>{const ai=toInt(x?.ai_search_blocked),bb=toInt(x?.bingbot_blocked);if(!ai&&!bb)return '';
  return 'robots.txt blocks '+[ai&&`AI-search crawlers on ${plural(ai,'page')}`,bb&&`Bingbot on ${plural(bb,'page')}`].filter(Boolean).join(' and ')+'.'};
async function renderSummary(h,s,{workspaces=false}={}){
  workspaceMode=workspaces;paneFactories=new Map();
  const {escapeHTML:e,external,n,niceTime,panel,table,empty}=h;
  const key=await vaultKey.keys();
  // The vault is read again whenever a newer cycle is published, so what the owner's actions changed shows up by itself.
  if(!key)ui.vault=null;
  else{
    const expectedSha256=/^[0-9a-f]{64}$/.test(s.capabilities?.vault_sha256||'')?s.capabilities.vault_sha256:'';
    const stale=!!ui.vault&&(ui.vaultAt!==s.generated_at||(expectedSha256&&ui.vaultRevision!==expectedSha256));
    // A freshly created key keeps retrying until the run that re-seals the vault has deployed.
    if(stale||(!ui.vault&&(!ui.error||ui.pendingVault))){
      // Only the prospects, owner_skipped, the backlink ledger and GA4 revenue come back (DASH-P5, vault-worker.js); the same sealed
      // file as on screen is not decrypted again.
      const r=await readVault(key,stale&&(!expectedSha256||ui.vaultRevision===expectedSha256)?ui.vaultSealed||'':'',expectedSha256),box=r.box;if(box)ui.boxSealed=r.sealed_at||'';
      if(!box&&expectedSha256){ui.vault=null;ui.vaultAt=null;ui.vaultRevision='';ui.pendingVault=true;ui.error='The latest summary and encrypted state are not available as a matching pair yet. Private actions are paused until they synchronize.';ui.settleUntil=Math.max(ui.settleUntil,Date.now()+60000)}
      // `vaultAt`: the published data the vault on screen belongs to ("Mark handled" says so). It moves on only once that data
      // is here: opened again, or the same sealed file (nothing in it changed); a failed read leaves it, and is retried.
      let here=!!box&&stale&&!!r.sealed_at&&!!r.same;
      if(box&&!here){
        if(r.ok){ui.vault={prospects:r.prospects,owner_skipped:r.owner_skipped,backlinks:Array.isArray(r.backlinks)?r.backlinks:null,ga4:r.ga4&&typeof r.ga4==='object'?r.ga4:null,partnerships:Array.isArray(r.partnerships)?r.partnerships:null,restorations:Array.isArray(r.restorations)?r.restorations:null};ui.vaultSealed=r.sealed_at||'';ui.pendingVault=false;ui.error='';here=true}
        else{if(expectedSha256){ui.vault=null;ui.vaultAt=null;ui.vaultRevision=''}if(!stale||expectedSha256){ui.pendingVault=vaultResetAt.get()>(r.sealed_at||'');if(ui.pendingVault)ui.settleUntil=Math.max(ui.settleUntil,Date.now()+60000);ui.error=ui.pendingVault?'New vault key saved. It unlocks automatically once the next Autopilot run finishes.':'That key does not unlock this vault. Check you pasted the vault key (not the GitHub token), or create a new vault key.'}}
      }
      if(ui.vault&&here){ui.vaultAt=s.generated_at;ui.vaultRevision=expectedSha256}
    }
  }
  // Locked (no key here, or one that does not open the vault and is not waiting for a re-seal): the owner's browser recovers the
  // key by itself, once per page load and not again within 30 minutes of a failure (Retry always works).
  if(!ui.vault&&autoRecovery&&!autoTried&&!ui.pendingVault&&control.token.get()&&!recovery.busy&&!recovery.recentFailure()){
    autoTried=true;recovery.start().catch(()=>{});
  }
  const now=Date.now(),c=s.capabilities||{},f=s.funnel||{},t=s.totals||{};
  const ctl=ui.control||{};
  if(ctl.running)ui.settleUntil=now+150000; // keep refreshing until Pages has deployed the new results
  // GitHub's scheduler can run hours late or skip slots. If a cycle is overdue while the schedule is on
  // (not stopped), opening the dashboard starts a catch-up run, at most once per 30 minutes.
  const overdueHours=(now-Date.parse(s.generated_at))/36e5,lastCatchUp=Number(local('linkforge-catch-up-at',0).get());
  if(control.diagnosisOk(ui.diag)&&ctl.enabled&&!ctl.running&&!ui.busy&&overdueHours>7&&now-lastCatchUp>30*60e3){
    local('linkforge-catch-up-at',0).set(now);
    try{await control.run();ui.settleUntil=now+600000;ui.msg=`The last cycle was ${Math.round(overdueHours)} h ago (GitHub's scheduler ran late), so a catch-up run was started.`;ctl.running=true}
    catch(err){ui.err='Catch-up run could not start: '+err.message}
  }
  // With the vault open: the prospect-level tasks, minus what this browser already marked or sent to Autopilot.
  // "Hide on this device" is only offered without a control token (with one, Mark sent tells Autopilot).
  const token=!!control.token.get(),tokenProblem=token&&!!ui.diag&&!ui.diag.unknown&&!control.diagnosisOk(ui.diag);
  const vp=ui.vault?Object.values(ui.vault.prospects||{}):null,pasted=vp&&!token?prunePasted(vp):{};
  const marks=pendingMarks(vp,s,now,ui.control);
  const stopped=!!ui.control&&!ui.control.error&&ui.control.enabled===false,keptAt=keptState(ui.control,{token,diagOk:control.diagnosisOk(ui.diag)});
  // Contact-form messages for a paused site or a publisher the owner skipped are held, not offered.
  const held={paused:Array.isArray(s.paused_sites)?s.paused_sites:[],skipped:ui.vault?.owner_skipped||null};
  // This device's key opened the vault file published now (not an older copy): only then is it offered for a locked engine vault.
  const keyOpens=!!ui.vault&&(ui.vaultSealed||'')===(ui.boxSealed||'');
  const todo=todoItems(s,{prospects:vp,pending:marks,pasted,now,tokenProblem,held,searchKey:(s.setup||[]).some(x=>/WEBCLAW|BRAVE/.test(x.key)&&x.done),runUrl:httpUrl(ui.control?.run?.url),keyOpens});
  const ny=ownerTasks(s,vp?{forms:formsLeft(vp,{...pasted,...queuedForms(marks)},held)}:{});
  const hero=heroPanel(s,h,{control:ui.control,now,todo:todo.count,busy:ui.busy,token,tab:currentApTab(),next:todo.items.find(x=>!x.queued&&x.count>0&&x.kind!=='form')||todo.items.find(x=>!x.queued&&x.count>0)});
  autoResend(marks,{token,stopped,ctl});
  // The slot on GitHub follows the marks (a tap acknowledged, or one that is not in it yet), never while GitHub limits us.
  if(token&&!ctl.error&&now>=(ui.ghWaitUntil||0)&&ui.diag?.valid&&!ui.diag.unknown&&ui.diag.secrets===true){syncSlot();reclaimSlots(s)}
  // The outcome of the owner's last action: focusable (act() moves focus here), so keyboard and phone users land on it (DASH-8).
  // A failed ■ Stop also offers GitHub's own page (ui.errLink), only next to the error it was made for.
  const errLink=ui.err&&ui.errLink?.for===ui.err?` <a class="ap-errlink" target="_blank" rel="noopener" href="${e(ui.errLink.href)}">${e(ui.errLink.label)} ↗</a>`:'';
  const msgs=ui.msg||ui.err?`<div id="ap-status" class="ap-status" tabindex="-1">${ui.msg?`<div class="ap-msg" role="status">${e(ui.msg)}</div>`:''}${ui.err?`<div class="alert-warning" role="alert">${e(ui.err)}${errLink}</div>`:''}</div>`:'';
  // Say plainly what is still unconnected: pressing Run alone never saves credentials.
  const notConnected=ui.configured?[['DataForSEO',['DATAFORSEO_LOGIN','DATAFORSEO_PASSWORD']],['Gmail',['GMAIL_ADDRESS','GMAIL_APP_PASSWORD']]].filter(([,keys])=>keys.some(k=>!ui.configured.secrets.has(k))).map(([label])=>label):[];
  // A rejection only counts if that run used the credentials saved now (not ones re-entered since).
  const rej=rejectedLogins(s,ui.diag?.secretUpdated||{});
  ui.rejected=rej.fields;const rejectedMsgs=rej.items.map(([label,text])=>`<li><b>${label}:</b> ${e(text)}</li>`);
  const banner=(rejectedMsgs.length?`<div class="alert-warning ap-missing"><strong>The last run couldn't log in:</strong><ul class="ap-list">${rejectedMsgs.join('')}</ul>Re-enter them in <b>step 2</b> below and press <b>Save &amp; run now</b>.</div>`:'')
    +(notConnected.length?`<div class="alert-warning ap-missing"><strong>Not connected yet: ${e(notConnected.join(' and '))}.</strong> Runs do research only until you fill in <b>step 2</b> below and press <b>Save &amp; run now</b>. ▶ Run by itself doesn't save credentials.</div>`:'');
  // Settings stay folded away once Autopilot is configured (the public summary says so); the hero's Settings button opens them.
  const needsSetup=(s.setup||[]).some(x=>x.required&&!x.done)&&!fullyConfigured();
  const setup=ui.showConnect||needsSetup||rejectedMsgs.length?connectPanel(h,s):'';
  schedulePoll();
  const ix=s.indexation;
  const ixSum=k=>(ix?.sites||[]).reduce((a,x)=>a+(x[k]||0),0);
  const ixBlocking=ix?.blocking??ixSum('critical'),ixThin=ix?.thin??ixSum('thin'),ixReview=ix?.review??Math.max(0,(ix?.total_issues||0)-ixBlocking-ixThin);
  const best=()=>(s.best_urls||[]).slice(0,40).map((a,i)=>`<tr><td><strong>${String(i+1).padStart(2,'0')}</strong></td><td>${external(a.url,a.title)}<small>${e(a.site)} · ${e(String(a.type||'').replaceAll('_',' '))}${a.promoting?' · promoting now':''}</small><small class="ap-why">${e((a.reasons||[]).join(' · '))}</small></td><td><strong>${n(a.promotion)}</strong><small>link ${n(a.linkability)} · ${e(demandLabel(a))}</small>${(m=>m?`<small>${e(m)}</small>`:'')(monetizationLabel(a))}${(c=>c?`<small class="ap-why">${e(c)}</small>`:'')(citationLabel(a))}</td><td>${n(a.internal_inlinks)}<small>${n(a.internal_link_suggestions)} to add</small></td><td>${n(a.prospects)}</td></tr>`);
  const internal=()=>(s.internal_links||[]).slice(0,60).map(x=>`<tr><td>${external(x.from,x.from_title||x.from)}<small>${e(x.site)}</small></td><td><strong>“${e(x.anchor)}”</strong></td><td>${external(x.to,x.to_title||x.to)}${typeof x.revenue_note==='string'&&x.revenue_note?`<small>${e(x.revenue_note.slice(0,160))}</small>`:''}</td></tr>`);
  const ixSites=()=>(ix?.sites||[]).filter(x=>x.problems||x.alert||crawlerNote(x)).sort((a,b)=>b.critical-a.critical||b.problems-a.problems).map(x=>`<tr><td><strong>${e(x.site)}</strong><small>${n(x.checked)} sitemap URLs checked</small>${x.alert?`<small class="ap-why">${e(x.alert)}</small>`:''}${crawlerNote(x)?`<small>${e(crawlerNote(x))}</small>`:''}</td><td><strong>${n(x.critical)}</strong>${x.critical?`<small>${e([[x.not_found,'404'],[x.server_error,'server error'],[x.noindex,'noindex'],[x.canonical_mismatch,'wrong canonical'],[x.robots_blocked,'blocked by robots.txt']].filter(y=>toInt(y[0])).map(y=>toInt(y[0])+' '+y[1]).join(' · '))}</small>`:''}</td><td>${n(x.review??(x.problems-x.critical-(x.thin||0)))}</td><td>${n(x.thin||0)}</td><td>${n(x.healthy)}</td></tr>`);
  const ixRows=()=>(ix?.issues||[]).slice(0,60).map(x=>`<tr><td>${httpUrl(x.url)?external(x.url,new URL(x.url).pathname):e(x.url)}<small>${e(x.site)}</small></td><td><strong>${e(x.label)}</strong>${x.final_url?`<small>→ ${e(x.final_url)}</small>`:''}${x.canonical?`<small>canonical: ${e(x.canonical)}</small>`:''}${x.words?`<small>${n(x.words)} words</small>`:''}${x.detail?`<small>${e(x.detail)}</small>`:''}</td><td><small>${e(x.fix)}</small></td></tr>`);
  const sp=s.search_performance||[],gi=s.google_index,bg=s.bing,hs=s.history||[];
  const trend=k=>{const v=hs.filter(x=>x[k]!=null);if(v.length<2)return '';const d=v.at(-1)[k]-v[0][k];return `<small class="ap-delta ${d>0?'up':d<0?'down':''}">${d>0?'+':''}${n(d)} since ${e(v[0].date)}</small>`};
  const spPanel=()=>sp.length?`<div class="ap-gap">${panel('Google search performance',`Last 7 days to ${e(sp[0].to)} (Search Console data lags ~3 days). Clicks: ${n(sp.reduce((a,x)=>a+x.clicks,0))} ${trend('search_clicks_7d')} · Impressions: ${n(sp.reduce((a,x)=>a+x.impressions,0))} ${trend('search_impressions_7d')}`,
    stacked(h,['Site','Clicks','Impressions','Avg position','Pages with impressions','Striking distance (4–20)'],[...sp].sort((a,b)=>b.impressions-a.impressions).map(x=>`<tr><td><strong>${e(x.site)}</strong></td><td>${n(x.clicks)}</td><td>${n(x.impressions)}</td><td>${x.position||'—'}</td><td>${n(x.pages_with_impressions)}</td><td>${n(x.striking_distance)}</td></tr>`)))}</div>`:'';
  const giPanel=()=>gi?`<div class="ap-gap">${panel('Google index status (URL Inspection)',`${n(gi.sites.reduce((a,x)=>a+x.indexed,0))} indexed · ${n(gi.sites.reduce((a,x)=>a+x.not_indexed,0))} not indexed of ${n(gi.sites.reduce((a,x)=>a+x.checked,0))} important pages checked (rotating, re-checked every 3–14 days)`,
    stacked(h,['Site','Checked','Indexed','Unknown to Google','Discovered, not indexed','Crawled, not indexed','Other'],gi.sites.filter(x=>x.checked).map(x=>`<tr><td><strong>${e(x.site)}</strong></td><td>${n(x.checked)}</td><td>${n(x.indexed)}</td><td>${n(x.unknown||0)}</td><td>${n(x.discovered_not_indexed||0)}</td><td>${n(x.crawled_not_indexed||0)}</td><td>${n(x.not_indexed-(x.unknown||0)-(x.discovered_not_indexed||0)-(x.crawled_not_indexed||0))}</td></tr>`))+
    (gi.pages.length?stacked(h,['Page Google is ignoring','Status','Fix'],gi.pages.slice(0,40).map(x=>`<tr><td>${external(x.url,x.title||new URL(x.url).pathname)}<small>${e(x.site)}${x.promotion?` · promotion ${n(x.promotion)}`:''}</small></td><td><strong>${e(x.class.replaceAll('_',' '))}</strong><small>${e(x.coverage)}</small></td><td><small>${e(x.fix)}</small></td></tr>`)):''))}</div>`:'';
  const bgLine=()=>bg?`<div class="ap-msg"><strong>Bing URL submission:</strong> ${n(bg.submitted_total)} URLs submitted so far${bg.last_run?.submitted?` (${n(bg.last_run.submitted)} this cycle)`:''}.${Object.keys(bg.errors||{}).length?` Issues: ${e(Object.entries(bg.errors).map(([d,x])=>d+': '+x.error).join(' · '))}. Add/verify those sites in Bing Webmaster Tools (import from Search Console works).`:''}</div>`:'';
  const ixPanel=()=>ix?`<div class="ap-gap">${panel('Indexation health',`${n(ixBlocking)} sitemap URL${ixBlocking===1?'':'s'} cannot be indexed as ${ixBlocking===1?'it is':'they are'} (404, server error, noindex or wrong canonical): fix these first. ${n(ixReview)} need a look (redirect, blocked or no canonical). ${n(ixThin)} are indexable but thin. ${ix.note||''}`,
    (ix?.issues||[]).length?stacked(h,['Site','Cannot be indexed','Needs a look','Thin (indexable)','Healthy'],ixSites())+stacked(h,['URL','Problem','Fix'],ixRows()):empty('No indexation problems found','Every crawled sitemap URL returns 200, is indexable and self-canonical.'))}</div>`:'';
  const tab=currentApTab()==='recover'&&!workspaces?'prospects':currentApTab(),sites=siteRows(s,{prospects:vp,pending:marks}),pausedCount=sites.filter(x=>x.paused).length;
  // The Today tab carries the to-do count; the sidebar follows the same numbers.
  const TABS=workspaces?[['overview','Command Center',todo.count,'warn'],['prospects','Acquire',f.ready,''],['recover','Recover',toInt(s.restoration?.open_ours_confirmed),'warn'],['sites','Portfolio',pausedCount,pausedCount?'warn':''],['learning','Impact',0,'']]:[['overview','Today',todo.count,'warn'],['prospects','Prospects',f.ready,''],['sites','Sites',pausedCount?pausedCount:0,pausedCount?'warn':''],['pages','Best pages',t.promotable,''],['index','Indexation',ixBlocking,'warn'],['learning','Learning',0,'']];
  {const x=document.getElementById('nav-ap-overview');if(x){x.textContent=n(todo.count);x.classList.toggle('hidden',!todo.count)}}
  navCount('nav-ap-pages',t.promotable);navCount('nav-ap-index',ixBlocking,true);navCount('nav-ap-recover',toInt(s.restoration?.open_ours_confirmed),true);navCount('nav-ap-prospects',f.ready);navCount('nav-ap-sites',(s.sites||[]).length);
  const tabBar=`<div class="ap-tabs" role="tablist" aria-label="Autopilot sections">${TABS.map(([k,label,count,tone])=>`<button type="button" role="tab" id="ap-tab-${k}" aria-controls="ap-pane-${k===primaryTab(tab)?tab:k}" class="ap-tab${k===primaryTab(tab)?' active':''}" data-ap-tab="${k}" aria-selected="${k===primaryTab(tab)}" tabindex="${k===primaryTab(tab)?0:-1}">${label}${count?`<span class="${tone}">${n(count)}</span>`:''}</button>`).join('')}</div>`;
  const pane=(k,build)=>{paneFactories.set(k,build);const deferred=workspaces&&k!==tab;return `<section class="ap-pane${k===tab?'':' hidden'}" id="ap-pane-${k}" data-ap-pane="${k}"${deferred?' data-ap-deferred="1"':''} role="tabpanel" aria-labelledby="ap-tab-${primaryTab(k)}" tabindex="-1">${deferred?'':build()}</section>`};
  const portfolioNav=k=>workspaces?`<nav class="ap-context-nav" aria-label="Portfolio views">${[['sites','Sites'],['pages','Best pages'],['index','Indexation']].map(([id,label])=>`<button class="outline-btn" type="button" data-ap="goto-tab" data-tab="${id}"${k===id?' aria-current="page"':''}>${label}</button>`).join('')}</nav>`:'';
  const attention=todo.count?`<button type="button" class="ap-pointer" data-ap="goto-overview"><span class="ap-needs-dot" aria-hidden="true"></span><span><b>Needs you:</b> ${n(todo.count)} thing${todo.count===1?'':'s'} on your to-do list</span><span>Open Today →</span></button>`:'';
  const bestPanel=()=>`<div class="ap-gap">${panel('Best URLs to promote','Linkability × search demand (each row says whether its demand was observed, estimated or assumed); templated duplicates and thin pages are demoted',(s.best_urls||[]).length?stacked(h,['#','URL & why','Score','Internal links','Prospects'],best()):empty('No promotable URLs yet','The next crawl will rank your pages.'))}</div>`;
  // REV-1 (W2-C revenuePathPlan): link-earning pages that could pass readers to a monetized page; a prediction, never revenue.
  const rp=Array.isArray(s.revenue_paths)?s.revenue_paths.filter(x=>x&&typeof x==='object'&&httpUrl(x.from)&&httpUrl(x.to)).slice(0,40):null;
  const revenuePanel=()=>rp?`<div class="ap-gap">${panel('Revenue paths (prediction)','Links to add from pages that earn links to pages of the same site with affiliate links: predicted to pass readers on, not observed revenue',
    rp.length?stacked(h,['On this page','Add anchor','Linking to'],rp.map(x=>`<tr><td>${external(x.from,x.from_title||x.from)}<small>${e(x.site)}</small></td><td><strong>“${e(x.anchor)}”</strong></td><td>${external(x.to,x.to_title||x.to)}<small>${n(toInt(x.affiliate_links))} affiliate link${toInt(x.affiliate_links)===1?'':'s'} on it (observed)</small></td></tr>`))
      :empty('No revenue paths yet','They appear once pages with affiliate or sponsored links are found next to pages that earn links (each page is read again within a few days).'))}</div>`:'';
  const internalPanel=()=>`<div class="ap-gap">${panel('Internal link plan','Add these links on your own pages: highest-ROI, zero-cost ranking boost',(s.internal_links||[]).length?stacked(h,['On this page','Add anchor','Linking to'],internal()):empty('No internal gaps found','Your best URLs are already well linked.'))}</div>`;
  const winsPanel=()=>`<div class="ap-gap ap-anchor" id="ap-backlinks">${headed(backlinksPanel(s,h,{prospects:vp,ledger:ui.vault?.backlinks||null,restorations:ui.vault?.restorations||null,filter:ui.blFilter,marks}),'ap-backlinks-title')}</div>`;
  const today=()=>`<div class="ap-gap brief-wrap">${briefPanel(s,h,{now})}</div><div class="today-grid"><div class="today-main">${todoPanel(todo,h,{vaultOpen:!!vp,token,lastActions:s.owner_actions,marks,now,unlockError:ui.error,stopped,keptAt,recoveryHtml:recoveryLine(recovery.state,{e:h.escapeHTML,busy:recovery.busy,hasToken:!!control.token.get()})})}</div>
    <div class="today-side">${progressPanel(s,h,{now})}${pipelinePanel(s,h,{now})}</div></div>`+engineRoom(s,h,{tasks:ny,control:ui.control,open:!!ui.open.engine,now,keyOpens});
  return `<h1 class="sr-only">Autopilot</h1>`+hero+msgs+banner+setup+attention+tabBar+
    pane('overview',today)+
    pane('prospects',()=>`<div class="ap-gap ap-anchor" id="ap-private">${privatePanel(h,s,ny,marks,keptAt)}</div>`+(vp&&ui.vault?.partnerships?.length?`<div class="ap-gap ap-anchor" id="ap-partnerships">${partnershipsPanel(ui.vault.partnerships,h,s.partnership_pilot,{marks})}</div>`:'')+(vp&&vp.some(p=>p?.cite_first)?`<div class="ap-gap ap-anchor" id="ap-citations">${headed(citationsPanel(vp,h),'ap-citations-title')}</div>`:'')+(vp?`<div class="ap-gap ap-anchor" id="ap-exchanges">${headed(exchangesPanel(vp,h),'ap-exchanges-title')}</div><div class="ap-gap ap-anchor" id="ap-forms">${headed(formsPanel(vp,h,pasted,marks,{token,held,keptAt}),'ap-forms-title')}</div>`:'')+(workspaces?'':winsPanel()))+
    (workspaces?pane('recover',winsPanel):'')+
    pane('sites',()=>portfolioNav('sites')+sitesPanel(sites,h,{vaultOpen:!!vp,token,s,keptAt}))+
    pane('pages',()=>portfolioNav('pages')+bestPanel()+internalPanel()+revenuePanel())+
    pane('index',()=>portfolioNav('index')+indexSetupLine(s,h)+ixPanel()+spPanel()+`<div class="ap-gap" id="ap-analytics">${analyticsPanel(s,h,{revenue:ui.vault?.ga4||null})}</div>${(x=>x?`<div class="ap-gap" id="ap-sitemaps">${x}</div>`:'')(sitemapsPanel(s,h))}`+giPanel()+bgLine())+
    pane('learning',()=>`<div class="ap-gap">${workingPanel(s,h)}</div>`+learningPanel(h,s)+(workspaces?`<div class="ap-gap">${analyticsPanel(s,h,{revenue:ui.vault?.ga4||null})}</div>`:''));
}

// ======================================================================================================================
// Today: a status that never breaks, one to-do list, and progress you can feel. Everything here is built from the public
// summary (counts, our own domains, opaque ids); the unlocked vault adds the prospect-level detail in this browser only.
// ======================================================================================================================
const toInt=x=>Math.max(0,Math.floor(Number(x)||0));
const utcDay=t=>{const d=new Date(t);return Number.isNaN(d.getTime())?'':d.toISOString().slice(0,10)};
const plural=(k,one,many=one+'s')=>`${k} ${k===1?one:many}`;
/** "in 13 h" / "in 25 min" / "now", for a time in the future. */
export function untilText(t,now=Date.now()){
  const m=Math.round(((typeof t==='number'?t:Date.parse(t))-now)/60000);if(!Number.isFinite(m))return '';
  return m<=0?'now':m<60?`in ${m} min`:m<36*60?`in ${Math.round(m/60)} h`:`in ${Math.round(m/1440)} days`;
}
const agoAt=(t,now=Date.now())=>{const m=Math.round((now-(typeof t==='number'?t:Date.parse(t)))/60000);return !Number.isFinite(m)?'never':m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago'};
/** Alert codes the to-do list carries as the owner's own tasks, and the ones about funding discovery (not engine faults). */
export const OWNER_CODES=new Set(['owner_decision_pending','replies_waiting','exchange_owed','forms_ready']);
/** Short to-do titles for alerts whose message is long; the message itself becomes the detail. */
const ALERT_TITLE={sender_identity_incomplete:'Add your postal address for the email footer',gmail_send_blocked:'Gmail refused to send this cycle',gmail_rejected:'Gmail refused the login',
  dataforseo_rejected:'DataForSEO refused the login',webclaw_rejected:'Replace the saved Webclaw API key',verifier_off:'Connect a mailbox verifier, or nothing is sent',verifier_rejected:'The mailbox verifier refused the login',vault_locked:'The vault could not be opened',
  mailbox_rebuild_pending:'Sending waits for the mailbox read-back',sending_stalled:'No new publisher was emailed on recent send days',templates_only:'No AI pitch writer is connected'};
/** Two texts as sentences: a full stop is added where the first has none. */
const sentences=(a,b)=>{const x=String(a||'').trim(),y=String(b||'').trim();return x&&y?`${x}${/[.!?)]$/.test(x)?'':'.'} ${y}`:x||y};
/** Engine texts from before the Settings panel was renamed say "⚙ Connect"; the page has no control by that name. */
const named=t=>String(t||'').replace(/⚙ Connect\b/g,'⚙ Settings');
// A dead paid search is a result-format problem, not a funding one (its fix is a developer check): it is not here (DASH-3).
export const FUNDING_CODES=new Set(['dataforseo_funds','dataforseo_low','prospect_inflow_low']);
/** Warnings whose own fix says they are handled automatically: shown in Engine health only, never an owner task (DASH-3). */
export const NOTE_ONLY=new Set(['discovery_saturated','no_qualified','dataforseo_errors']);
/** Run conclusions that are not a failure; any other one (failure, timed_out, startup_failure, action_required...) is. */
const RUN_OK=new Set(['success','cancelled','skipped','neutral']);
const RUN_SAID={failure:'It failed',timed_out:'It timed out',startup_failure:'It could not start: the workflow file has an error',action_required:'It waits for approval in GitHub',stale:'GitHub marked it stale'};

/** The next 00:00 UTC after `now`, when the verifier's free daily credits (and the daily caps) start again. */
const nextUtcMidnight=now=>{const d=new Date(now);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+1)};
/**
 * What can still go out today (DASH-1), from the published summary: inboxes verified now (sendable_now minus those still to
 * verify: the engine's split counts an inbox only after the owner holds and suppressions), and mailbox checks left today
 * (Verifalia's daily limit, capped by the free balance it reported today, plus Hunter's own budget). A summary from an earlier
 * UTC day means the credits have reset since. `canSend` is false when nothing verified is waiting and no check is left (or
 * no verifier is on): then no email can go out before `resetAt`. An older summary without verifier details says nothing.
 */
export function capacityToday(s,{now=Date.now()}={}){
  const o=s?.outreach||{},v=s?.capabilities?.verifier,gen=Date.parse(s?.generated_at||''),sameDay=Number.isFinite(gen)&&utcDay(gen)===utcDay(now);
  const verified=o.sendable_now!=null&&o.to_verify!=null?Math.max(0,toInt(o.sendable_now)-toInt(o.to_verify)):toInt(o.verified_ready);
  const resetAt=nextUtcMidnight(now);
  // Today's counts (R1UX-7): a summary published on an earlier UTC day says nothing about today, whose counts start at 0.
  const sent=sameDay?toInt(o.sent_today):0,drafted=sameDay?toInt(o.drafted_today):0;
  if(!v||typeof v!=='object'||typeof v.ready!=='boolean')return {verified,creditsLeft:null,checks:null,canSend:true,reason:'',resetAt,sameDay,sent,drafted,used:null,hunterUsed:null,freeOut:false,cause:''};
  const lim=toInt(v.daily_limit),hl=toInt(v.hunter_daily_limit),used=sameDay?toInt(v.used_today):0,hunterUsed=sameDay?toInt(v.hunter_used_today):0;
  let verifalia=Math.max(0,lim-used);
  const free=v.balance&&v.balance.free_credits!=null?Number(v.balance.free_credits):NaN;
  // Verifalia's free balance for today ran out before the daily limit did.
  const freeToday=sameDay&&Number.isFinite(free)&&utcDay(Date.parse(v.balance.checked_at||s.generated_at))===utcDay(now),freeOut=freeToday&&free<=0&&used<lim;
  if(freeToday)verifalia=Math.min(verifalia,Math.max(0,Math.floor(free)));
  const creditsLeft=v.ready?verifalia+Math.max(0,hl-hunterUsed):0;
  const canSend=v.ready&&(verified>0||creditsLeft>0),reason=canSend?'':v.ready?'credits':'verifier';
  // Why no check is left, by its cause: the daily limit used, or Verifalia's free credits used up first.
  const cause=reason==='credits'?(freeOut?'free_credits':'checks'):'';
  return {verified,creditsLeft,checks:lim+hl,canSend,reason,resetAt,sameDay,sent,drafted,used,hunterUsed,freeOut,cause};
}
/** The words for "no mailbox check is left today", by its cause (capacityToday.cause). */
export const creditsWords=capa=>capa?.cause==='free_credits'?`Verifalia's free credits for today are used up (${toInt(capa.used)+toInt(capa.hunterUsed)} of ${capa.checks} checks made)`:`Today's ${capa?.checks} checks are used`;
/**
 * The status hero, from the published summary alone (correct with no token and while GitHub rate-limits): how long ago the
 * last cycle ran, when pitches next go out, sent today against the cap, and engine health. The live GitHub workflow state
 * (running / stopped) refines it only when it is available.
 */
export function heroStatus(s,{control=null,now=Date.now(),todo=0,next=null,when=t=>String(t).slice(0,16)}={}){
  const o=s?.outreach||{},c=s?.capabilities||{},mode=c.outreach_mode||o.mode||'off';
  const at=Date.parse(s?.generated_at||''),ageH=Number.isFinite(at)?(now-at)/36e5:Infinity;
  const ctl=control&&!control.error?control:null;
  const st=Object.values(s?.stages||{}),failed=st.filter(x=>x?.ok===false).length,ran=st.filter(x=>x?.ok===true).length;
  const faults=(s?.attention||[]).filter(a=>a?.level==='action'&&!OWNER_CODES.has(a.code)&&!FUNDING_CODES.has(a.code)).length,problems=failed+faults;
  // GitHub's own verdict on the latest run (read anonymously too): a run that started after this summary and did not succeed
  // (failed, timed out, could not start...) published nothing, so the summary is not the latest word. Every run failing looks
  // like a stale summary otherwise (UX4-4, R5UI-7). Cancelled and skipped runs are not failures.
  const runAt=Date.parse(ctl?.run?.started||''),conclusion=ctl?.run?.conclusion||null;
  const failedRun=!!ctl&&!ctl.running&&ctl.enabled!==false&&!!conclusion&&!RUN_OK.has(conclusion)&&Number.isFinite(runAt)&&!(runAt<=at);
  const blocked=s?.send_readiness?.effective==='blocked';
  const [tone,title]=ctl?.running?['run','Running a cycle now']:ctl&&ctl.enabled===false?['off','Stopped']
    :failedRun?[ageH<7?'warn':'bad','The last run failed']
    :ageH>13?['bad',Number.isFinite(ageH)?`No cycle for ${Math.round(ageH)} hours`:'No cycle recorded']
    :blocked?['warn','Outreach blocked']
    :problems?['warn',`Working, ${plural(problems,'problem')} to fix`]:['ok','Working on its own'];
  const sub=tone==='off'?'No automatic runs until you press Run.':failedRun?'Nothing was published from it. Open the run log to see why.':tone==='bad'?'GitHub may have skipped the schedule. Press Run to start a cycle.'
    :tone==='run'?'Results appear here by themselves when it finishes.':blocked?'Research and link checks can continue. Delivery waits for the checks below.':todo?`${plural(todo,'thing')} on your to-do list.${next?.title?` Next: ${next.title}`:''}`:'Nothing needs you today.';
  // No cycle can run while stopped, and none has published lately when the last run failed or the schedule went quiet: the
  // summary's next send time is not a promise then (UX4-3).
  const quiet=failedRun||tone==='bad';
  // Sending only happens inside cycles: with no cycle yet today, nothing was sent today. Drafts mode counts drafts.
  const sent=utcDay(at)===utcDay(now)?toInt(mode==='draft'?o.drafted_today:o.sent_today):0,cap=toInt(o.cap_today??c.daily_send_cap),nextSend=Date.parse(o.next_send_at||'');
  // Nothing verified and no mailbox check left: no email can go out before the credits reset (DASH-1). Drafts need a fresh mailbox
  // proof too (outreach.mjs requiresProof does not depend on the mode), so drafts mode is judged the same way (R2UX-5).
  const capa=['send','draft'].includes(mode)?capacityToday(s,{now}):null,stuck=!!capa&&!capa.canSend;
  const facts=[{k:'last',label:'Last cycle',value:Number.isFinite(at)?agoAt(at,now):'never',note:Number.isFinite(at)?when(s.generated_at):'No run published yet',tone:ageH>13?'bad':ageH>7?'warn':''}];
  if(tone==='off')facts.push({k:'next',label:'Sending',value:'Stopped',note:'Nothing is sent until you press ▶ Run',tone:'warn'});
  else if(blocked)facts.push({k:'next',label:'Outreach',value:'Blocked',note:'Last cycle could not deliver',tone:'warn'});
  else if(mode!=='send')facts.push({k:'next',label:'Sending',value:mode==='draft'?'Drafts only':'Off',note:mode==='draft'?'Pitches are written into Gmail Drafts':'Research only: nothing is written or sent'});
  // A run can fail after it sent (its results were not published): only what is known is said (R5UI-6).
  else if(quiet)facts.push({k:'next',label:'Next sends',value:'After the next cycle',note:failedRun?'The last run failed before publishing; any emails it sent are read back from Gmail\'s Sent folder next cycle':'No cycle has published lately',tone:'warn'});
  else if(o.sending_now&&ageH<1)facts.push({k:'next',label:'Next sends',value:'Now',note:'Sending during this cycle'});
  else if(stuck&&capa.reason==='verifier')facts.push({k:'next',label:'Next sends',value:'None',note:'No mailbox verifier is on, so nothing can be sent',tone:'warn'});
  else if(stuck&&!(Number.isFinite(nextSend)&&nextSend>=capa.resetAt))facts.push({k:'next',label:'Next sends',value:'After the credits reset',note:`${creditsWords(capa)} and no queued inbox is verified (reset ${untilText(capa.resetAt,now)})`,tone:'warn'});
  else if(Number.isFinite(nextSend)&&nextSend>now)facts.push({k:'next',label:'Next sends',value:untilText(nextSend,now),note:`${cap&&sent>=cap?'Today\'s cap is used · ':''}${when(o.next_send_at)}`});
  else facts.push({k:'next',label:'Next sends',value:'Next cycle',note:'In recipients\' business hours'});
  facts.push({k:'sent',label:mode==='draft'?'Drafted today':'Sent today',value:cap?`${sent} / ${cap}`:String(sent),pct:cap?Math.min(100,Math.round(100*sent/cap)):null,note:cap&&sent>=cap?'Daily cap reached':cap?(stuck?`Cap allows ${cap-sent} more; ${capa.reason==='verifier'?`nothing can be ${mode==='draft'?'drafted':'sent'} without a verifier`:'none can be verified today'}`:`${cap-sent} more allowed today`):'No daily cap reported'});
  facts.push(failedRun?{k:'health',label:'Health',value:'Last run failed',note:`${RUN_SAID[conclusion]||'It ended: '+String(conclusion).replaceAll('_',' ')} (started ${agoAt(runAt,now)}); see the run log`,tone:'bad'}
    :tone==='bad'?{k:'health',label:'Health',value:'No recent cycle',note:Number.isFinite(at)?`The last one published ${agoAt(at,now)}`:'No run published yet',tone:'bad'}
    :{k:'health',label:'Health',value:problems?`${problems} to fix`:'Healthy',note:failed?`${plural(failed,'stage')} failed last cycle`:faults?'See your to-do list':`${plural(ran,'stage')} ran last cycle`,tone:problems?'warn':''});
  if(blocked){
    const today=facts.find(f=>f.k==='sent'),health=facts.find(f=>f.k==='health');
    if(today)today.note='Delivery paused at last check';
    if(health?.value==='Healthy')Object.assign(health,{value:'Needs attention',note:'Outreach blocked',tone:'warn'});
  }
  return {tone,title,sub,facts,ctl,failedRun,runLog:failedRun&&httpUrl(ctl.run.url)||''};
}
// Use the last published readiness and current workflow separately. A stopped
// schedule and a blocked sender can both be true.
export function launchPanel(s,e,{stopped=false,token=false,busy=false,secrets=null}={}){
  const r=s?.send_readiness,o=s?.outreach||{},f=s?.funnel||{};
  if(!r)return '';
  const blockers=Array.isArray(r.blockers)?r.blockers.filter(Boolean):[];
  const postal=blockers.some(b=>b.code==='postal_address_missing');
  const inline=postal&&stopped&&token&&secrets&&!secrets.has('SENDER_POSTAL_ADDRESS');
  const facts=[[s.totals?.sites,'sites'],[o.ready,'queued'],[o.verified_ready,'inboxes verified'],[f.won,'links won']]
    .filter(([n])=>Number.isSafeInteger(n)&&n>=0).map(([n,label])=>n+' '+label).join(' / ');
  const mode={blocked:'Outreach blocked',drafts:'Drafts only',off:'Research only',sending:'Automatic outreach configured'}[r.effective]||'Status unavailable';
  const details=blockers.filter(b=>!postal||b.code!=='postal_address_missing').map(b=>e(String(b.fix||b.code||''))).join(' ');
  return `<div class="launch-strip" data-launch="${e(String(r.effective))}">
    <div><strong>Last check &middot; ${mode}</strong><span>${facts}</span></div>
    ${r.effective==='blocked'&&details?`<p>${details}</p>`:''}
    ${inline?`<label for="launch-postal">One-time setup for automatic email</label>
      <input id="launch-postal" type="text" maxlength="300" autocomplete="off" spellcheck="false" aria-describedby="launch-help" placeholder="Postal address for the email footer" ${busy?'disabled':''}>
      <p id="launch-help">Run now encrypts and saves this address for your email footer. Leave it blank to run research and link checks while email stays blocked.</p>`:
      postal?`<p>Postal address missing at last check. ${secrets?.has('SENDER_POSTAL_ADDRESS')?'Saved since then. The next cycle checks it.':'<button type="button" class="linklike" data-ap="open-connect" data-field="SENDER_POSTAL_ADDRESS">Set sender address</button>'}</p>`:''}
    </div>`;
}
export function heroPanel(s,h,{control=null,now=Date.now(),todo=0,busy='',token=false,next=null,tab=currentApTab()}={}){
  const {escapeHTML:e,niceTime}=h,x=heroStatus(s,{control,now,todo,next,when:niceTime}),ctl=x.ctl;
  const fact=f=>`<div class="hero-fact${f.tone?' '+f.tone:''}" data-fact="${f.k}"><dt>${e(f.label)}</dt><dd><strong>${e(f.value)}</strong>${f.pct!=null?`<span class="hero-meter" aria-hidden="true"><i data-w="${f.pct}"></i></span>`:''}<small>${e(f.note)}</small></dd></div>`;
  // GitHub's own view, only when GitHub answered: whether the schedule is on and how the latest run went.
  const run=ctl?.run,ok={success:'✓ succeeded',failure:'✗ failed',cancelled:'cancelled',skipped:'skipped'}[run?.conclusion]||String(run?.conclusion||'').replaceAll('_',' ');
  const gh=ctl?`<p class="hero-gh"><span>${ctl.enabled?'Schedule on':'Schedule stopped'}</span>${run?`<span>${ctl.running?`Run started ${e(agoAt(run.started,now))}`:`Last run ${e(ok)} ${e(agoAt(run.started,now))}`}${httpUrl(run.url)?` · <a href="${e(run.url)}" target="_blank" rel="noopener noreferrer">${ctl.running?'watch live':'run log'} ↗</a>`:''}</span>`:''}</p>`:'';
  // Stop is off once GitHub says the schedule is stopped and nothing runs; but never while the last Stop asked to be pressed
  // again (a run it could not cancel, or could not list, may still be sending where these listings do not show it: R6C-2).
  const running=!!ctl?.running;
  // data-tab (DASH-M2): on a phone, tabs other than Today get a one-line hero with Run and Stop (styles.css); showApTab keeps it current.
  return `<section class="hero hero-${x.tone}" data-tab="${AP_TABS.includes(tab)?tab:'overview'}" aria-labelledby="hero-title"><div class="hero-top"><div class="hero-state"><span class="hero-dot" aria-hidden="true"></span><div><p class="hero-eyebrow">Autopilot status</p><h2 id="hero-title">${e(x.title)}</h2><p class="hero-sub">${e(x.sub)}</p></div></div>
    <div class="hero-buttons"><button type="button" class="ap-run" id="hero-run" data-ap="run" ${running||busy?'disabled':''}>${busy==='run'?'Starting…':running?'Running…':'▶ Run now'}</button><button type="button" class="ap-stop" id="hero-stop" data-ap="stop" ${ctl&&!ctl.enabled&&!running&&!ui.stopAgain||busy?'disabled':''}>${busy==='stop'?'Stopping…':'■ Stop'}</button><button type="button" class="hero-settings" id="hero-settings" data-ap="connect" aria-expanded="${!!ui.showConnect}">⚙ Settings</button></div></div>
    ${launchPanel(s,e,{stopped:x.tone==='off',token,busy,secrets:ui.configured?.secrets})}
    ${x.runLog?`<a class="hero-next hero-log" href="${e(x.runLog)}" target="_blank" rel="noopener noreferrer">Open the run log ↗</a>`:''}${next&&x.tone!=='run'&&x.tone!=='off'&&!x.failedRun?`<button type="button" class="linklike hero-next" data-ap="goto-todo">Go to your to-do list →</button>`:''}<dl class="hero-facts">${x.facts.map(fact).join('')}</dl>${gh}${token?'':'<p class="hero-gh hero-hint">This browser has no saved connection. Use your connected browser profile or <button type="button" class="linklike" data-ap="open-connect">add it in Settings</button>.</p>'}</section>`;
}

// ---- Owner actions sent from this browser, until a published run shows them applied ----
// Kept in this browser, and in this device's slot on GitHub (syncSlot: a cycle applies it even if this page never opens
// again). Each one is keyed so a later choice replaces an earlier one (resume after pause, skip after sent).
// A mark: {x:{id|site,a,at}, at (the tap), sent, d (digest of the dispatched input), sent_at, tries, lost?, hold?,
// sd? (digests of the slot contents that carried it), t? (a prospect's keyed token, so the slot carries it while the vault is
// locked here), vault? (the run that got it could not open the vault: it waits for the vault, DOA-2)}.
const PENDING=local('linkforge-owner-actions',{});
export function pendingKey(x){const a=String(x?.a||'');return x?.site?'site:'+x.site:(a==='form_sent'||a==='form_skip'?'form:':a==='permit_contact'||a==='revoke_contact'?'permission:':a.startsWith('partner_')?'partner:':a.startsWith('restore_')?'restore:':a+':')+x?.id}
/** Decisions on partnership and restoration proposals: their records live in their own vault ledgers, not among the prospects. */
const LEDGER_ACTION=/^(?:partner|restore)_/;
/** Whether a partnership or restoration record shows the action (a record gone from the vault counts as settled). */
function ledgerShown(x,map){
  if(!(map instanceof Map))return false;const r=map.get(x?.id);if(!r)return true;
  if(x.a==='partner_approve')return r.status!=='proposed';
  if(x.a==='partner_reject')return r.status==='rejected'||!['proposed','approved'].includes(r.status);
  if(x.a==='restore_dismiss')return r.status!=='proposed';
  return r.status!=='proposed'||r.verify_now===true||!!r.validation&&String(r.validation.at||'')>=String(r.owner_applied_at||'\uffff');
}
/**
 * Whether the published data already shows an action's effect (then it is no longer pending). "I placed it" counts as shown
 * once its check is queued in the vault (verify_now), or a check ran after the tap (`since`): found or not, the task then
 * says what the check saw.
 */
export function actionShown(x,{byId=null,paused=null,since='',partners=null,restorations=null}={}){
  if(x?.site){if(!Array.isArray(paused))return false;const on=paused.includes(x.site);return x.a==='pause_site'?on:!on}
  if(LEDGER_ACTION.test(String(x?.a||'')))return ledgerShown(x,String(x.a).startsWith('partner_')?partners:restorations);
  if(!byId)return false;
  if(['permit_contact','revoke_contact'].includes(x.a)){const p=[...byId.values()].find(p=>p.permission_scope===x.id);if(!p)return true;const r=p.contact_permission;return !!r&&r.scope===x.id&&String(r.changed_at||'')>=String(since||'')&&(x.a==='revoke_contact'?!!r.revoked_at:!r.revoked_at)}
  const p=byId.get(x?.id);if(!p)return true;
  if(x.a==='decided')return !!p.owner_decided_at||(!p.awaiting_us&&!needsOwner(p));
  if(x.a==='form_sent'||x.a==='form_skip')return p.status!=='form_ready';
  if(x.a==='link_placed'){const e=p.exchange;return e?.verify_now===true||!!since&&String(e?.verify_checked_at||'')>=String(since)||!['their_link_live','accepted'].includes(e?.status)}
  if(x.a==='skip')return p.status==='owner_skipped';
  return true;
}
/** The digests of the lists that carried a mark: its dispatch, and the slot contents it was in. */
const digestsOf=m=>[m?.d,...(Array.isArray(m?.sd)?m.sd:[])].filter(d=>typeof d==='string'&&d);
/**
 * A run published that it applied (or refused) exactly this dispatch, or a slot content that carried this mark:
 * summary.owner_actions.recent carries its digest. A list the run held because its vault was closed is not applied (heldFor).
 */
export const acknowledged=(m,s)=>{const ds=digestsOf(m);return ds.length>0&&Array.isArray(s?.owner_actions?.recent)&&s.owner_actions.recent.some(r=>ds.includes(r?.input))};
/** A run got this mark's list but could not open the vault, so it applied nothing (summary.owner_actions.held, DOA-2). */
export const heldFor=(m,s)=>{const ds=digestsOf(m);return ds.length>0&&Array.isArray(s?.owner_actions?.held)&&s.owner_actions.held.some(r=>ds.includes(r?.input))};
/**
 * When a dispatch counts as lost: nothing queued or running, the latest run finished over DEPLOY_GRACE ago (its results are on
 * the dashboard by then), and either a cycle published after the dispatch without applying it, or LOST_AFTER has passed.
 * A lost dispatch is sent again, at most MAX_TRIES times.
 */
export const DEPLOY_GRACE=5*60e3,LOST_AFTER=60*60e3,MAX_TRIES=3;
/**
 * Drop marks a run acknowledged or the data now reflects. A mark dispatched more than `ttl` ago is dropped too (a run that
 * never happened: the task shows again). A mark that was never dispatched (kept while Autopilot was stopped, a dispatch that failed,
 * or one set back to unsent) is the owner's tap still on its way: it is kept until it is sent or the data shows it, up to
 * `keep` (30 days), so a Pause or a "Never contact" tapped before a weekend Stop still travels with the next run.
 * A mark that was dispatched but that no published run applied is set back to unsent ({lost:true}) once the dispatch
 * is lost (see above): GitHub cancels a waiting run whenever another is queued in the same concurrency group (the next cron
 * slot, the waker, Run now), so it is sent again instead of showing "queued" for 36 h.
 * While GitHub says Autopilot is stopped (`control.enabled === false`), whoever stopped it (■ Stop here or on another device,
 * or GitHub's own Actions page) cancelled every run that had not finished, so an action no run acknowledged is the owner's tap
 * still on its way: it is kept on this device again (hold 'stopped'), so ▶ Run here takes it along and it goes out by itself
 * once Autopilot is on again (R6C-1). A dispatched one counts only when GitHub had answered it before that status was read
 * (`readAt`, ms): a dispatch answered later is not something that status can speak for. Sending one twice is harmless (each
 * action carries its tap time and the run applies only the newest, owner-actions.mjs). This is checked before the `ttl` limit,
 * and bounded by `keep` from the tap instead: a device closed for more than 36 h after the dispatch (a phone shut over a
 * weekend) still finds the tap kept when it opens again (R7C-1).
 * A mark whose list a run got but could not apply because the vault was closed (heldFor) waits for the vault ({vault:true}):
 * it is neither lost nor sent again (each re-send would start another cycle that cannot open it either), and the slot on
 * GitHub carries it to the first cycle that can (DOA-2). It is kept up to `keep` from the tap.
 */
export const KEEP_UNSENT=30*864e5;
export function prunePending(marks,{prospects=null,paused=null,summary=null,control=null,readAt=NaN,now=Date.now(),ttl=36*36e5,keep=KEEP_UNSENT,partnerships=null,restorations=null}={}){
  const byId=Array.isArray(prospects)?new Map(prospects.map(p=>[p?.id,p])):null,out={};
  const idMap=l=>Array.isArray(l)?new Map(l.filter(x=>x&&typeof x==='object').map(x=>[x.id,x])):null,partners=idMap(partnerships),rsMap=idMap(restorations);
  const last=Date.parse(control?.run?.updated||control?.run?.started||''),published=Date.parse(summary?.generated_at||'');
  const idle=!!control&&!control.error&&!control.running&&!(last>now-DEPLOY_GRACE),stopped=!!control&&!control.error&&control.enabled===false;
  for(const [k,mark] of Object.entries(marks&&typeof marks==='object'?marks:{})){
    const {vault:_was,...m}=mark&&typeof mark==='object'?mark:{}; // whether it still waits for the vault is decided again below
    // A dispatched mark expires `ttl` after its dispatch, not after the tap: a kept action sent days after the tap is still
    // watched for a lost run like any other dispatch (R5C-2).
    const at=Date.parse(m?.at||''),sentAt=Date.parse(m?.sent_at||'')||at;
    if(!m?.x||!Number.isFinite(at)||acknowledged(m,summary)||actionShown(m.x,{byId,paused,since:m.at,partners,restorations:rsMap}))continue;
    if(heldFor(m,summary)){if(now-at<=keep)out[k]={...m,vault:true};continue}
    // The stopped check comes before the dispatched limit: a tap whose run a Stop elsewhere cancelled is kept on this device
    // however long this device was closed (a phone shut over a weekend), up to `keep` from the tap like any kept tap (R7C-1).
    if(stopped&&(m.sent?sentAt<=readAt:m.hold!=='stopped'||m.lost)){if(now-at<=keep)out[k]={...m,sent:false,lost:false,hold:'stopped'};continue}
    if(m.sent?now-sentAt>ttl:now-at>keep)continue;
    if(m.sent&&idle&&(published>sentAt||now-sentAt>LOST_AFTER)){out[k]={...m,sent:false,lost:true};continue}
    out[k]=m;
  }
  return out;
}
function pendingMarks(vp,s,now,ctl=null){
  // `readAt`: when the GitHub state on screen was asked for (the request went out after this moment).
  const all=PENDING.get()||{},kept=prunePending(all,{prospects:vp,paused:Array.isArray(s?.paused_sites)?s.paused_sites:null,summary:s,control:ctl,readAt:ui.controlAt||NaN,now,partnerships:ui.vault?.partnerships||null,restorations:ui.vault?.restorations||null});
  if(JSON.stringify(kept)!==JSON.stringify(all))PENDING.set(kept);
  return kept;
}
/** Actions not dispatched yet (kept while stopped, a failed dispatch, or a lost one set back to unsent): a new tap or one of these starts a dispatch. */
export const unsentMarks=marks=>Object.values(marks||{}).filter(m=>m?.x&&!m.sent).slice(-50);
/**
 * What a dispatch carries: every action no published run has acknowledged yet, sent or not (the newest 50 by tap time).
 * GitHub cancels a run that waits behind another as soon as a newer one is queued, so a second tap during a cycle used to
 * cancel the run that carried the first one; now the newer run carries both. Replays are harmless: each action carries its
 * tap time and the run applies only the newest (owner-actions.mjs).
 */
export const carryMarks=(marks,summary=null)=>Object.values(marks||{}).filter(m=>m?.x&&!acknowledged(m,summary))
  .sort((a,b)=>String(a.at).localeCompare(String(b.at))).slice(-50);
const queuedForms=marks=>Object.fromEntries(Object.values(marks||{}).filter(m=>m.x.a==='form_sent'||m.x.a==='form_skip').map(m=>[m.x.id,m.at]));
/**
 * What goes out by itself: lost dispatches (up to MAX_TRIES), and actions kept while Autopilot was stopped, once GitHub shows it
 * switched on again (▶ Run pressed on another device, or Settings): they reach the first run after any restart, not only a
 * ▶ Run pressed here. Never while stopped, sending, or a run is queued or running.
 */
export function resendDue(marks){return Object.values(marks||{}).some(m=>m?.x&&!m.sent&&!m.vault&&(m.lost&&(m.tries||0)<MAX_TRIES||m.hold==='stopped'))}
/**
 * Where an action kept while Autopilot was stopped (hold 'stopped') stands, from what GitHub says now (R5UI-4): 'stopped',
 * 'unknown' (GitHub could not be asked), 'running' (sent once the current run ends), 'sending' (autoResend sends it now) or
 * 'waiting' (nothing sends it by itself: Send now). The page never says "sending now" unless it is.
 */
export function keptState(ctl,{token=false,diagOk=false}={}){
  if(!ctl||ctl.error)return 'unknown';
  if(ctl.enabled===false)return 'stopped';
  if(ctl.running)return 'running';
  return token&&diagOk?'sending':'waiting';
}
/** The words for a kept action in each state: the to-do card, the Sites tag and its title, a Prospects or Contact-forms row. */
const KEPT={
  stopped:{card:'Kept on this device: applied when you press ▶ Run on this device, or sent from here once Autopilot is on again (Autopilot is stopped)',tag:'on ▶ Run',title:'Autopilot is stopped: kept on this device and applied when you press Run on this device',row:'kept on this device until ▶ Run'},
  unknown:{card:'Kept on this device: GitHub could not be asked whether Autopilot is on, so it waits here (▶ Run on this device takes it along)',tag:'kept here',title:'GitHub could not be asked whether Autopilot is on: kept on this device',row:'kept on this device (GitHub could not be asked whether Autopilot is on)'},
  running:{card:'Kept on this device: sent when the current run ends',tag:'after this run',title:'Kept while Autopilot was stopped: sent when the current run ends',row:'sent when the current run ends'},
  sending:{card:'Kept while Autopilot was stopped: sending it now that Autopilot is on again',tag:'sending…',title:'Kept while Autopilot was stopped: sending it now that Autopilot is on again',row:'sending it now'},
  waiting:{card:'Kept while Autopilot was stopped: not sent yet (use Send now on the Today tab)',tag:'not sent',title:'Kept while Autopilot was stopped: not sent yet (Send now on the Today tab)',row:'not sent yet'}};
const keptWords=k=>KEPT[k]||KEPT.stopped;
/**
 * The same for an action whose run GitHub cancelled before it applied it (a lost dispatch, set back to unsent): "sending it
 * again" only when autoResend sends it now ('sending', fewer than MAX_TRIES tries); otherwise what will happen to it (R6UI-2).
 * While Autopilot is stopped such an action is kept on this device (prunePending), so it reads as kept.
 */
const LOST={
  sending:{card:'Not applied yet (GitHub cancelled the waiting run): sending it again…',tag:'resending',title:'The run that should have applied it was cancelled: sending it again',row:'sending it again'},
  running:{card:'Not applied yet (GitHub cancelled the waiting run): sent again when the current run ends',tag:'after this run',title:'The run that should have applied it was cancelled: sent again when the current run ends',row:'sent again when the current run ends'},
  waiting:{card:'Not applied yet (GitHub cancelled the waiting run): not sent again yet (use Send now above)',tag:'not sent',title:'The run that should have applied it was cancelled: not sent again yet (Send now on the Today tab)',row:'not sent again yet (Send now on the Today tab)'},
  unknown:{card:'Not applied yet (GitHub cancelled the waiting run): GitHub could not be asked whether Autopilot is on, so it waits here (▶ Run on this device takes it along)',tag:'kept here',title:'The run that should have applied it was cancelled; GitHub could not be asked whether Autopilot is on: kept on this device',row:'kept on this device (GitHub could not be asked whether Autopilot is on)'},
  failed:{card:`Not applied after ${MAX_TRIES} tries: use Send again above`,tag:'not applied',title:`Not applied after ${MAX_TRIES} tries: Send again on the Today tab`,row:`not applied after ${MAX_TRIES} tries (Send again on the Today tab)`}};
/** A mark whose run could not open the vault (DOA-2): it waits for the vault, nothing sends it again. */
const VAULT_WAIT={card:'Waiting for the vault: the last run could not open it, so the first run that can applies it',tag:'waits for the vault',
  title:'The last run could not open its vault: the first run that can applies it',row:'waits until the vault opens'};
/** The words for a mark nothing is sending right now (kept, lost, or waiting for the vault), or null for one that is on its way. */
function heldWords(q,keptAt){
  if(q?.vault)return VAULT_WAIT;
  if(q?.hold==='stopped')return keptWords(keptAt);
  if(!q?.lost||q.sent)return null;
  if(keptAt==='stopped')return keptWords('stopped');
  return (q.tries||0)>=MAX_TRIES?LOST.failed:LOST[keptAt]||LOST.unknown;
}
function autoResend(marks,{token=false,stopped=false,ctl={}}={}){
  if(resendDue(marks)&&token&&!stopped&&ctl.enabled===true&&!sending&&!ctl.running&&!ctl.error&&control.diagnosisOk(ui.diag)){clearTimeout(flushTimer);flushTimer=setTimeout(flushOwnerActions,0)}
}

// ---- Your to-do: every owner task in one list, most important first, each with a one-tap action ----
export const TODO_PRIO={blocker:10,token:15,decision:20,overdue:30,reply:40,form:50,due:55,funding:60,settings:70,alert:80,index:90};
const GMAIL_DRAFTS='https://mail.google.com/mail/u/0/#drafts',DFS_BILLING='https://app.dataforseo.com/',WEBCLAW_DASH='https://webclaw.io/dashboard';
const gmailSearch=q=>'https://mail.google.com/mail/u/0/#search/'+encodeURIComponent(q);
const lastReply=p=>[...(p?.history||[])].reverse().find(x=>x?.type==='reply');
/**
 * The reply as Autopilot stored it (up to REPLY_KEPT characters, outreach.mjs): all of it is quoted, so a fee or a condition named
 * late in it is on screen (R5UI-3). `quoteCut`: it is that long, so it may go on in Gmail.
 */
const REPLY_KEPT=600;
const replyQuote=r=>{const t=r?.excerpt?String(r.excerpt).slice(0,REPLY_KEPT):'';return {quote:t,quoteCut:t.length>=REPLY_KEPT}};
const freshDraft=p=>{const d=p?.reply_draft;return !!d?.at&&d.mode==='draft'&&!(Date.parse(d.at)<Date.parse(p.last_reply_at||''))};
/**
 * The to-do model: {items, count, needsVault}. Each item: {key, prio, tone, kind, title, meta?, detail?, quote?, snippet?, form?,
 * actions:[{type:'do',a,id|site}|{type:'link',href}|{type:'ap',ap,field?}|{type:'tab',tab}|{type:'copy',part}], count, queued?}.
 * With the vault open, replies, return links and contact forms are listed one by one; locked, they are counted from the public
 * summary and the item asks for the vault. Plain text only: the panel escapes everything.
 */
export function todoItems(s,{prospects=null,pending={},pasted={},now=Date.now(),tokenProblem=false,searchKey=false,formLimit=3,held=null,runUrl='',keyOpens=false}={}){
  const P=TODO_PRIO,items=[],att=(s?.attention||[]).filter(a=>a&&typeof a==='object'),said=code=>att.find(a=>a.code===code)?.message||'';
  const add=x=>items.push({count:1,tone:'normal',actions:[],queued:pending?.[x.key]||null,...x});
  // Alerts that ask the owner for something (notes stay in the engine room); funding questions become one item.
  const fund=[];
  // Every code maps to a working action (alertActions); self-healing notes stay in Engine health (DASH-3).
  for(const a of att){
    if(!['action','warn'].includes(a.level)||OWNER_CODES.has(a.code)||NOTE_ONLY.has(a.code))continue;
    if(FUNDING_CODES.has(a.code)){fund.push(a);continue}
    const acts=alertActions(a,{s,runUrl,keyOpens}),settings=acts.some(x=>x.ap==='open-connect'),blocker=a.level==='action';
    const site=a.code==='site_failing'&&String(a.message||'').match(/^([a-z0-9.-]+\.[a-z]{2,}):/i)?.[1];
    add({key:'alert:'+a.code,prio:blocker?P.blocker:settings?P.settings:P.alert,tone:blocker?'urgent':'warn',kind:settings?'settings':'alert',
      ...(site?{title:`${site} is failing`,detail:named(sentences(String(a.message).slice(site.length+1).trim(),a.fix))}:ALERT_TITLE[a.code]?{title:ALERT_TITLE[a.code],detail:named(sentences(a.message,a.fix))}:{title:named(a.message),detail:named(a.fix)}),actions:acts});
  }
  if(fund.length){
    const level=fund.some(a=>a.level==='action')?'warn':'normal';
    // "Top up" only when a DataForSEO login is saved; without one the question is whether to connect it at all.
    const dfs=s?.capabilities?.connections?.dataforseo?.status,verb=dfs==='missing'||(!dfs&&s?.capabilities?.dataforseo===false)?'Connect':'Top up';
    // searchKey: a Webclaw or Brave key is saved, so the item asks only about DataForSEO.
    add({key:'funding',prio:P.funding,tone:level,kind:'funding',title:searchKey?`${verb} DataForSEO to find more prospects`:`${verb} DataForSEO or add a Webclaw key to find more prospects`,
      detail:fund.map(a=>a.message).join(' '),note:'Free sources keep running by themselves; how discovery is funded is your call.',
      actions:[{type:'link',href:DFS_BILLING,label:'DataForSEO billing'},...(searchKey?[]:[{type:'ap',ap:'open-connect',field:'WEBCLAW_API_KEY',label:'Add a Webclaw key'}])]});
  }
  // A required setup row that is missing (DASH-4): one tap to its field (the vault key: the unlock, where a new key is made).
  for(const r of setupRows(s).filter(x=>x.required&&!x.done))add({key:'setup:'+(r.field||'LINKFORGE_DATA_KEY'),prio:P.settings,tone:'urgent',kind:'settings',title:`Set up: ${r.label}`,
    detail:`Needed. ${r.unlocks}`,actions:[r.ap?{type:'ap',ap:r.ap,label:'Set up the vault key'}:settingsAct(r.field)]});
  if(tokenProblem)add({key:'token',prio:P.token,tone:'urgent',kind:'settings',title:'Your GitHub control token needs a fix',detail:'Run, Stop and one-tap actions do not work until it does. Settings shows exactly which permission is missing.',actions:[{type:'ap',ap:'open-connect',label:'Open Settings'}]});
  let needsVault=false;
  if(Array.isArray(prospects)){
    const byReply=(a,b)=>String(a.last_reply_at||'').localeCompare(String(b.last_reply_at||''));
    for(const p of prospects.filter(needsOwner).sort(byReply)){
      const r=lastReply(p),cond=CONDITION_WORDS[p.condition]||(p.condition?'another condition':'see their reply');
      add({key:'decided:'+p.id,prio:P.decision,tone:'urgent',kind:'decision',title:`${p.domain} said yes, with a condition: ${cond}`,
        meta:[`For ${p.site}`,p.last_reply_at&&`replied ${agoAt(p.last_reply_at,now)}`].filter(Boolean).join(' · '),...replyQuote(r),
        detail:p.condition==='paid'?'A fee needs your explicit approval. Autopilot never agrees to terms by itself.':freshDraft(p)?'A draft answer is in Gmail Drafts: edit it to say yes or no, then send.':'Your call: answer in the same Gmail thread.',
        actions:[{type:'link',href:gmailSearch(p.email||p.domain),label:'Open in Gmail'},{type:'do',a:'decided',id:p.id,label:'Mark handled'}]});
    }
    // (A reply whose automatic answer only waits for the send window or tomorrow's credits is not on the owner's list.)
    for(const p of prospects.filter(x=>x?.awaiting_us&&!needsOwner(x)&&!answerDue(x,now)).sort(byReply)){
      const r=lastReply(p),drafted=freshDraft(p);
      add({key:'decided:'+p.id,prio:P.reply,tone:'warn',kind:'reply',title:`${p.domain} replied${drafted?': your answer is drafted':''}`,
        meta:[`For ${p.site}`,p.last_reply_at&&`replied ${agoAt(p.last_reply_at,now)}`].filter(Boolean).join(' · '),...replyQuote(r),
        detail:drafted?'Autopilot wrote an answer into Gmail Drafts: check it and press Send.':'Answer in the same Gmail thread.',
        // The draft for this publisher, not the whole Drafts folder (in drafts mode it also holds every pitch).
        actions:[drafted?{type:'link',href:gmailSearch('in:drafts '+(p.email||p.domain)),label:'Open the draft'}:{type:'link',href:gmailSearch(p.email||p.domain),label:'Open in Gmail'},{type:'do',a:'decided',id:p.id,label:'Mark handled'}]});
    }
    for(const p of exchangeView(prospects,now).filter(x=>x.exchange.status==='their_link_live')){
      const x=p.exchange,late=lateOwed(x,now),url=httpUrl(x.their_url),anchor=naturalAnchor(x,p),page=httpUrl(x.partner_page);
      // After "I placed it": checked since (and not found), or waiting for the check the vault already holds.
      const placed=Date.parse(x.owner_placed_at||''),checked=Number.isFinite(placed)&&Date.parse(x.verify_checked_at||'')>=placed;
      // Tried since the tap but the page never loaded (404, 5xx, a bot wall): no longer "checking", it is a task again (P4).
      const tried=Number.isFinite(placed)&&!checked&&Date.parse(x.return_checked_at||'')>=placed;
      const waiting=x.verify_now===true&&!tried&&!pending?.['link_placed:'+p.id];
      add({key:'link_placed:'+p.id,prio:late?P.overdue:P.due,tone:late?'urgent':'warn',kind:'link',title:`Add your return link for ${p.domain}`,
        meta:`${late?'Overdue since':'Due by'} ${shortDate(utcDay(x.owed_by))||'—'} · on ${x.partner_site}`,
        ...(checked?{note:`Checked ${agoAt(x.verify_checked_at,now)}: your link to their article was not found on that page yet. It must be in the body text (not a sidebar or a comment); then tap I placed it again.`}
          :tried?{note:`Autopilot could not load that page when it checked ${agoAt(x.return_checked_at,now)} (no answer, or an error page), so it cannot see your link yet. It tries again every run: make sure the page is public and loads.`}:{}),
        detail:`They linked to ${p.site}. On your page “${x.partner_title||x.partner_page||'on '+x.partner_site}”, link to their article inside the body text, with a natural anchor such as “${anchor}”.`,
        snippet:url?returnLinkHtml(url,anchor):'',
        ...(waiting?{queued:{x:{id:p.id,a:'link_placed'},at:x.owner_placed_at||'',sent:true,checking:true}}:{}),
        // Two taps: copy the HTML and open the page in one, then "I placed it". Not while the page could not be loaded: the
        // check the tap asks for is already queued (verify_now) and retried every run, so a tap there would change nothing (R5UI-2).
        actions:[...(url&&page?[{type:'copyopen',part:'h',href:page,label:'Copy HTML & open your page'}]:url?[{type:'copy',part:'h',label:'Copy HTML'}]:page?[{type:'link',href:page,label:'Open your page'}]:[]),...(tried?[]:[{type:'do',a:'link_placed',id:p.id,label:'I placed it'}])]});
    }
    // Contact forms are one card: the next few messages, each with its own one-tap buttons; the rest are one tap away.
    // Held: a paused site's messages, and any to a publisher the owner said never to contact (they are not offered here).
    const all=formQueueView(prospects),forms=formQueueView(prospects,held||{}).filter(p=>!pasted?.[p.id]),heldN=all.length-formQueueView(prospects,held||{}).length;
    const q=p=>pending?.['form:'+p.id]||null,waiting=forms.filter(p=>!q(p));
    const row=p=>{const m=p.form_message,url=httpUrl(m.form_url);return {key:'form:'+p.id,id:p.id,domain:p.domain,queued:q(p),subject:String(m.subject||''),body:String(m.body||''),url,
      meta:[`for ${p.site}`,m.at&&`prepared ${agoAt(m.at,now)}`,p.exchange?.via==='form'&&p.exchange.status==='offered'&&`offers a link from ${p.exchange.partner_site}`].filter(Boolean).join(' · ')}};
    // Contact forms are optional and count as one task in the headline, so the card names them so and shows no count badge.
    if(forms.length)add({key:'forms',prio:P.form,kind:'form',count:waiting.length,title:waiting.length?`${plural(waiting.length,'optional contact-form message')} to paste`:'Contact-form messages: all marked',
      note:`${FORMS_NOTE}${heldN?` ${plural(heldN,'message')} for a paused site or a publisher you skipped ${heldN===1?'is':'are'} held, not shown.`:''}`,
      detail:'These publishers publish no email address. Copy each message into their form and send it yourself; Autopilot never submits a form.',
      rows:[...waiting.slice(0,formLimit),...forms.filter(q)].map(row),more:Math.max(0,waiting.length-formLimit),
      actions:waiting.length>formLimit?[{type:'ap',ap:'goto-forms',label:`See all ${waiting.length}`}]:[]});
  }else{
    // Locked: counts from the public summary; acting on each one needs the vault.
    const t=ownerTasks(s),mode=s?.sender?.reply_mode||'draft',unlock={type:'ap',ap:'unlock',label:'Unlock to act'};
    if(t.owner)add({key:'decisions',prio:P.decision,tone:'urgent',kind:'decision',count:t.owner,vault:true,title:t.owner===1?'A publisher said yes, with a condition':`${t.owner} publishers said yes, with a condition`,
      detail:said('owner_decision_pending')||'A fee, a link back or a guest post: your call. Autopilot never agrees to terms by itself.',actions:[{type:'link',href:GMAIL_INBOX,label:'Open Gmail'},unlock]});
    if(t.other)add({key:'replies',prio:P.reply,tone:'warn',kind:'reply',count:t.other,vault:true,title:t.other===1?'A reply waits for your answer':`${t.other} replies wait for your answer`,
      detail:said('replies_waiting')||(mode==='draft'?'Autopilot drafts an answer in Gmail Drafts for each one: check it and press Send.':'Answer them in the same Gmail thread.'),
      actions:[{type:'link',href:mode==='draft'?GMAIL_DRAFTS:GMAIL_INBOX,label:mode==='draft'?'Open Gmail Drafts':'Open Gmail'},unlock]});
    if(t.overdue)add({key:'links-overdue',prio:P.overdue,tone:'urgent',kind:'link',count:t.overdue,vault:true,title:t.overdue===1?'A return link you promised is overdue':`${t.overdue} return links you promised are overdue`,detail:'The publisher already linked to you. Unlock to see the exact page and the HTML to paste.',actions:[unlock]});
    if(t.owed>t.overdue)add({key:'links-due',prio:P.due,tone:'warn',kind:'link',count:t.owed-t.overdue,vault:true,title:`${plural(t.owed-t.overdue,'return link')} due within 7 days`,detail:'Unlock to see the exact page and the HTML to paste.',actions:[unlock]});
    if(t.forms)add({key:'forms',prio:P.form,kind:'form',count:t.forms,vault:true,title:`${plural(t.forms,'optional contact-form message')} to paste`,detail:'These publishers publish no email address. Unlock to see each message, copy it and open their form.',note:FORMS_NOTE,actions:[unlock]});
    needsVault=items.some(x=>x.vault);
  }
  const ix=s?.indexation,blocking=toInt(ix?.blocking??(ix?.sites||[]).reduce((a,x)=>a+(Number(x?.critical)||0),0));
  if(blocking)add({key:'index',prio:P.index,kind:'index',count:1,title:`${plural(blocking,'page')} on your sites can't be indexed`,detail:'A 404, a server error, noindex or a canonical pointing elsewhere: Google ignores the page and links to it are wasted.',actions:[{type:'tab',tab:'index',label:'Open Indexation'}]});
  items.sort((a,b)=>a.prio-b.prio);
  // The headline count: each reply, return link and alert is one thing; the contact forms together are one (they are optional).
  const open=items.filter(x=>!x.queued&&x.count>0);
  return {items,needsVault,count:open.filter(x=>x.kind!=='form').reduce((a,x)=>a+x.count,0)+(open.some(x=>x.kind==='form')?1:0)};
}
const FORMS_NOTE='Optional: all of them count as one task in your to-do total.';
const KIND_LABEL={decision:'Decision',reply:'Reply',link:'Return link',form:'Contact form',settings:'Settings',funding:'Discovery',alert:'Alert',index:'Indexation'};
/** A stable element id from an item key (the in-place refresh restores focus by id, so it must not depend on list order). */
const sid=k=>String(k).replace(/[^a-z0-9_-]/gi,'_');
export function todoPanel(model,h,{vaultOpen=false,token=false,lastActions=null,marks={},now=Date.now(),unlockError='',stopped=false,keptAt=stopped?'stopped':'sending',recoveryHtml=''}={}){
  const {escapeHTML:e,n}=h,{items}=model;
  const btn=(a,x,primary)=>{const cls=primary?'primary':'secondary',id=`td-${sid(x.key)}-${sid(a.a||a.ap||a.type+(a.part||''))}`;
    if(a.type==='link')return `<a class="${cls} td-btn" id="${id}" href="${e(a.href)}" target="_blank" rel="noopener noreferrer">${e(a.label)} ↗</a>`;
    if(a.type==='do')return `<button type="button" class="${cls} td-btn" id="${id}" data-ap="do" data-act="${e(a.a)}" ${a.site?`data-site="${e(a.site)}"`:`data-id="${e(a.id)}"`}>${e(a.label)}</button>`;
    if(a.type==='copy')return `<button type="button" class="${cls} td-btn ap-copy" id="${id}" data-ap="copy" data-copy="tdh-${sid(x.key)}">${e(a.label)}</button>`;
    // Copy and open in one tap: the link opens the page itself (no pop-up blocker), the click copies on the way.
    if(a.type==='copyopen')return `<a class="${cls} td-btn ap-copy" id="${id}" href="${e(a.href)}" target="_blank" rel="noopener noreferrer" data-ap="copyopen" data-copy="tdh-${sid(x.key)}">${e(a.label)} ↗</a>`;
    if(a.type==='tab')return `<button type="button" class="${cls} td-btn" id="${id}" data-ap="goto-tab" data-tab="${e(a.tab)}">${e(a.label)} →</button>`;
    return `<button type="button" class="${cls} td-btn" id="${id}" data-ap="${e(a.ap)}"${a.field?` data-field="${e(a.field)}"`:''}>${e(a.label)}${a.ap==='unlock'?'':' →'}</button>`};
  const item=x=>{
    const q=x.queued,acts=x.actions,k=sid(x.key);
    const form=x.form?`<details class="td-form" data-keep="tdf-${e(x.key)}"${ui.open['tdf-'+x.key]?' open':''}><summary>Show the message</summary><div class="ap-copyhead"><span>Subject</span><button type="button" class="outline-btn ap-copy" id="tdc-${k}-s" data-ap="copy" data-copy="tdf-${k}-s">Copy subject</button></div><input id="tdf-${k}-s" class="ap-form-copy" type="text" readonly value="${e(x.form.subject)}" aria-label="Subject"><div class="ap-copyhead"><span>Message</span><button type="button" class="outline-btn ap-copy" id="tdc-${k}-b" data-ap="copy" data-copy="tdf-${k}-b">Copy message</button></div><textarea id="tdf-${k}-b" class="ap-form-copy" rows="7" readonly aria-label="Message">${e(x.form.body)}</textarea></details>`:'';
    const state=q?queuedNote(x.key,q,keptAt):acts.length?`<div class="td-actions">${acts.map((a,j)=>btn(a,x,j===0)).join('')}</div>`:'';
    // The contact-form card: one compact row per message. "Copy message & open form" is one tap; the details are for reading.
    const rows=x.rows?.length?`<ul class="td-rows">${x.rows.map(r=>{const id=`tdf-${sid(r.key)}`;return `<li class="td-row${r.queued?' td-done':''}" data-key="${e(r.key)}"><div class="td-row-top"><strong>${e(r.domain)}</strong><small>${e(r.meta)}</small></div>
      ${r.queued?queuedNote(r.key,r.queued,keptAt):`<details class="td-form" data-keep="${id}"${ui.open[id]?' open':''}><summary>Show the message</summary><div class="ap-copyhead"><span>Subject</span><button type="button" class="outline-btn ap-copy" id="${id}-cs" data-ap="copy" data-copy="${id}-s">Copy subject</button></div><input id="${id}-s" class="ap-form-copy" type="text" readonly value="${e(r.subject)}" aria-label="Subject for ${e(r.domain)}"><div class="ap-copyhead"><span>Message</span><button type="button" class="outline-btn ap-copy" id="${id}-cb" data-ap="copy" data-copy="${id}-b">Copy message</button></div><textarea id="${id}-b" class="ap-form-copy" rows="7" readonly aria-label="Message for ${e(r.domain)}">${e(r.body)}</textarea></details>
      <div class="td-actions td-actions-sm">${r.url?`<a class="primary td-btn ap-copy" id="${id}-open" href="${e(r.url)}" target="_blank" rel="noopener noreferrer" data-ap="copyopen" data-copy="${id}-b">Copy message &amp; open form ↗</a>`:`<button type="button" class="primary td-btn ap-copy" id="${id}-copy" data-ap="copy" data-copy="${id}-b">Copy message</button>`}<button type="button" class="secondary td-btn" id="${id}-sent" data-ap="do" data-act="form_sent" data-id="${e(r.id)}">Mark sent</button><button type="button" class="secondary td-btn" id="${id}-skip" data-ap="do" data-act="form_skip" data-id="${e(r.id)}">Skip</button></div>`}</li>`}).join('')}</ul>${x.more?`<p class="td-meta">${n(x.more)} more waiting.</p>`:''}`:'';
    return `<li class="td-item td-${x.tone}${q?' td-done':''}" data-key="${e(x.key)}"><div class="td-head"><span class="td-kind">${e(KIND_LABEL[x.kind]||'To do')}</span>${x.count>1&&x.kind!=='form'?`<span class="td-count">${n(x.count)}</span>`:''}</div>
      <p class="td-title">${e(x.title)}</p>${x.meta?`<p class="td-meta">${e(x.meta)}</p>`:''}${x.quote?`<blockquote class="td-quote${ui.open['q:'+x.key]?' td-quote-open':''}" id="tdqt-${k}"><span class="td-quote-text">“${e(x.quote)}${x.quoteCut?'…':''}”</span></blockquote><button type="button" class="linklike td-more" data-ap="quote-more" data-key="${e(x.key)}" data-more="${x.quoteCut?'Show more of the reply':'Show the whole reply'}" aria-controls="tdqt-${k}" aria-expanded="${!!ui.open['q:'+x.key]}">${ui.open['q:'+x.key]?'Show less':x.quoteCut?'Show more of the reply':'Show the whole reply'}</button>`:''}${x.note&&x.kind==='link'?`<p class="td-detail td-checked">${e(x.note)}</p>`:''}${x.detail?`<p class="td-detail">${e(x.detail)}</p>`:''}${x.note&&x.kind!=='link'?`<p class="td-detail">${e(x.note)}</p>`:''}
      ${x.snippet?`<code class="td-snippet" id="tdh-${k}">${e(x.snippet)}</code>`:''}${form}${rows}${state}</li>`};
  const list=Object.values(marks||{}),unsent=sending?[]:list.filter(m=>!m.sent&&!m.vault),kept=unsent.filter(m=>stopped||m.hold==='stopped');
  const failed=unsent.filter(m=>!kept.includes(m)&&(m.tries||0)>=MAX_TRIES),retrying=unsent.filter(m=>!kept.includes(m)&&m.lost&&(m.tries||0)<MAX_TRIES);
  const other=unsent.filter(m=>!kept.includes(m)&&!failed.includes(m)&&!retrying.includes(m));
  const la=lastActions&&typeof lastActions==='object'&&Date.parse(lastActions.at||'')?lastActions:null;
  const notes=[stopped?`<p class="td-note td-warn"><b>Autopilot is stopped.</b> ${kept.length?`${plural(kept.length,'action')} you tapped ${kept.length===1?'is':'are'} kept on this device until Autopilot runs again: ▶ Run on this device takes ${kept.length===1?'it':'them'} along, and this page sends ${kept.length===1?'it':'them'} by itself once Autopilot is switched on elsewhere (it checks every minute while it is open).`:'One-tap actions are kept on this device until Autopilot runs again (▶ Run on this device takes them along); nothing starts by itself.'} <button type="button" class="linklike" id="td-run" data-ap="run">▶ Run now</button></p>`
      :kept.length?`<p class="td-note td-warn">${keptNote(kept.length,keptAt)}</p>`:'',
    retrying.length?`<p class="td-note td-warn">${retryNote(retrying.length,keptAt)}</p>`:'',
    failed.length?`<p class="td-note td-warn">${plural(failed.length,'action')} still not applied after ${MAX_TRIES} tries. <button type="button" class="linklike" id="td-resend-f" data-ap="resend">Send again</button></p>`:'',
    other.length?`<p class="td-note td-warn">${plural(other.length,'action')} not sent to Autopilot yet. <button type="button" class="linklike" id="td-resend-o" data-ap="resend">Send now</button></p>`:'',
    la?`<p class="td-note">The run ${e(agoAt(la.at,now))} applied ${plural(toInt(la.applied),'action')} you sent${toInt(la.rejected)?`; ${n(toInt(la.rejected))} could not be applied (${e(Object.keys(la.rejected_by||{}).map(k=>k.replaceAll('_',' ')).join(', ')||'see the run log')})`:''}.</p>`:''].join('');
  const unlock=model.needsVault&&!vaultOpen?`<form class="td-unlock" data-unlock><label for="td-key">Unlock to see each one and act on it</label>${recoveryHtml}<div class="td-unlock-row"><input id="td-key" type="password" autocomplete="off" placeholder="Vault key (LINKFORGE_DATA_KEY)" minlength="16" required><button class="primary" type="submit">Unlock</button></div>${unlockError?`<p class="td-err" role="alert">${e(unlockError)}</p>`:'<small>Decrypted in this browser only; the key never leaves this device.</small>'}</form>`:'';
  const open=items.filter(x=>!x.queued).length;
  // Locked: the first task comes first, then the unlock form, so a phone shows a real task without scrolling.
  const body=items.length?`<ol class="td-list">${items.slice(0,1).map(item).join('')}</ol>${unlock}${items.length>1?`<ol class="td-list" start="2">${items.slice(1).map(item).join('')}</ol>`:''}`
    :`${unlock}<div class="td-empty"><span aria-hidden="true">✓</span><div><strong>Nothing needs you today.</strong><p>Autopilot keeps finding, verifying and pitching on its own. New tasks appear here.</p></div></div>`;
  return `<section class="panel td-panel" aria-labelledby="td-title"><div class="panel-head"><div><h2 id="td-title" tabindex="-1">Your to-do ${model.count?`<span class="td-total">${n(model.count)}</span>`:''}</h2><p>${open?'Most important first. One tap each; Autopilot does the rest.':items.length?'Everything here is on its way to Autopilot.':'All clear.'}</p></div></div><div class="panel-pad td-body">${notes}${body}</div></section>`;
}
let sending=false; // a dispatch is on its way (its marks are not "unsent")
/** The to-do note for actions whose run GitHub cancelled (lost dispatches): "sending again" only when it is (R6UI-2). */
function retryNote(n,keptAt){
  const acts=`${plural(n,'action')} did not reach a run (GitHub cancels a run that waits behind another)`,they=n===1?'it waits':'they wait',it=n===1?'it':'them';
  if(keptAt==='unknown')return `${acts}. GitHub could not be asked whether Autopilot is on, so ${they} here: ▶ Run on this device takes ${it} along.`;
  if(keptAt==='running')return `${acts}: sent again when the current run ends.`;
  if(keptAt==='waiting')return `${acts}: not sent again yet. <button type="button" class="linklike" id="td-resend-r" data-ap="resend">Send now</button>`;
  return `${acts}: sending again.`;
}
/** The to-do note for actions kept while Autopilot was stopped, once GitHub no longer says it is stopped (R5UI-4). */
function keptNote(n,keptAt){
  const it=n===1?'it':'them',acts=plural(n,'action');
  if(keptAt==='unknown')return `${acts} kept on this device while Autopilot was stopped. GitHub could not be asked whether Autopilot is on, so ${n===1?'it waits':'they wait'} here: ▶ Run on this device takes ${it} along.`;
  if(keptAt==='running')return `${acts} kept while Autopilot was stopped: sent when the current run ends.`;
  if(keptAt==='waiting')return `${acts} kept while Autopilot was stopped: not sent yet. <button type="button" class="linklike" id="td-resend" data-ap="resend">Send now</button>`;
  return `${acts} kept while Autopilot was stopped: sending ${it} now that it is on again. <button type="button" class="linklike" id="td-resend" data-ap="resend">Send now</button>`;
}
const queuedNote=(key,q,keptAt='stopped')=>{
  const held=q.checking?null:heldWords(q,keptAt);
  const what=q.checking?'Checking: Autopilot looks for your link on that page in its next run (usually within the hour); this card updates by itself'
    :held?held.card
    :q.sent?'Queued: Autopilot applies it in its next run (usually 5–10 minutes; this card updates by itself)'
    :q.hold==='error'?'Not sent yet: use Send now above':'Queued: sending it to Autopilot…';
  const did=q.x?.a==='form_skip'?'Skipped':q.x?.a==='form_sent'?'Marked sent':q.x?.a==='link_placed'?'Marked placed':q.x?.a==='decided'?'Marked handled':q.x?.a==='skip'?'Never contact':'Sent';
  return `<p class="td-queued" tabindex="-1" id="tdq-${sid(key)}" data-queued="${String(key).replace(/[&<>"']/g,'')}"><span><span aria-hidden="true">✓ </span>${what}</span><small>${did}${q.checking?'':' from this device'} ${agoAt(q.at)}. It leaves this list once that run has published.</small></p>`;
};

// ---- Progress you can feel: this week against last week, 14 days of sends and inflow, the queue's runway, inflow by source ----
/**
 * One row per UTC day for the last `days` days (oldest first): emails sent (the daily history, else the verification ledger,
 * which lists every day with activity in its last 14 days, so a missing day there means none), first pitches and follow-ups
 * when the history splits them, and new prospects with a usable address (null where nothing was recorded).
 */
export function dailySeries(s,{days=14,now=Date.now()}={}){
  const hist=new Map((s?.history||[]).filter(x=>x?.date).map(x=>[x.date,x])),led=s?.capabilities?.verifier?.ledger;
  const ledger=new Map((Array.isArray(led)?led:[]).filter(x=>x?.date).map(x=>[x.date,x])),today=utcDay(now),ledFrom=Array.isArray(led)?utcDay(now-13*864e5):null;
  const out=[];
  for(let i=days-1;i>=0;i--){
    const date=utcDay(Date.parse(today+'T12:00:00Z')-i*864e5),hx=hist.get(date),lx=ledger.get(date);
    const sent=hx?.sent!=null?toInt(hx.sent):lx?.emails_sent!=null?toInt(lx.emails_sent):ledFrom&&date>=ledFrom?0:null;
    const split=hx?.first_pitches!=null&&hx?.followups!=null&&hx?.sent!=null;
    out.push({date,sent,first:split?toInt(hx.first_pitches):null,follow:split?toInt(hx.followups):null,newEmail:hx?.new_with_email!=null?toInt(hx.new_with_email):null,cap:hx?.cap!=null?toInt(hx.cap):null});
  }
  return out;
}
/**
 * This week (the last 7 UTC days, today included) against the 7 days before, from the daily history (counts only): emails sent,
 * and new replies, positive replies, links won and 3-way exchanges offered (growth of the cumulative counts). A count first
 * recorded inside a window starts from its first value there ({since}); null where nothing was recorded.
 */
export function weekCompare(s,{now=Date.now()}={}){
  const H=(s?.history||[]).filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(String(x?.date||''))).sort((a,b)=>a.date.localeCompare(b.date));
  const today=utcDay(now),day=k=>utcDay(Date.parse(today+'T12:00:00Z')-k*864e5);
  const valueOn=(d,k)=>{let v=null;for(const x of H){if(x.date>d)break;if(x[k]!=null&&Number.isFinite(Number(x[k])))v=Number(x[k])}return v};
  const growth=(k,from,to)=>{const end=valueOn(to,k);if(end==null)return null;let start=valueOn(from,k),since=null;
    if(start==null){const first=H.find(x=>x.date>from&&x.date<=to&&x[k]!=null&&Number.isFinite(Number(x[k])));if(!first)return null;start=Number(first[k]);since=first.date}
    return {value:Math.max(0,end-start),since}};
  const series=dailySeries(s,{days:14,now}),sum=xs=>{const v=xs.filter(x=>x.sent!=null);return v.length?{value:v.reduce((a,x)=>a+x.sent,0),since:null}:null};
  const span=(from,to,rows)=>({emails:sum(rows),replies:growth('replied',from,to),positive:growth('positive',from,to),won:growth('won',from,to),exchanges:growth('exchanges_offered',from,to)});
  return {now:span(day(7),today,series.slice(7)),prev:span(day(14),day(7),series.slice(0,7)),from:day(6),to:today};
}
/**
 * Ready prospects against the daily cap, and the 7-day average of new prospects with a usable address. Inboxes the owner holds
 * (a paused site, a skipped publisher: outreach.held_owner) can never be sent while held, so they are not runway (as for the
 * waker and the stall watchdog); `held` says how many.
 */
export function runway(s,{now=Date.now()}={}){
  const o=s?.outreach||{},all=toInt(o.ready??s?.funnel?.ready),held=Math.min(all,toInt(o.held_owner)),ready=all-held,cap=toInt(o.cap_today??s?.capabilities?.daily_send_cap);
  const week=dailySeries(s,{days:7,now}).filter(x=>x.newEmail!=null),inflow=week.length?week.reduce((a,x)=>a+x.newEmail,0)/week.length:null;
  const base={ready,held,cap,days:cap?ready/cap:null,inflow,inflowDays:week.length,mode:s?.capabilities?.outreach_mode||o.mode||'off',estimate:false};
  // DASH-1: about half of all mailbox checks fail, so a queued inbox is not a pitch. With the split by cost (to_verify) and a
  // pass rate (the engine's credits per email, else valid / checks over the last 7 ledger days, at least 10 checks), the
  // runway is an estimate: verified inboxes plus the queue times the rate, at the slower of the cap and the checks a day.
  if(o.to_verify==null||o.sendable_now==null)return base;
  const v=s?.capabilities?.verifier||{},cpe=v.credits_per_email!=null?Number(v.credits_per_email):NaN;
  let rate=null,rateFrom='';
  if(Number.isFinite(cpe)&&cpe>0){rate=Math.min(1,1/cpe);rateFrom='credits_per_email'}
  else{const from=utcDay(now-6*864e5),L=(Array.isArray(v.ledger)?v.ledger:[]).filter(x=>String(x?.date||'')>=from),checks=L.reduce((a,x)=>a+toInt(x.checks),0);
    if(checks>=10){rate=Math.min(1,L.reduce((a,x)=>a+toInt(x.valid),0)/checks);rateFrom='ledger'}}
  if(rate==null)return base;
  const verified=capacityToday(s,{now}).verified,queue=toInt(o.to_verify)+toInt(o.retry_later),sends=verified+queue*rate;
  const checksDay=toInt(v.daily_limit)+toInt(v.hunter_daily_limit),perDay=cap?Math.min(cap,checksDay?checksDay*rate:cap):checksDay*rate;
  return {...base,estimate:true,rate,rateFrom,verified,queue,sends,perDay,days:perDay>0?sends/perDay:null};
}
export const SOURCE_INFO={neighbour:['Link neighbourhood','Sites that pages we already qualified recommend','free'],cited:['Pages our articles cite','Publishers our own articles link to','free'],
  deepdive:['Publisher deep-dive','A better page on publishers found before','free'],hn:['Hacker News stories','Articles linked from Hacker News','free'],
  search:['Search','Google searches (Webclaw first, then DataForSEO, then Brave)','paid'],linkgap:['Competitor link gap','Pages that link to a competitor','paid'],second_look:['Second look','Qualified pages re-checked for an address','free']};
/** Inflow by source over 7 days (summary.sources7d), the most productive first; null for an older summary without it. */
export function sourceRows(s){
  const src=s?.sources7d;if(!src||typeof src!=='object'||Array.isArray(src))return null;
  const order=Object.keys(SOURCE_INFO);
  return Object.entries(src).filter(([k,v])=>/^[a-z][a-z_]{0,23}$/.test(k)&&v&&typeof v==='object')
    .map(([k,v])=>({name:k,label:SOURCE_INFO[k]?.[0]||k.replaceAll('_',' '),what:SOURCE_INFO[k]?.[1]||'',cost:SOURCE_INFO[k]?.[2]||'free',candidates:toInt(v.candidates),qualified:toInt(v.qualified),with_email:toInt(v.with_email)}))
    .sort((a,b)=>b.with_email-a.with_email||b.qualified-a.qualified||(order.indexOf(a.name)>>>0)-(order.indexOf(b.name)>>>0));
}
const SHORT_DATE=new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}); // built once (DASH-P2)
const shortDate=d=>{const t=new Date(String(d)+'T12:00:00Z');return Number.isNaN(t.getTime())?String(d||''):SHORT_DATE.format(t)};
/**
 * A 14-day column chart as inline SVG (no library, no inline styles: the CSP forbids them). One series, or two stacked
 * (first pitches under follow-ups) with a 2px gap; 4px rounded tops; a threshold line for the daily cap; the extreme and
 * the latest value labelled; a native tooltip per day; a hidden table carries every value for screen readers.
 */
export function barChart(rows,{e,id,title,unit,cap=null,stack=null,empty='No data yet'}){
  const W=336,H=128,T=18,B=20,X=4,n=rows.length||1,slot=(W-2*X)/n,bw=Math.min(14,slot-6),base=H-B;
  const vals=rows.map(r=>r.value),known=vals.filter(v=>v!=null);
  if(!known.length)return `<figure class="pg-fig"><figcaption>${e(title)}</figcaption><p class="pg-empty">${e(empty)}</p></figure>`;
  const max=Math.max(1,cap||0,...known),y=v=>base-(base-T)*(v/max);
  const top=(x,yt,yb,w,r)=>{r=Math.min(r,(yb-yt),w/2);return `M${x.toFixed(1)} ${yb.toFixed(1)}V${(yt+r).toFixed(1)}Q${x.toFixed(1)} ${yt.toFixed(1)} ${(x+r).toFixed(1)} ${yt.toFixed(1)}H${(x+w-r).toFixed(1)}Q${(x+w).toFixed(1)} ${yt.toFixed(1)} ${(x+w).toFixed(1)} ${(yt+r).toFixed(1)}V${yb.toFixed(1)}Z`};
  const peak=Math.max(...known),last=rows.length-1;
  const one=(v,u)=>v===1?u.replace(/(ch|sh)es$/,'$1').replace(/s$/,''):u;
  const cols=rows.map((r,i)=>{const x=X+slot*i+(slot-bw)/2,parts=r.parts&&r.value?r.parts.map((v,j)=>[v,stack[j]]).filter(([v])=>v>0):[];
    const label=`${shortDate(r.date)}: ${r.value==null?'not recorded':`${r.value} ${one(r.value,unit)}`}${parts.length?` (${parts.map(([v,l])=>`${v} ${one(v,l.toLowerCase())}`).join(', ')})`:''}`;
    let marks='';
    if(r.value==null)marks=`<rect class="pg-none" x="${x.toFixed(1)}" y="${(base-2).toFixed(1)}" width="${bw.toFixed(1)}" height="2" rx="1"/>`;
    else if(r.value>0&&r.parts&&r.parts[0]>0&&r.parts[1]>0){const mid=y(r.parts[0]);marks=`<rect class="pg-a" x="${x.toFixed(1)}" y="${(mid+1).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0,base-mid-1).toFixed(1)}"/><path class="pg-b" d="${top(x,y(r.value),mid-1,bw,4)}"/>`}
    else if(r.value>0)marks=`<path class="${stack&&!r.parts?'pg-t':r.parts&&r.parts[0]===0?'pg-b':'pg-a'}" d="${top(x,y(r.value),base,bw,4)}"/>`;
    const lab=r.value!=null&&r.value>0&&(i===last||r.value===peak)?`<text class="pg-val" x="${(x+bw/2).toFixed(1)}" y="${(y(r.value)-4).toFixed(1)}">${r.value}</text>`:'';
    const d=String(r.date).slice(8,10).replace(/^0/,'');
    return `<g class="pg-col"><title>${e(label)}</title><rect class="pg-hit" x="${(X+slot*i).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${H}"/>${marks}${lab}<text class="pg-x${i===last?' pg-today':''}" x="${(x+bw/2).toFixed(1)}" y="${H-6}">${d}</text></g>`}).join('');
  const capLine=cap?`<line class="pg-cap" x1="${X}" x2="${W-X}" y1="${y(cap).toFixed(1)}" y2="${y(cap).toFixed(1)}"/><text class="pg-caplabel" x="${X+1}" y="${(y(cap)-3).toFixed(1)}">cap ${cap}</text>`:'';
  // Days recorded before the split existed are drawn in grey, so the colours never claim a breakdown that was not recorded.
  const unsplit=stack&&rows.some(r=>r.value>0&&!r.parts);
  const legend=stack?`<p class="pg-legend" aria-hidden="true"><span><i class="pg-key pg-a"></i>${e(stack[0])}</span><span><i class="pg-key pg-b"></i>${e(stack[1])}</span>${unsplit?'<span><i class="pg-key pg-t"></i>Not split</span>':''}${cap?'<span><i class="pg-key pg-capkey"></i>Daily cap</span>':''}</p>`:'';
  const total=known.reduce((a,v)=>a+v,0);
  return `<figure class="pg-fig"><figcaption>${e(title)} <small>${e(`${total} in ${rows.length} days`)}</small></figcaption>${legend}
    <svg class="pg-chart" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false"><line class="pg-base" x1="${X}" x2="${W-X}" y1="${base}" y2="${base}"/>${capLine}${cols}</svg>
    <table class="sr-only"><caption>${e(title)}</caption><thead><tr><th scope="col">Day</th><th scope="col">${e(unit)}</th></tr></thead><tbody>${rows.map(r=>`<tr><th scope="row">${e(shortDate(r.date))}</th><td>${r.value==null?'not recorded':r.value}</td></tr>`).join('')}</tbody></table></figure>`;
}
/**
 * Today's brief: the six things that decide whether the work turns into links and traffic, each from the public summary's
 * own counts (never a placeholder): link recovery first, then missing search data, sending, measured outcomes, freshness and
 * reliability, and cost. A row whose source is not in the summary is left out rather than shown as zero.
 */
/**
 * The owner's decision queue from the public summary (counts only), ordered by leverage: [{key, n, tone, text, go?, field?}].
 * Every item is something only the owner can do; each has its one-tap place on this page.
 */
export function decisionQueue(s){
  const out=[],r=s?.restoration||{},pp=s?.partnership_pilot?.decisions||{},t=ownerTasks(s),bl=Array.isArray(s?.send_readiness?.blockers)?s.send_readiness.blockers:[];
  const fixes=Math.max(0,toInt(r.open_ours_confirmed)-toInt(r.owner_applied)),failed=toInt(r.validation_failed);
  if(fixes)out.push({key:'restore',n:fixes,tone:'bad',go:'backlinks',text:`Apply ${plural(fixes,'confirmed fix','confirmed fixes')} for pages of yours that backlinks reach broken (exact 301, backup and rollback ready), then tap "I applied it".`});
  if(failed)out.push({key:'restore_failed',n:failed,tone:'bad',go:'backlinks',text:`${plural(failed,'fix','fixes')} you marked applied ${failed===1?'is':'are'} not live yet.`});
  const FIELD={postal_address_missing:'SENDER_POSTAL_ADDRESS',sender_name_missing:'SENDER_NAME'};
  for(const b of bl.filter(x=>x&&FIELD[x.code]).slice(0,1))out.push({key:'sending',n:1,tone:'bad',field:FIELD[b.code],text:`Sending is blocked: set ${FIELD[b.code]} in Settings.`});
  if(bl.some(x=>x?.code==='recipient_permission_required'))out.push({key:'permission',n:1,tone:'warn',go:'prospects',text:'Review documented recipient permission in Acquire; no automatic email until it is recorded.'});
  if(t.replies)out.push({key:'replies',n:t.replies,tone:'warn',text:`Answer ${plural(t.replies,'publisher reply','publisher replies')} in Gmail.`});
  const cf=toInt(s?.partnership_pilot?.cite_first?.open);
  if(cf)out.push({key:'cite_first',n:cf,tone:'warn',go:'prospects',text:`Add ${plural(cf,'citation')} in WordPress (one link each, from an article of yours to a publisher's page on the same subject); their pitches wait for them.`});
  if(toInt(pp.waiting))out.push({key:'partnerships',n:toInt(pp.waiting),tone:'warn',text:`Approve or reject ${plural(toInt(pp.waiting),'partnership proposal')}.`});
  if(toInt(pp.approved_unsent))out.push({key:'partnerships_send',n:toInt(pp.approved_unsent),tone:'warn',text:`Send ${plural(toInt(pp.approved_unsent),'approved proposal')} from Gmail.`});
  if(t.forms)out.push({key:'forms',n:t.forms,tone:'warn',text:`Paste or skip ${plural(t.forms,'prepared contact-form message')}.`});
  return out;
}
export function briefPanel(s,h,{now=Date.now()}={}){
  const {escapeHTML:e,n,panel}=h,rows=[],num=x=>x!=null&&x!==''&&Number.isFinite(Number(x))?Number(x):null;
  const row=(key,label,tone,text,action='')=>rows.push(`<li class="brief-row ${tone}" data-brief="${key}"><span class="brief-mark" aria-hidden="true"></span><div><strong>${e(label)}</strong><p>${text}</p></div>${action}</li>`);
  const go=(field,label)=>`<button type="button" class="linklike brief-go" data-ap="open-connect" data-field="${e(field)}">${e(label)} →</button>`;
  // 0. Decisions only the owner can make, highest leverage first (top three shown): equity already earned and leaking, a fix that
  // did not take, sending blocked by a missing setting, replies, partnership proposals, form messages. Counts from the summary only.
  const missions=decisionQueue(s);
  if(missions.length)row('decisions','Your top decisions',missions[0].tone,e(missions.slice(0,3).map((m,i)=>`${i+1}. ${m.text}`).join(' ')+(missions.length>3?` (+${missions.length-3} more below)`:'')),
    missions[0].go==='backlinks'?`<button type="button" class="linklike brief-go" data-ap="goto-backlinks">Open the fixes →</button>`:missions[0].go==='prospects'?`<button type="button" class="linklike brief-go" data-ap="goto-tab" data-tab="prospects">Open Acquire →</button>`:missions[0].field?go(missions[0].field,'Fix it'):'');
  else if(s?.restoration&&s?.send_readiness)row('decisions','Your top decisions','good',e('Nothing waits for you.')); // never said without the data
  // 1. Recovery: our pages that earned links but now fail. "Confirmed" means seen failing again on a later check.
  const r=s?.restoration,b=s?.backlinks;
  if(r&&typeof r==='object'){
    const open=toInt(r.open_ours),conf=r.open_ours_confirmed==null?null:toInt(r.open_ours_confirmed),src=toInt(r.open_source),redirected=toInt(b?.redirected_target_pages);
    const parts=[open?`${plural(open,'page')} of ours that publishers link to ${open===1?'is':'are'} failing${conf==null?'':` (${n(conf)} confirmed, ${n(Math.max(0,open-conf))} being re-checked)`}`:'No failing page of ours has a live link pointing at it',
      src?`${plural(src,'link')} to ask a publisher to restore`:'',redirected?`${plural(redirected,'linked page')} now redirect (review only)`:'',`${n(toInt(r.resolved_30d))} resolved in 30 days`].filter(Boolean);
    row('recovery','Link recovery',conf?'bad':open||src?'warn':'good',e(parts.join(' · ')+'. Fixes are proposals for you to approve; nothing on your sites is changed.'),
      open||src?`<button type="button" class="linklike brief-go" data-ap="goto-backlinks">Review the proposals →</button>`:'');
  }
  // 2. Search data: without it page demand is estimated or assumed, and no traffic change can be measured.
  const c=s?.capabilities||{},sc=c.search_console?.connected===true,ga=c.analytics?.connected===true,bg=c.bing?.status==='connected'||c.connections?.bing?.status==='connected';
  const db=s?.stages?.rank?.result?.demand_basis;
  const conn=[['Search Console',sc],['Google Analytics',ga],['Bing',bg]].map(([k,on])=>`${k}: ${on?'connected':'not connected'}`).join(' · ');
  const basis=db&&typeof db==='object'?` Page demand behind the rankings: ${n(toInt(db.observed_gsc))} observed, ${n(toInt(db.estimate_dataforseo))} estimated, ${n(toInt(db.imputed_prior))} assumed.`:'';
  row('data','Search data',!sc&&!ga?'bad':sc&&ga&&bg?'good':'warn',e(conn+'.'+basis+(sc?'':' Traffic and click changes cannot be measured until Search Console is connected.')),sc?'':go('GSC_SERVICE_ACCOUNT_JSON','Connect Search Console'));
  // 3. Sending: the gate's own verdict and the first blocker's fix.
  const sr=s?.send_readiness;
  if(sr&&typeof sr==='object'){
    const bl=Array.isArray(sr.blockers)?sr.blockers.filter(x=>x&&typeof x==='object'):[];
    const FIELD={postal_address_missing:'SENDER_POSTAL_ADDRESS'};
    row('sending','Sending',sr.effective==='sending'?'good':sr.effective==='blocked'?'bad':'warn',
      e((sr.effective==='sending'?'Automatic sending is on.':sr.effective==='drafts'?'Draft mode: pitches are saved as Gmail drafts for you to send.':sr.effective==='blocked'?`Paused: ${String(bl[0]?.fix||'a required setting is missing')}`:`Mode: ${String(sr.effective||sr.configured_mode||'off')}.`)+(bl.length>1?` (+${bl.length-1} more)`:'')),
      bl[0]&&FIELD[bl[0].code]?go(FIELD[bl[0].code],'Fix it'):'');
  }
  // 4. Outcomes per unique publisher, matured cohorts only, with the 95% interval and the sample size.
  const po=s?.publisher_outcomes;
  if(po&&typeof po==='object'){
    const rr=po.reply_rate||{},pct=x=>`${Math.round(1000*Number(x||0))/10}%`,L=po.links||{};
    const rate=num(rr.rate)!=null&&toInt(rr.n)?`reply rate ${pct(rr.rate)} (95% interval ${pct(rr.low)}–${pct(rr.high)}, n=${n(toInt(rr.n))})`:'no matured publishers yet';
    row('outcomes','Outcomes',toInt(L.earned_editorial_domains)?'good':'warn',
      e(`${n(toInt(po.publishers_contacted))} publishers contacted, ${n(toInt(po.matured))} matured (${n(toInt(po.mature_days)||21)}+ days): ${rate}; ${n(toInt(po.positive))} positive, ${n(toInt(po.won))} won. Earned editorial domains: ${n(toInt(L.earned_editorial_domains))}; links that predate outreach: ${n(toInt(L.existing_domains))}.`)+(po.exploratory?' <small>Small sample: read as direction, not proof.</small>':''));
  }
  // 5. Freshness and reliability of this very summary.
  const at=Date.parse(s?.generated_at||''),age=Number.isFinite(at)?(now-at)/36e5:null,st=s?.stages&&typeof s.stages==='object'?Object.entries(s.stages):[];
  const failed=st.filter(([,v])=>v&&v.ok===false).map(([k])=>k),g=s?.public_guard;
  if(age!=null)row('fresh','Freshness and reliability',age>30||failed.length?'bad':age>8?'warn':'good',
    e(`Last cycle ${agoAt(at,now)}${s._source==='github'?' (read from GitHub)':s._source==='deployed'?' (read from the deployed copy: GitHub did not answer, so it may lag)':''}${num(s.duration_s)!=null?`, ${n(toInt(s.duration_s))} s`:''}${num(s.http_total?.requests)!=null?`, ${n(toInt(s.http_total.requests))} requests`:''}. `+
      (failed.length?`${plural(failed.length,'stage')} failed: ${failed.slice(0,4).join(', ')}${failed.length>4?'…':''}.`:st.length?`No stage failed (${n(st.length)} ran or were skipped by rule).`:'')+
      (g&&(toInt(g.withheld)||toInt(g.dropped_keys))?` The public summary gate withheld ${n(toInt(g.withheld))} value(s) and dropped ${n(toInt(g.dropped_keys))} key(s): see the run log.`:'')));
  // 6. Cost against the caps, and spending made outside Autopilot from the same account.
  const sp=s?.spend;
  if(sp&&typeof sp==='object'&&num(sp.month_usd)!=null){
    const usd=x=>`$${Number(x||0).toFixed(2)}`,m=Number(sp.month_usd),cap=num(sp.monthly_cap_usd),ext=num(sp.external?.last_7d_usd);
    row('cost','Cost',cap&&m>=cap?'bad':cap&&m>=0.8*cap?'warn':'good',
      e(`DataForSEO ${usd(m)} this month${cap!=null?` of ${usd(cap)}`:''}; today ${usd(sp.today_usd)}${num(sp.daily_cap_usd)!=null?` of ${usd(sp.daily_cap_usd)}`:''}.${ext?` Outside Autopilot, same account: ${usd(ext)} in 7 days (counted against the caps).`:''}${num(sp.balance_usd)!=null?` Balance ${usd(sp.balance_usd)}.`:''}`));
  }
  return panel('Today at a glance','Your decisions, recovery, data, sending, outcomes, freshness and cost, from the latest cycle',`<ul class="brief-list">${rows.join('')}</ul>`);
}
export function progressPanel(s,h,{now=Date.now()}={}){
  const {escapeHTML:e,n,panel}=h,w=weekCompare(s,{now}),series=dailySeries(s,{days:14,now});
  const tile=(label,cur,prev)=>{const v=cur?.value,p=prev?.value,d=v!=null&&p!=null?v-p:null;
    const delta=d==null?`<small class="pg-d">${v==null?'not recorded yet':cur.since?`counted since ${e(shortDate(cur.since))}`:'no data for last week'}</small>`
      :`<small class="pg-d ${d>0?'up':d<0?'down':''}">${d>0?`<span aria-hidden="true">▲</span> ${n(d)} more than`:d<0?`<span aria-hidden="true">▼</span> ${n(-d)} fewer than`:'Same as'} last week (${n(p)})</small>`;
    return `<div class="pg-tile"><span>${e(label)}</span><strong>${v==null?'—':n(v)}</strong>${delta}</div>`};
  const tiles=`<div class="pg-week">${tile('Emails sent',w.now.emails,w.prev.emails)}${tile('Replies',w.now.replies,w.prev.replies)}${tile('Positive replies',w.now.positive,w.prev.positive)}${tile('Links won',w.now.won,w.prev.won)}${tile('Exchanges offered',w.now.exchanges,w.prev.exchanges)}</div>`;
  const capNow=toInt(s?.outreach?.cap_today??s?.capabilities?.daily_send_cap)||null,split=series.some(r=>r.first!=null);
  const sends=barChart(series.map(r=>({date:r.date,value:r.sent,parts:r.first!=null&&r.sent!=null?[r.first,r.follow]:null})),{e,id:'pg-sent',title:'Emails sent per day',unit:'emails',cap:capNow,stack:split?['First pitches','Follow-ups']:null,empty:'Sends per day appear after the next cycle.'});
  const inflow=barChart(series.map(r=>({date:r.date,value:r.newEmail})),{e,id:'pg-new',title:'New prospects with a usable address',unit:'prospects',empty:'Counted per day from the next cycle on.'});
  const f=s?.funnel||{},rate=f.contacted?Math.round(1000*(f.replied||0)/f.contacted)/10:0;
  const all=`<p class="pg-all"><b>All time:</b> ${n(f.contacted)} publishers contacted · ${n(f.replied)} replies${f.contacted?` (${rate}%)`:''} · ${n(f.positive)} positive · ${n(f.won)} links won${f.existing_links?` · ${n(f.existing_links)} already linking`:''}</p>`;
  return panel('This week',`The last 7 days against the 7 before (${shortDate(w.from)} – ${shortDate(w.to)})`,`<div class="panel-pad pg-body">${tiles}<div class="pg-charts">${sends}${inflow}</div>${all}</div>`);
}
export function pipelinePanel(s,h,{now=Date.now()}={}){
  const {escapeHTML:e,n,panel}=h,r=runway(s,{now}),rows=sourceRows(s);
  const days=r.days,tone=days==null?'':days<3?'bad':days<7?'warn':'good';
  const pace=r.estimate?Math.max(1,Math.round(r.perDay)):r.cap,est=r.estimate?' (estimate)':'';
  const headline=r.estimate&&days==null?`${n(r.ready)} prospects ready to pitch`:!r.cap?`${n(r.ready)} prospects ready to pitch`:days<1?`Less than a day of pitches left at ${pace} a day${est}`:`About ${n(Math.round(days))} day${Math.round(days)===1?'':'s'} of pitches left at ${pace} a day${est}`;
  const why=r.estimate?` Estimate: about ${Math.round(100*r.rate)}% of queued inboxes pass the mailbox check (${r.rateFrom==='ledger'?'valid answers of the last 7 days':'emails per credit, 7 days'}), so the ${n(r.queue)} waiting for one give about ${n(Math.round(r.queue*r.rate))} emails${r.verified?`, plus ${n(r.verified)} verified now`:''}.`:'';
  const flow=(r.inflow==null?`New prospects per day are counted from the next cycle on.${r.held?` ${n(r.held)} ready inboxes are held (paused sites or publishers you skipped) and not counted.`:''}`
    :`${n(r.ready)} ready now${r.held?` (and ${n(r.held)} held: paused sites or publishers you skipped)`:''}; about ${n(Math.round(r.inflow))} new ones with a usable address arrive a day (last ${r.inflowDays} day${r.inflowDays===1?'':'s'}).${r.cap&&r.inflow<r.cap?' Inflow is the limit: every new source helps.':r.cap?' Inflow keeps up with sending.':''}`)+why;
  const run=`<div class="pg-runway ${tone}"><p class="pg-head">${e(headline)}</p><span class="pg-track" aria-hidden="true"><i data-w="${days==null?0:Math.min(100,Math.round(100*days/14))}"></i></span><small>${e(flow)}${r.mode!=='send'?` ${r.mode==='draft'?'Drafts mode: pitches are written into Gmail Drafts.':'Sending is off.'}`:''}</small></div>`;
  const conn=s?.capabilities?.connections?.dataforseo,broke=!!conn?.out_of_funds||s?.spend?.balance_usd===0;
  // Searches still run without DataForSEO funds while Brave is saved, or Webclaw is neither stopped nor out of budget (paused).
  const w=s?.spend?.webclaw,alt=!!s?.spend?.brave||(!!w&&!w.blocked&&!w.paused);
  let src;
  if(rows){
    // The second look re-checks pages already found and qualified: it adds addresses, not new finds, so it is not in "found".
    const second=rows.find(x=>x.name==='second_look'),found=rows.filter(x=>x!==second);
    const max=Math.max(1,...rows.map(x=>x.with_email)),tot=k=>found.reduce((a,x)=>a+x[k],0),sl=second?.with_email||0;
    const tag=x=>x.cost==='paid'?(broke&&!(x.name==='search'&&alt)?'<span class="tag amber">paid · paused</span>':'<span class="tag blue">paid</span>'):'<span class="tag green">free</span>';
    const line=x=>x===second?`${n(x.candidates)} qualified pages re-checked · ${n(x.with_email)} usable addresses found`:`${n(x.candidates)} found · ${n(x.qualified)} qualified · ${n(x.with_email)} with a usable address`;
    src=`<ul class="pg-sources">${rows.map(x=>`<li class="${x.candidates?'':'pg-idle'}"><div class="pg-src-top"><strong>${e(x.label)}</strong>${tag(x)}<b class="pg-src-n">${n(x.with_email)}</b></div><span class="pg-track" aria-hidden="true"><i data-w="${Math.round(100*x.with_email/max)}"></i></span><small>${line(x)}${x.what?` · ${e(x.what)}`:''}</small></li>`).join('')}</ul>
      <p class="ap-note">Last 7 days: ${n(tot('candidates'))} new publishers found, ${n(tot('qualified'))} qualified, <b>${n(tot('with_email')+sl)}</b> with an address the send rules accept${sl?` (${n(sl)} of them from the second look)`:''}.</p>`;
  }else{
    const p=s?.stages?.prospects?.result;
    src=`<p class="ap-note">Counts per source appear after the next cycle.${p?` Last cycle: ${n(p.candidates)} found, ${n(p.qualified)} qualified, ${n(p.with_email)} with a usable address.`:''}</p>`;
  }
  return panel('Prospect pipeline','How long the queue lasts, and where new publishers come from',`<div class="panel-pad pg-body">${run}<h3 class="ap-sub">Where new prospects come from <small>(7 days)</small></h3>${src}</div>`);
}

// ---- Backlinks: counts in public (SEC-1); each link only from the vault, decrypted in this browser ----
/** How often links are re-read (BL-6 ledger cadence and the pitched-page checks of outreach.mjs checkLinks). */
const BL_CADENCE='Linked pages are re-checked every 14 days; pitched pages every 4 days for 150 days.';
const BL_REASON={page_gone:'page gone',link_removed:'link removed',redirected:'page now redirects elsewhere'};
const BL_UNVERIFIABLE={challenge:'bot challenge page',truncated:'page too large to read to the end',empty_body:'empty page',robots_disallowed:'blocked by robots.txt'};
// Failures are shown in red; a redirect to a healthy page of yours is not a failure and is shown plainly (BL_TARGET_OK).
const BL_TARGET={not_found:'your page answers 404',server_error:'your page has a server error',redirect:'your page redirects (re-checking where it ends)',noindex:'your page is noindex',
  canonical_elsewhere:'your page is canonical elsewhere',redirect_offsite:'your page redirects off your sites',redirect_loop:'your page\'s redirects loop'};
const BL_TARGET_OK={redirect_ok:'301 to a healthy page of yours',redirect_review:'temporary redirect to a healthy page of yours'};
const BL_FLAG={rel_degraded:'was followed, now is not',moved_to_boilerplate:'moved out of the article',noindexed:'',canonicalized:'',target_changed:'now points to another page of yours'};
const BL_ORDER={missing:0,lost:1,unverifiable:2,live:3};
export const BL_ROWS=200;
const blReason=k=>k?own(BL_REASON,k)||String(k).replaceAll('_',' '):'';
const blUnverifiable=(code,http)=>{const m=/^http_(\d{3})$/.exec(String(code||''));if(m)return `HTTP ${m[1]}`;if(own(BL_UNVERIFIABLE,code))return own(BL_UNVERIFIABLE,code);
  return toInt(http)&&toInt(http)!==200?`HTTP ${toInt(http)}`:code?String(code).replaceAll('_',' '):'no readable answer'};
const relOf=rel=>{const t=String(rel||'').toLowerCase().split(/\s+/);return {nofollow:t.includes('nofollow'),sponsored:t.includes('sponsored'),ugc:t.includes('ugc')}};
const blPath=u=>{try{const x=new URL(u);return x.pathname==='/'?x.hostname.replace(/^www\./,''):decodeURIComponent(x.pathname)}catch{return String(u||'')}};
/** The vault's prospects that record a link (won after outreach, lost again, or a page that already linked to us), newest first. */
function prospectLinkRows(prospects){
  return (Array.isArray(prospects)?prospects:[]).filter(p=>p&&['won','lost','already_linked'].includes(p.status)).map(p=>{const kind=p.status==='already_linked'?'existing':p.status,l=(kind==='existing'?p.existing_link:p.won)||{};
    // A link won on another page of the publisher's site (outreach.mjs checkLinks, CONV-3) is listed with the page it is on.
    const away=kind!=='existing'&&l.kind==='won_elsewhere'&&httpUrl(l.page_url),gone=kind==='lost'&&!l.lost_at?[...(p.history||[])].reverse().find(x=>x?.type==='lost'):null;
    // v8 (W2-A): the loss is two-strike on the record itself (missing_since, then lost_at/lost_reason, on p.won or p.existing_link),
    // and links that already existed are re-checked (first_seen_at, last_seen_at, checked_at); older records have none of these.
    const state=kind==='lost'||l.lost_at?'lost':l.missing_since?'missing':'live',recheck=kind==='existing'&&!!(l.checked_at||l.last_seen_at);
    const found=l.first_seen_at||(kind==='existing'?'':l.found_at)||p.found_at||'',checked=kind==='existing'&&!recheck?'':l.checked_at||'';
    const f=l.rel_flags&&typeof l.rel_flags==='object'?l.rel_flags:null,rel=relOf(l.rel);
    return {kind,site:p.site||'',publisher:p.domain||'',source_url:away||p.page_url||'',page_url:away||p.page_url||'',title:away?'':p.title||'',target:(kind==='existing'?l.url:l.target)||'',anchor:l.anchor||'',
      rel:l.rel||'',nofollow:f?!!f.nofollow:rel.nofollow,sponsored:f?!!f.sponsored:rel.sponsored,ugc:f?!!f.ugc:rel.ugc,placement:['content','boilerplate'].includes(l.placement)?l.placement:null,state,
      first_seen:found,found_at:found,last_seen:l.last_seen_at||(state==='lost'?'':checked||found),lost_at:l.lost_at||gone?.at||'',lost_reason:l.lost_reason||gone?.reason||'',
      missing_since:l.missing_since||'',missing_reason:l.missing_reason||'',recovered_at:l.recovered_at||'',recheck,
      note:kind==='existing'&&!recheck?`not re-checked since ${utcDay(found)||'it was found'}`:checked?`${state==='live'?'last verified':'last checked'} ${utcDay(checked)}`:'',
      exchange:!!p.exchange?.status,impact:p.link_impact||null}}).sort((a,b)=>String(b.found_at).localeCompare(String(a.found_at)));
}
/** The backlink ledger (state.backlinks, v8 BL-5), one row per link: problems first (missing, lost, unverifiable), newest first. */
function ledgerRows(ledger,prospects){
  const byId=new Map((Array.isArray(prospects)?prospects:[]).filter(Boolean).map(p=>[p.id,p]));
  const at=w=>String(w.lost_at||w.missing_since||w.last_seen||w.first_seen||'');
  return ledger.filter(x=>x&&typeof x==='object').map(x=>{const p=byId.get(x.prospect_id),rel=relOf(x.rel),known=[x.nofollow,x.sponsored,x.ugc].some(v=>typeof v==='boolean');
    return {kind:x.origin==='existing'?'existing':'won',origin:String(x.origin||''),site:x.site||'',publisher:x.source_domain||hostOf(x.source_url)||'',source_url:x.source_url||'',title:p?.title||'',
      target:x.current_target||x.target_url||'',anchor:x.anchor||'',rel:x.rel||'',nofollow:known?!!x.nofollow:rel.nofollow,sponsored:known?!!x.sponsored:rel.sponsored,ugc:known?!!x.ugc:rel.ugc,
      placement:x.placement||null,state:Object.hasOwn(BL_ORDER,x.state)?x.state:'live',first_seen:x.first_seen||'',last_seen:x.last_seen||'',lost_at:x.lost_at||'',lost_reason:x.lost_reason||'',
      missing_since:x.missing_since||'',missing_reason:x.missing_reason||'',recovered_at:x.recovered_at||'',http_status:x.http_status,unverifiable_reason:x.unverifiable_reason||'',
      noindex:x.noindex,canonical_matches:x.canonical_matches,canonical:x.canonical||'',page_nofollow:x.page_nofollow,flags:Array.isArray(x.flags)?x.flags.map(String):[],target_issue:x.target_issue||'',
      note:x.last_checked?`last checked ${utcDay(x.last_checked)}`:'not re-checked yet',
      exchange:x.origin==='exchange'||['their_link_live','accepted','fulfilled'].includes(p?.exchange?.status),impact:p?.link_impact||null}})
    .sort((a,b)=>(own(BL_ORDER,a.state)??9)-(own(BL_ORDER,b.state)??9)||at(b).localeCompare(at(a)));
}
/**
 * Each link from the vault. With the backlink ledger (`ledger`: the worker's list of entries, v8 BL-8) one row per link with its
 * state, attributes and the indexability of its page; an older vault without one falls back to the prospects that record a link.
 */
/**
 * GA-4 (W2-C impact.mjs, vault p.link_impact): what Search Console showed around the link date, labelled as observed and never as
 * proof: observed (page vs whole-site clicks per day), pending (measurable_from), no_data or not_attributable (with the reason).
 */
// impact.mjs stores each change as a fraction (1 = +100%).
const pctSigned=x=>Number.isFinite(x)?`${x>0?'+':''}${Math.round(100*x)}%`:'';
export function impactLine(r){
  if(!r||typeof r!=='object')return '';const why=x=>typeof x==='string'&&x?` (${x.replaceAll('_',' ').slice(0,60)})`:'';
  if(r.kind==='observed'){const pg=pctSigned(r.change?.page_clicks),st=pctSigned(r.change?.site_clicks);
    return `Impact: ${pg?`page clicks ${pg}${st?` vs site ${st}`:''}`:r.clicks_up?'page clicks up':'no rise in page clicks'} (observed around the link date)`}
  if(r.kind==='pending'){const d=String(r.measurable_from||'').slice(0,10);return `Impact: measurable from ${ISO_DAY.test(d)?d:'a later cycle'}`}
  if(r.kind==='no_data')return 'Impact: no data'+why(r.reason);
  if(r.kind==='not_attributable')return 'Impact: not attributable'+why(r.reason);
  return '';
}
export function backlinkRows(prospects,ledger=null){return Array.isArray(ledger)&&ledger.length?ledgerRows(ledger,prospects):prospectLinkRows(prospects)}
function backlinkRow(w,h){
  const {escapeHTML:e,external}=h,d=t=>utcDay(t);
  const src=httpUrl(w.source_url),tgt=httpUrl(w.target);
  const page=`<strong>${e(w.publisher||'—')}</strong>${src?external(src,w.title||blPath(src)):`<small>${e(w.source_url||'—')}</small>`}`;
  const to=`${tgt?external(tgt,blPath(tgt)):e(w.target||'—')}${w.anchor?`<small>“${e(w.anchor)}”</small>`:''}<small>${e(w.site)}</small>${own(BL_TARGET,w.target_issue)?`<small class="st-bad">${e(own(BL_TARGET,w.target_issue))}</small>`:own(BL_TARGET_OK,w.target_issue)?`<small>${e(own(BL_TARGET_OK,w.target_issue))}</small>`:''}`;
  const attrs=[...(w.nofollow||w.sponsored||w.ugc?[w.nofollow&&'nofollow',w.sponsored&&'sponsored',w.ugc&&'ugc'].filter(Boolean):['follow'])].map(x=>`<span class="tag ${x==='follow'?'green':''}">${e(x)}</span>`).join(' ')
    +`<small>${w.placement==='content'?'in content':w.placement==='boilerplate'?'boilerplate (navigation, sidebar or footer)':'placement not checked yet'}</small>`;
  const flags=w.flags?.map(f=>own(BL_FLAG,f)).filter(Boolean)||[];
  const state=w.state==='lost'?`<span class="tag red">Lost${blReason(w.lost_reason)?': '+e(blReason(w.lost_reason)):''}${d(w.lost_at)?', '+d(w.lost_at):''}</span>`
    :w.state==='missing'?`<span class="tag amber">Missing since ${d(w.missing_since)||'—'}</span><small>${e(blReason(w.missing_reason)||'link not found')}; lost only if still missing 3 days later</small>`
    :w.state==='unverifiable'?`<span class="tag blue">Unverifiable: ${e(blUnverifiable(w.unverifiable_reason,w.http_status))}</span>`
    :`<span class="tag green">Live</span>${w.kind==='existing'?' <span class="tag blue">Already linking</span>':''}`;
  const status=state+(w.exchange?' <span class="tag amber">3-way exchange</span>':'')+(w.recovered_at?`<small>recovered ${d(w.recovered_at)}</small>`:'')+flags.map(f=>`<small>${e(f)}</small>`).join('')+(impactLine(w.impact)?`<small>${e(impactLine(w.impact))}</small>`:'');
  const canon=httpUrl(w.canonical);
  const index=w.noindex===true||w.canonical_matches===false||w.page_nofollow===true
    ?[w.noindex===true&&'<span class="tag red">noindex</span>',w.canonical_matches===false&&`<span class="tag amber">canonical elsewhere</span>${canon?`<small>${e(canon)}</small>`:''}`,w.page_nofollow===true&&'<span class="tag amber">page-level nofollow</span>'].filter(Boolean).join(' ')
    :w.noindex===false?'<span class="tag green">Indexable</span>':'<span class="muted">not checked yet</span>';
  return `<tr class="bl-${e(w.state)}"><td>${page}</td><td>${to}</td><td>${attrs}</td><td>${d(w.first_seen)||'—'}</td><td>${d(w.last_seen)||'—'}${w.note?`<small>${e(w.note)}</small>`:''}</td><td>${status}</td><td>${index}</td></tr>`;
}
/** BL-7 (W2-D1 backlinkCounts): what the ledger says about the live links, counts only; '' for an older summary. */
// Per-flag counts of degraded live links (run.mjs degradedByFlag): the publisher's page vs the link itself vs our target.
const DEGRADED_LABEL={noindexed:'on a noindexed page',canonicalized:'on a page canonicalized elsewhere',rel_degraded:'turned nofollow, sponsored or ugc',moved_to_boilerplate:'moved out of the article',target_changed:'now point at another page of yours'};
function degradedParts(x,n){if(!x||typeof x!=='object')return '';const parts=Object.entries(DEGRADED_LABEL).filter(([k])=>toInt(x[k])>0).map(([k,l])=>`${n(toInt(x[k]))} ${l}`);
  return parts.length?`degraded by cause (a link can have several): ${parts.join(', ')}`:''}
function ledgerLine(b,{escapeHTML:e,n}){
  if(!b||b.live==null)return '';const k=x=>toInt(b[x]),has=x=>b[x]!=null;
  const first=`${n(k('live'))} live${has('live_follow')?`: ${n(k('live_follow'))} followed, ${n(k('live_nofollow'))} nofollow / sponsored / ugc`:''}${has('referring_domains_live')?`, from ${n(k('referring_domains_live'))} referring domain${k('referring_domains_live')===1?'':'s'}`:''}`;
  const rest=[k('recovered_30d')&&`${n(k('recovered_30d'))} recovered in 30 days`,k('degraded')&&`${n(k('degraded'))} changed for the worse (rel, noindex, canonical, placement or target)`,
    k('unverifiable')&&`${n(k('unverifiable'))} unverifiable (the page did not load)`,has('verified_14d')&&`${n(k('verified_14d'))} verified in the last 14 days`,
    k('broken_targets')&&`${n(k('broken_targets'))} point at a page of yours that is broken`,degradedParts(b.degraded_by_flag,n),k('redirected_targets')&&`${n(k('redirected_targets'))} reach a healthy page of yours through a redirect (not broken)`].filter(Boolean);
  return `<p class="ap-note">${e(first+(rest.length?'; '+rest.join('; '):'')+'.')}</p>`;
}
/** GA-4 counts (summary.link_impact, counts only): how many links were measured, and the note that this is no proof. */
function impactCounts(c,{escapeHTML:e,n}){
  if(!c||typeof c!=='object'||!(toInt(c.links)>0))return '';
  const parts=[`${n(toInt(c.observed))} measured${toInt(c.observed)?` (${n(toInt(c.pages_clicks_up))} with page clicks up more than the whole site)`:''}`,toInt(c.pending)&&`${n(toInt(c.pending))} pending`,
    toInt(c.no_data)&&`${n(toInt(c.no_data))} without data`,toInt(c.not_attributable)&&`${n(toInt(c.not_attributable))} not attributable`].filter(Boolean).join(', ');
  return `<p class="ap-note">${e(`Impact (observed): ${parts}${toInt(c.referral_sessions)?`; ${n(toInt(c.referral_sessions))} referral sessions`:''}. An observed change around the link date; not proof the link caused it.`)}</p>`;
}
/**
 * The Backlinks panel. Locked: how many links were won and how many pages already link to us, plus Live and Lost (30 d) once the
 * engine publishes them (summary.backlinks; an older summary's funnel totals), in all and per site of ours, never a list: an older
 * summary's `wins` list is not shown. Unlocked: every link from the vault (the ledger, else the prospects), with the page it is on,
 * our page and anchor, its attributes, first and last seen, Live, Missing, Lost or Unverifiable, and whether the page is indexable;
 * Live, Lost and All filter the rows.
 */
/**
 * The private recovery queue (recovery-queue.js) from the unlocked ledger: one row per page of yours that live links point at and
 * whose last check found a problem, genuine failures first, each with the links it affects and the fix. '' when there is none.
 */
export function recoverySection(ledger,h,{max=25}={}){
  const q=recoveryQueue(ledger);if(!q.length)return '';
  const {escapeHTML:e,external,n}=h,fail=q.filter(r=>r.kind==='failure').length,shown=q.slice(0,max);
  const rows=shown.map(r=>{const t=httpUrl(r.target_url),fin=httpUrl(r.final_url);
    return `<tr class="rq-${r.kind}"><td>${t?external(t,blPath(t)):e(r.target_url)}<small>${e(r.site)}</small></td>`
      +`<td><span class="tag ${r.kind==='failure'?'red':'blue'}">${e(r.label)}</span>${r.status!=null&&r.status!==200?`<small>HTTP ${toInt(r.status)||'—'}</small>`:''}${fin?`<small>ends at ${e(blPath(fin))}</small>`:''}${utcDay(r.checked_at)?`<small>checked ${utcDay(r.checked_at)}</small>`:''}</td>`
      +`<td>${n(r.links)} link${r.links===1?'':'s'}<small>${n(r.referring_domains)} referring domain${r.referring_domains===1?'':'s'}, ${n(r.followed_editorial_domains)} followed in content</small></td>`
      +`<td>${e(r.action)}${r.sources.length?`<small>linked from ${r.sources.slice(0,3).map(u=>e(hostOf(u))).join(', ')}${r.sources.length>3?' …':''}</small>`:''}</td></tr>`});
  return `<div class="panel-pad rq"><h3 class="ap-sub">Recovery queue</h3><p class="ap-note">${n(fail)} page${fail===1?'':'s'} of yours with a genuine failure${q.length>fail?`, ${n(q.length-fail)} reached through a redirect to a healthy page (not broken)`:''}. Most valuable first: followed in-content referring domains, then all referring domains. Private: built here from the vault.</p></div>`
    +stacked(h,['Your page','Problem','Links affected','Fix'],rows)+(q.length>max?`<p class="ap-note ap-pad" role="status">Showing ${max} of ${n(q.length)} pages.</p>`:'');
}
/**
 * The owner's one-tap decision on a partnership or restoration proposal: two buttons, or what is queued (the tap waits for the
 * next run, which applies it and publishes it back). Each button sends {id, a} through the same owner-action path as a form or
 * a skip (a token keyed with the vault key, never the id itself).
 */
const LEDGER_DONE={partner_approve:'Approved',partner_reject:'Rejected',restore_applied:'Marked applied: the next run checks the live page',restore_dismiss:'Left as is'};
export function ledgerButtons(x,{marks=null,e,yes,no,yesLabel,noLabel,what=''}){
  const q=marks?.[(yes.startsWith('partner_')?'partner:':'restore:')+x.id];
  if(q)return `<small class="st-queued" data-queued="${e(pendingKey(q.x))}">${e(own(LEDGER_DONE,q.x.a)||'Queued')}${q.sent?' (sent to Autopilot)':' (waiting to be sent)'}</small>`;
  const b=(a,label,cls)=>`<button type="button" class="${cls} ap-mark" data-ap="do" data-act="${e(a)}" data-id="${e(x.id)}" aria-label="${e(label+(what?': '+what:''))}">${e(label)}</button>`;
  return `<span class="ap-formacts">${yesLabel?b(yes,yesLabel,'primary'):''}${b(no,noLabel,'outline-btn')}</span>`;
}
const RS_VALID=v=>!v||typeof v!=='object'?'':v.ok?'Live check passed':`Live check ${utcDay(v.at)||''}: ${v.why||'not fixed yet'}`;
const RS_CAUSE={target_broken:'Your page fails',target_redirect:'Temporary redirect',link_removed:'Link removed',source_moved:'Their page moved'};
const RS_NODRAFT={site_paused:'site paused',owner_hold:'you skipped this publisher',suppressed:'opted out or suppressed',no_contact:'no contact on record',fix_our_page_first:'fix your page first'};
/**
 * Restoration proposals (restoration.mjs) from the vault: suggested 301s for pages of yours that links reach broken, and drafts
 * for publishers who removed a link or moved the page without it. Read-only: nothing here sends or changes a site.
 */
/** An approved 301 to apply by hand (restoration.mjs redirectPatch): each form, backup, check and rollback. Text only, escaped. */
const rsPatch=(p,e)=>!p||typeof p!=='object'||typeof p.htaccess!=='string'?'':`<details class="rs-patch"><summary>Exact rule, check and rollback</summary>`
  +[['Redirection plugin (CSV import)',p.redirection_csv],['.htaccess',p.htaccess],['nginx',p.nginx],['Backup first',p.backup],['Check after',p.validate],['Rollback',p.rollback]]
    .filter(([,v])=>typeof v==='string'&&v).map(([k,v])=>`<p class="ap-note"><b>${e(k)}</b></p><pre class="pre-detail">${e(v)}</pre>`).join('')+'</details>';
export function restorationSection(list,h,{max=25,marks=null}={}){
  const {escapeHTML:e,external,n}=h,open=(Array.isArray(list)?list:[]).filter(x=>x&&x.status==='proposed');if(!open.length)return '';
  const ours=open.filter(x=>x.side==='ours'),src=open.filter(x=>x.side==='source'),link=u=>{const v=httpUrl(u);return v?external(v,blPath(v)):e(u||'')};
  const oursRows=ours.slice(0,max).map(x=>`<tr><td>${link(x.target_url)}<small>${e(x.site)}</small></td><td><span class="tag ${x.confirmed===false?'':'red'}">${e(own(RS_CAUSE,x.cause)||x.cause)}</span><small>${x.confirmed===false?'Re-checking: not confirmed yet':'Confirmed'}${x.evidence?.checks?` · seen failing ${n(toInt(x.evidence.checks))}×${utcDay(x.evidence.failing_since)?` since ${utcDay(x.evidence.failing_since)}`:''}`:''}${x.evidence?.status!=null?` · HTTP ${toInt(x.evidence.status)||'—'}`:''}</small><small>${n(toInt(x.links))} links, ${n(toInt(x.followed_editorial_domains))} followed in content</small></td>`
    +`<td>${x.redirect?`<code>${e(x.redirect.from)}</code> → ${link(x.redirect.to)}${x.replacement?`<small>matched on: ${e((x.replacement.shared||[]).join(', '))} (${Math.round(100*Number(x.replacement.score)||0)}%)</small>`:''}`:'<small>No confident match</small>'}</td><td>${e(x.action||'')}${rsPatch(x.patch,e)}${x.owner_applied_at?`<small>You marked it applied ${e(utcDay(x.owner_applied_at)||'')}. ${e(RS_VALID(x.validation)||'Checked on the live page in the next run.')}</small>`:''}${x.confirmed===false?'':ledgerButtons(x,{marks,e,yes:'restore_applied',no:'restore_dismiss',yesLabel:x.owner_applied_at?'Check again':'I applied it',noLabel:'Leave as is',what:x.target_url})}</td></tr>`);
  const srcRows=src.slice(0,max).map(x=>`<tr><td><strong>${e(x.domain)}</strong>${link(x.source_url)}${x.moved_to?`<small>now at ${link(x.moved_to)}</small>`:''}</td>`
    +`<td><span class="tag ${x.origin==='acquired'?'blue':''}">${e(own(RS_CAUSE,x.cause)||x.cause)}</span><small>${x.origin==='acquired'?'acquired link':'preexisting link'}${x.followed?', followed':''}${utcDay(x.lost_at)?` · lost ${utcDay(x.lost_at)}`:''}</small></td>`
    +`<td>${link(x.target_url)}</td><td>${x.draft?`<details><summary>Draft</summary><div class="pre-detail">${e(x.draft)}</div></details>`:`<small>No draft: ${e(own(RS_NODRAFT,x.no_draft_reason)||x.no_draft_reason||'')}</small>`}</td></tr>`);
  return `<div class="panel-pad rs"><h3 class="ap-sub">Restoration proposals</h3><p class="ap-note">${n(ours.length)} fix${ours.length===1?'':'es'} on your side, ${n(src.length)} publisher page${src.length===1?'':'s'} that dropped a link. Nothing is sent and no site is changed: apply a 301 in your redirect plugin, or send a draft by hand if it fits. Weaker links (rel or placement changed) and pages gone are recorded, not asked about.</p></div>`
    +(oursRows.length?stacked(h,['Your page','Problem','Suggested 301','Fix'],oursRows):'')+(srcRows.length?stacked(h,['Publisher page','Cause','Linked to','Draft'],srcRows):'');
}
export function backlinksPanel(s,h,{prospects=null,ledger=null,restorations=null,filter='all',marks=null}={}){
  const {escapeHTML:e,n,panel,empty}=h,b=s?.backlinks&&typeof s.backlinks==='object'?s.backlinks:null,f=s?.funnel||{};
  const won=toInt(b?b.won:f.won),already=toInt(b?b.already_linking:f.existing_links),has=k=>!!b&&b[k]!=null;
  const live=toInt(b?.live),lost30=toInt(b?.lost_30d),ledgerOn=has('live')||has('lost_30d')||has('verified_14d')||has('monitored');
  if(Array.isArray(prospects)){
    const list=backlinkRows(prospects,ledger),fromLedger=Array.isArray(ledger)&&ledger.length>0;
    if(!list.length)return panel('Backlinks','Won after outreach, or already linking to you. Decrypted locally.',empty('No verified backlinks yet',BL_CADENCE));
    const c={live:list.filter(x=>x.state==='live').length,lost:list.filter(x=>x.state==='lost').length,all:list.length},missing=list.filter(x=>x.state==='missing').length,unver=list.filter(x=>x.state==='unverifiable').length;
    const pick=['live','lost','all'].includes(filter)?filter:'all',shown=pick==='all'?list:list.filter(x=>x.state===pick);
    const chips=`<div class="bl-chips" role="group" aria-label="Show links">${[['live','Live'],['lost','Lost'],['all','All']].map(([k,l])=>`<button type="button" class="bl-chip${k===pick?' active':''}" id="bl-f-${k}" data-ap="bl-filter" data-blf="${k}" aria-pressed="${k===pick}">${l} <b>${n(c[k])}</b></button>`).join('')}</div>`;
    const w=list.filter(x=>x.kind==='won'||x.kind==='lost').length;
    const sub=fromLedger?`${n(c.live)} live, ${n(missing)} missing, ${n(c.lost)} lost${unver?`, ${n(unver)} unverifiable`:''}, from the backlink ledger: each link is read on its page. ${BL_CADENCE}`
      :`${n(w)} won after outreach, ${n(list.length-w)} already linking to you${c.lost?` (${n(c.lost)} lost since)`:''}${missing?`, ${n(missing)} missing`:''}. Won links are re-checked every 14 days; ${list.some(x=>x.recheck)?'pages that already linked are re-checked every 30 days':'a page that already linked is checked when found'}.`;
    const cap=shown.length>BL_ROWS?`<p class="ap-note ap-pad" role="status">Showing ${BL_ROWS} of ${n(shown.length)} links.</p>`:'';
    const rows=shown.slice(0,BL_ROWS).map(x=>backlinkRow(x,h));
    return panel('Backlinks',`${sub} Decrypted locally.`,(fromLedger?recoverySection(ledger,h)+restorationSection(restorations,h,{marks}):'')+`<div class="panel-pad bl-bar">${chips}</div>`+(rows.length?stacked(h,['Source page','Links to','Attributes','First seen','Last seen','Status','Source indexable'],rows)+cap
      :empty(pick==='lost'?'No lost links':'No live links',pick==='lost'?'None of the links on record is lost.':'None of the links on record is live right now.')));
  }
  const sub=ledgerOn?`Won after outreach, or already linking to you. ${BL_CADENCE}`:'Won after outreach, or already linking to you when it was found.';
  if(!won&&!already&&!live&&!lost30&&!toInt(b?.lost)&&!toInt(b?.missing))return panel('Backlinks',sub,empty('No verified backlinks yet',BL_CADENCE));
  const site=x=>x&&typeof x==='object';
  const by=b?.by_site&&typeof b.by_site==='object'?Object.entries(b.by_site).filter(([d,x])=>/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)&&site(x)).map(([d,x])=>[d,toInt(x.won),toInt(x.already_linking),x.live!=null?toInt(x.live):null,x.lost!=null?toInt(x.lost):null])
    .filter(([,w,a,l,o])=>w||a||l||o).sort((x,y)=>y[1]-x[1]||y[2]-x[2]||x[0].localeCompare(y[0])):[];
  const tile=(k,v,label,tone='')=>`<div class="ap-split-item ${tone}"><strong data-bl="${k}">${n(v)}</strong><span>${label}</span></div>`;
  // BL-7 (live, lost_30d) and W2-A (lost, missing, monitored) counts, each only when the summary carries it.
  const extra=[has('live')&&tile('live',live,'Live now','good'),has('missing')&&tile('missing',toInt(b.missing),'Missing (re-checking)',toInt(b.missing)?'warn':''),
    has('lost_30d')&&tile('lost30',lost30,'Lost (30 days)',lost30?'bad':''),has('lost')&&tile('lost',toInt(b.lost),'Lost',toInt(b.lost)?'bad':'')].filter(Boolean);
  const tiles=`<div class="ap-split bl-counts${extra.length?' bl-counts-wide':''}">${tile('won',won,'Won after outreach','good')}${tile('already',already,'Already linking to you')}${extra.join('')}</div>`
    +(has('monitored')?`<p class="ap-note">${n(toInt(b.monitored))} link${toInt(b.monitored)===1?'':'s'} re-checked in the last 35 days.</p>`:'')+ledgerLine(b,h)+impactCounts(s?.link_impact,h);
  const ext=by.some(r=>r[3]!=null||r[4]!=null);
  const sites=by.length?stacked(h,['Your site','Won','Already linking',...(ext?['Live','Lost']:[])],by.map(([d,w,a,l,o])=>`<tr><td><strong>${e(d)}</strong></td><td>${n(w)}</td><td>${n(a)}</td>${ext?`<td>${l==null?'—':n(l)}</td><td>${o==null?'—':n(o)}</td>`:''}</tr>`)):'';
  return panel('Backlinks',`${sub} The public summary carries counts only.`,`<div class="panel-pad">${tiles}<p class="ap-note">Which publisher, page and anchor is in the vault. <button type="button" class="linklike" data-ap="unlock">Unlock to see each link</button></p></div>${sites}`);
}

// ---- Google Analytics (observed), v8 GA-3: GA4 counts per own site from the public summary; revenue only from the vault ----
const DOMAIN=/^[a-z0-9.-]+\.[a-z]{2,}$/i,ISO_DAY=/^\d{4}-\d{2}-\d{2}$/;
const GA_WHY={no_property:'No GA4 property found for this site',no_data:'GA4 property has no data (is the tag installed?)',no_permission:'no access: add the service account as a Viewer',
  api_disabled:'Google Analytics Data API is disabled in the key\'s Cloud project',oauth_rejected:'key rejected by Google',invalid_key:'key rejected by Google',quota:'Google\'s quota was used up; retried tomorrow',unreachable:'Google could not be reached; retried next cycle'};
/** "+12 since Nov 20" from the published history (numbers only), '' with fewer than two days. */
function trendOf(hist,k,{escapeHTML:e,n}){const v=(Array.isArray(hist)?hist:[]).filter(x=>Number.isFinite(x?.[k]));if(v.length<2)return '';const d=v.at(-1)[k]-v[0][k];
  return `<small class="ap-delta ${d>0?'up':d<0?'down':''}">${d>0?'+':''}${n(d)} since ${e(v[0].date)}</small>`}
/**
 * The "Google Analytics (observed)" panel: per own site, GA4's sessions, organic sessions, key events, AI-assistant referrals and
 * outbound clicks over 28 days (summary.analytics, counts only), or why a site has none. `revenue` (the unlocked vault's state.ga4,
 * vault-worker.js projectGa4) adds revenue; the public summary's numbers are never read for it.
 */
export function analyticsPanel(s,h,{revenue=null}={}){
  const {escapeHTML:e,n,panel,empty}=h,list=(Array.isArray(s?.analytics)?s.analytics:[]).filter(x=>x&&typeof x==='object'&&DOMAIN.test(String(x.site||'')));
  const title='Google Analytics (observed)',sc=s?.capabilities?.search_console,keyed=sc&&typeof sc==='object'?sc.key===true:s?.capabilities?.gsc===true;
  const go='<button type="button" class="linklike" id="ap-ga-go" data-ap="open-connect" data-field="GSC_SERVICE_ACCOUNT_JSON">Set up →</button>';
  if(!list.length)return panel(title,'Sessions, organic visits and key events per site, as GA4 measured them.',keyed
    ?empty('No Google Analytics data yet',sc?.auth==='user'?'It is read once a day with your Google sign-in: GA4 properties that account can see appear here after the next daily read. If none do, sign in again with the account that has GA4 access (Connect Google) and tick the Analytics checkbox.':'It is read once a day through the Search Console service account: in each GA4 property, Admin → Property access management → add its client_email as a Viewer.')+`<p class="ap-note ap-pad">${go}</p>`
    :empty('Not connected','Unlocks observed GA4 sessions and key events per site: open Connect Google and sign in once (or save a service-account JSON in ⚙ Settings and add its client_email as a Viewer in each GA4 property).')+`<p class="ap-note ap-pad">${go}</p>`);
  const tracked=list.filter(x=>x.tracking===true),sum=k=>tracked.reduce((a,x)=>a+toInt(x[k]),0),to=tracked.map(x=>x.to).find(t=>ISO_DAY.test(String(t||'')));
  const has=k=>tracked.some(x=>x[k]!=null),rev=revenue&&typeof revenue==='object'?revenue:null;
  const cols=[['sessions_28d','Sessions'],['organic_sessions_28d','Organic'],['key_events_28d','Key events'],...(has('ai_referral_sessions_28d')?[['ai_referral_sessions_28d','From AI assistants']]:[]),...(has('outbound_clicks_28d')?[['outbound_clicks_28d','Outbound clicks']]:[])];
  const money=x=>Number(x).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const revCell=d=>{const r=rev?.[d];return r?.revenue==='observed'&&Number.isFinite(r.revenue_28d)?`<strong>${e(money(r.revenue_28d))}</strong>`:r?.revenue==='restricted'?'<span class="muted">hidden from the service account (No Revenue Metrics)</span>':'—'};
  const why=x=>x.tracking===false?own(GA_WHY,x.error)||own(GA_WHY,x.reason)||(x.error?String(x.error).replaceAll('_',' '):'not tracked'):'not read yet';
  const heads=['Site',...cols.map(c=>c[1]),...(rev?['Revenue (28 days)']:[])];
  const rows=[...list].sort((a,b)=>(b.tracking===true)-(a.tracking===true)||toInt(b.sessions_28d)-toInt(a.sessions_28d)||String(a.site).localeCompare(String(b.site))).map(x=>x.tracking===true
    ?`<tr><td><strong>${e(x.site)}</strong>${x.error?`<small class="ap-why">${e(own(GA_WHY,x.error)||String(x.error).replaceAll('_',' '))}: showing the last day read</small>`:''}</td>${cols.map(([k])=>`<td>${x[k]==null?'—':n(toInt(x[k]))}</td>`).join('')}${rev?`<td>${revCell(x.site)}</td>`:''}</tr>`
    :`<tr><td><strong>${e(x.site)}</strong><small class="ap-why">${e(why(x))}</small></td>${cols.map(()=>'<td>—</td>').join('')}${rev?'<td>—</td>':''}</tr>`);
  const sub=`Observed in GA4${to?`, 28 days to ${e(to)}`:''}: ${n(sum('sessions_28d'))} sessions ${trendOf(s?.history,'ga4_sessions_28d',h)}(${n(sum('organic_sessions_28d'))} organic) and ${n(sum('key_events_28d'))} key events; ${n(tracked.length)} of ${n(list.length)} sites tracked, as GA4 measured them.`;
  const note=rev?'Revenue comes from the vault, decrypted in this browser; it is never published.':tracked.length?'Revenue stays in the vault: unlock to see it.':'';
  return panel(title,'Per site of yours, from GA4 through the service account.',`<div class="panel-pad"><p class="ap-note">${sub}</p></div>`+stacked(h,heads,rows)+(note?`<p class="ap-note ap-pad">${e(note)}</p>`:''));
}

// ---- Sitemaps in Search Console (W2-D1 gsc_sitemaps, CC-9): what Google has of each site's sitemaps, counts and own URLs only ----
const SM_WHY={no_property:'no Search Console property for this site',no_permission:'no access to the property',quota:'Google\'s quota was used up; retried next cycle',unreachable:'Google could not be reached; retried next cycle'};
export function sitemapsPanel(s,h){
  const {escapeHTML:e,n,panel,empty}=h;
  if(!s||!('gsc_sitemaps' in s))return '';
  // The engine publishes {day, sites:[...]} (run.mjs); a bare array is read too.
  const sm=s.gsc_sitemaps,list=Array.isArray(sm)?sm:Array.isArray(sm?.sites)?sm.sites:null,day=String(sm?.day||'');
  const rows=(list||[]).filter(x=>x&&typeof x==='object'&&DOMAIN.test(String(x.site||'')));
  const title='Sitemaps in Search Console',sub='Which of each site\'s sitemaps Google has, read from Search Console every day (observed)'+(ISO_DAY.test(day)?` · checked ${day}`:'');
  if(!list)return panel(title,sub,empty('Not connected','Unlocks the daily sitemap check: open Connect Google and sign in once (or save a service-account JSON in ⚙ Settings and add its client_email to each property).'));
  if(!rows.length)return panel(title,sub,empty('No sitemap data yet','The first check runs in the next cycle.'));
  const body=rows.map(x=>{
    if(x.skipped||x.error)return `<tr><td><strong>${e(x.site)}</strong></td><td>—</td><td><small>${e(own(SM_WHY,x.skipped||x.error)||String(x.skipped||x.error).replaceAll('_',' '))}</small></td><td>—</td></tr>`;
    const miss=(Array.isArray(x.not_submitted)?x.not_submitted:[]).map(u=>String(u)).filter(u=>httpUrl(u)).slice(0,5);
    return `<tr><td><strong>${e(x.site)}</strong>${Number.isFinite(x.oldest_download_days)?`<small>read ${n(toInt(x.oldest_download_days))} day${toInt(x.oldest_download_days)===1?'':'s'} ago at the oldest</small>`:''}</td><td>${n(toInt(x.submitted))}</td>`
      +`<td>${toInt(x.not_submitted?.length)?`<strong>${n(toInt(x.not_submitted.length))} not submitted</strong>${miss.map(u=>`<small>${e(u)}</small>`).join('')}`:'All submitted'}</td>`
      +`<td>${[toInt(x.errors)&&plural(toInt(x.errors),'error'),toInt(x.warnings)&&plural(toInt(x.warnings),'warning'),toInt(x.pending)&&`${n(toInt(x.pending))} pending`].filter(Boolean).map(t=>e(String(t))).join(' · ')||'None'}</td></tr>`});
  return panel(title,sub,stacked(h,['Site','Submitted','Found on the site','Errors and warnings'],body));
}

// ---- Sites: our sites, one row each, with Pause / Resume ----
const hostOf=u=>{try{return new URL(u).hostname.replace(/^www\./,'')}catch{return ''}};
/**
 * One row per site of ours: ready, sent, replies and prospects (from the vault when it is open; sent and replies otherwise
 * from the public per-page learning counts), the page we pitch (summary.sites pitchable / pitch_url; older summaries only
 * know the portfolio's top 80 pages, so no verdict is drawn from them), and whether the site is paused: only what the
 * published summary says (paused_sites). An action this browser sent shows as requested until a run confirms it.
 */
export function siteRows(s,{prospects=null,pending={}}={}){
  const domains=(s?.sites||[]).map(x=>x?.domain).filter(Boolean);
  for(const a of s?.best_urls||[])if(a?.site&&!domains.includes(a.site))domains.push(a.site);
  const owner=u=>{const h=hostOf(u);return domains.find(d=>h===d||h.endsWith('.'+d))||''};
  const paused=new Set(Array.isArray(s?.paused_sites)?s.paused_sites:[]),meta=new Map((s?.sites||[]).map(x=>[x.domain,x]));
  const crit=new Map((s?.indexation?.sites||[]).map(x=>[x.site,toInt(x.critical)]));
  const pub=new Map(domains.map(d=>[d,{sent:0,replies:0}]));
  for(const a of s?.learning?.assets||[]){const d=owner(a?.url);if(d){const x=pub.get(d);x.sent+=toInt(a.sent);x.replies+=toInt(a.replied)}}
  const vault=Array.isArray(prospects)?new Map(domains.map(d=>[d,{ready:0,sent:0,replies:0,prospects:0}])):null;
  if(vault)for(const p of prospects){const x=vault.get(p?.site);if(!x)continue;
    if(p.status==='ready')x.ready++;if((p.history||[]).some(h=>h?.type==='initial'))x.sent++;if(p.replied_at)x.replies++;if(!['rejected','already_linked'].includes(p.status))x.prospects++}
  return domains.map(d=>{const v=vault?.get(d),q=pending?.['site:'+d]||null,m=meta.get(d),known=Number.isFinite(Number(m?.pitchable))&&m?.pitchable!==null&&m?.pitchable!==undefined;
    const top=(s?.best_urls||[]).find(a=>a?.site===d&&a.pitchable!==false&&httpUrl(a.url)),url=known?httpUrl(m.pitch_url):top?.url||'';
    const pitch=url?{url,title:(s?.best_urls||[]).find(a=>a?.url===url)?.title||top?.title||''}:null;
    return {domain:d,paused:paused.has(d),queued:q,requested:q?q.x.a:null,ready:v?v.ready:null,sent:v?v.sent:pub.get(d).sent,replies:v?v.replies:pub.get(d).replies,prospects:v?v.prospects:null,
      pitch,noPitch:known&&toInt(m.pitchable)===0,pitchable:known?toInt(m.pitchable):null,eligible:toInt(m?.eligible),critical:crit.get(d)||0}});
}
export function sitesPanel(rows,h,{vaultOpen=false,token=false,s=null,keptAt='stopped'}={}){
  const {escapeHTML:e,n,panel,empty}=h,dash=v=>v==null?'<span class="muted" title="Unlock the vault to see this">—</span>':n(v);
  const pathOf=u=>{try{const p=new URL(u).pathname;return p==='/'?'Homepage':decodeURIComponent(p).replace(/\/$/,'').split('/').pop().replaceAll('-',' ')}catch{return u}};
  const row=x=>{const act=x.paused?'resume_site':'pause_site',q=x.queued,held=q&&heldWords(q,keptAt);
    // A dispatch that failed (hold 'error') waits for Send now: it never reads "sending…" (R7C-2).
    const failed=!held&&!q?.sent&&q?.hold==='error';
    const ctrl=q?`<span class="st-queued" role="status" tabindex="-1" id="stq-${sid(pendingKey(q.x))}" data-queued="${e(pendingKey(q.x))}" title="${held?held.title:q.sent?'Applied by the next run':failed?'Not sent to Autopilot yet: Send now on the Today tab':'Sending it to Autopilot'}">${q.x.a==='pause_site'?'Pause':'Resume'} requested · ${held?held.tag:q.sent?'next run':failed?'not sent':'sending…'}</span>`
      :`<button type="button" class="outline-btn st-btn${x.paused?' st-resume':''}" data-ap="do" data-act="${act}" data-site="${e(x.domain)}" aria-label="${x.paused?'Resume':'Pause'} outreach for ${e(x.domain)}">${x.paused?'▶ Resume':'❚❚ Pause'}</button>`;
    return `<tr class="${x.paused?'st-paused':''}"><td data-th="Site"><strong>${e(x.domain)}</strong>${x.paused?' <span class="tag amber">Paused</span>':''}<small>${n(x.eligible)} pages worth promoting${x.critical?` · <b class="st-bad">${n(x.critical)} cannot be indexed</b>`:''}</small></td>
      <td data-th="Ready" class="st-num">${dash(x.ready)}</td><td data-th="Sent" class="st-num">${n(x.sent)}</td><td data-th="Replies" class="st-num">${n(x.replies)}</td><td data-th="Prospects" class="st-num">${dash(x.prospects)}</td>
      <td data-th="Page we pitch" class="st-page">${x.pitch?`<a href="${e(x.pitch.url)}" target="_blank" rel="noopener noreferrer" title="${e(x.pitch.title)}">${e(pathOf(x.pitch.url))} ↗</a>${x.pitchable>1?`<small>${n(x.pitchable)} pages worth pitching</small>`:''}`:x.noPitch?'<span class="tag amber">No page worth pitching</span>':'<span class="muted">—</span>'}</td><td class="st-act">${ctrl}</td></tr>`};
  const pausedN=rows.filter(x=>x.paused).length;
  const notes=[!vaultOpen?'Ready and prospects per site need the unlocked vault; sent and replies come from the public summary.':'',
    s&&!Array.isArray(s.paused_sites)?'Paused sites are listed from the next cycle on.':''].filter(Boolean);
  return panel('Your sites',`${n(rows.length)} sites${pausedN?` · ${n(pausedN)} paused`:''}. A paused site gets no pitch, follow-up, form message or automatic answer; its replies and opt-outs are still read.`,
    rows.length?`<div class="ap-stack st-table table-wrap"><table><thead><tr><th scope="col">Site</th><th scope="col">Ready</th><th scope="col">Sent</th><th scope="col">Replies</th><th scope="col">Prospects</th><th scope="col">Page we pitch</th><th scope="col"><span class="sr-only">Pause or resume</span></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>${notes.length?`<p class="ap-note ap-pad">${e(notes.join(' '))}</p>`:''}`
      :empty('No sites crawled yet','The next cycle crawls every configured site.'));
}

/**
 * The credentials the last run could not use ({fields: field names, items: [label, text]}): a rejected DataForSEO or Gmail login
 * (capabilities.connections) and a Webclaw key it refused or that is not a Webclaw key (spend.webclaw.blocked; Webclaw is not a
 * connection). Only while that run used what is saved now: a credential saved again after it waits for the next run.
 */
export function rejectedLogins(s,updated={}){
  const fields=new Set(),items=[],conn=s?.capabilities?.connections||{},after=keys=>keys.some(x=>updated?.[x]&&updated[x]>s?.generated_at);
  const SERVICES={dataforseo:['DataForSEO',['DATAFORSEO_LOGIN','DATAFORSEO_PASSWORD']],gmail:['Gmail',['GMAIL_ADDRESS','GMAIL_APP_PASSWORD']],
    search_console:['Search Console',['GSC_SERVICE_ACCOUNT_JSON']],bing:['Bing Webmaster Tools',['BING_WEBMASTER_API_KEY']]};
  // Search Console and Bing (v8 CC-5): the engine's connection row, else its status objects. Only a key Google or Bing refused
  // counts; a disabled API, a quota or a network error is not a wrong key (indexSetupLine says what to do about those).
  const gsc=s?.capabilities?.search_console,bing=s?.capabilities?.bing,ga=s?.capabilities?.analytics;
  const refused=x=>x?.key===true&&!x.connected&&['oauth_rejected','invalid_key'].includes(x.error);
  // F4: older summaries called a disabled API or a missing permission 'rejected' too: that is not a wrong key either.
  const why=k=>conn[k]?.status==='rejected'&&!(k==='search_console'&&['api_disabled','no_permission'].includes(conn[k].error))?String(conn[k].error||'login rejected')
    :k==='search_console'&&(refused(gsc)||refused(ga))?`Google rejected the key (${refused(gsc)?gsc.error:ga.error})`
    :k==='bing'&&bing?.key===true&&bing.status==='rejected'?'the key was refused for every site (a wrong key, or no site verified in Bing Webmaster Tools)':'';
  for(const [k,[label,keys]] of Object.entries(SERVICES)){
    const w=why(k);if(!w||after(keys))continue;
    keys.forEach(x=>fields.add(x));items.push([label,w]);
  }
  const wcb=s?.spend?.webclaw?.blocked,wcWhy={rejected:'API key rejected (HTTP 401)',not_allowed:'the key may not run searches (HTTP 403)',not_a_key:'the saved value is not a Webclaw key (the vault key, a GitHub token, or a character no API key has)'}[wcb];
  if(wcWhy&&!after(['WEBCLAW_API_KEY'])){fields.add('WEBCLAW_API_KEY');items.push(['Webclaw',wcWhy])}
  return {fields,items};
}

// ---- Engine room: the technical detail, folded away ----
/** Why Webclaw stopped for a cycle (spend.webclaw.blocked, a fixed code from search.mjs), in the owner's words. */
const WEBCLAW_STOP={rejected:'key rejected',not_allowed:'plan or key scope has no search',no_credits:'no credits until the monthly reset',rate_limited:'rate limited',unavailable:'service unreachable',refused:'request refused',bad_response:'unexpected answer',
  not_a_key:'the saved value is not a Webclaw key'};
/** Why Webclaw cannot search for the rest of the period although nothing stopped it (spend.webclaw.paused, WebclawSearch.paused()). */
const WEBCLAW_PAUSE={off:'off (WEBCLAW_MONTHLY_CREDITS is below one search)',monthly_cap:'monthly budget used up',plan_credits:'no plan credits left (purchased packs are never spent)',rate_limited:'waiting out a rate limit'};
/** A stage's HTTP counts (wave-1 stages.<name>.http): requests, ok, redirects, 4xx, 5xx, failed; '' when the stage has none. */
const HTTP_PARTS=[['ok','ok'],['redirect','redirects'],['client_error','client errors (4xx)'],['server_error','server errors (5xx)'],['failed','failed']];
function stageHttp(x,{escapeHTML:e,n}){
  if(!x||typeof x!=='object'||!(Number(x.requests)>0))return '';
  return `<small>${e(['HTTP: '+n(toInt(x.requests))+' requests',...HTTP_PARTS.filter(([k])=>Number(x[k])>0).map(([k,l])=>`${n(toInt(x[k]))} ${l}`)].join(' · '))}</small>`;
}
const OFFER_LABEL={broken_citation_fix:'Replace a dead citation',unlinked_mention:'Make an existing mention clickable',tool_resource:'Free tool for their readers',
  original_data:'Original method or data',competitor_alternative:'Alternative to a resource they cite',resource_update:'Resource-list addition'};
/**
 * Draft-only partnership proposals (partnership.mjs) from the vault: the offer, the evidence it rests on, the pilot arm and the
 * draft to review. Nothing here sends: the owner copies a draft, edits it and sends it from Gmail if it is right.
 */
export function partnershipsPanel(list,h,pilot=null,{max=30,marks=null}={}){
  const {escapeHTML:e,external,n,panel,empty}=h,all=Array.isArray(list)?list:[],open=all.filter(x=>x&&x.status==='proposed'),approved=all.filter(x=>x&&x.status==='approved');
  const arms=pilot?.arms?`Pilot: ${['value_led','resource_pitch'].map(k=>`${k==='value_led'?'value-led':'resource pitch'} ${n(toInt(pilot.arms[k]?.contacted))} sent, ${n(toInt(pilot.arms[k]?.matured))} matured, ${n(toInt(pilot.arms[k]?.positive))} positive${pilot.arms[k]?.reply_rate?` (reply rate ${Math.round(100*pilot.arms[k].reply_rate.rate)}%, 95% CI ${Math.round(100*pilot.arms[k].reply_rate.low)}–${Math.round(100*pilot.arms[k].reply_rate.high)}%)`:''}`).join('; ')}.${pilot.exploratory?' Exploratory: too few matured publishers to compare the arms.':''}${pilot.stop?' Stopped: '+(pilot.stops||[]).join('; '):''}`:'';
  const rows=[...approved,...open].slice(0,max).map(x=>{const pg=httpUrl(x.page_url),as=httpUrl(x.asset_url);
    return `<tr><td><strong>${e(x.domain)}</strong>${pg?external(pg,blPath(pg)):''}<small>${e(x.site)} · ${e(x.channel==='email'?'email':'contact form')}</small></td>`
      +`<td><span class="tag blue">${e(own(OFFER_LABEL,x.offer_type)||x.offer_type)}</span>${as?`<small>${external(as,blPath(as))}</small>`:''}<small>score ${n(toInt(x.score))} · ${e(x.arm==='value_led'?'value-led arm':'resource-pitch arm')}</small></td>`
      +`<td>${(Array.isArray(x.evidence)?x.evidence:[]).slice(0,4).map(v=>`<small>${e(v?.fact||'')}</small>`).join('')}</td>`
      +`<td><details><summary>Draft</summary><div class="pre-detail">${e(x.draft||'')}</div></details>${x.status==='approved'?`<small>Approved ${e(utcDay(x.approved_at)||'')}: send it from Gmail yourself; the Sent-folder check marks it sent.</small>`+ledgerButtons(x,{marks,e,yes:'partner_approve',no:'partner_reject',yesLabel:'',noLabel:'Withdraw approval',what:x.domain}):ledgerButtons(x,{marks,e,yes:'partner_approve',no:'partner_reject',yesLabel:'Approve',noLabel:'Reject',what:x.domain})}</td></tr>`});
  return panel('Partnership proposals (draft-only)',`${n(open.length)} waiting for your decision${approved.length?`, ${n(approved.length)} approved and not sent yet`:''}. Each rests on a benefit to the publisher alone; no link is asked in return. Nothing is sent: review, edit and send by hand if it fits. ${arms}`,
    rows.length?stacked(h,['Publisher','Offer','Evidence','Draft'],rows)+(open.length+approved.length>max?`<p class="ap-note ap-pad">Showing ${max} of ${n(open.length)}.</p>`:''):empty('No open proposals','They appear once qualified publishers have a concrete reason to link.'));
}
/** The engine's effective send readiness (run.mjs sendReadiness): the configured mode, what actually happens, and each blocker's fix. */
export function readinessLine(s,{escapeHTML:e}){
  const r=s?.send_readiness;if(!r||typeof r!=='object'||!Array.isArray(r.blockers))return '';
  const label={sending:'sending automatically',drafts:'saving drafts for you',off:'off',blocked:'blocked'}[r.effective]||'unknown';
  const fixes=r.blockers.filter(b=>b&&typeof b.fix==='string').slice(0,10).map(b=>`<li>${e(b.fix)}</li>`).join('');
  const GATE={identity:'Identity',permission:'Permission',suppression:'Suppression',duplicate_guard:'Duplicate guard',verification:'Inbox verification',deliverability:'Deliverability',jurisdiction_consent:'Jurisdiction and consent'};
  const ST={pass:'✓ pass',fail:'✗ blocked',unknown:'? not measured yet',per_recipient:'checked per recipient'};
  const gates=Array.isArray(r.gates)?r.gates.filter(g=>g&&own(GATE,g.key)).map(g=>`<li data-gate="${e(g.key)}" data-state="${e(String(g.state))}"><b>${e(GATE[g.key])}</b>: ${e(own(ST,g.state)?ST[g.state]:String(g.state))}${g.evidence?` <small>(${e(String(g.evidence))})</small>`:''}</li>`).join(''):'';
  return `<p class="ap-note" data-readiness="${e(String(r.effective))}">Configured: <b>${e(String(r.configured_mode||'—'))}</b>; effective now: <b>${e(label)}</b>.</p>${fixes?`<ul class="ap-list">${fixes}</ul>`:''}${gates?`<details class="ap-gates"><summary>Send gate, check by check</summary><ul class="ap-list">${gates}</ul></details>`:''}`;
}
/**
 * Dec 2026 audit (item 12): one step per distinct state, each from its own published count and never inferred from another.
 * Qualified, eligible, verified, blocked, emailed, replied, won, retained and measured are different facts; a step is shown only
 * when the summary carries its count (an older engine shows fewer steps, never a guessed number).
 */
export function funnelRows(s){
  const f=s?.funnel||{},o=s?.outreach||{},b=s?.backlinks||{},m=s?.link_impact||{},num=x=>Number.isFinite(Number(x))?Math.max(0,Math.floor(Number(x))):null;
  const held=['retry_later','held_permanent','held_owner'].every(k=>o[k]!=null)?num(o.retry_later)+num(o.held_permanent)+num(o.held_owner):null;
  return [
    ['evaluated','Evaluated','pages checked against the publisher rules',num(f.prospects_evaluated),'prospects_evaluated'],
    ['qualified','Qualified','passed the publisher and page rules',num(f.qualified),'qualified'],
    ['eligible','Eligible to email','queued with an inbox that may be emailed (verified, or checked at send time)',num(o.sendable_now)],
    ['verified','Inbox verified now','a mailbox check a send can rely on (expires within 24 hours)',num(o.verified_ready)],
    ['blocked','Held','queued but held: by the inbox, a safety rule or you',held],
    ['emailed','Emailed','publishers sent a first pitch (reconciled with the Sent folder)',num(f.contacted),'contacted'],
    ['replied','Replied','publishers who answered',num(f.replied),'replied'],
    ['won','Won','a link found on the publisher\'s page after outreach',num(f.won),'won'],
    ['retained','Live now','links of any origin live at their last re-check',num(b.live)],
    ['measured','Measured','links with Search Console data around the link date',num(m.observed)],
  ].filter(r=>r[3]!=null).map(([key,label,means,value,funnelKey])=>({key,label,means,value,funnelKey:funnelKey||null}));
}
export function engineRoom(s,h,{tasks=ownerTasks(s),control=null,open=false,now=Date.now(),keyOpens=false}={}){
  const {escapeHTML:e,n,niceTime,panel,statusTag}=h,f=s?.funnel||{};
  const hist=s?.history||[],prev=hist.length>1?hist[hist.length-2]:null,rows=funnelRows(s),top=Math.max(1,...rows.map(r=>r.value));
  const delta=k=>{if(!prev||!k)return '';const d=(f[k]||0)-(prev[k]||0);return d?`<small class="ap-delta ${d>0?'up':'down'}">${d>0?'+':''}${n(d)} today</small>`:'<small class="ap-delta">no change today</small>'};
  const funnel=`<div class="panel-pad pipeline ap-funnel">${rows.map(r=>`<div class="pipeline-row" data-step="${e(r.key)}"><span>${e(r.label)}<small>${e(r.means)}</small></span><div class="pipeline-track"><div class="pipeline-fill" data-w="${Math.min(100,100*r.value/top)}"></div></div><strong>${n(r.value)}${delta(r.funnelKey)}</strong></div>`).join('')}</div>`;
  const stageRows=Object.entries(s?.stages||{}).map(([k,v])=>`<div class="site-row"><div class="site-monogram" aria-hidden="true">${v?.ok?'✓':v?.ok===false?'!':'–'}</div><div><strong>${e(k.replaceAll('_',' '))}</strong><small>${e(v?.ok===false?v.error:v?.skipped?'Skipped: '+v.skipped:v?.result?Object.entries(v.result).filter(([,x])=>typeof x!=='object').map(([a,b])=>`${a.replaceAll('_',' ')} ${b}`).join(' · '):'ok')}</small>${stageHttp(v?.http,h)}</div>${v?.ok==null&&/not connected|not set\b/i.test(String(v?.skipped||''))?'<span class="tag">Not set up</span>':statusTag(v?.ok?'completed':v?.ok===false?'failed':'hold')}</div>`).join('');
  const sp=s?.spend||{},money=x=>'$'+(Number(x)||0).toFixed(2);
  const facts=[`Search spend ${money(sp.today_usd)} today, ${money(sp.month_usd)} this month (caps ${money(sp.daily_cap_usd)} / ${money(sp.monthly_cap_usd)})${sp.balance_usd!=null?`; DataForSEO balance ${money(sp.balance_usd)}`:''}`,
    sp.webclaw?`Webclaw: ${n(sp.webclaw.credits_this_month)} of ${n(sp.webclaw.monthly_cap)} credits this month (counted at ${n(sp.webclaw.credits_per_search)} a search)${sp.webclaw.plan_credits_left!=null?`, ${n(sp.webclaw.plan_credits_left)} plan credits left`:''}${sp.webclaw.balance_read===false?'; plan balance not readable: purchased packs are not excluded, the monthly cap alone limits searches':''}${sp.webclaw.blocked?` · stopped this cycle: ${WEBCLAW_STOP[sp.webclaw.blocked]||'unexpected answer'}`:sp.webclaw.paused?` · paused: ${WEBCLAW_PAUSE[sp.webclaw.paused]||'out of budget'}`:''}`:'',
    s?.owner_actions?.at?`Owner actions: ${n(toInt(s.owner_actions.applied))} applied, ${n(toInt(s.owner_actions.rejected))} rejected (${niceTime(s.owner_actions.at)})`:'',
    control?.error?`Live GitHub status unavailable: ${control.error}`:''].filter(Boolean);
  const log=`<details class="data-note" data-keep="enginelog"${ui.open.enginelog?' open':''}><summary><strong>Last run log</strong></summary><div class="pre-detail ap-log">${e((s?.log||[]).join('\n'))}</div></details>`;
  return `<details class="engine ap-gap" data-keep="engine"${open?' open':''}><summary><span class="engine-title">Engine room</span><small>Health notes, sending and the verification ledger, the last cycle's stages and its log</small></summary><div class="engine-body">
    <div class="overview-grid ap-ov">${healthPanel(s,h,tasks,{runUrl:httpUrl(control?.run?.url),keyOpens})}${headed(sendingPanel(s,h,{now}),'ap-sending-title')}</div>
    <div class="overview-grid ap-ov-b ap-gap">${panel('Outreach funnel','Every number is a stored, verified record',funnel+exchangeFunnel(s,h))}${panel('Last cycle','Each stage runs independently',`<div class="sites-list">${stageRows}</div>`)}</div>
    <div class="data-note"><strong>Why aren't more pitches going out?</strong>${readinessLine(s,h)}${outreachLine(s,h,now)}<ul class="ap-list">${facts.map(x=>`<li>${e(x)}</li>`).join('')}</ul></div>${log}</div></details>`;
}

const FP_LABEL={neighbor:'Sites recommended by qualified pages (free)',link_gap:'Competitor link gap (pages linking to rivals)',phrase_resources:'"page phrase" resources',phrase_links:'"page phrase" "useful links"',phrase_blog:'"page phrase" blog',link_roundup:'"link roundup" posts',weekly_roundup:'"weekly roundup" posts',best_of_web:'"best of the web" lists',further_reading:'"further reading" sections',helpful_resources:'"helpful resources" pages',recommended_tools:'"recommended tools" pages',mention:'Unlinked brand mentions',intent:'Same-topic articles',resources:'"{topic} resources"',intitle_resources:'intitle:resources',useful_links:'"useful links" pages',tools:'"{topic} tools"',free_tools:'"free {topic} tools"',best_resources:'"best {topic} resources"',useful_websites:'"useful websites"',statistics:'"{topic} statistics"',research_resources:'"research resources"',sources:'"{topic} sources"',blogs_to_follow:'"blogs to follow"',recommended_reading:'"recommended reading"',inurl_resources:'inurl:resources',inurl_links:'inurl:links',best_guides:'"best … guides"',k_resources:'"{page topic} resources"'};
function learningPanel(h,s){
  const {escapeHTML:e,external,n,panel,table,empty}=h,L=s.learning;
  if(!L)return '';
  const fps=(L.footprints||[]).slice(0,10).map(x=>`<tr><td><strong>${e(FP_LABEL[x.footprint]||x.footprint)}</strong></td><td>${n(x.queries)}</td><td>${n(x.ready)}</td><td><strong>${Math.round(x.rate*100)}%</strong><small>${x.queries<3?'still testing':''}</small></td></tr>`);
  const evidence=L.acquisition_evidence,assets=(L.assets||[]).slice(0,10).map(x=>`<tr><td>${external(x.url,new URL(x.url).pathname)}</td><td>${n(x.sent)}</td><td>${n(x.replied)}</td><td>${n(x.positive)}</td><td>${n(x.verified_earned??0)}</td></tr>`);
  const verified=evidence?panel('Verified acquisition evidence','Mature publisher cohorts, exact editorial links and observed retention. No causal traffic claims.',`<p class="ap-pad"><strong>${n(toInt(evidence.earned))} verified editorial acquisitions</strong> from ${n(toInt(evidence.matured))} mature publishers. Observed retention: ${n(toInt(evidence.retained_30d))} at 30 days · ${n(toInt(evidence.retained_60d))} at 60 days · ${n(toInt(evidence.retained_90d))} at 90 days. ${toInt(evidence.earned)<5?'Insufficient wins to learn acquisition lift; ranking remains conservative.':'Outcome feedback is observational, not a causal estimate.'}</p>`):'';
  return `<div class="ap-gap">${verified}${panel('What Autopilot is learning: searches','Search patterns ranked by pitchable prospects found per search; the best ones are used first',fps.length?stacked(h,['Search pattern','Searches','Prospects','Yield'],fps):empty('Not enough data yet','Yields appear after the first searches.'))}</div><div class="ap-gap">${panel('Which of your pages earn replies','Replies are diagnostic only. Verified acquisition outcomes, demand confidence and queue pressure guide allocation.',assets.length?stacked(h,['Page','Pitched','Replies','Positive','Verified editorial links'],assets):empty('No pitches yet','Results appear after the first pitches.'))}</div>`;
}
// ---- Overview: "what needs me, and is the engine working". Built from the public summary only (counts, code names). ----
const GMAIL_INBOX='https://mail.google.com/mail/u/0/#inbox',MiB=1048576;
/**
 * An automatic answer to the latest reply waits for the recipient's send window or tomorrow's credits (replies.mjs answerDue):
 * Autopilot answers it by itself, so it is not the owner's to decide while the wait lasts (R4R1-E2E-3).
 */
export const answerDue=(p,now=Date.now())=>{const d=p?.answer_due;if(!d||typeof d!=='object'||!(Date.parse(d.until)>now))return false;
  const r=[...(Array.isArray(p.history)?p.history:[])].reverse().find(h=>h?.type==='reply');return !!r&&(!r.message_id||r.message_id===d.for)};
/** A reply that waits for the owner's decision (sticky until the owner answers): the funnel's needs_owner rule. */
export const needsOwner=p=>!!p?.needs_owner&&!p.owner_decided_at&&!answerDue(p);
/** Conditions in plain words. */
export const CONDITION_WORDS={paid:'fee',reciprocal:'link back',guest_post:'guest post'};
// The to-do list shows these itself, so the health list leaves them out while there are such tasks.
const STRIP_CODES=new Set(['owner_decision_pending','replies_waiting']);
/** Replies waiting for the owner: decisions, plus other replies nobody has answered yet (awaiting_reply includes the decisions). */
export function needsYou(f){
  const int=x=>Math.max(0,Math.floor(Number(x)||0)),owner=int(f?.needs_owner),waiting=int(f?.awaiting_reply),other=Math.max(0,waiting-owner);
  return {owner,waiting,other,total:owner+other};
}
/**
 * Everything that waits for the owner, from the public summary (counts only): reply decisions and other unanswered replies,
 * promised return links that are overdue (owed: overdue plus those still due), and contact-form messages to paste.
 * `local.forms` replaces the public form count with what this browser has not marked as pasted (vault open).
 */
export function ownerTasks(s,local={}){
  const int=x=>Math.max(0,Math.floor(Number(x)||0)),ny=needsYou(s?.funnel),f=s?.funnel||{};
  const overdue=int(f.exchanges_overdue),owed=Math.max(overdue,int(f.exchanges_owed)),forms=int(local?.forms??s?.outreach?.form_queue?.ready);
  return {...ny,replies:ny.total,overdue,owed,forms,total:ny.total+overdue+forms};
}
/** The watchdog codes the to-do list shows as tasks while there are any (the health list leaves them out). */
export const stripCodes=t=>new Set([...(t?.replies?STRIP_CODES:[]),...(t?.overdue?['exchange_owed']:[]),...(t?.forms?['forms_ready']:[])]);
const LEVELS={action:['red','Do this'],warn:['amber','Watch'],info:['blue','Note']};
// Where each alert is fixed (DASH-3): the exact Settings field, a section of this page, the provider's own page, the alert's
// GitHub issue (notify.mjs titles it "LinkForge: <code>") or the run log. Every code health.mjs raises at warn or action level
// is here, owner work (the to-do list's own tasks), funding (one item) or a self-healing note (NOTE_ONLY); a test checks it.
const VERIFALIA_APP='https://app.verifalia.com/';
const settingsAct=field=>({type:'ap',ap:'open-connect',label:'Open Settings',field});
const issueAct=code=>({type:'link',href:`${REPO}/issues?q=${encodeURIComponent(`is:issue is:open label:linkforge-alert "LinkForge: ${code}"`)}`,label:'Open the GitHub issue'});
/** A stall: the Sending panel says why; with no credit left today, Verifalia's own page is one tap away too. */
const sendingActs=s=>{const v=s?.capabilities?.verifier,c=capacityToday(s);return [{type:'ap',ap:'goto-sending',label:'Open Sending'},...(c.creditsLeft===0||v?.balance?.free_credits===0?[{type:'link',href:VERIFALIA_APP,label:'Verifalia credits'}]:[])]};
export const ALERT_FIX={
  gmail_send_blocked:()=>[settingsAct('GMAIL_APP_PASSWORD')],gmail_rejected:()=>[settingsAct('GMAIL_APP_PASSWORD')],mailbox_rebuild_pending:()=>[settingsAct('GMAIL_APP_PASSWORD')],
  dataforseo_rejected:()=>[settingsAct('DATAFORSEO_LOGIN')],webclaw_rejected:()=>[settingsAct('WEBCLAW_API_KEY')],
  // Webclaw out of plan credits: its own dashboard shows the balance; a changed search API: the run log shows Webclaw's lines.
  webclaw_paused:()=>[{type:'link',href:WEBCLAW_DASH,label:'Open Webclaw'}],
  webclaw_format:(a,{runUrl})=>[{type:'link',href:runUrl||`${REPO}/actions/workflows/autopilot.yml`,label:'Open the run log'}],
  verifier_off:(a,{s})=>[settingsAct(s?.capabilities?.verifier?.key?'EMAIL_VERIFY_DAILY_LIMIT':'VERIFALIA_USERNAME')],
  verifier_rejected:()=>[settingsAct('VERIFALIA_USERNAME')],verifier_permission:()=>[{type:'link',href:VERIFALIA_APP,label:'Open Verifalia users'},settingsAct('VERIFALIA_USERNAME')],
  hold_with_verified:()=>[settingsAct('OUTREACH_MODE')],templates_only:()=>[settingsAct('GROQ_API_KEY')],
  sender_identity_incomplete:(a,{s})=>[settingsAct(s?.sender?.sender_name===false?'SENDER_NAME':'SENDER_POSTAL_ADDRESS')],
  dataforseo_external:()=>[{type:'link',href:DFS_BILLING,label:'Open DataForSEO'}],
  sending_stalled:(a,{s})=>sendingActs(s),low_throughput:(a,{s})=>sendingActs(s),
  // v8 W2-D1 codes (health.mjs): Search Console and Bing keys and access, proactive exchange offers, lost backlinks.
  gsc_rejected:()=>[settingsAct('GSC_SERVICE_ACCOUNT_JSON')],
  gsc_api_disabled:()=>[{type:'link',href:'https://console.cloud.google.com/apis/library/searchconsole.googleapis.com',label:'Enable the API'}],
  gsc_no_access:()=>[{type:'link',href:'https://search.google.com/search-console/users',label:'Open Search Console users'}],
  bing_site_missing:()=>[{type:'link',href:'https://www.bing.com/webmasters',label:'Open Bing Webmaster Tools'},settingsAct('BING_WEBMASTER_API_KEY')],
  exchange_offers_proactive:()=>[settingsAct('LINK_EXCHANGE')],backlinks_lost:()=>[{type:'tab',tab:workspaceMode?'recover':'prospects',label:'Open Backlinks'}],
  cite_first:()=>[{type:'tab',tab:'prospects',label:'Open Citations to add'}],
  journo_requests:()=>[{type:'link',href:'https://mail.google.com/mail/u/0/#drafts',label:'Open Gmail Drafts'}],
  site_not_indexed:()=>[{type:'link',href:'https://search.google.com/search-console/manual-actions',label:'Open Manual actions'},{type:'tab',tab:'index',label:'Open Indexation'}],
  restoration_fixes:()=>[{type:'tab',tab:workspaceMode?'recover':'prospects',label:'Open Restoration proposals'}],restoration_check_failed:()=>[{type:'tab',tab:workspaceMode?'recover':'prospects',label:'Open Restoration proposals'}],
  partnership_decisions:()=>[{type:'tab',tab:'prospects',label:'Open Partnership proposals'}],
  no_pitchable_page:()=>[{type:'tab',tab:'sites',label:'Open Sites'}],site_failing:()=>[{type:'tab',tab:'index',label:'Open Indexation'}],
  // A locked vault: this device's key is offered only once it is proven to open the published vault; else GitHub's secrets page.
  vault_locked:(a,{keyOpens})=>keyOpens?[{type:'ap',ap:'savekey',label:'Save this device\'s vault key to GitHub'}]:[{type:'link',href:`${REPO}/settings/secrets/actions`,label:'Open the Actions secrets'}],
  serp_format:a=>[issueAct(a.code)],paid_discovery_dead:a=>[issueAct(a.code)],vault_size:a=>[issueAct(a.code)],
  // The repository past 1 GB (RC-9): a developer change, explained in its GitHub issue and OPERATIONS.md.
  repo_size:a=>[issueAct(a.code)],
  // stage_<name>: a stage that keeps failing (replies, Sent check) stops opt-out reading or duplicate checks, so it stays a task.
  stage_:(a,{runUrl})=>[{type:'link',href:runUrl||`${REPO}/actions/workflows/autopilot.yml`,label:'Open the run log'}],
  // Owner work and funding (their to-do items come from the counts; these are Engine health's buttons).
  exchange_owed:()=>[{type:'ap',ap:'goto-exchanges',label:'Open Exchanges'}],
  owner_decision_pending:()=>[{type:'link',href:GMAIL_INBOX,label:'Open Gmail'}],replies_waiting:()=>[{type:'link',href:GMAIL_INBOX,label:'Open Gmail'}],
  // Replies to our outreach that match no prospect (CONV-7): nothing answers them, so the owner finds them in Gmail.
  replies_unmatched:()=>[{type:'link',href:GMAIL_INBOX,label:'Open Gmail'}],
  dataforseo_funds:()=>[{type:'link',href:DFS_BILLING,label:'DataForSEO billing'}],dataforseo_low:()=>[{type:'link',href:DFS_BILLING,label:'DataForSEO billing'}]};
/** The actions that fix an alert: [{type:'ap'|'link'|'tab',...}], empty for a note. `ctx`: {s, runUrl, keyOpens}. */
export function alertActions(a,ctx={}){
  const code=String(a?.code||''),fix=Object.hasOwn(ALERT_FIX,code)?ALERT_FIX[code]:code.startsWith('stage_')?ALERT_FIX.stage_:null;
  return fix?fix(a,{s:null,runUrl:'',keyOpens:false,...ctx}):[];
}
/** Self-diagnosis (summary.attention) by level, each with its fix, plus whether the last cycle's stages ran and the vault size. */
export function healthPanel(s,h,tasks=ownerTasks(s),ctx={}){
  const {escapeHTML:e,n,panel}=h,shown=stripCodes(tasks);
  const list=(s.attention||[]).filter(a=>a&&!shown.has(a.code));
  const lvl=a=>LEVELS[a.level]?a.level:'info',count={action:0,warn:0,info:0};for(const a of list)count[lvl(a)]++;
  // The same first action as the to-do item (alertActions); notes and self-healing warnings carry none.
  const btn=x=>x.type==='link'?`<a class="outline-btn ap-fix" href="${e(x.href)}" target="_blank" rel="noopener noreferrer">${e(x.label)} ↗</a>`
    :x.type==='tab'?`<button class="outline-btn ap-fix" type="button" data-ap="goto-tab" data-tab="${e(x.tab)}">${e(x.label)} →</button>`
    :`<button class="outline-btn ap-fix" type="button" data-ap="${e(x.ap)}"${x.field?` data-field="${e(x.field)}"`:''}>${x.ap==='open-connect'?'⚙ Open Settings':`${e(x.label)} →`}</button>`;
  const fix=a=>{if(lvl(a)==='info'||NOTE_ONLY.has(a.code))return '';const x=alertActions(a,{s,...ctx})[0];return x?btn(x):''};
  const rows=list.map(a=>{const [tone,label]=LEVELS[lvl(a)];return `<li class="ap-att ap-att-${tone}"><span class="tag ${tone}">${label}</span><div><strong>${e(named(a.message))}</strong><small>${e(named(a.fix))}</small>${fix(a)}</div></li>`}).join('');
  const st=Object.values(s.stages||{}),ran=st.filter(x=>x?.ok===true).length,failed=st.filter(x=>x?.ok===false).length,skipped=st.filter(x=>x?.ok===null).length;
  const sub=[`Last cycle ${ago(s.generated_at)}`,`${n(ran)} stage${ran===1?'':'s'} ran`,failed&&`${n(failed)} failed`,skipped&&`${n(skipped)} skipped`].filter(Boolean).join(' · ');
  const ok=!count.action&&!count.warn?`<div class="ap-health-ok"><span class="status-dot"></span><span><strong>Engine healthy.</strong> Nothing to fix from the last cycle${count.info?'; notes below':''}.</span></div>`:'';
  const counts=count.action||count.warn?`<p class="ap-note">${[count.action&&`<b>${n(count.action)}</b> to do`,count.warn&&`<b>${n(count.warn)}</b> to watch`,count.info&&`${n(count.info)} note${count.info===1?'':'s'}`].filter(Boolean).join(' · ')}</p>`:'';
  return panel('Engine health',sub,`<div class="panel-pad ap-health">${ok}${counts}${rows?`<ul class="ap-atts">${rows}</ul>`:''}${s.tuning?.max_queries?`<p class="ap-note">Self-tuning: up to ${n(s.tuning.max_queries)} searches next cycle.</p>`:''}${vaultLine(s.capabilities,h)}</div>`);
}
/** ACQ-EX-2: first pitches that carried a return-link offer over the history's last 7 days ('' before the engine counts them). */
function offerWeek(s,n){const H=(Array.isArray(s?.history)?s.history:[]).filter(x=>Number.isFinite(x?.first_pitches_with_offer)&&ISO_DAY.test(String(x.date||'')));if(!H.length)return '';
  const last=H.map(x=>x.date).sort().at(-1),from=new Date(Date.parse(last+'T00:00:00Z')-6*864e5).toISOString().slice(0,10);
  return `First pitches with a return-link offer, last 7 days: ${n(H.filter(x=>x.date>=from).reduce((a,x)=>a+toInt(x.first_pitches_with_offer),0))}.`}
/** The funnel card's 3-way exchange counts (public): offered, accepted, owed by the owner (overdue in red) and fulfilled. */
export function exchangeFunnel(s,{escapeHTML:e,n}){
  const f=s?.funnel||{};if(f.exchanges_offered==null)return '';
  const int=x=>Math.max(0,Math.floor(Number(x)||0)),over=int(f.exchanges_overdue),owed=Math.max(over,int(f.exchanges_owed)),sites=int(s?.exchanges?.by_partner_site_count);
  const items=[['Offered',f.exchanges_offered,''],['Accepted',f.exchanges_accepted,''],[over?`Owed by you · ${n(over)} overdue`:'Owed by you',owed,over?'bad':owed?'warn':''],['Fulfilled',f.exchanges_fulfilled,'good']];
  const mode=LIVE_SETTING.LINK_EXCHANGE(s);
  // Retired (Dec 2026 audit): no new offer is made in any case; only deals made earlier are tracked (none with 'off').
  const note=[mode==='off'?'Link exchanges are retired and tracking is off (setting: 3-way link exchanges).'
    :'Link exchanges are retired: no pitch, form message or answer offers one. Deals publishers accepted earlier are still tracked and honoured.',
    sites?`${n(sites)} of your sites ${sites===1?'gives or owes':'give or owe'} return links.`:'',offerWeek(s,n)].filter(Boolean).join(' ');
  return `<div class="panel-pad ap-xfunnel"><h3 class="ap-sub">3-way link exchanges</h3><div class="ap-split ap-split-4">${items.map(([l,x,t])=>`<div class="ap-split-item ${t}"><strong>${n(int(x))}</strong><span>${e(l)}</span></div>`).join('')}</div><p class="ap-note">${e(note)}</p></div>`;
}
const SHORT_DAY=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}); // built once (DASH-P2)
const shortDay=d=>{const t=new Date(String(d)+'T12:00:00Z');return Number.isNaN(t.getTime())?String(d||''):SHORT_DAY.format(t)};
const LEDGER_COLS=[['checks','Checks'],['valid','Valid'],['invalid','Invalid'],['catch_all','Catch-all'],['unknown','Unknown'],['unknown_server','Server unknown'],['no_answer','No answer'],['screen_only','Screen only'],['emails_sent','Sent']];
/** v8 CV-4/CV-6 ledger keys: shown only once a ledger day carries them; a day from before the tally shows —, not 0. */
const LEDGER_NEW=[['rechecks','Re-checks'],['recheck_valid','Re-check valid'],['proofs_unused','Proofs unused'],['catch_all_skipped','Catch-all skipped'],['server_skipped','Server skipped']];
/** Sends against the cap, verification credits, the ready queue split and the 14-day verification ledger. */
/** When pitches can go out, in the recipient's own time: weekdays, plus Saturday mornings unless the owner turned them off. */
const sendDays=s=>s?.sender?.saturday===false?'weekdays':'weekdays and Saturday mornings';
/** A send time worth printing: still ahead, and after the summary that published it (a past one only means "this cycle"). */
const futureSend=(s,now)=>{if(s?.send_readiness?.effective==='blocked')return false;const t=Date.parse(s?.outreach?.next_send_at||''),g=Date.parse(s?.generated_at||'');return Number.isFinite(t)&&t>now&&!(t<=g)};
export function sendingPanel(s,h,{now=Date.now()}={}){
  const {escapeHTML:e,n,niceTime,panel}=h,c=s.capabilities||{},o=s.outreach||{},v=c.verifier||{},mode=c.outreach_mode||o.mode;
  const capa=capacityToday(s,{now}),reset=`00:00 UTC (${untilText(capa.resetAt,now)})`,next=futureSend(s,now);
  const pct=(a,b)=>b>0?Math.min(100,Math.round(100*a/b)):0;
  const meter=(label,value,note,fill,tone='')=>`<div class="ap-meter ${tone}"><div class="ap-meter-top"><span>${e(label)}</span><strong>${e(value)}</strong></div>${fill==null?'':`<div class="pipeline-track"><div class="pipeline-fill" data-w="${fill}"></div></div>`}<small>${e(note)}</small></div>`;
  // Today's numbers (capacityToday): after 00:00 UTC, before the next cycle publishes, they start again at 0 (R1UX-7).
  const sent=capa.sent,cap=Number(o.cap_today??c.daily_send_cap)||0;
  const sendM=s.send_readiness?.effective==='blocked'?meter('Outreach','Blocked','Delivery paused at last check',null,'muted')
    :mode==='send'?meter('Sent today',`${n(sent)} / ${n(cap)}`,cap&&sent>=cap?'Today\'s cap is used; more tomorrow (warm-up ramp)':o.sending_now&&capa.sameDay?'Sending during this cycle'
      :capa.reason==='credits'&&!(next&&Date.parse(o.next_send_at)>=capa.resetAt)?`No queued inbox is verified and ${capa.cause==='free_credits'?'Verifalia\'s free credits for today are used up':'today\'s checks are used'}: sends resume after ${reset}`
      :next?`Next pitches from ${niceTime(o.next_send_at)}`:`Waiting for recipients' business hours (${sendDays(s)})`,pct(sent,cap))
    :meter('Sending',mode==='draft'?'Drafts only':'Off',mode==='draft'?'Pitches are written into Gmail Drafts; nothing is sent automatically':'Research only: nothing is written or sent',null,'muted');
  const used=capa.used??0,lim=Number(v.daily_limit)||0,hunter=Number(v.hunter_daily_limit)>0?` · Hunter ${n(capa.hunterUsed??0)} / ${n(v.hunter_daily_limit)}`:'';
  const checkM=v.ready?meter('Verification credits today',`${n(used)} / ${n(lim)}`,(used>=lim?'Used up: more after midnight UTC':capa.freeOut?'Verifalia\'s free credits for today are used up: more after midnight UTC'
      :!capa.sameDay?'Reset at 00:00 UTC: today\'s checks are counted from the next cycle':'Free credits only; every email needs a fresh pass')+hunter,pct(used,lim),used>=lim||capa.freeOut?'warn':'')
    :meter('Verification credits today','Off',v.key?'The daily limit is 0, so nothing can be sent':'No verifier connected, so nothing can be sent',null,'warn');
  const cpe=Number(v.credits_per_email),cpeM=meter('Credits per email (7 days)',v.credits_per_email!=null&&Number.isFinite(cpe)?String(cpe):'—',
    v.credits_per_email!=null&&Number.isFinite(cpe)?'Verification credits spent for each email sent':Array.isArray(v.ledger)?'No email sent in the last 7 days':'Measured from the next cycle on',null);
  // The queue by what it costs (DASH-1): verified now (sendable without a credit), to verify (one credit each), retry later, held.
  const split=o.sendable_now!=null&&o.to_verify!=null?`<div class="ap-split ap-split-4">${[['Verified now',capa.verified,'good'],['To verify (1 credit each)',o.to_verify,''],['Retry later',o.retry_later,''],['Held for good',o.held_permanent,'muted']].map(([l,x,t])=>`<div class="ap-split-item ${t}"><strong>${n(x)}</strong><span>${l}</span></div>`).join('')}</div>
    <p class="ap-note">Of ${n(o.ready)} ready. Retry later: waiting for a re-check. Held for good: catch-all, invalid, no mail server, suppressed or emailed in the last 90 days.${v.ready&&capa.creditsLeft===0?` Today's credits are used up until ${reset}: an inbox to verify waits until then.`:''}</p>`
    :o.sendable_now!=null?`<div class="ap-split">${[['Sendable now',o.sendable_now,'good'],['Retry later',o.retry_later,''],['Held for good',o.held_permanent,'muted']].map(([l,x,t])=>`<div class="ap-split-item ${t}"><strong>${n(x)}</strong><span>${l}</span></div>`).join('')}</div>
    <p class="ap-note">Of ${n(o.ready)} ready. Retry later: waiting for a re-check. Held for good: catch-all, invalid, no mail server, suppressed or emailed in the last 90 days.</p>`
    :o.ready!=null?`<p class="ap-note">${n(o.verified_ready)} of ${n(o.ready)} ready inboxes are verified.</p>`:'';
  const blocked=s.stages?.outreach?.result?.send_blocked;
  const alerts=[blocked&&`Gmail refused to send this cycle (${({gmail_auth:'login refused',gmail_limit:'sending limit reached'}[blocked]||String(blocked).replaceAll('_',' ')).slice(0,120)}), so sending stopped until the next cycle.`,
    c.rebuild_required&&'Sending is held until the mailbox has been read back into the new vault.'].filter(Boolean).map(x=>`<div class="ap-send-alert">${e(x)}</div>`).join('');
  const L=(Array.isArray(v.ledger)?v.ledger:[]).slice(-14).reverse(),tot=k=>L.reduce((a,x)=>a+(Number(x?.[k])||0),0);
  const has=k=>L.some(x=>Number.isFinite(x?.[k])),extra=LEDGER_NEW.filter(([k])=>has(k)),cols=[...LEDGER_COLS,...extra],cell=(x,k)=>LEDGER_COLS.some(c=>c[0]===k)||Number.isFinite(x?.[k])?n(x?.[k]):'—';
  const known=Number.isFinite(v.catch_all_domains_known)?Math.max(0,Math.floor(v.catch_all_domains_known)):null;
  const newNote=[has('rechecks')&&'Re-checks: inboxes checked again after an unknown (Re-check valid: how many passed then).',has('proofs_unused')&&'Proofs unused: verified inboxes whose proof expired before a send used it.',
    (has('catch_all_skipped')||has('server_skipped'))&&'Catch-all and Server skipped: credits not spent on a domain already known to accept everything, or on a mail server that kept failing.',
    known!=null&&`${n(known)} catch-all domains known (90 days).`].filter(Boolean).join(' ');
  const ledger=L.length?`<div class="ap-mini ap-ledger table-wrap"><table><thead><tr><th>Day</th>${cols.map(([,l])=>`<th>${l}</th>`).join('')}</tr></thead><tbody>${L.map(x=>`<tr><td>${e(shortDay(x.date))}</td>${cols.map(([k])=>`<td>${cell(x,k)}</td>`).join('')}</tr>`).join('')}</tbody>
    <tfoot><tr><td>${L.length} days</td>${cols.map(([k])=>`<td>${n(tot(k))}</td>`).join('')}</tr></tfoot></table></div><p class="ap-note">Catch-all and unknown never pass; a second unknown from the same inbox retires it. Server unknown: unknowns the mail server caused (timeout, unavailable), counted within Unknown. No answer: a credit that bought no verdict (still pending, or the provider failed). Screen only: free credits that would expire anyway (weekends, and evenings once the next day's sends are covered); a send still needs a fresh check.${newNote?' '+e(newNote):''}</p>`
    :`<p class="ap-note">${Array.isArray(v.ledger)?'No mailbox checks in the last 14 days.':'The verification ledger appears after the next cycle.'}</p>`;
  return panel('Sending','Today against the caps, and what the verification credits bought',`<div class="panel-pad ap-send" id="ap-sending">${alerts}${sendM}${checkM}${cpeM}${split}<h3 class="ap-sub">Verification, last 14 days</h3>${ledger}</div>`);
}
const WRITER={claude:'Claude',cloudflare:'Cloudflare AI (free)',groq:'Groq (free)',gemini:'Gemini (free)',custom:'Custom AI',template:'Template'};
export const writerLabel=k=>WRITER[k]||String(k).replaceAll('_',' ');
export function variantLabel(k){
  if(k==='unrecorded')return 'Before tracking began';
  const [kind,...rest]=String(k).split(':');
  return rest.length?`${{ai:'AI',template:'Template'}[kind]||kind.replaceAll('_',' ')} · ${rest.join(':').replaceAll('_',' ')}`:String(k).replaceAll('_',' ');
}
const REASON={only_non_editorial_inbox_published:'only a non-editorial inbox',no_email_published:'no email published',publisher_pages_unreachable:'publisher pages unreachable',catch_all_domain:'mail server accepts everything',
  mailbox_accept_all:'mail server accepts everything',mailbox_invalid:'inbox does not exist',mailbox_unknown:'verifier could not decide',publisher_mismatch:'address of another domain',unrecorded:'reason not recorded'};
export const reasonLabel=k=>REASON[k]||String(k).replaceAll('_',' ');
/** "0.029" -> "2.9%"; whole percents from 10% up. */
export const pctText=x=>{const v=100*(Number(x)||0);return (v>0&&v<10?v.toFixed(1):String(Math.round(v)))+'%'};
/** Replies per email by writer and by message, with the Wilson 95% range drawn as a range, and what free screening retired. */
export function workingPanel(s,h){
  const {escapeHTML:e,n,panel,empty}=h,o=s.outreach||{};
  // by_situation (ACQ-EX-2): first pitches only, keyed by the pitch situation; with_offer says how many carried a 3-way offer.
  const groups=[['Pitch writer',o.by_writer,writerLabel],['Message',o.by_variant,variantLabel],['Situation (first pitches)',o.by_situation,k=>k==='unrecorded'?'Before tracking began':String(k).replaceAll('_',' ')],
    ['Context (first pitches)',o.by_context,k=>k==='unrecorded'?'Before tracking began':String(k).replaceAll('_',' ')]].map(([t,m,label])=>[t,Object.entries(m&&typeof m==='object'?m:{}).filter(([,r])=>r&&Number(r.sent)>0),label]);
  const ci=r=>Array.isArray(r.reply_ci95)&&r.reply_ci95.length===2&&r.reply_ci95.every(Number.isFinite)?r.reply_ci95:null;
  const top=Math.max(0.1,...groups.flatMap(([,rows])=>rows.map(([,r])=>ci(r)?.[1]||0)));
  const at=x=>Math.min(100,Math.round(1000*(Number(x)||0)/top)/10);
  const rate=r=>{const c=ci(r);return `<strong>${pctText(r.reply_rate)}</strong>${c?`<small>range ${pctText(c[0])}–${pctText(c[1])}</small><span class="ap-range" aria-hidden="true"><i data-l="${at(c[0])}" data-w="${Math.max(1,at(c[1])-at(c[0]))}"></i><b data-l="${at(r.reply_rate)}"></b></span>`:''}`};
  const tbl=([title,rows,label])=>rows.length?`<div class="ap-mini ap-work table-wrap"><table><thead><tr><th>${e(title)}</th><th>Sent</th><th>Replies</th><th>Positive</th><th>Reply rate</th></tr></thead><tbody>${rows.map(([k,r])=>`<tr><td><strong>${e(label(k))}</strong>${Number.isFinite(r.exposure_days)?`<small>sending for ${n(r.exposure_days)} day${r.exposure_days===1?'':'s'}</small>`:''}${Number(r.with_offer)>0?`<small>${n(r.with_offer)} with a return-link offer</small>`:''}</td><td>${n(r.sent)}</td><td>${n(r.replied)}</td><td>${n(r.positive)}</td><td class="ap-rate">${rate(r)}</td></tr>`).join('')}</tbody></table></div>`:'';
  const tables=groups.map(tbl).join('');
  const retired=Object.entries(o.retired_by_reason&&typeof o.retired_by_reason==='object'?o.retired_by_reason:{}).filter(([,x])=>Number(x)>0).sort((a,b)=>b[1]-a[1]);
  const ret=retired.length?`<div class="ap-retired"><h3 class="ap-sub">Retired by free screening</h3><div class="ap-chipline">${retired.map(([k,x])=>`<span>${e(reasonLabel(k))} <b>${n(x)}</b></span>`).join('')}</div><p class="ap-note">Their address could not meet the send rules, so no verification credit was spent on them.</p></div>`:'';
  return panel('What\'s working','Replies per email sent. The range is the 95% Wilson interval: while ranges overlap, it is too early to call a winner',
    tables||ret?`<div class="panel-pad ap-working">${tables||'<p class="ap-note">No sends to compare yet: results per writer and message appear after the first emails.</p>'}${ret}</div>`:empty('No sends to compare yet','Results per writer and message appear after the first emails.'));
}
/** Size and format of the sealed vault against Cloudflare Pages' 25 MiB per-file limit (warns at 15 MiB, alarms at 22 MiB, as health.mjs does). */
export function vaultLine(c,{escapeHTML:e}){
  const b=Number(c?.vault_bytes);if(!(b>0))return '';
  const size=b<MiB?`${Math.max(1,Math.round(b/1024))} KiB`:`${(b/MiB).toFixed(1)} MiB`,tone=b>=22*MiB?'red':b>=15*MiB?'amber':'';
  const fmt={'v2-gzip':'compressed (v2)',v1:'uncompressed (v1)'}[c.vault_format]||(c.vault_format?String(c.vault_format):'format unknown');
  return `<div class="ap-vault-line ${tone}"><span>Sealed vault: <b>${e(size)}</b> of Cloudflare's 25 MiB file limit · ${e(fmt)}${c.rebuild_required?' · mailbox read-back pending':''}</span><span class="ap-vault-bar"><i data-w="${Math.min(100,Math.round(1000*b/(25*MiB))/10)}"></i></span></div>`;
}
const ACTIVE=new Set(['positive','won','replied','followed_up','sent','drafted','ready','form_ready','contact_form','no_contact']);
const waitsForUs=p=>needsOwner(p)||!!p?.awaiting_us&&!answerDue(p);
const statusRank=s=>{const i=STATUS_ORDER.indexOf(s);return i<0?999:i};
/**
 * The prospect table: decisions first, then replies waiting for an answer, then by status (unknown ones last) and fit.
 * 'needs_you' shows only those two. A search (`q`: part of the domain, an email or the page URL) looks through every prospect,
 * whatever the status filter, so any publisher can be found and acted on (DASH-6).
 */
export function prospectView(all,filter='active',q=''){
  const term=String(q||'').trim().toLowerCase();
  const hit=p=>[p?.domain,p?.email,p?.page_url,...(Array.isArray(p?.emails)?p.emails:[])].some(x=>typeof x==='string'&&x.toLowerCase().includes(term));
  return (all||[]).filter(p=>p&&(term?hit(p):filter==='all'||(filter==='needs_you'?waitsForUs(p):filter==='active'?ACTIVE.has(p.status)||waitsForUs(p):p.status===filter)))
    .sort((a,b)=>(+needsOwner(b)-+needsOwner(a))||(+!!b.awaiting_us-+!!a.awaiting_us)||statusRank(a.status)-statusRank(b.status)||(b.score||0)-(a.score||0));
}
const STATUS_WORDS={delivery_uncertain:'Sent, outcome unknown',owner_skipped:'Never contact (you skipped it)',form_submitted:'Form message sent',form_skipped:'Form message skipped',stale_asset:'Our page is gone'};
const statusWords=s=>STATUS_WORDS[s]||String(s||'').replaceAll('_',' ');
/** The status options of the Prospects filter: every status present (in table order), with counts. */
export function prospectFilterOptions(all,filter='active'){
  const list=(all||[]).filter(Boolean),counts={needs_you:list.filter(waitsForUs).length};for(const p of list)counts[p.status]=(counts[p.status]||0)+1;
  const extra=Object.keys(counts).filter(k=>k!=='needs_you'&&!STATUS_ORDER.includes(k)&&/^[a-z_]{1,40}$/.test(k)).sort();
  return [...(counts.needs_you||filter==='needs_you'?['needs_you']:[]),'active','all',...STATUS_ORDER.filter(x=>counts[x]),...extra]
    .map(x=>`<option value="${x}" ${filter===x?'selected':''}>${x==='needs_you'?'Needs you':x==='active'?'In progress':x==='all'?'All prospects':statusWords(x)} ${counts[x]?`(${counts[x]})`:''}</option>`).join('');
}
/** A lost link and a send of unknown outcome need a look, so they are amber; every other status keeps the shared tag. */
export function prospectTag(status,{escapeHTML:e,statusTag}){
  return status==='lost'?'<span class="tag amber">Lost</span>':status==='delivery_uncertain'?'<span class="tag amber">Sent, outcome unknown</span>':statusTag(status);
}
export const PROSPECT_ROWS=200,PROSPECT_PAGE=50;
/** Said whenever the table shows only its first rows. */
export const prospectCapNote=(total,{n=x=>String(x)}={})=>total>PROSPECT_ROWS?`<p class="ap-note ap-pad" role="status">Showing ${PROSPECT_ROWS} of ${n(total)}: search to find one.</p>`:'';
/** The row badge for a reply that waits for the owner, with the condition in plain words. */
export function replyBadge(p,{escapeHTML:e}){
  if(!waitsForUs(p))return '';
  // "Drafted" only for a draft the engine saw in Gmail Drafts at its last check (verifyDrafts) or saved within the last two hours.
  const d=p.reply_draft,fresh=!!d?.at&&!(Date.parse(d.at)<Date.parse(p.last_reply_at||'')),seen=Date.now()-Date.parse(d?.verified_at||d?.at||'')<2*36e5||!!d?.verified_at&&Date.parse(d.verified_at)>=Date.parse(d.at),drafted=fresh&&d.mode==='draft'&&seen;
  if(needsOwner(p))return `<span class="tag red ap-need-tag">Needs your answer</span><small class="ap-why">Condition: <b>${e(CONDITION_WORDS[p.condition]||(p.condition?'another condition':'not stated'))}</b>${p.condition==='paid'?' (a fee needs your explicit approval)':''}. ${drafted?'A draft answer is in Gmail Drafts: edit it to say yes or no.':'Answer in the same Gmail thread.'}</small>`;
  return `<span class="tag amber ap-need-tag">Reply waiting</span><small class="ap-why">${drafted?'An answer is drafted in Gmail Drafts: check it and send.':fresh&&d.mode==='none'&&d.reason?`Not drafted (${e(String(d.reason).replaceAll('_',' '))}): answer in Gmail.`:'Answer in the same Gmail thread.'}</small>`;
}
// The engine's live values (public summary) for the settings it publishes, so another device never flips or resets them.
const yesNo=(v,y,n)=>typeof v==='boolean'?(v?y:n):undefined;
const whole=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?String(Math.floor(v)):undefined;
/**
 * Mailbox checks per day: the live limit while verification is on, 0 when a saved verifier was turned off (it stays off), and
 * unknown (blank) while no verifier is saved: saving a Verifalia login is then the opt-in, at the default 25 (run.mjs verifierDefaults).
 */
const verifyLimit=s=>{const v=s?.capabilities?.verifier;if(!v||typeof v!=='object'||!v.key)return undefined;return v.enabled?whole(v.daily_limit):'0'};
// OUTREACH_MODE: the mode the owner configured (sender.outreach_mode), never the one OUTREACH_HOLD forces off; FORM_QUEUE_BACKLOG:
// only a value the owner set, never the derived default (twice the daily number), so a save never pins either (R1UX-6).
const LIVE_SETTING={OUTREACH_MODE:s=>s?.sender?.outreach_mode??(s?.sender?.hold?undefined:s?.capabilities?.outreach_mode),REPLY_MODE:s=>s?.sender?.reply_mode,OUTREACH_DACH:s=>yesNo(s?.sender?.allow_dach,'YES','NO'),OUTREACH_CATCH_ALL:s=>s?.sender?.catch_all,OUTREACH_CATCH_ALL_DAILY:s=>s?.sender?.catch_all==='published'?s?.sender?.catch_all_daily:undefined,
  // The engine publishes link_exchange 'abc' (proactive, the default) | 'abc_replies' | 'off', plus exchange_proactive and
  // exchange_scope. An older engine published 'abc' for both scopes: its exchange_proactive false (or scope 'replies') is
  // answers-only. The legacy 'abc_pitches' is today's 'abc'.
  LINK_EXCHANGE:s=>{const x=s?.sender?.link_exchange;return x==='off'?'off':x?'abc_replies':x},EXCHANGE_REPLIES:s=>{const x=s?.sender?.exchange_replies;return x==='off'?'off':x?'draft':x},SATURDAY_SENDS:s=>yesNo(s?.sender?.saturday,'YES','NO'),LIST_UNSUBSCRIBE_HEADER:s=>yesNo(s?.sender?.list_unsubscribe,'on','off'),
  OUTREACH_DAILY_LIMIT:s=>whole(s?.sender?.outreach_daily_limit),EXCHANGE_PER_SITE_MONTH:s=>whole(s?.sender?.exchange_per_site_month),FORM_QUEUE_DAILY:s=>whole(s?.sender?.form_queue_daily),FORM_QUEUE_BACKLOG:s=>s?.sender?.form_queue_backlog_set===false?undefined:whole(s?.sender?.form_queue_backlog),
  EMAIL_VERIFY_DAILY_LIMIT:verifyLimit,HUNTER_DAILY_LIMIT:s=>whole(s?.capabilities?.verifier?.hunter_daily_limit)};
// Stored values an older dashboard saved that now read as another option: the exchange values from before the retirement.
const LEGACY_VALUE={LINK_EXCHANGE:{abc_pitches:'abc_replies',abc:'abc_replies'},EXCHANGE_REPLIES:{send:'draft'}}; // exchanges retired (Dec 2026)
const SENDER_SET={SENDER_NAME:x=>!!x.sender_name,SENDER_POSTAL_ADDRESS:x=>!!x.postal_address,SENDER_NAMES:x=>Number(x.per_site_names)>0};
/** How long before a cycle's own start its job may already have read the settings (checkout, install): the margin for R1UX-2. */
const SETTINGS_MARGIN=10*60e3;
/**
 * This browser's copy of the settings, brought up to date (R1UX-2): for every setting the engine publishes, the live value wins
 * once a cycle that started after this browser's last save has published (another device may have changed it since, and a copy
 * saved before this rule has no time: the live value wins). Until then this browser's own copy, just saved, stands. Settings the
 * engine never publishes (the sender's name, sign-offs and postal address) stay as this browser saved them. A backlog the engine
 * only derived is dropped from the copy, so it is never saved as if the owner had chosen it.
 */
export function currentSettings(saved={},savedAt='',s=null){
  const out={...(saved&&typeof saved==='object'?saved:{})};
  const gen=Date.parse(s?.generated_at||''),start=gen-1000*(Number(s?.duration_s)||0)-SETTINGS_MARGIN,mine=Date.parse(savedAt||'');
  if(!Number.isFinite(gen)||Number.isFinite(mine)&&!(start>mine))return out;
  for(const [k,get] of Object.entries(LIVE_SETTING)){const v=get(s);if(v!=null&&v!=='')out[k]=String(v)}
  if(s?.sender?.form_queue_backlog_set===false)delete out.FORM_QUEUE_BACKLOG;
  return out;
}
/**
 * The value a setting shows: this browser's copy (currentSettings: the live value once it is newer); else the engine's live value
 * (published for every dropdown and number), then for a dropdown the safe default (drafts for outreach and replies, no DACH).
 * Secrets never show a value.
 */
export function settingValue(f,saved={},s=null){
  if(f.kind!=='setting')return '';
  const mine=saved?.[f.name];
  if(f.type!=='select'){if(mine!=null&&mine!=='')return String(mine);const live=f.type==='number'?LIVE_SETTING[f.name]?.(s):undefined;return live==null?'':String(live)}
  const ok=x=>f.options.some(([v])=>v===x),legacy=x=>LEGACY_VALUE[f.name]?.[x]??x;
  return [legacy(mine),LIVE_SETTING[f.name]?.(s),f.default].find(ok)??f.options[0][0];
}
/**
 * One field of the Settings form. `saved`: this browser's settings; `done`: GitHub has it; `bad`: the last run's login failed with
 * it; `unknown`: GitHub did not list the secrets (a limit, a server error), so whether a credential is saved is not known: it is
 * neither "needed" nor required (R1UX-4). Every control has a stable id, so a re-render keeps what the owner typed (R1UX-1).
 */
export function settingsField(f,{saved={},s=null,done=false,bad=false,unknown=false}={},{escapeHTML:e}){
  const cur=settingValue(f,saved,s),mine=f.kind==='setting'&&saved?.[f.name]!=null&&saved[f.name]!=='';
  // A setting reads "saved" only when its value is known here: this browser's copy, the live value the last run published, or
  // for the sender details (never published) the last run's word that it has them. A secret: GitHub lists it.
  const live=f.kind==='setting'?LIVE_SETTING[f.name]?.(s):undefined;
  const has=f.kind!=='setting'?done:mine||(SENDER_SET[f.name]?(s?.sender?SENDER_SET[f.name](s.sender):done):live!=null&&live!=='');
  const ok=has&&!bad,blank=f.type==='select'?'':cur,secretUnknown=unknown&&f.kind==='secret'&&!bad,id=`ap-f-${f.name}`;
  const max=f.type==='number'?Math.max(f.max??50,Number(cur)||0):0;
  const input=f.type==='textarea'?`<textarea name="${f.name}" id="${id}" rows="4" spellcheck="false" autocomplete="off" placeholder="${e(f.kind==='setting'?ok&&!mine?'Saved; type all lines again to change':f.placeholder||'':ok?'Connected; leave blank to keep':'{ "type": "service_account", ... }')}">${e(blank)}</textarea>`
    :f.type==='select'?`<select class="selector" name="${f.name}" id="${id}">${f.options.map(([v,l])=>`<option value="${e(v)}" ${cur===v?'selected':''}>${e(l)}</option>`).join('')}</select>`
    :`<input name="${f.name}" type="${f.type}" ${f.type==='number'?`min="${f.min??1}" max="${max}"`:''} autocomplete="${f.type==='password'?'new-password':'off'}" value="${e(blank)}" placeholder="${e(ok&&!blank?(f.kind==='secret'?'Connected; leave blank to keep':'Saved; type to change'):f.placeholder||(f.type==='number'?'12':''))}" id="${id}" ${f.required&&!ok&&!secretUnknown?'required':''}>`;
  // The postal address, while none is saved, can be saved on its own (see the submit handler): say so next to the field.
  const alone=f.name==='SENDER_POSTAL_ADDRESS'&&savedPostal(s)===false?'<small class="ap-alone">Saved on its own: you do not need to fill in anything else.</small>':'';
  // Held by OUTREACH_HOLD: the field shows the mode the owner chose, and says the brake holds it.
  const held=f.name==='OUTREACH_MODE'&&s?.sender?.hold===true?'<small class="ap-held">Held by OUTREACH_HOLD: nothing is sent until that repository variable is removed.</small>':'';
  return `<label class="ap-field"><span>${e(f.label)} ${bad?'<b class="ap-badge-need">✗ rejected: re-enter</b>':ok?'<b class="ap-ok">✓ saved</b>':secretUnknown?'<b class="ap-unknown">not checked: GitHub did not answer</b>':f.required?'<b class="ap-badge-need">needed</b>':f.name==='SENDER_POSTAL_ADDRESS'&&s?.capabilities?.outreach_mode==='send'?'<b class="ap-badge-need">missing while sending</b>':''}</span>${input}${alone}${held}${f.help?`<small>${f.link?`<a href="${f.link}" target="_blank" rel="noopener">${e(f.help)} ↗</a>`:e(f.help)}</small>`:''}</label>`;
}

/**
 * What "Save" stores (DASH-5). `values`: [field, text] for every non-empty field of the form (each setting is prefilled with this
 * browser's copy or the live value, so the settings secret is rebuilt with every value the form showed and a single change resets
 * nothing); `changed`: the settings the owner edited. All settings travel as one secret GitHub cannot return, so a rewrite needs
 * the sender name, and it is refused when it would drop what this device cannot read back: sign-offs per site, or a postal
 * address saved only inside that secret. Returns {error} or {secrets, settings, writeSettings, alone, postal, count}.
 */
export function settingsPlan({values=[],changed=new Set(),cleared=new Set(),saved={},summary=null,configured=null}={}){
  const has=k=>!!configured?.secrets?.has?.(k),sender=summary?.sender||{},secrets=values.filter(([f])=>f.kind==='secret');
  const settings={...saved,...Object.fromEntries(values.filter(([f])=>f.kind==='setting').map(([f,v])=>[f.name,v]))};
  // A field the owner emptied goes back to its default (R2UX-3): it leaves the saved settings, never the old value written back. An
  // emptied daily check limit takes its opt-in flag with it, so the documented default applies (25 a day, free credits only).
  for(const k of cleared){delete settings[k];if(k==='EMAIL_VERIFY_DAILY_LIMIT')delete settings.EMAIL_VERIFICATION_ENABLED}
  // A positive daily limit is the owner's opt-in to mailbox checks; 0 switches them off.
  if(settings.EMAIL_VERIFY_DAILY_LIMIT!=null&&settings.EMAIL_VERIFY_DAILY_LIMIT!=='')settings.EMAIL_VERIFICATION_ENABLED=Number(settings.EMAIL_VERIFY_DAILY_LIMIT)>0?'YES':'NO';
  const writeSettings=!!settings.SENDER_NAME;
  if(!writeSettings&&!has(control.SETTINGS_SECRET))return {error:'Please enter your name for the emails.',field:'SENDER_NAME'};
  // Without the name the settings secret cannot be rewritten. The postal address, while none is saved, goes on its own: the
  // workflow reads SENDER_POSTAL_ADDRESS as a secret of its own.
  const postal=values.find(([f])=>f.name==='SENDER_POSTAL_ADDRESS')?.[1]||'';
  const alone=!writeSettings&&!!postal&&savedPostal(summary)===false;
  if(!writeSettings&&([...changed].some(k=>k!=='SENDER_POSTAL_ADDRESS')||postal&&!alone))return {error:'Enter your name too: these settings are saved together, and GitHub cannot return the ones saved before. Nothing was saved.',field:'SENDER_NAME'};
  if(writeSettings){
    const sites=Number(sender.per_site_names)||0;
    if(sites>0&&!settings.SENDER_NAMES)return {error:`Your sign-offs for ${sites} site${sites===1?'':'s'} were saved from another device and cannot be read back: type them again (one per line), or saving would remove them. Nothing was saved.`,field:'SENDER_NAMES'};
    if(sender.postal_address===true&&!settings.SENDER_POSTAL_ADDRESS&&!has('SENDER_POSTAL_ADDRESS'))return {error:'Your postal address was saved from another device and cannot be read back: type it again, or saving would remove it from the email footer. Nothing was saved.',field:'SENDER_POSTAL_ADDRESS'};
  }
  const count=secrets.length+(writeSettings?1:0)+(alone?1:0);
  if(!count)return {error:'Nothing to save: type a new value first. Nothing was saved and no run was started.'};
  return {secrets,settings,writeSettings,alone,postal,count};
}
/** Whether the last cycle had a postal address (summary.sender, booleans only); undefined when unknown. */
const savedPostal=s=>typeof s?.sender?.postal_address==='boolean'?s.sender.postal_address:undefined;
let lastSummary=null,summaryAt=0;
/** Plain answer to "why aren't more pitches going out?" */
function outreachLine(s,{escapeHTML:e,n,niceTime},now=Date.now()){
  const o=s.outreach,v=s.capabilities?.verifier,today=capacityToday(s,{now});
  // After 00:00 UTC, before the next cycle publishes, yesterday's counts are not today's (R1UX-7).
  const bal=v?.balance?.error==='login_rejected'?' · ✗ Verifalia rejected the login (HTTP 401): see your to-do list':v?.balance?.error==='permission_denied'?' · ✗ Verifalia user lacks a permission (HTTP 403): see your to-do list'
    :v?.balance?(today.sameDay?` · Verifalia free credits left today: ${n(v.balance.free_credits)}`:' · Verifalia free credits: reset at 00:00 UTC'):'';
  const verify=v?`<p class="ap-outreach"><b>Mailbox verifier:</b> ${v.ready?`${e((v.providers||[]).join(' → '))} · ${n(today.used??0)}/${n(v.daily_limit)} checks used today${bal}${v.catch_all_domains_skipped?` · ${n(v.catch_all_domains_skipped)} catch-all domains skipped`:''}${v.catch_all_option?.reason==='paused'||v.catch_all_option?.reason==='bounced'?' · catch-all emails paused for 30 days after a bounce':v.catch_all_option?.open?` · catch-all emails today: ${n(v.catch_all_option.used??0)}/${n(v.catch_all_option.daily)}`:''}`:v.key?'login saved, but the daily limit is 0 (set "Mailbox checks per day")':'not connected. Add a free Verifalia login under ⚙ Settings, or nothing can be sent'}${o?` · ${n(o.verified_ready)} of ${n(o.ready)} queued inboxes verified`:''}${o?.holds&&Object.keys(o.holds).length?`<br><small>Held: ${Object.entries(o.holds).sort((a,b)=>b[1]-a[1]).map(([k,c])=>`${e(k.replaceAll('_',' '))} ${n(c)}`).join(' · ')}</small>`:''}</p>`:'';
  if(!o||o.mode==='off')return verify;
  const next=futureSend(s,now)?niceTime(o.next_send_at):null,capa=o.mode==='send'?capacityToday(s,{now}):null;
  const why=today.sent>=o.cap_today?`today's warm-up limit is used (${n(today.sent)}/${n(o.cap_today)})`:o.sending_now&&today.sameDay?'sending during this run'
    :capa&&capa.reason==='credits'?`${capa.cause==='free_credits'?'Verifalia\'s free credits for today are used up':'today\'s verification credits are used'} and no queued inbox is verified (they reset at 00:00 UTC, ${untilText(capa.resetAt,now)})`
    :capa&&capa.reason==='verifier'?'no mailbox verifier is on':`waiting for recipients' business hours (${sendDays(s)})`;
  return `<p class="ap-outreach"><b>Pitches:</b> ${n(o.ready)} ready · ${e(why)}${next&&!o.sending_now?` · next pitches from <b>${e(next)}</b>`:''}</p>`+verify;
}
function fullyConfigured(){
  const c=ui.configured;if(!c)return false;
  return FIELDS.filter(f=>f.required).every(f=>fieldDone(f,c))&&c.secrets.has('LINKFORGE_DATA_KEY');
}
function fieldDone(f,c){
  // Settings are saved together in the LINKFORGE_SETTINGS secret; a secret of the field's own name counts too. The terminal
  // setup (npm run autopilot:setup) writes repository variables, which the control token cannot list, so they do not count here.
  return f.kind==='secret'?c.secrets.has(f.name):c.secrets.has(control.SETTINGS_SECRET)||c.secrets.has(f.name);
}
function tokenStep(h){
  const {escapeHTML:e}=h,d=ui.diag,has=!!control.token.get(),ok=control.diagnosisOk(d);
  const row=(state,label,fix)=>`<div class="ap-check ${state===true?'done':''}"><span>${state===true?'✓':state===false?'✗':'…'}</span><div><strong>${e(label)}</strong>${state===false&&fix?`<small>${fix}</small>`:''}</div></div>`;
  const EDIT='<a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">Open your tokens ↗</a>, click the token, then <b>Edit</b>';
  const checks=has?`<div class="ap-checklist">
      ${d?.unknown&&!d.valid?row(null,`Token saved in this browser; GitHub could not be asked about it just now. ${d.error||''}`)
        :row(d?.valid,d?.valid?`Token saved in this browser and accepted by GitHub${d.login?' ('+d.login+')':''}`:'Token rejected by GitHub',e(d?.error||'')+' Paste a fresh token below.')}
      ${d?.valid?row(d.secrets,d.secrets==null?`Can save secrets (DataForSEO, Gmail): GitHub did not answer just now, so this is checked again in a minute. ${d.error||''}`:'Can save secrets (DataForSEO, Gmail)',`${EDIT} → <b>Repository access</b>: <b>Only select repositories</b> → <b>backlink-command-center</b>, and <b>Permissions → Secrets</b>: <b>Read and write</b> → <b>Update</b>.`):''}
      ${d?.valid?row(d.actions,'Can press Run / Stop',`${EDIT} → <b>Permissions → Actions</b>: <b>Read and write</b> → <b>Update</b>.`):''}
    </div>${d?.valid&&!ok?'<p class="ap-hint">After updating the token on GitHub, click <b>Check again</b>. You do not need a new token.</p>':''}`:'';
  const storage=has&&!control.token.persistent?'<div class="alert-warning">This browser blocks saving data for this site (private window or strict privacy setting), so the token lasts only until you close this tab. Allow site data for this page to keep it.</div>':'';
  const intro=has?'':`<p class="ap-hint">Already connected? Open <a href="https://backlink-command-center.pages.dev/" rel="noopener">the production dashboard</a> in the same browser profile. Private windows and preview links have separate storage.</p><ol class="ap-steps">
      <li><a class="primary" href="${e(control.TOKEN_URL)}" target="_blank" rel="noopener">Create control token ↗</a> The name and permissions (Actions and Secrets: read &amp; write) are pre-filled. <b>Already made one?</b> Just paste it below.</li>
      <li>On GitHub, set <b>Repository access</b> to <b>Only select repositories</b> → <b>backlink-command-center</b>. This is the step that's easy to miss: the default ("Public repositories") ignores the permissions. Then click <b>Generate token</b>.</li>
      <li>Copy the token (starts with <code>github_pat_</code>) and paste it below.</li></ol>`;
  // Why the owner was sent here (▶ Run, ■ Stop or a one-tap action without a token), next to the field it is about (R2UX-1).
  const why=!has&&ui.tokenWhy?`<p class="ap-hint ap-warn-hint" id="ap-token-why">${e(ui.tokenWhy)}</p>`:'';
  return `<section class="ap-step-card"><h3 id="ap-token-title" tabindex="-1">1 · ${ok?'GitHub connection':'GitHub control token'} ${ok?'<b class="ap-ok">✓ ready</b>':''}</h3>${why}${intro}${checks}${storage}
    <form id="ap-token-form" class="inline-form ap-token-row"><input id="ap-token" type="password" autocomplete="off" placeholder="${has?'Replace token (optional)':'Paste github_pat_… here'}" ${has?'':'required'} minlength="20">
      <button class="primary" type="submit">${has?'Replace token':'Save token'}</button>${has?'<button class="outline-btn" type="button" data-ap="recheck">Check again</button><button class="outline-btn" type="button" data-ap="forget">Forget token</button>':''}</form></section>`;
}
// ---- Setup checklist (DASH-4): summary.setup, one row per credential or setting the engine can use ----
const AI_ACTIVE={cloudflare:'Cloudflare Workers AI (free) active',groq:'Groq (free) active',gemini:'Gemini (free) active',claude:'Claude active',custom:'Custom AI writer active'};
/**
 * The published checklist with, for each row, where it is set up: the first Settings field its key names (DATAFORSEO_LOGIN for
 * "DATAFORSEO_LOGIN + DATAFORSEO_PASSWORD", GROQ_API_KEY for the free AI writer), or the vault unlock for LINKFORGE_DATA_KEY.
 * The free AI writer's row names the writer the last run used (capabilities.ai_writer). Booleans and fixed text only.
 */
export function setupRows(s){
  const names=new Set(FIELDS.map(f=>f.name)),ai=s?.capabilities?.ai_writer;
  return (Array.isArray(s?.setup)?s.setup:[]).filter(r=>r&&typeof r==='object'&&r.key).map(r=>{
    const keys=String(r.key).match(/[A-Z][A-Z0-9_]{2,}/g)||[],field=keys.find(k=>names.has(k))||'';
    const free=/GROQ_API_KEY/.test(r.key)&&!keys.includes('ANTHROPIC_API_KEY');
    return {key:String(r.key),label:String(r.label||r.key),done:!!r.done,required:!!r.required,unlocks:String(r.unlocks||''),
      ...(keys.includes('LINKFORGE_DATA_KEY')?{ap:'unlock'}:{field}),note:free&&r.done&&AI_ACTIVE[ai]?AI_ACTIVE[ai]:''}});
}
/** The compact checklist at the top of Settings: done, needed or optional, what each unlocks, and "Set up →" on each missing row. */
export function setupPanel(s,{escapeHTML:e}){
  const rows=setupRows(s);if(!rows.length)return '';
  const done=rows.filter(r=>r.done).length,needed=rows.filter(r=>!r.done&&r.required).length,optional=rows.filter(r=>!r.done&&!r.required).length;
  // Stable ids: the in-place refresh after a tap keeps focus on the button (R1UX-3).
  const go=r=>r.ap?`<button type="button" class="linklike ap-setup-go" id="ap-setup-go-${e(r.ap)}" data-ap="${r.ap}">Set up →</button>`:r.field?`<button type="button" class="linklike ap-setup-go" id="ap-setup-go-${e(r.field)}" data-ap="open-connect" data-field="${e(r.field)}">Set up →</button>`:'';
  const li=r=>`<li class="ap-setup-row ${r.done?'done':r.required?'needed':'optional'}"><span class="ap-setup-mark" aria-hidden="true">${r.done?'✓':r.required?'!':'○'}</span><div><strong>${e(r.label)}</strong>${r.note||!r.done?`<small>${e(r.note||r.unlocks)}</small>`:''}</div>
    <span class="ap-setup-end"><span class="tag ${r.done?'green':r.required?'red':'blue'}">${r.done?'Done':r.required?'Needed':'Optional'}</span>${r.done?'':go(r)}</span></li>`;
  return `<section class="ap-step-card ap-setup" aria-labelledby="ap-setup-title"><h3 id="ap-setup-title">Setup <small>${done} of ${rows.length} done${needed?` · ${needed} needed`:''}${optional?` · ${optional} optional left`:''}</small></h3><ul class="ap-setup-list">${rows.map(li).join('')}</ul></section>`;
}
const GSC_WHY={oauth_rejected:'Google rejected the key. Create a new JSON key for the same service account and paste it in ⚙ Settings.',invalid_key:'Google rejected the key. Create a new JSON key for the same service account and paste it in ⚙ Settings.',
  api_disabled:'the Google Search Console API is disabled in the key\'s Google Cloud project: enable it under APIs & Services → Library.',
  no_permission:'the service account has no access to any property: add its client_email in Search Console → Settings → Users and permissions.',
  quota:'Google\'s quota was used up; it is tried again next cycle.',unreachable:'Google could not be reached; it is tried again next cycle.'};
// The same codes for a Google sign-in (capabilities.search_console.auth 'user', saved by Connect Google): no client_email to add.
const GSC_WHY_USER={oauth_rejected:'Google ended the sign-in (revoked, the password changed, or the app was left in Testing for 7 days). Open Connect Google and sign in again.',
  invalid_key:'the saved Google sign-in is incomplete. Open Connect Google and sign in again.',
  api_disabled:'the Google Search Console API is disabled in your sign-in client\'s Google Cloud project: enable it under APIs & Services → Library.',
  no_permission:'the Google account you signed in with has no Search Console property: sign in with the account that owns them (Connect Google).'};
const gscWhy=gsc=>gsc?.auth==='user'?{...GSC_WHY,...GSC_WHY_USER}:GSC_WHY;
const ownDomains=list=>(Array.isArray(list)?list:[]).map(x=>String(x||'')).filter(d=>DOMAIN.test(d));
/**
 * Indexation: what connecting Search Console or Bing would add, while either is not set up (from summary.setup), and once a key is
 * saved whether it works (v8 GA-2: capabilities.search_console {key, connected, properties, sites_without_access, error} and
 * capabilities.bing {key, status, sites_ok, missing}): a rejected key, a disabled API, or which of our sites lack access.
 */
export function indexSetupLine(s,{escapeHTML:e}){
  const c=s?.capabilities||{},gsc=c.search_console&&typeof c.search_console==='object'?c.search_console:null,bing=c.bing&&typeof c.bing==='object'?c.bing:null;
  const go=f=>`<button type="button" class="linklike" id="ap-index-go-${f}" data-ap="open-connect" data-field="${f}">Set up →</button>`;
  const keyed={GSC_SERVICE_ACCOUNT_JSON:gsc?.key===true,BING_WEBMASTER_API_KEY:bing?.key===true};
  const lines=setupRows(s).filter(r=>!r.done&&r.field in keyed&&!keyed[r.field]).map(r=>`Not connected: <b>${e(r.label)}</b> (unlocks: ${e(r.unlocks.charAt(0).toLowerCase()+r.unlocks.slice(1))}). ${r.field==='GSC_SERVICE_ACCOUNT_JSON'?'<a class="linklike" href="/google-connect">Connect Google →</a> ':''}${go(r.field)}`);
  if(gsc?.key===true){const no=ownDomains(gsc.sites_without_access);
    if(!gsc.connected)lines.push(`Search Console: ${e(own(gscWhy(gsc),gsc.error)||(gsc.error?`not working (${String(gsc.error).replaceAll('_',' ')}).`:'key saved; the first check runs next cycle.'))} ${go('GSC_SERVICE_ACCOUNT_JSON')}`);
    else if(toInt(gsc.denied))lines.push(`Search Console: ${plural(toInt(gsc.denied),'Search Console request was','Search Console requests were')} denied last cycle (${gsc.auth==='user'?'the signed-in Google account lacks access to a property: add it as an owner or user of that property in Search Console':'the service account lacks access to a property: add its client_email in Search Console → Settings → Users and permissions'}).`);
    if(gsc.connected&&no.length)lines.push(`Search Console: connected, no access to ${plural(no.length,'site')}: ${e(no.join(', '))}. ${gsc.auth==='user'?'Add each one in Search Console with the Google account you signed in with (Connect Google), or give that account access to it.':'In Search Console, open each property → Settings → Users and permissions → Add user: the service account\'s client_email (in its JSON key).'}`);
  }
  if(bing?.key===true){const m=ownDomains(bing.missing);
    if(bing.status==='rejected')lines.push(`Bing: the key was refused for every site (a wrong key, or no site verified in Bing Webmaster Tools). ${go('BING_WEBMASTER_API_KEY')}`);
    else if(m.length)lines.push(`Bing: ${plural(m.length,'site')} not verified: ${e(m.join(', '))}. In Bing Webmaster Tools, Add site → Import from Google Search Console, or add and verify each one.`);
    else if(bing.status==='unreachable')lines.push('Bing: Bing Webmaster Tools could not be reached last cycle; it is tried again next cycle.');
  }
  return lines.length?`<div class="ap-gap ap-setup-hint">${lines.map(l=>`<p class="ap-note">${l}</p>`).join('')}</div>`:'';
}
function connectPanel(h,s=null){
  const {escapeHTML:e,panel}=h,ready=control.diagnosisOk(ui.diag);
  const c=ui.configured||{secrets:new Set()};
  // This browser's copy, with the live value of each published setting once it is newer than this browser's save (R1UX-2).
  const stored=savedSettings.get()||{},settings=currentSettings(stored,savedSettingsAt.get(),s);
  if(JSON.stringify(settings)!==JSON.stringify(stored)&&Object.keys(stored).length)savedSettings.set(settings);
  const unknown=!!ui.diag&&ui.diag.secrets==null;
  const field=f=>settingsField(f,{saved:settings,s,done:fieldDone(f,c),bad:!!ui.rejected?.has(f.name),unknown},h);
  // All settings travel as one secret that GitHub cannot return. Each field shows the live value the last run published, so a
  // browser without its own copy rewrites them unchanged; only the sender details are never published (DASH-5).
  const sd=s?.sender||{},kept=[sd.postal_address&&!c.secrets.has('SENDER_POSTAL_ADDRESS')&&'the postal address',Number(sd.per_site_names)>0&&`sign-offs for ${Number(sd.per_site_names)} site${Number(sd.per_site_names)===1?'':'s'}`].filter(Boolean);
  const fresh=ready&&!Object.keys(stored).length&&c.secrets.has(control.SETTINGS_SECRET)?`<p class="ap-hint ap-warn-hint">This browser has no copy of the settings saved from another device. Each field shows the value Autopilot uses now, so saving changes only what you edit. Settings are saved together, so type your name to change one${kept.length?`, and type ${e(kept.join(' and '))} again (they cannot be read back)`:''}.</p>`:'';
  return panel('Settings','Two steps, once. Everything is encrypted in your browser before it reaches GitHub; nothing can read it back.',
    // Step 1 first while it is not ready: every path that sends the owner here for the token lands on it, not on the checklist (R2UX-1).
    `<div class="panel-pad ap-connect">${ready?setupPanel(s,h)+tokenStep(h):tokenStep(h)+setupPanel(s,h)}
    <section class="ap-step-card ${ready?'':'ap-locked'}"><h3>2 · DataForSEO, Gmail and your settings</h3>
      ${ready?'':'<p class="ap-hint">Finish step 1 first; then these fields unlock.</p>'}${fresh}${ready&&isStopped()?'<p class="ap-hint ap-warn-hint"><b>Autopilot is stopped.</b> Saving keeps it stopped: your settings are used from the next run you start with ▶ Run.</p>':''}
      <form id="ap-connect-form"><fieldset ${ready?'':'disabled'}><div class="ap-fields">${FIELDS.map(field).join('')}</div>
      ${ui.formErr?`<p class="td-err ap-form-err" id="ap-form-err" role="alert">${e(ui.formErr)}</p>`:''}</fieldset><div class="ap-buttons"><button class="primary" id="ap-save" type="submit" ${ui.busy||!ready?'disabled':''}>${ui.busy==='connect'?'Saving…':isStopped()?'Save (Autopilot stays stopped)':'Save & run now'}</button><button class="outline-btn" id="ap-close" type="button" data-ap="close">Close</button></div></form></section></div>`,
    ready?`<span class="panel-link">${c.secrets.has('LINKFORGE_DATA_KEY')?'✓ vault key set':'vault key missing'}</span>`:'');
}

// 3-way link exchanges (vault only, decrypted in this browser): what the owner promised, where, and by when.
const XCH_OPEN=['their_link_live','accepted','offered'],XCH_CLOSED=['fulfilled','declined','lapsed'],XCH_ORDER=[...XCH_OPEN,...XCH_CLOSED];
const XCH_WORDS={their_link_live:'Their link is live: add yours',accepted:'Agreed: waiting for their link',offered:'Offered, no answer yet',fulfilled:'Done: both links verified',declined:'Declined',lapsed:'Lapsed'};
const LAPSE_WORDS={no_reply:'no answer within 60 days',no_link:'no link within 120 days of their answer',bounced:'the email bounced',
  countered:'they asked for the link back from another site or page, so nothing is owed from this page; that conversation is yours to settle',partner_gone:'the partner site is no longer one of your sites'};
const lateOwed=(x,now)=>x?.status==='their_link_live'&&Date.parse(x.owed_by)<now;
const httpUrl=u=>/^https?:\/\/\S+$/i.test(String(u||'').trim())?String(u).trim():'';
/** A natural anchor for the return link: their article's title without a site-name suffix ("Title | Site"), else the domain. */
export function naturalAnchor(x,p={}){
  const t=String(x?.their_title||p?.title||'').replace(/\s+/g,' ').trim(),head=t.split(/\s+[|–—·]\s+/)[0].trim();
  return (head.length>=12?head:t)||String(p?.domain||'their article');
}
/** The exact HTML the owner pastes on the partner page (HTML-escaped as markup, so it is safe to paste as is). */
export const returnLinkHtml=(url,anchor)=>`<a href="${String(url).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'%3C').replace(/>/g,'%3E')}">${String(anchor).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</a>`;
/** Every exchange: overdue return links first, then those due, agreed and offered; then fulfilled, declined and lapsed (newest first). */
export function exchangeView(all,now=Date.now()){
  const when=x=>String(x.owed_by||x.accepted_at||x.offered_at||''),ended=x=>String(x.fulfilled_at||x.declined_at||x.lapsed_at||x.offered_at||'');
  const rank=x=>lateOwed(x,now)?-1:XCH_ORDER.indexOf(x.status);
  return (all||[]).filter(p=>XCH_ORDER.includes(p?.exchange?.status))
    .sort((a,b)=>rank(a.exchange)-rank(b.exchange)||(XCH_CLOSED.includes(a.exchange.status)?ended(b.exchange).localeCompare(ended(a.exchange)):when(a.exchange).localeCompare(when(b.exchange))));
}
const copyBtn=(id,label)=>`<button class="outline-btn ap-copy" type="button" data-ap="copy" data-copy="${id}">${label}</button>`;
/**
 * Prospects > Citations to add (cite-first.mjs): before a publisher is pitched, one link from an article of ours on another of our
 * sites to their page on the same subject. The owner adds it in WordPress; the engine verifies it, then the pitch opens with it.
 * Nothing is asked in return. Waiting ones first (oldest first), then the verified ones still waiting for their pitch.
 */
export function citationsPanel(all,h,now=Date.now()){
  const {escapeHTML:e,external,niceTime,panel,empty}=h,list=(Array.isArray(all)?all:[]).filter(p=>p&&p.cite_first&&typeof p.cite_first==='object');
  const open=list.filter(p=>p.cite_first.status==='proposed').sort((a,b)=>String(a.cite_first.created_at).localeCompare(String(b.cite_first.created_at)));
  const live=list.filter(p=>p.cite_first.status==='live'&&p.status==='ready');
  const rows=open.slice(0,20).map((p,i)=>{const c=p.cite_first,url=httpUrl(c.their_url||p.page_url),page=httpUrl(c.page),anchor=naturalAnchor(c,p),id=`apc-${i}`,left=Date.parse(c.hold_until)-now;
    return `<div class="ap-addlink" data-cite="${e(String(p.id||''))}"><strong>${e(p.domain||'')} <small>(pitched for ${e(p.site||'')})</small></strong>
      <p>In ${page?external(page,c.title||page):e(c.title||'')}, add a link to ${url?external(url,url):'their page'} inside the body text, where it supports what you say, with an anchor such as <b>“${e(anchor)}”</b>.</p>
      ${url?`<div class="ap-snippet"><code id="${id}">${e(returnLinkHtml(url,anchor))}</code>${copyBtn(id,'Copy HTML')}<span class="ap-hidden-copy" id="${id}-u">${e(url)}</span>${copyBtn(id+'-u','Copy URL')}</div>`:''}
      <small>${Number.isFinite(left)&&left>0?`The pitch waits ${e(niceTime(c.hold_until))} at most`:'The wait is over: the pitch goes out without it'}${c.last_error?` · last check of your page failed (${e(c.last_error)})`:c.checked_at?` · last checked ${e(niceTime(c.checked_at))}, not found yet`:''}.</small></div>`});
  const note=`${open.length} waiting for you${live.length?`, ${live.length} verified and about to be pitched`:''}. Each is a citation you give first: their page covers the same subject as your article. No link is asked in return; the email only says your article already cites theirs, once Autopilot has found the link on your page.`;
  return panel('Citations to add',note,rows.length?rows.join('')+(open.length>20?`<p class="ap-note ap-pad">Showing 20 of ${open.length}.</p>`:''):empty('Nothing to add','New citations appear when a publisher about to be pitched fits an article on another of your sites.'));
}
/**
 * Prospects > Exchanges: which publisher (B) and article, which page of ours links back (C), the page they link to (A),
 * and the status. A live link of theirs gets the exact "Add this link" instruction with the HTML to paste; overdue ones
 * come first, in red. Fulfilled, declined and lapsed exchanges sit collapsed below.
 */
export function exchangesPanel(all,h,now=Date.now()){
  const {escapeHTML:e,external,niceTime,panel,table,empty}=h,list=exchangeView(all,now);
  const open=list.filter(p=>XCH_OPEN.includes(p.exchange.status)),closed=list.filter(p=>XCH_CLOSED.includes(p.exchange.status));
  const owed=open.filter(p=>p.exchange.status==='their_link_live').length,late=open.filter(p=>lateOwed(p.exchange,now)).length;
  const HEAD=['Publisher and their article','Your page that links back','Their link goes to','Status'];
  const row=(p,i)=>{const x=p.exchange,overdue=lateOwed(x,now),live=x.status==='their_link_live';
    const tone=overdue?'red':live?'amber':x.status==='fulfilled'?'green':XCH_CLOSED.includes(x.status)?'':'blue';
    const note=live?`${overdue?'Overdue since':'Due by'} ${niceTime(x.owed_by)}`:x.status==='fulfilled'?`Verified ${niceTime(x.fulfilled_at)}`
      :x.status==='accepted'?`Agreed ${niceTime(x.accepted_at)}`:x.status==='declined'?`Declined ${niceTime(x.declined_at)}`
      :x.status==='lapsed'?`Lapsed ${niceTime(x.lapsed_at)}${LAPSE_WORDS[x.lapse_reason]?`: ${LAPSE_WORDS[x.lapse_reason]}`:''}`
      :`Offered ${niceTime(x.offered_at)}${x.via==='form'?' on their contact form':''}`;
    const main=`<tr class="ap-xrow${overdue?' ap-late':live?' ap-owed':''}"><td data-th="Publisher (B)"><strong>${e(p.domain)}</strong><small>${external(x.their_url||p.page_url,(x.their_title||p.title||x.their_url||'').slice(0,80))}</small></td><td data-th="Your page that links back (C)">${external(x.partner_page,(x.partner_title||x.partner_page||'').slice(0,80))}<small>on ${e(x.partner_site)}: a contextual link to their article, in the text</small></td><td data-th="Their link goes to (A)">${external(p.asset_url,(p.asset_title||p.asset_url||'').slice(0,60))}<small>${e(p.site)}</small></td><td data-th="Status"><span class="tag ${tone}">${e(XCH_WORDS[x.status])}</span><small>${e(note)}</small></td></tr>`;
    if(!live)return main;
    const url=httpUrl(x.their_url),anchor=naturalAnchor(x,p),id=`apx-${i}`;
    return main+`<tr class="ap-xdo${overdue?' ap-late':' ap-owed'}"><td colspan="4"><div class="ap-addlink"><strong>Add this link${overdue?' now: it is overdue':''}</strong>
      <p>On ${external(x.partner_page,x.partner_page)}, add a link to ${url?external(url,url):'their article (open it from the first column)'} inside the body text, with a natural anchor such as <b>“${e(anchor)}”</b>.</p>
      ${url?`<div class="ap-snippet"><code id="${id}">${e(returnLinkHtml(url,anchor))}</code>${copyBtn(id,'Copy HTML')}<span class="ap-hidden-copy" id="${id}-u">${e(url)}</span>${copyBtn(id+'-u','Copy URL')}</div>`:''}
      ${x.over_cap?`<small>This page already carries 2 exchanges: you may add the link on another related page of ${e(x.partner_site)} instead; Autopilot accepts it from any page of that site.</small>`:''}
      <small>Autopilot finds the link on the next crawl and marks this exchange done.</small></div></td></tr>`};
  const f=closed.filter(p=>p.exchange.status==='fulfilled').length,gone=closed.length-f;
  const closedHtml=closed.length?`<details class="ap-closed"><summary>${[f&&`${f} fulfilled`,gone&&`${gone} declined or lapsed`].filter(Boolean).join(' · ')}</summary><div class="ap-stack">${table(HEAD,closed.map((p,i)=>row(p,open.length+i)))}</div></details>`:'';
  const body=open.length?`<div class="ap-stack">${table(HEAD,open.map(row))}</div>`:closed.length?`<p class="ap-note ap-pad">No open exchanges right now.</p>`:'';
  return panel('Exchanges (legacy, retired)',owed?`${owed} return link${owed===1?'':'s'} to add${late?` (${late} overdue)`:''}. Autopilot verifies each one from the next crawl. Decrypted locally.`:'3-way exchanges: they link to one of your sites, you link back from a related page on another of your sites. Decrypted locally.',
    list.length?body+closedHtml:empty('No link exchanges yet','Pitches offer one when a genuinely related page on another of your sites can link back.'));
}
/** Is this domain one the owner skipped (vault owner_skipped): the key itself, a subdomain of it, or its parent (owner-actions.mjs)? */
export function skippedDomain(skipped,domain){
  const d=String(domain||'').toLowerCase().replace(/^www\./,'');if(!d||!skipped||typeof skipped!=='object')return false;
  const parts=d.split('.');for(let i=0;i<parts.length-1;i++)if(Object.hasOwn(skipped,parts.slice(i).join('.')))return true;
  return Object.keys(skipped).some(k=>k.endsWith('.'+d));
}
/**
 * Contact-form messages waiting to be pasted, newest first (Autopilot never submits a form). `paused` (our paused sites) and
 * `skipped` (the vault's owner_skipped): their messages are held, never offered for pasting. So is a message whose 3-way offer
 * names a partner site (C) paused since it was prepared: pasting it would promise a link from that site.
 */
const bareSite=d=>String(d||'').toLowerCase().trim().replace(/^https?:\/\//,'').split(/[\/?#:]/)[0].replace(/^www\./,'');
export function formQueueView(all,{paused=[],skipped=null}={}){
  const off=new Set(Array.isArray(paused)?paused:[]);
  const offersPaused=p=>p.exchange?.via==='form'&&p.exchange.status==='offered'&&off.has(bareSite(p.exchange.partner_site));
  return (all||[]).filter(p=>p?.status==='form_ready'&&p.form_message?.body&&!off.has(p.site)&&!skippedDomain(skipped,p.domain)&&!offersPaused(p)).sort((a,b)=>String(b.form_message.at||'').localeCompare(String(a.form_message.at||'')));
}
// Which prepared messages the owner marked as pasted, in this browser only (the engine cannot see a form being sent).
const PASTED=local('linkforge-forms-pasted',{});
/**
 * Prospects > Contact forms: the publisher, their form (new tab), the subject and message to copy, and when it was prepared.
 * With the control token, "Mark sent" and "Skip" tell Autopilot (owner actions form_sent / form_skip). Without one, the only
 * fallback is "Hide on this device", which Autopilot never learns about. Held messages (paused site, skipped publisher) are left out.
 */
export function formsPanel(all,h,pasted={},marks={},{token=true,held=null,keptAt='stopped'}={}){
  const {escapeHTML:e,external,niceTime,panel,table,empty}=h,list=formQueueView(all,held||{}),done=p=>!token&&!!pasted?.[p.id],heldN=formQueueView(all).length-list.length;
  const tell=p=>{const q=marks?.['form:'+p.id];return q?`<small class="st-queued" tabindex="-1" id="apfq-${sid(p.id)}" data-queued="${e('form:'+p.id)}">${q.x.a==='form_sent'?'Marked sent':'Skipped'}: ${heldWords(q,keptAt)?.row||'applies in the next run'}</small>`
    :`<span class="ap-formacts"><button class="primary ap-mark" type="button" id="apf-${sid(p.id)}-sent" data-ap="do" data-act="form_sent" data-id="${e(p.id)}">Mark sent</button><button class="outline-btn ap-mark" type="button" id="apf-${sid(p.id)}-skip" data-ap="do" data-act="form_skip" data-id="${e(p.id)}">Skip</button></span>`};
  const row=p=>{const m=p.form_message,id=`apf-${sid(p.id)}`,form=httpUrl(m.form_url),was=done(p);
    return `<tr class="${was?'ap-pasted':''}"><td data-th="Publisher"><strong>${e(p.domain)}</strong><small>${external(p.page_url,(p.title||p.page_url||'').slice(0,80))}</small><small>Prepared ${e(niceTime(m.at))}${p.exchange?.via==='form'&&p.exchange.status==='offered'?` · offers a link from ${e(p.exchange.partner_site)}`:''}</small></td><td data-th="Form">${form?`<a class="primary ap-mark ap-copy" id="${id}-open" href="${e(form)}" target="_blank" rel="noopener noreferrer" data-ap="copyopen" data-copy="${id}-b">Copy message &amp; open form ↗</a>`:'—'}<small>Opens their site in a new tab. Paste, check and send it there yourself.</small>${token?tell(p):`<button class="outline-btn ap-mark" type="button" id="${id}-hide" data-ap="form-pasted" data-id="${e(p.id)}">${was?'Show again':'Hide on this device'}</button>`}</td><td data-th="Subject and message"><div class="ap-copyhead"><span>Subject</span>${copyBtn(id+'-s','Copy subject')}</div><input id="${id}-s" class="ap-form-copy" type="text" readonly value="${e(m.subject)}"><div class="ap-copyhead"><span>Message</span>${copyBtn(id+'-b','Copy message')}</div><textarea id="${id}-b" class="ap-form-copy" rows="8" readonly>${e(m.body)}</textarea></td></tr>`};
  const HEAD=['Publisher','Form','Subject and message'],todo=list.filter(p=>!done(p)),marked=list.filter(done);
  const markedHtml=marked.length?`<details class="ap-closed"><summary>${marked.length} hidden on this device</summary><div class="ap-stack">${table(HEAD,marked.map(row))}</div></details>`:'';
  return panel('Contact forms',`${list.length} ready to paste${marked.length?` (${marked.length} hidden on this device)`:''}${heldN?`; ${heldN} held for a paused site or a publisher you skipped`:''}: these publishers publish no email address. Autopilot never submits a form, and expires a message after 21 days. Decrypted locally.`,
    list.length?(todo.length?`<div class="ap-stack">${table(HEAD,todo.map(row))}</div>`:'<p class="ap-note ap-pad">Every prepared message is hidden on this device.</p>')+markedHtml
      :empty('No contact-form messages waiting','Up to the daily setting are prepared each day for publishers that only have a contact form.'));
}
/** Prepared messages still to paste (the vault is open), for the Needs-you count: not hidden here, not held. */
export const formsLeft=(all,pasted={},held={})=>formQueueView(all,held||{}).filter(p=>!pasted?.[p.id]).length;

function privatePanel(h,s=null,tasks=ownerTasks(s),marks={},keptAt='stopped'){
  const {escapeHTML:e,external,n,niceTime,statusTag,panel,table,empty}=h;
  const vline=vaultLine(s?.capabilities,h),vaultInfo=vline?`<div class="ap-inset">${vline}</div>`:'';
  if(!ui.vault){
    const canReset=!!ui.diag?.secrets;
    const waiting=[tasks.owed&&`${n(tasks.owed)} return link${tasks.owed===1?'':'s'} to add${tasks.overdue?` (${n(tasks.overdue)} overdue)`:''}`,tasks.forms&&`${n(tasks.forms)} contact-form message${tasks.forms===1?'':'s'} to paste`].filter(Boolean);
    return panel('Prospects & conversations','Encrypted in the public repo · unlocked only in your browser with the vault key',
    `${vaultInfo}${waiting.length?`<div class="ap-inset ap-unlock-why"><b>Unlock to see:</b> ${e(waiting.join(' and '))}, with the exact pages and text.</div>`:''}<div class="ap-inset ap-vault-help"><p>The <b>vault key</b> is not your GitHub token. It is the separate <code>LINKFORGE_DATA_KEY</code> created during setup (saved on the setup computer in <code>.linkforge/autopilot-unlock-key.txt</code>). Don't have it? Use <b>New key, keep my data</b>: this browser and GitHub get the same new key, and the next run re-seals your vault with it, so nothing is lost.</p></div>
    <div class="ap-inset">${recoveryLine(recovery.state,{e,busy:recovery.busy,hasToken:!!control.token.get()})}</div><form class="inline-form ap-inset" id="ap-unlock" data-unlock><input id="ap-key" aria-label="Vault key" type="password" autocomplete="off" placeholder="Paste vault key (LINKFORGE_DATA_KEY)" minlength="16" required><button class="primary" type="submit">Unlock</button>
      <button class="outline-btn" type="button" data-ap="rekey" ${ui.busy?'disabled':''} ${canReset?'':'aria-disabled="true"'} title="${canReset?'':'Needs a GitHub control token that may write secrets (⚙ Settings, step 1)'}">${ui.busy==='rekey'?'Creating…':'New key, keep my data'}</button>
      <button class="outline-btn" type="button" data-ap="newvault" ${ui.busy?'disabled':''} ${canReset?'':'aria-disabled="true"'} title="${canReset?'':'Needs a GitHub control token that may write secrets (⚙ Settings, step 1)'}">${ui.busy==='newvault'?'Creating…':'Create a new vault key'}</button></form>${ui.error?`<div class="alert-warning ap-inset">${e(ui.error)}</div>`:''}`);
  }
  const all=Object.values(ui.vault.prospects||{}),shown=prospectView(all,ui.filter,ui.q);
  // 50 rows at a time (a phone stacks each as a card), "Show 50 more" up to the 200-row cap (DASH-M5).
  const limit=Math.min(PROSPECT_ROWS,Math.max(PROSPECT_PAGE,ui.rows||0)),capped=Math.min(shown.length,PROSPECT_ROWS);
  const moreRows=shown.length>limit&&limit<PROSPECT_ROWS?`<p class="ap-note ap-pad ap-more-rows">Showing ${n(limit)} of ${n(shown.length)}. <button type="button" class="outline-btn" id="ap-more-rows" data-ap="more-rows">Show ${n(Math.min(PROSPECT_PAGE,capped-limit))} more</button></p>`:'';
  const rows=shown.slice(0,limit)
    .map(p=>{const last=(p.history||[]).at(-1);const lastReply=[...(p.history||[])].reverse().find(h=>h.type==='reply');return `<tr><td data-th="Publisher"><strong>${e(p.domain)}</strong><small>${e(p.site)} · fit ${n(p.score)}</small></td><td data-th="Their page">${external(p.page_url,p.title||p.page_url)}<small>${e(p.reason||p.fit_section||p.query||'')}</small>${p.broken_link?`<small class="ap-why">Dead link to replace: “${e(p.broken_link.anchor||p.broken_link.host)}” (${e(p.broken_link.host)}, ${e(String(p.broken_link.reason).replaceAll('_',' '))})</small>`:''}</td><td data-th="Contact">${p.email?e(p.email):p.contact_form?external(p.contact_form,'Contact form'):'—'}${p.contact_quality?`<small>${e(p.contact_quality.status==='verified'?'✓ inbox verified':'held: '+String(p.contact_quality.reason||'').replaceAll('_',' '))}</small>`:''}</td><td data-th="Our asset">${external(p.asset_url,(p.asset_title||'').slice(0,60))}</td><td data-th="Status">${prospectTag(p.status,h)}${replyBadge(p,h)}${lastReply?.excerpt?`<small>“${e(lastReply.excerpt.slice(0,160))}”</small>`:''}<small>${last?e(last.type+' · '+niceTime(last.at)):''}</small>${skipControl(p,marks,h,{keptAt})}${permissionControl(p,marks,h)}</td></tr>`});
  const opts=prospectFilterOptions(all,ui.filter),q=String(ui.q||'').trim();
  const search=`<input type="search" class="search-input ap-search" id="ap-search" value="${e(ui.q||'')}" placeholder="Search all: domain, email or page URL" aria-label="Search all prospects by domain, email or page URL" autocomplete="off">`;
  return panel('Prospects & conversations',`${n(all.length)} publishers tracked · decrypted locally`,
    `${vaultInfo}<div class="table-toolbar">${search}<select class="selector" id="ap-filter" aria-label="Show prospects"${q?' disabled title="Clear the search to filter by status"':''}>${opts}</select><button class="outline-btn" id="ap-lock" type="button">Lock</button><button class="outline-btn" type="button" data-ap="copykey">Copy vault key</button></div>${q?`<p class="ap-note ap-pad" role="status">${n(shown.length)} match${shown.length===1?'':'es'} “${e(q)}” among all prospects.</p>`:''}${limit>=PROSPECT_ROWS?prospectCapNote(shown.length,h):''}${rows.length?`<div class="ap-stack ap-prospects">${table(['Publisher','Their page','Contact','Our asset','Status'],rows)}</div>${moreRows}`:empty(q?'No prospect matches':'Nothing in this view',q?'Try part of the domain, the email or the page address.':'Change the filter to see more prospects.')}`);
}

/** Statuses a publisher can still be contacted from: "Never contact" (owner action skip) stops every path, follow-ups included. */
const SKIPPABLE=new Set(['ready','drafted','form_ready','contact_form','no_contact','contact_unverifiable','sent','followed_up']);
export function permissionControl(p,marks,{escapeHTML:e},{now=Date.now()}={}){
  const scope=p?.permission_scope;if(!/^[a-f0-9]{32}$/.test(scope||'')||!['ready','drafted','sent','followed_up','replied','positive'].includes(p.status))return '';
  const r=p.contact_permission,approved=r?.scope===scope&&!r.revoked_at&&Date.parse(r.expires_at)>now&&Date.parse(r.approved_at)<=now;
  const q=marks?.['permission:'+scope];if(q)return `<small class="st-queued" data-queued="${e('permission:'+scope)}">Permission decision queued</small>`;
  const src=httpUrl(p.email_source),evidence=src?`<a href="${e(src)}" target="_blank" rel="noopener noreferrer">Review contact source ↗</a>`:'';
  return `<div class="ap-permission"><small>${approved?'Permission attested until '+e(utcDay(r.expires_at)):'Documented permission required'}</small>${evidence}<button type="button" class="outline-btn ap-mark" data-ap="do" data-act="${approved?'revoke_contact':'permit_contact'}" data-id="${e(scope)}">${approved?'Revoke permission':'Record permission'}</button></div>`;
}
export function skipControl(p,marks,{escapeHTML:e},{keptAt='stopped'}={}){
  if(!SKIPPABLE.has(p?.status)||!p.id)return '';
  const q=marks?.['skip:'+p.id];
  if(q)return `<small class="st-queued" tabindex="-1" id="skq-${sid(p.id)}" data-queued="${e('skip:'+p.id)}">Never contact: ${heldWords(q,keptAt)?.row||'queued for the next run'}</small>`;
  return `<button type="button" class="outline-btn ap-mark" data-ap="do" data-act="skip" data-id="${e(p.id)}" aria-label="Never contact ${e(p.domain)} again">Never contact</button>`;
}
/** This browser's "pasted" marks, kept only for messages still waiting to be pasted. */
function prunePasted(all){
  const marks=PASTED.get()||{},live=new Set(formQueueView(all).map(p=>p.id)),kept=Object.fromEntries(Object.entries(marks).filter(([id])=>live.has(id)));
  if(Object.keys(kept).length!==Object.keys(marks).length)PASTED.set(kept);
  return kept;
}
/** Copy a field's text: the Clipboard API, else a selection and execCommand (older or non-secure contexts). */
async function copyText(el){
  const text=el?('value' in el?el.value:el.textContent):'';if(!text)return false;
  try{await navigator.clipboard.writeText(text);return true}catch{}
  try{if(typeof el.select==='function')el.select();else{const r=document.createRange();r.selectNodeContents(el);const sel=getSelection();sel.removeAllRanges();sel.addRange(r)}return document.execCommand('copy')}catch{return false}
}
/** Open a Prospects section; with the vault locked, the unlock form (and the section opens once it is unlocked). */
function jumpTo(id){
  showApTab(workspaceMode&&id==='ap-backlinks'?'recover':'prospects');const el=document.getElementById(id);
  // The section's heading takes focus (DASH-8): its stable id keeps it through the in-place refresh.
  if(el){ui.jump='';el.scrollIntoView({behavior:'smooth',block:'start'});const t=document.getElementById(id+'-title')||el.querySelector('h2');if(t){if(!t.hasAttribute('tabindex'))t.setAttribute('tabindex','-1');t.focus({preventScroll:true})}return}
  ui.jump=id;document.getElementById('ap-private')?.scrollIntoView({behavior:'smooth',block:'start'});document.getElementById('ap-key')?.focus({preventScroll:true});
}
/** Run `fn` with the page showing it busy. `fn` may return the message to show instead of `ok` (it knows what really happened),
 * so the first render after it already says the right thing (R5UI-5). */
async function act(kind,fn,ok){
  ui.busy=kind;ui.err='';ui.msg='';ui.errLink=null;await reloadView();
  try{const said=await fn();ui.msg=typeof said==='string'&&said?said:ok}catch(err){ui.err=err.message}
  ui.busy='';ui.controlAt=0;ui.ghWaitUntil=0;await reloadView();
  focusOutcome(kind);
}
/**
 * After an action, focus lands on its outcome, never on the page body (DASH-8): ▶ Run and ■ Stop keep focus on their own hero
 * button while it can still be pressed; otherwise (Save, a new vault key, an error, a button now disabled) the result line,
 * scrolled into view on a phone.
 */
function focusOutcome(kind){
  const status=document.getElementById('ap-status'),own={run:'hero-run',stop:'hero-stop'}[kind],btn=own&&!ui.err?document.getElementById(own):null;
  if(btn&&!btn.disabled){btn.focus({preventScroll:true});return}
  if(status){status.scrollIntoView({behavior:'smooth',block:'center'});status.focus({preventScroll:true})}
}
/**
 * "Show the whole reply" only where the clamp actually hides some of it (or it is open): never a button that changes nothing.
 * Measured again whenever the layout can change: a render, Today shown, a resize, a web font arriving (the italic face loads
 * only once a quote uses it, and is wider than the fallback). A quote that cannot be measured now (its pane is hidden) keeps
 * its button as rendered, until it can be (R6UI-1).
 */
function fitQuotes(){
  for(const b of document.querySelectorAll('.td-more')){const t=document.getElementById(b.getAttribute('aria-controls'))?.querySelector('.td-quote-text');if(!t||!t.clientHeight)continue;
    b.classList.toggle('hidden',b.getAttribute('aria-expanded')!=='true'&&t.scrollHeight<=t.clientHeight+1)}
}
/** Say something to screen readers (and show it briefly): the toast stack outside the re-rendered page is a polite live region. */
function announce(msg){const t=document.getElementById('toasts');if(!t)return;const d=document.createElement('div');d.className='toast';d.textContent=msg;t.append(d);setTimeout(()=>d.remove(),4400)}
// Owner actions: the task shows "queued" at once; taps within a moment go out together. A dispatch carries only the actions
// not sent yet: one a run acknowledged is dropped, one a run never applied (GitHub cancels a run that waits behind another)
// is found by prunePending and sent again. While Autopilot is stopped nothing is dispatched: ▶ Run takes them along.
let flushTimer=null;
async function queueOwnerAction(x){
  const marks={...(PENDING.get()||{})},k=pendingKey(x),at=new Date().toISOString(),stopped=!!ui.control&&!ui.control.error&&ui.control.enabled===false;
  marks[k]={x:{...x,at},at,sent:false,...(stopped?{hold:'stopped'}:{})};PENDING.set(marks);
  await reloadView();focusQueued(k);
  // Stopped: nothing is dispatched (only ▶ Run starts a run), but the slot on GitHub keeps it for the first run after any restart.
  if(stopped){await syncSlot({verify:true});announce('Autopilot is stopped: kept on this device and applied when you press Run on this device.');return}
  clearTimeout(flushTimer);flushTimer=setTimeout(flushOwnerActions,1200);
}
/** Mark the listed actions as dispatched with this digest (or, on failure, why they were not). */
function settleMarks(list,{digest='',hold=''}={}){
  const now={...(PENDING.get()||{})},t=new Date().toISOString();
  for(const m of list){const k=pendingKey(m.x);if(now[k]?.at!==m.at)continue;
    const tries=(now[k].tries||0)+(m.lost?1:0);
    now[k]=digest?{...now[k],sent:true,d:digest,sent_at:t,tries,lost:false,hold:''}:{...now[k],tries,hold}}
  PENDING.set(now);
}
async function flushOwnerActions(){
  if(sending){clearTimeout(flushTimer);flushTimer=setTimeout(flushOwnerActions,800);return}
  if(!unsentMarks(PENDING.get()).length)return;
  // A prospect action goes as a token keyed with the vault key: without the key on this device (the vault locked), only site
  // actions are carried, as ▶ Run does, so a Pause never waits on a prospect action still on its way (R7C-2). A prospect action
  // not sent yet is left visibly waiting for Send now once the vault is unlocked; when nothing this device can send is left,
  // the page says why and nothing is dispatched.
  const key=(await vaultKey.keys())?.hmac||'';if(sending){clearTimeout(flushTimer);flushTimer=setTimeout(flushOwnerActions,800);return}
  const all=carryMarks(PENDING.get(),lastSummary),list=key?all:all.filter(m=>m.x.site),left=all.filter(m=>!m.sent&&!list.includes(m));
  const LOCKED='unlock the vault on this device to send a prospect action';
  // Every flush also makes this device's slot on GitHub hold all of it (DOA-1), whatever happens to the dispatch.
  const slot=syncSlot({verify:true});
  if(!list.some(m=>!m.sent)){ui.err=`Not sent to Autopilot: ${LOCKED}; nothing was sent.`;settleMarks(left,{hold:'error'});await slot;return reloadView()}
  sending=true;let res=null,err=null;
  try{res=await control.ownerActions(list.map(m=>m.x),{key})}catch(e){err=e}
  finally{sending=false}
  // Settled at once (a render meanwhile must not find them unsent and dispatch them again); the slot write may still be landing.
  settleMarks(list,res?{digest:res.digest}:{hold:err?.stopped?'stopped':'error'});
  if(res&&left.length)settleMarks(left,{hold:'error'});
  if(res){ui.settleUntil=Date.now()+15*60e3;ui.controlAt=0;announce('Queued: Autopilot applies it in its next run (usually 5–10 minutes).'+(left.length?` Not sent: ${plural(left.length,'prospect action')} (${LOCKED}, then press Send now).`:''))}
  else if(err?.stopped){ui.controlAt=0;announce(err.message)}
  else ui.err='Not sent to Autopilot: '+err.message;
  await slot;
  await reloadView();
}
/**
 * After ■ Stop: Stop cancels every run that has not finished, the one carrying a dispatched action included, so a dispatched
 * action no published run has acknowledged is the owner's tap still on its way. It is kept on this device again (hold
 * 'stopped'), so the next ▶ Run takes it along (R5C-1). Sending it twice is harmless: each action carries its tap time and
 * the run applies only the newest (owner-actions.mjs).
 */
function keepCancelled(){
  const all=PENDING.get()||{},out={};let n=0;
  for(const [k,m] of Object.entries(all)){if(m?.sent&&!acknowledged(m,lastSummary)){out[k]={...m,sent:false,lost:false,hold:'stopped'};n++}else out[k]=m}
  if(n)PENDING.set(out);
}
/**
 * Keep this device's slot on GitHub (control.writePendingSlot) equal to its unacknowledged actions: written on every flush and
 * on a tap while Autopilot is stopped (`verify`: also rewritten when another device wrote over it), and on a render whenever
 * the list changed; cleared once every action in it is acknowledged. One write at a time; never throws, never blocks a tap.
 * The marks learn which slot content carried them (`sd`: a run's acknowledgement of it settles them) and keep their keyed
 * token (`t`), so the slot still carries them while the vault is locked here.
 */
let slotChain=Promise.resolve();
function syncSlot({verify=false}={}){
  slotChain=slotChain.then(async()=>{
    const key=(await vaultKey.keys())?.hmac||'',list=carryMarks(PENDING.get(),lastSummary);
    const tokens=new Map(list.filter(m=>m.x.id&&/^[0-9a-f]{16}$/.test(String(m.t||''))).map(m=>[m.x.id,m.t]));
    // The digests the published data acknowledged: an unconfirmed write of this device whose content was applied is no longer
    // proven this device's by GitHub's time alone (R2RC-1).
    const applied=new Set((lastSummary?.owner_actions?.recent||[]).map(r=>r?.input).filter(x=>typeof x==='string'&&x));
    const r=await control.writePendingSlot(list.map(m=>m.x),{key,tokens,verify,applied});
    if(!r.digest&&!r.tokens.size)return;
    const now={...(PENDING.get()||{})};
    for(const m of list){const k=pendingKey(m.x),cur=now[k];if(!cur||cur.at!==m.at)continue;
      const t=m.x.id?r.tokens.get(m.x.id):'',carried=!!r.digest&&r.sent.some(x=>pendingKey(x)===k);
      now[k]={...cur,...(t?{t}:{}),...(carried?{sd:[...(Array.isArray(cur.sd)?cur.sd:[]).filter(d=>d!==r.digest),r.digest].slice(-4)}:{})}}
    PENDING.set(now);
  }).catch(()=>{});
  return slotChain;
}
/**
 * Free the slots the published cycle applied, whichever device wrote them (control.reclaimAppliedSlots, RC-1): a closed, cleared
 * or reset device never frees its own, and four full slots would make devices overwrite each other's unapplied actions. Once per
 * published cycle, after this device's own slot write; never throws.
 */
let reclaimedFor='';
function reclaimSlots(s){
  const k=s?.owner_actions?.slots?.read_before;if(typeof k!=='string'||!k||k===reclaimedFor)return slotChain;
  slotChain=slotChain.then(async()=>{await control.reclaimAppliedSlots(s);reclaimedFor=k}).catch(()=>{});
  return slotChain;
}
/** Resolves once the slot writes started so far have landed (tests). */
export const slotSettled=()=>slotChain;
/**
 * Focus the "queued" note of the action just tapped: the copy in view (the Today card's copy sits in a hidden pane when the tap
 * was on another tab). Every note has a stable id, so the page's in-place refresh keeps focus on it (app.js restoreFocus, R2UX-2).
 */
function focusQueued(k){const all=[...document.querySelectorAll('[data-queued]')].filter(x=>x.dataset.queued===k),el=all.find(x=>x.offsetParent)||all[0];if(el)el.focus({preventScroll:false})}
/** Focus a control by id (made focusable by tabindex where it is a heading), scrolled into view: never the page body. */
function focusEl(id){const el=document.getElementById(id);if(!el)return false;el.scrollIntoView?.({behavior:'smooth',block:'center'});el.focus?.({preventScroll:true});return true}
export function bindAutopilot(reload){
  reloadView=reload;
  // The CSP forbids inline style attributes; set bar widths through the CSSOM instead.
  const main=document.getElementById('main');
  if(main)new MutationObserver(()=>{main.querySelectorAll('[data-w]').forEach(el=>{el.style.width=el.dataset.w+'%'});main.querySelectorAll('[data-l]').forEach(el=>{el.style.left=el.dataset.l+'%'});fitQuotes();revealAfterRender()}).observe(main,{childList:true});
  if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){let t=null;window.addEventListener('resize',()=>{clearTimeout(t);t=setTimeout(fitQuotes,150)})}
  document.fonts?.addEventListener?.('loadingdone',()=>fitQuotes());
  // Folded sections keep their state across the automatic refreshes.
  document.addEventListener('toggle',ev=>{const d=ev.target;if(d?.dataset?.keep)ui.open[d.dataset.keep]=d.open},true);
  // Tabs: arrow keys, Home and End move between sections (WAI-ARIA tabs pattern).
  document.addEventListener('keydown',ev=>{
    const tb=ev.target.closest?.('[role="tab"][data-ap-tab]');if(!tb||!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key))return;
    const all=[...document.querySelectorAll('[role="tab"][data-ap-tab]')],i=all.indexOf(tb);
    const next=all[ev.key==='Home'?0:ev.key==='End'?all.length-1:(i+(ev.key==='ArrowRight'?1:-1)+all.length)%all.length];
    ev.preventDefault();showApTab(next.dataset.apTab);all.forEach(x=>x.tabIndex=x===next?0:-1);next.focus();
  });
  document.addEventListener('click',async ev=>{
    const tb=ev.target.closest('[data-ap-tab]');
    if(tb){showApTab(tb.dataset.apTab);document.querySelectorAll('[role="tab"][data-ap-tab]').forEach(x=>x.tabIndex=x===tb?0:-1);return}
    const b=ev.target.closest('[data-ap]');if(!b)return;const a=b.dataset.ap;
    if(a==='connect'){ui.showConnect=!ui.showConnect;await reload();if(ui.showConnect)document.querySelector('.ap-connect')?.scrollIntoView({behavior:'smooth',block:'start'});return}
    // The panel (and the focused Close button) is gone: focus goes back to the button that opened it (R2UX-7).
    if(a==='close'){ui.showConnect=false;await reload();focusEl('hero-settings');return}
    if(a==='open-connect'){ui.showConnect=true;await reload();const f=b.dataset.field&&document.querySelector(`[name="${b.dataset.field}"]`);
      // A field inside the locked step 2 (<fieldset disabled>) cannot take focus, whatever its own `disabled` says (R1UX-3): step 1,
      // the GitHub control token, is what unlocks it, so that is where the owner lands, told why.
      const locked=!!f&&(f.matches?.(':disabled')||!!f.closest?.('fieldset')?.disabled);
      if(f&&!locked){f.scrollIntoView({behavior:'smooth',block:'center'});f.focus({preventScroll:true});return}
      if(f){const t=document.getElementById('ap-token');announce('Add your GitHub control token first (step 1); then this field unlocks.');
        if(t){t.scrollIntoView({behavior:'smooth',block:'center'});t.focus({preventScroll:true});return}}
      // No field named (the hero's "add it in Settings", the token to-do): step 1 when it is not ready, the token field when there is
      // no token at all, never the top of the panel with the focus left behind (R2UX-1).
      if(!control.token.get()&&focusEl('ap-token'))return;
      if(!control.diagnosisOk(ui.diag)&&focusEl('ap-token-title'))return;
      document.querySelector('.ap-connect')?.scrollIntoView({behavior:'smooth',block:'start'});return}
    // The pointer hides itself once Today shows: focus moves to the to-do list's heading, never the page body (R2UX-7).
    if(a==='goto-overview'){showApTab('overview');window.scrollTo({top:0,behavior:'smooth'});document.getElementById('td-title')?.focus({preventScroll:true});return}
    // The tab bar is sticky, so scrolling to it moves nothing: the pane itself is scrolled to (its scroll-margin clears the bar), R1UX-8.
    if(a==='goto-tab'){showApTab(b.dataset.tab);const pane=document.getElementById('ap-pane-'+b.dataset.tab);if(pane){pane.scrollIntoView({behavior:'smooth',block:'start'});pane.focus({preventScroll:true})}return}
    // The unlock field in view (Today's, or the Prospects tab's from anywhere else, e.g. the Backlinks panel), never a hidden one.
    if(a==='unlock'){let k=document.getElementById('td-key');if(!k||!k.offsetParent){showApTab('prospects');k=document.getElementById('ap-key')}if(k){k.scrollIntoView({behavior:'smooth',block:'center'});k.focus({preventScroll:true})}return}
    // Backlinks: Live, Lost or All (BL-8); the chip pressed keeps focus across the re-render.
    if(a==='bl-filter'){ui.blFilter=['live','lost','all'].includes(b.dataset.blf)?b.dataset.blf:'all';await reload({soft:true});focusEl('bl-f-'+ui.blFilter);return}
    if(a==='more-rows'){ui.rows=Math.min(PROSPECT_ROWS,Math.max(PROSPECT_PAGE,ui.rows||0)+PROSPECT_PAGE);await reload({soft:true});if(!focusEl('ap-more-rows'))focusEl('ap-search');return}
    if(a==='needs-you'){ui.filter='needs_you';ui.rows=0;showApTab('prospects');await reload();window.scrollTo({top:0});return}
    if(a==='goto-exchanges'||a==='goto-forms')return jumpTo(a==='goto-forms'?'ap-forms':'ap-exchanges');
    if(a==='goto-backlinks')return jumpTo('ap-backlinks');
    // The Engine room's Sending panel (a stall's to-do): open the folded section, then its heading takes focus.
    if(a==='goto-sending'){showApTab('overview');ui.open.engine=true;const d=document.querySelector('details.engine');if(d)d.open=true;
      const t=document.getElementById('ap-sending-title');if(t){t.scrollIntoView({behavior:'smooth',block:'start'});t.focus({preventScroll:true})}return}
    if(a==='copy'||a==='copyopen'){
      // copyopen is a link: its own default action opens the page (in the user's gesture, so no pop-up blocker); the click copies.
      const ok=await copyText(document.getElementById(b.dataset.copy));if(a==='copyopen'){announce(ok?'Copied: paste it on the page that just opened.':'Copy blocked: copy the text by hand.');return}
      b.dataset.label??=b.textContent;b.textContent=ok?'Copied ✓':'Copy blocked: select the text';b.classList.toggle('ap-copied',ok);
      clearTimeout(b._t);b._t=setTimeout(()=>{b.textContent=b.dataset.label;b.classList.remove('ap-copied')},1800);return}
    // A long reply is clamped to a few lines: this shows all Autopilot stored of it (the rest of a longer one is in Gmail, a tap
    // away on the same card) and keeps that across refreshes.
    if(a==='quote-more'){const k='q:'+b.dataset.key,open=!ui.open[k];ui.open[k]=open;document.getElementById(b.getAttribute('aria-controls'))?.classList.toggle('td-quote-open',open);
      b.setAttribute('aria-expanded',String(open));b.textContent=open?'Show less':b.dataset.more||'Show the whole reply';return}
    if(a==='goto-todo'){showApTab('overview');const t=document.getElementById('td-title');t?.scrollIntoView({behavior:'smooth',block:'start'});
      (document.querySelector('.td-list .td-btn')||t)?.focus({preventScroll:true});return}
    if(a==='form-pasted'){const marks={...(PASTED.get()||{})},id=b.dataset.id;if(marks[id])delete marks[id];else marks[id]=new Date().toISOString();PASTED.set(marks);return reload()}
    // Each of these lands focus on its outcome, never on the page body (R1UX-5): the token field to paste a new one, the token
    // checklist after a re-check, the result line (announced too) after a copy.
    if(a==='forget'){
      try{await control.token.set('');ui.err='';ui.msg='Control connection removed from this browser.'}
      catch(err){ui.err=err.message}
      ui.configured=null;ui.diag=null;await reload();focusEl('ap-token');return}
    if(a==='recheck'){ui.msg='';ui.err='';ui.showConnect=true;ui.forceDiag=true;ui.probeActions=true;await reload();focusEl('ap-token-title');return}
    // The key text is kept in this tab's memory only, from an unlock in this session (DASH-P6), while the store still holds it.
    // Unlock automatically / Retry: a manual start, whatever failed before (vault-recovery.js keeps one request at a time).
    if(a==='recover'){ui.error='';recovery.reset();const p=recovery.start({manual:true});await reload({soft:true});await p.catch(()=>{});await reload();return}
    if(a==='copykey'){await vaultKey.keys();const pass=vaultKey.passphrase();if(!pass)ui.err=REENTER;else try{await navigator.clipboard.writeText(pass);ui.msg='Vault key copied. Paste it on your other devices to unlock there.'}catch{ui.err='Clipboard blocked by the browser.'}
      await reload();announce(ui.err||ui.msg);focusOutcome('copykey');return}
    // A new key with the data kept: saved as LINKFORGE_DATA_KEY_NEXT; the next run opens the vault with the key on GitHub
    // (LINKFORGE_DATA_KEY) and re-seals it with this one (run.mjs dataKeys). It unlocks here once that run has published.
    // Both key buttons write GitHub secrets: without a token that may, a click says why and lands on the token field, never nothing.
    // A token whose access is not known yet goes ahead: GitHub's own refusal is then shown as the result (act).
    if((a==='rekey'||a==='newvault')&&(!control.token.get()||ui.diag?.secrets===false)){
      ui.showConnect=true;ui.err=!control.token.get()?'A new vault key is saved on GitHub, so this needs your GitHub control token: add it in step 1 below (once on this device), then press the button again.'
        :'Your GitHub control token may not write secrets. Create a new token with the link in step 1 (it asks for Actions and Secrets: read and write), save it, then press the button again.';
      ui.tokenWhy=ui.err;await reload();announce(ui.err);if(!focusEl('ap-token'))document.querySelector('.ap-connect')?.scrollIntoView({behavior:'smooth',block:'start'});return}
    if(a==='rekey'){
      const stopped=isStopped();
      if(!confirm('Create a new vault key and keep your data?\n\nThis browser and GitHub get a new key. The next run opens your vault with the key already saved on GitHub and re-seals it with the new one: prospects, conversations and backlinks are kept, and sending carries on. This browser unlocks once that run has finished.'
        +(stopped?'\n\nAutopilot is stopped and stays stopped: the next run you start with ▶ Run re-seals the vault.':'\n\nA run starts right away to re-seal the vault.')))return;
      ui.forceDiag=true;
      return act('rekey',async()=>{
        const key=[...crypto.getRandomValues(new Uint8Array(24))].map(b=>b.toString(16).padStart(2,'0')).join('');
        await control.setSecret('LINKFORGE_DATA_KEY_NEXT',key);
        await vaultKey.unlock(key);vaultResetAt.set(new Date().toISOString());ui.vault=null;ui.error='';
        if(stopped)return;
        try{await control.run();ui.settleUntil=Date.now()+600000}
        catch(err){if(!err?.stopped&&!err?.unknown)throw err;return `New vault key saved in this browser and on GitHub. ${err.message} The next run re-seals the vault with it.`}
      },stopped?'New vault key saved in this browser and on GitHub. Autopilot is still stopped: the next run you start with ▶ Run re-seals your vault with it, and it unlocks here automatically afterwards. Save the key in your password manager: Copy vault key.'
        :'New vault key saved in this browser and on GitHub. The run that just started re-seals your vault with it; it unlocks here automatically afterwards. Save the key in your password manager: Copy vault key.');
    }
    if(a==='newvault'){
      const stopped=isStopped();
      if(!confirm('Create a new vault key?\n\nThe current vault can no longer be opened, so the prospect list starts fresh on the next run. Who was emailed and who opted out are read back from Gmail first, and nothing is sent until that has finished. Only do this if you never had the old key.'
        +(stopped?'\n\nAutopilot is stopped and stays stopped: the new vault is created by the next run you start with ▶ Run.':'\n\nA run starts right away to create the new vault.')))return;
      ui.forceDiag=true;
      return act('newvault',async()=>{
        const key=[...crypto.getRandomValues(new Uint8Array(24))].map(b=>b.toString(16).padStart(2,'0')).join('');
        await control.setSecret('LINKFORGE_DATA_KEY',key);await control.setSecret('LINKFORGE_DATA_KEY_NEXT',key);
        const at=new Date().toISOString();
        await control.setSecret('LINKFORGE_VAULT_RESET_AT',at);
        await vaultKey.unlock(key);vaultResetAt.set(at);ui.vault=null;ui.error='';
        if(stopped)return;
        try{await control.run();ui.settleUntil=Date.now()+600000}
        catch(err){if(!err?.stopped&&!err?.unknown)throw err;return `New vault key saved in this browser and on GitHub. ${err.message} The next run creates the new vault.`}
      },stopped?'New vault key saved in this browser and on GitHub. Autopilot is still stopped: the next run you start with ▶ Run creates the new vault, and it unlocks here automatically afterwards. Use "Copy vault key" to unlock on other devices.'
        :'New vault key saved in this browser and on GitHub. The run that just started creates the new vault; it unlocks here automatically afterwards. Use "Copy vault key" to unlock on other devices.');
    }
    // A second tab may have finished setup since this one was loaded.
    if(a==='run'||a==='stop')await control.token.restore();
    if(!control.token.get()){ui.showConnect=true;ui.err=a==='do'?'One-tap actions need your GitHub control token: add it in step 1 below (once on this device).':'This browser has no saved connection. Open LinkForge in your connected browser profile or connect this one below.';
      // The reason is said aloud and shown next to the field, and focus lands in the token field itself (R2UX-1).
      ui.tokenWhy=ui.err;await reload();announce(ui.err);if(!focusEl('ap-token'))document.querySelector('.ap-connect')?.scrollIntoView({behavior:'smooth',block:'start'});return}
    if(a==='resend'){clearTimeout(flushTimer);return flushOwnerActions()}
    // A locked engine vault (vault_locked) while this device's key opens the published vault: save that key as the secret.
    if(a==='savekey'){
      if(!ui.vault||(ui.vaultSealed||'')!==(ui.boxSealed||''))return;
      // The text, from an unlock in this session; after a reload it is asked for again and checked against the stored key.
      // Read the store first: the text is dropped once another tab locked or changed the key (T7-C1).
      await vaultKey.keys();let key=vaultKey.passphrase();
      if(!key){const v=typeof prompt==='function'?String(prompt('Paste the vault key (LINKFORGE_DATA_KEY) to save it to GitHub. This browser keeps it only in a form that cannot be read back.')||'').trim():'';
        if(!v)return;if(!await vaultKey.matches(v)){ui.err='That is not the vault key this device unlocked with. Nothing was saved.';await reload();announce(ui.err);focusOutcome('savekey');return}key=v}
      const stopped=isStopped();
      if(!confirm('Save this device\'s vault key to GitHub?\n\nThe last run could not open the vault with the key saved on GitHub. The key on this device opens the published vault, so the next run can open it again with this key.'))return;
      return act('savekey',async()=>{await control.setSecret('LINKFORGE_DATA_KEY',key);await control.setSecret('LINKFORGE_DATA_KEY_NEXT',key);ui.forceDiag=true;if(stopped)return;
        try{await control.run();ui.settleUntil=Date.now()+600000}catch(err){if(!err?.stopped&&!err?.unknown)throw err;return `Vault key saved on GitHub. ${err.message}`}},
        stopped?'Vault key saved on GitHub. Autopilot is stopped and stays stopped: the next run you start with ▶ Run opens the vault with it.':'Vault key saved on GitHub. A run started to open the vault with it.');
    }
    if(a==='do'){
      // "Mark handled" says which published data was on screen, so a reply that arrived since is never settled unseen (R5E-3).
      const act=b.dataset.act,x=b.dataset.site?{site:b.dataset.site,a:act}:{id:b.dataset.id,a:act,...(act==='decided'&&ui.vaultAt?{seen:ui.vaultAt}:{})};
      try{control.ownerActionList([x])}catch(err){ui.err=err.message;return reload()}
      if(act==='permit_contact'&&!confirm('Record editorial contact permission?\n\nOnly confirm if you reviewed the actual recipient, their explicit invitation or documented permission for this particular asset, and the applicable rules. A public email address alone is not consent. This expires in 30 days or when the contact scope changes.'))return;
      if(act==='revoke_contact'&&!confirm('Revoke this contact permission? Future automatic delivery to this scope is blocked.'))return;
      if(act==='partner_reject'&&!confirm('Reject this proposal?\n\nIt closes, and no proposal is made to this publisher again. Nothing is sent either way.'))return;
      if(act==='restore_dismiss'&&!confirm('Leave this page as it is?\n\nThe proposal closes. Links to the page keep pointing at it as they do now.'))return;
      if(act==='restore_applied'&&!confirm('Did you apply this fix on your site?\n\nThe next run fetches the live page and closes the proposal only if the fix is there. If it is not, it stays open and says what the check saw.'))return;
      if(act==='skip'&&!confirm('Never contact this publisher again?\n\nAutopilot stops every pitch, follow-up, form message and automatic answer to it, and discovery never brings it back.'))return;
      return queueOwnerAction(x);
    }
    // Run takes along the actions this device kept (while stopped, or not sent yet), so the run applies them first.
    if(a==='run'){
      if(ui.busy)return;
      const field=document.getElementById('launch-postal'),postal=field?.value?.trim()||'';
      if(postal&&postal.length<8){field.setCustomValidity('Enter your complete mailing address.');field.reportValidity();field.oninput=()=>field.setCustomValidity('');return}
      if(field)field.value='';
      return act('run',async()=>{const list=carryMarks(PENDING.get(),lastSummary);
      const r=await control.run({pending:list.map(m=>m.x),key:(await vaultKey.keys())?.hmac||'',enable:true,postal});
      if(r.count)settleMarks(list.filter(m=>r.sent.some(x=>pendingKey(x)===pendingKey(m.x))),{digest:r.digest});
      ui.settleUntil=Date.now()+600000;
      if(postal)ui.forceDiag=true;
      ui.showConnect=false;
      return [r.alreadyRunning?'A cycle is already running.':'Run requested. The dashboard refreshes automatically.',
        postal?'Sender address saved. Delivery checks run before outreach.':lastSummary?.send_readiness?.effective==='blocked'?'Outreach was blocked at the last check.':'',r.scheduler].filter(Boolean).join(' ');
      });
    }
    if(a==='stop'){if(!confirm('Stop Autopilot? Automatic runs pause until you press Run.'))return;
      return act('stop',async()=>{try{await control.stop()}catch(err){if(err?.scheduleOff){keepCancelled();ui.stopAgain=true}
        // GitHub limited, failed or could not be reached: its own Actions page still works without API quota, so the owner can
        // stop it there from a phone instead of waiting for the limit to reset (R2RC-3, DASH-2 d).
        if(err?.rateLimited||err?.status===0||err?.status>=500)ui.errLink={for:err.message,href:`${REPO}/actions/workflows/autopilot.yml`,
          label:err?.scheduleOff?'Cancel the running run on GitHub (opens the Actions page)':'Stop it on GitHub: open this page, ••• → Disable workflow, then cancel the running run'};
        throw err}keepCancelled();ui.stopAgain=false},'Autopilot stopped. Press Run to start it again.')}
  });
  document.addEventListener('submit',async ev=>{
    if(ev.target.id==='ap-token-form'){ev.preventDefault();const v=document.getElementById('ap-token').value.trim();if(v){await control.token.set(v);ui.tokenWhy='';ui.forceDiag=true;ui.probeActions=true;ui.ghWaitUntil=0;ui.controlAt=0}ui.showConnect=true;ui.err='';
      await reload();focusEl('ap-token-title');return}
    if(ev.target.id!=='ap-connect-form')return;
    ev.preventDefault();
    const form=new FormData(ev.target),values=FIELDS.map(f=>[f,String(form.get(f.name)||'').trim()]).filter(([,v])=>v);
    const bad=values.find(([f,v])=>(f.type==='email'&&!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v))||(f.name==='GMAIL_APP_PASSWORD'&&v.replace(/\s+/g,'').length!==16));
    const gscJson=values.find(([f])=>f.name==='GSC_SERVICE_ACCOUNT_JSON');
    // A refusal never rebuilds the form (R1UX-1): what the owner typed and chose stays, the reason appears inline next to the Save
    // button, is announced, and the field it is about takes focus (scrolled into view on a phone).
    const showErr=(msg,name='')=>{ui.formErr=msg;announce(msg);
      let p=document.getElementById('ap-form-err');
      if(!p){p=document.createElement('p');p.className='td-err ap-form-err';p.id='ap-form-err';p.setAttribute('role','alert');(ev.target.querySelector('fieldset')||ev.target).append(p)}
      p.textContent=msg;
      const el=name?ev.target.elements?.namedItem?.(name):null;
      if(el&&typeof el.focus==='function'){el.scrollIntoView?.({behavior:'smooth',block:'center'});el.focus({preventScroll:true})}
      else{p.tabIndex=-1;p.scrollIntoView?.({behavior:'smooth',block:'center'});p.focus?.({preventScroll:true})}
    };
    if(gscJson){try{const j=JSON.parse(gscJson[1]);if(!(j.type==='service_account'&&j.private_key&&j.client_email)&&!(j.type==='authorized_user'&&j.client_id&&j.client_secret&&j.refresh_token))throw 0}catch{return showErr('The Google field must be the complete service-account JSON key file (type "service_account"), or use Connect Google to sign in instead. Nothing was saved.','GSC_SERVICE_ACCOUNT_JSON')}}
    if(bad)return showErr(bad[0].name==='GMAIL_APP_PASSWORD'?'A Gmail app password is exactly 16 letters. Nothing was saved.':`${bad[0].label} doesn't look like an email address. Nothing was saved.`,bad[0].name);
    const own=await ownVaultKey(values.filter(([f])=>f.kind==='secret').map(([,v])=>v));
    const keyBad=values.map(([f,v])=>[f,secretProblem(f,v,{vaultKey:own,token:control.token.get()})]).find(([,m])=>m);
    if(keyBad)return showErr(keyBad[1],keyBad[0].name);
    // What the owner changed: every field shows the value saved here or the live one, so only a difference is an edit.
    const changed=new Set(FIELDS.filter(f=>f.kind==='setting').filter(f=>{const el=ev.target.elements?.namedItem?.(f.name);if(!el)return false;
      if(el.tagName==='SELECT')return el.value!==([...el.options].find(o=>o.defaultSelected)?.value??el.options[0]?.value);return String(el.value).trim()!==String(el.defaultValue).trim()}).map(f=>f.name));
    // The settings the owner emptied (a prefilled field now blank): their defaults apply again (R2UX-3).
    const cleared=new Set(FIELDS.filter(f=>f.kind==='setting').filter(f=>{const el=ev.target.elements?.namedItem?.(f.name);
      return !!el&&el.tagName!=='SELECT'&&String(el.defaultValue||'').trim()!==''&&String(el.value||'').trim()===''}).map(f=>f.name));
    ui.formErr='';
    const plan=settingsPlan({values,changed,cleared,saved:currentSettings(savedSettings.get()||{},savedSettingsAt.get(),lastSummary),summary:lastSummary,configured:ui.configured});
    if(plan.error)return showErr(plan.error,plan.field);
    document.getElementById('ap-form-err')?.remove();
    const {secrets,settings,writeSettings,alone,postal,count}=plan;
    ui.forceDiag=true;
    // Saving never switches a stopped Autopilot back on (only ▶ Run does): the settings wait for the next run.
    const stopped=isStopped(),items=`${count} item${count===1?'':'s'}`;
    await act('connect',async()=>{
      for(const [f,v] of secrets)await control.setSecret(f.name,f.name==='GMAIL_APP_PASSWORD'?v.replace(/\s+/g,''):f.name==='WEBCLAW_API_KEY'?v.replace(/^bearer\s+/i,'').trim():v);
      if(alone)await control.setSecret('SENDER_POSTAL_ADDRESS',postal);
      if(writeSettings){await control.setSecret(control.SETTINGS_SECRET,JSON.stringify(settings));savedSettings.set(settings);savedSettingsAt.set(new Date().toISOString())}
      ui.showConnect=false;
      if(stopped)return;
      try{await control.run();ui.settleUntil=Date.now()+600000}
      catch(err){if(!err?.stopped&&!err?.unknown)throw err;return `Saved ${items}. ${err.message}`}
    },stopped?`Saved ${items}. Autopilot is stopped and stays stopped: press ▶ Run when you want it to use them.`:`Saved ${items} and started Autopilot. Results appear here in about 5 minutes.`);
    announce(ui.err||ui.msg); // visible wherever the form was submitted (a phone shows the top message off screen)
  });
  // Both unlock forms (Today's to-do and the Prospects tab) open the same vault.
  document.addEventListener('submit',async ev=>{
    if(!ev.target.matches?.('form[data-unlock]'))return;ev.preventDefault();
    const fromTodo=!!ev.target.closest('.td-panel'),v=String(ev.target.querySelector('input')?.value||'').trim();
    if(/^(github_pat_|ghp_|gho_)/.test(v)){ui.error='That is your GitHub token, not the vault key. Put the token in Settings (step 1). If you don\'t have the vault key, use "Create a new vault key" under Prospects.';return reload()}
    await vaultKey.unlock(v);ui.vault=null;ui.error='';await reload();
    // Focus lands on what the unlock opened (R1UX-5): the to-do list's first action, or the Prospects search; after a refusal, the field again.
    if(ui.jump&&ui.vault)jumpTo(ui.jump);
    else if(fromTodo&&ui.vault){document.getElementById('td-title')?.scrollIntoView({behavior:'smooth',block:'start'});(document.querySelector('.td-list .td-btn')||document.getElementById('td-title'))?.focus({preventScroll:true})}
    else if(ui.vault)focusEl('ap-search');
    else focusEl(fromTodo?'td-key':'ap-key');
  });
  document.addEventListener('change',async ev=>{if(ev.target.id==='ap-filter'){ui.filter=ev.target.value;ui.rows=0;await reload({soft:true})}});
  // The Prospects search re-renders after a short pause; the in-place refresh keeps the field, its caret and the focus.
  let searchT=null;document.addEventListener('input',ev=>{if(ev.target.id!=='ap-search')return;clearTimeout(searchT);const v=ev.target.value;searchT=setTimeout(()=>{ui.q=v;ui.rows=0;reload({soft:true})},250)});
  document.addEventListener('click',async ev=>{if(ev.target.id==='ap-lock'){await vaultKey.lock();ui.vault=null;ui.error='';await reload({soft:true});focusEl('ap-key')}});
}

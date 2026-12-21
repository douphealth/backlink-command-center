#!/usr/bin/env node
/**
 * LinkForge Autopilot — one autonomous growth cycle.
 *
 *   crawl owned sites -> measure demand -> rank best URLs -> plan internal links
 *   -> find & qualify link prospects -> find contacts -> pitch (send or draft)
 *   -> handle replies/bounces/opt-outs -> follow up -> verify won backlinks
 *
 * Runs in GitHub Actions (.github/workflows/autopilot.yml), started by the send-window waker (autopilot-waker.yml) at each
 * recipient send window and within 5 hours of the last cycle, with GitHub's own schedule as the backup (scheduleText, waker.mjs).
 * Each stage is isolated: a failing stage is reported and the rest still run. Public results go to public/data/autopilot.json
 * (served by Cloudflare Pages); private state is AES-GCM sealed in public/data/vault.json.
 */
import {readFile,writeFile,mkdir,stat} from 'node:fs/promises';
import {existsSync,readFileSync} from 'node:fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SITES} from '../../functions/_lib/sites.js';
import {crawlPortfolio,mergeCrawlCache,writeCacheAtomic,listedCache,CRAWL_BUDGET} from './crawl.mjs';
import {rankPortfolio,internalLinkPlan,revenuePathPlan,demandBasisCounts,acquisitionValue} from './score.mjs';
import {pageSignals} from './citation.mjs';
import {measureLinkImpact,linkImpactSummary} from './impact.mjs';
import {DataForSEO,trackExternalSpend} from './dataforseo.mjs';
import {BraveSearch,WebclawSearch,NOT_A_WEBCLAW_KEY} from './search.mjs';
import {unpublishedFlag} from './unpublished.mjs';
import {pitchable,pitchableAssets,bestPitchAsset,pairingHolds} from './assets.mjs';
import {gscDemand,dfsDemand} from './demand.mjs';
import {discoverProspects,requalify,recontact,enrichBrokenLinks,freshQueryCount,noteRejection,QUALIFY_VERSION} from './prospect.mjs';
import {indexationReport} from './indexation.mjs';
import {autotune,diagnose,TUNING,dailyEntry,recordDiscovery,paidDiscoveryBreaker,replySignals,inSendWindow,watchdogStatus,cycleSources,sourcesWindow,sourceBudget} from './health.mjs';
import {gscClient,monitorIndex,indexReport,searchPerformance,sitemapReport} from './searchconsole.mjs';
import {analyticsSession,ga4Daily,analyticsSummary,analyticsTotals} from './analytics.mjs';
import {googleAuthKind} from './google.mjs';
import {submitToBing,bingStatus} from './bing.mjs';
import {PitchWriter,aiProviders} from './pitch.mjs';
import {planPartnerships,pilotStatus} from './partnership.mjs';
import {planCitations,verifyCitations,citeFirstCounts} from './cite-first.mjs';
import {planRestorations,restorationCounts,validateOwnerFixes} from './restoration.mjs';
import {publisherCohorts} from './cohorts.mjs';
import {guardPublicSummary} from './public-guard.mjs';
import {paidDiscoveryGate,holdAcquisition,backlogDays} from './discovery-gate.mjs';
import {processReplies,reconcileSent,runOutreach,preverify,screenQueue,checkLinks,linkCheckSoon,gmailTransport,dailyCap,outreachStatus,backlinkOf} from './outreach.mjs';
import {seedLedger,recheckLedger,targetHealth,ledgerCounts,pruneLedger,reconcileCanonicals,checkCanonicals,consolidated,TARGET_FAILURES as TARGET_FAILURE_SET} from './backlinks.mjs';
import {assetStats,learningSummary} from './learn.mjs';
import {replyOutcome} from './reply-outcome.mjs';
import {answerReplies,ownerDecisionPending,answerDue,verifyDrafts} from './replies.mjs';
import {sealJson,open,vaultFormat,vaultText} from './vault.mjs';
import {permissionCounts,stampPermissionScopes} from './contact-permission.mjs';
import {requireRebuild,rebuildHold,rebuildFromMailbox,linkRestoredSends,pruneRestoredSends} from './rebuild.mjs';
import {verifyLedger,mxClassStats,setCatchAllPolicy,catchAllPolicy,catchAllOpen} from './recipient-policy.mjs';
import {buildPageIndex,failingSites} from './our-pages.mjs';
import {NOW,ageDays,normUrl} from './util.mjs';
import {indexHoldSites,indexHoldSummary,QUALITY_REJECTED} from './index-guard.mjs';
import {formUnusable,formCandidate} from './forms.mjs';
import {applyOwnerInputs,sumOwnerResults,PENDING_SLOTS,pausedSites,ownerHold,markRepliesShown,syncOwnerSkippedEmails} from './owner-actions.mjs';
import {scheduleText} from './waker.mjs';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const PATHS={summary:resolve(ROOT,'public/data/autopilot.json'),vault:resolve(ROOT,'public/data/vault.json'),cache:resolve(ROOT,'.autopilot-cache/crawl.json')};
const readJson=async(f,fallback)=>{try{return JSON.parse(await readFile(f,'utf8'))}catch{return fallback}};
const num=(v,d)=>Number.isFinite(Number(v))&&String(v).trim()!==''?Number(v):d;
/** Contact-form queue settings: messages a day (FORM_QUEUE_DAILY, 0-20, default 5) and the most waiting at once (FORM_QUEUE_BACKLOG, 1-40, default twice the daily number). */
export function formsConfig(env={}){
  const daily=Math.max(0,Math.min(20,Math.floor(num(env.FORM_QUEUE_DAILY,5))));
  return {daily,backlog:Math.max(1,Math.min(40,Math.floor(num(env.FORM_QUEUE_BACKLOG,2*daily))))};
}

// The verifier opt-in and budget are read by the recipient gate (recipient-policy.mjs).
export const DASHBOARD_SETTINGS=['SENDER_NAME','SENDER_NAMES','SENDER_POSTAL_ADDRESS','OUTREACH_MODE','OUTREACH_DAILY_LIMIT','REPLY_MODE','EMAIL_VERIFICATION_ENABLED','EMAIL_VERIFY_DAILY_LIMIT','HUNTER_DAILY_LIMIT','OUTREACH_DACH','OUTREACH_CATCH_ALL','OUTREACH_CATCH_ALL_DAILY','LIST_UNSUBSCRIBE_HEADER','SATURDAY_SENDS','FORM_QUEUE_DAILY','FORM_QUEUE_BACKLOG'];
/** The dashboard saves these as one JSON secret; it takes precedence over older repo variables. */
export function withDashboardSettings(env){
  let s={};try{s=JSON.parse(env.LINKFORGE_SETTINGS||'{}')}catch{}
  const picked=Object.fromEntries(DASHBOARD_SETTINGS.filter(k=>typeof s?.[k]==='string'&&s[k].trim()).map(k=>[k,s[k].trim()]));
  return {...env,...picked,...repoSettings(env,s)};
}
/**
 * Settings committed to the repository (autopilot-settings.json at its root; the CLI passes its text as LINKFORGE_REPO_SETTINGS),
 * so a limit can be changed by a reviewed commit when nobody can write the secret. Only REPO_SETTINGS keys, numbers only (the
 * catch-all opt-in takes only `published` or `off`, its daily limit 1-10):
 * never the outreach mode (the OUTREACH_HOLD brake keeps winning), the sender's identity or a credential. A file value wins over
 * the LINKFORGE_SETTINGS secret and the repository variable until the dashboard saves settings after its set_at (the dashboard
 * stamps SETTINGS_SAVED_AT on every save; a secret saved before that stamp existed has none, so the file wins).
 */
/** Puts autopilot-settings.json (repository root) into env.LINKFORGE_REPO_SETTINGS unless set: the CLI and the workflow's cycle step call it. */
export function useRepoSettingsFile(env=process.env){
  const f=resolve(ROOT,'autopilot-settings.json');
  if(!env.LINKFORGE_REPO_SETTINGS&&existsSync(f))env.LINKFORGE_REPO_SETTINGS=readFileSync(f,'utf8');
  return env;
}
export const REPO_SETTINGS=['OUTREACH_DAILY_LIMIT','FORM_QUEUE_DAILY','FORM_QUEUE_BACKLOG','OUTREACH_CATCH_ALL','OUTREACH_CATCH_ALL_DAILY','OUTREACH_CATCH_ALL_RAMP'];
// Each key's accepted values. OUTREACH_CATCH_ALL is the one word-valued key: only the catch-all opt-in's own two words
// (recipient-policy.mjs setCatchAllPolicy), which never widens any other recipient rule and closes by itself after a bounce.
const REPO_VALUE={OUTREACH_CATCH_ALL_RAMP:/^[01]$/,OUTREACH_CATCH_ALL:/^(?:published|off)$/,OUTREACH_CATCH_ALL_DAILY:/^(?:[1-9]|10)$/};
export function repoSettings(env,dashboard={}){
  let f=null;try{f=JSON.parse(env.LINKFORGE_REPO_SETTINGS||'null')}catch{return {}}
  const setAt=Date.parse(f?.set_at||''),saved=Date.parse(dashboard?.SETTINGS_SAVED_AT||'');
  if(!f||typeof f.settings!=='object'||!Number.isFinite(setAt)||Number.isFinite(saved)&&saved>setAt)return {};
  return Object.fromEntries(REPO_SETTINGS.map(k=>[k,String(f.settings?.[k]??'').trim()]).filter(([k,v])=>(REPO_VALUE[k]||/^\d{1,3}$/).test(v)));
}
/**
 * Saving a Verifalia login is the opt-in: in free-credits-only mode verification cannot cost money, so it starts at 25
 * checks/day (the Verifalia free plan's daily credits) unless the owner said otherwise: a YES or NO saved in ⚙ Settings or set
 * as the EMAIL_VERIFICATION_ENABLED variable decides (YES without a daily limit: 25), and a daily limit set on its own decides
 * too (0 = verification, and so sending, off). Only when neither is set does the default apply; an empty value is unset
 * (R2E2E-1: the setup script's "0 = off" writes these variables). With VERIFALIA_ALLOW_PAID=YES there is no default at all.
 */
export function verifierDefaults(env){
  if(!(env.VERIFALIA_USERNAME&&env.VERIFALIA_PASSWORD)||env.VERIFALIA_ALLOW_PAID==='YES')return env;
  const flag=String(env.EMAIL_VERIFICATION_ENABLED??'').trim().toUpperCase(),limit=String(env.EMAIL_VERIFY_DAILY_LIMIT??'').trim();
  if(flag==='NO')return {...env,EMAIL_VERIFICATION_ENABLED:'NO'};
  if(flag==='YES')return {...env,EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:limit||'25'};
  if(limit)return {...env,EMAIL_VERIFICATION_ENABLED:Number(limit)>0?'YES':'NO'};
  return {...env,EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25'};
}
/**
 * Per-site sender names, so a pitch for one site is never signed with another site's name.
 * Accepts a JSON object or one "domain = Name" (or "domain: Name") pair per line; unknown or empty values are ignored.
 */
export function parseSenderNames(value){
  const out={},put=(d,n)=>{d=String(d||'').trim().toLowerCase().replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/\/.*$/,'');n=String(n||'').trim().slice(0,80);if(/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)&&n)out[d]=n};
  const text=String(value||'').trim();if(!text)return out;
  try{const j=JSON.parse(text);if(j&&typeof j==='object'&&!Array.isArray(j)){for(const [d,n] of Object.entries(j))if(typeof n==='string')put(d,n);return out}}catch{}
  for(const line of text.split(/\r?\n|;/)){const m=line.replace(/^\s*https?:\/\//i,'').match(/^\s*([^=:]+?)\s*[=:]\s*(.+?)\s*$/);if(m)put(m[1],m[2])}
  return out;
}
/**
 * The cycle's configuration. Where each value comes from, highest precedence first:
 *  1. OUTREACH_HOLD=YES (repository variable): the workflow forces OUTREACH_MODE=off in LINKFORGE_SETTINGS before this
 *     runs. It is the emergency brake and wins over everything below.
 *  1b. autopilot-settings.json (committed): only REPO_SETTINGS, whole numbers, until a dashboard save after its set_at (repoSettings).
 *  2. Dashboard ⚙ Settings: the LINKFORGE_SETTINGS secret (JSON), only the keys in DASHBOARD_SETTINGS. Once saved there, a
 *     repository variable of the same name is ignored. Credentials, spend caps (DATAFORSEO_*_USD, WEBCLAW_MONTHLY_CREDITS,
 *     BRAVE_MONTHLY_REQUESTS), paid verification (VERIFALIA_ALLOW_PAID) and the AUTOPILOT_* knobs can never come from it.
 *  3. Repository secrets and variables, as the workflow's "Run Autopilot cycle" step passes them. A value the workflow does
 *     not pass has no effect, however it is set in GitHub.
 *  4. The defaults below. An empty or unreadable value falls back to its default; every number is clamped to its range.
 * Verification: saving a Verifalia login is the opt-in, at 25 checks a day unless a limit was set (verifierDefaults).
 * Sizes and pacing that only tests ever changed (cycle minutes, crawl and query volumes, SERP depth, send windows) are
 * fixed here and no longer read from the environment: the cycle must fit the job's 35-minute timeout with the guard and
 * the hand-over to the publish job after it, and sending always waits for the recipient's business hours.
 */
/** The vault keys: `dataKey` seals (and opens); `dataKeyPrevious` only opens a vault not yet re-sealed with LINKFORGE_DATA_KEY_NEXT. */
export function dataKeys(env={}){
  // Used exactly as saved (a vault sealed with a key that ends in a newline opens only with that newline).
  const cur=env.LINKFORGE_DATA_KEY||'',next=env.LINKFORGE_DATA_KEY_NEXT||'';
  if(String(next).trim().length<16)return {dataKey:cur,dataKeyPrevious:''};
  return {dataKey:next,dataKeyPrevious:cur&&cur!==next?cur:''};
}
export function loadConfig(env=process.env,argv=process.argv){
  let dash={};try{dash=JSON.parse(env.LINKFORGE_SETTINGS||'{}')}catch{}
  const fromRepo=Object.keys(repoSettings(env,dash)); // published (names only), so the dashboard can say where a value came from
  env=verifierDefaults(withDashboardSettings(env));
  // A whole number in [min,max], or the default when empty or unreadable; an amount is any number from `min` up.
  const int=(v,d,min,max)=>Math.max(min,Math.min(max,Math.floor(num(v,d)))),amount=(v,d,min=0)=>Math.max(min,num(v,d));
  const gmail=!!(env.GMAIL_ADDRESS&&env.GMAIL_APP_PASSWORD);
  const dryRun=argv.includes('--dry-run')||env.AUTOPILOT_DRY_RUN==='1';
  // A dry run is offline for paid services by default (Dec 2026 audit): its vault is never saved, so any spend would be missing
  // from the cost ledger later cycles cap against. DataForSEO gets a zero cap (its free account check still runs), Brave and the
  // AI writers are off (pitches come from the template). DRY_RUN_PAID=YES is the explicit opt-in to paid searches, within the caps.
  const paidOff=dryRun&&env.DRY_RUN_PAID!=='YES';
  const mode=['off','draft','send'].includes(env.OUTREACH_MODE)?env.OUTREACH_MODE:gmail?'draft':'off';
  return {
    dryRun,fromRepo,
    // crawl: the page-fetch budget per site and per cycle (crawl.mjs CRAWL_BUDGET). maxUrlsPerSite is no longer read: the crawl
    // rotates through every sitemap URL instead of keeping the newest 300 (CC-1).
    minutes:22,crawl:CRAWL_BUDGET,maxUrlsPerSite:300,assetsPerSite:3,queriesPerAsset:3,maxNewProspects:60,
    // LINKFORGE_DATA_KEY_NEXT ("New key, keep my data" in the dashboard) is the key the vault is sealed with from now on;
    // LINKFORGE_DATA_KEY then only opens a vault still sealed with it, once, and the run re-seals it with the new key.
    ...dataKeys(env),vaultResetAt:env.LINKFORGE_VAULT_RESET_AT||'',
    dfs:{login:env.DATAFORSEO_LOGIN||'',password:env.DATAFORSEO_PASSWORD||'',dailyUsd:paidOff?0:amount(env.DATAFORSEO_DAILY_USD,0.5),monthlyUsd:paidOff?0:amount(env.DATAFORSEO_MONTHLY_USD,10)},
    outreach:{mode,gmail,fromAddress:env.GMAIL_ADDRESS||(dryRun?'dry-run@linkforge.invalid':''),senderName:env.SENDER_NAME||'',postalAddress:String(env.SENDER_POSTAL_ADDRESS||'').trim(),senderNames:parseSenderNames(env.SENDER_NAMES),
      // Replies: 'draft' (default) saves an answer in Gmail Drafts for the owner; 'send' may auto-answer only unconditional replies; 'off' does neither.
      // Autonomous by default (owner decision, Dec 2026): answers go out by themselves under every recipient gate; any answer that
      // fails a gate is a Gmail draft, verified each cycle to really be there. REPLY_MODE=draft keeps every answer for the owner.
      replyMode:['off','draft','send'].includes(env.REPLY_MODE)?env.REPLY_MODE:'send',
      // DE/AT/CH recipients need prior consent for unsolicited business email: held unless the owner opts in.
      allowDach:env.OUTREACH_DACH==='YES',
      // The List-Unsubscribe header marks mail as bulk (Gmail's Promotions signal): off for 1-to-1 outreach unless asked for.
      // Every email still says, in plain words, that one reply stops all further email (that opt-out is never removed).
      listUnsubscribe:env.LIST_UNSUBSCRIBE_HEADER==='on',
      // Saturday morning (recipient's local time) is a send window too: solo bloggers read mail then. 'NO' turns it off.
      saturday:env.SATURDAY_SENDS!=='NO',
      // At most 100 a day: every email needs its own mailbox check, and checks stop at 100 a day (EMAIL_VERIFY_DAILY_LIMIT).
      // A follow-up goes out FOLLOWUP_DAYS after the first email and never more than FOLLOWUP_MAX_DAYS after it (default 21;
      // at least a week after it falls due, outreach.mjs followupMaxDays; at most 90, the publisher's contact window).
      dailyLimit:int(env.OUTREACH_DAILY_LIMIT,12,0,100),followupDays:int(env.FOLLOWUP_DAYS,6,2,30),followupMaxDays:int(env.FOLLOWUP_MAX_DAYS,21,1,90),sendWindow:true,gapMs:()=>15000+Math.floor(Math.random()*30000)},
    // Webclaw, the preferred search: credits in any UTC month and in any 31 days in a row (a plan's credits run per billing month,
    // from the subscription date, and every billing month lies inside some 31 days), counted at 10 a search. The default is 80%
    // of the smallest paid plan (Starter, 5,000 credits a month on the pricing page); 500000 is the largest plan (Scale); under
    // 10 turns Webclaw off. Never from ⚙ Settings.
    webclaw:{apiKey:env.WEBCLAW_API_KEY||'',monthlyCredits:int(env.WEBCLAW_MONTHLY_CREDITS,4000,0,500000)},
    brave:{apiKey:paidOff?'':env.BRAVE_SEARCH_API_KEY||'',monthlyRequests:int(env.BRAVE_MONTHLY_REQUESTS,900,0,Infinity)},neighborPages:int(env.AUTOPILOT_NEIGHBOR_PAGES,12,0,40),
    paidOff,
    claude:{apiKey:paidOff?'':env.ANTHROPIC_API_KEY||'',model:env.LINKFORGE_CLAUDE_MODEL||'claude-opus-5-5',
      providers:paidOff?[]:aiProviders(env)},
    // Contact-form-only publishers: messages prepared per day for the owner to paste (never submitted automatically). 0 = off.
    // `backlog`: at most this many wait unpasted at once (FORM_QUEUE_BACKLOG, default twice the daily number), since each one
    // retires its publisher for 90 days.
    // backlogSet: whether FORM_QUEUE_BACKLOG was given, or is the default derived from the daily number (R1UX-6).
    forms:{...formsConfig(env),backlogSet:String(env.FORM_QUEUE_BACKLOG??'').trim()!==''&&Number.isFinite(Number(env.FORM_QUEUE_BACKLOG))},
    linkGapCalls:int(env.AUTOPILOT_LINKGAP_CALLS,2,0,4),deadGapCalls:int(env.AUTOPILOT_DEADGAP_CALLS,1,0,4),secondLook:int(env.AUTOPILOT_SECOND_LOOK,60,0,200),
    // maxQueries null: the search volume tunes itself (health.mjs autotune).
    gsc:!!env.GSC_SERVICE_ACCOUNT_JSON,bing:!!env.BING_WEBMASTER_API_KEY,preverifyMax:int(env.AUTOPILOT_PREVERIFY,10,0,50),serpDepth:50,maxQueries:null,
    verifier:{providers:[...(env.VERIFALIA_USERNAME&&env.VERIFALIA_PASSWORD?['verifalia']:[]),...(env.HUNTER_API_KEY&&env.HUNTER_API_KEY!=='test-api-key'?['hunter']:[])],
      enabled:env.EMAIL_VERIFICATION_ENABLED==='YES',dailyLimit:int(env.EMAIL_VERIFY_DAILY_LIMIT,0,0,100),
      // Hunter has its own budget (default 0 = never used): a second opinion, never a shared counter with Verifalia.
      hunterDailyLimit:int(env.HUNTER_DAILY_LIMIT,0,0,50)},
  };
}
/** Automatic sending (OUTREACH_MODE=send) without the CAN-SPAM postal address: nothing is sent until it is set. */
/** The Sent-folder reconciliation ran and completed this cycle: the only state that allows automatic delivery. */
export const sentCheckPassed=st=>st?.ok===true;
export const postalAddressMissing=cfg=>cfg?.outreach?.mode==='send'&&!String(cfg.outreach.postalAddress||'').trim();
export const POSTAL_WHY='SENDER_POSTAL_ADDRESS not set: automatic sending is paused until a postal address is in ⚙ Settings (CAN-SPAM)';
const verifierReady=cfg=>cfg.verifier.providers.length>0&&cfg.verifier.enabled&&cfg.verifier.dailyLimit>0;

/**
 * The settings the engine runs with, for the public summary: flags, fixed modes and numbers only, never a name or an address.
 * Identity fields say only whether they are set (self-diagnosis flags a missing one). The numbers let Settings on any device
 * show and keep the live value, so a change made from another device never resets the others (DASH-5).
 */
/**
 * Effective send readiness (Dec 2026 audit): the configured OUTREACH_MODE says what the owner asked for; this says whether a
 * first pitch could actually go out this cycle and, if not, every reason (codes and fixes only: no address, no secret).
 * effective: 'sending' (automatic sends allowed), 'drafts' (draft mode), 'off', or 'blocked' (send mode with a blocker).
 */
/**
 * Deliverability over the last `days` days of first pitches and follow-ups actually sent (not drafts): hard bounces per send.
 * Opt-outs are honoured (suppressed) but are not a deliverability failure, so they never brake sending here.
 * {sent, bounced, rate|null, brake}: brake when at least `minSent` sends and the bounce rate is above `maxRate` (5%: past it,
 * mailbox providers start treating the sender as careless with its list).
 */
export const DELIVERABILITY={days:30,minSent:20,maxRate:0.05};
export function deliverability(state,{now=Date.now(),days=DELIVERABILITY.days,minSent=DELIVERABILITY.minSent,maxRate=DELIVERABILITY.maxRate}={}){
  const from=now-days*864e5,t=x=>Date.parse(x?.at||'');let sent=0,bounced=0;
  for(const p of Object.values(state?.prospects||{}))for(const h of Array.isArray(p?.history)?p.history:[]){
    if(!(t(h)>=from))continue;
    if((h.type==='initial'||h.type==='followup')&&h.mode!=='draft')sent++;else if(h.type==='bounce')bounced++}
  const rate=sent?Math.round(1000*bounced/sent)/1000:null;
  return {days,sent,bounced,rate,brake:sent>=minSent&&rate>maxRate};
}
/**
 * The send gate (fail closed): every condition that must hold before any automatic pitch, follow-up or answer goes out, with the
 * evidence for each (`gates`, in the order checked: pass, fail or unknown) and the blockers with their fix. Identity (sender name,
 * postal address), permission (Gmail connected, owner hold), safety (vault open so suppression and history are loaded, Sent
 * folder reconciled, no unfinished stage, no pending rebuild), verification (an inbox verifier) and deliverability (bounce rate).
 * Jurisdiction and consent are enforced per recipient (recipient-policy.mjs: DACH, role inboxes, suppression), so they are
 * reported here as the per-recipient rule they are, never as a global pass.
 */
export {assessReadiness as sendReadiness};
function assessReadiness({mode,dryRun=false,vaultOk=true,gmailOk=false,senderName=true,postalMissing=false,noVerifier=false,hold=false,sentUnknown=false,unsettled=0,rebuildRequired=false,delivery=null,permissions=null}){
  const b=[],add=(code,fix)=>b.push({code,fix});
  if(dryRun)add('dry_run','A dry run never sends.');
  if(!vaultOk)add('vault_locked','The vault did not open: check LINKFORGE_DATA_KEY.');
  if(!gmailOk)add('gmail_unavailable','Connect Gmail (GMAIL_ADDRESS and an app password) and check the connection.');
  if(mode==='send'&&postalMissing)add('postal_address_missing','Add your real postal address (SENDER_POSTAL_ADDRESS) in ⚙ Settings: CAN-SPAM requires one in every commercial email.');
  if(!senderName)add('sender_name_missing','Set SENDER_NAME in ⚙ Settings.');
  if(mode==='send'&&noVerifier)add('verifier_missing','Save a Verifalia login (free plan) and a verification daily limit.');
  if(hold)add('outreach_hold','OUTREACH_HOLD=YES (or every site paused) stops sending until it is lifted.');
  if(sentUnknown)add('sent_check_incomplete','The Gmail Sent folder could not be fully read this cycle: nothing is sent until it is (duplicate guard).');
  if(unsettled>0)add('stage_unsettled','A stopped stage had not finished: sending waits for the next cycle.');
  if(rebuildRequired)add('rebuild_required','The send history must be rebuilt from the mailbox first (runs automatically).');
  if(delivery?.brake)add('bounce_rate_high',`${Math.round(1000*delivery.rate)/10}% of the last ${delivery.days} days' sends bounced (${delivery.bounced} of ${delivery.sent}; the limit is ${DELIVERABILITY.maxRate*100}%): sending pauses until it falls. Review the inbox checks (Verifalia) and the held prospects.`);
  if(mode==='send'&&permissions&&permissions.approved===0)add('recipient_permission_required','Review exact recipient permission in Acquire. A public address or successful mailbox check is not permission.');
  const effective=mode==='off'?'off':b.length?'blocked':mode==='draft'?'drafts':'sending';
  const has=c=>b.some(x=>x.code===c),st=(fail,unknown=false)=>fail?'fail':unknown?'unknown':'pass';
  const gates=[
    {key:'identity',state:st(has('sender_name_missing')||has('postal_address_missing')),evidence:'sender name and postal address set'},
    {key:'permission',state:st(has('gmail_unavailable')||has('outreach_hold')||has('dry_run')),evidence:'Gmail connected, no owner hold, not a dry run'},
    {key:'suppression',state:st(has('vault_locked')),evidence:'vault open: opt-outs, bounces and owner skips loaded'},
    {key:'duplicate_guard',state:st(has('sent_check_incomplete')||has('stage_unsettled')||has('rebuild_required')),evidence:'Gmail Sent folder reconciled this cycle'},
    {key:'verification',state:mode==='send'?st(has('verifier_missing')):'pass',evidence:'inbox verifier configured for automatic sends'},
    {key:'deliverability',state:delivery?st(delivery.brake,delivery.sent<DELIVERABILITY.minSent):'unknown',evidence:delivery?`${delivery.bounced} bounces in ${delivery.sent} sends, last ${delivery.days} days`:'not measured'},
    {key:'jurisdiction_consent',state:'per_recipient',evidence:permissions?`${permissions.approved} current scoped owner attestations; every recipient is still checked before delivery`:'checked for every recipient before sending (recipient policy)'}];
  return {configured_mode:mode,effective,blockers:b,gates,...(delivery?{deliverability:delivery}:{}),...(permissions?{permissions}:{})};
}
export function senderSummary(cfg,{hold=false,configuredMode=null}={}){
  const o=cfg.outreach;
  return {sender_name:!!o.senderName,postal_address:!!o.postalAddress,per_site_names:Object.keys(o.senderNames||{}).length,reply_mode:o.replyMode,allow_dach:o.allowDach,catch_all:catchAllPolicy().mode,catch_all_daily:catchAllPolicy().daily,
    list_unsubscribe:o.listUnsubscribe,saturday:o.saturday,form_queue_daily:cfg.forms.daily,form_queue_backlog:cfg.forms.backlog,
    // The configured values next to the effective ones (R1UX-6), so Settings never saves what the engine only derived: the outreach
    // mode the owner chose (OUTREACH_HOLD forces the effective one, capabilities.outreach_mode, to off) and whether the backlog
    // was set or is twice the daily number.
    outreach_mode:['off','draft','send'].includes(configuredMode)?configuredMode:o.mode,...(hold?{hold:true}:{}),form_queue_backlog_set:cfg.forms.backlogSet!==false,
    outreach_daily_limit:Math.max(0,Math.floor(Number(o.dailyLimit)||0)),...(cfg.fromRepo?.length?{from_repo:cfg.fromRepo}:{})};
}
/**
 * The outreach mode the owner configured, before the OUTREACH_HOLD brake: the workflow keeps the saved Settings value in
 * LINKFORGE_HELD_OUTREACH_MODE when it forces the mode off; else the repository variable; else the default (drafts with Gmail).
 */
export function configuredOutreachMode(env={}){
  const ok=m=>['off','draft','send'].includes(m);
  if(env.OUTREACH_HOLD!=='YES')return ok(withDashboardSettings(env).OUTREACH_MODE)?withDashboardSettings(env).OUTREACH_MODE:(env.GMAIL_ADDRESS&&env.GMAIL_APP_PASSWORD?'draft':'off');
  return ok(env.LINKFORGE_HELD_OUTREACH_MODE)?env.LINKFORGE_HELD_OUTREACH_MODE:ok(env.OUTREACH_MODE)?env.OUTREACH_MODE:env.GMAIL_ADDRESS&&env.GMAIL_APP_PASSWORD?'draft':'off';
}
/**
 * Backlinks for the public summary (SEC-1, counts only): links won after outreach and pages that already linked to us, in all
 * and per site of ours. No publisher, page, title, anchor or target: those stay in the vault.
 * Per publisher (outreach.mjs backlinkOf, v8 W2-A): won and already_linking count live and missing links, lost and missing are
 * counted apart, monitored = re-read within 35 days. by_site credits the site of ours the link points to (else the pitched site).
 * With the backlink ledger in the vault (v8 BL-5/7, one record per link): live links by rel, live referring domains, lost and
 * recovered in the last 30 days, degraded (a rel, noindex, canonical, placement or target change), unverifiable, verified in
 * 14 days and live links whose page of ours is broken; by_site adds live and lost. Never split by origin.
 */
/**
 * Dec 2026 audit: "degraded" mixes problems on the publisher's page with problems of the link itself. Counted per flag (a link can
 * carry several, so these do not add up to `degraded`): source page noindexed or canonicalized elsewhere (the page carrying the
 * link), the link's rel turned nofollow/sponsored/ugc or it moved to boilerplate, or it now points at another page of ours.
 */
export const DEGRADED_FLAGS=['noindexed','canonicalized','rel_degraded','moved_to_boilerplate','target_changed'];
export function degradedByFlag(live){
  const out=Object.fromEntries(DEGRADED_FLAGS.map(k=>[k,0]));
  for(const e of live||[])for(const f of Array.isArray(e?.flags)?e.flags:[])if(f in out)out[f]++;
  return out;
}
export function backlinkCounts(state,sites=SITES){
  const own=(sites||[]).map(s=>s?.domain).filter(Boolean),ours=new Set(own),by_site={};let won=0,already=0,lost=0,missing=0,monitored=0;
  const siteOf=u=>{try{const h=new URL(u).hostname.toLowerCase().replace(/^www\./,'');return own.filter(d=>h===d||h.endsWith('.'+d)).sort((a,b)=>b.length-a.length)[0]||''}catch{return ''}};
  const row=d=>by_site[d]??={won:0,already_linking:0};
  for(const p of Object.values(state?.prospects||{})){const b=backlinkOf(p);if(!b)continue;
    if(b.state==='lost'){lost++;continue}
    if(b.state==='missing')missing++;if(ageDays(b.checked_at)<=35)monitored++;
    const k=b.kind==='won'?'won':'already_linking';if(k==='won')won++;else already++;
    const site=siteOf(k==='won'?p.won?.target:p.existing_link?.url)||(ours.has(p.site)?p.site:'');
    if(site)row(site)[k]++;
  }
  const out={won,already_linking:already,by_site,lost,missing,monitored},L=state?.backlinks;
  if(!L||typeof L!=='object'||Array.isArray(L))return out;
  const c=ledgerCounts(L),now=Date.now(),recent=t=>now-Date.parse(t||'')<=30*864e5,live=Object.values(L).filter(e=>e?.state==='live');
  // Units (Dec 2026 reconciliation): every count here is of link records unless named *_domains or *_pages. A link whose page is
  // canonicalized elsewhere but whose canonical page carries the same link is consolidated, not degraded.
  const weak=live.filter(e=>Array.isArray(e.flags)&&e.flags.some(f=>f!=='canonicalized'||!consolidated(e)));
  const dom=e=>String(e.source_domain||'').replace(/^www\./,'').toLowerCase(),page=u=>String(u||'').replace(/^https?:\/\/(?:www\.)?/i,'').replace(/[?#].*$/,'').replace(/\/$/,'').toLowerCase();
  const tgt=e=>page(e.current_target||e.target_url);
  for(const [d,x] of Object.entries(c.by_site))if(ours.has(d))Object.assign(row(d),{live:x.live,lost:x.lost});
  for(const r of Object.values(by_site))if(r.live===undefined)Object.assign(r,{live:0,lost:0});
  return {...out,live:c.live,live_follow:c.followed,live_nofollow:live.filter(e=>e.nofollow||e.sponsored||e.ugc).length,
    referring_domains_live:new Set(live.map(e=>String(e.source_domain||'').replace(/^www\./,'')).filter(Boolean)).size,
    lost_30d:Object.values(L).filter(e=>e?.state==='lost'&&recent(e.lost_at)).length,recovered_30d:Object.values(L).filter(e=>e?.recovered_at&&recent(e.recovered_at)).length,
    degraded:weak.length,degraded_by_flag:degradedByFlag(weak),degraded_domains:new Set(weak.map(dom).filter(Boolean)).size,canonical_consolidated:live.filter(consolidated).length,
    broken_target_pages:new Set(live.filter(e=>TARGET_FAILURE_SET.has(e.target_issue)).map(tgt)).size,redirected_target_pages:new Set(live.filter(e=>e.target_issue==='redirect_ok'||e.target_issue==='redirect_review').map(tgt)).size,unverifiable:c.unverifiable,verified_14d:c.verified_14d,broken_targets:c.broken_targets,redirected_targets:c.redirected_targets};
}

/** Links the ledger confirmed lost in the last 7 days, by reason (counts only; BL-7's backlinks_lost alert). */
export function lostSignal(ledger,now=new Date()){
  const out={lost_7d:0,page_gone:0,link_removed:0,redirected:0};
  for(const e of Object.values(ledger&&typeof ledger==='object'?ledger:{}))if(e?.state==='lost'&&now-Date.parse(e.lost_at||'')<=7*864e5){out.lost_7d++;if(e.lost_reason in out)out[e.lost_reason]++}
  return out;
}
// Search Console errors that are a verdict on the key or its project; any other code is an outage the next cycle retries.
const GSC_REFUSED=new Set(['oauth_rejected','invalid_key','api_disabled','no_permission']);
// F4: of those, only these say the key itself is wrong (connection 'rejected': the dashboard asks for the key again). An API
// switched off or a missing permission is fixed in Google, not in the key: connection 'error' with its code (and its own alert).
const GSC_KEY_REFUSED=new Set(['oauth_rejected','invalid_key']);
/**
 * The setup rows. `searchConsole` and `bing` are this cycle's capabilities (CC-5 / GA-2): a row is done only when the service
 * works, not when a key is saved, and its text says how far it reaches. Without them (old callers) a saved key counts.
 */
export function setupChecklist(cfg,{searchConsole=null,bing=null,analytics=null}={}){
  const sc=searchConsole,scOf=sc?.connected?sc.properties+(sc.sites_without_access?.length||0):0;
  const gaNote=!analytics?.key?'':analytics.connected?` · Google Analytics: ${analytics.sites_tracking} site${analytics.sites_tracking===1?'':'s'} tracked`:analytics.error?` · Google Analytics not connected (${analytics.error})`:'';
  const scNote=(!sc||!sc.key?'':sc.connected?` · connected: ${sc.properties} of ${scOf} properties`:` · not connected (${sc.error||'unchecked'})`)+gaNote;
  const bOf=bing?(bing.sites_ok||0)+(bing.missing?.length||0)+(bing.unreachable?.length||0):0;
  const bNote=!bing||!bing.key?'':{connected:` · connected: ${bing.sites_ok} of ${bOf} sites`,partial:` · connected: ${bing.sites_ok} of ${bOf} sites`,
    unchecked:' · not checked yet (the next quota read checks it)',rejected:' · refused for every site (key wrong or no site verified)',unreachable:' · Bing unreachable this cycle'}[bing.status]||'';
  const items=[
    {key:'LINKFORGE_DATA_KEY',label:'Private vault key',done:!!cfg.dataKey,unlocks:'Stores prospects, contacts and outreach history encrypted in the repo',required:true},
    {key:'DATAFORSEO_LOGIN + DATAFORSEO_PASSWORD',label:'DataForSEO API',done:!!(cfg.dfs.login&&cfg.dfs.password),unlocks:'Finds link prospects in Google and estimates page traffic',required:true},
    {key:'GMAIL_ADDRESS + GMAIL_APP_PASSWORD',label:'Gmail app password',done:cfg.outreach.gmail,unlocks:'Writes pitches into Gmail Drafts, reads replies, detects bounces',required:true},
    {key:'SENDER_NAME',label:'Sender name',done:!!cfg.outreach.senderName,unlocks:'Signs every pitch with your real name (one person, not a site name; per-site names go in SENDER_NAMES)',required:true},
    {key:'SENDER_POSTAL_ADDRESS',label:'Postal address in the email footer',done:!!cfg.outreach.postalAddress,unlocks:'Required for automatic sending: CAN-SPAM wants a valid postal address in every commercial email (a P.O. box or a registered mailbox service works). Without it nothing is sent automatically',required:cfg.outreach.mode==='send'},
    {key:'VERIFALIA_USERNAME + VERIFALIA_PASSWORD + EMAIL_VERIFY_DAILY_LIMIT',label:'Mailbox verifier (needed to send)',done:verifierReady(cfg),unlocks:'Proves each editor inbox exists before any email goes out, so nothing bounces. Verifalia free plan: 25 credits every day, free credits only (Hunter key optional as fallback)',required:false},
    {key:'OUTREACH_MODE = send',label:'Hands-free sending',done:cfg.outreach.mode==='send',unlocks:'Sends pitches and one follow-up automatically (warm-up ramp, daily cap)',required:false},
    {key:'ANTHROPIC_API_KEY',label:'Claude pitch writer',done:!!cfg.claude.apiKey,unlocks:'Writes a unique, page-specific email for every prospect',required:false},
    {key:'Cloudflare Workers AI (built in), or GROQ_API_KEY / GEMINI_API_KEY',label:'Free AI pitch writer',done:cfg.claude.providers.length>0,unlocks:'Writes a page-specific email for every prospect at no cost when no Anthropic key is set (templates otherwise)',required:false},
    {key:'GSC_SERVICE_ACCOUNT_JSON',label:'Search Console',done:sc?!!(sc.key&&sc.connected):cfg.gsc,unlocks:'Real index status of every important page, clicks/impressions tracking, striking-distance targeting'+scNote,required:false},
    {key:'WEBCLAW_API_KEY',label:'Webclaw search (preferred)',done:!!cfg.webclaw.apiKey,unlocks:'Runs prospect searches first from your Webclaw plan\'s monthly credits, with real result links (DataForSEO and Brave only when it has no credit left), within WEBCLAW_MONTHLY_CREDITS a month (default 4,000, counted at 10 a search), paced per day',required:false},
    // Brave is the last fallback: its row is hidden once a Webclaw key is saved, unless a Brave key is saved too.
    ...(!cfg.webclaw.apiKey||cfg.brave.apiKey?[{key:'BRAVE_SEARCH_API_KEY',label:'Brave Search (fallback search)',done:!!cfg.brave.apiKey,unlocks:'Last fallback search when neither Webclaw nor DataForSEO can run one (monthly request cap, default 900)',required:false}]:[]),
    {key:'BING_WEBMASTER_API_KEY',label:'Bing Webmaster API',done:bing?['connected','partial'].includes(bing.status):cfg.bing,unlocks:'Daily submission of new, changed and non-indexed pages to Bing (also feeds Copilot, DuckDuckGo and ChatGPT search)'+bNote,required:false},
  ];
  return items;
}

/** Pick assets to promote this run: top per site, rotating toward assets with the fewest prospects. */
export function chooseAssets(ranked,state,{perSite=3,minLinkability=50,sites=null}={}){
  const counts=new Map();for(const p of Object.values(state.prospects||{}))counts.set(p.asset_url,(counts.get(p.asset_url)||0)+(p.status==='rejected'?0:1));
  // With sites given, skip assets whose searches are all on cooldown and rotate deeper into the ranking
  // (otherwise the same top pages are chosen forever and prospecting stalls at 0 queries).
  const siteBy=sites&&new Map(sites.map(x=>[x.domain,x]));
  const bySite=new Map();
  for(const a of ranked){if(a.linkability<minLinkability)continue;if(siteBy&&!freshQueryCount(a,siteBy.get(a.site),state))continue;
    const l=bySite.get(a.site)||[];if(l.length<perSite*(siteBy?4:2))l.push(a);bySite.set(a.site,l)}
  // Verified editorial outcomes can adjust allocation; replies alone never do. Deep queues still reduce allocation.
  const learned=assetStats(state);
  const value=a=>{const lift=learned.get(a.url)?.acquisition_lift??1,queued=counts.get(a.url)||0;return a.demand_basis?acquisitionValue(a,{lift,queued}).score:lift/(1+queued/10)};
  const out=[];
  for(const list of bySite.values())out.push(...list.sort((x,y)=>value(y)-value(x)||y.promotion-x.promotion).slice(0,perSite));
  return out.sort((a,b)=>b.promotion-a.promotion);
}

/**
 * From 2026-11-06 Google SERPs arrived with every result wrapped as google.com/goto, so all of them were
 * dropped as "google.com" while each query was still stamped as used (45-day cooldown), novelty learning
 * recorded zero new sites, and self-tuning cut searches to the minimum. Undo that once: reopen the queries,
 * forget the poisoned novelty data and restore the normal search volume.
 */
export const SERP_OUTAGE_FROM=Date.parse('2026-11-05T19:00:00Z');
export function repairSerpOutage(state){
  state.migrations??={};
  if(state.migrations.serp_goto_2026_11)return null;
  let reopened=0;
  for(const [k,t] of Object.entries(state.queries||{}))if(Date.parse(t)>=SERP_OUTAGE_FROM&&!k.includes('|linkgap:')&&!k.includes('|deadgap:')){delete state.queries[k];reopened++}
  for(const [k,t] of Object.entries(state.mentions_at||{}))if(Date.parse(t)>=SERP_OUTAGE_FROM)delete state.mentions_at[k];
  state.fp_novelty={};
  if(state.tuning)state.tuning.max_queries=TUNING.start;
  state.migrations.serp_goto_2026_11=NOW();
  return {queries_reopened:reopened};
}

/** The URL resolver learned to ignore appended site names and to ask WordPress search: retry domains it gave up on. */
export function retryUnresolved(state){
  state.migrations??={};if(state.migrations.resolver_v2)return null;
  const n=Object.keys(state.unresolved||{}).length;state.unresolved={};state.migrations.resolver_v2=NOW();
  return {domains_retried:n};
}

/** Link-gap pulls are now filtered at the source, so paging positions from the old, mostly unusable result sets are void. */
export function resetLinkGapPaging(state){
  state.migrations??={};if(state.migrations.linkgap_filter_v2)return null;
  const n=Object.keys(state.linkgap||{}).length;state.linkgap={};state.migrations.linkgap_filter_v2=NOW();
  return {targets_reopened:n};
}

/** Lookups parked for 7 days on 2026-11-26 were parked by an empty balance, not by a missing subscription: reopen them. */
export function unparkAfterFundsOutage(state){
  state.migrations??={};if(state.migrations.dfs_park_v2)return null;
  const kinds=Object.keys(state.dfs_blocked||{});state.dfs_blocked={};state.migrations.dfs_park_v2=NOW();
  return kinds.length?{reopened:kinds}:null;
}

/**
 * Rejected prospects are deleted 7 days after they were found. Nothing reads them: deduplication lives in
 * state.domains and state.domain_rejections (both kept, so a rejected publisher is never re-evaluated early), and at
 * 60 days they made the vault grow ~0.5 MB a day toward Cloudflare's 25 MiB per-file limit. A record that ever
 * emailed or heard from someone is kept whatever its status.
 */
export const REJECTED_KEEP_DAYS=7;
export function prune(state,{rejectedDays=REJECTED_KEEP_DAYS}={}){
  let rejected=0;state.domains??={};
  for(const [id,p] of Object.entries(state.prospects||{})){
    if(p?.status!=='rejected'||!(ageDays(p.found_at)>rejectedDays)||(p.history||[]).some(h=>['initial','followup','reply','bounce','delivery_delay'].includes(h?.type)))continue;
    const key=`${p.site}|${p.domain}`;
    if(p.site&&p.domain){state.domains[key]??=id; // dedup must survive the record, and so must its expiry date (prospect.mjs)
      if(state.domains[key]===id&&!state.domain_rejections?.[key])noteRejection(state,p,p.found_at||NOW())}
    delete state.prospects[id];rejected++;
  }
  state.ledger=(state.ledger||[]).filter(x=>ageDays(x.at)<400);
  if(state.backlinks&&typeof state.backlinks==='object')pruneLedger(state.backlinks); // links lost more than 400 days ago (BL-5)
  for(const [k,t] of Object.entries(state.seen_replies||{}))if(ageDays(t)>60)delete state.seen_replies[k];
  pruneRestoredSends(state);
  return {rejected};
}

/**
 * Seals the vault for writing: once before self-diagnosis (so this cycle's size is published and checked against
 * Cloudflare's 25 MiB per-file limit), and again at write time only if something changed the state in between.
 */
/** The vault format to write: 'v3' (chunked, LINKFORGE_VAULT_FORMAT=v3) or the default v2. Every format is always read. */
export const vaultWriteVersion=env=>String(env?.LINKFORGE_VAULT_FORMAT||'').trim().toLowerCase()==='v3'?3:2;
/** `reuse`: the salt and iterations of a v3 vault this run opened with the same key, so unchanged chunks keep their bytes. */
export function vaultSealer(state,key,{version=2,reuse=null}={}){
  let from=null,out=null;
  return {async seal(){const json=JSON.stringify(state);if(json!==from){const box=await sealJson(json,key,{version,reuse:version===3?reuse:null}),text=vaultText(box);from=json;out={box,text,bytes:Buffer.byteLength(text)}}return out}};
}

export function funnel(state){
  const ps=Object.values(state.prospects||{}),by=s=>ps.filter(p=>s.includes(p.status)).length;
  const contacted=ps.filter(p=>(p.history||[]).some(h=>h.type==='initial')).length,outcomes=ps.map(replyOutcome); // a fee request is not a yes
  // Cumulative: keys whose rejection expired (prospect.mjs expireRejections) were still evaluated once.
  return {prospects_evaluated:Object.keys(state.domains||{}).length+(Number(state.evaluated_expired)||0),qualified:ps.filter(p=>!['rejected','already_linked'].includes(p.status)).length,
    ready:by(['ready']),broken_link_ready:ps.filter(p=>p.status==='ready'&&p.broken_link).length,contact_form_only:by(['contact_form']),
    // Of those, the ones whose form can still be used: not a cached failed form check (no form, a sales form, a do-not-pitch notice).
    contact_form_usable:ps.filter(p=>p.status==='contact_form'&&!formUnusable(p)).length,form_fallback_usable:ps.filter(p=>p.status!=='contact_form'&&formCandidate(p)&&!formUnusable(p)).length,no_contact:by(['no_contact']),contacted,
    replied:ps.filter(p=>p.replied_at).length,positive:outcomes.filter(o=>o.kind==='yes').length,fee_requests:outcomes.filter(o=>o.fee).length,won:by(['won']),existing_links:by(['already_linked']),
    declined:by(['declined']),bounced:by(['bounced']),
    // Counts only (public): replies that wait for the owner's decision, and replies nobody has answered yet.
    // A reply whose automatic answer only waits for the send window or tomorrow's credits is not the owner's (R4R1-E2E-3).
    needs_owner:ps.filter(p=>ownerDecisionPending(p)).length,awaiting_reply:ps.filter(p=>p.awaiting_us&&!answerDue(p)).length,answers_due:ps.filter(p=>p.awaiting_us&&answerDue(p)).length};
}

/** A dry run's Webclaw key check, from the balance read alone: a number, a fixed code or an HTTP status, never the key. */
export function dryRunKeyCheck(w,vaultOk){
  if(!vaultOk)return 'not checked, the vault could not be opened';
  if(w.blocked)return `Webclaw stopped (${w.blocked})`;
  if(w.off())return 'not checked, Webclaw is off (WEBCLAW_MONTHLY_CREDITS is below one search)';
  // A balance read shows the key is accepted, not that its plan or scope may search (the first live search shows that).
  if(w.balanceRead)return `the key is accepted, ${w.balance} plan credits left`;
  if(w.waiting())return 'not checked, a rate-limit wait from an earlier cycle has not ended';
  if(w.balanceStatus==='unreachable')return 'not proven, the balance could not be reached';
  if(w.balanceStatus===401)return 'not proven, the balance read answered HTTP 401 (a wrong key, or a key that may not read it); the first live cycle\'s search decides';
  if(Number.isInteger(w.balanceStatus))return `not proven, the balance read answered HTTP ${w.balanceStatus}${w.balanceStatus<300?' without a balance':''}`;
  return 'not checked';
}
/**
 * Outbound HTTP requests by cycle stage (ACT-3), integers only: no host, URL or answer is kept. The stage is read from the
 * async context when a request starts, so work a stage left running past its `until` deadline is still counted as its own;
 * a request made outside any stage counts as 'other'. A transparent pass-through: the same answer, the same error.
 */
export function httpCounter(fetchImpl){
  const als=new AsyncLocalStorage(),by={};
  const kind=s=>s>=200&&s<300?'ok':s>=300&&s<400?'redirect':s>=400&&s<500?'client_error':s>=500&&s<600?'server_error':'failed';
  // Cooperative cancellation (audit Dec 2026): a stage runs with its own AbortSignal in the async context. Once the stage is
  // stopped at its time budget, no new request starts from its work (StageCancelled), and its requests in flight are aborted.
  const guard=()=>{const st=als.getStore();if(st?.signal?.aborted)throw new StageCancelled(st.name)};
  return {by,guard,run:(name,fn,signal)=>als.run({name,signal},fn),
    fetch:async(url,opts)=>{
      guard();const st=als.getStore(),sig=st?.signal;
      const c=by[st?.name||'other']??={requests:0,ok:0,redirect:0,client_error:0,server_error:0,failed:0};c.requests++;
      const o=sig?{...(opts||{}),signal:opts?.signal?AbortSignal.any([opts.signal,sig]):sig}:opts;
      let res;try{res=await (o===undefined?fetchImpl(url):fetchImpl(url,o))}catch(e){c.failed++;throw e}
      c[kind(Number(res?.status))]++;return res}};
}
/** Thrown by any guarded call made from a stage after it was stopped: the stage's work unwinds instead of acting late. */
export class StageCancelled extends Error{constructor(stage){super(`${stage||'stage'} was stopped at its time budget; nothing more is started`);this.name='StageCancelled'}}
/**
 * The mail transport with every method (and the IMAP client's) guarded: once the calling stage is cancelled, no email,
 * draft, verification or mailbox read starts from it. A call already under way finishes and its result is recorded.
 * Properties that are not functions, and missing ones, read through unchanged.
 */
export function guardMailer(mailer,guard){
  if(!mailer)return mailer;
  const wrap=(obj,deep)=>new Proxy(obj,{get(t,k,r){const v=Reflect.get(t,k,r);
    if(deep&&k==='imap'&&v&&typeof v==='object')return wrap(v,false);
    // A refused call is a rejected promise, as the transport's own failures are: callers' .catch() handles it.
    return typeof v==='function'?function(...a){try{guard()}catch(e){return Promise.reject(e)}return v.apply(t,a)}:v}});
  return wrap(mailer,true);
}
/** How long a stopped stage may take to unwind before the cycle stops waiting for it (it is then held: see `stage`). */
export const STAGE_GRACE_MS=45e3;
/**
 * Runs cycle stages (audit Dec 2026: cooperative cancellation instead of a Promise.race that left the work running). Each
 * stage gets an AbortSignal (fn receives {signal}) in the async context of `http`, so its fetches and guarded mail calls stop
 * starting once it is cancelled. A stage past its `until` is cancelled and awaited for up to `graceMs`; one still unwinding
 * then is kept in `unsettled`, which holds delivery for the rest of the cycle and is awaited before the vault is sealed.
 */
export function stageRunner({http,stages,log=()=>{},graceMs=STAGE_GRACE_MS}){
 // Stages that were stopped and had not finished unwinding within STAGE_GRACE_MS: while any is left, nothing is delivered
 // (outreach, verification, automatic answers) and the vault is sealed only after they settle (or the final wait ends).
 const unsettled=new Set();
 const stage=async(name,enabled,fn,why='',{until}={})=>{
   if(!enabled){stages[name]={ok:null,skipped:why};log(`- ${name}: skipped (${why})`);return null}
   const t=Date.now(),ac=new AbortController();let timer;
   const work=http.run(name,()=>fn({signal:ac.signal}),ac.signal);
   try{
     let r;
     if(!until)r=await work;
     else{
       const TIMEOUT=Symbol('timeout');
       // Referenced timers (not unref'd): a hung stage must keep the process alive until it is cancelled, not let it exit.
   r=await Promise.race([work,new Promise(res=>{timer=setTimeout(()=>res(TIMEOUT),Math.max(1000,until-Date.now()))})]);clearTimeout(timer);
       if(r===TIMEOUT){
         // Cancel, then wait for the work to unwind: it starts nothing new (guarded fetch and mail calls), so it settles quickly.
         ac.abort();const budget=Math.round((Date.now()-t)/1000);
         let g;const done=await Promise.race([work.then(()=>true,()=>true),new Promise(res=>{g=setTimeout(()=>res(false),graceMs)})]);clearTimeout(g);
         if(!done){const p=work.catch(()=>{}).finally(()=>unsettled.delete(p));unsettled.add(p)}
         stages[name]={ok:false,ms:Date.now()-t,cancelled:true,...(done?{}:{unsettled:true}),error:`stopped at its time budget (${budget} s); continues next cycle`};
         log(`! ${name} stopped at its time budget (${budget} s)${done?'':'; still unwinding, so nothing is delivered for the rest of this cycle'}`);return null}
     }
     clearTimeout(timer);stages[name]={ok:true,ms:Date.now()-t,...(r&&typeof r==='object'&&!Array.isArray(r)?{result:r}:{})};return r}
   catch(e){clearTimeout(timer);ac.abort();stages[name]={ok:false,ms:Date.now()-t,error:String(e?.message||e).slice(0,200)};log(`! ${name} failed: ${e?.message}`);return null}
 };
 return {stage,unsettled};
}
export async function runAutopilot({env=process.env,argv=process.argv,fetchImpl=fetch,mailer:injectedMailer,write=true,useCache=true,paths={}}={}){
  const cfg=loadConfig(env,argv),started=Date.now(),deadline=started+cfg.minutes*60e3;
  const http=httpCounter(fetchImpl);fetchImpl=http.fetch; // every stage below gets the counting fetch (ACT-3)
  const P={...PATHS,...paths}; // summary, vault and crawl-cache files (tests run whole cycles against a temporary folder)
  const rawEnv=env; // before the dashboard settings are merged in: the configured outreach mode under OUTREACH_HOLD (senderSummary)
  env=verifierDefaults(withDashboardSettings(env)); // the recipient verifier reads its opt-in and budget from here
  setCatchAllPolicy(env,{ramp:env.OUTREACH_CATCH_ALL_RAMP==='1'&&env.OUTREACH_CATCH_ALL_DAILY==='3'}); // OUTREACH_CATCH_ALL / _DAILY (recipient-policy.mjs, ⚙ Settings or variable): off unless the owner opted in
  (await import('./outreach.mjs')).setSendPolicy({saturday:cfg.outreach.saturday}); // Saturday-morning send windows follow the owner's setting, for every stage
  // Logs are published in the public summary: never let an address through, nor a saved search key (a provider error that
  // echoed it, for instance). Keys under 8 characters are not real keys and would mask ordinary words.
  // The summary is redacted again as JSON text, where a key with a quote or backslash would appear escaped.
  const keys=[...new Set([String(cfg.webclaw.apiKey||'').trim().replace(/^bearer\s+/i,'').trim(),String(cfg.brave.apiKey||'').trim()].filter(k=>k.length>=8).flatMap(k=>[k,JSON.stringify(k).slice(1,-1)]))];
  const redact=t=>{let x=String(t);for(const k of keys)x=x.split(k).join('[key]');return x};
  const logs=[],log=m=>{const line=redact(String(m).replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,'[email]'));logs.push(`${new Date().toISOString().slice(11,19)} ${line}`);console.log(line)};
  const stages={};
  // `until`: a hard end time for stages that only read or enrich state. The cycle always reaches
  // the output step, so one slow publisher or provider can never cost the whole run's results.
  const {stage,unsettled}=stageRunner({http,stages,log});
  const previous=await readJson(P.summary,{});
  // ---- Private state ----
  let state={v:1,created_at:NOW(),prospects:{},domains:{},suppression:{},contacted:{},queries:{},ledger:[]},vaultOk=false,freshVault='',vaultReuse=null;
  const box=await readJson(P.vault,null);
  if(cfg.dataKey){
    if(box){try{state={...state,...await open(box,cfg.dataKey)};vaultOk=true;if(box.v===3)vaultReuse={salt:box.salt,iterations:box.iterations}}catch(e){
      // A new key with the data kept (LINKFORGE_DATA_KEY_NEXT): the vault is still sealed with the previous key. Open it with that
      // key once; this run seals it with the new key (vaultSealer always seals on its first call), so nothing is lost.
      if(cfg.dataKeyPrevious&&await open(box,cfg.dataKeyPrevious).then(v=>{state={...state,...v};return true},()=>false)){vaultOk=true;
        log('vault: opened with the previous key (LINKFORGE_DATA_KEY); this run re-seals it with the new key (LINKFORGE_DATA_KEY_NEXT)')}
      // The owner created a new key from the dashboard after this vault was sealed: start fresh.
      else if(cfg.vaultResetAt&&Date.parse(cfg.vaultResetAt)>Date.parse(box.sealed_at||0)){vaultOk=true;freshVault='dashboard_reset';log('vault: new key requested from the dashboard — starting a fresh vault')}
      else log('vault: '+e.message+' — private stages disabled, vault left untouched')}}
    else{vaultOk=true;freshVault='no_vault_file'}
  }
  // A new vault knows nobody who was emailed or opted out: sending waits for the mailbox rebuild (stage 'rebuild').
  if(freshVault){requireRebuild(state,freshVault);log('vault: new vault, so outreach and automatic replies are held until contact history and opt-outs are restored from Gmail')}
  const privateWhy=!cfg.dataKey?'LINKFORGE_DATA_KEY not set':'vault could not be opened';
  // Owner actions from the dashboard, before any stage: the workflow_dispatch input owner_actions, then each list the dashboard
  // keeps on GitHub (the LINKFORGE_OWNER_PENDING_1..4 secrets, one per device), each applied once (owner-actions.mjs). Counts
  // only: the lists carry keyed prospect tokens (the vault key maps them back) and our own domains, which are never logged.
  // `input`: a digest of each list, so the dashboard can tell that a run applied its dispatch or its slot. With the vault
  // closed nothing is applied: the digests are published as held (DOA-2), and the slots wait on GitHub for the vault.
  const ownerRun=applyOwnerInputs(vaultOk?state:null,{input:env.OWNER_ACTIONS,slots:PENDING_SLOTS.map(n=>env[n]),key:cfg.dataKey,sites:SITES,now:()=>new Date()});
  const ownerActions=ownerRun?.lists.length?{...sumOwnerResults(ownerRun.lists),at:ownerRun.at,...(ownerRun.lists[0].src==='input'?{input:ownerRun.lists[0].input}:{})}:null;
  const byWhy=r=>r.rejected_by?` (${Object.entries(r.rejected_by).map(([k,n])=>`${k} x${n}`).join(', ')})`:'';
  for(const r of ownerRun?.lists||[])if(r.src==='input')log(`owner actions: ${r.applied} applied${r.unchanged?` (${r.unchanged} already in effect)`:''}, ${r.rejected} rejected${byWhy(r)}`);
  const slotLists=ownerRun?.lists.filter(r=>r.src==='pending')||[],fromSlots=sumOwnerResults(slotLists);
  if(fromSlots||ownerRun?.already)log(`owner actions kept on GitHub: ${fromSlots?`${slotLists.length} list${slotLists.length===1?'':'s'} applied (${fromSlots.applied} applied, ${fromSlots.rejected} rejected${byWhy(fromSlots)})`:''}${fromSlots&&ownerRun.already?'; ':''}${ownerRun.already?`${ownerRun.already} already applied`:''}`);
  if(ownerRun?.held.length)log(`owner actions: ${ownerRun.held.length} list${ownerRun.held.length===1?'':'s'} held until the vault opens (nothing applied)`);
  if(vaultOk)syncOwnerSkippedEmails(state); // every cycle: a skipped publisher's address is held on any domain
  const paused=vaultOk?pausedSites(state,{sites:SITES}):null;
  if(paused?.length)log(`paused from the dashboard: ${paused.join(', ')} (nothing is sent for ${paused.length===1?'this site':'these sites'}; replies and opt-outs are still read)`);
  if(vaultOk){const r=resetLinkGapPaging(state);if(r?.targets_reopened)log(`repair: ${r.targets_reopened} competitor link profiles will be mined again with the stricter source filter`)}
  if(vaultOk){const r=retryUnresolved(state);if(r?.domains_retried)log(`repair: ${r.domains_retried} search results the old URL matcher gave up on will be retried`)}
  if(vaultOk){const fixed=repairSerpOutage(state);if(fixed)log(`repair: ${fixed.queries_reopened} searches burned by the Google redirect-link outage reopened; search volume restored to ${TUNING.start}`)}
  if(vaultOk){const r=unparkAfterFundsOutage(state);if(r)log(`repair: DataForSEO lookups (${r.reopened.join(', ')}) parked by the empty balance are reopened`)}
  const dfs=new DataForSEO({...cfg.dfs,state,fetchImpl,log});
  const brave=cfg.brave.apiKey?new BraveSearch({...cfg.brave,state,fetchImpl,log}):null;
  // A dry run does not save the vault, so any Webclaw credit it spent would be in no count, however many dry runs are started
  // (SPEND-1): it never searches with Webclaw (maxSearches 0) and only checks the key with the balance read, which spends none.
  // Not a connection: a rejected key stops Webclaw searches only (spend.webclaw.blocked, alert webclaw_rejected).
  const webclaw=cfg.webclaw.apiKey?new WebclawSearch({...cfg.webclaw,...(cfg.dryRun?{maxSearches:0}:{}),state,fetchImpl,log}):null;
  // The vault key or a GitHub token pasted into the Webclaw field is never sent to Webclaw: it is stopped before any request.
  if(webclaw&&(webclaw.key===String(cfg.dataKey||'').trim()||NOT_A_WEBCLAW_KEY.test(webclaw.key)))
    webclaw.stop('not_a_key','the saved Webclaw API key is the vault key or a GitHub token, not a Webclaw key, so nothing is sent to Webclaw; save the key from your Webclaw dashboard under ⚙ Settings');
  // Monthly and daily counts carry over from the last published summary, so a new vault (a new vault key) or an out-of-date one
  // never restarts the caps: the control token can replace the vault key but cannot change what was published.
  webclaw?.carry(previous.spend?.webclaw,previous.generated_at);brave?.carry(previous.spend?.brave,previous.generated_at);
  // But a run cancelled after its searches (■ Stop, or anyone holding the control token), or one that failed or timed out,
  // publishes nothing, and this run would spend today's share again. The workflow counts such live cycles since the last
  // published one from GitHub's own run records (LINKFORGE_UNPUBLISHED_CYCLES, unpublished.mjs; unknown when the lookup failed,
  // counted as one): the rest of today's share is then counted as spent. Read before the dashboard settings are merged in.
  // A dry run saves nothing and never searches with Webclaw (only its free balance read), so it never counts today's share as spent.
  const unpublished=cfg.dryRun?0:unpublishedFlag(rawEnv.LINKFORGE_UNPUBLISHED_CYCLES);
  if(unpublished!==0){
    const why=unpublished==null?'whether an earlier live cycle went unpublished could not be checked':`${unpublished} earlier live cycle${unpublished===1?'':'s'} since the last published one never published (cancelled, failed or timed out)`;
    if(webclaw)log(`webclaw: ${why}, so what it spent is in no count: the rest of today's share (${webclaw.assumeTodaySpent()} credits) is counted as spent and Webclaw searches resume tomorrow`);
    if(brave)log(`brave: ${why}, so the rest of today's share (${brave.assumeTodaySpent()} requests) is counted as spent`);
  }
  // ---- 0. Connections: free checks that saved credentials really work (nothing is charged or sent) ----
  const mailer=guardMailer(injectedMailer||(cfg.dryRun?dryMailer(log):gmailTransport(env)),http.guard);
  const connections={
    dataforseo:cfg.dfs.login&&cfg.dfs.password?await dfs.verify():{status:'missing'},
    gmail:!mailer?{status:'missing'}:mailer.check?await mailer.check():{status:'connected'}};
  // Search Console (optional; GA-1 / CC-6): one session and one /sites listing serve demand, the index monitor, search performance
  // and the sitemap check, with the daily Search Analytics cache next to the crawl cache. Only a fixed code is kept on failure.
  let gsc=null,gscError=null;
  if(cfg.gsc){try{gsc=await gscClient(env,{fetchImpl,cacheDir:dirname(P.cache),cacheWrite:write&&!cfg.dryRun})}catch(e){gscError=/^[a-z0-9_]{1,30}$/.test(e?.code||'')?e.code:'unreachable'}}
  connections.search_console=!cfg.gsc?{status:'missing'}:gsc?{status:'connected'}:{status:GSC_KEY_REFUSED.has(gscError)?'rejected':GSC_REFUSED.has(gscError)?'error':'unreachable',error:gscError};
  for(const [k,v] of Object.entries(connections)){
    if(v.error)v.error=String(v.error).replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi,'[email]'); // published in the public summary
    log(`connection ${k}: ${v.status}${v.error?' — '+v.error:''}`);
  }
  // Spending outside Autopilot's own ledger (another tool on the same DataForSEO account) is measured, not guessed.
  const externalSpend=vaultOk&&connections.dataforseo.status==='connected'?trackExternalSpend(state,connections.dataforseo.balance_usd):null;
  if(externalSpend?.since_last_cycle_usd)log(`dataforseo: balance fell ${externalSpend.since_last_cycle_usd.toFixed(2)} USD more than Autopilot spent since the last cycle (another tool is using this account)`);
  stages.connections={ok:![connections.dataforseo,connections.gmail].some(c=>c.status==='rejected'), // the optional keys never fail the stage
    result:Object.fromEntries(Object.entries(connections).map(([k,v])=>[k,v.status]))};
  const gmailOk=!!mailer&&connections.gmail.status!=='rejected';
  // ---- 0b. Fresh vault: restore who was emailed and who opted out from Gmail before anything is sent ----
  // No `until` race: the rebuild stops between mailbox pages at its own deadline, so it never shares the connection
  // with a later stage. An unfinished rebuild continues next cycle; sending stays held until it completes.
  if(vaultOk&&state.rebuild_required){
    const canRebuild=typeof mailer?.imap?.sentRecipients==='function'&&typeof mailer?.imap?.recentHeaders==='function';
    await stage('rebuild',gmailOk&&canRebuild,()=>rebuildFromMailbox({state,imap:mailer.imap,self:cfg.outreach.fromAddress,deadline:started+cfg.minutes*0.3*60e3,log}),
      !mailer?'Gmail app password not set':!gmailOk?connections.gmail.error:'transport cannot read the Sent folder and All Mail');
    try{await mailer?.reset?.()}catch{} // an idle connection times out: later stages open a fresh one
    // Automatic answers wait too (drafts are fine): the replies stage reads this mode.
    if(state.rebuild_required&&cfg.outreach.replyMode==='send'){cfg.outreach.replyMode='draft';log('replies: answers are saved as drafts until the mailbox rebuild finishes')}
  }
  // ---- 1. Crawl ----
  const cache=useCache?await readJson(P.cache,{}):{};
  const crawl=await stage('crawl',true,()=>crawlPortfolio(SITES,{cache,fetchImpl,budget:cfg.crawl,deadline:started+cfg.minutes*0.45*60e3,log}))||[];
  const cov=k=>crawl.reduce((n,s)=>n+(s.coverage?.[k]??0),0);
  if(stages.crawl?.ok)stages.crawl.result={sites:crawl.length,pages:crawl.reduce((n,s)=>n+s.pages.length,0),fetched:cov('fetched_now')};
  // Merged, not replaced (CC-1): URLs not fetched this cycle keep their record; URLs no sitemap listed for 30 days are dropped.
  if(write&&crawl.length)await writeCacheAtomic(P.cache,mergeCrawlCache(cache,crawl)); // a temp file renamed over the old one (CC-10)
  // ---- 2. Demand ----
  let demand={};
  await stage('demand',true,async()=>{
    const g=await gscDemand(SITES,env,log,{client:gsc}); // null: not connected, so no second token is asked for
    const covered=new Set(Object.keys(g).map(u=>{try{return new URL(u).hostname.replace(/^www\./,'')}catch{return ''}}));
    const d=vaultOk&&dfs.enabled?await dfsDemand(SITES,dfs,state,{covered,log}):{};
    demand={...d,...g};return {gsc_pages:Object.keys(g).length,dataforseo_pages:Object.keys(d).length};
  });
  // ---- 3. Rank + internal links ----
  const ranked=crawl.length?rankPortfolio(crawl,{demand}):(previous.best_urls||[]);
  // ---- 3b. Google index monitor + search performance (Search Console, read-only) ----
  let search=previous.search_performance||null;
  const gscWhy=!cfg.gsc?'Search Console key not set (GSC_SERVICE_ACCOUNT_JSON)':gscError==='api_disabled'?'Search Console API is not enabled in the key\'s Google Cloud project (api_disabled)'
    :gscError==='no_permission'?'the key\'s service account has no access to Search Console (no_permission)':GSC_REFUSED.has(gscError)?`Google refused the key (${gscError})`:`Search Console not reachable this cycle (${gscError||'unreachable'})`;
  const priority=new Map(SITES.map(s=>[s.domain,[...(s.assets||[]),...ranked.filter(a=>a.site===s.domain).slice(0,25).map(a=>a.url)]]));
  await stage('index_monitor',vaultOk&&!!gsc,()=>monitorIndex({state,client:gsc,sites:SITES,priority,crawl,deadline:started+cfg.minutes*0.55*60e3,log}),
    !vaultOk?privateWhy:gscWhy,{until:started+cfg.minutes*0.6*60e3});
  await stage('search_performance',!!gsc,async()=>{search=await searchPerformance({client:gsc,sites:SITES,log});return {sites:search.length,clicks_7d:search.reduce((n,x)=>n+x.clicks,0),impressions_7d:search.reduce((n,x)=>n+x.impressions,0)}},
    gscWhy,{until:started+cfg.minutes*0.65*60e3});
  // CC-9: are our sitemaps submitted, read and error-free? Read-only, on the same client; its daily cache makes later cycles of
  // the day free. Published: counts and our own sitemap URLs (never the per-sitemap list).
  let sitemaps=previous.gsc_sitemaps||null;
  await stage('gsc_sitemaps',!!gsc,async()=>{const rows=await sitemapReport({client:gsc,sites:SITES,crawl,log});
    sitemaps={day:NOW().slice(0,10),sites:rows.map(({sitemaps:_,not_submitted,...x})=>({...x,...(not_submitted?{not_submitted:not_submitted.slice(0,10)}:{})}))};
    return {sites:rows.length,not_submitted:rows.reduce((n,x)=>n+(x.not_submitted?.length||0),0),errors:rows.reduce((n,x)=>n+(Number(x.errors)||0),0)}},
    gscWhy,{until:Math.min(started+cfg.minutes*0.68*60e3,deadline)});
  // GA-3: Google Analytics, observed, once a UTC day per site, with its own read-only token (the same service account). Revenue,
  // pages and link domains stay in the vault; the summary gets counts per site (analyticsSummary). Skipped when Google already
  // refused the key this cycle.
  const gaKeyRefused=gscError==='oauth_rejected'||gscError==='invalid_key';
  const gaUntil=Math.min(Date.now()+60e3,deadline),gaSession=vaultOk&&cfg.gsc&&!gaKeyRefused?analyticsSession(env,{fetchImpl}):null;
  await stage('analytics',!!gaSession,()=>ga4Daily({session:gaSession,state,sites:SITES,deadline:gaUntil-5e3,log}),
    !vaultOk?privateWhy:!cfg.gsc?'Google Analytics key not set (GSC_SERVICE_ACCOUNT_JSON, the same service account)':`Google refused the key (${gscError})`,{until:gaUntil});
  // Pages Google ignores get named in the reasons and go first in the internal link plan (the fastest free fix).
  const label={unknown:'unknown to Google',discovered_not_indexed:'discovered, not indexed',crawled_not_indexed:'crawled, not indexed'};
  for(const a of ranked){const x=state.index_status?.[normUrl(a.url)];if(!x)continue;a.google_index=x.class;
    if(x.class!=='indexed'&&label[x.class]&&!(a.reasons||[]).some(r=>/^Google:/.test(r)))(a.reasons??=[]).unshift(`Google: ${label[x.class]} (fix below)`)}
  const notIndexed=a=>a.google_index&&a.google_index!=='indexed'?1:0;
  const linkTargets=[...ranked].sort((a,b)=>notIndexed(b)-notIndexed(a)||b.promotion-a.promotion);
  const internal=crawl.length?internalLinkPlan(crawl,linkTargets):(previous.internal_links||[]);
  stages.rank={ok:true,result:{ranked:ranked.length,internal_suggestions:internal.length}};
  let noPitchSites=[];
  // A link to a page Google will not index as itself (noindex, canonical elsewhere, redirect, 404) is wasted:
  // such pages are neither promoted nor pitched until fixed. Unknown / not-yet-indexed pages stay eligible.
  const UNLINKABLE=new Set(['noindex','canonical_elsewhere','redirect','not_found']);
  const blockedAssets=new Set(Object.entries(state.index_status||{}).filter(([,x])=>UNLINKABLE.has(x.class)||QUALITY_REJECTED.has(x.class)).map(([k])=>k));
  // Sites Google has largely dropped (index-guard.mjs): their pitches wait like an outage, with an action alert.
  const indexHold=vaultOk?indexHoldSites(state):new Map();
  for(const [d,r] of indexHold)log(`index guard: ${d}: ${r.indexed} of ${r.checked} recently inspected pages indexed; its pitches wait until Google indexes it again`);
  // Only pages an editor would actually link to are promoted or pitched (see assets.mjs).
  const siteByDomain=new Map(SITES.map(s=>[s.domain,s]));
  for(const a of ranked){const v=pitchable(a,siteByDomain.get(a.site));a.pitchable=v.ok;if(!v.ok)a.not_pitched_because=v.why}
  const linkable=ranked.filter(a=>a.pitchable&&!blockedAssets.has(normUrl(a.url)));
  const pitchBySite=new Map(SITES.map(s=>[s.domain,pitchableAssets(linkable,s)]));
  const pickAsset=(p,site)=>{const list=pitchBySite.get(site.domain)||[];if(!crawl.length)return undefined; // no crawl this cycle: keep the stored pairing
    // The stored pairing stays only while that page still belongs on the editor's page (topical.mjs): a queued prospect paired on a
    // shared word or two is re-paired with a page that fits, or held (null: no email is better than an off-topic one).
    const cur=list.find(a=>a.url===p.asset_url);if(cur&&pairingHolds(p,cur,list,site))return undefined;return bestPitchAsset(p,list,site)};
  const indexation=crawl.length?indexationReport(crawl):previous.indexation||null;
  // Our sites in an outage or held by index guard this cycle: no paid discovery, first pitch, follow-up, form message or proof targets one.
  const failing=new Set([...failingSites(indexation),...indexHold.keys()]);
  // Paid searches and link-gap discovery are never spent on paused or failing/deindexed sites (they send nothing).
  const chosen=chooseAssets(linkable.filter(a=>!paused?.includes(a.site)&&!failing.has(a.site)),state,{perSite:cfg.assetsPerSite,sites:SITES});
  // Only sites that were actually crawled this cycle: an unreachable site is a crawl problem, not a content problem.
  const crawledSites=new Set(crawl.filter(s=>s.pages.some(p=>p.status===200)).map(s=>s.site));
  noPitchSites=SITES.filter(s=>crawledSites.has(s.domain)&&!(pitchBySite.get(s.domain)||[]).length).map(s=>s.domain);
  stages.rank.result.pitchable=linkable.length;
  // W2-C: demand provenance (observed/estimate/imputed), per-site readiness and monetization counts (AEO-6, REV-1), and revenue-path
  // suggestions (predictions; our own pages only).
  const revenuePaths=crawl.length?revenuePathPlan(crawl,linkable):(previous.revenue_paths||[]);
  Object.assign(stages.rank.result,{demand_basis:demandBasisCounts(ranked),revenue_paths:revenuePaths.length,
    page_signals:crawl.length?pageSignals(crawl):(previous.stages?.rank?.result?.page_signals||[])});
  log(`pitch policy: ${linkable.length} of ${ranked.length} ranked pages are worth pitching (tools, original methods, in-depth guides, flagships)${noPitchSites.length?`; no such page yet on ${noPitchSites.join(', ')}`:''}`);
  if(indexation){log(`indexation: ${indexation.blocking??indexation.sites.reduce((n,x)=>n+x.critical,0)} sitemap URLs cannot be indexed, ${indexation.review??0} need a look, ${indexation.thin??0} are thin (${indexation.total_issues} in all)`);
    for(const s of indexation.sites)if(s.alert)log(`indexation: ${s.site}: ${s.alert}`)}
  // ---- 4. Prospects ----
  await stage('requalify',vaultOk,()=>requalify({state,dfs,fetchImpl,deadline:deadline-8*60e3,log}),privateWhy,{until:deadline-7*60e3});
  // Free: plain page fetches of prospects that already passed qualification but had no usable address.
  // Free sources that keep finding no address run a probe budget (health.mjs sourceBudget, from the last 7 days).
  const budgets={second_look:sourceBudget(previous.sources7d,'second_look',cfg.secondLook),neighbour:sourceBudget(previous.sources7d,'neighbour',cfg.neighborPages)};
  for(const [k,b] of Object.entries(budgets))if(b.reduced)log(`source budget: ${k} found ${b.with_email} addresses in ${b.candidates} pages over 7 days, so it runs a probe of ${b.budget} this cycle`);
  await stage('second_look',vaultOk,()=>recontact({state,fetchImpl,deadline:deadline-8*60e3,max:budgets.second_look.budget,log}),privateWhy,{until:deadline-7*60e3});
  // Runs even with no fresh asset searches: brand-mention searches have their own schedule. Without Webclaw budget, without a
  // usable DataForSEO login (missing, rejected or out of funds) and without Brave, only the paid sources are skipped: the free
  // sources (link neighbourhood, pages we cite, resource-page probes, publisher deep-dive) keep the inflow going.
  // Gate: the open vault only. Each paid source checks its own credentials and balance inside discoverProspects; Webclaw reads
  // its plan's balance first, so purchased credit packs are never spent while that balance can be read (search.mjs checkBalance).
  if(webclaw&&vaultOk)await webclaw.checkBalance();
  if(webclaw&&cfg.dryRun)log(`webclaw: dry run key check: ${dryRunKeyCheck(webclaw,vaultOk)} (the free balance read only; a dry run never searches with Webclaw)`);
  const permissionsNow=()=>mailer?.requiresDocumentedPermission&&vaultOk?permissionCounts(state,{eligible:p=>!ownerHold(state,p)}):null;
  const permissionSnapshot=permissionsNow();
  // Backpressure (discovery-gate.mjs): paid acquisition runs only while what it buys can be emailed before it goes stale.
  const allPaused=!!paused?.length&&SITES.every(s=>paused.includes(s.domain));
  const deliverySetupBlocked=cfg.outreach.mode==='send'&&(!mailer||connections.gmail.status==='rejected'||!cfg.outreach.senderName||
    (typeof mailer.authorizeRecipient==='function'&&!verifierReady(cfg))||allPaused);
  const queueNow=vaultOk?outreachStatus(state,{limit:cfg.outreach.dailyLimit,mode:cfg.outreach.mode,qualifyVersion:QUALIFY_VERSION,failing}):null;
  const caGate=vaultOk?catchAllOpen(state):{open:false,daily:0};
  const gate=vaultOk?paidDiscoveryGate({mode:cfg.outreach.mode,postalMissing:postalAddressMissing(cfg),days:backlogDays(env),
    deliveryBlocked:env.OUTREACH_HOLD==='YES'||(cfg.outreach.mode==='send'&&
      (deliverability(state).brake||cfg.outreach.dailyLimit===0||(permissionSnapshot?.approved===0&&permissionSnapshot.held>0))),
    sendable:queueNow.sendable_now,catchAllSendable:queueNow.catch_all_sendable,catchAllCap:caGate.open?caGate.daily:0,
    siteHeldSendable:queueNow.site_held_sendable,
    cap:cfg.outreach.mode==='send'?dailyCap(state,cfg.outreach.dailyLimit):cfg.outreach.dailyLimit}):{hold:false};
  if(vaultOk&&deliverySetupBlocked&&!postalAddressMissing(cfg)){
    Object.assign(gate,{hold:true,reason:'delivery_blocked',why:'delivery configuration or site pauses prevent sending'});
  }
  if(gate.hold)log(`paid discovery held: ${gate.why} (free sources still run)`);
  await stage('prospects',vaultOk,()=>discoverProspects({assets:chosen,sites:SITES,state,...(env.SMALLWEB==='off'?{smallwebFeeds:0}:{}),dfs:gate.hold?holdAcquisition(dfs):dfs,fetchImpl,perAsset:cfg.queriesPerAsset,maxNewPerRun:cfg.maxNewProspects,linkGapCalls:cfg.linkGapCalls,deadGapCalls:cfg.deadGapCalls,
    neighborPages:budgets.neighbour.budget,altSearch:gate.hold?null:brave,primarySearch:gate.hold?null:webclaw,crawl,
    pairPool:linkable,heldSites:[...failing],maxQueries:cfg.maxQueries??(state.tuning?.max_queries||TUNING.start),serpDepth:cfg.serpDepth,deadline:deadline-7*60e3,log}),
    privateWhy,{until:deadline-5.5*60e3});
  // Published with the stage: why paid search and link gap did not run (the free sources still did).
  if(stages.prospects&&stages.prospects.ok!==null&&!dfs.enabled)stages.prospects.paid_skipped=dfs.authError||'DataForSEO credentials not set';
  if(stages.prospects&&stages.prospects.ok!==null&&gate.hold)stages.prospects.paid_held={reason:gate.reason,why:gate.why,backlog:gate.backlog,cap:gate.cap,days:gate.days};
  await stage('bing_submit',vaultOk&&!!env.BING_WEBMASTER_API_KEY&&crawl.length>0,()=>submitToBing({state,env,sites:SITES,crawl,ranked,fetchImpl,deadline:deadline-6*60e3,log}),
    !vaultOk?privateWhy:'Bing Webmaster API key not set (BING_WEBMASTER_API_KEY)',{until:deadline-5.5*60e3});
  if(vaultOk&&stages.prospects&&stages.prospects.ok!==null)log(`self-tuning: next cycle runs up to ${autotune(state,stages.prospects,{envQueries:cfg.maxQueries})} searches`);
  await stage('broken_links',vaultOk,()=>enrichBrokenLinks({state,assets:ranked,sites:SITES,fetchImpl,deadline:deadline-5*60e3,log}),privateWhy,{until:deadline-4*60e3});
  // Draft-only partnership proposals (partnership.mjs): free, no network, nothing sent; the ledger and drafts stay in the vault.
  await stage('partnerships',vaultOk,async()=>{const r=planPartnerships({state,sites:SITES,assets:ranked,blocked:blockedAssets,paused:paused||[],senderName:cfg.outreach.senderName,now:new Date()});
    log(`partnerships (draft-only, nothing sent): ${r.proposed} new and ${r.refreshed} refreshed proposals from ${r.considered} qualified publishers; ${Object.values(r.rejected).reduce((a,b)=>a+b,0)} not proposed`);return r},privateWhy);
  // A prospect emailed before the vault was replaced (found again since) counts as contacted from that send.
  if(vaultOk){const n=linkRestoredSends(state);if(n)log(`rebuild: ${n} prospects matched to emails sent before the vault was replaced (marked contacted, or suppressed after an opt-out)`)}
  // ---- 4b. Our pages that could cite a publisher's article (this cycle's crawl, else the cache): cite-first (our-pages.mjs) ----
  const pageIndex=buildPageIndex(crawl.length?crawl:listedCache(cache),SITES,{failing:failingSites(indexation)});
  // Give first (cite-first.mjs, owner decision Dec 2026): before a publisher is pitched, an article of ours on ANOTHER of our sites
  // that covers the same subject cites their page (the owner adds it in WordPress); the pitch waits until the citation is
  // verified live, then opens with it. Unconditional: no return favour is ever asked or offered. Free (our own pages only).
  await stage('cite_first',vaultOk&&env.CITE_FIRST!=='off',async()=>{
    const plan=planCitations({state,index:pageIndex,sites:SITES,paused:paused||[],failing:[...failing],now:new Date()});
    const check=await verifyCitations({state,fetchImpl,now:new Date(),deadline:deadline-3*60e3});
    const counts=citeFirstCounts(state);
    log(`cite-first: ${plan.proposed} new citations for you to add (${counts.open} waiting), ${check.verified} verified live, ${check.removed} removed, ${plan.expired} expired unplaced`);
    return {...plan,...check,open:counts.open,counts}},!vaultOk?privateWhy:'CITE_FIRST=off');
  // ---- 5. Mail ----
  // The production transport demands verified-mailbox proof for every recipient: without a verifier nothing could go out.
  const noVerifier=typeof mailer?.authorizeRecipient==='function'&&!verifierReady(cfg);
  // Fail closed on sender identity (Dec 2026 audit): automatic pitches and follow-ups are commercial email, and CAN-SPAM wants
  // a valid postal address in every one. Without SENDER_POSTAL_ADDRESS nothing is sent automatically and no verification credit
  // is spent on a proof that could not be used; draft mode (the owner sends by hand) is unaffected.
  const postalMissing=postalAddressMissing(cfg);
  const sentIndex=new Map();
  let readiness=null; // set once the Sent check has run (sendReadiness)
  let aiWriter=cfg.claude.apiKey?'claude':cfg.claude.providers[0]?.name||null;
  const mailWhy=!vaultOk?privateWhy:!mailer?'Gmail app password not set':!gmailOk?connections.gmail.error
    :cfg.outreach.mode==='off'?'OUTREACH_MODE=off':postalMissing?POSTAL_WHY:noVerifier?'mailbox verifier not configured (Verifalia login or Hunter key, plus a verification daily limit)':'';
  try{
    // A stalled mailbox connection (30 s timeout, seen 2026-11-26) blocked that cycle's sending: retry once on a fresh connection.
    const self=cfg.outreach.fromAddress;
    await stage('replies',vaultOk&&gmailOk,async()=>{
      try{return await processReplies({state,imap:mailer.imap,self,log})}
      catch(e){if(!/timeout|socket|ECONN|EPIPE|closed/i.test(String(e?.message))||typeof mailer.reset!=='function')throw e;
        log('replies: mailbox connection stalled; retrying once on a fresh connection');await mailer.reset();return processReplies({state,imap:mailer.imap,self,log})}
    },mailWhy||'Gmail not set');
    // Gmail's Sent folder is the ground truth for who was already emailed; a failed check blocks sending this cycle.
    // sentIndex (in memory only, never published or sealed): every address in the last 90 days of Sent mail, so an address
    // chosen later this cycle (a better published inbox, the verified one) is checked against it too.
    const canReadSent=typeof mailer?.imap?.sentRecipients==='function';
    // Fail closed (audit Dec 2026): a previous cycle's reconciliation must never pass for this one. reconcileSent sets the
    // timestamp only after a complete read; a skipped or failed check leaves it unset, so automatic answers and pitches wait.
    if(vaultOk)delete state.sent_reconciled_at;
    await stage('sent_check',vaultOk&&gmailOk&&canReadSent,()=>reconcileSent({state,imap:mailer.imap,index:sentIndex,log}),!vaultOk?privateWhy:!canReadSent?'transport cannot read the Sent folder':mailWhy||'Gmail not set');
    // Only a check that ran and completed allows delivery: failed (ok false) and skipped (ok null) both block it.
    const sentUnknown=!sentCheckPassed(stages.sent_check);
    const sendReadiness=checks=>assessReadiness({...checks,delivery:vaultOk?deliverability(state):null,permissions:permissionsNow()});
    readiness=sendReadiness({mode:cfg.outreach.mode,dryRun:cfg.dryRun,vaultOk,gmailOk,senderName:!!cfg.outreach.senderName,postalMissing,noVerifier,
      hold:env.OUTREACH_HOLD==='YES'||allPaused,sentUnknown,unsettled:unsettled.size,rebuildRequired:!!state.rebuild_required});
    await stage('screen',vaultOk&&!!mailer,()=>screenQueue({state,mailer,deadline:deadline-4*60e3,log}),privateWhy,{until:deadline-3.5*60e3});
    const bounceBrake=readiness.blockers.some(x=>x.code==='bounce_rate_high');
    const permissionBrake=readiness.blockers.some(x=>x.code==='recipient_permission_required');
    // Screening may have switched addresses or returned retired prospects to the queue: link them to emails sent before the vault was replaced.
    if(vaultOk){const n=linkRestoredSends(state);if(n)log(`rebuild: ${n} more prospects matched to emails sent before the vault was replaced after screening`)}
    // ...and may have moved a held prospect of a publisher the owner skipped to another of its addresses: that address is held
    // too, before any answer, form, pitch or verification this cycle (R6E-2).
    if(vaultOk)syncOwnerSkippedEmails(state);
    const writer=new PitchWriter({...cfg.claude,senderName:cfg.outreach.senderName||'The editorial team',fetchImpl,log});
    // The drafts we wrote are checked against Gmail Drafts first: only drafts that are really there are reported as drafted, and a
    // draft that vanished unsent is handled again (replies.mjs verifyDrafts). An unreadable Drafts folder verifies nothing.
    if(vaultOk&&gmailOk){let drafts=null;try{if(typeof mailer?.imap?.draftHeaders==='function')drafts=await mailer.imap.draftHeaders()}catch(e){log(`reply answers: Gmail Drafts could not be read (${String(e?.message||e).slice(0,80)}); no draft is reported as present`)}
      const v=verifyDrafts(state,{drafts,sentIndex,now:Date.now()});if(v.checked)log(`reply answers: ${v.present} drafts verified in Gmail Drafts, ${v.gone} gone unsent (answered again), ${v.sent_by_owner} sent by you, ${v.unverified} not verifiable`);if(v.stale)log(`reply answers: ${v.stale} drafts in Gmail Drafts are for a publisher who said no (do not send)`)}
    await stage('reply_drafts',vaultOk&&gmailOk&&cfg.outreach.replyMode!=='off'&&typeof mailer?.draft==='function',()=>answerReplies({state,writer,mailer,config:{...cfg.outreach,replyMode:unsettled.size?'draft':cfg.outreach.replyMode,outboundBlock:readiness.blockers[0]?.code||(unsettled.size?'stage_unsettled':null),failingSites:failing,sentIndex},assets:ranked,deadline:deadline-4*60e3,log}),!vaultOk?privateWhy:!mailer?'Gmail app password not set':!gmailOk?connections.gmail.error:cfg.outreach.replyMode==='off'?'REPLY_MODE=off':'transport cannot save drafts',{until:deadline-3.5*60e3});
    // Journalist requests (#journorequest, journo.mjs): matches become Gmail drafts for the owner to answer; nothing is sent.
    await stage('journo_requests',vaultOk&&gmailOk&&env.JOURNO_REQUESTS!=='off'&&typeof mailer?.draft==='function',()=>Promise.all([import('./journo.mjs'),import('./mail.mjs')]).then(([m,mail])=>m.runJournoRequests({state,sites:SITES,ranked,mailer,buildMessage:mail.buildMessage,from:cfg.outreach.fromAddress,fromName:cfg.outreach.senderName,fetchImpl,log})),
      !vaultOk?privateWhy:!gmailOk?mailWhy:env.JOURNO_REQUESTS==='off'?'JOURNO_REQUESTS=off':'Gmail drafts unavailable');
    // Contact-form-only publishers: messages for the owner to paste by hand (never submitted), counted as contacted (forms.mjs).
    await stage('forms',vaultOk,()=>import('./forms.mjs').then(m=>m.prepareForms({state,writer,sites:SITES,assets:ranked,fetchImpl,log,deadline:deadline-3.5*60e3,config:{...cfg.outreach,daily:cfg.forms.daily,backlog:cfg.forms.backlog,pickAsset,blockedAssets,failingSites:failing,hold:!gmailOk?'gmail_not_connected':cfg.outreach.mode==='off'?'outreach_off':env.OUTREACH_HOLD==='YES'?'outreach_hold':sentUnknown?'sent_check_failed':state.rebuild_required?'mailbox_rebuild_pending':''}})),privateWhy,{until:deadline-3*60e3});
    await stage('outreach',vaultOk&&gmailOk&&cfg.outreach.mode!=='off'&&!noVerifier&&!postalMissing&&!!cfg.outreach.senderName&&!sentUnknown&&!unsettled.size&&!state.rebuild_required&&!bounceBrake&&!permissionBrake,()=>runOutreach({state,assets:ranked,sites:SITES,writer,mailer,config:{...cfg.outreach,blockedAssets,pickAsset,sentIndex,demand,failingSites:failing,fetchImpl},deadline:deadline-2*60e3,log}),mailWhy||rebuildHold(state,stages.rebuild)||(sentUnknown?'Sent-folder check did not complete (failed or skipped), so nothing is sent this cycle (prevents duplicate emails)':bounceBrake?'bounce rate above the deliverability limit: sending pauses until it falls':permissionBrake?'documented recipient permission required':'SENDER_NAME not set'));
    if(stages.outreach?.ok)stages.outreach.writer={claude:writer.used,free_ai:writer.usedAi,template_fallbacks:writer.fallbacks,repair_attempts:writer.repairs||0,repaired:writer.repaired||0,...(writer.aiModel?{ai_provider:writer.aiProvider,ai_model:writer.aiModel}:{}),...(Object.keys(writer.reasons||{}).length?{fallback_reasons:writer.reasons}:{})};
    aiWriter=writer.ai;
    if(stages.outreach?.ok&&(writer.used+writer.usedAi+writer.fallbacks)>0){const why=Object.entries(writer.reasons||{}).map(([k,n])=>`${k} x${n}`).join(', ');
      log(`pitch writer: ${writer.used+writer.usedAi} written by AI${writer.aiModel?` (${writer.aiProvider}: ${writer.aiModel})`:''}, ${writer.fallbacks} from the template${why?` (${why})`:''}`)}
    // Every cycle: spend today's leftover free verification credits on the best inboxes whose send window opens within 20 h
    // (due follow-ups first, never beyond the day's sending capacity), so the next in-window cycle (started by the send-window
    // waker) sends at once. Verification needs no Gmail login: only the vault, a ready verifier and the transport's recipient check.
    // A pending mailbox rebuild holds it too: proofs last 24 h, and until contact history is restored a check could go to a
    // publisher that was already emailed.
    // With outreach off (or the OUTREACH_HOLD brake) nothing can be sent, so no inbox is checked: no credit is spent and no
    // address is sent to the verifier without the intent to email it.
    const braked=cfg.outreach.mode==='off'||env.OUTREACH_HOLD==='YES'||bounceBrake||permissionBrake;
    // Parity with the send loop (v8 CV-3): only prospects of a site of ours, paired with a page Google may index, on a site with a
    // page worth pitching this cycle, get a proof. And none while the send stage cannot run this cycle (CV-7): a proof lasts 24 h.
    // A prospect no page of ours fits (pickAsset null on its site, and no other site with a page on its exact subject, as the send
    // loop re-pairs it) gets no proof either: it would expire unused.
    const pairable=p=>{if(!crawl.length||p.kind==='mention')return true;const s=siteByDomain.get(p.site);if(pickAsset(p,s)!==null)return true;
      return !p.broken_link&&SITES.some(o=>o.domain!==p.site&&!failing.has(o.domain)&&pickAsset({...p,asset_url:''},o)?.match==='specific')};
    const eligible=p=>siteByDomain.has(p.site)&&!blockedAssets.has(normUrl(p.asset_url))&&(!crawl.length||(pitchBySite.get(p.site)||[]).length>0)&&pairable(p);
    // The transport can refuse a cycle even after preliminary checks passed.
    const deliveryFailed=stages.outreach?.ok===false||stages.outreach?.result?.blocked_reason||stages.outreach?.result?.send_blocked;
    if(deliveryFailed&&['sending','drafts'].includes(readiness.effective)){
      readiness.effective='blocked';
      readiness.blockers.push({code:'delivery_failed',fix:'The last delivery check failed. The next cycle checks the mailbox again.'});
    }
    const sendBlocked=!!deliveryFailed||!gmailOk||!cfg.outreach.senderName||postalMissing||sentUnknown||unsettled.size>0;
    // Permanent setup holds must not spend even expiring screen credits.
    const setupHold=postalMissing||deliverySetupBlocked||allPaused||!!deliveryFailed;
    await stage('preverify',vaultOk&&!braked&&!noVerifier&&typeof mailer?.authorizeRecipient==='function'&&!state.rebuild_required,
      ()=>preverify({state,mailer,preflight:{sites:SITES,assets:ranked,fetchImpl,pickAsset,writer},max:cfg.preverifyMax,followups:cfg.outreach.mode==='send',followupDays:cfg.outreach.followupDays,maxFollowupDays:cfg.outreach.followupMaxDays,drafts:cfg.outreach.mode==='draft',sentIndex,
        eligible,sendBlocked,creditHold:setupHold,failingSites:failing,
        cap:cfg.outreach.mode==='send'?dailyCap(state,cfg.outreach.dailyLimit):cfg.outreach.dailyLimit,deadline:deadline-90e3,log}),
      !vaultOk?privateWhy:noVerifier?'mailbox verifier not configured':braked?(bounceBrake&&cfg.outreach.mode!=='off'&&env.OUTREACH_HOLD!=='YES'?'bounce rate above the deliverability limit, so no inbox is verified':'outreach is off, so no inbox is verified'):!mailer?.authorizeRecipient?'no Gmail transport':rebuildHold(state,stages.rebuild),{until:deadline-30e3});
  }finally{await mailer?.close?.().catch(()=>{})}
  // ---- 6. Link verification ----
  const linkPages=new Set(); // pages checkLinks read this cycle (W2-A): the ledger re-check does not read them again, nor (F8)
  // the pages checkLinks reads within 2 days (linkCheckSoon): one read per period, not one by each check
  await stage('link_checks',vaultOk,()=>checkLinks({state,ourDomains:SITES.map(s=>s.domain),fetchImpl,deadline,read:linkPages,log}),privateWhy,{until:deadline+90e3});
  // v8 BL-5/6/10: the backlink ledger (vault only). Links prospects record are added (idempotent; the first run is the migration),
  // due links are re-read (at most RECHECK_MAX pages, conditional GET) and the pages of ours they point to are checked (at most
  // TARGET_MAX GETs, our hosts only), all before the cycle deadline. Counts only leave the stage.
  await stage('backlink_recheck',vaultOk,async()=>{const ourDomains=SITES.map(s=>s.domain),seed=seedLedger(state,{ourDomains});
    const r=state.backlinks?await recheckLedger({state,fetchImpl,ourDomains,deadline,skip:new Set([...linkPages,...linkCheckSoon(state)]),log}):{fetched:0};
    const t=state.backlinks?await targetHealth(state.backlinks,crawl,{fetchImpl,ourDomains,deadline}):null;
    // Canonicals (Dec 2026 reconciliation): re-judge stored ones offline, then read a few canonical pages for our link.
    const canonFixed=state.backlinks?reconcileCanonicals(state.backlinks):0;
    const cc=state.backlinks?await checkCanonicals({state,fetchImpl,ourDomains,deadline}):null;
    return {seeded:seed.added,fetched:r.fetched||0,...(r.pages_due!=null?{pages_due:r.pages_due,not_modified:r.not_modified,live:r.live,recovered:r.recovered,missing:r.missing,lost:r.lost,unverifiable:r.unverifiable,deferred:r.deferred}:{}),
      ...(t?{targets_fetched:t.fetched,target_issues:t.broken}:{}),canonicals_corrected:canonFixed,...(cc?{canonical_pages_read:cc.fetched,canonical_has_link:cc.has_link,canonical_no_link:cc.no_link}:{})}},privateWhy,{until:deadline+30e3});
  // Restoration proposals (restoration.mjs, draft-only): one cause per problem (our page failing, the publisher removing the link or
  // moving the page, a page gone, a weaker link, a check not confirmed yet), a 301 proposal for our side and a draft for the
  // publisher's. Nothing is sent and no site is changed; open proposals close as resolved once a check sees the fix.
  // A fix the owner marked applied (owner action restore_applied) is checked on the live page first: resolved only when it passes.
  await stage('restorations',vaultOk,async()=>{const v=await validateOwnerFixes({state,ourDomains:SITES.map(s=>s.domain),fetchImpl,now:new Date(),deadline:deadline+60e3});
    const r=planRestorations({state,pages:crawl,paused:paused||[],senderName:cfg.outreach.senderName,now:new Date()});
    log(`restorations (draft-only, nothing sent): ${r.proposed} new and ${r.refreshed} refreshed proposals; ${r.resolved} resolved, ${r.expired} expired; owner fixes checked ${v.checked} (${v.passed} passed, ${v.failed} not yet)`);return {...r,owner_fixes:v}},privateWhy);
  // GA-4: observed before/after per won link (read-only Search Console on the shared client; GA4 referrals when Analytics found the
  // site's property). At most 20 links make queries a cycle, within the cycle deadline; the summary gets counts only.
  // F5: the property ga4Daily read the site's data from (by_site, tracking), else the first candidate of the discovery map.
  const ga4Seen=Object.fromEntries(Object.entries(state.ga4?.by_site||{}).filter(([,x])=>x?.tracking&&x.property).map(([d,x])=>[d,x.property]));
  const ga4Props=gaSession&&(state.ga4?.properties?.map||Object.keys(ga4Seen).length)&&!state.ga4.error?{...(state.ga4.properties?.map||{}),...ga4Seen}:null;
  await stage('link_impact',vaultOk,()=>measureLinkImpact({state,gsc,ga4:ga4Props?{session:gaSession,properties:ga4Props}:null,sites:SITES,deadline,log}),privateWhy,{until:deadline+60e3});
  // ---- Outputs ----
  if(vaultOk){const r=prune(state);if(r.rejected)log(`vault: ${r.rejected} rejected prospects older than ${REJECTED_KEEP_DAYS} days removed (their domains stay deduplicated)`)}
  const f=vaultOk?funnel(state):previous.funnel||null;
  const now=new Date(),today=NOW().slice(0,10);
  // A deliberate hold (outreach off, or the OUTREACH_HOLD brake) never counts as a stall.
  // So is pausing every site from the dashboard.
  const hold=cfg.outreach.mode==='off'||env.OUTREACH_HOLD==='YES'||(paused?.length>0&&SITES.every(s=>paused.includes(s.domain)));
  const outreach=vaultOk?outreachStatus(state,{limit:cfg.outreach.dailyLimit,mode:cfg.outreach.mode,qualifyVersion:QUALIFY_VERSION}):previous.outreach||null;
  if(outreach&&readiness?.effective==='blocked'){
    outreach.sending_now=false;
    outreach.next_send_at=null;
  }
  const sendCap=cfg.outreach.mode==='send'?dailyCap(state,cfg.outreach.dailyLimit):cfg.outreach.dailyLimit;
  // Outcome watchdog inputs (vault only, counts only): what discovery found this cycle, and whether paid search still finds anything.
  const found=vaultOk?recordDiscovery(state,{stages,spentUsd:dfs.spent,now}):null;
  const wcTrouble=webclaw&&vaultOk?webclaw.trouble():0; // cycles in a row Webclaw stopped on a refused or unexpected answer
  const paidDiscovery=vaultOk?paidDiscoveryBreaker(state,{now}):null;
  // The breaker reads and pauses DataForSEO's searches only; Webclaw keeps searching through the pause while it has budget.
  if(paidDiscovery?.paused_now)log(`watchdog: DataForSEO searches found no new sites in ${paidDiscovery.cycles} cycles in a row; DataForSEO searches paused until ${paidDiscovery.paused_until} (${webclaw?.canSearch()?'Webclaw searches and ':''}free sources continue)`);
  const history=(previous.history||[]).filter(h=>h.date!==today&&ageDays(h.date)<120),prevToday=(previous.history||[]).find(h=>h.date===today);
  const dayBase=f&&{date:today,...f,spend_usd:Number(dfs.spend('day').toFixed(4)),
    ...(search?.length?{search_clicks_7d:search.reduce((n,x)=>n+x.clicks,0),search_impressions_7d:search.reduce((n,x)=>n+x.impressions,0),striking_distance_pages:search.reduce((n,x)=>n+x.striking_distance,0)}:{}),
    ...(cov('discovered')?{crawl_coverage_pct:Math.round(1000*cov('fresh_14d')/cov('discovered'))/10}:{}),
    ...(vaultOk?analyticsTotals(state.ga4):{}), // GA-3
    ...(state.index_status?{google_indexed:Object.values(state.index_status).filter(x=>x.class==='indexed').length,google_not_indexed:Object.values(state.index_status).filter(x=>x.class!=='indexed').length}:{})};
  // One entry per UTC day, overwritten by each cycle. A cycle that cannot open the vault keeps the day's last real entry.
  if(f&&vaultOk)history.push(dailyEntry(prevToday,dayBase,{state,newWithEmail:found?.with_email||0,readySendable:outreach?.sendable_now??null,cap:sendCap,
    verifierUsed:state.email_verifier_usage?.[today]||0,inWindow:!cfg.dryRun&&cfg.outreach.mode==='send'&&!hold&&inSendWindow(state,now),sources:cycleSources(stages)}));
  else if(prevToday)history.push(prevToday);
  else if(f)history.push(dayBase);
  const prospectsByAsset=new Map();for(const p of Object.values(state.prospects))if(p.status!=='rejected')prospectsByAsset.set(p.asset_url,(prospectsByAsset.get(p.asset_url)||0)+1);
  const internalByAsset=new Map();for(const s of internal)internalByAsset.set(s.to,(internalByAsset.get(s.to)||0)+1);
  // Verification ledger by day (counts only): what the credits bought and how many emails they backed.
  const vLedger=vaultOk?verifyLedger(state):{ledger:previous.capabilities?.verifier?.ledger||[],credits_per_email:previous.capabilities?.verifier?.credits_per_email??null};
  // Requests per stage so far (counts only); http_total also counts those made outside any stage.
  for(const [name,c] of Object.entries(http.by))if(stages[name])stages[name].http={...c};
  const httpTotal=Object.values(http.by).reduce((t,c)=>{for(const k in c)t[k]=(t[k]||0)+c[k];return t},{requests:0,ok:0,redirect:0,client_error:0,server_error:0,failed:0});
  httpTotal.outside_stages=http.by.other?.requests||0;
  // CC-5 / GA-2: whether Search Console and Bing work, not whether a key is saved. Codes, counts and our own domains only.
  const gscDenied=Number(gsc?.session?.stats?.errors?.no_permission)||0;
  const searchConsole={key:cfg.gsc,auth:googleAuthKind(env.GSC_SERVICE_ACCOUNT_JSON)||null,connected:!!gsc,properties:gsc?SITES.filter(s=>gsc.property(s.domain)).length:0,sites_without_access:gsc?SITES.filter(s=>!gsc.property(s.domain)).map(s=>s.domain):[],
    error:gscError,...(gscDenied?{denied:gscDenied}:{})};
  // Bing: from the quota reads in the vault; a locked vault shows only whether a key is saved ('unchecked'), never 'connected'.
  const bingCap=bingStatus({state:vaultOk?state:{},env,sites:SITES});
  connections.bing={status:bingCap.status};
  // GA-3: connected only when this cycle's vault shows a readable property and no account-level error.
  const ga=vaultOk?state.ga4:null,gaSites=Object.values(ga?.by_site||{});
  const analyticsCap={key:cfg.gsc,connected:!!ga&&!ga.error&&gaSites.some(x=>x?.property||x?.tracking),sites_tracking:gaSites.filter(x=>x?.tracking).length,
    sites_with_property:gaSites.filter(x=>x?.property||x?.tracking).length,error:cfg.gsc&&ga?.error?String(ga.error).slice(0,30):null};
  const summary={
    schema:'linkforge-autopilot/1',generated_at:NOW(),duration_s:Math.round((Date.now()-started)/1000),dry_run:cfg.dryRun,
    schedule:scheduleText(),
    capabilities:{ai_writer:aiWriter,vault:vaultOk,dataforseo:dfs.enabled,gmail:cfg.outreach.gmail&&gmailOk,connections,outreach_mode:cfg.outreach.mode,claude:!!cfg.claude.apiKey,gsc:cfg.gsc,search_console:searchConsole,bing:bingCap,analytics:analyticsCap,
      daily_send_cap:cfg.outreach.mode==='send'?dailyCap(state,cfg.outreach.dailyLimit):cfg.outreach.dailyLimit,
      verifier:{ready:verifierReady(cfg),providers:cfg.verifier.providers,key:cfg.verifier.providers.length>0,enabled:cfg.verifier.enabled,daily_limit:cfg.verifier.dailyLimit,
        used_today:state.email_verifier_usage?.[NOW().slice(0,10)]||0,balance:state.verifier_balance||null,catch_all_domains_skipped:Object.keys(state.catch_all_domains||{}).length,catch_all_option:vaultOk?(({open,reason,daily,used})=>({open,reason,daily,used}))(catchAllOpen(state)):{open:false,reason:'vault_locked',daily:catchAllPolicy().daily,used:null},
        // Catch-all domains verify() skips without a credit: those seen in the last 90 days (verifyLedger forgets older ones; CV-6).
        catch_all_domains_known:vaultOk?Object.values(state.catch_all_domains||{}).filter(t=>Date.now()-Date.parse(t)<90*864e5).length:previous.capabilities?.verifier?.catch_all_domains_known??null,
        hunter_daily_limit:cfg.verifier.hunterDailyLimit,hunter_used_today:state.hunter_usage?.[NOW().slice(0,10)]||0,ledger:vLedger.ledger,credits_per_email:vLedger.credits_per_email,
        // Learned outcomes by mail-host class (counts only; the classes are fixed names such as google or microsoft).
        by_mx_class:vaultOk?mxClassStats(state):previous.capabilities?.verifier?.by_mx_class||{}},
      // Pages whose search demand was recorded when their first email went out (the "before" for traffic around won links).
      asset_baselines:vaultOk?Object.keys(state.asset_baseline||{}).length:previous.capabilities?.asset_baselines??0},
    sender:senderSummary(cfg,{hold:rawEnv.OUTREACH_HOLD==='YES',configuredMode:configuredOutreachMode(rawEnv)}),
    ...(readiness?{send_readiness:readiness}:{}),
    ...(vaultOk?{partnership_pilot:{...pilotStatus(state),cite_first:citeFirstCounts(state)}}:previous.partnership_pilot?{partnership_pilot:previous.partnership_pilot}:{}),
    ...(vaultOk?{restoration:restorationCounts(state)}:previous.restoration?{restoration:previous.restoration}:{}),
    // Closed-loop outcomes per unique contacted publisher (cohorts.mjs): counts, matured rates with intervals, link origins.
    ...(vaultOk?{publisher_outcomes:publisherCohorts(state)}:previous.publisher_outcomes?{publisher_outcomes:previous.publisher_outcomes}:{}),
    setup:setupChecklist(cfg,{searchConsole,bing:bingCap,analytics:analyticsCap}),stages,http_total:httpTotal,
    // pages_crawled: sitemap URLs with a crawl record from the last 14 days; crawl_fetched: page requests this cycle (CC-1).
    totals:{sites:SITES.length,pages_crawled:cov('fresh_14d'),crawl_fetched:cov('fetched_now'),urls_discovered:crawl.reduce((n,s)=>n+(s.discovered||0),0),
      promotable:ranked.length,internal_suggestions:internal.length,promoting_now:chosen.length},
    spend:{today_usd:Number(dfs.spend("day").toFixed(4)),month_usd:Number(dfs.spend("month").toFixed(4)),daily_cap_usd:Number(dfs.dayCap.toFixed(4)),monthly_cap_usd:cfg.dfs.monthlyUsd,calls_this_run:dfs.calls,
      ...(brave?{brave:{requests_this_month:brave.used(),requests_today:brave.usedToday(),monthly_cap:brave.limit,requests_this_run:brave.calls}}:{}),
      // Numbers and fixed codes only: blocked is one of WebclawSearch's stop codes, paused one of WebclawSearch.paused()'s; a
      // plan balance that could not be read is balance_read:false (purchased packs are then not excluded), said only when a read
      // was sent: a locked vault, a value that is not a key or a rate-limit wait sends none.
      ...(webclaw?{webclaw:{credits_this_month:webclaw.used(),credits_today:webclaw.usedToday(),monthly_cap:webclaw.limit,credits_per_search:webclaw.perSearch,credits_this_run:webclaw.credits,searches_this_run:webclaw.calls,
        ...(webclaw.balance!=null?{plan_credits_left:webclaw.balance}:webclaw.balanceTried?{balance_read:false}:{}),...(webclaw.blocked?{blocked:webclaw.blocked}:{}),...(webclaw.paused()?{paused:webclaw.paused()}:{}),
        ...(wcTrouble&&['refused','bad_response'].includes(webclaw.blocked)?{stopped_cycles:wcTrouble}:{})}}:{}),
      balance_usd:Number.isFinite(dfs.balance)?Number(dfs.balance.toFixed(2)):null,...(externalSpend?{external:externalSpend}:previous.spend?.external?{external:previous.spend.external}:{})},
    outreach,
    // The funnel and outreach numbers are republished from an earlier cycle when the vault cannot be opened.
    funnel:f,funnel_stale:!vaultOk,history,learning:vaultOk?learningSummary(state,SITES):previous.learning||null,
    // pitchable / pitch_url: from every page worth pitching (best_urls below is only the portfolio's top 80).
    sites:crawl.map(s=>({domain:s.site,pages:s.pages.length,discovered:s.discovered,sitemaps:s.sitemaps.length,...(s.coverage?{coverage:s.coverage}:{}),...(s.sitemap_failed?{sitemap_failed:s.sitemap_failed}:{}),...(s.robots_access?{robots:s.robots_access}:{}),
      eligible:ranked.filter(a=>a.site===s.site).length,top:ranked.find(a=>a.site===s.site)?.url||null,
      pitchable:(pitchBySite.get(s.site)||[]).length,pitch_url:(pitchBySite.get(s.site)||[])[0]?.url||null})),
    best_urls:ranked.slice(0,80).map(({terms,...a})=>({...a,prospects:prospectsByAsset.get(a.url)||0,internal_link_suggestions:internalByAsset.get(a.url)||0,promoting:chosen.some(c=>c.url===a.url)})),
    internal_links:internal.slice(0,200),revenue_paths:revenuePaths.slice(0,100),indexation,search_performance:search,gsc_sitemaps:sitemaps,
    // GA-3: per own site, counts only (no revenue, pages, link domains or property ids); null before the first read.
    analytics:vaultOk?analyticsSummary(state.ga4,SITES):previous.analytics??null,
    google_index:vaultOk&&state.index_status?{...indexReport(state,SITES,ranked),index_hold:indexHoldSummary(indexHold)}:previous.google_index||null,
    bing:vaultOk&&state.bing?{submitted_total:Object.keys(state.bing.submitted||{}).length,last_run:stages.bing_submit?.result||null,errors:state.bing.errors||{}}:previous.bing||null,tuning:vaultOk?state.tuning||null:previous.tuning||null,
    // Backlinks in public are counts only (SEC-1): which publisher, page, title, anchor and target stay in the vault, where the
    // unlocked dashboard lists each link. Republished from an earlier cycle when the vault cannot be opened.
    backlinks:vaultOk?backlinkCounts(state,SITES):previous.backlinks||null,
    link_impact:vaultOk?linkImpactSummary(state):previous.link_impact||null, // GA-4: counts only (W2-C impact.mjs)
    log:logs.slice(-80),
  };
  // Remote control (public, counts and our own domains only): what the latest owner actions did (kept until the next ones, with
  // their time), and which of our sites are paused.
  // `recent`: the last 30 lists applied (input digest, time, counts; src 'pending' for a slot kept on GitHub), so a dashboard
  // sees whether its own dispatch or slot ran. `held`: lists a cycle could not apply because the vault was closed (DOA-2): not
  // applied, so not acknowledged; kept while the vault stays closed, gone once a cycle opens it.
  if(ownerRun||previous.owner_actions){
    const prev=previous.owner_actions&&typeof previous.owner_actions==='object'?previous.owner_actions:{},ok=r=>/^[0-9a-f]{16}$/.test(r?.input||'')&&Date.parse(r.at);
    const recent=[...(Array.isArray(prev.recent)?prev.recent:[]).filter(ok),
      ...(ownerRun?.lists||[]).map(r=>({input:r.input,at:r.at,applied:r.applied,rejected:r.rejected,...(r.src==='pending'?{src:'pending'}:{})}))].slice(-30);
    const held=vaultOk?[]:[...(Array.isArray(prev.held)?prev.held:[]).filter(ok),...(ownerRun?.held||[])].reverse().filter((r,i,a)=>a.findIndex(x=>x.input===r.input)===i).reverse().slice(-30);
    const {recent:_r,held:_h,slots:_s,...last}=ownerActions||prev;
    // `slots` (RC-1): the slots whose content this cycle applied (or found applied), and when the run started (GitHub's
    // run_started_at, from the workflow): a slot GitHub last wrote before that holds exactly what this cycle read, so a dashboard
    // may delete it, whichever device wrote it. Slot numbers and a time only. Never from a dry run (nothing is committed).
    const started=String(env.LINKFORGE_RUN_STARTED_AT||''),done=[...new Set(ownerRun?.done||[])].filter(n=>Number.isInteger(n)&&n>=1&&n<=PENDING_SLOTS.length).sort();
    const slots=vaultOk&&write&&!cfg.dryRun&&done.length&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(started)?{read_before:started,done}:null;
    summary.owner_actions={...last,recent,...(held.length?{held}:{}),...(slots?{slots}:{})};
  }
  summary.paused_sites=paused??(Array.isArray(previous.paused_sites)?previous.paused_sites.filter(d=>SITES.some(s=>s.domain===d)):[]);
  // Inflow by source over the last 7 days, from the daily history (counts only): which free and paid sources still find
  // publishers, qualify them and give an address the send rules accept.
  summary.sources7d=sourcesWindow(history,{now});
  // The vault's size and format are published (numbers only): the sealed file written this cycle, else the one on disk.
  // Replies read this cycle reach the dashboard with this summary: stamped so a "Mark handled" tapped before then settles none.
  if(write&&!cfg.dryRun&&vaultOk)markRepliesShown(state,summary.generated_at,{since:new Date(started).toISOString()});
  // A stopped stage still unwinding may record an email it had already started: seal only after it settles (bounded).
  if(unsettled.size){let g;await Promise.race([Promise.allSettled([...unsettled]),new Promise(res=>{g=setTimeout(res,STAGE_GRACE_MS)})]);clearTimeout(g);
    if(unsettled.size)log(`! ${unsettled.size} stopped stage(s) still running at seal time; their later changes are not saved this cycle`)}
  if(vaultOk)stampPermissionScopes(state);
  const sealer=write&&!cfg.dryRun&&vaultOk?vaultSealer(state,cfg.dataKey,{version:vaultWriteVersion(env),reuse:vaultReuse}):null,sealed=sealer?await sealer.seal():null;
  Object.assign(summary.capabilities,{vault_bytes:sealed?sealed.bytes:await stat(P.vault).then(s=>s.size,()=>null),vault_format:vaultFormat(sealed?.box||box),rebuild_required:vaultOk&&!!state.rebuild_required});
  // Self-diagnosis: what Autopilot cannot fix by itself, with the exact fix.
  // History and signals are counts only; the outcome rules (stalls, throughput, inflow) never fire on weekends, holds or dry runs.
  const signals={now:now.toISOString(),dry_run:cfg.dryRun,hold,paused_all:paused?.length>0&&SITES.every(s=>paused.includes(s.domain)),brake:env.OUTREACH_HOLD==='YES',mode:cfg.outreach.mode,reply_mode:cfg.outreach.replyMode,saturday:cfg.outreach.saturday,vault:{key:!!cfg.dataKey,open:vaultOk},
      ...(vaultOk?{discovery:state.discovery_log||[],paid_discovery:paidDiscovery,...replySignals(state,now),backlinks:lostSignal(state.backlinks,now),decisions:{restoration:summary.restoration||null,partnerships:summary.partnership_pilot?.decisions||null},index_hold:indexHoldSummary(indexHold),
        ...(state.rebuild_required?{rebuild_days:Math.max(0,Math.floor((now-Date.parse(state.rebuild?.requested_at||state.rebuild_required))/864e5))||0}:{})}:{})};
  summary.attention=diagnose({stages,capabilities:summary.capabilities,outreach:summary.outreach||{},funnel:summary.funnel||{},spend:summary.spend,held:cfg.outreach.mode==='off',noPitchSites,indexation,
    history,sender:summary.sender,signals});
  // Which watchdog rules this cycle could evaluate, so the issue notifier never reads a paused rule as "resolved".
  summary.watchdog=watchdogStatus({signals,stages});
  // SEC-1's last gate: only allowlisted top-level keys, and no address, secret-shaped token or foreign URL anywhere (each is
  // withheld, the rest is published). What it removed is counted, never quoted.
  const guard=guardPublicSummary(summary,{own:SITES.map(s=>s.domain)});
  if(guard.dropped_keys.length||guard.withheld){log(`! public summary: ${guard.dropped_keys.length} unlisted key(s) dropped${guard.dropped_keys.length?` (${guard.dropped_keys.join(', ')})`:''}, ${guard.withheld} value(s) withheld (${Object.entries(guard.kinds).map(([k,n])=>`${k} ${n}`).join(', ')})`);
    summary.log=logs.slice(-80)}
  summary.public_guard={dropped_keys:guard.dropped_keys.length,withheld:guard.withheld,kinds:guard.kinds};
  if(write&&!cfg.dryRun){
    await mkdir(dirname(P.summary),{recursive:true});
    const vault=sealer?await sealer.seal():null;if(vault)summary.capabilities.vault_bytes=vault.bytes;
    const vaultBytes=vault?Buffer.from(vault.text):await readFile(P.vault).catch(()=>null);
    if(vaultBytes)summary.capabilities.vault_sha256=createHash('sha256').update(vaultBytes).digest('hex');
    await writeFile(P.summary,redact(JSON.stringify(summary,null,1))+'\n');
    if(vault)await writeFile(P.vault,vault.text);
  }
  log(`autopilot finished in ${summary.duration_s}s`);
  return {summary,state};
}

function dryMailer(log){
  return {send:async({to})=>log(`[dry-run] would send to ${to}`),draft:async()=>log('[dry-run] would save Gmail draft'),
    imap:{recentHeaders:async()=>[]},close:async()=>{}};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(!existsSync(resolve(ROOT,'functions/_lib/sites.js'))){console.error('Run from the repository');process.exit(1)}
  useRepoSettingsFile();
  runAutopilot().catch(e=>{console.error('autopilot crashed:',e);process.exitCode=1});
}

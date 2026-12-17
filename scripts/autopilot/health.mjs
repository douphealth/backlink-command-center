/**
 * Self-monitoring and self-tuning. After every cycle Autopilot
 *  1. tunes its own search volume to the time it really had (backs off after an overrun,
 *     grows when there was headroom),
 *  2. publishes a short list of what it cannot fix by itself, with the exact fix,
 *     so nobody has to read logs to find out why links aren't coming in, and
 *  3. watches its own outcomes over time (sends per weekday, inflow, paid yield), so a stall is
 *     raised within about 2 weekdays instead of lasting until someone happens to look.
 * Everything published from here is counts only: no addresses, no prospect names or domains, no reply text.
 */
import {sendWindowOpen,sendPolicy} from './outreach.mjs';
import {ownerHold} from './owner-actions.mjs';
import {EXCHANGE_PAUSE_AT} from './exchange.mjs';
import {ownerDecisionPending,answerDue} from './replies.mjs';

export const TUNING={minQueries:8,maxQueries:40,step:4,start:24};
const DAY=864e5,MiB=1048576;
const EMAIL=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const isoDay=t=>new Date(t).toISOString().slice(0,10);
/** Monday to Friday (UTC) for a YYYY-MM-DD date or a timestamp. */
export const isWeekday=t=>{const d=new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(t))?`${t}T12:00:00Z`:t).getUTCDay();return d>0&&d<6};
/**
 * A day that can send (UTC): Monday to Friday, and Saturday while Saturday mornings are send windows (`saturday`: the owner's
 * SATURDAY_SENDS, signals.saturday; else the send policy in force). Sunday never sends.
 */
export const isSendDay=(t,saturday=sendPolicy().saturday)=>isWeekday(t)||saturday!==false&&new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(t))?`${t}T12:00:00Z`:t).getUTCDay()===6;
const plural=(n,one,many)=>`${n} ${n===1?one:many}`;
/** GitHub recommends keeping a repository under 1 GB, and strongly under 5 GB (KB, as GitHub reports a repository's size). */
export const REPO_WARN_KB=1e6,REPO_ACTION_KB=4e6;
/**
 * The repository's size in KB as GitHub reports it (GET /repos/{repo}, field size), or null when unknown. The workflow
 * measures it before the cycle ("Measure the repository size") and passes the number on as LINKFORGE_REPO_SIZE_KB.
 */
export function repoSizeKb(env=process.env){const v=String(env?.LINKFORGE_REPO_SIZE_KB??'').trim();return /^\d{1,12}$/.test(v)?Number(v):null}
const sum=(xs,f)=>xs.reduce((n,x)=>n+(Number(f(x))||0),0);

/** Next run's search budget from this run's prospect stage outcome. */
export function autotune(state,prospects,{envQueries}={}){
  state.tuning??={};
  if(envQueries!=null)return state.tuning.max_queries=envQueries; // an explicit owner setting always wins
  let q=Number(state.tuning.max_queries)||TUNING.start;
  const r=prospects?.result||{};
  const yieldPerQuery=r.queries?(r.candidates||0)/r.queries:null;
  if(prospects?.ok===false&&/time budget/.test(prospects.error||'')||r.deferred>0)q-=TUNING.step;      // ran out of time
  else if(r.queries>=8&&yieldPerQuery<0.2)q=Math.floor(q/2);                                         // searches find almost nothing new: stop paying for them
  else if(prospects?.ok&&r.queries>=q&&yieldPerQuery>=1&&(r.failed_queries||0)<=r.queries/4)q+=TUNING.step; // productive and used it all
  state.tuning.max_queries=Math.max(TUNING.minQueries,Math.min(TUNING.maxQueries,q));
  state.tuning.updated_at=new Date().toISOString();
  return state.tuning.max_queries;
}

// ---- Outcome history (inputs to the watchdog; all counts) ----

/** Real (non-draft) emails sent on one UTC day, from the stored send records. */
export function sendsOn(state,date){
  let first=0,fu=0;
  for(const p of Object.values(state.prospects||{}))for(const h of p.history||[])
    if(h.mode!=='draft'&&String(h.at||'').startsWith(date)){if(h.type==='initial')first++;else if(h.type==='followup')fu++}
  return {first_pitches:first,followups:fu,sent:first+fu};
}
/** First pitches sent that day that also offered a 3-way exchange (v8 ACQ-EX-2; variant *link_exchange). 0 with LINK_EXCHANGE=abc_replies or off. */
export const offersOn=(state,date)=>{let n=0;
  for(const p of Object.values(state.prospects||{}))for(const h of p.history||[])
    if(h.type==='initial'&&h.mode!=='draft'&&String(h.at||'').startsWith(date)&&/link_exchange/.test(String(h.variant||'')))n++;
  return n};
/**
 * True when at least one queued inbox is inside its recipient's business hours right now (a cycle that could have sent).
 * An inbox the owner holds (its site paused, its publisher skipped) could not have been emailed, so it never counts.
 */
export const inSendWindow=(state,now=new Date())=>Object.values(state.prospects||{}).some(p=>p.status==='ready'&&p.email&&p.domain&&!ownerHold(state,p)&&sendWindowOpen(p.domain,now));
/**
 * The day's history entry: one per UTC day, overwritten by every cycle that day. `base` holds the funnel and
 * the older fields; the outcome fields are counts only. Cycle counters add up over the day's cycles.
 */
export function dailyEntry(prev,base,{state,newWithEmail=0,readySendable=null,inWindow=false,cap=null,verifierUsed=0,sources=null}={}){
  const p=prev?.date===base.date?prev:{},s=sendsOn(state||{},base.date);
  // Per prospect source (counts only), added up over the day's cycles: what each source found, qualified and gave an address.
  const bySource=p.sources||sources?addSources(p.sources,sources):null;
  return {...base,first_pitches:s.first_pitches,followups:s.followups,sent:s.sent,verifier_used:Number(verifierUsed)||0,
    new_with_email:(Number(p.new_with_email)||0)+(Number(newWithEmail)||0),ready_sendable:readySendable,
    cycles:(Number(p.cycles)||0)+1,in_window_cycles:(Number(p.in_window_cycles)||0)+(inWindow?1:0),...(Number.isFinite(cap)?{cap}:{}),...(bySource?{sources:bySource}:{})};
}

// ---- Inflow by source (public, counts only) ----
/** Every prospect source, in the order the dashboard lists them (any other source discovery reports is added after these). */
export const SOURCES=['neighbour','cited','deepdive','hn','smallweb','search','linkgap','second_look'];
const SOURCE_FIELDS=['candidates','qualified','with_email'];
const SOURCE_NAME=/^[a-z][a-z_]{0,23}$/;
/** Add per-source count rows ({name:{candidates,qualified,with_email}}); unknown fields and odd names are dropped. */
function addSources(...rows){
  const out={};
  for(const r of rows)for(const [k,v] of Object.entries(r&&typeof r==='object'?r:{})){
    if(!SOURCE_NAME.test(k)||!v||typeof v!=='object')continue;
    const o=out[k]??={candidates:0,qualified:0,with_email:0};for(const f of SOURCE_FIELDS)o[f]+=Math.max(0,Math.floor(Number(v[f])||0));
    // W2-B: qualified pages that cite a competitor (a link-gap lead); the key exists only where one was counted.
    const cc=Math.max(0,Math.floor(Number(v.competitor_cited)||0));if(cc)o.competitor_cited=(o.competitor_cited||0)+cc;
  }
  return out;
}
/**
 * Per-cycle budget for a free source from its own last 7 days (sourcesWindow): a source that read at least `minCandidates`
 * pages and turned under `minYield` of them into a usable address keeps a probe of `probeShare` of its budget (at least 1),
 * so it is not switched off for good and recovers by itself once it finds addresses again. Dec 2026 audit: the second look
 * re-read 113 pages in 7 days and found 0 addresses; the link neighbourhood read 142 for 1.
 */
export const SOURCE_BUDGET={minCandidates:100,minYield:0.01,probeShare:0.25};
export function sourceBudget(window,name,base,{minCandidates=SOURCE_BUDGET.minCandidates,minYield=SOURCE_BUDGET.minYield,probeShare=SOURCE_BUDGET.probeShare}={}){
  const b=Math.max(0,Math.floor(Number(base)||0)),r=window?.[name],c=Math.max(0,Number(r?.candidates)||0),e=Math.max(0,Number(r?.with_email)||0);
  if(!b||c<minCandidates||e/c>=minYield)return {budget:b,reduced:false};
  return {budget:Math.max(1,Math.floor(b*probeShare)),reduced:true,candidates:c,with_email:e};
}
/**
 * This cycle's counts per source: discovery's result.sources (neighbour, cited, deepdive, hn, search, linkgap, ...) plus the
 * second look, which re-checks qualified pages that had no address (candidates: pages re-checked; with_email: addresses found).
 */
export function cycleSources(stages={}){
  const sl=stages.second_look?.result;
  return addSources(stages.prospects?.result?.sources,sl?{second_look:{candidates:sl.checked,qualified:0,with_email:sl.found}}:null);
}
/**
 * Inflow by source over the last `days` UTC days (today included) from the daily history: {name:{candidates,qualified,with_email}}
 * with a row for every known source, zero when it found nothing. Days before per-source counts were recorded add nothing.
 */
export function sourcesWindow(history,{days=7,now=new Date()}={}){
  const from=isoDay(now.getTime()-(days-1)*DAY);
  return addSources(Object.fromEntries(SOURCES.map(k=>[k,{}])),...(history||[]).filter(h=>String(h?.date||'')>=from).map(h=>h.sources));
}
/**
 * One record per cycle of what discovery found, last 12 cycles (vault only, counts only).
 * paid_queries: DataForSEO searches only (Webclaw and Brave searches are left out) that returned results; serp_candidates:
 * new sites those DataForSEO searches admitted (discoverProspects counts both per provider; a result without those counts
 * falls back to all searches minus Webclaw's and Brave's, and all search candidates);
 * with_email: new publisher addresses this cycle (new prospects with an address plus second-look finds).
 */
export function recordDiscovery(state,{stages={},spentUsd=0,now=new Date()}={}){
  const r=stages.prospects?.result||{};
  const entry={at:now.toISOString(),paid_queries:r.paid_queries??Math.max(0,(r.queries||0)-(r.fallback_queries||0)-(r.webclaw_queries||0)),candidates:r.candidates||0,serp_candidates:r.paid_new_domains??r.new_domains??0,
    linkgap_calls:r.linkgap_calls||0,with_email:(r.with_email||0)+(stages.second_look?.result?.found||0),spend:Number((Number(spentUsd)||0).toFixed(4))};
  state.discovery_log=[...(state.discovery_log||[]),entry].slice(-12);
  return entry;
}
/**
 * Paid searches that keep finding nothing are switched off for a while instead of being paid for. From 2026-11-06 to
 * 11-19 every Google result was discarded while queries were still bought (about $4.7). After `cycles` cycles with paid
 * searches and 0 new search candidates (cycles without paid searches neither count nor break the run), paid SERP
 * searches pause for `pauseDays` (state.paid_serp_paused_until, read by discovery); free sources keep running. Only
 * evidence gathered after the previous pause ended counts, so an expired pause is not re-armed by old records.
 */
export function paidDiscoveryBreaker(state,{now=new Date(),cycles=3,pauseDays=3}={}){
  const until=Date.parse(state.paid_serp_paused_until||'');
  if(until>now.getTime())return {dead:true,paused_until:state.paid_serp_paused_until,...(state.paid_serp_paused||{}),paused_now:false};
  const since=Number.isFinite(until)?until:0;
  const paid=(state.discovery_log||[]).filter(e=>Date.parse(e.at)>since&&e.paid_queries>0).slice(-cycles);
  if(paid.length<cycles||paid.some(e=>(e.serp_candidates??e.candidates??0)>0))return {dead:false};
  state.paid_serp_paused_until=new Date(now.getTime()+pauseDays*DAY).toISOString();
  state.paid_serp_paused={at:now.toISOString(),cycles:paid.length,queries:sum(paid,e=>e.paid_queries),spend_usd:Number(sum(paid,e=>e.spend).toFixed(2))};
  return {dead:true,paused_until:state.paid_serp_paused_until,...state.paid_serp_paused,paused_now:true};
}
/**
 * Reply-side counts for the watchdog (no addresses, no text): decisions the owner owes, replies nobody answered, and answers
 * Autopilot will send by itself once the recipient's window opens or tomorrow's credits arrive (answers_due: not the owner's,
 * R4R1-E2E-3; after a week of waiting such a reply is the owner's again).
 */
export function replySignals(state,now=new Date()){
  const t=now.getTime(),ps=Object.values(state.prospects||{}).filter(p=>p&&typeof p==='object'),pending=p=>ownerDecisionPending(p,t),owner=ps.filter(pending);
  const due=ps.filter(p=>p.awaiting_us&&!pending(p)&&answerDue(p,t));
  const owner_conditions={};for(const p of owner){const k=/^[a-z_]{1,20}$/.test(p.condition||'')?p.condition:'other';owner_conditions[k]=(owner_conditions[k]||0)+1}
  const since=owner.map(p=>Date.parse(p.last_reply_at||p.replied_at||'')).filter(Number.isFinite);
  const waiting=ps.filter(p=>p.awaiting_us&&!pending(p)&&!answerDue(p,t));
  // Only an answer that really sits in Gmail Drafts counts as drafted (an automatic send that failed is not one).
  // Only a draft really there counts: seen in Gmail Drafts this cycle (verifyDrafts), or saved within the last two hours (this cycle).
  const there=d=>t-Date.parse(d.verified_at||'')<2*36e5||t-Date.parse(d.at||'')<2*36e5;
  const drafted=waiting.filter(p=>p.reply_draft?.at&&p.reply_draft.mode==='draft'&&there(p.reply_draft)&&!(Date.parse(p.reply_draft.at)<Date.parse(p.last_reply_at||'')));
  return {owner_conditions,owner_oldest_days:since.length?Math.max(0,Math.floor((now.getTime()-Math.min(...since))/DAY)):null,
    replies_unanswered:waiting.length,replies_drafted:drafted.length,answers_due:due.length};
}

// ---- Self-diagnosis ----
const HOLD_WHY={only_non_editorial_inbox_published:'the only address is not on the publisher\'s contact/about page or is not an accepted inbox type',
  no_email_published:'the publisher publishes no email address at all (contact form only)',publisher_pages_unreachable:'the publisher pages could not be fetched',
  catch_all_domain:'the mail server accepts every address, so no inbox can be proven',mailbox_invalid:'the inbox does not exist',
  'mailbox_verifalia_free_credits_used_up':'today\'s free verification credits are used up','mailbox_verification_budget_exhausted':'today\'s verification limit is used up'};
const holdWhy=k=>HOLD_WHY[k]||String(k).replaceAll('_',' ');
/**
 * Which outcome rules this cycle could evaluate (published as summary.watchdog, read by notify.mjs): the stall and
 * throughput rules are quiet on weekends, holds, other modes, dry runs and a locked vault; the Gmail-block rule only
 * speaks when a send was attempted. A rule that did not run says nothing about whether its problem is fixed.
 */
export function watchdogStatus({signals={},stages={}}={}){
  const now=signals.now?new Date(signals.now):new Date(),vault_open=signals.vault?.open!==false;
  const reason=signals.dry_run?'dry_run':!vault_open?'vault_locked':signals.hold?'hold':signals.mode!=='send'?'not_sending':!isSendDay(now,signals.saturday??sendPolicy().saturday)?'weekend':null;
  return {quiet:!!reason,...(reason?{reason}:{}),vault_open,send_attempted:(Number(stages.outreach?.result?.attempted)||0)>0};
}
/** "weekdays", or "send days" when a Saturday (a send day while Saturday mornings send) is among them. */
const dayWord=days=>days.some(h=>new Date(`${h.date}T12:00:00Z`).getUTCDay()===6)?'send days':'weekdays';
/** Days that could have sent: send days (weekdays, and Saturdays while they send) before today with at least one in-window cycle in send mode without a hold. */
const sendDays=(history,today,saturday)=>history.filter(h=>h&&h.date<today&&isSendDay(h.date,saturday)&&(Number(h.in_window_cycles)||0)>0);

/**
 * What needs the owner, most important first. Public data: no addresses, no prospect names.
 * `history` is summary.history (one entry per UTC day); `signals` are count-only facts about this cycle:
 * {now, dry_run, hold, mode, reply_mode, vault:{key,open}, discovery:[...], paid_discovery, owner_conditions,
 *  owner_oldest_days, replies_unanswered, replies_drafted}. `sender` is summary.sender (booleans only).
 */
export function diagnose({stages={},capabilities={},outreach={},funnel={},spend={},held=true,noPitchSites=[],indexation=null,history=[],signals={},sender=null,repoKb=repoSizeKb()}){
  const out=[],add=(level,code,message,fix)=>out.push({level,code,message:String(message).replace(EMAIL,'[email]'),fix:String(fix).replace(EMAIL,'[email]')});
  const now=signals.now?new Date(signals.now):new Date(),today=isoDay(now),mode=signals.mode??outreach.mode;
  const v=capabilities.verifier||{},c=capabilities.connections||{};
  // A positive reply that waits for a decision is the only step between a pitch and a link: it goes first.
  const owner=Number(funnel.needs_owner)||0;
  if(owner>0){
    // Count only: which condition a publisher attached (a fee, a link back) is their private negotiation, and joined with
    // the public list of won links it would name a publisher that sold a link. The kinds show only in the unlocked vault.
    const days=signals.owner_oldest_days;
    add('action','owner_decision_pending',`${plural(owner,'publisher reply is','publisher replies are')} waiting for your decision${Number.isFinite(days)?`; the oldest has waited ${plural(days,'day','days')}`:''}. Autopilot never agrees to their terms by itself.`,
      'Read the thread in Gmail, or in the dashboard\'s Prospects tab (unlock the vault; "Needs your answer" rows sort first, with what each one asks for), and answer it yourself in the same thread. A fee needs your explicit approval; a link swap or guest post is your call.');
  }
  if(signals.vault?.key&&signals.vault.open===false)add('action','vault_locked','The private vault could not be opened with the saved key, so prospecting, outreach and reply reading are stopped, and the published funnel is from an earlier cycle.',
    'Restore the LINKFORGE_DATA_KEY secret that sealed public/data/vault.json (GitHub → Settings → Secrets and variables → Actions). Use "Create a new vault key" only if the old key is truly lost: a new vault forgets who was contacted and who opted out.');
  // A pending mailbox rebuild (a new vault) holds every send: pitches, follow-ups and automatic answers (rebuild.mjs).
  if(capabilities.rebuild_required){
    const rb=stages.rebuild,days=Number(signals.rebuild_days)||0,stuck=rb?.ok!==true||days>=2;
    const why=rb?.ok===false?`reading the mailbox failed (${String(rb.error||'unknown error').slice(0,100)})`:rb?.ok===null?`the mailbox could not be read (${String(rb.skipped||'').slice(0,100)})`
      :!rb?'the mailbox was not read this cycle':`the mailbox is still being read${rb.result?.why?` (${String(rb.result.why).replaceAll('_',' ').slice(0,100)})`:''}`;
    add(stuck?'action':'info','mailbox_rebuild_pending',`A new vault was started, so nothing is sent (no pitch, follow-up or automatic answer) until who was emailed and who opted out are restored from Gmail; ${why}${days?`. Pending for ${plural(days,'day','days')}`:''}.`,
      stuck?'Check the Gmail connection under ⚙ Settings (app password, IMAP on, the Sent Mail and All Mail folders visible to IMAP), then press Save & run now. Sending resumes by itself once the mailbox has been read back; never skip this step, it is what keeps opt-outs and the 90-day rule intact.'
        :'Handled automatically: sending resumes by itself once the mailbox has been read back.');
  }
  const blocked=stages.outreach?.result?.send_blocked;
  if(blocked){
    const why=({gmail_auth:'login refused',gmail_limit:'sending limit reached'}[blocked]||String(blocked)).replace(EMAIL,'[email]').slice(0,120);
    add('action','gmail_send_blocked',`Gmail refused to send (${why}), so sending stopped for the rest of this cycle.`,
      /auth|login|password|credential|53[45]/i.test(why)?'Create a new Gmail app password (Google Account → Security → App passwords) and save it under ⚙ Settings, then press Save & run now.'
      :/limit|quota|rate|too many|daily/i.test(why)?'Gmail\'s sending limit was reached. Sending resumes by itself on a later cycle; if this repeats, lower the daily limit under ⚙ Settings.'
      :'Open the Gmail account and check for a security alert or a sending block, then press Save & run now.');
  }
  // A whole site failing is the most expensive problem there is: Google drops URLs that keep answering 5xx.
  for(const s of indexation?.sites||[])if(s.alert&&s.server_error>=10)add('action','site_failing',`${s.site}: ${s.alert}`,
    'Fix the site itself first (hosting, database or plan limits, firewall). Links are not built to pages that fail, and this is re-checked every cycle.');
  // Webclaw still searches when it is neither stopped this cycle (blocked) nor out of budget for the period (paused: its monthly
  // cap, its plan credits, a rate-limit wait): only then do the texts below say Webclaw searches go on.
  const wc=spend.webclaw,wcOn=!!wc&&!wc.blocked&&!wc.paused;
  for(const [k,label] of [['dataforseo','DataForSEO'],['gmail','Gmail']])if(c[k]?.status==='rejected')
    add('action',`${k}_rejected`,k==='dataforseo'?(wcOn?'DataForSEO rejected the saved login, so DataForSEO searches and link-gap discovery are stopped; Webclaw searches and the free sources (link neighbourhood, pages we cite, second looks) keep running.'
      :'DataForSEO rejected the saved login, so paid searches and link-gap discovery are stopped; the free sources (link neighbourhood, pages we cite, second looks) keep running.')
      :`${label} rejected the saved login, so that part of the pipeline is stopped.`,`Re-enter the ${label} credentials under ⚙ Settings.`);
  // v8 CC-5 / GA-2: Search Console and Bing are optional, so only a saved key that does not work is raised, with the exact fix.
  // Codes and our own domains only: never the service account's client_email or Google's answer.
  const sc=capabilities.search_console,bi=capabilities.bing,names=(l,max=5)=>l.slice(0,max).join(', ')+(l.length>max?` and ${l.length-max} more`:'');
  // A Google sign-in (auth 'user', saved by the dashboard's Connect Google) has no service account and no client_email to add.
  const user=sc?.auth==='user';
  if(sc?.key&&!sc.connected&&(sc.error==='oauth_rejected'||sc.error==='invalid_key')&&user)add('action','gsc_rejected','Google ended the saved Google sign-in (access was revoked, the account password changed, or the sign-in client was left in Testing, where sign-ins last 7 days), so index status, clicks and impressions are not read.',
    'Open the dashboard\'s Connect Google page (/google-connect) and sign in again; in Google Auth Platform → Audience, make sure the app is In production. See OPERATIONS.md, Connect Search Console, Bing and Google Analytics.');
  else if(sc?.key&&!sc.connected&&(sc.error==='oauth_rejected'||sc.error==='invalid_key'))add('action','gsc_rejected',sc.error==='invalid_key'?'The saved Search Console key is not a usable service-account JSON key, so index status, clicks and impressions are not read.':'Google refused the saved Search Console key (the key was deleted or disabled, or its service account was removed), so index status, clicks and impressions are not read.',
    'Create a new JSON key for the same service account (Google Cloud console → IAM & Admin → Service accounts → Keys → Add key → JSON) and paste the whole file in ⚙ Settings → Search Console. See OPERATIONS.md, Connect Search Console, Bing and Google Analytics.');
  else if(sc?.key&&!sc.connected&&sc.error==='api_disabled')add('action','gsc_api_disabled','The Google Search Console API is not enabled in the Google Cloud project of the saved key, so index status, clicks and impressions are not read.',
    `Google Cloud console → ${user?'your sign-in client\'s':'the key\'s'} project → APIs & Services → Library → enable Google Search Console API. The next cycle connects by itself.`);
  else if(sc?.key&&(sc.error==='no_permission'||sc.connected&&(sc.sites_without_access?.length||Number(sc.denied)>0))){
    const miss=Array.isArray(sc.sites_without_access)?sc.sites_without_access:[],denied=Number(sc.denied)||0;
    add('warn','gsc_no_access',[miss.length?`${user?'The signed-in Google account':'The Search Console service account'} cannot read ${plural(miss.length,'of our sites','of our sites')}: ${names(miss)}.`:'',
      denied?`Google refused ${plural(denied,'request','requests')} for lack of permission this cycle.`:'',!miss.length&&!denied?(user?'The signed-in Google account may not read any Search Console property.':'The Search Console service account may not read any property.'):''].filter(Boolean).join(' ')+' Those sites have no Google index status, clicks or impressions.',
      user?'Add each site named in Search Console with the Google account you signed in with (or give that account Full access to its property). If you signed in with the wrong account, sign in again on the Connect Google page.'
      :'Search Console → each property named (the Domain property if you have one) → Settings → Users and permissions → Add user → the service account\'s address from the key, permission Restricted. If a property still refuses requests (URL Inspection), raise it to Full.');
  }
  if(bi?.key&&bi.status==='rejected')add('action','bing_site_missing','Bing Webmaster Tools refused the saved API key for every site (the key is wrong, or no site of ours is verified in that account), so nothing is submitted to Bing.',
    'Bing Webmaster Tools → Settings → API access → API key → Generate, paste it in ⚙ Settings → Bing; add the sites first (Add site → Import from Google Search Console verifies them all).');
  else if(bi?.key&&bi.status==='partial'&&bi.missing?.length)add('warn','bing_site_missing',`Bing Webmaster Tools does not know ${plural(bi.missing.length,'of our sites','of our sites')}: ${names(bi.missing)}. Their new and changed pages are not submitted to Bing.`,
    'Bing Webmaster Tools → Add site → Import from Google Search Console (verifies all of them at once), or add each https:// address. The next day\'s cycle submits them by itself.');
  // Webclaw is not a connection (a rejected key must not fail the connections stage): its own code, from spend.webclaw.blocked.
  const wcb=wc?.blocked;
  if(wcb==='rejected'||wcb==='not_allowed'||wcb==='not_a_key')add('action','webclaw_rejected',wcb==='rejected'?'Webclaw rejected the saved API key (HTTP 401), so Webclaw searches are stopped; DataForSEO within its caps, Brave if a key is saved, and the free sources keep running.'
    :wcb==='not_a_key'?'The saved Webclaw API key is not a Webclaw key: it is the vault key or a GitHub token, or it holds a character no API key has (a space, a typographic dash or an invisible character copied with it), so nothing was sent to Webclaw and its searches are stopped; the other sources keep running.'
    :'Webclaw refused searches with the saved API key (HTTP 403: the plan or the key\'s scope does not include search), so Webclaw searches are stopped; the other sources keep running.',
    'Copy an API key with search access from your Webclaw account and save it under ⚙ Settings as "Webclaw API key", then press Save & run now.');
  // Out of budget for the period is never silent: no plan credits left (purchased packs are never spent) is worth a look, since
  // the balance read is advisory; the owner's own monthly cap is a note. A rate-limit wait ends by itself. A cap under one search
  // is Webclaw switched off: it never resumes by itself, so the note says so instead of "next month".
  if(wc?.paused==='off')add('info','webclaw_paused',`WEBCLAW_MONTHLY_CREDITS (${Number(wc.monthly_cap)||0} credits) is below one search (${Number(wc.credits_per_search)||10} credits), so Webclaw is off: nothing is sent to it, and the other sources keep running.`,
    'Nothing to do if you switched Webclaw off on purpose. To use it, set the repository variable WEBCLAW_MONTHLY_CREDITS to at least 10, within your Webclaw plan (or delete it for the default, 4,000).');
  else if(wc?.paused==='plan_credits')add('warn','webclaw_paused','Webclaw reports no plan credits left beyond purchased credit packs, which are never spent, so Webclaw searches wait for the plan\'s next monthly credits; DataForSEO within its caps, Brave if a key is saved, and the free sources keep running.',
    'Nothing to do if the plan\'s credits are used up. If your Webclaw dashboard shows plan credits left, a developer checks how scripts/autopilot/search.mjs reads the balance (checkBalance).');
  else if(wc?.paused==='monthly_cap')add('info','webclaw_paused',`Webclaw's monthly budget (WEBCLAW_MONTHLY_CREDITS, ${Number(wc.monthly_cap)||0} credits) is used up, so Webclaw searches resume next month; the other sources keep running.`,
    'Raise the repository variable WEBCLAW_MONTHLY_CREDITS, within your Webclaw plan, only if you want more searches this month.');
  // Requests refused or an unexpected answer cycle after cycle: the endpoint or its fields have probably changed.
  if((wcb==='refused'||wcb==='bad_response')&&(Number(wc.stopped_cycles)||0)>=2)add('warn','webclaw_format',`Webclaw ${wcb==='refused'?'refused the search requests':'answered the searches in an unexpected shape'} in ${Number(wc.stopped_cycles)} cycles in a row, so its search API has probably changed (the endpoint or the result fields); Webclaw searches stop each cycle while the other sources keep running.`,
    'A developer compares one raw Webclaw search answer with scripts/autopilot/search.mjs (the /v1/search request and the results\' url, title and snippet fields) and updates it.');
  if(!v.ready)add('action','verifier_off',v.key?'Inbox verification is switched off (daily limit is 0), so no email can ever be sent.':'No inbox verifier is connected, so no email can ever be sent.',
    v.key?'Set "Mailbox checks per day" to 25 under ⚙ Settings (or leave it blank for 25, the Verifalia free plan\'s daily credits).':'Add a free Verifalia login under ⚙ Settings.');
  // The verifier's most recent answer is the truth: old hold reasons never override a later successful login.
  const denied=v.balance?v.balance.error||'':(Object.keys(outreach.holds||{}).find(k=>/verifalia_(login_rejected|permission_denied)/.test(k))||'').replace(/^mailbox_verifalia_/,'');
  if(denied==='permission_denied')add('action','verifier_permission',
    `Verifalia accepted the login but the user is not allowed to ${v.balance?.endpoint==='submit_validation'?'submit email verifications':'view the credits balance'} (HTTP 403), so no inbox can be verified.`,
    'In app.verifalia.com → Users, edit the user saved under ⚙ Settings and allow both "view credits balance" and "submit/retrieve email validations" (or save your main account login instead). A browser app key will not work: it cannot read the balance.');
  else if(denied==='login_rejected'||stages.preverify?.ok===false&&/login/.test(stages.preverify.error||''))add('action','verifier_rejected',
    'Verifalia rejected the saved login (HTTP 401), so no inbox can be verified or emailed.',
    'Check, in this order: (1) the account email is confirmed; (2) you saved the Verifalia USERNAME shown in app.verifalia.com → Users (may differ from your sign-up email) and its password, with no extra spaces; (3) two-factor authentication is OFF for that user (create a dedicated API user without 2FA). Then re-save under ⚙ Settings and press Save & run now.');
  // Proofs last 24 h and no inbox is verified while outreach is off, so this only names proofs bought while sending was on.
  // Under the deliberate OUTREACH_HOLD brake it is a note, not a request to switch sending back on.
  if(held&&outreach.mode==='off'&&(outreach.verified_ready||0)>0)
    add(signals.brake?'info':'action','hold_with_verified',`${outreach.verified_ready} verified inboxes are ready, but outreach is off${signals.brake?' (OUTREACH_HOLD=YES)':''}; their proofs expire within 24 hours.`,
      signals.brake?'Nothing to do while the brake is on on purpose. To send again, remove the OUTREACH_HOLD repository variable.':'Set the outreach mode to Hands-free under ⚙ Settings, and make sure repository variable OUTREACH_HOLD is not YES.');
  const holds=outreach.holds||{},heldCount=Object.values(holds).reduce((a,b)=>a+b,0);
  const topHold=Object.entries(holds).sort((a,b)=>b[1]-a[1])[0]||null;
  // ---- Outcome watchdog: sending that should happen but does not. Never on weekends, deliberate holds, dry runs or a locked vault. ----
  const saturday=signals.saturday??sender?.saturday??sendPolicy().saturday;
  const quiet=!!signals.dry_run||!!signals.hold||mode!=='send'||!isSendDay(now,saturday)||signals.vault?.open===false;
  // Inboxes the owner holds from the dashboard (a paused site, a skipped publisher) cannot be emailed: they are not "ready" here.
  const ready=Math.max(0,(Number(funnel.ready)||0)-(Number(outreach.held_owner)||0));let stalled=false;
  if(!quiet&&v.ready&&ready>0){
    const days=sendDays(history,today,saturday).slice(-2),base=days.length===2?history.filter(h=>h.date<days[0].date).at(-1):null;
    const recent=days.length===2&&Date.parse(today)-Date.parse(days[1].date)<=4*DAY; // Friday counts on Monday, older stretches do not
    const capUsed=days.length===2&&days.every(h=>Number.isFinite(h.sent)&&h.cap>0&&h.sent>=h.cap); // follow-ups filled the cap: not a stall
    if(recent&&!capUsed&&Number.isFinite(base?.contacted)&&(Number(funnel.contacted)||0)<=base.contacted){
      stalled=true;
      // Stable wording within a day (the issue body is rewritten only when this text changes).
      const credits=days.every(h=>Number.isFinite(h.verifier_used))?`${sum(days,h=>h.verifier_used)} verification credits were used on those days (daily limit ${v.daily_limit||0})`:`${v.used_today||0} of ${v.daily_limit||0} verification credits used today`;
      const skipped=stages.outreach?.skipped?` The outreach stage was skipped: ${String(stages.outreach.skipped).slice(0,120)}.`
        :stages.outreach?.result?.blocked_reason?` Sending was blocked: ${String(stages.outreach.result.blocked_reason).replaceAll('_',' ')}.`:'';
      // Out of credits with Verifalia's free balance at 0 (or fewer used than the daily limit): the credits were never there.
      const outOf=!!(stages.outreach?.result?.out_of_credits||stages.preverify?.result?.out_of_credits),used=days.every(h=>Number.isFinite(h.verifier_used))?sum(days,h=>h.verifier_used):null;
      const empty=outOf&&!v.balance?.error&&(Number(v.balance?.free_credits)===0||(used!=null&&v.daily_limit>0&&used<v.daily_limit*days.length));
      const reset=String(v.balance?.reset_in||'').replace(/[^0-9:.]/g,'').slice(0,12);
      add('action','sending_stalled',`No new publisher was emailed on the last 2 ${dayWord(days)} with open send windows, although ${ready} prospects are ready (${outreach.verified_ready||0} verified now).${empty?` Verifalia's free credit balance was empty${reset?` (it resets in ${reset})`:''}, so no inbox could be verified.`:topHold?` Most held inboxes wait because ${holdWhy(topHold[0])} (${topHold[1]}).`:''} ${credits}.${skipped}`,
        empty?'Check the Verifalia account (app.verifalia.com → Credits): whether the free plan and its daily credits are still active, and whether another tool or user spends the same free credits (give Autopilot its own sub-user). Autopilot uses only free credits unless VERIFALIA_ALLOW_PAID=YES, which is your decision.'
          :'Autopilot keeps retrying every cycle. If the outreach stage is skipped, fix that setting under ⚙ Settings; if credits run out before any inbox passes, the queue needs fresher, author-level addresses. To pause sending on purpose, set repository variable OUTREACH_HOLD=YES (this alert then stays quiet).');
    }
  }
  if(!quiet&&!stalled&&v.ready&&ready>0){
    const days=sendDays(history,today,saturday).filter(h=>Number.isFinite(h.sent)).slice(-5);
    if(days.length===5&&Date.parse(today)-Date.parse(days[4].date)<=4*DAY){
      const sent=sum(days,h=>h.sent),cap=sum(days,h=>Number.isFinite(h.cap)?h.cap:capabilities.daily_send_cap);
      if(cap>0&&sent<0.4*cap){
        const dry=days.filter(h=>v.daily_limit>0&&h.verifier_used>=v.daily_limit).length;
        add('warn','low_throughput',`${plural(sent,'email','emails')} went out over the last 5 ${dayWord(days)}, ${Math.round(100*sent/cap)}% of the ${cap} the daily cap allowed, while ${ready} prospects are ready.${dry?` Verification credits ran out on ${dry} of those days.`:''}${topHold?` Most held inboxes wait because ${holdWhy(topHold[0])}.`:''}`,
          'Usually the verification credits and the pass rate of queued inboxes set this ceiling (catch-all and unknown answers never pass). Fresher, author-level addresses raise it; a larger verification budget is your decision (paid credits stay off unless VERIFALIA_ALLOW_PAID=YES).');
      }
    }
  }
  // The breaker reads DataForSEO's searches only, and its pause stops only DataForSEO: while Webclaw can search (wcOn), it keeps
  // spending the plan's credits through the pause, so the texts name DataForSEO instead of "paid search".
  const pd=signals.paid_discovery;
  if(pd?.dead){const who=wcOn?'DataForSEO searches':'Paid searches',paused=wcOn?'DataForSEO searches are paused':'paid search is paused';
    add('action','paid_discovery_dead',`${who} in the last ${plural(pd.cycles||3,'cycle','cycles')}${Number.isFinite(pd.queries)?` (${plural(pd.queries,'query','queries')}, ${(Number(pd.spend_usd)||0).toFixed(2)} USD)`:''} found 0 new sites, so ${paused} until ${String(pd.paused_until||'').slice(0,16).replace('T',' ')} UTC; ${wcOn?'Webclaw searches and the free sources continue':'free sources continue'}.`,
    `Usually the search provider changed its result format or the searches are exhausted: check one raw DataForSEO SERP response against scripts/autopilot/serp-unwrap.mjs. ${wcOn?'DataForSEO searches resume by themselves':'Paid search resumes by itself'} after the pause, and this alert returns if it still finds nothing.`)}
  if(heldCount>=3){
    const [top,n]=topHold;
    add('info','holds',`${heldCount} queued inboxes are held; most often (${n}) because ${holdWhy(top)}.`,
      'Handled automatically; held inboxes are re-checked after 3 days.');
  }
  // Fresh verifiable addresses are the next bottleneck after verification: say so before the queue runs dry.
  // With every site paused from the dashboard, the free sources (deep-dive, HN) stop by design: no inflow is no news then.
  if(signals.vault?.open!==false&&!signals.paused_all){
    const dl=Array.isArray(signals.discovery)?signals.discovery:[];let zero=0;for(let i=dl.length-1;i>=0&&!(dl[i]?.with_email>0);i--)zero++;
    const pool=Number(outreach.to_verify),limit=Number(v.daily_limit)||0;
    const poolLow=mode==='send'&&!signals.hold&&v.ready&&limit>0&&Number.isFinite(pool)&&pool<2*limit;
    if(zero>=3||poolLow)add('warn','prospect_inflow_low',[zero>=3?`No new publisher addresses were found in the last ${zero} cycles`:'',
      poolLow?`only ${plural(pool,'queued inbox is','queued inboxes are')} left to verify, under 2 days of verification credits (${limit} a day)`:''].filter(Boolean).join('; ').replace(/^./,x=>x.toUpperCase())+'.',
      'Free sources (the link neighbourhood and second-look checks) keep running by themselves. More inflow needs your decision on funding discovery: a Webclaw API key (or a higher WEBCLAW_MONTHLY_CREDITS within your Webclaw plan), a DataForSEO top-up within the existing caps, or a Brave Search key.');
  }
  const vb=Number(capabilities.vault_bytes);
  if(Number.isFinite(vb)&&vb>=15*MiB)add(vb>=22*MiB?'action':'warn','vault_size',`The sealed vault is ${(vb/MiB).toFixed(1)} MiB. Cloudflare Pages rejects any file over 25 MiB, so every dashboard deploy fails once it gets there.`,
    'Outreach keeps running either way. Old rejected prospects are pruned automatically; if the size keeps rising, a developer must shrink or move public/data/vault.json before it reaches 25 MiB.');
  // Every cycle commits the sealed vault again (about 2 MB that git cannot compress against earlier versions), so the
  // repository grows by roughly 15 MB a day, and every Cloudflare Pages build clones all of it (OPERATIONS.md).
  if(Number.isFinite(repoKb)&&repoKb>=REPO_WARN_KB)add(repoKb>=REPO_ACTION_KB?'action':'warn','repo_size',
    `The repository is ${(repoKb/1e6).toFixed(2)} GB. GitHub recommends staying under 1 GB (and strongly under 5 GB), and every Cloudflare Pages build clones all of it. Each cycle adds about 2 MB, because the sealed vault is committed again and git cannot compress it against earlier versions.`,
    'Nothing breaks yet, and outreach keeps running. A developer should move public/data/vault.json out of main\'s history (OPERATIONS.md, "Repository growth"). Removing the history that is already there needs a history rewrite, which is your decision.');
  if(mode==='send'&&sender&&(!sender.postal_address||!sender.sender_name)){
    const missing=[!sender.sender_name&&'a sender name (SENDER_NAME)',!sender.postal_address&&'a postal address for the email footer (SENDER_POSTAL_ADDRESS)'].filter(Boolean);
    add('action','sender_identity_incomplete',`Hands-free sending is on without ${missing.join(' and without ')}, so nothing is sent.`,
      'Add it under ⚙ Settings (a P.O. box or a registered mailbox service works for the postal address). CAN-SPAM wants a valid postal address in every commercial email, so automatic pitches and follow-ups wait until it is set; nothing else stops.');
  }
  // Every cycle while a reply waits (also the one that drafted its answer): a draft is not an answer until the owner sends it.
  const waiting=Number(signals.replies_unanswered??funnel.awaiting_reply)||0,rd=stages.reply_drafts;
  if(waiting>0){
    const drafted=Math.min(waiting,Number(signals.replies_drafted)||0);
    const why=drafted>=waiting?`${drafted===1?'its answer is':'their answers are'} drafted in Gmail Drafts, waiting for you to send`
      :signals.reply_mode==='off'?'automatic reply drafts are off (REPLY_MODE=off)':rd?.ok===false?'drafting an answer failed this cycle'
      :rd?.skipped?`reply answering was skipped (${String(rd.skipped).slice(0,80)})`:!rd?'no reply answering ran this cycle':'no answer could go out by itself or be found in Gmail Drafts, so answer in the Gmail thread';
    add('warn','replies_waiting',`${plural(waiting,'publisher reply is','publisher replies are')} waiting for an answer; ${why}${drafted&&drafted<waiting?` (${drafted} already drafted)`:''}.`,
      `Answer in the same Gmail thread${drafted?' (the drafts are in Gmail Drafts: edit and send them)':''}, or see the dashboard\'s Prospects tab. A reply is the only step between a pitch and a link.`);
  }
  // Journalist requests matched this cycle (journo.mjs): an action, so the owner is emailed (GitHub issue) within the cycle; an
  // answer in the first hours is what gets quoted. Counts and our own domains only.
  const jr=stages.journo_requests?.result;
  if(jr?.drafted>0){
    const sitesList=Object.keys(jr.by_site||{}).slice(0,4).join(', ');
    add('action','journo_requests',`${plural(jr.drafted,'journalist request matches','journalist requests match')} your sites (${sitesList}): ${jr.drafted===1?'its answer outline is':'their answer outlines are'} in Gmail Drafts.`,
      'Open Gmail Drafts, write your own first-hand answer in place of the outline and send it today: journalists pick from the first answers. Each draft has the brief, the journalist\'s contact and the page of yours to cite.');
  }
  // Give first (cite-first.mjs): citations the owner adds in WordPress before those publishers are pitched. New ones are an action
  // (GitHub issue, so the owner hears of them); the pitches wait at most 10 days for them. Counts only.
  const cf=stages.cite_first?.result;
  if(cf?.open>0)add(cf.proposed>0?'action':'info','cite_first',`${plural(cf.open,'citation waits','citations wait')} for you to add in WordPress${cf.proposed>0?` (${cf.proposed} new)`:''}: each is one link from an article of yours on another of your sites to a publisher's page on the same subject, before that publisher is pitched.`,
    'Open the dashboard (Prospects tab, "Citations to add"), add each link in the named article as an ordinary source link, and update the post. Autopilot checks the page every cycle; once the link is live the pitch goes out and says your article already cites theirs. Not added within 10 days: the pitch goes out without it.');
  // Answers to our outreach that match no prospect (outreach.mjs processReplies, strong ties only: our message id, our subject,
  // a publisher we emailed). Nothing answers them automatically, so the owner is told (counts only; the vault keeps the rest).
  const unmatched=Number(outreach.unmatched_replies?.last_7d)||0;
  if(unmatched>0)add('warn','replies_unmatched',`${plural(unmatched,'reply','replies')} to your outreach in the last 7 days could not be tied to a publisher Autopilot pitched (another address or a colleague answered), so nothing was drafted or sent for ${unmatched===1?'it':'them'}; follow-ups to a publisher ${unmatched===1?'it is':'they are'} tied to are stopped.`,
    'Search Gmail for recent replies to your pitches (your subject lines, or "Re:") from addresses you did not write to, and answer them yourself in the same thread.');
  // 3-way exchanges: a publisher who linked to us is owed the return link the owner promised (counts only; which publisher
  // and which of our pages live in the vault). Offers pause by themselves while EXCHANGE_PAUSE_AT or more are overdue.
  // One code for every return link owed: a warning while they are only due, escalated to an action once any is overdue (notify.mjs
  // then adds one "Escalated" comment), and closed only when none is owed. Both counts are in the message.
  const xOverdue=Number(funnel.exchanges_overdue)||0,xOwed=Math.max(xOverdue,Number(funnel.exchanges_owed)||0),xDue=xOwed-xOverdue;
  if(xOverdue>0)add('action','exchange_owed',`${plural(xOverdue,'return link you promised is','return links you promised are')} overdue; the ${xOverdue===1?'publisher':'publishers'} already linked to you${xDue?`. ${plural(xDue,'more is','more are')} due within 7 days of their link`:''}. Open Prospects > Exchanges to see exactly where to add each one.`,
    'Unlock the vault on the dashboard, open Prospects > Exchanges and add each link as shown there: a contextual link to their article from the page of your other site that is named. Autopilot finds it on the next crawl and closes this alert.');
  else if(xOwed>0)add('warn','exchange_owed',`${plural(xOwed,'publisher has','publishers have')} linked to you in a link exchange; the return link you promised is due within 7 days of their link (none is overdue yet).`,
    'Unlock the vault on the dashboard, open Prospects > Exchanges and add each link from the page shown there. Autopilot verifies it from the crawl by itself.');
  // v8 BL-7: links confirmed lost in the last 7 days (two strikes, backlinks.mjs), counts and reasons only; the pages stay in the vault.
  const bl=signals.backlinks,blN=Number(bl?.lost_7d)||0;
  if(blN>0)add('warn','backlinks_lost',`${plural(blN,'backlink','backlinks')} lost in the last 7 days (${[['page_gone','page gone'],['link_removed','link removed'],['redirected','redirected']].filter(([k])=>Number(bl[k])>0).map(([k,l])=>`${Number(bl[k])} ${l}`).join(', ')||'reason not recorded'}).`,
    'Unlock the dashboard and open the Backlinks list to see each page and why. Any note to an editor goes through the normal outreach approval and suppression rules.');
  // A site Google has largely dropped (index-guard.mjs): its pitches wait, because links to pages Google does not index earn nothing.
  for(const h of (Array.isArray(signals.index_hold)?signals.index_hold:[]).slice(0,5))
    add('action','site_not_indexed',`${h.site}: only ${h.indexed} of ${h.checked} recently inspected pages are in Google's index, so its pitches wait until Google indexes it again.`,
      'In Search Console for this site check Manual actions and Security issues, then inspect a few URLs live (rendering, canonical, robots). A site-wide drop is a site problem (penalty, quality, host or rendering), not something backlinks fix.');
  // The owner's decision queue (one-tap actions on the dashboard): confirmed fixes on our own pages first (link equity already
  // earned and leaking), then fixes whose live check failed, then draft-only partnership proposals waiting for a decision.
  const rs=signals.decisions?.restoration,ps=signals.decisions?.partnerships;
  const fixes=Math.max(0,(Number(rs?.open_ours_confirmed)||0)-(Number(rs?.owner_applied)||0)),failedFix=Number(rs?.validation_failed)||0;
  if(fixes>0)add('action','restoration_fixes',`${plural(fixes,'page of yours that backlinks point to fails','pages of yours that backlinks point to fail')} (confirmed by repeated checks): each has an exact fix waiting.`,
    'Unlock the vault, open Backlinks > Restoration proposals, apply the 301 (or restore the page) with the backup and rollback shown, then tap "I applied it": the next run checks the live page and closes it only if the fix is there.');
  if(failedFix>0)add('warn','restoration_check_failed',`${plural(failedFix,'fix you marked applied is','fixes you marked applied are')} not live yet: the check still sees the old answer.`,
    'Open Backlinks > Restoration proposals: each says what the check saw (still 404, a 302 instead of a 301, the wrong page, a noindex). Correct it and tap "Check again".');
  const waitingP=Number(ps?.waiting)||0,approvedP=Number(ps?.approved_unsent)||0;
  if(waitingP>0)add('info','partnership_decisions',`${plural(waitingP,'partnership proposal waits','partnership proposals wait')} for your decision${approvedP?` (${approvedP} approved, not sent yet)`:''}.`,
    'Unlock the vault, open Prospects > Partnership proposals and approve or reject each one. Nothing is sent by Autopilot: an approved draft is yours to send from Gmail.');
  // Proactive 3-way offers (LINK_EXCHANGE=abc, an owner opt-in; the default since 2026-12-07 is abc_replies) are the owner's choice:
  // an info line that says what is offered and how it is capped, not a warning.
  if(sender?.exchange_proactive===true&&sender?.link_exchange!=='off')add('info','exchange_offers_proactive','Proactive link-exchange offers are on: first pitches, contact-form messages and follow-ups may offer a return link from a related page on another site of yours (never the site they link to), and exchange answers may go out by themselves. Offers are capped per partner site per month and per partner page, and pause while promised return links are overdue, because Google\'s spam policies count excessive link exchanges as a link scheme.',
    'To offer an exchange only when a publisher asks for something in return (as a draft for you), open ⚙ Settings and set LINK_EXCHANGE to abc_replies, or to off for no exchange at all. Offers already made are still tracked and honoured.');
  if(xOverdue>=EXCHANGE_PAUSE_AT&&sender?.link_exchange!=='off')add('info','exchanges_paused',`New link-exchange offers are paused while ${plural(xOverdue,'promised return link is','promised return links are')} overdue; pitches still go out, asking for the link only.`,
    `Add the overdue return links (Prospects > Exchanges). Offers resume by themselves once fewer than ${EXCHANGE_PAUSE_AT} are overdue.`);
  // Contact-form-only publishers: messages prepared for the owner to paste (forms.mjs). Autopilot never submits a form.
  // A full backlog (FORM_QUEUE_BACKLOG, forms.mjs) holds new messages until the owner marks some sent or skipped: said here, still
  // at 'info' level (the queue is optional, and the cap already stops publishers being used up by messages nobody pastes).
  const forms=Number(outreach.form_queue?.ready)||0,formsFull=stages.forms?.result?.held==='owner_queue_full';
  if(forms>0)add('info','forms_ready',`${plural(forms,'contact-form message is','contact-form messages are')} prepared for you to paste (these publishers publish no email address).${formsFull?` The queue is full (${Number(stages.forms.result.waiting)||forms} waiting): no new messages until you mark some sent or skipped.`:''}`,
    'Optional: unlock the vault on the dashboard, where each message shows the publisher\'s contact-form link and the text to paste. Autopilot never submits a form itself.');
  if(noPitchSites.length)add('warn','no_pitchable_page',`${noPitchSites.length} site${noPitchSites.length>1?'s have':' has'} no page worth pitching (${noPitchSites.slice(0,6).join(', ')}), so nothing is pitched for ${noPitchSites.length>1?'them':'it'}.`,
    'Editors link to tools, original data and in-depth guides. List that site\'s best such page under "assets" in functions/_lib/sites.js, or publish one.');
  const bal=c.dataforseo?.balance_usd,ext=spend.external||{};
  if(c.dataforseo?.status==='connected'&&Number.isFinite(bal)){
    // With Webclaw running (wcOn above), searches go on: only DataForSEO's own searches and link gap stop.
    if(bal<0.05)add('action','dataforseo_funds',wcOn?`The DataForSEO balance is used up (${Math.max(0,bal).toFixed(2)} USD), so DataForSEO searches and link-gap discovery are paused; Webclaw searches and the free sources (the link neighbourhood and second-look checks) continue.`
      :`The DataForSEO balance is used up (${Math.max(0,bal).toFixed(2)} USD), so paid search and link-gap discovery are paused; free sources (the link neighbourhood and second-look checks) continue.`,
      'Top up at app.dataforseo.com (Billing) within the existing caps; paid discovery resumes by itself on the next cycle. How discovery is funded (a top-up, a Webclaw key or a Brave Search key) is your decision.');
    else if(bal<1.5)add('warn','dataforseo_low',`The DataForSEO balance is down to ${bal.toFixed(2)} USD.`,'Top up at app.dataforseo.com (Billing) before prospecting stops.');
  }
  if((ext.last_7d_usd||0)>=1)add('warn','dataforseo_external',`${ext.last_7d_usd.toFixed(2)} USD of the DataForSEO balance was spent outside Autopilot in the last 7 days.`,
    'Another tool or session uses the same DataForSEO account. Check the usage log at app.dataforseo.com, or give Autopilot its own account so its budget is protected.');
  const p=stages.prospects;
  // Guard against a silent provider format change: in Nov 2026 every Google result arrived as a google.com
  // redirect link and 100% were dropped as "platforms" for two weeks while queries were still paid for.
  const pr=p?.result||{},plat=pr.filtered?.platform_or_giant||0;
  if(pr.serp_results>=30&&plat>=pr.serp_results*0.9)add('action','serp_format',`${plat} of ${pr.serp_results} search results were discarded as platforms, which means the search provider's result format has probably changed.`,
    pr.webclaw_queries>0?'Prospecting from searches is effectively stopped. Check one raw Webclaw or DataForSEO search response for the url/domain fields and update scripts/autopilot/search.mjs or serp-unwrap.mjs.'
      :'Prospecting from searches is effectively stopped. Check one raw DataForSEO SERP response for the url/domain fields and update scripts/autopilot/serp-unwrap.mjs.');
  if(pr.linkgap_failed&&!pr.linkgap_calls)add('info','linkgap_unavailable','Competitor link-gap mining could not run (DataForSEO Backlinks API refused or failed).',
    'If your DataForSEO plan lacks the Backlinks API, activate it at app.dataforseo.com (it is retried automatically after 7 days).');
  // "All ... were templates" only when the send stats say so (outreach.by_writer): an AI writer that wrote earlier pitches and is
  // gone now (an expired key) is reported as what it is (R2E2E-5).
  const aiSent=Object.entries(outreach?.by_writer||{}).filter(([k])=>!['template','unrecorded'].includes(k)).reduce((n,[,r])=>n+(Number(r?.sent)||0),0);
  if(capabilities.claude===false&&!capabilities.ai_writer&&(funnel.contacted||0)>=20)add('warn','templates_only',aiSent?`No AI writer is connected now, so new pitches use the fixed templates (${aiSent} emails so far were written by AI).`:`All ${funnel.contacted} pitches so far were fixed templates (${funnel.replied||0} replies).`,
    'Add an Anthropic API key, or a free Groq or Gemini API key, under ⚙ Settings so every pitch is written for that exact page and link.');
  if(p?.ok&&p.result?.queries>=8&&!p.result?.candidates&&!p.result?.from_queue)add('warn','discovery_saturated',`${p.result.queries} searches found no site that has not been evaluated already.`,'Handled automatically: search volume is halved and long-tail searches built from each page\'s own phrases take priority.');
  else if(p?.ok&&p.result?.queries>=8&&!p.result?.qualified&&!p.result?.deferred)add('warn','no_qualified',`${p.result.queries} searches produced 0 qualified prospects this cycle.`,'Usually transient; if it repeats, the promoted pages may need stronger topical matches.');
  if(p?.result&&(p.result.failed_queries||0)>Math.max(2,p.result.queries/3))add('warn','dataforseo_errors',`${p.result.failed_queries} searches failed (provider errors); they are retried next cycle.`,'No action unless it persists for a day.');
  if(p?.paid_held)add('info','paid_discovery_held',`Paid prospect search is held: ${String(p.paid_held.why||'').slice(0,220)}.`,
    p.paid_held.reason==='delivery_blocked'?'Set the postal address under ⚙ Settings; paid search then resumes by itself.':'No action: it resumes by itself as the queue is emailed (PAID_DISCOVERY_BACKLOG_DAYS sets the threshold, 0 turns it off).');
  else if(spend.daily_cap_usd&&spend.today_usd>=spend.daily_cap_usd*0.95)add('info','spend_cap','Today\'s DataForSEO spend cap is reached; prospecting resumes tomorrow.','Raise DATAFORSEO_DAILY_USD only if you want faster prospecting.');
  for(const [name,s] of Object.entries(stages))if(s?.ok===false&&!['prospects','preverify','rebuild'].includes(name))add('warn',`stage_${name}`,`The ${name.replace('_',' ')} stage failed: ${String(s.error||'').slice(0,120)}`,'It retries automatically next cycle.');
  if((funnel.ready||0)<20&&!out.some(x=>x.level==='action'))add('info','queue_low','Fewer than 20 pitch-ready prospects are queued.','Autopilot widens its searches automatically; no action needed.');
  const rank={action:0,warn:1,info:2};
  return out.sort((a,b)=>rank[a.level]-rank[b.level]);
}

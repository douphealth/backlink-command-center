/** Outreach state machine with mandatory recipient preflight and reply-health gate. */
import {createHash} from 'node:crypto';
import {buildMessage,newMessageId,lfKind,smtpSend,Imap,classifyReply,replyCondition,replyText,isQuestion,optOutSubject,lfIds,baseSubject,decodeWords} from './mail.mjs';
import {readSent,publisherDomain} from './rebuild.mjs';
import {followupPitch,placementReminder,reSubject,usableSection,isListPage} from './pitch.mjs';
import {fetchPage,links,hostOf,rootDomain,sameSite,ageDays,NOW,sleep,DAY,pool,wasContacted,contactedWithin,contactedKeys,jsonLd,metaContent,stripTags} from './util.mjs';
import {QUALIFY_VERSION,mentionsUs,namesFor,placementSeller,siteKind,noteRejection} from './prospect.mjs';
import {feeAskerReason} from './fee-askers.mjs';
import {pitchFit} from './assets.mjs';
import {assetStats,linkLikelihood} from './learn.mjs';
import {RecipientVerifier,isSuppressed,usableVerification,samePublisher,normalizeEmail,verifyPassRate,recheckPassRate,deliveredProof,catchAllOpen} from './recipient-policy.mjs';
import {checkDead,contentHtml} from './broken.mjs';
import {blocks} from './html-blocks.mjs';
import {deepdiveAllow} from './deepdive.mjs';
import {classifyCheck,observePage,relFlags} from './backlinks.mjs';
import {wordpressSearchUrls} from './serp-unwrap.mjs';
import {normUrl as normUrlKey} from './util.mjs';
import {formQueue} from './forms.mjs';
import {publisherFootprint} from './exchange.mjs';
import {ownerHold,syncOwnerSkippedEmails} from './owner-actions.mjs';
import {citationHold} from './cite-first.mjs';
import {checkRelevance} from './relevance.mjs';
import {permissionValid,contactScope,contactPermissionMode} from './contact-permission.mjs';
export const PER_ASSET_DAILY=2;
/** Editor pages read again before a first pitch (v8 AIP-6), at most this many a cycle. */
export const PAGE_READS=24;
/** One publisher: the domain, its parent or a subdomain of it (blog.pub.com and pub.com); sibling subdomains are not (util.mjs). */
const publisherFamily=(a,b)=>{const x=rootDomain(a),y=rootDomain(b);return !!x&&!!y&&(sameSite(x,y)||sameSite(y,x))};
const bareSite=d=>String(d||'').trim().toLowerCase().replace(/^[a-z]+:\/\//,'').replace(/^www\./,'').replace(/[/?#:].*$/,'');
/** What this cycle's send loop could not use, per state object (in memory only, never stored): preverify runs after it in the
 * same process and buys no proof that loop would leave unused (our sites in an outage, prospects it found unsendable). */
const CYCLE=new WeakMap();
/**
 * Where a 3-way exchange may be offered: 'pitches' when the config says so (cfg.exchange.scope, or the flat exchangeScope a
 * stage config carries). run.mjs loadConfig sets it for every run: 'replies' by default (LINK_EXCHANGE unset or abc_replies),
 * 'pitches' only with LINK_EXCHANGE=abc (proactive offers, an owner opt-in). A stage called without a scope (a missing value
 * included) falls back to 'replies': no first pitch, contact-form message or follow-up offers a return link, and the answers
 * that offer or confirm one (to a fee or link-back request, a yes to an earlier offer) are owner drafts.
 * Offers already made are still tracked, verified and honoured either way.
 */
export const exchangeScope=config=>(config?.exchange?.scope??config?.exchangeScope)==='pitches'?'pitches':'replies';
// Recipient regions: [TLD pattern, weekday window as UTC hours [from,to), UTC offset in hours]. The offset decides the
// recipient's own weekday for the weekday windows.
const REGIONS=[
 [/\.(uk|ie|de|fr|es|it|nl|be|pt|gr|se|no|dk|fi|pl|cz|at|ch|eu|za|ro|hu|sk|si|hr|bg|lt|lv|ee|lu|cy|mt)$/,[7,16],1],
 [/\.(au|nz)$/,[21,6],10],[/\.in$/,[3,12],5],[/\.(jp|sg|my|ph|hk|kr|cn|id|th|vn|tw)$/,[0,9],8]
];
const DEFAULT_REGION=[null,[13,21],-5];
/** Saturday morning in the recipient's local time, [from,to) hours. Sunday never sends. */
export const SATURDAY_HOURS=[9,13];
// The recipient's real time zones (daylight saving included) for the Saturday window, by top-level domain. Where one domain
// spans several zones (.com and other generic domains: the US East and West coasts; .au: Sydney and Perth; .id) only the
// hours that are Saturday 09:00-13:00 in all of them send, so no recipient there gets a Saturday email outside that time.
const ZONES={uk:['Europe/London'],ie:['Europe/Dublin'],pt:['Europe/Lisbon'],de:['Europe/Berlin'],fr:['Europe/Paris'],es:['Europe/Madrid'],it:['Europe/Rome'],
 nl:['Europe/Amsterdam'],be:['Europe/Brussels'],gr:['Europe/Athens'],se:['Europe/Stockholm'],no:['Europe/Oslo'],dk:['Europe/Copenhagen'],fi:['Europe/Helsinki'],
 pl:['Europe/Warsaw'],cz:['Europe/Prague'],at:['Europe/Vienna'],ch:['Europe/Zurich'],eu:['Europe/Brussels'],za:['Africa/Johannesburg'],ro:['Europe/Bucharest'],
 hu:['Europe/Budapest'],sk:['Europe/Bratislava'],si:['Europe/Ljubljana'],hr:['Europe/Zagreb'],bg:['Europe/Sofia'],lt:['Europe/Vilnius'],lv:['Europe/Riga'],
 ee:['Europe/Tallinn'],lu:['Europe/Luxembourg'],cy:['Asia/Nicosia'],mt:['Europe/Malta'],au:['Australia/Sydney','Australia/Perth'],nz:['Pacific/Auckland'],
 in:['Asia/Kolkata'],jp:['Asia/Tokyo'],sg:['Asia/Singapore'],my:['Asia/Kuala_Lumpur'],ph:['Asia/Manila'],hk:['Asia/Hong_Kong'],kr:['Asia/Seoul'],
 cn:['Asia/Shanghai'],id:['Asia/Jakarta','Asia/Jayapura'],th:['Asia/Bangkok'],vn:['Asia/Ho_Chi_Minh'],tw:['Asia/Taipei']};
const DEFAULT_ZONES=['America/New_York','America/Los_Angeles'];
const zoneFormat=new Map();
/** Local weekday (0 = Sunday) and hour in an IANA time zone. */
function localTime(zone,t){
 let f=zoneFormat.get(zone);if(!f)zoneFormat.set(zone,f=new Intl.DateTimeFormat('en-US',{timeZone:zone,weekday:'short',hour:'2-digit',hourCycle:'h23'}));
 const parts=Object.fromEntries(f.formatToParts(t).map(x=>[x.type,x.value]));
 return {day:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(parts.weekday),hour:Number(parts.hour)%24};
}
/** Saturday 09:00-13:00 in every time zone of the recipient's domain. */
export function saturdayMorning(domain,now=new Date()){
 const tld=String(domain||'').toLowerCase().replace(/\.$/,'').split('.').pop();
 return (ZONES[tld]||DEFAULT_ZONES).every(z=>{const l=localTime(z,now);return l.day===6&&l.hour>=SATURDAY_HOURS[0]&&l.hour<SATURDAY_HOURS[1]});
}
const SEND_POLICY={saturday:true};
/**
 * Which days send (run.mjs sets it once per cycle from the owner's SATURDAY_SENDS setting; tests reset it).
 * Saturday mornings are on unless `saturday` is exactly false. Returns the policy now in force.
 */
export function setSendPolicy({saturday=true}={}){SEND_POLICY.saturday=saturday!==false;return {...SEND_POLICY}}
export const sendPolicy=()=>({...SEND_POLICY});
export function sendWindowOpen(domain,now=new Date()){
 const [,[from,to],offset]=REGIONS.find(([re])=>re.test(domain))||DEFAULT_REGION;
 if(SEND_POLICY.saturday&&saturdayMorning(domain,now))return true;
 const h=now.getUTCHours(),d=new Date(now.getTime()+offset*36e5).getUTCDay();
 return d!==0&&d!==6&&(from<to?h>=from&&h<to:h>=from||h<to);
}
export function nextSendWindow(domain,from=new Date()){
 if(sendWindowOpen(domain,from))return new Date(from);
 const t=new Date(from);t.setUTCMinutes(0,0,0);
 for(let h=0;h<24*8;h++){t.setUTCHours(t.getUTCHours()+1);if(sendWindowOpen(domain,t))return new Date(t)}return null;
}
export function dailyCap(state,limit){
 const cap=Math.max(0,Math.floor(Number(limit)||0)),start=state.ramp_started_at||state.first_send_at;
 return Math.min(cap,5+2*Math.max(0,Math.floor(start?ageDays(start):0)));
}
/** Newest real (non-draft) send, or null. */
export const lastSendAt=state=>Object.values(state.prospects||{}).flatMap(p=>(p.history||[]).filter(h=>['initial','followup'].includes(h.type)&&h.mode!=='draft').map(h=>h.at)).sort().pop()||null;
/** After a week without sending, the warm-up ramp starts again at 5/day: a sudden burst from a quiet inbox hurts deliverability. */
export function restartRampIfIdle(state,days=7){
 const last=lastSendAt(state);if(!last||ageDays(last)>days)state.ramp_started_at=NOW();
}
export const sentToday=state=>Object.values(state.prospects||{}).reduce((n,p)=>n+(p.history||[]).filter(h=>['initial','followup'].includes(h.type)&&h.mode!=='draft'&&String(h.at).startsWith(NOW().slice(0,10))).length,0);
export const draftedToday=state=>Object.values(state.prospects||{}).reduce((n,p)=>n+(p.history||[]).filter(h=>h.mode==='draft'&&String(h.at).startsWith(NOW().slice(0,10))).length,0);
export const suppressed=isSuppressed;
/** Wilson 95% interval [low, high] for k successes in n trials (null without trials). */
export function wilson(k,n,z=1.96){
 if(!(n>0))return null;const p=Math.min(1,Math.max(0,k/n)),d=1+z*z/n,c=p+z*z/(2*n),m=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n));
 return [Number(Math.max(0,(c-m)/d).toFixed(3)),Number(Math.min(1,(c+m)/d).toFixed(3))];
}
/** ISO 8601 week of a timestamp, e.g. "2026-W48" (null when unparseable). */
export function isoWeek(t){
 const d=new Date(t);if(!Number.isFinite(d.getTime()))return null;
 d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()+3-(d.getUTCDay()+6)%7); // the Thursday of that week decides the year
 const y=d.getUTCFullYear();return `${y}-W${String(1+Math.floor((d-Date.UTC(y,0,1))/(7*DAY))).padStart(2,'0')}`;
}
/** The verified-context labels a first pitch can record (code names only: they reach the public summary as keys). */
const CONTEXTS=new Set(['broken_link','mention','competitor_link','list_section','section','cited_by_us','title_only']);
/**
 * Which verified piece of the editor's page a first pitch could build on (v8 AIP-7), from the fields the writers use, in the order
 * pitch.mjs picks its situation: an unlinked mention, a dead link (re-checked before writing), a competitor's link, a list's
 * section, a matched content section (usableSection: never a sidebar heading), our own page citing theirs, else the title only.
 */
export function contextOf(p){
 if(!p||typeof p!=='object')return 'title_only';
 if(p.kind==='mention')return 'mention';
 if(p.broken_link)return 'broken_link';
 if(p.kind==='linkgap'&&p.competitor_link?.host)return 'competitor_link';
 if(isListPage(p)){if(usableSection(p.list_page?.other_section)||usableSection(p.fit_section))return 'list_section'}
 else if(usableSection(p.fit_section))return 'section';
 return p.cited_by_us?.our_url?'cited_by_us':'title_only';
}
/**
 * Results per writer, per message variant and per send week (counts only, keys are code names or ISO weeks). Every
 * real send counts once; a publisher's first reply is credited to the message it answered (reply.in_reply_to), else to
 * that publisher's first pitch; positive = any positive reply (or status positive/won) from a publisher who replied.
 * Sends recorded before variants existed are 'unrecorded', and their follow-ups were always the fixed template.
 * exposure_days = days since that writer, variant or week first went out, so a young variant's wide interval reads as
 * "too early", not "worse". Rates are per message sent.
 * by_situation (v8 ACQ-EX-2): first pitches only, by the value they led with (base_variant, else variant, without the
 * ai:/template: prefix, so an exchange pitch counts under its broken-link, list or mention situation); with_offer = those
 * that also offered a 3-way exchange (variant *link_exchange); a publisher's reply is credited to the situation of its first pitch.
 * by_context (v8 AIP-7): first pitches only, by the verified context they had (history context, see contextOf; older sends
 * 'unrecorded'); a publisher's reply is credited to the context of its first pitch.
 */
export function sendStats(state,now=Date.now()){
 const DIMS=['writer','variant','week'],by={writer:{},variant:{},week:{},situation:{},context:{}},key=s=>String(s).replace(/[^a-z0-9:_.-]/gi,'_').slice(0,60);
 const keyOf=h=>({writer:key(h.variant||h.type==='initial'?h.writer||'template':'template'),variant:key(h.variant||'unrecorded'),week:isoWeek(h.at)||'unknown'});
 const sit=h=>{const v=h.base_variant||h.variant;return v?key(String(v).replace(/^(?:ai|template):/,'')):'unrecorded'};
 const ctx=h=>CONTEXTS.has(h.context)?h.context:'unrecorded';
 const row=(dim,k)=>by[dim][k]??={sent:0,replied:0,positive:0,first_at:null,...(dim==='situation'?{with_offer:0}:{})};
 for(const p of Object.values(state.prospects||{})){
  const sends=(p.history||[]).filter(h=>(h.type==='initial'||h.type==='followup')&&h.mode!=='draft');if(!sends.length)continue;
  for(const h of sends){const k=keyOf(h);for(const dim of DIMS){const r=row(dim,k[dim]);r.sent++;if(h.at&&(!r.first_at||h.at<r.first_at))r.first_at=h.at}
   if(h.type==='initial'){const r=row('situation',sit(h));r.sent++;if(/link_exchange/.test(String(h.variant||'')))r.with_offer++;if(h.at&&(!r.first_at||h.at<r.first_at))r.first_at=h.at;
    const c=row('context',ctx(h));c.sent++;if(h.at&&(!c.first_at||h.at<c.first_at))c.first_at=h.at}}
  const replies=(p.history||[]).filter(h=>h.type==='reply');if(!replies.length&&!p.replied_at)continue;
  const first=replies[0],initial=sends.find(h=>h.type==='initial'),answered=(first?.in_reply_to&&sends.find(h=>h.message_id===first.in_reply_to))||initial||sends[0];
  const k=keyOf(answered),positive=replies.some(h=>h.sentiment==='positive')||['positive','won'].includes(p.status);
  for(const dim of DIMS){const r=row(dim,k[dim]);r.replied++;if(positive)r.positive++}
  if(initial){const r=row('situation',sit(initial));r.replied++;if(positive)r.positive++;const c=row('context',ctx(initial));c.replied++;if(positive)c.positive++}
 }
 const fmt=([k,r])=>[k,{sent:r.sent,replied:r.replied,positive:r.positive,reply_rate:Number((r.replied/r.sent).toFixed(3)),reply_ci95:wilson(r.replied,r.sent),
  exposure_days:r.first_at?Math.max(0,Math.floor((now-Date.parse(r.first_at))/DAY)):null,...(r.with_offer!==undefined?{with_offer:r.with_offer}:{})}];
 const top=m=>Object.fromEntries(Object.entries(m).sort((a,b)=>b[1].sent-a[1].sent).slice(0,20).map(fmt));
 return {by_writer:top(by.writer),by_variant:top(by.variant),by_week:Object.fromEntries(Object.entries(by.week).sort((a,b)=>a[0].localeCompare(b[0])).slice(-12).map(fmt)),by_situation:top(by.situation),by_context:top(by.context)};
}
/**
 * Holds no wait can fix: the publisher's mail server accepts everything, the inbox is gone, answered "unknown" twice, or has
 * no usable MX.
 */
const PERMANENT_HOLD=/^(?:catch_all_domain|mailbox_accept_all|mailbox_invalid|mailbox_unknown_repeated|suppressed|mx_(?:null_mx|no_explicit_mx|unusable_mx))$/;
/** Holds caused by access to the verifier itself (login, permission, credits, provider outage): fixed on our side. */
const VERIFIER_ACCESS=/^mailbox_(?:verifalia_|verifier_|verification_unavailable|verification_budget_exhausted)/;
/** The address parser's verdicts that the published address is gone from the publisher's pages (or the page is not theirs). */
const ADDRESS_GONE=new Set(['no_email_published','only_non_editorial_inbox_published','publisher_mismatch']);
/**
 * One rule for every follow-up check (pre-verification and the send loop): only an answer no wait can change (a permanent hold,
 * a second "unknown" from the inbox, or the address no longer published) ends the follow-up. One "unknown", a DNS timeout or
 * a page that did not load only holds it; the 3-day publisher hold or the stored answer's wait times the next check, and the
 * follow-up still needs its own fresh positive check before it goes out. Returns whether it was retired.
 */
export function retireFollowup(p,detail){
 const d=String(detail||'').slice(0,60);if(!PERMANENT_HOLD.test(d)&&!ADDRESS_GONE.has(d))return false;
 p.no_followup=true;p.no_followup_reason=`Recipient no longer verifiable (${d})`;p.no_followup_detail=d;return true;
}
/**
 * Follow-ups retired only because a later check of the address could not pass (catch-all, a repeated "unknown", the address no
 * longer found on their pages) come back when our first email to that exact address was delivered (deliveredProof): that
 * delivery is now their proof. An invalid mailbox, a suppression, a bounce or a missing MX never comes back.
 */
const REVIVABLE=new Set(['catch_all_domain','mailbox_accept_all','mailbox_unknown_repeated','no_email_published','only_non_editorial_inbox_published']);
export function reviveFollowup(p,state,now=Date.now()){
 if(!p?.no_followup||!REVIVABLE.has(p.no_followup_detail)||!deliveredProof(p,{state,now}))return false;
 delete p.no_followup;delete p.no_followup_reason;delete p.no_followup_detail;p.followup_revived_at=new Date(now).toISOString();return true;
}
/** How many days after the first email a follow-up may still go out: FOLLOWUP_MAX_DAYS (default 21), never under a week after it falls due. */
export const followupMaxDays=(followupDays=6,configured)=>{const c=Number(configured);return Math.max(Math.max(0,Number(followupDays)||0)+7,Number.isFinite(c)&&c>0?c:21)};
/** Weeks after the pitch a follow-up reads as a new cold email: the conversation is left alone (counts as a retirement). */
const expireFollowup=p=>{p.no_followup=true;p.no_followup_reason='followup_window_passed';p.no_followup_detail='followup_window_passed'};
/** W2S-1: the pitched page links to us outside its article (checkLinks link_check.placement 'boilerplate'): the editor already
 * links to us, as freshPage's "already linked" reads any placement, so they are never followed up (not a won link, though). */
const LINKS_US='Already links to us (outside the article), so no follow-up';
const linksUs=p=>{if(p?.link_check?.placement!=='boilerplate')return false;if(!p.no_followup){p.no_followup=true;p.no_followup_reason=LINKS_US}return true};
export function outreachStatus(state,{limit,mode,qualifyVersion,now=new Date()}){
 const ready=Object.values(state.prospects||{}).filter(p=>p.status==='ready'&&p.email&&(p.qv||1)>=qualifyVersion);
 const cap=mode==='send'?dailyCap(state,limit):limit,sent=sentToday(state);
 const from=sent>=cap?new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+1)):now;
 // Only inboxes that may be emailed set the next send time (a paused site's or a skipped publisher's never will be).
 const free=ready.filter(p=>!ownerHold(state,p));
 // A page gets at most PER_ASSET_DAILY first emails a day (runOutreach): an inbox whose page is full today sends tomorrow at the
 // earliest, so it never makes "sending now" true or the next send "now" (R2E2E-4).
 const day=now.toISOString().slice(0,10),perAsset=new Map();
 for(const p of Object.values(state.prospects||{}))if(p?.asset_url&&(p.history||[]).some(h=>h.type==='initial'&&String(h.at).startsWith(day)))perAsset.set(p.asset_url,(perAsset.get(p.asset_url)||0)+1);
 const pageFull=p=>(perAsset.get(p.asset_url)||0)>=PER_ASSET_DAILY,tomorrow=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+1));
 const next=free.map(p=>nextSendWindow(p.domain,pageFull(p)&&from<tomorrow?tomorrow:from)).filter(Boolean).sort((a,b)=>a-b)[0]||null;
 const isVerified=p=>usableVerification(p.recipient_proof?.verification,p.email)&&!suppressed(state,p.email,p.domain);
 const verified=ready.filter(isVerified);
 // Why queued inboxes are held, by reason only (no addresses): drives the dashboard and self-diagnosis.
 // A verifier-access hold (login, permission, credits, provider outage) older than the verifier's latest successful answer is
 // stale (e.g. a login that has since been fixed). Every other hold is shown, and so is any hold still waiting for its retry
 // time: inboxes cooling on a stored inconclusive answer are part of "retry later" and must not vanish from the reasons.
 const fixedAt=state.verifier_balance&&!state.verifier_balance.error?Date.parse(state.verifier_balance.checked_at):0;
 const holds={};for(const p of ready)if(p.contact_quality?.status==='held'){const q=p.contact_quality,k=q.detail||q.reason||'unknown';
  if(VERIFIER_ACCESS.test(k)&&!(Date.parse(q.retry_after||'')>now.getTime())&&Date.parse(q.checked_at)<fixedAt)continue;holds[k]=(holds[k]||0)+1}
 // The ready queue split by what can happen next (counts only): sendable now (verified, or free to be verified this cycle),
 // waiting for a publisher-side re-check or a cached answer to expire, or held for good (catch-all, invalid, no MX,
 // suppressed, or the publisher was emailed in the last 90 days), or held by the owner (a paused site, a skipped publisher).
 const split={sendable_now:0,retry_later:0,held_permanent:0,held_owner:0};let toVerify=0;
 for(const p of ready){
  const q=p.contact_quality,d=q?.status==='held'?q.detail||q.reason||'':'';
  if(suppressed(state,p.email,p.domain)||contactedWithin(state,p.domain,90)||PERMANENT_HOLD.test(d))split.held_permanent++;
  else if(ownerHold(state,p))split.held_owner++;
  else if(isVerified(p))split.sendable_now++;
  else if(d&&(coolingDown(p,now.getTime())||publisherHold(d)&&ageDays(q.checked_at)<3))split.retry_later++;
  else{split.sendable_now++;toVerify++}
 }
 // Prospects the free screening retired, by the exact reason (counts only), so parser gaps show up as numbers.
 const retired={};for(const p of Object.values(state.prospects||{}))if(p.status==='contact_unverifiable'){const k=String(p.contact_quality?.detail||'unrecorded').replace(/[^a-z0-9:_-]/gi,'_').slice(0,60);retired[k]=(retired[k]||0)+1}
 // Follow-ups ended by a check (or by FOLLOWUP_MAX_DAYS), by the answer that ended them (counts only; older records from their reason).
 const fuRetired={};for(const p of Object.values(state.prospects||{}))if(p?.no_followup){
  const k=p.no_followup_detail||(String(p.no_followup_reason||'').match(/^Recipient no longer verifiable \(([a-z0-9_]+)\)$/)||[])[1];
  if(k){const key=String(k).replace(/[^a-z0-9:_-]/gi,'_').slice(0,60);fuRetired[key]=(fuRetired[key]||0)+1}}
 return {mode,ready:ready.length,verified_ready:verified.length,pending_verification:ready.length-verified.length,holds,
  form_queue:formQueue(state,now), // contact-form messages for the owner (counts only): ready to paste, prepared today, expired
  unmatched_replies:unmatchedReplyCounts(state,now.getTime()), // answers to our outreach that match no prospect (counts only)
  ...split,to_verify:toVerify,retired_by_reason:retired,followups_retired_by_detail:fuRetired,...sendStats(state,now.getTime()),
  sent_today:sent,drafted_today:draftedToday(state),cap_today:cap,next_send_at:mode==='off'?null:next?.toISOString()||null,
  sending_now:mode==='send'&&sent<cap&&verified.some(p=>!ownerHold(state,p)&&!pageFull(p)&&sendWindowOpen(p.domain,now)),reply_health:state.reply_health?.status||'unverified'};
}
/** A later message can raise, never lower, how far a conversation got: declined (opt-out) > won/lost > positive > replied. */
const SETTLED=new Set(['positive','won','lost','declined']);
// Which condition matters most when a publisher raises more than one: a fee always needs the owner's explicit approval.
const CONDITION_RANK={guest_post:1,reciprocal:2,paid:3};
/** An opt-out: declined, no follow-up, and the publisher domain plus every address involved suppressed for good. */
export function applyOptOut(state,p,from){
 state.suppression??={};const at=NOW();
 p.status='declined';p.awaiting_us=false;p.no_followup=true;
 if(p.domain)state.suppression[p.domain]={reason:'Opt-out',at};
 for(const e of new Set([p.email,from].map(x=>normalizeEmail(String(x||'').toLowerCase())).filter(Boolean)))state.suppression[e]={reason:'Opt-out',at};
 // The publisher closed the conversation: nothing is left for the owner to decide (the flag itself stays).
 if(p.needs_owner&&!p.owner_decided_at){p.owner_decided_at=at;p.owner_decision='closed_by_opt_out'}
 // A 3-way exchange they had not linked for yet is off (one whose link is already live is still owed to them).
 if(['offered','accepted'].includes(p.exchange?.status)){p.exchange.status='declined';p.exchange.declined_at=at}
 delete p.exchange_draft;
}
/**
 * A condition (fee, link back, guest post) raises the owner flag; the strongest one is kept. `at`: when the message was
 * received, so a decision the owner already made after it is not re-opened. Returns whether the flag is (re)opened.
 */
export function noteCondition(p,condition,{at=null}={}){
 if((CONDITION_RANK[condition]||0)>(CONDITION_RANK[p.condition]||0))p.condition=condition;
 if(at&&Date.parse(p.owner_decided_at)>=Date.parse(at))return false;
 // The owner settling the conversation themselves (dashboard "Mark handled", an answer in Gmail) is remembered when a new
 // condition re-opens the flag: Autopilot never steps into a negotiation the owner is handling (R4X-1).
 if(p.owner_decided_at&&['dashboard','answered_in_gmail'].includes(p.owner_decision))p.owner_settled_at??=p.owner_decided_at;
 p.needs_owner=true;delete p.owner_decided_at;delete p.owner_decision;return true;
}
import {replyConditions,exchangeIntent} from './mail.mjs';
/** 3-way exchange states in which our offer still stands: a reply about the link back is about this offer. */
const EXCHANGE_OPEN=new Set(['offered','accepted','their_link_live']);
/** History entries that mean we wrote to the publisher (a reply to any of them is theirs). */
const OUTBOUND=new Set(['initial','followup','answer','form_prepared']);
/**
 * An opt-out speaks for the whole publisher: every host of it we are known to have emailed (each of `domains` itself, a
 * parent or a subdomain of it, as for every "already contacted" gate: contactedKeys) is suppressed, with the addresses we
 * wrote to there (`byDomain`: prospects we wrote to, by their exact domain), never our own (`me`). Not a parent we never
 * emailed (on a hosting platform the parent is not the blogger), and never a sibling subdomain (another publisher).
 * Used for every opt-out, matched to a prospect or not (R6E-1, R7E-1). Returns the hosts.
 */
function suppressFamily(state,domains,{byDomain,me='',reason,at=NOW(),addresses=[]}){
 state.suppression??={};
 const hosts=new Set(domains.filter(Boolean).flatMap(d=>contactedKeys(state,d)));
 const wrote=[...hosts].flatMap(d=>byDomain.get(d)||[]).flatMap(q=>[q.email,...(q.history||[]).filter(h=>OUTBOUND.has(h.type)).map(h=>h.to)]);
 for(const e of new Set([...addresses,...wrote].map(x=>normalizeEmail(String(x||'').toLowerCase())).filter(x=>x&&x.includes('@')&&x!==me)))state.suppression[e]??={reason,at};
 for(const d of hosts)state.suppression[d]??={reason,at};
 return hosts;
}
/**
 * An exchange offer from an answer draft (replies.mjs, kind exchange_offer) counts as offered only once the owner has
 * sent that draft: their reply to its id, or its id in the Sent folder. Never when another exchange is on record.
 * Sending it is the owner's answer to the link-back request that draft answered. The draft held its page while it waited
 * (exchange.mjs exchangeTally); if the page is still over its cap (`pageCap`, an older draft), the offer that went out is
 * recorded as made, flagged `over_cap` so the owner may place the link on another related page of the same site.
 */
export function promoteExchangeDraft(p,at=NOW(),{state=null,pageCap=2}={}){
 const d=p.exchange_draft;if(!d||p.exchange)return false;
 const {message_id,at:drafted,kind,...offer}=d,u=normUrlKey(offer.partner_page||'');
 const load=state&&u?Object.values(state.prospects||{}).filter(q=>q!==p&&['offered','accepted','their_link_live','fulfilled'].includes(q?.exchange?.status)&&normUrlKey(q.exchange.partner_page||'')===u).length:0;
 p.exchange={...offer,status:'offered',offered_at:at,via:'email',...(load>=Math.max(1,Number(pageCap)||2)?{over_cap:true}:{})};delete p.exchange_draft;
 settleLinkBack(p,'exchange_offer_sent',at);
 // The no-fee counter-offer the owner sent from Drafts answers the fee request it was written for, as an automatic one does
 // (R4X-5); a fee request that arrived after the draft was written is not answered by it and stays with the owner.
 if(kind==='paid_counter'&&p.needs_owner&&!p.owner_decided_at&&p.condition==='paid'&&
   !(p.history||[]).some(h=>h?.type==='reply'&&h.condition==='paid'&&Date.parse(h.at)>Date.parse(drafted))){p.owner_decided_at=at;p.owner_decision='fee_declined_exchange_offered';p.exchange.paid_counter_at=p.paid_counter_at||at}
 return true;
}
/** A pending owner flag raised only by a link-back request is settled once our own 3-way offer answers it (a fee or guest post is not). */
function settleLinkBack(p,decision,at=NOW()){if(p.needs_owner&&!p.owner_decided_at&&p.condition==='reciprocal'){p.owner_decided_at=at;p.owner_decision=decision}}
const ADDRESS=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
/**
 * How a message that matches no prospect is tied to our outreach, strongest first: an id from our Sent folder restored
 * after a vault change, one of our Message-IDs (In-Reply-To, References, subject or quoted), our exact subject, the sender's
 * publisher (its domain, a parent or a subdomain) being one we emailed; then the weak ties an opt-out may still use: an
 * "unsubscribe" subject, any Re:/Fwd: subject, our own address in the body. '' = not about our outreach.
 */
export const STRONG_TIES=new Set(['restored_sent_id','our_message_id','our_subject','publisher_family']);
/** Replies (positive or neutral) that match no prospect, kept in the vault for 60 days (state.unmatched_replies). Public counts only. */
export const UNMATCHED_KEEP_DAYS=60;
export function unmatchedReplyCounts(state,now=Date.now()){
  const out={last_7d:0,last_60d:0,by_tie:{}};
  for(const r of Array.isArray(state?.unmatched_replies)?state.unmatched_replies:[]){const age=now-Date.parse(r?.at||'');if(!(age>=0&&age<UNMATCHED_KEEP_DAYS*DAY))continue;
    out.last_60d++;if(age<7*DAY)out.last_7d++;const k=STRONG_TIES.has(r.tie)?r.tie:'other';out.by_tie[k]=(out.by_tie[k]||0)+1}
  return out;
}
const REPLY_SUBJECT=/^\s*(?:re|aw|sv|antw|fwd?|fw|wg|tr)\s*(?:\[\d+\])?\s*:/i;
/** When their message was written (Date header), never in the future; null when missing or implausible. */
function sentAt(m,now=Date.now()){const t=Date.parse(m?.date||'');return Number.isFinite(t)&&t>now-90*DAY?new Date(Math.min(t,now)).toISOString():null}
/**
 * Late replies from any contacted status, including won/lost, must still suppress.
 * Status only moves forward: a later neutral or question reply never turns a positive, won or lost conversation
 * back into "replied"; an opt-out always wins (declined + domain and address suppression). A condition and the
 * owner flag stay set once raised. Every new human reply that is not an opt-out marks the conversation as waiting
 * for our answer (awaiting_us) until the owner's own answer shows up in Sent (reconcileSent) or replies.mjs answers.
 *
 * 3-way exchange (p.exchange, offered by our email or contact-form message): a reply that accepts (a yes, or the link
 * back we offered ourselves: "sure, if you link back", "deal", "happy to swap") sets the exchange to accepted and the
 * conversation to positive, with no owner flag, since the owner approved these exchanges in advance. A fee, a guest post,
 * or a link back from the site they were pitched or from a site we did not offer still needs the owner (exchangeIntent).
 * An opt-out declines the exchange. A reply from an address at the domain of a prospect waiting in the contact-form queue
 * (status form_ready) is recorded on it when nothing else matches.
 */
export async function processReplies({state,imap,self='',log=()=>{}}){
 const stats={scanned:0,replies:0,positive:0,negative:0,bounces:0,delays:0};
 state.suppression??={};state.contacted??={};state.seen_replies??={};
 state.reply_health={status:'checking',checked_at:NOW()};
 // Migrate old bounce records, including queues previously switched to alternate inboxes.
 for(const p of Object.values(state.prospects||{})){
  const failures=(p.history||[]).filter(h=>h.type==='bounce');if(!failures.length)continue;
  for(const h of failures)if(h.to)state.suppression[h.to.toLowerCase()]??={reason:'Historical delivery failure',at:h.at||NOW()};
  p.no_followup=true;state.contacted[p.domain]??=NOW();if(p.status==='ready')p.status='bounced';
 }
 // One-time repair: before status became monotonic, a later message overwrote a positive reply with "replied"
 // (2026-11-24/25), and no conversation was ever marked as waiting for an answer. Restore both from stored replies.
 state.migrations??={};
 if(!state.migrations.reply_status_v2){
  let restored=0,waiting=0;
  for(const p of Object.values(state.prospects||{})){
   const rs=(p.history||[]).filter(h=>h.type==='reply');if(!rs.length)continue;
   if(p.status==='replied'&&rs.some(h=>h.sentiment==='positive')){p.status='positive';p.next_link_check=NOW();restored++}
   const last=rs.at(-1);
   if(p.awaiting_us===undefined&&last.sentiment!=='negative'&&p.status!=='declined'&&ageDays(last.at)<30&&!suppressed(state,p.email,p.domain)){p.awaiting_us=true;p.last_reply_at??=last.at;waiting++}
  }
  state.migrations.reply_status_v2=NOW();
  if(restored||waiting)log(`repair: ${restored} positive replies restored after being overwritten, ${waiting} replies marked as waiting for an answer`);
 }
 // One-time repair: replies stored under the narrower rules are read again with the current ones. "No" with a signature,
 // "please remove us", "we have never linked" and fee or swap wording the old patterns missed (v3, 2026-11-27), and the answers
 // the closing sentence invites ("isn't a fit", "please don't follow up", "thanks, but no", "no deal": v4, 2026-11-28) become
 // what they are: an opt-out suppresses the publisher and declines an open exchange offer.
 if(!state.migrations.reply_class_v4){
  let optOuts=0,flagged=0;
  for(const p of Object.values(state.prospects||{}))for(const h of (p.history||[]).filter(h=>h.type==='reply'&&h.sentiment!=='negative')){
   const msg={from:h.from,subject:h.subject||'',body:h.excerpt||''},k=classifyReply(msg);
   if(k==='negative'){h.sentiment='negative';h.reread=true;applyOptOut(state,p,h.from);optOuts++;continue}
   if((k==='positive'||k==='neutral')&&k!==h.sentiment){h.sentiment=k;h.reread=true}
   if(!h.condition&&!h.exchange){const c=replyCondition(msg);if(c){h.condition=c;if(p.status!=='declined'&&noteCondition(p,c,{at:h.at}))flagged++}}
  }
  state.migrations.reply_class_v4=NOW();
  if(optOuts||flagged)log(`repair: ${optOuts} earlier replies re-read as opt-outs (suppressed), ${flagged} as replies with a condition (flagged for you)`);
 }
 const byMsg=new Map(),byEmail=new Map(),byDomain=new Map(),bySubject=new Map();
 for(const p of Object.values(state.prospects||{})){
  // Every prospect we wrote to: an emailed pitch or follow-up, an answer (also one written for a contact-form conversation),
  // or a contact-form message the owner was given to paste.
  if(!(p.history||[]).some(h=>OUTBOUND.has(h.type)))continue;
  for(const h of p.history||[]){if(h.message_id&&h.type!=='reply')byMsg.set(h.message_id,p);if(h.to)byEmail.set(h.to.toLowerCase(),p)
   if(['initial','followup'].includes(h.type)&&h.subject){const k=baseSubject(h.subject);if(k.length>=8)(bySubject.get(k)||bySubject.set(k,new Set()).get(k)).add(p)}}
  if(p.email)byEmail.set(p.email.toLowerCase(),p);
  if(p.form_contact)byEmail.set(String(p.form_contact).toLowerCase(),p);
  if(p.domain)(byDomain.get(p.domain)||byDomain.set(p.domain,[]).get(p.domain)).push(p);
 }
 const lastContact=p=>Math.max(0,...(p.history||[]).filter(h=>h.type==='initial'||h.type==='followup').map(h=>Date.parse(h.at)||0));
 // Contact-form messages (forms.mjs) prepared in the last 150 days, whatever happened since (a first reply, an auto-acknowledgement,
 // expiry): nobody was emailed, so the sender's domain, or our message quoted back, ties a reply to them.
 const byForm=new Map(),formed=p=>(p.history||[]).some(h=>h.type==='form_prepared'&&ageDays(h.at)<150);
 for(const p of Object.values(state.prospects||{}))if(p?.domain&&(p.status==='form_ready'||formed(p))){const d=String(p.domain).toLowerCase().replace(/^www\./,'');(byForm.get(d)||byForm.set(d,[]).get(d)).push(p)}
 // A reply from a webmail address (small sites that only publish a form): it quotes our message, so our page's URL and their
 // own domain or page title are in it. Matched only when exactly one prepared message fits.
 const formQuoted=m=>{
  const text=`${decodeWords(m.subject||'')}\n${m.body||''}`.toLowerCase(),bare=u=>String(u||'').toLowerCase().replace(/^https?:\/\/(?:www\.)?/,'').replace(/\/+$/,'');
  const fits=[...byForm.values()].flat().filter(q=>q.form_message&&bare(q.asset_url).length>8&&text.includes(bare(q.asset_url))&&
   (text.includes(String(q.domain).toLowerCase())||String(q.title||'').trim().length>=12&&text.includes(String(q.title).trim().toLowerCase())||text.includes(String(q.form_message.subject||'').toLowerCase().slice(0,60))));
  return fits.length===1?fits[0]:null;
 };
 const formMatch=(from,m)=>{
  let h=String(from.split('@')[1]||'').toLowerCase().replace(/^www\./,'');const written=Date.parse(m.date||'');
  // An address at the prospect's domain (or a subdomain of it), written after the message was prepared; the newest first.
  for(;h.includes('.');h=h.slice(h.indexOf('.')+1)){
   const q=(byForm.get(h)||[]).filter(q=>!(Number.isFinite(written)&&Date.parse(q.form_message?.at)>written)).sort((a,b)=>(Date.parse(b.form_message?.at)||0)-(Date.parse(a.form_message?.at)||0))[0];
   if(q)return q;
  }
  return formQuoted(m);
 };
 const me=normalizeEmail(String(self||'').toLowerCase());
 let msgs;
 try{msgs=await imap.recentHeaders(new Date(Date.now()-35*DAY),{cursor:state.mail_cursor});if(!Array.isArray(msgs))throw Error('Invalid mailbox response')}
 catch(e){state.reply_health={status:'failed',checked_at:NOW()};throw e}
 stats.scanned=msgs.length;
 for(const m of msgs){
  // Our ids, most specific first: the message they answer, its thread, the List-Unsubscribe subject, then quoted text.
  const replyTo=lfIds(m.inReplyTo),refs=lfIds(m.references).reverse(),inSubject=lfIds(m.subject),ids=[...replyTo,...refs,...inSubject,...lfIds(m.body)];
  const from=String(m.from||'').toLowerCase();let p=ids.map(i=>byMsg.get(i)).find(Boolean)||byEmail.get(from);
  const kind=classifyReply(m);
  if(!p&&kind==='bounce'){for(const [e,q] of byEmail)if(String(m.body||'').toLowerCase().includes(e)){p=q;break}}
  // Not in our thread and not from an address we wrote to: a colleague at the publisher, or someone answering a forwarded copy.
  // An opt-out is tied to a publisher by any of: a pitched address quoted in it (the forwarded header), the sender's own
  // publisher domain (never a webmail domain), or our exact subject when only one publisher got it. Anything else is
  // tied only when it is about our email (our subject) and comes from that publisher or quotes its address.
  const fromDomain=publisherDomain(from),subject=baseSubject(m.subject);
  const bySubj=subject.length>=8?[...(bySubject.get(subject)||[])]:[];
  if(!p&&kind!=='bounce'&&kind!=='auto'){
   const quoted=[...new Set((String(m.body||'').match(ADDRESS)||[]).map(e=>e.toLowerCase()))].map(e=>byEmail.get(e)).filter(Boolean);
   const sameDomain=(fromDomain&&byDomain.get(fromDomain)||[]).slice().sort((a,b)=>lastContact(b)-lastContact(a));
   p=kind==='negative'?quoted[0]||sameDomain[0]||(bySubj.length===1?bySubj[0]:null):[...quoted,...sameDomain].find(q=>bySubj.includes(q))||null;
  }
  // Nothing else matched: an address at the domain of a publisher whose contact-form message is waiting for the owner.
  const viaForm=!p&&kind!=='bounce'&&kind!=='auto'&&!!(p=formMatch(from,m));
  const indirect=!!p&&!viaForm&&!ids.some(i=>byMsg.get(i)===p)&&byEmail.get(from)!==p&&kind!=='bounce';
  if(!p){
   const restored=ids.map(i=>state.restored_ids?.[i]).find(x=>x?.to),family=fromDomain?contactedKeys(state,fromDomain):[];
   const tie=restored?'restored_sent_id':ids.length?'our_message_id':bySubj.length?'our_subject':family.length?'publisher_family':optOutSubject(m.subject)?'unsubscribe_subject':
    REPLY_SUBJECT.test(String(m.subject||''))?'reply_subject':me&&String(m.body||'').toLowerCase().includes(me)?'our_address':'';
   // A human answer (positive or neutral) that matches no prospect: someone answered our outreach from another address, or a
   // colleague did. Kept only with a strong tie (never a bare Re:/Fwd: subject or our address quoted: other mail has those too),
   // in the vault only and for 60 days, counted in public by tie type, and the publisher it is tied to gets no follow-up.
   if((kind==='positive'||kind==='neutral')&&STRONG_TIES.has(tie)){
    const seenKey='unmatched|'+(m.messageId||createHash('sha256').update(JSON.stringify([from,m.subject,m.body,m.uid])).digest('hex'));
    if(!state.seen_replies[seenKey]){state.seen_replies[seenKey]=NOW();const written=sentAt(m);
     stats.unmatched_replies=(stats.unmatched_replies||0)+1;(stats.unmatched_replies_by_tie??={})[tie]=(stats.unmatched_replies_by_tie[tie]||0)+1;
     (state.unmatched_replies??=[]).push({at:NOW(),...(written?{written_at:written}:{}),from_domain:String(from.split('@')[1]||'').slice(0,100),sentiment:kind,tie,
      subject:String(m.subject||'').slice(0,140),excerpt:replyText(m).replace(/\s+/g,' ').slice(0,300)});
     // Every prospect the tie names (R4R1-S3): the sender's publisher, the prospects that got our exact subject (all of them:
     // stopping is the safe side), the prospects holding one of our ids, and the publisher of a restored Sent-folder id.
     const named=new Set([...family.flatMap(h=>byDomain.get(h)||[]),...bySubj,...ids.map(i=>byMsg.get(i)).filter(Boolean),
      ...(restored?.to?[byEmail.get(String(restored.to).toLowerCase()),...contactedKeys(state,publisherDomain(restored.to)).flatMap(h=>byDomain.get(h)||[])]:[])].filter(Boolean));
     for(const q of named)if(!q.no_followup){q.no_followup=true;q.no_followup_reason='unmatched_reply';stats.followups_stopped=(stats.followups_stopped||0)+1}}
    continue;
   }
   // An opt-out we cannot tie to a prospect (forwarded inbox, state lost, an email sent before the vault was replaced):
   // never silently dropped when it answers our outreach. Counted (no addresses in logs); the sender's address is
   // suppressed, and so are the recipient and publisher an id restored from the Sent folder names, and every host of the
   // sender's publisher we are known to have emailed: its own domain, a parent or a subdomain of it, as for every "already
   // contacted" gate (an opt-out from pub.example answers our email to blog.pub.example, R6E-1), with the addresses we
   // wrote to there. Not the parent itself when only a subdomain of it was emailed: on a hosting platform the parent is not
   // the blogger. Sibling subdomains stay other publishers.
   if(kind==='negative'){
    // Every tie counts for an opt-out (it only ever stops email); counted by tie type, so weak ties can be told from real answers.
    if(tie){
     stats.unmatched_optouts=(stats.unmatched_optouts||0)+1;(stats.unmatched_optouts_by_tie??={})[tie]=(stats.unmatched_optouts_by_tie[tie]||0)+1;
     const at=NOW(),reason='Opt-out (not matched to a prospect)',theirs=publisherDomain(restored?.to||'');
     suppressFamily(state,[fromDomain,theirs],{byDomain,me,reason,at,addresses:[from,restored?.to]});
     if(theirs)state.suppression[theirs]??={reason,at};
    }
   }
   continue;
  }
  if(kind==='auto')continue;
  const identity=m.messageId||createHash('sha256').update(JSON.stringify([from,m.subject,m.body,m.uid])).digest('hex');
  const key=p.id+'|'+identity;if(state.seen_replies[key])continue;
  if(indirect)stats.matched_indirectly=(stats.matched_indirectly||0)+1;
  // The address a contact-form publisher answered from: later messages (and answers to our answer) match it directly.
  if(viaForm){stats.form_replies=(stats.form_replies||0)+1;if(!p.email&&!p.form_contact&&from)p.form_contact=from}
  p.history??=[];
  if(kind==='bounce'){
   const delayed=/notification\s*\(delay\)|delivery (?:incomplete|delayed)|will retry|Action:\s*delayed|Status:\s*4\./i.test((m.subject||'')+'\n'+(m.body||''));
   const failed=(String(m.body||'').match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)||[]).map(e=>e.toLowerCase()).find(e=>byEmail.get(e)===p)||p.email;
   p.history.push({type:delayed?'delivery_delay':'bounce',at:NOW(),to:failed});
   state.contacted[p.domain]??=NOW();
   // A delivery problem with a later email (an answer, a thank-you) never undoes a reply, a yes, a won link or a decline.
   if(!SETTLED.has(p.status)&&p.status!=='replied')p.status=delayed?'delivery_delayed':'bounced';p.no_followup=true;
   // Keep publisher deduplication intact. Do not try another person after any delivery failure.
   if(!delayed){stats.bounces++;if(failed)state.suppression[failed.toLowerCase()]={reason:'Delivery failure; re-contact prohibited',at:NOW()}}
   else stats.delays++;
  }else{
   stats.replies++;p.replied_at=NOW();p.no_followup=true;
   const negative=kind==='negative',conds=negative?[]:replyConditions(m),question=!negative&&isQuestion(m);
   const theirId=String(m.messageId||'').match(/<[^<>\s]+>/)?.[0]||null,answers=ids.find(i=>byMsg.get(i)===p)||null;
   if(negative&&inSubject.length&&byMsg.get(inSubject[0])===p)stats.unsubscribe_links=(stats.unsubscribe_links||0)+1;
   // An exchange offered in an answer draft: their reply to that draft shows the owner sent it.
   if(p.exchange_draft&&[...replyTo,...refs].includes(p.exchange_draft.message_id)&&promoteExchangeDraft(p,NOW(),{state}))stats.exchange_offers_sent=(stats.exchange_offers_sent||0)+1;
   // How this reply answers a 3-way exchange we offered (null when none is open or it says nothing about it).
   const ex=!negative&&EXCHANGE_OPEN.has(p.exchange?.status)?p.exchange:null;
   const intent=ex?exchangeIntent(m,{offer:ex,site:p.site,domain:p.domain,sentiment:kind,question,assetTitle:p.asset_title||''}):null;
   const mark=intent==='accept'?(ex.status==='offered'?'accepted':'agreed'):intent==='decline'?'declined':intent==='counter'||intent==='question'?intent:null;
   // The link back we offered ourselves is not a condition for the owner; a different one (from A, another site) is, and
   // so is a fee or a guest post raised alongside it (that one is kept: the link back was ours).
   const condition=(intent==='owner'?conds.find(c=>c!=='reciprocal'):conds[0])||(mark==='counter'?'reciprocal':null),owned=condition&&!['accepted','agreed','question','declined'].includes(mark);
   const written=sentAt(m);
   // Stored only in the encrypted vault: the dashboard shows what they asked for without opening Gmail.
   // Our ids their reply names (In-Reply-To, References): an email of ours it names was sent before it (reconcileSent, R4R2-S2).
   const named=[...new Set([...replyTo,...refs])].slice(0,12);
   p.history.push({type:'reply',at:NOW(),...(written?{written_at:written}:{}),from,sentiment:kind,...(condition?{condition}:{}),...(mark?{exchange:mark}:{}),question,message_id:theirId,in_reply_to:answers,
    ...(named.length?{lf_refs:named}:{}),subject:String(m.subject||'').slice(0,140),excerpt:replyText(m).replace(/\s+/g,' ').slice(0,600)});
   if(!(Date.parse(p.last_reply_at)>=Date.parse(written||NOW())))p.last_reply_at=written||NOW();
   // A new condition re-opens the owner's decision even if an earlier one was already answered.
   if(owned){noteCondition(p,condition);stats.conditional=(stats.conditional||0)+1}
   // A yes to the offer as made clears an earlier counter; a counter (the link back from A or elsewhere) means the offer as made
   // is not agreed, so a link they place later starts no obligation from C (exchange.mjs noteTheirLink) until they accept it.
   if(mark==='accepted'||mark==='agreed')delete ex.countered_at;
   if(mark==='accepted'){ex.status='accepted';ex.accepted_at=NOW();stats.exchange_accepted=(stats.exchange_accepted||0)+1;settleLinkBack(p,'exchange_accepted')}
   else if(mark==='counter'){ex.countered_at=NOW();stats.exchange_counter=(stats.exchange_counter||0)+1}
   // They want nothing back: an exchange they have not linked for yet is off (a link already live stays owed).
   else if(mark==='declined'&&['offered','accepted'].includes(ex.status)){ex.status='declined';ex.declined_at=NOW();stats.exchange_declined=(stats.exchange_declined||0)+1}
   // An opt-out matched to a prospect (an older one on the sender's own host included) is the publisher's opt-out all the same:
   // every host of it we emailed is suppressed, as for one matched to no prospect, so the parent or subdomain we pitched last
   // week gets no follow-up either (R7E-1).
   if(negative){stats.negative++;applyOptOut(state,p,from);suppressFamily(state,[fromDomain,p.domain],{byDomain,me,reason:'Opt-out'})}
   else{
    if(kind==='positive'||mark==='accepted'){if(kind==='positive')stats.positive++;if(!SETTLED.has(p.status))p.status='positive';if(p.status!=='declined')p.next_link_check=NOW()}
    else if(!SETTLED.has(p.status))p.status='replied';
    if(question)stats.questions=(stats.questions||0)+1;
    // A suppressed or declined conversation is never answered again, so it never waits for us either.
    p.awaiting_us=p.status!=='declined'&&!suppressed(state,p.email,p.domain);
   }
  }
  state.seen_replies[key]=NOW();
 }
 if(msgs.cursor)state.mail_cursor=msgs.cursor;
 if(Array.isArray(state.unmatched_replies))state.unmatched_replies=state.unmatched_replies.filter(r=>ageDays(r?.at)<UNMATCHED_KEEP_DAYS).slice(-200);
 state.reply_health={status:msgs.complete===false?'backlog':'ok',checked_at:NOW(),scanned:msgs.length};
 log(`replies: ${stats.scanned} scanned, ${stats.replies} replies, ${stats.bounces} failures, ${stats.delays} delays; ${state.reply_health.status}${stats.unmatched_optouts?`; ${stats.unmatched_optouts} opt-outs not matched to a prospect (sender suppressed)`:''}${stats.unmatched_replies?`; ${stats.unmatched_replies} replies to our outreach not matched to a prospect (kept for you; ${stats.followups_stopped||0} follow-ups stopped)`:''}${stats.exchange_accepted?`; ${stats.exchange_accepted} 3-way exchanges accepted`:''}${stats.form_replies?`; ${stats.form_replies} replies to contact-form messages`:''}`);
 return stats;
}
/** Accept a recipient proof only if it is complete, current, first-party and unsuppressed; record the outcome on the prospect. */
export function applyProof(state,p,proof,{followup=false}={}){
 const e=normalizeEmail(proof?.email),valid=proof?.ok===true&&e&&usableVerification(proof.verification,e)&&
  samePublisher(proof.evidence?.source,p.domain)&&proof.evidence?.email===e&&
  Number.isFinite(Date.parse(proof.evidence?.observed_at))&&Date.now()-Date.parse(proof.evidence.observed_at)>=0&&Date.now()-Date.parse(proof.evidence.observed_at)<DAY;
 if(!valid||suppressed(state,e,p.domain)||(followup&&e!==normalizeEmail(p.email))){
  const detail=proof?.detail?String(proof.detail).slice(0,60):undefined,prev=p.contact_quality;
  p.contact_quality={status:'held',reason:proof?.reason||'recipient_not_verified',...(detail?{detail}:{}),checked_at:NOW(),
   ...(Date.parse(proof?.retry_after||'')>Date.now()?{retry_after:proof.retry_after}:{})};delete p.recipient_proof;
  // Two publisher-side failures in a row: this publisher has no verifiable editorial inbox. Retire it from the
  // ready queue (record kept) so each cycle's checks go to prospects that can actually be emailed. A catch-all server
  // can never give a positive answer (the recipient rules hold it for good), and an inbox that answered "unknown" twice will
  // not either: those retire on the first strike.
  if(!followup&&p.status==='ready'&&!(CATCH_ALL_HOLD.test(detail||'')&&catchAllOpen(state).open)&&(RETIRE_AT_ONCE.test(detail||'')||publisherHold(detail)&&prev?.status==='held'&&publisherHold(prev.detail))){p.status='contact_unverifiable';p.reason=`No verifiable editorial inbox (${detail})`}
  return false;
 }
 p.email=e;p.email_source=proof.evidence.source;p.email_rank=proof.evidence.rank;
 p.recipient_proof={...proof,publisher_domain:p.domain};p.contact_quality={status:'verified',checked_at:NOW()};return true;
}
/**
 * Holds caused by the publisher (no address, wrong inbox type, DNS, catch-all, invalid/unknown mailbox) wait 3 days.
 * Holds caused on our side (login, permissions, credits, provider outage, time budget, our DNS resolver timing out) or with no recorded reason
 * are re-checked on the next run: fixing a login must not leave inboxes stuck for days.
 */
export const OUR_SIDE_HOLD=/^(?:mailbox_(?:verifalia_|verification_|verifier_|recently_inconclusive$|unknown_server$)|time_budget$|catch_all_daily_cap$|verification_error$|recipient_not_verified$|email_source_unreachable$|recipient_permission_required$|mx_dns_timeout$)/;
export const publisherHold=detail=>!!detail&&!OUR_SIDE_HOLD.test(detail);
/** Holds that mean "this mail server accepts every address": no check can ever pass there. */
export const CATCH_ALL_HOLD=/^(?:mailbox_accept_all|catch_all_domain)$/;
/** Holds that retire a ready prospect on the first strike: catch-all, or a second "unknown" from the same inbox (VC-2). */
export const RETIRE_AT_ONCE=/^(?:mailbox_accept_all|catch_all_domain|mailbox_unknown_repeated)$/;
import {PARSER_VERSION} from './recipient-policy.mjs';
/** Retirements decided by the address parser (not by a mailbox check): the only ones a parser improvement can change. */
const PARSER_RETIREMENT=new Set(['no_email_published','only_non_editorial_inbox_published','publisher_pages_unreachable','email_source_unreachable']);
const retiredDetail=p=>p.contact_quality?.detail||(String(p.reason||'').match(/\(([a-z_]+)\)$/)||[])[1]||'';
/**
 * Free queue screening (no verification credits): every ready prospect is checked against the strict,
 * first-party recipient rules once every 14 days. A publisher-side failure is held and screened again a day
 * later; two in a row retire the prospect from the ready queue. Passing prospects carry their best strictly
 * qualified address, so outreach's checks go only to sendable inboxes. After the address parser improves
 * (PARSER_VERSION), retired prospects that were never emailed get one free re-screen and return to 'ready' if they pass.
 */
export async function screenQueue({state,mailer,max=40,rescreenMax=30,deadline=Infinity,log=()=>{}}){
 const stats={screened:0,kept:0,held:0,retired:0,address_updated:0,rescreened:0,recovered:0};
 if(typeof mailer?.screenRecipient!=='function')return stats;
 const due=Object.values(state.prospects||{}).filter(p=>p.status==='ready'&&p.email&&ageDays(p.screened_at)>(p.screen_strike?1:14)&&!suppressed(state,p.email,p.domain))
  .sort((a,b)=>(b.score||0)-(a.score||0)).slice(0,max);
 // Our side (pages that did not load, an unreachable address source) is never held against the publisher: retried next cycle.
 const theirs=r=>publisherHold(r?.detail)&&r.detail!=='publisher_pages_unreachable';
 const byReason=(k,detail)=>{stats[k]??={};stats[k][detail]=(stats[k][detail]||0)+1};
 await pool(due,4,async p=>{
  if(Date.now()>deadline)return;
  let r;try{r=await mailer.screenRecipient(p,{state,deadline})}catch{return}
  stats.screened++;
  if(r?.ok){stats.kept++;p.screened_at=NOW();delete p.screen_strike;if(p.contact_quality?.via==='screen')delete p.contact_quality;
   const e=normalizeEmail(r.email);if(e&&e!==normalizeEmail(p.email)){p.email=e;p.email_source=r.evidence?.source;p.email_rank=r.evidence?.rank;stats.address_updated++}}
  else if(theirs(r)){
   p.screened_at=NOW();p.contact_quality={status:'held',reason:r.reason,detail:r.detail,checked_at:NOW(),via:'screen'};
   if(p.screen_strike){p.status='contact_unverifiable';p.reason=`No verifiable editorial inbox (${r.detail})`;delete p.screen_strike;stats.retired++;byReason('retired_by',r.detail)}
   else{p.screen_strike={detail:r.detail,at:NOW()};stats.held++}
  }
 });
 const retired=Object.values(state.prospects||{}).filter(p=>p.status==='contact_unverifiable'&&(p.screen_v||1)<PARSER_VERSION&&p.page_url&&PARSER_RETIREMENT.has(retiredDetail(p))&&
   !(p.history||[]).some(h=>h.type==='initial'||h.type==='followup')&&!wasContacted(state,p.domain)&&!suppressed(state,p.email,p.domain))
  .sort((a,b)=>(b.score||0)-(a.score||0)).slice(0,Math.max(0,rescreenMax));
 await pool(retired,4,async p=>{
  if(Date.now()>deadline)return;
  let r;try{r=await mailer.screenRecipient(p,{state,deadline})}catch{return}
  stats.rescreened++;
  const e=r?.ok?normalizeEmail(r.email):'';
  if(e&&!suppressed(state,e,p.domain)){
   Object.assign(p,{status:'ready',email:e,email_source:r.evidence?.source,email_rank:r.evidence?.rank,screened_at:NOW(),screen_v:PARSER_VERSION,recovered_at:NOW()});
   delete p.reason;delete p.contact_quality;delete p.screen_strike;stats.recovered++;return;
  }
  // An unreachable publisher gets two more tries in later cycles before this parser version is settled for it.
  if(!theirs(r)&&(p.rescreen_tries=(p.rescreen_tries||0)+1)<3)return;
  p.screen_v=PARSER_VERSION;delete p.rescreen_tries;
 });
 log(`queue screening (free, nothing sent): ${stats.screened} checked, ${stats.kept} sendable, ${stats.held} held for a second look, ${stats.retired} retired, ${stats.address_updated} switched to a better published address`+
  (stats.rescreened?`; ${stats.rescreened} retired prospects re-screened under the improved address rules, ${stats.recovered} back in the queue`:''));
 return stats;
}
/**
 * Make the Sent folder the ground truth for "already emailed". A prospect whose address is in Sent but whose
 * record has no pitch (state lost or overwritten, as on 2026-11-25 when two cycles overlapped) is marked as
 * contacted so it is never pitched again; anyone who received two emails within a day gets no further email.
 * It also notices the owner's own answers: mail to a publisher who replied, sent after that reply and not by
 * Autopilot, means the owner has answered (awaiting_us cleared) and has decided any condition they raised. A 3-way
 * exchange offer Autopilot saved as an answer draft becomes an offer on record once that draft is in Sent.
 *
 * The whole contact window (90 days) is read, paging back past the newest 1000 messages; if it cannot be read in
 * full this throws, so the stage fails and nothing is sent. `index` (a Map, optional) receives every recipient
 * address with its newest send time, so the send step can check an address chosen after this ran (in memory only).
 */
export async function reconcileSent({state,imap,days=90,index=null,now=()=>Date.now(),deadline=Infinity,log=()=>{}}){
 // Published: outreach counts only. How much mail the owner's account sent (the 90 days read) is not published.
 const stats={restored:0,duplicates:0};
 // Until this cycle's check succeeds, an earlier cycle's timestamp must not pass for a current one (automatic answers read it).
 delete state.sent_reconciled_at;
 if(typeof imap?.sentRecipients!=='function')throw Error('the transport cannot read the Sent folder, so nothing is sent this cycle'); // fail closed
 const since=new Date(now()-days*DAY),{sent,complete,oldest}=await readSent(imap,since,{now,deadline,pages:10,pageSize:1000});
 if(!Array.isArray(sent))throw Error('Invalid Sent mailbox response');
 if(!complete&&!(oldest<=since.getTime()+DAY))throw Error(`the Sent folder could not be read back ${days} days in full, so nothing is sent this cycle`);
 state.contacted??={};
 if(index instanceof Map)for(const m of sent){const e=normalizeEmail(String(m?.to||'').toLowerCase()),t=Date.parse(m?.at);if(e&&Number.isFinite(t)&&!(index.get(e)>=t))index.set(e,t)}
 const byTo=new Map(),ownBy=new Map();
 // An answer Autopilot saved in Gmail Drafts carries our <lf-...> id: if the owner sends that draft and Gmail keeps the id,
 // it is still the owner's answer.
 const draftIds=new Set(Object.values(state.prospects||{}).flatMap(p=>(p.history||[]).filter(h=>h.type==='answer'&&h.via==='draft'&&h.message_id).map(h=>h.message_id)));
 for(const m of sent){const e=normalizeEmail(m.to);if(!e)continue;(byTo.get(e)||byTo.set(e,[]).get(e)).push(Date.parse(m.at)||Date.now());
  // Only mail with a real Date, and without one of our own <lf-...> ids (unless it is a draft we saved for the owner), can be the owner's answer.
  const t=Date.parse(m.at),id=String(m.message_id||m.messageId||'');if(Number.isFinite(t)&&(!/<lf-/.test(id)||draftIds.has(id.match(/<lf-[^>]+>/)?.[0])))(ownBy.get(e)||ownBy.set(e,[]).get(e)).push(t)}
 // An exchange offer saved as an answer draft is on record once the owner has sent that draft (its id is in Sent).
 const sentById=new Map();for(const m of sent){const id=String(m?.message_id||m?.messageId||'').match(/<lf-[^>]+>/)?.[0],t=Date.parse(m?.at);if(id&&Number.isFinite(t))sentById.set(id,t)}
 // Each Sent-folder message belongs to one prospect, so one email is never counted twice (R5E-2). By our own <lf-...> id: the
 // prospect whose history holds it (a pitch, follow-up or answer, sent or saved as a draft: a draft the owner sends belongs to
 // the prospect that drafted it), or the prospect it was restored on earlier in this pass. Mail without an id of ours (sent by
 // hand, or recorded before ids were) matches a record by address and time (within 15 minutes); a message with its own id that
 // is on record nowhere is a distinct email, never merged into a sibling's by that window (R5E-5).
 const lfId=m=>String(m?.message_id||m?.messageId||'').match(/<lf-[^>]+>/)?.[0]||'';
 const idOwner=new Map(),recorded=[];
 for(const q of Object.values(state.prospects||{}))for(const h of q?.history||[]){
  const id=String(h?.message_id||'').match(/<lf-[^>]+>/)?.[0]||'';
  if(id&&['initial','followup','answer'].includes(h.type)&&!idOwner.has(id))idOwner.set(id,q);
  // A pitch restored here earlier (reconciled) is that prospect's claim on the message, so it counts too.
  if(!h?.to||!(['initial','followup'].includes(h.type)?h.mode!=='draft':h.type==='answer'&&h.via==='send'))continue;
  const e=normalizeEmail(String(h.to).toLowerCase()),t=Date.parse(h.at);if(e&&Number.isFinite(t))recorded.push([e,t,q,id])}
 const sentFor=new Map();for(const m of sent){const e=normalizeEmail(m.to);if(e)(sentFor.get(e)||sentFor.set(e,[]).get(e)).push(m)}
 const onRecordElsewhere=(m,p)=>{const id=lfId(m),e=normalizeEmail(m.to),t=Date.parse(m.at)||Date.now();
  if(id&&idOwner.has(id))return idOwner.get(id)!==p;
  return recorded.some(([re,rt,q,rid])=>q!==p&&re===e&&Math.abs(rt-t)<15*60e3&&!(id&&rid))};
 let answered=0;
 for(const p of Object.values(state.prospects||{})){
  const offerSent=sentById.get(p.exchange_draft?.message_id);
  if(offerSent&&promoteExchangeDraft(p,new Date(offerSent).toISOString(),{state}))stats.exchange_offers_sent=(stats.exchange_offers_sent||0)+1;
  const addrs=new Set([p.email,...(p.history||[]).map(h=>h.to)].map(x=>normalizeEmail(x||'')).filter(Boolean));
  const people=new Set([...addrs,...(p.history||[]).filter(h=>h.type==='reply').map(h=>normalizeEmail(h.from||''))].filter(Boolean));
  // Mail a cycle sent but never published (■ Stop, a failed push or publish job, the leak guard, the time limit; R4R1-E2E-1,
  // R4R2-S1, R4R2-S2): an email with one of our own <lf-...> ids that no record holds (nor a draft we saved), sent to this
  // conversation's people after the last email we have on record for it. It is recorded now, so it is never sent a second time.
  // Judged by our own clock only (the Date of our own mail against our own records), never by the time their reply was read: a
  // reply read again after an unpublished cycle gets a later time, and their Date header may be ahead of ours or missing. Its id
  // says what it was ('a' an answer, 'p' a pitch or follow-up); an older id without a mark is an answer when a reply is on record
  // that does not name it. An answer closes the conversation (it is not the owner's); anything else is the follow-up.
  let lostAnswer=false;
  const pitched=(p.history||[]).find(h=>h.type==='initial'&&h.mode!=='draft');
  if(pitched){
   const lastOut=lastOutboundAt(p),pitchedAt=Date.parse(pitched.at);
   const lost=[...people].flatMap(e=>(sentFor.get(e)||[]).map(m=>[e,m])).filter(([,m])=>{const id=lfId(m),t=Date.parse(m.at);return id&&!idOwner.has(id)&&!draftIds.has(id)&&Number.isFinite(t)&&t>lastOut})
    .sort((a,b)=>Date.parse(a[1].at)-Date.parse(b[1].at));
   for(const [e,m] of lost){
    const id=lfId(m);if(idOwner.has(id))continue; // one email to several of its people
    const t=Date.parse(m.at),when=new Date(t).toISOString(),k=lfKind(id),replies=(p.history||[]).filter(h=>h.type==='reply');
    const answer=k==='a'||!k&&replies.length>0&&!replies.some(r=>r.in_reply_to===id||(r.lf_refs||[]).includes(id));
    // A follow-up never goes out within FOLLOWUP_DAYS (at least 2) of the first pitch: an email sooner than that is not this
    // prospect's follow-up but a sibling's lost pitch to the same address, restored on that sibling below (R5E-5).
    if(!answer&&!(t-pitchedAt>=2*DAY))continue;
    idOwner.set(id,p);recorded.push([e,t,p,id]);
    if(answer){
     (p.history??=[]).push({type:'answer',at:when,message_id:id,to:e,via:'send',reconciled:true});
     if(p.awaiting_us){p.awaiting_us=false;lostAnswer=true}
     // Whatever it said, a fee request it answered counts as countered: a second automatic counter never follows.
     if(p.condition==='paid'&&p.needs_owner&&!p.owner_decided_at)p.paid_counter_at??=when;
     stats.answers_restored=(stats.answers_restored||0)+1;
    }else{
     (p.history??=[]).push({type:'followup',at:when,message_id:id,to:e,mode:'send',reconciled:true});
     if(p.status==='sent')p.status='followed_up';
     // Only one follow-up is ever sent (RECIPIENT-SAFETY rule 7).
     if(!p.no_followup){p.no_followup=true;p.no_followup_reason='Follow-up restored from the Sent folder (its cycle was never published)'}
     stats.followups_restored=(stats.followups_restored||0)+1;
    }
   }
  }
  if(p.awaiting_us&&Date.parse(p.last_reply_at)&&!lostAnswer){
   // Mail Autopilot sent itself (pitches, follow-ups, automatic answers) is in the history: it is not the owner's answer.
   const ours=(p.history||[]).filter(h=>h.to&&(['initial','followup'].includes(h.type)?h.mode!=='draft':h.via==='send')).map(h=>[normalizeEmail(h.to),Date.parse(h.at)]);
   const after=Date.parse(p.last_reply_at);
   const hit=[...people].flatMap(e=>(ownBy.get(e)||[]).map(t=>[e,t])).find(([e,t])=>t>after&&!ours.some(([oe,ot])=>oe===e&&Math.abs(ot-t)<15*60e3));
   if(hit){p.awaiting_us=false;p.owner_answered_at=new Date(hit[1]).toISOString();if(p.needs_owner&&!p.owner_decided_at){p.owner_decided_at=NOW();p.owner_decision='answered_in_gmail'}answered++}
  }
  const times=[...addrs].flatMap(e=>byTo.get(e)||[]).sort((a,b)=>a-b);if(!times.length)continue;
  const first=new Date(times[0]).toISOString(),last=new Date(times.at(-1)).toISOString();
  if(!(p.history||[]).some(h=>h.type==='initial'&&h.mode!=='draft')){
   // Only mail on record nowhere is restored as this prospect's pitch. Mail already recorded on a sibling prospect is that
   // prospect's email: this one is only marked contacted (below), and a ready one never emails the address again.
   const when=m=>Date.parse(m.at)||Date.now();
   const mine=[...addrs].flatMap(e=>sentFor.get(e)||[]).filter(m=>!onRecordElsewhere(m,p)).sort((a,b)=>when(a)-when(b));
   if(mine.length){
    const m=mine[0],t=when(m),to=normalizeEmail(p.email||'')||[...addrs][0];
    const id=lfId(m);
    (p.history??=[]).push({type:'initial',at:new Date(t).toISOString(),to,mode:'send',reconciled:true,...(id?{message_id:id}:{})});
    if(['ready','drafted','contact_form','no_contact'].includes(p.status))p.status='sent';
    p.next_link_check??=new Date(t+5*DAY).toISOString();stats.restored++;
    // That message is now this prospect's: a sibling for the same address sees it on record elsewhere.
    if(id)idOwner.set(id,p);recorded.push([normalizeEmail(m.to),t,p,id]);
   }else if(p.status==='ready'){p.status='skipped_duplicate';p.skip_reason='This address was already emailed';stats.already_on_record=(stats.already_on_record||0)+1}
  }
  if(!(Date.parse(state.contacted[p.domain])>=times.at(-1)))state.contacted[p.domain]=last;
  // Two emails less than a day apart is never intended (a follow-up comes days later): do not write to them again.
  // The hold applies to every pair; a pair sent after the publisher replied (the owner's or an automatic answer) is a
  // conversation, so it is counted apart from accidental duplicates.
  if(times.some((t,i)=>i>0&&t-times[i-1]<DAY)&&!p.duplicate_sent){
   p.duplicate_sent=true;p.no_followup=true;
   const firstReply=(p.history||[]).find(h=>h.type==='reply'),replied=Date.parse(firstReply?.written_at||firstReply?.at||'');
   const cold=Number.isFinite(replied)?times.filter(t=>t<replied):times;
   if(cold.some((t,i)=>i>0&&t-cold[i-1]<DAY)){p.no_followup_reason='Received a duplicate email';stats.duplicates++}
   else{p.no_followup_reason??='Two emails within a day in a conversation';stats.conversation_pairs=(stats.conversation_pairs||0)+1}
  }
 }
 if(answered)stats.owner_answered=answered;
 state.sent_reconciled_at=NOW();
 log(`sent-folder check (last ${days} days, complete): ${stats.restored} unrecorded pitches restored to the record, ${stats.duplicates} recipients found with a duplicate email (no further email to them)${answered?`, ${answered} replies answered by you in Gmail`:''}${stats.answers_restored?`, ${stats.answers_restored} automatic answers from an unpublished cycle restored to the record`:''}${stats.followups_restored?`, ${stats.followups_restored} follow-ups from an unpublished cycle restored to the record`:''}`);
 return stats;
}
const NO_CREDITS=/credits_used_up|budget_exhausted/;
/** When we last emailed this prospect by our own records (ms, 0 if never): a pitch or follow-up sent, or an automatic answer. */
export const lastOutboundAt=p=>Math.max(0,...(p?.history||[]).filter(h=>(['initial','followup'].includes(h?.type)&&h.mode!=='draft')||(h?.type==='answer'&&h.via==='send')).map(h=>Date.parse(h.at)).filter(Number.isFinite));
/**
 * This cycle's Sent-folder index shows an email to `email` more than 15 minutes after the last one on record for `p` (R4R2-S1,
 * R4R2-S2): sent by hand from Gmail, or by a cycle whose results were never published. No follow-up and no automatic answer
 * goes out then. Our own clock against our own records: never the time their reply was read.
 */
export const sentSinceRecord=(sentIndex,p,email)=>{if(!(sentIndex instanceof Map))return false;const t=sentIndex.get(normalizeEmail(String(email||'').toLowerCase()));return Number.isFinite(t)&&t>lastOutboundAt(p)+15*60e3};
/** The verifier already holds an inconclusive answer for this inbox that cannot change yet: asking again only wastes a slot. */
export const coolingDown=(p,now=Date.now())=>p.contact_quality?.status==='held'&&Date.parse(p.contact_quality.retry_after||'')>now;
/** A publisher-side hold (screen or mailbox check) waits 3 days: the same pages and mailbox give the same answer before then. */
export const heldByPublisher=(p,now=Date.now())=>p.contact_quality?.status==='held'&&publisherHold(p.contact_quality.detail)&&now-Date.parse(p.contact_quality.checked_at)<3*DAY;
/**
 * Every address already emailed, with its newest send (ms): pitches, follow-ups and automatic answers on record, the
 * addresses restored from the Sent folder after a vault reset (state.restored_sent), and this cycle's Sent-folder read
 * (`sentIndex`). One person who publishes the same address on two sites is still one person.
 */
export function emailedAddresses(state,{sentIndex=null}={}){
 const out=new Map(),mark=(e,t)=>{e=normalizeEmail(String(e||'').toLowerCase());const ms=typeof t==='number'?t:Date.parse(t);if(e&&Number.isFinite(ms)&&!(out.get(e)>=ms))out.set(e,ms)};
 for(const p of Object.values(state.prospects||{}))for(const h of p.history||[])if(((h.type==='initial'||h.type==='followup')&&h.mode!=='draft')||(h.type==='answer'&&h.via==='send'))mark(h.to,h.at);
 for(const [e,t] of Object.entries(state.restored_sent||{}))mark(e,t);
 if(sentIndex instanceof Map)for(const [e,t] of sentIndex)mark(e,t);
 return out;
}
/** When this address was last emailed (ms) if that was within the 90-day contact window, else 0. */
export const emailedWithin=(emailed,e,now=Date.now())=>{const t=emailed.get(normalizeEmail(String(e||'').toLowerCase()));return Number.isFinite(t)&&now-t<90*DAY?t:0};
/**
 * The pitched page's search demand when its first email goes out (counts only, from the demand data the cycle already
 * fetched): the "before" value that traffic around a won link is later compared with. Recorded once per page.
 */
export function noteBaseline(state,url,demand){
 const k=normUrlKey(url),d=k&&demand?.[k];if(!d||state.asset_baseline?.[k])return false;
 const pick=Object.fromEntries(['impressions','clicks','position','etv','keywords','striking','top3'].filter(f=>d[f]!==null&&d[f]!==''&&Number.isFinite(Number(d[f]))).map(f=>[f,Number(d[f])]));
 if(!Object.keys(pick).length)return false;
 (state.asset_baseline??={})[k]={at:NOW(),source:d.source==='gsc'?'gsc':'dataforseo',...pick};return true;
}
/** Free DNS lookups: learn the mail-host class of queued inboxes (at most `max` per cycle, 30-day memory). */
export async function classifyQueue(state,mailer,list,{max=80}={}){
 if(typeof mailer?.mxClassOf!=='function')return 0;
 const due=list.filter(p=>p.email&&!(p.mx_class&&ageDays(p.mx_checked_at)<30)).slice(0,max);
 await pool(due,8,async p=>{const c=await mailer.mxClassOf(p,{state}).catch(()=>null);if(c){p.mx_class=c;p.mx_checked_at=NOW()}});
 return due.length;
}
/**
 * Priority of spending one verification credit here: the measured chance the inbox verifies x the prospect's priority
 * score (linkLikelihood, a ranking heuristic, not a probability), so the product only orders inboxes.
 * A recent weekend screen that found the mailbox deliverable makes a pass likely, so that inbox goes first in its window
 * (the screen itself is never a send proof: a fresh check is still bought).
 */
export const prescreened=(p,now=Date.now())=>p?.prescreen?.result==='valid'&&now-Date.parse(p.prescreen.at)<7*DAY;
// An inbox waiting to be re-checked after an inconclusive answer: ranked by the lower of its host's rate and the measured
// re-check pass rate (v8 CV-4), so re-checks do not take credits from fresh inboxes that verify more often.
const RECHECK=/^mailbox_(?:unknown|unknown_server|recently_inconclusive)$/;
export const creditValue=(state,p,likelihood,now=Date.now())=>{
 const rate=RECHECK.test(p?.contact_quality?.detail||'')?Math.min(verifyPassRate(state,p.mx_class),recheckPassRate(state)):verifyPassRate(state,p.mx_class);
 return likelihood*(prescreened(p,now)?Math.max(0.9,rate):rate)};
// Spread comparable first pitches across sites without overruling the quality
// model. Score once per item, then rotate sites inside a 10% band of its leader.
// Higher bands, verified proofs and due follow-ups retain priority.
export function portfolioOrder(items,value,prospect=x=>x){
 const sorted=items.map(x=>({x,v:value(x)})).sort((a,b)=>b.v-a.v),out=[];
 for(let i=0;i<sorted.length;){
  const floor=sorted[i].v*.9,counts=new Map(),band=[];
  do{
   const row=sorted[i++],key=prospect(row.x).site;
   row.rank=counts.get(key)||0;counts.set(key,row.rank+1);band.push(row);
  }while(i<sorted.length&&sorted[i].v>=floor);
  band.sort((a,b)=>a.rank-b.rank);
  for(const row of band)out.push(row.x);
 }
 return out;
}
const utcDay=ms=>new Date(ms).toISOString().slice(0,10);
/**
 * Verify the best queued inboxes ahead of their send window (no email is sent). Runs every cycle on the day's free
 * credits, so a cycle inside the window can send at once instead of spending its time verifying. Only inboxes whose
 * window opens within `withinHours` are checked, so every proof is still under 24 h old when the email goes out.
 *
 * Order: due follow-ups first (only when follow-ups are sent; a re-check of an address that passed days ago is the best use of a credit), then new
 * prospects by expected value. A follow-up due later today, beyond the horizon, keeps a credit reserved. Checking stops
 * once fresh proofs plus reserved follow-ups fill each sending day's remaining capacity (cap minus sent that day): any
 * further proof would expire before it could be used.
 *
 * Saturday mornings are send windows (setSendPolicy), so Friday's and Saturday's credits back Saturday sends like any
 * weekday's; Sunday never sends, and its credits back Monday's windows from the moment those are within the horizon.
 *
 * When nothing can be sent before today's credits reset (no queued inbox's window opens within the horizon of any moment
 * before the reset: Saturday afternoon and evening once the last Saturday window has closed, or Friday night and all of
 * Saturday with Saturday sending off), the leftover credits screen the best queued inboxes instead: "invalid",
 * catch-all and a repeated unknown retire the inbox, "valid" only raises its rank (p.prescreen); a screen is never a send
 * proof. Sunday's credits go to Monday's windows first, once those are within the horizon.
 *
 * Pacing (VC-1): `max` counts the visits that spent a credit, so cached answers never use up a cycle; visits that cost
 * nothing are bounded at 2 x max. From 7 h before the reset the cap is the free credits left (they expire at midnight UTC),
 * and from 5 h before it, credits no send can use any more (every inbox left is covered: its day's sends are full, or its
 * page has its first emails that day) screen the queue instead of expiring, on any day of the week.
 *
 * v8: one proof per publisher family (CV-1, stats.same_publisher); `eligible(p)` (optional) leaves out prospects the send loop
 * could not use (unknown site, blocked page, no pitchable page: stats.not_sendable, CV-3); `sendBlocked` (the send stage cannot
 * run this cycle) buys no proofs at all, only screens in the last 5 h before the reset (stats.send_blocked, CV-7).
 *
 * Follow-ups past FOLLOWUP_MAX_DAYS (`maxFollowupDays`) leave the queue without a credit, and a follow-up whose check gives
 * an answer no wait can change is retired here, by the send loop's rule (retireFollowup).
 */
export async function preverify({state,mailer,max=5,withinHours=20,now=()=>new Date(),deadline=Infinity,followups=true,followupDays=6,maxFollowupDays,cap=Infinity,drafts=false,sentIndex=null,eligible=null,sendBlocked=false,creditHold=false,failingSites=null,log=()=>{}}){
 const stats={checked:0,verified:0,held:0},extra={followups_checked:0,followups_verified:0,followups_retired:0,followups_expired:0,followups_sent_elsewhere:0,reserved_for_followups:0,capacity_full:0,catch_all_retired:0,screened:0,prescreen_valid:0,prescreen_retired:0,owner_held:0};
 const fuRetiredBy={},heldBy={};
 if(typeof mailer?.authorizeRecipient!=='function')return stats;
 syncOwnerSkippedEmails(state); // no credit for an address of a skipped publisher, as it is now
 const t=now(),nowMs=t.getTime(),horizon=withinHours*36e5,today=utcDay(nowMs),all=Object.values(state.prospects||{});
 // Catch-all servers accept every address, so no check can ever pass there: such holds leave the queue at once.
 // OUTREACH_CATCH_ALL=published (recipient-policy.mjs catchAllOpen): publishers retired only because their server is catch-all come
 // back to the ready queue, unless anything ever went to them (an email, an answer or a contact-form message) or they are held.
 const caOpen=catchAllOpen(state,nowMs).open;
 if(caOpen)for(const p of all)if(p.status==='contact_unverifiable'&&CATCH_ALL_HOLD.test(p.contact_quality?.detail||'')&&p.email&&p.page_url&&
   !(p.history||[]).some(h=>['initial','followup','answer','form_prepared','form_submitted'].includes(h?.type))&&!suppressed(state,p.email,p.domain)&&!contactedWithin(state,p.domain,90)&&!ownerHold(state,p)){
   p.status='ready';delete p.contact_quality;delete p.reason;p.catch_all_revived_at=NOW();extra.catch_all_revived=(extra.catch_all_revived||0)+1}
 if(!caOpen)for(const p of all)if(p.status==='ready'&&p.contact_quality?.status==='held'&&CATCH_ALL_HOLD.test(p.contact_quality.detail||'')){
  p.status='contact_unverifiable';p.reason=`No verifiable editorial inbox (${p.contact_quality.detail})`;extra.catch_all_retired++}
 // Setup blocks still allow local queue maintenance. No credit query,
 // third-party prescreen or mailbox proof may start during this hold.
 if(creditHold)return {...stats,send_blocked:true,credit_hold:true,catch_all_retired:extra.catch_all_retired};
 const learned=assetStats(state);
 const waiting=p=>heldByPublisher(p)|| // only publisher-side holds wait 3 days
  coolingDown(p,nowMs); // a cached "inconclusive" answer cannot change yet
 // An address already emailed (for another publisher, or before the vault was replaced) is never pitched again: no credit for it.
 const emailed=emailedAddresses(state,{sentIndex});
 // Our sites in an outage (passed in, or held by this cycle's send loop for the same state) and the prospects that loop found it
 // cannot use: none gets a proof here, as it would expire unused; a holder among them covers no publisher (CV-1, AEO-2).
 const cyc=CYCLE.get(state),failing=new Set([...(failingSites||[]),...(cyc?.failing||[])].map(bareSite)),stuck=cyc?.stuck||new Set();
 const proofUntil=p=>usableVerification(p.recipient_proof?.verification,p.email)?Date.parse(p.recipient_proof.verification.expires_at):0; // proofs are judged on the real clock, as at send time
 // Due follow-ups: the first email went out and the follow-up is due by the time its send window opens.
 const fmax=followupMaxDays(followupDays,maxFollowupDays);
 const fus=[];if(followups)for(const p of all){
  if(reviveFollowup(p,state,nowMs))extra.followups_revived=(extra.followups_revived||0)+1;
  if(p.status!=='sent'||p.replied_at||p.no_followup||!p.email||(p.qv||1)<QUALIFY_VERSION||suppressed(state,p.email,p.domain))continue;
  if(linksUs(p)){extra.followups_linked=(extra.followups_linked||0)+1;continue} // no credit for a follow-up that never goes out
  const initial=(p.history||[]).find(h=>h.type==='initial'&&h.mode!=='draft'),first=Date.parse(initial?.at)||nowMs;
  // Past FOLLOWUP_MAX_DAYS no follow-up goes out: it leaves the follow-up queue, with no credit and no reservation.
  if(initial&&nowMs-first>fmax*DAY){expireFollowup(p);extra.followups_expired++;continue}
  if(ownerHold(state,p)){extra.owner_held++;continue} // a paused site or a publisher the owner skipped gets no credit
  if(failing.has(bareSite(p.site))){extra.asset_site_failing=(extra.asset_site_failing||0)+1;continue} // held by the send loop until it answers
  // A follow-up only goes in the same thread: a pitch restored from the Sent folder (no message id) is never followed up.
  if(!initial?.message_id)continue;
  // The Sent folder shows mail to them that no record holds (by hand, or an unpublished cycle's follow-up): no follow-up, no credit.
  if(sentSinceRecord(sentIndex,p,p.email)){p.no_followup=true;p.no_followup_reason='The Sent folder shows an email to them after the last one on record';extra.followups_sent_elsewhere++;continue}
  const w=nextSendWindow(p.domain,new Date(Math.max(nowMs,first+followupDays*DAY)));if(w&&w.getTime()-first<=fmax*DAY)fus.push({p,w:w.getTime()});
 }
 const fresh=all.filter(p=>p.status==='ready'&&p.email&&(p.qv||1)>=QUALIFY_VERSION&&!suppressed(state,p.email,p.domain)&&!ownerHold(state,p)&&!contactedWithin(state,p.domain,90)&&!emailedWithin(emailed,p.email))
  .filter(p=>{if(failing.has(bareSite(p.site))){extra.asset_site_failing=(extra.asset_site_failing||0)+1;return false}if(stuck.has(p)){extra.not_sendable=(extra.not_sendable||0)+1;return false}return true})
  .filter(p=>!mailer.requiresDocumentedPermission||permissionValid(p,{now:nowMs}))
  .filter(p=>{if(typeof eligible!=='function')return true;let ok=false;try{ok=!!eligible(p)}catch{ok=false}if(!ok)extra.not_sendable=(extra.not_sendable||0)+1;return ok})
  .map(p=>({p,w:nextSendWindow(p.domain,t)?.getTime()})).filter(x=>x.w);
 const inH=x=>x.w-nowMs<=horizon; // a proof bought now must not expire before the window
 // Sending capacity per UTC day: cap minus what was already sent (in draft mode: drafted) that day, minus proofs and
 // reservations already covering it. A page gets at most PER_ASSET_DAILY first emails a day (runOutreach), so a proof for
 // a prospect whose page is already full that day would expire unused.
 const sentOn={},assetOn={},counts=h=>(h.type==='initial'||h.type==='followup')&&(drafts?h.mode==='draft':h.mode!=='draft');
 for(const p of all)for(const h of p.history||[])if(counts(h)){const d=String(h.at||'').slice(0,10);sentOn[d]=(sentOn[d]||0)+1;if(h.type==='initial'&&p.asset_url){const k=d+'|'+p.asset_url;assetOn[k]=(assetOn[k]||0)+1}}
 const capN=Number.isFinite(Number(cap))?Number(cap):Infinity,room={},left=d=>(room[d]??=Math.max(0,capN-(sentOn[d]||0))),take=d=>{room[d]=left(d)-1};
 const aRoom={},aLeft=(d,u)=>(aRoom[d+'|'+u]??=Math.max(0,PER_ASSET_DAILY-(assetOn[d+'|'+u]||0))),aTake=(d,u)=>{aRoom[d+'|'+u]=aLeft(d,u)-1};
 for(const x of fus)if(inH(x)&&proofUntil(x.p)>x.w)take(utcDay(x.w));
 for(const x of fresh)if(inH(x)&&proofUntil(x.p)>x.w){take(utcDay(x.w));aTake(utcDay(x.w),x.p.asset_url)}
 // A follow-up our first email proves (deliveredProof) costs no credit, so none is kept back for it.
 let reserved=0;for(const x of fus)if(!inH(x)&&utcDay(x.w)===today&&!proofUntil(x.p)&&!waiting(x.p)&&!deliveredProof(x.p,{state,now:x.w})){reserved++;take(today)}
 // The window to plan for: the inbox's next window on a day that still has room (today's may already be full), within the horizon.
 const slot=x=>{let w=x.w;for(let i=0;i<2&&w&&left(utcDay(w))<=0;i++){const d=new Date(w);w=nextSendWindow(x.p.domain,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+1)))?.getTime()}
  return w&&w-nowMs<=horizon&&left(utcDay(w))>0?w:null};
 extra.reserved_for_followups=reserved;
 const credits=typeof mailer.verifierCredits==='function'?async screen=>{try{const n=await mailer.verifierCredits({state,screen});return Number.isFinite(n)?n:Infinity}catch{return Infinity}}:async()=>Infinity;
 const ranked=async list=>{await classifyQueue(state,mailer,list.map(x=>x.p));
  return portfolioOrder(list,x=>creditValue(state,x.p,linkLikelihood(x.p,{assets:learned}),nowMs),x=>x.p)};
 const resetAt=Date.UTC(t.getUTCFullYear(),t.getUTCMonth(),t.getUTCDate()+1),toReset=resetAt-nowMs;
 // Today's credits can still back a send if a queued inbox's window comes within the horizon before they reset.
 const backable=x=>x.w-resetAt<horizon;
 // The last hours before the free credits reset (from 17:00 UTC, once the next day's US windows are inside the horizon): a free
 // credit not spent now expires, so the cap becomes the free credits left. Earlier cycles keep the configured pacing (`max`).
 if(toReset<=7*36e5){const free=await credits(true);if(Number.isFinite(free)&&free>max)max=free}
 // `n` counts the visits that spent a credit (every visit when the transport cannot read its credits). Visits that cost nothing
 // (a cached answer, a page-level hold) never use up the cap; they are bounded on their own, at twice the cap.
 let n=0,zero=0,cut=false,spent=0,measured=false;const visited=new Set();
 const count=(before,after)=>{const cost=Number.isFinite(before)&&Number.isFinite(after)?Math.max(0,before-after):null;
  if(cost===null){n++;return}measured=true;spent+=cost;if(cost>0)n++;else zero++};
 const full=()=>n>=max||zero>=2*max;
 // Screens with free credits that would otherwise expire: "invalid", catch-all and a repeated unknown retire the inbox, "valid"
 // only raises its rank (p.prescreen). A screen is never a send proof; follow-ups are never screened.
 const screenable=()=>fresh.filter(x=>!visited.has(x.p)&&!proofUntil(x.p)&&!waiting(x.p)&&!(nowMs-Date.parse(x.p.prescreen?.at||'')<7*DAY));
 const runScreens=async list=>{for(const x of list){
   if(full()||deadline-Date.now()<150e3){cut=true;break}
   const before=await credits(true);if(before-reserved<=0){stats.out_of_credits=true;break}
   visited.add(x.p);let r;try{r=await mailer.prescreenRecipient(x.p,{state,deadline})}catch{r=null}
   count(before,await credits(true));
   if(!r||r.ok)continue; // a screen never authorises anything
   if(NO_CREDITS.test(`${r.reason||''} ${r.detail||''}`)){stats.out_of_credits=true;break}
   if(!r.screened){applyProof(state,x.p,r);continue} // failed a free rule before any check (DE/AT/CH, no published inbox...): an ordinary hold
   if(/^(?:mailbox_(?:verifalia_|verification_|verifier_)|time_budget$|verification_error$|mx_dns_timeout$)/.test(r.detail||''))continue; // no answer (our side): screen it again later
   extra.screened++;const at=NOW();x.p.prescreen={result:r.screened||'unknown',at};
   if(r.screened==='valid')extra.prescreen_valid++;
   else if(x.p.status==='ready'&&(r.screened==='invalid'||(r.screened==='catch_all'||RETIRE_AT_ONCE.test(r.detail||''))&&!(caOpen&&(r.screened==='catch_all'||CATCH_ALL_HOLD.test(r.detail||''))))){
    x.p.status='contact_unverifiable';x.p.reason=`No verifiable editorial inbox (${r.detail})`;x.p.contact_quality={status:'held',reason:'no_verified_mailbox',detail:r.detail,checked_at:at};extra.prescreen_retired++}
  }};
 // The send stage cannot run (v8 CV-7: Gmail login, SENDER_NAME, Sent-folder check): a proof bought now would expire unused, so
 // only credits that expire anyway (the last 5 hours before the reset) are spent, on screens that are never a proof.
 if(sendBlocked){stats.send_blocked=true;if(toReset<=5*36e5&&typeof mailer.prescreenRecipient==='function'){const list=screenable();if(list.length)await runScreens(await ranked(list))}}
 else if([...fus,...fresh].some(backable)){
  // Credits are the scarce resource: follow-ups first, then where (chance to verify) x (priority score) is highest.
  const due=fus.filter(x=>inH(x)&&!proofUntil(x.p)&&!waiting(x.p)).sort((a,b)=>a.w-b.w);
  const queue=[...due.map(x=>({...x,followup:true})),...await ranked(fresh.filter(x=>inH(x)&&!proofUntil(x.p)&&!waiting(x.p)))];
  // One proof per publisher (v8 CV-1): only one of its ready prospects can be emailed within 90 days, so none is checked while
  // another already holds a usable proof or got one earlier in this pass. A sibling whose check fails leaves the next its turn.
  const covered=fresh.filter(x=>proofUntil(x.p)).map(x=>x.p.domain);
  for(const x of queue){
   if(full()){cut=true;break}
   if(!x.followup&&covered.some(d=>publisherFamily(d,x.p.domain))){extra.same_publisher=(extra.same_publisher||0)+1;continue}
   const w=slot(x);if(!w){extra.capacity_full++;continue} // the sends it could go out with are already covered
   if(!x.followup&&aLeft(utcDay(w),x.p.asset_url)<=0){extra.asset_full=(extra.asset_full||0)+1;continue} // its page already has its first emails for that day
   const before=await credits(false); // the cached balance: no network request after the first
   if(!x.followup&&before-reserved<=0){stats.out_of_credits=true;break} // the rest is kept for follow-ups due later today
   // A single slow mail server can take ~2 minutes to verify: never start one without that much time left.
   if(deadline-Date.now()<150e3){cut=true;break}
   visited.add(x.p);stats.checked++;if(x.followup)extra.followups_checked++;
   let proof;try{proof=await mailer.authorizeRecipient(x.p,{state,followup:!!x.followup,deadline})}catch{proof={ok:false,reason:'verification_error'}}
   // Out of credits for today: stop, and leave the remaining inboxes untouched instead of marking each one "held".
   if(!proof?.ok&&NO_CREDITS.test(`${proof?.reason||''} ${proof?.detail||''}`)){stats.checked--;if(x.followup)extra.followups_checked--;stats.out_of_credits=true;break}
   count(before,await credits(false));
   if(applyProof(state,x.p,proof,{followup:!!x.followup})){stats.verified++;if(x.followup)extra.followups_verified++;take(utcDay(w));if(!x.followup){aTake(utcDay(w),x.p.asset_url);covered.push(x.p.domain)}}
   else{stats.held++;const k=String(x.p.contact_quality?.detail||x.p.contact_quality?.reason||'unrecorded').replace(/[^a-z0-9:_-]/gi,'_').slice(0,60);heldBy[k]=(heldBy[k]||0)+1;
    // The send loop's rule, here too: an answer no wait can change ends the follow-up now (it would otherwise come back first at every retry).
    if(x.followup&&retireFollowup(x.p,x.p.contact_quality?.detail)){extra.followups_retired++;const d=x.p.no_followup_detail;fuRetiredBy[d]=(fuRetiredBy[d]||0)+1}}
  }
  // The last hours before the reset: every inbox left is covered (its day's sends are full, its page has its first emails that
  // day) or beyond the horizon, so the free credits still left would expire unused. They screen the queue instead.
  if(toReset<=5*36e5&&!cut&&!stats.out_of_credits&&typeof mailer.prescreenRecipient==='function'){const list=screenable();if(list.length)await runScreens(await ranked(list))}
 }else if(typeof mailer.prescreenRecipient==='function')await runScreens(await ranked(screenable()));
 if(measured)stats.credits=spent;
 for(const [k,v] of Object.entries(extra))if(v)stats[k]=v; // only what happened (keeps the published stage result small)
 if(Object.keys(fuRetiredBy).length)stats.followups_retired_by=fuRetiredBy;
 if(stats.held)stats.held_by=heldBy; // why, by reason code (counts only)
 const why=Object.entries(heldBy).sort((a,b)=>b[1]-a[1]).map(([k,c])=>`${k.replaceAll('_',' ')} ${c}`).join(', ');
 log(`pre-verify (nothing sent): ${stats.checked} inboxes visited${measured?`, ${spent} credits spent`:''}${extra.followups_checked?` (${extra.followups_checked} due follow-ups first)`:''}, ${stats.verified} verified, ${stats.held} held${why?` (${why})`:''}`+
  `${extra.followups_retired?`, ${extra.followups_retired} follow-ups retired (address can no longer pass)`:''}${extra.followups_expired?`, ${extra.followups_expired} follow-ups past their window`:''}`+
  `${extra.catch_all_revived?`, ${extra.catch_all_revived} catch-all publishers back in the queue (OUTREACH_CATCH_ALL=published)`:''}${reserved?`, ${reserved} credits kept for follow-ups due later today`:''}${extra.capacity_full?`, ${extra.capacity_full} skipped (the day's sends are already covered)`:''}${extra.asset_full?`, ${extra.asset_full} skipped (their page already has its first emails for that day)`:''}${extra.same_publisher?`, ${extra.same_publisher} skipped (their publisher already has a proof)`:''}${extra.not_sendable?`, ${extra.not_sendable} skipped (their page or site cannot be pitched now)`:''}${extra.asset_site_failing?`, ${extra.asset_site_failing} skipped (our site is failing right now)`:''}${stats.send_blocked?'; sending is blocked this cycle, so no send proofs were bought':''}${extra.catch_all_retired?`, ${extra.catch_all_retired} catch-all holds retired`:''}`+
  `${extra.screened?`; ${extra.screened} inboxes screened with free credits no send could use before they reset (${extra.prescreen_valid} deliverable, ${extra.prescreen_retired} retired; a screen is never a send proof)`:''}`);
 return stats;
}
/**
 * Footer under every email once a postal address is configured: who sends it and, in plain text, the site where
 * the recipient's address was published (no tracking pixel, no tracked link).
 */
export function emailFooter(postalAddress,source){
 const a=String(postalAddress||'').trim();if(!a)return '';
 let host='';try{host=new URL(source).hostname.replace(/^www\./,'')}catch{}
 return `\n\n${a}${host?`\nYou're receiving this because this address is published on ${host}.`:''}`;
}
const GMAIL_LIMIT=/\b5\.4\.5\b|sending (?:limit|quota)|daily user sending|\b4\.7\.\d{1,2}\b|too many (?:login attempts|messages|recipients)|rate limit/i;
const BEFORE_DATA=new Set(['precheck','connect','auth','mail_from','rcpt']);
/**
 * What a failed send means, from the SMTP stage it failed at (smtpSend tags err.stage and err.code). Nothing can
 * have been delivered before DATA; from DATA on, or when the stage is unknown, delivery is uncertain. Gmail
 * refusing the login or the sending quota ('block') stops sending for the rest of the cycle.
 */
export function sendFailure(e){
 const stage=typeof e?.stage==='string'?e.stage:null,code=typeof e?.code==='number'?e.code:null,text=String(e?.message||'');
 const block=code&&code>=400&&GMAIL_LIMIT.test(text)?'gmail_limit'
  :(stage==='auth'&&code>=500)||[530,534,535].includes(code)||/username and password not accepted|application-specific password required/i.test(text)?'gmail_auth':null;
 const uncertain=!BEFORE_DATA.has(stage);
 return {stage,code,block,uncertain,refused:stage==='rcpt'&&code>=500&&!block,retry_recipient:stage==='rcpt'&&code>=400&&code<500&&!block};
}
export async function runOutreach({state,assets,sites,writer,mailer,config,deadline=Infinity,log=()=>{}}){
 state.contacted??={};state.suppression??={};
 syncOwnerSkippedEmails(state); // the skipped publishers' addresses as they are now (screening may have moved one this cycle)
 const stats={followups:0,sent:0,drafted:0,skipped:0,deferred:0,cap:0,verification_held:0};
 if(!['send','draft'].includes(config.mode))return stats;
 if(config.mode==='send')restartRampIfIdle(state);
 const cap=config.mode==='send'?dailyCap(state,config.dailyLimit):Math.max(0,Number(config.dailyLimit)||0);stats.cap=cap;
 // The production Gmail transport supplies authorizeRecipient and independently
 // requires its proof at SMTP. Injected in-memory test transports cannot send mail.
 const verify=config.verifyRecipient||mailer.authorizeRecipient;
 const requiresProof=typeof verify==='function';
 const scanAge=Date.now()-Date.parse(state.reply_health?.checked_at||'');
 if(requiresProof&&config.mode==='send'&&(state.reply_health?.status!=='ok'||!Number.isFinite(scanAge)||scanAge<0||scanAge>25*60e3)){
  stats.blocked_reason='reply_scan_not_current_and_complete';log('outreach blocked: complete mailbox review required');return stats;
 }
 // Defence in depth for the Sent-folder check (audit Dec 2026): automatic delivery needs this cycle's complete reconciliation,
 // whatever the caller decided. reconcileSent sets the timestamp only after a complete read.
 const sentAge=Date.now()-Date.parse(state.sent_reconciled_at||'');
 if(requiresProof&&config.mode==='send'&&!(Number.isFinite(sentAge)&&sentAge>=-60e3&&sentAge<=25*60e3)){
  stats.blocked_reason='sent_check_not_current_and_complete';log('outreach blocked: complete Sent-folder check required');return stats;
 }
 const assetByUrl=new Map(assets.map(a=>[a.url,a])),siteBy=new Map(sites.map(s=>[s.domain,s]));
 const outOfHours=p=>config.mode==='send'&&config.sendWindow&&!sendWindowOpen(p.domain,config.now?.()||new Date());
 let budget=Math.max(0,cap-(config.mode==='send'?sentToday(state):draftedToday(state))),checked=0;
 const prepare=async(p,followup)=>{
  if(!requiresProof)return true;
  if(Date.now()>deadline||++checked>24)return false;
  if(suppressed(state,p.email,p.domain))return false;
  let proof;try{proof=await verify(p,{state,followup,deadline})}catch{proof={ok:false,reason:'verification_error'}}
  if(!proof?.ok&&NO_CREDITS.test(`${proof?.reason||''} ${proof?.detail||''}`)){checked=24;stats.out_of_credits=true;return false} // nothing more can be verified today
  if(!applyProof(state,p,proof,{followup})){stats.verification_held++;return false}
  return true;
 };
 // Which code version wrote each email, so replies can later be counted per writer and variant.
 const rev=config.rev||process.env.GITHUB_SHA?.slice(0,7)||'local';
 // Each site's pitches are signed with that site's sender name (SENDER_NAMES), else SENDER_NAME.
 const senderFor=p=>config.senderNames?.[String(p.site||'').toLowerCase()]||config.senderName;
 const deliver=async(p,pitch,type,{inReplyTo,senderName=config.senderName}={})=>{
  if(suppressed(state,p.email,p.domain)||ownerHold(state,p)||(requiresProof&&!usableVerification(p.recipient_proof?.verification,p.email))){const e=Error('Recipient verification no longer valid');e.stage='precheck';throw e}
  const messageId=newMessageId(config.fromAddress.split('@')[1],'p'),{subject,body}=pitch;
  // List-Unsubscribe marks mail as bulk: off unless the owner turns it on (LIST_UNSUBSCRIBE_HEADER=on). The body's closing
  // sentence (pitch.mjs OPT_OUT) is the opt-out either way.
  const raw=buildMessage({from:config.fromAddress,fromName:senderName,to:p.email,subject,text:body+emailFooter(config.postalAddress,p.email_source),messageId,inReplyTo,references:inReplyTo,unsubscribe:config.listUnsubscribe===true});
  const verified=usableVerification(p.recipient_proof?.verification,p.email),by=pitch.writer||'template';
  if(config.mode==='send'){stats.attempted=(stats.attempted||0)+1;await mailer.send({to:p.email,raw,recipientProof:p.recipient_proof})}else await mailer.draft(raw);
  p.history??=[];p.history.push({type,at:NOW(),message_id:messageId,subject,to:p.email,mode:config.mode,writer:by,
   variant:pitch.variant||`${by==='template'?'template':'ai'}:${type==='followup'?'followup':'pitch'}`,rev,verified,
   facts_used:Array.isArray(pitch.facts_used)?pitch.facts_used:[],sender_name:senderName||null,...(p.recipient_proof?.verification?.provider==='catch_all_published'?{proof:'catch_all_published'}:{}),...(pitch.base_variant?{base_variant:pitch.base_variant}:{}),
   ...(type==='initial'?{context:CONTEXTS.has(pitch.context)?pitch.context:contextOf(p)}:{})});
  if(type==='initial'){const c=p.history.at(-1).context;(stats.context??={})[c]=(stats.context[c]||0)+1} // this cycle's first pitches by context (labels only)
  p.last_subject=subject;
 };
 /** Book a failed send. Returns true when nothing more may be sent this cycle. */
 const failed=(p,e,type)=>{
  const f=sendFailure(e);
  if(f.block)stats.send_blocked=f.block;
  if(f.uncertain){
   // The message may have gone out: hold the recipient for good, never retry automatically.
   p.status='delivery_uncertain';p.no_followup=true;if(type==='initial')state.contacted[p.domain]=NOW();
   log(type==='followup'?'follow-up held after uncertain delivery; no automatic retry':'delivery uncertain; recipient held without retry');
   if(f.block)log(`outreach: Gmail refused to send (${f.block==='gmail_auth'?'login rejected':'sending limit reached'}); nothing more is sent this cycle`);
   return true;
  }
  if(f.stage==='precheck'){stats.skipped++;return false}
  if(f.refused){
   // The mail server refused this mailbox before any message was transmitted: a bounce in all but name.
   const to=normalizeEmail(p.email);(p.history??=[]).push({type:'bounce',at:NOW(),to,stage:'rcpt',code:f.code});
   p.status='bounced';p.no_followup=true;if(to)state.suppression[to]={reason:'Mailbox refused by the mail server; re-contact prohibited',at:NOW()};
   state.contacted[p.domain]??=NOW(); // as with any delivery failure: no other person at this publisher is tried automatically
   stats.rcpt_refused=(stats.rcpt_refused||0)+1;log('a recipient mailbox was refused by the mail server before sending; treated as a bounce');return false;
  }
  // Nothing was transmitted: the prospect keeps its place (and its proof) for the next cycle.
  stats.not_sent=(stats.not_sent||0)+1;
  if(f.retry_recipient){log('the mail server deferred one recipient before sending; it is tried again next cycle');return false}
  log(f.block?`outreach: Gmail refused to send (${f.block==='gmail_auth'?'login rejected':'sending limit reached'}); nothing was delivered and nothing more is sent this cycle`
   :`outreach: the mail server failed before the message was transmitted (${f.stage||'unknown'} stage); nothing was delivered and nothing more is sent this cycle`);
  return true;
 };
 let fuChecks=0,stop=false;
 const maxAge=followupMaxDays(config.followupDays,config.followupMaxDays);
 const bare=bareSite,ours=new Set(sites.map(s=>bare(s.domain)));
 const failingSites=new Set([...(config.failingSites||[])].map(bare));
 const cycle={failing:failingSites,stuck:new Set()};CYCLE.set(state,cycle);
 if(config.mode==='send')for(const p of Object.values(state.prospects||{})){
  if(stop||budget<=0||Date.now()>deadline||checked>=24)break;
  if(reviveFollowup(p,state))stats.followups_revived=(stats.followups_revived||0)+1;
  if(p.status!=='sent'||p.replied_at||p.no_followup||(p.qv||1)<QUALIFY_VERSION||suppressed(state,p.email,p.domain))continue;
  if(linksUs(p)){stats.followups_linked=(stats.followups_linked||0)+1;continue} // an editor who already links to us is not chased
  const initial=p.history.find(h=>h.type==='initial'&&h.mode!=='draft');if(!initial||ageDays(initial.at)<config.followupDays)continue;
  // Weeks after the first email a follow-up reads as a new cold pitch: past FOLLOWUP_MAX_DAYS the conversation is left alone.
  if(ageDays(initial.at)>maxAge){expireFollowup(p);stats.followups_expired=(stats.followups_expired||0)+1;continue}
  if(ownerHold(state,p)){stats.owner_held=(stats.owner_held||0)+1;continue} // paused site, or a publisher the owner skipped (dashboard)
  if(mailer.requiresDocumentedPermission&&!permissionValid(p)){stats.permission_held=(stats.permission_held||0)+1;continue}
  // Our site is failing right now (an outage in this cycle's crawl): no follow-up pointing at it; it waits, clock unchanged.
  if(failingSites.has(bare(p.site))){stats.asset_site_failing=(stats.asset_site_failing||0)+1;continue}
  // A follow-up goes in the same thread. A pitch restored from the Sent folder has no message id to reply to.
  if(!initial.message_id){p.no_followup=true;p.no_followup_reason='Original email not on record, so it cannot be followed up in the same thread';stats.followups_unthreaded=(stats.followups_unthreaded||0)+1;continue}
  // Defence in depth (R4R2-S2): the Sent folder shows mail to them after the last email on record (sent by hand, or an
  // unpublished cycle's follow-up reconcileSent could not tie to this prospect): no follow-up, and no verification credit.
  if(sentSinceRecord(config.sentIndex,p,p.email)){p.no_followup=true;p.no_followup_reason='The Sent folder shows an email to them after the last one on record';stats.followups_sent_elsewhere=(stats.followups_sent_elsewhere||0)+1;continue}
  // The first email suggested a page that does not belong on theirs (sent before the pairing test, topical.mjs): a second email
  // about it would only repeat the mistake. A dead-link or mention pitch has its own reason to exist and is not judged here.
  // Judged only on a record that says what their page is about (its title and some of its text) and names our page.
  if(p.kind!=='mention'&&!p.broken_link&&siteBy.get(p.site)?.topic&&p.title&&(p.excerpt||p.fit_excerpt)&&(assetByUrl.get(p.asset_url)?.title||p.asset_title)&&!pitchFit(p,assetByUrl.get(p.asset_url)||{title:p.asset_title},siteBy.get(p.site))){
   p.no_followup=true;p.no_followup_reason='The first email suggested a page that does not match theirs';stats.followups_off_topic=(stats.followups_off_topic||0)+1;continue}
  if(outOfHours(p)){stats.deferred++;continue}
  // The first pitch's cooldown: a publisher-side hold under 3 days old, or a stored inconclusive answer that cannot change yet,
  // gets no re-check (the same pages and mailbox give the same answer, or only the cached one, and a check slot is lost).
  if(requiresProof&&(heldByPublisher(p)||coolingDown(p))&&!usableVerification(p.recipient_proof?.verification,p.email)){stats.followup_cooling=(stats.followup_cooling||0)+1;continue}
  // Follow-ups get at most 8 of the run's 24 verification checks, so new pitches always get a turn.
  if(++fuChecks>8)break;
  if(!await prepare(p,true)){
   // Only an answer no wait can change ends the follow-up (retireFollowup); one "unknown" or a DNS timeout waits.
   const d=p.contact_quality?.detail;
   if(retireFollowup(p,d)){stats.followups_retired=(stats.followups_retired||0)+1;const k=p.no_followup_detail;(stats.followups_retired_by??={})[k]=(stats.followups_retired_by[k]||0)+1}
   continue;
  }
  const asset=assetByUrl.get(p.asset_url)||{url:p.asset_url,title:p.asset_title};
  if(p.broken_link){const r=await (config.recheckBroken||(u=>checkDead(u)))(p.broken_link.url).catch(()=>null);if(!r?.dead){p.broken_link_cleared_at=NOW();delete p.broken_link}}
  // Same name as the first email (older records: SENDER_NAME, which signed them), same thread, same subject.
  const site=siteBy.get(p.site)||{domain:p.site||'',topic:''},senderName=initial.sender_name||config.senderName;
  const subject=reSubject(initial.subject||p.last_subject||asset.title||site.domain);
  // The first email's 3-way offer is restated only while proactive offers are on (exchangeScope 'pitches', the default) and C is still one of
  // our sites (and never A): a site the owner no longer runs ends the offer (lapsed, partner_gone); a site failing right now is
  // just not restated this time. Not restated, an open offer stays on record and is honoured if they accept it.
  let restate=true;
  if(p.exchange?.status==='offered'){const c=bare(p.exchange.partner_site);
   if(!c||!ours.has(c)||c===bare(site.domain)){p.exchange.status='lapsed';p.exchange.lapsed_at=NOW();p.exchange.lapse_reason='partner_gone';stats.exchange_partner_gone=(stats.exchange_partner_gone||0)+1;restate=false}
   else if(exchangeScope(config)!=='pitches'||failingSites.has(c)||Object.hasOwn(state.paused_sites||{},c))restate=false; // answers-only (abc_replies), failing now, or paused by the owner
   // An offer made from a page that is not about their article (before exchange.mjs tested the subject) is not repeated.
   else if(typeof config.exchangeRelated==='function'&&!config.exchangeRelated(p)){restate=false;stats.exchange_not_restated=(stats.exchange_not_restated||0)+1}
  }
  let pitch=null;try{pitch=await writer.write(p,asset,site,{situation:'followup',senderName,subject,...(restate?{}:{restate:false})})}catch{}
  if(typeof pitch?.body!=='string'||!pitch.body.trim())pitch=followupPitch(p,asset,{senderName,site,subject,restate});
  pitch={...pitch,subject};
  try{await deliver(p,pitch,'followup',{inReplyTo:initial.message_id,senderName});p.status='followed_up';stats.followups++;budget--;
   if(pitch.facts_used?.length)p.facts_used=[...new Set([...(p.facts_used||[]),...pitch.facts_used])];
   await sleep(config.gapMs())}
  catch(e){if(failed(p,e,'followup')){stop=true;break}}
 }
 // Placement reminders (placementReminderDue): their page is read first, and a link already there is left to checkLinks (a win).
 // Every recipient gate a follow-up has applies (verification under 24 hours, suppression, owner holds, send window, daily cap).
 const tick=k=>{stats[k]=(stats[k]||0)+1};
 if(config.mode==='send'&&config.placementReminders!==false&&typeof config.fetchImpl==='function')for(const p of Object.values(state.prospects||{})){
  if(stop||budget<=0||Date.now()>deadline)break;
  if(!placementReminderDue(p)||suppressed(state,p.email,p.domain)||ownerHold(state,p)||failingSites.has(bare(p.site)))continue;
  if(mailer.requiresDocumentedPermission&&!permissionValid(p))continue;
  if(sentSinceRecord(config.sentIndex,p,p.email)){p.no_reminder=true;continue}
  if(outOfHours(p)){stats.deferred++;continue}
  const res=await fetchPage(p.page_url,{fetchImpl:config.fetchImpl,timeout:12000,maxBytes:800000}).catch(()=>null),check=res?classifyCheck(res,{ourDomains:sites.map(s=>s.domain)}):{status:'error'};
  if(check.status!=='ok'){tick('reminder_page_unread');continue}
  if((check.links||[]).some(l=>sameSite(hostOf(l.url),p.site))){p.next_link_check=NOW();tick('reminder_link_found');continue}
  if(!await prepare(p,true)){tick('reminder_unverified');continue}
  const asset=assetByUrl.get(p.asset_url)||{url:p.asset_url,title:p.asset_title};if(!asset.url){p.no_reminder=true;continue}
  const site=siteBy.get(p.site)||{domain:p.site||'',topic:''},initial=(p.history||[]).find(h=>h.type==='initial'&&h.mode!=='draft');
  const thread=[...(p.history||[])].reverse().find(h=>h.type==='reply'&&h.message_id)?.message_id||initial?.message_id;
  if(!thread){p.no_reminder=true;continue} // only ever in their thread
  const senderName=initial?.sender_name||config.senderName,pitch=placementReminder(p,asset,{senderName,site,subject:reSubject(initial?.subject||p.last_subject||asset.title||site.domain)});
  try{await deliver(p,pitch,'followup',{inReplyTo:thread,senderName});p.placement_reminder_at=NOW();p.status='positive';tick('placement_reminders');budget--;await sleep(config.gapMs())}
  catch(e){if(failed(p,e,'followup')){stop=true;break}}
 }
 // An address already emailed is never pitched again within 90 days, whichever publisher it is found on now. Checked before
 // and after verification, which may switch to another published address.
 const emailed=emailedAddresses(state,{sentIndex:config.sentIndex});
 const sameAddress=(p,t)=>{p.status='skipped_duplicate';p.skip_reason='This address was already emailed';
  if(!(Date.parse(state.contacted[p.domain])>=t))state.contacted[p.domain]=new Date(t).toISOString();stats.skipped++;stats.address_already_emailed=(stats.address_already_emailed||0)+1};
 // A publisher whose citation the owner is adding first (cite-first.mjs) waits for it, at most CITE.holdDays.
 stats.cite_first_held=Object.values(state.prospects||{}).filter(p=>p?.status==='ready'&&citationHold(p)).length;
 const learned=assetStats(state),ready=Object.values(state.prospects||{}).filter(p=>p.status==='ready'&&p.email&&!citationHold(p)&&(p.qv||1)>=QUALIFY_VERSION&&(!mailer.requiresDocumentedPermission||permissionValid(p)))
  .map(p=>{p.likelihood=linkLikelihood(p,{assets:learned});return p}).sort((a,b)=>b.likelihood-a.likelihood||(b.score||0)-(a.score||0));
 // Already-verified inboxes go first (they need no credit); the rest by expected value per verification credit.
 if(requiresProof&&!stop){
  await classifyQueue(state,mailer,ready.filter(p=>!usableVerification(p.recipient_proof?.verification,p.email)));
  const verified=[],unverified=[];
  for(const p of ready)(usableVerification(p.recipient_proof?.verification,p.email)?verified:unverified).push(p);
  const nowMs=Date.now();
  ready.length=0;
  for(const p of portfolioOrder(verified,p=>p.likelihood))ready.push(p);
  for(const p of portfolioOrder(unverified,p=>creditValue(state,p,p.likelihood,nowMs)))ready.push(p);
 }
 const perAsset=new Map();for(const p of Object.values(state.prospects||{}))if((p.history||[]).some(h=>h.type==='initial'&&String(h.at).startsWith(NOW().slice(0,10))))perAsset.set(p.asset_url,(perAsset.get(p.asset_url)||0)+1);
 // 3-way exchange (cfg.exchange.mode 'abc' with exchangeScope 'pitches', the default the owner turned on): exchange.mjs picks a
 // related page on another of our sites (C) whose link to the editor's article is offered in return, within its caps. Only first
 // pitches; never a mention; never C = A, and C must be one of our sites. With LINK_EXCHANGE=abc_replies (scope 'replies') a first
 // pitch leads with its value alone.
 const offerFor=(p,site)=>{
  if(config.exchange?.mode!=='abc'||exchangeScope(config)!=='pitches'||typeof config.exchangePartner!=='function'||p.kind==='mention')return null;
  if(p.exchange&&!['declined','lapsed'].includes(p.exchange.status))return null; // one open promise per prospect
  if(publisherFootprint(state,p.domain,{except:p}).running){stats.exchange_publisher_busy=(stats.exchange_publisher_busy||0)+1;return null} // and per publisher domain
  // The closest related page first; else one with the wider topical match (two shared subject words, exchange.mjs LOOSE), so
  // more first pitches lead with something in return instead of a bare ask.
  let o=null;try{o=config.exchangePartner(p,site)||null}catch{o=null}
  if(!o){try{o=config.exchangePartner(p,site,{loose:true})||null}catch{o=null}if(o)stats.exchange_loose=(stats.exchange_loose||0)+1}
  if(!o)return null;
  const c=bare(o.partner_site);
  if(!c||!ours.has(c)||c===bare(site.domain)||!String(o.partner_title||'').trim()||!sameSite(hostOf(o.partner_page),c)||!sameSite(hostOf(o.their_url),bare(p.domain))){stats.exchange_refused=(stats.exchange_refused||0)+1;return null}
  return o;
 };
 // The send loop's own gates on a prospect that need no credit and hold for days, not hours: an owner hold, our site gone or
 // in an outage, the page blocked from indexing, no pitchable page on its site, an address already emailed. '' = can go out.
 const picks=new Map(),pickFor=(p,site)=>{
  if(!config.pickAsset||p.kind==='mention')return undefined;if(picks.has(p))return picks.get(p);
  const pinned=p.broken_link?(p.broken_link.asset_url??p.asset_url):undefined;
  const r=pinned&&pinned!==p.asset_url&&assetByUrl.has(pinned)&&config.pickAsset({...p,asset_url:pinned},site)===undefined
   ?{asset:assetByUrl.get(pinned)}:config.pickAsset(p,site);
  picks.set(p,r);return r};
 const stuckWhy=q=>{if(ownerHold(state,q))return 'owner_held';const s=siteBy.get(q.site);if(!s)return 'stale_asset';
  if(failingSites.has(bare(s.domain)))return 'asset_site_failing';if(config.blockedAssets?.has(normUrlKey(q.asset_url)))return 'asset_not_indexable';
  if(emailedWithin(emailed,q.email))return 'address_already_emailed';if(pickFor(q,s)===null)return 'no_pitchable_page';return ''};
 // v8 AIP-6: the editor's page is read again just before a first pitch spends a verification credit and is written, when the
 // stage is given a fetch (config.fetchImpl): at most PAGE_READS pages of 12 s each a cycle, within the deadline, and only where
 // robots.txt allows for a deep-dive page (as at qualification). 'gone' (404/410, or a mention that no longer names us):
 // rejected. 'linked' (it now links to one of our sites, anywhere on the page, as qualification reads it): an existing link,
 // monitored by checkLinks and never pitched. 'later' (no answer, timeout, 5xx, 429, or this cycle's reads used up): stays ready,
 // no credit, no email. 'ok': a matched section heading no longer among the article's own headings is dropped from the record
 // (fit_section_dropped keeps it), so no email names it; a page we cannot read (403, a challenge, robots) changes nothing.
 const pageFetch=typeof config.fetchImpl==='function'?config.fetchImpl:null,ourDomains=sites.map(s=>s.domain);let pageReads=0;
 const pageBodies=new WeakMap(); // this cycle's fresh read of each page, for the relevance check
 const bump=k=>{stats[k]=(stats[k]||0)+1};
 const freshPage=async(p,site)=>{
  if(!pageFetch)return 'ok';
  if(pageReads>=PAGE_READS||Date.now()>deadline)return 'later';
  pageReads++;bump('page_reads');
  let allow=null;if(p.kind==='deepdive')allow=await deepdiveAllow(state,p.domain,{fetchImpl:pageFetch}).catch(()=>()=>false);
  const res=await fetchPage(p.page_url,{fetchImpl:pageFetch,timeout:Math.max(1000,Math.min(12000,deadline-Date.now())),maxBytes:800000,allow}).catch(()=>({status:0,error:'network'}));
  if(res.status===404||res.status===410){p.status='rejected';p.reason='Page gone before sending';p.rejected_at=NOW();bump('page_gone');return 'gone'}
  if(res.status>=500||res.status===429||res.status===0&&!['robots_disallowed','unsafe_url'].includes(res.error)){cycle.stuck.add(p);bump('page_deferred');return 'later'}
  if(res.status!==200||!res.body){bump('page_unread');return 'ok'}
  // It now ends on another site (a sold or parked domain): the page we would name is gone.
  if(res.url&&hostOf(p.page_url)&&![hostOf(p.page_url),p.domain].some(d=>d&&publisherFamily(hostOf(res.url),d))){p.status='rejected';p.reason='Page now redirects to another site';p.rejected_at=NOW();bump('page_gone');return 'gone'}
  const check=classifyCheck(res,{ourDomains});
  if(check.status==='ok'&&check.links.length){const at=NOW(),l=check.links.find(x=>sameSite(hostOf(x.url),p.site))||check.links[0];
   p.status='already_linked';p.reason='Already links to us (seen before sending)';
   p.existing_link={url:l.url,anchor:l.anchor,rel:l.rel,rel_flags:relFlags(l.rel),placement:l.placement,first_seen_at:at,last_seen_at:at,checked_at:at};
   try{const had=state.backlinks,L=had&&typeof had==='object'&&!Array.isArray(had)?had:{};observePage(L,p.page_url,check,{origin:'existing',prospect_id:p.id||null});if(!had&&Object.keys(L).length)state.backlinks=L}catch{}
   bump('now_linking');return 'linked'}
  if(check.status!=='ok'){bump('page_unread');return 'ok'}
  // A prospect queued before publishers were screened for selling placements, or a site that started since: the page read here
  // is checked like a new one (prospect.mjs placementSeller, siteKind), before any credit. Never a mention (they already name us).
  // A publisher or agency that asked us for a fee (fee-askers.mjs) is held back here too: its address or the page may name the agency.
  if(p.kind!=='mention'){const sells=placementSeller(res.body,p.page_url)||feeAskerReason(state,{domain:p.domain||hostOf(p.page_url),email:p.email,html:res.body})||(siteKind(res.body)==='software_vendor'?'Software vendor (competing product)':null);
   if(sells){p.status='rejected';p.reason=sells;p.rejected_at=NOW();noteRejection(state,p);bump('seller_or_vendor');return 'gone'}}
  pageBodies.set(p,res.body);
  if(check.truncated)return 'ok'; // the rest of the page was not read: nothing is concluded from what is missing
  // The brand names qualification read the mention with (W2S-2): the site's brand and the crawled ones in state.brand_names.
  if(p.kind==='mention'&&!mentionsUs(res.body,site,{names:namesFor(site,state)})){p.status='rejected';p.reason='Brand no longer mentioned';p.rejected_at=NOW();bump('mention_gone');return 'gone'}
  const norm=h=>String(h||'').replace(/\s+/g,' ').trim().toLowerCase();
  if(usableSection(p.fit_section)&&!blocks(contentHtml(res.body),{names:['h2','h3'],pair:false}).some(b=>norm(stripTags(b.inner))===norm(p.fit_section))){
   p.fit_section_dropped={section:p.fit_section,at:NOW()};delete p.fit_section;delete p.fit_excerpt;bump('section_dropped')}
  return 'ok';
 };
 const paidPublishers=[...new Set(Object.values(state.prospects||{}).filter(q=>q.condition==='paid'&&q.domain).map(q=>q.domain))];
 const madeOffer=(pitch,o)=>bare(pitch.exchange?.partner_site)===bare(o.partner_site)&&String(pitch.body||'').toLowerCase().includes(bare(o.partner_site));
 for(const p of ready){
  if(stop||budget<=0||Date.now()>deadline||checked>=24)break;
  if((perAsset.get(p.asset_url)||0)>=PER_ASSET_DAILY)continue;if(outOfHours(p)){stats.deferred++;continue}
  if(ownerHold(state,p)){stats.owner_held=(stats.owner_held||0)+1;continue} // before any verification credit
  // A publisher that answered one of our sites with a price is never pitched for another (we do not pay): learned once, kept.
  if(paidPublishers.some(d=>publisherFamily(d,p.domain))){p.status='rejected';p.reason='Publisher asks for payment (learned from a reply)';p.rejected_at=NOW();noteRejection(state,p);bump('paid_publisher');continue}
  // One publisher per 90 days: the domain, its parent or any subdomain of it (blog.example.com and example.com are one).
  if(suppressed(state,p.email,p.domain)||contactedWithin(state,p.domain,90)){p.status='skipped_duplicate';stats.skipped++;continue}
  const site=siteBy.get(p.site);if(!site){p.status='stale_asset';stats.skipped++;continue}
  // Our site is failing right now: no pitch links an editor to it. It stays queued, before any verification credit.
  if(failingSites.has(bare(site.domain))){cycle.stuck.add(p);stats.asset_site_failing=(stats.asset_site_failing||0)+1;continue}
  if(config.blockedAssets?.has(normUrlKey(p.asset_url))){cycle.stuck.add(p);stats.asset_not_indexable=(stats.asset_not_indexable||0)+1;continue} // wait until the page is fixed
  {const t=emailedWithin(emailed,p.email);if(t){sameAddress(p,t);continue}}
  // No slot for a cached answer, nor for a publisher-side hold under 3 days old: the same pages give the same answer, and a
  // second check minutes after the free screen would count as the second strike and retire the prospect the same cycle.
  if(requiresProof&&(coolingDown(p)||heldByPublisher(p))&&!usableVerification(p.recipient_proof?.verification,p.email)){stats.cooling=(stats.cooling||0)+1;continue}
  // Another ready prospect of this publisher holds a usable proof but waits (its page's emails for today, its window...): only one
  // of them can be emailed, so no credit here. Not a duplicate yet: that one may still be held (v8 CV-1). A sibling the send loop
  // can never use this cycle (stuckWhy) holds nothing back: otherwise the publisher would never be emailed.
  if(requiresProof&&!usableVerification(p.recipient_proof?.verification,p.email)&&ready.some(q=>q!==p&&q.status==='ready'&&publisherFamily(q.domain,p.domain)&&usableVerification(q.recipient_proof?.verification,q.email)&&!stuckWhy(q))){
   stats.same_publisher_deferred=(stats.same_publisher_deferred||0)+1;continue}
  // Pitch only a page an editor would link to: a prospect paired with a thin, templated or review page is
  // re-paired with the site's best pitchable page for that editor's topic before anything is written. The page does not depend
  // on the address, so it is chosen before any verification credit (v8 CV-3): nothing worth pitching costs no credit.
  // A dead link was matched to one of our pages: that page stays the replacement while it is still pitchable.
  const pick=pickFor(p,site);
  if(pick===null){cycle.stuck.add(p);stats.no_pitchable_page=(stats.no_pitchable_page||0)+1;continue}
  if(await freshPage(p,site).catch(()=>{cycle.stuck.add(p);bump('page_deferred');return 'later'})!=='ok')continue; // before any verification credit
  // Would their readers really use our page? Judged on the page just read, for the page we would pitch, before any credit.
  if(p.kind!=='mention'&&pageBodies.has(p)){
   const candidate=(config.pickAsset&&pick?.asset)||assetByUrl.get(p.asset_url)||{url:p.asset_url,title:p.asset_title||'',description:''};
   const fit=await checkRelevance(p,{html:pageBodies.get(p),asset:candidate,site,writer}).catch(()=>'ok');
   if(fit==='off_topic'){p.status='rejected';p.reason=`Off-topic for ${candidate.title||'our page'} (${p.relevance?.reason||'relevance'})`;p.rejected_at=NOW();noteRejection(state,p);bump('off_topic');continue}
   bump(p.relevance?.by==='model'?'relevance_model_yes':'relevance_rules_only');
  }
  if(!await prepare(p,false))continue;
  {const t=emailedWithin(emailed,p.email);if(t){sameAddress(p,t);delete p.recipient_proof;continue}}
  if(config.pickAsset&&p.kind!=='mention'){
   if(p.broken_link)p.broken_link.asset_url??=p.asset_url;
   if(pick&&pick.asset.url!==p.asset_url){p.asset_repaired_from=p.asset_url;p.asset_url=pick.asset.url;p.asset_title=pick.asset.title;if(p.competitor_link&&pick.match)p.competitor_link.match=pick.match;stats.repaired=(stats.repaired||0)+1}
   // Otherwise the "replacement" could be unrelated to the dead link: drop the dead-link framing instead.
   if(p.broken_link&&p.broken_link.asset_url!==p.asset_url){p.broken_link_dropped_reason='Pitched page changed, so it is no longer the replacement for the dead link';p.broken_link_dropped_at=NOW();delete p.broken_link;stats.broken_link_dropped=(stats.broken_link_dropped||0)+1}
  }
  const asset=assetByUrl.get(p.asset_url)||{url:p.asset_url,title:p.asset_title||site.domain,type:p.kind==='mention'?'brand':'resource',description:''};
  // The email states that a link is dead: confirm it still is, seconds before writing it.
  if(p.broken_link){const r=await (config.recheckBroken||(u=>checkDead(u)))(p.broken_link.url).catch(()=>null);if(!r?.dead){p.broken_link_cleared_at=NOW();delete p.broken_link}else stats.broken_link_pitches=(stats.broken_link_pitches||0)+1}
  const senderName=senderFor(p),offer=offerFor(p,site);
  const pitch=await writer.write(p,asset,site,{senderName,...(offer?{exchange:offer}:{})});p.writer=pitch.writer;
  try{await deliver(p,pitch,'initial',{senderName});state.contacted[p.domain]=NOW();emailed.set(normalizeEmail(p.email),Date.now()); // also a draft: one address gets one pitch per run
   // The return-link promise is recorded only once the email that makes it is delivered (or saved as the owner's draft),
   // and only when the email really makes it: a writer that left the offer out promised nothing.
   if(offer&&pitch.exchange&&madeOffer(pitch,offer)){p.exchange={...offer,status:'offered',offered_at:NOW(),via:'email'};stats.exchange_offered=(stats.exchange_offered||0)+1}
   else if(offer)stats.exchange_not_included=(stats.exchange_not_included||0)+1;
   if(config.mode==='send'){state.first_send_at??=NOW();noteBaseline(state,p.asset_url,config.demand)}
   // The facts this email states: a follow-up may add only a fact that is not among them.
   if(Array.isArray(pitch.facts_used))p.facts_used=pitch.facts_used;else delete p.facts_used;
   p.status=config.mode==='send'?'sent':'drafted';p.next_link_check=new Date(Date.now()+5*DAY).toISOString();
   config.mode==='send'?stats.sent++:stats.drafted++;budget--;perAsset.set(p.asset_url,(perAsset.get(p.asset_url)||0)+1);if(config.mode==='send')await sleep(config.gapMs());
  }catch(e){if(failed(p,e,'initial')){stop=true;break}}
 }
 // What the quality gates kept back this cycle (counts only): why a ready prospect got no email.
 {const g=[[stats.no_pitchable_page,'held: no page of ours matches theirs'],[stats.seller_or_vendor,'rejected: the publisher sells placements or is a product company'],[stats.off_topic,'rejected: their readers would not use our page (relevance check)'],
   [stats.paid_publisher,'rejected: the publisher asked another of our sites for payment'],[stats.followups_off_topic,'follow-ups dropped: the first email was off-topic'],
   [stats.exchange_not_restated,'offers not repeated: the partner page is unrelated']].filter(x=>x[0]).map(x=>`${x[0]} ${x[1]}`);
  if(g.length)log(`quality gates: ${g.join('; ')}`)}
 log(`outreach: ${stats.sent} sent, ${stats.followups} follow-ups, ${stats.placement_reminders?`${stats.placement_reminders} placement reminders, `:''}${stats.drafted} drafts, ${stats.verification_held} held for verification${stats.followups_retired?`, ${stats.followups_retired} follow-ups retired (address no longer verifiable)`:''}${stats.exchange_offered?`, ${stats.exchange_offered} with a return-link offer`:''}${stats.send_blocked?`; sending stopped (${stats.send_blocked})`:''}`);return stats;
}
/**
 * When a page says it was last changed (else first published): schema.org dateModified/datePublished, article:modified_time,
 * og:updated_time, article:published_time. NaN when the page states none.
 */
export function pageChangedAt(html){
  const t=v=>{const n=Date.parse(typeof v==='string'?v:'');return Number.isFinite(n)?n:NaN},max=a=>{const v=a.filter(Number.isFinite);return v.length?Math.max(...v):NaN};
  const ld=jsonLd(html);
  const mod=max([...ld.map(x=>t(x?.dateModified)),t(metaContent(html,'article:modified_time')),t(metaContent(html,'og:updated_time'))]);
  return Number.isFinite(mod)?mod:max([...ld.map(x=>t(x?.datePublished)),t(metaContent(html,'article:published_time'))]);
}
/** Engaged with our outreach: a positive or neutral reply, a 3-way exchange they accepted, or a contact-form message the owner pasted. */
export const engaged=p=>(p?.history||[]).some(h=>(h.type==='reply'&&(h.sentiment==='positive'||h.sentiment==='neutral'))||h.type==='form_submitted')||
  p?.exchange?.status==='accepted'||p?.status==='form_submitted';
const linkTo=(html,url,site)=>links(contentHtml(html),url).find(l=>sameSite(hostOf(l.url),site))||null;
/**
 * Site-wide look for an engaged publisher whose pitched page shows no link (CONV-3): editors sometimes add the link to another
 * of their pages. Free and bounded: pages on their own site named in their replies (at most 2), then one request to their own
 * WordPress search for the pitched site's domain (/wp-json/wp/v2/search) and at most 3 of its results, every request within
 * their robots.txt (read once per publisher per cycle). A page counts only with a link to the pitched site A in its content and
 * a stated change date on or after our first contact; an older or undated page with that link is recorded as existing.
 */
async function lookElsewhere(p,{state,fetchImpl,since,deadline,stats}){
  let origin='';try{origin=new URL(p.page_url).origin}catch{return null}
  const key=u=>normUrlKey(u||'').replace(/^https?:\/\/(?:www\.)?/i,'').toLowerCase(),seen=new Set([key(p.page_url)]);
  const own=u=>{try{const x=new URL(u);return /^https?:$/.test(x.protocol)&&sameSite(hostOf(u),p.domain)&&!seen.has(key(u))}catch{return false}};
  const named=[];
  for(const h of p.history||[])if(h.type==='reply'&&(h.sentiment==='positive'||h.sentiment==='neutral'))
    for(const m of String(h.excerpt||'').matchAll(/https?:\/\/[^\s<>"'()\[\]]+/g)){const u=m[0].replace(/[.,;:!?]+$/,'');if(named.length<2&&own(u)){seen.add(key(u));named.push(u)}}
  stats.site_checks=(stats.site_checks||0)+1;
  const allow=await deepdiveAllow(state,p.domain,{fetchImpl});let existing=null;
  const look=async u=>{
    if(Date.now()>deadline)return null;stats.site_requests=(stats.site_requests||0)+1;
    const res=await fetchPage(u,{fetchImpl,timeout:12000,maxBytes:800000,allow});
    if(res.status!==200||!res.body||!sameSite(hostOf(res.url),p.domain))return null;
    const hit=linkTo(res.body,res.url,p.site);if(!hit)return null;
    const changed=pageChangedAt(res.body),page=normUrlKey(res.url)||u;
    if(Number.isFinite(changed)&&changed>=since)return {page,hit};
    existing??={page_url:page,target:hit.url,anchor:hit.anchor,rel:hit.rel||'follow',checked_at:NOW()};return null;
  };
  for(const u of named){const r=await look(u);if(r)return r}
  if(Date.now()>deadline)return {existing};
  stats.site_requests=(stats.site_requests||0)+1;
  const found=(await wordpressSearchUrls(origin,p.site,{fetchImpl,timeout:9000,perPage:5,allow})).filter(own).slice(0,3);
  for(const u of found){seen.add(key(u));const r=await look(u);if(r)return r}
  return {existing};
}
// ---------- link verification (v8 BL-1..4, ACQ-LL-1) ----------
const MISSING_DAYS=3,LOST_RECHECK_DAYS=180,EXISTING_DAYS=30,EXISTING_MAX=15,BACKOFF=[4,8,16,30];
const inDays=d=>new Date(Date.now()+d*DAY).toISOString();
const passed=t=>!t||t<=NOW();
/** Scheme, "www." and a trailing slash do not make a different page. */
const pageKey=u=>normUrlKey(u||'').replace(/^https?:\/\/(?:www\.)?/i,'').toLowerCase();
/** When a lost link was lost: p.won.lost_at, else (older records) the last 'lost' entry of the history. */
const lostAt=p=>p?.won?.lost_at||[...(p?.history||[])].reverse().find(h=>h?.type==='lost')?.at||null;
/** A lost link is re-read 7 days after the loss and weekly for 3 weeks, then monthly (until 180 days, the due filter). */
const lostNext=t=>inDays(ageDays(t)<21?7:30);
/** One verified miss on `o` (p.won or p.existing_link): the first one marks it missing; one 3+ days later makes it 'lost'. */
function strike(p,o,reason){
 const since=Date.parse(o.missing_since||'');
 if(!Number.isFinite(since)){o.missing_since=NOW();o.missing_reason=reason;p.next_link_check=inDays(MISSING_DAYS);return 'missing'}
 if(Date.now()-since>=MISSING_DAYS*DAY)return 'lost';
 p.next_link_check=new Date(since+MISSING_DAYS*DAY).toISOString();return 'missing';
}
function loseLink(p,o,reason,page_url=null,existing=false){
 const at=NOW(),last=o.last_seen_at||o.checked_at||null;delete o.missing_since;delete o.missing_reason;o.lost_at=at;o.lost_reason=reason;
 (p.history??=[]).push({type:'lost',at,reason,...(last?{last_seen_at:last}:{}),...(page_url?{page_url}:{}),...(existing?{existing:true}:{})});
}
/**
 * A prospect's backlink as the public counts read it, or null: kind 'won' (after outreach: status won or lost) or 'existing'
 * (status already_linked), state 'live', 'missing' (one verified miss, still counted) or 'lost', and when its page was last
 * read (checked_at, null if never). Older records read as before: won is live, already_linked is live, lost is lost.
 */
export function backlinkOf(p){
 if(!p||typeof p!=='object')return null;
 const checked_at=p.link_check?.at||null;
 if(p.status==='won')return {kind:'won',state:p.won?.missing_since?'missing':'live',checked_at};
 if(p.status==='lost')return {kind:'won',state:'lost',checked_at};
 if(p.status==='already_linked'){const e=p.existing_link||{};return {kind:'existing',state:e.lost_at?'lost':e.missing_since?'missing':'live',checked_at}}
 return null;
}
/** Whether checkLinks reads `p`'s page at time `t` (ms; default now). */
/**
 * Placement reminder: an editor said a plain yes (a positive reply with no condition: no fee, link-back or guest-post terms), we
 * answered, and 10 to 45 days later their page still has no link to us. One reminder, in the same thread, then nothing more.
 * Never in a conversation the owner handles or decided, with an exchange on record, or after any later reply.
 */
export const REMIND={afterDays:10,maxDays:45};
export function placementReminderDue(p,now=Date.now()){
 if(p?.status!=='positive'||p.placement_reminder_at||p.no_reminder||p.awaiting_us||p.condition||p.exchange||p.needs_owner)return false;
 if(p.owner_answered_at||p.owner_settled_at||p.owner_decided_at||!p.email||!p.page_url)return false;
 const h=p.history||[],replies=h.filter(x=>x?.type==='reply'),last=replies.at(-1);
 if(!last||last.sentiment!=='positive'||replies.some(x=>x.condition||x.sentiment==='negative'))return false;
 const at=Date.parse(last.at),age=(now-at)/DAY;
 if(!(age>=REMIND.afterDays&&age<=REMIND.maxDays))return false;
 // Our answer to their yes went out (an automatic one or the owner's draft, sent): a reminder never replaces the answer.
 return h.some(x=>x.type==='answer'&&Date.parse(x.at)>=at)||!!p.reply_draft?.owner_sent_at;
}
export function linkCheckDue(p,t=Date.now()){
 if(!p||typeof p!=='object')return false;
 const age=x=>x?(t-Date.parse(x))/DAY:Infinity,now=new Date(t).toISOString(),passed=x=>!x||x<=now;
 if(p.status==='won'){const w=p.won||{};
  // BL-4: a page that keeps failing waits for its back-off (or 14 days after the last attempt), whatever checked_at says.
  return (w.missing_since?passed(p.next_link_check):age(w.checked_at)>14)&&(passed(p.next_link_check)||age(p.link_check?.at)>=14);
 }
 if(p.status==='already_linked'){const e=p.existing_link;if(!e?.url||!p.page_url||!passed(p.next_link_check))return false;
  return e.lost_at?age(e.lost_at)<=LOST_RECHECK_DAYS:Boolean(e.missing_since)||age(e.checked_at)>=EXISTING_DAYS}
 // A lost link is re-read for 180 days after the loss, whenever we first wrote to them (older records without a date: as below).
 if(p.status==='lost'){const l=lostAt(p);if(l)return age(l)<=LOST_RECHECK_DAYS&&passed(p.next_link_check)}
 // A contact-form message the owner was given to paste (forms.mjs, history 'form_prepared') counts as a first contact too.
 const first=(p.history||[]).find(h=>h.type==='initial'||h.type==='form_prepared')||(p.exchange?.via==='form'&&p.exchange.offered_at?{at:p.exchange.offered_at}:null);
 return Boolean(first)&&age(first.at)<150&&!['declined','bounced'].includes(p.status)&&passed(p.next_link_check);
}
/**
 * F8: the pages checkLinks will read within `within` ms (2 days): the ledger re-check (backlinks.mjs recheckLedger `skip`) leaves
 * them to it, so a won page is read once per period, not at 14 d by one and 14 d +/- 1 d by the other. A page checkLinks has
 * owed for more than `overdue` ms (a long queue under its cap) is not left to it: the ledger reads it as before.
 */
export function linkCheckSoon(state,{now=Date.now(),within=2*DAY,overdue=2*DAY}={}){
 const out=[];
 for(const p of Object.values(state?.prospects||{})){if(!linkCheckDue(p,now+within)||linkCheckDue(p,now-overdue))continue;
  const u=(p.status==='won'||p.status==='lost')&&p.won?.kind==='won_elsewhere'&&p.won.page_url?p.won.page_url:p.page_url;if(u)out.push(u)}
 return out;
}
/**
 * Won and lost links from the live page. 3-way exchanges (exchange.mjs): a link to the pitched site A on a page with an open
 * offer starts our return-link obligation in the same cycle (owed within `fulfilDays`), and a verified read without it cancels
 * it (at once, as before). Prospects reached through a prepared contact-form message (no email in the history) are checked too,
 * from the day the message was prepared or the offer made.
 * v8 BL-1..4, ACQ-LL-1 (the page is read by backlinks.mjs classifyCheck):
 * - Only a link in the page's content counts (contentHtml: no nav, footer, sidebar or comments); a link to the pitched site
 *   first, then to another of ours, a followed one preferred (rel_flags kept next to rel). A page linking to us only from its
 *   furniture is recorded (link_check.placement 'boilerplate'), never won, and its editor is never followed up (W2S-1: no_followup).
 * - A page that cannot show whether the link is there is unverifiable, never read as won or lost: a non-200 answer, a 200
 *   challenge interstitial, an empty body, or a miss on a body cut at the byte cap (link_check.truncated). Repeated failures
 *   back off 4, 8, 16, 30 days (link_check.fails).
 * - A link is lost only on a second verified miss 3+ days after the first (missing_since, missing_reason 'link_removed' or
 *   'redirected'; lost_at, lost_reason, history {type:'lost',reason}). A hit clears the miss. A won link that moved into the
 *   page's furniture is still a hit (F6: won but degraded, p.won.placement 'boilerplate', stats.degraded), as in the ledger. A lost
 *   link found again, on its page or another of the publisher's, is 'recovered' (history, stats.recovered, recovered_at), never a
 *   new win; lost links are re-read for 180 days after the loss.
 * - A page that answers 404/410 is unverifiable once; answering 404/410 again at least 7 days later, it is gone, and so is the
 *   link on it (lost_reason 'page_gone'), and a return link owed for it is no longer owed.
 * - Links found while prospecting (status already_linked, existing_link) are re-read every 30 days, at most `existingMax` a
 *   cycle: first_seen_at, last_seen_at, the same two-strike loss (existing_link.lost_at; the status stays already_linked so the
 *   publisher is still never pitched).
 * Every page read is also observed into the backlink ledger (state.backlinks, backlinks.mjs observePage; created on the first
 * link seen) and its URL added to `read` (for the ledger re-check to skip). Which links belong to an exchange is never published:
 * the returned stats are counts only.
 * A publisher engaged with our outreach (see `engaged`) whose pitched page shows no link gets a site-wide look (lookElsewhere,
 * at most `siteWide` publishers a cycle): a link to A found on another of their pages, changed since our first contact, is won
 * there (p.won.kind 'won_elsewhere', p.won.page_url), and that page is the one re-checked from then on.
 */
export async function checkLinks({state,ourDomains,fetchImpl=fetch,max=60,deadline=Infinity,fulfilDays=7,pageCap=2,siteWide=5,existingMax=EXISTING_MAX,read=null,log=()=>{}}){
 const stats={checked:0,won:0,lost:0,unverifiable:0};let wide=0;
 const bump=k=>{stats[k]=(stats[k]||0)+1};
 const firstAt=p=>Math.min(...(p.history||[]).filter(h=>h.type==='initial'||h.type==='form_prepared').map(h=>Date.parse(h.at)).filter(Number.isFinite),...[Date.parse(p.exchange?.offered_at||'')].filter(Number.isFinite));
 const due=Object.values(state.prospects||{}).filter(p=>linkCheckDue(p));
 const ex=due.filter(p=>p.status==='already_linked');
 const exSlots=ex.slice(0,Math.max(0,Math.min(existingMax,max))); // their slots are kept within max: a long queue never starves them
 const list=[...due.filter(p=>p.status!=='already_linked').slice(0,Math.max(0,max-exSlots.length)),...exSlots];
 const xch=list.some(p=>p.exchange)?await import('./exchange.mjs'):null;
 const had=state.backlinks,ledger=had&&typeof had==='object'&&!Array.isArray(had)?had:{};
 for(const p of list){if(Date.now()>deadline)break;
  const existing=p.status==='already_linked',mine=l=>sameSite(hostOf(l.url),p.site);
  // A link won on another of their pages is re-checked there (only a link to the pitched site counts on that page).
  const elsewhere=(p.status==='won'||p.status==='lost')&&p.won?.kind==='won_elsewhere'&&p.won.page_url?p.won.page_url:null,url=elsewhere||p.page_url;
  const res=await fetchPage(url,{fetchImpl,timeout:12000,maxBytes:800000});stats.checked++;if(existing)bump('existing_checked');
  try{read?.add?.(url)}catch{}
  const check=classifyCheck(res,{ourDomains}),prev=p.link_check||{};
  try{observePage(ledger,url,check,{origin:existing?'existing':elsewhere?'won_elsewhere':['their_link_live','fulfilled'].includes(p.exchange?.status)?'exchange':'outreach',prospect_id:p.id||null});
   if(!had&&Object.keys(ledger).length)state.backlinks=ledger}catch{}
  p.link_check={status:res.status||0,at:NOW(),...(res.error?{error:String(res.error).slice(0,40)}:{})};
  const cands=check.status==='ok'?(elsewhere?check.links.filter(mine):check.links):[],content=cands.filter(l=>l.placement==='content');
  const best=ls=>ls.find(l=>!l.nofollow&&!l.sponsored&&!l.ugc)||ls[0]||null;
  // A link found while prospecting was never an editorial win: it is still there wherever on the page it sits (placement kept).
  // F6: nor is a link already won (status won or lost) gone when it moved into the page's furniture: won but degraded (placement
  // 'boilerplate'), as the ledger keeps it live (flag moved_to_boilerplate). Only a new win needs the article.
  const kept=existing||p.status==='won'||p.status==='lost';
  const hit=best(content.filter(mine))||(elsewhere?null:best(content.filter(l=>!mine(l))))||(kept?best(cands.filter(mine))||best(cands):null);
  // Nothing the page shows can be trusted either way: recorded as unverifiable, never read as won or lost.
  const why=check.status!=='ok'?check.reason:!hit&&check.truncated?'truncated':null;
  if(why){stats.unverifiable++;const fails=(prev.fails||0)+1;p.link_check.fails=fails;
   if(check.status==='ok'||why==='challenge'||why==='empty_body')p.link_check.reason=why;
   if(why==='truncated'){p.link_check.truncated=true;bump('truncated')}else if(why==='challenge')bump('challenge');
   p.next_link_check=inDays(BACKOFF[Math.min(fails,BACKOFF.length)-1]);
   if(res.status===404||res.status===410){p.page_gone_since??=NOW();
    if(ageDays(p.page_gone_since)>=7){
     if(p.status==='won'){stats.lost++;p.status='lost';loseLink(p,p.won??={},'page_gone',elsewhere)}
     else if(existing&&!p.existing_link.lost_at){bump('existing_lost');loseLink(p,p.existing_link,'page_gone',null,true)}
     if(xch&&p.exchange?.status==='their_link_live')xch.noteTheirLinkLost(p);
    }
   }
   continue;
  }
  delete p.page_gone_since;
  const boiler=!hit&&cands.length>0;if(boiler){p.link_check.placement='boilerplate';bump('boilerplate')}
  else if(hit&&!existing&&hit.placement!=='content'){p.link_check.placement=hit.placement;bump('degraded')}
  // W2S-1: never won, but a link to us anywhere on the page (as freshPage reads it) means no follow-up to that editor.
  if(boiler&&!existing&&p.status!=='won'&&p.status!=='lost'&&!p.no_followup){p.no_followup=true;p.no_followup_reason=LINKS_US;bump('followups_stopped')}
  p.next_link_check=inDays(4);
  if(hit){const at=NOW(),seen={anchor:hit.anchor,rel:hit.rel||'follow',rel_flags:{nofollow:hit.nofollow,sponsored:hit.sponsored,ugc:hit.ugc},placement:hit.placement};
   if(existing){const e=p.existing_link;
    if(e.lost_at){bump('recovered');(p.history??=[]).push({type:'recovered',at,url:hit.url,existing:true});e.recovered_at=at;delete e.lost_at;delete e.lost_reason}
    Object.assign(e,{url:hit.url,...seen,first_seen_at:e.first_seen_at||p.found_at||at,last_seen_at:at,checked_at:at});delete e.missing_since;delete e.missing_reason;
   }else{const was=p.status,w=p.won||{};
    if(was==='lost'){bump('recovered');(p.history??=[]).push({type:'recovered',at,url:hit.url,...(elsewhere?{page_url:elsewhere}:{})})}
    else if(was!=='won'){stats.won++;(p.history??=[]).push({type:'won',at,url:hit.url})}
    p.status='won';
    p.won={...(elsewhere?{page_url:w.page_url,kind:'won_elsewhere'}:{}),target:hit.url,...seen,found_at:w.found_at||at,checked_at:at,last_seen_at:at,
     ...(was==='lost'?{recovered_at:at}:w.recovered_at?{recovered_at:w.recovered_at}:{})};
   }
  }else{
   const reason=res.redirected&&pageKey(res.url)!==pageKey(url)?'redirected':'link_removed';
   if(p.status==='won'){if(strike(p,p.won??={},reason)==='lost'){stats.lost++;p.status='lost';loseLink(p,p.won,reason,elsewhere)}else bump('missing')}
   else if(existing&&!p.existing_link.lost_at){if(strike(p,p.existing_link,reason)==='lost'){bump('existing_lost');loseLink(p,p.existing_link,reason,null,true)}else bump('missing')}
   if(p.status==='lost'||existing&&p.existing_link.lost_at)p.next_link_check=lostNext(existing?p.existing_link.lost_at:lostAt(p));
  }
  // No link on the pitched page of a publisher who engaged with us: look for it on their other pages (bounded, free).
  let away=null;
  if(!hit&&!elsewhere&&!existing&&p.site&&p.domain&&wide<siteWide&&engaged(p)&&Date.now()<deadline){wide++;
   const since=firstAt(p);away=Number.isFinite(since)?await lookElsewhere(p,{state,fetchImpl,since,deadline,stats}).catch(()=>null):null;
   // F7: a lost link found again on another of their pages is recovered there (as on its own page), never a new win.
   if(away?.hit){const at=NOW(),was=p.status,w=p.won||{};
    if(was==='lost'){bump('recovered');(p.history??=[]).push({type:'recovered',at,url:away.hit.url,page_url:away.page,kind:'won_elsewhere'})}
    else{if(was!=='won')stats.won++;stats.won_elsewhere=(stats.won_elsewhere||0)+1;(p.history??=[]).push({type:'won',at,url:away.hit.url,page_url:away.page,kind:'won_elsewhere'})}
    p.status='won';
    p.won={page_url:away.page,kind:'won_elsewhere',target:away.hit.url,anchor:away.hit.anchor,rel:away.hit.rel||'follow',rel_flags:relFlags(away.hit.rel),placement:'content',
     found_at:was==='lost'&&w.found_at||at,checked_at:at,last_seen_at:at,...(was==='lost'?{recovered_at:at}:{})};delete p.existing_elsewhere}
   else if(away?.existing){p.existing_elsewhere=away.existing;stats.existing_elsewhere=(stats.existing_elsewhere||0)+1}
  }
  // Only a link to A itself counts for an exchange (a link to C would make it a direct swap); anywhere on the page, as before.
  if(xch&&p.exchange){if(p.site&&(check.links.some(mine)||away?.hit))xch.noteTheirLink(p,{fulfilDays,state,pageCap});else xch.noteTheirLinkLost(p)}
 }
 log(`link checks: ${stats.checked} pages, ${stats.won} new links won${stats.won_elsewhere?` (${stats.won_elsewhere} on another page of the publisher's site)`:''}${stats.recovered?`, ${stats.recovered} recovered`:''}, ${stats.lost} lost${stats.missing?`, ${stats.missing} missing once (re-checked in 3 days)`:''}${stats.unverifiable?`, ${stats.unverifiable} pages did not load (unverifiable this time)`:''}`+
  `${stats.existing_checked?`; ${stats.existing_checked} existing links re-read${stats.existing_lost?` (${stats.existing_lost} lost)`:''}`:''}`+
  `${stats.site_checks?`; ${stats.site_checks} engaged publishers searched site-wide (${stats.site_requests||0} requests${stats.existing_elsewhere?`, ${stats.existing_elsewhere} older links found`:''})`:''}`);return stats;
}
/** A second guard at the real SMTP boundary prevents missing-proof sends. */
export function gmailTransport(env,{connect}={}){
 if(!env.GMAIL_ADDRESS||!env.GMAIL_APP_PASSWORD)return null;
 const user=env.GMAIL_ADDRESS,pass=env.GMAIL_APP_PASSWORD.replace(/\s+/g,'');let imap=null;
 // The mailbox socket closes itself after 30 s idle (tls timeout). Stages that do no mail work for longer (queue screening
 // took 35 s on 2026-11-28) left a dead connection behind, and both Gmail Drafts saves of that cycle failed on it:
 // a connection that has errored or closed is replaced by a fresh login instead of being reused.
 const dead=c=>!c||!c.w||!!c.w.err||!!c.w.closed||!!c.w.s?.destroyed;
 const getImap=async()=>{if(imap&&dead(imap)){try{imap.w?.end()}catch{}imap=null}return imap||(imap=await new Imap({user,pass,...(connect?{connect}:{})}).open())};
 // CONTACT_PERMISSION=strict: every recipient also needs the owner's recorded, scoped editorial permission (contact-permission.mjs).
 // Default 'editorial': a published editorial inbox that passes every recipient-safety check (verified mailbox, publisher match,
 // suppression, opt-out, owner holds) may receive one pitch and its follow-up (owner decision, Dec 17 2026 audit: the strict
 // gate held all 252 recipients and stopped every send).
 const strict=contactPermissionMode(env)==='strict';
 const verifiers=new WeakMap(),authorized=new Map();
 return {
  requiresDocumentedPermission:strict,
  authorizeRecipient:async(p,{state,followup,deadline})=>{
   if(!verifiers.has(state))verifiers.set(state,new RecipientVerifier({state,fetchPage,env,requirePermission:strict}));
   const proof=await verifiers.get(state).verify(p,{followup,deadline});
   if(proof?.ok&&(!strict||permissionValid(p,{email:proof.email,source:proof.evidence?.source})))authorized.set(proof.email,{p,state,scope:contactScope(p,{email:proof.email,source:proof.evidence?.source})});
   return proof;
  },
  mxClassOf:async(p,{state})=>{
   if(!verifiers.has(state))verifiers.set(state,new RecipientVerifier({state,fetchPage,env,requirePermission:strict}));
   return verifiers.get(state).mxClassOf(p.email);
  },
  screenRecipient:async(p,{state,deadline})=>{
   if(!verifiers.has(state))verifiers.set(state,new RecipientVerifier({state,fetchPage,env,requirePermission:strict}));
   return verifiers.get(state).verify(p,{deadline,screenOnly:true});
  },
  // Weekend screening with credits that would expire: never returns a proof (see RecipientVerifier.verify prescreen).
  prescreenRecipient:async(p,{state,deadline})=>{
   if(!verifiers.has(state))verifiers.set(state,new RecipientVerifier({state,fetchPage,env,requirePermission:strict}));
   return verifiers.get(state).verify(p,{deadline,prescreen:true});
  },
  verifierCredits:async({state,screen=false})=>{
   if(!verifiers.has(state))verifiers.set(state,new RecipientVerifier({state,fetchPage,env,requirePermission:strict}));
   return verifiers.get(state).creditsLeft({screen});
  },
  send:async({to,raw,recipientProof:p})=>{
   if(!usableVerification(p?.verification,to)||p?.email!==normalizeEmail(to)||!samePublisher(p?.evidence?.source,p?.publisher_domain))throw Object.assign(Error('SMTP blocked: verified recipient evidence required'),{stage:'precheck'});
   const auth=authorized.get(normalizeEmail(to));
   if(!auth||auth.scope!==contactScope(auth.p)||(strict&&!permissionValid(auth.p))||isSuppressed(auth.state,to,auth.p.domain)||ownerHold(auth.state,auth.p))throw Object.assign(Error(strict?'SMTP blocked: current documented recipient permission required':'SMTP blocked: recipient not authorized this cycle'),{stage:'precheck'});
   return smtpSend({user,pass,from:user,to,raw});
  },
  draft:async raw=>{try{return await (await getImap()).appendDraft(raw)}catch(e){
   // One fresh connection and one retry for a connection-level failure (never for a server's NO/BAD answer).
   if(!/timeout|closed|socket|ECONN|EPIPE/i.test(String(e?.message)))throw e;try{imap?.w?.end()}catch{}imap=null;return (await getImap()).appendDraft(raw)}},imap:{recentHeaders:async(...a)=>(await getImap()).recentHeaders(...a),sentRecipients:async(...a)=>(await getImap()).sentRecipients(...a),draftHeaders:async(...a)=>(await getImap()).draftHeaders(...a),findMessageId:async(...a)=>(await getImap()).findMessageId(...a)},
  check:async()=>{try{await getImap();await imap.close();imap=null;return {status:'connected'}}catch{return {status:'rejected',error:'Gmail login or connection failed; outgoing mail blocked'}}},
  // Drop a stalled mailbox connection so the next call opens a fresh one.
  reset:async()=>{try{await imap?.close()}catch{}imap=null},
  close:async()=>{if(imap)await imap.close()}
 };
}

/**
 * Owner actions: remote control from the dashboard. The dashboard starts autopilot.yml with the workflow_dispatch input
 * `owner_actions`, a JSON array of at most MAX_OWNER_ACTIONS items:
 *   {t:<prospect token>, a:'decided'|'skip'|'form_sent'|'form_skip'|'link_placed', at?, seen?}  or  {site:<one of our domains>, a:'pause_site'|'resume_site', at?}
 * run.mjs applies them right after the vault opens, before any stage. The input is public (visible in the Actions UI and the
 * run log). A prospect id is NOT opaque (an unsalted hash of our site and the publisher's page URL, so anyone can confirm a
 * guessed page), so the dashboard sends a token instead: HMAC-SHA256(LINKFORGE_DATA_KEY, 'linkforge-owner-action|'+id), the
 * first 16 hex characters, which only the vault key can map back (ownerActionToken). A bare `{id}` item (the dashboard before
 * 2026-11-30) is rejected as 'legacy_id' without looking it up, so nobody without the vault key can learn from the published
 * counts whether a guessed page is one of our prospects (R4R2-P-1). `at` is when the owner tapped (ISO): an action older than the state it would change is not applied
 * ('superseded'): a pause or resume older than the site's last applied one, a "decided" older than the publisher's last reply
 * as the dashboard showed it. `seen` (a "decided" only): the generated_at of the published data the dashboard showed.
 * Nothing here logs or returns ids, tokens or domains.
 *  - decided     the owner settled a reply that waited for them: owner_decided_at/owner_decision, awaiting_us cleared
 *                (needs_owner stays as history).
 *  - skip        the publisher is never contacted again by any path (pitch, follow-up, form, automatic answer) while
 *                state.owner_skipped holds its domain. Its address is held too, on any domain (state.owner_skipped_emails):
 *                one person can publish the same address on two blogs. It suppresses nothing: that is what opt-outs do.
 *  - form_sent   the owner pasted a prepared contact-form message: form_ready -> form_submitted, the domain counts as
 *                contacted from now, and the page is checked for a link like after an emailed pitch.
 *  - form_skip   form_ready -> form_skipped (the message was never sent, so a 3-way offer it carried lapses).
 *  - link_placed the owner placed the return link of a 3-way exchange: the exchanges stage checks that page first.
 *  - partner_approve / partner_reject  (keyed on a partnership proposal id, partnership.mjs) the owner's decision on a
 *                draft-only proposal: 'proposed' -> 'approved' (the owner sends it by hand from Gmail; the Sent-folder check then
 *                marks it sent) or -> 'rejected' (never proposed again for that publisher). Nothing is sent by this.
 *  - restore_applied / restore_dismiss  (keyed on a restoration proposal id, restoration.mjs) the owner applied the fix (a 301,
 *                a restored page, a removed noindex, or a restoration request sent by hand): the next cycle checks the live
 *                page (validateOwnerFixes) and resolves the proposal only when the check passes; or the owner leaves it as is.
 *  - pause_site / resume_site  a paused site sends nothing (pitches, follow-ups, forms, automatic answers) and gets no
 *                verification credits; its replies are still read and opt-outs still honoured.
 * Invalid input is counted as rejected, never thrown. Applying the same list twice changes nothing more.
 *
 * Kept on GitHub (DOA-1): a dispatch can be lost (a tap made while Autopilot is stopped, a dispatch that failed, a waiting run
 * GitHub replaced, a page closed or its site data cleared before its run). So the dashboard also keeps each device's full list
 * of actions no run has acknowledged in one of four repository secrets, PENDING_SLOTS (one slot per device, picked at random
 * and kept in that browser; written with the control token's Secrets permission, sealed in the browser like any secret). The
 * slot holds the same validated payload as the input above: keyed tokens and our own domains only. The workflow passes the
 * slots to the cycle step only (never to the due check: a slot never starts a run, makes one due, or runs while Autopilot is
 * stopped). applyOwnerInputs applies the input, then each slot, right after the vault opens and before any stage; the vault
 * remembers each list's digest (state.owner_inputs), so a slot still on GitHub is applied once, not every cycle. Each list
 * applied is published as {input:digest, at, applied, rejected, src:'pending' for a slot} in owner_actions.recent; the
 * dashboard then clears its slot. With the vault closed nothing is applied: the digests are published as held (DOA-2), so
 * the dashboard keeps its marks, and the slots are applied by the first cycle that opens the vault.
 */
import {createHmac} from 'node:crypto';
import {SITES} from '../../functions/_lib/sites.js';
import {DAY} from './util.mjs';
import {contactScope,setContactPermission} from './contact-permission.mjs';

export const MAX_OWNER_ACTIONS=50;
export const PROSPECT_ACTIONS=new Set(['decided','skip','form_sent','form_skip','link_placed','permit_contact','revoke_contact']);
const PERMISSION_ACTIONS=new Set(['permit_contact','revoke_contact']);
export const SITE_ACTIONS=new Set(['pause_site','resume_site']);
/** Decisions on records other than prospects: each names its own ledger, keyed with the same token scheme. */
export const PARTNER_ACTIONS=new Set(['partner_approve','partner_reject']),RESTORE_ACTIONS=new Set(['restore_applied','restore_dismiss']);
/** Statuses that record an outcome: a skip keeps them (the publisher is still never contacted again). */
const KEEP_STATUS=new Set(['won','already_linked']);
const MAX_INPUT=64*1024;
const own=(o,k)=>!!o&&typeof o==='object'&&Object.hasOwn(o,k);

/** The token the dashboard sends for a prospect id (see above): keyed with the vault key, so the public input names nobody. */
export const ownerActionToken=(key,id)=>createHmac('sha256',String(key)).update('linkforge-owner-action|'+String(id)).digest('hex').slice(0,16);
/** A short digest of the exact input string, published so the dashboard can tell which of its dispatches a cycle applied. */
export const ownerInputDigest=input=>createHmac('sha256','linkforge-owner-input').update(String(input??'').trim()).digest('hex').slice(0,16);
/**
 * Did the owner skip this publisher? Like opt-out suppression: the skipped domain itself and every subdomain of it, and also
 * the parent domain of a skipped subdomain (skipping blog.example.com holds example.com too: the same publisher).
 */
export function ownerSkippedDomain(state,domain){
  const keys=state?.owner_skipped;if(!keys||typeof keys!=='object')return false;
  const d=String(domain||'').trim().toLowerCase().replace(/^www\./,'');if(!d)return false;
  const parts=d.split('.');for(let i=0;i<parts.length-1;i++)if(own(keys,parts.slice(i).join('.')))return true;
  for(const k of Object.keys(keys))if(k.endsWith('.'+d))return true;
  return false;
}
/**
 * Why this prospect may not be contacted now ('' when it may): its site is paused, or the owner skipped its publisher.
 * Every sending path (pitch, follow-up, pre-verification, form, automatic answer) checks this before anything else.
 */
export function ownerHold(state,p){
  if(!p)return '';
  if(p.site&&own(state?.paused_sites,String(p.site).toLowerCase()))return 'site_paused';
  if(p.status==='owner_skipped'||ownerSkippedDomain(state,p.domain))return 'owner_skipped';
  if(p.email&&own(state?.owner_skipped_emails,emailKey(p.email)))return 'owner_skipped'; // the same person on another domain
  return '';
}
const emailKey=e=>String(e||'').trim().toLowerCase();
/**
 * Every address we know for a prospect: the one it is pitched at, its published alternates, the address it answered its
 * contact form from, and every address it was written to (pitch, follow-up, answer).
 */
const WRITTEN=new Set(['initial','followup','answer']);
export const prospectAddresses=p=>[...new Set([p?.email,...(Array.isArray(p?.alternates)?p.alternates:[]),p?.form_contact,
  ...(Array.isArray(p?.history)?p.history:[]).filter(h=>WRITTEN.has(h?.type)).map(h=>h.to)].map(emailKey).filter(e=>/^[^@\s]+@[^@\s]+$/.test(e)))];
/**
 * Hold every address of every publisher the owner skipped, on any domain (ownerHold reads state.owner_skipped_emails): the
 * same person can publish one address on two blogs, as an alternate of one and the main address of the other (R6E-2).
 * Run after the owner's actions are applied, and again before anything is sent or verified: a held prospect of the skipped
 * publisher can be moved to another of its addresses during the cycle (screening, a second look). Returns how many addresses
 * it added.
 */
export function syncOwnerSkippedEmails(state){
  if(!state?.prospects||typeof state.prospects!=='object')return 0;let n=0;
  for(const p of Object.values(state.prospects)){
    if(!p||typeof p!=='object'||!(p.status==='owner_skipped'||ownerSkippedDomain(state,p.domain)))continue;
    for(const e of prospectAddresses(p)){if(own(state.owner_skipped_emails,e))continue;
      (state.owner_skipped_emails??={})[e]=typeof p.owner_skipped_at==='string'?p.owner_skipped_at:new Date().toISOString();n++}
  }
  return n;
}
/** The input as a list of actions, or a rejection reason. Accepts the raw JSON string or an already-parsed array. */
export function parseOwnerActions(input){
  if(input==null)return {list:[]};
  let v=input;
  if(typeof v==='string'){const s=v.trim();if(!s)return {list:[]};if(s.length>MAX_INPUT)return {why:'bad_input'};try{v=JSON.parse(s)}catch{return {why:'bad_json'}}}
  if(!Array.isArray(v))return {why:'not_array'};
  return {list:v};
}
/** Our site domains, from site objects or plain domains. */
const siteSet=sites=>new Set((sites||[]).map(s=>String(typeof s==='string'?s:s?.domain||'').trim().toLowerCase()).filter(Boolean));

/**
 * Apply the owner's actions to the vault state. Returns counts only: {applied, rejected, unchanged?, rejected_by?, actions?}.
 * `applied` counts valid actions (also those already in effect, counted again in `unchanged`); anything else is `rejected`.
 * `key`: the vault key, which maps the tokens back to prospect ids.
 */
export function applyOwnerActions(state,list,{sites=SITES,now=()=>new Date(),key=''}={}){
  const out={applied:0,rejected:0},rejectedBy={},actions={};let unchanged=0;
  const reject=(why,n=1)=>{if(n>0){out.rejected+=n;rejectedBy[why]=(rejectedBy[why]||0)+n}};
  const done=()=>({...out,...(unchanged?{unchanged}:{}),...(out.rejected?{rejected_by:rejectedBy}:{}),...(Object.keys(actions).length?{actions}:{})});
  const parsed=parseOwnerActions(list);
  if(parsed.why){reject(parsed.why);return done()}
  if(!state||typeof state!=='object'){reject('vault_closed',parsed.list.length);return done()}
  const items=parsed.list.slice(0,MAX_OWNER_ACTIONS);reject('too_many',parsed.list.length-items.length);
  const t=typeof now==='function'?now():now,at=new Date(t??Date.now()).toISOString(),ours=siteSet(sites);
  // When the owner tapped (never later than now: a device clock ahead must not outrank newer actions); else now.
  const tapped=x=>{const v=Date.parse(typeof x?.at==='string'?x.at:'');return Number.isFinite(v)?new Date(Math.min(v,Date.parse(at))).toISOString():at};
  const byToken={};let permissionTokens=null;
  // Only a keyed token names a record. A bare id is never looked up (R4R2-P-1): its outcome must not depend on the vault.
  // Each action maps its token over its own ledger only: a prospect token never names a restoration, and the other way round.
  const idOf=(x,ledger='prospects')=>{
    if(typeof x.t!=='string'||!key||!/^[0-9a-f]{16}$/.test(x.t))return null;
    const L=state[ledger]&&typeof state[ledger]==='object'?state[ledger]:{};
    byToken[ledger]??=new Map(Object.keys(L).map(id=>[ownerActionToken(key,id),id]));return byToken[ledger].get(x.t)??null;
  };
  // Only the last pause/resume per site counts, so a list that pauses and resumes a site ends the same however often it runs.
  const siteOf=x=>String(x?.site??'').trim().toLowerCase(),lastFor=new Map();
  items.forEach((x,i)=>{if(SITE_ACTIONS.has(x?.a)&&ours.has(siteOf(x)))lastFor.set(siteOf(x),i)});
  const ok=(a,changed)=>{out.applied++;actions[a]=(actions[a]||0)+1;if(!changed)unchanged++};
  items.forEach((x,i)=>{
    if(!x||typeof x!=='object'||Array.isArray(x)||typeof x.a!=='string'){reject('malformed');return}
    const a=x.a;
    if(SITE_ACTIONS.has(a)){
      const d=siteOf(x);if(typeof x.site!=='string'||!ours.has(d)){reject('unknown_site');return}
      if(lastFor.get(d)!==i){ok(a,false);return} // a later action for the same site decides
      // Replayed from a device that was offline: a pause or resume tapped before the site's last applied change is stale.
      const when=x.at?tapped(x):null,last=state.site_actions?.[d]?.at;
      if(when&&last&&Date.parse(when)<Date.parse(last)){reject('superseded');return}
      const note=changed=>{if(changed||when&&when!==last)(state.site_actions??={})[d]={a,at:when||at};return ok(a,changed)};
      if(a==='pause_site'){if(own(state.paused_sites,d))return note(false);(state.paused_sites??={})[d]=at;return note(true)}
      if(!own(state.paused_sites,d))return note(false);delete state.paused_sites[d];return note(true);
    }
    if(PARTNER_ACTIONS.has(a)||RESTORE_ACTIONS.has(a)){
      if(typeof x.t!=='string'&&x.id!==undefined){reject('legacy_id');return}
      const ledger=PARTNER_ACTIONS.has(a)?'partnerships':'restorations',id=idOf(x,ledger),r=id&&state[ledger][id];
      if(!r||typeof r!=='object'){reject('unknown_id');return}
      const when=tapped(x);
      if(a==='partner_approve'){
        if(r.status==='approved')return ok(a,false);
        if(r.status!=='proposed'){reject('not_applicable');return}
        Object.assign(r,{status:'approved',owner_approval:'approved',approved_at:when,updated_at:at});return ok(a,true);
      }
      if(a==='partner_reject'){
        if(r.status==='rejected')return ok(a,false);
        if(!['proposed','approved'].includes(r.status)){reject('not_applicable');return}
        Object.assign(r,{status:'rejected',owner_approval:'rejected',rejected_at:when,updated_at:at});return ok(a,true);
      }
      if(a==='restore_dismiss'){
        if(r.status==='dismissed')return ok(a,false);
        if(r.status!=='proposed'){reject('not_applicable');return}
        Object.assign(r,{status:'dismissed',dismissed_at:when,verify_now:false,updated_at:at});return ok(a,true);
      }
      // restore_applied: the fix is checked on the live page by the next cycle (validateOwnerFixes), never taken on trust.
      if(r.status!=='proposed'){reject('not_applicable');return}
      if(r.owner_applied_at&&r.verify_now===true)return ok(a,false);
      Object.assign(r,{owner_applied_at:when,verify_now:true,updated_at:at});return ok(a,true);
    }
    if(PERMISSION_ACTIONS.has(a)){
      if(typeof x.t!=='string'||!key||!/^[0-9a-f]{16}$/.test(x.t)){reject('legacy_id');return}
      if(!permissionTokens){permissionTokens=new Map();for(const p of Object.values(state.prospects||{})){const scope=contactScope(p);if(scope)permissionTokens.set(ownerActionToken(key,scope),p)}}
      const p=permissionTokens.get(x.t);if(!p){reject('permission_scope_stale');return}
      if(a==='permit_contact'&&ownerHold(state,p)){reject('owner_hold');return}
      const result=setContactPermission(p,a,{at:Date.parse(tapped(x)),now:Date.parse(at)});if(!result.ok){reject(result.reason);return}return ok(a,result.changed);
    }
    if(!PROSPECT_ACTIONS.has(a)){reject('unknown_action');return}
    if(typeof x.t!=='string'&&x.id!==undefined){reject('legacy_id');return}
    const pid=idOf(x);
    if(typeof pid!=='string'||!own(state.prospects,pid)||!state.prospects[pid]||typeof state.prospects[pid]!=='object'){reject('unknown_id');return}
    const p=state.prospects[pid];
    if(a==='decided'){
      // A reply that reached the dashboard after the owner's tap is one they have not seen, so not one they settled. A reply
      // reaches it when the cycle that read it publishes (`shown_at`, markRepliesShown), not when it was read (`at`, mid-cycle)
      // or written (last_reply_at is the Date header): a reply read by the cycle running when the owner tapped, or written before
      // the tap and read after it, is not settled unseen (R5E-3). The dashboard also says which published data it showed
      // (`seen`): a reply published after that was not on the owner's screen, whenever the tap was.
      const shown=Math.max(Date.parse(p.last_reply_at||'')||0,...(p.history||[]).filter(h=>h?.type==='reply').map(h=>Date.parse(h.shown_at||h.at||'')||0));
      const ref=Math.min(Date.parse(tapped(x)),Date.parse(typeof x.seen==='string'?x.seen:'')||Infinity);
      if(shown>ref){reject('superseded');return}
      let changed=false;
      if(!p.owner_decided_at){p.owner_decided_at=at;p.owner_decision='dashboard';changed=true}
      // Kept when a later message re-opens the flag: no automatic fee answer steps into a conversation the owner settled (R4X-1).
      p.owner_settled_at??=at;
      if(p.awaiting_us!==false){p.awaiting_us=false;changed=true}
      return ok(a,changed);
    }
    if(a==='skip'){
      const d=String(p.domain||'').toLowerCase();if(!d){reject('not_applicable');return}
      let changed=false;
      if(!own(state.owner_skipped,d)){(state.owner_skipped??={})[d]=at;changed=true}
      if(p.status!=='owner_skipped'&&!KEEP_STATUS.has(p.status)){p.skipped_from=p.status;p.status='owner_skipped';p.owner_skipped_at=at;changed=true}
      // This publisher's other prospects (for another of our sites, a subdomain or the parent) are held by ownerHold; a contact-form
      // message already prepared for one of them also leaves the paste queue, so the dashboard never offers it again.
      for(const q of Object.values(state.prospects||{}))if(q&&typeof q==='object'&&q!==p&&q.status==='form_ready'&&ownerSkippedDomain(state,q.domain)){
        q.skipped_from=q.status;q.status='owner_skipped';q.owner_skipped_at=at;changed=true}
      return ok(a,changed);
    }
    if(a==='form_sent'){
      if(p.status==='form_submitted')return ok(a,false);
      if(p.status!=='form_ready'){reject('not_applicable');return}
      p.status='form_submitted';(p.history??=[]).push({type:'form_submitted',at});
      if(p.domain)(state.contacted??={})[p.domain]=at;
      // Checked for a link like a sent pitch (outreach.mjs checkLinks); a 3-way offer it carried stays 'offered'.
      p.next_link_check=new Date(Date.parse(at)+5*DAY).toISOString();
      return ok(a,true);
    }
    if(a==='form_skip'){
      if(p.status==='form_skipped')return ok(a,false);
      if(p.status!=='form_ready'){reject('not_applicable');return}
      p.status='form_skipped';p.form_skipped_at=at;
      // The message was never sent, so the offer in it was never made: it no longer holds the partner page.
      if(p.exchange?.status==='offered'&&p.exchange.via==='form'){p.exchange.status='lapsed';p.exchange.lapsed_at=at;p.exchange.lapse_reason='form_skipped'}
      return ok(a,true);
    }
    // link_placed: the return link of an accepted (or live) 3-way exchange is in place: check its page first this cycle.
    // owner_placed_at stays, so the dashboard can tell "checked after you said so, not found" from "not checked yet".
    if(!['their_link_live','accepted'].includes(p.exchange?.status)){reject('not_applicable');return}
    if(p.exchange.verify_now===true)return ok(a,false);
    p.exchange.verify_now=true;p.exchange.owner_placed_at=tapped(x);return ok(a,true);
  });
  return done();
}
/** The repository secrets the dashboard keeps its unacknowledged actions in (one per device; see the header). */
export const PENDING_SLOTS=['LINKFORGE_OWNER_PENDING_1','LINKFORGE_OWNER_PENDING_2','LINKFORGE_OWNER_PENDING_3','LINKFORGE_OWNER_PENDING_4'];
/** A list's digest is forgotten once no cycle has seen it for this long (a slot still on GitHub is seen every cycle). */
export const INPUT_MEMORY_DAYS=30,INPUT_MEMORY_MAX=300;
/**
 * Apply one cycle's owner lists: the workflow input first, then each non-empty slot, each list on its own (applyOwnerActions:
 * tap times decide between a pause and a resume, whichever list carries them). A slot whose exact content was applied before
 * (or already this cycle, as the input or another slot) is not applied again: `already` counts those.
 * Returns null when there is nothing, else {lists:[{...counts, input:digest, at, src:'input'|'pending', slot?}], held, already, at, done}.
 * `done`: the slot numbers whose content this cycle applied or found already applied (the dashboard may then free them, RC-1).
 * `state` null (the vault closed): nothing is applied or remembered; every list is `held` ({input:digest, at, why}).
 */
export function applyOwnerInputs(state,{input='',slots=[],key='',sites=SITES,now=()=>new Date()}={}){
  const text=v=>typeof v==='string'?v.trim():'';
  const lists=[...(text(input)?[{src:'input',value:text(input)}]:[]),
    ...(Array.isArray(slots)?slots:[]).map((v,i)=>({src:'pending',slot:i+1,value:text(v)})).filter(x=>x.value)];
  if(!lists.length)return null;
  const t=typeof now==='function'?now():now,at=new Date(t??Date.now()).toISOString(),out={lists:[],held:[],already:0,at,done:[]};
  if(!state||typeof state!=='object'){
    for(const x of lists)out.held.push({input:ownerInputDigest(x.value),at,why:'vault_closed',...(x.src==='pending'?{src:'pending'}:{})});
    return out;
  }
  const memo=state.owner_inputs&&typeof state.owner_inputs==='object'&&!Array.isArray(state.owner_inputs)?state.owner_inputs:(state.owner_inputs={});
  const thisCycle=new Set();
  for(const x of lists){
    const d=ownerInputDigest(x.value),known=own(memo,d)&&memo[d]&&typeof memo[d]==='object';
    if(x.src==='pending'&&(known||thisCycle.has(d))){out.already++;out.done.push(x.slot);if(known)memo[d]={...memo[d],seen:at};continue}
    out.lists.push({...applyOwnerActions(state,x.value,{sites,now:()=>new Date(at),key}),input:d,at,src:x.src,...(x.slot?{slot:x.slot}:{})});
    if(x.slot)out.done.push(x.slot);
    memo[d]={at:known&&typeof memo[d].at==='string'?memo[d].at:at,seen:at};thisCycle.add(d);
  }
  // Forget lists no cycle has seen for INPUT_MEMORY_DAYS; keep the most recently seen INPUT_MEMORY_MAX.
  const seenAt=v=>Date.parse(v?.seen||v?.at||'')||0,cut=Date.parse(at)-INPUT_MEMORY_DAYS*DAY;
  for(const [d,v] of Object.entries(memo))if(seenAt(v)<cut)delete memo[d];
  const keys=Object.keys(memo);
  if(keys.length>INPUT_MEMORY_MAX)for(const d of keys.sort((a,b)=>seenAt(memo[b])-seenAt(memo[a])).slice(INPUT_MEMORY_MAX))delete memo[d];
  return out;
}
/** The counts of several applied lists added up (the shape applyOwnerActions returns), or null for none. */
export function sumOwnerResults(lists){
  if(!lists?.length)return null;
  const out={applied:0,rejected:0},by={},acts={};let unchanged=0;
  for(const r of lists){out.applied+=r.applied||0;out.rejected+=r.rejected||0;unchanged+=r.unchanged||0;
    for(const [k,n] of Object.entries(r.rejected_by||{}))by[k]=(by[k]||0)+n;for(const [k,n] of Object.entries(r.actions||{}))acts[k]=(acts[k]||0)+n}
  return {...out,...(unchanged?{unchanged}:{}),...(Object.keys(by).length?{rejected_by:by}:{}),...(Object.keys(acts).length?{actions:acts}:{})};
}
/**
 * Stamp the replies read by this cycle (read at or after `since`, its start) with when they reach the dashboard: `at`, the
 * generated_at of the summary published with them (run.mjs calls this right before the vault is sealed). "decided" compares the
 * owner's tap with it. A reply stored before stamps existed keeps its read time (it reached the dashboard long ago).
 */
export function markRepliesShown(state,at,{since=''}={}){
  const from=Date.parse(since)||0;
  for(const p of Object.values(state?.prospects||{}))for(const h of p?.history||[])if(h?.type==='reply'&&!h.shown_at&&!(Date.parse(h.at||'')<from))h.shown_at=at;
}
/** Our paused site domains (public: they are our own sites), only those still in the portfolio. */
export function pausedSites(state,{sites=SITES}={}){
  const ours=siteSet(sites);return Object.keys(state?.paused_sites||{}).filter(d=>ours.has(d)).sort();
}

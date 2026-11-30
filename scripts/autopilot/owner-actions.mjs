/**
 * Owner actions: remote control from the dashboard. The dashboard starts autopilot.yml with the workflow_dispatch input
 * `owner_actions`, a JSON array of at most MAX_OWNER_ACTIONS items:
 *   {id:<prospect id>, a:'decided'|'skip'|'form_sent'|'form_skip'|'link_placed'}  or  {site:<one of our domains>, a:'pause_site'|'resume_site'}
 * run.mjs applies them right after the vault opens, before any stage. The input is public (visible in the Actions UI), so
 * it only ever carries opaque prospect ids and our own site domains; nothing here logs or returns ids or domains.
 *  - decided     the owner settled a reply that waited for them: owner_decided_at/owner_decision, awaiting_us cleared
 *                (needs_owner stays as history).
 *  - skip        the publisher is never contacted again by any path (pitch, follow-up, form, automatic answer) while
 *                state.owner_skipped holds its domain. It suppresses no address: that is what opt-outs do.
 *  - form_sent   the owner pasted a prepared contact-form message: form_ready -> form_submitted, the domain counts as
 *                contacted from now, and the page is checked for a link like after an emailed pitch.
 *  - form_skip   form_ready -> form_skipped (the message was never sent, so a 3-way offer it carried lapses).
 *  - link_placed the owner placed the return link of a 3-way exchange: the exchanges stage checks that page first.
 *  - pause_site / resume_site  a paused site sends nothing (pitches, follow-ups, forms, automatic answers) and gets no
 *                verification credits; its replies are still read and opt-outs still honoured.
 * Invalid input is counted as rejected, never thrown. Applying the same list twice changes nothing more.
 */
import {SITES} from '../../functions/_lib/sites.js';
import {DAY} from './util.mjs';

export const MAX_OWNER_ACTIONS=50;
export const PROSPECT_ACTIONS=new Set(['decided','skip','form_sent','form_skip','link_placed']);
export const SITE_ACTIONS=new Set(['pause_site','resume_site']);
/** Statuses that record an outcome: a skip keeps them (the publisher is still never contacted again). */
const KEEP_STATUS=new Set(['won','already_linked']);
const MAX_INPUT=64*1024;
const own=(o,k)=>!!o&&typeof o==='object'&&Object.hasOwn(o,k);

/**
 * Why this prospect may not be contacted now ('' when it may): its site is paused, or the owner skipped its publisher.
 * Every sending path (pitch, follow-up, pre-verification, form, automatic answer) checks this before anything else.
 */
export function ownerHold(state,p){
  if(!p)return '';
  if(p.site&&own(state?.paused_sites,String(p.site).toLowerCase()))return 'site_paused';
  if(p.status==='owner_skipped'||(p.domain&&own(state?.owner_skipped,String(p.domain).toLowerCase())))return 'owner_skipped';
  return '';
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
 */
export function applyOwnerActions(state,list,{sites=SITES,now=()=>new Date()}={}){
  const out={applied:0,rejected:0},rejectedBy={},actions={};let unchanged=0;
  const reject=(why,n=1)=>{if(n>0){out.rejected+=n;rejectedBy[why]=(rejectedBy[why]||0)+n}};
  const done=()=>({...out,...(unchanged?{unchanged}:{}),...(out.rejected?{rejected_by:rejectedBy}:{}),...(Object.keys(actions).length?{actions}:{})});
  const parsed=parseOwnerActions(list);
  if(parsed.why){reject(parsed.why);return done()}
  if(!state||typeof state!=='object'){reject('vault_closed',parsed.list.length);return done()}
  const items=parsed.list.slice(0,MAX_OWNER_ACTIONS);reject('too_many',parsed.list.length-items.length);
  const t=typeof now==='function'?now():now,at=new Date(t??Date.now()).toISOString(),ours=siteSet(sites);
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
      if(a==='pause_site'){if(own(state.paused_sites,d))return ok(a,false);(state.paused_sites??={})[d]=at;return ok(a,true)}
      if(!own(state.paused_sites,d))return ok(a,false);delete state.paused_sites[d];return ok(a,true);
    }
    if(!PROSPECT_ACTIONS.has(a)){reject('unknown_action');return}
    if(typeof x.id!=='string'||!own(state.prospects,x.id)||!state.prospects[x.id]||typeof state.prospects[x.id]!=='object'){reject('unknown_id');return}
    const p=state.prospects[x.id];
    if(a==='decided'){
      let changed=false;
      if(!p.owner_decided_at){p.owner_decided_at=at;p.owner_decision='dashboard';changed=true}
      if(p.awaiting_us!==false){p.awaiting_us=false;changed=true}
      return ok(a,changed);
    }
    if(a==='skip'){
      const d=String(p.domain||'').toLowerCase();if(!d){reject('not_applicable');return}
      let changed=false;
      if(!own(state.owner_skipped,d)){(state.owner_skipped??={})[d]=at;changed=true}
      if(p.status!=='owner_skipped'&&!KEEP_STATUS.has(p.status)){p.skipped_from=p.status;p.status='owner_skipped';p.owner_skipped_at=at;changed=true}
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
    if(!['their_link_live','accepted'].includes(p.exchange?.status)){reject('not_applicable');return}
    if(p.exchange.verify_now===true)return ok(a,false);
    p.exchange.verify_now=true;return ok(a,true);
  });
  return done();
}
/** Our paused site domains (public: they are our own sites), only those still in the portfolio. */
export function pausedSites(state,{sites=SITES}={}){
  const ours=siteSet(sites);return Object.keys(state?.paused_sites||{}).filter(d=>ours.has(d)).sort();
}

/**
 * Module worker (DASH-P5): fetches /data/vault.json, opens it with the key it is sent ({base}, a non-extractable CryptoKey, only
 * ever by postMessage) and posts back only what the page shows: {prospects, owner_skipped, backlinks, ga4, sealed_at}, so
 * decoding, gunzip and JSON.parse of the vault never run on the page's main thread. It keeps nothing: one message, one answer,
 * then the page terminates it. The page loads openView from here when no module worker starts, so both paths project alike.
 */
import {fetchBox,openVault} from './vault-open.js';
/** The ledger fields the Backlinks panel reads (v8 BL-8); never the ETag, the change log or the re-check schedule. */
const BL_FIELDS=['source_url','source_domain','target_url','current_target','site','anchor','rel','nofollow','sponsored','ugc','placement','origin','prospect_id','first_seen','last_seen',
  'last_checked','http_status','final_url','canonical','canonical_matches','noindex','page_nofollow','state','missing_since','missing_reason','lost_at','lost_reason','recovered_at',
  'unverifiable_reason','fail_streak','flags','target_issue','target_status','target_final_url','target_checked_at','seeded'];
const obj=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
/** state.backlinks ({key: entry}) as a list of entries with only those fields; null when the vault has no ledger (an older vault). */
export const projectBacklinks=L=>obj(L)?Object.values(L).filter(obj).map(e=>Object.fromEntries(BL_FIELDS.filter(k=>k in e).map(k=>[k,e[k]]))):null;
/** Draft-only partnership proposals (partnership.mjs), newest first, only the fields the panel shows; null for an older vault. */
const PS_FIELDS=['id','site','domain','page_url','asset_url','offer_type','evidence','score','arm','status','channel','draft','created_at','sent_at','withdrawn_reason','owner_approval','approved_at','rejected_at'];
export const projectPartnerships=L=>obj(L)?Object.values(L).filter(obj).map(e=>Object.fromEntries(PS_FIELDS.filter(k=>k in e).map(k=>[k,e[k]])))
  .sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))):null;
/** Restoration proposals (restoration.mjs): open ones first, most valuable first; only the fields the panel shows; null for an older vault. */
const RS_FIELDS=['id','side','cause','issue','confirmed','evidence','site','target_url','final_url','links','referring_domains','followed_editorial_domains','sources','anchors','replacement','redirect','patch','action',
  'domain','source_url','moved_to','targets','origin','followed','lost_at','no_draft_reason','draft','priority','status','created_at','resolved_at','resolved_by','owner_applied_at','verify_now','validation','dismissed_at'];
export const projectRestorations=L=>obj(L)?Object.values(L).filter(obj).map(e=>Object.fromEntries(RS_FIELDS.filter(k=>k in e).map(k=>[k,e[k]])))
  .sort((a,b)=>(a.status==='proposed'?0:1)-(b.status==='proposed'?0:1)||(Number(b.priority)||0)-(Number(a.priority)||0)):null;
/** GA4 revenue per own site (GA-3), for the unlocked view only: {domain: {revenue: 'observed'|'restricted', revenue_28d?, to}}. */
export function projectGa4(g){
  if(!obj(g?.by_site))return null;const out={};
  for(const [d,x] of Object.entries(g.by_site)){if(!obj(x)||x.tracking!==true||!['observed','restricted'].includes(x.revenue))continue;
    out[d]={revenue:x.revenue,...(x.revenue==='observed'&&Number.isFinite(x.revenue_28d)?{revenue_28d:x.revenue_28d}:{}),...(typeof x.to==='string'?{to:x.to}:{})}}
  return out;
}
/**
 * Fetch and open the vault with `key` ({base}). {box:true, ok:true, sealed_at, prospects (an array), owner_skipped, backlinks,
 * ga4}; {box:true, same:true, sealed_at} when the file is the one already open (`skipSealed`); {box:true, ok:false, sealed_at}
 * when it does not open; {box:false} when there is no file. Never an error, never the key.
 */
export async function loadView({key,skipSealed='',fetchImpl,expectedSha256=''}={}){return openView(await fetchBox(fetchImpl,{expectedSha256}),key,skipSealed)}
/** The same, for a vault file already fetched (`box`, or null when there is none): the page's fallback fetches it itself. */
export async function openView(box,key,skipSealed=''){
  if(!box)return {box:false};
  const sealed_at=box.sealed_at||'';
  if(skipSealed&&sealed_at===skipSealed)return {box:true,same:true,sealed_at};
  try{const v=await openVault(box,key);
    return {box:true,ok:true,sealed_at,prospects:Object.values(v?.prospects||{}),owner_skipped:v?.owner_skipped||null,backlinks:projectBacklinks(v?.backlinks),ga4:projectGa4(v?.ga4),partnerships:projectPartnerships(v?.partnerships),restorations:projectRestorations(v?.restorations)}}
  catch{return {box:true,ok:false,sealed_at}}
}
export const handle=(data,{fetchImpl}={})=>loadView({key:data?.key,skipSealed:data?.skipSealed||'',expectedSha256:data?.expectedSha256||'',fetchImpl}).catch(()=>({box:false}));
if(typeof WorkerGlobalScope!=='undefined'&&globalThis instanceof WorkerGlobalScope)globalThis.onmessage=async e=>globalThis.postMessage(await handle(e.data));

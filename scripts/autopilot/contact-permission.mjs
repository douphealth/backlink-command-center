/** Private, purpose-limited owner attestations. A published address or a mailbox check is not permission.
 * The public action contains only a keyed token for a scope; the actual evidence stays in the sealed prospect.
 */
import {createHash} from 'node:crypto';
import {normUrl,rootDomain,hostOf,sameSite} from './util.mjs';
/** 'strict' requires a recorded owner attestation per recipient; anything else (default) is 'editorial'. */
export const contactPermissionMode=(env=process.env)=>String(env?.CONTACT_PERMISSION||'').trim().toLowerCase()==='strict'?'strict':'editorial';
const DAY=864e5,TTL=30*DAY,ms=s=>Date.parse(s||'');
export function contactScope(p,{email=p?.email,source=p?.email_source}={}){
 const e=String(email||'').trim().toLowerCase(),domain=rootDomain(p?.domain),page=normUrl(p?.page_url||''),src=normUrl(source||''),asset=normUrl(p?.asset_url||''),site=rootDomain(p?.site);
 if(!p?.id||!domain||!site||!e||!/^\S+@[^\s@]+\.[a-z]{2,}$/i.test(e)||!page||!src||!asset||rootDomain(hostOf(src))!==domain||rootDomain(hostOf(page))!==domain||!sameSite(hostOf(asset),site))return '';
 return createHash('sha256').update(JSON.stringify([String(p.id),e,domain,page,src,asset])).digest('hex').slice(0,32);
}
export function permissionValid(p,{now=Date.now(),email=p?.email,source=p?.email_source}={}){
 const r=p?.contact_permission,scope=contactScope(p,{email,source});
 return !!scope&&r?.scope===scope&&r.basis==='owner_attested_editorial_permission'&&!r.revoked_at&&Number.isFinite(ms(r.approved_at))&&ms(r.approved_at)<=now&&ms(r.expires_at)>now&&ms(r.expires_at)<=ms(r.approved_at)+TTL;
}
export function setContactPermission(p,action,{at=Date.now(),now=Date.now()}={}){
 const scope=contactScope(p),when=Number(at),r=p?.contact_permission;
 if(!scope||!Number.isFinite(when)||when>now||now-when>TTL||!['permit_contact','revoke_contact'].includes(action))return {ok:false,reason:'permission_scope_stale'};
 if(r&&ms(r.changed_at)>when)return {ok:false,reason:'superseded'};
 if(r&&ms(r.changed_at)===when)return {ok:true,changed:false};
 const stamp=new Date(when).toISOString();
 if(action==='revoke_contact'){
  p.contact_permission={...(r||{}),scope,changed_at:stamp,revoked_at:stamp};delete p.recipient_proof;return {ok:true,changed:true};
 }
 if(permissionValid(p,{now}))return {ok:true,changed:false};
 p.contact_permission={scope,basis:'owner_attested_editorial_permission',approved_at:stamp,changed_at:stamp,expires_at:new Date(when+TTL).toISOString()};
 if(p.contact_quality?.detail==='recipient_permission_required')delete p.contact_quality;
 return {ok:true,changed:true};
}
export function permissionCounts(state,{now=Date.now(),eligible=()=>true}={}){
 let reviewed=0,approved=0,held=0;
 for(const p of Object.values(state?.prospects||{})){
  if(!['ready','drafted','sent','followed_up','replied','positive'].includes(p?.status)||!contactScope(p)||!eligible(p))continue;
  reviewed++;if(permissionValid(p,{now}))approved++;else held++;
 }
 return {reviewed,approved,held};
}
export function stampPermissionScopes(state){for(const p of Object.values(state?.prospects||{})){const scope=contactScope(p);if(scope)p.permission_scope=scope;else if(p)delete p.permission_scope}}

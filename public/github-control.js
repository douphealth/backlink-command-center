/**
 * Dashboard control of the Autopilot workflow through the GitHub REST API.
 * Needs a fine-grained token for this repository with Actions + Secrets
 * (read & write) only. Secret values are encrypted in the browser with the
 * repository's public key before upload; GitHub can't return them.
 */
import {sealedBox,toB64,fromB64} from './sealed-box.js';

export const REPO='douphealth/backlink-command-center';
const WORKFLOW='autopilot.yml';
const API='https://api.github.com';
const TOKEN_KEY='linkforge-github-token';
export const SETTINGS_SECRET='LINKFORGE_SETTINGS';
export const TOKEN_URL='https://github.com/settings/personal-access-tokens/new?'+new URLSearchParams({
  name:'LinkForge Autopilot control',description:'Run/Stop and connect credentials from the LinkForge dashboard',
  target_name:REPO.split('/')[0],expires_in:'366',actions:'write',secrets:'write'});

// localStorage when the browser allows it; otherwise this tab's memory only.
let memoryToken='';
export const token={
  persistent:true,
  get(){try{return localStorage.getItem(TOKEN_KEY)||memoryToken}catch{return memoryToken}},
  set(v){memoryToken=v||'';
    try{v?localStorage.setItem(TOKEN_KEY,v):localStorage.removeItem(TOKEN_KEY);this.persistent=!v||localStorage.getItem(TOKEN_KEY)===v}
    catch{this.persistent=!v}},
};

async function gh(path,{method='GET',body,auth=true}={}){
  const t=token.get();
  let res;
  try{res=await fetch(API+path,{method,headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
    ...(auth&&t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'})}
  catch{const e=Error("Couldn't reach GitHub (connection dropped, or a browser extension is blocking api.github.com). Nothing was changed; please try again.");e.status=0;throw e}
  if(res.status===204)return {};
  const data=await res.json().catch(()=>({}));
  if(!res.ok){const limited=res.headers.get('x-ratelimit-remaining')==='0';
    const e=Error(limited?'GitHub rate limit reached — add your control token to lift it.':res.status===401?'GitHub rejected the token (expired or mistyped).':res.status===403||res.status===404?'The token is missing a permission for this repository (needs Actions and Secrets: read & write).':data.message||`GitHub error ${res.status}`);
    // The dashboard backs off until the limit resets instead of asking again (its status comes from the published summary anyway).
    e.status=res.status;e.rateLimited=limited;e.reset=limited?(Number(res.headers.get('x-ratelimit-reset'))*1000||Date.now()+15*60e3):0;throw e}
  return data;
}

/** Workflow state + latest run. Works without a token (public repo), with rate limits. */
export async function status(){
  // Read-only on a public repo: fall back to anonymous if the saved token is rejected.
  const read=path=>gh(path).catch(e=>e.status===401?gh(path,{auth:false}):Promise.reject(e));
  const [wf,runs]=await Promise.all([read(`/repos/${REPO}/actions/workflows/${WORKFLOW}`),read(`/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=1`)]);
  const r=runs.workflow_runs?.[0]||null;
  return {enabled:wf.state==='active',state:wf.state,
    run:r&&{status:r.status,conclusion:r.conclusion,url:r.html_url,started:r.run_started_at||r.created_at,event:r.event,id:r.id},
    running:!!r&&['queued','in_progress','waiting','pending','requested'].includes(r.status)};
}
export async function run(){
  const s=await status().catch(()=>null);
  if(!s?.enabled)await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/enable`,{method:'PUT'});
  await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,{method:'POST',body:{ref:'main'}});
}
/**
 * Remote control: start a cycle that first applies the owner's actions (scripts/autopilot/owner-actions.mjs).
 * `list`: up to 50 of {id:<prospect id>,a:'decided'|'skip'|'form_sent'|'form_skip'|'link_placed'} or
 * {site:<one of our domains>,a:'pause_site'|'resume_site'}. The input is public in the Actions UI, so only those two
 * fields are sent: opaque prospect ids and our own domains, never an address, a publisher or a name.
 * Actions are idempotent, so sending a list again (say the run was cancelled while it waited) is safe.
 * Resolves to {count, at}: the cycle that applied them publishes summary.owner_actions with a later `at`.
 */
export const OWNER_ACTIONS=new Set(['decided','skip','form_sent','form_skip','link_placed']),SITE_ACTIONS=new Set(['pause_site','resume_site']);
export function ownerActionList(list){
  if(!Array.isArray(list)||!list.length)throw Error('Nothing to send: choose at least one action.');
  const out=[],seen=new Set();
  for(const x of list){
    const a=String(x?.a||'');let item;
    if(OWNER_ACTIONS.has(a)&&/^[a-z0-9_-]{1,40}$/i.test(String(x?.id??'')))item={id:String(x.id),a};
    else if(SITE_ACTIONS.has(a)&&/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(String(x?.site??'')))item={site:String(x.site),a};
    else throw Error('One of the actions is not one Autopilot knows; nothing was sent.');
    const k=JSON.stringify(item);if(!seen.has(k)){seen.add(k);out.push(item)}
  }
  if(out.length>50)throw Error('At most 50 actions at a time; nothing was sent.');
  return out;
}
export async function ownerActions(list){
  const items=ownerActionList(list),at=new Date().toISOString();
  const s=await status().catch(()=>null);
  if(!s?.enabled)await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/enable`,{method:'PUT'});
  await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,{method:'POST',body:{ref:'main',inputs:{owner_actions:JSON.stringify(items)}}});
  return {count:items.length,at};
}
/** Stops the schedule and cancels anything queued or running. */
export async function stop(){
  await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/disable`,{method:'PUT'});
  for(const st of ['in_progress','queued']){
    const runs=await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?status=${st}&per_page=10`);
    for(const r of runs.workflow_runs||[])await gh(`/repos/${REPO}/actions/runs/${r.id}/cancel`,{method:'POST'}).catch(()=>{});
  }
}
/**
 * Check what the saved token can actually do, permission by permission, so the
 * dashboard can say exactly what to fix instead of failing silently.
 * Fine-grained tokens default to "Public repositories (read-only)", which
 * silently ignores the Actions/Secrets permissions.
 */
export async function diagnose({probeActions=false}={}){
  const out={valid:false,login:null,error:'',actions:null,secrets:null,secretNames:new Set()};
  try{out.login=(await gh('/user')).login;out.valid=true}catch(e){out.error=e.message;return out}
  const [s,wf]=await Promise.all([gh(`/repos/${REPO}/actions/secrets?per_page=100`).catch(()=>null),gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}`).catch(()=>null)]);
  out.secrets=!!s;
  if(s){out.secretNames=new Set((s.secrets||[]).map(x=>x.name));out.secretUpdated=Object.fromEntries((s.secrets||[]).map(x=>[x.name,x.updated_at||'']))}
  // Actions: write can only be tested by writing. Re-enabling an active workflow is harmless but
  // re-registers it with GitHub (which can disturb its schedule), so probe only when the token is
  // saved or re-checked, and remember the answer for that token.
  const key='linkforge-actions-ok:'+token.get().slice(-10);
  if(probeActions&&wf?.state==='active'){
    out.actions=await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/enable`,{method:'PUT'}).then(()=>true,()=>false);
    try{localStorage.setItem(key,String(out.actions))}catch{}
  }else{try{const v=localStorage.getItem(key);out.actions=v==null?null:v==='true'}catch{}}
  return out;
}
export const diagnosisOk=d=>!!d&&d.valid&&d.secrets&&d.actions!==false;

let publicKey=null;
export async function setSecret(name,value){
  publicKey??=await gh(`/repos/${REPO}/actions/secrets/public-key`);
  const sealed=sealedBox(new TextEncoder().encode(value),fromB64(publicKey.key));
  await gh(`/repos/${REPO}/actions/secrets/${name}`,{method:'PUT',body:{encrypted_value:toB64(sealed),key_id:publicKey.key_id}});
}

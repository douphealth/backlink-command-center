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
  if(!res.ok){const limited=res.headers.get('x-ratelimit-remaining')==='0'||res.status===429,reset=limited?(Number(res.headers.get('x-ratelimit-reset'))*1000||Date.now()+15*60e3):0;
    // With a token, a limit is GitHub's hourly allowance for that token: the token itself is fine, so the message never asks for one.
    const until=limited?new Date(reset).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'';
    const e=Error(limited?(auth&&t?`GitHub is limiting requests from this token until ${until}; your token is fine. Try again then.`:'GitHub rate limit reached — add your control token to lift it.')
      :res.status===401?'GitHub rejected the token (expired or mistyped).':res.status===403||res.status===404?'The token is missing a permission for this repository (needs Actions and Secrets: read & write).':data.message||`GitHub error ${res.status}`);
    // The dashboard backs off until the limit resets instead of asking again (its status comes from the published summary anyway).
    e.status=res.status;e.rateLimited=limited;e.reset=reset;throw e}
  return data;
}

/**
 * Workflow state + latest run. Works without a token (public repo), with rate limits. The newest few runs are read, and the
 * newest run in progress: a run is `running` while any of them has not finished, not only the newest (newer runs Stop
 * cancelled, cron slots and one-tap dispatches that replaced each other, must not hide an older cycle that is still sending,
 * however many there are: R5C-3, R6C-2); `run` is then the live one, else the newest.
 */
export async function status(){
  // Read-only on a public repo: fall back to anonymous if the saved token is rejected.
  const read=path=>gh(path).catch(e=>e.status===401?gh(path,{auth:false}):Promise.reject(e));
  const runsOf=q=>read(`/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?${q}`);
  const [wf,runs,busy]=await Promise.all([read(`/repos/${REPO}/actions/workflows/${WORKFLOW}`),runsOf('per_page=5'),runsOf('status=in_progress&per_page=1')]);
  const list=[...(runs.workflow_runs||[]),...(busy.workflow_runs||[])].filter(Boolean),live=list.find(x=>LIVE_RUN_STATUSES.includes(x.status)),r=live||list[0]||null;
  return {enabled:wf.state==='active',state:wf.state,
    run:r&&{status:r.status,conclusion:r.conclusion,url:r.html_url,started:r.run_started_at||r.created_at,updated:r.updated_at||null,event:r.event,id:r.id},
    running:!!live};
}
/**
 * Starts a cycle. Only ▶ Run passes `enable` (the owner's explicit choice): it switches the schedule back on (Stop turned it
 * off). Every other caller (saving a setting, a new vault key, the catch-up run) only starts a cycle while Autopilot is on:
 * stopped, or its state unknown, nothing is dispatched and the error says so (`stopped` / `unknown`), so saving something
 * never undoes ■ Stop. `pending`: owner actions this device kept while Autopilot was stopped (or could not send): they travel
 * with this run (see ownerActions). Resolves to {count, digest}.
 */
export async function run({pending=null,key='',enable=false}={}){
  const s=await status().catch(()=>null);
  if(!enable&&!s)throw Object.assign(Error("Couldn't check whether Autopilot is stopped, so no run was started."),{unknown:true});
  if(!enable&&!s.enabled)throw Object.assign(Error('Autopilot is stopped, so no run was started: press ▶ Run to start it again.'),{stopped:true});
  const p=Array.isArray(pending)&&pending.length?await ownerActionPayload(pending,{key,skipLocked:true}):null;
  if(!s?.enabled)await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/enable`,{method:'PUT'});
  await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,{method:'POST',body:{ref:'main',...(p?.items.length?{inputs:{owner_actions:p.input}}:{})}});
  return p?.items.length?{count:p.items.length,digest:p.digest,sent:p.sent}:{count:0};
}
/**
 * Remote control: start a cycle that first applies the owner's actions (scripts/autopilot/owner-actions.mjs).
 * `list`: up to 50 of {id:<prospect id>,a:'decided'|'skip'|'form_sent'|'form_skip'|'link_placed',at?,seen?} or
 * {site:<one of our domains>,a:'pause_site'|'resume_site',at?} (`at`: when the owner tapped; `seen`, a "decided" only: the
 * generated_at of the published data the dashboard showed, so a reply published after it is never settled). The input is public in the
 * Actions UI and the run log, and a prospect id is not opaque (an unsalted hash of our site and the publisher's page, which
 * anyone can recompute from a backlink list), so a prospect is sent as a token keyed with the vault key (`key`, the
 * LINKFORGE_DATA_KEY this browser unlocked the vault with): only the run, which holds the same key, maps it back. Our own
 * domains (public anyway) and the action names go as they are; never an address, a publisher or a name.
 * Never switches a stopped Autopilot back on: with the schedule stopped (■ Stop), or its state unknown, nothing is dispatched
 * and the error says so (`stopped` / `unknown`); the actions stay with the caller and go out with the next ▶ Run.
 * Resolves to {count, at, digest}: the cycle that applies them publishes summary.owner_actions.recent with that digest.
 */
export const OWNER_ACTIONS=new Set(['decided','skip','form_sent','form_skip','link_placed']),SITE_ACTIONS=new Set(['pause_site','resume_site']);
export function ownerActionList(list){
  if(!Array.isArray(list)||!list.length)throw Error('Nothing to send: choose at least one action.');
  const out=[],seen=new Set();
  for(const x of list){
    const a=String(x?.a||''),t=Date.parse(typeof x?.at==='string'?x.at:''),when=Number.isFinite(t)?{at:new Date(t).toISOString()}:{};let item;
    const v=Date.parse(typeof x?.seen==='string'?x.seen:''),shown=a==='decided'&&Number.isFinite(v)?{seen:new Date(v).toISOString()}:{};
    if(OWNER_ACTIONS.has(a)&&/^[a-z0-9_-]{1,40}$/i.test(String(x?.id??'')))item={id:String(x.id),a,...when,...shown};
    else if(SITE_ACTIONS.has(a)&&/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(String(x?.site??'')))item={site:String(x.site),a,...when};
    else throw Error('One of the actions is not one Autopilot knows; nothing was sent.');
    const k=JSON.stringify(item);if(!seen.has(k)){seen.add(k);out.push(item)}
  }
  if(out.length>50)throw Error('At most 50 actions at a time; nothing was sent.');
  return out;
}
const hex=buf=>[...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');
/** The keyed token for a prospect id: HMAC-SHA256(vault key, 'linkforge-owner-action|'+id), first 16 hex (owner-actions.mjs). */
export async function ownerToken(key,id){
  const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(String(key)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode('linkforge-owner-action|'+String(id)))).slice(0,16);
}
/** The digest a run publishes for the input it applied (owner-actions.mjs ownerInputDigest). */
export async function inputDigest(input){
  const k=await crypto.subtle.importKey('raw',new TextEncoder().encode('linkforge-owner-input'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode(String(input??'').trim()))).slice(0,16);
}
/**
 * The public input for a list: {items, input, digest, sent} (`sent`: the list items that went, in order). A prospect action
 * needs the vault key; without one it throws, or with `skipLocked` it is left out (it stays with the caller).
 */
export async function ownerActionPayload(list,{key='',skipLocked=false}={}){
  const out=[],sent=[];
  for(const x of ownerActionList(list)){
    if(x.site){out.push(x);sent.push(x);continue}
    if(!key){if(skipLocked)continue;throw Error('Unlock the vault on this device to send a prospect action; nothing was sent.')}
    out.push({t:await ownerToken(key,x.id),a:x.a,...(x.at?{at:x.at}:{}),...(x.seen?{seen:x.seen}:{})});sent.push(x);
  }
  const input=JSON.stringify(out);
  return {items:out,input,digest:await inputDigest(input),sent};
}
export async function ownerActions(list,{key=''}={}){
  const p=await ownerActionPayload(list,{key}),at=new Date().toISOString();
  const s=await status().catch(()=>null);
  if(!s)throw Object.assign(Error("Couldn't check whether Autopilot is stopped, so nothing was sent. It stays queued here: press Send now in a moment."),{unknown:true});
  if(!s.enabled)throw Object.assign(Error('Autopilot is stopped, so nothing was sent: your actions are kept on this device and applied when you press ▶ Run on this device.'),{stopped:true});
  await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`,{method:'POST',body:{ref:'main',inputs:{owner_actions:p.input}}});
  return {count:p.items.length,at,digest:p.digest};
}
/** Every status GitHub gives a run that has not finished. 'pending': waiting in the workflow's concurrency group. */
export const LIVE_RUN_STATUSES=['in_progress','queued','pending','waiting','requested'];
/**
 * Stops the schedule and cancels every run that has not finished. Disabling the workflow does not stop runs GitHub already
 * created: a run waiting in the concurrency group ('pending', e.g. a one-tap action dispatched during a cycle) starts as soon
 * as the running cycle is cancelled. So every live status is listed and cancelled, then once more after `settle` ms (a pending
 * run can turn queued or in_progress while the first cancels take effect). The workflow's "Is a cycle due?" step is the second
 * guard: a run that starts while the workflow is not active does nothing.
 * A cancel GitHub did not accept (a server error, a dropped connection, a rate limit; 409 means it had already finished) is
 * remembered: if that run is still live after the second sweep, this throws, so the owner is never told Autopilot stopped
 * while a cycle may still be sending (R5C-3). So does a status GitHub did not list in the second sweep: a run in it was
 * never seen, so never cancelled (R6C-3). Every error thrown after the disable carries `scheduleOff: true`.
 */
export async function stop({settle=1500}={}){
  await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/disable`,{method:'PUT'});
  let listed=0,failed=null,unlisted=new Map();const refused=new Map();
  const list=async st=>{try{const runs=await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?status=${st}&per_page=30`);listed++;return runs.workflow_runs||[]}catch(e){failed??=e;return null}};
  const sweep=async()=>{
    unlisted=new Map();
    for(const st of LIVE_RUN_STATUSES){
      const runs=await list(st);if(!runs){unlisted.set(st,failed);continue}
      for(const r of runs)if(r?.id&&r.status!=='completed')
        await gh(`/repos/${REPO}/actions/runs/${r.id}/cancel`,{method:'POST'}).then(()=>refused.delete(r.id),e=>{if(e.status===409)refused.delete(r.id);else refused.set(r.id,e)});
    }
  };
  await sweep();
  if(settle>0)await new Promise(r=>setTimeout(r,settle));
  await sweep();
  const off=(msg,e)=>Object.assign(Error(msg),{status:e?.status,scheduleOff:true});
  // The schedule is off either way; say so if GitHub never listed the runs to cancel.
  if(!listed&&failed)throw off(`Autopilot's schedule is stopped, but GitHub did not list the runs to cancel (${failed.message}). Press Stop again in a moment.`,failed);
  // A status the last sweep could not list may hold a run that is still sending: it was never cancelled.
  if(unlisted.size)throw off(`The schedule is stopped, but GitHub did not list the runs that are ${[...unlisted.keys()].map(x=>x.replaceAll('_',' ')).join(' or ')}, so one may still be sending: press Stop again.`,[...unlisted.values()][0]);
  if(refused.size){
    // Is a run whose cancel GitHub refused still live? A listing that fails here cannot say no, so it counts as live.
    const live=new Set();let unknown=false;
    for(const st of LIVE_RUN_STATUSES){const runs=await list(st);if(!runs)unknown=true;else for(const r of runs)if(r?.id&&r.status!=='completed')live.add(r.id)}
    const still=[...refused.keys()].filter(id=>unknown||live.has(id));
    if(still.length)throw off(`The schedule is stopped, but run #${still.join(', #')} could not be cancelled and may still be sending: press Stop again.`,refused.get(still[0]));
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
  // Only GitHub's 401 says the token is bad. A rate limit, a dropped connection or a server error says nothing about it: the
  // diagnosis is `unknown` (the dashboard keeps its last good one and never asks for a new token over it).
  try{out.login=(await gh('/user')).login;out.valid=true}
  catch(e){out.error=e.message;if(e.status!==401){out.unknown=true;out.rateLimited=!!e.rateLimited;out.reset=e.reset||0}return out}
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

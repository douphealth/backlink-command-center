/**
 * Dashboard control of the Autopilot workflow through the GitHub REST API.
 * Needs a fine-grained token for this repository with Actions + Secrets
 * (read & write) only. Secret values are encrypted in the browser with the
 * repository's public key before upload; GitHub can't return them.
 */
import {idbBackend} from './keystore.js';
import {sealedBox,toB64,fromB64} from './sealed-box.js';

export const REPO='douphealth/backlink-command-center';
const WORKFLOW='autopilot.yml';
const API='https://api.github.com';
const TOKEN_KEY='linkforge-github-token';
export const SETTINGS_SECRET='LINKFORGE_SETTINGS';
export const TOKEN_URL='https://github.com/settings/personal-access-tokens/new?'+new URLSearchParams({
  name:'LinkForge Autopilot control',description:'Run/Stop and connect credentials from the LinkForge dashboard',
  target_name:REPO.split('/')[0],expires_in:'366',actions:'write',secrets:'write'});

// Independently scoped to this origin and profile. Only the GitHub client
// receives the decrypted value. Other tabs receive an invalidation, never a token.
const CONTROL_DB='linkforge-control-v1';
const legacy={
  get(){try{return localStorage.getItem(TOKEN_KEY)||''}catch{return ''}},
  remove(){localStorage.removeItem(TOKEN_KEY)}
};
export function controlSession({store,old=legacy,notify=()=>{}}){
  let current='',chain=Promise.resolve(),temporary=false;
  const serial=fn=>{
    const task=chain.then(fn);
    chain=task.catch(()=>{});
    return task;
  };
  async function unseal(record){
    if(!record)return '';
    const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv},record.key,record.data);
    return new TextDecoder().decode(data);
  }
  async function persist(value){
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(value));
    await store.put({iv,key,data});
    if(await unseal(await store.get())!==value)throw Error('Control connection did not persist.');
  }
  const session={
    persistent:false,
    get:()=>current,
    restore:()=>serial(async()=>{
      if(temporary)return;
      const previous=old.get();
      try{
        if(previous){
          current=previous;
          // A legacy connection must survive private mode, quota and upgrade errors.
          if(store){
            await persist(previous);
            if(old.get()===previous)old.remove();
          }
        }else current=store?await unseal(await store.get()):'';
        session.persistent=!!current;
      }catch{
        current=previous;
        session.persistent=!!previous;
      }
    }),
    set(value){
      current=value||'';temporary=!!value;session.persistent=false;
      return serial(async()=>{
        if(!value){
          let failed=false;
          try{if(old.get())old.remove()}catch{failed=true}
          try{await store?.delete()}catch{failed=true}
          notify();
          if(failed)throw Error('Could not clear this browser. Clear site data or revoke the token on GitHub.');
          return;
        }
        try{
          if(!store)return;
          await persist(value);
          if(old.get())old.remove();
          if(current===value){session.persistent=true;temporary=false}
          notify();
        }catch{
          // An unsavable replacement must never silently revert to a prior account.
          try{await store?.delete()}catch{}
          try{if(old.get())old.remove()}catch{}
          notify();
        }
      });
    },
    invalidate(){current='';temporary=false;session.persistent=false}
  };
  return session;
}
function deviceStore(){
  try{return idbBackend(globalThis.indexedDB,CONTROL_DB)}catch{return null}
}
let changes;
try{if(typeof window!=='undefined'&&typeof window.BroadcastChannel==='function')changes=new window.BroadcastChannel(CONTROL_DB)}catch{}
export const token=controlSession({store:deviceStore(),notify:()=>changes?.postMessage('changed')});
if(changes)changes.onmessage=()=>{token.invalidate();void token.restore()};
// The dashboard and Google Connect import this module. Neither should decide
// whether to prompt before the device has finished checking its saved session.
await token.restore();

async function gh(path,{method='GET',body,auth=true}={}){
  const t=token.get();
  let res;
  try{res=await fetch(API+path,{method,headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
    ...(auth&&t?{Authorization:'Bearer '+t}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store',signal:AbortSignal.timeout(20000)})}
  catch{const e=Error("Couldn't reach GitHub (connection dropped, or a browser extension is blocking api.github.com). The response was lost. Check the latest status before retrying.");e.status=0;throw e}
  if(res.status===204)return {};
  const data=await res.json().catch(()=>({}));
  if(!res.ok){
    // GitHub's limits: the hourly allowance (x-ratelimit-remaining 0), a 429, and the secondary limits, a 403 or 429 whose message
    // names a rate limit (their retry-after header is not readable from a page). None of them says anything about the token.
    const msg=String(data?.message||''),secondary=(res.status===403||res.status===429)&&/rate limit/i.test(msg)&&res.headers.get('x-ratelimit-remaining')!=='0';
    const limited=res.headers.get('x-ratelimit-remaining')==='0'||res.status===429||secondary;
    const reset=!limited?0:secondary?Date.now()+60e3:Number(res.headers.get('x-ratelimit-reset'))*1000||Date.now()+15*60e3;
    // Only a 401 (the token rejected) and a 403/404 that GitHub words as an access refusal say the token lacks something. Any
    // other answer (a server error, an unexpected refusal) is GitHub's own message, and never blames the token (DASH-2).
    const permission=!limited&&(res.status===403||res.status===404)&&/Resource not accessible|Not Found/i.test(msg);
    // With a token, a limit is GitHub's hourly allowance for that token: the token itself is fine, so the message never asks for one.
    const until=limited?new Date(reset).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'';
    const e=Error(limited?(auth&&t?`GitHub is limiting requests from this token until ${until}; your token is fine. Try again then.`:'GitHub rate limit reached — add your control token to lift it.')
      :res.status===401?'GitHub rejected the token (expired or mistyped).':permission?'The token is missing a permission for this repository (needs Actions and Secrets: read & write).'
      :res.status>=500?`GitHub answered with a server error (${res.status}). Please try again in a minute.`:msg||`GitHub error ${res.status}`);
    // The dashboard backs off until the limit resets instead of asking again (its status comes from the published summary anyway).
    e.status=res.status;e.rateLimited=limited;e.reset=reset;e.permission=permission;throw e}
  return data;
}

/**
 * Workflow state + latest run. Works without a token (public repo), with rate limits. The newest few runs are read, and the
 * newest run in progress: a run is `running` while any of them has not finished, not only the newest (newer runs Stop
 * cancelled, cron slots and one-tap dispatches that replaced each other, must not hide an older cycle that is still sending,
 * however many there are: R5C-3, R6C-2); `run` is then the live one, else the newest.
 */
/** GitHub's REST API with this device's control token (vault-recovery.js): the same errors as every other call here. */
export const api=(path,opts)=>gh(path,opts);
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
// Only a deliberate Run repairs a disabled send-window scheduler. It chains from
// completion on main, so dispatching a second waker here would be redundant.
async function ensureScheduler(){
  const url='/repos/'+REPO+'/actions/workflows/autopilot-waker.yml';
  try{
    const wf=await gh(url);
    if(wf.state==='active')return '';
    if(['disabled_manually','disabled_inactivity'].includes(wf.state)){
      await gh(url+'/enable',{method:'PUT'});
      return '';
    }
  }catch{}
  return 'Could not confirm the send-window scheduler. The backup schedule remains available.';
}
let starting=null;
export function run(options={}){
  if(!options.enable)return startCycle(options);
  if(!starting)starting=startCycle(options).finally(()=>{starting=null});
  return starting;
}
async function startCycle({pending=null,key='',enable=false,postal=''}={}){
  const s=await status().catch(err=>{if(enable)throw err;return null});
  if(enable&&s?.enabled&&s.running&&!pending?.length&&!postal)return {count:0,alreadyRunning:true,scheduler:await ensureScheduler()};
  if(!enable&&!s)throw Object.assign(Error("Couldn't check whether Autopilot is stopped, so no run was started."),{unknown:true});
  if(!enable&&!s.enabled)throw Object.assign(Error('Autopilot is stopped, so no run was started: press ▶ Run to start it again.'),{stopped:true});
  const p=Array.isArray(pending)&&pending.length?await ownerActionPayload(pending,{key,skipLocked:true}):null;
  // A footer is a secret, never a public workflow input or a browser preference.
  if(enable&&postal){
    if(!s||s.enabled||s.running)throw Error('The schedule changed. Refresh before saving a sender address.');
    if(postal.trim().length<8||postal.length>300||/[\r\n\x00]/.test(postal))throw Error('Enter your complete mailing address on one line.');
    const secrets=await gh('/repos/'+REPO+'/actions/secrets?per_page=100');
    if(!Array.isArray(secrets.secrets)||secrets.total_count>secrets.secrets.length||secrets.secrets.some(x=>x.name==='SENDER_POSTAL_ADDRESS'))
      throw Error('Could not confirm that the address is missing. Check Settings before replacing it.');
    await setSecret('SENDER_POSTAL_ADDRESS',postal.trim());
  }
  const scheduler=enable?await ensureScheduler():'';
  const base='/repos/'+REPO+'/actions/workflows/'+WORKFLOW;
  if(!s.enabled)await gh(base+'/enable',{method:'PUT'});
  try{
    await gh(base+'/dispatches',{method:'POST',body:{ref:'main',...(p?.items.length?{inputs:{owner_actions:p.input}}:{})}});
  }catch(err){
    // A lost POST response is ambiguous. Never dispatch twice or undo a concurrent Stop.
    if(!s.enabled)err.message='Schedule enabled. Immediate run unconfirmed. '+err.message;
    throw err;
  }
  const result=p?.items.length?{count:p.items.length,digest:p.digest,sent:p.sent}:{count:0};
  return scheduler?{...result,scheduler}:result;
}
/**
 * Remote control: start a cycle that first applies the owner's actions (scripts/autopilot/owner-actions.mjs).
 * `list`: up to 50 of {id:<prospect id>,a:'decided'|'skip'|'form_sent'|'form_skip'|'link_placed',at?,seen?}, {id:<partnership
 * proposal id>,a:'partner_approve'|'partner_reject',at?}, {id:<restoration proposal id>,a:'restore_applied'|'restore_dismiss',at?} or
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
export const OWNER_ACTIONS=new Set(['decided','skip','form_sent','form_skip','link_placed','partner_approve','partner_reject','restore_applied','restore_dismiss','permit_contact','revoke_contact']),SITE_ACTIONS=new Set(['pause_site','resume_site']);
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
/**
 * The keyed token for a prospect id: HMAC-SHA256(vault key, 'linkforge-owner-action|'+id), first 16 hex (owner-actions.mjs).
 * `key`: the vault key's text, or the HMAC CryptoKey made from it (keystore.js; the same token, the text never needed).
 */
const isCryptoKey=k=>typeof k==='object'&&!!k&&k.type==='secret'&&k.algorithm?.name==='HMAC';
export async function ownerToken(key,id){
  const k=isCryptoKey(key)?key:await crypto.subtle.importKey('raw',new TextEncoder().encode(String(key)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode('linkforge-owner-action|'+String(id)))).slice(0,16);
}
/** The digest a run publishes for the input it applied (owner-actions.mjs ownerInputDigest). */
export async function inputDigest(input){
  const k=await crypto.subtle.importKey('raw',new TextEncoder().encode('linkforge-owner-input'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode(String(input??'').trim()))).slice(0,16);
}
/**
 * The public input for a list: {items, input, digest, sent, tokens} (`sent`: the list items that went, in order; `tokens`: a
 * Map of prospect id -> its keyed token). A prospect action needs the vault key, or (`tokens`, a Map) its token computed while
 * the vault was open; without either it throws, or with `skipLocked` it is left out (it stays with the caller).
 */
export async function ownerActionPayload(list,{key='',skipLocked=false,tokens=null}={}){
  const out=[],sent=[],tok=new Map();
  for(const x of ownerActionList(list)){
    if(x.site){out.push(x);sent.push(x);continue}
    const kept=tokens instanceof Map?String(tokens.get(x.id)||''):'',t=key?await ownerToken(key,x.id):/^[0-9a-f]{16}$/.test(kept)?kept:'';
    if(!t){if(skipLocked)continue;throw Error('Unlock the vault on this device to send a prospect action; nothing was sent.')}
    tok.set(x.id,t);out.push({t,a:x.a,...(x.at?{at:x.at}:{}),...(x.seen?{seen:x.seen}:{})});sent.push(x);
  }
  const input=JSON.stringify(out);
  return {items:out,input,digest:await inputDigest(input),sent,tokens:tok};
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
 * Only GitHub's own refusal counts (a 401; a 403/404 worded as an access refusal). A rate limit, a secondary limit, a server
 * error or a dropped connection says nothing about the token: that part stays unknown (null, `unknown: true`), and nothing is
 * remembered for it (DASH-2).
 */
export async function diagnose({probeActions=false}={}){
  const out={valid:false,login:null,error:'',actions:null,secrets:null,secretNames:new Set()};
  // Only GitHub's 401 says the token is bad. A rate limit, a dropped connection or a server error says nothing about it: the
  // diagnosis is `unknown` (the dashboard keeps its last good one and never asks for a new token over it).
  const unknown=e=>{out.unknown=true;out.error=e.message;out.rateLimited=out.rateLimited||!!e.rateLimited;out.reset=Math.max(out.reset||0,e.reset||0)};
  try{out.login=(await gh('/user')).login;out.valid=true}
  catch(e){out.error=e.message;if(e.status!==401)unknown(e);return out}
  try{const s=await gh(`/repos/${REPO}/actions/secrets?per_page=100`);out.secrets=true;
    out.secretNames=new Set((s.secrets||[]).map(x=>x.name));out.secretUpdated=Object.fromEntries((s.secrets||[]).map(x=>[x.name,x.updated_at||'']))}
  catch(e){if(e.permission)out.secrets=false;else unknown(e)}
  // Actions: write can only be tested by writing, so it is probed only when the token is saved or re-checked (never on a page
  // load), and the answer is remembered for that token. A verdict remembered by the older probe is trusted only when it was
  // true: a false one may have come from a GitHub blip.
  const tail=token.get().slice(-10),key=ACTIONS_OK+tail;
  try{const v=localStorage.getItem(key)??(localStorage.getItem(OLD_ACTIONS_OK+tail)==='true'?'true':null);out.actions=v==null?null:v==='true'}catch{}
  if(probeActions){const v=await probeActionsWrite();if(v!=null){out.actions=v;try{localStorage.setItem(key,String(v))}catch{}}}
  return out;
}
const ACTIONS_OK='linkforge-actions-ok2:',OLD_ACTIONS_OK='linkforge-actions-ok:';
/**
 * Can this token write Actions? Asked without changing anything: a cancel of a run that finished over an hour ago. GitHub
 * answers 409 (already completed) to a token that may write Actions and refuses one that may not (403). The old probe,
 * PUT /enable, wrote to the workflow itself: re-registered its schedule, and could undo a ■ Stop pressed elsewhere between its
 * read and its write. Resolves to true / false, or null when GitHub did not say (no such run, a limit, a server error).
 */
async function probeActionsWrite({now=Date.now()}={}){
  let runs;try{runs=(await gh(`/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?status=completed&per_page=10`)).workflow_runs||[]}catch{return null}
  const r=runs.find(x=>x?.id&&x.status==='completed'&&Date.parse(x.updated_at||x.run_started_at||x.created_at||'')<now-36e5);
  if(!r)return null;
  try{await gh(`/repos/${REPO}/actions/runs/${r.id}/cancel`,{method:'POST'});return true} // 202: it was not finished after all, and could be cancelled
  catch(e){return e.status===409?true:e.permission?false:null}
}
/** The token works for the dashboard: GitHub accepted it, and has not refused Secrets or Actions (unknown is not refused). */
export const diagnosisOk=d=>!!d&&d.valid&&d.secrets!==false&&d.actions!==false;

// TweetNaCl (32 KB) is needed only to save a secret, so it is loaded then, once (DASH-P3); a failed load is tried again next time.
let naclLoading=null;
const loadNacl=()=>globalThis.nacl?.box?Promise.resolve():naclLoading??=new Promise((res,rej)=>{
  const s=document.createElement('script');s.src='/vendor/nacl-fast.min.js';s.onload=()=>res();s.onerror=()=>{naclLoading=null;rej(Error('Encryption library failed to load'))};document.head.append(s)});
let publicKey=null;
export async function setSecret(name,value){
  await loadNacl().catch(()=>{}); // without it, sealedBox says 'Encryption library failed to load' and nothing is sent
  publicKey??=await gh(`/repos/${REPO}/actions/secrets/public-key`);
  const sealed=sealedBox(new TextEncoder().encode(value),fromB64(publicKey.key));
  await gh(`/repos/${REPO}/actions/secrets/${name}`,{method:'PUT',body:{encrypted_value:toB64(sealed),key_id:publicKey.key_id}});
}

// ---- Owner actions kept on GitHub until a run has applied them (DOA-1; scripts/autopilot/owner-actions.mjs) ----
// A dispatch can be lost: a tap made while Autopilot is stopped, a dispatch that failed or that GitHub replaced, a page closed
// or its site data cleared. So each device also keeps its full list of unacknowledged actions in one of four repository
// secrets (written with the token's Secrets permission, sealed here like any secret): every cycle applies each slot once,
// before any stage, whichever device or schedule started it. A slot never starts a run.
export const PENDING_SLOTS=[1,2,3,4].map(i=>'LINKFORGE_OWNER_PENDING_'+i);
const SLOT_KEY='linkforge-owner-slot';
let memorySlot=null;
/**
 * This device's slot, kept in this browser: {n: 1..4 (picked at random once), at: GitHub's updated_at of this device's last
 * write to it, d: the digest of what it wrote}. `at` tells this device's content from another device's in the same slot.
 * A write whose read-back GitHub did not answer (twice) is still this device's (RC-1): {n, after, d}, where `after` is GitHub's
 * time of the slot before that write ('' when it did not exist), so a later read tells this write from the older content by
 * GitHub's own clock, never this device's. The device never moves to another slot because of it.
 */
export const pendingSlot={
  get(){let v=memorySlot;try{const j=JSON.parse(localStorage.getItem(SLOT_KEY)||'null');if(j)v=j}catch{}
    if(!v||typeof v!=='object'||!Number.isInteger(v.n)||v.n<1||v.n>PENDING_SLOTS.length){v={n:1+Math.floor(Math.random()*PENDING_SLOTS.length)};this.set(v)}
    return v},
  set(v){memorySlot=v;try{localStorage.setItem(SLOT_KEY,JSON.stringify(v))}catch{}},
};
const slotPath=n=>`/repos/${REPO}/actions/secrets/${PENDING_SLOTS[n-1]}`;
/** GitHub's updated_at of a slot, '' when it does not exist (null: GitHub did not say). */
const slotTime=n=>gh(slotPath(n)).then(x=>String(x?.updated_at||''),e=>e.status===404?'':null);
/** The slots on GitHub: name -> updated_at. Throws GitHub's error: without the list no slot's owner is known (RC-2). */
const slotList=()=>gh(`/repos/${REPO}/actions/secrets?per_page=100`).then(r=>new Map((r.secrets||[]).filter(x=>PENDING_SLOTS.includes(x?.name)).map(x=>[x.name,String(x.updated_at||'')])));
/** This device's write, unconfirmed (its read-back failed), is in the slot when GitHub shows a time after `after`. */
const unconfirmed=s=>!s.at&&typeof s.after==='string'&&!!s.d;
/**
 * Settle an unconfirmed write from GitHub's time of the slot: confirmed (`at`), or gone (applied and freed). `applied`: the
 * digests a published cycle acknowledged. Once this write's content was applied, any dashboard may have freed the slot and
 * another device written its own actions there, so a later GitHub time proves nothing: the claim is dropped without a delete,
 * and freeing the slot is left to reclaimAppliedSlots, which compares GitHub's time with the run's start (R2RC-1).
 */
async function confirmSlot(s,applied=null){
  if(!unconfirmed(s))return s;
  if(applied instanceof Set&&applied.has(s.d)){const next={n:s.n};pendingSlot.set(next);return next}
  const t=await slotTime(s.n);if(t==null)return s;
  const next=t&&t>s.after?{n:s.n,at:t,d:s.d}:!t?{n:s.n}:s;
  if(next!==s)pendingSlot.set(next);
  return next;
}
/**
 * Make this device's slot hold `list` (owner actions as ownerActionList takes them): the same validated payload as a dispatch,
 * keyed tokens (from `key`, or `tokens` kept from when the vault was open) and our own domains only; a prospect action with
 * neither is left out. `verify`: when the content is unchanged, check that the slot still holds this device's write (another
 * device may have written to it since) and write it again if not; otherwise an unchanged content is not written again.
 * Another device's slot is never overwritten while a free slot is left (this device then moves to it). An empty list clears
 * the slot. `applied`: the digests the published data acknowledged (summary.owner_actions.recent), see confirmSlot.
 * Resolves to {slot, digest, sent, tokens, wrote}; throws GitHub's error.
 */
export async function writePendingSlot(list,{key='',tokens=null,verify=false,applied=null}={}){
  const p=Array.isArray(list)&&list.length?await ownerActionPayload(list,{key,skipLocked:true,tokens}):null;
  let s=await confirmSlot(pendingSlot.get(),applied);
  if(!p?.items.length){await clearPendingSlot();return {slot:s.n,digest:'',sent:[],tokens:p?.tokens||new Map(),wrote:false}}
  const same={slot:s.n,digest:p.digest,sent:p.sent,tokens:p.tokens,wrote:false};
  if(p.digest===s.d&&s.at&&(!verify||await slotTime(s.n)===s.at))return same;
  // Never write a slot whose owner is unknown (RC-2): without GitHub's list this device cannot tell a free slot from another
  // device's unapplied actions, so nothing is written and GitHub's error is thrown (the next render or tap tries again).
  const used=await slotList();
  const mine=n=>n===s.n&&(s.at?used.get(PENDING_SLOTS[n-1])===s.at:unconfirmed(s)&&(used.get(PENDING_SLOTS[n-1])||'')>s.after);
  const taken=n=>used.has(PENDING_SLOTS[n-1])&&!mine(n);
  if(taken(s.n)){const free=PENDING_SLOTS.map((_,i)=>i+1).filter(n=>!used.has(PENDING_SLOTS[n-1]));if(free.length)s={n:free[Math.floor(Math.random()*free.length)]}}
  const before=used.get(PENDING_SLOTS[s.n-1])||'';
  await setSecret(PENDING_SLOTS[s.n-1],p.input);
  // GitHub's time of this write, asked twice. Unknown, the write is still this device's ({after}), never a reason to move (RC-1).
  let at=await slotTime(s.n);if(!at)at=await slotTime(s.n);
  pendingSlot.set(at?{n:s.n,at,d:p.digest}:{n:s.n,after:before,d:p.digest});
  return {...same,slot:s.n,wrote:true};
}
/**
 * Delete this device's slot, only while it still holds this device's own last write (never another device's actions): GitHub's
 * time of the slot is exactly the one this device recorded. A write whose read-back failed is only forgotten, never deleted by
 * time (R2RC-1): the slot may have been applied, freed and written by another device since. A cycle applies it once, and
 * reclaimAppliedSlots then frees it.
 */
export async function clearPendingSlot(){
  const s=pendingSlot.get();if(!s.d&&!s.at)return false;
  if(!s.at){pendingSlot.set({n:s.n});return true}
  const at=await slotTime(s.n);
  if(at==null)return false; // GitHub did not say: try again later
  if(at&&at===s.at)await gh(slotPath(s.n),{method:'DELETE'}).catch(e=>{if(e.status!==404)throw e});
  pendingSlot.set({n:s.n});
  return true;
}
/**
 * Free the slots a published cycle applied, whichever device wrote them (RC-1): summary.owner_actions.slots = {read_before:
 * GitHub's start time of that run, done: the slot numbers whose content it applied or found already applied}. A slot GitHub last
 * wrote before that time holds exactly what the cycle read, so deleting it loses nothing; one written since is left alone
 * (checked again right before the delete). This frees the slots of closed, cleared or reset devices, which no device would
 * otherwise delete, so the four slots never fill up. Resolves to the slot numbers deleted; throws GitHub's error.
 */
export async function reclaimAppliedSlots(summary){
  const r=summary?.owner_actions?.slots,before=Date.parse(typeof r?.read_before==='string'?r.read_before:'');
  const done=(Array.isArray(r?.done)?r.done:[]).filter(n=>Number.isInteger(n)&&n>=1&&n<=PENDING_SLOTS.length);
  if(!Number.isFinite(before)||!done.length)return [];
  const used=await slotList(),out=[];
  for(const n of new Set(done)){
    const name=PENDING_SLOTS[n-1],t=used.get(name);
    if(!t||!(Date.parse(t)<before))continue;
    if(await slotTime(n)!==t)continue; // written since the list was read
    await gh(slotPath(n),{method:'DELETE'}).catch(e=>{if(e.status!==404)throw e});out.push(n);
    const s=pendingSlot.get();if(s.n===n&&(s.at===t||unconfirmed(s)&&t>s.after))pendingSlot.set({n});
  }
  return out;
}

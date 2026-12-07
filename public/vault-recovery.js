/**
 * Automatic vault unlock for the repository owner (no key typed). The vault key never exists in plain form outside GitHub's
 * secret store and this tab's memory:
 *
 *  1. Authenticating: the GitHub control token saved on this device is checked against GitHub (GET /user and the repository):
 *     only the repository owner, with a live token, goes on. A 401 (expired or revoked) asks for authentication again.
 *  2. Recovering: this browser makes a one-time RSA-OAEP-3072 key pair (WebCrypto, private key non-extractable, kept only in
 *     IndexedDB for this one request) and a random nonce, and dispatches .github/workflows/vault-bootstrap.yml on main with the
 *     public key. That workflow runs only for the owner (job `if` plus scripts/autopilot/vault-bootstrap.mjs ownerRequest) and
 *     publishes one job annotation: the vault key(s), AES-256-GCM encrypted under a fresh key that is wrapped with RSA-OAEP to
 *     this browser's public key, bound to repository, run id and nonce (OAEP label and GCM additional data).
 *  3. The run is accepted only from this repository, that workflow file, main, a workflow_dispatch by the owner, created after
 *     the request, whose title carries the nonce; the envelope only when its nonce, run id and repository match and it is fresh.
 *  4. A recovered key is accepted only when it opens the published vault; then it goes into the existing keystore (keystore.js,
 *     non-extractable) exactly like a pasted key, the request is forgotten and the run (with its log and annotation) deleted.
 *
 * Anything else fails closed: nothing is unlocked and the manual fallback (paste the key) stays. Each request is used once (its
 * private key is deleted after one attempt), so a replayed envelope can never be decrypted. One request at a time across tabs
 * (Web Locks, plus the stored request that every tab resumes instead of dispatching again). Polling is bounded.
 */
export const REPO='douphealth/backlink-command-center',REPO_ID=1428103298,OWNER_ID=258463698;
export const WORKFLOW_FILE='vault-bootstrap.yml',WORKFLOW_PATH='.github/workflows/'+WORKFLOW_FILE,JOB_NAME='envelope';
export const ENVELOPE_TITLE='linkforge-private-v1',RUN_TITLE='Vault access ';
export const REQUEST_TTL=15*60e3,POLL_LIMIT=6*60e3,FAIL_BACKOFF=30*60e3,CLOCK_SKEW=2*60e3;
const enc=new TextEncoder(),dec=new TextDecoder();
export const bindingLabel=(repo,runId,nonce)=>enc.encode(`${ENVELOPE_TITLE}|${repo}|${runId}|${nonce}`);
const b64=u=>{let s='';const a=new Uint8Array(u);for(let i=0;i<a.length;i+=0x8000)s+=String.fromCharCode(...a.subarray(i,i+0x8000));return btoa(s)};
const unb64=s=>{const bin=atob(s),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u};
export const unb64url=s=>{if(typeof s!=='string'||!/^[A-Za-z0-9_-]+$/.test(s))throw Error('bad encoding');const t=s.replace(/-/g,'+').replace(/_/g,'/');return unb64(t+'='.repeat((4-t.length%4)%4))};
const fail=(state,message,extra={})=>Object.assign(Error(message),{state,...extra});

/** The one pending request (its non-extractable private key included), in IndexedDB; a plain map where there is none (tests). */
export function requestStore(idb=globalThis.indexedDB){
  if(!idb||typeof idb.open!=='function'){let v=null;return {get:async()=>v,put:async x=>{v=x},clear:async()=>{v=null}}}
  const db=()=>new Promise((res,rej)=>{const r=idb.open('linkforge-vault-recovery',1);r.onupgradeneeded=()=>r.result.createObjectStore('req');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
  const tx=(mode,fn)=>db().then(d=>new Promise((res,rej)=>{const t=d.transaction('req',mode),q=fn(t.objectStore('req'));t.oncomplete=()=>{d.close();res(q?.result)};t.onerror=t.onabort=()=>{d.close();rej(t.error)}}));
  return {get:()=>tx('readonly',s=>s.get('pending')).then(v=>v||null).catch(()=>null),put:v=>tx('readwrite',s=>s.put(v,'pending')),clear:()=>tx('readwrite',s=>s.delete('pending')).catch(()=>{})};
}

/** Validates a workflow run as ours: repository, workflow file, main, a dispatch by the owner, after the request, with its nonce. */
export function trustedRun(run,{nonce,startedAt,workflowId}){
  return !!run&&run.repository?.id===REPO_ID&&run.repository?.full_name===REPO&&Number.isSafeInteger(workflowId)&&run.workflow_id===workflowId
    &&String(run.path||'').replace(/@(?:refs\/heads\/)?main$/,'')===WORKFLOW_PATH&&run.head_branch==='main'
    &&run.event==='workflow_dispatch'&&run.actor?.id===OWNER_ID&&run.triggering_actor?.id===OWNER_ID&&run.display_title===RUN_TITLE+nonce
    &&Date.parse(run.created_at)>=startedAt-CLOCK_SKEW;
}

/** Opens an envelope with the request's private key. Every binding is checked; anything off throws (nothing is returned). */
export async function openEnvelope(text,{privateKey,nonce,runId,startedAt,now=Date.now(),subtle=globalThis.crypto.subtle}){
  let env;try{env=JSON.parse(dec.decode(unb64url(text)))}catch{throw fail('failed','The recovery answer was not readable.')}
  if(env?.v!==1||env.nonce!==nonce||String(env.run_id)!==String(runId)||env.repo!==REPO||typeof env.iv!=='string'||typeof env.wrapped!=='string'||typeof env.ct!=='string')
    throw fail('failed','The recovery answer does not belong to this request.');
  const label=bindingLabel(REPO,runId,nonce);let plain;
  try{const raw=await subtle.decrypt({name:'RSA-OAEP',label},privateKey,unb64(env.wrapped));
    const aes=await subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt']);new Uint8Array(raw).fill(0);
    plain=JSON.parse(dec.decode(await subtle.decrypt({name:'AES-GCM',iv:unb64(env.iv),additionalData:label,tagLength:128},aes,unb64(env.ct))))}
  catch{throw fail('failed','The recovery answer failed its integrity check, so it was not used.')}
  const at=Date.parse(plain?.issued_at);
  if(plain?.v!==1||plain.nonce!==nonce||String(plain.run_id)!==String(runId)||plain.repo!==REPO||!Array.isArray(plain.keys)||!plain.keys.length)
    throw fail('failed','The recovery answer does not belong to this request.');
  if(!(at>=startedAt-CLOCK_SKEW&&at<=now+CLOCK_SKEW&&now-at<=REQUEST_TTL))throw fail('failed','The recovery answer has expired.');
  return plain.keys.filter(k=>typeof k==='string'&&k.length>=16&&k.length<=1024);
}

/**
 * The controller. Deps (all injectable): api(path,{method,body,auth}) — github-control.js gh; hasToken(); keystore (keystore.js);
 * fetchBox(); openVault(box,key); store (requestStore); locks (navigator.locks); subtle; now(); sleep(ms); local (failure
 * memory); onChange(state).
 */
export function createRecovery({api,hasToken,keystore,fetchBox,openVault,store=requestStore(),locks=globalThis.navigator?.locks,
  subtle=globalThis.crypto?.subtle,random=n=>globalThis.crypto.getRandomValues(new Uint8Array(n)),now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),
  local=memoryLocal(),onChange=()=>{},pollEvery=4000,pollLimit=POLL_LIMIT}={}){
  let current={state:'idle',message:''},running=null;
  const set=(state,message='')=>{current={state,message,at:now()};try{onChange(current)}catch{}};
  const lastFailure=()=>{try{const v=JSON.parse(local.get()||'null');return v&&now()-Date.parse(v.at)<FAIL_BACKOFF?v:null}catch{return null}};

  async function owner(){
    set('authenticating','Authenticating with GitHub…');
    if(!hasToken())throw fail('auth_required','Authentication required: save your GitHub control token (⚙ Settings, step 1) to unlock automatically.');
    let me,repo;
    try{[me,repo]=await Promise.all([api('/user'),api('/repos/'+REPO)])}
    catch(e){if(e?.status===401)throw fail('auth_required','Authentication required: GitHub rejected the saved control token (expired or revoked). Save a new one in ⚙ Settings, step 1.');
      throw fail('failed',e?.message||'GitHub could not be reached.',{retry:true})}
    if(repo?.id!==REPO_ID||repo?.full_name!==REPO||repo?.owner?.id!==OWNER_ID)throw fail('failed','This is not the expected repository, so nothing was requested.');
    if(me?.id!==OWNER_ID)throw fail('not_owner',`Signed in to GitHub as ${me?.login||'another account'}, not the repository owner: automatic unlock is only for the owner.`);
  }
  async function newRequest(){
    const pair=await subtle.generateKey({name:'RSA-OAEP',modulusLength:3072,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['decrypt','encrypt']);
    const spki=b64(await subtle.exportKey('spki',pair.publicKey)),nonce=[...random(16)].map(b=>b.toString(16).padStart(2,'0')).join('');
    const req={nonce,privateKey:pair.privateKey,startedAt:now(),dispatched:false,runId:null};
    await store.put(req);
    try{await api(`/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`,{method:'POST',body:{ref:'main',inputs:{public_key:spki,nonce}}})}
    catch(e){await store.clear();
      if(e?.status===401)throw fail('auth_required','Authentication required: GitHub rejected the saved control token (expired or revoked).');
      if(e?.status===404)throw fail('failed','The vault access workflow is not on main yet, so nothing could be requested.');
      if(e?.permission||e?.status===403)throw fail('auth_required','Your GitHub control token may not start workflows (it needs Actions: read and write).');
      throw fail('failed',e?.message||'The request could not be sent to GitHub.',{retry:true})}
    req.dispatched=true;await store.put(req);return req;
  }
  async function findRun(req,deadline){
    // The workflow as GitHub knows it: its id is what each run must carry (a path string alone is not enough).
    const wf=await api(`/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}`).catch(()=>null);
    if(!Number.isSafeInteger(wf?.id)||wf.path!==WORKFLOW_PATH)throw fail('failed','The vault access workflow could not be confirmed on GitHub.',{retry:true});
    req={...req,workflowId:wf.id};
    while(now()<deadline){
      const r=await api(`/repos/${REPO}/actions/workflows/${WORKFLOW_FILE}/runs?event=workflow_dispatch&branch=main&per_page=20`).catch(e=>{if(e?.status===401)throw fail('auth_required','Authentication required: the control token stopped working.');return null});
      const runs=(r?.workflow_runs||[]).filter(x=>x?.display_title===RUN_TITLE+req.nonce);
      const run=runs.find(x=>trustedRun(x,req));
      if(runs.length&&!run)throw fail('failed','A run answered this request but did not pass the ownership checks, so it was not used.');
      if(run){if(!req.runId){req.runId=run.id;await store.put(req)}
        if(run.status==='completed')return run}
      await sleep(pollEvery);
    }
    throw fail('failed','GitHub did not finish the vault access run in time.',{retry:true});
  }
  async function envelopeOf(run){
    if(run.conclusion!=='success')throw fail(run.conclusion==='skipped'?'not_owner':'failed',run.conclusion==='skipped'?'GitHub refused the request: only the repository owner may recover the vault key.':`The vault access run ended with "${run.conclusion}".`,{retry:run.conclusion!=='skipped'});
    const jobs=await api(`/repos/${REPO}/actions/runs/${run.id}/jobs`);
    const job=(jobs?.jobs||[]).find(j=>j?.name===JOB_NAME&&j.run_id===run.id&&j.conclusion==='success');
    const checkId=Number(String(job?.check_run_url||'').split('/').pop());if(!job||!Number.isSafeInteger(checkId))throw fail('failed','The vault access run has no answer.');
    // Annotations of a public repository are public; a token without the Checks permission reads them anonymously.
    const path=`/repos/${REPO}/check-runs/${checkId}/annotations`;
    const notes=await api(path).catch(e=>e?.permission||e?.status===403||e?.status===404?api(path,{auth:false}):Promise.reject(e));
    const mine=(Array.isArray(notes)?notes:[]).filter(a=>a?.title===ENVELOPE_TITLE&&a.annotation_level==='notice');
    if(mine.length!==1)throw fail('failed','The vault access run has no single answer, so nothing was used.');
    return String(mine[0].message||'').trim();
  }
  async function attempt(){
    await owner();
    const box=await fetchBox();if(!box)throw fail('failed','No vault is published yet, so there is nothing to unlock.');
    let req=await store.get();
    if(req&&(!req.dispatched||now()-req.startedAt>REQUEST_TTL)){await store.clear();req=null}
    req||=await newRequest();
    set('recovering','Recovering secure access… GitHub is encrypting your vault key for this browser only (usually under a minute).');
    try{
      const run=await findRun(req,Math.min(req.startedAt+REQUEST_TTL,now()+pollLimit));
      const keys=await openEnvelope(await envelopeOf(run),{privateKey:req.privateKey,nonce:req.nonce,runId:run.id,startedAt:req.startedAt,now:now(),subtle});
      // Accept a key only when it opens the published vault (rotation: the vault may still be sealed with the previous key).
      let good='';for(const k of keys){try{await openVault(box,k);good=k;break}catch{}}
      if(!good)throw fail('failed','The recovered key does not open the published vault, so it was not used.');
      await keystore.unlock(good);
      api(`/repos/${REPO}/actions/runs/${run.id}`,{method:'DELETE'}).catch(()=>{});
      return true;
    }finally{await store.clear()}
  }
  /** One run per tab at a time: a second call while one runs gets the same promise. Resolves true once unlocked. */
  function start({manual=false}={}){
    if(running)return running;
    if(!manual&&lastFailure())return Promise.resolve(false);
    running=(async()=>{
      const go=async()=>{try{await attempt();try{local.set('')}catch{}set('unlocked','Vault unlocked.');return true}
        catch(e){const state=e?.state||'failed';if(state==='failed'||state==='not_owner')try{local.set(JSON.stringify({at:new Date(now()).toISOString(),state}))}catch{}
          set(state,e?.state?e.message:'Recovery failed. Retry, or paste the vault key.');return false}};
      // Another tab that holds the lock is already recovering: wait for it, then report what the keystore holds.
      if(locks?.request)return locks.request('linkforge-vault-recovery',{ifAvailable:true},async lock=>lock?go():null).then(async r=>{
        if(r!==null)return r;
        set('recovering','Recovering secure access in another tab…');
        // Wait for that tab to finish (the lock is released), then take what it put in the shared keystore.
        await locks.request('linkforge-vault-recovery',async()=>{});
        if(await keystore.keys()){set('unlocked','Vault unlocked.');return true}
        set('failed','Recovery in another tab did not finish. Retry, or paste the vault key.');return false});
      return go();
    })().finally(()=>{running=null});
    return running;
  }
  return {start,get state(){return current},get busy(){return !!running},recentFailure:lastFailure,
    reset(){current={state:'idle',message:''};try{local.set('')}catch{}}};
}
export function memoryLocal(){let v='';return {get:()=>v,set:x=>{v=x}}}
export function browserLocal(key='linkforge-vault-recovery-failed'){
  return {get:()=>{try{return localStorage.getItem(key)||''}catch{return ''}},set:v=>{try{v?localStorage.setItem(key,v):localStorage.removeItem(key)}catch{}}};
}

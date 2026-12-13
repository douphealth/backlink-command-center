/**
 * The vault key (LINKFORGE_DATA_KEY) on this device, never as text (DASH-P6). An unlock keeps two WebCrypto keys made from it,
 * both non-extractable: a PBKDF2 base key (deriveKey: the vault's AES-GCM key is derived from it with each box's own salt and
 * iterations, as from the text) and an HMAC-SHA256 key (sign: the owner-action tokens, HMAC(key, 'linkforge-owner-action|'+id),
 * and the key check below). They live in IndexedDB, or in this tab's memory when the browser has none. A page script can use
 * them while the page is open but can never read or export the key. The text itself stays only in this tab's memory, from an
 * unlock in this session (Copy vault key, Save this device's key to GitHub); after a reload those ask for the key again.
 * Older dashboards kept the text in localStorage['linkforge-autopilot-key']: it is imported, then removed, once the keys are
 * stored. Without a store that keeps them across reloads it is left where it is (removing it would lock the owner out), read
 * as before, and nothing new is ever written there.
 */
export const LEGACY_KEY='linkforge-autopilot-key';
const DB='linkforge-vault-key',STORE='keys',ID='vault',FP='linkforge-vault-fp',enc=new TextEncoder();
const hex=buf=>[...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('');

/** The two non-extractable keys made from the key text. */
export async function deriveKeys(pass){
  const raw=enc.encode(String(pass));
  const [base,hmac]=await Promise.all([crypto.subtle.importKey('raw',raw,'PBKDF2',false,['deriveKey']),
    crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign'])]);
  return {base,hmac};
}
/** HMAC(key, 'linkforge-vault-fp'): equal for the same key text, whichever form the key is held in. */
export async function fingerprint(k){
  const key=typeof k==='string'?(await deriveKeys(k)).hmac:k?.hmac||k;
  return hex(await crypto.subtle.sign('HMAC',key,enc.encode(FP)));
}
/** One record in IndexedDB (CryptoKeys are stored as they are, never exported); null when the browser has no IndexedDB. */
export function idbBackend(idb=globalThis.indexedDB,database=DB){
  if(!idb||typeof idb.open!=='function')return null;
  let db=null;
  const conn=()=>db??=new Promise((res,rej)=>{const r=idb.open(database,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE);
    r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error||Error('IndexedDB failed'));r.onblocked=()=>rej(Error('IndexedDB blocked'))});
  const tx=(mode,fn)=>conn().then(d=>new Promise((res,rej)=>{const t=d.transaction(STORE,mode),q=fn(t.objectStore(STORE));
    t.oncomplete=()=>res(q?.result);t.onerror=t.onabort=()=>rej(t.error||Error('IndexedDB failed'))}));
  return {get:()=>tx('readonly',s=>s.get(ID)),put:v=>tx('readwrite',s=>s.put(v,ID)),delete:()=>tx('readwrite',s=>s.delete(ID))};
}
const legacyStorage=()=>({get:()=>{try{return localStorage.getItem(LEGACY_KEY)||''}catch{return ''}},remove:()=>{try{localStorage.removeItem(LEGACY_KEY)}catch{}}});
const usable=r=>!!r&&typeof r==='object'&&!!r.base&&!!r.hmac;

/**
 * `backend`: {get, put, delete} (IndexedDB by default; null: this tab's memory only). `legacy`: {get, remove} of the old item.
 * Every call runs after the ones before it, so a render never sees half an unlock or a Lock. The store is shared by every tab
 * of the browser and is read on each use (T7-C1): a Lock, an unlock or a new vault key in one tab reaches the others at their
 * next render, flush or action, as the old per-use localStorage read did. A store that cannot be read counts as locked; this
 * tab's memory is used only when the store could not be written (or there is none).
 */
export function createKeystore({backend=idbBackend(),legacy=legacyStorage()}={}){
  // `mem`: the keys when the store could not keep them (or there is none). `pass`/`passFp`: the text from an unlock in this
  // tab and its fingerprint, offered only while the store still holds that key.
  let mem=null,pass='',passFp='',memo=null,chain=Promise.resolve();
  const queue=fn=>{const p=chain.then(fn);chain=p.catch(()=>{});return p};
  const forget=()=>{pass='';passFp=''};
  const keep=async(k,p)=>{pass=String(p);passFp=await fingerprint(k)};
  const persist=async k=>{if(!backend)return false;try{await backend.put({base:k.base,hmac:k.hmac,at:new Date().toISOString()});return true}catch{return false}};
  const read=async()=>{
    if(!backend||mem)return mem;
    let r=null;try{r=await backend.get()}catch{forget();return null}
    if(!usable(r)){forget();return null}
    if(pass&&passFp!==await fingerprint(r.hmac))forget();
    return {base:r.base,hmac:r.hmac};
  };
  // The old item, while it is still there: moved into the store (then removed), or, with no store, read as the key it is.
  const fromLegacy=async()=>{
    const old=legacy.get();if(!old)return null;
    const k=memo?.pass===old?memo.keys:(memo={pass:old,keys:await deriveKeys(old)}).keys;
    if(await persist(k)){legacy.remove();mem=null;memo=null;await keep(k,old);return k}
    return k;
  };
  const keys=async()=>(await fromLegacy())||await read();
  return {
    /** {base, hmac} of the key this device unlocked with, or null (locked). */
    keys:()=>queue(keys),
    /** Keep the key: in the store (or memory), never as text; the text stays in this tab's memory only. */
    unlock:p=>queue(async()=>{const k=await deriveKeys(p);legacy.remove();memo=null;mem=(await persist(k))?null:k;await keep(k,p);return k}),
    /** Lock: forget the key everywhere (the store every tab reads, this tab, the old item). */
    lock:()=>queue(async()=>{mem=null;forget();memo=null;legacy.remove();if(backend)try{await backend.delete()}catch{}}),
    /** The key text from an unlock in this tab (or the old item while it is still read as before), else ''. Read keys() first:
     *  the text is dropped there once another tab locked or changed the key. */
    passphrase:()=>pass||legacy.get(),
    /** Is `p` the key this device holds? Compared by HMAC, never by keeping the text. */
    matches:async p=>{const x=String(p||'').trim();if(x.length<8)return false;const k=await queue(keys);
      return !!k&&await fingerprint(k)===await fingerprint(x)},
    persistent:!!backend,
  };
}

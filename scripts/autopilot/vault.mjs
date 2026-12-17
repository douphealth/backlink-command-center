/**
 * Encrypted private state. The repository is public, so prospect contacts and
 * outreach history are stored only as AES-256-GCM ciphertext. The same format is
 * decrypted in the dashboard (public/autopilot-view.js) with WebCrypto.
 *
 * v1: AES-GCM over the JSON text. v2 (written since Nov 2026): the JSON is gzipped first ({z:'gzip'}), which keeps
 * the file far below Cloudflare's 25 MiB per-file limit for Pages assets (v1 grew ~0.5 MB a day). Both are read.
 *
 * v3 (chunked; written only when LINKFORGE_VAULT_FORMAT=v3): every cycle used to commit a fresh 2.8 MB ciphertext that git
 * cannot delta, ~1.7 MiB of repository growth per cycle. v3 seals the state in chunks (one per top-level key; maps and arrays
 * of 256+ entries in runs of ~32 consecutive entries, cut where an entry's key hashes to 0 mod 32) and derives each chunk's IV
 * from an HMAC of its id and content, so a chunk whose content did not change keeps byte-identical ciphertext and git stores only the chunks that did.
 *   - Confidentiality and integrity per chunk: AES-256-GCM, the chunk id as additional data (a chunk cannot be moved).
 *   - The set: a manifest chunk (random IV) lists every chunk id and IV in order; a chunk replaced by an older one, dropped,
 *     added or reordered does not match it and the vault does not open (no silent rollback of part of the state).
 *   - What it reveals beyond v2: which chunks changed between two versions (bucket-level activity) and their sizes; the
 *     chunk ids are key names already public in this source code. Never the content.
 *   - The reader needs only the AES key (same PBKDF2 derivation as v2), so the dashboard's keystore works unchanged; the
 *     IV key is a second PBKDF2 derivation used only when sealing.
 */
import {gzipSync,gunzipSync,constants} from 'node:zlib';
const ITERATIONS=210000;
export const VAULT_VERSION=2;
export const V3_SPLIT_MIN=256,V3_RUN=32;
const V3_AAD='linkforge-vault-v3\0',MANIFEST='~manifest';
const enc=new TextEncoder(),dec=new TextDecoder();
const b64=u8=>Buffer.from(u8).toString('base64');
const unb64=s=>new Uint8Array(Buffer.from(s,'base64'));

async function deriveKey(passphrase,salt,iterations=ITERATIONS){
  const base=await crypto.subtle.importKey('raw',enc.encode(String(passphrase)),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
/** The v3 IV key: a separate PBKDF2 derivation (its own salt suffix), used only when sealing. */
async function deriveIvKey(passphrase,salt,iterations=ITERATIONS){
  const base=await crypto.subtle.importKey('raw',enc.encode(String(passphrase)),'PBKDF2',false,['deriveKey']);
  const s2=new Uint8Array([...salt,...enc.encode('|v3-iv')]);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:s2,iterations},base,{name:'HMAC',hash:'SHA-256',length:256},false,['sign']);
}
const fnv=s=>{let h=0x811c9dc5;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,0x01000193)}return h>>>0};
/**
 * The state as chunks [{id, json}] that reassemble to the same JSON text (v3). Maps and arrays of V3_SPLIT_MIN+ entries are cut
 * into runs of consecutive entries by content-defined boundaries (after an entry whose key, or an array item whose JSON, hashes
 * to 0 mod V3_RUN): an entry added, changed or removed changes only its own run, and order is kept without a separate index.
 */
export function splitState(value){
  const parts=[],ids=new Set();
  const uid=base=>{let id=base,n=1;while(ids.has(id))id=`${base}~${++n}`;ids.add(id);return id};
  for(const [k,v] of Object.entries(value)){
    const isArr=Array.isArray(v),keys=v&&typeof v==='object'&&!isArr?Object.keys(v):null;
    if(keys&&keys.length>=V3_SPLIT_MIN||isArr&&v.length>=V3_SPLIT_MIN){
      let run=[],first=null;
      const flush=()=>{if(!run.length)return;parts.push({id:uid(`${k}#${(isArr?'a':'m')}${fnv(first).toString(36)}`),json:JSON.stringify(isArr?{k,a:run}:{k,e:run})});run=[]};
      if(isArr)for(const item of v){const t=JSON.stringify(item)??'null';if(!run.length)first=t;run.push(item);if(fnv(t)%V3_RUN===0)flush()}
      else for(const ek of keys){if(!run.length)first=ek;run.push([ek,v[ek]]);if(fnv(ek)%V3_RUN===0)flush()}
      flush();
    }else parts.push({id:uid(k),json:JSON.stringify({k,v})});
  }
  return parts;
}
/** Reassemble chunks (parsed objects, in order) into the state. */
export function joinState(objs){
  // Own data properties only, as JSON.parse makes them: a key such as "__proto__" stays a key and never sets a prototype.
  const put=(o,k,v)=>Object.defineProperty(o,k,{value:v,writable:true,enumerable:true,configurable:true});
  const out={};
  for(const o of objs){
    if(!o||typeof o.k!=='string')throw Error('bad chunk');
    if(Array.isArray(o.e)){let m=Object.hasOwn(out,o.k)?out[o.k]:null;if(!m||typeof m!=='object'||Array.isArray(m))put(out,o.k,m={});for(const [ek,ev] of o.e)put(m,ek,ev)}
    else if(Array.isArray(o.a)){let a=Object.hasOwn(out,o.k)?out[o.k]:null;if(!Array.isArray(a))put(out,o.k,a=[]);for(const x of o.a)a.push(x)}
    else put(out,o.k,o.v);
  }
  return out;
}
async function sealV3(json,passphrase,{reuse=null}={}){
  const salt=reuse?.salt?unb64(reuse.salt):crypto.getRandomValues(new Uint8Array(16));
  const iterations=Number.isSafeInteger(reuse?.iterations)&&reuse.iterations>=100000&&reuse.iterations<=5000000?reuse.iterations:ITERATIONS;
  const [key,ivKey]=await Promise.all([deriveKey(passphrase,salt,iterations),deriveIvKey(passphrase,salt,iterations)]);
  const chunks=[];
  for(const {id,json:cj} of splitState(JSON.parse(json))){
    const plain=gzipSync(Buffer.from(cj,'utf8'),{level:constants.Z_BEST_COMPRESSION});
    const iv=new Uint8Array(await crypto.subtle.sign('HMAC',ivKey,new Uint8Array([...enc.encode(id),0,...plain]))).slice(0,12);
    const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(V3_AAD+id)},key,plain));
    chunks.push([id,b64(iv),b64(ct)]);
  }
  const miv=crypto.getRandomValues(new Uint8Array(12)),sealed_at=new Date().toISOString();
  const mplain=enc.encode(JSON.stringify({ids:chunks.map(c=>c[0]),ivs:chunks.map(c=>c[1]),sealed_at}));
  const mct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:miv,additionalData:enc.encode(V3_AAD+MANIFEST)},key,mplain));
  return {v:3,alg:'AES-256-GCM',kdf:'PBKDF2-SHA256',iterations,salt:b64(salt),z:'gzip',manifest:[b64(miv),b64(mct)],chunks,sealed_at};
}
/** The v3 file text: one chunk per line, so an unchanged chunk is an unchanged line (git stores only the changed ones). */
export function vaultText(box){
  if(box?.v!==3)return JSON.stringify(box)+'\n';
  const {chunks,...head}=box;
  return JSON.stringify(head).slice(0,-1)+',"chunks":[\n'+chunks.map(c=>JSON.stringify(c)).join(',\n')+'\n]}\n';
}
/** Seal already-serialized JSON (lets the caller compare the text it sealed with the state it is about to write). */
export async function sealJson(json,passphrase,opts={}){
  const {version=VAULT_VERSION}=opts;
  if(!passphrase||String(passphrase).length<16)throw Error('LINKFORGE_DATA_KEY must be at least 16 characters');
  if(version===3)return sealV3(json,passphrase,opts);
  if(version!==1&&version!==2)throw Error('Unknown vault version');
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await deriveKey(passphrase,salt);
  const plain=version===2?gzipSync(Buffer.from(String(json),'utf8'),{level:constants.Z_BEST_COMPRESSION}):enc.encode(String(json));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plain));
  return {v:version,alg:'AES-256-GCM',kdf:'PBKDF2-SHA256',iterations:ITERATIONS,salt:b64(salt),iv:b64(iv),...(version===2?{z:'gzip'}:{}),ct:b64(ct),sealed_at:new Date().toISOString()};
}
export async function seal(value,passphrase,opts){return sealJson(JSON.stringify(value),passphrase,opts)}
/** 'v1', 'v2-gzip', 'v3-chunked', or null when there is no sealed vault. Published (format only) in the summary. */
export const vaultFormat=box=>box&&box.v===3&&Array.isArray(box.chunks)?'v3-chunked':box&&box.ct?(box.v===2?`v2-${box.z||'raw'}`:`v${box.v}`):null;
const BAD='Vault could not be decrypted: wrong LINKFORGE_DATA_KEY or corrupted file';
async function openV3(box,passphrase){
  if(box.z!=='gzip'||!Array.isArray(box.chunks)||!Array.isArray(box.manifest))throw Error('Unrecognized vault format');
  const n=Number(box.iterations),iterations=Number.isSafeInteger(n)&&n>=100000&&n<=5000000?n:ITERATIONS;
  const key=await deriveKey(passphrase,unb64(box.salt),iterations);
  let m;
  try{m=JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(box.manifest[0]),additionalData:enc.encode(V3_AAD+MANIFEST)},key,unb64(box.manifest[1]))))}
  catch{throw Error(BAD)}
  // The chunk list must be exactly the sealed one: same ids, same IVs (content), same order.
  if(m?.sealed_at!==box.sealed_at||!Array.isArray(m?.ids)||m.ids.length!==box.chunks.length||box.chunks.some((c,i)=>!Array.isArray(c)||c[0]!==m.ids[i]||c[1]!==m.ivs[i]))
    throw Error('Vault chunks do not match their manifest (a chunk was replaced, dropped or reordered)');
  const objs=[];
  for(const [id,iv,ct] of box.chunks){
    let plain;try{plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv),additionalData:enc.encode(V3_AAD+id)},key,unb64(ct)))}catch{throw Error(BAD)}
    try{objs.push(JSON.parse(gunzipSync(plain).toString('utf8')))}catch{throw Error(BAD)}
  }
  try{return joinState(objs)}catch{throw Error(BAD)}
}
export async function open(box,passphrase){
  if(box?.v===3)return openV3(box,passphrase);
  if(!box||![1,2].includes(box.v)||!box.ct||(box.v===2&&box.z!=='gzip'))throw Error('Unrecognized vault format');
  // The stored iteration count is honoured within sane bounds, as the dashboard's reader does.
  const n=Number(box.iterations),iterations=Number.isSafeInteger(n)&&n>=100000&&n<=5000000?n:ITERATIONS;
  const key=await deriveKey(passphrase,unb64(box.salt),iterations);
  let plain;
  try{plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(box.iv)},key,unb64(box.ct)))}
  catch{throw Error('Vault could not be decrypted: wrong LINKFORGE_DATA_KEY or corrupted file')}
  try{return JSON.parse(box.v===2?gunzipSync(plain).toString('utf8'):dec.decode(plain))}
  catch{throw Error('Vault could not be decrypted: wrong LINKFORGE_DATA_KEY or corrupted file')}
}

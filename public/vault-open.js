/**
 * The dashboard's vault reader (DASH-P5): the same format as scripts/autopilot/vault.mjs, v1 (AES-GCM over the JSON text) and
 * v2 (the JSON gzipped before encryption, {z:'gzip'}), v3 (chunked, LINKFORGE_VAULT_FORMAT=v3), the PBKDF2 iterations read from each box. Pure: it keeps nothing and
 * writes no storage. Runs in public/vault-worker.js, or on the page when the browser has no module worker.
 */
import {fetchData} from './data-source.js';
// Native decode, else a plain loop: never a callback per byte (DASH-P1).
export const b64=s=>{if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(s);const bin=atob(s),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u};
/** `pass`: the key text, or the keystore's keys ({base}: the non-extractable PBKDF2 key made from the same text). */
const MAX_PLAIN=128*1024*1024,MAX_CHUNKS=10000;
const gunzip=async(buf,budget={left:MAX_PLAIN})=>{if(typeof DecompressionStream!=='function')throw Error('This browser cannot unpack the vault; update it');
  const reader=new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();const parts=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;budget.left-=value.byteLength;if(budget.left<0)throw Error('Vault exceeds safe expanded size');size+=value.byteLength;parts.push(value)}}finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
  const out=new Uint8Array(size);let offset=0;for(const p of parts){out.set(p,offset);offset+=p.length}return out};
const V3_AAD='linkforge-vault-v3\0';
/** v3 (scripts/autopilot/vault.mjs): the manifest's chunk list must match the file exactly, then each chunk opens with its id. */
async function openV3(box,key){
  if(box.z!=='gzip'||!Array.isArray(box.chunks)||box.chunks.length>MAX_CHUNKS||!Array.isArray(box.manifest))throw Error('Unrecognized vault format');
  const te=new TextEncoder(),td=new TextDecoder();
  const m=JSON.parse(td.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:b64(box.manifest[0]),additionalData:te.encode(V3_AAD+'~manifest')},key,b64(box.manifest[1]))));
  if(!Array.isArray(m?.ids)||m.ids.length!==box.chunks.length||box.chunks.some((c,i)=>!Array.isArray(c)||c[0]!==m.ids[i]||c[1]!==m.ivs[i]))throw Error('Vault chunks do not match their manifest');
  if(m.sealed_at!==box.sealed_at)throw Error('Vault timestamp does not match manifest');
  const objs=new Array(box.chunks.length),budget={left:MAX_PLAIN};let cursor=0;
  await Promise.all(Array.from({length:Math.min(4,box.chunks.length)},async()=>{while(cursor<box.chunks.length){const i=cursor++,[id,iv,ct]=box.chunks[i];objs[i]=JSON.parse(td.decode(await gunzip(await crypto.subtle.decrypt({name:'AES-GCM',iv:b64(iv),additionalData:te.encode(V3_AAD+id)},key,b64(ct)),budget)))}}));
  const put=(o,k,v)=>Object.defineProperty(o,k,{value:v,writable:true,enumerable:true,configurable:true}),out={};
  for(const o of objs){
    if(!o||typeof o.k!=='string')throw Error('Unrecognized vault format');
    if(Array.isArray(o.e)){let x=Object.hasOwn(out,o.k)?out[o.k]:null;if(!x||typeof x!=='object'||Array.isArray(x))put(out,o.k,x={});for(const [k,v] of o.e)put(x,k,v)}
    else if(Array.isArray(o.a)){let x=Object.hasOwn(out,o.k)?out[o.k]:null;if(!Array.isArray(x))put(out,o.k,x=[]);for(const v of o.a)x.push(v)}
    else put(out,o.k,o.v);
  }
  return out;
}
export async function openVault(box,pass){
  if(!box||!(box.v===3||[1,2].includes(box.v)&&box.ct)||(box.v===2&&box.z!=='gzip'))throw Error('Unrecognized vault format');
  const base=typeof pass==='string'?await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']):pass.base;
  const iterations=Number(box.iterations);if(!Number.isSafeInteger(iterations)||iterations<100000||iterations>5000000)throw Error('Unrecognized vault iteration count');
  const key=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:b64(box.salt),iterations},base,{name:'AES-GCM',length:256},false,['decrypt']);
  if(box.v===3)return openV3(box,key);
  let plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:b64(box.iv)},key,b64(box.ct));
  if(box.v===2)plain=await gunzip(plain);
  return JSON.parse(new TextDecoder().decode(plain));
}
/** The published vault file (revalidated: unchanged, it is a 304, DASH-P7), or null (missing, not JSON, or the network down after one retry). */
export async function fetchBox(fetchImpl=globalThis.fetch,{expectedSha256=''}={}){
  for(let attempt=0;;attempt++){
    // GitHub's copy on main on the production site, else the deployed one (data-source.js); sealed either way.
    try{const d=await fetchData('vault.json',{fetchImpl,expectedSha256});return d?d.json:null}
    catch{if(attempt>=1)return null;await new Promise(r=>setTimeout(r,1200))}
  }
}
/**
 * Fetch and open the vault with `key` ({base}). Only what the page reads comes back: {box:true, ok:true, sealed_at, prospects
 * (an array), owner_skipped}; {box:true, same:true, sealed_at} when the file is the one already open (`skipSealed`);
 * {box:true, ok:false, sealed_at} when it does not open; {box:false} when there is no file. Never an error, never the key.
 */
export async function loadVault({key,skipSealed='',fetchImpl}={}){
  const box=await fetchBox(fetchImpl);if(!box)return {box:false};
  const sealed_at=box.sealed_at||'';
  if(skipSealed&&sealed_at===skipSealed)return {box:true,same:true,sealed_at};
  try{const v=await openVault(box,key);return {box:true,ok:true,sealed_at,prospects:Object.values(v?.prospects||{}),owner_skipped:v?.owner_skipped||null}}
  catch{return {box:true,ok:false,sealed_at}}
}

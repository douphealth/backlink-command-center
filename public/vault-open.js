/**
 * The dashboard's vault reader (DASH-P5): the same format as scripts/autopilot/vault.mjs, v1 (AES-GCM over the JSON text) and
 * v2 (the JSON gzipped before encryption, {z:'gzip'}), the PBKDF2 iterations read from each box. Pure: it keeps nothing and
 * writes no storage. Runs in public/vault-worker.js, or on the page when the browser has no module worker.
 */
// Native decode, else a plain loop: never a callback per byte (DASH-P1).
export const b64=s=>{if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(s);const bin=atob(s),u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);return u};
/** `pass`: the key text, or the keystore's keys ({base}: the non-extractable PBKDF2 key made from the same text). */
export async function openVault(box,pass){
  if(!box||![1,2].includes(box.v)||!box.ct||(box.v===2&&box.z!=='gzip'))throw Error('Unrecognized vault format');
  const base=typeof pass==='string'?await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']):pass.base;
  const key=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:b64(box.salt),iterations:box.iterations},base,{name:'AES-GCM',length:256},false,['decrypt']);
  let plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:b64(box.iv)},key,b64(box.ct));
  if(box.v===2){if(typeof DecompressionStream!=='function')throw Error('This browser cannot unpack the vault; update it');
    plain=await new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()}
  return JSON.parse(new TextDecoder().decode(plain));
}
/** The published vault file (revalidated: unchanged, it is a 304, DASH-P7), or null (missing, not JSON, or the network down after one retry). */
export async function fetchBox(fetchImpl=globalThis.fetch){
  for(let attempt=0;;attempt++){
    try{const r=await fetchImpl('/data/vault.json',{cache:'no-cache'});if(!r.ok||!(r.headers.get('content-type')||'').includes('json'))return null;return await r.json()}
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

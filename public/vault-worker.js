/**
 * Module worker (DASH-P5): fetches /data/vault.json, opens it with the key it is sent ({base}, a non-extractable CryptoKey, only
 * ever by postMessage) and posts back only {prospects, owner_skipped, sealed_at}, so decoding, gunzip and JSON.parse of the
 * vault never run on the page's main thread. It keeps nothing: one message, one answer, then the page terminates it.
 */
import {loadVault} from './vault-open.js';
export const handle=(data,{fetchImpl}={})=>loadVault({key:data?.key,skipSealed:data?.skipSealed||'',fetchImpl}).catch(()=>({box:false}));
if(typeof WorkerGlobalScope!=='undefined'&&globalThis instanceof WorkerGlobalScope)globalThis.onmessage=async e=>globalThis.postMessage(await handle(e.data));

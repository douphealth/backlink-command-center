/**
 * One Google API session per cycle for the credential in GSC_SERVICE_ACCOUNT_JSON (a service account, or the owner's Google sign-in): the OAuth token is minted once
 * (shared by parallel calls) and every request goes through the injected fetch, so the whole path is testable and countable.
 * Failures become fixed codes (classifyGoogleError); response bodies, the key, its client_email and the token are never kept.
 *
 * API (wave-2 wiring): googleSession(env,{fetchImpl,scopes,label}) -> null without a key, else
 *   {call(url,body?) -> json (throws GoogleError {code,status}), token(), stats:{oauth,calls,errors:{code:n}}, error:code|null}.
 */
import {getToken} from '../../functions/_lib/gsc.js';

export const GOOGLE_SCOPES={searchConsole:'https://www.googleapis.com/auth/webmasters.readonly',analytics:'https://www.googleapis.com/auth/analytics.readonly'};
/** Which kind of Google credential GSC_SERVICE_ACCOUNT_JSON holds: 'user' (the dashboard's Google sign-in), 'service_account', or '' (none or unreadable). */
export function googleAuthKind(raw){
  if(!raw)return '';let j;try{j=JSON.parse(raw)}catch{return ''}
  return j?.type==='authorized_user'?'user':j?.type==='service_account'?'service_account':'';
}
export const GOOGLE_ERROR_CODES=['invalid_key','oauth_rejected','api_disabled','no_permission','quota','unreachable'];

/** A Google answer -> 'oauth_rejected' | 'api_disabled' | 'no_permission' | 'quota' | 'unreachable' | 'http_<n>'. */
export function classifyGoogleError(status,json){
  const s=Number(status)||0;if(!s)return 'unreachable';
  const e=json?.error,reasons=[...(Array.isArray(e?.details)?e.details:[]),...(Array.isArray(e?.errors)?e.errors:[])].map(d=>String(d?.reason||''));
  if((s===400||s===401)&&/^(invalid_grant|invalid_client|unauthorized_client)$/.test(typeof e==='string'?e:''))return 'oauth_rejected';
  if(s===429||reasons.some(r=>/^(quotaExceeded|rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED)$/.test(r))||e?.status==='RESOURCE_EXHAUSTED')return 'quota';
  if(s===403&&(reasons.some(r=>/^(SERVICE_DISABLED|accessNotConfigured|API_DISABLED)$/.test(r))))return 'api_disabled';
  if(s===403)return 'no_permission';
  return 'http_'+s;
}
export class GoogleError extends Error{
  constructor(code,status,label='Google'){super(`${label}: ${code}`);this.name='GoogleError';this.code=code;if(status)this.status=status}
  toJSON(){return {code:this.code,status:this.status}}
}
/** Any thrown value -> GoogleError with only a code (the raw message may quote the key or Google's reply). */
export function toGoogleError(e,label='Google'){
  if(e instanceof GoogleError)return e;
  if(e?.code==='invalid_key')return new GoogleError('invalid_key',0,label);
  if(e?.status)return new GoogleError(e.reason?classifyGoogleError(e.status,{error:e.reason}):e.status===200?'oauth_rejected':classifyGoogleError(e.status,null),e.status,label);
  return new GoogleError('unreachable',0,label);
}

export function googleSession(env,{fetchImpl=fetch,scopes=[GOOGLE_SCOPES.searchConsole],label='Google',timeoutMs=30000,maxAgeMs=45*60e3}={}){
  if(!env?.GSC_SERVICE_ACCOUNT_JSON)return null;
  const timed=(u,o={})=>fetchImpl(u,{...o,signal:o.signal||AbortSignal.timeout(timeoutMs)});
  let pending=null,mintedAt=0;
  const session={stats:{oauth:0,calls:0,errors:{}},error:null};
  const fail=e=>{const g=toGoogleError(e,label);session.error=g.code;session.stats.errors[g.code]=(session.stats.errors[g.code]||0)+1;return g};
  session.token=()=>{
    if(!pending||Date.now()-mintedAt>maxAgeMs){
      mintedAt=Date.now();session.stats.oauth++;
      // A refused or unusable key stays refused for the cycle; a network failure may be retried by the next call.
      pending=getToken(env,{scopes,fetchImpl:timed}).catch(e=>{const g=fail(e);if(g.code==='unreachable'||/^http_5/.test(g.code))pending=null;throw g});
    }
    return pending;
  };
  session.call=async(url,body,{method}={})=>{
    const token=await session.token();session.stats.calls++;
    let r;try{r=await timed(url,{method:method||(body?'POST':'GET'),headers:{Authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined})}
    catch{throw fail(new GoogleError('unreachable',0,label))}
    if(!r.ok){const j=await r.json().catch(()=>null);throw fail(new GoogleError(classifyGoogleError(r.status,j),r.status,label))}
    return r.json();
  };
  return session;
}

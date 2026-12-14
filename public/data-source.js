/**
 * Where the dashboard reads Autopilot's published data (Dec 2026: data publishing separated from code deploys).
 * Each cycle commits public/data/autopilot.json and vault.json to main with "[CF-Pages-Skip]", so a data-only commit no longer
 * rebuilds and redeploys Cloudflare Pages. The page therefore reads the newest committed copy from GitHub's public contents API
 * (raw, on main; unauthenticated, revalidated, so an unchanged file is a 304, which GitHub does not count against the rate limit),
 * and falls back to the copy deployed with the code (/data/<name>) when GitHub does not answer, refuses, or rate-limits.
 * The vault is AES-GCM sealed: where its bytes come from changes nothing about how it is opened or checked.
 * Only the production site and its preview deployments read from GitHub; any other host (local, tests) reads its own copy.
 * Bytes (measured 2026-12-14): the contents API sends the summary uncompressed (387 KB); raw.githubusercontent.com sends it gzip
 * (52 KB). So the page asks the API only for main's commit id (40 bytes, revalidated) and reads both files from the raw host at
 * that exact commit: the summary and the vault it binds (capabilities.vault_sha256) always come from the same commit, and a
 * commit-pinned URL never serves an older copy. The contents API remains the fallback when the raw host does not answer.
 */
export const DATA_REPO='douphealth/backlink-command-center';
export const GITHUB_DATA=name=>`https://api.github.com/repos/${DATA_REPO}/contents/public/data/${encodeURIComponent(name)}?ref=main`;
export const GITHUB_HEAD=`https://api.github.com/repos/${DATA_REPO}/commits/main`;
export const RAW_DATA=(sha,name)=>`https://raw.githubusercontent.com/${DATA_REPO}/${sha}/public/data/${encodeURIComponent(name)}`;
const NAMES=new Set(['autopilot.json','vault.json']);
const SHA1=/^[0-9a-f]{40}$/;
/** main's commit id, shared for HEAD_TTL so a summary and the vault read right after it come from the same commit. */
export const HEAD_TTL=60e3;
let head=null;
export function resetDataSource(){head=null;githubWaitUntil=0}
const SHA256=/^[0-9a-f]{64}$/;
async function readJson(r,name,expectedSha256){
  if(name==='vault.json'&&expectedSha256){if(!SHA256.test(expectedSha256))return null;const bytes=await r.arrayBuffer();if(bytes.byteLength>25*1024*1024)return null;
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');if(hash!==expectedSha256)return null;return JSON.parse(new TextDecoder().decode(bytes));}
  return r.json();
}
/** What each file must look like to be used: anything else from GitHub (an error body, a moved path) falls back to the deployed copy. */
const SHAPE={'autopilot.json':j=>!!j&&typeof j==='object'&&typeof j.generated_at==='string','vault.json':j=>!!j&&typeof j==='object'&&j.alg==='AES-256-GCM'};
/** Whether this host reads published data from GitHub: the production site and its *.pages.dev previews only. */
export const readsFromGitHub=host=>/(^|\.)backlink-command-center\.pages\.dev$/i.test(String(host||''));
let githubWaitUntil=0;
const hostNow=()=>{try{return globalThis.location?.hostname||''}catch{return ''}};
/**
 * The newest published copy of `name` (autopilot.json or vault.json): {json, source:'github'|'deployed'} or null when neither
 * has it. Throws Error('offline') with .offline only when both could not be reached at all (network down).
 */
export async function fetchData(name,{fetchImpl=globalThis.fetch,host=hostNow(),timeout=8000,expectedSha256=''}={}){
  if(!NAMES.has(name))throw Error('unknown data file');
  const signal=()=>typeof AbortSignal?.timeout==='function'?{signal:AbortSignal.timeout(timeout)}:{};
  // Rate-limited: GitHub is not asked again for data until its limit resets (the deployed copy answers meanwhile).
  const limited=r=>{if(!((r.status===403||r.status===429)&&(r.headers?.get?.('x-ratelimit-remaining')==='0'||r.status===429)))return false;
    const retry=r.headers?.get?.('retry-after'),retryAt=retry?(Number.isFinite(Number(retry))?Date.now()+Number(retry)*1000:Date.parse(retry)):NaN,reset=Number(r.headers?.get?.('x-ratelimit-reset'))*1000;
    githubWaitUntil=Math.min(Date.now()+3600e3,Math.max(Date.now()+1000,Number.isFinite(retryAt)?retryAt:0,Number.isFinite(reset)&&reset>Date.now()?reset:0,!retry&&!(reset>Date.now())?Date.now()+15*60e3:0));return true};
  if(readsFromGitHub(host)&&Date.now()>=githubWaitUntil){
    // 1. main's commit id (a safelisted Accept header only: no CORS preflight), then the compressed raw file at that commit.
    try{
      if(!head||Date.now()-head.at>HEAD_TTL){
        const r=await fetchImpl(GITHUB_HEAD,{cache:'no-cache',headers:{Accept:'application/vnd.github.sha'},...signal()});
        const sha=r.ok?(await r.text().catch(()=>'')).trim():'';
        if(SHA1.test(sha))head={sha,at:Date.now()};else if(limited(r))head=null;
      }
      if(head){
        const r=await fetchImpl(RAW_DATA(head.sha,name),{...signal()});
        if(r.ok){const json=await readJson(r,name,expectedSha256).catch(()=>null);if(SHAPE[name](json))return {json,source:'github'}}
      }
    }catch{} // the raw host unreachable or too slow: the contents API, then the deployed copy
  }
  if(readsFromGitHub(host)&&Date.now()>=githubWaitUntil){
    try{
      const r=await fetchImpl(GITHUB_DATA(name),{cache:'no-cache',headers:{Accept:'application/vnd.github.raw+json'}, // a safelisted header only: no CORS preflight
        ...(typeof AbortSignal?.timeout==='function'?{signal:AbortSignal.timeout(timeout)}:{})});
      if(r.ok){const json=await readJson(r,name,expectedSha256).catch(()=>null);if(SHAPE[name](json))return {json,source:'github'}}
      else limited(r);
    }catch{} // GitHub unreachable or too slow: the deployed copy answers instead
  }
  try{
    const r=await fetchImpl('/data/'+name,{cache:'no-cache'});
    if(!r.ok||!(r.headers.get('content-type')||'').includes('json'))return null;
    const json=await readJson(r,name,expectedSha256).catch(()=>null);return SHAPE[name](json)?{json,source:'deployed'}:null;
  }catch{const err=Error('offline');err.offline=true;throw err}
}

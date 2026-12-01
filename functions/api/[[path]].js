/**
 * Cloudflare Pages API for the dashboard: health, readiness, setup and the public asset check. Every /api/* answer is
 * JSON, never the SPA's HTML. There is no server-side database or sign-in (the single-Worker + D1 backend was removed,
 * RC-7): the dashboard's manual records live in the browser, and Autopilot runs in GitHub Actions. /api/setup always
 * answers browser_workspace, which the dashboard boots on (public/app.js). The free AI writer has its own routes under
 * functions/api/ai/v1.
 */
import {SITES} from '../_lib/sites.js';

const HEADERS={
  'content-type':'application/json; charset=utf-8',
  'cache-control':'no-store, private',
  'x-content-type-options':'nosniff',
  'x-robots-tag':'noindex, nofollow, noarchive',
  'referrer-policy':'no-referrer',
};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:HEADERS});
const stamp=()=>new Date().toISOString();

async function checkPortfolioSite(domain,context){
  if(!/^[a-z0-9.-]{4,255}$/.test(domain))return json({detail:'Invalid site'},422);
  const site=SITES.find(s=>s.domain===domain);
  if(!site)return json({detail:'Unknown portfolio site'},404);
  // Public preconfigured URLs only: the browser cannot provide an arbitrary host.
  const targets=site.assets.slice(0,3);
  const cache=typeof caches!=='undefined'?caches.default:null;
  const cacheKey=new Request(`https://linkforge-public-check.invalid/${encodeURIComponent(domain)}`);
  if(cache){try{const hit=await cache.match(cacheKey);if(hit)return hit;}catch{ /* caching is best-effort */ }}
  const checked=await Promise.all(targets.map(async url=>{
    const u=new URL(url);
    if(u.protocol!=='https:'||u.username||u.password)return {url,status:0,detail:'Unsafe URL'};
    try{
      const res=await fetch(url,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(7000),headers:{'User-Agent':'LinkForge-Portfolio-Health/1.0'}});
      return {url,status:res.status,detail:res.status===200?'HTTP 200':res.status>=300&&res.status<400?'Redirect — target not verified':`HTTP ${res.status}`};
    }catch{return {url,status:0,detail:'Request blocked or timed out'};}
  }));
  const body=json({site:domain,checked_at:stamp(),checks:checked,origin:'Public HEAD checks, not SEO or backlink verification'});
  if(cache){try{const c=body.clone();c.headers.set('cache-control','public, max-age=300');context.waitUntil?.(cache.put(cacheKey,c));}catch{ /* ignore */ }}
  return body;
}
export async function onRequest(context){
  const {request}=context,url=new URL(request.url);
  const route=url.pathname.replace(/^\/api\/?/,'');
  // Liveness is not readiness: the dashboard is available even though no server-side backend exists.
  if(request.method==='GET'&&route==='health'){
    return json({
      status:'ok',
      service:'Backlink Command Center Pages API',
      dashboard:'available',
      mode:'browser_workspace',
      backend_ready:false,
      database_bound:false,
      authentication_configured:false,
      automation_ready:false,
      note:'The dashboard is available. Autopilot runs in GitHub Actions; manual records are stored in this browser.',
      checked_at:stamp(),
    });
  }
  if(request.method==='GET'&&route==='readiness')return json({ready:false,backend_ready:false,reason:'No server-side backend: Autopilot runs in GitHub Actions'},503);
  if(request.method==='GET'&&route==='setup'){
    return json({mode:'browser_workspace',deployment:'cloudflare_pages',database_bound:false,auth_ready:false,
      browser_workspace_available:true,cloud_automation_available:false,no_admin_password:true,
      message:'Dashboard ready. Manual records are stored in this browser; Autopilot runs in GitHub Actions and publishes its results here.'});
  }
  if(request.method==='GET'&&route==='asset-check')return checkPortfolioSite(url.searchParams.get('domain')||'',context);
  return json({detail:'No server-side backend. The dashboard uses the on-device workspace without DataForSEO calls or email sending.',mode:'browser_workspace'},503);
}

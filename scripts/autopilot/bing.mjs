/**
 * Bing Webmaster Tools URL Submission (JSON API, key from BING_WEBMASTER_API_KEY).
 * Bing's index also feeds Copilot, DuckDuckGo, Yahoo and ChatGPT's web search, so getting new and
 * changed pages into it quickly is the most direct free lever on AI-answer visibility.
 *
 * Once a day per site: read the daily quota, then submit (most valuable first) pages that are new,
 * changed since their last submission, or not indexed by Google. Bing's API takes the key as a query
 * parameter by design; it is never logged or published.
 */
import {normUrl,NOW,ageDays} from './util.mjs';
import {publishedUrl} from './searchconsole.mjs';

const BASE='https://ssl.bing.com/webmaster/api.svc/json/';
const scrub=(s,key)=>String(s||'').split(key||'\u0000').join('[key]').slice(0,160);
/** Changed since the last submission: lastmods compared as times (UTC offsets differ); unreadable values compare as text, as before. */
const newer=(now,before)=>{const a=Date.parse(now),b=Date.parse(before);return Number.isFinite(a)&&Number.isFinite(b)?a>b:now>before};

export async function bingCall(method,{key,fetchImpl=fetch,query={},body}){
  const url=BASE+method+'?'+new URLSearchParams({...query,apikey:key});
  const r=await fetchImpl(url,{method:body?'POST':'GET',headers:{Accept:'application/json',...(body?{'Content-Type':'application/json; charset=utf-8'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
  const data=await r.json().catch(()=>null);
  return {status:r.status,data};
}

/** Pick the URLs worth a submission today, most valuable first. */
export function bingCandidates({site,crawl,submitted={},indexStatus={},ranked=[]}){
  const promo=new Map(ranked.filter(a=>a.site===site).map(a=>[normUrl(a.url),a.promotion||0]));
  const pages=(crawl.find(c=>c.site===site)?.pages||[]).filter(p=>p.status===200&&!p.noindex&&(!p.canonical||normUrl(p.canonical)===normUrl(p.final_url||p.url)));
  const out=[];
  for(const p of pages){
    const url=publishedUrl(p,site),key=normUrl(url),prev=submitted[key],changed=p.lastmod||p.modified||'';
    const notIndexed=indexStatus[key]&&indexStatus[key].class!=='indexed';
    const due=!prev||(changed&&newer(changed,prev.lastmod||''))||(notIndexed&&ageDays(prev.at)>30);
    if(!due)continue;
    out.push({url,key,lastmod:changed,score:(notIndexed?1000:0)+(prev?0:300)+(promo.get(key)||0)+(changed?Math.max(0,60-ageDays(changed)):0)});
  }
  return out.sort((a,b)=>b.score-a.score);
}

export async function submitToBing({state,env,sites,crawl,ranked=[],fetchImpl=fetch,perSiteMax=100,deadline=Infinity,log=()=>{}}){
  const key=env.BING_WEBMASTER_API_KEY;if(!key)return {skipped:'BING_WEBMASTER_API_KEY not set'};
  state.bing??={submitted:{},days:{},errors:{}};state.bing.verified??={};
  const today=NOW().slice(0,10),stats={sites:0,submitted:0,quota_left:{},errors:{},missing:[],unreachable:[]};
  for(const s of sites){
    if(Date.now()>deadline)break;
    if(state.bing.days[s.domain]===today)continue; // once a day per site
    // Bing registers sites by the URL they were added with; try the common forms.
    // A site is missing only when Bing answers definitely (4xx, or 200 without data) for every form; a 5xx, 429, timeout or
    // network failure is an outage that says nothing about the key or the site ('unreachable': verified state is kept).
    let siteUrl=null,quota=null,lastErr='',down=false;
    for(const cand of [`https://${s.domain}/`,`https://www.${s.domain}/`]){
      try{const q=await bingCall('GetUrlSubmissionQuota',{key,fetchImpl,query:{siteUrl:cand}});
        if(q.status===200&&q.data?.d){siteUrl=cand;quota=Number(q.data.d.DailyQuota)||0;break}
        if(q.status>=500||q.status===429||q.status===408)down=true;
        lastErr=`HTTP ${q.status} ${scrub(q.data?.Message||q.data?.ErrorCode,key)}`.trim();
      }catch(e){down=true;lastErr='network '+scrub(e.name==='TimeoutError'?'timeout':'failure',key)}
    }
    if(!siteUrl&&down){state.bing.errors[s.domain]={error:lastErr,at:NOW(),stage:'unreachable'};stats.errors[s.domain]=lastErr;stats.unreachable.push(s.domain);continue}
    if(!siteUrl){state.bing.errors[s.domain]={error:lastErr||'site not found in Bing Webmaster Tools',at:NOW(),stage:'quota'};delete state.bing.verified[s.domain];stats.errors[s.domain]=state.bing.errors[s.domain].error;stats.missing.push(s.domain);continue}
    stats.quota_left[s.domain]=quota;delete state.bing.errors[s.domain];state.bing.verified[s.domain]=today;
    const picks=bingCandidates({site:s.domain,crawl,submitted:state.bing.submitted,indexStatus:state.index_status||{},ranked}).slice(0,Math.min(quota,perSiteMax,500));
    state.bing.days[s.domain]=today;stats.sites++;
    if(!picks.length)continue;
    const body={siteUrl,urlList:picks.map(p=>p.url)};
    // Microsoft's docs spell the method both ways; the JSON service is tried with each.
    let res=await bingCall('SubmitUrlBatch',{key,fetchImpl,body}).catch(()=>null);
    if(!res||res.status===404)res=await bingCall('SubmitUrlbatch',{key,fetchImpl,body}).catch(()=>null);
    if(res?.status===200){for(const p of picks)state.bing.submitted[p.key]={at:NOW(),lastmod:p.lastmod||''};stats.submitted+=picks.length;stats.quota_left[s.domain]=quota-picks.length}
    else{const e=`submit HTTP ${res?.status||'network'} ${scrub(res?.data?.Message||res?.data?.ErrorCode,key)}`.trim();state.bing.errors[s.domain]={error:e,at:NOW(),stage:'submit'};stats.errors[s.domain]=e;delete state.bing.days[s.domain]}
  }
  for(const [u,x] of Object.entries(state.bing.submitted))if(ageDays(x.at)>400)delete state.bing.submitted[u];
  log(`bing url submission: ${stats.submitted} URLs submitted across ${stats.sites} sites${Object.keys(stats.errors).length?`; issues: ${Object.entries(stats.errors).map(([d,e])=>d+' ('+e+')').join(', ')}`:''}`);
  return stats;
}

/**
 * Bing connection status from the quota reads (no extra API call): {key, status, sites_ok, missing:[own domains], unreachable?}.
 * status: 'missing' (no key), 'unchecked' (no quota read yet), 'connected', 'partial' (some sites unknown to Bing),
 * 'rejected' (every quota read was refused: the key is wrong or no site is verified), 'unreachable' (Bing was down for every
 * site not otherwise known: an outage, not a verdict). `unreachable` lists own domains whose last read hit an outage, when any.
 */
export function bingStatus({state,env,sites}){
  const key=!!env?.BING_WEBMASTER_API_KEY,b=state?.bing||{},own=new Set(sites.map(s=>s.domain));
  if(!key)return {key,status:'missing',sites_ok:0,missing:[]};
  const stage=st=>Object.entries(b.errors||{}).filter(([d,x])=>own.has(d)&&x?.stage===st).map(([d])=>d).sort();
  const missing=stage('quota'),unreachable=stage('unreachable');
  const sites_ok=Object.keys(b.verified||{}).filter(d=>own.has(d)&&!missing.includes(d)&&!unreachable.includes(d)).length;
  const status=!sites_ok&&!missing.length&&!unreachable.length?'unchecked':!sites_ok&&unreachable.length?'unreachable':!sites_ok?'rejected':missing.length?'partial':'connected';
  return {key,status,sites_ok,missing,...(unreachable.length?{unreachable}:{})};
}

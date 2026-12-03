/**
 * Google Analytics 4, observed data per own site, through the Search Console service account (read-only analytics scope,
 * its own session so Search Console never depends on it). Once per UTC day per site:
 *  - discovery: Admin API accountSummaries + dataStreams; a web stream's defaultUri host maps the property to our domain,
 *  - report (Data API runReport, 28 days to yesterday): sessions, engaged sessions, key events and revenue per landing page
 *    and channel; retried once without totalRevenue when revenue metrics are restricted for the service account,
 *  - AI-assistant referrals (sessionSource) and outbound click-outs (click events with outbound=true; GA-7).
 * A property with no rows records tracking:false (never zeros). Errors are codes (google.mjs). No user-level dimensions.
 * Revenue, pages and link domains stay in the vault; analyticsSummary() is the public, counts-only view.
 *
 * Wave-2 wiring: stage 'analytics' (vault only) -> ga4Daily({session:analyticsSession(env,{fetchImpl}),state,sites,deadline,log});
 * summary.analytics=analyticsSummary(state.ga4,sites); history day adds analyticsTotals(state.ga4).
 */
import {googleSession,GOOGLE_SCOPES} from './google.mjs';
import {pool,normUrl,rootDomain} from './util.mjs';

const ADMIN='https://analyticsadmin.googleapis.com/v1beta',DATA='https://analyticsdata.googleapis.com/v1beta';
const DAY=864e5,iso=ms=>new Date(ms).toISOString().slice(0,10);
/** Every dimension and metric this module may request: page, channel, source and link level only. */
export const GA4_DIMENSIONS=['landingPage','sessionDefaultChannelGroup','sessionSource','pagePath','linkDomain'];
export const GA4_METRICS=['sessions','engagedSessions','keyEvents','totalRevenue','eventCount'];
const PERMANENT=new Set(['api_disabled','no_permission','oauth_rejected','invalid_key']);

export const analyticsSession=(env,{fetchImpl=fetch}={})=>googleSession(env,{fetchImpl,scopes:[GOOGLE_SCOPES.analytics],label:'Google Analytics'});

const AI=[['chatgpt',/(^|\.)(chatgpt\.com|chat\.openai\.com)$|^chatgpt$/],['perplexity',/(^|\.)perplexity\.ai$|^perplexity$/],['copilot',/^copilot\.microsoft\.com$|^copilot$/],
  ['gemini',/^(gemini|bard)\.google\.com$|^gemini$/],['claude',/^claude\.ai$/]];
/** sessionSource -> 'chatgpt' | 'perplexity' | 'copilot' | 'gemini' | 'claude' | null. */
export function aiReferrer(source){const s=String(source||'').toLowerCase().trim();return AI.find(([,re])=>re.test(s))?.[0]||null}

/**
 * {domain:'properties/<id>'} for our domains, from the web streams the service account can read (the first match).
 * `all:true` -> {domain:['properties/<id>',...]}: every property with a web stream for the domain, in listing order
 * (an owner may keep an old, empty property next to the live one).
 */
export async function ga4Properties({session,sites,maxProperties=100,all=false}){
  const own=new Set(sites.map(s=>s.domain)),props=[],out={};
  let token='';
  for(let page=0;page<5;page++){
    const j=await session.call(`${ADMIN}/accountSummaries?pageSize=200${token?'&pageToken='+encodeURIComponent(token):''}`);
    for(const a of j.accountSummaries||[])for(const p of a.propertySummaries||[])if(/^properties\/\d+$/.test(p.property||''))props.push(p.property);
    token=j.nextPageToken;if(!token)break;
  }
  for(const p of props.slice(0,maxProperties)){
    for(const s of (await session.call(`${ADMIN}/${p}/dataStreams?pageSize=50`)).dataStreams||[]){
      const uri=s.webStreamData?.defaultUri;if(!uri)continue;
      let host='';try{host=rootDomain(new URL(/^https?:\/\//i.test(uri)?uri:'https://'+uri).hostname)}catch{}
      if(own.has(host)&&!(out[host]||=[]).includes(p))out[host].push(p);
    }
  }
  return all?out:Object.fromEntries(Object.entries(out).map(([d,l])=>[d,l[0]]));
}

/** runReport rows -> [{<dimension>:value,...,<metric>:number}]. */
export function reportRows(json){
  const dh=(json?.dimensionHeaders||[]).map(d=>d.name),mh=(json?.metricHeaders||[]).map(m=>m.name);
  return (json?.rows||[]).map(r=>({...Object.fromEntries(dh.map((n,i)=>[n,r.dimensionValues?.[i]?.value??''])),...Object.fromEntries(mh.map((n,i)=>[n,Number(r.metricValues?.[i]?.value)||0]))}));
}
const named=list=>list.map(name=>({name}));
const pageUrl=(domain,path)=>/^\/[^\s]*$/.test(path||'')?normUrl(`https://${domain}${path}`):'';
const add=(o,k,v)=>{o[k]=(o[k]||0)+v};

/** One property's day: main report (with the revenue retry), AI referrals and outbound clicks. */
async function siteReport({session,domain,property,range,day,topPages}){
  const run=body=>session.call(`${DATA}/${property}:runReport`,{dateRanges:[range],...body});
  const base={dimensions:named(['landingPage','sessionDefaultChannelGroup']),limit:10000,metricAggregations:['TOTAL']};
  const head={day,property,from:range.startDate,to:range.endDate};
  let json,revenue='observed';
  try{json=await run({...base,metrics:named(['sessions','engagedSessions','keyEvents','totalRevenue'])})}
  catch(e){
    // Revenue metrics hidden from this user ("No Revenue Metrics"): the same report without them.
    if(e.status!==400&&e.status!==403||e.code==='api_disabled')throw e;
    json=await run({...base,metrics:named(['sessions','engagedSessions','keyEvents'])});revenue='restricted';
  }
  if((json?.metadata?.schemaRestrictionResponse?.activeMetricRestrictions||[]).some(r=>r.metricName==='totalRevenue'))revenue='restricted';
  const rows=reportRows(json);
  if(!rows.length&&!Number(json?.rowCount))return {...head,tracking:false,reason:'no_data'};
  const t=reportRows({metricHeaders:json.metricHeaders,rows:json.totals?.length?[json.totals[0]]:[]})[0]
    ||rows.reduce((s,r)=>{for(const m of GA4_METRICS)if(m in r)add(s,m,r[m]);return s},{});
  const pages=new Map();let organic=0;
  for(const r of rows){
    const isOrganic=r.sessionDefaultChannelGroup==='Organic Search';if(isOrganic)organic+=r.sessions;
    const url=pageUrl(domain,r.landingPage);if(!url)continue;
    const p=pages.get(url)||{url,sessions:0,organic_sessions:0,key_events:0,...(revenue==='observed'?{revenue:0}:{})};
    p.sessions+=r.sessions;if(isOrganic)p.organic_sessions+=r.sessions;p.key_events+=r.keyEvents;if(revenue==='observed')p.revenue+=r.totalRevenue||0;
    pages.set(url,p);
  }
  const out={...head,tracking:true,sessions_28d:t.sessions||0,engaged_sessions_28d:t.engagedSessions||0,organic_sessions_28d:organic,key_events_28d:t.keyEvents||0,revenue,
    ...(revenue==='observed'?{revenue_28d:Math.round((t.totalRevenue||0)*100)/100}:{}),
    ...(Number(json.rowCount)>rows.length?{truncated:true}:{}),
    pages:[...pages.values()].sort((a,b)=>b.sessions-a.sessions||a.url.localeCompare(b.url)).slice(0,topPages)};
  // AI assistants as referrers (REV-2).
  try{
    const src=reportRows(await run({dimensions:named(['sessionSource']),metrics:named(['sessions','keyEvents']),limit:1000,orderBys:[{metric:{metricName:'sessions'},desc:true}]}));
    const ai={};for(const r of src){const k=aiReferrer(r.sessionSource);if(!k)continue;ai[k]??={sessions:0,key_events:0};ai[k].sessions+=r.sessions;ai[k].key_events+=r.keyEvents}
    out.ai_referrals=ai;out.ai_referral_sessions_28d=Object.values(ai).reduce((n,x)=>n+x.sessions,0);
  }catch(e){out.ai_referrals_error=e.code||'unreachable'}
  // Outbound click-outs (enhanced measurement): observed, or 'not_tracked' when no such events exist (GA-7).
  try{
    const ev=f=>({filter:{fieldName:f[0],stringFilter:{matchType:'EXACT',value:f[1]}}});
    const clicks=reportRows(await run({dimensions:named(['pagePath','linkDomain']),metrics:named(['eventCount']),limit:10000,
      dimensionFilter:{andGroup:{expressions:[ev(['eventName','click']),ev(['outbound','true'])]}}}));
    if(!clicks.length)out.outbound='not_tracked';
    else{
      const by=new Map();
      for(const r of clicks){const url=pageUrl(domain,r.pagePath);if(!url)continue;const x=by.get(url)||{url,clicks:0,d:{}};x.clicks+=r.eventCount;add(x.d,r.linkDomain||'(not set)',r.eventCount);by.set(url,x)}
      out.outbound='observed';out.outbound_clicks_28d=clicks.reduce((n,r)=>n+r.eventCount,0);
      out.outbound_pages=[...by.values()].sort((a,b)=>b.clicks-a.clicks).slice(0,50).map(x=>({url:x.url,clicks:x.clicks,domains:Object.entries(x.d).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([d])=>d)}));
    }
  }catch(e){out.outbound=e.code||'unreachable'}
  return out;
}

/**
 * Observed GA4 data into state.ga4 {properties:{day,map}, by_site:{domain:{day,tracking,...}}, error}, once per UTC day per site.
 * A permanent error (API disabled, no permission) waits for the next day; a transient one is retried next cycle.
 * -> {sites,tracking,no_data,no_property,cached,errors:{domain:code},error}
 */
export async function ga4Daily({session,state,sites,now=Date.now(),deadline=Infinity,topPages=200,maxCandidates=3,log=()=>{}}){
  state.ga4??={};const g=state.ga4;g.by_site??={};
  const day=iso(now),range={startDate:iso(now-28*DAY),endDate:iso(now-DAY)};
  const todo=sites.filter(s=>g.by_site[s.domain]?.day!==day);
  const stats={sites:sites.length,tracking:0,no_data:0,no_property:0,cached:sites.length-todo.length,errors:{},error:null};
  const tally=()=>{for(const s of sites){const x=g.by_site[s.domain];if(x?.tracking)stats.tracking++;else if(x?.reason==='no_data')stats.no_data++;else if(x?.reason==='no_property')stats.no_property++}return stats};
  if(!todo.length||!session)return tally();
  if(g.properties?.day!==day){
    if(g.discovery_error?.day===day){stats.error=g.error;return tally()}
    try{const cand=await ga4Properties({session,sites,all:true});g.properties={day,map:Object.fromEntries(Object.entries(cand).map(([d,l])=>[d,l[0]])),candidates:cand};delete g.error;delete g.discovery_error}
    catch(e){const code=e.code||'unreachable';g.error=stats.error=code;if(PERMANENT.has(code))g.discovery_error={day,code};log(`google analytics: property discovery failed (${code})`);return tally()}
  }
  const map=g.properties.map||{},cands=g.properties.candidates||{};
  await pool(todo,4,async s=>{
    if(Date.now()>deadline)return;
    // Every property streaming this site (old state: the single mapped one); the one that had data last time is asked first.
    const prev=g.by_site[s.domain],list=[...new Set([...(cands[s.domain]||[]),map[s.domain]].filter(Boolean))].slice(0,maxCandidates);
    if(!list.length){g.by_site[s.domain]={day,tracking:false,reason:'no_property'};return}
    if(prev?.tracking&&list.includes(prev.property))list.sort((a,b)=>(b===prev.property)-(a===prev.property));
    try{
      // The first candidate with data wins; an empty one is no_data only when every candidate is empty; an error with no
      // data anywhere is an error (the last observed numbers are kept), not no_data.
      let empty=null,err=null,got=null;
      for(const property of list){
        try{const r=await siteReport({session,domain:s.domain,property,range,day,topPages});if(r.tracking){got=r;break}empty??=r}
        catch(e){err??=e}
      }
      if(!got&&err)throw err;
      g.by_site[s.domain]=got||empty;
    }
    catch(e){
      const code=e.code||'unreachable',prev=g.by_site[s.domain];stats.errors[s.domain]=code;
      // Keep the last observed numbers (labelled by their own from/to); only a permanent error closes the day.
      g.by_site[s.domain]={...(prev?.tracking?prev:{tracking:false,property:list[0]}),error:code,...(PERMANENT.has(code)?{day}:{day:prev?.tracking?prev.day:null})};
    }
  });
  tally();
  log(`google analytics: ${stats.tracking} sites tracked, ${stats.no_data} without data, ${stats.no_property} without a property${Object.keys(stats.errors).length?`; errors: ${Object.entries(stats.errors).map(([d,c])=>d+' ('+c+')').join(', ')}`:''}`);
  return stats;
}

/** Public, per own site, counts and codes only: no revenue, pages, link domains or property ids. null before the first run. */
export function analyticsSummary(ga4,sites){
  if(!ga4?.by_site)return null;
  return sites.map(s=>{
    const x=ga4.by_site[s.domain];if(!x)return {site:s.domain,tracking:null};
    const dates=x.from?{from:x.from,to:x.to}:{};
    if(!x.tracking)return {site:s.domain,tracking:false,...(x.reason?{reason:x.reason}:{}),...(x.error?{error:x.error}:{}),...dates};
    const n=k=>Number.isFinite(x[k])?{[k]:x[k]}:{};
    return {site:s.domain,tracking:true,...n('sessions_28d'),...n('organic_sessions_28d'),...n('key_events_28d'),...n('ai_referral_sessions_28d'),...n('outbound_clicks_28d'),...(x.error?{error:x.error}:{}),...dates};
  });
}
/** History day fields: totals over tracked sites ({} when none is tracked). */
export function analyticsTotals(ga4){
  const t=Object.values(ga4?.by_site||{}).filter(x=>x?.tracking);if(!t.length)return {};
  return {ga4_sessions_28d:t.reduce((n,x)=>n+(x.sessions_28d||0),0),ga4_key_events_28d:t.reduce((n,x)=>n+(x.key_events_28d||0),0)};
}

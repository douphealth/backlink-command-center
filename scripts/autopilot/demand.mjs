/**
 * Real demand signals per owned URL. Search Console (free, exact) wins; DataForSEO
 * page-traffic estimates fill sites without GSC access. Results are cached in the
 * private state so paid lookups run at most weekly per site.
 */
import {gscClient,queryAll} from './searchconsole.mjs';
import {normUrl,ageDays,NOW,pool} from './util.mjs';

/**
 * 90 days of Search Console page rows per site (every row, up to 25,000), 4 sites at a time.
 * gscDemand(sites,env,log,{client,fetchImpl}): pass the cycle's gscClient as `client` so demand shares its one token, its /sites
 * listing and its daily cache (null = Search Console is not connected this cycle). Without `client` it builds its own.
 */
export async function gscDemand(sites,env,log=()=>{},opts={}){
  let client=opts.client;
  if(client===undefined){
    if(!env?.GSC_SERVICE_ACCOUNT_JSON)return {};
    try{client=await gscClient(env,{fetchImpl:opts.fetchImpl})}catch(e){log('gsc: '+e.message);return {}}
  }
  if(!client)return {};
  const end=new Date(Date.now()-3*864e5),start=new Date(end.getTime()-89*864e5);
  const body={startDate:start.toISOString().slice(0,10),endDate:end.toISOString().slice(0,10),dimensions:['page'],type:'web'};
  const per=await pool(sites,4,async s=>{
    const prop=client.property(s.domain);
    if(!prop){log(`gsc: no access to ${s.domain}`);return null}
    try{
      const rows=await queryAll(client,prop,body),out=[];
      for(const r of rows){const url=normUrl(r.keys?.[0]);if(url)out.push([url,{source:'gsc',impressions:r.impressions,clicks:r.clicks,ctr:r.ctr,position:r.position}])}
      log(`gsc: ${s.domain} ${out.length} pages${rows.stale?` (live query failed; data to ${rows.stale.to})`:''}`);
      return out;
    }catch(e){log(`gsc: ${s.domain} ${e.message}`);return null}
  });
  await client.flush?.();
  // Merged in site order, so the map is the same however the parallel queries finish.
  return Object.fromEntries(per.filter(Array.isArray).flat());
}
/** DataForSEO page-traffic estimates per owned URL, each dated with the lookup it came from (as_of). */
// A site's ranking pages change slowly: refreshed every 14 days, at most `perCycle` sites a cycle (the stalest first), so this
// lookup never takes a day's budget from the link gap (dataforseo.mjs RESERVE) and its cost is spread over the fortnight.
export async function dfsDemand(sites,dfs,state,{covered=new Set(),maxAgeDays=14,perCycle=2,log=()=>{}}={}){
  state.demand_cache??={};
  const out={},age=s=>state.demand_cache[s.domain]?ageDays(state.demand_cache[s.domain].at):Infinity;
  const due=new Set(sites.filter(s=>!covered.has(s.domain)&&age(s)>maxAgeDays).sort((a,b)=>age(b)-age(a)).slice(0,perCycle).map(s=>s.domain));
  for(const s of sites){
    if(covered.has(s.domain))continue;
    let entry=state.demand_cache[s.domain];
    if(due.has(s.domain)&&dfs.canSpend('relevant_pages')){
      // A failed lookup (null) keeps the cached pages: one provider error must not wipe a week of demand data.
      const items=await dfs.relevantPages(s.domain);
      if(Array.isArray(items)){entry={at:NOW(),items:items.slice(0,150)};state.demand_cache[s.domain]=entry;log(`dataforseo demand: ${s.domain} ${items.length} ranking pages`)}
      else if(entry)log(`dataforseo demand: ${s.domain} lookup failed; keeping the pages cached ${Math.round(ageDays(entry.at))} days ago`);
    }
    // as_of: when DataForSEO gave these estimates (AEO-7); the cache can outlive its week when lookups cannot be paid for.
    for(const x of entry?.items||[]){const url=normUrl(x.url);if(url)out[url]={source:'dataforseo',...x,as_of:entry.at||null}}
  }
  return out;
}

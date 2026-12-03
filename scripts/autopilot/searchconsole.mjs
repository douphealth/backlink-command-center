/**
 * Google Search Console intelligence (service account, read-only scope):
 *  - index monitor: real index status of important pages via the URL Inspection API
 *    (quota: 2,000 inspections/day per property; we use a small, rotating share),
 *  - search performance: clicks / impressions / position per site, tracked over time.
 * Everything published is about the owner's own URLs; no credentials or private data.
 */
import {readFile,writeFile,readdir,mkdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {googleSession,GoogleError} from './google.mjs';
import {pool,normUrl,ageDays,NOW,sameSite,hostOf} from './util.mjs';
/**
 * The exact URL the site publishes (its canonical when it is on the same site). Google and Bing treat
 * /page and /page/ as different URLs, so the normalised form (no trailing slash) is only a lookup key.
 */
export function publishedUrl(p,domain){
  const c=p.canonical;if(c&&sameSite(hostOf(c),domain))return c;
  return p.final_url||p.url;
}

const API='https://searchconsole.googleapis.com';
const DAY_MS=864e5,isoDay=ms=>new Date(ms).toISOString().slice(0,10);
/** Search Analytics' newest final day (data lags ~3 days): one value per UTC day, so it keys the daily cache. */
export const gscEndDate=(now=Date.now())=>isoDay(now-3*DAY_MS);
const dayDiff=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/DAY_MS);

/**
 * Per-UTC-day cache of Search Analytics answers in `<dir>/gsc-<endDate>.json` (owner URL metrics only; it lives in the Actions
 * cache directory, never in the vault or the published summary). A query ending on today's endDate is asked once a day; when a
 * live query fails, the same query (same span) from the previous file is used and labelled with its own dates. A missing or
 * corrupt file just means live queries. `write:false` (dry runs) reads but never writes.
 */
export function gscCache(dir,{write=true,now=Date.now()}={}){
  const end=gscEndDate(now),file=join(dir,`gsc-${end}.json`);
  let cur={v:1,end,entries:{}},prev=null,dirty=false;
  const read=async f=>{try{const j=JSON.parse(await readFile(f,'utf8'));return j&&typeof j.entries==='object'&&j.entries&&!Array.isArray(j.entries)?j:null}catch{return null}};
  const files=async()=>{try{return (await readdir(dir)).filter(f=>/^gsc-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort()}catch{return []}};
  const ready=(async()=>{
    cur=await read(file)||cur;if(cur.end!==end)cur={v:1,end,entries:{}};
    const older=(await files()).filter(f=>f<`gsc-${end}.json`).pop();if(older)prev=await read(join(dir,older));
  })();
  return {end,file,
    async get(key){await ready;return cur.entries[key]?.d},
    async set(key,stale,d,range){await ready;cur.entries[key]={s:stale,...(range?{r:range}:{}),d};dirty=true},
    /** The same query from the previous day's file: {d, from, to} or null. */
    async stale(staleKey){await ready;const e=prev&&Object.values(prev.entries).find(x=>x?.s===staleKey);
      // A file is named after its endDate, three days before the day it was written: `fetched` is that day.
      return e?{d:e.d,from:e.r?.from||null,to:e.r?.to||prev.end,fetched:Number.isFinite(Date.parse(prev.end))?isoDay(Date.parse(prev.end)+3*DAY_MS):null}:null},
    async flush(){
      await ready;if(!write||!dirty)return false;
      await mkdir(dir,{recursive:true});await writeFile(file,JSON.stringify(cur));dirty=false;
      // Keep today's file and the newest older one (the fallback); older days are never read again.
      const keep=new Set([`gsc-${end}.json`,(await files()).filter(f=>f<`gsc-${end}.json`).pop()]);
      for(const f of await files())if(!keep.has(f))await unlink(join(dir,f)).catch(()=>{});
      return true;
    },
  };
}

/**
 * Search Console client for one cycle. One session (one OAuth token) and one /sites listing serve demand, the index monitor,
 * search performance and the sitemap check. Throws a GoogleError {code,status} when the key is refused or /sites fails.
 *   gscClient(env,{fetchImpl,session,cacheDir,cacheWrite,now}) -> null without a key, else
 *   {property(domain), query(prop,body), inspect(prop,url), sitemaps(prop,{sitemapIndex}), flush(), properties, stats, session}
 * `cacheDir` (off by default) turns on the daily Search Analytics and sitemap cache (gscCache).
 */
export async function gscClient(env,{fetchImpl=fetch,session,cacheDir=null,cacheWrite=true,now=Date.now()}={}){
  session??=googleSession(env,{fetchImpl,label:'Search Console'});
  if(!session)return null;
  const call=(path,body)=>session.call(API+path,body);
  const entries=((await call('/webmasters/v3/sites')).siteEntry||[]).filter(p=>p&&p.permissionLevel!=='siteUnverifiedUser');
  const cache=cacheDir?gscCache(cacheDir,{write:cacheWrite,now}):null,stats={queries:0,cached:0,stale:0,sitemaps:0};
  // A query is cached only when it ends on today's endDate; the stale key drops the dates but keeps the span.
  // `staleOnly` (with the failed query's error code): skip the live call and read the previous day's answer, so a result made of
  // several queries can come from one window; throws when there is none.
  const cached=async(kind,prop,body,live,staleOnly=null)=>{
    const daily=cache&&(kind!=='query'||body?.endDate===cache.end);
    if(!daily){if(staleOnly)throw new GoogleError(staleOnly,0,'Search Console');return live()}
    const {startDate,endDate,...rest}=body||{},key=JSON.stringify([kind,prop,body||null]);
    const staleKey=JSON.stringify([kind,prop,rest,startDate&&endDate?dayDiff(startDate,endDate):null]);
    const fallback=async e=>{const old=await cache.stale(staleKey);if(!old)throw e;stats.stale++;const error=e.code||'unreachable';
      return {...old.d,stale:kind==='query'?{from:old.from,to:old.to,error}:{fetched:old.fetched,error}}};
    if(staleOnly)return fallback(new GoogleError(staleOnly,0,'Search Console'));
    const hit=await cache.get(key);if(hit!==undefined){stats.cached++;return hit}
    try{const d=await live();await cache.set(key,staleKey,d,startDate?{from:startDate,to:endDate}:null);return d}
    catch(e){return fallback(e)}
  };
  return {
    property(domain){return ['sc-domain:'+domain,`https://${domain}/`,`https://www.${domain}/`].find(x=>entries.some(p=>p.siteUrl===x))||null},
    query:(prop,body,{staleOnly=null}={})=>cached('query',prop,body,()=>{stats.queries++;return call(`/webmasters/v3/sites/${encodeURIComponent(prop)}/searchAnalytics/query`,body)},staleOnly),
    inspect:(prop,url)=>call('/v1/urlInspection/index:inspect',{inspectionUrl:url,siteUrl:prop}),
    sitemaps:(prop,{sitemapIndex}={})=>cached('sitemaps',prop,sitemapIndex?{sitemapIndex}:null,()=>{stats.sitemaps++;return call(`/webmasters/v3/sites/${encodeURIComponent(prop)}/sitemaps`+(sitemapIndex?'?sitemapIndex='+encodeURIComponent(sitemapIndex):''))}),
    flush:async()=>cache?cache.flush().catch(()=>false):false,
    properties:entries.length,stats,session,cacheEnd:cache?.end||null,
  };
}

/**
 * Every row of a Search Analytics query, paged with startRow up to `maxRows` (the API returns at most 25,000 rows a request).
 * Works with any client that has query(prop,body). A cached-stale answer passes its {from,to} label on as rows.stale; once one page
 * falls back, every page is read from the previous day (never some live and some stale). `staleOnly` (an error code) reads only
 * the previous day's answer.
 */
export async function queryAll(client,prop,body,{maxRows=25000,pageSize=25000,staleOnly=null}={}){
  const all=[];let stale=null;
  for(let startRow=0;startRow<maxRows;startRow+=pageSize){
    const limit=Math.min(pageSize,maxRows-startRow),page={...body,rowLimit:limit,...(startRow?{startRow}:{})};
    const res=await (staleOnly||stale?client.query(prop,page,{staleOnly:staleOnly||stale.error}):client.query(prop,page));
    if(res?.stale&&!stale&&!staleOnly&&startRow)return queryAll(client,prop,body,{maxRows,pageSize,staleOnly:res.stale.error});
    const rows=Array.isArray(res?.rows)?res.rows:[];all.push(...rows);stale??=res?.stale||null;
    if(rows.length<limit)break;
  }
  if(stale)all.stale=stale;
  return all;
}

/** Google's coverage text -> one of a few actionable classes. */
export function indexClass(r){
  if(!r)return 'unchecked';
  if(r.verdict==='PASS')return 'indexed';
  const c=String(r.coverageState||'').toLowerCase();
  if(c.includes('unknown to google'))return 'unknown';
  if(c.includes('discovered'))return 'discovered_not_indexed';
  if(c.includes('crawled'))return 'crawled_not_indexed';
  if(c.includes('noindex'))return 'noindex';
  if(c.includes('canonical')||c.includes('duplicate'))return 'canonical_elsewhere';
  if(c.includes('redirect'))return 'redirect';
  if(c.includes('404')||c.includes('not found')||c.includes('soft 404'))return 'not_found';
  return 'not_indexed_other';
}
export const INDEX_FIX={
  unknown:'Google has never found this URL. Add contextual links to it from indexed pages (see the internal link plan); it is submitted to Bing automatically.',
  discovered_not_indexed:'Google knows the URL but has not crawled it yet: a crawl-priority signal. Link to it from your strongest indexed pages.',
  crawled_not_indexed:'Google crawled it and chose not to index it: a quality/uniqueness signal. Make it clearly better than the pages ranking for its topic, merge thin overlaps, and add internal links.',
  noindex:'Blocked by a noindex directive. Remove it if the page should rank.',
  canonical_elsewhere:'Google treats another URL as the canonical. Make the canonical self-referencing or consolidate the duplicates.',
  redirect:'The URL redirects. Link to and list the final URL instead.',
  not_found:'Google sees a 404. Restore the page or 301 it to the closest live page.',
  not_indexed_other:'Not indexed. Check it with URL Inspection in Search Console.',
};

/** Sitemap lastmod (or page modified) as a time: offsets like +02:00 compare correctly; unknown dates sort last. */
const lastmodMs=p=>{const t=Date.parse(p.lastmod||p.modified||'');return Number.isFinite(t)?t:-Infinity};

/**
 * Rotating index monitor. Important pages first (promoted assets, then recently changed pages);
 * re-checks indexed pages every 14 days and non-indexed ones every 3 days; at most `perSiteDaily`.
 */
export async function monitorIndex({state,client,sites,priority=new Map(),crawl=[],perSiteDaily=60,deadline=Infinity,log=()=>{}}){
  state.index_status??={};state.index_quota??={};
  const day=NOW().slice(0,10);if(state.index_quota.day!==day)state.index_quota={day,used:{}};
  const stats={inspected:0,indexed:0,not_indexed:0,errors:0,no_property:[]};
  const jobs=[];
  for(const s of sites){
    const prop=client.property(s.domain);if(!prop){stats.no_property.push(s.domain);continue}
    const room=perSiteDaily-(state.index_quota.used[s.domain]||0);if(room<=0)continue;
    const pages=(crawl.find(c=>c.site===s.domain)?.pages||[]).filter(p=>p.status===200&&!p.noindex)
      .sort((a,b)=>lastmodMs(b)-lastmodMs(a)||0).map(p=>publishedUrl(p,s.domain));
    // Exact published URLs, de-duplicated by their normalised key; a crawled page's own URL wins over a configured one.
    const byKey=new Map();for(const u of [...pages,...(priority.get(s.domain)||[])]){const k=normUrl(u);if(k&&!byKey.has(k))byKey.set(k,u)}
    const order=[...new Set([...(priority.get(s.domain)||[]).map(u=>normUrl(u)),...pages.map(u=>normUrl(u))])].filter(k=>byKey.has(k));
    const due=order.filter(k=>{const x=state.index_status[k];return !x||ageDays(x.checked_at)>(x.class==='indexed'?14:3)}).slice(0,room);
    for(const k of due)jobs.push({site:s.domain,prop,key:k,url:byKey.get(k)});
  }
  await pool(jobs,4,async j=>{
    if(Date.now()>deadline)return;
    state.index_quota.used[j.site]=(state.index_quota.used[j.site]||0)+1;
    try{
      const r=(await client.inspect(j.prop,j.url))?.inspectionResult?.indexStatusResult;
      const cls=indexClass(r);
      state.index_status[j.key]={site:j.site,url:j.url,class:cls,coverage:String(r?.coverageState||'').slice(0,80),last_crawl:r?.lastCrawlTime||null,google_canonical:r?.googleCanonical||null,checked_at:NOW()};
      stats.inspected++;cls==='indexed'?stats.indexed++:stats.not_indexed++;
    }catch{stats.errors++}
  });
  log(`google index monitor: ${stats.inspected} pages inspected, ${stats.indexed} indexed, ${stats.not_indexed} not indexed${stats.errors?`, ${stats.errors} errors`:''}${stats.no_property.length?`; no Search Console access: ${stats.no_property.join(', ')}`:''}`);
  return stats;
}

/** Public index report: per-site coverage and the most valuable pages Google is ignoring. */
export function indexReport(state,sites,ranked=[],{limit=60}={}){
  const promo=new Map(ranked.map(a=>[normUrl(a.url),a])),entries=Object.entries(state.index_status||{});
  const bySite=sites.map(s=>{
    const mine=entries.filter(([,x])=>x.site===s.domain),c={};for(const [,x] of mine)c[x.class]=(c[x.class]||0)+1;
    return {site:s.domain,checked:mine.length,indexed:c.indexed||0,not_indexed:mine.length-(c.indexed||0),...c};
  });
  const pages=entries.filter(([,x])=>x.class!=='indexed').map(([key,x])=>({url:x.url||key,site:x.site,class:x.class,coverage:x.coverage,last_crawl:x.last_crawl,
    promotion:promo.get(key)?.promotion??0,title:promo.get(key)?.title||null,fix:INDEX_FIX[x.class]||INDEX_FIX.not_indexed_other,checked_at:x.checked_at}))
    .sort((a,b)=>b.promotion-a.promotion||a.url.localeCompare(b.url)).slice(0,limit);
  return {sites:bySite,pages};
}

/** Last-7-days performance per site (data lags ~3 days), so progress is measurable over time. 4 sites at a time. */
export async function searchPerformance({client,sites,log=()=>{}}){
  const end=new Date(Date.now()-3*864e5),start=new Date(end.getTime()-6*864e5);
  const range={startDate:start.toISOString().slice(0,10),endDate:end.toISOString().slice(0,10),type:'web'};
  const res=await pool(sites,4,async s=>{
    const prop=client.property(s.domain);if(!prop)return null;
    try{
      let totals=await client.query(prop,range),pages=await queryAll(client,prop,{...range,dimensions:['page']});
      // A failed live query falls back to the previous day's answer, labelled with that answer's own dates. Totals and pages
      // always come from one window: when one fell back, the other is read from the previous day too (or the site is skipped).
      if(totals?.stale&&!pages.stale)pages=await queryAll(client,prop,{...range,dimensions:['page']},{staleOnly:totals.stale.error});
      else if(pages.stale&&!totals?.stale)totals=await client.query(prop,range,{staleOnly:pages.stale.error});
      const lab=totals?.stale||pages.stale||null,tot=totals?.rows?.[0]||{};
      if(lab&&(totals?.stale?.from!==pages.stale?.from||totals?.stale?.to!==pages.stale?.to))throw new GoogleError(lab.error,0,'Search Console');
      if(lab)log(`gsc performance ${s.domain}: live query failed (${lab.error}); using the answer for ${lab.from} to ${lab.to}`);
      return {site:s.domain,clicks:tot.clicks||0,impressions:tot.impressions||0,ctr:Number((tot.ctr||0).toFixed(4)),position:Number((tot.position||0).toFixed(1)),
        pages_with_impressions:pages.length,striking_distance:pages.filter(r=>r.position>=4&&r.position<=20&&r.impressions>=10).length,from:lab?.from||range.startDate,to:lab?.to||range.endDate};
    }catch(e){log(`gsc performance ${s.domain}: ${e.message}`);return null}
  });
  const out=res.filter(x=>x&&x.site);
  await client.flush?.();
  log(`search performance (7 days to ${range.endDate}): ${out.reduce((n,x)=>n+x.clicks,0)} clicks, ${out.reduce((n,x)=>n+x.impressions,0)} impressions across ${out.length} sites`);
  return out;
}

/** Sitemap identity: scheme and a leading www. do not matter (the same file served on both hosts or behind a redirect). */
const smKey=u=>normUrl(u).replace(/^https?:\/\/(?:www\.)?/i,'');
/** The crawl's guessed sitemap locations: often redirects to the real index, so never flagged once Google lists a sitemap. */
const GUESSED=/^[^/]+\/(?:sitemap_index|sitemap|wp-sitemap)\.xml$/i;
/**
 * Read-only sitemap check for one site (GET sites/{property}/sitemaps, cached once a day with the client's cache).
 * `discovered`: sitemap URLs the site declares (`declared:true`, checked as given) or the crawl found (the default: guessed
 * locations are not flagged when Google lists any sitemap). A found sitemap counts as submitted when Google lists it (any scheme,
 * with or without www.) or lists it inside a submitted sitemap index.
 * -> {site,submitted,checked,not_submitted:[own URLs],errors,warnings,pending,oldest_download_days,sitemaps,stale?:{fetched,error}}
 * | {site,skipped:'no_property'} | {site,error:code}. Counts and the owner's own sitemap URLs only. `stale`: Google did not answer,
 * so the numbers are the answer fetched on that day.
 */
export async function sitemapStatus(client,site,discovered=[],{now=Date.now(),maxIndexes=3,declared=false}={}){
  const prop=client.property(site);if(!prop)return {site,skipped:'no_property'};
  try{
    const answers=[await client.sitemaps(prop)],listed=answers[0]?.sitemap||[],known=new Set(listed.map(x=>smKey(x.path)));
    for(const ix of listed.filter(x=>x.isSitemapsIndex).slice(0,maxIndexes)){
      const a=await client.sitemaps(prop,{sitemapIndex:ix.path});answers.push(a);for(const c of a?.sitemap||[])known.add(smKey(c.path));
    }
    const found=new Map();for(const u of discovered){const k=smKey(u);if(k&&!found.has(k))found.set(k,normUrl(u))}
    const flag=[...found].filter(([k])=>!known.has(k)&&(declared||!listed.length||!GUESSED.test(k))).map(([,u])=>u);
    const stale=answers.map(a=>a?.stale).filter(Boolean).sort((a,b)=>String(a.fetched).localeCompare(String(b.fetched)))[0];
    const days=listed.map(x=>Date.parse(x.lastDownloaded)).filter(Number.isFinite).map(t=>Math.floor((now-t)/864e5));
    return {site,submitted:listed.length,checked:found.size,not_submitted:flag,
      errors:listed.reduce((n,x)=>n+(Number(x.errors)||0),0),warnings:listed.reduce((n,x)=>n+(Number(x.warnings)||0),0),pending:listed.filter(x=>x.isPending).length,
      oldest_download_days:days.length?Math.max(...days):null,
      sitemaps:listed.slice(0,20).map(x=>({path:x.path,index:!!x.isSitemapsIndex,errors:Number(x.errors)||0,warnings:Number(x.warnings)||0,pending:!!x.isPending,last_downloaded:x.lastDownloaded||null})),
      ...(stale?{stale:{fetched:stale.fetched,error:stale.error}}:{})};
  }catch(e){return {site,error:e.code||'unreachable'}}
}
/**
 * sitemapStatus for every site, 4 at a time. The sitemaps checked are, in order: `discovered` (a Map), the crawl result's
 * robots.txt list (`robots_sitemaps`, checked as declared), else every sitemap the crawl read (guessed locations tolerated).
 */
export async function sitemapReport({client,sites,crawl=[],discovered=null,log=()=>{}}){
  const out=await pool(sites,4,s=>{
    const c=crawl.find(x=>x.site===s.domain),given=discovered?.get?.(s.domain),robots=Array.isArray(c?.robots_sitemaps)?c.robots_sitemaps:null;
    return sitemapStatus(client,s.domain,given||robots||c?.sitemaps||[],{declared:!given&&!!robots});
  });
  await client.flush?.();
  const rows=out.filter(x=>x?.site),flag=rows.filter(x=>x.not_submitted?.length||x.errors);
  for(const x of rows)if(x.stale)log(`gsc sitemaps ${x.site}: live check failed (${x.stale.error}); using the answer from ${x.stale.fetched}`);
  log(`gsc sitemaps: ${rows.filter(x=>'submitted' in x).length} sites checked${flag.length?`; attention: ${flag.map(x=>`${x.site} (${x.not_submitted.length} not submitted, ${x.errors} errors)`).join(', ')}`:''}`);
  return rows;
}

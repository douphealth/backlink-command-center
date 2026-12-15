/**
 * Owned-site crawler: full sitemap discovery (robots.txt + nested indexes),
 * incremental fetching (skip fresh pages, conditional GET), and on-page feature
 * extraction used for linkability scoring and internal-link planning.
 */
import {fetchPage,pool,normUrl,sameSite,rootDomain,mainText,tagText,metaContent,links,jsonLd,topTerms,ageDays,NOW,attr,sleep,sitemapEntries,parseRobots,robotsAllows,ROBOTS_LIMITS} from './util.mjs';
import {evaluatePublicPage} from '../refresh-public-intelligence.mjs';
import {outboundCandidates,contentHtml} from './broken.mjs';
import {pageIssue,BLOCKING,TRANSIENT,sitemapProblem} from './indexation.mjs';
import {AUTHORITY,citationFeatures,monetization} from './citation.mjs';
import {writeFile,rename,unlink,mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';

const SKIP_PATH=/(?:^|\/)(?:wp-admin|wp-json|wp-content|wp-includes|tag|tags|author|category|categories|feed|page\/\d+|privacy(?:-policy)?|terms(?:-of-(?:service|use)|-and-conditions|-conditions)?|cookie(?:-policy)?|disclaimer|disclosure|affiliate-disclosure|editorial-policy|contact(?:-us)?|about(?:-us|-me)?|cart|checkout|my-account|login|register|search|sitemap|html-sitemap|thank-you|thanks)(?:\/|$)|\.(?:xml|json|jpe?g|png|gif|webp|svg|pdf|zip|mp4|mp3|css|js)$/i;

/** Owned pages are read up to this size: some app pages carry 1 MB+ of inline data before their content. */
const PAGE_BYTES=2_000_000;
/** After this many 5xx/429 answers, when they are at least half of all answers, the site is left alone for the cycle. */
const OUTAGE_AFTER=12;
/** What the server itself says about a failure (an application outage header), kept short. */
const serverHint=res=>String(res.headers?.get?.('x-outage-guard')||res.headers?.get?.('x-error')||'').replace(/[^\w .:-]/g,'').slice(0,60);

export function crawlable(url,domain){
  try{const u=new URL(url);return /^https?:$/.test(u.protocol)&&sameSite(u.hostname,domain)&&u.pathname!=='/'&&!SKIP_PATH.test(u.pathname)&&!u.search}catch{return false}
}
/** Sitemap entries, with the shared linear parser (a lazy regex over an unclosed <loc> backtracks for minutes, beyond any deadline). */
const locs=xml=>sitemapEntries(xml)?.locs||[];
/**
 * A sitemap lastmod as epoch ms (CC-3): compared as a date, never as a string, so UTC offsets are read right. W3C forms
 * (YYYY, YYYY-MM, YYYY-MM-DD, with a time) plus the common 'YYYY-MM-DD HH:MM[:SS]' some generators write. A date without a
 * time is 00:00Z (the 1st of the month or year when shorter); a time without an offset is read as UTC (never as the runner's
 * local time). NaN = unknown.
 */
export function lastmodMs(s){
  const m=String(s??'').trim().match(/^(\d{4})(?:-(\d\d)(?:-(\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?))?\s*(Z|[+-]\d\d:?\d\d)?)?)?$/i);
  if(!m)return NaN;
  const date=`${m[1]}-${m[2]||'01'}-${m[3]||'01'}`,day=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==date)return NaN; // also 2026-02-30
  return m[4]?Date.parse(`${date}T${m[4]}${m[5]?m[5].toUpperCase().replace(/^([+-]\d\d)(\d\d)$/,'$1:$2'):'Z'}`):day;
}
/**
 * Crawlers whose robots.txt access is checked for owned pages (AEO-3): Googlebot gates ranking and pitching (Google cannot crawl
 * a disallowed page); Bingbot and the AI-search crawlers (OAI-SearchBot, PerplexityBot) are reported for information only.
 */
export const ROBOTS_AGENTS=['googlebot','bingbot','oai-searchbot','perplexitybot'];
/**
 * What the robots.txt answer says about access (RFC 9309 2.3.1): 200 -> 'ok' with the rules per agent; another 4xx -> 'none'
 * (no robots.txt: everything allowed); 5xx, 429 or no answer -> 'unknown', which never gates anything.
 */
function robotsAccess(res){
  // A body cut at the read limit ends mid-line: that line is dropped, so a cut Disallow never disallows more than it says.
  if(res.status===200){let body=res.body||'';if(res.truncated)body=body.slice(0,Math.max(0,body.lastIndexOf('\n'),body.lastIndexOf('\r')));return {status:'ok',http:200,agents:Object.fromEntries(ROBOTS_AGENTS.map(a=>[a,parseRobots(body,a)]))}}
  if(res.status>=400&&res.status<500&&res.status!==429)return {status:'none',http:res.status};
  return {status:'unknown',http:res.status||0};
}
/** The agents robots.txt disallows for this page (its sitemap URL or its final URL), on the site's own host (www or not). */
function robotsBlocked(access,p,domain){
  if(access?.status!=='ok')return [];
  const bare=h=>h.toLowerCase().replace(/^www\./,''),own=bare(domain),urls=[...new Set([p.url,p.final_url].filter(Boolean))].filter(u=>{try{return bare(new URL(u).hostname)===own}catch{return false}});
  return ROBOTS_AGENTS.filter(a=>urls.some(u=>!robotsAllows(access.agents[a],u)));
}
/**
 * Which edge or firewall refused a request, from its response headers only (nothing is retried around it or disguised): a
 * Cloudflare managed challenge ('cloudflare_challenge'), another Cloudflare block ('cloudflare'), Sucuri, Akamai, or null.
 * Autopilot runs on GitHub's servers, whose shared datacenter addresses many bot rules refuse: such a refusal says the rule
 * blocks Autopilot, not that it blocks Google, which is checked in Search Console (Sitemaps, URL Inspection) instead.
 */
export function firewallOf(res){
  const h=k=>String(res?.headers?.get?.(k)||'').toLowerCase();
  if(![401,403,429,503].includes(res?.status))return null;
  if(h('cf-mitigated')==='challenge')return 'cloudflare_challenge';
  if(h('server')==='cloudflare'||h('cf-ray'))return 'cloudflare';
  if(h('x-sucuri-id')||/sucuri|cloudproxy/.test(h('server')))return 'sucuri';
  if(/akamaighost/.test(h('server')))return 'akamai';
  return null;
}
/** Why a sitemap read failed (ACT-1). A 404/410 is not_found: no failure on a guessed URL, but a listed sitemap that is gone is. */
const mapFailure=res=>res.status===0?(res.error==='timeout'?'timeout':'network'):res.status===401||res.status===403?'forbidden':res.status>=500||res.status===429?'server':res.status===200?'not_xml':res.status===404||res.status===410?'not_found':'http';
/**
 * Every content URL a site's sitemaps list (up to `maxUrls`), with lastmod; configured assets first, then newest lastmod, then
 * sitemap order. The guessed sitemap URLs are asked for only when robots.txt names no sitemap, or the ones it names yield no
 * URL (CC-4): on WordPress they redirect to, or duplicate, the index robots.txt already names. A sitemap whose final URL
 * (after redirects) was already read is not parsed again (ACT-5). Every failed read is in `sitemap_errors` with a reason
 * (timeout, network, not_found, forbidden, server, not_xml, http), except on a guessed URL (ACT-1): one that is not there or
 * answers a page says nothing, and any other guess failure counts only when no sitemap yielded a URL. `maxSitemaps` counts
 * requests, so a sitemap that redirects uses one slot.
 */
export async function discoverSite(site,{fetchImpl,maxSitemaps=30,maxUrls=50000,retryMs=1500}={}){
  const domain=site.domain,queue=[],seenMaps=new Set(),urls=new Map(),sources=[],failed=[],guesses=new Set(),guessFailed=[];
  const robots=await fetchPage(`https://${domain}/robots.txt`,{accept:'text/plain',fetchImpl,timeout:8000,maxBytes:ROBOTS_LIMITS.bytes});
  if(robots.status===200)for(const m of robots.body.matchAll(/^\s*sitemap:\s*(\S+)/gim))queue.push(m[1].trim());
  const robotsSitemaps=[...new Set(queue)];
  let truncated=false,requested=0;
  for(;;){
    while(queue.length&&requested<maxSitemaps&&!truncated){
      const map=queue.shift();if(seenMaps.has(map))continue;seenMaps.add(map);requested++;
      const get=()=>fetchPage(map,{accept:'application/xml,text/xml',fetchImpl,timeout:10000,maxBytes:3_000_000});
      let res=await get();
      if(res.url&&res.url!==map&&seenMaps.has(res.url))continue; // redirects to a sitemap already read (or already failed)
      // A 5xx or 429 on a sitemap is often momentary (cold cache, busy origin): one retry before giving up on it.
      if(res.status>=500||res.status===429){await sleep(retryMs);res=await get()}
      if(res.url)seenMaps.add(res.url);
      if(res.status!==200||!/<(urlset|sitemapindex)\b/i.test(res.body)){
        const reason=mapFailure(res);
        // A guessed URL that is not there (or answers with a page) says nothing about the site's sitemaps.
        if(guesses.has(map)){if(!['not_found','not_xml','http'].includes(reason))guessFailed.push({url:map,status:res.status,reason})}
        else{const fw=firewallOf(res);failed.push({url:map,status:res.status,reason,...(fw?{firewall:fw}:{})})}
        continue;
      }
      sources.push(map);
      const isIndex=/<sitemapindex\b/i.test(res.body);
      for(const x of locs(res.body)){
        if(isIndex||/\.xml(\.gz)?$/i.test(new URL(x.loc,map).pathname)){
          // Skip taxonomy/author/media sitemaps: they never contain linkable assets.
          if(!/(tag|category|author|attachment|media|image|video|product_cat|post_tag)[-_]?sitemap|sitemap[-_]?(tag|category|author|image)/i.test(x.loc))queue.push(x.loc);
          continue;
        }
        const url=normUrl(x.loc);if(url&&crawlable(url,domain)&&!urls.has(url))urls.set(url,{lastmod:x.lastmod,fetch:x.loc});
        if(urls.size>=maxUrls){truncated=true;break}
      }
    }
    if(guesses.size||urls.size||truncated||requested>=maxSitemaps)break;
    for(const g of ['sitemap_index.xml','sitemap.xml','wp-sitemap.xml'])guesses.add(`https://${domain}/${g}`);
    queue.push(...guesses);
  }
  if(!urls.size)failed.push(...guessFailed); // a blocked guess matters only when no sitemap was read at all
  for(const a of site.assets||[]){const url=normUrl(a);if(url)urls.set(url,urls.get(url)||{lastmod:null,fetch:a})}
  const configured=new Set((site.assets||[]).map(a=>normUrl(a)));
  const lm=x=>{const t=lastmodMs(x.lastmod);return Number.isFinite(t)?t:-Infinity};
  const list=[...urls].map(([url,x])=>({url,fetch:x.fetch,lastmod:x.lastmod,configured:configured.has(url)}))
    .sort((a,b)=>(b.configured-a.configured)||lm(b)-lm(a)||0);
  // robots: the same robots.txt answer, parsed for ROBOTS_AGENTS (AEO-3; no extra request). robots_sitemaps: the sitemaps it names.
  return {site:domain,urls:list,sitemaps:sources,robots_sitemaps:robotsSitemaps,robots:robotsAccess(robots),discovered:urls.size,sitemap_errors:failed,...(truncated?{truncated:true}:{})};
}

/**
 * On-page features of one fetched page. Evidence and structure (AEO-5) are read from the content area only (contentHtml: no nav,
 * header, footer, sidebar or comments), computed once and reused: authority citations, external domains, tables, lists, the
 * content's outbound hosts, citation-readiness features (rec.cite, AEO-6) and monetization (affiliate/sponsored link counts,
 * REV-1/GA-7). Internal links still come from the whole page: menus are inbound links too.
 */
export function extractFeatures(url,html,domain){
  const text=mainText(html),words=text?text.split(/\s+/).length:0;
  const title=(tagText(html,'title')[0]||'').slice(0,180);
  const h1=(tagText(html,'h1')[0]||'').slice(0,180);
  const h2=tagText(html,'h2').slice(0,40),h3=tagText(html,'h3').length;
  const ld=jsonLd(html),types=[...new Set(ld.flatMap(x=>[].concat(x['@type']||[])).map(String))].slice(0,12);
  const modified=ld.map(x=>x.dateModified||x.datePublished).find(Boolean)||metaContent(html,'article:modified_time')||metaContent(html,'article:published_time')||null;
  const internal=new Set();
  for(const l of links(html,url)){let h;try{h=new URL(l.url).hostname}catch{continue}if(sameSite(h,domain))internal.add(l.url)}
  const ch=contentHtml(html),content=links(ch,url),externalDomains=new Set(),hosts=new Set();let authority=0;
  for(const l of content){let h;try{h=new URL(l.url).hostname}catch{continue}
    const root=rootDomain(h);if(root&&!sameSite(root,domain))hosts.add(root);
    if(!sameSite(h,domain)){externalDomains.add(root);if(AUTHORITY.test(h))authority++}}
  // Newsletter, search, comment and login forms are not tools.
  const appHtml=html.replace(/<form\b[\s\S]*?<\/form>/gi,f=>/subscribe|newsletter|mailchimp|convertkit|comment|search|login|type=["']?email/i.test(f)?'':f);
  const inputs=(appHtml.match(/<(input|select|textarea)\b[^>]*>/gi)||[]).filter(t=>!/type\s*=\s*["']?(hidden|search|email|submit|checkbox)/i.test(t)).length;
  const interactive=inputs>=3||/<canvas\b|data-calculator|class=["'][^"']*(calculator|quiz|finder|tool-app)/i.test(html)||(types.some(t=>/WebApplication|SoftwareApplication/.test(t))&&!types.some(t=>/Review|Product/.test(t))); // a review describes someone else's software
  return {
    title,h1,description:(metaContent(html,'description')||metaContent(html,'og:description')).slice(0,300),
    words,h2_count:h2.length,h3_count:h3,h2:h2.slice(0,12),
    tables:(ch.match(/<table\b/gi)||[]).length,lists:(ch.match(/<(ul|ol)\b/gi)||[]).length,
    images:(html.match(/<img\b/gi)||[]).length,videos:(html.match(/<(video|iframe)\b[^>]*(youtube|vimeo|video)/gi)||[]).length,
    interactive,schema:types,modified,external_domains:externalDomains.size,authority_citations:authority,
    internal_links:[...internal].slice(0,400),terms:topTerms(`${title} ${h1} ${h1} ${h2.join(' ')} ${text}`,60),
    // Pages this article cites from its own content (no navigation, footer, social or shop links): free prospects for sites with no sends yet.
    external_links:outboundCandidates(html,url,{ourDomains:[domain],max:20}).map(l=>({url:l.url,anchor:l.anchor.slice(0,80)})),
    // Every host this page's content links to, unfiltered (wordpress.com, share- paths and all): what 3-way exchanges check for
    // a return link to a publisher, and for "this page already links to that publisher" (exchange.mjs).
    external_hosts:[...hosts].slice(0,60),
    og_image:attr((html.match(/<meta\b[^>]*property=["']og:image["'][^>]*>/i)||[''])[0],'content')||null,
    // Readiness features (heuristic, display only) and monetization counts (observed in the HTML; no affiliate id is kept).
    cite:citationFeatures(html,url,domain,{ch,contentLinks:content,ld}),monetization:monetization(content,url,domain),
  };
}

/**
 * Crawl budget (CC-1): each site gets ceil(URLs/cycles) page fetches a cycle, within [min,max], and a cycle makes at most
 * `cycleCap` page fetches in all. At about 10 cycles a day, every sitemap URL is checked within a few days, and then about
 * every 14 days (7 without a lastmod), while the load on any one site stays at most `max` requests a cycle.
 */
export const CRAWL_BUDGET={cycles:30,min:60,max:250,cycleCap:1500};
export const siteBudget=(n,b=CRAWL_BUDGET)=>Math.max(b.min,Math.min(b.max,Math.ceil((Number(n)||0)/b.cycles)));
/** Days after which a page is checked again: 14 while its lastmod is unchanged, 7 when the sitemap gives none. */
const RECHECK={lastmod:14,none:7};
const DAY=864e5;
/** Days before a page that failed in a way that comes and goes (no answer, 5xx, 429, 401/403) is asked for again: an hour, so a recovered site is not reported failing for a day. */
const RETRY_FAILED=1/24;
/**
 * Which listed URLs to fetch this cycle (`due`, at most `budget`) and which cached records to reuse. Order: configured assets
 * not checked for a day; pages that failed or cannot be indexed, not checked for a day (an hour after a failure that comes
 * and goes: no answer, 5xx, 429, 401/403, as before CC-1 every cycle); pages whose lastmod moved after the
 * last fetch (at most `changedShare` of the budget, so a busy site cannot starve the rest); pages never fetched (newest lastmod
 * first, then sitemap order); then the longest-unchecked pages past their recheck interval. Pure: no clock but `now`.
 */
export function planCrawl(list,cache={},{now=Date.now(),budget=Infinity,changedShare=0.5}={}){
  const tiers=[[],[],[],[],[]],reuse=[];
  list.forEach((item,i)=>{
    const prev=cache[item.url],lm=lastmodMs(item.lastmod),at=Date.parse(prev?.fetched_at),age=Number.isFinite(at)?(now-at)/DAY:Infinity;
    const issue=prev?pageIssue(prev):null,recheck=prev&&prev.status!==200&&TRANSIENT.includes(issue)?RETRY_FAILED:1;
    const tier=!prev?(item.configured?0:3)
      :item.configured&&age>=recheck?0
      :(prev.status!==200||BLOCKING.includes(issue)&&issue!=='robots_blocked')&&age>=recheck?1 // robots.txt, read every cycle, decides robots_blocked
      :Number.isFinite(lm)&&!(lm<=at)?2
      :age>=(Number.isFinite(lm)?RECHECK.lastmod:RECHECK.none)?4:-1;
    if(tier<0)reuse.push(item);else tiers[tier].push({item,i,lm:Number.isFinite(lm)?lm:-Infinity,age});
  });
  const oldest=(a,b)=>b.age-a.age||a.i-b.i,newest=(a,b)=>(b.lm-a.lm||0)||a.i-b.i;
  const changed=tiers[2].sort(newest),cap=Math.floor(budget*changedShare);
  const order=[...tiers[0].sort(oldest),...tiers[1].sort(oldest),...changed.slice(0,cap),...tiers[3].sort(newest),...tiers[4].sort(oldest)];
  const due=order.slice(0,Math.max(0,budget)).map(x=>x.item),picked=new Set(due);
  for(const x of [...changed.slice(cap),...order.slice(due.length)])if(!picked.has(x.item)&&cache[x.item.url])reuse.push(x.item);
  return {due,reuse};
}

/**
 * Crawl every site progressively (CC-1). Each cycle fetches the URLs planCrawl picks within the site's budget and the cycle's
 * cap, and returns a record for every listed URL that has one (fetched now, or reused from `cache`), each keeping its
 * fetched_at; `coverage` says how much of the sitemap is known and how fresh it is (counts only). A record gets last_listed
 * whenever a sitemap lists its URL (configured assets count as listed). When any sitemap read fails, the URLs known from
 * earlier cycles that a sitemap listed within the last 7 days are kept in the cycle (ACT-1), so a timeout or a 403 never
 * shrinks the site. The deadline and the outage brake stop fetching; what is known is still returned.
 */
export async function crawlPortfolio(sites,{cache={},fetchImpl=fetch,perHost=4,deadline=Infinity,retryMs=1500,budget=CRAWL_BUDGET,perSite=null,log=()=>{}}={}){
  let left=budget.cycleCap??Infinity; // page fetches left this cycle, shared by all sites
  const results=await pool(sites,4,async site=>{
    let found=await discoverSite(site,{fetchImpl,retryMs});
    // A sitemap did not answer: keep the URLs known from earlier cycles instead of treating the site as a handful of pages.
    if(found.sitemap_errors.length){
      const have=new Set(found.urls.map(u=>u.url));
      const known=Object.values(cache).filter(r=>r?.site===site.domain&&r.url&&!have.has(r.url)&&!(r.last_listed&&ageDays(r.last_listed)>7)); // no last_listed: a record from the previous cycle's crawl
      if(known.length)found={...found,urls:[...found.urls,...known.map(r=>({url:r.url,fetch:r.url,lastmod:r.lastmod||null,configured:false,known:true}))],discovered:found.urls.length+known.length,reused_known:known.length};
      const e=found.sitemap_errors[0];
      log(`crawl ${site.domain}: sitemap ${sitemapProblem(e)}; ${known.length} URLs known from earlier cycles are checked instead`);
    }
    const now=Date.now(),listedAt=new Date(now).toISOString();
    const {due,reuse}=planCrawl(found.urls,cache,{now,budget:Math.min(perSite??siteBudget(found.urls.length,budget),Math.max(0,left))});
    left-=due.length;
    const keep=(prev,item)=>({...prev,lastmod:item.lastmod,configured:item.configured,...(item.known?{}:{last_listed:listedAt})});
    let fetched=0,reused=0,notModified=0,failing=0,skipped=0,outage=null;
    const fresh=await pool(due,perHost,async item=>{
      const prev=cache[item.url];
      if(Date.now()>deadline){reused++;return prev?keep(prev,item):null}
      // The site is failing most requests: stop asking for this cycle (more requests only add load) and keep what is known.
      if(outage?.stopped){skipped++;return prev?keep(prev,item):null}
      const res=await fetchPage(item.fetch||item.url,{fetchImpl,etag:prev?.etag,lastModified:prev?.last_modified,maxBytes:PAGE_BYTES});
      if(res.status===304&&prev){notModified++;return {...keep(prev,item),fetched_at:NOW()}}
      fetched++;
      if(res.status>=500||res.status===429){
        failing++;outage??={status:res.status,hint:serverHint(res),failed:0};outage.failed=failing;
        if(failing>=OUTAGE_AFTER&&failing*2>=fetched)outage.stopped=true;
      }
      const tech=evaluatePublicPage(res.url,{status:res.status,contentType:res.type||'',headers:res.headers||{},body:res.body||''});
      const rec={site:site.domain,url:item.url,final_url:res.url,status:res.status,technical_status:res.redirected&&res.status===200?'redirect_requires_review':tech.technical_status,
        ...(res.redirected&&res.redirect_codes?.length?{redirect_codes:res.redirect_codes.slice(0,5)}:{}),
        canonical:tech.canonical,noindex:tech.noindex,lastmod:item.lastmod,configured:item.configured,fetched_at:NOW(),etag:res.etag||'',last_modified:res.lastModified||'',
        ...(item.known?(prev?.last_listed?{last_listed:prev.last_listed}:{}):{last_listed:listedAt})};
      if(res.status>=500||res.status===429){const hint=serverHint(res),after=res.headers?.get?.('retry-after');if(hint)rec.server_hint=hint;if(after)rec.retry_after=String(after).slice(0,40)}
      if(res.status===200&&res.body){Object.assign(rec,extractFeatures(res.url,res.body,site.domain));if(res.body.length>=PAGE_BYTES)rec.truncated=true}
      return rec;
    });
    reused+=reuse.length;
    const byUrl=new Map();for(const item of reuse)byUrl.set(item.url,keep(cache[item.url],item));
    due.forEach((item,i)=>{if(fresh[i]&&!fresh[i].error)byUrl.set(item.url,fresh[i])});
    // Every record, fetched now or reused, gets this cycle's robots.txt verdict (AEO-3); an unknown robots.txt clears it.
    const access=found.robots,blocked=Object.fromEntries(ROBOTS_AGENTS.map(a=>[a,0]));
    const pages=found.urls.map(u=>byUrl.get(u.url)).filter(Boolean).map(p=>{
      const b=robotsBlocked(access,p,site.domain);for(const a of b)blocked[a]++;
      if(!b.length&&p.robots_blocked===undefined)return p;
      const {robots_blocked:_,...rest}=p;return b.length?{...rest,robots_blocked:b}:rest;
    });
    // A handful of failures among hundreds of good answers is not an outage.
    if(outage&&!outage.stopped&&failing<10)outage=null;
    const ages=pages.map(p=>ageDays(p.fetched_at)).filter(Number.isFinite);
    const coverage={discovered:found.urls.length,known:pages.length,fresh_14d:ages.filter(a=>a<=14).length,never:found.urls.length-pages.length,
      fetched_now:fetched+notModified,oldest_days:ages.length?Math.round(Math.max(0,...ages)*10)/10:null};
    log(`crawl ${site.domain}: ${pages.length}/${found.urls.length} urls known, ${coverage.fresh_14d} checked within 14 days; fetched ${fetched}, 304 ${notModified}, reused ${reused}`+
      (outage?`; ${failing} answered HTTP ${outage.status}${outage.hint?` (${outage.hint})`:''}${outage.stopped?`, crawl stopped early (${skipped} not requested)`:''}`:''));
    const robotsInfo={status:access?.status||'unknown',http:access?.http??0,...(access?.status==='ok'?{blocked}:{})};
    return {site:site.domain,sitemaps:found.sitemaps,...(found.robots_sitemaps?.length?{robots_sitemaps:found.robots_sitemaps}:{}),robots_access:robotsInfo,discovered:found.discovered,pages,coverage,
      ...(found.sitemap_errors.length?{sitemap_errors:found.sitemap_errors,sitemap_failed:found.sitemap_errors.length}:{}),...(found.reused_known?{reused_known:found.reused_known}:{}),...(outage?{outage}:{})};
  });
  return results.filter(r=>r&&!r.error);
}

/**
 * The next crawl cache (CC-1): the previous cache with this cycle's records over it, so URLs not fetched this cycle keep their
 * record. A record whose URL no sitemap listed for `dropDays` is dropped, except on a site whose crawl returned nothing this
 * cycle (its records wait for the site to answer). A record from before last_listed existed was in the previous cycle's crawl,
 * so its 30 days start now. Pure: the previous cache is not modified.
 */
export function mergeCrawlCache(prev={},crawl=[],{now=Date.now(),dropDays=30}={}){
  const next={},stamp=new Date(now).toISOString(),answered=new Set(crawl.filter(s=>s.pages?.length).map(s=>s.site));
  for(const [url,r] of Object.entries(prev||{}))if(r&&typeof r==='object')next[url]=r;
  for(const s of crawl)for(const p of s.pages||[])next[p.url]=p;
  for(const [url,r] of Object.entries(next)){
    const listed=Date.parse(r.last_listed);
    if(!Number.isFinite(listed))next[url]={...r,last_listed:stamp};
    else if(answered.has(r.site)&&(now-listed)/DAY>dropDays)delete next[url];
  }
  return next;
}

/**
 * The cache records a cycle without a crawl may use (T1-SAFE-3): those a sitemap listed in the site's latest read (within
 * `days` of it), as the cache held before it was merged. The merged cache keeps a delisted page for 30 days with its last
 * good answer, which must never be offered as a live page. A record with no last_listed (an older cache) is kept. Pure.
 */
export function listedCache(cache={},{days=1}={}){
  const all=Object.entries(cache||{}).filter(([,r])=>r&&typeof r==='object'),newest=new Map(),at=r=>Date.parse(r.last_listed);
  for(const [,r] of all)if(Number.isFinite(at(r))&&!(newest.get(r.site)>=at(r)))newest.set(r.site,at(r));
  return Object.fromEntries(all.filter(([,r])=>!Number.isFinite(at(r))||newest.get(r.site)-at(r)<=days*DAY));
}

/** Writes the crawl cache to a temporary file and renames it over the old one (CC-10): an interrupted write never leaves half a file. */
export async function writeCacheAtomic(file,data,{rename:mv=rename}={}){
  const tmp=`${file}.tmp`;
  await mkdir(dirname(file),{recursive:true});
  try{await writeFile(tmp,JSON.stringify(data));await mv(tmp,file)}
  catch(e){await unlink(tmp).catch(()=>{});throw e}
}

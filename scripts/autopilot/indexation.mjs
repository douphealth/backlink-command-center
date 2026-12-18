/**
 * Indexation health for owned sites, from the crawl Autopilot already runs.
 * Every URL here came from the site's own XML sitemap (or is a configured asset), so each blocking issue
 * is a page you are asking Google to index that cannot be indexed as it is.
 * Links built to such pages are wasted, so they are also excluded from promotion.
 *
 * Three groups, kept apart because they need different action:
 *  - blocking: 404/410, server error, noindex, canonical pointing elsewhere, robots.txt disallows Googlebot (the page cannot be indexed)
 *  - review:   redirect, no response, bot-blocked, no canonical (usually indexable, worth a look)
 *  - thin:     indexable, but under 300 words and not a tool (a quality note, not an indexing error)
 */
import {normUrl} from './util.mjs';

export const ISSUES={
  not_found:{severity:1,label:'404/410 in sitemap',fix:'Restore the page or 301-redirect it to the closest live page, then remove the old URL from the sitemap.'},
  server_error:{severity:2,label:'Server error (5xx)',fix:'Check hosting/caching/firewall logs for this URL; Google drops URLs that keep failing.'},
  noindex:{severity:3,label:'noindex but listed in sitemap',fix:'If the page should rank, remove the noindex (SEO plugin / X-Robots-Tag). If not, drop it from the sitemap.'},
  robots_blocked:{severity:3,label:'robots.txt disallows Googlebot',fix:'Remove the robots.txt Disallow rule that matches this URL for Googlebot (or *), or drop the URL from the sitemap if it should not be indexed.'},
  canonical_mismatch:{severity:4,label:'Canonical points to another URL',fix:'Make the canonical self-referencing, or list the canonical URL in the sitemap instead of this one.'},
  redirect:{severity:5,label:'Sitemap URL redirects',fix:'Replace the sitemap entry and internal links with the final URL (sitemaps should list only 200, canonical URLs).'},
  unreachable:{severity:6,label:'Did not respond to the crawler (timeout/DNS/TLS)',fix:'Often transient. If it repeats over several cycles, check DNS, the TLS certificate and firewall rules.'},
  bot_blocked:{severity:6,label:'Blocks automated requests (401/403/429/challenge)',fix:'Confirm Googlebot is allowed in the firewall/CDN bot rules and use URL Inspection in Search Console.'},
  missing_canonical:{severity:7,label:'No canonical tag',fix:'Add a self-referencing canonical (most SEO plugins do this when enabled).'},
  thin:{severity:8,label:'Thin page (under 300 words, no tool)',fix:'Expand it to fully answer the query, merge it into a stronger page with a 301, or noindex it.'},
};
export const BLOCKING=['not_found','server_error','noindex','canonical_mismatch','robots_blocked'];
/** robots.txt agents reported for information only (AEO-3): AI-search crawlers. They never gate ranking or pitching. */
export const AI_SEARCH_AGENTS=['oai-searchbot','perplexitybot'];
export const REVIEW=['redirect','unreachable','bot_blocked','missing_canonical'];
/** Examples listed per site and problem; the per-site counts always cover everything. */
const EXAMPLES_PER_GROUP=12;

/** Policy, legal and utility pages are short by nature: a 150-word refund policy is not a content problem. */
const UTILITY=/polic(?:y|ies)|disclaimer|disclosure|standards|terms|unsubscribe|thank-?you|thanks|change-?log|ownership|corrections|methodology|^about$|^about-(?:us|me|the-|.*founder)/i;
export function utilityPage(url){
  try{const seg=new URL(url).pathname.split('/').filter(Boolean).pop()||'';return UTILITY.test(seg)}catch{return false}
}

export function pageIssue(p){
  if(p.status===404||p.status===410)return 'not_found';
  if(p.status>=500||p.technical_status==='origin_or_edge_error')return 'server_error';
  if(!p.status)return 'unreachable';
  if(p.technical_status==='probe_access_restricted'||p.technical_status==='probe_challenged')return 'bot_blocked';
  if(p.status!==200)return null;
  if(Array.isArray(p.robots_blocked)&&p.robots_blocked.includes('googlebot'))return 'robots_blocked';
  if(p.technical_status==='redirect_requires_review'||(p.final_url&&normUrl(p.final_url)!==normUrl(p.url)))return 'redirect';
  if(p.noindex||p.technical_status==='blocked_noindex')return 'noindex';
  if(p.technical_status==='blocked_canonical')return 'canonical_mismatch';
  if(!p.canonical)return 'missing_canonical';
  // `truncated`: only the first part of a very large page was read, so its word count is not the page's.
  if((p.words||0)>0&&p.words<300&&!p.interactive&&!p.truncated&&!utilityPage(p.url))return 'thin';
  return null;
}

/** What a failed sitemap read did, in words (ACT-1): a not_xml answer is a page served instead of the sitemap, not a success. */
const FIREWALL={cloudflare_challenge:'a Cloudflare challenge',cloudflare:'Cloudflare',sucuri:'the Sucuri firewall',akamai:'Akamai'};
export const sitemapProblem=e=>e.reason==='not_xml'?`answered with a page instead of sitemap XML (HTTP ${e.status||200})`
  :e.status&&FIREWALL[e.firewall]?`answered HTTP ${e.status} from ${FIREWALL[e.firewall]} to Autopilot's crawler (it runs on GitHub's servers, which bot rules often refuse): this blocks Autopilot, not necessarily Google; Search Console's Sitemaps report shows whether Google reads it`
  :e.status?`answered HTTP ${e.status}`:`read failed (${e.reason||'no answer'})`;
const mostCommon=list=>{const c=new Map();for(const x of list)c.set(x,(c.get(x)||0)+1);return [...c].sort((a,b)=>b[1]-a[1])[0]?.[0]};
/**
 * Problems that come and go (a 5xx, no answer, a bot block) count only from answers of the last 24 hours (CC-2): the crawl
 * rotates through each sitemap and returns cached records too, and a site is never reported failing (or kept out of messages
 * and citations, our-pages.mjs failingSites) on what it answered days ago. A record with no fetched_at is from this cycle.
 */
export const TRANSIENT=['server_error','unreachable','bot_blocked'];
const FRESH_MS=864e5;
const fresh=(p,now)=>{const t=Date.parse(p.fetched_at);return !Number.isFinite(t)||now-t<=FRESH_MS};
/** One sentence when a whole site is failing, so 150 identical rows are not mistaken for 150 separate problems. */
function siteAlert(s,counts,now){
  const parts=[];
  const recent=s.pages.filter(p=>fresh(p,now)),failing=recent.filter(p=>pageIssue(p)==='server_error');
  if(failing.length>=10||s.outage){
    const status=mostCommon(failing.map(p=>p.status))||s.outage?.status,hint=mostCommon(failing.map(p=>p.server_hint).filter(Boolean))||s.outage?.hint;
    parts.push(`${counts.server_error} of ${recent.length} URLs answered HTTP ${status||'5xx'}${hint?` (the site says: ${hint})`:''}. The site itself is failing under light crawling, not individual pages`
      +(s.outage?.stopped?`; the crawl stopped early after ${s.outage.failed} failures to avoid adding load`:''));
  }
  // A robots.txt that does not answer leaves crawler access unknown: nothing is excluded for it, but Google slows or stops
  // crawling a site whose robots.txt keeps failing.
  if(s.robots_access?.status==='unknown')parts.push(`robots.txt ${s.robots_access.http?`answered HTTP ${s.robots_access.http}`:'did not answer'}, so crawler access is unknown this cycle (no page is excluded for it; Google slows or stops crawling a site whose robots.txt keeps failing)`);
  const map=(s.sitemap_errors||[])[0];
  if(map)parts.push(`the sitemap ${sitemapProblem(map)}${s.reused_known?`, so ${s.reused_known} URLs known from earlier cycles were checked instead`:''}`);
  return parts.length?parts.join('. ')+'.':null;
}

/**
 * Per-site counts plus example issues, most severe first (public data: URLs of your own sites only). `stale`: problem records
 * of the TRANSIENT kinds older than 24 hours, kept out of the counts, the alerts and `issues`, and listed apart in
 * `stale_issues` (marked stale, with checked_at), so a view that lists `issues` never shows them as current problems.
 */
export function indexationReport(crawl,{limit=150,now=Date.now()}={}){
  const sites=[],issues=[];let total=0,staleTotal=0;const sum=keys=>counts=>keys.reduce((n,k)=>n+counts[k],0);
  for(const s of crawl){
    const counts=Object.fromEntries(Object.keys(ISSUES).map(k=>[k,0])),shown={};let healthy=0,stale=0,aiBlocked=0,bingBlocked=0;
    for(const p of s.pages){
      // Informational (AEO-3): pages robots.txt closes to AI-search crawlers or Bingbot; they stay ranked and pitchable.
      if(Array.isArray(p.robots_blocked)){if(p.robots_blocked.some(a=>AI_SEARCH_AGENTS.includes(a)))aiBlocked++;if(p.robots_blocked.includes('bingbot'))bingBlocked++}
      const k=pageIssue(p);
      if(!k){if(p.status===200)healthy++;continue}
      const old=TRANSIENT.includes(k)&&!fresh(p,now),group=old?'stale_'+k:k;
      if(old){stale++;staleTotal++}else{counts[k]++;total++}
      shown[group]=(shown[group]||0)+1;
      if(shown[group]>EXAMPLES_PER_GROUP)continue;
      const detail=k==='server_error'?[`HTTP ${p.status}`,p.retry_after?`retry-after ${p.retry_after}`:'',p.server_hint||''].filter(Boolean).join(' · '):'';
      issues.push({site:s.site,url:p.url,issue:k,label:ISSUES[k].label,fix:ISSUES[k].fix,severity:ISSUES[k].severity,status:p.status,...(p.fetched_at?{checked_at:p.fetched_at}:{}),...(old?{stale:true}:{}),
        ...(detail?{detail}:{}),...(k==='redirect'?{final_url:p.final_url}:{}),...(k==='canonical_mismatch'?{canonical:p.canonical}:{}),...(k==='thin'?{words:p.words}:{})});
    }
    const problems=Object.values(counts).reduce((a,b)=>a+b,0),alert=siteAlert(s,counts,now);
    sites.push({site:s.site,checked:s.pages.length,healthy,problems,critical:sum(BLOCKING)(counts),review:sum(REVIEW)(counts),...counts,stale,ai_search_blocked:aiBlocked,bingbot_blocked:bingBlocked,
      ...(s.robots_access?.status?{robots_txt:s.robots_access.status}:{}),...(alert?{alert}:{})});
  }
  // Most severe first; the stale rows apart.
  issues.sort((a,b)=>a.severity-b.severity||a.site.localeCompare(b.site)||a.url.localeCompare(b.url));
  const t=k=>sites.reduce((n,x)=>n+x[k],0);
  return {sites,issues:issues.filter(x=>!x.stale).slice(0,limit),stale_issues:issues.filter(x=>x.stale).slice(0,limit),total_issues:total,blocking:t('critical'),review:t('review'),thin:t('thin'),stale:staleTotal,robots_blocked:t('robots_blocked'),ai_search_blocked:t('ai_search_blocked'),
    note:`Covers every sitemap URL with a crawl record: each cycle checks a rotating share of each sitemap, so every URL is checked about every 14 days (7 without a sitemap lastmod; a page that did not answer or answered 5xx/429/403 the next cycle, other problem pages daily). A 5xx, timeout or bot block older than 24 hours is listed as stale and not counted; up to ${EXAMPLES_PER_GROUP} examples are listed per site and problem.`};
}

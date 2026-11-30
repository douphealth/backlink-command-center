/**
 * Publisher deep-dive (free): another page on publishers that were already evaluated.
 *
 * By 2026-11-30 more than 7,000 publisher domains had been evaluated. Most were rejected for the PAGE a source happened to
 * find (an off-topic article, a page that rarely links out), not for what the publisher is. Their own sitemap often lists
 * the page an editor would add our resource to. Per cycle at most 15 publishers and 60 requests: robots.txt, at most 3
 * sitemap files each and the 2 best-matching pages, with robots.txt Disallow honoured for every one of them. The picked
 * page then goes through discoverProspects' own admission, qualification, language, site-kind and contact path, like a
 * candidate from any other source, and the same send gate afterwards. Nothing here sends, verifies or spends.
 */
import {fetchPage,pool,tokens,hostOf,normUrl,hashId,parseRobots,robotsAllows,sitemapEntries,DAY} from './util.mjs';
import {isSuppressed} from './recipient-policy.mjs';

export const DEEPDIVE={publishers:15,fetches:60,sitemaps:3,urls:3000,picks:2,cooldownDays:90,queueDays:30,minScore:2};
// How close a page-level rejection came to qualifying, by code (used when the rejected record itself was already pruned).
const CLOSENESS={weak_match:.8,low_fit:.8,not_mentioned:.7,rare_links:.7,thin:.6,other:.5,http_4xx:.4,own_products_list:.2,store_page:.2};
// A page that looked hacked, or a URL we would not fetch, says something about the whole site: never dived.
const NEVER=new Set(['compromised','unsafe_url']);
// Sitemap files and pages that never hold an editorial page.
const SKIP_MAP=/(?:tag|category|categories|author|users?|attachment|media|image|video|product|product_cat|post_tag|taxonomies|wpforms|elementor|web-story|stories)[-_]?sitemap|sitemap[-_]?(?:tag|category|author|image|video|product)|wp-sitemap-(?:users|taxonomies)/i;
// Child sitemaps worth reading first: articles, then pages (where resource pages usually live), then anything else.
const mapRank=u=>/(?:post|article|blog)s?[-_]?sitemap|wp-sitemap-posts-post/i.test(u)?2:/(?:page|resource|guide)s?[-_]?sitemap|wp-sitemap-posts-page/i.test(u)?1:0;
const SKIP_PATH=/(?:^|\/)(?:tags?|categor(?:y|ies)|authors?|page\/\d+|feed|wp-(?:admin|json|content|includes|login)|cart|checkout|my-account|login|register|search|privacy(?:-policy)?|terms(?:-[a-z-]+)?|cookies?(?:-policy)?|disclaimer|disclosure|contact(?:-us)?|about(?:-us|-me)?|sitemap|thank-you|shop|products?)(?:\/|$)/i;
const NOT_A_PAGE=/\.(?:pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|pptx?|xml|txt|json|gz)$/i;
// Slugs of pages whose job is naming outside resources (read from the raw slug: tokens() drops "best" and "guide").
const RESOURCE_SLUG=/\b(?:resources?|links|tools|toolkit|round-?up|best|list|directory|guides?|reading|recommended|blogs|websites|sites|apps)\b/;
// Words too broad to show a slug is about one of our pages (beyond the site's own topic words).
const GENERIC=new Set('guide guides tips home best free online tool tools calculator help learn page pages site website blog article resources resource list ideas info plant plants care easy simple'.split(' '));
const iso=t=>new Date(t).toISOString();

/** May a publisher already evaluated for this site get another page? Only while its verdict there is a page-level rejection. */
export function reopenable(state,site,domain){
  const key=`${site}|${domain}`,id=state.domains?.[key];if(!id)return true;
  const r=state.domain_rejections?.[key];if(r?.kind!=='page'||NEVER.has(r.code))return false;
  const p=state.prospects?.[id];return !p||p.status==='rejected';
}

/** The neighbour loop met a publisher rejected for a page: another niche editor recommends it, so its deep-dive goes first. */
export function queueDeepDive(state,site,domain,now=Date.now()){
  if(state.domain_rejections?.[`${site}|${domain}`]?.kind!=='page')return false;
  const q=state.deepdive_queue??=[];if(q.some(x=>x.site===site&&x.domain===domain))return false;
  q.push({site,domain,at:iso(now)});if(q.length>300)q.splice(0,q.length-300);return true;
}

/**
 * Publishers worth a deep-dive, best first, one site each. Candidates: page-level rejections still on record and the queue.
 * Never: a publisher contacted, suppressed or skipped by the owner, rejected as a publisher for any site, with an active
 * prospect, a platform/giant (`blocked`), deep-dived in the last 90 days, or for a paused site or one with nothing to pitch.
 * Priority: how close the rejected page came to qualifying, plus how few ready prospects its site has, plus the queue.
 */
export function deepdiveCandidates(state,sites,{now=Date.now(),blocked=()=>false,pitchable=()=>true,skip=new Set(),max=DEEPDIVE.publishers}={}){
  const ok=new Set(sites.map(s=>s.domain).filter(d=>!state.paused_sites?.[d]&&pitchable(d)));
  const within=(t,days)=>now-Date.parse(t||'')<=days*DAY;
  const active=new Set(),ready=new Map(),publisherLevel=new Set();
  for(const p of Object.values(state.prospects||{})){if(!p)continue;if(p.status!=='rejected')active.add(p.domain);if(p.status==='ready')ready.set(p.site,(ready.get(p.site)||0)+1)}
  for(const [k,r] of Object.entries(state.domain_rejections||{}))if(r?.kind==='publisher'||NEVER.has(r?.code))publisherLevel.add(k.slice(k.indexOf('|')+1));
  state.deepdive_queue=(state.deepdive_queue||[]).filter(x=>within(x?.at,DEEPDIVE.queueDays));
  const queued=new Set(state.deepdive_queue.map(x=>`${x.site}|${x.domain}`));
  const keys=new Set([...Object.entries(state.domain_rejections||{}).filter(([,r])=>r?.kind==='page').map(([k])=>k),...queued]);
  const best=new Map();
  for(const key of keys){
    const i=key.indexOf('|'),site=key.slice(0,i),domain=key.slice(i+1);
    if(!ok.has(site)||!domain||skip.has(domain)||active.has(domain)||publisherLevel.has(domain)||state.contacted?.[domain]||state.owner_skipped?.[domain])continue;
    if(within(state.deepdive?.[domain]?.at,DEEPDIVE.cooldownDays)||!reopenable(state,site,domain)||blocked(site,domain))continue;
    const id=state.domains?.[key],p=id?state.prospects?.[id]:null,r=state.domain_rejections?.[key];
    const close=Number.isFinite(p?.score)?Math.min(1,p.score/45):CLOSENESS[r?.code]??.5;
    const priority=Number((close+1/(1+(ready.get(site)||0)/4)+(queued.has(key)?.5:0)).toFixed(3));
    if(!(best.get(domain)?.priority>=priority))best.set(domain,{site,domain,priority,old_id:id||null,old_url:p?.page_url||null,etv:p?.etv??null});
  }
  // Suppression (domain and parent domains) is checked last, only for as many as are taken.
  const out=[];for(const c of [...best.values()].sort((a,b)=>b.priority-a.priority)){if(out.length>=max)break;if(!isSuppressed(state,'',c.domain))out.push(c)}
  return out;
}

/**
 * How well a URL's slug matches what this site could pitch: each topic word 1, each specific word of the best-matching
 * pitchable page 2, a resource-style slug 1. Returns {score, asset} (asset: that page, or null).
 */
export function slugScore(url,site,assets=[]){
  let path='';try{path=decodeURIComponent(new URL(url).pathname).toLowerCase()}catch{return {score:0,asset:null}}
  const words=new Set(tokens(path.replace(/[-_/.+]/g,' '))),topic=new Set(tokens(site?.topic||''));
  let asset=null,n=0;
  for(const a of assets){
    const want=new Set([...tokens(a.h1||a.title||''),...(a.terms||[]).filter(t=>!String(t).includes(' ')).slice(0,15)]);
    const k=[...want].filter(w=>words.has(w)&&!topic.has(w)&&!GENERIC.has(w)).length;if(k>n){asset=a;n=k}
  }
  return {score:[...topic].filter(w=>words.has(w)).length+n*2+(RESOURCE_SLUG.test(path.replace(/[-_/.]/g,' '))?1:0),asset};
}

/**
 * Dive into the chosen publishers within `fetches` requests. Returns {candidates, stats}: each candidate is shaped like any
 * discoverProspects candidate (kind 'deepdive') with the best page as `url` and the second best as `alt`, which is read only
 * when the first does not qualify. Both are reserved from the request budget when picked. A publisher is marked in
 * state.deepdive (90-day rest) once its dive completes; one cut short by the deadline is tried again next cycle.
 */
export async function deepDive({state,sites,pitchList=()=>[],blocked=()=>false,pathOk=()=>true,skip=new Set(),fetchImpl=fetch,now=()=>Date.now(),deadline=Infinity,
  publishers=DEEPDIVE.publishers,fetches=DEEPDIVE.fetches,concurrency=3}={}){
  state.deepdive??={};
  for(const [d,x] of Object.entries(state.deepdive))if(!(now()-Date.parse(x?.at||'')<=DEEPDIVE.cooldownDays*DAY))delete state.deepdive[d];
  const bySite=new Map(sites.map(s=>[s.domain,s]));
  const list=publishers>0&&fetches>0?deepdiveCandidates(state,sites,{now:now(),blocked,pitchable:d=>pitchList(d).length>0,skip,max:publishers}):[];
  const stats={publishers:0,robots_unreachable:0,robots_skipped:0,moved:0,sitemaps:0,urls:0,fetches:0},candidates=[];
  // Requests are reserved per publisher (robots + sitemaps + pages) and what a publisher did not use is handed back; a worker
  // that finds the budget held by publishers still in progress waits for it instead of giving up.
  let left=fetches,inflight=0;const waiters=[];
  const reserve=async()=>{while(left<3&&inflight>0)await new Promise(r=>waiters.push(r));if(left<3||now()>=deadline)return 0;
    const n=Math.min(1+DEEPDIVE.sitemaps+DEEPDIVE.picks,left);left-=n;inflight++;return n};
  const release=n=>{left+=n;inflight--;waiters.splice(0).forEach(r=>r())};
  const done=(c,checked,found)=>{state.deepdive[c.domain]={at:iso(now()),checked,found};state.deepdive_queue=(state.deepdive_queue||[]).filter(x=>x.domain!==c.domain)};
  await pool(list,concurrency,async c=>{
    // A publisher needs at least robots.txt, one sitemap and one page.
    let budget=await reserve();if(!budget)return;
    const get=async(url,accept,maxBytes,timeout)=>{if(budget<=0||now()>=deadline)return null;budget--;stats.fetches++;return fetchPage(url,{fetchImpl,accept,maxBytes,timeout,redirects:3})};
    try{
      stats.publishers++;
      const rb=await get(`https://${c.domain}/robots.txt`,'text/plain',200000,6000);if(!rb)return;
      // RFC 9309: a robots.txt that cannot be read (no answer, 429, 5xx, or an unreadable body) means "assume disallowed".
      if(rb.status===0||rb.status===429||rb.status>=500||(rb.status===200&&!/text|html/i.test(rb.type||''))){stats.robots_unreachable++;return done(c,0,0)}
      // A domain that now redirects elsewhere is another publisher: its pages are not this one's.
      const host=hostOf(rb.url)||c.domain;if(host!==c.domain){stats.moved=(stats.moved||0)+1;return done(c,0,0)}
      const robots=parseRobots(rb.status===200?rb.body:''),origin=(()=>{try{return new URL(rb.url).origin}catch{return `https://${c.domain}`}})();
      const here=u=>hostOf(u)===host,allowed=u=>{if(robotsAllows(robots,u))return true;stats.robots_skipped++;return false};
      const queue=robots.sitemaps.map(u=>normUrl(u)).filter(u=>u&&here(u)).map(u=>({u}));
      for(const p of ['/sitemap.xml','/sitemap_index.xml','/wp-sitemap.xml','/post-sitemap.xml'])queue.push({u:origin+p,fallback:true});
      const seen=new Set(),urls=new Map();let read=0,tries=0;
      // Room is kept for the page fetches: one at least, two once a sitemap was read.
      while(queue.length&&tries<DEEPDIVE.sitemaps&&urls.size<DEEPDIVE.urls&&budget>=(read?1+DEEPDIVE.picks:2)){
        const {u,fallback}=queue.shift();
        if(seen.has(u)||(fallback&&read)||/\.gz$/i.test(u))continue;seen.add(u); // compressed sitemaps are not read
        if(!allowed(u))continue;
        tries++;const res=await get(u,'application/xml,text/xml',1_000_000,10000);if(!res)return;
        const map=res.status===200?sitemapEntries(res.body):null;if(!map)continue;
        read++;stats.sitemaps++;
        if(map.index){
          const kids=map.locs.map(x=>normUrl(x.loc)).filter(x=>x&&here(x)&&!SKIP_MAP.test(x)&&!seen.has(x)).sort((a,b)=>mapRank(b)-mapRank(a));
          queue.unshift(...kids.slice(0,20).map(x=>({u:x})));continue;
        }
        for(const x of map.locs){if(urls.size>=DEEPDIVE.urls)break;const v=normUrl(x.loc);let path='';try{path=new URL(v).pathname}catch{continue}
          if(here(v)&&path!=='/'&&!urls.has(v)&&!SKIP_PATH.test(path)&&!NOT_A_PAGE.test(path)&&pathOk(path))urls.set(v,x.lastmod||'')}
      }
      stats.urls+=urls.size;
      const site=bySite.get(c.site),assets=pitchList(c.site),old=normUrl(c.old_url||'');
      const scored=[...urls].filter(([u])=>u!==old&&hashId(`${c.site}|${u}`)!==c.old_id).map(([u,lastmod])=>({u,lastmod,...slugScore(u,site,assets)}))
        .filter(x=>x.score>=DEEPDIVE.minScore).sort((a,b)=>b.score-a.score||b.lastmod.localeCompare(a.lastmod));
      const picks=[];for(const x of scored){if(picks.length>=Math.min(DEEPDIVE.picks,budget))break;if(allowed(x.u))picks.push(x)}
      budget-=picks.length;stats.fetches+=picks.length;done(c,urls.size,picks.length);
      if(!picks.length)return;
      const a=picks[0].asset||assets[0];
      candidates.push({site:c.site,domain:c.domain,url:picks[0].u,alt:picks[1]?.u||null,serp_title:'',query:`deepdive:${c.domain}`,footprint:'deepdive',kind:'deepdive',rank:null,
        asset:{site:a.site,url:a.url,title:a.title,h1:a.h1,type:a.type,terms:(a.terms||[]).slice(0,30)},etv:c.etv??null});
    }finally{release(budget)}
  });
  return {candidates,stats};
}

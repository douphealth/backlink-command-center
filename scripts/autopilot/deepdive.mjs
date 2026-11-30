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
import {fetchPage,pool,tokens,hostOf,normUrl,hashId,parseRobots,robotsAllows,sitemapEntries,safePublicUrl,ROBOTS_LIMITS,DAY,wasContacted} from './util.mjs';
import {isSuppressed} from './recipient-policy.mjs';
import {ownerSkippedDomain} from './owner-actions.mjs';

export const DEEPDIVE={publishers:15,fetches:60,sitemaps:3,urls:3000,picks:2,cooldownDays:90,retryDays:7,queueDays:30,minScore:2,robotsChecks:20};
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
/** A publisher dived recently rests 90 days; one whose robots.txt could not be read for a passing reason (timeout, 429, 5xx) only until retry_at. */
const resting=(x,now)=>!!x&&(x.retry_at?now<Date.parse(x.retry_at):now-Date.parse(x.at||'')<=DEEPDIVE.cooldownDays*DAY);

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
    if(!ok.has(site)||!domain||skip.has(domain)||active.has(domain)||publisherLevel.has(domain)||wasContacted(state,domain)||ownerSkippedDomain(state,domain))continue;
    if(resting(state.deepdive?.[domain],now)||!reopenable(state,site,domain)||blocked(site,domain))continue;
    const id=state.domains?.[key],p=id?state.prospects?.[id]:null,r=state.domain_rejections?.[key];
    const close=Number.isFinite(p?.score)?Math.min(1,p.score/45):CLOSENESS[r?.code]??.5;
    const priority=Number((close+1/(1+(ready.get(site)||0)/4)+(queued.has(key)?.5:0)).toFixed(3));
    if(!(best.get(domain)?.priority>=priority))best.set(domain,{site,domain,priority,old_id:id||null,old_url:p?.page_url||null,etv:p?.etv??null});
  }
  // Suppression (domain and parent domains) is checked last, only for as many as are taken.
  const out=[];for(const c of [...best.values()].sort((a,b)=>b.priority-a.priority)){if(out.length>=max)break;if(!isSuppressed(state,'',c.domain))out.push(c)}
  return out;
}

/** Light stemming for slug matching: plurals, -ing, -al, -ed and a final -e ("stains"/"stain", "removal"/"remove"/"removing"). */
export function stem(w){
  let x=String(w||'');
  if(x.length>4&&x.endsWith('ies'))x=x.slice(0,-3)+'y';
  else if(x.length>4&&/(?:ss|x|z|ch|sh)es$/.test(x))x=x.slice(0,-2);
  else if(x.length>3&&x.endsWith('s')&&!/(?:ss|us|is|as)$/.test(x))x=x.slice(0,-1);
  if(x.length>5&&x.endsWith('ing'))x=x.slice(0,-3);else if(x.length>5&&x.endsWith('al'))x=x.slice(0,-2);else if(x.length>4&&x.endsWith('ed'))x=x.slice(0,-2);
  if(x.length>4&&x.endsWith('e'))x=x.slice(0,-1);
  return x;
}
// Ordinary English words that tagline and how-to titles carry ("Some signals need attention", "Start with the spill",
// "Know when your roof pays you back"): one of them in a slug says nothing about what the page covers.
export const COMMON=new Set(['need','know','back','start','read','save','many','much','should','could','would','right','left','find','work','keep','take','give',
  'look','like','want','come','going','good','great','better','little','big','small','long','short','old','high','low','first','last','next','own','same','other',
  'another','every','each','some','something','thing','time','year','day','week','way','people','person','life','world','part','place','case','point','fact','hand',
  'end','here','there','where','while','still','even','ever','never','always','often','really','very','well','only','again','after','before','over','under','around',
  'through','against','between','onto','upon','within','without','say','said','tell','see','seen','show','try','call','ask','feel','seem','turn','leave','put','run',
  'mean','let','set','stop','pay','don','cant','won','isnt','arent','dont','doesnt','didnt','youre','were','yours','real','now','today','why','know','think','thought',
  'done','doing','did','get','gets','had','has','was','been','being','one','ones','lot','lots','kind','sure','okay','yet','soon','less','enough','quite','actually',
  'simply','also','more','most','into','your','this','that','these','those','what','when','which','who','whom','whose','how','here','start','starting','help','use'].map(stem));
const GENERIC_STEM=new Set([...GENERIC].map(stem));
const stems=text=>tokens(text).map(stem);
/**
 * How well a URL's slug matches what this site could pitch (light stemming on both sides): each topic word 2 (1 when it is a
 * generic or common word), each specific word of the best-matching pitchable page 2 (its title words and top terms, never a
 * generic or common word), a resource-style slug 1. A slug with no topic or specific match scores 0, so a common word or a
 * resource-style slug alone never makes a URL eligible. Returns {score, asset} (asset: that page, or null).
 */
/** What slugScore compares a URL with, built once per publisher (not once per URL): the site's topic words and each page's words. */
export function slugTargets(site,assets=[]){
  return {topic:new Set(stems(site?.topic||'')),pages:assets.map(a=>({a,want:[...new Set([...stems(a.h1||a.title||''),...stems((a.terms||[]).filter(t=>!String(t).includes(' ')).slice(0,15).join(' '))])]}))};
}
export function slugScore(url,site,assets=[],targets=slugTargets(site,assets)){
  let path='';try{path=decodeURIComponent(new URL(url).pathname).toLowerCase()}catch{return {score:0,asset:null}}
  const words=new Set(stems(path.replace(/[-_/.+]/g,' '))),topic=targets.topic;
  const weak=w=>GENERIC_STEM.has(w)||COMMON.has(w);
  let asset=null,n=0;
  for(const {a,want} of targets.pages){
    const k=want.filter(w=>words.has(w)&&!topic.has(w)&&!weak(w)).length;if(k>n){asset=a;n=k}
  }
  const strong=[...topic].filter(w=>words.has(w)&&!weak(w)).length,soft=[...topic].filter(w=>words.has(w)&&weak(w)).length;
  if(!strong&&!n)return {score:0,asset:null};
  return {score:strong*2+soft+n*2+(RESOURCE_SLUG.test(path.replace(/[-_/.]/g,' '))?1:0),asset};
}

// The robots.txt rules read this cycle, per state and publisher: the qualification fetch of a deep-dive page (and of every
// redirect it follows) is checked against them (deepdiveAllow).
const ROBOTS=new WeakMap();
const robotsOf=state=>{let m=ROBOTS.get(state);if(!m)ROBOTS.set(state,m=new Map());return m};
/**
 * The robots.txt check for a deep-dive candidate's qualification fetch (fetchPage's `allow`): the rules this cycle's dive read,
 * else (a candidate saved for a later cycle) robots.txt read again. A robots.txt that cannot be read disallows everything.
 */
export async function deepdiveAllow(state,domain,{fetchImpl=fetch}={}){
  let robots=robotsOf(state).get(domain);
  if(!robots){
    const rb=await fetchPage(`https://${domain}/robots.txt`,{fetchImpl,accept:'text/plain',maxBytes:ROBOTS_LIMITS.bytes,timeout:6000,redirects:3});
    robots=rb.status===200&&/text|html/i.test(rb.type||'')?parseRobots(rb.body):rb.status>=400&&rb.status<500&&rb.status!==429?parseRobots(''):parseRobots('User-agent: *\nDisallow: /\n');
    robotsOf(state).set(domain,robots);
  }
  return u=>robotsAllows(robots,u);
}
const tick=()=>new Promise(r=>setImmediate(r));
/**
 * Dive into the chosen publishers within `fetches` requests. Returns {candidates, stats}: each candidate is shaped like any
 * discoverProspects candidate (kind 'deepdive') with the best page as `url` and the second best as `alt`, which is read only
 * when the first does not qualify. Both are reserved from the request budget when picked. A publisher is marked in
 * state.deepdive (90-day rest) once its dive completes; one cut short by the deadline is tried again next cycle, and one whose
 * sitemaps could not be read for a passing reason (timeout, 429, 5xx) after 7 days.
 * robots.txt is honoured for the URL as the sitemap lists it and as normalised (a trailing '/' matters to a Disallow), and again
 * for every redirect the qualification fetch follows (deepdiveAllow). The candidate URL is the one the sitemap lists.
 * Scoring yields to the event loop and stops at the deadline, and robots.txt is matched only for the best-scored URLs, so a
 * publisher's crafted robots.txt and sitemaps cost bounded work.
 */
export async function deepDive({state,sites,pitchList=()=>[],blocked=()=>false,pathOk=()=>true,skip=new Set(),fetchImpl=fetch,now=()=>Date.now(),deadline=Infinity,
  publishers=DEEPDIVE.publishers,fetches=DEEPDIVE.fetches,concurrency=3}={}){
  state.deepdive??={};
  for(const [d,x] of Object.entries(state.deepdive))if(!(now()-Date.parse(x?.at||'')<=DEEPDIVE.cooldownDays*DAY))delete state.deepdive[d];
  const bySite=new Map(sites.map(s=>[s.domain,s]));
  const list=publishers>0&&fetches>0?deepdiveCandidates(state,sites,{now:now(),blocked,pitchable:d=>pitchList(d).length>0,skip,max:publishers}):[];
  const stats={publishers:0,robots_unreachable:0,robots_skipped:0,moved:0,sitemaps:0,urls:0,fetches:0},candidates=[];
  // Requests are reserved per publisher (robots + sitemaps + pages) and what a publisher did not use is handed back; a worker
  // that finds the budget held by publishers still in progress waits for it instead of giving up. A publisher started on the
  // budget's tail that runs out before any page could be scored (say after a sitemap index) is not marked: it is tried again
  // next cycle instead of resting 90 days.
  let left=fetches,inflight=0;const waiters=[];
  const reserve=async()=>{while(left<3&&inflight>0)await new Promise(r=>waiters.push(r));if(left<3||now()>=deadline)return 0;
    const n=Math.min(1+DEEPDIVE.sitemaps+DEEPDIVE.picks,left);left-=n;inflight++;return n};
  const release=n=>{left+=n;inflight--;waiters.splice(0).forEach(r=>r())};
  const done=(c,checked,found,{retryDays=0}={})=>{state.deepdive[c.domain]={at:iso(now()),checked,found,...(retryDays?{retry_at:iso(now()+retryDays*DAY)}:{})};state.deepdive_queue=(state.deepdive_queue||[]).filter(x=>x.domain!==c.domain)};
  await pool(list,concurrency,async c=>{
    // A publisher needs at least robots.txt, one sitemap and one page.
    let budget=await reserve();if(!budget)return;
    // `allow`: robots.txt, checked by fetchPage before every hop (the URL requested and each redirect), once robots.txt is read.
    const get=async(url,accept,maxBytes,timeout,allow=null)=>{if(budget<=0||now()>=deadline)return null;budget--;stats.fetches++;return fetchPage(url,{fetchImpl,accept,maxBytes,timeout,redirects:3,allow})};
    try{
      stats.publishers++;
      // RFC 9309 2.5: at least 500 KiB of robots.txt is parsed (parseRobots drops a line cut off at the limit).
      const rb=await get(`https://${c.domain}/robots.txt`,'text/plain',ROBOTS_LIMITS.bytes,6000);if(!rb)return;
      // RFC 9309: a robots.txt that cannot be read (no answer, 429, 5xx, or an unreadable body) means "assume disallowed".
      // No answer, 429 and 5xx pass: such a publisher is tried again after 7 days instead of resting 90.
      if(rb.status===0||rb.status===429||rb.status>=500){stats.robots_unreachable++;return done(c,0,0,{retryDays:DEEPDIVE.retryDays})}
      if(rb.status===200&&!/text|html/i.test(rb.type||'')){stats.robots_unreachable++;return done(c,0,0)}
      // A domain that now redirects elsewhere is another publisher: its pages are not this one's.
      const host=hostOf(rb.url)||c.domain;if(host!==c.domain){stats.moved=(stats.moved||0)+1;return done(c,0,0)}
      const robots=parseRobots(rb.status===200?rb.body:''),origin=(()=>{try{return new URL(rb.url).origin}catch{return `https://${c.domain}`}})();
      robotsOf(state).set(c.domain,robots);
      const here=u=>hostOf(u)===host,allowed=u=>{if(robotsAllows(robots,u))return true;stats.robots_skipped++;return false};
      // A sitemap is checked against robots.txt as listed (normUrl drops a trailing '/', which a Disallow may name) and as fetched.
      const queue=robots.sitemaps.map(raw=>({u:normUrl(raw),raw})).filter(x=>x.u&&here(x.u));
      for(const p of ['/sitemap.xml','/sitemap_index.xml','/wp-sitemap.xml','/post-sitemap.xml'])queue.push({u:origin+p,fallback:true});
      const seen=new Set(),urls=new Map();let read=0,tries=0,starved=false,transient=false;
      // Room is kept for the page fetches: one at least, two once a sitemap was read.
      while(queue.length&&tries<DEEPDIVE.sitemaps&&urls.size<DEEPDIVE.urls){
        if(budget<(read?1+DEEPDIVE.picks:2)){starved=!urls.size;break}
        const {u,raw,fallback}=queue.shift();
        if(seen.has(u)||(fallback&&read)||/\.gz$/i.test(u))continue;seen.add(u); // compressed sitemaps are not read
        if(raw&&raw!==u&&!allowed(raw)||!allowed(u))continue;
        tries++;const res=await get(u,'application/xml,text/xml',1_000_000,10000,x=>robotsAllows(robots,x));if(!res)return;
        // Redirected into a path robots.txt disallows: not requested (R5E-7).
        if(res.error==='robots_disallowed'){stats.robots_skipped++;continue}
        if(res.status===0||res.status===429||res.status>=500)transient=true; // a passing failure, not the publisher's answer
        const map=res.status===200?sitemapEntries(res.body):null;if(!map)continue;
        read++;stats.sitemaps++;
        if(map.index){
          const rawLoc=new Map(map.locs.map(x=>[normUrl(x.loc),String(x.loc||'').trim()]));
          const kids=map.locs.map(x=>normUrl(x.loc)).filter(x=>x&&here(x)&&!SKIP_MAP.test(x)&&!seen.has(x)).sort((a,b)=>mapRank(b)-mapRank(a));
          queue.unshift(...kids.slice(0,20).map(x=>({u:x,raw:rawLoc.get(x)})));continue;
        }
        for(const x of map.locs){if(urls.size>=DEEPDIVE.urls)break;const v=normUrl(x.loc),raw=String(x.loc||'').trim();let path='';try{path=new URL(v).pathname}catch{continue}
          // The URL as listed is kept (normUrl drops a trailing '/', which a Disallow may name): it is checked and fetched as is.
          if(here(v)&&path!=='/'&&!urls.has(v)&&!SKIP_PATH.test(path)&&!NOT_A_PAGE.test(path)&&pathOk(path))urls.set(v,{lastmod:x.lastmod||'',raw:here(raw)&&safePublicUrl(raw)?raw:v})}
      }
      if(starved){stats.starved=(stats.starved||0)+1;return}
      // Nothing read because the sitemaps failed for a passing reason: tried again after 7 days, not rested 90.
      if(!urls.size&&transient){stats.sitemaps_unreachable=(stats.sitemaps_unreachable||0)+1;return done(c,0,0,{retryDays:DEEPDIVE.retryDays})}
      stats.urls+=urls.size;
      const site=bySite.get(c.site),assets=pitchList(c.site),old=normUrl(c.old_url||''),targets=slugTargets(site,assets),scored=[];let n=0;
      for(const [u,{lastmod,raw}] of urls){
        if(++n%300===0){await tick();if(now()>=deadline)return} // cut short: tried again next cycle
        if(u===old||hashId(`${c.site}|${u}`)===c.old_id)continue;
        const sc=slugScore(u,site,assets,targets);if(sc.score>=DEEPDIVE.minScore)scored.push({u,raw,lastmod,...sc});
      }
      scored.sort((a,b)=>b.score-a.score||b.lastmod.localeCompare(a.lastmod));
      // robots.txt for the best-scored URLs only, as listed and as normalised.
      const picks=[];
      for(const x of scored.slice(0,DEEPDIVE.robotsChecks)){if(picks.length>=Math.min(DEEPDIVE.picks,budget))break;if(allowed(x.raw)&&(x.raw===x.u||allowed(x.u)))picks.push(x)}
      budget-=picks.length;stats.fetches+=picks.length;done(c,urls.size,picks.length);
      if(!picks.length)return;
      const a=picks[0].asset||assets[0];
      candidates.push({site:c.site,domain:c.domain,url:picks[0].raw,alt:picks[1]?.raw||null,serp_title:'',query:`deepdive:${c.domain}`,footprint:'deepdive',kind:'deepdive',rank:null,
        asset:{site:a.site,url:a.url,title:a.title,h1:a.h1,type:a.type,terms:(a.terms||[]).slice(0,30)},etv:c.etv??null});
    }finally{release(budget)}
  });
  return {candidates,stats};
}

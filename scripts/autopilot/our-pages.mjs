/**
 * Our own pages that could cite a publisher's article: the page index of this cycle's crawl, the topical relevance test, and the
 * pick of the best related page for cite-first (cite-first.mjs: we link to their article first, unconditionally, and only then
 * pitch). Nothing here offers, tracks or asks for anything in return: 3-way link exchanges were retired (Dec 2026) and their
 * code removed; legacy p.exchange records stay in the vault untouched and only route a reply to the owner (replies.mjs).
 */
import {tokens,normUrl,hostOf,rootDomain,sameSite} from './util.mjs';
import {pageIssue,utilityPage} from './indexation.mjs';
import {stem,GENERIC,subjectWords,coreWords,coverNeed} from './topical.mjs';

/** A citing page must be a real article: words, and the thresholds a topical match must reach. */
const MIN_WORDS=500,MIN_SHARED=3,MIN_SCORE=8,CTX_BODY_MAX=3;
// Pages Google will not index as themselves (searchconsole.mjs classes): a link from them is worth little.
const UNLINKABLE=new Set(['noindex','canonical_elsewhere','redirect','not_found']);
const related=(x,y)=>!!x&&!!y&&(sameSite(x,y)||sameSite(y,x));
// Stemming, the filler-word list and the title core are shared with the pitch pairing (topical.mjs): one definition of "related".
const words=subjectWords;
const pathWords=url=>{try{return new URL(url).pathname.replace(/[-_/.]/g,' ')}catch{return ''}};

/** Failing sites in an indexation report (the health rule `site_failing`): no message links to one, no page of theirs cites. */
export const failingSites=indexation=>new Set((indexation?.sites||[]).filter(s=>s.alert&&s.server_error>=10).map(s=>rootDomain(s.site)));

/**
 * Pages of our sites that can carry a contextual outbound link (a citation): HTTP 200, indexable as themselves (no noindex, self
 * canonical, no redirect), not utility or legal pages, at least 500 words, with title words. `crawl` is this cycle's crawl
 * ([{site,pages}]) or the crawl cache ({url: record}). Also keeps, for every crawled page of ours, the hosts its content
 * links to (crawl.mjs external_links and external_hosts), for the "already links to B" filter.
 */
export function buildPageIndex(crawl,sites,{failing=[]}={}){
  const ours=new Set((sites||[]).map(s=>rootDomain(s.domain)).filter(Boolean)),bySite=new Map(),pages=new Map();
  const records=Array.isArray(crawl)?crawl.flatMap(s=>(s?.pages||[]).map(p=>[s.site,p])):Object.values(crawl||{}).map(p=>[p?.site,p]);
  for(const [siteName,p] of records){
    const d=rootDomain(siteName||p?.site),url=normUrl(p?.url||'');
    if(!url||!ours.has(d)||!sameSite(hostOf(url),d)||p.status!==200)continue;
    // external_links (crawl.mjs) leaves out social, shop and wordpress.com hosts and share-/login- paths; external_hosts lists
    // every host the content links to, so a link to such a publisher is still seen.
    const ext=Array.isArray(p.external_links)?p.external_links:[],hosts=[...new Set([...ext.map(l=>hostOf(l?.url)),...(Array.isArray(p.external_hosts)?p.external_hosts.map(rootDomain):[])].filter(Boolean))];
    const rec={site:d,url,hosts,listed:ext.length};
    pages.set(url,rec);if(p.final_url&&normUrl(p.final_url)!==url)pages.set(normUrl(p.final_url),rec);
    if(pageIssue(p)!==null||(Number(p.words)||0)<MIN_WORDS||utilityPage(p.url))continue;
    const head=words(`${p.h1||''} ${p.title||''}`);if(!head.length)continue;
    const body=[...new Set([...(p.h2||[]).flatMap(words),...(p.terms||[]).filter(t=>!String(t).includes(' ')).slice(0,40).flatMap(words)])].filter(w=>!head.includes(w));
    const phrases=[...new Set((p.terms||[]).filter(t=>String(t).includes(' ')).map(words).filter(w=>w.length===2).map(w=>w.join(' ')))].slice(0,25);
    const title=String(p.h1||p.title||'').replace(/\s+/g,' ').trim().slice(0,180);
    const entry={site:d,url,title,words:Number(p.words)||0,head,core:coreWords(title),body,phrases,hosts};
    (bySite.get(d)||bySite.set(d,[]).get(d)).push(entry);
  }
  for(const list of bySite.values())list.sort((a,b)=>a.url.localeCompare(b.url));
  return {ours,sites:bySite,pages,failing:new Set([...failing].map(rootDomain))};
}

/** What B's article is about: its title, the section that fits, that section's text and the article excerpt. */
export function articleContext(p){
  const all=tokens(`${p.title||''} ${p.fit_section||''} ${p.fit_excerpt||''} ${String(p.excerpt||'').slice(0,1500)}`).map(stem).filter(w=>w.length>2&&!GENERIC.has(w));
  const pairs=new Set();for(let i=0;i+1<all.length;i++)pairs.add(`${all[i]} ${all[i+1]}`);
  const head=new Set(words(`${p.title||''} ${p.fit_section||''} ${pathWords(p.page_url)}`));
  return {head,ctx:new Set([...all,...head]),pairs,core:coreWords(p.title)};
}
/**
 * Topical relevance of our page `c` to B's article (0 = not related). A citation is only credible from a page that could
 * cite B's article, so before any scoring the two subjects must meet (topical.mjs; the 2026-12-04 Sent folder offered a
 * houseplant page to a running blog and a LinkedIn-notifications page to a lung charity on a shared word or two):
 *   - C's subject is B's: a core word of C's title is in B's title, section or URL, and B's article covers the core (both words
 *     of a two-word core, two of three, half of a longer one);
 *   - B's subject is on C: a core word of B's title is in C's title, headings or leading terms.
 * Then, as before: at least MIN_SHARED (3) distinct shared meaningful words, one of them from C's title, and a minimum score.
 * Title-to-title matches weigh most, incidental body words count at most CTX_BODY_MAX, and a shared two-word phrase adds 2
 * unless both its words were already counted as title matches.
 */
export function relevance(c,{head,ctx,pairs,core:theirs=[]},{minShared=MIN_SHARED,minScore=MIN_SCORE,minSubject=1}={}){
  const core=c.core?.length?c.core:c.head;
  if(!core.some(w=>head.has(w))||core.filter(w=>ctx.has(w)).length<coverNeed(core.length))return 0;
  if(theirs.length&&!theirs.some(w=>c.head.includes(w)||c.body.includes(w)))return 0;
  const shared=new Set([...c.head,...c.body].filter(w=>ctx.has(w))),titled=c.head.filter(w=>ctx.has(w));
  if(shared.size<minShared||!titled.length)return 0;
  let s=0,subject=0,incidental=0;
  for(const w of c.head){if(head.has(w)){s+=3;subject++}else if(ctx.has(w)){s+=2;subject++}}
  for(const w of c.body){if(head.has(w)){s+=2;subject++}else if(ctx.has(w)&&incidental<CTX_BODY_MAX){s++;incidental++}}
  s+=2*c.phrases.filter(x=>pairs.has(x)&&!x.split(' ').every(w=>titled.includes(w))).length;
  return subject>=Math.max(1,minSubject)&&s>=minScore?s:0;
}

/** Our sites publisher `b` already links to (a won, existing or lost link): never chosen to cite it, so nothing looks traded. */
function linkedFrom(state,b,except){
  const out=new Set();
  for(const q of Object.values(state?.prospects||{})){
    if(!q||q===except||except?.id&&q.id===except.id||!related(rootDomain(q.domain||hostOf(q.page_url)),b))continue;
    for(const u of ['won','already_linked','lost'].includes(q.status)?[q.won?.target,q.existing_link?.url]:[])if(u&&hostOf(u))out.add(hostOf(u));
  }
  return out;
}

/**
 * The page of ours best placed to cite prospect `p`'s article (publisher B, pitched for our site A), or null. Never a page on
 * A or on B, on a failing or paused site, on a site B already links to, a page that already links to B, or one Google will not
 * index. Ties: higher score, then the URL. Returns {site, page, title, their_url, their_title, score}.
 */
export function pickOurPage(p,targetSite,{index,state={},failing}={}){
  if(!p||!index?.sites)return null;
  const a=rootDomain(typeof targetSite==='string'?targetSite:targetSite?.domain||p.site),b=rootDomain(p.domain||hostOf(p.page_url));
  if(!a||!b||!p.page_url||[...(index.ours||[])].some(d=>related(d,b)))return null;
  const down=new Set([...(failing||index.failing||[]),...Object.keys(state.paused_sites||{})].map(rootDomain)),want=articleContext(p),linked=linkedFrom(state,b,p);
  let best=null;
  for(const [site,list] of index.sites){
    if(related(site,a)||related(site,b)||down.has(site)||[...linked].some(f=>related(f,site)))continue;
    for(const c of list){
      if(c.hosts.some(h=>related(h,b))||UNLINKABLE.has(state.index_status?.[c.url]?.class))continue;
      const score=relevance(c,want);if(!score)continue;
      if(!best||score>best.score||score===best.score&&c.url<best.c.url)best={c,score};
    }
  }
  return best?{site:best.c.site,page:best.c.url,title:best.c.title,their_url:p.page_url,their_title:String(p.title||'').replace(/\s+/g,' ').trim().slice(0,180),score:best.score}:null;
}

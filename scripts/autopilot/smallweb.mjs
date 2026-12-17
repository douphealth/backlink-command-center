/**
 * Small web (free, no key): Kagi's public list of about 46,000 independent personal blogs (github.com/kagisearch/smallweb, MIT,
 * smallweb.txt: one RSS or Atom feed per line). Hobby and personal bloggers are the editors least likely to answer with a price:
 * by 2026-12 most replies to search-found publishers were rate cards (prospect.mjs placementSeller).
 *
 * Each cycle reads the next slice of the list (a cursor in state walks it, so the whole list is read about once a month at
 * five cycles a day), fetches those feeds a few at a time, and keeps a recent post only when its title and summary are about one
 * of our pitchable pages (topical.mjs topicalFit 'specific'; a bare topic word is not enough). Each blog gives at most one
 * candidate, for the shared admission and qualification path, as a free source: the page we pitch is chosen once the post is read,
 * and a post that does not qualify has the blog's own links or resources page looked up (prospect.mjs probeResourcePage).
 *
 * Feed text is untrusted input: only matched by words, never given to a model; post URLs must be public http(s) URLs.
 * Bounded: one list download, at most 300 feeds, 40 candidates and 3 minutes per cycle; failures cost nothing but the slice.
 * Logs and the published stage result carry counts only (no feeds, URLs or domains).
 */
import {fetchPage,normUrl,hostOf,sameSite,safePublicUrl,DAY} from './util.mjs';
import {BLOCKED} from './prospect.mjs';
import {subjectWords,coreWords,topicalFit} from './topical.mjs';

export const SMALLWEB_LIST='https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt';
export const SMALLWEB_LIMITS={feeds:300,candidates:40,perSite:6,concurrency:12,timeout:8000,feedBytes:600000,listBytes:4_000_000,maxAgeDays:730,budgetMs:180000};
const NOT_A_PAGE=/\.(pdf|jpe?g|png|gif|webp|svg|zip|gz|mp4|mp3|mov|docx?|xlsx?|pptx?|txt|csv|json|xml)$/i;
const EMPTY=()=>({feeds:0,feeds_read:0,posts:0,candidates:0,qualified:0,with_email:0,errors:0,timeouts:0});
const slim=a=>({site:a.site,url:a.url,title:a.title,h1:a.h1,type:a.type,terms:(a.terms||[]).slice(0,30)});

/** Feed URLs of the list, in its order: http(s) lines only, no duplicates. */
export function parseList(text){
  const seen=new Set(),out=[];
  for(const line of String(text||'').split(/\r?\n/)){const u=line.trim();if(!/^https?:\/\/\S+$/i.test(u)||seen.has(u))continue;seen.add(u);out.push(u)}
  return out;
}

const decode=s=>String(s||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/<[^>]*>/g,' ')
  .replace(/&(?:amp|#38);/g,'&').replace(/&(?:lt|#60);/g,'<').replace(/&(?:gt|#62);/g,'>').replace(/&(?:quot|#34);/g,'"').replace(/&(?:apos|#39|#039);/g,"'")
  .replace(/&#(\d+);/g,(_,n)=>{const c=Number(n);return c>31&&c<0x10ffff?String.fromCodePoint(c):' '}).replace(/&[a-z]+;/gi,' ').replace(/\s+/g,' ').trim();
const tag=(xml,names)=>{for(const n of names){const m=xml.match(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`,'i'));if(m)return m[1]}return ''};
/** The posts of an RSS or Atom feed: {title, url, at, summary}. Anything unparseable is skipped. */
export function parseFeed(xml,base){
  const out=[],body=String(xml||'').slice(0,SMALLWEB_LIMITS.feedBytes);
  for(const m of body.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)){
    const it=m[2];let link=decode(tag(it,['link']));
    if(!/^https?:/i.test(link)){
      const alts=[...it.matchAll(/<link\b([^>]*)\/?>/gi)].map(x=>x[1]);
      const pick=alts.find(a=>/rel\s*=\s*["']alternate["']/i.test(a))||alts.find(a=>!/rel\s*=/i.test(a))||'';
      link=(pick.match(/href\s*=\s*["']([^"']+)["']/i)||[])[1]||'';
    }
    const url=normUrl(decode(link),base);if(!url)continue;
    const at=Date.parse(decode(tag(it,['pubDate','published','updated','dc:date'])));
    out.push({title:decode(tag(it,['title'])).slice(0,200),url,at:Number.isFinite(at)?at:null,summary:decode(tag(it,['description','summary','content:encoded','content'])).slice(0,600)});
  }
  return out;
}

/**
 * Best pitchable page of ours for a post, or null: the post's title, URL words and summary must be about that page
 * (topicalFit 'specific') and its title or URL must hold two of the page's core words. Ties go to the page with more shared words.
 */
export function matchPost(post,assets,sitesByDomain){
  const head=new Set(subjectWords(`${post.title} ${pathWords(post.url)}`));if(!head.size)return null;
  const ctx=new Set([...head,...subjectWords(post.summary)]);let best=null;
  for(const a of assets){
    const site=sitesByDomain.get(a.site);if(!site)continue;
    if(topicalFit(a.h1||a.title,{head,ctx,resource:false},{topic:site.topic})!=='specific')continue;
    // The post's own title must name the subject, not only its summary: two of our core words (the one, for a one-word core).
    const core=coreWords(a.h1||a.title);if(core.filter(w=>head.has(w)).length<Math.min(2,core.length))continue;
    const n=subjectWords(`${a.title} ${a.h1||''}`).filter(w=>ctx.has(w)).length;
    if(!best||n>best.n)best={asset:a,site,n};
  }
  return best;
}
const pathWords=u=>{try{return decodeURIComponent(new URL(u).pathname).replace(/[-_/.]/g,' ')}catch{return ''}};

/**
 * This cycle's slice. Returns {candidates, stats}; candidates have the shared candidate shape (kind 'smallweb', `etv:null`, so
 * never sized by a paid lookup). `admit(site,domain,path)` applies the shared admission rules (already evaluated, cooled down,
 * platforms...). state.smallweb = {cursor, total, pass, at}.
 */
export async function smallwebCandidates(opts={}){
  try{return await read(opts)}catch{return {candidates:[],stats:{...EMPTY(),errors:1,internal_errors:1}}} // never fails the prospects stage
}
async function read({state,sites,assets,admit=()=>true,fetchImpl=fetch,now=Date.now,maxFeeds=SMALLWEB_LIMITS.feeds,maxCandidates=SMALLWEB_LIMITS.candidates,
  deadline=Infinity,listUrl=SMALLWEB_LIST}){
  const stats=EMPTY(),cap=Math.max(0,Math.min(SMALLWEB_LIMITS.candidates,maxCandidates)),n=Math.max(0,Math.min(SMALLWEB_LIMITS.feeds,maxFeeds));
  if(!cap||!n||!assets?.length)return {candidates:[],stats};
  const list=await fetchPage(listUrl,{fetchImpl,timeout:20000,maxBytes:SMALLWEB_LIMITS.listBytes,accept:'text/plain',redirects:2}).catch(()=>null);
  const feeds=list?.status===200?parseList(list.body):[];
  if(!feeds.length){stats.errors++;return {candidates:[],stats}}
  const sw=state.smallweb??={cursor:0,pass:0};
  let cursor=Number.isInteger(sw.cursor)&&sw.cursor>=0&&sw.cursor<feeds.length?sw.cursor:0;
  const slice=[];for(let i=0;i<Math.min(n,feeds.length);i++)slice.push(feeds[(cursor+i)%feeds.length]);
  const bySite=new Map(sites.map(s=>[s.domain,s])),t0=now(),oldest=t0-SMALLWEB_LIMITS.maxAgeDays*DAY;
  const own=d=>sites.some(s=>sameSite(d,s.domain)),perSite={},out=[],taken=new Set();
  const drop=k=>{stats.filtered??={};stats.filtered[k]=(stats.filtered[k]||0)+1};
  let next=0,done=0;
  const worker=async()=>{
    while(next<slice.length&&out.length<cap&&now()<deadline){
      const feed=slice[next++];done++;
      if(!safePublicUrl(feed)){drop('bad_url');continue}
      const blog=hostOf(feed);if(own(blog)||BLOCKED.test(blog)){drop('own_or_platform');continue}
      let res=null;try{res=await fetchPage(feed,{fetchImpl,timeout:SMALLWEB_LIMITS.timeout,maxBytes:SMALLWEB_LIMITS.feedBytes,accept:'application/rss+xml,application/atom+xml,application/xml,text/xml',redirects:2})}catch{res=null}
      if(res?.status!==200||!res.body){stats.errors++;if(res?.error==='timeout')stats.timeouts++;continue}
      stats.feeds_read++;
      const posts=parseFeed(res.body,res.url||feed).filter(p=>!p.at||p.at>=oldest);stats.posts+=posts.length;
      let best=null;
      for(const p of posts){
        if(!safePublicUrl(p.url)){drop('bad_url');continue}
        const domain=hostOf(p.url);let path='';try{path=new URL(p.url).pathname}catch{continue}
        if(path===''||path==='/'||NOT_A_PAGE.test(path)){drop('not_a_post');continue}
        if(own(domain)||BLOCKED.test(domain)){drop('own_or_platform');continue}
        const m=matchPost(p,assets,bySite);if(!m)continue;
        if(!best||m.n>best.m.n)best={p,m,domain,path};
      }
      if(!best){drop('no_topic_match');continue}
      const {p,m,domain,path}=best;
      if(taken.has(domain)){drop('duplicate');continue}
      if((perSite[m.site.domain]||0)>=SMALLWEB_LIMITS.perSite){drop('site_cap');continue}
      if(!admit(m.site,domain,path))continue;
      taken.add(domain);perSite[m.site.domain]=(perSite[m.site.domain]||0)+1;
      out.push({site:m.site.domain,domain,url:p.url,serp_title:p.title,query:'smallweb',footprint:'smallweb',kind:'smallweb',rank:null,etv:null,asset:slim(m.asset)});
    }
  };
  await Promise.all(Array.from({length:SMALLWEB_LIMITS.concurrency},worker));
  // The cursor moves past what was actually read, so a cut-short cycle resumes where it stopped.
  cursor+=Math.min(done,slice.length);if(cursor>=feeds.length){cursor%=feeds.length;sw.pass=(sw.pass||0)+1}
  Object.assign(sw,{cursor,total:feeds.length,at:new Date(t0).toISOString()});
  stats.feeds=done;stats.candidates=out.length;
  return {candidates:out.slice(0,cap),stats};
}

/** After qualification: smallweb outcomes into result.sources.smallweb, and one counts-only log line. */
export function smallwebSettle(stats,checked,log=()=>{}){
  const r=stats.sources?.smallweb;if(!r)return null;
  const mine=(checked||[]).filter(p=>p&&p.kind==='smallweb'&&p.status);
  r.qualified=mine.filter(p=>!['rejected','already_linked'].includes(p.status)).length;r.with_email=mine.filter(p=>p.status==='ready').length;
  log(`small web (free): ${r.feeds} blogs read (${r.feeds_read} answered), ${r.posts} recent posts, ${r.candidates} on our topics, ${r.qualified} qualified, ${r.with_email} with a usable email`+
    `${r.errors?`, ${r.errors} failed feeds`:''}`);
  return r;
}

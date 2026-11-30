/**
 * Hacker News search (free, no key): Algolia's public HN Search API (hn.algolia.com/api/v1/search) with its documented
 * parameters only (query, tags, hitsPerPage, numericFilters). Story URLs about what a site's pitchable pages cover become
 * candidates for the shared admission and qualification path, paired with the page whose phrase found them.
 * HN item pages, Show/Ask/Launch HN posts, homepages, files, platforms, big media and our own sites are never candidates.
 * Bounded: at most 8 searches and 40 candidates per cycle, each search once per 30 days; a site whose last 6 searches
 * produced no qualified prospect rests for 30 days. Requests carry the shared user agent, time out fast and are not retried.
 * Logs and the published stage result carry counts only (no queries, URLs or domains).
 */
import {fetchPage,normUrl,hostOf,sameSite,safePublicUrl,DAY} from './util.mjs';
import {assetPhrases,BLOCKED} from './prospect.mjs';

export const HN_API='https://hn.algolia.com/api/v1/search';
export const HN_LIMITS={queries:8,candidates:40,reuseDays:30,window:6,restDays:30,maxAgeDays:1460,timeout:8000,keepDays:120};
// Platforms, code/paper hosts and big media that HN links to all the time: no editor adds an outreach link there.
const HN_SKIP=new Set(('ycombinator.com arxiv.org gitlab.com bitbucket.org codeberg.org sourceforge.net npmjs.com pypi.org crates.io docs.rs pkg.go.dev '+
  'huggingface.co kaggle.com dropbox.com notion.site bsky.app mastodon.social dev.to hackernoon.com lobste.rs producthunt.com indiehackers.com '+
  'archive.is archive.ph archive.today imgur.com loom.com figma.com observablehq.com replit.com codepen.io jsfiddle.net glitch.me '+
  'techcrunch.com theverge.com arstechnica.com wired.com engadget.com zdnet.com cnet.com venturebeat.com theregister.com gizmodo.com mashable.com '+
  'vice.com vox.com axios.com npr.org cnbc.com ft.com economist.com theatlantic.com newyorker.com latimes.com nature.com science.org sciencedirect.com '+
  'springer.com wiley.com acm.org ieee.org technologyreview.com scientificamerican.com newscientist.com phys.org sciencedaily.com theinformation.com '+
  'politico.com time.com fortune.com nymag.com slate.com salon.com huffpost.com independent.co.uk telegraph.co.uk dailymail.co.uk fastcompany.com '+
  'inc.com hbr.org sfgate.com towardsdatascience.com towardsai.net levelup.gitconnected.com betterprogramming.pub plainenglish.io openai.com anthropic.com meta.com nvidia.com ibm.com intel.com oracle.com mozilla.org cloudflare.com stripe.com').split(' '));
const skipHost=h=>{const p=String(h||'').split('.');for(let i=0;i<p.length-1;i++)if(HN_SKIP.has(p.slice(i).join('.')))return true;return false};
const NOT_A_PAGE=/\.(pdf|jpe?g|png|gif|webp|svg|zip|gz|mp4|mp3|mov|docx?|xlsx?|pptx?|txt|csv|json)$/i;
const HN_POST=/^\s*(?:show|ask|launch|tell)\s+hn\b/i;
const NOT_QUALIFIED=new Set(['rejected','already_linked']);
const STOPQ=new Set('a an and are as at be by for from how in into is it of on or the to vs via what when where why with your our my best free top new complete ultimate definitive guide guides tips ways online tool tools calculator calculators app apps'.split(' '));
const iso=ms=>new Date(ms).toISOString();
const at=(state,key)=>Date.parse(state.hn_queries?.[key]||'')||0;

/** Plain words for a full-text search: no operators, quotes or punctuation, at most `max` words, at least one real word. */
export function plainQuery(text,max=4){
  const w=String(text||'').toLowerCase().replace(/\b[a-z]+:\S*/g,' ').replace(/[^a-z0-9\s]+/g,' ').split(/\s+/).filter(x=>x&&!STOPQ.has(x)&&!/^\d+$/.test(x)).slice(0,max);
  const q=w.join(' ');return q.length>=4&&w.some(x=>x.length>=4)?q:'';
}
/**
 * One site's HN searches, best first: its topic, then each pitchable page's own distinctive phrases and title core, then the
 * topic's first two words. Each carries the page it pitches (the site's lead page for topic searches).
 */
export function hnQueries(site,assets,{max=16}={}){
  const list=(assets||[]).filter(a=>a.site===site.domain);if(!list.length)return [];
  const out=[],seen=new Set(),add=(q,asset)=>{if(q&&!seen.has(q)&&out.length<max){seen.add(q);out.push({q,asset})}};
  const topic=plainQuery(site.topic);add(topic,list[0]);
  for(const a of list.slice(0,6)){
    for(const b of assetPhrases(a,site,3))add(plainQuery(b,2),a);
    add(plainQuery(String(a.h1||a.title||'').split(/\s[|–—-]\s|:\s/)[0],3),a);
  }
  if(topic.split(' ').length>=3)add(plainQuery(topic,2),list[0]);
  return out;
}

/**
 * Self-tuning: a site whose last `window` HN searches (since its last rest) produced no qualified prospect rests for
 * `restDays`. Qualified = an HN prospect for that site and search, found after the search ran, that was not rejected.
 * Undecided while the site still has HN candidates waiting to be qualified (`queued`: the saved queue, or discovery's candidate
 * list once it has taken the queue over). Returns the number of sites resting now.
 */
export function hnTune(state,sites,{now=Date.now(),window=HN_LIMITS.window,restDays=HN_LIMITS.restDays,queued=state.candidate_queue||[]}={}){
  state.hn_yield??={};
  const found=new Map(),runs=new Map();
  for(const p of Object.values(state.prospects||{}))if(p?.kind==='hn'&&!NOT_QUALIFIED.has(p.status)){const k=`${p.site}|${String(p.query||'').replace(/^hn:/,'')}`;(found.get(k)??found.set(k,[]).get(k)).push(Date.parse(p.found_at)||0)}
  for(const [k,t] of Object.entries(state.hn_queries||{})){const i=k.indexOf('|');(runs.get(k.slice(0,i))??runs.set(k.slice(0,i),[]).get(k.slice(0,i))).push({q:k.slice(i+1),at:Date.parse(t)||0})}
  const pending=new Set(queued.filter(c=>c?.kind==='hn').map(c=>c.site));
  let resting=0;
  for(const s of sites){
    const y=state.hn_yield[s.domain];
    if(Date.parse(y?.skip_until||'')>now){resting++;continue}
    const since=Date.parse(y?.decided_at||'')||0;
    const last=(runs.get(s.domain)||[]).filter(x=>x.at>since).sort((a,b)=>b.at-a.at).slice(0,window);
    if(last.length<window||pending.has(s.domain))continue;
    const qualified=last.reduce((n,x)=>n+(found.get(`${s.domain}|${x.q}`)||[]).filter(t=>t>=x.at).length,0);
    if(!qualified){state.hn_yield[s.domain]={skip_until:iso(now+restDays*DAY),decided_at:iso(now),queries:window,qualified:0};resting++}
  }
  return resting;
}

/**
 * This cycle's searches: sites not resting, each search unused for `reuseDays`, one per site per round with the least
 * recently searched sites first (never-searched sites lead, in portfolio order), at most `max` in all.
 */
export function hnPlan(state,sites,assets,{max=HN_LIMITS.queries,reuseDays=HN_LIMITS.reuseDays,now=Date.now()}={}){
  const lastBy=new Map();
  for(const [k,t] of Object.entries(state.hn_queries||{})){const s=k.slice(0,k.indexOf('|')),v=Date.parse(t)||0;if(v>(lastBy.get(s)||0))lastBy.set(s,v)}
  const lanes=[];
  sites.forEach((site,i)=>{
    if(Date.parse(state.hn_yield?.[site.domain]?.skip_until||'')>now)return;
    const fresh=hnQueries(site,assets).filter(x=>now-at(state,`${site.domain}|${x.q}`)>reuseDays*DAY);
    if(fresh.length)lanes.push({site,fresh,last:lastBy.get(site.domain)||0,i});
  });
  lanes.sort((a,b)=>a.last-b.last||a.i-b.i);
  const out=[];
  for(let round=0;out.length<max;round++){let any=false;
    for(const l of lanes){if(out.length>=max)break;const x=l.fresh[round];if(x){any=true;out.push({site:l.site,q:x.q,asset:x.asset})}}
    if(!any)break}
  return out;
}

const slim=a=>({site:a.site,url:a.url,title:a.title,h1:a.h1,type:a.type,terms:(a.terms||[]).slice(0,30)});
const EMPTY=()=>({queries:0,hits:0,candidates:0,qualified:0,with_email:0,errors:0,timeouts:0});
/**
 * Run this cycle's HN searches and return {candidates, stats}. Candidates have the shared candidate shape (kind 'hn') and
 * `etv:null`, so they never trigger paid traffic sizing. `admit(site,domain,path)` applies the shared admission rules
 * (platforms, gov/edu, own sites, competitors, UGC, already evaluated, contacted or suppressed). Never throws.
 */
export async function hnCandidates(opts={}){
  try{return await search(opts)}catch{return {candidates:[],stats:{...EMPTY(),errors:1,internal_errors:1}}} // a bug here never fails the prospects stage
}
async function search({state,sites,assets,admit=()=>true,queued,fetchImpl=fetch,now=Date.now,maxQueries=HN_LIMITS.queries,maxCandidates=HN_LIMITS.candidates,
  reuseDays=HN_LIMITS.reuseDays,maxAgeDays=HN_LIMITS.maxAgeDays,timeout=HN_LIMITS.timeout,deadline=Infinity}){
  state.hn_queries??={};
  const t0=now(),stats=EMPTY();
  for(const [k,t] of Object.entries(state.hn_queries))if(t0-(Date.parse(t)||0)>HN_LIMITS.keepDays*DAY)delete state.hn_queries[k];
  const resting=hnTune(state,sites,{now:t0,...(queued?{queued}:{})});if(resting)stats.sites_resting=resting;
  const cap=Math.max(0,Math.min(HN_LIMITS.candidates,maxCandidates));
  if(maxQueries<=0||!cap)return {candidates:[],stats};
  const jobs=hnPlan(state,sites,assets,{max:Math.min(HN_LIMITS.queries,maxQueries),reuseDays,now:t0});
  const drop=k=>{stats.filtered??={};stats.filtered[k]=(stats.filtered[k]||0)+1};
  const since=Math.floor(t0/1000)-maxAgeDays*86400,seen=new Set(),tried=new Set(),lists=[];let failedInRow=0;
  for(const job of jobs){
    if(now()>=deadline||failedInRow>=2)break;
    const url=`${HN_API}?query=${encodeURIComponent(job.q)}&tags=story&hitsPerPage=50&numericFilters=${encodeURIComponent(`created_at_i>${since}`)}`;
    let hits=null,res=null;
    try{res=await fetchPage(url,{fetchImpl,timeout,maxBytes:2_000_000,accept:'application/json',redirects:1});
      if(res.status===200)hits=JSON.parse(res.body||'null')?.hits;}catch{hits=null}
    if(!Array.isArray(hits)){stats.errors++;failedInRow++;if(res?.error==='timeout')stats.timeouts++;
      if(res?.status===429)break; // rate limited: no more searches this cycle
      continue}
    failedInRow=0;stats.queries++;stats.hits+=hits.length;state.hn_queries[`${job.site.domain}|${job.q}`]=iso(now());
    const list=[];
    hits.forEach((h,i)=>{
      if(!h||typeof h.url!=='string'||!h.url){drop('no_url');return}
      const u=normUrl(h.url);if(!u||!safePublicUrl(u)){drop('bad_url');return}
      const domain=hostOf(u);let path='';try{path=new URL(u).pathname}catch{drop('bad_url');return}
      if(skipHost(domain)||BLOCKED.test(domain)){drop(/(^|\.)ycombinator\.com$/.test(domain)?'hn_item':'platform_or_giant');return}
      if((h._tags||[]).some(t=>/^(show_hn|ask_hn)$/.test(t))||HN_POST.test(h.title||'')){drop('hn_post');return}
      if(path===''||path==='/'){drop('homepage');return}
      if(NOT_A_PAGE.test(path)){drop('not_a_page');return}
      if(sites.some(s=>sameSite(domain,s.domain))){drop('own_site');return}
      const key=`${job.site.domain}|${domain}`;
      if(seen.has(u)||seen.has(domain)||tried.has(key)){drop('duplicate');return}
      tried.add(key);if(!admit(job.site,domain,path))return;
      seen.add(u);seen.add(domain);
      list.push({site:job.site.domain,domain,url:u,serp_title:String(h.title||'').slice(0,200),query:`hn:${job.q}`,footprint:'hn',kind:'hn',rank:i+1,etv:null,asset:slim(job.asset)});
    });
    lists.push(list);
  }
  // Fair share: one candidate from each search in turn until the cap, so one broad search cannot crowd out the rest.
  const candidates=[];
  for(let i=0;candidates.length<cap;i++){let any=false;for(const l of lists){if(i<l.length){any=true;candidates.push(l[i]);if(candidates.length>=cap)break}}if(!any)break}
  stats.candidates=candidates.length;
  const over=lists.reduce((n,l)=>n+l.length,0)-candidates.length;if(over>0)(stats.filtered??={}).over_cycle_cap=over;
  return {candidates,stats};
}

/**
 * After qualification: count this run's HN outcomes into result.sources.hn (qualified, with_email) and log one counts-only line.
 * `checked` is discovery's qualification output (prospect records, or {deferred}/{unresolved} markers).
 */
export function hnSettle(stats,checked,log=()=>{}){
  const mine=(checked||[]).filter(p=>p&&p.kind==='hn'&&p.status);
  if(!stats.sources?.hn&&!mine.length)return null;
  const r=(stats.sources??={}).hn??=EMPTY();
  r.qualified=mine.filter(p=>!NOT_QUALIFIED.has(p.status)).length;r.with_email=mine.filter(p=>p.status==='ready').length;
  log(`hacker news (free): ${r.queries} searches, ${r.hits} stories, ${r.candidates} candidates, ${r.qualified} qualified, ${r.with_email} with a usable email`+
    `${r.errors?`, ${r.errors} failed requests (${r.timeouts} timeouts)`:''}${r.sites_resting?`, ${r.sites_resting} sites resting after ${HN_LIMITS.window} searches with no result`:''}`);
  return r;
}

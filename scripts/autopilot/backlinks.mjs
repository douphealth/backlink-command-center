/**
 * The backlink ledger (v8 BL-5/6/9/10): one record per link, state.backlinks[normUrl(source)+'|'+normUrl(target)], kept only in
 * the encrypted vault. A link is keyed by the page that carries it and the page of ours it points to, never by the prospect that
 * pitched it, so one page linking to site A counts once and for A, whichever of our sites pitched it.
 *
 * An entry: {source_url, source_domain, target_url, site (our domain the link points to), anchor, rel, nofollow, sponsored, ugc,
 * placement (content|boilerplate), origin (outreach|won_elsewhere|existing|exchange), prospect_id, first_seen, last_seen,
 * last_checked, checks, http_status, final_url (only when the page redirected elsewhere), canonical (only when it names another
 * page; canonical_matches says which), canonical_matches, noindex, page_nofollow, state (live|missing|lost|unverifiable),
 * missing_since, lost_at, lost_reason, recovered_at, etag, last_modified, next_check, fail_streak, changes (last 10 {at, field,
 * from, to})}, plus when they apply: missing_reason, gone_since, unverifiable_reason, unchanged (304), last_parsed (when a page was read without the link; else last_seen), flags
 * (rel_degraded, noindexed, canonicalized, moved_to_boilerplate, target_changed), current_target, seeded, target_*.
 * Unknown fields stay null: nothing is invented.
 *
 * Pure parts: classifyCheck (what one fetched page shows: content vs boilerplate placement, a followed link preferred, rel flags;
 * a 200 challenge or a miss on a truncated body is unverifiable, never a miss) and observe (two strikes before lost, with a
 * reason; a lost link found again is recovered, not a new win; back-off of 4, 8, 16, 30 d on pages that do not answer).
 * Bounded network parts: recheckLedger (at most RECHECK_MAX pages a cycle, one fetch per page, conditional GET) and targetHealth
 * (our own pages only, at most TARGET_MAX GETs). Nothing here is published: ledgerCounts gives counts only.
 */
import {DAY,clamp,normUrl,hostOf,sameSite,safePublicUrl,links,fetchPage,hashId} from './util.mjs';
import {contentHtml} from './broken.mjs';
import {evaluatePublicPage} from '../refresh-public-intelligence.mjs';

export const RECHECK_MAX=30,TARGET_MAX=20,LOST_WINDOW_DAYS=180,LOST_KEEP_DAYS=400;
const BACKOFF=[4,8,16,30],CHANGES=10,MISSING_DAYS=3,GONE_DAYS=7,LIVE_DAYS=14,FULL_PARSE_DAYS=30,UNVERIFIABLE_AFTER=3;
const PRIORITY={missing:0,live:1,unverifiable:2,lost:3};
const iso=t=>new Date(t).toISOString();
const ms=t=>{const n=Date.parse(t||'');return Number.isFinite(n)?n:NaN};
/** Scheme, "www." and a trailing slash do not make a different page. */
const same=u=>normUrl(u||'').replace(/^https?:\/\/(?:www\.)?/i,'').toLowerCase();
const domains=list=>(list||[]).map(d=>String(d?.domain||d||'').toLowerCase()).filter(Boolean);
/** The domain of ours a URL belongs to (the longest match), or ''. */
const ourSite=(url,ours)=>{const h=hostOf(url);return h?ours.filter(d=>sameSite(h,d)).sort((a,b)=>b.length-a.length)[0]||'':''};
const followed=l=>!l.nofollow&&!l.sponsored&&!l.ugc;
const sameKey=(source,target)=>same(source)+'|'+same(target);
/** The entry from `source` that already holds `url` (as its target, or the page its link moved to), other than `except`. Spellings
 * that same() equates (scheme, www., trailing slash) are one link, whatever the exact ledger key. */
const holder=(ledger,source,url,except=null)=>{const s=same(source),u=same(url);
  return Object.values(ledger||{}).find(e=>e&&e!==except&&same(e.source_url)===s&&(same(e.target_url)===u||Boolean(e.current_target)&&same(e.current_target)===u))||null};

export const ledgerKey=(source,target)=>normUrl(source)+'|'+normUrl(target);
export const relFlags=rel=>{const t=String(rel||'').toLowerCase().split(/\s+/);return {nofollow:t.includes('nofollow'),sponsored:t.includes('sponsored'),ugc:t.includes('ugc')}};

/** Indexability of the page that carries the link, read as for our own pages (evaluatePublicPage). */
export function inspectPage(res){
  const t=evaluatePublicPage(res?.url||'',{status:res?.status||0,contentType:res?.type||'',headers:res?.headers||{},body:res?.body||''});
  return {http_status:res?.status||0,final_url:normUrl(res?.url||'')||null,canonical:t.canonical,canonical_matches:t.canonical?t.canonical_matches:null,
    noindex:t.noindex,page_nofollow:t.nofollow,challenge:t.probe_access==='challenge'};
}
/**
 * What one fetch of a page shows. status 'ok' (links: every link of ours, one per target, best first: in the content, then
 * followed), 'not_modified' (304) or 'unverifiable' (non-200, a 200 challenge, no body) with a reason code.
 */
export function classifyCheck(res,{ourDomains=[]}={}){
  const status=res?.status||0,ours=domains(ourDomains);
  const base={http_status:status,final_url:normUrl(res?.url||'')||null,redirected:Boolean(res?.redirected),truncated:Boolean(res?.truncated),etag:res?.etag||'',last_modified:res?.lastModified||''};
  if(status===304)return {...base,status:'not_modified'};
  if(status!==200)return {...base,status:'unverifiable',reason:res?.error?String(res.error).slice(0,40):`http_${status}`,gone:status===404||status===410};
  const page=inspectPage(res);
  const tag=placement=>l=>{const site=ourSite(l.url,ours);return site?{url:l.url,anchor:l.anchor,rel:l.rel||'follow',...relFlags(l.rel),placement,site}:null};
  const all=res.body?[...links(contentHtml(res.body),res.url).map(tag('content')),...links(res.body,res.url).map(tag('boilerplate'))].filter(Boolean):[];
  // A challenge page never carries our link: one that does is the real page, whatever the heuristic said.
  if(page.challenge&&!all.length)return {...base,status:'unverifiable',reason:'challenge',gone:false,page};
  if(!res.body)return {...base,status:'unverifiable',reason:'empty_body',gone:false,page};
  const best=new Map();
  for(const l of all){const k=same(l.url),b=best.get(k);
    if(!b||(b.placement!=='content'&&l.placement==='content')||(b.placement===l.placement&&!followed(b)&&followed(l)))best.set(k,l)}
  return {...base,status:'ok',page,links:[...best.values()]};
}
/**
 * One link of ours in a check: 'hit' (link; target_changed when only another page of the same site of ours is linked and
 * `loose`), 'miss' (reason 'redirected' when the page now redirects elsewhere, else 'link_removed'), 'unverifiable' (reason;
 * gone on 404/410; 'truncated' when the body was cut before the link could be read) or 'not_modified'.
 */
export function matchLink(check,target_url,{source_url='',loose=false}={}){
  if(check.status==='not_modified')return {outcome:'not_modified'};
  if(check.status!=='ok')return {outcome:'unverifiable',reason:check.reason,gone:Boolean(check.gone)};
  const t=same(target_url),exact=check.links.find(l=>same(l.url)===t);
  if(exact)return {outcome:'hit',link:exact};
  const h=hostOf(target_url),moved=loose&&h?check.links.find(l=>sameSite(h,l.site)):null;
  if(moved)return {outcome:'hit',link:moved,target_changed:true};
  if(check.truncated)return {outcome:'unverifiable',reason:'truncated',gone:false};
  return {outcome:'miss',reason:check.redirected&&check.final_url&&same(check.final_url)!==same(source_url)?'redirected':'link_removed'};
}

// ---------- cadence ----------
/** When a lost link was lost: lost_at, else (a seeded record without that date) when it was last seen. */
const lostAnchor=e=>ms(e.lost_at||e.last_seen||e.first_seen);
const jitter=key=>(parseInt(hashId(key),36)%49-24)*3600e3; // +/- 1 d, fixed per link (spreads re-checks, reproducible)
const liveNext=(key,now)=>iso(now+LIVE_DAYS*DAY+jitter(key));
const backoffNext=(streak,now)=>iso(now+BACKOFF[clamp(streak,1,BACKOFF.length)-1]*DAY);
/** Lost links: 7 d after the loss, 14 d after that, then every 30 d until 180 d after the loss; then never (frozen). */
function lostNext(e,now){
  const L=lostAnchor(e),at=Number.isFinite(L)?L:now,since=(now-at)/DAY;
  if(since>=LOST_WINDOW_DAYS)return null;
  return iso(Math.min(since<7?at+7*DAY:since<21?at+21*DAY:now+30*DAY,at+LOST_WINDOW_DAYS*DAY));
}
/** Due for a re-check: next_check passed (or never checked), except a link lost more than 180 d ago. */
export function isDue(e,now=Date.now()){
  if(!e||typeof e!=='object')return false;
  if(e.state==='lost'){const L=lostAnchor(e);if(Number.isFinite(L)&&now-L>LOST_WINDOW_DAYS*DAY)return false}
  const next=ms(e.next_check);return !Number.isFinite(next)||next<=now;
}

// ---------- observing ----------
// A field first learned (null before: seeded, or never parsed) is not a change.
const change=(e,at,field,from,to)=>{if(from===to||from==null)return;(e.changes??=[]).push({at,field,from,to});if(e.changes.length>CHANGES)e.changes.splice(0,e.changes.length-CHANGES)};
const flag=(e,code,on)=>{const f=new Set(e.flags||[]);if(on)f.add(code);else f.delete(code);if(f.size)e.flags=[...f].sort();else delete e.flags};
const setState=(e,at,to)=>{change(e,at,'state',e.state,to);e.state=to};
/**
 * Does a page's canonical name ANOTHER page? Scheme, "www.", host case, a trailing slash, the query and the fragment do not make
 * another page (Dec 2026 reconciliation: the shared check compared https-only, so an http page or a www/non-www pair named itself
 * "canonicalized" and 26 of 37 live links read as degraded).
 */
export function canonicalElsewhere(pageUrl,canonical){
  if(!canonical||!pageUrl)return false;let abs='';try{abs=new URL(canonical,pageUrl).href}catch{return false}
  const key=u=>same(String(u).replace(/[?#].*$/,''));return key(abs)!==key(pageUrl);
}
function pageFields(e,check,at){
  const p=check.page||{};
  // Kept small (~0.6-1 KB a link): final_url only when the page redirected elsewhere, canonical only when it names another page.
  e.http_status=check.http_status;e.final_url=check.final_url&&same(check.final_url)!==same(e.source_url)?check.final_url:null;
  const elsewhere=canonicalElsewhere(check.final_url||e.source_url,p.canonical);
  const v={canonical:elsewhere?p.canonical:null,canonical_matches:p.canonical?!elsewhere:null,noindex:p.noindex??null,page_nofollow:p.page_nofollow??null};
  for(const k in v){change(e,at,k,e[k]??null,v[k]);e[k]=v[k]}
  // With an ETag, If-None-Match decides and If-Modified-Since is ignored (RFC 9110 13.1.3): the date is kept only without one.
  if(check.etag||check.last_modified){e.etag=check.etag||null;e.last_modified=check.etag?null:check.last_modified||null}
  e.last_parsed=at;delete e.unchanged;
  flag(e,'noindexed',Boolean(p.noindex));flag(e,'canonicalized',elsewhere);
  if(!elsewhere){delete e.canonical_has_link;delete e.canonical_checked_at}
}
/**
 * Offline, every cycle: re-judges stored canonicals with canonicalElsewhere, so a link flagged by the older https-only comparison
 * is cleared without a fetch. Returns how many entries were corrected.
 */
export function reconcileCanonicals(ledger,{now=Date.now()}={}){
  let n=0;const at=iso(now);
  for(const e of Object.values(ledger||{})){if(!e?.canonical||canonicalElsewhere(e.final_url||e.source_url,e.canonical))continue;
    change(e,at,'canonical',e.canonical,null);e.canonical=null;e.canonical_matches=true;flag(e,'canonicalized',false);delete e.canonical_has_link;delete e.canonical_checked_at;n++}
  return n;
}
/** A live link on a page canonicalized elsewhere whose canonical page carries the same link: the equity consolidates there. */
export const consolidated=e=>e?.state==='live'&&Array.isArray(e.flags)&&e.flags.includes('canonicalized')&&e.canonical_has_link===true;
export const CANONICAL_MAX=10,CANONICAL_DAYS=30;
/**
 * For live links on pages canonicalized elsewhere: is the same link on the canonical page? One GET per canonical page (at most
 * `max` a cycle, public URLs only, re-checked every 30 days). Stores canonical_has_link (true/false; unknown stays null when the
 * page could not be read) and canonical_checked_at. Counts only.
 */
export async function checkCanonicals({state,fetchImpl=fetch,ourDomains=[],max=CANONICAL_MAX,deadline=Infinity,now=Date.now()}={}){
  const L=state?.backlinks||{},groups=new Map(),stats={due:0,fetched:0,has_link:0,no_link:0,unverifiable:0,deferred:0};
  for(const e of Object.values(L)){if(e?.state!=='live'||!e.canonical||!(e.flags||[]).includes('canonicalized'))continue;
    if(now-ms(e.canonical_checked_at)<CANONICAL_DAYS*DAY)continue;
    let c='';try{c=new URL(e.canonical,e.final_url||e.source_url).href}catch{continue}
    if(!safePublicUrl(c))continue;(groups.get(c)||groups.set(c,[]).get(c)).push(e);stats.due++}
  const cap=clamp(Number.isFinite(+max)?Math.floor(+max):CANONICAL_MAX,0,50);let i=0;
  for(const [url,es] of groups){if(i>=cap||Date.now()>deadline){stats.deferred++;continue}i++;
    const res=await fetchPage(url,{fetchImpl,timeout:12000,maxBytes:800000});stats.fetched++;
    const check=classifyCheck(res,{ourDomains});
    for(const e of es){const m=matchLink(check,liveTarget(e),{source_url:url,loose:true});
      if(m.outcome==='hit'){e.canonical_has_link=true;e.canonical_checked_at=iso(now);stats.has_link++}
      else if(m.outcome==='miss'){e.canonical_has_link=false;e.canonical_checked_at=iso(now);stats.no_link++}
      else stats.unverifiable++}
  }
  return stats;
}
function newEntry(source_url,link,ref,check,at){
  return {source_url:normUrl(source_url),source_domain:hostOf(source_url),target_url:normUrl(link.url),site:link.site,anchor:link.anchor||'',rel:link.rel,
    nofollow:link.nofollow,sponsored:link.sponsored,ugc:link.ugc,placement:link.placement,origin:ref.origin||null,prospect_id:ref.prospect_id||null,
    first_seen:at,last_seen:at,last_checked:at,checks:0,http_status:null,final_url:null,canonical:null,canonical_matches:null,noindex:null,page_nofollow:null,
    state:'live',missing_since:null,lost_at:null,lost_reason:null,recovered_at:null,etag:null,last_modified:null,next_check:null,fail_streak:0,changes:[]};
}
/**
 * Applies one check to the link ref {source_url,target_url,origin?,prospect_id?}. Events: 'new' (first sighting; only a hit
 * creates an entry), 'live', 'recovered' (lost, now back: not a new win), 'missing' (first miss, or a second one within 3 d),
 * 'lost' (a miss 3+ d after the first, or 404/410 again 7+ d after the first), 'still_lost', 'unverifiable', 'not_modified',
 * 'none' (a miss with no entry: nothing is recorded).
 */
export function observe(ledger,ref,check,{now=Date.now()}={}){
  const key=ledgerKey(ref.source_url,ref.target_url),at=iso(now);let e=ledger[key];
  let m=matchLink(check,ref.target_url,{source_url:ref.source_url,loose:Boolean(e)});
  // Another link of ours on the page that has an entry of its own is that entry's link, not this one moved.
  if(m.target_changed&&holder(ledger,ref.source_url,m.link.url,e))m=matchLink({...check,links:[]},ref.target_url,{source_url:ref.source_url});
  if(!e){if(m.outcome!=='hit')return {key,event:'none'};e=ledger[key]=newEntry(ref.source_url,m.link,ref,check,at)}
  const fresh=e.checks===0&&e.first_seen===at&&!e.seeded;
  e.checks=(e.checks||0)+1;e.last_checked=at;
  let event;
  if(m.outcome==='not_modified'){
    e.unchanged=true;e.fail_streak=0;e.http_status=304;event='not_modified';
    e.next_check=e.state==='lost'?lostNext(e,now):e.state==='missing'?iso(now+MISSING_DAYS*DAY):liveNext(key,now);
  }else if(m.outcome==='unverifiable'){
    e.fail_streak=(e.fail_streak||0)+1;e.unverifiable_reason=m.reason;e.http_status=check.http_status;event='unverifiable';
    if(m.gone){e.gone_since??=at;
      if(e.state!=='lost'&&now-ms(e.gone_since)>=GONE_DAYS*DAY){setState(e,at,'lost');e.lost_at=at;e.lost_reason='page_gone';event='lost'}}
    else if(e.state==='live'&&e.fail_streak>=UNVERIFIABLE_AFTER)setState(e,at,'unverifiable');
    e.next_check=e.state==='lost'?lostNext(e,now):backoffNext(e.fail_streak,now);
  }else{
    pageFields(e,check,at);e.fail_streak=0;delete e.unverifiable_reason;delete e.gone_since;
    if(m.outcome==='hit'){const l=m.link,was=e.state;
      change(e,at,'anchor',e.anchor,l.anchor||'');change(e,at,'rel',e.rel,l.rel);change(e,at,'placement',e.placement,l.placement);
      if(e.nofollow!=null||e.sponsored!=null||e.ugc!=null){const before=followed(e),after=followed(l);if(before!==after)flag(e,'rel_degraded',!after)}
      if(e.placement&&e.placement!==l.placement)flag(e,'moved_to_boilerplate',l.placement==='boilerplate');
      Object.assign(e,{anchor:l.anchor||'',rel:l.rel,nofollow:l.nofollow,sponsored:l.sponsored,ugc:l.ugc,placement:l.placement,last_seen:at});delete e.last_parsed; // = last_seen
      flag(e,'target_changed',Boolean(m.target_changed));if(m.target_changed)e.current_target=normUrl(l.url);else delete e.current_target;
      if(was==='lost'){e.recovered_at=at;event='recovered'}else event=fresh?'new':'live';
      setState(e,at,'live');e.missing_since=null;e.lost_at=null;e.lost_reason=null;delete e.missing_reason;
      e.next_check=liveNext(key,now);
    }else if(e.state==='lost'){event='still_lost';e.next_check=lostNext(e,now)}
    else if(e.state==='missing'&&now-ms(e.missing_since)>=MISSING_DAYS*DAY){
      setState(e,at,'lost');e.lost_at=at;e.lost_reason=m.reason;event='lost';e.next_check=lostNext(e,now);
    }else{
      if(e.state!=='missing'||!Number.isFinite(ms(e.missing_since))){setState(e,at,'missing');e.missing_since=at;e.missing_reason=m.reason}
      event='missing';e.next_check=iso(Math.max(now+DAY,ms(e.missing_since)+MISSING_DAYS*DAY));
    }
  }
  return {key,event,entry:e};
}
/**
 * One fetched page: every known link from it is observed first, then a link of ours seen there for the first time is added. A
 * link a known entry now holds (its target in another spelling, or the page it moved to this time) is that entry's, never new.
 */
export function observePage(ledger,source_url,check,{origin=null,prospect_id=null,now=Date.now()}={}){
  const src=normUrl(source_url),s=same(src);
  const out=Object.values(ledger).filter(e=>e&&typeof e==='object'&&same(e.source_url)===s).map(e=>observe(ledger,{source_url:e.source_url,target_url:e.target_url},check,{now}));
  for(const l of check.status==='ok'?check.links:[])if(!holder(ledger,src,l.url))out.push(observe(ledger,{source_url:src,target_url:l.url,origin,prospect_id},check,{now}));
  return out.filter(r=>r.event!=='none');
}

// ---------- seeding (one-time migration, safe to repeat) ----------
/**
 * Entries for links prospects already record: status won (p.won), lost (p.won, the last 'lost' history) and already_linked
 * (p.existing_link). Only what the prospect knows is copied (unknown fields stay null); an existing entry is never changed, so
 * a second run changes nothing. state.migrations.backlink_ledger_v1 holds the date of the first run.
 */
export function seedLedger(state,{ourDomains=[],now=Date.now()}={}){
  const ours=domains(ourDomains),ps=Object.entries(state?.prospects||{}),had=state?.backlinks;
  const L=had&&typeof had==='object'&&!Array.isArray(had)?had:{};let added=0;
  const known=new Set(Object.values(L).filter(e=>e&&typeof e==='object').map(e=>sameKey(e.source_url,e.target_url)));
  for(const [id,p] of ps){if(!p||typeof p!=='object')continue;
    const won=p.status==='won'||p.status==='lost'?p.won:null,ex=p.status==='already_linked'?p.existing_link:null,link=won||ex;
    const target=normUrl(won?won.target:ex?.url||''),source=normUrl(won?.page_url||p.page_url||''),site=ourSite(target,ours);
    if(!link||!target||!source||!site)continue;
    const key=ledgerKey(source,target);if(L[key]||known.has(sameKey(source,target)))continue;known.add(sameKey(source,target));
    const lost=p.status==='lost'?[...(p.history||[])].reverse().find(h=>h?.type==='lost'):null;
    const rel=String(link.rel||'').toLowerCase()||'follow';
    L[key]={source_url:source,source_domain:hostOf(source),target_url:target,site,anchor:link.anchor||'',rel,...relFlags(rel),placement:null,
      origin:ex?'existing':p.exchange&&['their_link_live','fulfilled'].includes(p.exchange.status)?'exchange':won.kind==='won_elsewhere'?'won_elsewhere':'outreach',
      prospect_id:p.id||id,first_seen:(won?won.found_at:null)||p.found_at||null,last_seen:(won?won.checked_at:null)||p.found_at||null,last_checked:null,checks:0,
      http_status:null,final_url:null,canonical:null,canonical_matches:null,noindex:null,page_nofollow:null,state:p.status==='lost'?'lost':'live',
      missing_since:null,lost_at:lost?.at||null,lost_reason:lost?.reason||null,recovered_at:null,etag:null,last_modified:null,next_check:null,fail_streak:0,changes:[],seeded:true};
    added++;
  }
  if(added){state.backlinks=L;state.migrations??={};state.migrations.backlink_ledger_v1??=iso(now)}
  return {added};
}

// ---------- BL-6: the bounded re-check ----------
/** Due entries grouped by source page (one fetch verifies every link on it), most urgent first. */
export function dueGroups(ledger,{now=Date.now(),skip=null}={}){
  const skipped=new Set([...(skip||[])].map(u=>same(u))),groups=new Map();
  for(const e of Object.values(ledger||{})){if(!isDue(e,now)||skipped.has(same(e.source_url)))continue;
    const g=groups.get(e.source_url)||{source_url:e.source_url,entries:[],rank:9,oldest:Infinity};groups.set(e.source_url,g);
    g.entries.push(e);g.rank=Math.min(g.rank,PRIORITY[e.state]??2);const c=ms(e.last_checked);g.oldest=Math.min(g.oldest,Number.isFinite(c)?c:-Infinity)}
  return [...groups.values()].sort((a,b)=>a.rank-b.rank||a.oldest-b.oldest||(a.source_url<b.source_url?-1:1));
}
/**
 * Re-checks due ledger links: at most `max` pages (0..100, default 30) before `deadline`, pages checkLinks read this cycle
 * (`skip`) excluded. A conditional GET is sent when every link on the page shares the stored ETag/Last-Modified, none is
 * missing (a second strike needs a real read) and the last full parse is under 30 d old. Returns counts only.
 */
export async function recheckLedger({state,fetchImpl=fetch,ourDomains=[],max=RECHECK_MAX,deadline=Infinity,skip=null,now=Date.now(),log=()=>{}}={}){
  const L=state?.backlinks&&typeof state.backlinks==='object'?state.backlinks:{},groups=dueGroups(L,{now,skip}),cap=clamp(Number.isFinite(+max)?Math.floor(+max):RECHECK_MAX,0,100);
  const stats={due:groups.reduce((n,g)=>n+g.entries.length,0),pages_due:groups.length,fetched:0,not_modified:0,live:0,new:0,recovered:0,missing:0,lost:0,unverifiable:0,page_gone:0,challenge:0,truncated:0,deferred:0};
  for(const g of groups){
    if(stats.fetched>=cap||Date.now()>deadline){stats.deferred++;continue}
    const [first]=g.entries,cond=g.entries.every(e=>e.state!=='missing'&&e.etag===first.etag&&e.last_modified===first.last_modified&&now-ms(e.last_parsed||e.last_seen)<FULL_PARSE_DAYS*DAY);
    const res=await fetchPage(g.source_url,{fetchImpl,timeout:12000,maxBytes:800000,...(cond&&first.etag?{etag:first.etag}:{}),...(cond&&first.last_modified?{lastModified:first.last_modified}:{})});
    stats.fetched++;
    const check=classifyCheck(res,{ourDomains});
    for(const e of g.entries){const r=observe(L,{source_url:e.source_url,target_url:e.target_url},check,{now});
      if(r.event in stats)stats[r.event]++;
      if(r.event==='lost'&&r.entry.lost_reason==='page_gone')stats.page_gone++;
      if(r.event==='unverifiable'&&r.entry.unverifiable_reason==='challenge')stats.challenge++;
      if(r.event==='unverifiable'&&r.entry.unverifiable_reason==='truncated')stats.truncated++}
  }
  log(`backlink re-check: ${stats.fetched} of ${stats.pages_due} due pages read (${stats.not_modified} unchanged), ${stats.live} links confirmed, ${stats.recovered} recovered, ${stats.missing} missing, ${stats.lost} lost`+
    `${stats.unverifiable?`, ${stats.unverifiable} unverifiable this time`:''}${stats.deferred?`; ${stats.deferred} pages wait for the next cycle`:''}`);
  return stats;
}

// ---------- BL-10: where our live links point ----------
// Dec 2026 audit: a redirect is judged by where it ENDS. A permanent 301/308 move to a live, indexable, self-canonical page of
// ours is legitimate ('redirect_ok', no failure); a temporary or unconfirmed one to such a page is worth tidying
// ('redirect_review', no failure). A redirect that ends on a 404, 5xx, noindex or canonical-elsewhere page reports THAT
// failure (it used to hide behind 'redirect'); one that leaves our sites or loops is a failure of its own. The bare 'redirect'
// stored before this change stays a failure until the next check re-classifies it, so nothing broken is hidden meanwhile.
const PERMANENT=new Set([301,308]);
const targetIssue=({status,redirected,codes,noindex,canonicalElsewhere,blocked,offsite,loop})=>
  offsite?'redirect_offsite':loop?'redirect_loop':status===404||status===410?'not_found':!status?'unreachable':status>=500?'server_error':blocked||status!==200?'unverifiable'
  :noindex?'noindex':canonicalElsewhere?'canonical_elsewhere':redirected?(Array.isArray(codes)&&codes.length&&codes.every(c=>PERMANENT.has(c))?'redirect_ok':'redirect_review'):null;
/**
 * A failure of our page is confirmed (definitive) only when observed again later: a 404/410, noindex, canonical elsewhere, offsite
 * redirect or loop on 2 checks at least 20 h apart; a server error on 3 checks across at least 48 h (often transient). Until then
 * it is listed for re-checking and nothing is proposed as a fix.
 */
export function targetConfirmed(e,{now=Date.now()}={}){
  if(!e||!BROKEN.has(e.target_issue))return false;
  const n=Number(e.target_fail_checks)||0,span=now-ms(e.target_failing_since);
  return e.target_issue==='server_error'?n>=3&&span>=48*3600e3:n>=2&&span>=20*3600e3;
}
export const TARGET_FAILURES=new Set(['not_found','server_error','noindex','canonical_elsewhere','redirect_offsite','redirect_loop','redirect']);
export const TARGET_REDIRECTS=new Set(['redirect_ok','redirect_review']);
const BROKEN=TARGET_FAILURES;
/** The page of ours a live link points to now: current_target when the publisher moved it (target_changed). */
const liveTarget=e=>e?.current_target||e?.target_url||'';
/**
 * The page of ours each live link points to: from this cycle's crawl (crawl.mjs pages, as sites [{pages}], a page list or the
 * url-keyed cache) when it was crawled, else one GET (at most `max`, our own hosts only, oldest check first). A link the publisher
 * moved to another page of ours (target_changed) is checked at its current_target. Stores
 * target_status, target_final_url (only when it ends elsewhere), target_checked_at and target_issue (null when the target answers 200, unredirected,
 * indexable and canonical). Returns counts only.
 */
export async function targetHealth(ledger,crawlPages,{fetchImpl=fetch,ourDomains=[],max=TARGET_MAX,deadline=Infinity,now=Date.now()}={}){
  const ours=domains(ourDomains),pages=Array.isArray(crawlPages)?crawlPages.flatMap(x=>Array.isArray(x?.pages)?x.pages:[x]):Object.values(crawlPages||{});
  const crawl=new Map();for(const p of pages)if(p?.url&&!crawl.has(same(p.url)))crawl.set(same(p.url),p);
  const stats={live:0,from_crawl:0,fetched:0,not_ours:0,broken:0,redirects:0,issues:{}},queue=new Map();
  // Each new observation (a new check time) is kept in target_history (last 5); a failure counts its observations and when it began,
  // so one bad answer is told apart from a confirmed failure (targetConfirmed). A healthy answer clears both.
  const put=(e,v)=>{const fresh=v.target_checked_at!==e.target_checked_at;Object.assign(e,v);
    if(fresh)e.target_history=[...(Array.isArray(e.target_history)?e.target_history:[]),{at:v.target_checked_at,status:v.target_status??null,issue:v.target_issue||null}].slice(-5);
    if(v.target_issue&&BROKEN.has(v.target_issue)){e.target_failing_since??=v.target_checked_at;if(fresh||!e.target_fail_checks)e.target_fail_checks=(e.target_fail_checks||0)+1;
      stats.broken++;stats.issues[v.target_issue]=(stats.issues[v.target_issue]||0)+1}
    else{delete e.target_failing_since;delete e.target_fail_checks;if(TARGET_REDIRECTS.has(v.target_issue))stats.redirects++}};
  for(const e of Object.values(ledger||{})){if(e?.state!=='live')continue;stats.live++;
    const t=normUrl(liveTarget(e));
    if(!t||!ourSite(t,ours)||!safePublicUrl(t)){stats.not_ours++;continue}
    const c=crawl.get(same(t));
    if(c){stats.from_crawl++;const fin=normUrl(c.final_url||c.url),ts=String(c.technical_status||''),moved=Boolean(fin&&same(fin)!==same(t))||ts==='redirect_requires_review';
      // The crawl marks every redirect 'redirect_requires_review', which hides the destination's own canonical verdict: read it.
      const canon=normUrl(c.canonical||'');
      put(e,{target_status:c.status??null,target_final_url:fin&&same(fin)!==same(t)?fin:null,target_checked_at:c.fetched_at||iso(now),target_issue:targetIssue({status:c.status,redirected:moved,codes:c.redirect_codes,
        offsite:moved&&fin&&!ourSite(fin,ours),noindex:Boolean(c.noindex)||ts==='blocked_noindex',canonicalElsewhere:ts==='blocked_canonical'||Boolean(moved&&canon&&same(canon)!==same(fin)),blocked:/^probe_/.test(ts)})});continue}
    (queue.get(t)||queue.set(t,[]).get(t)).push(e);
  }
  const order=[...queue].sort((a,b)=>Math.min(...a[1].map(e=>ms(e.target_checked_at)||0))-Math.min(...b[1].map(e=>ms(e.target_checked_at)||0)));
  const cap=clamp(Number.isFinite(+max)?Math.floor(+max):TARGET_MAX,0,TARGET_MAX);
  for(const [t,es] of order){if(stats.fetched>=cap||Date.now()>deadline)break;
    // Redirects are followed only within our own sites: one that leaves them is reported as a redirect, never fetched.
    const res=await fetchPage(t,{fetchImpl,timeout:12000,maxBytes:400000,allow:u=>Boolean(ourSite(u,ours))});stats.fetched++;
    const away=res.error==='robots_disallowed',p=inspectPage(res),fin=normUrl(res.url||t);
    const v={target_status:away?null:res.status||0,target_final_url:fin&&same(fin)!==same(t)?fin:null,target_checked_at:iso(now),target_issue:targetIssue({status:res.status||0,redirected:Boolean(res.redirected&&same(fin)!==same(t)),
      codes:res.redirect_codes,offsite:away,loop:res.error==='too_many_redirects',noindex:res.status===200&&p.noindex,canonicalElsewhere:res.status===200&&p.canonical_matches===false,blocked:p.challenge})};
    for(const e of es)put(e,{...v});
  }
  return stats;
}
/** The owner's list (vault only): live links whose page of ours genuinely fails (a healthy redirect is not listed). */
export const brokenTargets=ledger=>Object.values(ledger||{}).filter(e=>e?.state==='live'&&BROKEN.has(e.target_issue))
  .map(e=>({source_url:e.source_url,target_url:liveTarget(e),site:e.site,target_status:e.target_status,target_final_url:e.target_final_url,target_issue:e.target_issue,target_checked_at:e.target_checked_at}));

// ---------- counts (safe for the public summary) and retention ----------
/** Counts only: no URL, anchor, publisher or origin (which links belong to an exchange is never published). */
export function ledgerCounts(ledger,{now=Date.now()}={}){
  const c={total:0,live:0,missing:0,lost:0,unverifiable:0,editorial:0,followed:0,recovered:0,verified_14d:0,broken_targets:0,redirected_targets:0,by_site:{}};
  for(const e of Object.values(ledger||{})){if(!e||typeof e!=='object')continue;c.total++;
    if(e.state in PRIORITY)c[e.state]++;
    if(e.state==='live'){if(e.placement==='content')c.editorial++;if(e.nofollow===false&&e.sponsored===false&&e.ugc===false)c.followed++;
      if(!e.fail_streak&&now-ms(e.last_checked)<=LIVE_DAYS*DAY)c.verified_14d++;if(BROKEN.has(e.target_issue))c.broken_targets++;else if(TARGET_REDIRECTS.has(e.target_issue))c.redirected_targets++}
    if(e.recovered_at)c.recovered++;
    if(e.site&&(e.state==='live'||e.state==='lost')){const s=c.by_site[e.site]??={live:0,lost:0};s[e.state]++}
  }
  return c;
}
/** The ledger is never pruned, except links lost more than 400 d ago. Returns how many were removed. */
export function pruneLedger(ledger,{now=Date.now(),days=LOST_KEEP_DAYS}={}){
  let n=0;for(const [k,e] of Object.entries(ledger||{}))if(e?.state==='lost'&&now-ms(e.lost_at)>days*DAY){delete ledger[k];n++}
  return n;
}

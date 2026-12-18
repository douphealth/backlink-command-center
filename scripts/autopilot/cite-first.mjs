/**
 * Give first, unconditionally (owner decision, Dec 2026). For a publisher B we are about to pitch for our site A, the engine
 * picks an article of ours on ANOTHER site C (never A, never B's) that genuinely covers the same subject as B's page
 * (our-pages.mjs relevance: shared subject words, a real article, not a utility page) and asks the owner to cite B's article
 * there, in WordPress, as a normal editorial source. The pitch to B waits (at most CITE.holdDays) until the citation is live;
 * the engine verifies it by reading C's page, and only then does the first email say, truthfully, that our article already
 * links to theirs, followed by the ordinary ask for A's page.
 *
 * Nothing is conditional and nothing is offered in return: the citation is placed before any contact, stays whatever they
 * answer, and the email never says "in return" (pitch.mjs pitchProblem refuses any return favour). That is the line Google's
 * spam policy draws ("Link to me and I'll link to you" is the scheme; citing a relevant source is editorial). Caps keep it
 * editorial: one cite-first citation per page of ours, a few per site per month, a few waiting for the owner at a time.
 *
 * The ledger lives on the prospect (p.cite_first, in the vault). Public: counts only (citeFirstCounts).
 * Status: proposed (owner adds the link) -> live (verified on our page) | expired (not added in time; the pitch goes out
 * ordinarily) | withdrawn (the prospect moved on) | removed (the verified link disappeared before the pitch went out).
 *
 * Only while the owner places them (owner decision, Dec 2026: the engine runs end to end, the owner does no manual work): a
 * pitch waits for a citation only while some cite-first citation went live in the last CITE.engagedDays. Otherwise no new
 * citation is proposed and the open ones are released (expired, reason owner_inactive), so the strongest verified prospects
 * are pitched at once instead of waiting 10 days for a WordPress edit nobody makes.
 */
import {normUrl,rootDomain,fetchPage,links,DAY} from './util.mjs';
import {contentHtml} from './broken.mjs';
import {pickOurPage} from './our-pages.mjs';
import {ownerHold} from './owner-actions.mjs';
import {isSuppressed} from './recipient-policy.mjs';

export const CITE={maxOpen:6,perSiteMonth:3,holdDays:10,recheckDays:7,maxFetches:8,staleDays:120,lateDays:30,engagedDays:60};
const ms=t=>t instanceof Date?t.getTime():Number.isFinite(Number(t))?Number(t):Date.parse(t)||Date.now();
const bare=u=>normUrl(u||'').replace(/^https?:\/\/(?:www\.)?/i,'').toLowerCase();
const sameArticle=(u,v)=>!!bare(u)&&bare(u)===bare(v);
const contacted=p=>(p?.history||[]).some(h=>['initial','followup','form_submitted'].includes(h?.type));

/** The pitch to this prospect waits: a citation of theirs is proposed to the owner and its hold has not run out. */
export function citationHold(p,now=Date.now()){const c=p?.cite_first;return !!c&&c.status==='proposed'&&Date.parse(c.hold_until)>ms(now)}

/** Whether the owner places cite-first citations: one went live (verified on our page) in the last CITE.engagedDays. */
export function ownerPlacesCitations(state,now=Date.now()){
  const since=ms(now)-CITE.engagedDays*DAY;
  return Object.values(state?.prospects||{}).some(p=>{const c=p?.cite_first;return !!c&&!!c.live_at&&Date.parse(c.live_at)>=since});
}
/** Whether `p` may get a cite-first proposal now (no I/O): a ready, uncontacted, unheld editorial prospect with an inbox. */
function eligible(state,p,{bySite,paused,now}){
  if(!p||p.status!=='ready'||!p.email||!p.page_url||p.cite_first||p.cited_by_us?.our_url)return false;
  if(p.kind==='mention'||p.exchange||p.fee_request||contacted(p))return false; // p.exchange: a legacy offer (exchanges retired), the owner's
  if(!bySite.has(p.site)||paused.has(p.site)||ownerHold(state,p)||isSuppressed(state,p.email,p.domain)||state.suppression?.[p.domain])return false;
  const t=Date.parse(p.found_at||'');return !Number.isFinite(t)||ms(now)-t<=CITE.staleDays*DAY;
}

/**
 * Close what moved on, then propose citations for the strongest eligible prospects. `index`: buildPageIndex of this cycle's
 * crawl (our-pages.mjs). Returns counts: {open, proposed, expired, withdrawn, considered, no_page}.
 */
export function planCitations({state,index,sites=[],paused=[],failing=[],now=new Date(),max=CITE.maxOpen}){
  const t=ms(now),iso=new Date(t).toISOString(),stats={open:0,proposed:0,expired:0,withdrawn:0,considered:0,no_page:0};
  const all=Object.values(state?.prospects||{}).filter(Boolean),pausedSet=new Set([...(paused||[])].map(String)),bySite=new Map(sites.map(s=>[s.domain,s]));
  const down=new Set([...(failing||[]),...pausedSet].map(rootDomain)),engaged=ownerPlacesCitations(state,t);stats.owner_inactive=!engaged;
  for(const p of all){const c=p.cite_first;if(c?.status!=='proposed')continue;
    if(!engaged){Object.assign(c,{status:'expired',expired_reason:'owner_inactive',closed_at:iso});stats.expired++;continue}
    const why=p.status!=='ready'?`prospect_${p.status}`:ownerHold(state,p)||(isSuppressed(state,p.email,p.domain)||state.suppression?.[p.domain]?'suppressed':'')||(pausedSet.has(p.site)?'site_paused':'')||(pausedSet.has(c.site)?'citing_site_paused':'');
    if(why){Object.assign(c,{status:'withdrawn',withdrawn_reason:why,closed_at:iso});stats.withdrawn++;continue}
    if(Date.parse(c.hold_until)<=t){Object.assign(c,{status:'expired',closed_at:iso});stats.expired++;continue}
    stats.open++}
  if(!engaged||!index?.sites?.size)return stats;
  // A page of ours carries one cite-first citation (proposed or live); a site takes a few new ones a month.
  const usedPages=new Set(),perSite=new Map();
  for(const p of all){const c=p.cite_first;if(!c)continue;
    if(['proposed','live'].includes(c.status))usedPages.add(normUrl(c.page));
    if(['proposed','live'].includes(c.status)&&t-Date.parse(c.created_at)<30*DAY)perSite.set(rootDomain(c.site),(perSite.get(rootDomain(c.site))||0)+1)}
  const cands=all.filter(p=>eligible(state,p,{bySite,paused:pausedSet,now:t}))
    .sort((a,b)=>(Number(b.likelihood)||0)-(Number(a.likelihood)||0)||(Number(b.score)||0)-(Number(a.score)||0)||String(a.id).localeCompare(String(b.id)));
  for(const p of cands){
    if(stats.open>=max)break;stats.considered++;
    const open=new Map([...index.sites].filter(([s])=>(perSite.get(s)||0)<CITE.perSiteMonth&&!down.has(s)).map(([s,l])=>[s,l.filter(c=>!usedPages.has(normUrl(c.url)))]));
    const pick=pickOurPage(p,p.site,{index:{...index,sites:open},state,failing:[...down]});
    if(!pick){stats.no_page++;continue}
    p.cite_first={v:1,status:'proposed',site:pick.site,page:pick.page,title:pick.title,their_url:p.page_url,
      their_title:pick.their_title,score:pick.score,created_at:iso,hold_until:new Date(t+CITE.holdDays*DAY).toISOString(),checks:0};
    usedPages.add(normUrl(pick.page));perSite.set(pick.site,(perSite.get(pick.site)||0)+1);
    stats.proposed++;stats.open++;
  }
  return stats;
}

/**
 * Read our citing pages and record what is really there. A proposed (or recently expired, still unpitched) citation found on
 * the page goes live and becomes the prospect's verified citation (p.cited_by_us, the one "already links to your article"
 * sentence a pitch may carry); a live one still waiting for its pitch is re-read every CITE.recheckDays, and dropped if the
 * link is gone. A failed fetch changes nothing. Returns counts: {checked, verified, removed, fetch_failed}.
 */
export async function verifyCitations({state,fetchImpl=fetch,now=new Date(),maxFetches=CITE.maxFetches,deadline=Infinity}){
  const t=ms(now),iso=new Date(t).toISOString(),stats={checked:0,verified:0,removed:0,fetch_failed:0};
  const due=Object.values(state?.prospects||{}).filter(p=>{const c=p?.cite_first;if(!c||p.status!=='ready'||contacted(p))return false;
    if(c.status==='proposed')return true;
    if(c.status==='expired')return t-Date.parse(c.created_at)<CITE.lateDays*DAY;
    return c.status==='live'&&t-Date.parse(c.verified_at||0)>=CITE.recheckDays*DAY})
    .sort((a,b)=>Number(b.cite_first.status==='proposed')-Number(a.cite_first.status==='proposed')||String(a.cite_first.checked_at||'').localeCompare(String(b.cite_first.checked_at||'')));
  for(const p of due){
    if(stats.checked>=maxFetches||Date.now()>deadline)break;
    const c=p.cite_first;stats.checked++;c.checked_at=iso;c.checks=(Number(c.checks)||0)+1;
    const res=await fetchPage(c.page,{fetchImpl,timeout:12000,maxBytes:2_000_000});
    if(res.status!==200){stats.fetch_failed++;c.last_error=String(res.status||res.error||'fetch_failed').slice(0,40);continue}
    delete c.last_error;
    const found=links(contentHtml(res.body||''),res.url||c.page).find(l=>sameArticle(l.url,c.their_url)||sameArticle(l.url,p.page_url));
    if(found){
      if(c.status!=='live'){c.status='live';c.live_at=iso;stats.verified++}
      c.verified_at=iso;c.rel=found.rel||'';
      p.cited_by_us={our_url:normUrl(c.page),our_title:c.title,via:'cite_first',verified_at:iso};
    }else if(c.status==='live'){
      Object.assign(c,{status:'removed',removed_at:iso});stats.removed++;
      if(p.cited_by_us?.via==='cite_first')delete p.cited_by_us;
    }
  }
  return stats;
}

/** The owner's list (vault only): what to cite where, oldest first. */
export function citationTasks(state){
  return Object.values(state?.prospects||{}).filter(p=>p?.cite_first?.status==='proposed')
    .map(p=>({prospect_id:p.id,site:p.site,domain:p.domain,...p.cite_first})).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at)));
}

/** Public counts: open (waiting for the owner), live (verified, pitch pending or sent), pitched, replied, won, closed by reason. */
export function citeFirstCounts(state){
  const out={open:0,live:0,pitched:0,replied:0,won:0,expired:0,withdrawn:0,removed:0};
  for(const p of Object.values(state?.prospects||{})){const c=p?.cite_first;if(!c)continue;
    if(c.status==='proposed')out.open++;else if(c.status==='live')out.live++;else if(own(out,c.status))out[c.status]++;
    if(c.status!=='live')continue;
    const sent=(p.history||[]).some(h=>h?.type==='initial'&&h.mode!=='draft'&&String(h.at||'')>=String(c.live_at||''));
    if(sent)out.pitched++;if(sent&&['replied','positive','won','declined'].includes(p.status))out.replied++;if(sent&&p.status==='won')out.won++}
  return out;
}
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);

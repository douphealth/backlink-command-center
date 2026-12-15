/**
 * Link restoration proposals (Dec 2026 master audit, P0 link equity). Pure and draft-only: it reads the backlink ledger
 * (backlinks.mjs) and this cycle's crawl of our own pages, and writes proposals into state.restorations (sealed vault). It never
 * sends, never drafts in Gmail and never changes a site: a fix on our side is a 301 or restore the owner applies; a request to a
 * publisher is a draft the owner may send by hand.
 *
 * Every problem gets exactly one cause, so source-side loss is never mixed with our own page failing or with a check that has not
 * confirmed anything yet:
 *  - target_broken     a live link points at a page of ours that fails (404/410, 5xx, noindex, redirect off our sites, loop):
 *                      fix on our side first, a 301 to the best matching healthy page when one matches confidently;
 *  - target_redirect   a live link reaches a healthy page of ours through a temporary or unconfirmed redirect: make it a 301;
 *  - link_removed      the publisher's page answers but no longer carries the link (two strikes, backlinks.mjs): a polite
 *                      draft asking whether it was removed by mistake, when there is a contact and nothing forbids it;
 *  - source_moved      their page now redirects elsewhere and the link did not carry over: the same draft, naming the new URL;
 *  - source_gone       their page is gone (404/410 for a week): nothing to ask;
 *  - degraded          the link is still there but weaker (rel changed, moved to boilerplate, source page noindexed or
 *                      canonicalized elsewhere): recorded only. A publisher's rel or placement is their editorial choice: never
 *                      ask for a followed link (Google link spam policies);
 *  - transient         missing or unverifiable (not confirmed: re-checked by the ledger): wait.
 * Links from the retired 3-way exchanges are kept visible but never get a draft. Preexisting links (origin 'existing', found
 * already linking) are told apart from acquired ones (outreach, won elsewhere) and ranked below them.
 */
import {hashId,normUrl,hostOf,sameSite,fetchPage} from './util.mjs';
import {isSuppressed} from './recipient-policy.mjs';
import {ownerHold} from './owner-actions.mjs';
import {OPT_OUT,greetName} from './pitch.mjs';
import {targetConfirmed,inspectPage,canonicalElsewhere} from './backlinks.mjs';

export const RESTORATION_VERSION=1;
const DAY=864e5;
/** Lost links older than this are not proposed (the ledger stops re-checking them at 180 days too). */
export const RESTORE_WINDOW_DAYS=180;
export const CAUSES=['target_broken','target_redirect','link_removed','source_moved','source_gone','degraded','transient','exchange_held'];
const BROKEN=new Set(['not_found','server_error','noindex','redirect_offsite','redirect_loop','canonical_elsewhere']);
const ACQUIRED=new Set(['outreach','won_elsewhere']);
const SOURCE_FLAGS=['noindexed','canonicalized'],LINK_FLAGS=['rel_degraded','moved_to_boilerplate'];
const ms=t=>{const n=Date.parse(t||'');return Number.isFinite(n)?n:NaN};
const same=u=>normUrl(u||'').replace(/^https?:\/\/(?:www\.)?/i,'').toLowerCase();
const raw=u=>String(u||'').trim(); // stored URLs stay exactly as linked and crawled (a 301 rule needs the real path)
const followed=e=>e.nofollow===false&&e.sponsored===false&&e.ugc===false;
const liveTarget=e=>e?.current_target||e?.target_url||'';

/** The single cause of an entry's problem, or null when it is healthy (live, unflagged, our page fine or a 301 to a healthy one). */
export function causeOf(e,{now=Date.now()}={}){
  if(!e||typeof e!=='object')return null;
  if(e.state==='missing'||e.state==='unverifiable')return 'transient';
  if(e.state==='lost'){
    if(e.origin==='exchange')return 'exchange_held';
    if(now-ms(e.lost_at||e.last_seen)>RESTORE_WINDOW_DAYS*DAY)return null; // too old to ask about
    return e.lost_reason==='page_gone'?'source_gone':e.lost_reason==='redirected'?'source_moved':'link_removed';
  }
  if(e.state!=='live')return null;
  if(BROKEN.has(e.target_issue))return 'target_broken';
  if(e.target_issue==='redirect_review')return 'target_redirect';
  const f=Array.isArray(e.flags)?e.flags:[];
  // A page canonicalized elsewhere whose canonical page carries the same link consolidates there: not weaker (backlinks.mjs).
  if(f.some(x=>(SOURCE_FLAGS.includes(x)&&!(x==='canonicalized'&&e.canonical_has_link===true))||LINK_FLAGS.includes(x)))return 'degraded';
  return null;
}

// ---- the best replacement for a broken page of ours ----
const STOP=new Set('a an and are as at be best by can do for from how i in is it its of on or our the this to vs what when where which who why with you your www com html htm php amp page post blog category tag'.split(' '));
export const tokens=s=>new Set(String(s||'').toLowerCase().replace(/https?:\/\/[^/]+/,'').split(/[^a-z0-9]+/).filter(w=>w.length>2&&!STOP.has(w)&&!/^\d+$/.test(w)));
/**
 * The healthy page of the same site that best replaces `target`, judged by the words of its URL, its last crawled title and the
 * anchors publishers used for it, against each candidate's URL, title and H1. Only a crawled page that answers 200, unredirected,
 * indexable and canonical is a candidate. Null unless the overlap is confident (2+ shared words and Jaccard >= 0.3): a guess is
 * worse than none, because a 301 to an unrelated page is treated as a soft 404.
 */
export function bestReplacement(target,{site,anchors=[],previousTitle='',pages=[]}={}){
  const want=new Set([...tokens(target),...tokens(previousTitle),...anchors.flatMap(a=>[...tokens(a)])]);if(want.size<2)return null;
  let best=null;
  for(const p of pages){
    if(!p?.url||p.status!==200||p.technical_status!=='technically_eligible'||same(p.url)===same(target))continue;
    if(site&&!sameSite(hostOf(p.url),site))continue;
    if(p.final_url&&same(p.final_url)!==same(p.url))continue;
    const have=new Set([...tokens(p.url),...tokens(p.title),...tokens(p.h1)]);
    const shared=[...want].filter(w=>have.has(w));const j=shared.length/(want.size+have.size-shared.length||1);
    if(shared.length>=2&&j>=0.3&&(!best||j>best.score||(j===best.score&&String(p.url).length<String(best.url).length)))
      best={url:raw(p.url),title:String(p.title||'').slice(0,140),score:Math.round(j*100)/100,shared:shared.slice(0,8)};
  }
  return best;
}
const pathOf=u=>{try{return new URL(u).pathname}catch{return ''}};

// ---- drafts (never sent here) ----
/** The draft for a removed or not-carried-over link: no pressure, no reciprocity, an easy no. */
export function restoreDraft({prospect,source_url,moved_to,target_url,target_title,anchor,senderName,site}){
  const hi=`Hi ${greetName(prospect?.author)||'there'},`,page=prospect?.title?`"${String(prospect.title).slice(0,90)}"`:'your article';
  const what=`a link${anchor?` ("${String(anchor).slice(0,60)}")`:''} to ${target_title?`"${String(target_title).slice(0,80)}"`:'our page'}`;
  const body=moved_to?`I noticed ${page} has moved to ${moved_to}. The earlier version had ${what}, and it didn't come across with the move. If that was unintended, the page is still at ${target_url}.`
    :`I noticed ${page} (${source_url}) used to include ${what}, and it isn't there any more. If it went missing in an edit, the page is still at ${target_url}. If it was removed on purpose, no problem at all.`;
  return [hi,'',body,'',OPT_OUT,'','Best,',senderName||'The editorial team',site].filter(x=>x!=null).join('\n');
}

/**
 * Plan restoration proposals and close the ones that resolved. `pages`: this cycle's crawl (crawl.mjs records, any shape
 * targetHealth accepts); `paused`: sites the owner paused. One proposal per page of ours (target side) and per publisher page
 * (source side), so a fix is listed once whatever the number of links it restores. Proposals the owner dismissed are never
 * rewritten. Returns counts only.
 */
/**
 * The exact rule for an approved 301, in the forms a WordPress site uses, with its backup, check and rollback. Built only from
 * URLs whose characters are all in a strict safe set: target paths come from links on publishers' pages (untrusted), and these
 * lines are pasted into a shell, .htaccess or nginx. Anything else returns null (the owner writes that rule by hand). Nothing
 * here is applied: a person reviews and applies it.
 */
const SAFE_URL=/^https:\/\/[a-z0-9.-]+(?:\/[A-Za-z0-9\-._~%\/]*)?$/;
export function redirectPatch(fromUrl,toUrl){
  let f,t;try{f=new URL(fromUrl);t=new URL(toUrl)}catch{return null}
  if(f.protocol!=='https:'||t.protocol!=='https:'||f.username||f.password||t.username||t.password||f.port||t.port||!sameSite(f.hostname,t.hostname)||/[\x00-\x20\x7f%]/.test(String(fromUrl)+String(toUrl)))return null;
  const from=`https://${f.hostname}${f.pathname}`,to=`https://${t.hostname}${t.pathname}`;
  if(!SAFE_URL.test(from)||!SAFE_URL.test(to)||f.search||f.hash||t.search||t.hash||f.pathname==='/'||from===to)return null;
  const path=f.pathname;
  return {from,to,code:301,
    redirection_csv:`"${path}","${to}",0,301`,
    htaccess:`RedirectMatch 301 ^${path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$ ${to}`,
    nginx:`location = ${path} { return 301 ${to}; }`,
    backup:'Before adding it: export the current redirects (Redirection: Tools → Import/Export → Export CSV), or copy .htaccess / the nginx site file.',
    validate:`curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\\n' '${from}'  # expect: 301 ${to}\ncurl -sS -o /dev/null -w '%{http_code}\\n' '${to}'  # expect: 200`,
    rollback:`Delete the rule for ${path} (Redirection: Redirects → search "${path}" → Delete; or remove the line from .htaccess / nginx and reload).`};
}
export function planRestorations({state,pages=[],paused=[],senderName='',now=new Date()}){
  state.restorations??={};const R=state.restorations,iso=now.toISOString(),t=now.getTime(),pausedSet=new Set(paused||[]);
  const list=Array.isArray(pages)?pages.flatMap(x=>Array.isArray(x?.pages)?x.pages:[x]):Object.values(pages||{});
  const crawl=new Map(list.filter(p=>p?.url).map(p=>[same(p.url),p]));
  const stats={causes:Object.fromEntries(CAUSES.map(c=>[c,0])),proposed:0,refreshed:0,resolved:0,no_draft:{}};
  const noDraft=why=>{stats.no_draft[why]=(stats.no_draft[why]||0)+1;return why};
  const byTarget=new Map(),bySource=new Map(),seen=new Set();
  for(const e of Object.values(state.backlinks||{})){const c=causeOf(e,{now:t});if(!c)continue;stats.causes[c]++;
    if(c==='target_broken'||c==='target_redirect'){const k=same(liveTarget(e));(byTarget.get(k)||byTarget.set(k,{cause:c,entries:[]}).get(k)).entries.push(e)}
    else if(c==='link_removed'||c==='source_moved'){const k=same(e.source_url);(bySource.get(k)||bySource.set(k,{cause:c,entries:[]}).get(k)).entries.push(e)}}
  // ---- our side: one proposal per page of ours ----
  for(const [k,g] of byTarget){const e0=g.entries[0],target=raw(liveTarget(e0)),id=hashId('restore|target|'+k);seen.add(id);
    if(R[id]&&R[id].status!=='proposed')continue;
    const fresh=!R[id];
    const issue=g.entries.find(e=>BROKEN.has(e.target_issue))?.target_issue||e0.target_issue;
    const doms=new Set(g.entries.map(e=>String(e.source_domain||hostOf(e.source_url)).toLowerCase())),fol=new Set(g.entries.filter(e=>followed(e)&&e.placement==='content').map(e=>String(e.source_domain||'').toLowerCase()));
    const anchors=[...new Set(g.entries.map(e=>e.anchor).filter(Boolean))].slice(0,10);
    const final=raw(e0.target_final_url||'');
    // A live page that answers noindex is not broken for its readers: never a 301 (that would take it away); the owner decides on the noindex.
    const replacement=g.cause==='target_redirect'?null:['not_found','server_error','redirect_offsite'].includes(issue)
      ?bestReplacement(target,{site:e0.site,anchors,previousTitle:crawl.get(k)?.title||'',pages:list}):null;
    const to=g.cause==='target_redirect'||issue==='redirect_loop'?final:replacement?.url||'';
    // Confirmed only after a later check saw it again (backlinks.mjs targetConfirmed); a redirect needs no confirmation (no fix is urged).
    const confirmed=g.cause==='target_redirect'||g.entries.some(e=>targetConfirmed(e,{now:t}));
    const ev=g.entries.find(e=>Array.isArray(e.target_history))||e0;
    const evidence={history:(ev.target_history||[]).slice(-5),failing_since:ev.target_failing_since||null,checks:Number(ev.target_fail_checks)||0,status:ev.target_status??null,checked_at:ev.target_checked_at||null};
    const action=!confirmed?'Seen failing, not yet confirmed: the next checks confirm it before any fix (one bad answer is often transient).':issue==='canonical_elsewhere'?'Confirm the canonical is intended, or correct it to this URL.'
      :issue==='noindex'?'The page is live but asks not to be indexed: if that is not intended, remove the noindex; if it is, leave it (a redirect would take the page from its readers).'
      :g.cause==='target_redirect'?'Make the redirect a single 301 to its final page.'
      :to?`301-redirect ${pathOf(target)||target} to ${to} (or restore the page if it was removed by mistake).`
      :'Restore the page, or 301-redirect it to the page that replaces it: no healthy page of the site matched it confidently.';
    R[id]={...(R[id]||{}),id,v:RESTORATION_VERSION,side:'ours',cause:g.cause,issue,confirmed,evidence,site:e0.site,target_url:target,final_url:final||null,links:g.entries.length,referring_domains:doms.size,
      followed_editorial_domains:fol.size,sources:g.entries.map(e=>e.source_url).slice(0,10),anchors,replacement,redirect:to?{from:pathOf(target)||target,to,code:301}:null,patch:confirmed&&to?redirectPatch(target,to):null,action,
      priority:fol.size*10+doms.size*3+g.entries.length,status:'proposed',created_at:R[id]?.created_at||iso,updated_at:iso};
    fresh?stats.proposed++:stats.refreshed++;
  }
  // ---- the publisher's side: one proposal per publisher page ----
  for(const [k,g] of bySource){const e0=g.entries[0],id=hashId('restore|source|'+k);seen.add(id);
    if(R[id]&&R[id].status!=='proposed')continue;
    const fresh=!R[id];
    const p=g.entries.map(e=>state.prospects?.[e.prospect_id]).find(Boolean)||null;
    const acquired=g.entries.some(e=>ACQUIRED.has(e.origin)),targetBad=g.entries.some(e=>BROKEN.has(e.target_issue));
    const moved_to=g.cause==='source_moved'?raw(e0.final_url||'')||null:null,target=raw(liveTarget(e0)),domain=String(e0.source_domain||hostOf(e0.source_url)).toLowerCase();
    const why=pausedSet.has(e0.site)?noDraft('site_paused'):p&&ownerHold(state,p)?noDraft('owner_hold'):isSuppressed(state,p?.email,domain)||state.suppression?.[domain]?noDraft('suppressed')
      :!p?.email?noDraft('no_contact'):targetBad?noDraft('fix_our_page_first'):null;
    const lostAt=g.entries.map(e=>e.lost_at).filter(Boolean).sort()[0]||null;
    R[id]={...(R[id]||{}),id,v:RESTORATION_VERSION,side:'source',cause:g.cause,site:e0.site,domain,source_url:raw(e0.source_url),moved_to,target_url:target,
      targets:[...new Set(g.entries.map(e=>raw(liveTarget(e))))].slice(0,5),anchors:[...new Set(g.entries.map(e=>e.anchor).filter(Boolean))].slice(0,5),
      origin:acquired?'acquired':'preexisting',followed:g.entries.some(followed),lost_at:lostAt,channel:why?null:'email',no_draft_reason:why,
      draft:why?null:restoreDraft({prospect:p,source_url:raw(e0.source_url),moved_to,target_url:target,target_title:crawl.get(same(target))?.title||'',anchor:e0.anchor,senderName,site:e0.site}),
      priority:(acquired?20:10)+(g.entries.some(followed)?10:0)+(g.entries.some(e=>e.placement==='content')?5:0),status:'proposed',created_at:R[id]?.created_at||iso,updated_at:iso};
    fresh?stats.proposed++:stats.refreshed++;
  }
  // ---- closed loop: an open proposal whose problem is gone is resolved (the link is back, or our page answers again) ----
  // Anything else that dropped out (aged past the window, pruned, or now only transient) is closed as 'expired', never counted as
  // a recovery: resolved means a ledger check saw the link live again, or our page healthy.
  const ledger=Object.values(state.backlinks||{}).filter(Boolean);stats.expired=0;
  for(const r of Object.values(R)){if(r?.status!=='proposed'||seen.has(r.id))continue;
    if(r.side==='ours'&&r.owner_applied_at&&!r.validation?.ok)continue; // a stale ledger cannot close an explicitly requested live check
    const fixed=r.side==='ours'?ledger.some(e=>e.state==='live'&&same(liveTarget(e))===same(r.target_url)&&!BROKEN.has(e.target_issue)&&e.target_issue!=='redirect_review')
      :ledger.some(e=>e.state==='live'&&same(e.source_url)===same(r.source_url)&&(r.targets?.length?r.targets:[r.target_url]).some(u=>u&&normUrl(u)===normUrl(liveTarget(e))));
    Object.assign(r,fixed?{status:'resolved',resolved_at:iso}:{status:'expired'},{updated_at:iso});fixed?stats.resolved++:stats.expired++}
  return stats;
}

/** After the owner says a fix is applied: re-checked daily for this long, then left to the ledger's own re-checks. */
export const VALIDATE_DAYS=14;
const NOINDEX=/<meta[^>]+name\s*=\s*["']?(?:robots|googlebot)["']?[^>]*content\s*=\s*["'][^"']*noindex/i;
/**
 * Post-change validation (owner action restore_applied): the live page is fetched and the fix counts only when the check passes.
 *  - a proposed 301: the first hop is a 301/308 and the chain ends on the proposed page, answering 200;
 *  - a noindex: the page answers 200 without a robots noindex (meta or X-Robots-Tag);
 *  - a restore (no confident replacement) or a temporary redirect made permanent: 200 at the URL itself, or a 301/308 chain to a 200
 *    page on the same site.
 * Only our own pages are fetched (side 'ours', the target on one of `ourDomains`); a publisher-side proposal the owner acted on
 * waits for the backlink ledger to see the link again. Pass: status 'resolved' (resolved_by 'owner_fix_validated'). Fail: the
 * proposal stays open with what the check saw (validation), re-checked once a day for VALIDATE_DAYS. Returns counts only.
 */
export async function validateOwnerFixes({state,ourDomains=[],fetchImpl=fetch,now=new Date(),deadline=Infinity,max=20}={}){
  const out={checked:0,passed:0,failed:0,waiting:0},iso=now.toISOString(),t=now.getTime();
  const ours=d=>ourDomains.some(o=>sameSite(hostOf(d),o));
  const due=Object.values(state?.restorations||{}).filter(r=>r&&r.status==='proposed'&&r.owner_applied_at&&r.side==='ours'&&ours(r.target_url)
    &&(r.verify_now===true||(t-ms(r.owner_applied_at)<=VALIDATE_DAYS*DAY&&!(t-ms(r.validation?.at)<DAY))));
  for(const r of due.slice(0,max)){
    if(Date.now()>deadline){out.waiting++;continue}
    const res=await fetchPage(r.target_url,{fetchImpl,redirects:4,timeout:15000,maxBytes:200000,allow:u=>ours(u)&&sameSite(hostOf(u),hostOf(r.target_url))});out.checked++;
    const codes=res.redirect_codes||[],first=codes[0]||null,final=res.url||r.target_url,to=r.redirect?.to||'';
    const page=inspectPage(res),robots=String(res.headers?.get?.('x-robots-tag')||''),noindex=page.noindex||/noindex/i.test(robots)||NOINDEX.test(String(res.body||''));
    let ok=false,why='';
    if(res.status!==200)why=res.status?`answers HTTP ${res.status}`:`could not be fetched (${res.error||'network'})`;
    else if(noindex)why='still asks not to be indexed';
    else if(page.challenge)why='destination is a challenge page';
    else if(page.canonical&&canonicalElsewhere(final,page.canonical))why='destination canonical points elsewhere';
    else if(!ours(final)||!sameSite(hostOf(final),hostOf(r.target_url)))why='destination is outside the original site';
    else if(to){ok=codes.length===1&&[301,308].includes(first)&&normUrl(final)===normUrl(to);if(!ok)why=!first?'does not redirect yet':![301,308].includes(first)?`redirects with ${first}, not 301`:codes.length!==1?'redirect chain must be a single permanent hop':'redirects somewhere other than the proposed page'}
    else{ok=!codes.length||(codes.length===1&&[301,308].includes(first)&&sameSite(hostOf(final),hostOf(r.target_url)));if(!ok)why=`redirects with ${first}, not a permanent redirect on the site`}
    r.validation={at:iso,ok,status:res.status||0,first_hop:first,final_url:final,why:ok?'':why};r.verify_now=false;r.updated_at=iso;
    if(ok){Object.assign(r,{status:'resolved',resolved_at:iso,resolved_by:'owner_fix_validated'});out.passed++}else out.failed++;
  }
  return out;
}

/** Counts for the public summary: no URL, domain, anchor or draft. */
export function restorationCounts(state,{now=Date.now()}={}){
  const R=Object.values(state?.restorations||{}).filter(r=>r&&typeof r==='object');
  const open=R.filter(r=>r.status==='proposed');
  const causes=Object.fromEntries(CAUSES.map(c=>[c,0]));for(const e of Object.values(state?.backlinks||{})){const c=causeOf(e,{now});if(c)causes[c]++}
  return {causes,open_ours:open.filter(r=>r.side==='ours').length,open_ours_confirmed:open.filter(r=>r.side==='ours'&&r.confirmed).length,open_source:open.filter(r=>r.side==='source').length,
    drafts_ready:open.filter(r=>r.side==='source'&&r.draft).length,resolved_30d:R.filter(r=>r.status==='resolved'&&now-ms(r.resolved_at)<=30*DAY).length,
    owner_applied:open.filter(r=>r.owner_applied_at).length,validation_failed:open.filter(r=>r.owner_applied_at&&r.validation&&r.validation.ok===false).length,
    validated_30d:R.filter(r=>r.resolved_by==='owner_fix_validated'&&now-ms(r.resolved_at)<=30*DAY).length,dismissed:R.filter(r=>r.status==='dismissed').length};
}

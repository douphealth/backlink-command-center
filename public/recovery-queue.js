/**
 * Backlink target recovery queue (Dec 2026 audit, item 7). Private: built in the browser from the backlink ledger the vault
 * worker projects (vault-worker.js BL_FIELDS), never published; the public summary carries counts only.
 *
 * One row per page of ours that live links point at and whose last check found a problem, grouped so each fix is listed once
 * with the evidence behind it: how many live links and unique referring domains (followed, in-content ones counted apart)
 * it affects. Genuine failures come first; redirects to a healthy page are listed apart and are never called broken:
 *  - failures: not_found, server_error, noindex, canonical_elsewhere, redirect_offsite, redirect_loop, and the bare 'redirect'
 *    stored before redirects were judged by their destination (re-classified at its next check);
 *  - redirects: redirect_review (temporary or unconfirmed hop, healthy destination) and redirect_ok (301/308 to a healthy page).
 * No dependency, no network, no storage: a pure function of the entries it is given.
 */
export const RECOVERY_FAILURES=['not_found','server_error','redirect_offsite','redirect_loop','noindex','canonical_elsewhere','redirect'];
export const RECOVERY_REDIRECTS=['redirect_review','redirect_ok'];
export const RECOVERY_ACTION={
  not_found:'Restore the page, or 301-redirect it to the live page that best replaces it; then ask the linking publishers to update the link.',
  server_error:'Fix the server error on this page: links to it pass nothing while it fails.',
  redirect_offsite:'This page now redirects off your sites: restore it, or redirect it to the page of yours that replaces it.',
  redirect_loop:'Its redirects loop or chain past 4 hops: point it straight at its final page with one 301.',
  noindex:'Remove noindex if this page should rank, or 301-redirect it to the indexable page that replaces it.',
  canonical_elsewhere:'It names another URL as canonical: confirm that is intended, or correct the canonical.',
  redirect:'Recorded as a redirect before destinations were checked: the next cycle re-checks where it ends.',
  redirect_review:'A temporary (302/303/307) or unconfirmed redirect to a healthy page: make it a 301, or ask the publishers to link to the final URL.',
  redirect_ok:'A permanent redirect to a healthy page: nothing is broken. Optional: ask the publishers to link to the final URL directly.',
};
export const RECOVERY_LABEL={not_found:'404 / 410',server_error:'Server error',redirect_offsite:'Redirects off your sites',redirect_loop:'Redirect loop',noindex:'noindex',
  canonical_elsewhere:'Canonical elsewhere',redirect:'Redirect (re-checking)',redirect_review:'Temporary redirect',redirect_ok:'301 to a healthy page'};
const RANK=Object.fromEntries([...RECOVERY_FAILURES,...RECOVERY_REDIRECTS].map((k,i)=>[k,i]));
const host=u=>{try{return new URL(u).hostname.replace(/^www\./,'').toLowerCase()}catch{return ''}};
const followed=e=>e.nofollow===false&&e.sponsored===false&&e.ugc===false;
/**
 * `entries`: ledger entries (state, source_url, source_domain, target_url, current_target, site, nofollow, sponsored, ugc,
 * placement, target_issue, target_status, target_final_url, target_checked_at). Only live links count. Returns rows sorted
 * failures first, then by followed in-content referring domains, referring domains and links: {target_url, site, issue,
 * kind: 'failure'|'redirect', label, action, status, final_url, checked_at, links, referring_domains, followed_editorial_domains,
 * sources (at most `maxSources` source URLs, followed in-content ones first)}.
 */
export function recoveryQueue(entries,{maxSources=10}={}){
  const by=new Map();
  for(const e of Array.isArray(entries)?entries:[]){
    if(!e||typeof e!=='object'||e.state!=='live'||!Object.hasOwn(RANK,e.target_issue))continue;
    const target=String(e.current_target||e.target_url||'');if(!target)continue;
    const r=by.get(target)||by.set(target,{target_url:target,site:String(e.site||host(target)),issue:e.target_issue,status:e.target_status??null,final_url:e.target_final_url||null,
      checked_at:e.target_checked_at||'',links:0,domains:new Set(),strong:new Set(),src:[]}).get(target);
    // Entries for one page are checked together; if two disagree, the latest check speaks for the page.
    if(String(e.target_checked_at||'')>r.checked_at)Object.assign(r,{issue:e.target_issue,status:e.target_status??null,final_url:e.target_final_url||null,checked_at:e.target_checked_at});
    const d=String(e.source_domain||host(e.source_url));r.links++;if(d)r.domains.add(d);
    const strong=followed(e)&&e.placement==='content';if(strong&&d)r.strong.add(d);
    if(e.source_url)r.src.push({url:String(e.source_url),strong});
  }
  return [...by.values()].map(r=>{const kind=RECOVERY_FAILURES.includes(r.issue)?'failure':'redirect';
    return {target_url:r.target_url,site:r.site,issue:r.issue,kind,label:RECOVERY_LABEL[r.issue],action:RECOVERY_ACTION[r.issue],status:r.status,final_url:r.final_url,checked_at:r.checked_at,
      links:r.links,referring_domains:r.domains.size,followed_editorial_domains:r.strong.size,
      sources:[...new Map(r.src.sort((a,b)=>b.strong-a.strong).map(s=>[s.url,s.url])).values()].slice(0,Math.max(0,maxSources))}})
    .sort((a,b)=>(a.kind==='failure'?0:1)-(b.kind==='failure'?0:1)||b.followed_editorial_domains-a.followed_editorial_domains||b.referring_domains-a.referring_domains||b.links-a.links
      ||RANK[a.issue]-RANK[b.issue]||a.target_url.localeCompare(b.target_url));
}

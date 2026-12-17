/**
 * Index guard (Dec 2026 audit: gearuptofit.com had 1 of 480 sitemap URLs in Google's index while Autopilot kept pitching it).
 * A backlink to a page Google does not index earns nothing until the page is indexed, and each pitch spends one of the day's
 * scarce sends and the publisher's goodwill. Two rules, both from Google's own URL Inspection verdicts (state.index_status,
 * searchconsole.mjs monitorIndex), so they act only once Search Console is connected and never on a guess:
 *  - page: a page Google crawled and chose not to index (a quality verdict) is not pitched; a link does not fix quality.
 *    Pages Google has not found yet ('unknown', 'discovered_not_indexed') stay pitchable: a link is a discovery signal.
 *  - site: when at least `minChecked` recent verdicts show under `maxIndexedShare` of a site's pages indexed, the site's pitches
 *    wait (first pitches, follow-ups, form messages and proofs; the same hold as an outage, the clock unchanged) until Google
 *    indexes it again. That is a site-level problem (manual action, site quality, a host or rendering fault): an action alert.
 */
import {ageDays,rootDomain} from './util.mjs';
export const INDEX_GUARD={minChecked:30,maxIndexedShare:0.1,maxAgeDays:30};
/** Index classes that make a page not worth a pitch (with run.mjs UNLINKABLE: noindex, canonical elsewhere, redirect, 404). */
export const QUALITY_REJECTED=new Set(['crawled_not_indexed']);
/** domain -> {checked, indexed, share} for each site Google has largely dropped. Only verdicts newer than maxAgeDays count. */
export function indexHoldSites(state,{minChecked=INDEX_GUARD.minChecked,maxIndexedShare=INDEX_GUARD.maxIndexedShare,maxAgeDays=INDEX_GUARD.maxAgeDays}={}){
  const by=new Map();
  for(const x of Object.values(state?.index_status||{})){
    if(!x?.site||!(ageDays(x.checked_at)<=maxAgeDays))continue;
    const d=rootDomain(x.site),r=by.get(d)||{checked:0,indexed:0};r.checked++;if(x.class==='indexed')r.indexed++;by.set(d,r);
  }
  const out=new Map();
  for(const [d,r] of by)if(r.checked>=minChecked&&r.indexed/r.checked<maxIndexedShare)out.set(d,{...r,share:Number((r.indexed/r.checked).toFixed(3))});
  return out;
}
/** Public, counts only: our own sites on hold, with their verdict counts. */
export const indexHoldSummary=held=>[...held].map(([site,r])=>({site,checked:r.checked,indexed:r.indexed,share:r.share}));

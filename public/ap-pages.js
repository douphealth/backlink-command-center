import {ISO_DAY,own,toInt,stacked,httpUrl} from './autopilot-view.js';

/**
 * Where a best URL's demand number comes from (v8 AEO-7/GA-5): demand_basis observed_gsc|estimate_dataforseo|imputed_prior with
 * demand_used and demand_as_of (or the GA-5 spelling demand_source gsc|dataforseo|assumed with assumed_demand). An older summary
 * has only metrics.source, and a null demand there means the ranking used the assumed prior. Plain text; the caller escapes it.
 */
export function demandLabel(a){
  const int=x=>Number.isFinite(Number(x))&&x!==null&&x!==''?Math.max(0,Math.round(Number(x))):0;
  const src=a?.demand_basis??a?.demand_source,old=a?.metrics?.source;
  const basis=['observed_gsc','gsc'].includes(src)?'gsc':['estimate_dataforseo','dataforseo'].includes(src)?'dfs':['imputed_prior','assumed'].includes(src)?'assumed'
    :src==null&&a?.demand!=null?(old==='gsc'?'gsc':old==='dataforseo'?'dfs':'unknown'):'assumed';
  if(basis==='assumed'){const v=a?.demand_basis==='imputed_prior'?a?.demand_used:a?.assumed_demand??a?.demand_used;return 'no demand data · assumed'+(v!=null&&Number.isFinite(Number(v))?' '+int(v):'')}
  const d='demand '+int(a?.demand??a?.demand_used),asOf=String(a?.demand_as_of??a?.as_of??'').slice(0,10);
  return basis==='gsc'?d+' · Search Console (observed)':basis==='dfs'?`${d} · DataForSEO estimate, ${ISO_DAY.test(asOf)?'as of '+asOf:'date unknown'}`:d+' · source not recorded';
}
/** Affiliate and sponsored links seen on the page (W2-C monetization, basis observed); '' when not measured or none recorded. */
export function monetizationLabel(a){
  const m=a?.monetization;if(!m||typeof m!=='object')return '';
  const aff=toInt(m.affiliate_links),sp=toInt(m.sponsored),net=(Array.isArray(m.networks)?m.networks:[]).map(String).filter(Boolean).slice(0,4);
  if(!aff&&!sp)return 'no affiliate or sponsored links (observed on the page)';
  return [aff&&`${aff} affiliate link${aff===1?'':'s'}`,sp&&`${sp} sponsored`,net.length&&net.join(', ')].filter(Boolean).join(' · ')+' (observed on the page)';
}
/** The readiness features' first fix (v8 AEO-6, citation.mjs RULES order); the summary carries only the feature keys. */
const CITE_FIX={answer_first:'Open with a 15-90 word direct answer before the first H2',question_headings:'Phrase 2+ section headings as the questions readers ask',
  structured:'Add a table, steps or a list where the content is a comparison or procedure',statistics:'Give concrete numbers (amounts, timings, percentages) with their source',
  cites_sources:'Cite primary or authoritative sources in the body',author:'Show a named author (byline and schema author)',dated:'Show published and updated dates (visible and in schema)'};
/** "Citation readiness N/100 (heuristic) · first fix: …": readiness only, never a claim of AI citations; '' when the summary has no field. */
export function citationLabel(a){
  if(!a||!('citation' in a))return '';
  const c=a.citation;if(c==null)return 'Citation readiness: not measured yet (the page is measured when it is next fetched)';
  if(typeof c!=='object')return '';
  const sc=Number(c.score),fix=(Array.isArray(c.missing)?c.missing:[]).map(k=>own(CITE_FIX,k)).find(Boolean);
  return `Citation readiness ${Number.isFinite(sc)?Math.max(0,Math.min(100,Math.round(sc))):0}/100 (heuristic)${fix?' · first fix: '+fix:''}`;
}

export default function render({s,h}){
  const {escapeHTML:e,external,n,niceTime,panel,table,empty}=h;
  const best=(s.best_urls||[]).slice(0,40).map((a,i)=>`<tr><td><strong>${String(i+1).padStart(2,'0')}</strong></td><td>${external(a.url,a.title)}<small>${e(a.site)} · ${e(String(a.type||'').replaceAll('_',' '))}${a.promoting?' · promoting now':''}</small><small class="ap-why">${e((a.reasons||[]).join(' · '))}</small></td><td><strong>${n(a.promotion)}</strong><small>link ${n(a.linkability)} · ${e(demandLabel(a))}</small>${(m=>m?`<small>${e(m)}</small>`:'')(monetizationLabel(a))}${(c=>c?`<small class="ap-why">${e(c)}</small>`:'')(citationLabel(a))}</td><td>${n(a.internal_inlinks)}<small>${n(a.internal_link_suggestions)} to add</small></td><td>${n(a.prospects)}</td></tr>`);
  const internal=(s.internal_links||[]).slice(0,60).map(x=>`<tr><td>${external(x.from,x.from_title||x.from)}<small>${e(x.site)}</small></td><td><strong>“${e(x.anchor)}”</strong></td><td>${external(x.to,x.to_title||x.to)}${typeof x.revenue_note==='string'&&x.revenue_note?`<small>${e(x.revenue_note.slice(0,160))}</small>`:''}</td></tr>`);
  const bestPanel=`<div class="ap-gap">${panel('Best URLs to promote','Linkability × search demand (each row says whether its demand was observed, estimated or assumed); templated duplicates and thin pages are demoted',best.length?stacked(h,['#','URL & why','Score','Internal links','Prospects'],best):empty('No promotable URLs yet','The next crawl will rank your pages.'))}</div>`;
  // REV-1 (W2-C revenuePathPlan): link-earning pages that could pass readers to a monetized page; a prediction, never revenue.
  const rp=Array.isArray(s.revenue_paths)?s.revenue_paths.filter(x=>x&&typeof x==='object'&&httpUrl(x.from)&&httpUrl(x.to)).slice(0,40):null;
  const revenuePanel=rp?`<div class="ap-gap">${panel('Revenue paths (prediction)','Links to add from pages that earn links to pages of the same site with affiliate links: predicted to pass readers on, not observed revenue',
    rp.length?stacked(h,['On this page','Add anchor','Linking to'],rp.map(x=>`<tr><td>${external(x.from,x.from_title||x.from)}<small>${e(x.site)}</small></td><td><strong>“${e(x.anchor)}”</strong></td><td>${external(x.to,x.to_title||x.to)}<small>${n(toInt(x.affiliate_links))} affiliate link${toInt(x.affiliate_links)===1?'':'s'} on it (observed)</small></td></tr>`))
      :empty('No revenue paths yet','They appear once pages with affiliate or sponsored links are found next to pages that earn links (each page is read again within a few days).'))}</div>`:'';
  const internalPanel=`<div class="ap-gap">${panel('Internal link plan','Add these links on your own pages: highest-ROI, zero-cost ranking boost',internal.length?stacked(h,['On this page','Add anchor','Linking to'],internal):empty('No internal gaps found','Your best URLs are already well linked.'))}</div>`;
  return bestPanel+internalPanel+revenuePanel;
}

/**
 * Which owned pages are worth pitching to an independent editor.
 *
 * By 2026-11-26 Autopilot had sent 97 pitches for 0 links. A main reason: to keep its searches fresh it rotated
 * deeper and deeper into each site's ranking and ended up pitching thin city pages, affiliate reviews,
 * product-vs-product pages and one of 299 templated pages. Editors do not link to those. Only pages that pass
 * this policy are promoted, and queued prospects are re-paired with one before any email is written.
 */
import {normUrl} from './util.mjs';
import {pageSubject,topicalFit,subjectWords,topicWords} from './topical.mjs';

const REVIEW_PATH=/\/(?:reviews?|compare|comparisons?|best|deals?|coupons?|discounts?|pricing|shop|product|products|buy)(?:\/|$)/i;
// Product pages by title. Concept comparisons ("interleaving vs blocked practice") are fine and are not matched here.
const REVIEW_TITLE=/\b(?:(?<!weekly |monthly |quarterly |annual |yearly |daily |peer |performance |code |literature |life |self[- ])reviews?(?! checklist| template| process| questions| meeting| schedule| session| interval)|coupon|discount|deals?|pricing|cheapest|best [a-z0-9 ]{2,40} for)\b/i;
const pathOf=u=>{try{return new URL(u).pathname}catch{return ''}};

export const isFlagship=(asset,site)=>(site?.assets||[]).some(u=>normUrl(u)===normUrl(asset?.url));

/** {ok, why}: why is plain language for the dashboard. */
export function pitchable(asset,site){
  if(!asset?.url)return {ok:false,why:'no page'};
  if(isFlagship(asset,site))return {ok:true,why:'flagship page'};
  const reasons=asset.reasons||[],path=pathOf(asset.url),words=asset.words||0;
  // A blog category with a dozen posts is not programmatic; 40+ near-identical siblings is.
  const siblings=Math.max(0,...reasons.map(r=>Number((String(r).match(/One of (\d+) templated sibling/i)||[])[1]||0)));
  if(siblings>=40)return {ok:false,why:'one of many templated pages'};
  if(asset.type==='commercial'||REVIEW_PATH.test(path))return {ok:false,why:'review, comparison or sales page'};
  if(REVIEW_TITLE.test(String(asset.title||'')))return {ok:false,why:'review, comparison or sales page'};
  // "Best Budget Trackers 2025" pitched in 2026 tells an editor the page is stale before they open it (flagships are exempt above).
  {const y=Math.max(0,...(String(asset.title||'').match(/\b20[12]\d\b/g)||[]).map(Number));
    if(y&&y<new Date().getUTCFullYear())return {ok:false,why:'title names a past year'}}
  if(asset.type==='interactive_tool'&&asset.interactive)return {ok:true,why:'free tool'};
  if(['methodology','research_candidate'].includes(asset.type)&&words>=600)return {ok:true,why:'original method or data'};
  if(asset.type==='reference'&&words>=1200&&(asset.linkability||0)>=75)return {ok:true,why:'reference page'};
  if(['practical_guide','comparison','general_article'].includes(asset.type)&&words>=1500&&(asset.linkability||0)>=75)return {ok:true,why:'in-depth guide'};
  return {ok:false,why:words<1500?'too thin to earn a link':'not distinctive enough to earn a link'};
}

/** The pitchable pages of one site, best first (flagships lead). */
export function pitchableAssets(ranked,site){
  return ranked.filter(a=>a.site===site.domain&&pitchable(a,site).ok)
    .sort((a,b)=>(isFlagship(b,site)?1:0)-(isFlagship(a,site)?1:0)||(b.promotion||0)-(a.promotion||0));
}

/**
 * Does `asset` belong on the editor's page? 'specific' (the page's own subject is what their page is about), 'topic' (only our
 * site's topic is: fine for the site's lead page, pitched as an extra resource) or null. See topical.mjs.
 */
export const pitchFit=(prospect,asset,site)=>topicalFit(asset?.h1||asset?.title,pageSubject(prospect),{topic:site?.topic||''});
/**
 * Does a stored pairing still hold? A specific fit always; a topic-only fit for the site's lead page or a flagship, or on a
 * resources page (which lists the niche's pages, not one subject). Otherwise the prospect is re-paired (bestPitchAsset).
 */
export function pairingHolds(prospect,asset,assets,site){
  const fit=pitchFit(prospect,asset,site);
  return fit==='specific'||(fit==='topic'&&(asset===assets[0]||isFlagship(asset,site)||pageSubject(prospect).resource));
}
/**
 * The pitchable page that best answers what the editor's page is about. Returns {asset, match}: 'specific' = the page's own
 * subject is in the editor's title, section or URL and their article covers it; 'topic' = the site's lead page, for a page that
 * is about our topic. null when nothing we have belongs on their page: no email is better than an off-topic one.
 */
export function bestPitchAsset(prospect,assets,site){
  if(!assets.length)return null;
  const subject=pageSubject(prospect),topic=site?.topic||'',tw=new Set(topicWords(topic));
  let best=null,bestN=0;
  for(const a of assets){
    if(topicalFit(a.h1||a.title,subject,{topic})!=='specific')continue;
    // Among the pages that fit, the one sharing the most of its title and leading terms with their article.
    const want=new Set([...subjectWords(a.h1||a.title),...(a.terms||[]).filter(t=>!t.includes(' ')).slice(0,15).flatMap(subjectWords)]);
    const hit=[...want].filter(w=>subject.ctx.has(w)),n=1+hit.length+hit.filter(w=>!tw.has(w)).length*2+hit.filter(w=>subject.head.has(w)).length;
    if(n>bestN){best=a;bestN=n}
  }
  if(best)return {asset:best,match:'specific'};
  return topicalFit('',subject,{topic})==='topic'?{asset:assets[0],match:'topic'}:null;
}

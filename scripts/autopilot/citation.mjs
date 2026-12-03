/**
 * Owned-page signals read from the HTML the crawler already fetched (no extra request):
 *  - citation readiness (AEO-6): explainable features that make a page easy for answer engines to quote (an answer-first lead,
 *    question headings, numbers, in-content sources, a named author, dates) and a 0-100 score that is the sum of fixed weights.
 *    It is a heuristic about the page, never a claim that any AI cites it; it is shown to the owner and gates nothing.
 *  - monetization (REV-1/GA-7): affiliate and sponsored links in the page's content, as counts and network names. Observed in
 *    the HTML; tag/affiliate id values are never kept.
 * Linear-time helpers only (html-blocks.mjs, util.mjs), so a hostile 2 MB page costs a few hundred ms at most.
 */
import {blocks,firstBlock,openTags} from './html-blocks.mjs';
import {stripTags,links,jsonLd,metaContent,sameSite,rootDomain,attr} from './util.mjs';
import {contentHtml} from './broken.mjs';

/** Hosts whose citation is authoritative (government, academic, journals, reference works, extension services). */
export const AUTHORITY=/(?:\.gov|\.edu|\.ac\.[a-z]{2}|\.nhs\.uk|who\.int|nih\.gov|ncbi\.nlm|pubmed|doi\.org|sciencedirect|springer|nature\.com|wiley\.com|jamanetwork|bmj\.com|thelancet|cdc\.gov|wikipedia\.org|arxiv\.org|acm\.org|ieee\.org|extension\.)/i;
export const READINESS_BASIS='heuristic readiness, not observed AI citations';
const QUESTION=/\?\s*$|^(?:what|how|why|when|which|who|where|can|does|do|is|are|should|will)\b/i;
// A number with a unit, a percentage or a price. The digit run is bounded, so a page of "1,1,1,..." stays linear.
const STAT=/\b\d[\d,.]{0,15}\s?(?:%|°\s?[cf]\b|(?:percent|kg|g|lbs?|oz|cm|mm|km|inches|ft|days?|hours?|minutes?|weeks?|months?|years?|usd|eur|mg|ml)\b)|[$€£]\s?\d/gi;
const wc=s=>(String(s).match(/\S+/g)||[]).length;
const hostOf=u=>{try{return new URL(u).hostname.toLowerCase()}catch{return ''}};
const types=x=>[].concat(x?.['@type']||[]).map(String);

/** A JSON-LD author that names a person: a Person (or an untyped name, or a plain string); never an Organization. */
function namedAuthor(ld){
  const byId=new Map(ld.filter(x=>x&&x['@id']).map(x=>[x['@id'],x]));
  for(const x of ld)for(let a of [].concat(x?.author||[])){
    if(a&&typeof a==='object'&&a['@id']&&!a.name)a=byId.get(a['@id']); // @graph: the author is a reference to a Person node
    if(typeof a==='string'?a.trim().length>1:a&&typeof a==='object'&&String(a.name||'').trim()&&(!types(a).length||types(a).includes('Person')))return true;
  }
  return false;
}

/**
 * Readiness features of one page. `opts` lets the crawler pass what it already computed: ch (contentHtml), contentLinks
 * (links(ch,url)) and ld (jsonLd(html)). Booleans and counts only: no text of the page is kept.
 */
export function citationFeatures(html,url,domain,{ch=contentHtml(html),contentLinks=links(ch,url),ld=jsonLd(html)}={}){
  const heads=blocks(ch,{names:['h2','h3'],ws:false}).map(b=>stripTags(b.inner)).filter(Boolean);
  // The lead: the content's first <p> before its first <h2>.
  const h2=ch.search(/<h2\b/i),first=firstBlock(h2>=0?ch.slice(0,h2):ch,{names:['p'],ws:false});
  const lead=first?wc(stripTags(first.inner)):0,text=stripTags(ch),words=wc(text);
  const out=contentLinks.map(l=>hostOf(l.url)).filter(h=>h&&!sameSite(h,domain));
  const author=namedAuthor(ld)||!!metaContent(html,'author').trim()||openTags(html,['a','link']).some(t=>/(?:^|\s)author(?:\s|$)/i.test(attr(t,'rel')));
  const published=!!(ld.map(x=>x?.datePublished).find(Boolean)||metaContent(html,'article:published_time'));
  const modified=!!(ld.map(x=>x?.dateModified).find(Boolean)||metaContent(html,'article:modified_time'));
  return {lead_words:lead,answer_first:lead>=15&&lead<=90,question_headings:heads.filter(h=>QUESTION.test(h)).length,
    content_tables:(ch.match(/<table\b/gi)||[]).length,content_lists:(ch.match(/<(?:ul|ol)\b/gi)||[]).length,
    stats_per_1k:words?Math.round((text.match(STAT)||[]).length*10000/words)/10:0,quotes:blocks(ch,{names:['blockquote','q'],ws:false}).length,
    cited_domains:new Set(out.map(rootDomain)).size,authority_cited:new Set(out.filter(h=>AUTHORITY.test(h)).map(rootDomain)).size,
    author,published,modified};
}

/** Each rule: [feature, present(f), weight, fix]. The weights add up to 100. */
const RULES=[
  ['answer_first',f=>f.answer_first,20,'Open with a 15-90 word direct answer before the first H2'],
  ['question_headings',f=>f.question_headings>=2,10,'Phrase 2+ section headings as the questions readers ask'],
  ['structured',f=>f.content_tables+f.content_lists>=1,10,'Add a table, steps or a list where the content is a comparison or procedure'],
  ['statistics',f=>f.stats_per_1k>=3,15,'Give concrete numbers (amounts, timings, percentages) with their source'],
  ['cites_sources',f=>f.authority_cited>=1||f.cited_domains>=3,20,'Cite primary or authoritative sources in the body'],
  ['author',f=>f.author,15,'Show a named author (byline and schema author)'],
  ['dated',f=>f.published||f.modified,10,'Show published and updated dates (visible and in schema)'],
];
/** {score 0-100 (sum of the weights present), present[], missing[{feature,fix}], basis}; null for a page not measured yet. */
export function citationReadiness(f){
  if(!f||typeof f!=='object')return null;
  const present=RULES.filter(r=>r[1](f)),missing=RULES.filter(r=>!r[1](f));
  return {score:present.reduce((n,r)=>n+r[2],0),present:present.map(r=>r[0]),missing:missing.map(r=>({feature:r[0],fix:r[3]})),basis:READINESS_BASIS};
}

/**
 * Affiliate networks by link: [name, test(host, url, domain)]. Fixed list (GA-7): Amazon with a tag= parameter, amzn.to, ShareASale
 * r.cfm, Awin, the CJ click hosts, Impact (*.sjv.io, *.pxf.io), Rakuten (click.linksynergy.com), Partnerize, ClickBank, Skimlinks,
 * and same-site /go/, /recommends/, /out/ cloaks.
 */
const NETWORKS=[
  ['amazon',(h,u)=>/(?:^|\.)amazon\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(h)&&u.searchParams.has('tag')||h==='amzn.to'],
  ['shareasale',(h,u)=>/(?:^|\.)shareasale\.com$/.test(h)&&/^\/r\.cfm$/i.test(u.pathname)],
  ['awin',h=>/(?:^|\.)awin1\.com$/.test(h)],
  ['cj',h=>/(?:^|\.)(?:anrdoezrs\.net|dpbolvw\.net|jdoqocy\.com|kqzyfj\.com|tkqlhce\.com)$/.test(h)],
  ['impact',h=>/\.(?:sjv|pxf)\.io$/.test(h)],
  ['rakuten',h=>h==='click.linksynergy.com'],
  ['partnerize',h=>h==='prf.hn'],
  ['clickbank',h=>/(?:^|\.)hop\.clickbank\.net$/.test(h)],
  ['skimlinks',h=>h==='go.skimresources.com'],
  ['own_redirect',(h,u,d)=>sameSite(h,d)&&/^\/(?:go|recommends|out)\/[^/]/i.test(u.pathname)],
];
/**
 * Affiliate and sponsored links in a page's content (pass contentHtml, or its links): {affiliate_links, networks[], sponsored}.
 * A link counts once when it matches a network or its rel includes 'sponsored'. Only counts and network names are returned: the
 * URLs (and their tag or affiliate id) are never kept.
 */
export function monetization(content,url,domain){
  const list=typeof content==='string'?links(content,url):content||[],networks=new Set();let affiliate=0,sponsored=0;
  for(const l of list){
    let u;try{u=new URL(l.url)}catch{continue}
    const h=u.hostname.toLowerCase(),net=NETWORKS.find(([,t])=>t(h,u,domain))?.[0],sp=/(?:^|\s)sponsored(?:\s|$)/.test(l.rel||'');
    if(net)networks.add(net);if(sp)sponsored++;if(net||sp)affiliate++;
  }
  return {affiliate_links:affiliate,networks:[...networks].sort(),sponsored};
}

/**
 * Per-site counts for the summary (counts and fixed codes only): pages answering 200, how many carry readiness features and which
 * are missing the main ones, and how many carry a monetization reading. Records cached before these fields existed are counted as
 * not measured yet; every fetched page gets them within one refetch.
 */
export function pageSignals(crawl){
  return (crawl||[]).map(s=>{
    const ok=(s.pages||[]).filter(p=>p.status===200),cite=ok.map(p=>p.cite).filter(c=>c&&typeof c==='object'),mon=ok.map(p=>p.monetization).filter(m=>m&&typeof m==='object');
    const miss=k=>cite.filter(c=>!RULES.find(r=>r[0]===k)[1](c)).length;
    return {site:s.site,pages:ok.length,readiness_measured:cite.length,missing_answer_first:miss('answer_first'),missing_author:miss('author'),missing_dates:miss('dated'),missing_citations:miss('cites_sources'),
      monetization_measured:mon.length,monetized_pages:mon.filter(m=>m.affiliate_links>0).length,affiliate_links:mon.reduce((n,m)=>n+(Number(m.affiliate_links)||0),0),
      basis:{readiness:'heuristic',monetization:'observed'}};
  });
}

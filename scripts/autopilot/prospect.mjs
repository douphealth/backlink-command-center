/**
 * Prospect discovery and qualification.
 * 1. Generate intent + resource-page queries for each promoted asset.
 * 2. Pull SERPs (DataForSEO), drop platforms/competitors/known domains.
 * 3. Fetch each page, score topical fit and "links out to resources" behaviour,
 *    detect existing links to us, and find the best editorial contact.
 */
import {fetchPage,pool,tokens,keyPhrase,links,tagText,jsonLd,mainText,stripTags,findEmails,rankEmail,hostOf,sameSite,rootDomain,normUrl,hashId,ageDays,metaContent,NOW,DAY,wasContacted} from './util.mjs';
import {blocks,replaceBlocks} from './html-blocks.mjs';
import {findBrokenLink,assetTerms,outboundCandidates,contentHtml,checkDead,sectionAt,linkSection} from './broken.mjs';
import {extractEditorialCandidates,pageKind,isSuppressed,PARSER_VERSION,GENERIC_INBOX} from './recipient-policy.mjs';
import {bestPitchAsset} from './assets.mjs';
import {resolveWrapped} from './serp-unwrap.mjs';
import {readArticle,cleanByline} from './article.mjs';
import {usableSection,greetName} from './pitch.mjs';
import {deepDive,queueDeepDive,reopenable,deepdiveAllow,DEEPDIVE} from './deepdive.mjs';
import {hnCandidates,hnSettle,HN_LIMITS} from './hn.mjs';
import {smallwebCandidates,smallwebSettle,SMALLWEB_LIMITS} from './smallweb.mjs';
import {feeAskerReason} from './fee-askers.mjs';
import {ownerSkippedDomain} from './owner-actions.mjs';
import {verifiedOutcomes} from './verified-outcomes.mjs';
import {replyOutcome} from './reply-outcome.mjs';

export const BLOCKED=/(^|\.)(reddit|quora|youtube|youtu|facebook|instagram|pinterest|tiktok|twitter|x|linkedin|threads|tumblr|amazon|ebay|walmart|etsy|target|bestbuy|aliexpress|temu|wikipedia|wikihow|wiktionary|medium|substack|github|stackexchange|stackoverflow|apple|google|bing|yahoo|msn|microsoft|play\.google|apps\.apple|yelp|tripadvisor|trustpilot|glassdoor|indeed|craigslist|scribd|slideshare|issuu|archive|imdb|britannica|dictionary|merriam-webster|cambridge|fandom|discord|telegram|whatsapp|twitch|vimeo|dailymotion|soundcloud|spotify|goodreads|zillow|webmd|healthline|mayoclinic|clevelandclinic|nytimes|washingtonpost|theguardian|bbc|cnn|forbes|businessinsider|wsj|usatoday|nbcnews|cbsnews|foxnews|reuters|apnews|bloomberg)\.[a-z.]+$/i;
// Government sites essentially never add outreach links; skip them before spending a fetch.
const GOVERNMENT=/(\.gov|\.mil|\.gov\.[a-z]{2}|\.gc\.ca|\.nhs\.uk|amsadobe\.com)$/i;
// Cold link requests to university staff are almost never answered.
const ACADEMIC=/(\.edu|\.edu\.[a-z]{2}|\.ac\.[a-z]{2})$/i;
// Bump when qualification rules change: older prospects are re-checked before any (follow-up) email.
export const QUALIFY_VERSION=2;
// Hosting previews, page builders and link farms that DataForSEO reports as referring domains.
const JUNK_HOST=/(hostingersite\.com|wpcomstaging\.com|wpengine\.com|alibaba\.com|aliexpress\.[a-z.]+|translate\.goog|ampproject\.org|webcache\.|archive\.ph|feedspot\.com|scoop\.it|flipboard\.com|muckrack\.com|similarweb\.com|semrush\.com|ahrefs\.com|moz\.com)$/i;
// Estimated monthly organic visits: giants don't answer, near-zero sites add no value.
export const TRAFFIC_BAND={min:50,max:1_000_000};
export const trafficVerdict=(etv,kind)=>etv==null?null:etv>(kind==='mention'?5_000_000:TRAFFIC_BAND.max)?'Very large brand (unlikely to add outreach links)':etv<(kind==='mention'?10:TRAFFIC_BAND.min)?'Almost no search traffic':null;
const UGC=/(?:^|\/)(forum|forums|thread|threads|community|questions?|answers|topic|t|r|groups?|profile|user|members?)\//i;
const RESOURCE=/\b(resources?|links|useful|helpful|recommended|tools|toolkit|roundup|round-up|best|list|directory|guide|reading|library|where to)\b/i;

/**
 * Search footprints, each named so its real yield can be measured and learned.
 * `{t}` = site topic, `{k}` = the asset's key phrase.
 */
export const FOOTPRINTS={
  intent:'{k}', resources:'{t} resources', intitle_resources:'intitle:resources {t}', useful_links:'{t} "useful links"',
  tools:'{t} tools', free_tools:'free {t} tools', best_resources:'best {t} resources', useful_websites:'{t} useful websites',
  statistics:'{t} statistics', research_resources:'{t} research resources', sources:'{t} sources',
  blogs_to_follow:'{t} blogs to follow', recommended_reading:'{t} recommended reading',
  inurl_resources:'{t} inurl:resources', inurl_links:'{t} inurl:links', best_guides:'best {k} guides', k_resources:'{k} resources',
  // Curated link pages and roundups exist to link out: highest acceptance for new resources.
  link_roundup:'{t} "link roundup"', weekly_roundup:'{t} "weekly roundup"', best_of_web:'{t} "best of the web"',
  further_reading:'{k} "further reading"', helpful_resources:'{k} "helpful resources"', recommended_tools:'{t} "recommended tools"',
  // Long-tail: built from the promoted page's own distinctive phrases ({b}), so searches reach past the
  // same top-20 sites that every short topic query returns (discovery saturated on those in Nov 2026).
  phrase_resources:'"{b}" resources', phrase_links:'"{b}" "useful links"', phrase_blog:'"{b}" blog',
};
const PHRASE_FPS=['phrase_resources','phrase_links','phrase_blog'];
/** Distinctive two-word phrases from the page's own top terms (not the site topic itself). */
export function assetPhrases(asset,site,max=3){
  const topic=new Set(tokens(site?.topic||''));
  return (asset.terms||[]).filter(t=>/^[a-z0-9]+ [a-z0-9]+$/.test(t)&&!t.split(' ').every(w=>topic.has(w))).slice(0,max);
}
const BY_TYPE={
  interactive_tool:['intent','tools','free_tools','best_resources','intitle_resources','useful_websites','inurl_resources','k_resources','recommended_tools','helpful_resources','link_roundup'],
  methodology:['intent','statistics','research_resources','intitle_resources','sources','inurl_resources','further_reading','helpful_resources'],
  research_candidate:['intent','statistics','research_resources','intitle_resources','sources','inurl_resources','further_reading','helpful_resources'],
  default:['intent','resources','intitle_resources','useful_links','k_resources','inurl_resources','inurl_links','best_guides','blogs_to_follow','recommended_reading','further_reading','helpful_resources','link_roundup','weekly_roundup','best_of_web'],
};
export function queriesFor(asset,site){
  const k=keyPhrase(asset.h1||asset.title,4)||site.topic,t=site.topic;
  const seen=new Set(),out=[];
  for(const fp of BY_TYPE[asset.type]||BY_TYPE.default){
    const q=FOOTPRINTS[fp].replace('{t}',t).replace('{k}',k).trim();
    if(q.length>3&&!seen.has(q)){seen.add(q);out.push({q,fp})}
  }
  for(const b of assetPhrases(asset,site))for(const fp of PHRASE_FPS){
    const q=FOOTPRINTS[fp].replace('{b}',b);if(!seen.has(q)){seen.add(q);out.push({q,fp})}
  }
  return out;
}
/** Best guess of the footprint behind an older query string (before footprints were recorded). */
export function footprintOf(query,site){
  for(const [fp,tpl] of Object.entries(FOOTPRINTS)){if(fp==='intent')continue;
    const re=new RegExp('^'+tpl.replace(/[.*+?^$()|[\]\\]/g,'\\$&').replace('\\{t\\}',`(${site?.topic?.replace(/[.*+?^$()|[\]\\]/g,'\\$&')||'.+'})`).replace(/\{t\}|\{k\}|\{b\}/g,'.+')+'$','i');
    if(re.test(query))return fp}
  if(/^deadgap:/.test(query))return 'dead_link_gap';
  if(/^linkgap:/.test(query))return 'link_gap';
  if(/^neighbor:/.test(query))return 'neighbor';
  if(/^cited:/.test(query))return 'cited_by_us';
  if(/^deepdive:/.test(query))return 'deepdive';
  return /^"[^"]+"( OR "[^"]+")? -site:/.test(query)?'mention':'intent';
}
/**
 * Learned yield per footprint: how many ready-to-pitch prospects each search produced.
 * Bayesian mean (ready+1)/(queries+3) so new footprints are tried and dead ones fade.
 */
export function footprintYield(state,sites){
  const bySite=new Map(sites.map(s=>[s.domain,s])),y={};
  const row=fp=>y[fp]??={queries:0,ready:0,contacted:0,replied:0,engaged:0,fee_requests:0,positive:0,won:0};
  for(const key of Object.keys(state.queries||{})){const [site,...q]=key.split('|');row(footprintOf(q.join('|'),bySite.get(site))).queries++}
  // Downstream outcomes per unique publisher (Dec 2026 audit): readiness alone says a footprint finds sendable addresses, not that
  // anyone answers or links. Each contacted domain counts once, in its best outcome (reply-outcome.mjs: a fee request is never a yes).
  const seen=new Map(),RANKS={contacted:1,replied:2,fee:3,engaged:4,positive:5,won:6};
  for(const p of Object.values(state.prospects||{})){const fp=p.footprint||footprintOf(p.query||'',bySite.get(p.site));
    if(p.email&&['ready','sent','followed_up','replied','positive','won'].includes(p.status))row(fp).ready++;
    const r=CONTACTED_ANY.has(p.status)?({won:'won',yes:'positive',open:'engaged',fee:'fee',declined:'replied'})[replyOutcome(p).kind]||'contacted':null;
    if(!r||!p.domain)continue;const k=fp+'|'+String(p.domain).toLowerCase();if((RANKS[seen.get(k)]||0)<RANKS[r])seen.set(k,r)}
  for(const [k,r] of seen){const v=row(k.slice(0,k.lastIndexOf('|')));v.contacted++;if(RANKS[r]>=2)v.replied++;if(r==='fee')v.fee_requests++;if(RANKS[r]>=4)v.engaged++;if(RANKS[r]>=5)v.positive++;if(r==='won')v.won++}
  // Outcome per contacted publisher (open answer 1, yes +2, link +4; a fee request or a refusal earns nothing), shrunk toward the pooled value with OUTCOME_PRIOR pseudo-contacts;
  // lift stays 1 below OUTCOME_MIN contacted publishers and is held within 0.5-2x, so a handful of replies cannot swing the search plan.
  const all=Object.values(y),score=v=>v.engaged+2*v.positive+4*v.won,tc=all.reduce((n,v)=>n+v.contacted,0),pooled=tc?all.reduce((n,v)=>n+score(v),0)/tc:0;
  for(const v of all){v.rate=(v.ready+1)/(v.queries+3);
    const shrunk=(score(v)+pooled*OUTCOME_PRIOR)/(v.contacted+OUTCOME_PRIOR);
    v.lift=v.contacted>=OUTCOME_MIN&&pooled>0?Math.max(0.5,Math.min(2,shrunk/pooled)):1}
  const verified=verifiedOutcomes(state,p=>p.footprint||footprintOf(p.query||'',bySite.get(p.site)));
  for(const [fp,v] of Object.entries(y)){const r=verified.rows.get(fp);Object.assign(v,{verified_matured:r?.matured||0,verified_earned:r?.earned||0,acquisition_lift:r?.lift||1})}
  return y;
}
const CONTACTED_ANY=new Set(['sent','followed_up','replied','positive','won','lost','declined','bounced','delivery_uncertain']);
export const OUTCOME_PRIOR=30,OUTCOME_MIN=20;

/** How many of this asset's searches are not on cooldown (0 = nothing new to search for it). */
export function freshQueryCount(asset,site,state,{reuseDays=45}={}){
  if(!site)return 0;
  return queriesFor(asset,site).filter(x=>ageDays(state.queries?.[`${asset.site}|${x.q}`])>reuseDays).length;
}

/**
 * Choose the most productive unused queries per asset (untried footprints get a fair chance). Many footprints use only the
 * site's topic, so two assets of one site would rank the same query first: each site|query is picked once per call (a repeat
 * search costs credits and finds only duplicates), and a later asset gets its next unused query instead. A query Webclaw
 * refused twice (state.search_refused) comes last, so while no other provider can run it, it does not hold an asset's slot.
 */
export function pickQueries(assets,sites,state,{perAsset=2,reuseDays=45}={}){
  state.queries??={};
  const bySite=new Map(sites.map(s=>[s.domain,s])),out=[],yieldBy=footprintYield(state,sites),picked=new Set();
  // Rank by pitchable yield x novelty (share of results that are sites never evaluated before).
  const nov=fp=>{const x=state.fp_novelty?.[fp];return x?(x.n+1)/(x.q+2):0.5};
  const score=fp=>(yieldBy[fp]?.rate??1/3)*(yieldBy[fp]?.acquisition_lift??1)*nov(fp);
  const refused=(a,x)=>(state.search_refused?.[`${a.site}|${x.q}`]||0)>=2?1:0;
  for(const a of assets){
    const fresh=queriesFor(a,bySite.get(a.site)).filter(x=>ageDays(state.queries[`${a.site}|${x.q}`])>reuseDays&&!picked.has(`${a.site}|${x.q}`))
      .sort((x,y)=>refused(a,x)-refused(a,y)||score(y.fp)-score(x.fp));
    for(const x of fresh.slice(0,perAsset)){picked.add(`${a.site}|${x.q}`);out.push({asset:a,query:x.q,footprint:x.fp})}
  }
  return out;
}

/* ---------- Unlinked brand mentions: pages that already talk about us but don't link ---------- */
export const brandOf=site=>site.brand||site.domain.split('.')[0];
const labelOf=site=>String(site?.domain||'').split('.')[0].toLowerCase();
const flat=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
/**
 * The brand as people write it ("Plantastic Haven", "Fix or Refund?"), v8 ACQ-UM-1: site.brand when set, and every segment of our own
 * homepage's title or H1 (split on dashes, pipes and colons) whose letters equal the domain label. Read from the crawl record only.
 */
export function brandNames(site,home){
  const out=[];const add=x=>{x=String(x||'').replace(/\s+/g,' ').trim();if(x&&!out.includes(x))out.push(x)};
  if(site?.brand)add(site.brand);
  for(const t of [home?.title,home?.h1])for(const seg of String(t||'').split(/\s+[—|–·:-]\s+|\s*\|\s*|:\s+/))if(flat(seg)&&flat(seg)===labelOf(site))add(seg);
  return out;
}
const isHome=(url,domain)=>{try{const u=new URL(url);return u.pathname==='/'&&sameSite(u.hostname,domain)}catch{return false}};
/** Brand names from this cycle's crawl (our homepage's record; no fetch), cached per site in state.brand_names (sealed vault). */
export function cacheBrandNames(state,sites,crawl){
  for(const s of sites){
    const home=(crawl||[]).find(c=>c.site===s.domain)?.pages?.find(pg=>pg?.status===200&&isHome(pg.final_url||pg.url,s.domain));if(!home)continue;
    const names=brandNames({domain:s.domain},home);state.brand_names??={};
    if(names.length)state.brand_names[s.domain]=names.slice(0,3);else delete state.brand_names[s.domain];
  }
}
/** The brand names a mention of `site` is read with: its configured brand and those crawled into state.brand_names (shared by
 * qualification and the pre-send re-read, outreach.mjs freshPage). */
export const namesFor=(site,state)=>[...new Set([...(site?.brand?[site.brand]:[]),...[].concat(state?.brand_names?.[site?.domain]||[]).filter(x=>typeof x==='string')])];
/** The search market a site's readers are in (DataForSEO location/language). Defaults to the US. */
export const marketOf=site=>({location:Number(site?.market?.location)||2840,language:site?.market?.language||'en'});
/**
 * One mention search per site every 14 days: the brand as people write it when known ('"Plantastic Haven" OR "plantastichaven.com"'),
 * else the domain label. Keyed by the exact query, and never sooner than 14 days after the site's last mention search, so a better
 * query replaces the old one at its next turn without an extra search.
 */
export function mentionJobs(sites,state,{everyDays=14}={}){
  state.mentions_at??={};state.queries??={};
  return sites.filter(s=>brandOf(s).length>=5).map(s=>{const brand=namesFor(s,state)[0]||labelOf(s);return {site:s,brand,query:`"${brand.replace(/"/g,'')}" OR "${s.domain}" -site:${s.domain}`}})
    .filter(j=>ageDays(state.queries[`${j.site.domain}|${j.query}`])>everyDays&&ageDays(state.mentions_at[j.site.domain])>everyDays);
}
const escRe=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
/**
 * Where `text` names us, or -1: our domain, the joined label ("GearUpToFit", any case), or a brand name with flexible separators and
 * word boundaries. A brand name is read as people write a name, in its own casing or title case ("Check The Tag", never "check the
 * tag on your shirt"), and only on a page about our topic (`onTopic`): every brand here is built from common words.
 */
function brandAt(text,site,names,onTopic){
  const t=String(text||''),low=t.toLowerCase(),d=String(site?.domain||'').toLowerCase();
  const hits=[];if(d){const i=low.indexOf(d);if(i>=0)hits.push(i)}
  const label=labelOf(site);if(label.length>=5){const m=low.match(new RegExp(`(?<![a-z0-9])${escRe(label)}(?![a-z0-9])`));if(m)hits.push(m.index)}
  if(onTopic)for(const n of names){const tok=String(n).match(/[\p{L}0-9]+/gu)||[];if(tok.length<2)continue;
    const re=new RegExp(`(?<![\\p{L}0-9])${tok.map(w=>`(${escRe(w)})`).join('[\\s\\-_.]*')}(?![\\p{L}0-9])`,'giu');
    for(const m of t.matchAll(re)){const g=m.slice(1);if(g.every((x,i)=>x===tok[i])||g.every(x=>/^[\p{Lu}0-9]/u.test(x))){hits.push(m.index);break}}}
  return hits.length?Math.min(...hits):-1;
}
/** Share of the site's topic words on the page (0-1): a brand made of common words counts only on a page about our topic. */
const topicShare=(text,site)=>{const want=[...new Set(tokens(site?.topic||''))];if(!want.length)return 0;const have=new Set(tokens(text));return want.filter(w=>have.has(w)).length/want.length};
/** Does the page really name us (search engines are fuzzy)? `names`: brandNames for the site (crawl cache and site.brand). */
export function mentionsUs(html,site,{names=namesFor(site,null)}={}){
  const text=mainText(html);
  return brandAt(text,site,names,topicShare(text,site)>=.34)>=0;
}
/**
 * The mention itself (AIP-8), for the thank-you and as verified text for the AI: the first article sentence of at most 240
 * characters that names us (copied word for word from the Readability text) and the heading it sits under. Sealed vault only.
 */
export function mentionSpot(html,site,{names=[],articleText=''}={}){
  const content=contentHtml(html),onTopic=topicShare(mainText(html),site)>=.34,art=String(articleText||'');
  for(const b of blocks(content,{names:['p','li','blockquote','td','dd','figcaption'],ws:false})){
    const text=stripTags(b.inner);if(brandAt(text,site,names,onTopic)<0)continue;
    for(const sen of text.split(/(?<=[.!?])\s+/)){const x=sen.trim();
      if(x.length>=20&&x.length<=240&&brandAt(x,site,names,onTopic)>=0&&art.includes(x))return {sentence:x,section:sectionAt(content,b.start)}}
    return {sentence:null,section:sectionAt(content,b.start)};
  }
  return null;
}

/**
 * Auto-generated pages about a domain (worth/traffic estimates, whois, "is it legit/down", "sites like")
 * mention every new site but have no editor who would add a link: never thank them for a "mention".
 */
const SITE_INFO_HOST=/(^|\.)(siteprice|sitelike|similarsites|hypestat|statshow|websiteoutlook|site-analyzer|webstatsdomain|siteindices|scamadviser|scam-detector|scamdoc|isitdownrightnow|downforeveryoneorjustme|downdetector|whois|domaintools|sitechecker|seoptimer|website-informer|webrate|robtex|urlscan|builtwith|wappalyzer|siteworthtraffic|worthofweb|websiteiq|ranking|sur\.ly|validin|similarweb|semrush|ahrefs|crunchbase)\.[a-z.]+$/i;
const SITE_INFO_TEXT=/\b(?:website (?:worth|value|valuation|traffic)|(?:site|domain) (?:worth|value|valuation|age|info(?:rmation)?|report|analysis)|traffic (?:estimate|analysis|stats)|whois|is (?:it |this )?(?:legit|a scam)|is [a-z0-9-]+\.[a-z.]{2,} (?:legit|safe|a scam|down|up)|scam (?:check|score)|trust score|(?:similar|related) (?:sites|websites)|sites like|seo (?:report|score|analysis|audit))\b/i;
export function siteInfoPage(url,title=''){
  let host='',path='';try{const u=new URL(url);host=u.hostname;path=decodeURIComponent(u.pathname).replace(/[-_/]+/g,' ')}catch{}
  return SITE_INFO_HOST.test(host)||SITE_INFO_TEXT.test(`${title} ${path}`);
}

export function knownDomain(state,site,domain){
  return !!(state.domains?.[`${site}|${domain}`]||state.suppression?.[domain]||wasContacted(state,domain))||ownerSkipped(state,domain);
}
/** The owner skipped this publisher from the dashboard (owner-actions.mjs): it is never found again, for any of our sites (nor a subdomain or its parent). */
const ownerSkipped=(state,domain)=>ownerSkippedDomain(state,domain);

/* ---------- Lists, roundups and the matched section: what an editor would edit ---------- */
/** "Best X", "top 10", roundups and resource lists: pages whose job is naming outside resources. */
const LIST_TITLE=/\b(?:best|top\s*\d+|\d+\s+(?:best|top|great|useful|essential|free|popular|favou?rite|recommended|must-have)|round-?up|list of|resources|tools|apps|blogs|websites|sites|alternatives|picks)\b/i;
/** A section where additions naturally go ("other notable", "honourable mentions"). */
const OTHER_SECTION=/\b(?:other notable|honou?rable mentions?|also (?:worth|consider)|more (?:tools|resources|options|picks|reading)|other (?:options|tools|resources|picks))\b/i;
const OWN_PRODUCT_PATH=/\/(?:products?|features?|solutions?|services?|pricing|plans|shop|store|apps?|integrations?|templates?)(?:\/|$)/i;
// Link text that only appears where spam was injected into a hacked page.
const SPAM_ANCHOR=/\b(?:viagra|cialis|levitra|online casino|casino online|slots? online|online slots?|judi|togel|poker online|payday loans?|replica (?:watches|bags)|essay writing service|buy (?:followers|likes))\b/i;
const clip=(t,n)=>t.length<=n?t:t.slice(0,n).replace(/\s+\S*$/,'');
/**
 * Is this a list or roundup with entries from several outside companies (skill steps 1-2)? `ownOnly`: every entry is
 * the publisher's own product (a vendor ranking itself), which never adds a third party. `items`: outside sites named in the content.
 */
export function listShape(html,url,title=''){
  const content=contentHtml(html),host=hostOf(url),label=host.split('.')[0];
  const site=String(metaContent(html,'og:site_name')||'').toLowerCase().trim();
  const items=new Set(outboundCandidates(html,url,{max:200}).map(o=>hostOf(o.url))).size;
  const heads=blocks(content,{names:['h2','h3'],pair:false}).map(b=>stripTags(b.inner)).filter(Boolean);
  const numbered=heads.filter(h=>/^\s*(?:#\s*)?\d{1,3}\s*[.):\-–—]\s*\S/.test(h)).length;
  const branded=heads.filter(h=>{const t=h.toLowerCase();return (label.length>=4&&t.includes(label))||(site.length>=4&&t.includes(site))}).length;
  const ownLinks=new Set(links(content,url).filter(l=>{const h=hostOf(l.url);if(!h||!(sameSite(h,host)||sameSite(host,h)))return false;try{return OWN_PRODUCT_PATH.test(new URL(l.url).pathname)}catch{return false}}).map(l=>normUrl(l.url))).size;
  const list=LIST_TITLE.test(title)&&(numbered>=3||items>=5);
  // other_section: the heading of the section where additions naturally go ("Other notable tools"), or null.
  return {list,items,numbered,ownOnly:list&&items<=1&&(branded>=3||ownLinks>=3),other_section:clip(heads.find(h=>OTHER_SECTION.test(h))||'',120)||null};
}
/**
 * Up to 600 characters of the page's own words where it matches what we pitch: the text after the matched section
 * heading, else the sentences where the wanted words cluster. Gives the pitch writer the exact place an edit could go.
 */
export function fitExcerpt(html,heading,want=[]){
  if(heading){
    for(const b of blocks(html,{names:['h2','h3'],pair:false})){
      if(stripTags(b.inner)!==heading)continue;
      // The section runs to the next heading of its level or above (an h3 subsection ends at the next h3).
      const rest=html.slice(b.end,b.end+20000),end=rest.search(b.name==='h3'?/<h[1-3]\b/i:/<h[12]\b/i);
      const t=stripTags(replaceBlocks(end>=0?rest.slice(0,end):rest,{names:['script','style','noscript','form','aside','nav'],after:'name'}));
      if(t.length>=40)return clip(t,600);break;
    }
  }
  const w=new Set(want),parts=mainText(html).split(/(?<=[.!?])\s+/).slice(0,400);
  let best=-1,bestN=0;parts.forEach((x,i)=>{const n=tokens(x).filter(t=>w.has(t)).length;if(n>bestN){best=i;bestN=n}});
  return best<0?null:clip(parts.slice(best).join(' '),600);
}

const isPersonLd=x=>!!x&&typeof x==='object'&&[].concat(x['@type']||[]).some(t=>/^(?:https?:\/\/schema\.org\/)?Person$/i.test(String(t)));
/**
 * Whether a name is the site itself, not a person: a JSON-LD publisher that is not a Person, or og:site_name when the name
 * reads as an organisation ("Runner Weekly"). A personal blog is named after its blogger (og:site_name "Jane Doe", publisher
 * Person "Jane Doe"), and that blogger is the author to greet and the named-author contact.
 */
export function siteOwnName(name,html,ld=jsonLd(html)){
  const n=String(name||'').trim().toLowerCase();if(!n)return false;
  if(ld.flatMap(x=>[].concat(x.publisher||[])).some(x=>!isPersonLd(x)&&String(typeof x==='string'?x:x?.name||'').trim().toLowerCase()===n))return true;
  return String(metaContent(html,'og:site_name')||'').trim().toLowerCase()===n&&!greetName(name);
}
const ARTICLE_LD=/^(?:https?:\/\/schema\.org\/)?(?:\w*Article|BlogPosting|LiveBlogPosting|Report|WebPage|\w+Page)$/i;
/**
 * The article's author when it is a person, or null: a JSON-LD author typed Person (or untyped), read like a byline (cleanByline),
 * and not the site's own name. An Organization author ("Runner Weekly") is never greeted as "Hi Runner".
 */
export function pageAuthor(html,ld=jsonLd(html)){
  // Only the article's own node is read (the first article-typed one with an author, else the first with an author, as before):
  // a Review's reviewer or a related post's writer is not who wrote this page, and must not become the greeting or the named-author contact.
  const node=ld.find(x=>x.author&&[].concat(x['@type']||[]).some(t=>ARTICLE_LD.test(String(t))))||ld.find(x=>x.author);
  for(const a of [].concat(node?.author||[])){
    if(a&&typeof a==='object'&&[].concat(a['@type']||[]).length&&!isPersonLd(a))continue;
    const name=cleanByline(typeof a==='string'?a:a?.name);
    if(name&&!siteOwnName(name,html,ld))return name;
  }
  return null;
}
/** The first link from the article's own content (contentHtml: no nav, footer, sidebar or comments) to one of `competitors`, or null. */
export function competitorCited(html,url,competitors=[]){
  if(!competitors.length)return null;const host=hostOf(url);
  for(const l of links(contentHtml(html),url)){const h=hostOf(l.url);if(!h||sameSite(h,host)||sameSite(host,h))continue;
    const c=competitors.find(d=>sameSite(h,d));if(c)return {url:l.url,host:h,anchor:String(l.anchor||'').replace(/\s+/g,' ').trim().slice(0,120)}}
  return null;
}
export function qualifyPage(url,html,{asset,site,ourDomains,provenLinker=false,competitors=[]}){
  const title=tagText(html,'title')[0]||'',h1=tagText(html,'h1')[0]||'',h2=tagText(html,'h2').slice(0,30);
  const text=mainText(html);
  const outs=links(html,url),host=hostOf(url);
  const ext=new Set();let linksToUs=null;
  for(const l of outs){const h=hostOf(l.url);if(!h||sameSite(h,host))continue;ext.add(rootDomain(h));
    if(!linksToUs&&ourDomains.some(d=>sameSite(h,d)))linksToUs=l}
  // Where our link sits (W2-A BL-1): in the article content, or only in the page's furniture (nav, sidebar, footer, blogroll).
  // The content link is the one recorded when there is one.
  if(linksToUs){const inContent=links(contentHtml(html),url).find(l=>{const h=hostOf(l.url);return !!h&&ourDomains.some(d=>sameSite(h,d))});
    linksToUs=inContent?{...inContent,placement:'content'}:{...linksToUs,placement:'boilerplate'}}
  const pageTerms=new Set(tokens(`${title} ${h1} ${h2.join(' ')} ${text.slice(0,20000)}`));
  const want=[...new Set(tokens(`${site.topic} ${keyPhrase(asset.h1||asset.title,4)}`))];
  const matched=want.filter(w=>pageTerms.has(w));
  const relevance=want.length?matched.length/want.length:0;
  const resource=RESOURCE.test(`${title} ${h1} ${new URL(url).pathname.replace(/[-_/]/g,' ')}`);
  const ld=jsonLd(html);
  const ecommerce=ld.some(x=>/^(Product|Offer|AggregateOffer)$/.test(String(x['@type'])))||/add to cart|add-to-cart|woocommerce-cart/i.test(html.slice(0,200000));
  const words=text.split(/\s+/).length;
  // The linking spot is one of the article's own headings (h2/h3 of its content): never a sidebar, widget, comment or newsletter heading.
  const heads=blocks(contentHtml(html),{names:['h2','h3'],pair:false}).map(b=>stripTags(b.inner)).filter(h=>usableSection(h)).slice(0,40);
  const fitSection=heads.map(h=>({h,n:tokens(h).filter(w=>want.includes(w)).length})).sort((a,b)=>b.n-a.n)[0];
  const year=Math.max(0,...[...text.matchAll(/\b(20[12]\d)\b/g)].map(m=>Number(m[1])).filter(y=>y<=new Date().getUTCFullYear()));
  const shape=listShape(html,url,`${title} ${h1}`),list=shape.list&&!shape.ownOnly&&shape.items>=4;
  const compromised=outs.filter(l=>SPAM_ANCHOR.test(l.anchor)).length>=2;
  // A content link to a competitor (any source, v8 ACQ-CG-1): the same proven-linker evidence the paid link gap gives, counted once.
  const competitor=competitorCited(html,url,competitors);if(competitor)provenLinker=true;
  // A page that already links to a competing resource from its content has shown it adds links like ours;
  // a list naming several outside sites exists to name more of them.
  let score=Math.round(relevance*55+Math.min(20,ext.size*1.2)+(resource?15:0)+(provenLinker?12:0)+(fitSection?.n?5:0)+(year>=new Date().getUTCFullYear()-1?5:0)+(list?5:0));
  const reasons=[];
  if(ecommerce){score=0;reasons.push('Store/product page')}
  if(compromised){score=0;reasons.push('Page looks compromised (injected spam links)')}
  if(shape.ownOnly){score=Math.min(score,30);reasons.push('List of the publisher\'s own products only')}
  if(words<250){score=Math.min(score,30);reasons.push('Thin page')}
  if(ext.size<3){score=Math.min(score,35);reasons.push('Rarely links out')}
  if(relevance<.34)reasons.push('Weak topical match');
  return {title:title.slice(0,180),h1:h1.slice(0,180),relevance:Number(relevance.toFixed(2)),matched,external_domains:ext.size,resource_page:resource,
    score,qualified:score>=45&&relevance>=.34&&ext.size>=3&&!ecommerce&&!compromised&&!shape.ownOnly,linksToUs,fit_section:fitSection?.n?fitSection.h:null,
    fit_excerpt:fitExcerpt(html,fitSection?.n?fitSection.h:null,want),
    list_page:list?{items:shape.items,title:(h1||title).slice(0,180),...(shape.other_section?{other_section:shape.other_section}:{})}:null,
    author:pageAuthor(html,ld),competitor,
    excerpt:text.slice(0,1800),reasons,last_year_mentioned:year||null};
}

/**
 * Does this publisher sell what we would be asking for? By 2026-12-04 nearly every reply to 209 pitches was a price ($50 to $265
 * for a link, a rate card, "I charge for links"): the pages were on sites that publish sponsored posts, sell guest posts or run a
 * paid submission directory. Autopilot never pays, so those publishers are dead ends and are not pitched. Read from the page's own
 * links and text, never guessed: a link to a sponsored-post, guest-post, write-for-us, link-insertion or media-kit page, a
 * "submit your tool/site/startup" listing link, or a sentence that offers paid placements. A plain "Advertise" link (display ads)
 * is not enough on its own. Returns the reason, or null.
 */
const SELL_PATH=/\/(?:write[-_]?for[-_]?us|guest[-_]?post(?:s|ing)?(?:[-_]guidelines)?|submit[-_](?:a[-_])?guest[-_]?post|sponsored[-_]?(?:posts?|content)|(?:category|tag)\/(?:sponsored|collaborat(?:ive|ion)s?|contributed|partnered|paid)(?:[-_](?:posts?|content|articles?))?|sponsor(?:ship)?s?|link[-_]?insertions?|paid[-_]?(?:posts?|reviews?|placements?)|advertis(?:e|ing)[-_]with[-_]us)(?:[/.?#]|$)/i;
const SELL_ANCHOR=/^(?:write for us|guest post(?:s|ing)?(?: guidelines)?|submit (?:a |your )?guest post|sponsored posts?|sponsored content|sponsor(?:ship)?s?|link insertions?|paid (?:posts?|reviews?|placements?))$/i;
const SUBMIT_ANCHOR=/^(?:submit|add|list|promote) (?:your |a |an |my )?(?:ai )?(?:tool|tools|site|website|startup|product|app|listing|business|software)$/i;
const SELL_TEXT=/\b(?:we (?:accept|offer|publish|sell) (?:paid |sponsored )(?:guest )?(?:posts?|articles?|links?|content|placements?)|sponsored posts? (?:start|cost|are|is) |(?:guest post|sponsored post|link insertion)s? (?:price|pricing|rates?|fees?|costs?)\b|price (?:for|per) (?:a )?(?:guest post|sponsored post|link insertion|backlink)|buy (?:a )?(?:guest post|backlinks?|link insertions?)|(?:collaborative|contributed) post\b|this (?:is a |post is |article is )(?:a )?(?:sponsored|paid) (?:post|article)\b)/i;
export function placementSeller(html,url){
  const host=hostOf(url);let ad=false;
  for(const l of links(html,url)){
    if(!sameSite(hostOf(l.url),rootDomain(host)))continue;
    const a=String(l.anchor||'').replace(/\s+/g,' ').trim();let path='';try{path=new URL(l.url).pathname}catch{}
    if(SUBMIT_ANCHOR.test(a))return 'Directory with its own (often paid) submission process';
    if(SELL_ANCHOR.test(a)||SELL_PATH.test(path))return 'Sells placements (sponsored or guest posts)';
    if(/^(?:advertis(?:e|ing)(?: with us| here)?|media kit)$/i.test(a)||/\/(?:advertis(?:e|ing)|media[-_]?kit)(?:[/.?#]|$)/i.test(path))ad=true;
  }
  const text=stripTags(replaceBlocks(html,{names:['script','style'],after:'name',ws:false})).slice(0,60000);
  if(SELL_TEXT.test(text))return 'Sells placements (sponsored or guest posts)';
  return ad&&/\b(?:sponsored|guest) posts?\b/i.test(text)?'Sells placements (sponsored or guest posts)':null;
}
// A company's site names its sales motion in its own navigation: these button and link texts are never an independent blog's.
const VENDOR_ANCHOR=/^(?:(?:book|request|get|schedule|see|watch) (?:a |your |my )?(?:free |live )?demo|talk to (?:sales|an expert|us)|contact sales|start (?:your |a |my )?free trial|free trial|try (?:it )?(?:for )?free|get started(?: for)? free|start for free|sign up free|log ?in|sign in|customer login|pricing|plans(?: (?:&|and) pricing)?)$/i;
/** Find the best contact on the publisher's site within a few fetches. */
/**
 * What kind of site is this? Software vendors and local service businesses rarely
 * link to a third-party resource (and are often competitors), so they're skipped.
 */
export function siteKind(html){
  const text=stripTags(replaceBlocks(html,{names:['script','style'],after:'name',ws:false})).slice(0,40000);
  const types=jsonLd(html).flatMap(x=>[].concat(x['@type']||[])).map(String);
  if(types.some(t=>/LocalBusiness|ProfessionalService|HomeAndConstructionBusiness|PestControl|Plumber|Electrician|Contractor|HVACBusiness|Dentist|LegalService|AutoRepair|MedicalBusiness/.test(t))||
    /\bfree (inspection|estimate|quote)\b|\bcall (us )?(now|today)\b|\bservice areas?\b|\bschedule (an? )?(appointment|service|inspection)\b|\blicensed (and|&) insured\b/i.test(text))return 'local_business';
  const nav=links(html,'https://site.invalid/'),pricing=nav.some(l=>/\/pricing\b|\/plans\b/i.test(l.url)||/^pricing$/i.test(l.anchor));
  if(pricing&&/\b(start (your |a )?free trial|sign up (for )?free|get started (for )?free|book a demo|request a demo|try (it )?(for )?free|start for free)\b/i.test(text))return 'software_vendor';
  // A demo or sales button in the navigation (no pricing page needed: enterprise vendors hide prices), or two other product
  // buttons (login + free trial, pricing + login): a product company, whose blog links to its own product, not to ours.
  const vendor=new Set(nav.map(l=>String(l.anchor||'').replace(/\s+/g,' ').trim().toLowerCase()).filter(a=>VENDOR_ANCHOR.test(a)));
  if([...vendor].some(a=>/demo|sales/.test(a))||vendor.size>=3||(vendor.size>=2&&[...vendor].some(a=>/^(?:pricing|plans)/.test(a))))return 'software_vendor';
  return 'publisher';
}

/** Pages where a site publishes how to reach it. Impressum/imprint/kontakt: German-language sites must list an address there. */
const CONTACT_LINK=/contact|about|write-for-us|contribute|work-with-me|get-in-touch|say-hello|impressum|imprint|kontakt|masthead|editorial-team|our-team|meet-the-team|guest-post|submit-(?:a-)?(?:tip|story|post)/i;
/**
 * A form a reader can use to write to the site. Blog comment, reply, review, search, login and newsletter forms do not count,
 * nor do sales-intake forms (budget, start date, company size): they are not a route for an editorial suggestion.
 */
export function contactForm(html){
  for(const b of blocks(html,{names:['form']})){
    const tag=b.attrs,body=b.inner.slice(0,8000);
    if(!/<textarea\b/i.test(body))continue;
    if(/comment|respond|reply|review|search|subscribe|newsletter|login|sign-?in|sign-?up|register/i.test(tag))continue;
    if(/<textarea\b[^>]*(?:name|id)\s*=\s*["']?(?:comment|reply)/i.test(body)||/name\s*=\s*["']comment_(?:post_ID|parent)["']/i.test(body))continue;
    if(/<(?:input|select)\b[^>]*name\s*=\s*["']?[\w\[\]-]*(?:budget|start[_-]?date|timeline|company[_-]?size|project[_-]?type)/i.test(body))continue;
    return true;
  }
  return false;
}
const FREEMAIL_HOST=/^(?:gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|proton(?:mail)?|aol|gmx|zoho)\./;
const EDITORIAL_LOCAL=/^(?:editor|editorial|editors|content|write|writers|contribute|submissions?|outreach|blog|news|tips|webmaster)\b/;
/**
 * Why discovery read an address the send gate holds, by its shape only (public counts measure what a parser change could
 * still unlock; nothing here makes an address usable): 'freemail' (a webmail address), 'obfuscated' (found only written out,
 * "name (at) site (dot) com"), 'generic_inbox_unrecognised_page' (hello@/info@... on a page that is not its contact or about
 * page), 'personal_name' (a person's name), or 'other'.
 */
export function heldShape(h,domain=''){
  const [local='',d='']=String(h?.email||'').toLowerCase().split('@');
  if(FREEMAIL_HOST.test(rootDomain(d)))return 'freemail';
  if(h?.via==='written_out')return 'obfuscated';
  if(GENERIC_INBOX.test(local))return pageKind(h?.source||'')==='contact'&&rootDomain(d)===rootDomain(domain)?'other':'generic_inbox_unrecognised_page';
  if(/^[a-z]+(?:[._-][a-z]+)?$/.test(local)&&!EDITORIAL_LOCAL.test(local))return 'personal_name';
  return 'other';
}
/**
 * The address is chosen by the send gate's own rules (recipient-policy.mjs), so a prospect is 'ready' only with an address that
 * can pass it. Addresses that discovery reads but the gate would hold are reported as `held_email` (with its `held_shape`, see
 * heldShape) and never make a prospect ready.
 */
export async function findContact(pageUrl,pageHtml,{fetchImpl=fetch,author=''}={}){
  const origin=new URL(pageUrl).origin,domain=hostOf(pageUrl);
  const candidates=new Map(),held=new Map();let form=null,kind='publisher';
  const take=(html,url,source)=>{
    for(const c of extractEditorialCandidates(html,url,{domain,author:author||'',source:pageKind(url)}))if(!(candidates.get(c.email)?.rank>=c.rank))candidates.set(c.email,{email:c.email,rank:c.rank,role:c.role,source:url});
    for(const {email:e,via} of findEmails(html,{domain})){const r=rankEmail(e,domain,{source,author});if(r>=0&&!(held.get(e)?.rank>=r))held.set(e,{email:e,rank:r,source:url,via})}
    if(!form&&source!=='other'&&contactForm(html))form=url};
  take(pageHtml,pageUrl,'page');
  // The homepage is always fetched: it tells us what kind of site this is.
  const home=await fetchPage(origin+'/',{fetchImpl,timeout:9000,maxBytes:300000});
  if(home.status===200&&home.body){kind=siteKind(home.body);take(home.body,home.url,'other')}
  if(kind==='local_business')return {email:null,email_source:null,alternates:[],contact_form:null,site_kind:kind};
  // Contact pages the site itself links to (article first, then the homepage menu/footer) beat guessed paths;
  // indie blogs mostly use /contact-me, /about-me or /work-with-me rather than /contact-us.
  const contactLinks=(html,base)=>html?links(html,base).filter(l=>sameSite(hostOf(l.url),domain)&&CONTACT_LINK.test(l.url+' '+l.anchor)&&!/advertis|sponsor|media-kit|partner|privacy|terms|cookie|affiliate-disclosure/i.test(l.url)).map(l=>l.url):[];
  // The article's author page first: a blogger's own address is the best one for a pitch about their article.
  const authorPage=links(pageHtml,pageUrl).find(l=>sameSite(hostOf(l.url),domain)&&/\/(?:author|authors|team|staff|writers?|contributors?)\/[^/?#]+\/?$/i.test(l.url))?.url;
  const linked=[...(authorPage?[authorPage]:[]),...contactLinks(pageHtml,pageUrl).slice(0,3),...(home.status===200?contactLinks(home.body,home.url).slice(0,4):[])];
  const paths=[...new Set([...linked,origin+'/contact',origin+'/contact-us',origin+'/contact-me',origin+'/about',origin+'/about-us',origin+'/about-me',origin+'/work-with-me',origin+'/write-for-us',origin+'/impressum'].map(u=>normUrl(u)).filter(Boolean))].slice(0,9);
  for(const p of paths){
    const best=Math.max(-1,...[...candidates.values()].map(c=>c.rank));if(best>=85)break; // an editorial inbox or the named author
    const res=await fetchPage(p,{fetchImpl,timeout:9000,maxBytes:250000});
    if(res.status===200&&res.body)take(res.body,res.url,'contact');
  }
  const ranked=[...candidates.values()].sort((a,b)=>b.rank-a.rank);
  // Owner rule: a general inbox is a last resort, never offered while an editorial or named-author address exists.
  const usable=ranked.some(c=>c.role!=='contact_page_inbox')?ranked.filter(c=>c.role!=='contact_page_inbox'):ranked;
  const hold=usable.length?null:[...held.values()].sort((a,b)=>b.rank-a.rank)[0];
  return {email:usable[0]?.email||null,email_rank:usable[0]?.rank??null,email_source:usable[0]?.source||null,alternates:usable.slice(1,3).map(x=>x.email),contact_form:form,site_kind:kind,
    ...(hold?{held_email:hold.email,held_source:hold.source,held_shape:heldShape(hold,domain)}:{})};
}
/** Status of a qualified prospect from its contact lookup: an address the gate would hold is recorded, never queued. */
export function contactStatus(c){return c.email?'ready':c.held_email?'contact_unverifiable':c.contact_form?'contact_form':'no_contact'}
/** Fields a contact lookup writes on a prospect. A held address is kept (sealed vault only) so a later parser version can re-screen it. */
export function contactFields(c,at=NOW()){
  const {held_email,held_source,held_shape,...rest}=c;
  return c.email||!held_email?rest:{...rest,email:held_email,email_source:held_source,reason:'No verifiable editorial inbox (only_non_editorial_inbox_published)',
    contact_quality:{status:'held',reason:'no_published_editorial_contact',detail:'only_non_editorial_inbox_published',checked_at:at,via:'discovery',...(held_shape?{shape:held_shape}:{})},screen_v:PARSER_VERSION};
}

/* ---------- Second look at qualified pages that had no usable address ---------- */
/**
 * Bumped when contact discovery learns to read more (v2: schema.org email, author page, impressum/team pages; v3: /contacts/,
 * /contact-form/, /contact-page/, /contact-info/ and /say-hello/ pages, and addresses written out as "name (at) site (dot) com").
 */
export const CONTACT_VERSION=3;
/**
 * More than half of all qualified pages end as "contact form only" or "no contact" and were never looked at
 * again. They get one more look whenever contact discovery improves, and otherwise every 60 days (sites add
 * contact pages). This only ever promotes a prospect to ready: nothing is rejected or demoted here, and the
 * address still has to pass the same inbox rules and mailbox verification before anything is sent.
 */
export async function recontact({state,fetchImpl=fetch,deadline=Infinity,max=60,log=()=>{}}){
  const stats={checked:0,found:0,unreachable:0,waiting:0};
  const all=Object.values(state.prospects||{}).filter(p=>(p.status==='contact_form'||p.status==='no_contact')&&p.page_url&&((p.contact_v||1)<CONTACT_VERSION||ageDays(p.contact_checked_at||p.found_at)>60))
    .sort((a,b)=>(b.score||0)-(a.score||0));
  const due=all.slice(0,max);stats.waiting=all.length-due.length;
  await pool(due,4,async p=>{
    if(Date.now()>deadline){stats.waiting++;return}
    const res=await fetchPage(p.page_url,{fetchImpl,timeout:12000,maxBytes:500000});
    p.contact_v=CONTACT_VERSION;p.contact_checked_at=NOW();stats.checked++;
    if(res.status!==200||!res.body){stats.unreachable++;return}
    const c=await findContact(p.page_url,res.body,{fetchImpl,author:p.author});
    if(c.site_kind!=='publisher')return;
    if(!c.email){if(c.contact_form&&p.status==='no_contact'){p.contact_form=c.contact_form;p.status='contact_form'}return} // a held address never promotes
    Object.assign(p,{email:c.email,email_rank:c.email_rank,email_source:c.email_source,alternates:c.alternates,contact_form:c.contact_form||p.contact_form||null,site_kind:c.site_kind,status:'ready',recontacted_at:NOW()});
    stats.found++;
  });
  if(due.length)log(`second look: ${stats.checked} qualified pages without an address re-checked, ${stats.found} now have one (${stats.unreachable} unreachable, ${stats.waiting} waiting for a later cycle)`);
  return stats;
}

/* ---------- Link neighbourhood: sites that pages we already qualified link to (free, no search API) ---------- */
const NEIGHBOR_SOURCE=new Set(['ready','drafted','sent','followed_up','replied','positive','won','already_linked','contact_form','no_contact','contact_unverifiable']);
const NOT_A_PAGE=/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp4|mp3|docx?|xlsx?|pptx?)$/i;
/**
 * On-topic pages that link out a lot (resource lists, roundups, guides) were chosen by a human editor in the
 * niche. The sites they recommend are the next prospects, found with plain page fetches: no paid lookup.
 * Each source page is mined once every `everyDays`; at most `perSite` per site per cycle so every site advances.
 */
export function neighborSources(state,sites,{max=12,perSite=2,everyDays=90}={}){
  const ok=new Set(sites.map(s=>s.domain)),taken=new Map(),out=[];
  const all=Object.values(state.prospects||{}).filter(p=>NEIGHBOR_SOURCE.has(p.status)&&ok.has(p.site)&&p.page_url&&(p.external_domains||0)>=5&&ageDays(p.mined_at)>everyDays)
    .sort((a,b)=>(b.resource_page?1:0)-(a.resource_page?1:0)||(b.external_domains||0)-(a.external_domains||0)||(b.score||0)-(a.score||0));
  for(const p of all){const n=taken.get(p.site)||0;if(n>=perSite)continue;taken.set(p.site,n+1);out.push(p);if(out.length>=max)break}
  return out;
}

/* ---------- Competitor link gap: pages that already link to a competing resource from their content ---------- */
const CONTENT_LOCATIONS=new Set(['article','main','section','details','']);
/**
 * Competitor targets due for mining: configured competitors first, then domains that keep ranking in
 * this site's own topic searches. Large link profiles are paged (offset) across runs.
 * An automatic target is never a publisher we know as one (R4P-1): a prospect of any status (its domain, a parent or a
 * subdomain of it), a publisher we contacted, suppressed or the owner skipped. Publishers are not competitors.
 */
/** Domains that keep ranking for a site's own topic searches (top 6), never a platform, one of our sites or a known publisher (R4P-1). */
function autoCompetitors(s,sites,state,{serpHostMin=2,publisher}={}){
  return Object.entries(state.serp_hosts?.[s.domain]||{})
    .filter(([h,n])=>n>=serpHostMin&&!BLOCKED.test(h)&&!GOVERNMENT.test(h)&&!ACADEMIC.test(h)&&!JUNK_HOST.test(h)&&!sites.some(x=>sameSite(h,x.domain))&&!publisher(h))
    .sort((a,b)=>b[1]-a[1]).slice(0,6).map(([h])=>h);
}
const publisherTest=state=>{const publishers=[...new Set(Object.values(state.prospects||{}).map(p=>rootDomain(String(p?.domain||''))).filter(Boolean))];
  return h=>publishers.some(d=>sameSite(h,d)||sameSite(d,h))||wasContacted(state,h)||isSuppressed(state,'',h)||ownerSkippedDomain(state,h)};
/**
 * The competitors a page may already cite (v8 ACQ-CG-1, free): the site's configured competitors, then the same automatic targets
 * the link gap mines. Read from state only; no lookup.
 */
export function siteCompetitors(site,sites,state,{serpHostMin=2,publisher=publisherTest(state)}={}){
  return [...new Set([...(site.competitors||[]).map(d=>rootDomain(String(d||'').trim())).filter(Boolean),...autoCompetitors(site,sites,state,{serpHostMin,publisher})])];
}
/** `ledger`: 'linkgap' (a competitor's best links) or 'deadgap' (only its links to dead pages, which need a replacement). */
export function linkGapTargets(sites,state,{max=1,serpHostMin=2,ledger='linkgap'}={}){
  state[ledger]??={};
  const out=[],publisher=publisherTest(state);
  for(const s of sites){
    const auto=autoCompetitors(s,sites,state,{serpHostMin,publisher});
    for(const t of [...new Set([...(s.competitors||[]),...auto])]){
      const g=state[ledger][`${s.domain}|${t}`];
      const more=g&&g.offset<g.total&&ageDays(g.at)<=90;
      if(!g||(more&&ageDays(g.at)>7)||ageDays(g.at)>90)out.push({site:s,target:t,offset:more?g.offset:0,configured:(s.competitors||[]).includes(t)?1:0,last:g?.at||''});
    }
  }
  out.sort((a,b)=>String(a.last).localeCompare(String(b.last))||b.configured-a.configured);
  const per=new Set(),pick=[];
  for(const j of out){if(per.has(j.site.domain))continue;per.add(j.site.domain);pick.push(j);if(pick.length>=max)break}
  return pick;
}
// Words too broad to prove two pages share a subject (beyond the site's own topic words).
const GENERIC=new Set('plant plants care guide guides tips home house indoor easy simple online tool tools calculator free help learn learning practice beginner beginners basics step steps list ideas info information resource resources article blog'.split(' '));
/**
 * Which promoted page answers what the competitor link was about, and how strongly.
 * 'specific': the link context and the page share a specific subject word plus one more word (e.g. "snake plant" + "watering").
 * 'topic': only the site topic matches; offered only for hub pages and tools, and pitched as an extra resource, never "same topic".
 */
export function pairAsset(link,assets,site){
  const ctx=new Set(tokens(`${link.title} ${link.anchor} ${link.text_pre} ${link.text_post} ${(()=>{try{return new URL(link.url_to).pathname.replace(/[-_/.]/g,' ')}catch{return ''}})()}`));
  const topic=new Set(tokens(site.topic));
  let best=null,bestN=0;
  for(const a of assets){if(a.site!==site.domain)continue;
    const want=new Set([...tokens(keyPhrase(a.h1||a.title,6)),...(a.terms||[]).filter(t=>!t.includes(' ')).slice(0,15)]);
    const hit=[...want].filter(w=>ctx.has(w)),specific=hit.filter(w=>!topic.has(w)&&!GENERIC.has(w));
    const n=specific.length?hit.length+specific.length:0;
    if(specific.length&&hit.length>=2&&n>bestN){best=a;bestN=n}}
  if(best)return {asset:best,match:'specific'};
  const hub=assets.find(a=>a.site===site.domain&&(a.type==='interactive_tool'||a.type==='reference'));
  return hub&&[...topic].some(w=>ctx.has(w))?{asset:hub,match:'topic'}:null;
}

/* ---------- Rejections that expire: a page can improve and a server can recover; what a publisher is rarely changes ---------- */
/** Days until a rejected publisher may be evaluated again, by kind. Publisher-level rejections never expire. */
export const REJECTION_TTL_DAYS={page:30,transient:14};
/** {kind:'page'|'transient'|'publisher', code} for a rejection reason (codes only, no prospect data). */
/**
 * A page that names itself an old edition ("Great Health Resolutions to Live By in 2018", "Best Running Apps (2021)"): its editor
 * moved on, so a suggestion to add a link to it reads as mass mail. Only the title or main heading counts, only when it names an
 * edition (in/for/updated <year>, a year in brackets or after a colon, "the <year> guide", not "Excel 2019 Guide"), only from OLD_EDITION_YEARS back, and
 * never when it also names a newer year. Returns the reason, or null.
 */
export const OLD_EDITION_YEARS=3;
const EDITION=/(?:\b(?:in|for|from|updated?|edition)\s+(?:early\s+|late\s+|mid[- ])?|[([]\s*|[:|\u2013\u2014-]\s+)(20[0-2]\d)(?=\s*(?:$|[)\].,:;!?|\u2013\u2014-]|edition|update))|(?:^|,\s+|\b(?:the|our|your)\s+)(20[0-2]\d)\s+(?:edition|guide|round-?up|review|trends?|update|list|buyer'?s guide)\b/gi;
export function oldEdition(title,h1='',now=new Date()){
  const y=now.getUTCFullYear();let named=0;
  for(const t of [title,h1].map(x=>String(x||'').replace(/&#8211;|&ndash;/g,'-').trim())){
    if([...t.matchAll(/\b(20\d\d)\b/g)].some(m=>Number(m[1])>y-OLD_EDITION_YEARS&&Number(m[1])<=y+1))return null;
    for(const m of t.matchAll(EDITION))named=Math.max(named,Number(m[1]||m[2]))}
  return named&&named<=y-OLD_EDITION_YEARS?`Old edition of a page (its title says ${named})`:null;
}
export function rejectionKind(reason){
  const r=String(reason||'');
  const http=r.match(/^HTTP (\S+)/);
  if(http){const v=http[1];
    if(/^5\d\d$/.test(v))return {kind:'transient',code:'http_5xx'};
    if(v==='429')return {kind:'transient',code:'http_429'};
    if(/^(?:0|timeout|network|too_many_redirects|redirect_without_location|undefined)$/.test(v))return {kind:'transient',code:v==='timeout'?'timeout':'fetch_error'};
    return {kind:'page',code:/^\d{3}$/.test(v)?`http_${v[0]}xx`:'unsafe_url'}}
  for(const [re,code] of [[/Software vendor/i,'vendor'],[/Local service business/i,'local_business'],[/not in English/i,'language'],[/site-info page/i,'site_info'],
    [/University site/i,'academic'],[/Very large brand|Almost no search traffic/i,'traffic'],[/Sells placements|asks for payment/i,'sells_placements'],[/submission process/i,'directory']])if(re.test(r))return {kind:'publisher',code};
  for(const [re,code] of [[/compromised/i,'compromised'],[/own products/i,'own_products_list'],[/Store\/product page/i,'store_page'],[/Brand not actually mentioned/i,'not_mentioned'],
    [/Thin page/i,'thin'],[/Rarely links out/i,'rare_links'],[/Weak topical match/i,'weak_match'],[/Low fit score/i,'low_fit'],[/Old edition/i,'old_edition']])if(re.test(r))return {kind:'page',code};
  return {kind:'page',code:'other'};
}
export function noteRejection(state,p,at=NOW()){(state.domain_rejections??={})[`${p.site}|${p.domain}`]={at,...rejectionKind(p.reason)}}
/**
 * Page-level (30 d) and transient (14 d) rejections expire: the publisher may be evaluated again when a discovery source
 * finds it. Publisher-level rejections never expire, and contacted or suppressed publishers always stay blocked.
 * Works from state.domain_rejections (rejected prospect records themselves are pruned after a week).
 */
export function expireRejections(state,now=Date.now()){
  let n=0;
  for(const [key,r] of Object.entries(state.domain_rejections||{})){
    const ttl=REJECTION_TTL_DAYS[r?.kind];if(!ttl)continue;
    const at=Date.parse(r.at);if(Number.isFinite(at)&&(now-at)/DAY<=ttl)continue;
    const domain=key.slice(key.indexOf('|')+1),id=state.domains?.[key],p=id?state.prospects?.[id]:null;
    delete state.domain_rejections[key];
    if(wasContacted(state,domain)||isSuppressed(state,'',domain)||(p&&p.status!=='rejected'))continue;
    // The published "prospects evaluated" count is cumulative: the expired key was still evaluated once (run.mjs funnel).
    if(state.domains?.[key]){delete state.domains[key];state.evaluated_expired=(Number(state.evaluated_expired)||0)+1}n++;
  }
  return n;
}
/** One-off: rejections recorded before expiry existed (from the rejected records still kept) get an entry, so they can expire too. */
export function backfillRejections(state){
  state.migrations??={};if(state.migrations.rejection_expiry_v1)return 0;
  let n=0;
  for(const p of Object.values(state.prospects||{})){const key=`${p.site}|${p.domain}`;
    if(p.status==='rejected'&&p.site&&p.domain&&state.domains?.[key]===p.id&&!state.domain_rejections?.[key]){noteRejection(state,p,p.found_at||NOW());n++}}
  state.migrations.rejection_expiry_v1=NOW();return n;
}

/* ---------- Free sources: a recommended site's own resource page, and pages our own articles cite ---------- */
const RESOURCE_PATH=/\/(?:(?:[a-z0-9]+-){0,3}(?:resources?|links)|useful-(?:resources|sites)|recommended(?:-[a-z]+)?|tools|toolkit|reading-list|further-reading|blogroll|favou?rite-(?:blogs|sites|tools)|best-of)(?:\.html?)?\/?$/i;
const RESOURCE_ANCHOR=/^(?:resources?|useful (?:links|resources|sites)|links|recommended(?: reading| tools| resources| sites)?|tools|toolkit|reading list|further reading|blogroll)$/i;
/**
 * A site recommended by a page we qualified is often linked by its homepage or one article, neither of which is where an editor
 * adds resources. Its own resource/links page is: the one its pages link to, else the best match in its sitemap.
 * At most `maxFetches` (2) extra page fetches; returns the fetched page or null.
 */
export async function probeResourcePage(url,html,{fetchImpl=fetch,domain,terms=[],maxFetches=2}={}){
  let fetches=0;const want=new Set(terms),here=normUrl(url);
  const get=async(u,accept)=>{if(fetches>=maxFetches)return null;fetches++;const r=await fetchPage(u,{fetchImpl,timeout:10000,maxBytes:accept?1_000_000:500000,...(accept?{accept}:{})});
    return r.status===200&&r.body&&sameSite(hostOf(r.url),domain)?r:null};
  const path=u=>{try{return new URL(u).pathname}catch{return ''}};
  const linked=links(html,url).filter(l=>sameSite(hostOf(l.url),domain)&&normUrl(l.url)!==here&&(RESOURCE_PATH.test(path(l.url))||RESOURCE_ANCHOR.test(l.anchor.trim())));
  if(linked.length)return get(linked[0].url);
  let origin='';try{origin=new URL(url).origin}catch{return null}
  const map=await get(origin+'/sitemap.xml','application/xml,text/xml');
  if(!map||!/<urlset\b/i.test(map.body))return null;
  const best=[...map.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].slice(0,5000).map(m=>m[1].replace(/&amp;/g,'&'))
    .filter(u=>sameSite(hostOf(u),domain)&&RESOURCE_PATH.test(path(u))&&normUrl(u)!==here)
    .map(u=>({u,n:tokens(path(u).replace(/[-_/.]/g,' ')).filter(w=>want.has(w)).length})).sort((a,b)=>b.n-a.n)[0];
  return best?get(best.u):null;
}
/** Days before a domain our own pages cite is offered again as a candidate (v8 ACQ-CI-1). */
export const CITED_EVERY_DAYS=90;
/**
 * Our own pages' outbound editorial links (crawl external_links: content links only, no social or shop links), for every site.
 * Each cited domain is offered at most once per CITED_EVERY_DAYS (state.queries `${site}|cited:${domain}`, set when discovery
 * admits it). `bootstrap`: the site has sent nothing and has nothing ready (these were its first prospects, and still are).
 */
export function citedCandidates(state,sites,crawl,{pitchList=()=>[]}={}){
  const out=[];
  for(const site of sites){
    const mine=Object.values(state.prospects||{}).filter(p=>p.site===site.domain);
    const bootstrap=!mine.some(p=>p.status==='ready'||(p.history||[]).some(h=>h.type==='initial'&&h.mode!=='draft'));
    const list=pitchList(site.domain);if(!list.length)continue; // nothing worth pitching for this site yet
    const seen=new Set();
    for(const pg of (crawl||[]).find(c=>c.site===site.domain)?.pages||[]){
      if(pg.status!==200)continue;const our=pg.final_url||pg.url;
      for(const l of pg.external_links||[]){const d=hostOf(l.url);if(!d||seen.has(d))continue;seen.add(d);
        if(ageDays(state.queries?.[`${site.domain}|cited:${d}`])<=CITED_EVERY_DAYS)continue;
        out.push({site,domain:d,url:l.url,anchor:l.anchor||'',our_url:our,asset:list.find(a=>normUrl(a.url)===normUrl(our))||list[0],bootstrap})}
    }
  }
  return out;
}

/**
 * Run discovery for the chosen assets. Mutates `state.prospects` / `state.domains`.
 * Returns counters for the run report.
 */
export async function discoverProspects({assets,sites,state,dfs,fetchImpl=fetch,resolveHost,perAsset=2,maxNewPerRun=60,maxQueries=24,serpDepth=50,linkGapCalls=1,deadGapCalls=0,pairPool=null,neighborPages=12,hnQueries=8,smallwebFeeds=SMALLWEB_LIMITS.feeds,altSearch=null,primarySearch=null,crawl=null,citedPerSite=6,citedReopen=3,deepdivePublishers=DEEPDIVE.publishers,deepdiveFetches=DEEPDIVE.fetches,heldSites=[],deadline=Infinity,log=()=>{}}){
  state.prospects??={};state.domains??={};state.queries??={};
  // Page-level and transient rejections expire, so a recovered server or an improved page can be evaluated again.
  const backfilled=backfillRejections(state),expired=expireRejections(state);
  const ourDomains=sites.map(s=>s.domain),competitors=new Set(sites.flatMap(s=>s.competitors||[]).map(d=>rootDomain(String(d||'').trim())).filter(Boolean));
  // A competitor's subdomain (blog.rival.com) is the competitor, like every other admission rule (own site, owner skip).
  const isCompetitor=domain=>{const d=rootDomain(domain);if(competitors.has(d))return true;for(const c of competitors)if(sameSite(d,c))return true;return false};
  const bySite=new Map(sites.map(s=>[s.domain,s]));
  // Our brand as people write it, from our own homepage's record in this cycle's crawl (no fetch): searched and matched (ACQ-UM-1).
  if(crawl)cacheBrandNames(state,sites,crawl);
  // Competitors a page may already cite from its content (configured ones plus the link gap's automatic targets), per site.
  let pubTest=null;const compBy=new Map(),compFor=site=>{if(!compBy.has(site.domain))compBy.set(site.domain,siteCompetitors(site,sites,state,{publisher:pubTest??=publisherTest(state)}));return compBy.get(site.domain)};
  // Brand-mention searches go first: editors who already mention us convert best. Paid lookups (mentions, link gap) skip the
  // sites the owner paused from the dashboard: a paused site sends nothing, so its prospects would only wait (HN and the
  // deep-dive skip them too).
  const heldSet=new Set((heldSites||[]).map(d=>String(d||'').toLowerCase()).filter(Boolean));
  const live=sites.filter(s=>!Object.hasOwn(state.paused_sites||{},s.domain)&&!heldSet.has(s.domain));
  const mentions=mentionJobs(live,state,{everyDays:7})
    .sort((a,b)=>ageDays(state.mentions_at[b.site.domain])-ageDays(state.mentions_at[a.site.domain])).map(m=>({query:m.query,footprint:'mention',kind:'mention',
    asset:{site:m.site.domain,url:`https://${m.site.domain}/`,title:m.brand,type:'brand'}}));
  const jobs=[...mentions,...pickQueries(assets,sites,state,{perAsset})];
  // A query Webclaw refused twice is never sent to it again: DataForSEO or Brave run it when they can (notPrimary).
  for(const j of jobs)if((state.search_refused?.[`${j.asset.site}|${j.query}`]||0)>=2)j.notPrimary=true;
  // with_email: new prospects whose address passes the send gate's rules (ready to verify), not merely any address found.
  // paid_queries / paid_new_domains: the DataForSEO searches that returned a result and the new sites they admitted, the only
  // evidence the paid-search breaker reads (recordDiscovery); Webclaw's and Brave's are counted apart.
  const stats={queries:0,paid_queries:0,paid_new_domains:0,mention_queries:0,serp_results:0,serp_filtered:{},candidates:0,qualified:0,mentions:0,already_linked:0,rejected:0,with_email:0,held_address:0,contact_form:0,broken_links:0,
    rejections_expired:expired,...(backfilled?{rejections_backfilled:backfilled}:{})};
  // Per source (counts only, published): candidates, qualified and with_email. with_email above stays the total.
  const row=()=>({candidates:0,qualified:0,with_email:0});
  stats.sources={neighbour:row(),cited:row(),deepdive:{publishers:0,sitemaps:0,pages_checked:0,...row()},hn:{queries:0,hits:0,errors:0,timeouts:0,...row()},smallweb:{feeds:0,feeds_read:0,posts:0,errors:0,timeouts:0,...row()},search:row(),linkgap:row()};
  const src=kind=>stats.sources[{neighbor:'neighbour',resource:'search',mention:'search'}[kind]||kind||'search']??=row(),dd=stats.sources.deepdive;
  // The watchdog pauses paid searches that keep finding nothing; link gap and the free sources continue.
  const paidSerpPaused=Date.parse(state.paid_serp_paused_until||'')>Date.now();if(paidSerpPaused)stats.paid_serp_paused=true;
  const pitchList=d=>(pairPool||assets).filter(a=>a.site===d);
  const slim=a=>({site:a.site,url:a.url,title:a.title,h1:a.h1,type:a.type,terms:(a.terms||[]).slice(0,30)});
  // Free sources (neighbours, our citations) carry a placeholder pairing until the page is read.
  const pickAfterFetch=(c,res,site)=>{const list=pitchList(c.site);if(!list.length)return c.asset;
    const pick=bestPitchAsset({title:tagText(res.body,'title')[0]||'',excerpt:`${tagText(res.body,'h1')[0]||''} ${tagText(res.body,'h2').slice(0,12).join(' ')} ${mainText(res.body).slice(0,1200)}`,page_url:res.url},list,site);
    // Without a specific match, the placeholder stays when it is pitchable (our citing page, or the recommending page's pairing).
    return pick&&(pick.match==='specific'||!list.some(a=>a.url===c.asset.url))?slim(pick.asset):c.asset};
  // Words of every page this site could pitch: a recommended link is worth a fetch only if it shares one of them.
  const termCache=new Map(),siteTerms=(site,asset)=>{const k=site.domain+'|'+(asset?.url||'');if(!termCache.has(k))termCache.set(k,[...new Set([...assetTerms(asset,site),...pitchList(site.domain).flatMap(a=>assetTerms(a,site))])]);return termCache.get(k)};
  // Paid search results are never thrown away: candidates a previous run could not qualify in time come first.
  // A deep-dive candidate's publisher was evaluated before (a page-level rejection): it stays admissible while that holds.
  const fresh=(state.candidate_queue||[]).filter(c=>ageDays(c.queued_at)<14&&bySite.has(c.site)&&
    (c.kind==='deepdive'?reopenable(state,c.site,c.domain)&&!state.suppression?.[c.domain]&&!wasContacted(state,c.domain)&&!ownerSkippedDomain(state,c.domain):!knownDomain(state,c.site,c.domain)));
  stats.from_queue=fresh.length;state.candidate_queue=[];
  const later=[]; // admitted this cycle but beyond its room: queued for the next one
  state.serp_hosts??={};state.unresolved??={};
  for(const [d,t] of Object.entries(state.unresolved))if(ageDays(t)>30)delete state.unresolved[d];
  /**
   * Shared admission rules for every discovery source; returns false (and counts why) when a result is dropped.
   * `reopen` (deep-dive only): a publisher already evaluated for this site passes while its verdict is a page-level rejection.
   */
  const platform=domain=>BLOCKED.test(domain)||JUNK_HOST.test(domain)||GOVERNMENT.test(domain)||ACADEMIC.test(domain)||ourDomains.some(d=>sameSite(domain,d))||isCompetitor(domain);
  const admit=(site,domain,path,drop,{reopen=false}={})=>{
    if(!domain){drop('no_domain');return false}
    if(BLOCKED.test(domain)||JUNK_HOST.test(domain)){drop('platform_or_giant');return false}
    if(GOVERNMENT.test(domain)||ACADEMIC.test(domain)){drop('gov_or_edu');return false}
    if(ourDomains.some(d=>sameSite(domain,d))){drop('own_site');return false}
    if(isCompetitor(domain)){drop('competitor');return false}
    if(UGC.test(path)){drop('forum_or_ugc');return false}
    if(state.domains?.[`${site.domain}|${domain}`]&&!(reopen&&reopenable(state,site.domain,domain))){drop('already_evaluated');return false}
    if(state.suppression?.[domain]||wasContacted(state,domain)){drop('contacted_or_suppressed');return false}
    if(ownerSkipped(state,domain)){drop('owner_skipped');return false}
    if(state.unresolved[domain]){drop('page_unresolvable_recently');return false}
    if(fresh.some(f=>f.domain===domain&&f.site===site.domain)){drop('duplicate_this_run');return false}
    return true;
  };
  const dropBy=k=>{stats.filtered??={};stats.filtered[k]=(stats.filtered[k]||0)+1};
  // ---- Competitor link gap first: one Backlinks call yields up to 200 proven in-niche linkers (≈$0.03). ----
  stats.linkgap_calls=0;stats.linkgap_candidates=0;stats.deadgap_calls=0;stats.deadgap_candidates=0;
  const canGap=typeof dfs.backlinks==='function'&&fresh.length<150;
  const gapJobs=canGap&&linkGapCalls>0?linkGapTargets(live,state,{max:linkGapCalls}):[];
  // Dead-link gap: only the competitor's links whose target page is broken. Each one is a page that already linked to the
  // subject and now points at nothing: the dead link is verified on the live page before it is pitched (broken_link).
  const deadJobs=canGap&&deadGapCalls>0?linkGapTargets(live,state,{max:deadGapCalls,ledger:'deadgap'}):[];
  // No competitor profile due: the link gap's reserved share of today's budget goes back to the other lookups (dataforseo.mjs RESERVE).
  if(!gapJobs.length&&!deadJobs.length)dfs.release?.('backlinks');
  const mine=async(job,dead)=>{
    const ledger=dead?'deadgap':'linkgap',kind=dead?'deadgap':'linkgap';
    const r=await dfs.backlinks(job.target,{offset:job.offset,...(dead?{dead:true}:{})});
    if(!r){stats[`${kind}_failed`]=(stats[`${kind}_failed`]||0)+1;return}
    stats[`${kind}_calls`]++;
    state[ledger][`${job.site.domain}|${job.target}`]={at:NOW(),offset:job.offset+r.items.length,total:r.total};
    state.queries[`${job.site.domain}|${kind}:${job.target}:${job.offset}`]=NOW();
    const before=fresh.length;
    for(const l of r.items){
      const domain=rootDomain(l.domain_from||hostOf(l.url_from));let path='';
      try{path=new URL(l.url_from).pathname}catch{dropBy('bad_url');continue}
      if(!CONTENT_LOCATIONS.has(l.location)){dropBy('sitewide_or_sidebar_link');continue}
      if(l.spam!=null&&l.spam>30){dropBy('spam_score');continue}
      if(l.external_links!=null&&l.external_links<3){dropBy('rarely_links_out');continue}
      if(!admit(job.site,domain,path,dropBy))continue;
      const pair=pairAsset(l,pairPool||assets,job.site);if(!pair){dropBy('off_topic_link');continue}
      const asset=pair.asset;
      fresh.push({site:job.site.domain,domain,url:normUrl(l.url_from),serp_title:l.title,query:`${kind}:${job.target}`,footprint:dead?'dead_link_gap':'link_gap',kind:'linkgap',rank:null,
        asset:{site:asset.site,url:asset.url,title:asset.title,h1:asset.h1,type:asset.type,terms:(asset.terms||[]).slice(0,30)},
        authority:{domain_rank:l.domain_rank??null,page_rank:l.page_rank??null},
        competitor_link:{url:l.url_to,host:hostOf(l.url_to),anchor:String(l.anchor||'').slice(0,120),context:`${l.text_pre} … ${l.text_post}`.replace(/\s+/g,' ').trim().slice(0,300),dead:dead||!!l.broken_to,match:pair.match,asset_url:asset.url}});
    }
    stats[`${kind}_candidates`]+=fresh.length-before;
    // Counts only (the log is public): never the competitor's host, which for an automatic target could be any site (R4P-1).
    log(`${dead?'dead-link gap':'link gap'}: 1 competitor ${dead?'dead-link':'link'} profile mined for ${job.site.domain} (${job.configured?'a configured competitor':'an automatic target'}): ${r.items.length} referring pages from offset ${job.offset}/${r.total}, ${fresh.length-before} new candidates`);
  };
  for(const job of gapJobs){if(Date.now()>=deadline||!dfs.canSpend('backlinks'))break;await mine(job,false)}
  for(const job of deadJobs){if(Date.now()>=deadline||!dfs.canSpend('backlinks'))break;await mine(job,true)}
  // ---- Our own citations (free, no fetch): the editorial pages our own articles link to become candidates, for every site (v8
  // ACQ-CI-1): `citedPerSite` a cycle for a site that has sent nothing yet (its first prospects), `citedReopen` for one that has.
  // A cited domain is offered once per 90 days. They pass admission, qualification and verification like any other. ----
  stats.cited_candidates=0;
  if(crawl&&citedPerSite>0&&fresh.length<maxNewPerRun*2){
    const taken=new Map();
    for(const c of citedCandidates(state,sites,crawl,{pitchList})){
      const n=taken.get(c.site.domain)||0;if(n>=(c.bootstrap?citedPerSite:Math.min(citedPerSite,citedReopen))||fresh.length>=maxNewPerRun*2)continue;
      let path='';try{path=new URL(c.url).pathname}catch{continue}
      if(NOT_A_PAGE.test(path)){dropBy('not_a_page');continue}
      if(!admit(c.site,c.domain,path,dropBy))continue;
      // A re-opened candidate (the site already sends) is qualified unsized, like a page other free sources find: the re-opened
      // source never adds DataForSEO spend (etv null skips the traffic lookup). A first-prospects site is sized as before.
      fresh.push({site:c.site.domain,domain:c.domain,url:normUrl(c.url),serp_title:c.anchor,query:`cited:${c.domain}`,footprint:'cited_by_us',kind:'cited',rank:null,asset:slim(c.asset),cited_by_us:{our_url:c.our_url},...(c.bootstrap?{}:{etv:null})});
      state.queries[`${c.site.domain}|cited:${c.domain}`]=NOW();taken.set(c.site.domain,n+1);stats.cited_candidates++;
    }
    if(stats.cited_candidates)log(`our own citations (free): ${stats.cited_candidates} pages our articles link to, for ${taken.size} sites`);
  }
  // ---- Link neighbourhood (free): the sites that already-qualified pages recommend. Runs after the paid
  // sources so it only fills the room they leave, and keeps prospecting alive when no search credit is left. ----
  stats.neighbor_pages=0;stats.neighbor_candidates=0;
  if(neighborPages>0&&fresh.length<maxNewPerRun*2&&Date.now()<deadline){
    const assetBy=new Map([...(pairPool||[]),...assets].map(a=>[a.url,a]));
    const sources=neighborSources(state,sites,{max:neighborPages});
    const pages=await pool(sources,6,async p=>Date.now()>deadline?null:{p,res:await fetchPage(p.page_url,{fetchImpl,timeout:10000,maxBytes:500000})});
    for(const x of pages){
      if(!x||x.error)continue;const {p,res}=x;p.mined_at=NOW();
      if(res.status!==200||!res.body)continue;
      stats.neighbor_pages++;
      const site=bySite.get(p.site),a=assetBy.get(p.asset_url)||{site:p.site,url:p.asset_url,title:p.asset_title||''};
      const asset={site:p.site,url:a.url,title:a.title,h1:a.h1,type:a.type,terms:(a.terms||[]).slice(0,30)};
      const before=fresh.length;let taken=0;
      // Most on-topic links first (anchor and URL words that match what this site's pitchable pages cover); at most 8 per
      // source page, and a link sharing no word with them is not worth a fetch. The asset is chosen once the page is read.
      for(const l of outboundCandidates(res.body,res.url,{terms:siteTerms(site,asset),ourDomains,max:40})){
        if(taken>=8||fresh.length>=maxNewPerRun*2)break;
        if(!l.relevance){dropBy('zero_relevance');continue}
        const domain=hostOf(l.url);let path='';try{path=new URL(l.url).pathname}catch{continue}
        if(NOT_A_PAGE.test(path)){dropBy('not_a_page');continue}
        // Already evaluated with a page-level rejection: another niche editor recommends this publisher, so its sitemap is searched first.
        if(!admit(site,domain,path,k=>{dropBy(k);if(k==='already_evaluated'&&queueDeepDive(state,site.domain,domain))dd.queued=(dd.queued||0)+1}))continue;
        fresh.push({site:site.domain,domain,url:normUrl(l.url),serp_title:l.anchor,query:`neighbor:${p.domain}`,footprint:'neighbor',kind:'neighbor',rank:null,asset});taken++;
      }
      state.queries[`${site.domain}|neighbor:${p.domain}`]=NOW();
      stats.neighbor_candidates+=fresh.length-before;
    }
    if(stats.neighbor_pages)log(`link neighbourhood (free): ${stats.neighbor_pages} qualified pages mined, ${stats.neighbor_candidates} recommended sites to evaluate`);
  }
  // ---- Publisher deep-dive (free): publishers rejected for the page a source happened to find get their sitemap's best page
  // checked (deepdive.mjs). Bounded per cycle (15 publishers, 60 requests, a quarter of the time left); never sized by a paid lookup. ----
  if(deepdivePublishers>0&&deepdiveFetches>0&&fresh.length<maxNewPerRun*2&&Date.now()<deadline){
    const until=Number.isFinite(deadline)?Date.now()+Math.max(0,deadline-Date.now())*0.25:Infinity;
    const r=await deepDive({state,sites,pitchList,fetchImpl,deadline:until,publishers:Math.min(deepdivePublishers,maxNewPerRun*2-fresh.length),fetches:deepdiveFetches,
      blocked:(s,d)=>platform(d)||!!state.unresolved[d],pathOk:p=>!UGC.test(p)&&!NOT_A_PAGE.test(p),skip:new Set(fresh.map(f=>f.domain))});
    Object.assign(dd,r.stats);
    for(const c of r.candidates){let path='';try{path=new URL(c.url).pathname}catch{continue}
      if(admit(bySite.get(c.site),c.domain,path,dropBy,{reopen:true}))fresh.push(c)}
  }
  // ---- Hacker News search (free, Algolia's public API, no key; see hn.mjs): stories about what each site's pitchable pages cover.
  // Its own counts (searches, stories, failures) join sources.hn; candidates, qualified and with_email come from the shared tally below.
  // Sites paused from the dashboard spend none of the 8 searches (their search rotation waits for them). ----
  if(hnQueries>0&&fresh.length<maxNewPerRun*2&&Date.now()<deadline){
    // At most half a cycle's new candidates wait in the queue, and none when this cycle already started from a long queue, so
    // HN's leftovers never crowd out the other sources next cycle.
    const hn=await hnCandidates({state,sites,assets:(pairPool||assets).filter(a=>!Object.hasOwn(state.paused_sites||{},a.site)),fetchImpl,admit:(s,d,p)=>admit(s,d,p,dropBy),queued:fresh,maxQueries:hnQueries,maxCandidates:maxNewPerRun*2-fresh.length,
      maxOverflow:stats.from_queue>maxNewPerRun/2?0:Math.floor(maxNewPerRun/2),deadline:Math.min(deadline,Date.now()+HN_LIMITS.budgetMs)});
    // Usable stories beyond the room wait in the queue for the next cycle (after this cycle's own deferrals).
    fresh.push(...hn.candidates);later.push(...(hn.overflow||[]));const {candidates,qualified,with_email,...rest}=hn.stats;Object.assign(src('hn'),rest);
  }
  // ---- Small web (free, Kagi's public list of personal blogs; see smallweb.mjs): recent posts about what our pitchable pages cover,
  // from the next slice of about 46,000 blog feeds. Hobby bloggers rarely answer with a price. Paused sites take no candidates. ----
  if(smallwebFeeds>0&&fresh.length<maxNewPerRun*2&&Date.now()<deadline){
    const sw=await smallwebCandidates({state,sites,assets:(pairPool||assets).filter(a=>!Object.hasOwn(state.paused_sites||{},a.site)),fetchImpl,admit:(s,d,p)=>admit(s,d,p,dropBy),
      maxFeeds:smallwebFeeds,maxCandidates:Math.min(SMALLWEB_LIMITS.candidates,maxNewPerRun*2-fresh.length),deadline:Math.min(deadline,Date.now()+SMALLWEB_LIMITS.budgetMs)});
    fresh.push(...sw.candidates);const {candidates,qualified,with_email,...rest}=sw.stats;Object.assign(src('smallweb'),rest);
  }
  // Searches get at most 40% of the time left, so their results can still be qualified in this run.
  const serpUntil=Number.isFinite(deadline)?Date.now()+Math.max(0,deadline-Date.now())*0.4:Infinity;
  const take=(job,results,paid=false)=>{
    const site=bySite.get(job.asset.site);
    state.queries[`${site.domain}|${job.query}`]=NOW();stats.queries++;stats.serp_results+=results.length;if(paid)stats.paid_queries++;
    if(state.search_refused)delete state.search_refused[`${site.domain}|${job.query}`];
    if(job.kind==='mention'){state.mentions_at[site.domain]=NOW();stats.mention_queries++}
    const asset={site:job.asset.site,url:job.asset.url,title:job.asset.title,h1:job.asset.h1,type:job.asset.type,terms:(job.asset.terms||[]).slice(0,30)};
    const before=fresh.length;state.fp_novelty??={};
    const drop=k=>{
      dropBy(k);
      stats.serp_filtered[k]=(stats.serp_filtered[k]||0)+1;
    };
    const hosts=state.serp_hosts[site.domain]??={};
    for(const r of results){
      const domain=rootDomain(r.domain||hostOf(r.url));
      // Every dropped result is counted by reason, so a stalled pipeline shows exactly where (published, no URLs).
      // Wrapped Google results have no URL yet: their path comes from the breadcrumb and the page is resolved before qualifying.
      let path='';
      if(r.url){try{path=new URL(r.url).pathname}catch{drop('bad_url');continue}}else path='/'+(r.crumb?.segments||[]).join('/')+'/';
      // Domains that keep ranking for this site's own topic are its real competitors: their backlinks get mined.
      if(job.kind!=='mention'&&domain&&!BLOCKED.test(domain)&&!ourDomains.some(d=>sameSite(domain,d))&&Object.keys(hosts).length<400)hosts[domain]=(hosts[domain]||0)+1;
      if(!admit(site,domain,path,drop))continue;
      fresh.push({site:site.domain,domain,url:r.url?normUrl(r.url):null,goto:r.goto||null,crumb:r.crumb||null,serp_title:r.title,query:job.query,footprint:job.footprint,kind:job.kind||'resource',rank:r.rank,asset});
    }
    // Novelty learning: how many never-seen sites each search pattern still finds (old data halves over time).
    const nv=state.fp_novelty[job.footprint]??={q:0,n:0};if(nv.q>=40){nv.q/=2;nv.n/=2}nv.q++;nv.n+=Math.min(1,(fresh.length-before)/3);
    stats.new_domains=(stats.new_domains||0)+(fresh.length-before);if(paid)stats.paid_new_domains+=fresh.length-before;
  };
  // A query Webclaw refused (HTTP 400/413/422: this request, not the account) goes back to this cycle's list for DataForSEO or
  // Brave; Webclaw tries it once more in a later cycle, and after its second refusal never again (notPrimary). It is marked
  // searched only when a provider ran it (take(), which also clears the count), so a query nobody ran never goes on cooldown.
  const refusedOnce=job=>{const key=`${job.asset.site}|${job.query}`,r=state.search_refused??={};stats.refused_queries=(stats.refused_queries||0)+1;
    r[key]=(r[key]||0)+1;
    for(const k of Object.keys(r).slice(0,-200))delete r[k]};
  // Live SERPs take ~10 s each: run them 4 at a time (never more than the spend cap allows).
  for(let i=0;i<jobs.length;){
    // A full candidate list stops topic searches, never the (fortnightly, highest-converting) brand-mention searches.
    if(Date.now()>=serpUntil||Date.now()>=deadline||stats.queries>=maxQueries||(fresh.length>=maxNewPerRun*2&&jobs[i].kind!=='mention'))break;
    // Webclaw (prepaid plan credits, real result links) serves searches while it has budget, also during the DataForSEO pause;
    // DataForSEO serves only the batches Webclaw cannot, within its caps; Brave is the last fallback. A query Webclaw refused
    // (notPrimary) skips it, and waits for a later cycle when no other provider can run it now.
    const primaryOk=!!primarySearch?.canSearch?.(),skipPrimary=!!jobs[i].notPrimary;
    const viaPrimary=primaryOk&&!skipPrimary;
    const viaAlt=!viaPrimary&&(paidSerpPaused||!dfs.canSpend('serp'))&&!!altSearch?.canSearch?.();
    const n=Math.min(4,maxQueries-stats.queries,jobs.length-i,viaPrimary?primarySearch.remaining():viaAlt?altSearch.remaining():paidSerpPaused?0:dfs.affordable?dfs.affordable('serp'):(dfs.canSpend('serp')?1:0));
    if(n<=0){if(skipPrimary){i++;continue}break}
    // One provider a batch: Webclaw's batch stops at a query it refused; another provider's takes only such queries while
    // Webclaw still has budget for the rest.
    let len=0;while(len<n&&(viaPrimary?!jobs[i+len].notPrimary:!primaryOk||jobs[i+len].notPrimary))len++;
    const batch=jobs.slice(i,i+len);i+=len;
    const via=viaPrimary?primarySearch:viaAlt?altSearch:dfs,sent0=via!==dfs&&typeof via.calls==='number'?via.calls:NaN;
    const results=await Promise.all(batch.map(j=>via.serp(j.query,{depth:serpDepth,...marketOf(bySite.get(j.asset.site))})));
    // Webclaw and Brave send one request at a time: once one stops (an error, a 429, its budget), the rest of the batch returns
    // null without a request. When the provider can no longer search, every search of the batch it did not answer (never sent,
    // or sent and failed, the one that stopped it included) goes back to the list for the next provider in this cycle, as
    // before Webclaw, instead of counting as failed; otherwise one job (the brand mention, first in the list) would be given
    // up every cycle a dead key or a used-up plan stops Webclaw on its first request. A refused query goes back flagged so
    // Webclaw never gets it again this cycle. A stopped provider never searches again in the cycle, so the loop moves on.
    const stopped=via.calls-sent0>=0&&!via.canSearch(),back=[];
    // Counted like `queries`: searches that returned a result.
    const served=results.filter(r=>r!==null).length;
    if(viaPrimary)stats.webclaw_queries=(stats.webclaw_queries||0)+served;
    if(viaAlt)stats.fallback_queries=(stats.fallback_queries||0)+served;
    batch.forEach((job,k)=>{if(results[k]!==null)take(job,results[k],via===dfs);
      else if(via.refused?.has?.(job.query)){refusedOnce(job);back.push({...job,notPrimary:true})}
      else if(stopped)back.push(job);
      else stats.failed_queries=(stats.failed_queries||0)+1}); // provider error: retried next run
    if(back.length)jobs.splice(i,0,...back);
  }
  // One cheap request sizes every new candidate domain; drop giants and dead sites before fetching anything.
  // Audience is sized in the site's own market: a UK publisher has little US traffic and must not be dropped for it.
  // While the watchdog pauses paid searches, the sites Webclaw or Brave found are not sized by a paid DataForSEO lookup either:
  // they are qualified unsized, like a page a free source finds, so the pause never adds DataForSEO spend.
  const byMarket=new Map(),searched=f=>f.kind==='resource'||f.kind==='mention';
  for(const f of fresh)if(!('etv' in f)&&!(paidSerpPaused&&searched(f))){const m=marketOf(bySite.get(f.site)),k=`${m.location}|${m.language}`;(byMarket.get(k)??byMarket.set(k,{m,domains:new Set()}).get(k)).domains.add(f.domain)}
  let traffic=null;
  for(const {m,domains} of byMarket.values()){
    if(!dfs.canSpend('traffic'))break;
    const t=await dfs.domainTraffic([...domains],m);if(t)traffic={...(traffic||{}),...t};
  }
  if(traffic)for(let i=fresh.length-1;i>=0;i--){
    if('etv' in fresh[i])continue;
    const why=trafficVerdict(traffic[fresh[i].domain],fresh[i].kind);
    if(why){const f=fresh[i],id=hashId(`${f.site}|${f.url}`);state.prospects[id]={id,site:f.site,domain:f.domain,page_url:f.url,asset_url:f.asset.url,asset_title:f.asset.title,query:f.query,found_at:NOW(),history:[],status:'rejected',reason:why,etv:traffic[f.domain],qv:QUALIFY_VERSION};
      state.domains[`${f.site}|${f.domain}`]=id;noteRejection(state,state.prospects[id]);stats.rejected++;fresh.splice(i,1)}
    else fresh[i].etv=traffic[fresh[i].domain]??null;
  }
  // Per source, a candidate is counted once: in the cycle that first admits it (taken from the saved queue it carries queued_at).
  stats.candidates=fresh.length;for(const f of [...fresh,...later])if(!f.queued_at)src(f.kind).candidates++;
  const checked=await pool(fresh.slice(0,maxNewPerRun*2),6,async c=>{
    if(Date.now()>deadline)return {deferred:c};
    let url=c.url,res=null;
    if(!url){
      const diag={},found=await resolveWrapped({...c,title:c.serp_title},{fetchImpl,diag}).catch(()=>null);
      if(!found){state.unresolved[c.domain]=NOW();const why=c.goto?`redirect_${diag.goto||'error'}`:'no_redirect';(stats.unresolved_why??={})[why]=(stats.unresolved_why[why]||0)+1;return {unresolved:c}}
      url=found.url;res=found.page||null;stats.resolved=(stats.resolved||0)+1;(stats.resolved_via??={})[found.via]=(stats.resolved_via[found.via]||0)+1;
    }
    const site=bySite.get(c.site),mention=c.kind==='mention',deep=c.kind==='deepdive',free=c.kind==='neighbor'||c.kind==='cited'||c.kind==='smallweb'||deep;
    // A deep-dive page and every redirect it follows are fetched only where the publisher's robots.txt allows (INF4-2).
    const allow=deep?await deepdiveAllow(state,c.domain,{fetchImpl}):null,get=u=>fetchPage(u,{fetchImpl,timeout:12000,maxBytes:500000,allow});
    res??=await get(url);
    // Deep-dive: the publisher's second-best page is read only when the best one is unreachable or does not qualify.
    let alt=deep?c.alt||null:null;
    if(deep){dd.pages_checked++;if((res.status!==200||!res.body)&&alt){url=alt;alt=null;res=await get(url);dd.pages_checked++}}
    let asset=c.asset,q=null;
    if(res.status===200&&res.body){
      // Free sources carry a placeholder pairing: the page we pitch is chosen for what this page is actually about.
      if(free)asset=pickAfterFetch(c,res,site);
      q=qualifyPage(res.url,res.body,{asset,site,ourDomains,provenLinker:c.kind==='linkgap',competitors:mention?[]:compFor(site)});
      // A recommended site's linked page is often its homepage: its own resource page may be the one an editor adds to.
      if(free&&!q.qualified&&!q.linksToUs&&Date.now()<deadline&&(!deep||alt)){
        const second=deep?await get(alt).then(r=>{dd.pages_checked++;return r.status===200&&r.body&&sameSite(hostOf(r.url),c.domain)?r:null})
          :await probeResourcePage(res.url,res.body,{fetchImpl,domain:c.domain,terms:siteTerms(site,asset)}).catch(()=>null);
        if(second){const a2=pickAfterFetch(c,second,site),q2=qualifyPage(second.url,second.body,{asset:a2,site,ourDomains,competitors:compFor(site)});
          if(q2.qualified||q2.linksToUs){res=second;url=normUrl(second.url)||second.url;asset=a2;q=q2;if(!deep)stats.resource_pages_found=(stats.resource_pages_found||0)+1}}
      }
    }
    const id=hashId(`${c.site}|${url}`);
    const base={id,site:c.site,domain:c.domain,page_url:url,asset_url:asset.url,asset_title:asset.title,query:c.query,footprint:c.footprint,kind:c.kind,serp_rank:c.rank,etv:c.etv??null,found_at:NOW(),history:[],
      ...(c.competitor_link?{competitor_link:c.competitor_link}:{}),...(c.authority?{authority:c.authority}:{}),...(c.cited_by_us?{cited_by_us:c.cited_by_us}:{})};
    if(res.status!==200||!res.body)return {...base,status:'rejected',reason:`HTTP ${res.status||res.error}`};
    const rec={...base,page_url:normUrl(res.url)||url,title:q.title||c.serp_title,score:q.score,relevance:q.relevance,external_domains:q.external_domains,
      resource_page:q.resource_page,fit_section:q.fit_section,fit_excerpt:q.fit_excerpt,...(q.list_page?{list_page:q.list_page}:{}),author:q.author,excerpt:q.excerpt,last_year_mentioned:q.last_year_mentioned,
      // The body we read was cut at the size limit (W2-A BL-2): a link further down the page was not seen.
      ...(res.truncated?{page_truncated:true}:{})};
    // A page any free source found that already cites a competitor from its content (ACQ-CG-1): the alternative pitch, paired with
    // the page we pitch ('specific' or, for a hub page, 'topic'); without a pairing nothing is claimed.
    if(!rec.competitor_link&&q.competitor&&!mention){const pair=pairAsset({title:rec.title,anchor:q.competitor.anchor,url_to:q.competitor.url},[asset],site);
      if(pair)rec.competitor_link={...q.competitor,context:'',dead:false,match:pair.match,asset_url:asset.url}}
    if(q.linksToUs)return {...rec,status:'already_linked',reason:'Already links to us',existing_link:{url:q.linksToUs.url,anchor:q.linksToUs.anchor,rel:q.linksToUs.rel,placement:q.linksToUs.placement}};
    // A mention is relevant by definition; it only has to really name us (search engines are fuzzy).
    if(mention){if(!mentionsUs(res.body,site,{names:namesFor(site,state)}))return {...rec,status:'rejected',reason:'Brand not actually mentioned'};
      if(siteInfoPage(rec.page_url,rec.title))return {...rec,status:'rejected',reason:'Automated site-info page, not an editorial mention'};
      rec.score=Math.max(rec.score,70)}
    else if(!q.qualified)return {...rec,status:'rejected',reason:q.reasons.join('; ')||'Low fit score'};
    // A page titled for a year long gone is no longer edited (a mention of us is still worth a word).
    if(!mention){const old=oldEdition(q.title,q.h1);if(old)return {...rec,qv:QUALIFY_VERSION,status:'rejected',reason:old}}
    // A publisher that sells placements answers a link suggestion with a price: never pitched (placementSeller). A product
    // company's blog is caught here too, before any contact lookup, when the page's own navigation shows it.
    if(!mention){const sells=placementSeller(res.body,rec.page_url)||feeAskerReason(state,{domain:c.domain,html:res.body});if(sells)return {...rec,qv:QUALIFY_VERSION,status:'rejected',reason:sells};
      if(siteKind(res.body)==='software_vendor')return {...rec,qv:QUALIFY_VERSION,status:'rejected',reason:'Software vendor (competing product)'}}
    if(Date.now()>deadline)return {deferred:c};
    // Read the page the way a reader does (Mozilla Readability): what the article itself says and who wrote it.
    // A page in another language is dropped here, before any contact lookup or verification credit.
    const art=readArticle(res.body,rec.page_url);
    if(art){
      const expected=marketOf(site).language==='en'?'eng':null;
      if(expected&&art.lang!=='und'&&art.lang!==expected&&art.text.length>=600)return {...rec,qv:QUALIFY_VERSION,status:'rejected',reason:`Page is not in English (${art.lang})`};
      if(art.text.length>=400)rec.excerpt=art.text.slice(0,1800);
      if(!rec.author&&art.byline&&!siteOwnName(art.byline,res.body)){rec.author=art.byline;stats.bylines=(stats.bylines||0)+1}
    }
    // Where they mention us (AIP-8): the sentence, word for word from the article, and its section. Sealed vault only.
    if(mention){const spot=mentionSpot(res.body,site,{names:namesFor(site,state),articleText:art?.text||''});if(spot?.sentence||spot?.section)rec.mention=spot}
    const contact=await findContact(rec.page_url,res.body,{fetchImpl,author:rec.author});
    // Vendors that mention us may still link; for cold pitches they're competitors.
    if(contact.site_kind==='local_business'||(contact.site_kind==='software_vendor'&&!mention))return {...rec,qv:QUALIFY_VERSION,status:'rejected',reason:contact.site_kind==='software_vendor'?'Software vendor (competing product)':'Local service business'};
    const status=contactStatus(contact);
    // A dead link on their page that our asset replaces is the strongest reason for an editor to reply.
    let broken=null;
    // The link-gap data flags the competitor link as broken (ACQ-BL-1): confirmed with one plain fetch, it is the dead link to replace.
    // The data can be stale: only a link still in the article's content is reported as a dead link on their page.
    const cl=rec.competitor_link,onPage=cl?.dead&&cl.url&&!mention&&links(contentHtml(res.body),rec.page_url).some(l=>normUrl(l.url)===normUrl(cl.url));
    if((status==='ready'||status==='contact_form')&&onPage&&Date.now()<deadline){const r=await checkDead(cl.url,{fetchImpl,...(resolveHost?{resolveHost}:{})}).catch(()=>null);
      if(r?.dead)broken={url:cl.url,anchor:String(cl.anchor||'').slice(0,120),host:cl.host||hostOf(cl.url),reason:r.reason,status:r.status,section:linkSection(res.body,rec.page_url,normUrl(cl.url)),checked_at:NOW()}}
    if(!broken&&(status==='ready'||status==='contact_form')&&!mention&&Date.now()<deadline)broken=await findBrokenLink(res.body,rec.page_url,{terms:assetTerms(asset,site),ourDomains,fetchImpl,resolveHost,deadline}).catch(()=>null);
    return {...rec,...contactFields(contact),qv:QUALIFY_VERSION,status,broken_link:broken,broken_checked_at:NOW()};
  });
  // Anything not qualified this run (time or volume) is queued for the next one; so is a candidate whose check threw (a page
  // that broke off, say), instead of being dropped unrecorded (queue entries expire after 14 days).
  for(let i=0;i<checked.length;i++)if(checked[i]?.error&&!checked[i].id){checked[i]={deferred:fresh[i]};stats.check_errors=(stats.check_errors||0)+1}
  const deferred=[...checked.filter(x=>x?.deferred).map(x=>x.deferred),...fresh.slice(maxNewPerRun*2),...later];
  state.candidate_queue=deferred.slice(0,300).map(c=>({...c,queued_at:c.queued_at||NOW()}));stats.deferred=state.candidate_queue.length;
  for(const p of checked){
    if(p?.unresolved){stats.unresolved=(stats.unresolved||0)+1;continue}
    if(!p||p.error||p.deferred)continue;
    if(p.status==='rejected'||p.status==='already_linked'){delete p.excerpt;delete p.fit_excerpt}
    state.prospects[p.id]=p;state.domains[`${p.site}|${p.domain}`]=p.id;
    // A deep-dive page replaced the publisher's page-level rejection for this site: one prospect per publisher and site, as before.
    if(p.kind==='deepdive'&&p.status!=='rejected')delete state.domain_rejections?.[`${p.site}|${p.domain}`];
    if(p.status==='already_linked')stats.already_linked++;
    else if(p.status==='rejected'){stats.rejected++;noteRejection(state,p)}
    else{stats.qualified++;src(p.kind).qualified++;if(p.kind==='mention')stats.mentions++;if(p.status==='ready'){stats.with_email++;src(p.kind).with_email++}else if(p.status==='contact_unverifiable'){stats.held_address++;const k=p.contact_quality?.shape||'other';(stats.held_by_shape??={})[k]=(stats.held_by_shape[k]||0)+1}else if(p.contact_form)stats.contact_form++;
      if(p.broken_link)stats.broken_links++;if(p.list_page)stats.list_pages=(stats.list_pages||0)+1;if(p.cited_by_us)stats.cited_qualified=(stats.cited_qualified||0)+1;
      if(p.competitor_link?.host){const r=src(p.kind);r.competitor_cited=(r.competitor_cited||0)+1}}
  }
  if(dd.publishers||dd.candidates)log(`publisher deep-dive (free): ${dd.publishers} publishers already evaluated, ${dd.sitemaps} sitemaps read, ${dd.urls||0} URLs scored, ${dd.candidates} pages to evaluate; ${dd.pages_checked} pages checked, ${dd.qualified} qualified, ${dd.with_email} with a usable email`);
  // HN's own line (its qualified/with_email equal the shared tally above), only when it searched or had candidates.
  if(stats.sources.hn.queries||stats.sources.hn.errors||stats.sources.hn.sites_resting||stats.sources.hn.candidates)hnSettle(stats,checked,log);
  if(stats.sources.smallweb.feeds||stats.sources.smallweb.errors)smallwebSettle(stats,checked,log);
  log(`prospects: ${stats.from_queue} from the saved queue, ${stats.deferred} saved for next run; ${stats.linkgap_calls} competitor link-gap pulls (${stats.linkgap_candidates} candidates); ${stats.cited_candidates} from our own citations; ${stats.neighbor_candidates} from the link neighbourhood; ${stats.queries} queries (${stats.mention_queries} brand-mention)${paidSerpPaused?' [DataForSEO searches paused]':''}, ${stats.resolved||0} Google-wrapped results resolved, ${stats.unresolved||0} unresolvable; ${stats.candidates} candidates, ${stats.qualified} qualified (${stats.mentions} unlinked mentions), ${stats.with_email} with a usable email, ${stats.held_address} with only an address the send rules hold${stats.held_by_shape?` (${Object.entries(stats.held_by_shape).map(([k,n])=>`${k} x${n}`).join(', ')})`:''}, ${stats.broken_links} with a dead link we can replace, ${stats.already_linked} already linking; ${stats.rejections_expired} old rejections expired`);
  return stats;
}

/**
 * Re-check prospects found under older rules before anyone is emailed (again).
 * Queued ones are re-qualified (new contact or rejected); already-emailed ones
 * that fail the current rules get no follow-up.
 */
export async function requalify({state,dfs,fetchImpl=fetch,deadline=Infinity,log=()=>{}}){
  const due=Object.values(state.prospects||{}).filter(p=>(p.qv||1)<QUALIFY_VERSION&&['ready','contact_form','no_contact','sent'].includes(p.status));
  const stats={checked:0,rejected:0,no_followup:0,recontacted:0};
  if(!due.length)return stats;
  const traffic=dfs.canSpend('traffic')?await dfs.domainTraffic([...new Set(due.map(p=>p.domain))]):null;
  const fail=(p,reason)=>{if(p.status==='sent'){p.no_followup=true;p.no_followup_reason=reason;stats.no_followup++}else{p.status='rejected';p.reason=reason;stats.rejected++;if(p.site&&p.domain)noteRejection(state,p)}};
  await pool(due,4,async p=>{
    if(Date.now()>deadline)return;
    stats.checked++;p.qv=QUALIFY_VERSION;
    if(traffic){p.etv=traffic[p.domain]??null;const why=trafficVerdict(p.etv);if(why)return fail(p,why)}
    if(ACADEMIC.test(p.domain))return fail(p,'University site');
    const res=await fetchPage(p.page_url,{fetchImpl,timeout:12000,maxBytes:500000});
    if(res.status!==200||!res.body)return p.status==='sent'?null:fail(p,`HTTP ${res.status||res.error}`);
    const c=await findContact(p.page_url,res.body,{fetchImpl,author:p.author});
    if(c.site_kind!=='publisher')return fail(p,c.site_kind==='software_vendor'?'Software vendor (competing product)':'Local service business');
    if(p.status==='sent'){if(!c.email||(c.email!==p.email&&!c.alternates.includes(p.email)))fail(p,'Emailed address no longer passes inbox rules');return}
    const f=contactFields(c);Object.assign(p,{email:f.email,email_source:f.email_source,alternates:f.alternates,contact_form:f.contact_form,site_kind:f.site_kind,...(f.contact_quality?{reason:f.reason,contact_quality:f.contact_quality,screen_v:f.screen_v}:{})});
    p.status=contactStatus(c);if(c.email)stats.recontacted++;
  });
  log(`requalify: ${stats.checked} re-checked, ${stats.rejected} dropped, ${stats.no_followup} follow-ups cancelled, ${stats.recontacted} still ready`);
  return stats;
}

/**
 * Look for replaceable dead links on queued prospects found before broken-link
 * detection existed (or not re-checked for 30 days). Free: plain page fetches only.
 */
export async function enrichBrokenLinks({state,assets,sites,fetchImpl=fetch,resolveHost,max=25,deadline=Infinity,log=()=>{}}){
  const assetBy=new Map(assets.map(a=>[a.url,a])),siteBy=new Map(sites.map(s=>[s.domain,s])),ourDomains=sites.map(s=>s.domain);
  const due=Object.values(state.prospects||{}).filter(p=>['ready','contact_form'].includes(p.status)&&p.kind!=='mention'&&!(p.history||[]).some(h=>h.type==='initial')&&ageDays(p.broken_checked_at)>(p.status==='ready'&&!p.broken_link?7:30)&&!(ageDays(p.broken_retry_at)<1))
    .sort((a,b)=>(b.score||0)-(a.score||0)).slice(0,max);
  const stats={checked:0,found:0};
  await pool(due,4,async p=>{
    if(Date.now()>deadline)return;
    const site=siteBy.get(p.site),asset=assetBy.get(p.asset_url)||{url:p.asset_url,title:p.asset_title||''};
    const res=await fetchPage(p.page_url,{fetchImpl,timeout:12000,maxBytes:500000});
    stats.checked++;
    if(res.status!==200||!res.body||Date.now()>deadline){
      p.broken_retry_at=NOW();stats.deferred=(stats.deferred||0)+1;return;
    }
    delete p.broken_retry_at;p.broken_checked_at=NOW();
    p.broken_link=await findBrokenLink(res.body,p.page_url,{terms:assetTerms(asset,site),ourDomains,fetchImpl,resolveHost,deadline}).catch(()=>null);
    if(p.broken_link)stats.found++;
  });
  log(`broken links: ${stats.checked} queued pages scanned, ${stats.found} with a dead link our page can replace`);
  return stats;
}

/**
 * Promotion scoring: which owned URLs deserve links first.
 * linkability (is it worth citing?) x demand (will a link move real traffic?).
 * Demand comes from Search Console when connected, else DataForSEO page traffic.
 */
import {classifyAsset} from '../editorial-opportunity-engine.mjs';
import {clamp,ageDays,tokens,keyPhrase,normUrl} from './util.mjs';
import {SITES} from '../../functions/_lib/sites.js';
import {citationReadiness} from './citation.mjs';

const RICH_SCHEMA=/HowTo|FAQPage|Dataset|WebApplication|SoftwareApplication|Recipe|Quiz|ItemList/;

/** Relative acquisition value on a 0..100 scale. The confidence weights are policy priors, not learned probabilities. */
export function acquisitionValue(asset,{lift=1,queued=0}={}){
  const num=(x,d)=>Number.isFinite(Number(x))&&x!=null?Number(x):d;
  const quality=clamp(num(asset?.linkability,0),0,100)/100,value=clamp(num(asset?.demand_used,asset?.promotion||0),0,100)/100;
  const confidence=asset?.demand_basis==='observed_gsc'?1:asset?.demand_basis==='estimate_dataforseo'?.75:.45;
  const relative=100*quality*(.35+.65*value)*confidence*clamp(num(lift,1),.5,2)/(1+Math.max(0,num(queued,0))/10);
  return {score:Math.round(Math.min(100,relative)*100)/100,basis:'relative_value_policy_prior',confidence};
}
export function eligiblePage(p){
  if(p.status!==200||p.noindex||!p.title)return false;
  // robots.txt (read every cycle) disallows Googlebot: Google cannot crawl the page, so a link to it is wasted (AEO-3).
  if(Array.isArray(p.robots_blocked)&&p.robots_blocked.includes('googlebot'))return false;
  if(p.technical_status==='technically_eligible')return true;
  return p.technical_status==='needs_editorial_review'&&(p.words>=300||p.interactive);
}
/** ctx {topic, domain}: the site's own topic words and brand are not read as sales intent (see classifyAsset). */
export function linkability(p,{topic='',domain=''}={}){
  const kind=classifyAsset(p.final_url||p.url,p.title,{topic,domain});
  const reasons=[];
  const depth=clamp(Math.log2((p.words||0)/200+1)*8,0,22);
  const structure=clamp((p.h2_count||0)*.8+(p.tables||0)*3+(p.lists||0)*.4,0,10);
  const media=clamp((p.images||0)*.4+(p.videos||0)*2,0,5);
  const interactive=p.interactive?12:0;
  const evidence=clamp((p.authority_citations||0)*2+(p.external_domains||0)*.25,0,10);
  const schema=clamp((p.schema||[]).filter(t=>RICH_SCHEMA.test(t)).length*2,0,6);
  const age=Math.min(ageDays(p.modified),ageDays(p.lastmod));
  const fresh=age<180?6:age<365?3:age>730&&Number.isFinite(age)?-5:0;
  const thin=(p.words||0)<400&&!p.interactive?-20:0;
  if(p.interactive)reasons.push('Has an interactive tool/quiz — earns links naturally');
  if(kind.type==='methodology'||kind.type==='research_candidate')reasons.push('Original method/data — citation-worthy');
  if((p.words||0)>=2000)reasons.push(`In-depth (${p.words.toLocaleString('en-US')} words)`);
  if((p.tables||0)>=1)reasons.push(`${p.tables} data table${p.tables>1?'s':''}`);
  if((p.authority_citations||0)>=3)reasons.push(`Cites ${p.authority_citations} authoritative sources`);
  if(fresh>0)reasons.push('Recently updated');
  if(thin)reasons.push('Thin content — expand before pitching');
  const score=clamp(Math.round(kind.base*.35+depth+structure+media+interactive+evidence+schema+fresh+thin),0,100);
  return {score,type:kind.type,sensitive:kind.sensitive,reasons};
}
export function demandScore(m){
  if(!m)return null;
  if(m.source==='gsc'){
    const pos=Number(m.position||100),impr=Number(m.impressions||0),clicks=Number(m.clicks||0);
    const striking=pos>=4&&pos<=20?22:pos>20&&pos<=40?9:pos<4?5:0;
    const expectedCtr=pos<=3?.18:pos<=10?.05:.012,gap=Math.max(0,impr*expectedCtr-clicks);
    return clamp(Math.round(Math.log10(impr+1)*20+striking+Math.sqrt(gap)*1.5),0,100);
  }
  const etv=Number(m.etv||0),kw=Number(m.keywords||0),striking=Number(m.striking||0);
  return clamp(Math.round(Math.log10(etv+1)*24+Math.log10(kw+1)*14+Math.min(18,striking*3)),0,100);
}

/**
 * Demand assumed for a page with no demand data: the lower quartile of the measured pages (15..45), else 30.
 * Pages missing from the demand sources mostly have little search traffic, so an unmeasured page no longer outranks
 * an identical measured page; a measured page with real demand now beats it.
 */
export function demandPrior(values){
  const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return v.length>=5?clamp(Math.round(v[Math.floor((v.length-1)/4)]),15,45):30;
}
const SITE_TOPICS=new Map(SITES.map(s=>[s.domain,s.topic||'']));
/** Where a page's demand number comes from (AEO-7/GA-5): Search Console (observed), DataForSEO (an estimate) or the imputed prior. */
export const DEMAND_BASES=['observed_gsc','estimate_dataforseo','imputed_prior'];
const day=v=>/^\d{4}-\d\d-\d\d/.test(String(v||''))?String(v).slice(0,10):null;
/** Counts of ranked pages by demand basis (records ranked before the label existed are 'unlabelled'). */
export function demandBasisCounts(ranked){
  const c=Object.fromEntries(DEMAND_BASES.map(k=>[k,0]));
  for(const a of ranked||[])if(DEMAND_BASES.includes(a?.demand_basis))c[a.demand_basis]++;else c.unlabelled=(c.unlabelled||0)+1;
  return c;
}
/**
 * Rank every page in the portfolio. Returns sorted assets with reasons and internal-link stats. topics: Map(domain -> topic).
 * Each asset says what its numbers rest on: demand_basis/demand_used/demand_as_of (observed, estimate or imputed; the ranking
 * itself is unchanged), citation (heuristic readiness, display only, null before the page was refetched) and monetization
 * (affiliate/sponsored link counts observed in the page, null before the page was refetched).
 */
export function rankPortfolio(crawl,{demand={},maxPerSite=25,topics=SITE_TOPICS}={}){
  const out=[];
  const prior=demandPrior(Object.values(demand||{}).map(demandScore));
  for(const site of crawl){
    const pages=site.pages.filter(p=>p.status===200);
    const inlinks=new Map();
    for(const p of pages)for(const l of p.internal_links||[])inlinks.set(l,(inlinks.get(l)||0)+1);
    for(const p of pages){
      if(!eligiblePage(p))continue;
      const link=linkability(p,{topic:topics.get(site.site)||'',domain:site.site});
      if(link.type==='invalid')continue;
      // Homepages are normally navigation, but on a tool site the homepage IS the tool: keep it when it is a configured flagship.
      if(link.type==='navigation'){
        if(!p.configured||(p.final_url||p.url).replace(/^https?:\/\/[^/]+/,'').replace(/\/$/,'')!=='')continue;
        link.type=p.interactive?'interactive_tool':'reference';link.score=Math.max(link.score,78);
      }
      const m=demand[p.url]||demand[p.final_url];
      const dem=demandScore(m);
      const internal=Math.max(inlinks.get(p.url)||0,inlinks.get(p.final_url)||0);
      let promotion=Math.round(link.score*.55+(dem??prior)*.45);
      const basis=!m||dem==null?'imputed_prior':m.source==='gsc'?'observed_gsc':'estimate_dataforseo',asOf=m?day(m.as_of):null;
      const reasons=[...link.reasons];
      if(m?.source==='gsc'&&m.position>=4&&m.position<=20)reasons.unshift(`Striking distance: avg position ${Number(m.position).toFixed(1)} on ${Math.round(m.impressions).toLocaleString('en-US')} impressions (Search Console, observed)`);
      else if(basis==='estimate_dataforseo'&&m.etv)reasons.unshift(`~${Math.round(m.etv).toLocaleString('en-US')} est. monthly visits from ${m.keywords} keywords (DataForSEO estimate, ${asOf?'as of '+asOf:'date unknown'})`);
      const cite=citationReadiness(p.cite),mon=p.monetization&&typeof p.monetization==='object'?p.monetization:null;
      if(internal<=2){promotion+=4;reasons.push(`Under-linked internally (${internal} inbound)`)}
      if(p.configured){promotion+=6;reasons.push('Flagship asset')}
      if(link.sensitive)reasons.push('Health/YMYL topic — pitch only to expert publishers');
      out.push({site:site.site,url:p.final_url||p.url,title:p.title,h1:p.h1,description:p.description,type:link.type,
        promotion:clamp(promotion,0,100),linkability:link.score,demand:dem,metrics:m||null,demand_basis:basis,demand_used:dem??prior,demand_as_of:asOf,
        citation:cite?{score:cite.score,missing:cite.missing.map(x=>x.feature),basis:'heuristic'}:null,
        monetization:mon?{affiliate_links:Number(mon.affiliate_links)||0,networks:Array.isArray(mon.networks)?mon.networks.slice(0,10):[],sponsored:Number(mon.sponsored)||0,basis:'observed'}:null,
        internal_inlinks:internal,
        words:p.words,interactive:!!p.interactive,modified:p.modified||p.lastmod||null,reasons:reasons.slice(0,5),terms:p.terms||[],...(p.configured?{flagship:true}:{})});
    }
  }
  // A non-root route family (e.g. /compare/x-vs-y) can indicate programmatic siblings.
  // A flat WordPress permalink structure does not: /plant-light-requirements/ and
  // /split-leaf-philodendron-care/ share only the site root, not an editorial template.
  // Never infer a template family from that root; otherwise the 40+ sibling pitch
  // gate also rejects legitimate, unrelated articles.
  const clusters=new Map();
  for(const a of out){
    const parent=new URL(a.url).pathname.replace(/\/[^/]+\/?$/,'');
    if(!parent||parent==='/')continue;
    const key=a.site+parent;
    (clusters.get(key)||clusters.set(key,[]).get(key)).push(a);
  }
  for(const list of clusters.values()){if(list.length<6)continue;
    list.sort((a,b)=>b.promotion-a.promotion).slice(2).forEach(a=>{a.promotion=Math.max(0,a.promotion-12);a.reasons.push(`One of ${list.length} templated sibling pages — promote the hub first`)})}
  out.sort((a,b)=>b.promotion-a.promotion||b.linkability-a.linkability);
  const per=new Map();
  // Flagships are always kept: they are the pages worth pitching, whatever the per-site cap.
  return out.filter(a=>{if(a.flagship)return true;const n=per.get(a.site)||0;per.set(a.site,n+1);return n<maxPerSite});
}

// URLs are compared normalised (a final_url ends in '/', crawled links do not), so existing links are never suggested again.
const key=u=>normUrl(u)||u;
const monetized=p=>Number(p?.monetization?.affiliate_links)>0;
/** Same-site pages carrying affiliate/sponsored links, by normalised URL (observed in the crawl). */
const monetizedPages=crawl=>new Map(crawl.flatMap(s=>s.pages.filter(p=>p.status===200&&monetized(p)).map(p=>[key(p.final_url||p.url),p])));

/**
 * Internal links are the fastest free ranking lever: find same-site pages that
 * discuss an asset's topic but do not link to it yet, with a natural anchor.
 * A suggestion whose target page links on to monetized pages says so (revenue_note, GA-7): a prediction that the link passes
 * readers toward pages that earn, not observed revenue. revenuePaths:true appends revenuePathPlan() for the pitchable assets.
 */
export function internalLinkPlan(crawl,assets,{perAsset=5,topPerSite=12,sitewide=0.8,revenuePaths=false}={}){
  const bySite=new Map(crawl.map(s=>[s.site,s.pages.filter(p=>p.status===200&&p.words>=250)]));
  const promo=new Map(assets.map(a=>[key(a.url),a.promotion]));
  // Targets linked from (nearly) every crawled page sit in the menu or footer already: a suggestion adds nothing.
  const linkedSitewide=new Map(crawl.map(s=>{const pages=s.pages.filter(p=>p.status===200),n=new Map();
    for(const p of pages)for(const l of new Set((p.internal_links||[]).map(key)))n.set(l,(n.get(l)||0)+1);
    return [s.site,new Set(pages.length>=5?[...n].filter(([,c])=>c>=pages.length*sitewide).map(([u])=>u):[])]}));
  const counts=new Map(),plan=[],money=monetizedPages(crawl),record=new Map(crawl.flatMap(s=>s.pages.flatMap(p=>[[key(p.url),p],[key(p.final_url||p.url),p]])));
  for(const a of assets){
    const target=key(a.url);if(linkedSitewide.get(a.site)?.has(target))continue;
    // Monetized pages the target links to in its own content area, not through the menu (a page linked site-wide).
    const onward=new Set((record.get(target)?.internal_links||[]).map(key).filter(u=>u!==target&&money.has(u)&&!linkedSitewide.get(a.site)?.has(u))).size;
    const n=counts.get(a.site)||0;if(n>=topPerSite)continue;counts.set(a.site,n+1);
    const phrase=keyPhrase(a.h1||a.title,5),core=[...new Set(tokens(phrase))];if(core.length<2)continue;
    const bigrams=core.slice(0,-1).map((w,i)=>w+' '+core[i+1]);
    const suggestions=[];
    for(const q of bySite.get(a.site)||[]){
      const qUrl=q.final_url||q.url;if(key(qUrl)===target||key(q.url)===target)continue;
      if((q.internal_links||[]).some(l=>key(l)===target))continue;
      const terms=new Set(q.terms||[]);
      const uni=core.filter(w=>terms.has(w)).length,bi=bigrams.filter(b=>terms.has(b));
      if(uni<2||(uni<3&&!bi.length))continue;
      suggestions.push({from:qUrl,from_title:q.title,to:a.url,to_title:a.title,anchor:bi[0]||core.slice(0,3).join(' '),
        relevance:uni+bi.length*2,from_strength:promo.get(key(qUrl))??0,...(onward?{revenue_note:`passes readers to ${onward} monetized page${onward>1?'s':''} (prediction)`}:{})});
    }
    suggestions.sort((x,y)=>y.relevance-x.relevance||y.from_strength-x.from_strength);
    plan.push(...suggestions.slice(0,perAsset).map(s=>({site:a.site,...s})));
  }
  return revenuePaths?[...plan,...revenuePathPlan(crawl,assets.filter(a=>a.pitchable))]:plan;
}

/**
 * Revenue paths (REV-1): link-earning pages (pitchable assets, which never include commercial pages) linking on to same-site pages
 * that carry affiliate or sponsored links, where the two share 2+ core terms of the monetized page's title and the asset does not
 * link to it yet. Suggestions for the owner only (kind 'revenue_path', basis 'prediction'): nothing is pitched or changed, and
 * there is no observed revenue behind them until GA4 data exists.
 */
export function revenuePathPlan(crawl,assets,{perAsset=3,perSite=10}={}){
  const record=new Map(crawl.flatMap(s=>s.pages.flatMap(p=>[[key(p.url),p],[key(p.final_url||p.url),p]])));
  const bySite=new Map(crawl.map(s=>[s.site,s.pages.filter(p=>p.status===200&&monetized(p)&&eligiblePage(p))]));
  const counts=new Map(),plan=[];
  for(const a of assets){
    if(!a?.pitchable)continue;
    const src=record.get(key(a.url));if(!src)continue;
    const have=new Set((src.internal_links||[]).map(key)),terms=new Set(src.terms||[]),out=[];
    for(const q of bySite.get(a.site)||[]){
      const qUrl=q.final_url||q.url;if(key(qUrl)===key(a.url)||key(q.url)===key(a.url)||have.has(key(qUrl))||have.has(key(q.url)))continue;
      const core=[...new Set(tokens(keyPhrase(q.h1||q.title,6)))],shared=core.filter(w=>terms.has(w));
      if(shared.length<2)continue;
      out.push({site:a.site,from:a.url,from_title:a.title,to:qUrl,to_title:q.title,anchor:keyPhrase(q.h1||q.title,5)||shared.join(' '),relevance:shared.length,
        affiliate_links:Number(q.monetization.affiliate_links)||0,kind:'revenue_path',basis:'prediction',
        why:'Passes readers from a link-earning page to a page with affiliate links (prediction, not observed revenue)'});
    }
    out.sort((x,y)=>y.relevance-x.relevance||y.affiliate_links-x.affiliate_links);
    for(const s of out.slice(0,perAsset)){const n=counts.get(a.site)||0;if(n>=perSite)break;counts.set(a.site,n+1);plan.push(s)}
  }
  return plan;
}

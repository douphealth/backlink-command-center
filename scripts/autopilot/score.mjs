/**
 * Promotion scoring: which owned URLs deserve links first.
 * linkability (is it worth citing?) x demand (will a link move real traffic?).
 * Demand comes from Search Console when connected, else DataForSEO page traffic.
 */
import {classifyAsset} from '../editorial-opportunity-engine.mjs';
import {clamp,ageDays,tokens,keyPhrase,normUrl} from './util.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const RICH_SCHEMA=/HowTo|FAQPage|Dataset|WebApplication|SoftwareApplication|Recipe|Quiz|ItemList/;

export function eligiblePage(p){
  if(p.status!==200||p.noindex||!p.title)return false;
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
/** Rank every page in the portfolio. Returns sorted assets with reasons and internal-link stats. topics: Map(domain -> topic). */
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
      const reasons=[...link.reasons];
      if(m?.source==='gsc'&&m.position>=4&&m.position<=20)reasons.unshift(`Striking distance: avg position ${Number(m.position).toFixed(1)} on ${Math.round(m.impressions).toLocaleString('en-US')} impressions`);
      else if(m?.etv)reasons.unshift(`~${Math.round(m.etv).toLocaleString('en-US')} est. monthly visits from ${m.keywords} keywords`);
      if(internal<=2){promotion+=4;reasons.push(`Under-linked internally (${internal} inbound)`)}
      if(p.configured){promotion+=6;reasons.push('Flagship asset')}
      if(link.sensitive)reasons.push('Health/YMYL topic — pitch only to expert publishers');
      out.push({site:site.site,url:p.final_url||p.url,title:p.title,h1:p.h1,description:p.description,type:link.type,
        promotion:clamp(promotion,0,100),linkability:link.score,demand:dem,metrics:m||null,internal_inlinks:internal,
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

/**
 * Internal links are the fastest free ranking lever: find same-site pages that
 * discuss an asset's topic but do not link to it yet, with a natural anchor.
 */
export function internalLinkPlan(crawl,assets,{perAsset=5,topPerSite=12,sitewide=0.8}={}){
  // URLs are compared normalised (a final_url ends in '/', crawled links do not), so existing links are never suggested again.
  const key=u=>normUrl(u)||u;
  const bySite=new Map(crawl.map(s=>[s.site,s.pages.filter(p=>p.status===200&&p.words>=250)]));
  const promo=new Map(assets.map(a=>[key(a.url),a.promotion]));
  // Targets linked from (nearly) every crawled page sit in the menu or footer already: a suggestion adds nothing.
  const linkedSitewide=new Map(crawl.map(s=>{const pages=s.pages.filter(p=>p.status===200),n=new Map();
    for(const p of pages)for(const l of new Set((p.internal_links||[]).map(key)))n.set(l,(n.get(l)||0)+1);
    return [s.site,new Set(pages.length>=5?[...n].filter(([,c])=>c>=pages.length*sitewide).map(([u])=>u):[])]}));
  const counts=new Map(),plan=[];
  for(const a of assets){
    const target=key(a.url);if(linkedSitewide.get(a.site)?.has(target))continue;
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
        relevance:uni+bi.length*2,from_strength:promo.get(key(qUrl))??0});
    }
    suggestions.sort((x,y)=>y.relevance-x.relevance||y.from_strength-x.from_strength);
    plan.push(...suggestions.slice(0,perAsset).map(s=>({site:a.site,...s})));
  }
  return plan;
}

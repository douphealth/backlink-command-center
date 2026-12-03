/**
 * LinkForge public evidence collector. Strictly static, first-party URLs.
 * No GSC credentials, emails, publisher probing, paid APIs or invented metrics.
 * Not part of Autopilot, and no workflow runs it: only evaluatePublicPage is live (scripts/autopilot/crawl.mjs imports it).
 * Run by hand, it writes public JSON files that nothing reads.
 */
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {discoverSitemapUrls} from './sitemap-discovery.mjs';
import {buildOpportunitySnapshot} from './editorial-opportunity-engine.mjs';
import {resolve, dirname} from 'node:path';

const MAX_HTML=120000;
const SAFE_TIMEOUT_MS=12000;
const acceptedProtocol='https:';

function attr(tag,name){
  const match=tag.match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|([^\\s>]+))','i'));
  return match?(match[1]??match[2]??match[3]??''):'';
}
function normalize(url,base){
  try{
    const u=new URL(url,base);
    if(u.protocol!==acceptedProtocol||u.username||u.password)return '';
    u.hash='';u.search='';
    return u.href.replace(/\/$/,'').toLowerCase();
  }catch{return '';}
}
// A challenge interstitial, not a page that merely uses the words: the edge says so (cf-mitigated), the <title> is the
// interstitial's own ("Just a moment...", "Checking your browser before accessing x"), or a thin page carries the words. A long
// article titled "Checking Your Browser's Cookie Settings" or described as "in just a moment" is the article.
const CHALLENGE_WORDS=/\b(?:just a moment|checking your browser|challenge-platform|verify you are human)\b/i;
const CHALLENGE_TITLE=/^(?:just a moment|checking your browser(?: before accessing\b.*)?|verify you are human)[\W_]*$/i,THIN_WORDS=150;
/** Words of visible text (scripts, styles and tags left out), counted in one linear pass: no backtracking on page HTML. */
function visibleWords(html){
  const h=String(html||'').toLowerCase();let n=0,i=0,inWord=false;
  while(i<h.length){
    if(h[i]==='<'){const close=h.startsWith('<script',i)?'</script':h.startsWith('<style',i)?'</style':'';
      const end=close?h.indexOf(close,i+1):i;if(end<0)break;
      const gt=h.indexOf('>',end);if(gt<0)break;i=gt+1;inWord=false;continue}
    const w=/[\p{L}\p{N}]/u.test(h[i]);if(w&&!inWord&&++n>=THIN_WORDS)return n;inWord=w;i++;
  }
  return n;
}
export function evaluatePublicPage(url,{status=0,contentType='',headers={},body=''}={}){
  const getHeader=k=>headers?.get?.(k)??headers[k]??headers[k.toLowerCase()]??'';
  const titleTag=body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title=titleTag?titleTag[1].replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim().slice(0,150):'';
  const links=[...body.matchAll(/<link\b[^>]*>/gi)];
  const canonical=links.find(x=>/\bcanonical\b/i.test(attr(x[0],'rel')));
  const canonicalUrl=canonical?attr(canonical[0],'href'):'';
  const meta=[...body.matchAll(/<meta\b[^>]*>/gi)].filter(x=>/^(?:robots|googlebot)$/i.test(attr(x[0],'name')));
  const sources=[getHeader('x-robots-tag'),...meta.map(x=>attr(x[0],'content'))].map(x=>String(x||'').toLowerCase()),robots=sources.join(' ');
  // 'none' is noindex+nofollow (Google), as a directive of its own ("none", "googlebot: none"), never as the value of
  // another directive ("max-image-preview:none").
  const none=sources.some(x=>x.split(',').some(d=>{const m=/^\s*(?:([a-z0-9_-]+)\s*:\s*)?none\s*$/.exec(d);return Boolean(m&&!/^max-/.test(m[1]||''))}));
  const noindex=none||/\bnoindex\b/i.test(robots), nofollow=none||/\bnofollow\b/i.test(robots);
  const contentLength=body.length;
  const canonicalMatches=Boolean(canonicalUrl&&normalize(canonicalUrl,url)===normalize(url));
  const html=contentType.toLowerCase().includes('text/html');
  const cloudflare=/\bcloudflare\b/i.test(getHeader('server'))||Boolean(getHeader('cf-ray'));
  const challenge=getHeader('cf-mitigated')==='challenge'||CHALLENGE_TITLE.test(title)||CHALLENGE_WORDS.test(body.slice(0,2500))&&visibleWords(body)<THIN_WORDS;
  let statusLabel='unreachable_from_probe';
  if(status===401||status===403||status===429)statusLabel='probe_access_restricted';
  else if(challenge)statusLabel='probe_challenged';
  else if(status>=500)statusLabel='origin_or_edge_error';
  else if(status>=300&&status<400)statusLabel='redirect_requires_review';
  else if(status===200&&!html)statusLabel='unexpected_content_type';
  else if(status===200&&noindex)statusLabel='blocked_noindex';
  else if(status===200&&canonicalUrl&&!canonicalMatches)statusLabel='blocked_canonical';
  else if(status===200&&(!canonicalUrl||!title||contentLength<650))statusLabel='needs_editorial_review';
  else if(status===200)statusLabel='technically_eligible';
  return {http_status:status,technical_status:statusLabel,title,canonical:canonicalUrl||null,canonical_matches:canonicalMatches,noindex,nofollow,html_length:contentLength,probe_access:status===401||status===403||status===429?'restricted':challenge?'challenge':'observed',edge_hint:cloudflare?'cloudflare_detected':'not_confirmed'};
}
export function editorialSignals(url,topic=''){
  const path=new URL(url).pathname.toLowerCase(),description=(path+' '+topic).toLowerCase();
  const research=/methodology|research|study|compare|comparison|framework|security|identif|reference/.test(description);
  const tool=/calculator|finder|match|planner|generator|tool|blueprint|quiz/.test(description);
  const guide=/guide|how-to|spaced-repetition|plant|review|learn|care/.test(description);
  const commercial=/affiliate|price|deal|coupon|shopping|checkout/.test(description);
  let fit=research?85:tool?81:guide?68:52;
  if(commercial)fit-=23;
  return {category:research?'reference':tool?'interactive_tool':guide?'practical_guide':'editorial_review',editorial_fit_score:fit};
}
export async function collectPublicEvidence(portfolio,{fetchImpl=fetch,now=new Date()}={}){
  const sites=Array.isArray(portfolio?.sites)?portfolio.sites:[];
  const discoveries=await Promise.all(sites.map(async s=>{try{return await discoverSitemapUrls(s,{fetchImpl,limit:12});}catch{return {site:s.domain,urls:[],sitemap_sources:[]};}}));
  const discovered=new Map(discoveries.map(d=>[d.site,d]));
  const resources=sites.flatMap(s=>[...(s.assets||[]),...(discovered.get(s.domain)?.urls||[])].map(url=>({site:s.domain,topic:s.topic||'',url})));
  const unique=[...new Map(resources.filter(x=>{
    try{
      const u=new URL(x.url);
      return u.protocol===acceptedProtocol&&!u.username&&!u.password&&!u.port&&(u.hostname===x.site||u.hostname.endsWith('.'+x.site));
    }catch{return false}
  }).map(x=>[x.url,x])).values()];
  let cursor=0;
  const output=new Array(unique.length);
  const runner=async()=>{
    while(cursor<unique.length){
      const n=cursor++,entry=unique[n],signals=editorialSignals(entry.url,entry.topic);
      const fallback={...entry,...signals,http_status:0,technical_status:'unreachable_from_probe',title:'',canonical:null,canonical_matches:false,noindex:false,nofollow:false,html_length:0,probe_access:'unknown',edge_hint:'not_confirmed'};
      try{
        const controller=new AbortController();
        const timer=setTimeout(()=>controller.abort(),SAFE_TIMEOUT_MS);
        let response;
        try{
          response=await fetchImpl(entry.url,{method:'GET',redirect:'manual',signal:controller.signal,headers:{'Accept':'text/html','User-Agent':'LinkForge-Resource-Audit/1.0'}});
          const contentType=response.headers.get('content-type')||'';
          let body='';
          if(response.status===200&&contentType.includes('text/html')){
            if(response.body?.getReader){
              const reader=response.body.getReader(),decoder=new TextDecoder();
              try{
                while(body.length<MAX_HTML){
                  const next=await reader.read();if(next.done)break;
                  body+=decoder.decode(next.value,{stream:true});
                }
              }finally{await reader.cancel().catch(()=>{});}
            }else body=(await response.text()).slice(0,MAX_HTML);
          }
          output[n]={...fallback,...evaluatePublicPage(entry.url,{status:response.status,contentType,headers:response.headers,body})};
        }finally{clearTimeout(timer);}
      }catch{output[n]=fallback;}
    }
  };
  await Promise.all(Array.from({length:Math.min(3,unique.length)},runner));
  return {schema_version:1,generated_at:now.toISOString(),source:'public_http_technical_checks',gsc_metrics_included:false,
    methodology:'Bounded technical checks of configured assets and first-party sitemap URLs. Editorial fit is heuristic, not search traffic or backlinks.',
    discovery:{source:'owned_public_sitemaps',sites:discoveries.map(d=>({site:d.site,found:d.urls.length,source_count:d.sitemap_sources.length}))},
    urls:output.sort((a,b)=>(b.technical_status==='technically_eligible'?1:0)-(a.technical_status==='technically_eligible'?1:0)||b.editorial_fit_score-a.editorial_fit_score)};
}
const main=fileURLToPath(import.meta.url)===resolve(process.argv[1]||'');
if(main){
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  const input=JSON.parse(await readFile(resolve(root,'public/portfolio.json'),'utf8'));
  const evidence=await collectPublicEvidence(input);
  const out=resolve(root,'public/public-intelligence.json');
  await mkdir(dirname(out),{recursive:true});
  await writeFile(out,JSON.stringify(evidence,null,2)+'\n','utf8');
  const opportunities=buildOpportunitySnapshot(evidence,input);
  await writeFile(resolve(root,'public/editorial-opportunities.json'),JSON.stringify(opportunities,null,2)+'\n','utf8');
  console.log('Public owned-URL checks:',evidence.urls.length,'technically eligible:',evidence.urls.filter(x=>x.technical_status==='technically_eligible').length,'shortlisted:',opportunities.shortlist.length);
}

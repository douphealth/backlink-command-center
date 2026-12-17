/** Shared helpers for the LinkForge Autopilot engine (Node 22+, no dependencies). */
import {stripComments,blocks,firstBlock,replaceBlocks,openTags} from './html-blocks.mjs';
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const NOW=()=>new Date().toISOString();
export const DAY=86400e3;
export const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
export const ageDays=t=>t?(Date.now()-Date.parse(t))/DAY:Infinity;
export const rootDomain=host=>String(host||'').toLowerCase().replace(/^www\./,'');
export const hostOf=url=>{try{return rootDomain(new URL(url).hostname)}catch{return ''}};
/**
 * When a publisher was last contacted, from state.contacted: the domain itself, any parent of it and any subdomain of it count,
 * since blog.example.com and example.com are one publisher (as for opt-outs and owner skips). Sibling subdomains are not joined:
 * on a hosting platform (jane.substack.com, bob.substack.com) they are different people. {any: a key is set (even with an
 * unreadable time, as the old `state.contacted[domain]` test read it), last: the newest readable time in ms, or NaN}.
 */
export function contactedFamily(state,domain){
  const out={any:false,last:NaN};
  for(const k of contactedKeys(state,domain)){out.any=true;const t=Date.parse(state.contacted[k]);if(Number.isFinite(t)&&!(t<=out.last))out.last=t}
  return out;
}
/** The keys of state.contacted that are one publisher with `domain` (see contactedFamily): the hosts of it we emailed. */
export function contactedKeys(state,domain){
  const c=state?.contacted,out=new Set();if(!c||typeof c!=='object')return [];
  const d=rootDomain(domain).trim().replace(/\.$/,'');if(!d)return [];
  const see=k=>{if(Object.hasOwn(c,k)&&c[k])out.add(k)};
  const parts=d.split('.');for(let i=0;i<parts.length-1;i++)see(parts.slice(i).join('.'));
  const tail='.'+d;for(const k of Object.keys(c))if(k.endsWith(tail))see(k);
  return [...out];
}
/** This publisher (see contactedFamily) was ever contacted. */
export const wasContacted=(state,domain)=>contactedFamily(state,domain).any;
/** This publisher (see contactedFamily) was contacted less than `days` ago. */
export const contactedWithin=(state,domain,days)=>{const t=contactedFamily(state,domain).last;return Number.isFinite(t)&&(Date.now()-t)/DAY<days};
export const sameSite=(host,domain)=>{const h=rootDomain(host);return h===domain||h.endsWith('.'+domain)};

export function normUrl(url,base){
  try{const u=new URL(url,base);if(!/^https?:$/.test(u.protocol))return '';u.hash='';
    for(const k of [...u.searchParams.keys()])if(/^(utm_|fbclid|gclid|ref$)/i.test(k))u.searchParams.delete(k);
    u.hostname=u.hostname.toLowerCase();return u.href.replace(/\/$/,'');}catch{return ''}
}
export function safePublicUrl(url){
  try{const u=new URL(url);if(!/^https?:$/.test(u.protocol)||u.username||u.password)return false;
    const h=u.hostname.toLowerCase();
    if(/^(localhost|.*\.local|.*\.internal|.*\.invalid|.*\.test)$/.test(h)||/^\d+\.\d+\.\d+\.\d+$/.test(h)||h.includes(':'))return false;
    return /\.[a-z]{2,}$/.test(h);}catch{return false}
}

/** Bounded concurrency map that preserves input order. */
export async function pool(items,limit,fn){
  const out=new Array(items.length);let i=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(i<items.length){const n=i++;try{out[n]=await fn(items[n],n)}catch(e){out[n]={error:String(e?.message||e)}}}}));
  return out;
}

const UA='Mozilla/5.0 (compatible; LinkForgeAutopilot/7.0; +https://backlink-command-center.pages.dev)';
/**
 * GET with timeout, byte cap, redirect following (bounded) and conditional-request support. `allow(url)`: checked before every
 * request, redirect targets included (robots.txt for the deep-dive); a URL it refuses is never fetched ({status:0, error:
 * 'robots_disallowed'}). The timeout covers the body too: a body that stalls or breaks off ends as {status:0, error:'timeout'
 * or 'network'}, never as a thrown error. A 200 body cut at `maxBytes` adds `truncated:true` (no such key otherwise): a link
 * looked for past the cap was not read, so its absence proves nothing.
 */
export async function fetchPage(url,{timeout=12000,maxBytes=400000,etag,lastModified,accept='text/html,application/xhtml+xml',fetchImpl=fetch,redirects=4,allow=null}={}){
  let current=url;const codes=[];
  for(let hop=0;hop<=redirects;hop++){
    if(!safePublicUrl(current))return {url:current,status:0,error:'unsafe_url'};
    if(typeof allow==='function'&&!allow(current))return {url:current,requested:url,status:0,error:'robots_disallowed'};
    const headers={'User-Agent':UA,Accept:accept,'Accept-Language':'en'};
    if(hop===0&&etag)headers['If-None-Match']=etag;
    if(hop===0&&lastModified)headers['If-Modified-Since']=lastModified;
    let res;
    try{res=await fetchImpl(current,{redirect:'manual',headers,signal:AbortSignal.timeout(timeout)})}
    catch(e){return {url:current,status:0,error:e?.name==='TimeoutError'?'timeout':'network'}}
    if(res.status>=300&&res.status<400&&res.status!==304){
      const loc=res.headers.get('location');try{await res.body?.cancel()}catch{}
      if(!loc)return {url:current,status:res.status,error:'redirect_without_location'};
      codes.push(res.status);current=new URL(loc,current).href;continue;
    }
    const type=res.headers.get('content-type')||'';
    let body='',whole=false;
    if(res.status===200&&/html|xml|json|text\/plain/i.test(type)){
      try{
        if(res.body?.getReader){const reader=res.body.getReader(),dec=new TextDecoder();
          try{while(body.length<maxBytes){const n=await reader.read();if(n.done){whole=true;break}body+=dec.decode(n.value,{stream:true})}
            // The cap reached by the last chunk: one more read tells a whole body from a cut one.
            if(!whole){const n=await reader.read();whole=n.done}}
          finally{await reader.cancel().catch(()=>{})}
        }else{const t=await res.text();whole=t.length<=maxBytes;body=t.slice(0,maxBytes)}
      }catch(e){return {url:current,requested:url,status:0,error:e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':'network'}}
    }else{try{await res.body?.cancel()}catch{}}
    // redirect_codes: the 3xx status of each hop followed (only when there was one), so a permanent 301/308 move can be told
    // from a temporary 302/303/307 one.
    return {url:current,requested:url,redirected:normUrl(current)!==normUrl(url),...(codes.length?{redirect_codes:codes}:{}),status:res.status,type,body,...(res.status===200&&body&&!whole?{truncated:true}:{}),headers:res.headers,
      etag:res.headers.get('etag')||'',lastModified:res.headers.get('last-modified')||''};
  }
  return {url:current,status:0,error:'too_many_redirects',redirect_codes:codes};
}

/* ---------- robots.txt (RFC 9309) and XML sitemaps ---------- */
// Both parse text the publisher controls, synchronously: no regular expression with nested or adjacent unbounded groups runs
// on it (a crafted sitemap or rule could otherwise backtrack for minutes, beyond any deadline), and every input is bounded.
/** Our product token in robots.txt groups (the User-Agent above identifies as LinkForgeAutopilot). */
export const ROBOTS_AGENT='linkforgeautopilot';
export const ROBOTS_LIMITS={bytes:512000,rules:1000,ruleLength:512,wildcards:16};
/**
 * RFC 9309 2.2.2: rule and URL path in one canonical form before they are compared. Non-ASCII is percent-encoded as UTF-8
 * octets, and so are the ASCII characters a URL may not carry literally (space, '"', '<', '>', '\\', '^', '`', '{', '|', '}',
 * controls), which the URL parser encodes in a path; a %xx of an unreserved character (A-Z a-z 0-9 - . _ ~) is decoded; every
 * other %xx is kept, in upper case. So "/my page/" matches /my%20page/ and "/~joe/" matches /%7Ejoe/, either way round.
 */
const UNRESERVED=/^[A-Za-z0-9\-._~]$/;
export function robotsPath(s){
  let v=String(s||'');
  try{v=v.replace(/[^\x00-\x7f]+/g,m=>encodeURIComponent(m))}catch{v=v.replace(/[^\x00-\x7f]/g,'')}
  v=v.replace(/[\x00-\x20"<>\\^`{|}\x7f]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase().padStart(2,'0'));
  return v.replace(/%([0-9a-f]{2})/gi,(m,h)=>{const c=String.fromCharCode(parseInt(h,16));return UNRESERVED.test(c)?c:m.toUpperCase()});
}
/** A rule as literal segments between '*' wildcards (end: a trailing '$'); matched with indexOf, in linear time. */
function robotsRule(allow,raw){
  const end=raw.endsWith('$'),body=robotsPath(end?raw.slice(0,-1):raw).replace(/\*{2,}/g,'*');
  return {allow,len:raw.length,parts:body.split('*'),end};
}
/** Does a rule match this (encoded) path? Leftmost match of each literal segment in turn is exact for '*'-only globs. */
export function robotsMatch(r,path){
  const parts=r.parts,last=parts.length-1;
  if(!path.startsWith(parts[0]))return false;
  let at=parts[0].length;
  if(!last)return r.end?path.length===at:true;
  for(let i=1;i<last;i++){const k=path.indexOf(parts[i],at);if(k<0)return false;at=k+parts[i].length}
  const tail=parts[last];
  return r.end?path.length-tail.length>=at&&path.endsWith(tail):path.indexOf(tail,at)>=0;
}
/**
 * The rules of the group for our agent (else the '*' group; several matching groups are merged) and every Sitemap line.
 * A group is ours when its User-agent's product token (its leading letters, '-' and '_') equals ours, case-insensitively
 * (RFC 9309 2.2.1): an empty value or a mere prefix ("link") is no one's. Lines end at CR, LF or CRLF.
 * Patterns support '*' and a trailing '$'. No rules = everything allowed. Bounded: the first 500 KB are read (a line cut off
 * there is dropped, so a cut Allow never allows more); a Disallow longer than 512 characters is cut to that prefix (it
 * disallows more, never less) and a longer Allow is ignored; more than 1,000 rules or a rule with more than 16 wildcards in the
 * group that applies to us reads as "disallow everything".
 */
export function parseRobots(txt,agent=ROBOTS_AGENT){
  const L=ROBOTS_LIMITS,groups=[],sitemaps=[];let cur=null,inAgents=false;
  let text=String(txt||'');
  if(text.length>=L.bytes){text=text.slice(0,L.bytes);text=text.slice(0,Math.max(0,text.lastIndexOf('\n'),text.lastIndexOf('\r')))}
  for(const raw of text.split(/\r\n|\r|\n/)){
    const line=raw.replace(/#.*/,''),c=line.indexOf(':');if(c<0)continue;
    const k=line.slice(0,c).trim().toLowerCase(),v=line.slice(c+1).trim();if(!/^[a-z-]+$/.test(k))continue;
    if(k==='sitemap'){if(v&&sitemaps.length<50)sitemaps.push(v);continue}
    if(k==='user-agent'){if(!inAgents)groups.push(cur={agents:[],rules:[],over:false});cur.agents.push(v.toLowerCase());inAgents=true;continue}
    inAgents=false;
    if(!cur||(k!=='allow'&&k!=='disallow')||!v)continue;
    const allow=k==='allow';
    if(v.length>L.ruleLength&&allow)continue;
    const rule=v.length>L.ruleLength?v.slice(0,L.ruleLength):v;
    if(cur.rules.length>=L.rules||rule.split('*').length-1>L.wildcards){cur.over=true;continue}
    cur.rules.push(robotsRule(allow,rule));
  }
  const token=a=>(/^[a-z_-]+/.exec(a)||[''])[0],me=String(agent).toLowerCase();
  const mine=groups.filter(g=>g.agents.some(a=>a!=='*'&&token(a)===me)),use=mine.length?mine:groups.filter(g=>g.agents.includes('*'));
  const rules=use.flatMap(g=>g.rules);
  if(use.some(g=>g.over)||rules.length>L.rules)return {rules:[robotsRule(false,'/')],sitemaps,over:true};
  return {rules,sitemaps};
}
/** May we fetch this URL? The longest matching rule wins; on a tie Allow wins. */
export function robotsAllows(robots,url){
  let path;try{const u=new URL(url);path=robotsPath(u.pathname+u.search)}catch{return false}
  let best=null;
  for(const r of robots?.rules||[])if(robotsMatch(r,path)&&(!best||r.len>best.len||(r.len===best.len&&r.allow)))best=r;
  return best?best.allow:true;
}
/** Text between `open` and the next `close` in s (lower-cased copy `low` for the search), or null. */
const between=(s,low,open,close)=>{const a=low.indexOf(open);if(a<0)return null;const b=low.indexOf(close,a+open.length);return b<0?null:s.slice(a+open.length,b)};
export const SITEMAP_BLOCK_MAX=16384;
/**
 * {index, locs:[{loc,lastmod}]} of a sitemap index or urlset; null when the body is neither. A linear scan: each <url> or
 * <sitemap> block up to its own closing tag, read with indexOf; a block longer than 16 KB is skipped and an unclosed one ends
 * the scan.
 */
export function sitemapEntries(xml){
  const s=String(xml||''),low=s.toLowerCase(),index=/<sitemapindex\b/i.test(s);
  if(!index&&!/<urlset\b/i.test(s))return null;
  const locs=[],name=c=>c===undefined||c==='>'||c==='/'||c===' '||c==='\t'||c==='\n'||c==='\r';
  // The next opening <url…> or <sitemap…> tag at or after i; each tag's position is searched again only once passed.
  const next={'<url':-2,'<sitemap':-2};
  const find=(t,i)=>{let k=next[t];while(k!==-1&&(k<i||!name(low[k+t.length]))){k=low.indexOf(t,Math.max(i,k+1));if(k<0){k=-1;break}}next[t]=k;return k};
  let i=0;
  for(;;){
    const u=find('<url',i),m=find('<sitemap',i);
    const at=u<0?m:m<0?u:Math.min(u,m);if(at<0)break;
    const tag=at===u?'url':'sitemap',open=low.indexOf('>',at);if(open<0)break;
    let close=open,end=-1;
    for(;;){close=low.indexOf('</'+tag,close+1);if(close<0)break;let j=close+2+tag.length;while(j<low.length&&/\s/.test(low[j])&&j-close<64)j++;if(low[j]==='>'){end=j;break}}
    if(end<0)break;
    i=end+1;
    if(close-open>SITEMAP_BLOCK_MAX)continue;
    const body=s.slice(open+1,close),lb=body.toLowerCase();
    const loc=between(body,lb,'<loc>','</loc>'),lastmod=between(body,lb,'<lastmod>','</lastmod>');
    const v=loc==null?'':decodeEntities(loc.replace(/<!\[CDATA\[|\]\]>/g,'').trim());
    if(v)locs.push({loc:v,lastmod:lastmod?.trim()||null});
  }
  return {index,locs};
}

/* ---------- HTML parsing (regex-based; robust enough for audit signals) ---------- */
export function attr(tag,name){
  const m=tag.match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))','i'));
  return m?decodeEntities(m[1]??m[2]??m[3]??''):'';
}
export function decodeEntities(s){
  return String(s||'').replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt|nbsp|hellip|ndash|mdash|rsquo|lsquo|rdquo|ldquo);/gi,(m,e)=>{
    const k=e.toLowerCase(),map={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' ',hellip:'…',ndash:'–',mdash:'—',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“'};
    if(k[0]==='#'){const n=k[1]==='x'?parseInt(k.slice(2),16):parseInt(k.slice(1),10);return n>=32&&n<=0x10ffff?String.fromCodePoint(n):m}
    return map[k]??m;});
}
/** Every tag `<…>` replaced by a space, in linear time (the regex `<[^>]+>` rescanned to the end from every '<' with no '>'). */
export function dropTags(s,repl=' '){
  const src=String(s??'');let out='',at=0,o=src.indexOf('<');
  while(o>=0){
    const c=src.indexOf('>',o+1);if(c<0)break; // no '>' after this '<', so none after any later one either
    if(c===o+1){o=src.indexOf('<',o+1);continue} // '<>' is not a tag
    out+=src.slice(at,o)+repl;at=c+1;o=src.indexOf('<',at);
  }
  return at?out+src.slice(at):src;
}
export const stripTags=s=>decodeEntities(dropTags(s)).replace(/\s+/g,' ').trim();
// Publisher pages are parsed in linear time whatever their markup (html-blocks.mjs): an unclosed <script>, <!-- or <a never
// makes the parser rescan the page from each opener, which no deadline could interrupt.
export function tagText(html,tag){return blocks(html,{names:[tag],ws:false}).map(b=>stripTags(b.inner)).filter(Boolean)}
export function metaContent(html,key){
  for(const t of openTags(html,['meta']))if((attr(t,'name')||attr(t,'property')).toLowerCase()===key)return attr(t,'content');
  return '';
}
/** Visible main text: drops scripts, styles, nav, header, footer, forms, asides. */
export function mainText(html){
  let h=replaceBlocks(stripComments(html),{names:['script','style','noscript','svg','template'],after:'name',ws:false});
  const main=firstBlock(h,{names:['main','article'],ws:false});if(main&&main.inner.length>800)h=main.inner;
  h=replaceBlocks(h,{names:['nav','header','footer','aside','form'],after:'name',ws:false});
  return stripTags(h);
}
export function links(html,base){
  const out=[];
  for(const b of blocks(html,{names:['a'],ws:false})){
    const href=attr(b.attrs,'href');if(!href||/^(#|javascript:|mailto:|tel:)/i.test(href))continue;
    const url=normUrl(href,base);if(!url)continue;
    out.push({url,rel:attr(b.attrs,'rel').toLowerCase(),anchor:stripTags(b.inner).slice(0,140)});
  }
  return out;
}
const LD_JSON=/type\s*=\s*["']application\/ld\+json["']/gi;
export function jsonLd(html){
  const out=[];
  for(const b of blocks(html,{names:['script'],attr:LD_JSON,ws:false})){
    try{const v=JSON.parse(b.inner.trim());const walk=x=>{if(Array.isArray(x))x.forEach(walk);else if(x&&typeof x==='object'){out.push(x);if(x['@graph'])walk(x['@graph'])}};walk(v)}catch{}
  }
  return out;
}

/* ---------- Email discovery ---------- */
const EMAIL=/[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}/gi;
const JUNK_EMAIL=/^(?:no-?reply|donotreply|mailer-daemon|postmaster|abuse|privacy|gdpr|dpo|data-?protection|dataprivacy|legal|dmca|copyright|security|billing|invoice|accounts?|payments?|orders?|returns|jobs|careers|hr|recruit\w*|unsubscribe|bounce\w*|test|example|user|name|email|your(?:name|email)?|wordpress|admin@wordpress)\b/i;
export function decodeCfEmail(hex){
  try{const key=parseInt(hex.slice(0,2),16);let s='';for(let i=2;i<hex.length;i+=2)s+=String.fromCharCode(parseInt(hex.slice(i,i+2),16)^key);return s}catch{return ''}
}
/*
 * Written-out addresses: "hello (at) site (dot) com", "hello [at] site [dot] com", "{at}" / "{dot}", "(@)". Only these delimited
 * forms are read; a bare " at " or " dot " is prose ("reach me at home dot com") and is never turned into an address.
 * Whitespace runs are collapsed first, so each optional space below matches at most one character and every character is
 * read O(1) times (`\s*` around "[at]" rescanned a long run from each of its characters: quadratic).
 */
const SPELLED_AT=/ ?(?:\( ?(?:at|@) ?\)|\[ ?(?:at|@) ?\]|\{ ?(?:at|@) ?\}) ?/gi,SPELLED_DOT=/ ?(?:\( ?dot ?\)|\[ ?dot ?\]|\{ ?dot ?\}) ?/gi;
export const spellOut=s=>String(s??'').replace(/\s+/g,' ').replace(SPELLED_AT,'@').replace(SPELLED_DOT,'.');
/** Whether text holds a written-out address marker at all (cheap test before a second scan). */
export const hasSpelled=s=>/[\(\[\{] ?(?:at|@|dot) ?[\)\]\}]/i.test(String(s??'').replace(/\s+/g,' '));
/** Words a written-out "<word> (at) <domain>" sentence starts with that are prose, not a mailbox ("find us (at) site (dot) com"). */
export const SPELLED_PROSE=/^(?:us|me|you|we|it|i|them|him|her|look|find|visit|see|go|here|there|online|out|up|home)$/i;
/**
 * Addresses a page shows, each with how it was found: 'cloudflare', 'mailto', 'structured_data', 'text', or 'written_out' (only
 * through a written-out form, see spellOut). `domain`: a written-out address is kept only on exactly that host (the publisher's
 * own): decoding never produces a third-party or webmail address, and never one from a prose word.
 */
export function findEmails(html,{domain=''}={}){
  html=String(html??'');const found=new Map(),add=(e,via)=>{if(e&&!found.has(e))found.set(e,via)};
  for(const m of html.matchAll(/data-cfemail\s*=\s*["']([0-9a-f]+)["']/gi))add(decodeCfEmail(m[1]),'cloudflare');
  for(const m of html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi))add(decodeCfEmail(m[1]),'cloudflare');
  for(const m of html.matchAll(/mailto:([^"'?\s>]+)/gi)){try{add(decodeURIComponent(m[1]),'mailto')}catch{add(m[1],'mailto')}}
  // Structured data: many sites publish their contact address only as schema.org "email" (Organization, Person, ContactPoint).
  for(const block of blocks(html,{names:['script'],attr:LD_JSON,ws:false}))
    for(const m of block.inner.matchAll(/"email"\s*:\s*"(?:mailto:)?([^"\s]+@[^"\s]+)"/gi))add(m[1],'structured_data');
  const text=decodeEntities(replaceBlocks(html,{names:['script','style'],after:'name',ws:false})).replace(/\s+/g,' ');
  for(const m of text.matchAll(EMAIL))add(m[0],'text');
  if(hasSpelled(text)){const own=rootDomain(domain).replace(/\.$/,'');
    for(const m of spellOut(text).matchAll(EMAIL)){const [local,h]=m[0].toLowerCase().split('@');
      if(found.has(m[0])||SPELLED_PROSE.test(local)||(own&&rootDomain(h)!==own))continue;add(m[0],'written_out')}}
  const out=new Map();
  for(const [raw,via] of found){const e=raw.trim().toLowerCase().replace(/^\.+|\.+$/g,'');
    if(/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e)&&!/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(e)&&!JUNK_EMAIL.test(e.split('@')[0])&&!/(sentry|wixpress|example\.|domain\.com|email\.com|yourdomain|godaddy|cloudflare)/.test(e)&&!out.has(e))out.set(e,via)}
  return [...out].map(([email,via])=>({email,via}));
}
export function extractEmails(html,opts){return findEmails(html,opts).map(x=>x.email)}
/** Rank an email for editorial outreach on a given publisher domain (higher is better, <0 = reject). */
// Inboxes that never handle editorial suggestions (sales, PR, support, admissions…).
const WRONG_INBOX=/^(press|pr|media|newsroom|sales|plus|enterprise|support|help|helpdesk|customer\w*|care|service|billing|accounts?|invoices?|orders?|returns|inquir(y|ies)|enquir(y|ies)|international\w*|admissions|student\w*|careers|jobs|ads|advertis\w*|sponsor\w*|partner\w*|affiliates?|legal|privacy|data-?protection|dataprivacy|compliance|investors?|ir|hr|security|abuse|donat\w*|giving|membership|events?)\b/;
const EDITORIAL=/^(editor|editorial|editors|content|hello|hi|hey|contact|info|team|write|writers|contribute|submissions?|outreach|blog|news|tips|feedback|webmaster)\b/;
/**
 * Rank an email for an editorial link suggestion (higher is better, <0 = reject).
 * `source`: 'page' (the article itself), 'contact' (contact/about/write-for-us) or 'other'.
 */
export function rankEmail(email,domain,{source='other',author=''}={}){
  const [local,host]=email.split('@');if(!host)return -1;
  const onDomain=sameSite(host,domain)||sameSite(domain,rootDomain(host));
  const freemail=/^(gmail|outlook|hotmail|yahoo|icloud|proton(mail)?|aol|gmx|zoho)\./.test(rootDomain(host));
  if(!onDomain&&!freemail)return -1;
  if(WRONG_INBOX.test(local))return -1;
  let s=onDomain?50:20;
  if(EDITORIAL.test(local))s+=/^(editor|editorial|content|write|contribute|submissions?|blog)/.test(local)?30:22;
  else if(/^[a-z]+([._-][a-z]+)?$/.test(local)&&local.length<=24){
    // A named person: only trust it from the article itself or a contact/about page.
    if(source==='other')return -1;
    s+=18;
    const names=String(author||'').toLowerCase().split(/\s+/).filter(x=>x.length>2);
    if(names.some(n=>local.includes(n)))s+=20; // it's the article's author
  }else if(source==='other')return -1;
  return s;
}

/* ---------- Text features ---------- */
const STOP=new Set('a an and are as at be by for from has have how i in is it its of on or that the this to was what when where which who why will with you your our we can do does not no yes all any more most best top new free vs via into out up about than then them they their there these those just also get got make made use using used one two three four five six seven eight nine ten 2020 2021 2022 2023 2024 2025 2026 2027 guide complete ultimate definitive tips ways things review reviews'.split(' '));
export function tokens(text){return String(text||'').toLowerCase().replace(/[^a-z0-9\s-]/g,' ').split(/[\s-]+/).filter(w=>w.length>2&&!STOP.has(w)&&!/^\d+$/.test(w))}
export function topTerms(text,n=60){
  const tf=new Map(),t=tokens(text);
  for(let i=0;i<t.length;i++){tf.set(t[i],(tf.get(t[i])||0)+1);if(i+1<t.length){const b=t[i]+' '+t[i+1];tf.set(b,(tf.get(b)||0)+1.5)}}
  return [...tf].sort((a,b)=>b[1]-a[1]).slice(0,n).map(x=>x[0]);
}
/** Core phrase from a page title: drops brand suffixes, years and filler. */
export function keyPhrase(title,max=5){
  const core=String(title||'').split(/\s[|–—-]\s|:\s/)[0];
  return tokens(core).slice(0,max).join(' ');
}
export function hashId(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return (h>>>0).toString(36)}
export function randomId(n=10){return [...crypto.getRandomValues(new Uint8Array(n))].map(b=>(b%36).toString(36)).join('')}

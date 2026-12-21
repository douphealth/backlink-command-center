/** Fail-closed recipient eligibility. DNS is not proof of an existing mailbox. */
import {createHash} from 'node:crypto';
import {permissionValid} from './contact-permission.mjs';
import {Resolver} from 'node:dns/promises';
import {stripComments,blocks,replaceBlocks} from './html-blocks.mjs';
import {dropTags,spellOut,hasSpelled,SPELLED_PROSE} from './util.mjs';
// v2 (Nov 2026): the gate reads what discovery reads (Cloudflare-protected links, schema.org email, contact.html/contactus/
// our-team/meet-the-team/masthead pages) and takes an address's context from the page text a reader sees. Bumping it
// re-screens retired prospects for free and makes older mailbox proofs re-verify under the current rules.
export const POLICY_VERSION=2;
/**
 * The address parser's own version (screen_v on a prospect): bumped when the parser reads more published addresses without any
 * rule changing, so retired prospects are re-screened for free (outreach.mjs screenQueue) while live mailbox proofs, which carry
 * POLICY_VERSION, stay valid and no verification credit is spent again. Always >= POLICY_VERSION.
 * v3 (Dec 2026): contact pages named /contacts/, /contact-form/, /contact-page/, /contact-info/, /say-hello/, and addresses
 * written out as "name (at) site (dot) com" ([at], {at}) on the publisher's own host.
 * v4 (Dec 2026): a person's own address on the publisher's contact, about or author page (contact_page_person), so prospects
 * retired with only such an address get their free re-screen.
 */
export const PARSER_VERSION=4;
const DAY=86400000;
const HREF=/href=["']([^"']+)["']/gi;
// Addresses in publisher text, exactly as /[local]+@[a-z0-9.-]+\.[a-z]{2,63}/gi finds them, in linear time. That regex retried
// from every character of a run with no '@' after it, so a 300 KB run of letters took minutes (quadratic). A match can only
// start where a run of local-part characters starts, or exactly where the previous match ended (the regex resumes there even
// inside a run): starting later in the same run reaches the same '@' and fails or succeeds just the same. So one sticky try at
// the resume point, then a search that skips the rest of the run, gives the same matches with each character read O(1) times.
export function emailScanner(cls){
  const here=new RegExp(`[${cls}]+@[a-z0-9.-]+\\.[a-z]{2,63}`,'iy'),next=new RegExp(`(?<![${cls}])[${cls}]+@[a-z0-9.-]+\\.[a-z]{2,63}`,'gi'),inRun=new RegExp(`^[${cls}]$`,'i');
  return function*(text){
    const s=String(text??'');let at=0,m;
    while(at<s.length){
      m=null;if(at>0&&inRun.test(s[at-1])){here.lastIndex=at;m=here.exec(s)}
      if(!m){next.lastIndex=at;m=next.exec(s);if(!m)return}
      yield m;at=m.index+m[0].length;
    }
  };
}
const VISIBLE_EMAIL=emailScanner("a-z0-9.!#$%&'*+/=?^_`{|}~-"),PAGE_EMAIL=emailScanner('a-z0-9._%+-');
const host=s=>String(s||'').toLowerCase().replace(/^www\./,'').replace(/\.$/,'');
export function samePublisher(url,domain){
  try{const u=new URL(url);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password&&!u.port&&host(u.hostname)===host(domain)}catch{return false}
}
export function normalizeEmail(value){
  if(typeof value!=='string'||value.length>254||value!==value.trim())return '';
  const e=value.toLowerCase(),parts=e.split('@');if(parts.length!==2)return '';
  const [local,domain]=parts;
  if(!local||local.length>64||!domain.includes('.')||local.startsWith('.')||local.endsWith('.')||local.includes('..'))return '';
  if(!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local))return '';
  if(!domain.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))||!/\.[a-z]{2,63}$/.test(domain))return '';
  return e;
}
const BAD_LOCAL=/^(?:noreply|no-reply|donotreply|abuse|postmaster|mailer-daemon|sales|press|pr|support|help|service|billing|jobs|careers|hr|privacy|legal|gdpr|dpo|data-?protection|dataprivacy|compliance|dmca|copyright|security|ads|advertis\w*|sponsor\w*|partner\w*|feedback|newsletter|test|example|yourname|email|user|name)(?:[._+-]|$)/i;
const PLACEHOLDER=/(?:^|\.)(?:example\.(?:com|org|net)|invalid|test|localhost|yourdomain\.com|domain\.com)$/;
const EDITOR=/^(?:editor|editors|editorial|submissions?|contribute|content|blog)(?:[._+-]|$)/;
const PURPOSE=/\b(?:editorial|editor|article submissions?|contribut(?:e|ions|ors)|resource suggestions?|suggest (?:an? )?(?:article|resource))\b/i;
// A publisher's published "do not pitch us" notice, in the forms sites actually use (contractions included). The objects
// are named ("unsolicited pitches", "link requests"), so "we do not accept responsibility" or "don't send attachments" pass.
const DENIED=new RegExp(['\\bno (?:unsolicited |link |guest post |sponsored |backlink |seo )?(?:pitches|submissions)\\b',
  '\\bno (?:link|guest[- ]?post|sponsored(?: post)?|backlink|link exchange|link insertion|seo|outreach)s? (?:requests|pitches|emails)\\b',
  "\\b(?:do not|don't|dont|doesn't|does not|never|will not|won't) (?:pitch|solicit|spam)\\b",'\\bdo not contact\\b',
  "\\b(?:do not|don't|dont|doesn't|does not|never|will not|won't|no longer) (?:accept|want|take|consider|respond to|reply to|read|answer)\\s+(?:any\\s+)?(?:unsolicited|guest|sponsored|link|outreach|marketing|seo|promotional|backlink|pitch)\\b[^.!?]{0,30}?\\b(?:pitch(?:es)?|submissions|posts?|requests|e-?mails|messages|insertions|exchanges|content|outreach|solicitations)\\b",
  '\\bnot accept(?:ing)? (?:guest posts|pitches|submissions|unsolicited|link (?:requests|insertions|exchanges))\\b',
  '\\bunsolicited (?:pitches|e-?mails|requests|submissions|messages|link requests)\\s+(?:will be|are|get|may be)\\s+(?:ignored|deleted|discarded|not (?:answered|read|responded to|reviewed))\\b'].join('|'),'i');
const denied=t=>DENIED.test(String(t||'').replace(/[\u2018\u2019]|&rsquo;|&lsquo;/g,"'"));
// Owner decision (Nov 2026): a site's general inbox may be used, strictly: own domain, published on its own
// contact/about page, only when no editorial or named-author address exists, and only after a
// Deliverable mailbox check (catch-all never). Sales/support/privacy etc. stay excluded via BAD_LOCAL.
/** The publisher's own contact/about pages, including the names indie blogs use (/contact-me, /about-me, /work-with-me). */
export const CONTACT_PAGE=/\/(?:contact(?:s|[-_]?(?:us|me|form|page|info))?|about(?:[-_]?us|-me)?|work-with-me|get-in-touch|say-hello|editorial(?:-team)?|editors|team|our-team|meet-the-team|the-team|masthead|write-for-us|contribute)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i;
/**
 * What kind of first-party page a URL is, for the address rules. One definition for the send gate and contact discovery:
 * 'author' (an author's own profile page), 'contact' (contact, about, team and masthead pages) or 'page' (anything else).
 */
export function pageKind(url){
  let path='';try{path=new URL(url).pathname}catch{return 'page'}
  return /\/(?:author|authors|writers?|contributors?)\/[^/]+/i.test(path)?'author':CONTACT_PAGE.test(path)?'contact':'page';
}
export const GENERIC_INBOX=/^(?:hello|hi|contact|info|team|mail|office|enquiries|enquiry|inquiries)$/;
/**
 * Owner decision (Dec 2026): a person's own address (sarah@, sarah.jenkins@, sjenkins@) on the publisher's own domain, published
 * on its contact, about or author page, is a contact route (contact_page_person, ranked above a general inbox): on a one-person
 * blog that is the editor. A local part shaped like a name, not a role; a page listing more than PERSON_MAX such addresses is a
 * staff directory, where nothing says who handles the content, so none of them is used.
 */
export const PERSON_LOCAL=/^[a-z]{2,20}(?:[._-][a-z]{1,20})?$/;
const ROLE_LOCAL=/^(?:admin\w*|webmaster|web|site|www|accounts?|accounting|finance|invoices?|orders?|bookings?|reservations?|events?|members(?:hip)?|subscriptions?|subscribe|shop|store|returns?|marketing|media|reception|admissions|customers?|customer[._-]?\w+|care|studio|design|dev|it|tech|security|compliance|office|enquir\w*|inquir\w*|hello|hi|contact|info|team|mail|editor\w*|submissions?|contribute|content|blog|news|social|community|events|wholesale|trade|team[._-]\w+|hello[._-]\w+|info[._-]\w+|contact[._-]\w+)$/;
export const PERSON_MAX=2;
const decode=s=>String(s||'').replace(/&#x([0-9a-f]+);/gi,(_,v)=>String.fromCodePoint(Math.min(0x10ffff,parseInt(v,16))))
 .replace(/&#([0-9]+);/g,(_,v)=>String.fromCodePoint(Math.min(0x10ffff,Number(v))))
 .replace(/&commat;/gi,'@').replace(/&period;/gi,'.').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&nbsp;/gi,' ');
const plain=s=>decode(dropTags(s).replace(/<>/g,' ')).replace(/\s+/g,' ').trim();
// The page with what a reader never sees as the publisher's own words: comments, scripts, forms, comment and review sections,
// and hidden elements. Linear time on any markup (html-blocks.mjs): an unclosed opener never makes the page rescan itself.
const COMMENT_SECTION=/(?:id|class)=["'][^"']*(?:comment|reviews|testimonial)[^"']*["']/gi,HIDDEN=/\shidden\b|aria-hidden=["']true["']|display\s*:\s*none/gi;
export function cleanPublisherHtml(html){
  let h=stripComments(String(html||'').slice(0,500000));
  h=replaceBlocks(h,{names:['script','style','noscript','template','form']});
  h=replaceBlocks(h,{names:['section','div','li'],attr:COMMENT_SECTION});
  return replaceBlocks(h,{attr:HIDDEN});
}
/** Cloudflare email protection: hex key byte, then the address XOR-ed with it. '' when malformed. */
export function decodeCloudflare(hex){
  if(!/^[0-9a-f]+$/i.test(hex||'')||hex.length<6||hex.length%2)return '';
  const key=parseInt(hex.slice(0,2),16);let e='';for(let i=2;i<hex.length;i+=2)e+=String.fromCharCode(parseInt(hex.slice(i,i+2),16)^key);return e;
}
/**
 * schema.org addresses the publisher states about itself: Organization, Person or ContactPoint nodes whose own url (if any)
 * is on the publisher's domain. Read from the raw page, before scripts are stripped; the node's type, role and name are its context.
 */
const LD_JSON=/type\s*=\s*["']application\/ld\+json["']/gi;
export function structuredEmails(html,domain){
  const out=[],src=stripComments(String(html||'').slice(0,500000));
  for(const b of blocks(src,{names:['script'],attr:LD_JSON})){
    let data;try{data=JSON.parse(b.inner.trim())}catch{continue}
    const walk=(x,key,depth)=>{
      if(depth>8||!x||typeof x!=='object')return;
      if(Array.isArray(x)){for(const y of x.slice(0,200))walk(y,key,depth+1);return}
      const kind=[].concat(x['@type']||[]).map(String).find(t=>/(?:Organization|Person|ContactPoint|Corporation)$/.test(t));
      const about=typeof x.url==='string'?x.url:typeof x['@id']==='string'?x['@id']:'';
      if(kind&&(!/^https?:/i.test(about)||samePublisher(about,domain)))for(const v of [].concat(x.email||[])){
        if(typeof v!=='string')continue;const email=v.replace(/^mailto:/i,'').split('?')[0].trim();
        out.push({email,context:[key==='author'?'author':'',kind,x.contactType,x.name,x.jobTitle,typeof x.description==='string'?x.description.slice(0,200):'',email].filter(t=>typeof t==='string'&&t).join(' ')});
      }
      for(const [k,v] of Object.entries(x))if(k!=='email'&&v&&typeof v==='object')walk(v,k,depth+1);
    };
    walk(data,'',0);
  }
  return out;
}
const CF_LINK=/href\s*=\s*["'][^"']*\/cdn-cgi\/l\/email-protection#([0-9a-f]+)["']/gi,CF_DATA=/data-cfemail\s*=\s*["']([0-9a-f]+)["']/gi,MAILTO=/href\s*=\s*["']mailto:([^"']+)["']/gi;
/** Literal, first-party editorial contacts only; never generate an address pattern. */
export function extractEditorialCandidates(html,url,{domain,author='',source='page',now=Date.now()}={}){
  if(!samePublisher(url,domain))return [];
  const found=new Map();
  // Only an address on the publisher's own host is ever a candidate (RECIPIENT-SAFETY rules 1 and 2): free-webmail and third-party
  // addresses are never used, whatever the page or the words around them say. A "useful contacts" directory (/contacts/) lists
  // other organisations' editors with "editor" next to their webmail address: none of them is this publisher (R4R1-S2).
  const add=(email,context,method)=>{
    const e=normalizeEmail(email);if(!e)return;
    const [local,d]=e.split('@');if(BAD_LOCAL.test(local)||PLACEHOLDER.test(d)||/\.(png|jpg|gif|svg|webp)$/.test(d))return;
    if(host(d)!==host(domain))return;if(denied(context))return;
    const names=author.toLowerCase().split(/[^a-z]+/).filter(x=>x.length>=3),named=names.length>=2&&names.every(x=>local.includes(x));
    const purpose=PURPOSE.test(context),official=source==='contact'||source==='author';let rank=0,role='';
    if(named&&(purpose||source==='author'||/\b(?:author|writer)\b/i.test(context))){rank=100;role='named_author'}
    else if(EDITOR.test(local)&&purpose){rank=official?95:85;role='editorial'}
    else if(official&&purpose){rank=70;role='published_editorial_route'}
    else if(official&&PERSON_LOCAL.test(local)&&!ROLE_LOCAL.test(local)){rank=65;role='contact_page_person'}
    else if(source==='contact'&&GENERIC_INBOX.test(local)){rank=60;role='contact_page_inbox'}
    if(!rank)return;
    const c={email:e,rank,role,source:url,source_type:source,method,observed_at:new Date(now).toISOString(),context:context.slice(0,300)};
    if(!found.has(e)||found.get(e).rank<rank)found.set(e,c);
  };
  // Linked and protected addresses become markers in the page text, so each one's context is the text a reader sees around it
  // (not 180 characters of markup). A Cloudflare-protected address is shown decoded, as the reader's browser shows it.
  const marks=[],mark=(e,method,shown)=>{marks.push({e,method});return ` \u0001${marks.length-1}\u0001 ${shown} `};
  const capture=(re,s)=>{re.lastIndex=0;const m=re.exec(s);re.lastIndex=0;return m};
  let marked=replaceBlocks(cleanPublisherHtml(html).replace(/\u0001/g,' '),{names:['a'],attr:CF_LINK},b=>{const e=decodeCloudflare(capture(CF_LINK,b.attrs)?.[1]);return e?mark(e,'cloudflare_published',e):' '});
  marked=replaceBlocks(marked,{attr:CF_DATA},b=>{const e=decodeCloudflare(capture(CF_DATA,b.attrs)?.[1]);return e?mark(e,'cloudflare_published',e):' '});
  marked=replaceBlocks(marked,{names:['a'],attr:MAILTO},b=>{let e;try{e=decodeURIComponent(decode(capture(MAILTO,b.attrs)[1]).split('?')[0])}catch{return ' '}return mark(e,'mailto',b.inner)});
  const text=plain(marked);
  // A contact, about, team or write-for-us page that asks not to be pitched anywhere on it: no address from that page is used.
  if(source==='contact'&&denied(text.replace(/\u0001\d+\u0001/g,' ')))return [];
  const shown=s=>s.replace(/\u0001(\d+)\u0001/g,(_,n)=>marks[n]?.e||' ');
  for(const m of text.matchAll(/\u0001(\d+)\u0001/g)){const k=marks[m[1]];if(k)add(k.e,shown(text.slice(Math.max(0,m.index-180),m.index+m[0].length+180)),k.method)}
  // A protected address whose element could not be delimited (broken markup) is still read, with the text around it as context.
  for(const m of marked.matchAll(/data-cfemail\s*=\s*["']([0-9a-f]+)["']/gi)){const e=decodeCloudflare(m[1]);if(e)add(e,plain(marked.slice(Math.max(0,m.index-600),m.index+600)).replace(/\u0001\d+\u0001/g,' '),'cloudflare_published')}
  const visible=text.replace(/\u0001\d+\u0001/g,' '),literal=new Set();
  for(const m of VISIBLE_EMAIL(visible)){literal.add(m[0].toLowerCase());add(m[0],visible.slice(Math.max(0,m.index-180),m.index+m[0].length+180),'visible_text')}
  // An address the publisher wrote out ("hello (at) site (dot) com", [at]/{at}, (dot)/[dot]/{dot}) is its published address too.
  // Only those delimited forms are read (never a bare " at "/" dot " in prose, nor "find us (at) site (dot) com"), and only a
  // result on the publisher's own host is kept: decoding never yields a third-party or webmail address. Linear (util.mjs spellOut).
  if(hasSpelled(visible)){const spelled=spellOut(visible);
    for(const m of VISIBLE_EMAIL(spelled)){const e=m[0].toLowerCase();if(literal.has(e)||SPELLED_PROSE.test(e.split('@')[0]))continue;
      add(m[0],spelled.slice(Math.max(0,m.index-180),m.index+m[0].length+180),'written_out')}}
  // Structured data counts only for the publisher's own domain, and never on a page that asks not to be pitched.
  if(!denied(visible))for(const x of structuredEmails(html,domain))add(x.email,x.context,'structured_data');
  // A staff directory (more than PERSON_MAX people's own addresses): nothing says who handles the content, so none of them is used.
  if([...found.values()].filter(c=>c.role==='contact_page_person').length>PERSON_MAX)for(const [e,c] of found)if(c.role==='contact_page_person')found.delete(e);
  return [...found.values()].sort((a,b)=>b.rank-a.rank||a.email.localeCompare(b.email));
}
export function isSuppressed(state,email,domain){
  const e=String(email||'').toLowerCase(),d=host(domain);
  return Object.keys(state.suppression||{}).some(key=>{const k=key.toLowerCase();return k===e||(!k.includes('@')&&(d===host(k)||d.endsWith('.'+host(k))))});
}
/** A screen-only answer (weekend screening with credits that would expire) is never a send proof, whatever it says. */
/**
 * Owner decision (Dec 2026), opt-in: OUTREACH_CATCH_ALL=published. A catch-all mail server accepts every address, so no provider can
 * prove an inbox there, and 198 publishers had retired for it. With the option on, an address the publisher itself publishes on its
 * own site, at its own domain, whose domain has working MX, may be emailed on a "catch_all_published" proof instead: at most
 * OUTREACH_CATCH_ALL_DAILY (default 3, at most 10) such proofs a day, and none for 30 days after any bounce from a catch-all send
 * (catchAllOpen). The proof lasts a day like any other and is accepted, at the SMTP boundary too, only while the option is on:
 * turning it off stops these sends at once. Default off: catch-all never passes, as before.
 */
let CATCH_ALL={mode:'off',daily:0};
let rampEnabled=false;
export function setCatchAllPolicy(env=process.env,{ramp=false}={}){
  rampEnabled=ramp;
  const n=Math.floor(Number(env?.OUTREACH_CATCH_ALL_DAILY));
  CATCH_ALL=env?.OUTREACH_CATCH_ALL==='published'?{mode:'published',daily:Number.isFinite(n)&&n>=1?Math.min(10,n):3}:{mode:'off',daily:0};
  return {...CATCH_ALL};
}
export const catchAllPolicy=()=>({...CATCH_ALL});
setCatchAllPolicy(process.env);
export const CATCH_ALL_PAUSE_DAYS=30,CATCH_ALL_BOUNCE_DAYS=60;
/**
 * Whether a catch-all proof may be issued now: {open, reason, daily, used, left}. Closed when the option is off, while paused, or
 * (pausing it for CATCH_ALL_PAUSE_DAYS) when any address we emailed on a catch-all proof bounced in the last CATCH_ALL_BOUNCE_DAYS.
 */
export function catchAllOpen(state,now=Date.now()){
  const pol=CATCH_ALL,day=new Date(now).toISOString().slice(0,10),used=Number(state?.catch_all_issued?.[day])||0,base={daily:pol.daily,used};
  if(pol.mode!=='published')return {open:false,reason:'off',left:0,...base};
  if(Date.parse(state?.catch_all_paused_until||'')>now)return {open:false,reason:'paused',left:0,...base};
  let oldest=0;
  const weeks=Array.from({length:4},()=>new Set());
  for(const p of Object.values(state?.prospects||{})){
    const h=p?.history||[],sends=h.filter(x=>x?.proof==='catch_all_published');if(!sends.length)continue;
    if(rampEnabled)for(const send of sends){
      const age=now-Date.parse(send.at);
      if(send.mode==='send'&&send.type==='initial'&&age>=DAY&&age<29*DAY&&(send.to||p.email)){
        oldest=Math.max(oldest,age);
        weeks[Math.floor((age-DAY)/(7*DAY))].add(normalizeEmail(send.to||p.email));
      }
    }
    const bounced=h.some(x=>x?.type==='bounce'&&now-Date.parse(x.at)<CATCH_ALL_BOUNCE_DAYS*DAY&&sends.some(s=>Date.parse(s.at)<=Date.parse(x.at)&&(!x.to||normalizeEmail(x.to)===normalizeEmail(s.to))));
    if(bounced){state.catch_all_paused_until=new Date(now+CATCH_ALL_PAUSE_DAYS*DAY).toISOString();return {open:false,reason:'bounced',left:0,...base}}
  }
  // Require ten distinct recipients per completed week and a day for delayed bounces.
  if(rampEnabled)for(const [i,week] of weeks.entries()){
    if(week.size<10||oldest<(i+1)*7*DAY)break;
    base.daily=Math.min(10,base.daily+2);
  }
  return {open:true,reason:null,left:Math.max(0,base.daily-used),...base};
}
/** The proof for a published address on a catch-all server (see setCatchAllPolicy). */
export function catchAllProof(email,{mxClass=null,now=Date.now()}={}){
  return {policy_version:POLICY_VERSION,email,status:'accept_all',provider:'catch_all_published',published:true,mx:true,mx_class:mxClass,
    checked_at:new Date(now).toISOString(),expires_at:new Date(now+DAY).toISOString(),smtp_check:false,accept_all:true,block:false,disposable:false,catch_all:true};
}
export function usableVerification(v,email,now=Date.now()){
  const checked=Date.parse(v?.checked_at||''),expires=Date.parse(v?.expires_at||'');
  if(v?.provider==='catch_all_published')return CATCH_ALL.mode==='published'&&v.policy_version===POLICY_VERSION&&v.email===normalizeEmail(email)&&v.status==='accept_all'&&
    v.published===true&&v.mx===true&&v.disposable===false&&v.block===false&&checked<=now&&now-checked<=DAY&&expires>now&&expires<=checked+DAY;
  if(v?.provider==='delivery_history'&&!(typeof v.message_id==='string'&&v.message_id&&Number.isFinite(Date.parse(v.delivered_at||''))))return false;
  return !!v&&v.policy_version===POLICY_VERSION&&v.email===normalizeEmail(email)&&v.status==='valid'&&v.smtp_check===true&&v.accept_all===false&&v.block===false&&v.disposable===false&&v.screen_only!==true&&checked<=now&&now-checked<=DAY&&expires>now&&expires<=checked+DAY;
}
/**
 * Owner decision (Dec 2026): a follow-up is proven by our own first email. When the first pitch went to this exact address,
 * backed by its own positive verification, at least DELIVERED_MIN_DAYS ago, and nothing has bounced, opted out or been
 * suppressed since, that delivery is the proof: no credit is spent and the publisher's pages are not read again (an address
 * that took our email last week does not need a provider's guess this week). Valid for a day, like any proof, and checked
 * again at SMTP (usableVerification). Returns the proof, or null when a regular check is needed.
 */
export const DELIVERED_MIN_DAYS=2,DELIVERED_MAX_DAYS=30;
export function deliveredProof(p,{state,now=Date.now()}={}){
  const e=normalizeEmail(String(p?.email||'').toLowerCase());
  if(!e||p.status!=='sent'||p.replied_at||!samePublisher(p.email_source,p.domain)||!samePublisher(p.page_url,p.domain)||isSuppressed(state||{},e,p.domain))return null;
  const sent=(p.history||[]).filter(h=>(h.type==='initial'||h.type==='followup')&&h.mode!=='draft');
  const first=sent.find(h=>h.type==='initial');
  if(!first||sent.length!==1||normalizeEmail(String(first.to||'').toLowerCase())!==e||first.verified===false||typeof first.message_id!=='string'||!first.message_id)return null;
  const age=now-Date.parse(first.at);
  if(!(age>=DELIVERED_MIN_DAYS*DAY&&age<=DELIVERED_MAX_DAYS*DAY))return null;
  if((p.history||[]).some(h=>/bounce|failure|refused|opt.?out/i.test(String(h.type||''))))return null;
  const at=new Date(now).toISOString();
  return {ok:true,email:e,
    evidence:{email:e,rank:Number(p.email_rank)||0,role:'delivered',source:p.email_source,source_type:'delivery',method:'delivery_history',observed_at:at,context:''},
    verification:{policy_version:POLICY_VERSION,email:e,status:'valid',provider:'delivery_history',provider_status:'Delivered',checked_at:at,expires_at:new Date(now+DAY).toISOString(),
      smtp_check:true,accept_all:false,block:false,disposable:false,catch_all:false,delivered_at:new Date(Date.parse(first.at)).toISOString(),message_id:first.message_id}};
}
export function hunterVerdict(data,email,now=Date.now()){
  const d=data?.data,valid=d?.email?.toLowerCase()===email&&d.status==='valid'&&d.regexp===true&&d.mx_records===true&&d.smtp_server===true&&d.smtp_check===true&&d.accept_all===false&&d.block===false&&d.disposable===false&&d.gibberish===false;
  return {policy_version:POLICY_VERSION,email,status:valid?'valid':d?.status==='invalid'?'invalid':'unknown',provider:'hunter',provider_status:d?.smtp_server===false?'hunter_smtp_server_unreachable':String(d?.status||'').slice(0,60),
    checked_at:new Date(now).toISOString(),expires_at:new Date(now+DAY).toISOString(),smtp_check:valid,accept_all:d?.accept_all!==false,block:d?.block!==false,disposable:d?.disposable!==false,catch_all:d?.accept_all===true};
}
/**
 * An "unknown" caused by the mail server itself (SMTP/DNS timeout, connection failure, server unavailable, greylisting, a
 * catch-all probe that could not connect or timed out, our verifier's endpoint refused by the server), not by the mailbox:
 * any other address on that server would get the same answer, so it gets no credit this cycle.
 */
const SERVER_UNKNOWN=/^(?:Smtp\w+|Dns\w+|ServerTemporaryUnavailable|ServerDoesNotSupportInternationalMailboxes|LocalSenderAddressRejected|LocalEndPointRejected|MailboxConnectionFailure|MailboxValidationTimeout|CatchAllConnectionFailure|CatchAllValidationTimeout|\w*Greylist\w*|hunter_smtp_server_unreachable)$/i;
export const serverUnknown=v=>v?.status==='unknown'&&!v.catch_all&&!v.reason&&SERVER_UNKNOWN.test(String(v.provider_status||''));
/**
 * How long a stored inconclusive answer stands before another credit may go to that inbox: catch-all 30 days; "unknown" 3 days,
 * doubling for each further unknown (3, 6, 12, 24). A second unknown retires the prospect (verify: mailbox_unknown_repeated).
 */
export const unknownWait=v=>v?.catch_all?30*DAY:v?.status==='unknown'?3*DAY*Math.min(8,2**((v.unknown_count||1)-1)):0;
/**
 * DE/AT/CH: unsolicited business email generally needs prior consent there. A .de/.at/.ch publisher or address, or an
 * address taken from an Impressum/imprint/Kontakt page, is held before any credit is spent unless the owner opts in (OUTREACH_DACH=YES).
 */
const DACH_DOMAIN=/\.(?:de|at|ch)$/i,IMPRINT_PAGE=/(?:^|\/)(?:impressum|imprint|kontakt)(?:[\/._-]|$)/i;
export function jurisdictionHold({domain='',email='',source=''}={}){
  let path='';try{path=new URL(source).pathname}catch{}
  return [domain,String(email||'').split('@')[1]].some(d=>!!d&&DACH_DOMAIN.test(host(d)))||IMPRINT_PAGE.test(path);
}
const CATCH_ALL_OUT=/^(?:catch_all_domain|mailbox_accept_all)$/,FINAL_OUT=/^(?:catch_all_domain|mailbox_accept_all|mailbox_unknown_repeated)$/;
/**
 * Daily verification ledger: counts only (never addresses), so it is safe to publish. unknown_server: the "unknown" verdicts
 * the mail server caused (timeouts, unavailable, greylisting), counted within unknown. no_answer: checks that bought no
 * verdict at all (the job was still pending, or the provider failed after the submission), never counted as unknown.
 * rechecks / recheck_valid: verdicts bought for an address whose last answer was "unknown", and how many of them passed (v8 CV-4).
 */
export const LEDGER_KEYS=['checks','credits','valid','invalid','catch_all','unknown','unknown_server','no_answer','hunter_checks','screen_only','emails_sent','rechecks','recheck_valid','proofs_unused','catch_all_skipped','server_skipped'];
/**
 * v8 CV-6 keys: proofs_unused (send proofs that expired without backing an email, counted on their expiry day), catch_all_skipped
 * and server_skipped (credits not spent on a known catch-all domain, or on a mail server that did not answer this cycle). A row is
 * started with the keys before them and gains these when one is tallied; every published row has all of them (old rows read 0).
 */
const V8_KEYS=new Set(['proofs_unused','catch_all_skipped','server_skipped']);
const ledgerEntry=(date,keys=LEDGER_KEYS.filter(k=>!V8_KEYS.has(k)))=>({date,...Object.fromEntries(keys.map(k=>[k,0]))});
const CATCH_ALL_DAYS=90;
/** Whether `email`'s domain is a known catch-all server (within CATCH_ALL_DAYS), so authorizing it costs no verification credit. */
export function knownCatchAll(state,email,now=Date.now()){
  const d=normalizeEmail(String(email||'').toLowerCase()).split('@')[1]||'';
  const t=d&&state?.catch_all_domains?.[d];
  return !!t&&now-Date.parse(t)<CATCH_ALL_DAYS*DAY;
}
/**
 * Refresh state.verify_ledger (30 days kept; emails_sent recomputed from send history, so it is always the truth) and return
 * the last 14 days plus credits per email over the last 7 (Verifalia credits / emails sent; null when nothing was sent).
 */
export function verifyLedger(state,{now=Date.now(),keep=30,publish=14}={}){
  const day=ms=>new Date(ms).toISOString().slice(0,10),today=day(now),since=n=>day(now-(n-1)*DAY),from=since(keep),sent={},unused={};
  const real=h=>(h?.type==='initial'||h?.type==='followup')&&h.mode!=='draft';
  for(const p of Object.values(state.prospects||{}))for(const h of p?.history||[])if(real(h)){
    const d=String(h.at||'').slice(0,10);if(d>=from&&d<=today)sent[d]=(sent[d]||0)+1}
  // v8 CV-6: a send proof past its expiry is never usable again (usableVerification), so it is removed; one that backed no real
  // email to its address after it was bought is counted once, on its expiry day, as proofs_unused.
  for(const p of Object.values(state.prospects||{})){
    const v=p?.recipient_proof?.verification,exp=Date.parse(v?.expires_at||'');if(!p?.recipient_proof||!(exp<now))continue;
    const to=String(v?.email||p.email||'').toLowerCase(),at=Date.parse(v?.checked_at||'')||0;
    // Delivery-history and catch-all proofs bought no credit, so they are never counted as unused credits.
    if(!['delivery_history','catch_all_published'].includes(v?.provider)&&!(p.history||[]).some(h=>real(h)&&String(h.to||p.email||'').toLowerCase()===to&&Date.parse(h.at||'')>=at)){const d=day(exp);unused[d]=(unused[d]||0)+1}
    delete p.recipient_proof;
  }
  // Catch-all answers are trusted for 90 days (verify() skips the domain): older ones are forgotten.
  for(const [d,t] of Object.entries(state.catch_all_domains||{}))if(!(now-Date.parse(t)<CATCH_ALL_DAYS*DAY))delete state.catch_all_domains[d];
  const by=new Map(),full=date=>ledgerEntry(date,LEDGER_KEYS);
  for(const x of Array.isArray(state.verify_ledger)?state.verify_ledger:[])if(/^\d{4}-\d{2}-\d{2}$/.test(x?.date||'')&&x.date>=from&&x.date<=today)
    by.set(x.date,Object.assign(full(x.date),Object.fromEntries(LEDGER_KEYS.filter(k=>Number.isFinite(x[k])).map(k=>[k,x[k]]))));
  for(const d of [...Object.keys(sent),...Object.keys(unused)])if(d>=from&&d<=today&&!by.has(d))by.set(d,full(d));
  for(const [d,x] of by){x.emails_sent=sent[d]||0;x.proofs_unused+=unused[d]||0}
  state.verify_ledger=[...by.values()].sort((a,b)=>a.date<b.date?-1:1);
  for(const k of ['email_verifier_usage','hunter_usage'])for(const d of Object.keys(state[k]||{}))if(d<from)delete state[k][d];
  const week=state.verify_ledger.filter(x=>x.date>=since(7)),credits=week.reduce((n,x)=>n+x.credits,0),emails=week.reduce((n,x)=>n+x.emails_sent,0);
  return {ledger:state.verify_ledger.filter(x=>x.date>=since(publish)).map(x=>({...x})),credits_per_email:emails?Math.round(credits/emails*100)/100:null};
}
/**
 * Verifalia (verifalia.com): permanent free plan with daily free credits, HTTP Basic auth
 * (credentials never in URLs), REST API v2.6 as used by its official SDK (npm "verifalia" 5.x).
 * Only Deliverable + Success with no disposable flag counts; catch-all (ServerIsCatchAll),
 * Risky and Unknown never authorize a send. Undeliverable is a definitive negative.
 */
export const VERIFALIA_API=['https://api-1.verifalia.com/v2.6','https://api-2.verifalia.com/v2.6','https://api-3.verifalia.com/v2.6'];
export const VERIFALIA_COST={Standard:1,High:2,Extreme:4}; // credits per address (Verifalia result-quality levels)
export function verifaliaVerdict(entry,email,now=Date.now()){
  const e=entry||{},addr=normalizeEmail(String(e.emailAddress||e.inputData||'').toLowerCase());
  const valid=addr===email&&e.classification==='Deliverable'&&e.status==='Success'&&e.isDisposableEmailAddress!==true;
  const catchAll=e.status==='ServerIsCatchAll';
  return {policy_version:POLICY_VERSION,email,status:valid?'valid':addr===email&&e.classification==='Undeliverable'?'invalid':catchAll?'accept_all':'unknown',
    provider:'verifalia',provider_status:String(e.status||'').slice(0,60),provider_class:String(e.classification||'').slice(0,20),checked_at:new Date(now).toISOString(),expires_at:new Date(now+DAY).toISOString(),
    smtp_check:valid,accept_all:!valid,block:!valid,disposable:valid?false:e.isDisposableEmailAddress!==false,catch_all:catchAll};
}
/**
 * Learned verification outcomes by mail-host class (counts only, safe to publish; classes are fixed names from mxClass):
 * how many checks, how many passed, how many were catch-all. Decayed counts are rounded to one decimal.
 */
export function mxClassStats(state){
  const r=x=>Math.round((Number(x)||0)*10)/10,out={};
  for(const [k,v] of Object.entries(state?.verify_stats||{}))if(/^[a-z]{1,20}$/.test(k)&&v&&typeof v==='object')out[k]={n:r(v.n),valid:r(v.valid),catch_all:r(v.catch_all)};
  return out;
}
/** Which kind of mail host serves a domain (from its MX records). Verification pass rates differ a lot by host. */
export function mxClass(records){
  const h=(records||[]).map(r=>String(r?.exchange||'').toLowerCase()).join(' ');
  if(!h.trim())return 'none';
  if(/(^|[ .])(google|googlemail)\.com/.test(h))return 'google';
  if(/outlook\.com|office365|microsoft/.test(h))return 'microsoft';
  if(/zoho\./.test(h))return 'zoho';
  if(/protonmail|proton\.me/.test(h))return 'proton';
  if(/messagingengine\.com/.test(h))return 'fastmail';
  if(/mx\.cloudflare\.net|improvmx|forwardemail|registrar-servers\.com|forwardmx/.test(h))return 'forwarder';
  if(/mimecast|pphosted|proofpoint|barracuda|mailchannels/.test(h))return 'gateway';
  if(/secureserver\.net/.test(h))return 'godaddy';
  return 'other';
}
/**
 * Learned chance that an inbox on this kind of mail host gets a positive verification:
 * (verified+1)/(checked+3), so untried hosts start at 1/3 and are still explored.
 */
export function verifyPassRate(state,cls){
  const s=state?.verify_stats?.[cls];
  if(s&&s.n>0)return (s.valid+1)/(s.n+3);
  const all=Object.values(state?.verify_stats||{}).reduce((a,x)=>({n:a.n+x.n,valid:a.valid+x.valid}),{n:0,valid:0});
  return (all.valid+1)/(all.n+3);
}
/** Learned pass rate of re-checks after an "unknown" answer (state.recheck_stats, kept apart from the class stats); 1/3 untried. */
export const recheckPassRate=state=>{const s=state?.recheck_stats;return ((Number(s?.valid)||0)+1)/((Number(s?.n)||0)+3)};
// Resolver errors (v8 CV-5): our resolver timed out or was refused (our side, re-checked next cycle), or the domain has no MX
// record or does not exist (the same as an empty answer). Anything else stays dns_unverified. Every failure still means no MX: no credit, no send.
const DNS_OUR_SIDE=new Set(['ETIMEOUT','ECONNREFUSED','EREFUSED','ECANCELLED','ECONNRESET','EBADRESP']),DNS_NO_RECORD=new Set(['ENODATA','ENOTFOUND']);
export async function checkMx(domain,resolveMx){
  try{const records=await resolveMx(domain);
    if(!Array.isArray(records)||!records.length)return {ok:false,reason:'no_explicit_mx'};
    if(records.some(r=>r.exchange==='.'||r.exchange===''))return {ok:false,reason:'null_mx'};
    if(!records.some(r=>typeof r.exchange==='string'&&r.exchange.includes('.')))return {ok:false,reason:'unusable_mx'};
    return {ok:true,reason:'mx_present_not_mailbox_proof',class:mxClass(records)};
  }catch(e){return {ok:false,reason:DNS_OUR_SIDE.has(e?.code)?'dns_timeout':DNS_NO_RECORD.has(e?.code)?'no_explicit_mx':'dns_unverified'}}
}
export class RecipientVerifier{
  constructor({state,fetchPage,fetchImpl=fetch,env=process.env,resolveMx,now=()=>Date.now(),requirePermission=false}={}){
    if(!state||typeof fetchPage!=='function')throw Error('Recipient verifier requires state and bounded page fetch');
    Object.assign(this,{state,fetchPage,fetch:fetchImpl,env,now,requirePermission});this.resolveMx=resolveMx||((d)=>new Resolver({timeout:4000,tries:2}).resolveMx(d));
    state.email_verifications??={};state.email_verifier_usage??={};this.pages=new Map();
    this.requests=0;this.serverDown=new Set();this.serverRetry=new Map(); // per cycle: mail domains whose server gave a server-level "unknown", and when it may answer
  }
  /** Configured providers, cheapest first: Verifalia's free daily credits, then Hunter (only with its own daily budget above 0). */
  get providers(){
    const out=[];
    if(this.env.VERIFALIA_USERNAME&&this.env.VERIFALIA_PASSWORD)out.push('verifalia');
    if(this.env.HUNTER_API_KEY&&this.env.HUNTER_API_KEY!=='test-api-key'&&this.hunterLimit>0)out.push('hunter');
    return out;
  }
  get enabled(){return this.env.EMAIL_VERIFICATION_ENABLED==='YES'&&this.providers.length>0&&Number(this.env.EMAIL_VERIFY_DAILY_LIMIT)>0}
  get dailyLimit(){return Math.min(100,Math.max(0,Math.floor(Number(this.env.EMAIL_VERIFY_DAILY_LIMIT)||0)))}
  /** Hunter's own daily budget (default 0 = never used); it never shares Verifalia's counter. */
  get hunterLimit(){return Math.min(50,Math.max(0,Math.floor(Number(this.env.HUNTER_DAILY_LIMIT)||0)))}
  get cost(){return VERIFALIA_COST[Object.hasOwn(VERIFALIA_COST,this.env.VERIFALIA_QUALITY)?this.env.VERIFALIA_QUALITY:'Standard']}
  get allowDach(){return this.env.OUTREACH_DACH==='YES'}
  /** 'reuse' when p already holds a usable catch-all proof for c.email (never double-counted), 'ok' when a new one may be issued, 'cap' when today's limit stops it, else null. */
  catchAllFor(c,p){
    const d=String(c?.email||'').split('@')[1]||'';
    if(!d||!samePublisher('https://'+d+'/',p.domain)||!samePublisher(c.source,p.domain))return null; // their own address, found on their own site
    this.catchAll??=catchAllOpen(this.state,this.now());if(!this.catchAll.open)return null;
    const prev=p?.recipient_proof?.verification;
    if(prev?.provider==='catch_all_published'&&usableVerification(prev,c.email,this.now()))return 'reuse';
    return this.catchAll.left>0?'ok':'cap';
  }
  issueCatchAll(c,mx){
    const day=new Date(this.now()).toISOString().slice(0,10),u=this.state.catch_all_issued??={};
    for(const k of Object.keys(u))if(k<new Date(this.now()-14*DAY).toISOString().slice(0,10))delete u[k];
    u[day]=(Number(u[day])||0)+1;this.catchAll.left--;this.catchAll.used++;
    return {ok:true,email:c.email,evidence:c,verification:catchAllProof(c.email,{mxClass:mx?.class||null,now:this.now()})};
  }
  day(){return new Date(this.now()).toISOString().slice(0,10)}
  /** Add counts to today's verification ledger (counts only). */
  tally(add){
    const date=this.day();let l=this.state.verify_ledger;if(!Array.isArray(l))l=this.state.verify_ledger=[];
    let x=l.find(e=>e?.date===date);if(!x)l.push(x=ledgerEntry(date));
    for(const [k,n] of Object.entries(add))x[k]=(Number(x[k])||0)+n;
  }
  /** Count one provider request against that provider's own daily cap (uncertain calls count too). */
  spend(provider='verifalia',{cost=1,screen=false}={}){
    const day=this.day(),hunter=provider==='hunter',usage=hunter?(this.state.hunter_usage??={}):this.state.email_verifier_usage,limit=hunter?this.hunterLimit:this.dailyLimit;
    if((usage[day]||0)>=limit)return false;usage[day]=(usage[day]||0)+1;this.requests++;
    this.tally({checks:1,...(hunter?{hunter_checks:1}:{credits:cost}),...(screen?{screen_only:1}:{})});return true;
  }
  /**
   * How many more checks can run today without paying: min(owner's daily limit, live free credits) on Verifalia, plus
   * Hunter's own budget (never for screening). Reading the balance is free.
   */
  async creditsLeft({screen=false}={}){
    if(!this.enabled)return 0;const day=this.day();let n=0;
    if(this.providers.includes('verifalia')&&!this.verifaliaOff){
      const left=Math.max(0,this.dailyLimit-(this.state.email_verifier_usage[day]||0));
      // A screen never backs a send, so it only ever uses free credits that would otherwise expire, even with VERIFALIA_ALLOW_PAID=YES.
      if(this.env.VERIFALIA_ALLOW_PAID==='YES'&&!screen)n+=left;
      else if(!await this.verifaliaBalance())n+=Math.min(left,Math.floor(Math.max(0,this.verifaliaFree)/this.cost));
    }
    if(!screen&&this.providers.includes('hunter'))n+=Math.max(0,this.hunterLimit-(this.state.hunter_usage?.[day]||0));
    return n;
  }
  /** The MX check of a mail domain, looked up once a run (the queue ranking and the gate of every inbox there share it). */
  mx(d){this.mxResult??=new Map();if(!this.mxResult.has(d))this.mxResult.set(d,checkMx(d,this.resolveMx));return this.mxResult.get(d)}
  /** Free DNS lookup: the mail-host class of an address's domain (cached for the run); null when the lookup itself failed. */
  async mxClassOf(email){
    const d=String(email||'').split('@')[1];if(!d)return null;
    const r=await this.mx(d);return r.ok?r.class:['dns_unverified','dns_timeout'].includes(r.reason)?null:'none';
  }
  /**
   * screen: a weekend screen with Verifalia credits that would otherwise expire. Its answer is stored as screen_only,
   * which usableVerification never accepts, so it can never back a send; Hunter's budget is never used for it.
   */
  async mailbox(email,{mxClass:cls,screen=false}={}){
    if(!this.enabled)return {status:'unknown',reason:'verifier_not_configured'};
    const key=createHash('sha256').update(email).digest('hex'),cached=this.state.email_verifications[key],nowMs=this.now();
    if(usableVerification(cached,email,nowMs))return cached;
    // Don't buy the same inconclusive answer again: unknown for 3 days, catch-all for 30.
    // An address that stays "unknown" waits twice as long each time (3, 6, 12, 24 days) instead of costing a credit every 3 days.
    const age=cached?nowMs-Date.parse(cached.checked_at):Infinity;
    const wait=unknownWait(cached);
    if(wait&&age<wait)return {...cached,reason:'recently_inconclusive',retry_after:new Date(Date.parse(cached.checked_at)+wait).toISOString()};
    const ps=this.providers,before=this.requests;let v=null,vReason=null,hReason=null;
    if(ps.includes('verifalia')){const r=await this.verifalia(email,{screen});if(r.verdict)v=r.verdict;else vReason=r.reason}
    else if(screen)vReason='verification_budget_exhausted'; // screening only ever uses Verifalia's free credits
    // Hunter, within its own budget: a second opinion when Verifalia could not decide (Unknown, not catch-all, not Risky), or the
    // fallback when Verifalia cannot answer today (free credits used up, not configured, login or outage). It passes only valid + not accept-all.
    if(!screen&&ps.includes('hunter')&&(v?v.status==='unknown'&&!v.catch_all&&v.provider_class!=='Risky':vReason!=='verification_pending')){
      const r=await this.hunter(email);
      if(r.verdict){if(!v||r.verdict.status!=='unknown'||r.verdict.catch_all)v=r.verdict}else hReason=r.reason;
    }
    if(this.requests>before)this.tally({[!v?'no_answer':v.status==='valid'?'valid':v.status==='invalid'?'invalid':v.catch_all?'catch_all':'unknown']:1,...(serverUnknown(v)?{unknown_server:1}:{})});
    // A verdict for an address whose last answer was "unknown" is a re-check: counted on its own too, so re-checks are ranked by
    // what they actually yield (outreach.mjs creditValue). Kept out of verify_stats, which already counts it once.
    if(v&&this.requests>before&&cached?.status==='unknown'){const r=this.state.recheck_stats??={n:0,valid:0};if(r.n>=200){r.n/=2;r.valid/=2}r.n++;if(v.status==='valid')r.valid++;
      this.tally({rechecks:1,...(v.status==='valid'?{recheck_valid:1}:{})})}
    // Out of credits on Verifalia wins over a Hunter error, so the caller stops for the day instead of trying every inbox.
    if(!v)return {status:'unknown',reason:vReason&&(/credits_used_up|budget_exhausted/.test(vReason)||!hReason)?vReason:hReason||vReason||'verification_unavailable'};
    if(screen)v.screen_only=true;
    if(v.status==='unknown'&&cached?.status==='unknown')v.unknown_count=(cached.unknown_count||1)+1;
    this.state.email_verifications[key]=v;
    // Learn which mail hosts actually verify (and which are catch-all), so credits go where a "deliverable" answer is likely.
    if(cls){const st=(this.state.verify_stats??={})[cls]??={n:0,valid:0};if(st.n>=200){st.n/=2;st.valid/=2;if(st.catch_all)st.catch_all/=2}st.n++;if(v.status==='valid')st.valid++;if(v.catch_all)st.catch_all=(st.catch_all||0)+1}
    if(v.status==='invalid'){this.state.suppression??={};this.state.suppression[email]={reason:'Mailbox verifier returned invalid',at:new Date(nowMs).toISOString()}}
    if(v.catch_all){this.state.catch_all_domains??={};this.state.catch_all_domains[email.split('@')[1]]=new Date(nowMs).toISOString()}
    return v;
  }
  async hunter(email){
    if(!this.spend('hunter'))return {reason:'verification_budget_exhausted',stop:true};
    try{const response=await this.fetch('https://api.hunter.io/v2/email-verifier?email='+encodeURIComponent(email),{headers:{'X-API-KEY':this.env.HUNTER_API_KEY,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(25000)});
      if(response.status!==200)return {reason:'verification_unavailable'};
      return {verdict:hunterVerdict(await response.json(),email,this.now())};
    }catch{return {reason:'verification_unavailable'}}
  }
  /** One Verifalia API call. Only idempotent GET/DELETE fail over to another endpoint; a POST is never re-sent. */
  async vcall(method,path,body){
    const auth='Basic '+Buffer.from(`${this.env.VERIFALIA_USERNAME}:${this.env.VERIFALIA_PASSWORD}`).toString('base64');
    for(const base of method==='POST'?VERIFALIA_API.slice(0,1):VERIFALIA_API){
      try{const r=await this.fetch(base+path,{method,headers:{Authorization:auth,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(45000)});
        if(r.status>=500&&method!=='POST')continue;return r}
      catch{if(method==='POST')return null}
    }
    return null;
  }
  /**
   * 401 = the login itself failed (wrong username/password, unconfirmed account, or 2FA on the user);
   * 403 = login is fine but the user lacks a permission (per Verifalia's SDK: AuthorizationError).
   * Recorded (no credentials) so the dashboard can say exactly what to change.
   */
  verifaliaDenied(status,endpoint){
    const error=status===403?'permission_denied':'login_rejected';
    this.verifaliaOff='verifalia_'+error;
    this.state.verifier_balance={provider:'verifalia',error,http_status:status,endpoint,checked_at:new Date(this.now()).toISOString()};
    return {reason:this.verifaliaOff};
  }
  /** Live free-credit balance (a free GET), read once per run and again when the UTC day changes. Returns a failure, or null when known. */
  async verifaliaBalance(){
    const day=this.day();if(this.verifaliaDay!==day){this.verifaliaFree=null;this.verifaliaDay=day}
    if(this.verifaliaFree!=null)return null;
    const b=await this.vcall('GET','/credits/balance');
    if(b?.status===401||b?.status===403)return this.verifaliaDenied(b.status,'credits_balance');
    const bal=b?.status===200?await b.json().catch(()=>null):null;
    if(!bal)return {reason:'verifalia_unavailable'};
    this.verifaliaFree=Number(bal.freeCredits)||0;
    this.state.verifier_balance={provider:'verifalia',free_credits:this.verifaliaFree,reset_in:bal.freeCreditsResetIn||null,checked_at:new Date(this.now()).toISOString()};
    return null;
  }
  async verifalia(email,{screen=false}={}){
    if(this.verifaliaOff)return {reason:this.verifaliaOff};
    // Standard (1 credit) by default: twice as many free checks per day as High; a Deliverable answer is still a
    // positive mailbox check, and inconclusive answers hold. VERIFALIA_QUALITY=High|Extreme for more passes.
    const quality=Object.hasOwn(VERIFALIA_COST,this.env.VERIFALIA_QUALITY)?this.env.VERIFALIA_QUALITY:'Standard',cost=VERIFALIA_COST[quality];
    // Free credits only, unless the owner explicitly allows paid credit packs: this provider can never cost money by default.
    // Each day spends min(owner's daily limit, live free credits).
    // A weekend screen (screen) never backs a send: it uses free credits only, whatever VERIFALIA_ALLOW_PAID says.
    const paid=this.env.VERIFALIA_ALLOW_PAID==='YES'&&!screen;
    if(!paid){
      const failed=await this.verifaliaBalance();if(failed)return failed;
      if(this.verifaliaFree<cost)return {reason:'verifalia_free_credits_used_up'};
    }
    if(!this.spend('verifalia',{cost,screen}))return {reason:'verification_budget_exhausted',stop:true};
    // Verifalia spends its free daily credits first, also with paid credits allowed: the known free balance goes down either way,
    // so a screen (free credits only) never runs on a paid credit.
    if(this.verifaliaFree!=null){this.verifaliaFree=Math.max(0,this.verifaliaFree-cost);if(this.state.verifier_balance)this.state.verifier_balance.free_credits=this.verifaliaFree}
    const res=await this.vcall('POST','/email-validations?waitTime=30000',{entries:[{inputData:email}],quality});
    if(!res)return {reason:'verification_unavailable'};
    if(res.status===401||res.status===403)return this.verifaliaDenied(res.status,'submit_validation');
    if(res.status===402){this.verifaliaFree=0;this.verifaliaOff='verifalia_no_credits';return {reason:this.verifaliaOff}}
    if(res.status!==200&&res.status!==202)return {reason:'verification_unavailable'};
    let job=await res.json().catch(()=>null);const id=job?.overview?.id;
    for(let i=0;i<2&&id&&job?.overview?.status!=='Completed';i++){
      const r=await this.vcall('GET',`/email-validations/${encodeURIComponent(id)}?waitTime=30000`);
      if(!r||(r.status!==200&&r.status!==202))break;job=await r.json().catch(()=>null);
    }
    // Data minimisation: the job (with the address) is deleted from Verifalia once read.
    if(id)await this.vcall('DELETE',`/email-validations/${encodeURIComponent(id)}`).catch(()=>null);
    if(job?.overview?.status!=='Completed')return {reason:'verification_pending'};
    return {verdict:verifaliaVerdict(job.entries?.data?.[0],email,this.now())};
  }
  async page(url,domain){
    if(!samePublisher(url,domain))return null;if(this.pages.has(url))return this.pages.get(url);
    // Pages that did not load are remembered with their status, so a timeout or 5xx is not mistaken for "no address published".
    const missed=(url,status)=>{(this.missed??=new Map()).set(url,status);return null};
    const pending=Promise.resolve().then(()=>this.fetchPage(url,{timeout:8000,maxBytes:300000,redirects:2})).then(r=>r.status===200&&r.body&&samePublisher(r.url,domain)?r:missed(url,r?.status||0)).catch(()=>missed(url,0));
    this.pages.set(url,pending);return pending;
  }
  /**
   * screenOnly: apply every free, first-party rule (pages, address type, suppression) and stop before DNS and
   * the paid mailbox check. Used to clean the ready queue without spending verification credits.
   * prescreen: weekend screening with free credits that would otherwise expire. It runs the full check but never returns
   * ok (no proof, no `verification`): `screened` says what the mailbox check found, for ranking and retiring only.
   */
  async verify(p,{followup=false,deadline=Infinity,screenOnly=false,prescreen=false}={}){
    // `detail` says exactly why (no addresses): it is aggregated on the dashboard to tune the pipeline.
    const fail=(reason,detail,extra)=>({ok:false,reason,...(detail?{detail}:{}),...(extra||{})}),published=new Set();let fetched=0;if(isSuppressed(this.state,p.email,p.domain))return fail('suppressed');
    if(this.requirePermission&&!screenOnly&&!permissionValid(p,{now:this.now()}))return fail('recipient_permission_required','recipient_permission_required');
    // A follow-up to an address our first email reached: that delivery is its proof (deliveredProof), no credit and no page read.
    if(followup&&!screenOnly&&!prescreen){const d=deliveredProof(p,{state:this.state,now:this.now()});if(d)return d}
    if(!this.enabled&&!screenOnly)return fail('verifier_not_configured');if(!samePublisher(p.page_url,p.domain))return fail('publisher_mismatch','publisher_mismatch');
    // DE/AT/CH publishers and Impressum-sourced addresses: held before any page fetch or credit unless the owner opted in.
    if(!screenOnly&&!this.allowDach&&jurisdictionHold({domain:p.domain,source:p.email_source}))return fail('jurisdiction_consent_required','jurisdiction_consent_required');
    const origin=new URL(p.page_url).origin,queue=[p.email_source,p.page_url,origin+'/',origin+'/contact/',origin+'/contact-us/',origin+'/about/'],seen=new Set(),candidates=new Map();
    while(queue.length&&seen.size<6&&this.now()<deadline){
      const url=queue.shift();if(!url||seen.has(url)||!samePublisher(url,p.domain))continue;seen.add(url);
      const page=await this.page(url,p.domain);if(!page)continue;fetched++;
      for(const m of PAGE_EMAIL(cleanPublisherHtml(page.body))){const e=normalizeEmail(m[0].toLowerCase());if(e&&host(e.split('@')[1])===host(p.domain))published.add(e)}
      const source=pageKind(url);
      for(const c of extractEditorialCandidates(page.body,page.url,{domain:p.domain,author:p.author||'',source,now:this.now()}))if(!candidates.has(c.email)||candidates.get(c.email).rank<c.rank)candidates.set(c.email,c);
      for(const b of blocks(cleanPublisherHtml(page.body),{names:['a'],attr:HREF,ws:false})){
        HREF.lastIndex=0;const href=HREF.exec(b.attrs)?.[1];HREF.lastIndex=0;
        let link;try{link=new URL(decode(href),url).href}catch{continue}
        if(samePublisher(link,p.domain)&&/contact|editorial|editors|team|about|author|write-for-us|contribute/i.test(link+' '+plain(b.inner))&&!/advertis|sponsor|partner/i.test(link))queue.unshift(link);
      }
    }
    const hasContact=(p.history||[]).some(h=>h.type==='initial'&&h.mode!=='draft');
    let ranked=[...candidates.values()].filter(c=>(!followup&&!hasContact)||c.email===normalizeEmail(p.email)).sort((a,b)=>b.rank-a.rank);
    // A general inbox is a last resort: never used while an editorial or named-author address exists.
    if(ranked.some(c=>c.role!=='contact_page_inbox'))ranked=ranked.filter(c=>c.role!=='contact_page_inbox');
    // The page the address was found on did not load (timeout, 5xx, network): absence elsewhere proves nothing, so it is not a publisher-side verdict.
    const st=this.missed?.get(p.email_source),sourceMissed=!!p.email_source&&this.missed?.has(p.email_source)&&(st===0||st===429||st>=500);
    if(!ranked.length)return fail('no_published_editorial_contact',!fetched?'publisher_pages_unreachable':published.size?'only_non_editorial_inbox_published':sourceMissed?'email_source_unreachable':'no_email_published');
    if(screenOnly){const c=ranked.find(x=>!isSuppressed(this.state,x.email,p.domain));return c?{ok:true,screened:true,email:c.email,evidence:c}:fail('no_published_editorial_contact','suppressed')}
    // retries[i]: when the inbox behind outcomes[i] can give a different answer (null: it may be checked again next cycle).
    let attempted=0;const outcomes=[],retries=[],out=(o,retry=null)=>{outcomes.push(o);retries.push(retry)};
    for(const c of ranked){if(++attempted>3||this.now()>=deadline)break;if(isSuppressed(this.state,c.email,p.domain)){out('suppressed');continue}
      if(this.requirePermission&&!permissionValid(p,{email:c.email,source:c.source,now:this.now()})){out('recipient_permission_required');continue}
      const d=c.email.split('@')[1];
      if(!this.allowDach&&jurisdictionHold({email:c.email,source:c.source})){out('jurisdiction_consent_required');continue} // costs no credit
      // A catch-all mail server accepts every address, so no provider can prove this inbox: don't spend a credit.
      const seenCatchAll=this.state.catch_all_domains?.[d];if(seenCatchAll&&this.now()-Date.parse(seenCatchAll)<CATCH_ALL_DAYS*DAY){
        // With OUTREACH_CATCH_ALL=published: this published address may go out on a catch-all proof (no credit, only the free MX check).
        const ca=!prescreen&&this.catchAllFor(c,p);if(ca){if(ca==='cap'){out('catch_all_daily_cap');continue}const mx=await this.mx(d);if(!mx.ok){out('mx_'+mx.reason);continue}return ca==='reuse'?{ok:true,email:c.email,evidence:c,verification:p.recipient_proof.verification}:this.issueCatchAll(c,mx)}
        this.tally({catch_all_skipped:1});out('catch_all_domain');continue}
      // This cycle the server already timed out or was unavailable: another address there would get the same answer. It waits as
      // long as the inbox whose server did not answer, so the prospect cools instead of costing a credit next cycle (v8 CV-2).
      if(this.serverDown.has(d)){this.tally({server_skipped:1});out('mailbox_unknown_server',this.serverRetry.get(d)||null);continue}
      const mx=await this.mx(d);if(!mx.ok){out('mx_'+mx.reason);continue}
      const v=await this.mailbox(c.email,{mxClass:mx.class,screen:prescreen});
      if(prescreen&&v.status==='valid'&&!v.reason)return {ok:false,reason:'screen_only',screened:'valid',email:c.email,outcomes:[...outcomes,'mailbox_valid']};
      if(!prescreen&&usableVerification(v,c.email,this.now()))return {ok:true,email:c.email,evidence:c,verification:v};
      if(v.catch_all){const ca=!prescreen&&this.catchAllFor(c,p);if(ca){if(ca==='cap'){out('catch_all_daily_cap');continue}return ca==='reuse'?{ok:true,email:c.email,evidence:c,verification:p.recipient_proof.verification}:this.issueCatchAll(c,mx)}}
      if(v.reason==='recently_inconclusive'){out('mailbox_recently_inconclusive',v.retry_after||null);continue}
      // A fresh "unknown" from this inbox itself. The second one (the stored answer keeps them at least 3 days apart), server-level
      // or mailbox-level, means this inbox will not be verified: it retires the prospect instead of costing a credit every 3-24 days.
      const fresh=v.status==='unknown'&&!v.reason&&!v.catch_all,server=serverUnknown(v);
      if(server){this.serverDown.add(d);const at=Date.parse(v.checked_at)+unknownWait(v);if(Number.isFinite(at))this.serverRetry.set(d,new Date(at).toISOString())}
      if(fresh&&(v.unknown_count||1)>=2){out('mailbox_unknown_repeated');continue}
      // A first one waits like the stored answer does, so the prospect is not visited again for a cached answer (no credit, no use).
      if(fresh){const at=Date.parse(v.checked_at)+unknownWait(v);out(server?'mailbox_unknown_server':'mailbox_unknown',Number.isFinite(at)?new Date(at).toISOString():null);continue}
      out(v.status==='unknown'?'mailbox_'+(v.reason||'unknown'):'mailbox_'+v.status);
    }
    // A catch-all answer or a repeated unknown retires the prospect at once, so it is the reason only when every inbox tried ended that way.
    const other=FINAL_OUT.test(outcomes[0]||'')?outcomes.find(o=>!FINAL_OUT.test(o)&&o!=='suppressed'):null,detail=other||outcomes[0]||'time_budget';
    if(prescreen){const tried=outcomes.filter(o=>o!=='suppressed');
      return {ok:false,reason:'screen_only',detail,outcomes,screened:!tried.length?'held':tried.every(o=>o==='mailbox_invalid')?'invalid':tried.every(o=>CATCH_ALL_OUT.test(o)||o==='mailbox_invalid')?'catch_all':'unknown'}}
    // Every inbox that may still pass is waiting for a stored answer to expire: the prospect waits until the first of them can change.
    const open=retries.filter((r,i)=>!FINAL_OUT.test(outcomes[i])&&!['suppressed','mailbox_invalid'].includes(outcomes[i]));
    const retryAfter=open.length&&open.every(Boolean)?open.reduce((a,b)=>Date.parse(a)<=Date.parse(b)?a:b):null;
    return fail('no_verified_mailbox',detail,retryAfter?{retry_after:retryAfter}:null);
  }
}

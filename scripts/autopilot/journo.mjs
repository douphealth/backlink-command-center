/**
 * Journalist requests (#journorequest): the one acquisition channel where the publisher asked for a source first, so it is not
 * cold outreach. A quoted expert usually gets a credit link from a real publication (Country Living, Hello!, Women's Fitness...),
 * which is editorial and fine under Google's spam policies; no exchange or payment is involved.
 *
 * Each cycle reads the newest public Mastodon posts tagged #journorequest (mastodon.social and journa.host tag timelines, no login)
 * and the newest public Bluesky posts with it (public AppView, no login; logged-out search returns the
 * newest 100 posts, about three weeks, so a cycle every few hours sees all of them), keeps those that ask for an expert or
 * advice on a topic one of our sites covers, and writes the owner a Gmail draft per match: the brief, the journalist's contact,
 * our best matching page and a short answer outline. Speed decides these (Qwoted, Trends in Media 2025: pitches within 1 hour
 * succeed far more often than after 48 hours), so matches arrive as drafts every cycle and a GitHub alert (code journo_requests).
 *
 * Nothing is sent: the owner writes the first-hand answer and sends it (a quote needs real expertise; no AI-written answer).
 * Post text is untrusted input: it is only matched by words and copied into a plain-text draft, never given to a model or a URL
 * fetcher. Published from here: counts only.
 */
import {subjectWords,stem,GENERIC} from './topical.mjs';
import {rootDomain,hostOf} from './util.mjs';

export const JOURNO_SEARCH='https://api.bsky.app/xrpc/app.bsky.feed.searchPosts';
export const JOURNO_QUERIES=['journorequest'];
/** Mastodon servers whose public tag timeline is read too (no login): the largest general server, and journa.host, run for journalists. */
export const JOURNO_MASTODON=['https://mastodon.social','https://journa.host'];
/** A request older than this is skipped: answers after two days rarely land. */
export const JOURNO_MAX_AGE_H=48;
/** Drafts written per cycle at most (the rest wait for the next cycle, newest first). */
export const JOURNO_DRAFTS_PER_CYCLE=6;
/** Requests remembered (seen or drafted) this long, so a post is handled once. */
const KEEP_DAYS=21,H=36e5,DAY=864e5;

// A request must ask for knowledge (an expert, a professional, advice or comment), not for case studies or products to review.
const EXPERT=/\b(?:experts?|specialists?|professionals?|advice|tips|comment|insights?|recommend\w*|trainers?|PTs?|coach(?:es)?|nutritionists?|dietitians?|gardeners?|horticultur\w*|botanists?|vets?|veterinar\w*|consultants?|marketers?|psychologists?|exterminators?|engineers?|developers?|founders?|analysts?|lawyers?|solicitors?|advisers?|advisors?)\b/i;
// Product and gift round-ups want samples, not sources; stories want members of the public.
const NOT_EXPERT=/\b(?:round-?ups?|gift guides?|samples?|products? (?:for|to) (?:review|feature)|PR samples|share your (?:story|experience)|case stud(?:y|ies)|real-life stories)\b/i;
// An explicit ask for an expert wins over a request that also wants stories ("experts, real-life stories and...").
const EXPERT_NOUN=/\b(?:experts?|specialists?|professionals?|trainers?|PTs?|coach(?:es)?|nutritionists?|dietitians?|gardeners?|horticulturists?|botanists?|vets?|consultants?|marketers?|psychologists?|exterminators?|engineers?|developers?|analysts?|advisers?|advisors?)\b/i;
const EMAIL=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
// Words too broad to tie a request to one of our sites on their own.
const BROAD=new Set([...'expert experts wanted share story feature piece article journalist request media comment advice tip need looking magazine news paper online uk us people best way ways year christmas deadline email reply brief new right now hello calling journorequest'.split(' ').map(stem),...GENERIC]);
// "AI" is two letters, below subjectWords' minimum: it is read as one token.
const prep=t=>String(t||'').replace(/https?:\/\/\S+/g,' ').replace(/#\w+/g,' ').replace(/\bA\.?I\b/g,' aitech ');
const words=t=>subjectWords(prep(t)).filter(w=>!BROAD.has(w));
// The text as a sequence of stemmed words, for "<beat> expert" adjacency.
const seq=t=>prep(t).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
const NOUN_STEMS=new Set('expert specialist professional trainer pt coach nutritionist dietitian gardener horticulturist botanist vet consultant marketer psychologist exterminator engineer developer analyst adviser advisor'.split(' ').flatMap(w=>[w,w+'s']).map(stem));

/** The beats a journalist would name for each site (its topic alone is too narrow: "running shoes" never meets "fitness expert").
 *  A site not listed here is matched on its topic words. Words only: they are stemmed and compared as whole words. */
export const BEATS={
  'gearuptofit.com':'fitness exercise workout workouts running runner runners trainer trainers PT PTs gym strength cardio marathon sneakers shoes',
  'plantastichaven.com':'houseplant houseplants plant plants indoor gardening gardener gardeners horticulturist horticulture',
  'frenchyfab.com':'dog dogs puppy puppies pet pets bulldog bulldogs breed',
  'micegoneguide.com':'mice mouse rodent rodents pest pests infestation vermin',
  'affiliatemarketingforsuccess.com':'affiliate affiliates blogging blogger bloggers seo creator creators monetisation monetization',
  'efficientgptprompts.com':'chatgpt prompt prompts llm llms generative AI',
  'openclaw-skillshub.com':'agentic agents automation',
  'gearuptogrow.com':'study studying student students revision exam exams memory productivity',
  'mysticaldigits.com':'numerology astrology spiritual',
  'stainsolver.shop':'stain stains cleaning',
  'checkthetag.shop':'laundry washing clothes fabric fabrics',
  'cabinvolt.shop':'airline airlines battery batteries flying',
  'bordercover.shop':'car insurance driving abroad',
  'borderwise.online':'car rental hire driving abroad',
  'fixorrefund.shop':'consumer consumers refund refunds',
  'solarpayback.shop':'solar panels energy',
  'buyonce.site':'smart home subscription subscriptions',
  'stopthat.shop':'notifications smartphone',
  'imagealchemy.app':'image images compression photos',
  'signalroom.store':'saas outage outages',
  'tenderatlas.shop':'procurement tender tenders',
};

/** Per site: its topic words and the words of its ranked pages' titles (the pages a journalist could be pointed to). */
export function siteProfiles(sites,ranked=[]){
  return sites.map(s=>{
    const topic=new Set(words(BEATS[s.domain]||s.topic)),pages=ranked.filter(r=>rootDomain(hostOf(r.url))===rootDomain(s.domain)&&r.url)
      .map(r=>({url:r.url,title:String(r.title||r.h1||''),w:new Set(words(`${r.title||''} ${r.h1||''}`))}));
    const vocab=new Set([...topic,...pages.flatMap(p=>[...p.w])]);
    return {domain:s.domain,topic,pages,vocab};
  }).filter(p=>p.topic.size);
}

/** Best site and page for a request, or null. A match needs an expert ask, then either a beat word right before an expert noun
 *  ("fitness expert", "gardening experts", "AI engineer") or two beat words of the same site anywhere in the request. The site
 *  with the most beat and page-title words wins, and the page sharing most words with the request is the one to cite. */
export function matchRequest(text,profiles){
  if(!EXPERT.test(text)||(NOT_EXPERT.test(text)&&!EXPERT_NOUN.test(text)))return null;
  const w=new Set(words(text)),sq=seq(text);let best=null;
  const named=new Set();for(let i=0;i<sq.length;i++)if(NOUN_STEMS.has(sq[i]))for(let k=Math.max(0,i-3);k<i;k++)named.add(sq[k]);
  for(const p of profiles){
    const topicHits=[...p.topic].filter(x=>w.has(x)),vocabHits=[...p.vocab].filter(x=>w.has(x));
    if(!(topicHits.some(x=>named.has(x))||topicHits.length>=2))continue;
    const page=p.pages.map(g=>({...g,n:[...g.w].filter(x=>w.has(x)).length})).sort((a,b)=>b.n-a.n)[0];
    const score=topicHits.length*3+vocabHits.length+(page?.n||0);if(best&&score===best.score)continue;
    if(!best||score>best.score)best={site:p.domain,score,words:vocabHits,page:page?.n?page.url:(p.pages[0]?.url||`https://${p.domain}/`),page_title:page?.n?page.title:(p.pages[0]?.title||'')};
  }
  return best;
}

const webUrl=post=>{const m=String(post?.uri||'').match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/);return m?`https://bsky.app/profile/${post.author?.handle||m[1]}/post/${m[2]}`:''};
const briefLinks=rec=>[...new Set((rec?.facets||[]).flatMap(f=>(f.features||[]).filter(x=>/#link$/.test(x.$type||'')).map(x=>x.uri)).filter(u=>/^https:\/\//.test(u||'')))].slice(0,3);

const UA={'user-agent':'LinkForge-Autopilot (+https://backlink-command-center.pages.dev)'};
const unhtml=h=>String(h||'').replace(/<br\s*\/?>/gi,'\n').replace(/<\/p>\s*<p[^>]*>/gi,'\n\n').replace(/<[^>]*>/g,'')
  .replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&nbsp;/g,' ').trim();
/** A Mastodon status reduced like a Bluesky post. Hashtag and mention links are not brief links. */
export function fromMastodon(st,server){
  const text=unhtml(st?.content).slice(0,3000),at=Date.parse(st?.created_at||'');
  if(!st?.uri||!text||!Number.isFinite(at))return null;
  const host=hostOf(server),acct=String(st.account?.acct||'');
  const links=[...String(st.content||'').matchAll(/<a\b([^>]*)>/gi)].map(m=>m[1]).filter(a=>!/class\s*=\s*["'][^"']*(?:mention|hashtag)/i.test(a))
    .map(a=>(a.match(/href\s*=\s*["'](https:\/\/[^"']+)["']/i)||[])[1]).filter(Boolean);
  return {uri:st.uri,url:/^https:\/\//.test(st.url||'')?st.url:'',at,text,platform:'Mastodon',author:String(st.account?.display_name||acct).slice(0,80),
    handle:(acct.includes('@')?acct:`${acct}@${host}`).slice(0,80),emails:[...new Set((text.match(EMAIL)||[]).map(e=>e.toLowerCase()))].slice(0,2),links:[...new Set(links)].slice(0,3)};
}

/** The public posts, newest first, each reduced to the fields a draft needs. Failures return [] (the channel waits a cycle). */
export async function fetchRequests({fetchImpl=fetch,queries=JOURNO_QUERIES,mastodon=JOURNO_MASTODON,log=()=>{}}={}){
  const out=new Map();
  // Mastodon: the same post reaches several servers under one uri, so each request is kept once.
  for(const server of mastodon){
    try{
      const r=await fetchImpl(`${server}/api/v1/timelines/tag/journorequest?limit=40`,{headers:{accept:'application/json',...UA}});
      if(!r.ok){log(`journalist requests: ${hostOf(server)} answered ${r.status}`);continue}
      const list=await r.json();if(!Array.isArray(list))continue;
      for(const st of list){const q=fromMastodon(st,server);if(q&&!out.has(q.uri))out.set(q.uri,q)}
    }catch(e){log(`journalist requests: ${hostOf(server)} failed (${String(e?.message||e).slice(0,80)})`)}
  }
  for(const q of queries){
    try{
      const r=await fetchImpl(`${JOURNO_SEARCH}?${new URLSearchParams({q,limit:'100',sort:'latest'})}`,{headers:{accept:'application/json','user-agent':'LinkForge-Autopilot (+https://backlink-command-center.pages.dev)'}});
      if(!r.ok){log(`journalist requests: search answered ${r.status}`);continue}
      const posts=(await r.json())?.posts;if(!Array.isArray(posts))continue;
      for(const p of posts){
        const text=String(p?.record?.text||'').slice(0,3000),at=Date.parse(p?.record?.createdAt||p?.indexedAt||'');
        if(!p?.uri||!text||!Number.isFinite(at)||out.has(p.uri))continue;
        out.set(p.uri,{uri:p.uri,url:webUrl(p),at,text,platform:'Bluesky',author:String(p.author?.displayName||p.author?.handle||'').slice(0,80),
          handle:String(p.author?.handle||'').slice(0,80),emails:[...new Set((text.match(EMAIL)||[]).map(e=>e.toLowerCase()))].slice(0,2),links:briefLinks(p.record)});
      }
    }catch(e){log(`journalist requests: search failed (${String(e?.message||e).slice(0,80)})`)}
  }
  return [...out.values()].sort((a,b)=>b.at-a.at);
}

/** The draft: plain text, to the journalist's published address when the post gives one, else to the owner (reply on Mastodon or Bluesky). */
export function draftText(req,m,{senderName=''}={}){
  const lines=[
    `Journalist request (#journorequest) matched to ${m.site}: answer within the hour if you can.`,
    '',
    `From: ${req.author}${req.handle?` (@${req.handle}${req.platform?` on ${req.platform}`:''})`:''}`,
    `Post: ${req.url}`,
    ...(req.links.length?[`Brief: ${req.links.join(' ')}`]:[]),
    `How to answer: ${req.emails.length?`email ${req.emails.join(' or ')} (this draft is addressed there)`:`reply or DM on ${req.platform||'Bluesky'}, or follow the brief link (no email in the post)`}`,
    '',
    'The request:',
    ...req.text.split(/\r?\n/).map(l=>`> ${l}`),
    '',
    `Your page to cite: ${m.page}${m.page_title?` (${m.page_title})`:''}`,
    `Matched on: ${m.words.join(', ')}`,
    '',
    '--- Answer outline (replace with your own first-hand answer; delete everything above this line) ---',
    '',
    `Hi ${req.author.split(/\s+/)[0]||'there'},`,
    '',
    '[1-2 sentence direct answer to the question, from your own experience]',
    '',
    '[2-3 specific, practical points or numbers only you would know]',
    '',
    `[One line on who you are: e.g. "${senderName||'Name'}, founder of ${m.site}" and why you know this]`,
    '',
    `If useful, the full guide is here: ${m.page}`,
    '',
    senderName||'',
  ];
  return lines.join('\n');
}

/**
 * One cycle. state.journo = {seen:{uri:at}, drafted:{uri:{at,site}}}. Writes at most JOURNO_DRAFTS_PER_CYCLE drafts.
 * mailer.draft(raw) saves to Gmail Drafts; buildMessage builds the raw text. Returns counts.
 */
export async function runJournoRequests({state,sites,ranked=[],mailer,buildMessage,from,fromName='',fetchImpl=fetch,now=Date.now(),log=()=>{},max=JOURNO_DRAFTS_PER_CYCLE}={}){
  const j=state.journo??={seen:{},drafted:{}};j.seen??={};j.drafted??={};
  for(const [k,at] of Object.entries(j.seen))if(now-Date.parse(at)>KEEP_DAYS*DAY)delete j.seen[k];
  for(const [k,v] of Object.entries(j.drafted))if(now-Date.parse(v?.at)>KEEP_DAYS*DAY)delete j.drafted[k];
  const stats={fetched:0,fresh:0,matched:0,drafted:0,by_site:{},draft_errors:0};
  const reqs=await fetchRequests({fetchImpl,log});stats.fetched=reqs.length;
  const profiles=siteProfiles(sites,ranked);
  for(const r of reqs){
    if(now-r.at>JOURNO_MAX_AGE_H*H||j.seen[r.uri]||j.drafted[r.uri])continue;
    stats.fresh++;
    const m=matchRequest(r.text,profiles);
    if(!m){j.seen[r.uri]=new Date(now).toISOString();continue}
    stats.matched++;
    if(stats.drafted>=max||!mailer?.draft||!from)continue; // stays unseen: drafted next cycle (or once Gmail is connected)
    const to=r.emails[0]||from,subject=`Expert comment for your ${m.words.slice(0,3).join(' ')} piece`;
    const raw=buildMessage({from,fromName,to,subject,text:draftText(r,m,{senderName:fromName}),messageId:`<jr-${now.toString(36)}-${stats.drafted}@${String(from).split('@')[1]||'localhost'}>`});
    try{await mailer.draft(raw)}catch(e){stats.draft_errors++;log(`journalist requests: Gmail did not save a draft (${String(e?.message||e).replace(EMAIL,'[email]').slice(0,100)})`);if(stats.draft_errors>=2)break;continue}
    j.drafted[r.uri]={at:new Date(now).toISOString(),site:m.site};stats.drafted++;stats.by_site[m.site]=(stats.by_site[m.site]||0)+1;
  }
  const since=now-30*DAY;stats.drafted_30d=Object.values(j.drafted).filter(v=>Date.parse(v.at)>=since).length;
  log(`journalist requests: ${stats.fetched} read, ${stats.fresh} new in ${JOURNO_MAX_AGE_H} h, ${stats.matched} match our sites, ${stats.drafted} drafted for you`);
  return stats;
}

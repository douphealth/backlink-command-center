/**
 * Topical fit between one of our pages and an editor's page: the one test behind "which page do we pitch" (assets.mjs
 * bestPitchAsset, pitchFits) and "which page of ours could cite their article" (our-pages.mjs relevance, cite-first).
 *
 * By 2026-12-04 Autopilot had sent 209 pitches for 0 links, and the Sent folder showed why: "Creatine for Runners" suggested for
 * an article on breathing, an affiliate-niche guide for a page on data enrichment, and return links offered from a houseplant
 * page to a running blog. Each pair shared a word or two ("runners", "choose", "care"), which the earlier word-overlap rules
 * accepted. A page fits only when its own subject, the core of its title, is what the editor's page is about: at least one core
 * word in their title, matched section, URL or competitor-link text, and most of the core somewhere in their article.
 */
import {tokens} from './util.mjs';

/** Light stemming so "plants"/"plant" and "studying"/"study" meet; applied to both sides alike. */
export const stem=w=>w.length>4&&w.endsWith('ies')?w.slice(0,-3)+'y':w.length>=7&&w.endsWith('ing')?w.slice(0,-3).replace(/([b-df-hj-np-tv-z])\1$/,'$1')
  :w.length>3&&/[^su]s$/.test(w)&&!w.endsWith('is')?w.slice(0,-1):w;
// Words too broad to prove two pages share a subject: filler, and the verbs and adjectives every headline uses.
export const GENERIC=new Set(('guide tips home best top free online tool tools calculator help learn learning page site website blog article post '+
  'resource resources list ideas info information easy simple beginner beginners basics step steps practice way ways thing things time year day '+
  'people need know like good great first many much well want look find take keep start better important different example examples including based read '+
  'share update updated work life part long high low sure really actually often every right real full quick fast old next last little big small '+
  'should would could might must here because some other only each while over after before through been being were had did very without '+
  'within between around down off again same such both few less lot lots thank thanks click sign subscribe newsletter privacy policy cookie comment comments '+
  'choose choosing pick boost improve reduce increase build create avoid stop save give show shows explained explain everything anything nothing '+
  'template templates checklist strategy strategies benefit benefits fact facts question questions answer answers reason reasons mistake mistakes '+
  'works working proven expert experts essential common popular modern today now ever still even almost truly simply here there '+
  'provide provides offer offers matter matters mean means type types kind kinds key main total overall general basic advanced '+
  'but yet nor per etc via also too else whether though although unless until since once').split(' ').map(stem));
/** Distinct subject words of a text: stemmed, without stop words, filler or numbers. */
export const subjectWords=text=>[...new Set(tokens(text).map(stem).filter(w=>w.length>2&&!GENERIC.has(w)))];
/**
 * The core of a title: what the page is about, before a ":" or " - " subtitle and without a "| Brand" suffix. "Cats vs Mice: How
 * Much Rodent Control Can Cats Really Provide?" -> cat, mice. A title that is all filler before the colon falls back to the
 * whole title.
 */
export function coreWords(title){
  const t=String(title||'').replace(/\s+/g,' ').trim(),lead=t.split(/\s[|–—-]\s|:\s|\?\s/)[0];
  const core=subjectWords(lead);return core.length?core:subjectWords(t);
}
const pathText=url=>{try{return decodeURIComponent(new URL(url).pathname).replace(/[-_/.]/g,' ')}catch{return ''}};
/**
 * What an editor's page is about, from the prospect record: `head` (its title, the section that fits, its URL and, for an
 * alternative or dead-link pitch, the link text beside which we would sit), `ctx` (head plus the start of the article) and
 * `resource` (a links or resources page, by title or URL: it exists to list outside pages of its niche).
 */
export function pageSubject(p={}){
  const c=p.competitor_link||{},b=p.broken_link||{};
  const headText=`${p.title||''} ${p.fit_section||''} ${pathText(p.page_url)} ${c.anchor||''} ${b.anchor||''}`;
  const head=new Set(subjectWords(headText));
  const ctx=new Set([...head,...subjectWords(`${p.fit_excerpt||''} ${c.context||''} ${String(p.excerpt||'').slice(0,1500)}`)]);
  return {head,ctx,resource:!!p.resource_page||!!p.list_page||/\b(?:resources?|links|recommended|toolkit|reading list|further reading|blogroll)\b/i.test(`${p.title||''} ${pathText(p.page_url)}`)};
}
/** Same word family as a site-topic word: "run" covers "runs", "runner" and "running" (stemmed), never "runmatch". */
const family=(w,t)=>w===t||(t.length>=3&&w.startsWith(t)&&w.length-t.length<=4)||(w.length>=3&&t.startsWith(w)&&t.length-w.length<=4);
export const topicWords=topic=>subjectWords(topic);
const inSet=(set,w)=>set.has(w);
/** How many of the core words an article must contain: both of two, two of three, half of a longer title. */
export const coverNeed=n=>Math.min(n,Math.max(2,Math.ceil(n/2)));
/**
 * Does a page titled `title` (ours) belong on the editor's page `subject` (pageSubject)? `topic` is our site's topic: its words
 * alone never make a specific match ("runners" on a running site says nothing about creatine).
 *   'specific': a core title word that is not a bare topic word is in their head, and the article covers the core (coverNeed).
 *     A resources page is a little wider: the specific core word may be in the article text instead of its head.
 *   'topic': for the site's lead page only: their head names our topic (both words of a two-word topic, two words of a longer
 *     one: "running" alone does not make a page about running shoes), or it is a resources page that names one of them.
 *   null: neither.
 */
export function topicalFit(title,subject,{topic=''}={}){
  if(!subject)return null;
  const {head,ctx,resource}=subject,core=coreWords(title),tw=topicWords(topic);
  const isTopic=w=>tw.some(t=>family(w,t)),own=core.filter(w=>!isTopic(w));
  if(own.length){
    const covered=core.filter(w=>inSet(ctx,w)||(isTopic(w)&&[...ctx].some(x=>family(x,w)))).length;
    const lead=own.some(w=>inSet(head,w))||(resource&&own.some(w=>inSet(ctx,w)));
    if(lead&&covered>=coverNeed(core.length))return 'specific';
  }
  if(!tw.length)return null;
  const has=set=>tw.filter(t=>[...set].some(x=>family(x,t))).length;
  const inHead=has(head);
  return inHead>=(resource?1:Math.min(2,tw.length))?'topic':null;
}

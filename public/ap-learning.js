import {stacked,toInt} from './autopilot-view.js';

const FP_LABEL={neighbor:'Sites recommended by qualified pages (free)',link_gap:'Competitor link gap (pages linking to rivals)',phrase_resources:'"page phrase" resources',phrase_links:'"page phrase" "useful links"',phrase_blog:'"page phrase" blog',link_roundup:'"link roundup" posts',weekly_roundup:'"weekly roundup" posts',best_of_web:'"best of the web" lists',further_reading:'"further reading" sections',helpful_resources:'"helpful resources" pages',recommended_tools:'"recommended tools" pages',mention:'Unlinked brand mentions',intent:'Same-topic articles',resources:'"{topic} resources"',intitle_resources:'intitle:resources',useful_links:'"useful links" pages',tools:'"{topic} tools"',free_tools:'"free {topic} tools"',best_resources:'"best {topic} resources"',useful_websites:'"useful websites"',statistics:'"{topic} statistics"',research_resources:'"research resources"',sources:'"{topic} sources"',blogs_to_follow:'"blogs to follow"',recommended_reading:'"recommended reading"',inurl_resources:'inurl:resources',inurl_links:'inurl:links',best_guides:'"best … guides"',k_resources:'"{page topic} resources"'};
function learningPanel(h,s){
  const {escapeHTML:e,external,n,panel,table,empty}=h,L=s.learning;
  if(!L)return '';
  const fps=(L.footprints||[]).slice(0,10).map(x=>`<tr><td><strong>${e(FP_LABEL[x.footprint]||x.footprint)}</strong></td><td>${n(x.queries)}</td><td>${n(x.ready)}</td><td><strong>${Math.round(x.rate*100)}%</strong><small>${x.queries<3?'still testing':''}</small></td></tr>`);
  const evidence=L.acquisition_evidence,assets=(L.assets||[]).slice(0,10).map(x=>`<tr><td>${external(x.url,new URL(x.url).pathname)}</td><td>${n(x.sent)}</td><td>${n(x.replied)}</td><td>${n(x.positive)}</td><td>${n(x.verified_earned??0)}</td></tr>`);
  const verified=evidence?panel('Verified acquisition evidence','Mature publisher cohorts, exact editorial links and observed retention. No causal traffic claims.',`<p class="ap-pad"><strong>${n(toInt(evidence.earned))} verified editorial acquisitions</strong> from ${n(toInt(evidence.matured))} mature publishers. Observed retention: ${n(toInt(evidence.retained_30d))} at 30 days · ${n(toInt(evidence.retained_60d))} at 60 days · ${n(toInt(evidence.retained_90d))} at 90 days. ${toInt(evidence.earned)<5?'Insufficient wins to learn acquisition lift; ranking remains conservative.':'Outcome feedback is observational, not a causal estimate.'}</p>`):'';
  return `<div class="ap-gap">${verified}${panel('What Autopilot is learning: searches','Search patterns ranked by pitchable prospects found per search; the best ones are used first',fps.length?stacked(h,['Search pattern','Searches','Prospects','Yield'],fps):empty('Not enough data yet','Yields appear after the first searches.'))}</div><div class="ap-gap">${panel('Which of your pages earn replies','Replies are diagnostic only. Verified acquisition outcomes, demand confidence and queue pressure guide allocation.',assets.length?stacked(h,['Page','Pitched','Replies','Positive','Verified editorial links'],assets):empty('No pitches yet','Results appear after the first pitches.'))}</div>`;
}
const WRITER={claude:'Claude',cloudflare:'Cloudflare AI (free)',groq:'Groq (free)',gemini:'Gemini (free)',custom:'Custom AI',template:'Template'};
export const writerLabel=k=>WRITER[k]||String(k).replaceAll('_',' ');
export function variantLabel(k){
  if(k==='unrecorded')return 'Before tracking began';
  const [kind,...rest]=String(k).split(':');
  return rest.length?`${{ai:'AI',template:'Template'}[kind]||kind.replaceAll('_',' ')} · ${rest.join(':').replaceAll('_',' ')}`:String(k).replaceAll('_',' ');
}
const REASON={only_non_editorial_inbox_published:'only a non-editorial inbox',no_email_published:'no email published',publisher_pages_unreachable:'publisher pages unreachable',catch_all_domain:'mail server accepts everything',
  mailbox_accept_all:'mail server accepts everything',mailbox_invalid:'inbox does not exist',mailbox_unknown:'verifier could not decide',publisher_mismatch:'address of another domain',unrecorded:'reason not recorded'};
export const reasonLabel=k=>REASON[k]||String(k).replaceAll('_',' ');
/** "0.029" -> "2.9%"; whole percents from 10% up. */
export const pctText=x=>{const v=100*(Number(x)||0);return (v>0&&v<10?v.toFixed(1):String(Math.round(v)))+'%'};
/** Replies per email by writer and by message, with the Wilson 95% range drawn as a range, and what free screening retired. */
export function workingPanel(s,h){
  const {escapeHTML:e,n,panel,empty}=h,o=s.outreach||{};
  // by_situation (ACQ-EX-2): first pitches only, keyed by the pitch situation; with_offer says how many carried a 3-way offer.
  const groups=[['Pitch writer',o.by_writer,writerLabel],['Message',o.by_variant,variantLabel],['Situation (first pitches)',o.by_situation,k=>k==='unrecorded'?'Before tracking began':String(k).replaceAll('_',' ')],
    ['Context (first pitches)',o.by_context,k=>k==='unrecorded'?'Before tracking began':String(k).replaceAll('_',' ')]].map(([t,m,label])=>[t,Object.entries(m&&typeof m==='object'?m:{}).filter(([,r])=>r&&Number(r.sent)>0),label]);
  const ci=r=>Array.isArray(r.reply_ci95)&&r.reply_ci95.length===2&&r.reply_ci95.every(Number.isFinite)?r.reply_ci95:null;
  const top=Math.max(0.1,...groups.flatMap(([,rows])=>rows.map(([,r])=>ci(r)?.[1]||0)));
  const at=x=>Math.min(100,Math.round(1000*(Number(x)||0)/top)/10);
  const rate=r=>{const c=ci(r);return `<strong>${pctText(r.reply_rate)}</strong>${c?`<small>range ${pctText(c[0])}–${pctText(c[1])}</small><span class="ap-range" aria-hidden="true"><i data-l="${at(c[0])}" data-w="${Math.max(1,at(c[1])-at(c[0]))}"></i><b data-l="${at(r.reply_rate)}"></b></span>`:''}`};
  const tbl=([title,rows,label])=>rows.length?`<div class="ap-mini ap-work table-wrap"><table><thead><tr><th>${e(title)}</th><th>Sent</th><th>Replies</th><th>Positive</th><th>Reply rate</th></tr></thead><tbody>${rows.map(([k,r])=>`<tr><td><strong>${e(label(k))}</strong>${Number.isFinite(r.exposure_days)?`<small>sending for ${n(r.exposure_days)} day${r.exposure_days===1?'':'s'}</small>`:''}${Number(r.with_offer)>0?`<small>${n(r.with_offer)} with a return-link offer</small>`:''}</td><td>${n(r.sent)}</td><td>${n(r.replied)}</td><td>${n(r.positive)}</td><td class="ap-rate">${rate(r)}</td></tr>`).join('')}</tbody></table></div>`:'';
  const tables=groups.map(tbl).join('');
  const retired=Object.entries(o.retired_by_reason&&typeof o.retired_by_reason==='object'?o.retired_by_reason:{}).filter(([,x])=>Number(x)>0).sort((a,b)=>b[1]-a[1]);
  const ret=retired.length?`<div class="ap-retired"><h3 class="ap-sub">Retired by free screening</h3><div class="ap-chipline">${retired.map(([k,x])=>`<span>${e(reasonLabel(k))} <b>${n(x)}</b></span>`).join('')}</div><p class="ap-note">Their address could not meet the send rules, so no verification credit was spent on them.</p></div>`:'';
  return panel('What\'s working','Replies per email sent. The range is the 95% Wilson interval: while ranges overlap, it is too early to call a winner',
    tables||ret?`<div class="panel-pad ap-working">${tables||'<p class="ap-note">No sends to compare yet: results per writer and message appear after the first emails.</p>'}${ret}</div>`:empty('No sends to compare yet','Results per writer and message appear after the first emails.'));
}

export function anglePanel(s,h){
  const a=s.learning?.angles;
  if(!a?.rows?.length)return '';
  const {escapeHTML:e,n,panel}=h;
  const rows=a.rows.map(r=>`<tr><td>${e(String(r.angle).replaceAll('_',' '))}</td><td>${n(r.matured)}</td><td>${n(r.replied)}</td><td>${n(r.positive)}</td><td>${pctText(r.rate)}</td><td>${r.matured<a.minimum?'Collecting data':r.weight===1?'Unchanged':e(Number(r.weight).toFixed(3))+'x'}</td></tr>`);
  return `<div class="ap-gap">${panel('Replies by pitch angle',`First ${n(a.days)} days per publisher. Priority changes by at most 5% only after sufficient verified editorial acquisitions and two mature groups of ${n(a.minimum)} publishers. Replies are diagnostic.`,stacked(h,['Angle','Matured','Replies','Positive','Reply rate','Priority'],rows))}</div>`;
}

export default function render({s,h}){
  return anglePanel(s,h)+`<div class="ap-gap">${workingPanel(s,h)}</div>`+learningPanel(h,s);
}

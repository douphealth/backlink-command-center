import {recoveryQueue} from './recovery-queue.js';
import {pendingKey,ISO_DAY,headed,recoveryLine,stacked,STATUS_ORDER,own,toInt,utcDay,heldWords,lastReply,sid,hostOf,answerDue,needsOwner,CONDITION_WORDS,ownerTasks,vaultLine,PROSPECT_ROWS,PROSPECT_PAGE,XCH_OPEN,XCH_CLOSED,XCH_WORDS,LAPSE_WORDS,lateOwed,httpUrl,naturalAnchor,returnLinkHtml,exchangeView,formQueueView} from './autopilot-view.js';

// ---- Backlinks: counts in public (SEC-1); each link only from the vault, decrypted in this browser ----
/** How often links are re-read (BL-6 ledger cadence and the pitched-page checks of outreach.mjs checkLinks). */
const BL_CADENCE='Linked pages are re-checked every 14 days; pitched pages every 4 days for 150 days.';
const BL_REASON={page_gone:'page gone',link_removed:'link removed',redirected:'page now redirects elsewhere'};
const BL_UNVERIFIABLE={challenge:'bot challenge page',truncated:'page too large to read to the end',empty_body:'empty page',robots_disallowed:'blocked by robots.txt'};
// Failures are shown in red; a redirect to a healthy page of yours is not a failure and is shown plainly (BL_TARGET_OK).
const BL_TARGET={not_found:'your page answers 404',server_error:'your page has a server error',redirect:'your page redirects (re-checking where it ends)',noindex:'your page is noindex',
  canonical_elsewhere:'your page is canonical elsewhere',redirect_offsite:'your page redirects off your sites',redirect_loop:'your page\'s redirects loop'};
const BL_TARGET_OK={redirect_ok:'301 to a healthy page of yours',redirect_review:'temporary redirect to a healthy page of yours'};
const BL_FLAG={rel_degraded:'was followed, now is not',moved_to_boilerplate:'moved out of the article',noindexed:'',canonicalized:'',target_changed:'now points to another page of yours'};
const BL_ORDER={missing:0,lost:1,unverifiable:2,live:3};
export const BL_ROWS=200;
const blReason=k=>k?own(BL_REASON,k)||String(k).replaceAll('_',' '):'';
const blUnverifiable=(code,http)=>{const m=/^http_(\d{3})$/.exec(String(code||''));if(m)return `HTTP ${m[1]}`;if(own(BL_UNVERIFIABLE,code))return own(BL_UNVERIFIABLE,code);
  return toInt(http)&&toInt(http)!==200?`HTTP ${toInt(http)}`:code?String(code).replaceAll('_',' '):'no readable answer'};
const relOf=rel=>{const t=String(rel||'').toLowerCase().split(/\s+/);return {nofollow:t.includes('nofollow'),sponsored:t.includes('sponsored'),ugc:t.includes('ugc')}};
const blPath=u=>{try{const x=new URL(u);return x.pathname==='/'?x.hostname.replace(/^www\./,''):decodeURIComponent(x.pathname)}catch{return String(u||'')}};
/** The vault's prospects that record a link (won after outreach, lost again, or a page that already linked to us), newest first. */
function prospectLinkRows(prospects){
  return (Array.isArray(prospects)?prospects:[]).filter(p=>p&&['won','lost','already_linked'].includes(p.status)).map(p=>{const kind=p.status==='already_linked'?'existing':p.status,l=(kind==='existing'?p.existing_link:p.won)||{};
    // A link won on another page of the publisher's site (outreach.mjs checkLinks, CONV-3) is listed with the page it is on.
    const away=kind!=='existing'&&l.kind==='won_elsewhere'&&httpUrl(l.page_url),gone=kind==='lost'&&!l.lost_at?[...(p.history||[])].reverse().find(x=>x?.type==='lost'):null;
    // v8 (W2-A): the loss is two-strike on the record itself (missing_since, then lost_at/lost_reason, on p.won or p.existing_link),
    // and links that already existed are re-checked (first_seen_at, last_seen_at, checked_at); older records have none of these.
    const state=kind==='lost'||l.lost_at?'lost':l.missing_since?'missing':'live',recheck=kind==='existing'&&!!(l.checked_at||l.last_seen_at);
    const found=l.first_seen_at||(kind==='existing'?'':l.found_at)||p.found_at||'',checked=kind==='existing'&&!recheck?'':l.checked_at||'';
    const f=l.rel_flags&&typeof l.rel_flags==='object'?l.rel_flags:null,rel=relOf(l.rel);
    return {kind,site:p.site||'',publisher:p.domain||'',source_url:away||p.page_url||'',page_url:away||p.page_url||'',title:away?'':p.title||'',target:(kind==='existing'?l.url:l.target)||'',anchor:l.anchor||'',
      rel:l.rel||'',nofollow:f?!!f.nofollow:rel.nofollow,sponsored:f?!!f.sponsored:rel.sponsored,ugc:f?!!f.ugc:rel.ugc,placement:['content','boilerplate'].includes(l.placement)?l.placement:null,state,
      first_seen:found,found_at:found,last_seen:l.last_seen_at||(state==='lost'?'':checked||found),lost_at:l.lost_at||gone?.at||'',lost_reason:l.lost_reason||gone?.reason||'',
      missing_since:l.missing_since||'',missing_reason:l.missing_reason||'',recovered_at:l.recovered_at||'',recheck,
      note:kind==='existing'&&!recheck?`not re-checked since ${utcDay(found)||'it was found'}`:checked?`${state==='live'?'last verified':'last checked'} ${utcDay(checked)}`:'',
      exchange:!!p.exchange?.status,impact:p.link_impact||null}}).sort((a,b)=>String(b.found_at).localeCompare(String(a.found_at)));
}
/** The backlink ledger (state.backlinks, v8 BL-5), one row per link: problems first (missing, lost, unverifiable), newest first. */
function ledgerRows(ledger,prospects){
  const byId=new Map((Array.isArray(prospects)?prospects:[]).filter(Boolean).map(p=>[p.id,p]));
  const at=w=>String(w.lost_at||w.missing_since||w.last_seen||w.first_seen||'');
  return ledger.filter(x=>x&&typeof x==='object').map(x=>{const p=byId.get(x.prospect_id),rel=relOf(x.rel),known=[x.nofollow,x.sponsored,x.ugc].some(v=>typeof v==='boolean');
    return {kind:x.origin==='existing'?'existing':'won',origin:String(x.origin||''),site:x.site||'',publisher:x.source_domain||hostOf(x.source_url)||'',source_url:x.source_url||'',title:p?.title||'',
      target:x.current_target||x.target_url||'',anchor:x.anchor||'',rel:x.rel||'',nofollow:known?!!x.nofollow:rel.nofollow,sponsored:known?!!x.sponsored:rel.sponsored,ugc:known?!!x.ugc:rel.ugc,
      placement:x.placement||null,state:Object.hasOwn(BL_ORDER,x.state)?x.state:'live',first_seen:x.first_seen||'',last_seen:x.last_seen||'',lost_at:x.lost_at||'',lost_reason:x.lost_reason||'',
      missing_since:x.missing_since||'',missing_reason:x.missing_reason||'',recovered_at:x.recovered_at||'',http_status:x.http_status,unverifiable_reason:x.unverifiable_reason||'',
      noindex:x.noindex,canonical_matches:x.canonical_matches,canonical:x.canonical||'',page_nofollow:x.page_nofollow,flags:Array.isArray(x.flags)?x.flags.map(String):[],target_issue:x.target_issue||'',
      note:x.last_checked?`last checked ${utcDay(x.last_checked)}`:'not re-checked yet',
      exchange:x.origin==='exchange'||['their_link_live','accepted','fulfilled'].includes(p?.exchange?.status),impact:p?.link_impact||null}})
    .sort((a,b)=>(own(BL_ORDER,a.state)??9)-(own(BL_ORDER,b.state)??9)||at(b).localeCompare(at(a)));
}
/**
 * Each link from the vault. With the backlink ledger (`ledger`: the worker's list of entries, v8 BL-8) one row per link with its
 * state, attributes and the indexability of its page; an older vault without one falls back to the prospects that record a link.
 */
/**
 * GA-4 (W2-C impact.mjs, vault p.link_impact): what Search Console showed around the link date, labelled as observed and never as
 * proof: observed (page vs whole-site clicks per day), pending (measurable_from), no_data or not_attributable (with the reason).
 */
// impact.mjs stores each change as a fraction (1 = +100%).
const pctSigned=x=>Number.isFinite(x)?`${x>0?'+':''}${Math.round(100*x)}%`:'';
export function impactLine(r){
  if(!r||typeof r!=='object')return '';const why=x=>typeof x==='string'&&x?` (${x.replaceAll('_',' ').slice(0,60)})`:'';
  if(r.kind==='observed'){const pg=pctSigned(r.change?.page_clicks),st=pctSigned(r.change?.site_clicks);
    return `Impact: ${pg?`page clicks ${pg}${st?` vs site ${st}`:''}`:r.clicks_up?'page clicks up':'no rise in page clicks'} (observed around the link date)`}
  if(r.kind==='pending'){const d=String(r.measurable_from||'').slice(0,10);return `Impact: measurable from ${ISO_DAY.test(d)?d:'a later cycle'}`}
  if(r.kind==='no_data')return 'Impact: no data'+why(r.reason);
  if(r.kind==='not_attributable')return 'Impact: not attributable'+why(r.reason);
  return '';
}
export function backlinkRows(prospects,ledger=null){return Array.isArray(ledger)&&ledger.length?ledgerRows(ledger,prospects):prospectLinkRows(prospects)}
function backlinkRow(w,h){
  const {escapeHTML:e,external}=h,d=t=>utcDay(t);
  const src=httpUrl(w.source_url),tgt=httpUrl(w.target);
  const page=`<strong>${e(w.publisher||'—')}</strong>${src?external(src,w.title||blPath(src)):`<small>${e(w.source_url||'—')}</small>`}`;
  const to=`${tgt?external(tgt,blPath(tgt)):e(w.target||'—')}${w.anchor?`<small>“${e(w.anchor)}”</small>`:''}<small>${e(w.site)}</small>${own(BL_TARGET,w.target_issue)?`<small class="st-bad">${e(own(BL_TARGET,w.target_issue))}</small>`:own(BL_TARGET_OK,w.target_issue)?`<small>${e(own(BL_TARGET_OK,w.target_issue))}</small>`:''}`;
  const attrs=[...(w.nofollow||w.sponsored||w.ugc?[w.nofollow&&'nofollow',w.sponsored&&'sponsored',w.ugc&&'ugc'].filter(Boolean):['follow'])].map(x=>`<span class="tag ${x==='follow'?'green':''}">${e(x)}</span>`).join(' ')
    +`<small>${w.placement==='content'?'in content':w.placement==='boilerplate'?'boilerplate (navigation, sidebar or footer)':'placement not checked yet'}</small>`;
  const flags=w.flags?.map(f=>own(BL_FLAG,f)).filter(Boolean)||[];
  const state=w.state==='lost'?`<span class="tag red">Lost${blReason(w.lost_reason)?': '+e(blReason(w.lost_reason)):''}${d(w.lost_at)?', '+d(w.lost_at):''}</span>`
    :w.state==='missing'?`<span class="tag amber">Missing since ${d(w.missing_since)||'—'}</span><small>${e(blReason(w.missing_reason)||'link not found')}; lost only if still missing 3 days later</small>`
    :w.state==='unverifiable'?`<span class="tag blue">Unverifiable: ${e(blUnverifiable(w.unverifiable_reason,w.http_status))}</span>`
    :`<span class="tag green">Live</span>${w.kind==='existing'?' <span class="tag blue">Already linking</span>':''}`;
  const status=state+(w.exchange?' <span class="tag amber">3-way exchange</span>':'')+(w.recovered_at?`<small>recovered ${d(w.recovered_at)}</small>`:'')+flags.map(f=>`<small>${e(f)}</small>`).join('')+(impactLine(w.impact)?`<small>${e(impactLine(w.impact))}</small>`:'');
  const canon=httpUrl(w.canonical);
  const index=w.noindex===true||w.canonical_matches===false||w.page_nofollow===true
    ?[w.noindex===true&&'<span class="tag red">noindex</span>',w.canonical_matches===false&&`<span class="tag amber">canonical elsewhere</span>${canon?`<small>${e(canon)}</small>`:''}`,w.page_nofollow===true&&'<span class="tag amber">page-level nofollow</span>'].filter(Boolean).join(' ')
    :w.noindex===false?'<span class="tag green">Indexable</span>':'<span class="muted">not checked yet</span>';
  return `<tr class="bl-${e(w.state)}"><td>${page}</td><td>${to}</td><td>${attrs}</td><td>${d(w.first_seen)||'—'}</td><td>${d(w.last_seen)||'—'}${w.note?`<small>${e(w.note)}</small>`:''}</td><td>${status}</td><td>${index}</td></tr>`;
}
/** BL-7 (W2-D1 backlinkCounts): what the ledger says about the live links, counts only; '' for an older summary. */
// Per-flag counts of degraded live links (run.mjs degradedByFlag): the publisher's page vs the link itself vs our target.
const DEGRADED_LABEL={noindexed:'on a noindexed page',canonicalized:'on a page canonicalized elsewhere',rel_degraded:'turned nofollow, sponsored or ugc',moved_to_boilerplate:'moved out of the article',target_changed:'now point at another page of yours'};
function degradedParts(x,n){if(!x||typeof x!=='object')return '';const parts=Object.entries(DEGRADED_LABEL).filter(([k])=>toInt(x[k])>0).map(([k,l])=>`${n(toInt(x[k]))} ${l}`);
  return parts.length?`degraded by cause (a link can have several): ${parts.join(', ')}`:''}
function ledgerLine(b,{escapeHTML:e,n}){
  if(!b||b.live==null)return '';const k=x=>toInt(b[x]),has=x=>b[x]!=null;
  const first=`${n(k('live'))} live${has('live_follow')?`: ${n(k('live_follow'))} followed, ${n(k('live_nofollow'))} nofollow / sponsored / ugc`:''}${has('referring_domains_live')?`, from ${n(k('referring_domains_live'))} referring domain${k('referring_domains_live')===1?'':'s'}`:''}`;
  const rest=[k('recovered_30d')&&`${n(k('recovered_30d'))} recovered in 30 days`,k('degraded')&&`${n(k('degraded'))} changed for the worse (rel, noindex, canonical, placement or target)`,
    k('unverifiable')&&`${n(k('unverifiable'))} unverifiable (the page did not load)`,has('verified_14d')&&`${n(k('verified_14d'))} verified in the last 14 days`,
    k('broken_targets')&&`${n(k('broken_targets'))} point at a page of yours that is broken`,degradedParts(b.degraded_by_flag,n),k('redirected_targets')&&`${n(k('redirected_targets'))} reach a healthy page of yours through a redirect (not broken)`].filter(Boolean);
  return `<p class="ap-note">${e(first+(rest.length?'; '+rest.join('; '):'')+'.')}</p>`;
}
/** GA-4 counts (summary.link_impact, counts only): how many links were measured, and the note that this is no proof. */
function impactCounts(c,{escapeHTML:e,n}){
  if(!c||typeof c!=='object'||!(toInt(c.links)>0))return '';
  const parts=[`${n(toInt(c.observed))} measured${toInt(c.observed)?` (${n(toInt(c.pages_clicks_up))} with page clicks up more than the whole site)`:''}`,toInt(c.pending)&&`${n(toInt(c.pending))} pending`,
    toInt(c.no_data)&&`${n(toInt(c.no_data))} without data`,toInt(c.not_attributable)&&`${n(toInt(c.not_attributable))} not attributable`].filter(Boolean).join(', ');
  return `<p class="ap-note">${e(`Impact (observed): ${parts}${toInt(c.referral_sessions)?`; ${n(toInt(c.referral_sessions))} referral sessions`:''}. An observed change around the link date; not proof the link caused it.`)}</p>`;
}
/**
 * The Backlinks panel. Locked: how many links were won and how many pages already link to us, plus Live and Lost (30 d) once the
 * engine publishes them (summary.backlinks; an older summary's funnel totals), in all and per site of ours, never a list: an older
 * summary's `wins` list is not shown. Unlocked: every link from the vault (the ledger, else the prospects), with the page it is on,
 * our page and anchor, its attributes, first and last seen, Live, Missing, Lost or Unverifiable, and whether the page is indexable;
 * Live, Lost and All filter the rows.
 */
/**
 * The private recovery queue (recovery-queue.js) from the unlocked ledger: one row per page of yours that live links point at and
 * whose last check found a problem, genuine failures first, each with the links it affects and the fix. '' when there is none.
 */
export function recoverySection(ledger,h,{max=25}={}){
  const q=recoveryQueue(ledger);if(!q.length)return '';
  const {escapeHTML:e,external,n}=h,fail=q.filter(r=>r.kind==='failure').length,shown=q.slice(0,max);
  const rows=shown.map(r=>{const t=httpUrl(r.target_url),fin=httpUrl(r.final_url);
    return `<tr class="rq-${r.kind}"><td>${t?external(t,blPath(t)):e(r.target_url)}<small>${e(r.site)}</small></td>`
      +`<td><span class="tag ${r.kind==='failure'?'red':'blue'}">${e(r.label)}</span>${r.status!=null&&r.status!==200?`<small>HTTP ${toInt(r.status)||'—'}</small>`:''}${fin?`<small>ends at ${e(blPath(fin))}</small>`:''}${utcDay(r.checked_at)?`<small>checked ${utcDay(r.checked_at)}</small>`:''}</td>`
      +`<td>${n(r.links)} link${r.links===1?'':'s'}<small>${n(r.referring_domains)} referring domain${r.referring_domains===1?'':'s'}, ${n(r.followed_editorial_domains)} followed in content</small></td>`
      +`<td>${e(r.action)}${r.sources.length?`<small>linked from ${r.sources.slice(0,3).map(u=>e(hostOf(u))).join(', ')}${r.sources.length>3?' …':''}</small>`:''}</td></tr>`});
  return `<div class="panel-pad rq"><h3 class="ap-sub">Recovery queue</h3><p class="ap-note">${n(fail)} page${fail===1?'':'s'} of yours with a genuine failure${q.length>fail?`, ${n(q.length-fail)} reached through a redirect to a healthy page (not broken)`:''}. Most valuable first: followed in-content referring domains, then all referring domains. Private: built here from the vault.</p></div>`
    +stacked(h,['Your page','Problem','Links affected','Fix'],rows)+(q.length>max?`<p class="ap-note ap-pad" role="status">Showing ${max} of ${n(q.length)} pages.</p>`:'');
}
const LEDGER_DONE={partner_approve:'Approved',partner_reject:'Rejected',restore_applied:'Marked applied: the next run checks the live page',restore_dismiss:'Left as is'};
export function ledgerButtons(x,{marks=null,e,yes,no,yesLabel,noLabel,what=''}){
  const q=marks?.[(yes.startsWith('partner_')?'partner:':'restore:')+x.id];
  if(q)return `<small class="st-queued" data-queued="${e(pendingKey(q.x))}">${e(own(LEDGER_DONE,q.x.a)||'Queued')}${q.sent?' (sent to Autopilot)':' (waiting to be sent)'}</small>`;
  const b=(a,label,cls)=>`<button type="button" class="${cls} ap-mark" data-ap="do" data-act="${e(a)}" data-id="${e(x.id)}" aria-label="${e(label+(what?': '+what:''))}">${e(label)}</button>`;
  return `<span class="ap-formacts">${yesLabel?b(yes,yesLabel,'primary'):''}${b(no,noLabel,'outline-btn')}</span>`;
}
const RS_VALID=v=>!v||typeof v!=='object'?'':v.ok?'Live check passed':`Live check ${utcDay(v.at)||''}: ${v.why||'not fixed yet'}`;
const RS_CAUSE={target_broken:'Your page fails',target_redirect:'Temporary redirect',link_removed:'Link removed',source_moved:'Their page moved'};
const RS_NODRAFT={site_paused:'site paused',owner_hold:'you skipped this publisher',suppressed:'opted out or suppressed',no_contact:'no contact on record',fix_our_page_first:'fix your page first'};
/**
 * Restoration proposals (restoration.mjs) from the vault: suggested 301s for pages of yours that links reach broken, and drafts
 * for publishers who removed a link or moved the page without it. Read-only: nothing here sends or changes a site.
 */
/** An approved 301 to apply by hand (restoration.mjs redirectPatch): each form, backup, check and rollback. Text only, escaped. */
const rsPatch=(p,e)=>!p||typeof p!=='object'||typeof p.htaccess!=='string'?'':`<details class="rs-patch"><summary>Exact rule, check and rollback</summary>`
  +[['Redirection plugin (CSV import)',p.redirection_csv],['.htaccess',p.htaccess],['nginx',p.nginx],['Backup first',p.backup],['Check after',p.validate],['Rollback',p.rollback]]
    .filter(([,v])=>typeof v==='string'&&v).map(([k,v])=>`<p class="ap-note"><b>${e(k)}</b></p><pre class="pre-detail">${e(v)}</pre>`).join('')+'</details>';
export function restorationSection(list,h,{max=25,marks=null}={}){
  const {escapeHTML:e,external,n}=h,open=(Array.isArray(list)?list:[]).filter(x=>x&&x.status==='proposed');if(!open.length)return '';
  const ours=open.filter(x=>x.side==='ours'),src=open.filter(x=>x.side==='source'),link=u=>{const v=httpUrl(u);return v?external(v,blPath(v)):e(u||'')};
  const oursRows=ours.slice(0,max).map(x=>`<tr><td>${link(x.target_url)}<small>${e(x.site)}</small></td><td><span class="tag ${x.confirmed===false?'':'red'}">${e(own(RS_CAUSE,x.cause)||x.cause)}</span><small>${x.confirmed===false?'Re-checking: not confirmed yet':'Confirmed'}${x.evidence?.checks?` · seen failing ${n(toInt(x.evidence.checks))}×${utcDay(x.evidence.failing_since)?` since ${utcDay(x.evidence.failing_since)}`:''}`:''}${x.evidence?.status!=null?` · HTTP ${toInt(x.evidence.status)||'—'}`:''}</small><small>${n(toInt(x.links))} links, ${n(toInt(x.followed_editorial_domains))} followed in content</small></td>`
    +`<td>${x.redirect?`<code>${e(x.redirect.from)}</code> → ${link(x.redirect.to)}${x.replacement?`<small>matched on: ${e((x.replacement.shared||[]).join(', '))} (${Math.round(100*Number(x.replacement.score)||0)}%)</small>`:''}`:'<small>No confident match</small>'}</td><td>${e(x.action||'')}${rsPatch(x.patch,e)}${x.owner_applied_at?`<small>You marked it applied ${e(utcDay(x.owner_applied_at)||'')}. ${e(RS_VALID(x.validation)||'Checked on the live page in the next run.')}</small>`:''}${x.confirmed===false?'':ledgerButtons(x,{marks,e,yes:'restore_applied',no:'restore_dismiss',yesLabel:x.owner_applied_at?'Check again':'I applied it',noLabel:'Leave as is',what:x.target_url})}</td></tr>`);
  const srcRows=src.slice(0,max).map(x=>`<tr><td><strong>${e(x.domain)}</strong>${link(x.source_url)}${x.moved_to?`<small>now at ${link(x.moved_to)}</small>`:''}</td>`
    +`<td><span class="tag ${x.origin==='acquired'?'blue':''}">${e(own(RS_CAUSE,x.cause)||x.cause)}</span><small>${x.origin==='acquired'?'acquired link':'preexisting link'}${x.followed?', followed':''}${utcDay(x.lost_at)?` · lost ${utcDay(x.lost_at)}`:''}</small></td>`
    +`<td>${link(x.target_url)}</td><td>${x.draft?`<details><summary>Draft</summary><div class="pre-detail">${e(x.draft)}</div></details>`:`<small>No draft: ${e(own(RS_NODRAFT,x.no_draft_reason)||x.no_draft_reason||'')}</small>`}</td></tr>`);
  return `<div class="panel-pad rs"><h3 class="ap-sub">Restoration proposals</h3><p class="ap-note">${n(ours.length)} fix${ours.length===1?'':'es'} on your side, ${n(src.length)} publisher page${src.length===1?'':'s'} that dropped a link. Nothing is sent and no site is changed: apply a 301 in your redirect plugin, or send a draft by hand if it fits. Weaker links (rel or placement changed) and pages gone are recorded, not asked about.</p></div>`
    +(oursRows.length?stacked(h,['Your page','Problem','Suggested 301','Fix'],oursRows):'')+(srcRows.length?stacked(h,['Publisher page','Cause','Linked to','Draft'],srcRows):'');
}
export function backlinksPanel(s,h,{prospects=null,ledger=null,restorations=null,filter='all',marks=null}={}){
  const {escapeHTML:e,n,panel,empty}=h,b=s?.backlinks&&typeof s.backlinks==='object'?s.backlinks:null,f=s?.funnel||{};
  const won=toInt(b?b.won:f.won),already=toInt(b?b.already_linking:f.existing_links),has=k=>!!b&&b[k]!=null;
  const live=toInt(b?.live),lost30=toInt(b?.lost_30d),ledgerOn=has('live')||has('lost_30d')||has('verified_14d')||has('monitored');
  if(Array.isArray(prospects)){
    const list=backlinkRows(prospects,ledger),fromLedger=Array.isArray(ledger)&&ledger.length>0;
    if(!list.length)return panel('Backlinks','Won after outreach, or already linking to you. Decrypted locally.',empty('No verified backlinks yet',BL_CADENCE));
    const c={live:list.filter(x=>x.state==='live').length,lost:list.filter(x=>x.state==='lost').length,all:list.length},missing=list.filter(x=>x.state==='missing').length,unver=list.filter(x=>x.state==='unverifiable').length;
    const pick=['live','lost','all'].includes(filter)?filter:'all',shown=pick==='all'?list:list.filter(x=>x.state===pick);
    const chips=`<div class="bl-chips" role="group" aria-label="Show links">${[['live','Live'],['lost','Lost'],['all','All']].map(([k,l])=>`<button type="button" class="bl-chip${k===pick?' active':''}" id="bl-f-${k}" data-ap="bl-filter" data-blf="${k}" aria-pressed="${k===pick}">${l} <b>${n(c[k])}</b></button>`).join('')}</div>`;
    const w=list.filter(x=>x.kind==='won'||x.kind==='lost').length;
    const sub=fromLedger?`${n(c.live)} live, ${n(missing)} missing, ${n(c.lost)} lost${unver?`, ${n(unver)} unverifiable`:''}, from the backlink ledger: each link is read on its page. ${BL_CADENCE}`
      :`${n(w)} won after outreach, ${n(list.length-w)} already linking to you${c.lost?` (${n(c.lost)} lost since)`:''}${missing?`, ${n(missing)} missing`:''}. Won links are re-checked every 14 days; ${list.some(x=>x.recheck)?'pages that already linked are re-checked every 30 days':'a page that already linked is checked when found'}.`;
    const cap=shown.length>BL_ROWS?`<p class="ap-note ap-pad" role="status">Showing ${BL_ROWS} of ${n(shown.length)} links.</p>`:'';
    const rows=shown.slice(0,BL_ROWS).map(x=>backlinkRow(x,h));
    return panel('Backlinks',`${sub} Decrypted locally.`,(fromLedger?recoverySection(ledger,h)+restorationSection(restorations,h,{marks}):'')+`<div class="panel-pad bl-bar">${chips}</div>`+(rows.length?stacked(h,['Source page','Links to','Attributes','First seen','Last seen','Status','Source indexable'],rows)+cap
      :empty(pick==='lost'?'No lost links':'No live links',pick==='lost'?'None of the links on record is lost.':'None of the links on record is live right now.')));
  }
  const sub=ledgerOn?`Won after outreach, or already linking to you. ${BL_CADENCE}`:'Won after outreach, or already linking to you when it was found.';
  if(!won&&!already&&!live&&!lost30&&!toInt(b?.lost)&&!toInt(b?.missing))return panel('Backlinks',sub,empty('No verified backlinks yet',BL_CADENCE));
  const site=x=>x&&typeof x==='object';
  const by=b?.by_site&&typeof b.by_site==='object'?Object.entries(b.by_site).filter(([d,x])=>/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)&&site(x)).map(([d,x])=>[d,toInt(x.won),toInt(x.already_linking),x.live!=null?toInt(x.live):null,x.lost!=null?toInt(x.lost):null])
    .filter(([,w,a,l,o])=>w||a||l||o).sort((x,y)=>y[1]-x[1]||y[2]-x[2]||x[0].localeCompare(y[0])):[];
  const tile=(k,v,label,tone='')=>`<div class="ap-split-item ${tone}"><strong data-bl="${k}">${n(v)}</strong><span>${label}</span></div>`;
  // BL-7 (live, lost_30d) and W2-A (lost, missing, monitored) counts, each only when the summary carries it.
  const extra=[has('live')&&tile('live',live,'Live now','good'),has('missing')&&tile('missing',toInt(b.missing),'Missing (re-checking)',toInt(b.missing)?'warn':''),
    has('lost_30d')&&tile('lost30',lost30,'Lost (30 days)',lost30?'bad':''),has('lost')&&tile('lost',toInt(b.lost),'Lost',toInt(b.lost)?'bad':'')].filter(Boolean);
  const tiles=`<div class="ap-split bl-counts${extra.length?' bl-counts-wide':''}">${tile('won',won,'Won after outreach','good')}${tile('already',already,'Already linking to you')}${extra.join('')}</div>`
    +(has('monitored')?`<p class="ap-note">${n(toInt(b.monitored))} link${toInt(b.monitored)===1?'':'s'} re-checked in the last 35 days.</p>`:'')+ledgerLine(b,h)+impactCounts(s?.link_impact,h);
  const ext=by.some(r=>r[3]!=null||r[4]!=null);
  const sites=by.length?stacked(h,['Your site','Won','Already linking',...(ext?['Live','Lost']:[])],by.map(([d,w,a,l,o])=>`<tr><td><strong>${e(d)}</strong></td><td>${n(w)}</td><td>${n(a)}</td>${ext?`<td>${l==null?'—':n(l)}</td><td>${o==null?'—':n(o)}</td>`:''}</tr>`)):'';
  return panel('Backlinks',`${sub} The public summary carries counts only.`,`<div class="panel-pad">${tiles}<p class="ap-note">Which publisher, page and anchor is in the vault. <button type="button" class="linklike" data-ap="unlock">Unlock to see each link</button></p></div>${sites}`);
}

const OFFER_LABEL={broken_citation_fix:'Replace a dead citation',unlinked_mention:'Make an existing mention clickable',tool_resource:'Free tool for their readers',
  original_data:'Original method or data',competitor_alternative:'Alternative to a resource they cite',resource_update:'Resource-list addition'};
/**
 * Draft-only partnership proposals (partnership.mjs) from the vault: the offer, the evidence it rests on, the pilot arm and the
 * draft to review. Nothing here sends: the owner copies a draft, edits it and sends it from Gmail if it is right.
 */
export function partnershipsPanel(list,h,pilot=null,{max=30,marks=null}={}){
  const {escapeHTML:e,external,n,panel,empty}=h,all=Array.isArray(list)?list:[],open=all.filter(x=>x&&x.status==='proposed'),approved=all.filter(x=>x&&x.status==='approved');
  const arms=pilot?.arms?`Pilot: ${['value_led','resource_pitch'].map(k=>`${k==='value_led'?'value-led':'resource pitch'} ${n(toInt(pilot.arms[k]?.contacted))} sent, ${n(toInt(pilot.arms[k]?.matured))} matured, ${n(toInt(pilot.arms[k]?.positive))} positive${pilot.arms[k]?.reply_rate?` (reply rate ${Math.round(100*pilot.arms[k].reply_rate.rate)}%, 95% CI ${Math.round(100*pilot.arms[k].reply_rate.low)}–${Math.round(100*pilot.arms[k].reply_rate.high)}%)`:''}`).join('; ')}.${pilot.exploratory?' Exploratory: too few matured publishers to compare the arms.':''}${pilot.stop?' Stopped: '+(pilot.stops||[]).join('; '):''}`:'';
  const rows=[...approved,...open].slice(0,max).map(x=>{const pg=httpUrl(x.page_url),as=httpUrl(x.asset_url);
    return `<tr><td><strong>${e(x.domain)}</strong>${pg?external(pg,blPath(pg)):''}<small>${e(x.site)} · ${e(x.channel==='email'?'email':'contact form')}</small></td>`
      +`<td><span class="tag blue">${e(own(OFFER_LABEL,x.offer_type)||x.offer_type)}</span>${as?`<small>${external(as,blPath(as))}</small>`:''}<small>score ${n(toInt(x.score))} · ${e(x.arm==='value_led'?'value-led arm':'resource-pitch arm')}</small></td>`
      +`<td>${(Array.isArray(x.evidence)?x.evidence:[]).slice(0,4).map(v=>`<small>${e(v?.fact||'')}</small>`).join('')}</td>`
      +`<td><details><summary>Draft</summary><div class="pre-detail">${e(x.draft||'')}</div></details>${x.status==='approved'?`<small>Approved ${e(utcDay(x.approved_at)||'')}: send it from Gmail yourself; the Sent-folder check marks it sent.</small>`+ledgerButtons(x,{marks,e,yes:'partner_approve',no:'partner_reject',yesLabel:'',noLabel:'Withdraw approval',what:x.domain}):ledgerButtons(x,{marks,e,yes:'partner_approve',no:'partner_reject',yesLabel:'Approve',noLabel:'Reject',what:x.domain})}</td></tr>`});
  return panel('Partnership proposals (draft-only)',`${n(open.length)} waiting for your decision${approved.length?`, ${n(approved.length)} approved and not sent yet`:''}. Each rests on a benefit to the publisher alone; no link is asked in return. Nothing is sent: review, edit and send by hand if it fits. ${arms}`,
    rows.length?stacked(h,['Publisher','Offer','Evidence','Draft'],rows)+(open.length+approved.length>max?`<p class="ap-note ap-pad">Showing ${max} of ${n(open.length)}.</p>`:''):empty('No open proposals','They appear once qualified publishers have a concrete reason to link.'));
}
const ACTIVE=new Set(['positive','won','replied','followed_up','sent','drafted','ready','form_ready','contact_form','no_contact']);
const waitsForUs=p=>needsOwner(p)||!!p?.awaiting_us&&!answerDue(p);
const statusRank=s=>{const i=STATUS_ORDER.indexOf(s);return i<0?999:i};
/**
 * The prospect table: decisions first, then replies waiting for an answer, then by status (unknown ones last) and fit.
 * 'needs_you' shows only those two. A search (`q`: part of the domain, an email or the page URL) looks through every prospect,
 * whatever the status filter, so any publisher can be found and acted on (DASH-6).
 */
export function prospectView(all,filter='active',q=''){
  const term=String(q||'').trim().toLowerCase();
  const hit=p=>[p?.domain,p?.email,p?.page_url,...(Array.isArray(p?.emails)?p.emails:[])].some(x=>typeof x==='string'&&x.toLowerCase().includes(term));
  return (all||[]).filter(p=>p&&(term?hit(p):filter==='all'||(filter==='needs_you'?waitsForUs(p):filter==='active'?ACTIVE.has(p.status)||waitsForUs(p):p.status===filter)))
    .sort((a,b)=>(+needsOwner(b)-+needsOwner(a))||(+!!b.awaiting_us-+!!a.awaiting_us)||statusRank(a.status)-statusRank(b.status)||(b.score||0)-(a.score||0));
}
const STATUS_WORDS={delivery_uncertain:'Sent, outcome unknown',owner_skipped:'Never contact (you skipped it)',form_submitted:'Form message sent',form_skipped:'Form message skipped',stale_asset:'Our page is gone'};
const statusWords=s=>STATUS_WORDS[s]||String(s||'').replaceAll('_',' ');
/** The status options of the Prospects filter: every status present (in table order), with counts. */
export function prospectFilterOptions(all,filter='active'){
  const list=(all||[]).filter(Boolean),counts={needs_you:list.filter(waitsForUs).length};for(const p of list)counts[p.status]=(counts[p.status]||0)+1;
  const extra=Object.keys(counts).filter(k=>k!=='needs_you'&&!STATUS_ORDER.includes(k)&&/^[a-z_]{1,40}$/.test(k)).sort();
  return [...(counts.needs_you||filter==='needs_you'?['needs_you']:[]),'active','all',...STATUS_ORDER.filter(x=>counts[x]),...extra]
    .map(x=>`<option value="${x}" ${filter===x?'selected':''}>${x==='needs_you'?'Needs you':x==='active'?'In progress':x==='all'?'All prospects':statusWords(x)} ${counts[x]?`(${counts[x]})`:''}</option>`).join('');
}
/** A lost link and a send of unknown outcome need a look, so they are amber; every other status keeps the shared tag. */
export function prospectTag(status,{escapeHTML:e,statusTag}){
  return status==='lost'?'<span class="tag amber">Lost</span>':status==='delivery_uncertain'?'<span class="tag amber">Sent, outcome unknown</span>':statusTag(status);
}
/** Said whenever the table shows only its first rows. */
export const prospectCapNote=(total,{n=x=>String(x)}={})=>total>PROSPECT_ROWS?`<p class="ap-note ap-pad" role="status">Showing ${PROSPECT_ROWS} of ${n(total)}: search to find one.</p>`:'';
/** The row badge for a reply that waits for the owner, with the condition in plain words. */
export function replyBadge(p,{escapeHTML:e}){
  if(!waitsForUs(p))return '';
  const d=p.reply_draft,fresh=!!d?.at&&!(Date.parse(d.at)<Date.parse(p.last_reply_at||'')),drafted=fresh&&d.mode==='draft';
  if(needsOwner(p))return `<span class="tag red ap-need-tag">Needs your answer</span><small class="ap-why">Condition: <b>${e(CONDITION_WORDS[p.condition]||(p.condition?'another condition':'not stated'))}</b>${p.condition==='paid'?' (a fee needs your explicit approval)':''}. ${drafted?'A draft answer is in Gmail Drafts: edit it to say yes or no.':'Answer in the same Gmail thread.'}</small>`;
  return `<span class="tag amber ap-need-tag">Reply waiting</span><small class="ap-why">${drafted?'An answer is drafted in Gmail Drafts: check it and send.':fresh&&d.mode==='none'&&d.reason?`Not drafted (${e(String(d.reason).replaceAll('_',' '))}): answer in Gmail.`:'Answer in the same Gmail thread.'}</small>`;
}
const copyBtn=(id,label)=>`<button class="outline-btn ap-copy" type="button" data-ap="copy" data-copy="${id}">${label}</button>`;
/**
 * Prospects > Exchanges: which publisher (B) and article, which page of ours links back (C), the page they link to (A),
 * and the status. A live link of theirs gets the exact "Add this link" instruction with the HTML to paste; overdue ones
 * come first, in red. Fulfilled, declined and lapsed exchanges sit collapsed below.
 */
export function exchangesPanel(all,h,now=Date.now()){
  const {escapeHTML:e,external,niceTime,panel,table,empty}=h,list=exchangeView(all,now);
  const open=list.filter(p=>XCH_OPEN.includes(p.exchange.status)),closed=list.filter(p=>XCH_CLOSED.includes(p.exchange.status));
  const owed=open.filter(p=>p.exchange.status==='their_link_live').length,late=open.filter(p=>lateOwed(p.exchange,now)).length;
  const HEAD=['Publisher and their article','Your page that links back','Their link goes to','Status'];
  const row=(p,i)=>{const x=p.exchange,overdue=lateOwed(x,now),live=x.status==='their_link_live';
    const tone=overdue?'red':live?'amber':x.status==='fulfilled'?'green':XCH_CLOSED.includes(x.status)?'':'blue';
    const note=live?`${overdue?'Overdue since':'Due by'} ${niceTime(x.owed_by)}`:x.status==='fulfilled'?`Verified ${niceTime(x.fulfilled_at)}`
      :x.status==='accepted'?`Agreed ${niceTime(x.accepted_at)}`:x.status==='declined'?`Declined ${niceTime(x.declined_at)}`
      :x.status==='lapsed'?`Lapsed ${niceTime(x.lapsed_at)}${LAPSE_WORDS[x.lapse_reason]?`: ${LAPSE_WORDS[x.lapse_reason]}`:''}`
      :`Offered ${niceTime(x.offered_at)}${x.via==='form'?' on their contact form':''}`;
    const main=`<tr class="ap-xrow${overdue?' ap-late':live?' ap-owed':''}"><td data-th="Publisher (B)"><strong>${e(p.domain)}</strong><small>${external(x.their_url||p.page_url,(x.their_title||p.title||x.their_url||'').slice(0,80))}</small></td><td data-th="Your page that links back (C)">${external(x.partner_page,(x.partner_title||x.partner_page||'').slice(0,80))}<small>on ${e(x.partner_site)}: a contextual link to their article, in the text</small></td><td data-th="Their link goes to (A)">${external(p.asset_url,(p.asset_title||p.asset_url||'').slice(0,60))}<small>${e(p.site)}</small></td><td data-th="Status"><span class="tag ${tone}">${e(XCH_WORDS[x.status])}</span><small>${e(note)}</small></td></tr>`;
    if(!live)return main;
    const url=httpUrl(x.their_url),anchor=naturalAnchor(x,p),id=`apx-${i}`;
    return main+`<tr class="ap-xdo${overdue?' ap-late':' ap-owed'}"><td colspan="4"><div class="ap-addlink"><strong>Add this link${overdue?' now: it is overdue':''}</strong>
      <p>On ${external(x.partner_page,x.partner_page)}, add a link to ${url?external(url,url):'their article (open it from the first column)'} inside the body text, with a natural anchor such as <b>“${e(anchor)}”</b>.</p>
      ${url?`<div class="ap-snippet"><code id="${id}">${e(returnLinkHtml(url,anchor))}</code>${copyBtn(id,'Copy HTML')}<span class="ap-hidden-copy" id="${id}-u">${e(url)}</span>${copyBtn(id+'-u','Copy URL')}</div>`:''}
      ${x.over_cap?`<small>This page already carries 2 exchanges: you may add the link on another related page of ${e(x.partner_site)} instead; Autopilot accepts it from any page of that site.</small>`:''}
      <small>Autopilot finds the link on the next crawl and marks this exchange done.</small></div></td></tr>`};
  const f=closed.filter(p=>p.exchange.status==='fulfilled').length,gone=closed.length-f;
  const closedHtml=closed.length?`<details class="ap-closed"><summary>${[f&&`${f} fulfilled`,gone&&`${gone} declined or lapsed`].filter(Boolean).join(' · ')}</summary><div class="ap-stack">${table(HEAD,closed.map((p,i)=>row(p,open.length+i)))}</div></details>`:'';
  const body=open.length?`<div class="ap-stack">${table(HEAD,open.map(row))}</div>`:closed.length?`<p class="ap-note ap-pad">No open exchanges right now.</p>`:'';
  return panel('Exchanges (legacy, retired)',owed?`${owed} return link${owed===1?'':'s'} to add${late?` (${late} overdue)`:''}. Autopilot verifies each one from the next crawl. Decrypted locally.`:'3-way exchanges: they link to one of your sites, you link back from a related page on another of your sites. Decrypted locally.',
    list.length?body+closedHtml:empty('No link exchanges yet','Pitches offer one when a genuinely related page on another of your sites can link back.'));
}
/**
 * Prospects > Contact forms: the publisher, their form (new tab), the subject and message to copy, and when it was prepared.
 * With the control token, "Mark sent" and "Skip" tell Autopilot (owner actions form_sent / form_skip). Without one, the only
 * fallback is "Hide on this device", which Autopilot never learns about. Held messages (paused site, skipped publisher) are left out.
 */
export function formsPanel(all,h,pasted={},marks={},{token=true,held=null,keptAt='stopped'}={}){
  const {escapeHTML:e,external,niceTime,panel,table,empty}=h,list=formQueueView(all,held||{}),done=p=>!token&&!!pasted?.[p.id],heldN=formQueueView(all).length-list.length;
  const tell=p=>{const q=marks?.['form:'+p.id];return q?`<small class="st-queued" tabindex="-1" id="apfq-${sid(p.id)}" data-queued="${e('form:'+p.id)}">${q.x.a==='form_sent'?'Marked sent':'Skipped'}: ${heldWords(q,keptAt)?.row||'applies in the next run'}</small>`
    :`<span class="ap-formacts"><button class="primary ap-mark" type="button" id="apf-${sid(p.id)}-sent" data-ap="do" data-act="form_sent" data-id="${e(p.id)}">Mark sent</button><button class="outline-btn ap-mark" type="button" id="apf-${sid(p.id)}-skip" data-ap="do" data-act="form_skip" data-id="${e(p.id)}">Skip</button></span>`};
  const row=p=>{const m=p.form_message,id=`apf-${sid(p.id)}`,form=httpUrl(m.form_url),was=done(p);
    return `<tr class="${was?'ap-pasted':''}"><td data-th="Publisher"><strong>${e(p.domain)}</strong><small>${external(p.page_url,(p.title||p.page_url||'').slice(0,80))}</small><small>Prepared ${e(niceTime(m.at))}${p.exchange?.via==='form'&&p.exchange.status==='offered'?` · offers a link from ${e(p.exchange.partner_site)}`:''}</small></td><td data-th="Form">${form?`<a class="primary ap-mark ap-copy" id="${id}-open" href="${e(form)}" target="_blank" rel="noopener noreferrer" data-ap="copyopen" data-copy="${id}-b">Copy message &amp; open form ↗</a>`:'—'}<small>Opens their site in a new tab. Paste, check and send it there yourself.</small>${token?tell(p):`<button class="outline-btn ap-mark" type="button" id="${id}-hide" data-ap="form-pasted" data-id="${e(p.id)}">${was?'Show again':'Hide on this device'}</button>`}</td><td data-th="Subject and message"><div class="ap-copyhead"><span>Subject</span>${copyBtn(id+'-s','Copy subject')}</div><input id="${id}-s" class="ap-form-copy" type="text" readonly value="${e(m.subject)}"><div class="ap-copyhead"><span>Message</span>${copyBtn(id+'-b','Copy message')}</div><textarea id="${id}-b" class="ap-form-copy" rows="8" readonly>${e(m.body)}</textarea></td></tr>`};
  const HEAD=['Publisher','Form','Subject and message'],todo=list.filter(p=>!done(p)),marked=list.filter(done);
  const markedHtml=marked.length?`<details class="ap-closed"><summary>${marked.length} hidden on this device</summary><div class="ap-stack">${table(HEAD,marked.map(row))}</div></details>`:'';
  return panel('Contact forms',`${list.length} ready to paste${marked.length?` (${marked.length} hidden on this device)`:''}${heldN?`; ${heldN} held for a paused site or a publisher you skipped`:''}: these publishers publish no email address. Autopilot never submits a form, and expires a message after 21 days. Decrypted locally.`,
    list.length?(todo.length?`<div class="ap-stack">${table(HEAD,todo.map(row))}</div>`:'<p class="ap-note ap-pad">Every prepared message is hidden on this device.</p>')+markedHtml
      :empty('No contact-form messages waiting','Up to the daily setting are prepared each day for publishers that only have a contact form.'));
}
function privatePanel(h,s,tasks,marks,keptAt,ui,recovery,token){
  const {escapeHTML:e,external,n,niceTime,statusTag,panel,table,empty}=h;
  const fallback=Number(s?.outreach?.form_queue?.fallback_candidates)||0;
  const note=fallback?`<p class="ap-note">${n(fallback)} additional first-party forms from held inboxes await checks and space in the manual queue. Nothing is submitted automatically.</p>`:'';
  const vline=vaultLine(s?.capabilities,h),vaultInfo=note+(vline?`<div class="ap-inset">${vline}</div>`:'');
  if(!ui.vault){
    const canReset=!!ui.diag?.secrets;
    const waiting=[tasks.owed&&`${n(tasks.owed)} return link${tasks.owed===1?'':'s'} to add${tasks.overdue?` (${n(tasks.overdue)} overdue)`:''}`,tasks.forms&&`${n(tasks.forms)} contact-form message${tasks.forms===1?'':'s'} to paste`].filter(Boolean);
    return panel('Prospects & conversations','Encrypted in the public repo · unlocked only in your browser with the vault key',
    `${vaultInfo}${waiting.length?`<div class="ap-inset ap-unlock-why"><b>Unlock to see:</b> ${e(waiting.join(' and '))}, with the exact pages and text.</div>`:''}<div class="ap-inset ap-vault-help"><p>The <b>vault key</b> is not your GitHub token. It is the separate <code>LINKFORGE_DATA_KEY</code> created during setup (saved on the setup computer in <code>.linkforge/autopilot-unlock-key.txt</code>). Don't have it? Use <b>New key, keep my data</b>: this browser and GitHub get the same new key, and the next run re-seals your vault with it, so nothing is lost.</p></div>
    <div class="ap-inset">${recoveryLine(recovery.state,{e,busy:recovery.busy,hasToken:token})}</div><form class="inline-form ap-inset" id="ap-unlock" data-unlock><input id="ap-key" aria-label="Vault key" type="password" autocomplete="off" placeholder="Paste vault key (LINKFORGE_DATA_KEY)" minlength="16" required><button class="primary" type="submit">Unlock</button>
      <button class="outline-btn" type="button" data-ap="rekey" ${ui.busy?'disabled':''} ${canReset?'':'aria-disabled="true"'} title="${canReset?'':'Needs a GitHub control token that may write secrets (⚙ Settings, step 1)'}">${ui.busy==='rekey'?'Creating…':'New key, keep my data'}</button>
      <button class="outline-btn" type="button" data-ap="newvault" ${ui.busy?'disabled':''} ${canReset?'':'aria-disabled="true"'} title="${canReset?'':'Needs a GitHub control token that may write secrets (⚙ Settings, step 1)'}">${ui.busy==='newvault'?'Creating…':'Create a new vault key'}</button></form>${ui.error?`<div class="alert-warning ap-inset">${e(ui.error)}</div>`:''}`);
  }
  const all=Object.values(ui.vault.prospects||{}),shown=prospectView(all,ui.filter,ui.q);
  // 50 rows at a time (a phone stacks each as a card), "Show 50 more" up to the 200-row cap (DASH-M5).
  const limit=Math.min(PROSPECT_ROWS,Math.max(PROSPECT_PAGE,ui.rows||0)),capped=Math.min(shown.length,PROSPECT_ROWS);
  const moreRows=shown.length>limit&&limit<PROSPECT_ROWS?`<p class="ap-note ap-pad ap-more-rows">Showing ${n(limit)} of ${n(shown.length)}. <button type="button" class="outline-btn" id="ap-more-rows" data-ap="more-rows">Show ${n(Math.min(PROSPECT_PAGE,capped-limit))} more</button></p>`:'';
  const rows=shown.slice(0,limit)
    .map(p=>{const last=(p.history||[]).at(-1);const lastReply=[...(p.history||[])].reverse().find(h=>h.type==='reply');return `<tr><td data-th="Publisher"><strong>${e(p.domain)}</strong><small>${e(p.site)} · fit ${n(p.score)}</small></td><td data-th="Their page">${external(p.page_url,p.title||p.page_url)}<small>${e(p.reason||p.fit_section||p.query||'')}</small>${p.broken_link?`<small class="ap-why">Dead link to replace: “${e(p.broken_link.anchor||p.broken_link.host)}” (${e(p.broken_link.host)}, ${e(String(p.broken_link.reason).replaceAll('_',' '))})</small>`:''}</td><td data-th="Contact">${p.email?e(p.email):p.contact_form?external(p.contact_form,'Contact form'):'—'}${p.contact_quality?`<small>${e(p.contact_quality.status==='verified'?'✓ inbox verified':'held: '+String(p.contact_quality.reason||'').replaceAll('_',' '))}</small>`:''}</td><td data-th="Our asset">${external(p.asset_url,(p.asset_title||'').slice(0,60))}</td><td data-th="Status">${prospectTag(p.status,h)}${replyBadge(p,h)}${lastReply?.excerpt?`<small>“${e(lastReply.excerpt.slice(0,160))}”</small>`:''}<small>${last?e(last.type+' · '+niceTime(last.at)):''}</small>${skipControl(p,marks,h,{keptAt})}</td></tr>`});
  const opts=prospectFilterOptions(all,ui.filter),q=String(ui.q||'').trim();
  const search=`<input type="search" class="search-input ap-search" id="ap-search" value="${e(ui.q||'')}" placeholder="Search all: domain, email or page URL" aria-label="Search all prospects by domain, email or page URL" autocomplete="off">`;
  return panel('Prospects & conversations',`${n(all.length)} publishers tracked · decrypted locally`,
    `${vaultInfo}<div class="table-toolbar">${search}<select class="selector" id="ap-filter" aria-label="Show prospects"${q?' disabled title="Clear the search to filter by status"':''}>${opts}</select><button class="outline-btn" id="ap-lock" type="button">Lock</button><button class="outline-btn" type="button" data-ap="copykey">Copy vault key</button></div>${q?`<p class="ap-note ap-pad" role="status">${n(shown.length)} match${shown.length===1?'':'es'} “${e(q)}” among all prospects.</p>`:''}${limit>=PROSPECT_ROWS?prospectCapNote(shown.length,h):''}${rows.length?`<div class="ap-stack ap-prospects">${table(['Publisher','Their page','Contact','Our asset','Status'],rows)}</div>${moreRows}`:empty(q?'No prospect matches':'Nothing in this view',q?'Try part of the domain, the email or the page address.':'Change the filter to see more prospects.')}`);
}

/** Statuses a publisher can still be contacted from: "Never contact" (owner action skip) stops every path, follow-ups included. */
const SKIPPABLE=new Set(['ready','drafted','form_ready','contact_form','no_contact','contact_unverifiable','sent','followed_up']);
export function skipControl(p,marks,{escapeHTML:e},{keptAt='stopped'}={}){
  if(!SKIPPABLE.has(p?.status)||!p.id)return '';
  const q=marks?.['skip:'+p.id];
  if(q)return `<small class="st-queued" tabindex="-1" id="skq-${sid(p.id)}" data-queued="${e('skip:'+p.id)}">Never contact: ${heldWords(q,keptAt)?.row||'queued for the next run'}</small>`;
  return `<button type="button" class="outline-btn ap-mark" data-ap="do" data-act="skip" data-id="${e(p.id)}" aria-label="Never contact ${e(p.domain)} again">Never contact</button>`;
}

export default function render({s,h,ui,recovery,ny,marks,keptAt,vp,token,pasted,held}){
  const winsPanel=`<div class="ap-gap ap-anchor" id="ap-backlinks">${headed(backlinksPanel(s,h,{prospects:vp,ledger:ui.vault?.backlinks||null,restorations:ui.vault?.restorations||null,filter:ui.blFilter,marks}),'ap-backlinks-title')}</div>`;
  return `<div class="ap-gap ap-anchor" id="ap-private">${privatePanel(h,s,ny,marks,keptAt,ui,recovery,token)}</div>`+(vp&&ui.vault?.partnerships?.length?`<div class="ap-gap ap-anchor" id="ap-partnerships">${partnershipsPanel(ui.vault.partnerships,h,s.partnership_pilot,{marks})}</div>`:'')+(vp?`<div class="ap-gap ap-anchor" id="ap-exchanges">${headed(exchangesPanel(vp,h),'ap-exchanges-title')}</div><div class="ap-gap ap-anchor" id="ap-forms">${headed(formsPanel(vp,h,pasted,marks,{token,held,keptAt}),'ap-forms-title')}</div>`:'')+winsPanel;
}

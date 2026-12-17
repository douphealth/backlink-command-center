/**
 * Portfolio editorial partnership planner (Dec 2026 audit). Draft-only: it never sends, never writes a Gmail draft, never
 * promises anything and never touches a site. It replaces nothing in outreach; it plans, for qualified publishers not yet
 * contacted, ONE concrete collaboration that is useful to that publisher on its own merits, and keeps a ledger the owner
 * reviews (vault only; the public summary carries counts).
 *
 * Google's spam policies (developers.google.com/search/docs/essentials/spam-policies, read 2026-12-10) name as link spam:
 * "Excessive link exchanges ('Link to me and I'll link to you') or partner pages exclusively for the sake of cross-linking",
 * exchanging money, goods or services for links, automated link building, and requiring a link by contract without letting the
 * other owner qualify it. Compensated links are allowed when qualified (rel="sponsored", or "nofollow"). So, here:
 *  - no offer is ever conditional on a link back, and no draft mentions one: proposals rest on the publisher's own benefit
 *    (a dead citation fixed, an existing mention made clickable, a free tool or original data for their readers);
 *  - third-site (ABC) routing stays retired (exchange.mjs); legacy obligations stay visible in the exchange ledger only;
 *  - anything with consideration (a fee, a placement in return) is never planned; if one is recorded it must carry
 *    rel="sponsored" (or nofollow) and is never counted as an earned link (qualifyLink);
 *  - every proposal states its evidence, taken only from what the crawl and qualification stored (no invented facts).
 * Pure functions plus a ledger update on `state`; no I/O.
 */
import {hashId,normUrl} from './util.mjs';
import {ownerHold} from './owner-actions.mjs';
import {isSuppressed} from './recipient-policy.mjs';
import {pitchable} from './assets.mjs';
import {OPT_OUT,greetName,greetFor} from './pitch.mjs';

export const PARTNERSHIP_VERSION=1;
/** The offers, strongest publisher benefit first. Each needs its own evidence (offerFor). */
export const OFFERS={
  broken_citation_fix:{label:'Replace a dead citation',benefit:20},
  unlinked_mention:{label:'Make an existing mention clickable',benefit:20},
  tool_resource:{label:'A free tool for their readers',benefit:14},
  original_data:{label:'Original method or data they can cite',benefit:14},
  competitor_alternative:{label:'An alternative to a resource they already cite',benefit:10},
  resource_update:{label:'A resource-list addition',benefit:8},
};
export const MIN_SCORE=55;
// Statuses of a prospect that mean it was already contacted (or is being): never planned again.
const CONTACTED=new Set(['sent','followed_up','replied','positive','won','lost','declined','bounced','delivery_uncertain','form_submitted','drafted','skipped_duplicate']);
const PLANNABLE=new Set(['ready','contact_form']);
const QUALITY={'free tool':25,'original method or data':25,'flagship page':20,'reference page':18,'in-depth guide':15};

/** The offer a prospect's stored evidence supports (null when none does), with the facts it rests on. */
export function offerFor(p,asset,why){
  const ev=[];const page=s=>ev.push({about:'their_page',fact:s}),ours=s=>ev.push({about:'our_page',fact:s});
  if(p.title)page(`Their page: "${String(p.title).slice(0,120)}"`);
  if(p.fit_section)page(`Relevant section: "${String(p.fit_section).slice(0,120)}"`);
  if(asset?.title)ours(`Our page: "${String(asset.title).slice(0,120)}" (${why})`);
  const b=p.broken_link;
  if(b&&(b.anchor||b.host)){page(`A link on their page no longer works${b.anchor?`: "${String(b.anchor).slice(0,80)}"`:''}${b.host?` (to ${String(b.host).slice(0,60)})`:''}${b.reason?`, ${String(b.reason).replaceAll('_',' ').slice(0,40)}`:''}`);return {type:'broken_citation_fix',evidence:ev}}
  if(p.kind==='mention'){page('Their page already names our site without linking to it');return {type:'unlinked_mention',evidence:ev}}
  if(why==='free tool')return {type:'tool_resource',evidence:ev};
  if(why==='original method or data')return {type:'original_data',evidence:ev};
  const c=p.competitor_link;
  if(c&&c.match==='specific'&&c.anchor){page(`They cite a comparable resource: "${String(c.anchor).slice(0,80)}"`);return {type:'competitor_alternative',evidence:ev}}
  if(p.resource_page){page('Their page is a curated resource list');return {type:'resource_update',evidence:ev}}
  return null;
}

/**
 * Score 0–100 from topical fit (their qualification score), resource quality (why our page is pitchable), publisher benefit
 * (the offer), evidence confidence (how many stored facts back it) and effort (a contact form costs the owner more).
 */
export function scoreProposal(p,offer,why,{contactForm=false}={}){
  const fit=Math.round(30*Math.max(0,Math.min(100,Number(p.score)||0))/100);
  const quality=QUALITY[why]??10,benefit=OFFERS[offer.type]?.benefit??0;
  const confidence=Math.min(10,offer.evidence.length*3)+(p.title?2:0)-(p.page_truncated?3:0);
  const effort=contactForm?-5:0;
  return {score:Math.max(0,Math.min(100,fit+quality+benefit+confidence+effort+10)),parts:{fit,quality,benefit,confidence,effort}};
}

/** Pilot arm, fixed per publisher (a hash of its domain): half value-led proposals, half ordinary resource pitches. */
export const pilotArm=domain=>Number.parseInt(hashId('pilot|'+String(domain||'').toLowerCase()),36)%2?'value_led':'resource_pitch';

/**
 * How a link must be qualified and whether it counts as earned. Consideration (money, goods, services, a placement) requires a
 * qualified rel and is never earned ranking equity; a link conditional on another is refused outright.
 */
export function qualifyLink({compensated=false,conditional=false,exchange=false}={}){
  if(conditional)return {allowed:false,reason:'a link conditional on another link is a link scheme'};
  if(compensated)return {allowed:true,required_rel:['sponsored','nofollow'],disclosure_required:true,earned:false};
  if(exchange)return {allowed:true,required_rel:null,disclosure_required:false,earned:false}; // legacy ABC: tracked, never counted as earned
  return {allowed:true,required_rel:null,disclosure_required:false,earned:true};
}

/** The draft for the owner to review (never sent by this module). No reciprocity, no claim beyond the stored evidence. */
export function draftProposal(entry,p,asset,{senderName='',site=null}={}){
  const hi=`Hi ${greetFor(p)||'there'},`,t=String(asset?.title||'').slice(0,90),their=String(p.title||'your page').slice(0,90);
  const b=p.broken_link,body={
    broken_citation_fix:`I was reading "${their}" and noticed that the link${b?.anchor?` "${String(b.anchor).slice(0,60)}"`:''} no longer works. If it helps, "${t}" covers the same ground and is free to read: ${asset?.url}`,
    unlinked_mention:`Thanks for mentioning ${site?.domain||'our site'} in "${their}". If you'd like readers to be able to click through, the page is ${asset?.url}`,
    tool_resource:`Your readers of "${their}" might find "${t}" useful: it's a free tool, no sign-up: ${asset?.url}`,
    original_data:`"${their}" touches on a question we looked into for "${t}". The method and numbers are public if they're useful to you: ${asset?.url}`,
    competitor_alternative:`"${their}" points readers to a resource on this topic; "${t}" is another free option they could compare: ${asset?.url}`,
    resource_update:`If you update "${their}", "${t}" might be a fit for the list: ${asset?.url}`,
  }[entry.offer_type];
  return [hi,'',body,'',OPT_OUT,'','Best,',senderName||'The editorial team',site?.domain].filter(x=>x!=null&&x!==undefined).join('\n');
}

/**
 * Plan (or refresh) proposals for qualified, uncontacted publishers. `assets`: the ranked pages (assets.mjs); `blocked`: URLs Google
 * will not index as themselves; `paused`: sites the owner paused. Entries past 'proposed' are never changed here.
 * Returns counts only: {considered, proposed, refreshed, rejected:{reason:n}, by_offer, by_arm}.
 */
const STALE_DAYS=120;
const ageDays=(at,now)=>{const t=Date.parse(at||'');return Number.isFinite(t)?(now.getTime()-t)/DAY:0};
export function planPartnerships({state,sites=[],assets=[],blocked=new Set(),paused=[],senderName='',now=new Date(),max=40}){
  state.partnerships??={};const L=state.partnerships,iso=now.toISOString();
  const bySite=new Map(sites.map(s=>[s.domain,s])),byUrl=new Map(assets.map(a=>[a.url,a])),pausedSet=new Set(paused||[]);
  const stats={considered:0,proposed:0,refreshed:0,rejected:{},by_offer:{},by_arm:{value_led:0,resource_pitch:0}};
  const reject=(id,why)=>{stats.rejected[why]=(stats.rejected[why]||0)+1;if(L[id]?.status==='proposed'){L[id].status='withdrawn';L[id].withdrawn_reason=why;L[id].updated_at=iso}};
  // A proposal the owner then sent by hand (the Sent-folder check records it as the prospect's first pitch or form message) is
  // closed as 'sent' with that time: the pilot measures from it. Nothing here sends; it only reads the record.
  // Attribution is kept clean for the pilot: only a pitch the owner sent by hand from Gmail (restored from the Sent folder,
  // reconciled) counts as this proposal sent. An automatic pitch by the engine supersedes it; a contact form the owner marked
  // submitted is recorded but unattributed (it may carry the ordinary prepared message), so the pilot leaves it out.
  stats.marked_sent=0;stats.superseded=0;
  // An approved proposal waits for the owner to send it by hand. It is withdrawn (the approval kept on record) as soon as sending
  // it would no longer be allowed: the publisher opted out or was suppressed, the owner skipped it, or its site was paused.
  stats.approved_withdrawn=0;
  for(const e of Object.values(L)){if(e?.status!=='approved')continue;const p=state.prospects?.[e.prospect_id];
    const why=!p?'prospect_gone':pausedSet.has(p.site)?'site_paused':ownerHold(state,p)?'owner_hold':isSuppressed(state,p.email,p.domain)||state.suppression?.[p.domain]?'suppressed':null;
    if(why){Object.assign(e,{status:'withdrawn',withdrawn_reason:why,updated_at:iso});stats.approved_withdrawn++}}
  for(const e of Object.values(L)){if(e?.status!=='proposed'&&e?.status!=='approved')continue;const p=state.prospects?.[e.prospect_id];
    const after=(p?.history||[]).filter(h=>h&&String(h.at||'')>=String(e.created_at||'')).sort((a,b)=>String(a.at).localeCompare(String(b.at)));
    const h=after.find(h=>(h.type==='initial'&&h.mode!=='draft')||h.type==='form_submitted');if(!h)continue;
    if(h.type==='initial'&&!h.reconciled){Object.assign(e,{status:'superseded',withdrawn_reason:'engine_pitch',updated_at:iso});stats.superseded++;continue}
    Object.assign(e,{status:'sent',sent_at:h.at,attribution:h.type==='initial'?'owner_gmail':'owner_form_unverified',updated_at:iso});stats.marked_sent++}
  Object.assign(stats,trackOutcomes(state,{now}));
  const cands=Object.values(state.prospects||{}).filter(p=>p&&PLANNABLE.has(p.status)).sort((a,b)=>(Number(b.score)||0)-(Number(a.score)||0));
  for(const p of cands){
    if(stats.proposed+stats.refreshed>=max)break;
    const id=hashId('partnership|'+p.id);stats.considered++;
    if(L[id]&&L[id].status!=='proposed')continue; // owner decided, or it moved on: never rewritten
    if(ageDays(p.found_at,now)>STALE_DAYS){reject(id,'stale');continue} // the page evidence is too old to cite without a fresh look
    const site=bySite.get(p.site);
    if(!site){reject(id,'site_unknown');continue}
    if(pausedSet.has(p.site)){reject(id,'site_paused');continue}
    if(ownerHold(state,p)){reject(id,'owner_hold');continue}
    if(isSuppressed(state,p.email,p.domain)||state.suppression?.[p.domain]){reject(id,'suppressed');continue}
    // An engine draft already waiting in Gmail counts too: the owner would otherwise hold two drafts for one publisher, and which
    // one went out could not be told apart.
    if(CONTACTED.has(p.status)||(p.history||[]).some(h=>['initial','followup','form_submitted'].includes(h?.type))){reject(id,'already_contacted');continue}
    if(p.fee_request||p.exchange?.status){reject(id,'consideration_involved');continue}
    if(!p.email&&!p.contact_form){reject(id,'no_contact');continue}
    const asset=byUrl.get(p.asset_url);if(!asset){reject(id,'asset_not_ranked');continue}
    const ok=pitchable(asset,site);if(!ok.ok){reject(id,'asset_not_pitchable');continue}
    if(blocked.has(normUrl(asset.url))||blocked.has(asset.url)){reject(id,'asset_not_indexable');continue}
    const offer=offerFor(p,asset,ok.why);if(!offer){reject(id,'no_concrete_benefit');continue}
    const {score,parts}=scoreProposal(p,offer,ok.why,{contactForm:!p.email});
    if(score<MIN_SCORE){reject(id,'weak_match');continue}
    const arm=pilotArm(p.domain),fresh=!L[id];
    // One proposal per publisher, and a small pilot: at most PILOT.perArm open (unsent) proposals per arm at a time.
    // A publisher the owner rejected is never proposed again (any prospect of it); approved ones still waiting count as open.
    if(Object.values(L).some(x=>x&&x.id!==id&&x.domain===p.domain&&['proposed','approved','rejected',...LIFECYCLE].includes(x.status))){reject(id,'duplicate_publisher');continue}
    if(fresh&&Object.values(L).filter(x=>(x?.status==='proposed'||x?.status==='approved')&&x.arm===arm).length>=PILOT.perArm){reject(id,'pilot_full');continue}
    const entry={...(L[id]||{}),id,v:PARTNERSHIP_VERSION,prospect_id:p.id,site:p.site,domain:p.domain,page_url:p.page_url,asset_url:asset.url,offer_type:offer.type,
      evidence:offer.evidence,score,score_parts:parts,arm,status:'proposed',owner_approval:null,conditional:false,compensated:false,channel:p.email?'email':'contact_form',
      created_at:L[id]?.created_at||iso,updated_at:iso};
    entry.draft=draftProposal(entry,p,asset,{senderName,site});
    L[id]=entry;fresh?stats.proposed++:stats.refreshed++;
    stats.by_offer[offer.type]=(stats.by_offer[offer.type]||0)+1;stats.by_arm[arm]++;
  }
  return stats;
}

/** Pilot design: small, draft-only, unique publishers per arm, matured response window and explicit stop conditions. */
/** Wilson 95% interval for k of n, rounded; null when n is 0. */
export function wilson(k,n,z=1.96){if(!(n>0))return null;const p=k/n,d=1+z*z/n,c=p+z*z/(2*n),m=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n));
  const r=x=>Math.round(x*1000)/1000;return {rate:r(p),low:r(Math.max(0,(c-m)/d)),high:r(Math.min(1,(c+m)/d)),n}}
export const PILOT={perArm:10,matureDays:21,minPerArmForComparison:30,stop:{optOutRate:0.1,bounceRate:0.05,ownerRejectRate:0.5}};
const DAY=864e5;
/**
 * Per arm, over unique publishers whose proposal the owner approved and sent (status 'sent' or later, set by owner actions):
 * contacted, matured (≥ matureDays since sent), replied, positive, won, opted_out, bounced; plus whether a stop condition holds.
 * With fewer than minPerArmForComparison matured publishers per arm the result is exploratory: no winner is declared.
 */
export const RETAIN_DAYS=90;
const LIFECYCLE=['sent','accepted','declined','fulfilled','link_lost'];
/**
 * The ledger after 'sent' (read from stored records only, nothing fetched): the reply and the publisher's answer (prospect status),
 * the link once the backlink ledger saw it from that publisher after the send, its attributes as last verified, whether it is
 * qualified (sponsored/nofollow) and therefore never earned, and retention (still live 90 days after it was first seen).
 * Returns counts: {accepted, fulfilled, link_lost, retained}.
 */
export function trackOutcomes(state,{now=new Date()}={}){
  const L=state.partnerships||{},iso=now.toISOString(),t=now.getTime(),out={accepted:0,fulfilled:0,link_lost:0,retained:0};
  const bare=d=>String(d||'').toLowerCase().replace(/^www\./,'');
  const links=Object.values(state.backlinks||{}).filter(Boolean);
  for(const e of Object.values(L)){if(!e||!LIFECYCLE.includes(e.status)||!e.sent_at)continue;const p=state.prospects?.[e.prospect_id];
    const st=p?.status;
    if(['replied','positive','won','declined'].includes(st)&&!e.replied_at)e.replied_at=(p.history||[]).filter(h=>h?.type==='reply'&&String(h.at||'')>=e.sent_at).map(h=>h.at).sort()[0]||iso;
    if(['positive','won'].includes(st)&&!e.accepted_at){e.accepted_at=iso;if(e.status==='sent')e.status='accepted';out.accepted++}
    if(st==='declined'&&e.status==='sent')e.status='declined';
    const target=normUrl(e.asset_url||'');
    const l=target&&links.filter(x=>x.prospect_id===e.prospect_id&&bare(x.source_domain)===bare(e.domain)&&normUrl(x.current_target||x.target_url||'')===target&&x.origin==='outreach'&&Number(x.checks)>0&&Number.isFinite(Date.parse(x.last_checked||''))&&((x.state==='live'&&[200,304].includes(x.http_status))||(x.state==='lost'&&([200,304].includes(x.http_status)||Number.isFinite(Date.parse(x.last_seen||'')))))&&String(x.first_seen||'')>=e.sent_at)
      .sort((a,b)=>Number(b.state==='live')-Number(a.state==='live')||String(a.first_seen).localeCompare(String(b.first_seen)))[0];
    if(!l){if(e.link){e.link_attribution_legacy??={link:e.link,fulfilled_at:e.fulfilled_at||null,retained_at:e.retained_at||null,link_lost_at:e.link_lost_at||null,reason:'unverified_exact_attribution'};delete e.link;delete e.fulfilled_at;delete e.retained_at;delete e.link_lost_at;if(['fulfilled','link_lost'].includes(e.status))e.status=e.accepted_at?'accepted':'sent';e.updated_at=iso}continue}
    const compensated=Boolean(e.compensated||l.sponsored),q=qualifyLink({compensated});
    e.link={state:l.state,rel:l.rel||'',followed:l.nofollow===false&&l.sponsored===false&&l.ugc===false,sponsored:!!l.sponsored,ugc:!!l.ugc,placement:l.placement||null,
      first_seen:l.first_seen,last_checked:l.last_checked||null,earned:q.earned&&l.nofollow===false&&l.ugc===false&&l.sponsored===false&&l.placement==='content'&&!l.noindex&&(!l.canonical||l.canonical_has_link===true),compensated};
    if(!e.fulfilled_at){e.fulfilled_at=l.first_seen;out.fulfilled++}
    if(l.state==='lost'&&e.status!=='link_lost'){e.status='link_lost';e.link_lost_at=l.lost_at||iso;out.link_lost++}
    else if(l.state==='live'&&['sent','accepted','link_lost'].includes(e.status))e.status='fulfilled';
    if(l.state==='live'&&t-Date.parse(l.first_seen)>=RETAIN_DAYS*DAY&&!e.retained_at){e.retained_at=iso;out.retained++}
    e.updated_at=iso}
  return out;
}
export function pilotStatus(state,{now=Date.now()}={}){
  const arms={value_led:null,resource_pitch:null};for(const k of Object.keys(arms))arms[k]={proposed:0,approved:0,rejected:0,contacted:0,matured:0,replied:0,positive:0,won:0,links:0,earned_links:0,compensated_links:0,retained_90d:0,links_lost:0,opted_out:0,bounced:0};
  const seen=new Set();let unattributed=0;
  for(const e of Object.values(state?.partnerships||{})){
    if(!e||!arms[e.arm]||seen.has(e.arm+'|'+e.domain))continue;
    if(e.attribution&&e.attribution!=='owner_gmail'){unattributed++;continue}seen.add(e.arm+'|'+e.domain);const a=arms[e.arm],p=state.prospects?.[e.prospect_id];
    a.proposed++;if(e.owner_approval==='approved')a.approved++;if(e.owner_approval==='rejected')a.rejected++;
    const sentAt=Date.parse(e.sent_at||'');if(!Number.isFinite(sentAt))continue;a.contacted++;
    const st=p?.status,sup=state.suppression?.[String(p?.email||'').toLowerCase()]||state.suppression?.[e.domain],why=String(sup?.reason||'');
    // Safety signals count at once; outcomes only once the publisher has had the full window to answer (equal exposure per arm).
    if(why==='Opt-out')a.opted_out++;if(st==='bounced'||/delivery failure|refused/i.test(why))a.bounced++;
    if(now-sentAt<PILOT.matureDays*DAY)continue;a.matured++;
    if(['replied','positive','won','declined'].includes(st))a.replied++;if(['positive','won'].includes(st))a.positive++;if(st==='won')a.won++;
    // Links from the ledger's own verification; compensated (sponsored) ones are reported apart and never counted as earned.
    if(e.link){if(e.link.compensated)a.compensated_links++;else a.links++;if(e.link.earned)a.earned_links++;if(e.retained_at)a.retained_90d++;if(e.status==='link_lost')a.links_lost++}
  }
  for(const a of Object.values(arms)){a.reply_rate=wilson(a.replied,a.matured);a.positive_rate=wilson(a.positive,a.matured)}
  const stops=[];
  for(const [k,a] of Object.entries(arms)){
    if(a.contacted>=5&&a.opted_out/a.contacted>PILOT.stop.optOutRate)stops.push(`${k}: opt-outs above ${PILOT.stop.optOutRate*100}%`);
    if(a.contacted>=5&&a.bounced/a.contacted>PILOT.stop.bounceRate)stops.push(`${k}: bounces above ${PILOT.stop.bounceRate*100}%`);
    if(a.approved+a.rejected>=6&&a.rejected/(a.approved+a.rejected)>PILOT.stop.ownerRejectRate)stops.push(`${k}: the owner rejected most proposals`);
  }
  const exploratory=Object.values(arms).some(a=>a.matured<PILOT.minPerArmForComparison);
  // The owner's queue: proposals waiting for a decision, and approved ones not sent yet (counts only).
  const all=Object.values(state?.partnerships||{}).filter(Boolean);
  const decisions={waiting:all.filter(e=>e.status==='proposed').length,approved_unsent:all.filter(e=>e.status==='approved').length,rejected:all.filter(e=>e.status==='rejected').length};
  return {arms,stop:stops.length>0,stops,exploratory,unattributed,decisions};
}

/**
 * Closed-loop outcomes per unique contacted publisher (Dec 2026 master audit, P1). Counts only, safe for the public summary: no
 * domain, address, page or text. One publisher (domain) counts once, in its best outcome, whatever number of prospects or messages.
 *
 * - Cohorts by the month of the first pitch; a publisher is matured 21 days after it (time to answer), and rates are computed on
 *   matured publishers only, with Wilson 95% intervals, and flagged exploratory below MIN_SAMPLE matured publishers or while
 *   nothing was won. These are associations, never causal SEO impact.
 * - A reply that asks for money is a reply and a fee request, never a positive (reply-outcome.mjs).
 * - Replies are attributed to the first pitch or to a follow-up by time (the first reply before the first follow-up).
 * - Links (the backlink ledger, live, by referring domain): earned editorial (followed, in content, after outreach or won
 *   elsewhere) apart from earned but qualified (nofollow, ugc or sponsored: never counted as ranking equity), links that already
 *   existed when found.
 * - DataForSEO spend per earned editorial referring domain (null with none): the only paid cost the vault ledger records.
 */
import {wilson} from './partnership.mjs';
import {replyOutcome} from './reply-outcome.mjs';

const DAY=864e5;
export const MATURE_DAYS=21,MIN_SAMPLE=30;
const CONTACTED=new Set(['sent','followed_up','replied','positive','won','lost','declined','bounced','delivery_uncertain']);
const RANK={contacted:1,bounced:1,replied:2,declined:2,fee:2.5,positive:3,won:4};
const ms=t=>{const n=Date.parse(t||'');return Number.isFinite(n)?n:NaN};
const bare=d=>String(d||'').toLowerCase().replace(/^www\./,'');

export function publisherCohorts(state,{now=Date.now()}={}){
  const pubs=new Map();
  for(const p of Object.values(state?.prospects||{})){
    if(!p||!p.domain)continue;const h=Array.isArray(p.history)?p.history:[];
    const first=h.filter(x=>x?.type==='initial'&&x.mode!=='draft').map(x=>ms(x.at)).filter(Number.isFinite).sort((a,b)=>a-b)[0];
    if(!Number.isFinite(first)&&!CONTACTED.has(p.status))continue;
    const d=bare(p.domain),o=pubs.get(d)||{first:Infinity,best:'contacted',reply:Infinity,followup:Infinity,opted:false,kind:p.kind||'page'};
    if(Number.isFinite(first)&&first<o.first){o.first=first;o.kind=p.kind||'page'}
    const oc=replyOutcome(p),st=p.status==='bounced'?'bounced':({won:'won',yes:'positive',fee:'fee',declined:'declined',open:'replied'})[oc.kind]||'contacted';if(oc.fee)o.fee=true;
    if((RANK[st]||0)>(RANK[o.best]||0))o.best=st;
    for(const x of h){const t=ms(x?.at);if(!Number.isFinite(t))continue;if(x.type==='reply'&&t<o.reply)o.reply=t;if(x.type==='followup'&&x.mode!=='draft'&&t<o.followup)o.followup=t}
    pubs.set(d,o);
  }
  for(const [d,o] of pubs)if(state?.suppression?.[d]?.reason==='Opt-out')o.opted=true;
  const out={publishers_contacted:0,matured:0,replied:0,positive:0,won:0,declined:0,fee_requests:0,bounced:0,opted_out:0,replies_after:{first_pitch:0,followup:0},by_cohort:{},by_kind:{}};
  for(const o of pubs.values()){out.publishers_contacted++;
    const month=Number.isFinite(o.first)?new Date(o.first).toISOString().slice(0,7):'unknown';
    const c=out.by_cohort[month]??={contacted:0,matured:0,replied:0,positive:0,won:0},k=out.by_kind[o.kind]??={contacted:0,matured:0,replied:0,positive:0,won:0};
    c.contacted++;k.contacted++;if(o.opted)out.opted_out++;if(o.fee)out.fee_requests++;if(o.best==='bounced')out.bounced++;
    if(Number.isFinite(o.reply))(o.reply<o.followup?out.replies_after.first_pitch++:out.replies_after.followup++);
    if(!(Number.isFinite(o.first)&&now-o.first>=MATURE_DAYS*DAY))continue;
    out.matured++;c.matured++;k.matured++;
    const r=RANK[o.best]||0;
    if(r>=2){out.replied++;c.replied++;k.replied++}if(o.best==='declined')out.declined++;
    if(r>=3){out.positive++;c.positive++;k.positive++}if(o.best==='won'){out.won++;c.won++;k.won++}
  }
  out.reply_rate=wilson(out.replied,out.matured);out.positive_rate=wilson(out.positive,out.matured);out.won_rate=wilson(out.won,out.matured);
  out.exploratory=out.matured<MIN_SAMPLE||out.won===0;out.min_sample=MIN_SAMPLE;out.mature_days=MATURE_DAYS;
  // Links by referring domain (live in the ledger).
  const live=Object.values(state?.backlinks||{}).filter(e=>e&&e.state==='live'),set=f=>new Set(live.filter(f).map(e=>bare(e.source_domain)).filter(Boolean)).size;
  const earned=e=>['outreach','won_elsewhere'].includes(e.origin),qualified=e=>e.nofollow||e.sponsored||e.ugc;
  out.links={earned_editorial_domains:set(e=>earned(e)&&!qualified(e)&&e.placement==='content'),earned_qualified_domains:set(e=>earned(e)&&qualified(e)),
    earned_other_domains:set(e=>earned(e)&&!qualified(e)&&e.placement!=='content'),existing_domains:set(e=>e.origin==='existing')};
  const spend=(Array.isArray(state?.ledger)?state.ledger:[]).reduce((n,x)=>n+(Number(x?.cost)||0),0);
  out.dataforseo_usd_total=Math.round(spend*100)/100;
  out.dataforseo_usd_per_earned_domain=out.links.earned_editorial_domains?Math.round(spend/out.links.earned_editorial_domains*100)/100:null;
  return out;
}


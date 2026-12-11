/**
 * Closed-loop outcomes per unique contacted publisher (Dec 2026 master audit, P1). Counts only, safe for the public summary: no
 * domain, address, page or text. One publisher (domain) counts once, in its best outcome, whatever number of prospects or messages.
 *
 * - Cohorts by the month of the first pitch; a publisher is matured 21 days after it (time to answer), and rates are computed on
 *   matured publishers only, with Wilson 95% intervals, and flagged exploratory below MIN_SAMPLE matured publishers or while
 *   nothing was won. These are associations, never causal SEO impact.
 * - Replies are attributed to the first pitch or to a follow-up by time (the first reply before the first follow-up).
 * - Links (the backlink ledger, live, by referring domain): earned editorial (followed, in content, after outreach or won
 *   elsewhere) apart from earned but qualified (nofollow, ugc or sponsored: never counted as ranking equity), links that already
 *   existed when found, and links from the retired exchanges.
 * - DataForSEO spend per earned editorial referring domain (null with none): the only paid cost the vault ledger records.
 */
import {wilson} from './partnership.mjs';

const DAY=864e5;
export const MATURE_DAYS=21,MIN_SAMPLE=30;
const CONTACTED=new Set(['sent','followed_up','replied','positive','won','lost','declined','bounced','delivery_uncertain']);
const RANK={contacted:1,bounced:1,replied:2,declined:2,positive:3,won:4};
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
    const st=p.status==='won'?'won':p.status==='positive'?'positive':p.status==='declined'?'declined':p.status==='replied'?'replied':p.status==='bounced'?'bounced':'contacted';
    if((RANK[st]||0)>(RANK[o.best]||0))o.best=st;
    for(const x of h){const t=ms(x?.at);if(!Number.isFinite(t))continue;if(x.type==='reply'&&t<o.reply)o.reply=t;if(x.type==='followup'&&x.mode!=='draft'&&t<o.followup)o.followup=t}
    pubs.set(d,o);
  }
  for(const [d,o] of pubs)if(state?.suppression?.[d]?.reason==='Opt-out')o.opted=true;
  const out={publishers_contacted:0,matured:0,replied:0,positive:0,won:0,declined:0,bounced:0,opted_out:0,replies_after:{first_pitch:0,followup:0},by_cohort:{},by_kind:{}};
  for(const o of pubs.values()){out.publishers_contacted++;
    const month=Number.isFinite(o.first)?new Date(o.first).toISOString().slice(0,7):'unknown';
    const c=out.by_cohort[month]??={contacted:0,matured:0,replied:0,positive:0,won:0},k=out.by_kind[o.kind]??={contacted:0,matured:0,replied:0,positive:0,won:0};
    c.contacted++;k.contacted++;if(o.opted)out.opted_out++;if(o.best==='bounced')out.bounced++;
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
    earned_other_domains:set(e=>earned(e)&&!qualified(e)&&e.placement!=='content'),existing_domains:set(e=>e.origin==='existing'),exchange_domains:set(e=>e.origin==='exchange')};
  const spend=(Array.isArray(state?.ledger)?state.ledger:[]).reduce((n,x)=>n+(Number(x?.cost)||0),0);
  out.dataforseo_usd_total=Math.round(spend*100)/100;
  out.dataforseo_usd_per_earned_domain=out.links.earned_editorial_domains?Math.round(spend/out.links.earned_editorial_domains*100)/100:null;
  return out;
}

/**
 * Why the retired 3-way exchange offers were not accepted (59 offers, 0 accepted on Dec 10 2026): counts only. Per unique publisher,
 * matured publishers that got an offer are compared with matured ones that did not (reply and positive rates with intervals),
 * offers are split by channel, status and the partner page's relevance score, and replies are placed before or after the offer.
 * Diagnosis only: exchanges stay retired whatever it shows.
 */
export function exchangeDiagnosis(state,{now=Date.now()}={}){
  const pubs=new Map();
  for(const p of Object.values(state?.prospects||{})){if(!p?.domain)continue;
    const h=Array.isArray(p.history)?p.history:[],first=h.filter(x=>x?.type==='initial'&&x.mode!=='draft').map(x=>ms(x.at)).filter(Number.isFinite).sort((a,b)=>a-b)[0];
    if(!Number.isFinite(first)&&!p.exchange)continue;
    const d=bare(p.domain),o=pubs.get(d)||{first:Infinity,offer:null,best:0,replyAt:Infinity};
    if(Number.isFinite(first))o.first=Math.min(o.first,first);
    if(p.exchange&&(!o.offer||ms(p.exchange.offered_at)<ms(o.offer.offered_at)))o.offer=p.exchange;
    o.best=Math.max(o.best,RANK[p.status==='won'?'won':p.status==='positive'?'positive':['replied','declined'].includes(p.status)?'replied':'contacted']||0);
    for(const x of h)if(x?.type==='reply'){const t=ms(x.at);if(t<o.replyAt)o.replyAt=t}
    pubs.set(d,o)}
  const arm=()=>({matured:0,replied:0,positive:0});const offered=arm(),none=arm();
  const out={offers:0,by_via:{},by_status:{},score_buckets:{below_10:0,from_10_to_14:0,from_15:0,unknown:0},reply_before_offer:0,reply_after_offer:0,no_reply:0};
  for(const o of pubs.values()){
    if(o.offer){out.offers++;const x=o.offer;out.by_via[x.via||'unknown']=(out.by_via[x.via||'unknown']||0)+1;out.by_status[x.status||'unknown']=(out.by_status[x.status||'unknown']||0)+1;
      const sc=Number(x.score);out.score_buckets[!Number.isFinite(sc)?'unknown':sc<10?'below_10':sc<15?'from_10_to_14':'from_15']++;
      const at=ms(x.offered_at);if(!Number.isFinite(o.replyAt))out.no_reply++;else if(Number.isFinite(at)&&o.replyAt<at)out.reply_before_offer++;else out.reply_after_offer++}
    if(!(Number.isFinite(o.first)&&now-o.first>=MATURE_DAYS*DAY))continue;
    const a=o.offer?offered:none;a.matured++;if(o.best>=2)a.replied++;if(o.best>=3)a.positive++}
  for(const a of [offered,none]){a.reply_rate=wilson(a.replied,a.matured);a.positive_rate=wilson(a.positive,a.matured)}
  out.offered_publishers=offered;out.not_offered_publishers=none;
  out.exploratory=offered.matured<MIN_SAMPLE||none.matured<MIN_SAMPLE;
  return out;
}

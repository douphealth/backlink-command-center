/** Verified outcome evidence for acquisition decisions, not a causal traffic model.
 * One publisher is allocated to its earliest real first contact. Replies and draft/status-only records are not acquisitions.
 */
import {normUrl,rootDomain} from './util.mjs';
export const ACQUISITION_MATURE_DAYS=21,ACQUISITION_MIN_GROUP=20,ACQUISITION_MIN_WINS=5,ACQUISITION_PRIOR=30;
const DAY=864e5,ms=s=>Date.parse(s||''),bare=s=>rootDomain(String(s||'').toLowerCase());
export function verifiedEditorial(e){
  return !!e&&e.state==='live'&&e.origin==='outreach'&&e.placement==='content'&&e.nofollow===false&&e.sponsored===false&&e.ugc===false&&e.noindex!==true&&e.page_nofollow!==true&&(!e.canonical||e.canonical_has_link===true)&&Number(e.checks)>0&&[200,304].includes(e.http_status)&&Number.isFinite(ms(e.last_checked));
}
export function verifiedOutcomes(state,groupBy,{now=Date.now()}={}){
  const publishers=new Map(),rows=new Map(),known=new Set(Object.values(state?.prospects||{}).map(p=>bare(p?.domain)).filter(Boolean));
  const family=d=>{const parts=bare(d).split('.');for(let i=parts.length-2;i>0;i--){const parent=parts.slice(i).join('.');if(known.has(parent))return parent}return bare(d)};
  for(const [id,p] of Object.entries(state?.prospects||{})){
    const domain=family(p?.domain),target=normUrl(p?.asset_url||'');
    if(!domain||!target)continue;
    const first=(p.history||[]).filter(h=>h?.type==='initial'&&h.mode!=='draft'&&Number.isFinite(ms(h.at))&&ms(h.at)<=now).sort((a,b)=>ms(a.at)-ms(b.at))[0];
    if(!first)continue;
    const sent=ms(first.at),group=groupBy(p,first);if(!group)continue;
    const before=publishers.get(domain);
    if(!before||sent<before.sent||(sent===before.sent&&String(p.id||id)<before.id))publishers.set(domain,{id:String(p.id||id),target,group,sent,earned:false,retainedDays:0});
  }
  for(const e of Object.values(state?.backlinks||{})){
    if(!verifiedEditorial(e))continue;
    const p=publishers.get(family(e.source_domain));
    if(p&&e.prospect_id===p.id&&normUrl(e.current_target||e.target_url||'')===p.target&&ms(e.first_seen)>=p.sent&&ms(e.first_seen)<=now&&ms(e.last_checked)>=ms(e.first_seen)&&ms(e.last_checked)<=now){p.earned=true;p.retainedDays=Math.max(p.retainedDays,Math.floor((ms(e.last_checked)-ms(e.first_seen))/DAY))}
  }
  let matured=0,earned=0,retained_30d=0,retained_60d=0,retained_90d=0;
  for(const p of publishers.values()){
    const r=rows.get(p.group)||{matured:0,earned:0,retained_30d:0,retained_60d:0,retained_90d:0,rate:null,lift:1,basis:'insufficient_verified_outcomes'};
    if(now-p.sent>=ACQUISITION_MATURE_DAYS*DAY){r.matured++;matured++;if(p.earned){r.earned++;earned++;if(p.retainedDays>=30){r.retained_30d++;retained_30d++}if(p.retainedDays>=60){r.retained_60d++;retained_60d++}if(p.retainedDays>=90){r.retained_90d++;retained_90d++}}}
    rows.set(p.group,r);
  }
  const pooled=matured?earned/matured:0;
  for(const r of rows.values()){
    r.rate=r.matured?(r.earned+ACQUISITION_PRIOR*pooled)/(r.matured+ACQUISITION_PRIOR):null;
    if(earned>=ACQUISITION_MIN_WINS&&r.matured>=ACQUISITION_MIN_GROUP&&pooled>0){r.lift=Math.max(.5,Math.min(2,r.rate/pooled));r.basis='mature_verified_editorial_observations'}
  }
  return {rows,matured,earned,pooled,retained_30d,retained_60d,retained_90d};
}

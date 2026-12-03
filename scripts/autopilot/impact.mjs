/**
 * Observed before/after for each won link (GA-4). For a prospect whose link was won (or since lost) with a first-seen date and a
 * target on one of our sites, Search Console clicks of the target page are compared over two 28-day windows around that date,
 * next to the whole site's clicks over the same windows (the control), and, with GA4, referral sessions from the publisher to the
 * page. Every record says what it is:
 *   observed          both windows complete and read (frozen afterwards: never queried again),
 *   pending           the after window is not complete yet (measurable_from says when),
 *   no_data           Search Console is not connected, has no property for the site, or holds no data for the windows,
 *   not_attributable  no first-seen date, a link that predates our first observation (already linked), a target that is not
 *                     ours, or a link lost before the after window opened.
 * An observed change is labelled as such: observed around the link date, not proof the link caused it. DataForSEO estimates
 * are never mixed in. Read-only against Google; at most 4 Search Console queries per link, once, and one GA4 report per link a day.
 * Records live on the prospect in the vault (p.link_impact; p.won is rebuilt on every link check, so it cannot hold them);
 * linkImpactSummary() is the public, counts-only view.
 */
import {normUrl,hostOf,sameSite,NOW} from './util.mjs';
import {reportRows} from './analytics.mjs';

export const IMPACT_NOTE='observed change around the link date; not proof the link caused it';
const DAY=864e5,BEFORE=28,AFTER_START=7,AFTER_END=34,GSC_LAG=3;
const DATA='https://analyticsdata.googleapis.com/v1beta';
const iso=t=>new Date(t).toISOString().slice(0,10);
const dayMs=v=>{const s=String(v||'');if(!/^\d{4}-\d\d-\d\d/.test(s))return NaN;const t=Date.parse(s.slice(0,10)+'T00:00:00Z');return Number.isFinite(t)?t:NaN};
const span=(from,to)=>({from:iso(from),to:iso(to),days:Math.round((to-from)/DAY)+1});
/** A page URL without scheme, "www." or tracking parameters: rows for /guide/ and /guide?utm_source=x are the same page. */
const pageKey=u=>normUrl(u||'').replace(/^https?:\/\/(?:www\.)?/i,'');
const pct=(a,b)=>b>0?Number((a/b-1).toFixed(3)):null;
const LINKED=new Set(['won','lost','already_linked']);

/**
 * The windows around a link first seen on `found_at`: before = found-28d..found-1d, after = found+7d..found+34d (ending the day
 * before `lost_at` when the link was lost). Complete once Search Console's ~3-day lag has passed the after window. null without
 * a readable date; after is null when the link was lost before the after window opened.
 */
export function impactWindows(found_at,{now=Date.now(),lost_at=null}={}){
  const f=dayMs(found_at);if(!Number.isFinite(f))return null;
  const before=span(f-BEFORE*DAY,f-DAY),from=f+AFTER_START*DAY,lost=dayMs(lost_at);
  const to=Number.isFinite(lost)?Math.min(f+AFTER_END*DAY,lost-DAY):f+AFTER_END*DAY;
  if(to<from)return {found:iso(f),before,after:null,complete:false,measurable_from:null};
  return {found:iso(f),before,after:span(from,to),complete:now>=to+GSC_LAG*DAY,measurable_from:iso(to+GSC_LAG*DAY)};
}

/** Clicks, impressions and (impression-weighted) position of one page over one window: rows matched by pageKey, siblings ignored. */
async function pageWindow(client,prop,target,w){
  const u=new URL(target),path=u.pathname.replace(/\/+$/,'');
  const filter=path?{dimension:'page',operator:'contains',expression:path}:{dimension:'page',operator:'equals',expression:u.origin+'/'};
  const res=await client.query(prop,{startDate:w.from,endDate:w.to,type:'web',dimensions:['page'],dimensionFilterGroups:[{filters:[filter]}],rowLimit:1000});
  const want=pageKey(target),hit=(res?.rows||[]).filter(r=>pageKey(r.keys?.[0])===want);
  const clicks=hit.reduce((n,r)=>n+(Number(r.clicks)||0),0),impressions=hit.reduce((n,r)=>n+(Number(r.impressions)||0),0);
  const position=impressions?Number((hit.reduce((n,r)=>n+(Number(r.position)||0)*(Number(r.impressions)||0),0)/impressions).toFixed(1)):null;
  return {clicks,impressions,position};
}
/** The whole site's clicks and impressions over one window (the control). */
async function siteWindow(client,prop,w){
  const t=(await client.query(prop,{startDate:w.from,endDate:w.to,type:'web'}))?.rows?.[0];
  return {clicks:Number(t?.clicks)||0,impressions:Number(t?.impressions)||0};
}
/** GA4 referral sessions and key events from the publisher's host to the target page, from the link date to `to`. */
async function referral(ga4,property,{source,target,from,to}){
  const bare=source.replace(/^www\./,''),path=new URL(target).pathname.replace(/\/+$/,'');
  const f=(fieldName,x)=>({filter:{fieldName,...x}});
  const json=await ga4.session.call(`${DATA}/${property}:runReport`,{dateRanges:[{startDate:from,endDate:to}],dimensions:[{name:'sessionSource'}],
    metrics:[{name:'sessions'},{name:'keyEvents'}],limit:100,dimensionFilter:{andGroup:{expressions:[
      f('sessionMedium',{stringFilter:{matchType:'EXACT',value:'referral'}}),f('sessionSource',{inListFilter:{values:[bare,'www.'+bare]}}),
      f('landingPage',{inListFilter:{values:path?[path,path+'/']:['/']}})]}}});
  const rows=reportRows(json);
  return {sessions:rows.reduce((n,r)=>n+(r.sessions||0),0),key_events:rows.reduce((n,r)=>n+(r.keyEvents||0),0),from,to};
}

/**
 * Measure every linked prospect (status won, lost or already_linked) into p.link_impact. `gsc`: the cycle's gscClient (null when
 * Search Console is not connected); `ga4`: {session, properties:{domain:'properties/<id>'}} or null; `sites`: our sites (or
 * domains). At most `max` links make queries per cycle; the rest wait (a frozen observed record and a GA4 reading already taken
 * today need none). -> counts only.
 */
export async function measureLinkImpact({state,gsc=null,ga4=null,sites=[],now=Date.now(),max=20,deadline=Infinity,log=()=>{}}={}){
  const stats={links:0,observed:0,pending:0,no_data:0,not_attributable:0,unmeasured:0,measured:0,frozen:0,queries:0,referral_queries:0,errors:0};
  const ours=(sites||[]).map(s=>String(s?.domain||s||'').toLowerCase()).filter(Boolean),today=iso(now),yesterday=now-DAY;
  const ourDomain=url=>{const h=hostOf(url);if(!h)return '';if(!ours.length)return h.replace(/^www\./,'');return ours.filter(d=>sameSite(h,d)).sort((a,b)=>b.length-a.length)[0]||''};
  let used=0;
  const budget=()=>used<max&&Date.now()<=deadline;
  for(const p of Object.values(state?.prospects||{})){
    if(!p||typeof p!=='object'||!LINKED.has(p.status))continue;
    stats.links++;
    const prev=p.link_impact&&typeof p.link_impact==='object'?p.link_impact:null;
    const done=rec=>{if(rec){if(prev?.referral&&!rec.referral&&rec.kind!=='not_attributable')rec.referral=prev.referral;p.link_impact=rec}stats[p.link_impact?.kind||'unmeasured']++};
    if(p.status==='already_linked'){done({kind:'not_attributable',reason:'link_predates_first_observation'});continue}
    const w=p.won&&typeof p.won==='object'?p.won:{},target=normUrl(w.target||''),domain=target?ourDomain(target):'';
    if(!target){done({kind:'not_attributable',reason:'no_target'});continue}
    if(!domain){done({kind:'not_attributable',reason:'target_not_ours'});continue}
    const lostAt=p.status==='lost'?[...(p.history||[])].reverse().find(h=>h?.type==='lost')?.at||w.checked_at||null:null;
    const win=impactWindows(w.found_at,{now,lost_at:lostAt});
    if(!win){done({kind:'not_attributable',reason:'no_first_seen_date'});continue}
    if(!win.after){done({kind:'not_attributable',reason:'lost_before_window',found_at:win.found});continue}
    const base={found_at:win.found,windows:{before:win.before,after:win.after},measurable_from:win.measurable_from};
    // GA4 referral reading: once per UTC day, from the link date to yesterday (or the day before the link was lost).
    const property=ga4?.session&&ga4.properties?.[domain],source=hostOf(w.page_url||p.page_url||'');
    const refTo=iso(Math.min(yesterday,Number.isFinite(dayMs(lostAt))?dayMs(lostAt)-DAY:Infinity));
    const needRef=!!(property&&source&&prev?.referral?.day!==today&&refTo>=win.found);
    const frozen=prev?.kind==='observed'&&prev.windows?.before?.from===win.before.from&&prev.windows?.after?.to===win.after.to;
    let rec;
    if(frozen){rec=prev;stats.frozen++}
    else if(!gsc)rec={kind:'no_data',reason:'search_console_not_connected',...base};
    else if(!gsc.property(domain))rec={kind:'no_data',reason:'no_search_console_property',...base};
    else if(!win.complete)rec={kind:'pending',...base};
    const needGsc=!rec;
    if((needGsc||needRef)&&!budget()){done(rec);continue} // over budget: what needs a query waits for a later cycle (the last record stays)
    if(needGsc||needRef)used++;
    if(needGsc){
      stats.measured++;const prop=gsc.property(domain);
      try{
        const [pb,pa,sb,sa]=await Promise.all([pageWindow(gsc,prop,target,win.before),pageWindow(gsc,prop,target,win.after),siteWindow(gsc,prop,win.before),siteWindow(gsc,prop,win.after)]);
        stats.queries+=4;
        if(!sb.impressions&&!sa.impressions&&!pb.impressions&&!pa.impressions)rec={kind:'no_data',reason:'no_search_console_data',...base};
        else{
          const page_clicks=pct(pa.clicks/win.after.days,pb.clicks/win.before.days),site_clicks=pct(sa.clicks/win.after.days,sb.clicks/win.before.days);
          const clicks_up=page_clicks==null?pa.clicks>0&&pb.clicks===0:site_clicks==null?page_clicks>0:page_clicks>site_clicks;
          rec={kind:'observed',basis:'observed',found_at:win.found,windows:base.windows,page:{before:pb,after:pa},site:{before:sb,after:sa},
            change:{page_clicks,site_clicks,per:'day'},clicks_up,note:IMPACT_NOTE,measured_at:NOW()};
        }
      }catch(e){
        stats.queries+=4;stats.errors++;const code=String(e?.code||'unreachable').slice(0,40);
        log(`link impact: Search Console query failed (${code}); retried next cycle`);
        rec=prev?.kind==='observed'?{...prev,error:code}:{kind:'no_data',reason:'query_failed',error:code,...base};
      }
    }
    if(needRef){
      stats.referral_queries++;
      try{rec={...rec,referral:{...await referral(ga4,property,{source,target,from:win.found,to:refTo}),day:today}}}
      catch(e){stats.errors++;rec={...rec,...(prev?.referral?{referral:prev.referral}:{}),referral_error:String(e?.code||'unreachable').slice(0,40)}}
    }
    done(rec);
  }
  if(stats.links)log(`link impact: ${stats.links} links: ${stats.observed} observed, ${stats.pending} pending, ${stats.no_data} without data, ${stats.not_attributable} not attributable${stats.unmeasured?`, ${stats.unmeasured} waiting`:''} (${stats.queries} Search Console queries, ${stats.referral_queries} GA4 reports)`);
  return stats;
}

/** Public summary, counts only (no publisher, page, anchor or target): what is known about the links won so far. */
export function linkImpactSummary(state){
  if(!state||typeof state!=='object')return null;
  const c={links:0,won:0,lost:0,already_linked:0,observed:0,pending:0,no_data:0,not_attributable:0,unmeasured:0,referral_sessions:0,referral_key_events:0,pages_clicks_up:0,pages_clicks_not_up:0};
  for(const p of Object.values(state.prospects||{})){
    if(!p||typeof p!=='object'||!LINKED.has(p.status))continue;
    c.links++;c[p.status]++;
    const r=p.link_impact,k=['observed','pending','no_data','not_attributable'].includes(r?.kind)?r.kind:'unmeasured';c[k]++;
    if(k==='observed'){if(r.clicks_up)c.pages_clicks_up++;else c.pages_clicks_not_up++}
    c.referral_sessions+=Number(r?.referral?.sessions)||0;c.referral_key_events+=Number(r?.referral?.key_events)||0;
  }
  return {...c,basis:'observed',note:IMPACT_NOTE};
}

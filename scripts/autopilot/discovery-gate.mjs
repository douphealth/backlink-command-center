/**
 * Backpressure for paid prospect discovery (Dec 2026 audit, round 2). Paid search (DataForSEO SERP and Backlinks, Webclaw, Brave) only
 * buys new prospects; it is worth paying for only while they can be emailed before they go stale. The gate holds it when:
 *  - delivery is blocked by the owner's configuration (hands-free sending without the CAN-SPAM postal address): every prospect
 *    bought now waits for a fix that only the owner can make;
 *  - the queue already holds `days` days of sending at today's cap (PAID_DISCOVERY_BACKLOG_DAYS, default 7, 0 = never).
 * The free sources (our citations, link neighbourhood, publisher deep-dive, Hacker News, the saved candidate queue) still run,
 * and so does the cheap traffic sizing that screens their candidates: only acquisition spend stops. Pure: no I/O.
 */
export const BACKLOG_DAYS_DEFAULT=7;
export function backlogDays(env){
  const raw=String(env?.PAID_DISCOVERY_BACKLOG_DAYS??'').trim(),n=Number(raw);
  return raw!==''&&Number.isFinite(n)?Math.max(0,Math.min(60,Math.floor(n))):BACKLOG_DAYS_DEFAULT;
}
/**
 * `sendable`: the ready inboxes that can be emailed (outreachStatus split.sendable_now: verified, or free to be verified now).
 * `catchAllSendable` / `catchAllCap`: catch-all inboxes are capped at `catchAllCap`/day, so over `days` days they can fill at
 * most `days * catchAllCap` slots and must not starve paid discovery (e.g. link-gap) for normal sendable slots.
 * `siteHeldSendable`: ready inboxes targeting sites currently on outage or index-guard hold (cannot send right now).
 * `cap`: today's send cap (dailyCap). Returns {hold:false, backlog, effective_backlog, cap, days} or {hold:true, reason, why, ...}.
 */
export function paidDiscoveryGate({mode,postalMissing=false,deliveryBlocked=false,sendable=0,catchAllSendable=0,catchAllCap=0,siteHeldSendable=0,cap=0,days=BACKLOG_DAYS_DEFAULT}){
  const backlog=Math.max(0,Math.floor(Number(sendable)||0)),c=Math.max(0,Math.floor(Number(cap)||0));
  const held=Math.min(backlog,Math.max(0,Math.floor(Number(siteHeldSendable)||0)));
  const active=backlog-held;
  const ca=Math.min(active,Math.max(0,Math.floor(Number(catchAllSendable)||0)));
  const normal=active-ca;
  const caCap=Math.max(0,Math.floor(Number(catchAllCap)||0));
  const effective=ca>0?normal+(days>0?Math.min(ca,days*caCap):0):active;
  const base={backlog,effective_backlog:effective,cap:c,days};
  if(mode==='send'&&postalMissing)return {...base,hold:true,reason:'delivery_blocked',
    why:`hands-free sending is paused until the postal address is set, so the ${backlog} sendable prospects already queued wait; paid search resumes once mail can go out`};
  if(deliveryBlocked)return {...base,hold:true,reason:'delivery_blocked',why:'Delivery is held by sender readiness or the deliverability brake; existing recovery and free sources remain available.'};
  if(days>0&&c>0&&effective>=days*c)return {...base,hold:true,reason:'backlog_full',
    why:`${effective} sendable prospects already queued, ${Math.floor(effective/c)} days at today's cap of ${c} a day (holds at ${days} days); paid search resumes below that`};
  return {...base,hold:false};
}
/** The DataForSEO client with its acquisition lookups (SERP, Backlinks) closed for this cycle; traffic sizing stays open. */
export function holdAcquisition(dfs){
  const closed=new Set(['serp','backlinks']);
  return new Proxy(dfs,{get(t,k){
    if(k==='canSpend')return kind=>closed.has(kind)?false:t.canSpend(kind);
    if(k==='affordable')return kind=>closed.has(kind)?0:(typeof t.affordable==='function'?t.affordable(kind):0);
    const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;
  }});
}

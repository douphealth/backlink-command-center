#!/usr/bin/env node
/**
 * Send-window waker. GitHub runs the hourly schedule only 2–3 times a day at random hours
 * (measured Nov 2026), so verified pitches waited for a cycle that happened to land inside the
 * recipient's business hours. After each cycle, .github/workflows/autopilot-waker.yml asks this
 * module when the next send window opens, waits (free on public repositories) and starts a cycle.
 *
 *   node scripts/autopilot/waker.mjs plan     -> prints wake=true|false, wait_s, at, reason (GITHUB_OUTPUT format)
 *   node scripts/autopilot/waker.mjs recheck  -> exit 0 to start the cycle, 1 to skip (a cycle ran meanwhile)
 */
import {readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

// keepaliveHours: GitHub dropped every scheduled slot for 10+ hours on 2026-11-25, so the waker is now the
// primary scheduler: the next cycle always starts within this many hours of the last one (cron is the backup).
// Saturday mornings (09-13 in the recipient's own time zones, DST included: in winter UK 09-13, Germany 08-12, US 17-18 UTC, where
// 09-13 holds on both coasts) are send windows unless the owner turned them off, so
// Saturday cycles come from next_send_at like any weekday's; Friday's and Saturday's credits back those sends.
// sundayHours: Sunday never sends, but its free credits can verify inboxes whose Monday window opens within 20 h.
// Pre-verify runs every cycle, so a few Sunday cycles from 11:00 UTC (EU Monday 07:00 is then 20 h away; the 19:00
// cycle reaches the US Monday window) spend them.
export const WAKER={minGapHours:2,windowGapMinutes:15,maxWaitHours:5.5,recentHours:1.5,keepaliveHours:5,sundayHours:[11,15,19]};

/**
 * The schedule as it really runs, for the public summary (run.mjs). Built from WAKER, so it cannot drift from the plan below.
 * `cronSlots`: the backup schedule's slots per hour in .github/workflows/autopilot.yml (tests check the two agree).
 */
export function scheduleText({cronSlots=3}={},w=WAKER){
  return `Send-window waker: a cycle when a recipient send window opens (at least ${w.minGapHours} h after the last cycle, `
    +`or ${w.windowGapMinutes} min when the window opens after it), otherwise ${w.keepaliveHours} h after the last cycle; `
    +`Sunday verification cycles at ${w.sundayHours.join(', ')} UTC. GitHub's schedule (${cronSlots} slots an hour) is the backup. `
    +`Sends only in recipients' business hours`;
}

/** The first Sunday verification slot (UTC) at or after `from` on the same Sunday, or null. */
export function sundaySlot(from,hours=WAKER.sundayHours){
  const d=new Date(from);if(!Number.isFinite(d.getTime())||d.getUTCDay()!==0)return null;
  for(const h of hours){const t=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),h);if(t>=from)return t}
  return null;
}

/**
 * When should the next cycle start? At the next recipient send window if pitches are queued (but at least
 * minGapHours after the last cycle), and never later than keepaliveHours after it, so prospecting, reply
 * reading and link checks keep running even when GitHub skips the schedule. The window comes from the cycle's own
 * next_send_at, so a Saturday-morning window is planned like a weekday one (and not at all once the owner turns
 * Saturday sending off). On Sundays with inboxes queued, the next Sunday verification slot is used instead of the
 * keep-alive when it comes first.
 */
/**
 * Send blockers only the owner can lift (a setting, or their own hold): while every blocker is one of these, no send window or
 * Sunday verification slot is worth a cycle (nothing can go out), so the schedule falls back to the keep-alive, which still
 * reads replies, re-checks links and keeps monitoring. Blockers a later cycle clears by itself (the Sent-folder read, an
 * unsettled stage, the mailbox rebuild, a Gmail or vault hiccup) keep the window schedule.
 */
export const OWNER_SEND_BLOCKERS=new Set(['postal_address_missing','sender_name_missing','verifier_missing','outreach_hold','recipient_permission_required']);
export function ownerBlocked(summary){
  const r=summary?.send_readiness,b=Array.isArray(r?.blockers)?r.blockers:[];
  return r?.effective==='blocked'&&b.length>0&&b.every(x=>OWNER_SEND_BLOCKERS.has(x?.code));
}
export function planWake(summary,now=Date.now(),{minGapHours=WAKER.minGapHours,windowGapMinutes=WAKER.windowGapMinutes,keepaliveHours=WAKER.keepaliveHours,after=null,sundayHours=WAKER.sundayHours}={}){
  if(!summary?.generated_at)return {wake:false,reason:'no published summary'};
  if(summary.dry_run)return {wake:false,reason:'last cycle was a dry run'};
  const last=Date.parse(summary.generated_at),base=Number.isFinite(last)?last:now;
  const held=ownerBlocked(summary);
  if(held)summary={...summary,outreach:null};
  // Inboxes the owner holds (a paused site, a skipped publisher) are not pitches waiting for a send window.
  const o0=summary.outreach||{},o={...o0,ready:Math.max(0,(Number(o0.ready)||0)-(Number(o0.held_owner)||0))},next=Date.parse(o.next_send_at||'');
  // Keep the five-hour cycle for discovery and link checks, skip special
  // sending/verification wakes until one-time setup is complete.
  const setupHold=summary.send_readiness?.blockers?.some(b=>['postal_address_missing','sender_name_missing','verifier_missing','outreach_hold'].includes(b.code));
  const sending=!setupHold&&summary.capabilities?.outreach_mode==='send'&&o.ready>0&&(!o.reply_health||o.reply_health==='ok')&&Number.isFinite(next);
  const keepalive=base+keepaliveHours*36e5;
  // The reply scan failed (mailbox timeout): sending was blocked, so try again at the minimum gap.
  const retry=!setupHold&&summary.capabilities?.outreach_mode==='send'&&o.ready>0&&o.reply_health==='failed';
  const window=(sending&&next<keepalive)||retry;
  // `after`: when the waker itself started the previous cycle. Even if that cycle published nothing (it failed),
  // the next one is never started sooner than minGapHours after it, so the chain cannot spin.
  // A cycle that published since then is the base instead (its own gap applies), so a waker-started cycle never blocks the next window.
  const started=Date.parse(after||''),notBefore=Number.isFinite(started)&&!(base>=started)?started+minGapHours*36e5:0;
  // A send window that opens AFTER the last cycle finished is worth a cycle as soon as it opens: on 2026-11-28 the US Saturday
  // window ran 17:00-18:00 UTC, 20 minutes after a cycle, and the 2 h gap would have skipped it with 9 verified inboxes waiting.
  // No spin: a cycle inside the window publishes next_send_at at or before its own time, so the 2 h gap applies again.
  const gap=window&&!retry&&next>base?Math.min(minGapHours*36e5,windowGapMinutes*6e4):minGapHours*36e5;
  // Sunday: with inboxes queued, the next verification slot replaces the keep-alive when it comes first (gaps unchanged).
  const sunday=!setupHold&&!window&&!retry&&summary.capabilities?.outreach_mode==='send'&&o.ready>0?sundaySlot(Math.max(base+gap,notBefore,now),sundayHours):null;
  const onSunday=sunday!=null&&sunday<keepalive;
  const at=Math.max(retry?0:window?next:onSunday?sunday:keepalive,base+gap,notBefore,now);
  return {wake:true,at:new Date(at).toISOString(),wait_s:Math.max(0,Math.round((at-now)/1000)),
    reason:retry?`${o.ready} pitches queued; the last reply scan failed, retrying`:window?`${o.ready} pitches queued; next send window ${new Date(next).toISOString().slice(0,16)}Z`
      :onSunday?`Sunday verification cycle (${new Date(sunday).toISOString().slice(11,16)}Z): today's free checks prepare Monday's send windows`:held?`keep-alive: sending waits for the owner (${summary.send_readiness.blockers.map(x=>x.code).join(', ')}), so no send-window cycles; next cycle ${keepaliveHours} h after the last one`:`keep-alive: next cycle ${keepaliveHours} h after the last one`};
}

/** Has a cycle published results since `after` (ISO time)? */
export function isFresh(summary,after){
  const a=Date.parse(after||''),g=Date.parse(summary?.generated_at||'');
  return Number.isFinite(a)&&Number.isFinite(g)&&g>a;
}
/**
 * After waiting: start the cycle only if the plan, made again from the newest published results, still says "now".
 * A cycle that ran meanwhile (the backup schedule fired) moves the plan into the future, so it is skipped.
 * The plan and this check must agree: on 2026-11-30 the plan said "window open, wake now" while an older 1.5 h rule here
 * said "too soon", and the chain re-dispatched itself 174 times in 33 minutes.
 */
export function shouldStillWake(summary,now=Date.now(),{after=null,toleranceS=60}={}){
  if(!summary?.generated_at||summary.dry_run)return false;
  const p=planWake(summary,now,{after});
  return !!p.wake&&p.wait_s<=toleranceS;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
  let summary=null;try{summary=JSON.parse(readFileSync(resolve(root,'public/data/autopilot.json'),'utf8'))}catch{}
  if(process.argv[2]==='recheck'){
    const go=shouldStillWake(summary,Date.now(),{after:process.env.WAKER_AFTER||null});console.error(go?'Starting a send-window cycle':'Skipped: a cycle ran meanwhile or sending is off');process.exit(go?0:1);
  }
  if(process.argv[2]==='fresh')process.exit(isFresh(summary,process.argv[3])?0:1);
  const p=planWake(summary,Date.now(),{after:process.env.WAKER_AFTER||null});
  console.error(`waker: ${p.wake?`wake at ${p.at} (in ${Math.round(p.wait_s/60)} min)`:'no wake'}: ${p.reason}`);
  console.log(`wake=${p.wake}\nwait_s=${p.wait_s||0}\nat=${p.at||''}`);
}

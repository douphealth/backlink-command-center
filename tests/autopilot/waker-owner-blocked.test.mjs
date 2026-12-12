// While sending waits for something only the owner can set (the postal address on 2026-12-09..11), the waker started a cycle
// every 2 h for send windows that could not send: 9-11 cycles a day, each a vault commit. It now falls back to the keep-alive
// (replies, link re-checks and monitoring continue); blockers a later cycle clears by itself keep the window schedule.
import test from 'node:test';
import assert from 'node:assert/strict';
import {planWake,ownerBlocked,OWNER_SEND_BLOCKERS,WAKER} from '../../scripts/autopilot/waker.mjs';

const blocked=codes=>({configured_mode:'send',effective:'blocked',blockers:codes.map(code=>({code,fix:'x'}))});
const summary=(at,extra={})=>({generated_at:at,capabilities:{outreach_mode:'send'},outreach:{ready:76,held_owner:0,next_send_at:'',reply_health:'ok'},...extra});
// Send windows on a weekday: the production summary published next_send_at at the next 2-hour mark while blocked.
const nextWindow=t=>{const d=new Date(t);d.setUTCMinutes(0,0,0);d.setUTCHours(d.getUTCHours()+2);return d.toISOString()};

function simulateDay(readiness){
  let t=Date.parse('2026-12-11T07:00:00Z');const end=Date.parse('2026-12-12T07:00:00Z');let cycles=0;
  while(t<end){cycles++;const s=summary(new Date(t).toISOString(),{send_readiness:readiness});s.outreach.next_send_at=nextWindow(t);
    const p=planWake(s,t+60e3);t=Date.parse(p.at)+80e3}
  return cycles;
}

test('owner-only blockers: keep-alive cadence, no send-window or Sunday cycles; the reason names the blocker',()=>{
  assert.equal(ownerBlocked({send_readiness:blocked(['postal_address_missing'])}),true);
  assert.equal(ownerBlocked({send_readiness:blocked(['postal_address_missing','outreach_hold'])}),true);
  assert.equal(ownerBlocked({send_readiness:blocked(['postal_address_missing','sent_check_incomplete'])}),false,'one self-clearing blocker keeps windows');
  assert.equal(ownerBlocked({send_readiness:{effective:'sending',blockers:[]}}),false);assert.equal(ownerBlocked({}),false,'older summaries: unchanged');
  for(const c of ['postal_address_missing','sender_name_missing','verifier_missing','outreach_hold'])assert.ok(OWNER_SEND_BLOCKERS.has(c));
  const at='2026-12-11T09:03:00Z',s=summary(at,{send_readiness:blocked(['postal_address_missing'])});s.outreach.next_send_at='2026-12-11T11:00:00Z';
  const p=planWake(s,Date.parse(at)+60e3);
  assert.equal(p.at,new Date(Date.parse(at)+WAKER.keepaliveHours*36e5).toISOString());assert.match(p.reason,/waits for the owner \(postal_address_missing\)/);
  // Sunday with inboxes queued: no verification slot while blocked by the owner.
  const sun=summary('2026-12-13T08:00:00Z',{send_readiness:blocked(['postal_address_missing'])});
  assert.match(planWake(sun,Date.parse('2026-12-13T08:01:00Z')).reason,/keep-alive/);
  const sunOk=summary('2026-12-13T08:00:00Z');assert.match(planWake(sunOk,Date.parse('2026-12-13T08:01:00Z')).reason,/Sunday verification/,'unchanged when not blocked');
});

test('one day replayed: cycles fall from the 2-hour window cadence to the keep-alive, with self-clearing blockers unchanged',()=>{
  const before=simulateDay(blocked(['sent_check_incomplete'])),after=simulateDay(blocked(['postal_address_missing']));
  const sending=simulateDay({configured_mode:'send',effective:'sending',blockers:[]});
  assert.equal(before,sending,'a self-clearing blocker keeps the window schedule');
  assert.ok(before>=11&&before<=13,`window cadence: ${before} cycles a day`);
  assert.ok(after<=5,`owner-blocked: ${after} cycles a day`);
  assert.ok(after/before<=0.5,'at least half the cycles avoided');
});

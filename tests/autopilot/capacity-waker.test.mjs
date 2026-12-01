import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {planWake} from '../../scripts/autopilot/waker.mjs';
import {outreachStatus,setSendPolicy} from '../../scripts/autopilot/outreach.mjs';

const H=36e5;
const summary=(generated_at,next_send_at,over={})=>({generated_at,capabilities:{outreach_mode:'send'},outreach:{ready:12,next_send_at,reply_health:'ok'},...over});

test('waker: a Saturday-morning send window is planned like a weekday one',()=>{
  // Saturday 05:30 UTC, the UK window opens at 09:00: wake then (2 h gap and 5 h keep-alive both allow it).
  let p=planWake(summary('2026-11-28T05:30:00Z','2026-11-28T09:00:00.000Z'),Date.parse('2026-11-28T05:31:00Z'));
  assert.equal(p.at,'2026-11-28T09:00:00.000Z');assert.match(p.reason,/send window 2026-11-28T09:00Z/);
  // After the UK window, the US Saturday window (17:00 UTC: 09:00 in Los Angeles, 12:00 in New York).
  p=planWake(summary('2026-11-28T13:00:00Z','2026-11-28T17:00:00.000Z'),Date.parse('2026-11-28T13:01:00Z'));
  assert.equal(p.at,'2026-11-28T17:00:00.000Z');assert.match(p.reason,/send window/);
  // A window open now still waits for the 2 h gap.
  assert.equal(planWake(summary('2026-11-28T09:10:00Z','2026-11-28T09:10:00.000Z'),Date.parse('2026-11-28T09:11:00Z')).at,'2026-11-28T11:10:00.000Z');
});

// One cycle every time the waker says so: the published status comes from outreachStatus, exactly as run.mjs builds it.
const chain=(state,from,until)=>{const cycles=[];let t=Date.parse(from);
  while(t<Date.parse(until)){const o=outreachStatus(state,{limit:12,mode:'send',qualifyVersion:2,now:new Date(t)});
    const p=planWake(summary(new Date(t).toISOString(),o.next_send_at,{outreach:{...o}}),t+60e3);t=Date.parse(p.at);cycles.push({at:new Date(t).toISOString().slice(0,16),reason:p.reason})}
  return cycles};
const queued=()=>({reply_health:{status:'ok'},prospects:{uk:{status:'ready',email:'e@uk.co.uk',domain:'uk.co.uk',qv:2},us:{status:'ready',email:'e@us.com',domain:'us.com',qv:2}}});
const inside=(cycles,a,b)=>cycles.filter(c=>c.at>=a&&c.at<b);

test('waker: a chained weekend reaches both Saturday-morning windows and keeps the Sunday verification slots',()=>{
  setSendPolicy({saturday:true});
  const cycles=chain(queued(),'2026-11-27T20:30:00Z','2026-11-30T00:30:00Z');
  const forWindow=c=>/next send window/.test(c.reason);
  assert.ok(inside(cycles,'2026-11-28T09:00','2026-11-28T13:00').some(forWindow),'a cycle inside the UK Saturday window (09-13 UTC in winter)');
  assert.ok(inside(cycles,'2026-11-28T17:00','2026-11-28T18:00').some(forWindow),'a cycle inside the US Saturday window (17-18 UTC: 09-13 on both coasts)');
  assert.ok(!inside(cycles,'2026-11-29T00:00','2026-11-30T00:00').some(forWindow),'Sunday never has a send window');
  // Sunday verification slots: with the US Saturday window ending at 18:00 UTC the chain's keep-alive lands at 10:00, so the
  // 11:00 slot is inside the 2 h gap; 15:00 (UK Monday 07:00 is 16 h away) and 19:00 (US Monday) still verify Monday's inboxes.
  const sunday=inside(cycles,'2026-11-29T10:00','2026-11-29T20:00').filter(c=>/Sunday verification/.test(c.reason)).map(c=>c.at.slice(11));
  assert.ok(sunday.includes('19:00'),`Sunday verification slot 19:00: ${sunday}`);
  assert.ok(inside(cycles,'2026-11-29T11:00','2026-11-29T17:00').length>0,'a Sunday cycle within 20 h of the UK Monday window');
  // Changed 2026-11-28: a cycle for a window that opens after the last cycle may come 15 min after it; all others keep the 2 h gap.
  for(let i=1;i<cycles.length;i++){const d=(Date.parse(cycles[i].at)-Date.parse(cycles[i-1].at))/H;assert.ok(d>=(forWindow(cycles[i])?0.25:2)-1/60&&d<=5,`${cycles[i].at}: ${d} h after the last cycle`)}
});

test('waker: with Saturday sending off, Saturday has only keep-alive cycles',()=>{
  try{setSendPolicy({saturday:false});
    const sat=inside(chain(queued(),'2026-11-27T21:30:00Z','2026-11-29T00:00:00Z'),'2026-11-28T00:00','2026-11-29T00:00');
    assert.ok(sat.length>0);assert.ok(sat.every(c=>/keep-alive/.test(c.reason)),JSON.stringify(sat));
  }finally{setSendPolicy({saturday:true})}
});

// ---- The Autopilot workflow's "Is a cycle due?" step (the backup cron's 2-hour cadence) ----
const YML=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
function stepScript(name){
  const lines=YML.split('\n');let i=lines.findIndex(l=>l.trim()==='- name: '+name);assert.ok(i>=0,name);
  while(!/^\s+run: \|\s*$/.test(lines[i]))i++;
  const ind=lines[i].match(/^\s*/)[0].length,body=[];
  for(i++;i<lines.length;i++){const l=lines[i];if(l.trim()&&l.match(/^\s*/)[0].length<=ind)break;body.push(l)}
  const cut=Math.min(...body.filter(l=>l.trim()).map(l=>l.match(/^\s*/)[0].length));
  return body.map(l=>l.slice(cut)).join('\n');
}
const noBash=spawnSync('bash',['-c','exit 0']).status!==0&&'bash is not available';

test('"Is a cycle due?": 2-hourly extra cycles on weekdays 07-21 and Saturdays 07-18 UTC, never on Sundays',{skip:noBash},()=>{
  const script=stepScript('Is a cycle due?'),dir=mkdtempSync(join(tmpdir(),'due-'));
  // The step reads the clock with new Date() and Date.now(): a preloaded file pins both to FAKE_NOW.
  writeFileSync(join(dir,'clock.cjs'),"const T=Date.parse(process.env.FAKE_NOW),R=Date;globalThis.Date=class extends R{constructor(...a){super(...(a.length?a:[T]))}static now(){return T}};");
  mkdirSync(join(dir,'public/data'),{recursive:true});
  const due=(now,{ago=2.5,event='schedule',sender={saturday:true},file=true}={})=>{
    if(file)writeFileSync(join(dir,'public/data/autopilot.json'),JSON.stringify({generated_at:new Date(Date.parse(now)-ago*H).toISOString(),...(sender?{sender}:{})}));
    else rmSync(join(dir,'public/data/autopilot.json'),{force:true});
    writeFileSync(join(dir,'out'),'');
    const r=spawnSync('bash',['-e','-c',script],{cwd:dir,encoding:'utf8',env:{PATH:`${dirname(process.execPath)}:/usr/bin:/bin`,GITHUB_OUTPUT:join(dir,'out'),
      WORKFLOW_STATE:'active',EVENT:event,DRY_RUN:'0',MIN_HOURS:'5',REF:'refs/heads/main',FAKE_NOW:now,NODE_OPTIONS:`--require ${join(dir,'clock.cjs')}`}});
    assert.equal(r.status,0,r.stderr);return readFileSync(join(dir,'out'),'utf8').trim();
  };
  try{
    assert.equal(due('2026-11-28T10:00:00Z'),'due=true','Saturday morning (EU window)');
    assert.equal(due('2026-11-28T15:00:00Z'),'due=true','Saturday, US window');
    assert.equal(due('2026-11-28T07:00:00Z'),'due=true');assert.equal(due('2026-11-28T17:59:00Z'),'due=true');
    assert.equal(due('2026-11-28T18:00:00Z'),'due=false','after the last Saturday window');assert.equal(due('2026-11-28T06:59:00Z'),'due=false');
    assert.equal(due('2026-11-28T10:00:00Z',{ago:1.5}),'due=false','still at least 2 h apart');
    assert.equal(due('2026-11-28T10:00:00Z',{sender:{saturday:false}}),'due=false','Saturday sending turned off');
    assert.equal(due('2026-11-28T10:00:00Z',{sender:null}),'due=true','an older summary without the setting: Saturday is on by default');
    assert.equal(due('2026-11-29T10:00:00Z'),'due=false','Sunday: no extra cadence');
    assert.equal(due('2026-11-29T10:00:00Z',{ago:5.2}),'due=true','the 5 h rule holds every day');
    assert.equal(due('2026-11-25T20:30:00Z'),'due=true','weekdays unchanged (07-21 UTC)');assert.equal(due('2026-11-25T21:00:00Z'),'due=false');
    assert.equal(due('2026-11-28T10:00:00Z',{event:'workflow_dispatch',ago:0.1}),'due=false','a started run never follows a cycle within 10 minutes');
    assert.equal(due('2026-11-28T10:00:00Z',{event:'workflow_dispatch',ago:0.2}),'due=true');
    assert.equal(due('2026-11-28T10:00:00Z',{file:false}),'due=true','no summary yet');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('a send window opening shortly after a cycle gets its own cycle at the opening, without letting the chain spin',async()=>{
  const {planWake}=await import('../../scripts/autopilot/waker.mjs');
  const summary={generated_at:'2026-11-28T16:40:51Z',capabilities:{outreach_mode:'send'},outreach:{ready:51,verified_ready:7,next_send_at:'2026-11-28T17:00:00Z',reply_health:'ok'}};
  const now=Date.parse('2026-11-28T16:51:00Z');
  assert.equal(planWake(summary,now).at,'2026-11-28T17:00:00.000Z','the US Saturday window (17-18 UTC) is not skipped by the 2 h gap');
  // A cycle inside the window publishes next_send_at at or before its own time: the 2 h gap applies, so no 15-minute loop.
  const inWindow={...summary,generated_at:'2026-11-28T17:03:00Z',outreach:{...summary.outreach,next_send_at:'2026-11-28T17:02:30Z'}};
  assert.equal(planWake(inWindow,Date.parse('2026-11-28T17:05:00Z')).at,'2026-11-28T19:03:00.000Z');
  // The waker started a cycle that published nothing (crash): never sooner than 2 h after that start.
  assert.equal(planWake(summary,now,{after:'2026-11-28T16:45:00Z'}).at,'2026-11-28T18:45:00.000Z');
  // ...but a cycle that did publish since the waker started it does not block the next window.
  assert.equal(planWake(summary,now,{after:'2026-11-28T16:38:00Z'}).at,'2026-11-28T17:00:00.000Z');
});

test('the recheck agrees with the plan, so a waker chain cannot re-dispatch itself in a loop (2026-11-30 incident)',async()=>{
  const {planWake,shouldStillWake}=await import('../../scripts/autopilot/waker.mjs');
  // The incident: last cycle 02:03, the window opened at 03:00. The plan said "now"; the old 1.5 h recheck said "too soon".
  const s={generated_at:'2026-11-30T02:03:00Z',capabilities:{outreach_mode:'send'},outreach:{ready:53,verified_ready:0,next_send_at:'2026-11-30T03:00:00Z',reply_health:'ok'}};
  const at=Date.parse('2026-11-30T03:00:19Z');
  assert.equal(planWake(s,at).wait_s,0);assert.equal(shouldStillWake(s,at),true,'the 03:00 window cycle starts');
  // Property: whenever the plan says "now", the recheck says go; whenever the recheck says no, the plan is in the future.
  for(const g of ['2026-11-30T01:00:00Z','2026-11-30T02:50:00Z','2026-11-30T03:05:00Z'])
    for(const n of ['2026-11-30T02:40:00Z','2026-11-30T03:00:00Z','2026-11-30T03:20:00Z','2026-11-30T05:10:00Z'])
      for(const next of ['2026-11-30T03:00:00Z','2026-11-30T03:04:00Z','2026-12-01T07:00:00Z']){
        const x={...s,generated_at:g,outreach:{...s.outreach,next_send_at:next}},t=Date.parse(n);if(t<Date.parse(g))continue;
        const p=planWake(x,t);assert.equal(shouldStillWake(x,t),p.wait_s<=60,`${g} ${n} ${next}`);
      }
});

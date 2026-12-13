import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import {planWake} from '../../scripts/autopilot/waker.mjs';
import {portfolioOrder,preverify} from '../../scripts/autopilot/outreach.mjs';
import {run,token} from '../../public/github-control.js';
globalThis.location={hash:''};
const {heroStatus,launchPanel}=await import('../../public/autopilot-view.js');

const blocked={generated_at:'2026-12-13T09:00:00Z',capabilities:{outreach_mode:'send'},
  send_readiness:{effective:'blocked',blockers:[{code:'postal_address_missing'}]},
  outreach:{ready:64,verified_ready:0,next_send_at:'2026-12-14T07:00:00Z'},totals:{sites:21},funnel:{won:0}};
const now=Date.parse(blocked.generated_at);

test('Stopped reports both the schedule state and the missing footer, without predicting delivery',()=>{
  const x=heroStatus(blocked,{control:{enabled:false},now});
  assert.equal(x.title,'Stopped');
  const on=heroStatus(blocked,{control:{enabled:true},now});
  assert.equal(on.title,'Outreach blocked');
  assert.equal(on.facts.find(f=>f.k==='next').value,'Blocked');
  const opts={token:true,stopped:true,secrets:new Set()};
  const html=launchPanel(blocked,String,opts);
  assert.match(html,/21 sites.*64 queued.*0 inboxes verified.*0 links won/);
  assert.match(html,/id="launch-postal"/);
  for(const changes of [{token:false},{stopped:false},{secrets:new Set(['SENDER_POSTAL_ADDRESS'])}])
    assert.doesNotMatch(launchPanel(blocked,String,{...opts,...changes}),/id="launch-postal"/);
});
test('Blocked sender maintains discovery without extra Sunday verification wakes',()=>{
  assert.equal(planWake(blocked,now).wait_s,5*3600);
  assert.equal(planWake({...blocked,send_readiness:{effective:'sending'}},now).wait_s,2*3600);
});
test('Comparable prospects rotate between sites. Lower scores cannot jump a stronger band',()=>{
  let calls=0;
  const items=[['A',100],['A',98],['B',95],['C',86],['D',91],['A',80]].map(([site,v])=>({site,v}));
  assert.deepEqual(portfolioOrder(items,p=>{calls++;return p.v}).map(p=>p.v),[100,95,91,98,86,80]);
  assert.equal(calls,items.length);
});
function mock(t,{running=false,secret=false,offline=false,reject=false}={}){
  const before=globalThis.fetch,lib=globalThis.nacl;
  const writes=[],kp=nacl.box.keyPair();
  globalThis.nacl=nacl;token.set('test-control');
  t.after(()=>{globalThis.fetch=before;globalThis.nacl=lib;token.set('')});
  globalThis.fetch=async (url,init)=>{
    if(offline)throw Error('offline');
    const path=new URL(url).pathname;
    if(init.method!=='GET'){
      writes.push({path,body:init.body});
      if(reject&&path.endsWith('/dispatches'))throw Error('lost response');
      return new Response(null,{status:204});
    }
    if(path.endsWith('/runs'))return Response.json({workflow_runs:running?[{id:7,status:'in_progress'}]:[]});
    if(path.endsWith('/secrets'))return Response.json({secrets:secret?[{name:'SENDER_POSTAL_ADDRESS'}]:[]});
    if(path.endsWith('/public-key'))return Response.json({key_id:'key',key:Buffer.from(kp.publicKey).toString('base64')});
    return Response.json({state:running?'active':'disabled_manually'});
  };
  return writes;
}
test('One click seals a footer, restores both workflows and dispatches once even on a double tap',async t=>{
  const writes=mock(t),opts={enable:true,postal:'Mailbox 123, Example Town'};
  await Promise.all([run(opts),run(opts)]);
  assert.deepEqual(writes.map(x=>x.path.split('/').slice(-2).join('/')),[
    'secrets/SENDER_POSTAL_ADDRESS','autopilot-waker.yml/enable','autopilot.yml/enable','autopilot.yml/dispatches']);
  assert.ok(JSON.parse(writes[0].body).encrypted_value);
  assert.ok(!JSON.stringify(writes).includes(opts.postal));
  assert.deepEqual(JSON.parse(writes.at(-1).body),{ref:'main'});
});
test('A previous launch already running is not duplicated',async t=>{
  const writes=mock(t,{running:true});
  assert.equal((await run({enable:true})).alreadyRunning,true);assert.equal(writes.length,0);
});
test('An address saved elsewhere is never overwritten by a stale one-click panel',async t=>{
  const writes=mock(t,{secret:true});
  await assert.rejects(run({enable:true,postal:'Mailbox 123, Example Town'}),/address is missing/);
  assert.equal(writes.length,0);
});
test('Unknown status never enables, dispatches or writes a secret',async t=>{
  const writes=mock(t,{offline:true});await assert.rejects(run({enable:true}));assert.equal(writes.length,0);
});
test('A lost dispatch response reports partial success without a duplicate POST',async t=>{
  const writes=mock(t,{reject:true});await assert.rejects(run({enable:true}),/Schedule enabled.*unconfirmed/);
  assert.equal(writes.filter(w=>w.path.endsWith('/dispatches')).length,1);
});

test('A setup hold keeps local maintenance but contacts no verifier even before the credit reset',async()=>{
  const calls=[],mailer=Object.fromEntries(['verifierCredits','authorizeRecipient','prescreenRecipient']
    .map(name=>[name,async()=>{calls.push(name);return 20}]));
  const result=await preverify({state:{prospects:{}},mailer,creditHold:true,sendBlocked:true,
    now:()=>new Date('2026-12-14T21:00:00Z')});
  assert.equal(result.credit_hold,true);assert.equal(result.checked,0);assert.deepEqual(calls,[]);
});

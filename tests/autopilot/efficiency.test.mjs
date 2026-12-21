import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnose} from '../../scripts/autopilot/health.mjs';
import {preverify,deferMx} from '../../scripts/autopilot/outreach.mjs';
import {setCatchAllPolicy,catchAllOpen} from '../../scripts/autopilot/recipient-policy.mjs';
import {enrichBrokenLinks} from '../../scripts/autopilot/prospect.mjs';

test('search health uses only rejections from searches',()=>{
  const alarm=n=>diagnose({stages:{prospects:{ok:true,result:{queries:8,serp_results:78,filtered:{platform_or_giant:71},
    serp_filtered:{platform_or_giant:n}}}},capabilities:{verifier:{ready:true}},funnel:{}}).some(x=>x.code==='serp_format');
  assert.equal(alarm(0),false);assert.equal(alarm(71),true);
});

test('one daily probe after repeated failures, no suppression on small samples',()=>{
  const s={verify_stats:{gateway:{n:18,valid:0},proton:{n:3,valid:0}}};
  const p={mx_class:'gateway'};
  assert.equal(deferMx(s,p,0),false);assert.equal(deferMx(s,p,0),true);
  assert.equal(deferMx(s,p,86400000),false);
  assert.equal(deferMx(s,{mx_class:'proton'},0),false);
});

test('ramp requires actual initial sends, respects ceiling and bounce brake',t=>{
  t.after(()=>setCatchAllPolicy({}));
  const now=Date.now(),state={prospects:{}},env={OUTREACH_CATCH_ALL:'published'};
  setCatchAllPolicy(env,{ramp:true});
  for(let i=0;i<40;i++){
    const to='editor@publisher'+i+'.example';
    state.prospects[i]={email:to,history:[{proof:'catch_all_published',type:'initial',mode:'send',to,
      at:new Date(now-(3+7*Math.floor(i/10)+i%5)*86400000).toISOString()}]};
    if(i===8)assert.equal(catchAllOpen(state,now).daily,3);
    if(i===9)assert.equal(catchAllOpen(state,now).daily,5);
  }
  assert.equal(catchAllOpen(state,now).daily,10);
  setCatchAllPolicy(env);assert.equal(catchAllOpen(state,now).daily,3);
  setCatchAllPolicy(env,{ramp:true});
  state.prospects[0].history.push({type:'bounce',at:new Date(now).toISOString()});
  assert.equal(catchAllOpen(state,now).open,false);
});

const prospect=()=>({id:'n',domain:'norm.example',site:'owned.example',page_url:'https://norm.example/r/',
  asset_url:'https://owned.example/tool',email:'editor@norm.example',qv:2,score:90,status:'ready',history:[]});
const sites=[{domain:'owned.example'}];
test('gone pages consume no preverification credit',async()=>{
  const p=prospect(),state={prospects:{p},suppression:{},contacted:{}};
  let calls=0;
  await preverify({state,mailer:{authorizeRecipient:async()=>{calls++;return {ok:false}}},
    preflight:{sites,assets:[],fetchImpl:async()=>new Response('gone',{status:404})},
    now:()=>new Date('2026-11-25T12:00:00Z')});
  assert.equal(calls,0);assert.equal(p.status,'rejected');
});
test('failed broken-link checks retry after a day instead of recording a completed scan',async()=>{
  const p=prospect(),state={prospects:{p}};
  const run=()=>enrichBrokenLinks({state,sites,assets:[],fetchImpl:async()=>new Response('',{status:403})});
  assert.equal((await run()).deferred,1);assert.equal(p.broken_checked_at,undefined);
  assert.equal((await run()).checked,0);
});

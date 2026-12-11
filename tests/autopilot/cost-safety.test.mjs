// Dec 2026 cost safety: every billable attempt reserves the worst case first, an unanswered call is charged at worst case, shared
// account spend counts against the caps, and a run stops paid calls after repeated unknown outcomes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DataForSEO,RESERVE_MARGIN,UNKNOWN_STOP} from '../../scripts/autopilot/dataforseo.mjs';

const ok=(cost)=>new Response(JSON.stringify({status_code:20000,cost,tasks:[{status_code:20000,result:[{items:[]}]}]}),{headers:{'content-type':'application/json'}});
const today=()=>new Date().toISOString();

test('the reservation is the highest recent real charge plus a margin, never the average alone',()=>{
  const state={ledger:[0.01,0.01,0.04].map(c=>({at:today(),kind:'serp',cost:c}))};
  const d=new DataForSEO({login:'l',password:'p',state,dailyUsd:1,monthlyUsd:10,reserve:{}});
  assert.ok(Math.abs(d.estimate('serp')-0.02)<1e-9);assert.ok(Math.abs(d.worstCase('serp')-0.04*RESERVE_MARGIN)<1e-9);
});

test('a retry needs its own reservation: no second billable attempt past the cap',async()=>{
  let calls=0;const state={ledger:[]};
  const f=async()=>{calls++;return calls===1?new Response(JSON.stringify({status_code:20000,cost:0.009,tasks:[{status_code:50000,status_message:'internal'}]}),{headers:{'content-type':'application/json'}}):ok(0.006)};
  const d=new DataForSEO({login:'l',password:'p',state,dailyUsd:0.012,monthlyUsd:1,reserve:{},fetchImpl:f});
  assert.equal(await d.post('serp','serp/x',{}),null);assert.equal(calls,1,'the 5xx retry did not fit the cap after a 0.009 charge');
  assert.ok(Math.abs(d.spend('day')-0.009)<1e-9);
});

test('an unanswered call is charged at worst case and the run stops paid calls after repeated unknown outcomes',async()=>{
  let calls=0;const state={ledger:[]};
  const f=async()=>{calls++;throw new Error('timeout')};
  const d=new DataForSEO({login:'l',password:'p',state,dailyUsd:5,monthlyUsd:10,reserve:{},fetchImpl:f});
  assert.equal(await d.post('serp','serp/x',{}),null);
  assert.equal(calls,UNKNOWN_STOP,'the first attempt and its retry both went unanswered');
  assert.equal(state.ledger.length,UNKNOWN_STOP);assert.ok(state.ledger.every(x=>x.estimated===true&&x.cost>0),'each unknown outcome is charged, marked estimated');
  assert.equal(d.canSpend('serp'),false,'no further paid call this run');
  assert.equal(await d.post('serp','serp/y',{}),null);assert.equal(calls,UNKNOWN_STOP);
});

test('spend seen on the shared account beyond Autopilot\'s own counts against the caps',()=>{
  const state={ledger:[{at:today(),kind:'serp',cost:0.004}],dfs_external:[{at:today(),usd:0.35},{at:'2020-01-01T00:00:00Z',usd:9}]};
  const d=new DataForSEO({login:'l',password:'p',state,dailyUsd:0.5,monthlyUsd:10,reserve:{}});
  assert.ok(Math.abs(d.spend('day')-0.354)<1e-9,'old outside spend is out of the period');
  assert.equal(d.canSpend('serp'),true);state.dfs_external.push({at:today(),usd:0.14});assert.equal(d.canSpend('serp'),false,'0.494 of 0.50 spent: a 0.0075 reservation no longer fits');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiedOutcomes,verifiedEditorial} from '../../scripts/autopilot/verified-outcomes.mjs';
import {assetStats} from '../../scripts/autopilot/learn.mjs';
import {paidDiscoveryGate} from '../../scripts/autopilot/discovery-gate.mjs';
const DAY=864e5,NOW=Date.parse('2026-12-13T00:00:00Z'),at=d=>new Date(NOW-d*DAY).toISOString();
const url='https://owned.example/tool',p=(id,group='a',days=40)=>({id,domain:id+'.example',asset_url:url+group,footprint:group,status:'won',history:[{type:'initial',at:at(days),mode:'send'}]});
const l=(id,group='a',extra={})=>({prospect_id:id,source_domain:id+'.example',target_url:url+group,origin:'outreach',state:'live',http_status:304,checks:2,last_checked:at(1),first_seen:at(30),nofollow:false,sponsored:false,ugc:false,placement:'content',...extra});
test('only exact mature verified editorial outcomes steer acquisition, one publisher once',()=>{
 const state={prospects:{},backlinks:{}};
 for(const group of ['a','b'])for(let i=0;i<30;i++){const id=group+i;state.prospects[id]=p(id,group);if(group==='a'&&i<6)state.backlinks[id]=l(id,group)}
 state.prospects.a0duplicate={...p('a0duplicate','b'),domain:'a0.example',history:[{type:'initial',at:at(35),mode:'send'}]};
 state.prospects.recent=p('recent','b',3);state.backlinks.recent=l('recent','b',{first_seen:at(1)});
 state.backlinks.wrong=l('b0','a');state.backlinks.old=l('b1','b',{first_seen:at(60)});state.backlinks.exchange=l('b2','b',{origin:'exchange'});state.backlinks.unknown=l('b3','b',{nofollow:undefined});
 const x=verifiedOutcomes(state,p=>p.footprint,{now:NOW});assert.equal(x.matured,60);assert.equal(x.earned,6);assert.equal(x.rows.get('a').earned,6);assert.equal(x.rows.get('b').earned,0);assert.ok(x.rows.get('a').lift>1);assert.ok(x.rows.get('b').lift<1);
 assert.equal(verifiedEditorial(l('a0','a',{noindex:true})),false);assert.equal(verifiedEditorial(l('a0','a',{http_status:403})),false);
 const neutral=verifiedOutcomes({...state,backlinks:{}},p=>p.footprint,{now:NOW});assert.equal(neutral.rows.get('a').lift,1);assert.equal(neutral.rows.get('b').lift,1);
});
test('delivery brake blocks paid acquisition while free work remains available',()=>{
 const x=paidDiscoveryGate({mode:'send',deliveryBlocked:true,sendable:0,cap:12});assert.equal(x.hold,true);assert.equal(x.reason,'delivery_blocked');
});

test('parent and subdomain share a cohort; retention is backed by observation dates',()=>{
 const state={prospects:{parent:{...p('parent','a',110),domain:'publisher.example'},child:{...p('child','b',90),domain:'blog.publisher.example'}},backlinks:{parent:l('parent','a',{source_domain:'blog.publisher.example',first_seen:at(100),last_checked:at(2)})}};
 const x=verifiedOutcomes(state,p=>p.footprint,{now:NOW});assert.equal(x.matured,1);assert.equal(x.earned,1);assert.equal(x.retained_30d,1);assert.equal(x.retained_60d,1);assert.equal(x.retained_90d,1);
});
test('relative value uses evidence confidence and queue pressure, never an invented probability',async()=>{
 const {acquisitionValue}=await import('../../scripts/autopilot/score.mjs');const a={linkability:80,demand_used:65,demand_basis:'observed_gsc'};
 const v=acquisitionValue(a);assert.equal(v.basis,'relative_value_policy_prior');assert.ok(v.score>acquisitionValue({...a,demand_basis:'imputed_prior'}).score);assert.ok(v.score>acquisitionValue(a,{queued:10}).score);assert.ok(acquisitionValue(a,{lift:1.5}).score>v.score);
});

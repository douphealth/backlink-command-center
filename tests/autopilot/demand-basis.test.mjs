import test from 'node:test';
import assert from 'node:assert/strict';
import {rankPortfolio,demandPrior,demandScore,demandBasisCounts} from '../../scripts/autopilot/score.mjs';
import {dfsDemand,gscDemand} from '../../scripts/autopilot/demand.mjs';

const D='ex.com';
const page=(slug,extra={})=>({site:D,url:`https://${D}/${slug}`,final_url:`https://${D}/${slug}`,status:200,technical_status:'technically_eligible',title:'Houseplant watering guide '+slug,h1:'Houseplant watering guide',
  words:2400,h2_count:8,tables:1,lists:4,images:6,videos:0,interactive:false,schema:[],external_domains:6,authority_citations:3,internal_links:[],terms:[],...extra});
const demand={
  [`https://${D}/gsc-page`]:{source:'gsc',impressions:1200,clicks:10,ctr:0.008,position:8.4,as_of:'2026-11-30'},
  [`https://${D}/dfs-page`]:{source:'dataforseo',etv:69.4,keywords:12,striking:2,as_of:'2026-11-28T10:00:00.000Z'},
  [`https://${D}/dfs-old`]:{source:'dataforseo',etv:5,keywords:1,striking:0},
};

test('AEO-7/GA-5: every ranked page says where its demand came from: observed GSC, DataForSEO estimate (dated) or imputed prior',()=>{
  const crawl=[{site:D,pages:[page('gsc-page'),page('dfs-page'),page('dfs-old'),page('none')]}];
  const ranked=rankPortfolio(crawl,{demand,topics:new Map()}),by=Object.fromEntries(ranked.map(a=>[a.url.split('/')[3],a]));
  const g=by['gsc-page'],d=by['dfs-page'],o=by['dfs-old'],n=by.none;
  assert.equal(g.demand_basis,'observed_gsc');assert.equal(g.demand_used,g.demand);assert.equal(g.demand_as_of,'2026-11-30');
  assert.match(g.reasons[0],/^Striking distance/);assert.match(g.reasons[0],/Search Console, observed/);
  assert.equal(d.demand_basis,'estimate_dataforseo');assert.equal(d.demand_as_of,'2026-11-28');assert.equal(d.demand_used,d.demand);
  assert.equal(d.reasons[0],'~69 est. monthly visits from 12 keywords (DataForSEO estimate, as of 2026-11-28)');
  assert.equal(o.demand_basis,'estimate_dataforseo');assert.equal(o.demand_as_of,null);assert.match(o.reasons[0],/DataForSEO estimate, date unknown/);
  const prior=demandPrior(Object.values(demand).map(demandScore));
  assert.equal(n.demand_basis,'imputed_prior');assert.equal(n.demand,null,'no demand is invented for the page');assert.equal(n.demand_used,prior);assert.equal(n.demand_as_of,null);
  assert.ok(ranked.every(a=>['observed_gsc','estimate_dataforseo','imputed_prior'].includes(a.demand_basis)),'0 unlabelled');
  assert.deepEqual(demandBasisCounts(ranked),{observed_gsc:1,estimate_dataforseo:2,imputed_prior:1});
  assert.deepEqual(demandBasisCounts([{demand:5},{}]),{observed_gsc:0,estimate_dataforseo:0,imputed_prior:0,unlabelled:2},'old records are counted as unlabelled');
});

test('AEO-7/GA-5: labels only: promotion and order are unchanged',()=>{
  const crawl=[{site:D,pages:[page('gsc-page'),page('dfs-page'),page('dfs-old'),page('none'),page('none-2',{words:600})]}];
  const ranked=rankPortfolio(crawl,{demand,topics:new Map()});
  // The promotion blend as it was: linkability*0.55 + (demand ?? prior)*0.45, + under-linked bonus.
  const prior=demandPrior(Object.values(demand).map(demandScore));
  for(const a of ranked)assert.equal(a.promotion,Math.min(100,Math.round(a.linkability*.55+(a.demand??prior)*.45)+4));
});

test('AEO-7: dfsDemand dates every DataForSEO record with the cache entry it came from, also when the cache cannot refresh',async()=>{
  const at='2026-11-28T10:00:00.000Z';
  const state={demand_cache:{[D]:{at,items:[{url:`https://${D}/a`,etv:5,keywords:2,striking:0}]}}};
  const dfs={canSpend:()=>false,relevantPages:async()=>{throw new Error('must not be called')}};
  const out=await dfsDemand([{domain:D}],dfs,state);
  assert.deepEqual(out[`https://${D}/a`],{source:'dataforseo',url:`https://${D}/a`,etv:5,keywords:2,striking:0,as_of:at});
  // A fresh lookup is dated now.
  const fresh={demand_cache:{}},dfs2={canSpend:()=>true,relevantPages:async()=>[{url:`https://${D}/b`,etv:1,keywords:1,striking:0}]};
  const o2=await dfsDemand([{domain:D}],dfs2,fresh);
  assert.equal(o2[`https://${D}/b`].as_of,fresh.demand_cache[D].at);
});

test('AEO-7: gscDemand dates each record with the last day of its 90-day window',async()=>{
  const client={property:d=>'sc-domain:'+d,query:async(prop,body)=>({rows:[{keys:[`https://${D}/p/`],impressions:10,clicks:1,ctr:.1,position:5}],_end:body.endDate})};
  let end=null;const spy={...client,query:async(p,b)=>{end=b.endDate;return client.query(p,b)}};
  const out=await gscDemand([{domain:D}],{},()=>{},{client:spy});
  assert.equal(out[`https://${D}/p`].as_of,end);
  assert.equal(out[`https://${D}/p`].source,'gsc');
});

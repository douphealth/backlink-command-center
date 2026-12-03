// GA-3 / REV-2 (+ the GA4 part of GA-7): observed Google Analytics 4 data per own site through the same service account.
// Mocked fetch only: Admin API discovery, Data API runReport, revenue restriction, disabled API, daily cache, public counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {analyticsSession,ga4Properties,ga4Daily,aiReferrer,analyticsSummary,analyticsTotals,GA4_METRICS,GA4_DIMENSIONS} from '../../scripts/autopilot/analytics.mjs';

const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const EMAIL='ga-robot@proj.iam.gserviceaccount.com',TOKEN='ya29.ga-token';
const env={GSC_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',client_email:EMAIL,private_key:privateKey.export({type:'pkcs8',format:'pem'})})};
const SITES=[{domain:'a.com'},{domain:'b.com'},{domain:'c.com'}];
const NOW=Date.parse('2026-12-03T10:00:00Z');
const realFetch=globalThis.fetch;
test.beforeEach(()=>{globalThis.fetch=async()=>{throw Error('the global fetch must not be used')}});
test.afterEach(()=>{globalThis.fetch=realFetch});

const row=(dims,mets)=>({dimensionValues:dims.map(value=>({value})),metricValues:mets.map(v=>({value:String(v)}))});
function ga4Mock({revenueRestricted=false,adminDisabled=false,dataDisabled=false,noOutbound=false,emptyDuplicate=false}={}){
  const n={oauth:0,admin:0,report:0},reports=[],scopes=[];
  const fetchImpl=async(u,o={})=>{u=String(u);
    if(u.includes('oauth2')){n.oauth++;scopes.push(JSON.parse(Buffer.from(new URLSearchParams(o.body).get('assertion').split('.')[1],'base64url')).scope);return Response.json({access_token:TOKEN})}
    assert.equal(o.headers.Authorization,'Bearer '+TOKEN);
    if(u.startsWith('https://analyticsadmin.googleapis.com/v1beta/')){n.admin++;
      if(adminDisabled)return Response.json({error:{code:403,status:'PERMISSION_DENIED',message:'Google Analytics Admin API has not been used in project 9',details:[{reason:'SERVICE_DISABLED'}]}},{status:403});
      if(u.includes('/accountSummaries')){
        if(!u.includes('pageToken'))return Response.json({accountSummaries:[{account:'accounts/1',propertySummaries:[...(emptyDuplicate?[{property:'properties/555'}]:[]),{property:'properties/111'},{property:'properties/222'}]}],nextPageToken:'p2'});
        return Response.json({accountSummaries:[{account:'accounts/2',propertySummaries:[{property:'properties/333'},{property:'properties/444'}]}]});
      }
      const streams={'111':[{type:'WEB_DATA_STREAM',webStreamData:{defaultUri:'https://www.a.com'}}],'222':[{type:'ANDROID_APP_DATA_STREAM',androidAppStreamData:{packageName:'com.a.app'}}],
        '333':[{type:'WEB_DATA_STREAM',webStreamData:{defaultUri:'https://other.example'}}],'555':[{type:'WEB_DATA_STREAM',webStreamData:{defaultUri:'https://www.a.com/'}}],'444':[{type:'WEB_DATA_STREAM',webStreamData:{defaultUri:'https://b.com/'}}]};
      return Response.json({dataStreams:streams[u.match(/properties\/(\d+)\/dataStreams/)[1]]});
    }
    if(u.startsWith('https://analyticsdata.googleapis.com/v1beta/properties/')&&u.endsWith(':runReport')){n.report++;
      const b=JSON.parse(o.body),prop=u.match(/properties\/(\d+):/)[1],dims=b.dimensions.map(d=>d.name),mets=b.metrics.map(m=>m.name);reports.push({prop,b});
      if(dataDisabled)return Response.json({error:{status:'PERMISSION_DENIED',details:[{reason:'SERVICE_DISABLED'}]}},{status:403});
      if(prop==='444'||prop==='555')return Response.json({dimensionHeaders:b.dimensions,metricHeaders:b.metrics,rowCount:0});
      if(dims[0]==='landingPage'){
        if(revenueRestricted&&mets.includes('totalRevenue'))return Response.json({error:{code:403,status:'PERMISSION_DENIED',message:'restricted metric totalRevenue'}},{status:403});
        const rows=[row(['/guide/','Organic Search'],[30,20,3,12.5]),row(['/guide/','Referral'],[10,6,1,0]),row(['/tool','Organic Search'],[50,40,0,0]),row(['(not set)','Direct'],[5,1,0,0])].map(r=>({...r,metricValues:r.metricValues.slice(0,mets.length)}));
        return Response.json({dimensionHeaders:b.dimensions,metricHeaders:b.metrics,rows,rowCount:4,totals:[{metricValues:[95,67,4,12.5].slice(0,mets.length).map(v=>({value:String(v)}))}]});
      }
      if(dims[0]==='sessionSource')return Response.json({dimensionHeaders:b.dimensions,metricHeaders:b.metrics,rows:[row(['google'],[80,3]),row(['chatgpt.com'],[5,1]),row(['perplexity'],[2,0]),row(['copilot.microsoft.com'],[1,0])],rowCount:4});
      if(dims[0]==='pagePath'){
        if(noOutbound)return Response.json({dimensionHeaders:b.dimensions,metricHeaders:b.metrics,rowCount:0});
        return Response.json({dimensionHeaders:b.dimensions,metricHeaders:b.metrics,rows:[row(['/guide/','shop.partner.example'],[7]),row(['/guide/','amzn.to'],[4]),row(['/tool','docs.vendor.example'],[2])],rowCount:3});
      }
    }
    return new Response('',{status:404});
  };
  return {n,reports,scopes,fetchImpl};
}

test('discovery maps web streams to our domains through the Admin API and ignores app and foreign streams',async()=>{
  const g=ga4Mock(),session=analyticsSession(env,{fetchImpl:g.fetchImpl});
  assert.deepEqual(await ga4Properties({session,sites:SITES}),{'a.com':'properties/111','b.com':'properties/444'});
  assert.deepEqual(g.scopes,['https://www.googleapis.com/auth/analytics.readonly'],'only the analytics session asks for analytics.readonly');
  assert.equal(analyticsSession({},{fetchImpl:g.fetchImpl}),null);
});

test('daily report: exact metrics, dimensions and 28 days to yesterday; observed totals per site; no rows means tracking:false, never zeros',async()=>{
  const g=ga4Mock(),state={},session=analyticsSession(env,{fetchImpl:g.fetchImpl});
  const stats=await ga4Daily({session,state,sites:SITES,now:NOW});
  const main=g.reports.find(r=>r.prop==='111'&&r.b.dimensions[0].name==='landingPage').b;
  assert.deepEqual(main.metrics.map(m=>m.name),['sessions','engagedSessions','keyEvents','totalRevenue']);
  assert.deepEqual(main.dimensions.map(d=>d.name),['landingPage','sessionDefaultChannelGroup']);
  assert.deepEqual(main.dateRanges,[{startDate:'2026-11-05',endDate:'2026-12-02'}]);assert.equal(main.limit,10000);
  const allowed=new Set(GA4_DIMENSIONS),dims=g.reports.flatMap(r=>r.b.dimensions.map(d=>d.name));
  assert.ok(dims.every(d=>allowed.has(d)),'only page, channel, source and link dimensions: no user-level dimension');
  assert.ok(g.reports.flatMap(r=>r.b.metrics.map(m=>m.name)).every(m=>GA4_METRICS.includes(m)));
  const a=state.ga4.by_site['a.com'];
  assert.deepEqual({tracking:a.tracking,sessions:a.sessions_28d,organic:a.organic_sessions_28d,engaged:a.engaged_sessions_28d,key:a.key_events_28d,revenue:a.revenue,rev:a.revenue_28d,from:a.from,to:a.to},
    {tracking:true,sessions:95,organic:80,engaged:67,key:4,revenue:'observed',rev:12.5,from:'2026-11-05',to:'2026-12-02'});
  assert.deepEqual(a.pages[0],{url:'https://a.com/tool',sessions:50,organic_sessions:50,key_events:0,revenue:0});
  assert.deepEqual(a.pages[1],{url:'https://a.com/guide',sessions:40,organic_sessions:30,key_events:4,revenue:12.5});
  assert.deepEqual({ai:a.ai_referral_sessions_28d,by:a.ai_referrals},{ai:8,by:{chatgpt:{sessions:5,key_events:1},perplexity:{sessions:2,key_events:0},copilot:{sessions:1,key_events:0}}});
  assert.equal(a.outbound_clicks_28d,13);assert.deepEqual(a.outbound_pages[0],{url:'https://a.com/guide',clicks:11,domains:['shop.partner.example','amzn.to']});
  const b=state.ga4.by_site['b.com'];
  assert.deepEqual(b,{day:'2026-12-03',property:'properties/444',tracking:false,reason:'no_data',from:'2026-11-05',to:'2026-12-02'});
  assert.deepEqual(state.ga4.by_site['c.com'],{day:'2026-12-03',tracking:false,reason:'no_property'});
  assert.deepEqual({tracking:stats.tracking,no_data:stats.no_data,no_property:stats.no_property,error:stats.error},{tracking:1,no_data:1,no_property:1,error:null});
  assert.equal(g.n.oauth,1);
});

test('a second call on the same UTC day makes 0 fetches; the next day reports again',async()=>{
  const g=ga4Mock(),state={};
  await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:SITES,now:NOW});
  const before={...g.n};
  const again=await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:SITES,now:NOW+6*3600e3});
  assert.deepEqual(g.n,before);assert.equal(again.cached,3);
  await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:SITES,now:NOW+864e5});
  assert.ok(g.n.report>before.report&&g.n.admin>before.admin);
});

test('revenue restricted for the service account: one retry without totalRevenue, revenue:"restricted", sessions still observed',async()=>{
  const g=ga4Mock({revenueRestricted:true}),state={};
  await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:[SITES[0]],now:NOW});
  const mains=g.reports.filter(r=>r.b.dimensions[0].name==='landingPage').map(r=>r.b.metrics.map(m=>m.name));
  assert.deepEqual(mains,[['sessions','engagedSessions','keyEvents','totalRevenue'],['sessions','engagedSessions','keyEvents']]);
  const a=state.ga4.by_site['a.com'];
  assert.equal(a.revenue,'restricted');assert.equal(a.sessions_28d,95);assert.ok(!('revenue_28d' in a));assert.ok(a.pages.every(p=>!('revenue' in p)));
});

test('a disabled Analytics API is an error code, not a throw; outbound clicks not tracked is "not_tracked", not 0',async()=>{
  const off=ga4Mock({adminDisabled:true}),state={};
  const r=await ga4Daily({session:analyticsSession(env,{fetchImpl:off.fetchImpl}),state,sites:SITES,now:NOW});
  assert.equal(r.error,'api_disabled');assert.equal(state.ga4.error,'api_disabled');assert.deepEqual(state.ga4.by_site,{});
  const data=ga4Mock({dataDisabled:true}),st2={};
  const r2=await ga4Daily({session:analyticsSession(env,{fetchImpl:data.fetchImpl}),state:st2,sites:SITES,now:NOW});
  assert.deepEqual(r2.errors,{'a.com':'api_disabled','b.com':'api_disabled'});assert.equal(st2.ga4.by_site['a.com'].error,'api_disabled');
  const n=data.n.report;await ga4Daily({session:analyticsSession(env,{fetchImpl:data.fetchImpl}),state:st2,sites:SITES,now:NOW});
  assert.equal(data.n.report,n,'a disabled API is not asked again the same day');
  const quiet=ga4Mock({noOutbound:true}),st3={};
  await ga4Daily({session:analyticsSession(env,{fetchImpl:quiet.fetchImpl}),state:st3,sites:[SITES[0]],now:NOW});
  assert.equal(st3.ga4.by_site['a.com'].outbound,'not_tracked');assert.ok(!('outbound_clicks_28d' in st3.ga4.by_site['a.com']));
  assert.ok(!('outbound_clicks_28d' in analyticsSummary(st3.ga4,[SITES[0]])[0]));
});

test('AI assistants are bucketed by referrer',()=>{
  assert.deepEqual(['chatgpt.com','chat.openai.com','perplexity','www.perplexity.ai','copilot.microsoft.com','gemini.google.com','claude.ai','google','bing','news.ycombinator.com','claude.example'].map(aiReferrer),
    ['chatgpt','chatgpt','perplexity','perplexity','copilot','gemini','claude',null,null,null,null]);
});

test('public summary: own-site counts only (no revenue, no pages, no foreign host, no property id); history totals',async()=>{
  const g=ga4Mock(),state={};await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:SITES,now:NOW});
  const pub=analyticsSummary(state.ga4,SITES);
  assert.deepEqual(pub,[
    {site:'a.com',tracking:true,sessions_28d:95,organic_sessions_28d:80,key_events_28d:4,ai_referral_sessions_28d:8,outbound_clicks_28d:13,from:'2026-11-05',to:'2026-12-02'},
    {site:'b.com',tracking:false,reason:'no_data',from:'2026-11-05',to:'2026-12-02'},
    {site:'c.com',tracking:false,reason:'no_property'}]);
  const text=JSON.stringify(pub);
  for(const bad of ['revenue','12.5','properties/','partner.example','amzn.to','vendor.example','/guide',EMAIL,TOKEN])assert.ok(!text.includes(bad),bad);
  assert.deepEqual(analyticsTotals(state.ga4),{ga4_sessions_28d:95,ga4_key_events_28d:4});
  assert.equal(analyticsSummary(undefined,SITES),null);assert.deepEqual(analyticsTotals(undefined),{});
  assert.ok(!JSON.stringify(state).includes(EMAIL)&&!JSON.stringify(state).includes(TOKEN));
});

// T6-C4: an abandoned duplicate property with a web stream for the same host (listed first) does not hide the live one.
test('two properties stream the same site: the one with data is used and remembered; no_data only when every candidate is empty',async()=>{
  const g=ga4Mock({emptyDuplicate:true}),state={};
  assert.deepEqual(await ga4Properties({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),sites:SITES}),{'a.com':'properties/555','b.com':'properties/444'},'the first match keeps its old shape');
  assert.deepEqual(await ga4Properties({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),sites:SITES,all:true}),{'a.com':['properties/555','properties/111'],'b.com':['properties/444']});
  await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:SITES,now:NOW});
  const a=state.ga4.by_site['a.com'];
  assert.deepEqual({tracking:a.tracking,property:a.property,sessions:a.sessions_28d},{tracking:true,property:'properties/111',sessions:95});
  assert.equal(analyticsSummary(state.ga4,SITES)[0].tracking,true);
  // The next day the property that had data is asked first: the empty duplicate is not queried again.
  const before=g.reports.length;await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state,sites:[SITES[0]],now:NOW+864e5});
  assert.deepEqual([...new Set(g.reports.slice(before).map(r=>r.prop))],['111']);
  assert.equal(state.ga4.by_site['b.com'].reason,'no_data');
  // Old state (properties.map only) still loads.
  const old={ga4:{properties:{day:'2026-12-03',map:{'a.com':'properties/111'}},by_site:{}}};
  await ga4Daily({session:analyticsSession(env,{fetchImpl:g.fetchImpl}),state:old,sites:[SITES[0]],now:NOW});
  assert.equal(old.ga4.by_site['a.com'].sessions_28d,95);
});

// GA-1: one injectable Google session per cycle (token minted once, no global fetch) and typed, secret-free error codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {getToken} from '../../functions/_lib/gsc.js';
import {googleSession,classifyGoogleError,GOOGLE_SCOPES} from '../../scripts/autopilot/google.mjs';
import {gscClient,monitorIndex,searchPerformance} from '../../scripts/autopilot/searchconsole.mjs';
import {gscDemand} from '../../scripts/autopilot/demand.mjs';

const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const PEM=privateKey.export({type:'pkcs8',format:'pem'});
const EMAIL='robot-7@proj.iam.gserviceaccount.com',TOKEN='ya29.secret-token-value';
const env={GSC_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'service_account',client_email:EMAIL,private_key:PEM})};
const claimOf=body=>JSON.parse(Buffer.from(new URLSearchParams(body).get('assertion').split('.')[1],'base64url'));
const realFetch=globalThis.fetch;
test.beforeEach(()=>{globalThis.fetch=async()=>{throw Error('the global fetch must not be used')}});
test.afterEach(()=>{globalThis.fetch=realFetch});

/** A mocked Google: OAuth, sites.list, searchAnalytics and URL Inspection, with per-endpoint counters. */
export function mockGoogle({sites=['sc-domain:a.com'],oauth=null,sitesReply=null}={}){
  const n={oauth:0,sites:0,query:0,inspect:0,other:0},claims=[];
  const fetchImpl=async(u,o={})=>{u=String(u);
    if(u==='https://oauth2.googleapis.com/token'){n.oauth++;claims.push(claimOf(o.body));return oauth?Response.json(oauth.json,{status:oauth.status}):Response.json({access_token:TOKEN})}
    assert.equal(o.headers?.Authorization,'Bearer '+TOKEN);
    if(u.endsWith('/webmasters/v3/sites')){n.sites++;return sitesReply?Response.json(sitesReply.json,{status:sitesReply.status}):Response.json({siteEntry:sites.map(siteUrl=>({siteUrl,permissionLevel:'siteFullUser'}))})}
    if(u.includes('/searchAnalytics/query')){n.query++;const b=JSON.parse(o.body);
      return Response.json(b.dimensions?{rows:[{keys:['https://a.com/tool'],clicks:3,impressions:40,ctr:.075,position:7}]}:{rows:[{clicks:12,impressions:900,ctr:.0133,position:18.2}]})}
    if(u.includes('urlInspection')){n.inspect++;return Response.json({inspectionResult:{indexStatusResult:{verdict:'PASS',coverageState:'Submitted and indexed'}}})}
    n.other++;return new Response('',{status:404});
  };
  return {n,claims,fetchImpl};
}
const SITES=[{domain:'a.com',assets:['https://a.com/tool']},{domain:'b.com',assets:[]}];
const CRAWL=[{site:'a.com',pages:[{url:'https://a.com/tool',final_url:'https://a.com/tool',status:200,lastmod:'2026-11-10'}]}];

test('getToken signs the default read-only Search Console claim and uses the injected fetch',async()=>{
  const g=mockGoogle();
  assert.equal(await getToken(env,{fetchImpl:g.fetchImpl}),TOKEN);
  const [c]=g.claims;
  assert.deepEqual({iss:c.iss,aud:c.aud,scope:c.scope,life:c.exp-c.iat},{iss:EMAIL,aud:'https://oauth2.googleapis.com/token',scope:'https://www.googleapis.com/auth/webmasters.readonly',life:3000});
  await getToken(env,{fetchImpl:g.fetchImpl,scopes:[GOOGLE_SCOPES.searchConsole,GOOGLE_SCOPES.analytics]});
  assert.equal(g.claims[1].scope,'https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly');
});

test('one client per cycle: demand + index monitor + search performance make exactly 1 OAuth and 1 /sites call',async()=>{
  const g=mockGoogle(),state={},logs=[];
  const client=await gscClient(env,{fetchImpl:g.fetchImpl});
  const demand=await gscDemand(SITES,env,m=>logs.push(m),{client});
  await monitorIndex({state,client,sites:SITES,crawl:CRAWL,perSiteDaily:5});
  const perf=await searchPerformance({client,sites:SITES});
  assert.deepEqual({oauth:g.n.oauth,sites:g.n.sites},{oauth:1,sites:1});
  assert.equal(g.n.query,3,'1 demand + 2 performance queries for the one granted site');
  assert.deepEqual(demand['https://a.com/tool'],{source:'gsc',impressions:40,clicks:3,ctr:.075,position:7});
  assert.equal(perf[0].clicks,12);assert.equal(state.index_status['https://a.com/tool'].class,'indexed');
  assert.ok(logs.some(l=>/no access to b\.com/.test(l)));
});

test('gscDemand keeps its old signature: without a client it builds one on the injected fetch, without a key it does nothing',async()=>{
  const g=mockGoogle();
  const demand=await gscDemand(SITES,env,()=>{},{fetchImpl:g.fetchImpl});
  assert.equal(Object.keys(demand).length,1);assert.deepEqual({oauth:g.n.oauth,sites:g.n.sites,query:g.n.query},{oauth:1,sites:1,query:1});
  assert.deepEqual(await gscDemand(SITES,{},()=>{}),{});
  assert.deepEqual(await gscDemand(SITES,env,()=>{},{client:null}),{},'a client that failed to connect is not retried');
});

test('Google errors map to fixed codes',()=>{
  assert.equal(classifyGoogleError(403,{error:{code:403,status:'PERMISSION_DENIED',details:[{'@type':'type.googleapis.com/google.rpc.ErrorInfo',reason:'SERVICE_DISABLED'}]}}),'api_disabled');
  assert.equal(classifyGoogleError(403,{error:{errors:[{reason:'accessNotConfigured'}]}}),'api_disabled');
  assert.equal(classifyGoogleError(403,{error:{status:'PERMISSION_DENIED',message:'User does not have sufficient permission for site'}}),'no_permission');
  assert.equal(classifyGoogleError(400,{error:'invalid_grant',error_description:'Invalid JWT Signature.'}),'oauth_rejected');
  assert.equal(classifyGoogleError(401,{error:'invalid_client'}),'oauth_rejected');
  assert.equal(classifyGoogleError(429,{}),'quota');
  assert.equal(classifyGoogleError(403,{error:{errors:[{reason:'quotaExceeded'}]}}),'quota');
  assert.equal(classifyGoogleError(0),'unreachable');
  assert.equal(classifyGoogleError(500,null),'http_500');
  assert.equal(classifyGoogleError(400,{error:{status:'INVALID_ARGUMENT'}}),'http_400');
});

test('a rejected key, a disabled API and an unusable key surface as codes; the session mints once even under parallel calls',async()=>{
  const rejected=mockGoogle({oauth:{status:400,json:{error:'invalid_grant',error_description:'Invalid JWT Signature.'}}});
  await assert.rejects(gscClient(env,{fetchImpl:rejected.fetchImpl}),e=>e.code==='oauth_rejected'&&e.status===400);
  const disabled=mockGoogle({sitesReply:{status:403,json:{error:{status:'PERMISSION_DENIED',message:'Google Search Console API has not been used in project 1 before or it is disabled.',details:[{reason:'SERVICE_DISABLED'}]}}}});
  await assert.rejects(gscClient(env,{fetchImpl:disabled.fetchImpl}),e=>e.code==='api_disabled'&&!/has not been used/.test(e.message));
  await assert.rejects(gscClient({GSC_SERVICE_ACCOUNT_JSON:'{"type":"service_account","private_key":"-----BEGIN'},{fetchImpl:rejected.fetchImpl}),e=>e.code==='invalid_key');
  const g=mockGoogle(),s=googleSession(env,{fetchImpl:g.fetchImpl});
  await Promise.all([1,2,3,4].map(()=>s.call('https://searchconsole.googleapis.com/webmasters/v3/sites')));
  assert.deepEqual({oauth:g.n.oauth,sites:g.n.sites,stats:s.stats.oauth},{oauth:1,sites:4,stats:1});
  assert.equal(googleSession({},{fetchImpl:g.fetchImpl}),null);
});

test('no error, log line or state field carries the private key, the client_email or the token',async()=>{
  const seen=[],log=m=>seen.push(String(m));
  // A malformed key: JSON.parse messages quote the input, so the raw error must never be passed on.
  const broken={GSC_SERVICE_ACCOUNT_JSON:'{"type":"service_account","client_email":"'+EMAIL+'","private_key":"'+PEM.slice(0,60)};
  for(const e of [broken,env]){
    const g=mockGoogle({oauth:e===env?{status:401,json:{error:'invalid_client',error_description:'The OAuth client was not found: '+EMAIL}}:null});
    try{await gscClient(e,{fetchImpl:g.fetchImpl})}catch(err){seen.push(String(err.message),String(err.stack),JSON.stringify(err))}
    await gscDemand(SITES,e,log,{fetchImpl:g.fetchImpl});
  }
  const g=mockGoogle({sitesReply:{status:403,json:{error:{message:'denied for '+EMAIL}}}}),state={};
  try{await gscClient(env,{fetchImpl:g.fetchImpl})}catch(err){seen.push(String(err.message),JSON.stringify(err))}
  const ok=mockGoogle(),client=await gscClient(env,{fetchImpl:ok.fetchImpl});
  await monitorIndex({state,client,sites:SITES,crawl:CRAWL,log});await searchPerformance({client,sites:SITES,log});
  seen.push(JSON.stringify(state),JSON.stringify(client.stats||{}));
  const all=seen.join('\n');
  assert.ok(seen.length>6);
  for(const secret of [EMAIL,TOKEN,'PRIVATE KEY',PEM.split('\n')[1].slice(0,24)])assert.ok(!all.includes(secret),'leaked: '+secret.slice(0,12));
});

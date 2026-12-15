// Connect Google: a Google sign-in (type authorized_user) is a first-class credential for Search Console and GA4.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {getToken} from '../../functions/_lib/gsc.js';
import {googleSession,googleAuthKind,GOOGLE_SCOPES} from '../../scripts/autopilot/google.mjs';
import {SCOPES,buildAuthUrl,exchangeCode,credentialJson,checkAccess,clientProblem,redirectUri,pkceChallenge,randomToken,SECRET} from '../../public/google-connect.js';

const USER={type:'authorized_user',client_id:'123-abc.apps.googleusercontent.com',client_secret:'GOCSPX-secretsecretsecret',refresh_token:'1//refresh-token-value'};
const env={GSC_SERVICE_ACCOUNT_JSON:JSON.stringify(USER)};

test('getToken refreshes an authorized_user credential with the refresh_token grant (no JWT, no service account)',async()=>{
  const calls=[];
  const fetchImpl=async(u,o)=>{calls.push({u,body:Object.fromEntries(new URLSearchParams(o.body))});return Response.json({access_token:'ya29.user'})};
  assert.equal(await getToken(env,{fetchImpl,scopes:[GOOGLE_SCOPES.analytics]}),'ya29.user');
  assert.equal(calls[0].u,'https://oauth2.googleapis.com/token');
  assert.deepEqual(calls[0].body,{grant_type:'refresh_token',client_id:USER.client_id,client_secret:USER.client_secret,refresh_token:USER.refresh_token});
});

test('a revoked sign-in is oauth_rejected; an incomplete one is invalid_key; neither message quotes the credential',async()=>{
  const revoked=googleSession(env,{fetchImpl:async()=>Response.json({error:'invalid_grant',error_description:'Token has been expired or revoked.'},{status:400})});
  await assert.rejects(revoked.call('https://searchconsole.googleapis.com/webmasters/v3/sites'),e=>e.code==='oauth_rejected'&&!JSON.stringify(e).includes('refresh')&&!e.message.includes(USER.refresh_token));
  const partial={GSC_SERVICE_ACCOUNT_JSON:JSON.stringify({type:'authorized_user',client_id:USER.client_id})};
  await assert.rejects(getToken(partial,{fetchImpl:async()=>{throw Error('must not be called')}}),e=>e.code==='invalid_key'&&!e.message.includes(USER.client_id));
});

test('googleAuthKind names the credential type without reading anything else',()=>{
  assert.equal(googleAuthKind(env.GSC_SERVICE_ACCOUNT_JSON),'user');
  assert.equal(googleAuthKind(JSON.stringify({type:'service_account'})),'service_account');
  assert.equal(googleAuthKind('not json'),'');assert.equal(googleAuthKind(''),'');assert.equal(googleAuthKind(undefined),'');
});

test('the consent URL asks for read-only Search Console + Analytics, offline, with consent, state and PKCE S256',async()=>{
  const verifier=randomToken(48),challenge=await pkceChallenge(verifier);
  assert.match(verifier,/^[A-Za-z0-9_-]{60,}$/);assert.match(challenge,/^[A-Za-z0-9_-]{43}$/);
  const u=new URL(buildAuthUrl({clientId:USER.client_id,redirect:redirectUri('https://x.pages.dev/'),state:'st',challenge}));
  assert.equal(u.origin+u.pathname,'https://accounts.google.com/o/oauth2/v2/auth');
  const q=Object.fromEntries(u.searchParams);
  assert.deepEqual(q,{client_id:USER.client_id,redirect_uri:'https://x.pages.dev/google-connect',response_type:'code',scope:'https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly',access_type:'offline',prompt:'consent',state:'st',code_challenge:challenge,code_challenge_method:'S256'});
  assert.ok(SCOPES.every(s=>s.endsWith('.readonly')),'never a write scope');
  assert.equal(SECRET,'GSC_SERVICE_ACCOUNT_JSON');
});

test('exchangeCode posts the code with the PKCE verifier, and refuses a sign-in without Search Console or a refresh token',async()=>{
  let body;const ok=async(u,o)=>{body=Object.fromEntries(new URLSearchParams(o.body));return Response.json({access_token:'a',refresh_token:'r',scope:SCOPES.join(' ')})};
  const t=await exchangeCode({clientId:'c',clientSecret:'s',code:'4/code',redirect:'https://x/google-connect',verifier:'v',fetchImpl:ok});
  assert.deepEqual(t,{refresh_token:'r',access_token:'a',analytics:true});
  assert.deepEqual(body,{grant_type:'authorization_code',code:'4/code',client_id:'c',client_secret:'s',redirect_uri:'https://x/google-connect',code_verifier:'v'});
  const reply=j=>async()=>Response.json(j);
  await assert.rejects(exchangeCode({clientId:'c',clientSecret:'s',code:'x',redirect:'r',verifier:'v',fetchImpl:reply({access_token:'a',refresh_token:'r',scope:SCOPES[1]})}),/Search Console access was not granted/);
  await assert.rejects(exchangeCode({clientId:'c',clientSecret:'s',code:'x',redirect:'r',verifier:'v',fetchImpl:reply({access_token:'a',scope:SCOPES.join(' ')})}),/no refresh token/);
  await assert.rejects(exchangeCode({clientId:'c',clientSecret:'s',code:'x',redirect:'r',verifier:'v',fetchImpl:async()=>Response.json({error:'invalid_client',error_description:'secret xyz'},{status:401})}),e=>/invalid_client/.test(e.message)&&!e.message.includes('xyz'));
  await assert.rejects(exchangeCode({clientId:'c',clientSecret:'s',code:'x',redirect:'r',verifier:'v',fetchImpl:async()=>{throw TypeError('net')}}),/could not be reached/);
});

test('the saved credential is exactly what getToken reads, and client details are checked before leaving the page',()=>{
  assert.deepEqual(JSON.parse(credentialJson({clientId:'c',clientSecret:'s',refreshToken:'r'})),{type:'authorized_user',client_id:'c',client_secret:'s',refresh_token:'r'});
  assert.equal(clientProblem(USER.client_id,USER.client_secret),'');
  assert.match(clientProblem('abc',USER.client_secret),/apps\.googleusercontent\.com/);
  assert.match(clientProblem(USER.client_id,'short'),/client secret/);
});

test('checkAccess matches our domains to Search Console properties the way searchconsole.mjs does and counts GA4 properties',async()=>{
  const fetchImpl=async u=>{u=String(u);
    if(u.endsWith('/webmasters/v3/sites'))return Response.json({siteEntry:[{siteUrl:'sc-domain:a.com',permissionLevel:'siteOwner'},{siteUrl:'https://www.b.com/',permissionLevel:'siteFullUser'},{siteUrl:'https://c.com/',permissionLevel:'siteUnverifiedUser'}]});
    if(u.includes('accountSummaries')&&!u.includes('pageToken'))return Response.json({accountSummaries:[{propertySummaries:[{property:'properties/1'},{property:'properties/2'}]}],nextPageToken:'p2'});
    if(u.includes('pageToken=p2'))return Response.json({accountSummaries:[{propertySummaries:[{property:'properties/3'}]}]});
    return new Response('',{status:404})};
  const a=await checkAccess({accessToken:'t',domains:['a.com','b.com','c.com'],fetchImpl});
  assert.deepEqual(a,{search_console:2,with_access:['a.com','b.com'],without_access:['c.com'],ga4:3,ga4_error:null,error:null});
  const off=await checkAccess({accessToken:'t',domains:['a.com'],fetchImpl:async()=>Response.json({error:{code:403,details:[{reason:'SERVICE_DISABLED'}]}},{status:403})});
  assert.equal(off.error,'api_disabled');assert.equal(off.ga4_error,'api_disabled');
});

test('the page is served by Pages, allowed by the CSP, and linked from the dashboard Google field',()=>{
  const html=readFileSync(new URL('../../public/google-connect.html',import.meta.url),'utf8');
  assert.match(html,/<script type="module" src="\/google-connect\.js"><\/script>/);assert.doesNotMatch(html,/<script>(?!<)/,'no inline script (CSP script-src self)');
  assert.doesNotMatch(html,/ style=/,'no inline styles (CSP style-src)');
  assert.match(readFileSync(new URL('../../scripts/build-pages.mjs',import.meta.url),'utf8'),/'google-connect\.html','google-connect\.js'/);
  const view=readFileSync(new URL('../../public/autopilot-view.js',import.meta.url),'utf8');
  assert.match(view,/name:'GSC_SERVICE_ACCOUNT_JSON'[^}]*link:'\/google-connect'/);
  assert.match(view,/j\.type==='authorized_user'&&j\.client_id&&j\.client_secret&&j\.refresh_token/,'the Settings form accepts a pasted sign-in too');
});

test('dashboard copy follows the credential type: a sign-in is never told to add a client_email',async()=>{
  const mem=new Map();
  globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
  globalThis.location??={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
  globalThis.history??={replaceState(){}};
  globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
  const view=await import('../../public/autopilot-panels.js');
  const h={escapeHTML:s=>String(s)};
  const line=gsc=>view.indexSetupLine({capabilities:{search_console:{key:true,connected:false,...gsc}},setup:[]},h);
  assert.match(line({auth:'user',error:'oauth_rejected'}),/Connect Google and sign in again/);
  assert.match(line({auth:'service_account',error:'oauth_rejected'}),/new JSON key/);
  const partial=view.indexSetupLine({capabilities:{search_console:{key:true,auth:'user',connected:true,sites_without_access:['a.com']}},setup:[]},h);
  assert.match(partial,/a\.com/);assert.doesNotMatch(partial,/client_email/);
});

test('alerts for a Google sign-in say to sign in again or add the property, never to make a JSON key or add a client_email',async()=>{
  const {diagnose}=await import('../../scripts/autopilot/health.mjs');
  const sc=search_console=>diagnose({capabilities:{verifier:{ready:true},search_console},outreach:{mode:'off'},funnel:{ready:5}}).filter(a=>a.code.startsWith('gsc_'));
  const [rej]=sc({key:true,auth:'user',connected:false,error:'oauth_rejected'});
  assert.equal(rej.code,'gsc_rejected');assert.equal(rej.level,'action');assert.match(rej.fix,/Connect Google/);assert.match(rej.fix,/In production/);assert.doesNotMatch(rej.fix+rej.message,/JSON key|service account/);
  const [miss]=sc({key:true,auth:'user',connected:true,properties:20,sites_without_access:['a.com'],error:null});
  assert.equal(miss.code,'gsc_no_access');assert.match(miss.message,/signed-in Google account cannot read 1 of our sites: a\.com/);assert.doesNotMatch(miss.fix,/service account/);
  const [off]=sc({key:true,auth:'user',connected:false,error:'api_disabled'});assert.match(off.fix,/sign-in client's project/);
});

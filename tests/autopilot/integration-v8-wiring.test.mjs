// v8 wave 2 (W2-D1): the engine wiring of the wave-1 modules, run as whole cycles. No network: fetch, Google and Gmail are
// mocked, the vault is sealed with a test key, nothing is ever sent. Every cycle's public summary, summary file and console
// output is checked for addresses, the service account's client_email and its key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),KEY='v8-wiring-test-key-'.repeat(2);
const OWN=SITES.map(s=>s.domain);
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const PEM=privateKey.export({type:'pkcs8',format:'pem'});
const CLIENT_EMAIL='lf-robot-42@secret-project-77.iam.gserviceaccount.com',TOKEN='ya29.secret-token-value';
const GSC_KEY=JSON.stringify({type:'service_account',client_email:CLIENT_EMAIL,private_key:PEM,private_key_id:'key-id-secret-123'});
const html=(body,status=200)=>new Response(body,{status,headers:{'content-type':'text/html'}});
export const noWeb=async()=>html('',404);
export const quietMailer=()=>({check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('nothing is sent in these tests')},draft:async()=>{},
  imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}});

/** Asserts a cycle's public outputs hold no address, no client_email, no key material and no token. */
export function assertNoSecrets(...texts){
  for(const t of texts){
    assert.doesNotMatch(t,/@/,'no "@" at all in the public outputs (no address, no client_email)');
    assert.doesNotMatch(t,/client_email|gserviceaccount|secret-project-77|lf-robot-42/,'no service account identity');
    assert.doesNotMatch(t,/private_key|BEGIN PRIVATE|key-id-secret|ya29\./,'no key material or token');
  }
}

/** One whole cycle in a temporary folder: the vault sealed from state0, an optional previous summary. */
export async function cycle({state0={},env={},fetchImpl=noWeb,mailer=quietMailer(),previous=null,write=true,useCache=false}={}){
  const dir=await mkdtemp(join(tmpdir(),'lf-v8-wiring-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify({v:1,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{},domains:{},prospects:{},...state0}),KEY)));
  if(previous)await writeFile(paths.summary,JSON.stringify(previous));
  const printed=[],log=console.log;console.log=(...a)=>printed.push(a.join(' '));
  try{
    const r=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off',...env},argv:[],fetchImpl,mailer,useCache,paths,write});
    console.log=log;
    const text=write?await readFile(paths.summary,'utf8'):'';
    const vault=write?await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY):null;
    return {...r,text,vault,printed:printed.join('\n'),dir};
  }finally{console.log=log;await rm(dir,{recursive:true,force:true})}
}

test('CV-6: catch_all_domains_known counts the catch-all domains seen in the last 90 days; older ones leave the vault',async()=>{
  const {summary,vault}=await cycle({state0:{catch_all_domains:{'old-catchall.example':ago(100),'recent-catchall.example':ago(10)}}});
  assert.equal(summary.capabilities.verifier.catch_all_domains_known,1);
  assert.deepEqual(Object.keys(vault.catch_all_domains),['recent-catchall.example']);
});

// ---- CV-3, CV-7, AEO-2: the send-path inputs reach preverify and the forms stage ----
const VERIFIER={VERIFALIA_USERNAME:'lf-user',VERIFALIA_PASSWORD:'not-a-real-secret'};
const verifyingMailer=(gmail='connected')=>{const calls=[];
  return {calls,mailer:{...quietMailer(),check:async()=>gmail==='connected'?{status:'connected'}:{status:'rejected',error:'login refused'},
    verifierCredits:async()=>25,authorizeRecipient:async p=>{calls.push(p.id);return {ok:false,reason:'no_verified_mailbox',detail:'mailbox_unknown'}}}}};
const readyAt=(id,site,domain)=>({id,site,domain,status:'ready',email:'editor@'+domain,email_source:`https://${domain}/contact/`,page_url:`https://${domain}/guide/`,qv:99,score:80,
  found_at:ago(3),asset_url:`https://${site}/tool/`,history:[]});

test('CV-7 + CV-3: with the send stage blocked (Gmail login refused) preverify buys no proof, and a prospect the send loop could not use is left out',async()=>{
  const {calls,mailer}=verifyingMailer('rejected');
  const {summary,text,printed}=await cycle({env:{...VERIFIER,OUTREACH_MODE:'draft'},mailer,state0:{prospects:{x:readyAt('x','not-our-site.example','unknown-site-pub.example')}}});
  const r=summary.stages.preverify;
  assert.equal(r.ok,true,JSON.stringify(r));
  assert.equal(r.result.send_blocked,true,'sendBlocked reaches preverify');
  assert.equal(r.result.not_sendable,1,'eligible() reaches preverify: a prospect of no site of ours is not verified');
  assert.deepEqual(calls,[],'no inbox is checked');
  assertNoSecrets(JSON.stringify(summary),text,printed);
});

test('CV-7: with Gmail, the sender name and the Sent check in order, preverify is not told the send stage is blocked',async()=>{
  const {mailer}=verifyingMailer('connected');
  const {summary}=await cycle({env:{...VERIFIER,OUTREACH_MODE:'draft'},mailer});
  assert.equal(summary.stages.preverify.ok,true);assert.equal(summary.stages.preverify.result.send_blocked,undefined);
  const {summary:noName}=await cycle({env:{...VERIFIER,OUTREACH_MODE:'draft',SENDER_NAME:''},mailer:verifyingMailer('connected').mailer});
  assert.equal(noName.stages.preverify.result.send_blocked,true,'without SENDER_NAME the outreach stage cannot run');
});

/** Our first site answers 503 on every page its sitemap lists (an outage); everything else is 404. */
const outageWeb=site=>async u=>{u=String(u);const h=new URL(u).hostname.replace(/^www\./,'');
  if(h!==site)return html('',404);
  if(u.endsWith('/robots.txt'))return new Response(`User-agent: *\nSitemap: https://${site}/sitemap.xml\n`,{status:200,headers:{'content-type':'text/plain'}});
  if(u.endsWith('/sitemap.xml'))return new Response(`<?xml version="1.0"?><urlset>${Array.from({length:30},(_,i)=>`<url><loc>https://${site}/page-${i}/</loc></url>`).join('')}</urlset>`,{status:200,headers:{'content-type':'application/xml'}});
  return html('<h1>Service unavailable</h1>',503)};

test('AEO-2: the forms stage gets this cycle\'s failing sites: no contact-form message links to one of our sites in an outage',async()=>{
  const A=OWN[0];
  const form={id:'f',site:A,domain:'form-only-pub.example',status:'contact_form',contact_form:'https://form-only-pub.example/contact/',page_url:'https://form-only-pub.example/guide/',
    qv:99,score:80,found_at:ago(3),asset_url:`https://${A}/tool/`,history:[]};
  const {summary}=await cycle({env:{OUTREACH_MODE:'draft'},fetchImpl:outageWeb(A),state0:{prospects:{f:form}}});
  assert.ok(summary.indexation.sites.find(s=>s.site===A)?.alert,'the outage is detected');
  assert.equal(summary.stages.forms.ok,true,JSON.stringify(summary.stages.forms));
  assert.equal(summary.stages.forms.result.skipped_by?.asset_site_failing,1,JSON.stringify(summary.stages.forms.result));
  assert.equal(summary.stages.forms.result.prepared,0);
});

// ---- GA-1, CC-6, CC-5 / GA-2: one Search Console client per cycle; the summary says whether it works ----
const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
const scopeOf=o=>{try{return JSON.parse(Buffer.from(new URLSearchParams(String(o?.body)).get('assertion').split('.')[1],'base64url')).scope}catch{return ''}};
/** Google, mocked: OAuth (ok, refused or an API switched off), the /sites listing, Search Analytics, URL Inspection, sitemaps. */
export const googleWeb=({token='ok',sites=OWN.slice(0,-1),inspect=200,disabled=false,ga='disabled',sitemaps=null,web=noWeb}={})=>{
  const calls={oauth:{},sites:0,query:0,inspect:0,sitemaps:0,analytics:0};
  const f=async(u,o)=>{u=String(u);const url=new URL(u);
    if(u.startsWith('https://oauth2.googleapis.com/token')){const s=scopeOf(o);calls.oauth[s]=(calls.oauth[s]||0)+1;
      return token==='ok'?json({access_token:TOKEN,expires_in:3600}):json({error:'invalid_grant',error_description:`Invalid JWT Signature for ${CLIENT_EMAIL}`},400)}
    if(url.hostname==='searchconsole.googleapis.com'){
      if(disabled)return json({error:{code:403,status:'PERMISSION_DENIED',message:`API disabled for ${CLIENT_EMAIL}`,details:[{reason:'SERVICE_DISABLED'}]}},403);
      if(url.pathname==='/webmasters/v3/sites'){calls.sites++;return json({siteEntry:sites.map(d=>({siteUrl:'sc-domain:'+d,permissionLevel:'siteRestrictedUser'}))})}
      if(url.pathname.endsWith('/searchAnalytics/query')){calls.query++;const b=JSON.parse(o.body);
        return json({rows:b.dimensions?[{keys:[`https://${decodeURIComponent(url.pathname.split('/')[4]).replace('sc-domain:','')}/`],clicks:3,impressions:40,ctr:.075,position:8}]:[{clicks:3,impressions:40,ctr:.075,position:8}]})}
      if(url.pathname.endsWith('/sitemaps')){calls.sitemaps++;return json({sitemap:sitemaps?sitemaps(decodeURIComponent(url.pathname.split('/')[4]).replace('sc-domain:','')):[]})}
      if(url.pathname==='/v1/urlInspection/index:inspect'){calls.inspect++;
        return inspect===403?json({error:{code:403,status:'PERMISSION_DENIED',message:`User ${CLIENT_EMAIL} does not own this site`}},403):json({inspectionResult:{indexStatusResult:{verdict:'PASS',coverageState:'Submitted and indexed'}}})}
    }
    if(/^analytics(admin|data)\.googleapis\.com$/.test(url.hostname)){calls.analytics++;
      if(ga!=='ok')return json({error:{code:403,status:'PERMISSION_DENIED',details:[{reason:'SERVICE_DISABLED'}]}},403);
      if(url.pathname.endsWith('/accountSummaries'))return json({accountSummaries:[{propertySummaries:[{property:'properties/987654321'}]}]});
      if(url.pathname.endsWith('/dataStreams'))return json({dataStreams:[{webStreamData:{defaultUri:`https://www.${OWN[0]}`}},{androidAppStreamData:{}}]});
      if(url.pathname.endsWith(':runReport')){const b=JSON.parse(o.body),dims=b.dimensions.map(d=>d.name),mets=b.metrics.map(m=>m.name);
        if(dims[0]!=='landingPage')return json({rows:[]});
        const r=[['/tool/','Organic Search',[120,80,6,4321.5]],['/guide/','Referral',[30,20,1,99]]];
        return json({dimensionHeaders:dims.map(name=>({name})),metricHeaders:mets.map(name=>({name})),rowCount:2,
          rows:r.map(([p,c,m])=>({dimensionValues:[{value:p},{value:c}],metricValues:mets.map((_,i)=>({value:String(m[i])}))}))})}
      return json({},404)}
    return web(u,o)};
  return {calls,fetchImpl:f};
};
const WM='https://www.googleapis.com/auth/webmasters.readonly';
const row=(s,key)=>s.setup.find(r=>r.key===key);

test('GA-1 + CC-5: one token and one /sites listing serve demand, the index monitor and search performance; sites without access are named',async()=>{
  const g=googleWeb();
  const {summary,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:g.fetchImpl});
  assert.equal(g.calls.oauth[WM],1,JSON.stringify(g.calls));assert.equal(g.calls.sites,1);
  assert.ok(summary.stages.demand.result.gsc_pages>0,'demand read Search Console through the shared client');
  assert.equal(summary.stages.index_monitor.ok,true);assert.equal(summary.stages.search_performance.ok,true);
  assert.deepEqual(summary.capabilities.search_console,{key:true,auth:'service_account',connected:true,properties:OWN.length-1,sites_without_access:[OWN.at(-1)],error:null});
  assert.equal(summary.capabilities.gsc,true,'the old key flag stays');
  assert.equal(summary.capabilities.connections.search_console.status,'connected');
  assert.equal(row(summary,'GSC_SERVICE_ACCOUNT_JSON').done,true);assert.match(row(summary,'GSC_SERVICE_ACCOUNT_JSON').unlocks,new RegExp(`${OWN.length-1} of ${OWN.length} properties`));
  assert.ok(summary.attention.some(a=>a.code==='gsc_no_access'&&a.message.includes(OWN.at(-1))));
  assertNoSecrets(JSON.stringify(summary),text,printed);
});
test('CC-5 / GA-2: a refused key is reported as refused (setup not done, stages say why, an action alert), and nothing else asks Google',async()=>{
  const g=googleWeb({token:'refused'});
  const {summary,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:g.fetchImpl});
  assert.equal(g.calls.oauth[WM],1,'a refused key is not tried again in the same cycle');assert.equal(g.calls.sites+g.calls.query+g.calls.inspect,0);
  assert.deepEqual(summary.capabilities.search_console,{key:true,auth:'service_account',connected:false,properties:0,sites_without_access:[],error:'oauth_rejected'});
  assert.equal(summary.capabilities.connections.search_console.status,'rejected');assert.equal(summary.stages.connections.ok,true,'an optional key does not fail the connections stage');
  assert.equal(row(summary,'GSC_SERVICE_ACCOUNT_JSON').done,false);assert.match(row(summary,'GSC_SERVICE_ACCOUNT_JSON').unlocks,/oauth_rejected/);
  assert.match(summary.stages.index_monitor.skipped,/refused the key \(oauth_rejected\)/);assert.match(summary.stages.search_performance.skipped,/oauth_rejected/);
  assert.equal(summary.stages.demand.result.gsc_pages,0);
  assert.deepEqual(summary.attention.filter(a=>a.code.startsWith('gsc_')).map(a=>a.code),['gsc_rejected']);
  assertNoSecrets(JSON.stringify(summary),text,printed);
});
test('CC-5 / GA-2: the API switched off in the key\'s project and URL Inspection refused are told apart; no key is "not set"',async()=>{
  const off=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:googleWeb({disabled:true}).fetchImpl});
  assert.equal(off.summary.capabilities.search_console.error,'api_disabled');assert.ok(off.summary.attention.some(a=>a.code==='gsc_api_disabled'));
  assert.match(off.summary.stages.index_monitor.skipped,/API is not enabled/);
  const denied=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:googleWeb({sites:OWN,inspect:403}).fetchImpl});
  const s=denied.summary.capabilities.search_console;assert.equal(s.connected,true);assert.deepEqual(s.sites_without_access,[]);assert.ok(s.denied>0,JSON.stringify(s));
  assert.match(denied.summary.attention.find(a=>a.code==='gsc_no_access').fix,/Full/);
  assertNoSecrets(JSON.stringify(denied.summary),denied.text,denied.printed);
  const none=await cycle({});
  assert.deepEqual(none.summary.capabilities.search_console,{key:false,auth:null,connected:false,properties:0,sites_without_access:[],error:null});
  assert.equal(none.summary.capabilities.connections.search_console.status,'missing');
  assert.match(none.summary.stages.index_monitor.skipped,/not set \(GSC_SERVICE_ACCOUNT_JSON\)/);
  assert.ok(!none.summary.attention.some(a=>/^gsc_|^bing_/.test(a.code)),'optional and not set: no alert');
});
test('CC-5: Bing status comes from the quota reads: sites Bing does not know are named; connected only when it is',async()=>{
  const today=new Date().toISOString().slice(0,10),[A,B]=OWN;
  const bing={submitted:{},days:Object.fromEntries(OWN.map(d=>[d,today])),verified:Object.fromEntries(OWN.filter(d=>d!==B).map(d=>[d,today])),errors:{[B]:{error:'HTTP 400 InvalidApiKey',at:ago(0),stage:'quota'}}};
  const {summary,text,printed}=await cycle({env:{BING_WEBMASTER_API_KEY:'bing-key-secret-1'},state0:{bing}});
  assert.deepEqual(summary.capabilities.bing,{key:true,status:'partial',sites_ok:OWN.length-1,missing:[B]});
  assert.equal(summary.capabilities.connections.bing.status,'partial');
  assert.equal(row(summary,'BING_WEBMASTER_API_KEY').done,true);assert.match(row(summary,'BING_WEBMASTER_API_KEY').unlocks,new RegExp(`${OWN.length-1} of ${OWN.length} sites`));
  assert.ok(summary.attention.some(a=>a.code==='bing_site_missing'&&a.level==='warn'&&a.message.includes(B)));
  assert.doesNotMatch(text+printed,/bing-key-secret-1/);assertNoSecrets(JSON.stringify(summary));
  // A fresh key that Bing answers with 404 for every site (here: everything is 404) is refused, not connected.
  const fresh=await cycle({env:{BING_WEBMASTER_API_KEY:'bing-key-secret-1'}});
  assert.equal(fresh.summary.capabilities.bing.status,'rejected');assert.equal(row(fresh.summary,'BING_WEBMASTER_API_KEY').done,false);
  assert.equal(fresh.summary.attention.find(a=>a.code==='bing_site_missing')?.level,'action');
  assert.doesNotMatch(fresh.text+fresh.printed,/bing-key-secret-1/);
  // A vault this cycle cannot open holds no quota reads: the key is only 'unchecked'.
  const locked=await cycle({env:{BING_WEBMASTER_API_KEY:'k',LINKFORGE_DATA_KEY:'wrong-key-'.repeat(4)},state0:{bing}});
  assert.equal(locked.summary.capabilities.vault,false);assert.equal(locked.summary.capabilities.bing.status,'unchecked');assert.equal(row(locked.summary,'BING_WEBMASTER_API_KEY').done,false);
});

test('CC-9: the sitemap check runs on the shared client and publishes counts and our own sitemap URLs only',async()=>{
  const A=OWN[0],g=googleWeb({sites:OWN,sitemaps:d=>d===A?[{path:`https://${d}/sitemap.xml`,errors:'2',warnings:'1',isPending:false,lastDownloaded:ago(3.5)}]:[]});
  const {summary,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:g.fetchImpl});
  assert.equal(summary.stages.gsc_sitemaps.ok,true,JSON.stringify(summary.stages.gsc_sitemaps));
  const sm=summary.gsc_sitemaps;assert.equal(sm.day,new Date().toISOString().slice(0,10));assert.equal(sm.sites.length,OWN.length);
  const a=sm.sites.find(x=>x.site===A);assert.equal(a.submitted,1);assert.equal(a.errors,2);assert.equal(a.warnings,1);assert.equal(a.oldest_download_days,3);
  assert.equal(a.sitemaps,undefined,'the per-sitemap list stays out of the summary');
  for(const x of sm.sites)for(const u of x.not_submitted||[])assert.equal(new URL(u).hostname.replace(/^www\./,''),x.site,'only our own sitemap URLs');
  assert.equal(summary.stages.gsc_sitemaps.result.sites,OWN.length);
  assert.equal(g.calls.oauth[WM],1,'the same token');assert.equal(g.calls.sites,1);
  assertNoSecrets(JSON.stringify(summary),text,printed);
  const none=await cycle({});assert.match(none.summary.stages.gsc_sitemaps.skipped,/not set/);assert.equal(none.summary.gsc_sitemaps,null);
});
test('GA-3: Google Analytics is read once a day into the vault; the summary gets counts per site, never revenue or the property id',async()=>{
  const g=googleWeb({sites:OWN,ga:'ok'});
  const {summary,vault,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:g.fetchImpl});
  assert.equal(summary.stages.analytics.ok,true,JSON.stringify(summary.stages.analytics));
  assert.equal(vault.ga4.by_site[OWN[0]].revenue_28d,4420.5,'revenue is kept in the vault');
  const a=summary.analytics.find(x=>x.site===OWN[0]);assert.equal(a.tracking,true);assert.equal(a.sessions_28d,150);assert.equal(a.organic_sessions_28d,120);
  assert.equal(summary.analytics.find(x=>x.site===OWN[1]).tracking,false);
  assert.deepEqual(summary.capabilities.analytics,{key:true,connected:true,sites_tracking:1,sites_with_property:1,error:null});
  assert.match(row(summary,'GSC_SERVICE_ACCOUNT_JSON').unlocks,/Google Analytics: 1 site tracked/);
  const day=summary.history.at(-1);assert.equal(day.ga4_sessions_28d,150);assert.equal(day.ga4_key_events_28d,7);assert.equal(day.first_pitches_with_offer,undefined,'no exchange-offer count in the daily history (exchanges retired)');
  const pub=JSON.stringify(summary)+text+printed;
  assert.doesNotMatch(pub,/revenue_28d|4420|4321|987654321|properties\//,'no revenue and no property id in public outputs');
  assert.ok(g.calls.oauth['https://www.googleapis.com/auth/analytics.readonly']===1,'its own token, once');
  assertNoSecrets(JSON.stringify(summary),text,printed);
  // The Analytics APIs switched off: a code, the stage does not fail, Search Console is unaffected and nothing reads "connected".
  const off=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:googleWeb({sites:OWN}).fetchImpl});
  assert.equal(off.summary.stages.analytics.ok,true);assert.equal(off.summary.capabilities.analytics.connected,false);assert.equal(off.summary.capabilities.analytics.error,'api_disabled');
  assert.equal(off.summary.capabilities.search_console.connected,true);
  assert.match(row(off.summary,'GSC_SERVICE_ACCOUNT_JSON').unlocks,/Google Analytics not connected \(api_disabled\)/);
  // No key, a refused key or a locked vault: the stage is skipped and asks Google nothing.
  const refused=googleWeb({token:'refused',ga:'ok'});const r=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:refused.fetchImpl});
  assert.match(r.summary.stages.analytics.skipped,/oauth_rejected/);assert.equal(refused.calls.analytics,0);assert.equal(r.summary.capabilities.analytics.connected,false);
  const none=await cycle({});assert.match(none.summary.stages.analytics.skipped,/not set/);assert.equal(none.summary.analytics,null);
  assert.deepEqual(none.summary.capabilities.analytics,{key:false,connected:false,sites_tracking:0,sites_with_property:0,error:null});
});

// ---- BL-5, BL-6, BL-10, BL-7: the backlink ledger is seeded, re-checked within the cycle's deadline, counted, and alerts ----
const linkPage=href=>html(`<html><head><title>Guide</title></head><body><main><article><h1>Guide</h1><p>${'Useful words about the topic. '.repeat(40)}<a href="${href}">our tool</a></p></article></main></body></html>`);
const noLinkPage=()=>html(`<html><head><title>Guide</title></head><body><main><article><h1>Guide</h1><p>${'Useful words about the topic. '.repeat(40)}</p></article></main></body></html>`);
const lentry=(src,target,extra={})=>({source_url:src,source_domain:new URL(src).hostname,target_url:target,site:new URL(target).hostname.replace(/^www\./,''),anchor:'ledger secret anchor',rel:'follow',
  nofollow:false,sponsored:false,ugc:false,placement:'content',origin:'outreach',prospect_id:null,first_seen:ago(90),last_seen:ago(20),last_checked:ago(20),checks:2,http_status:200,final_url:src,canonical:null,
  canonical_matches:null,noindex:false,page_nofollow:false,state:'live',missing_since:null,lost_at:null,lost_reason:null,recovered_at:null,etag:null,last_modified:null,next_check:ago(1),fail_streak:0,changes:[],...extra});
test('BL-5/6/10/7: seeded from prospects, re-checked (bounded), targets checked, lost links counted and alerted, nothing of it public',async()=>{
  const [A,B]=OWN,key=(s,t)=>`${s}|${t}`;
  const keep='https://keep-secret-pub.example/guide',gone='https://gone-secret-pub.example/guide',old='https://ancient-secret-pub.example/x',won='https://won-secret-pub.example/post';
  const L={[key(keep,`https://${A}/tool`)]:lentry(keep,`https://${A}/tool`),
    [key(gone,`https://${A}/tool`)]:lentry(gone,`https://${A}/tool`,{state:'missing',missing_since:ago(5),last_checked:ago(5),next_check:ago(2)}),
    [key(old,`https://${B}`)]:lentry(old,`https://${B}`,{state:'lost',lost_at:ago(500),lost_reason:'page_gone',next_check:null})};
  const prospects={w:{id:'w',site:B,domain:'won-secret-pub.example',status:'won',page_url:won,found_at:ago(40),next_link_check:ago(-10),
    won:{target:`https://${B}/guide/`,anchor:'won secret anchor',rel:'follow',found_at:ago(30),checked_at:ago(1)},history:[{type:'initial',at:ago(40),mode:'send'},{type:'won',at:ago(30)}]}};
  const reads=[];
  const fetchImpl=async u=>{u=String(u);reads.push(u);
    if(u.startsWith(keep))return linkPage(`https://${A}/tool/`);if(u.startsWith(gone))return noLinkPage();if(u.startsWith(won))return linkPage(`https://${B}/guide/`);
    if(u===`https://${A}/tool`||u===`https://${A}/tool/`)return html('<html><head><title>Tool</title></head><body>ok</body></html>');
    if(u.startsWith(`https://${B}/guide`))return html('',404);
    return html('',404)};
  const {summary,vault,text,printed}=await cycle({fetchImpl,state0:{backlinks:L,prospects}});
  const st=summary.stages.backlink_recheck;assert.equal(st.ok,true,JSON.stringify(st));
  assert.ok(st.result.fetched>=2&&st.result.fetched<=30,JSON.stringify(st.result));assert.equal(st.result.lost,1,'the second miss 5 days on makes it lost');
  assert.ok(vault.migrations?.backlink_ledger_v1,'the seed migration is recorded');
  const seeded=Object.values(vault.backlinks).find(e=>e.source_url.startsWith('https://won-secret-pub.example'));assert.ok(seeded,'the won prospect is in the ledger');
  assert.equal(Object.values(vault.backlinks).some(e=>e.source_url===old),false,'a link lost 500 days ago is pruned');
  assert.equal(vault.backlinks[key(gone,`https://${A}/tool`)].lost_reason,'link_removed');
  assert.equal(st.result.target_issues,1,'the won link points to a page of ours that answers 404');
  const b=summary.backlinks;assert.equal(b.lost_30d,1);assert.equal(b.broken_targets,1);assert.ok(b.live>=2);assert.ok(Number.isInteger(b.referring_domains_live));
  const lostAlert=summary.attention.find(a=>a.code==='backlinks_lost');assert.equal(lostAlert?.level,'warn');assert.match(lostAlert.message,/1 backlink lost in the last 7 days \(1 link removed\)/);
  assert.equal(summary.signals?.backlinks,undefined,'the alert inputs are not a public field of their own');
  const pub=JSON.stringify(summary)+text+printed;
  assert.doesNotMatch(pub,/secret-pub|secret anchor/,'no publisher, page or anchor in public or in the log');
  assertNoSecrets(JSON.stringify(summary),text,printed);
  // Bounded: a cycle already past its deadline reads nothing more.
  assert.ok(reads.filter(u=>/secret-pub/.test(u)).length<=31);
});
test('BL-6: the re-check never runs with a locked vault, and an old vault without a ledger publishes the old counts',async()=>{
  const locked=await cycle({env:{LINKFORGE_DATA_KEY:'wrong-key-'.repeat(4)}});
  assert.equal(locked.summary.stages.backlink_recheck.ok,null);
  const plain=await cycle({});
  assert.equal(plain.summary.stages.backlink_recheck.ok,true);assert.equal(plain.summary.stages.backlink_recheck.result.fetched,0);
  assert.deepEqual(Object.keys(plain.summary.backlinks).sort(),['already_linking','by_site','lost','missing','monitored','won']);
  assert.equal(plain.vault.backlinks,undefined,'nothing is written to a vault with nothing to record');
});

// ---- W2-C: GA-4 link impact, AEO-6 / REV-1 per-site counts and revenue paths, robots access ----
test('GA-4: link impact is measured on the shared Search Console client (and GA4 when connected); the summary gets counts only',async()=>{
  const [A]=OWN,g=googleWeb({sites:OWN,ga:'ok'});
  const prospects={w:{id:'w',site:A,domain:'impact-secret-pub.example',status:'won',page_url:'https://impact-secret-pub.example/post',found_at:ago(90),next_link_check:ago(-10),
    won:{target:`https://${A}/tool/`,anchor:'impact secret anchor',rel:'follow',found_at:ago(60),checked_at:ago(1)},history:[{type:'initial',at:ago(90),mode:'send'},{type:'won',at:ago(60)}]}};
  const {summary,vault,text,printed}=await cycle({env:{GSC_SERVICE_ACCOUNT_JSON:GSC_KEY},fetchImpl:g.fetchImpl,state0:{prospects}});
  const st=summary.stages.link_impact;assert.equal(st.ok,true,JSON.stringify(st));assert.equal(st.result.links,1);
  assert.ok(['observed','pending','no_data'].includes(vault.prospects.w.link_impact?.kind),JSON.stringify(vault.prospects.w.link_impact));
  const li=summary.link_impact;assert.equal(li.links,1);assert.equal(li.won,1);assert.equal(li.basis,'observed');assert.match(li.note,/not proof/);
  assert.doesNotMatch(JSON.stringify(li),/https?:|impact-secret|anchor/);
  assert.equal(g.calls.oauth[WM],1,'the same Search Console token');
  assert.doesNotMatch(JSON.stringify(summary)+text+printed,/impact-secret/);assertNoSecrets(JSON.stringify(summary),text,printed);
  const none=await cycle({state0:{prospects}});
  assert.equal(none.summary.stages.link_impact.ok,true);assert.equal(none.vault.prospects.w.link_impact.reason,'search_console_not_connected');
  const locked=await cycle({env:{LINKFORGE_DATA_KEY:'wrong-key-'.repeat(4)},previous:{generated_at:ago(1),link_impact:{links:3,basis:'observed'}}});
  assert.equal(locked.summary.stages.link_impact.ok,null);assert.deepEqual(locked.summary.link_impact,{links:3,basis:'observed'},'an older summary\'s counts are kept with a locked vault');
});
test('AEO-6 / REV-1 / AEO-7: per-site readiness and monetization counts, demand basis and revenue paths are published; an old summary still loads',async()=>{
  const {summary}=await cycle({previous:{generated_at:ago(1),revenue_paths:[{site:OWN[0],from:`https://${OWN[0]}/a`,to:`https://${OWN[0]}/b`}],stages:{rank:{result:{page_signals:[{site:OWN[0],pages:3}]}}}}});
  const r=summary.stages.rank.result;assert.ok(r.demand_basis&&typeof r.demand_basis==='object');assert.ok(Array.isArray(r.page_signals));
  assert.ok(Array.isArray(summary.revenue_paths));assert.ok(summary.revenue_paths.length<=100);
  for(const p of summary.revenue_paths)for(const u of [p.from,p.to])assert.ok(OWN.includes(new URL(u).hostname.replace(/^www\./,'')),'revenue paths name our own pages only');
});

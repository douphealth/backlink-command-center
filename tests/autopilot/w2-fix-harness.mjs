// Whole-cycle harness for the wave-2 review fix tests (fix-w2-*.test.mjs): the vault sealed with a test key in a temporary folder,
// Google and the web mocked, a mailer that never sends. No network.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {SITES} from '../../functions/_lib/sites.js';

export const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),KEY='v8-wiring-test-key-'.repeat(2);
export const OWN=SITES.map(s=>s.domain);
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const PEM=privateKey.export({type:'pkcs8',format:'pem'});
const CLIENT_EMAIL='lf-robot-42@secret-project-77.iam.gserviceaccount.com',TOKEN='ya29.secret-token-value';
export const GSC_KEY=JSON.stringify({type:'service_account',client_email:CLIENT_EMAIL,private_key:PEM,private_key_id:'key-id-secret-123'});
export const html=(body,status=200)=>new Response(body,{status,headers:{'content-type':'text/html'}});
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

// ---- GA-1, CC-6, CC-5 / GA-2: one Search Console client per cycle; the summary says whether it works ----
export const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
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

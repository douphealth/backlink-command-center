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

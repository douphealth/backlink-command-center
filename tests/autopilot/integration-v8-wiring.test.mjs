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

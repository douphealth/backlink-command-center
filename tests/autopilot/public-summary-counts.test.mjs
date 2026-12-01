// SEC-1 (owner's rule: the public summary carries counts only). A whole cycle with won and already-linking backlinks in the
// vault publishes how many there are, in all and per site of ours, and never the publisher, its page, title, anchor or target.
// The summary names no host other than our own 21 domains (plus the providers the engine names in its own fix texts).
// No network: fetch and Gmail are injected; the vault is sealed with a test key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutopilot,backlinkCounts} from '../../scripts/autopilot/run.mjs';
import {sealJson} from '../../scripts/autopilot/vault.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),KEY='public-counts-test-key-'.repeat(2);
const OWN=SITES.map(s=>s.domain);
// Providers the engine names in its own fix texts and setup rows (never prospect data).
const SERVICE_HOSTS=['dataforseo.com','verifalia.com','google.com','brave.com','hunter.io','github.com','bing.com','groq.com','anthropic.com','cloudflare.com','pages.dev'];
const TLD='com|org|net|io|co|uk|de|fr|es|it|nl|se|info|blog|example|app|dev|shop|site|me|us|ai|tools|store|online|xyz|eu|ca|au|in|nz|biz|news|media|page|life|club';
/** Every host the text names, from URLs and from bare domain names. */
function hostsIn(text){
  const out=new Set();
  for(const m of String(text).matchAll(/\bhttps?:\/\/([^\/\s"'<>\\)?#]+)/gi))out.add(m[1].toLowerCase().replace(/:\d+$/,''));
  for(const m of String(text).matchAll(new RegExp(`(?<![a-z0-9._%+-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLD}))(?![a-z0-9-])`,'gi')))out.add(m[1].toLowerCase());
  return [...out].map(h=>h.replace(/^www\./,''));
}
const allowed=h=>[...OWN,...SERVICE_HOSTS].some(d=>h===d||h.endsWith('.'+d));
const foreignHosts=text=>hostsIn(text).filter(h=>!allowed(h));

test('the host scan finds publishers in URLs and as bare names, and lets our own sites and their subdomains through',()=>{
  const A=OWN[0];
  assert.deepEqual(foreignHosts(JSON.stringify({a:`https://${A}/x`,b:`https://blog.${A}/y`,c:'Top up at app.dataforseo.com'})),[]);
  assert.deepEqual(foreignHosts(JSON.stringify({publisher:'sitelike.org',page_url:'https://m.blog.naver.com/abc'})).sort(),['m.blog.naver.com','sitelike.org']);
  assert.deepEqual(foreignHosts('see vault.json and run.mjs for 0.5 USD'),[],'file names and amounts are not hosts');
});

test('backlink counts: won and already linking, in all and per site of ours, nothing else',()=>{
  const A=OWN[0],B=OWN[1];
  const c=backlinkCounts({prospects:{a:{site:A,status:'won',domain:'x.example'},b:{site:A,status:'already_linked'},c:{site:B,status:'already_linked'},d:{site:B,status:'sent'},e:{site:'elsewhere.example',status:'won'},f:null}},SITES);
  assert.deepEqual(c,{won:2,already_linking:2,by_site:{[A]:{won:1,already_linking:1},[B]:{won:0,already_linking:1}}});
  assert.deepEqual(backlinkCounts({},SITES),{won:0,already_linking:0,by_site:{}});
});

test('a whole cycle publishes backlink counts only: no publisher, page, title, anchor or target, and no host but our own',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-public-counts-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const A=OWN[0],B=OWN[1],later=new Date(Date.now()+30*DAY).toISOString();
  const base=(id,site,domain,extra)=>({id,site,domain,page_url:`https://${domain}/secret-guide/`,title:`Secret guide title of ${domain}`,qv:QUALIFY_VERSION,score:70,found_at:ago(20),
    asset_url:`https://${site}/tool/`,asset_title:'Our tool',next_link_check:later,...extra});
  const state0={v:1,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{},domains:{},prospects:{
    w1:base('w1',A,'wonpub-secret.example',{status:'won',email:'ed@wonpub-secret.example',history:[{type:'initial',at:ago(10),to:'ed@wonpub-secret.example',mode:'send'}],
      won:{target:`https://${A}/tool/`,anchor:'Secret anchor words',rel:'follow',found_at:ago(2),checked_at:ago(1)}}),
    e1:base('e1',B,'existpub-secret.org',{status:'already_linked',existing_link:{url:`https://${B}/`,anchor:'Existing secret anchor',rel:'nofollow'}}),
    e2:base('e2',B,'m.blog.secretnaver.com',{status:'already_linked',existing_link:{url:`https://${B}/guide/`,anchor:'',rel:'ugc'}}),
    s1:base('s1',A,'negotiating-secret.net',{status:'sent',email:'me@negotiating-secret.net',history:[{type:'initial',at:ago(3),to:'me@negotiating-secret.net',mode:'send'}]})}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  // An older summary on disk still carries the list: nothing of it may survive into the new one.
  await writeFile(paths.summary,JSON.stringify({generated_at:ago(1),wins:[{site:A,publisher:'sitelike.org',page_url:'https://www.sitelike.org/similar/x',title:'old',anchor:'old'}]}));
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('nothing is sent in this test')},draft:async()=>{},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const web=async()=>new Response('',{status:404,headers:{'content-type':'text/html'}});
  try{
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off'},argv:[],fetchImpl:web,mailer,useCache:false,paths});
    assert.equal(summary.wins,undefined,'no list of links in public');
    assert.deepEqual(summary.backlinks,{won:1,already_linking:2,by_site:{[A]:{won:1,already_linking:0},[B]:{won:0,already_linking:2}}});
    assert.equal(summary.funnel.won,1);
    const text=await readFile(paths.summary,'utf8');
    for(const t of [JSON.stringify(summary),text]){
      assert.doesNotMatch(t,/secret|sitelike/i,'no publisher, page, title or anchor');
      assert.doesNotMatch(t,/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,'no address');
      assert.deepEqual(foreignHosts(t),[],'no host other than our own sites');
    }
  }finally{await rm(dir,{recursive:true,force:true})}
});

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
  assert.deepEqual(c,{won:2,already_linking:2,by_site:{[A]:{won:1,already_linking:1},[B]:{won:0,already_linking:1}},lost:0,missing:0,monitored:0});
  assert.deepEqual(backlinkCounts({},SITES),{won:0,already_linking:0,by_site:{},lost:0,missing:0,monitored:0});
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
    // v8 BL-7: the three links are seeded into the ledger, so its counts join (our pages answer 404 here: 3 broken targets).
    assert.deepEqual(summary.backlinks,{won:1,already_linking:2,by_site:{[A]:{won:1,already_linking:0,live:1,lost:0},[B]:{won:0,already_linking:2,live:2,lost:0}},lost:0,missing:0,monitored:0,
      live:3,live_follow:1,live_nofollow:2,referring_domains_live:3,lost_30d:0,recovered_30d:0,degraded:0,degraded_by_flag:{noindexed:0,canonicalized:0,rel_degraded:0,moved_to_boilerplate:0,target_changed:0},degraded_domains:0,canonical_consolidated:0,broken_target_pages:3,redirected_target_pages:0,unverifiable:0,verified_14d:0,broken_targets:3,redirected_targets:0});
    assert.equal(summary.funnel.won,1);
    // GA-4 (W2-C): link impact is counts only, with no publisher host, page or target.
    assert.equal(summary.link_impact.links,3);assert.doesNotMatch(JSON.stringify(summary.link_impact),/https?:|secret|\.example|\.org|\.net/);
    const text=await readFile(paths.summary,'utf8');
    for(const t of [JSON.stringify(summary),text]){
      assert.doesNotMatch(t,/secret|sitelike/i,'no publisher, page, title or anchor');
      assert.doesNotMatch(t,/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,'no address');
      assert.deepEqual(foreignHosts(t),[],'no host other than our own sites');
    }
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('R4P-1: a cycle that mines competitor link profiles logs counts only, and never mines a publisher we pitched',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-public-linkgap-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const PUB='janes-secret-garden-blog.example',RIVAL='rival-hidden-host.example',SITE=SITES.find(s=>(s.competitors||[]).length)?.domain||OWN[0];
  // Every configured competitor was mined recently, so the automatic targets come next: a publisher we pitched (never a
  // target) and a host that keeps ranking for our queries (mined, but never named in public).
  const linkgap={};for(const s of SITES)for(const t of s.competitors||[])linkgap[`${s.domain}|${t}`]={at:new Date().toISOString(),offset:10,total:10};
  const state0={v:1,created_at:ago(60),migrations:{linkgap_filter_v2:ago(5)},suppression:{},queries:{},ledger:[],contacted:{[PUB]:ago(3)},domains:{},linkgap,
    serp_hosts:{[SITE]:{[PUB]:3,[RIVAL]:2}},
    prospects:{p1:{id:'p1',site:SITE,domain:PUB,page_url:`https://${PUB}/guide/`,status:'sent',email:'jane@'+PUB,history:[{type:'initial',at:ago(3),to:'jane@'+PUB,mode:'send'}]}}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  const mined=[];
  const fetchImpl=async(url,o={})=>{const u=String(url);
    if(u.startsWith('https://api.dataforseo.com/')){
      const body=u.includes('user_data')?{status_code:20000,tasks:[{status_code:20000,result:[{money:{balance:50}}]}]}:{status_code:20000,cost:0.02,tasks:[{status_code:20000,result:[{total_count:0,items:[]}]}]};
      if(u.includes('backlinks'))mined.push(String(o.body||''));
      return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})}
    return new Response('',{status:404,headers:{'content-type':'text/html'}})};
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('nothing is sent in this test')},draft:async()=>{},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const printed=[],log=console.log;console.log=(...a)=>printed.push(a.join(' '));
  try{
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off',DATAFORSEO_LOGIN:'mock',DATAFORSEO_PASSWORD:'mock'},argv:[],fetchImpl,mailer,useCache:false,paths});
    console.log=log;
    assert.ok(summary.log.some(l=>/link gap: 1 competitor link profile mined/.test(l)),'the automatic target was mined');
    assert.ok(mined.some(b=>b.includes(RIVAL)),'the ranking host is mined');assert.ok(!mined.some(b=>b.includes(PUB)),'a publisher we pitched is never a link-gap target');
    const text=await readFile(paths.summary,'utf8');
    for(const t of [JSON.stringify(summary),text,printed.join('\n')]){
      assert.doesNotMatch(t,/janes-secret|rival-hidden/i,'no publisher or competitor host in public');
      assert.deepEqual(foreignHosts(t),[],'no host other than our own sites');
    }
  }finally{console.log=log;await rm(dir,{recursive:true,force:true})}
});

// ---- v8 BL-7: with the backlink ledger in the vault, the public counts grow; still counts only ----
const ledgerEntry=(src,target,extra={})=>({source_url:src,source_domain:new URL(src).hostname,target_url:target,site:new URL(target).hostname.replace(/^www\./,''),anchor:'Secret ledger anchor',rel:'follow',
  nofollow:false,sponsored:false,ugc:false,placement:'content',origin:'outreach',prospect_id:null,first_seen:ago(60),last_seen:ago(2),last_checked:ago(2),checks:3,state:'live',fail_streak:0,changes:[],...extra});
test('BL-7: backlinkCounts keeps won, already_linking and by_site, credits the site a link points to, and adds the ledger counts',()=>{
  const [A,B,C]=OWN;
  const prospects={a:{site:A,status:'won',won:{target:`https://www.${B}/tool/`,page_url:'https://pub-secret.example/x'}},b:{site:A,status:'already_linked',existing_link:{url:`https://${A}/`}},c:{site:B,status:'won',won:{target:'https://not-ours.example/'}}};
  const L={1:ledgerEntry('https://pub-secret.example/x',`https://${B}/tool/`),2:ledgerEntry('https://pub-secret.example/y',`https://${A}/`,{rel:'nofollow',nofollow:true,origin:'existing'}),
    3:ledgerEntry('https://other-secret.example/z',`https://${A}/a`,{rel:'sponsored',sponsored:true,last_checked:ago(30),flags:['rel_degraded'],target_issue:'not_found'}),
    4:ledgerEntry('https://gone-secret.example/p',`https://${C}/`,{state:'lost',lost_at:ago(3),lost_reason:'page_gone'}),5:ledgerEntry('https://old-secret.example/p',`https://${C}/`,{state:'lost',lost_at:ago(40),lost_reason:'link_removed'}),
    6:ledgerEntry('https://back-secret.example/p',`https://${C}/`,{recovered_at:ago(5)}),7:ledgerEntry('https://miss-secret.example/p',`https://${C}/`,{state:'missing',missing_since:ago(1)}),
    8:ledgerEntry('https://wall-secret.example/p',`https://${C}/`,{state:'unverifiable',fail_streak:3})};
  const c=backlinkCounts({prospects,backlinks:L},SITES);
  assert.equal(c.won,2);assert.equal(c.already_linking,1);
  assert.deepEqual(c.by_site[B],{won:2,already_linking:0,live:1,lost:0},'the link to B is credited to B, not to A that pitched it (and one to no site of ours, to the pitched B)');
  assert.deepEqual(c.by_site[A],{won:0,already_linking:1,live:2,lost:0});assert.deepEqual(c.by_site[C],{won:0,already_linking:0,live:1,lost:2});
  const {won,already_linking,by_site,degraded_by_flag,...rest}=c;
  assert.deepEqual(degraded_by_flag,{noindexed:0,canonicalized:0,rel_degraded:1,moved_to_boilerplate:0,target_changed:0},'each degraded cause is counted apart');
  assert.deepEqual(rest,{lost:0,missing:0,monitored:0,live:4,live_follow:2,live_nofollow:2,referring_domains_live:3,lost_30d:1,recovered_30d:1,degraded:1,degraded_domains:1,canonical_consolidated:0,broken_target_pages:1,redirected_target_pages:0,unverifiable:1,verified_14d:3,broken_targets:1,redirected_targets:0});
  for(const v of Object.values(rest))assert.ok(Number.isInteger(v)&&v>=0);
  const t=JSON.stringify(c);assert.doesNotMatch(t,/secret|https?:|anchor|exchange|outreach|existing|@/);assert.deepEqual(foreignHosts(t),[]);
  // Without a ledger (an older vault): exactly the old shape.
  assert.deepEqual(backlinkCounts({prospects:{a:{site:A,status:'won'}}},SITES),{won:1,already_linking:0,by_site:{[A]:{won:1,already_linking:0}},lost:0,missing:0,monitored:0});
});

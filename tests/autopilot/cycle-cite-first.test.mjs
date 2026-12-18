// Give first, end to end through two real cycles (crawl, partner index, cite_first, readiness, recipient proof, send), with only
// the web, Gmail and the vault folder stood in. Cycle 1: a related article on another of our sites is chosen, the owner is told
// to cite the publisher there, and the pitch waits. The owner adds the link. Cycle 2: the link is verified on our page and the
// pitch goes out opening with it, with nothing offered in return.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
const {runAutopilot}=await import('../../scripts/autopilot/run.mjs');const {sealJson,open}=await import('../../scripts/autopilot/vault.mjs');
const {QUALIFY_VERSION}=await import('../../scripts/autopilot/prospect.mjs');const {SITES}=await import('../../functions/_lib/sites.js');
const KEY='cycle-cite-key-'.repeat(3),DAY=864e5,iso=ms=>new Date(ms).toISOString(),SITE=SITES[0].domain,ASSET=`https://${SITE}/shoe-finder/`;
const C=SITES[1].domain,ARTICLE=`https://${C}/running-shoes-for-new-runners/`,THEIRS='https://pubone.example/running-shoes-for-beginners/';
const resp=(b,{status=200,type='text/html; charset=utf-8'}={})=>new Response(typeof b==='string'?b:JSON.stringify(b),{status,headers:{'content-type':type}});
const para=['Choosing running shoes for new runners starts with cushioning and fit, not with the brand.','Road running shoes trade grip for cushioning; trail shoes do the opposite.',
  'New runners should rotate running shoes and replace them every few hundred miles.','Stability running shoes help runners whose feet roll inward.'];
let linked=false;
const article=()=>`<html><head><title>Running shoes for new runners: cushioning and fit</title><link rel="canonical" href="${ARTICLE}"></head><body><main>
  <h1>Running shoes for new runners: cushioning and fit</h1><h2>How to choose running shoes</h2><p>${Array.from({length:60},(_,i)=>para[i%4]).join(' ')}</p>
  <h2>Cushioning and fit for new runners</h2><p>${linked?`As <a href="${THEIRS}">this beginner guide to running shoes</a> explains, fit comes first. `:''}${Array.from({length:40},(_,i)=>para[(i+1)%4]).join(' ')}</p></main></body></html>`;
const web=async url=>{const u=new URL(url);
  if(u.hostname==='api.bsky.app')return resp({posts:[]},{type:'application/json'});
  if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/${u.hostname===C?'running-shoes-for-new-runners':'shoe-finder'}/</loc></url></urlset>`,{type:'application/xml'});
  if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});
  if(u.hostname===C)return resp(article());
  if(u.hostname.endsWith('.example'))return resp(`<html><head><title>Running shoes for new runners: a beginner guide</title></head><body><main><h1>Running shoes for new runners</h1><p>Contact: editor@${u.hostname}</p><p>${'Choosing running shoes for road running, cushioning, stability and fit for new runners. '.repeat(40)}</p></main></body></html>`);
  return resp(`<html><head><title>Running Shoe Finder</title></head><body><main><h1>Running Shoe Finder: match running shoes to your gait</h1><form><select><option>neutral</option></select><button>Find</button></form><p>${'Running shoes for every runner: cushioning, stability, drop and fit explained with our shoe finder. '.repeat(60)}</p></main></body></html>`)};

test('cycle 1 holds the pitch and asks for the citation; cycle 2 verifies it and sends a pitch that opens with it',async t=>{
  // Recipients' business hours decide whether a pitch may leave: the clock is a weekday afternoon (UTC), whenever the suite runs.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T14:00:00Z')});
  const dir=await mkdtemp(join(tmpdir(),'lf-cite-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const st={v:1,created_at:iso(Date.now()-60*DAY),suppression:{},queries:{},ledger:[],contacted:{},domains:{},first_send_at:iso(Date.now()-40*DAY),prospects:{a:{id:'a',site:SITE,
    domain:'pubone.example',page_url:THEIRS,title:'Running shoes for new runners: a beginner guide',excerpt:'Choosing running shoes for road running, cushioning, stability and fit for new runners.',
    email:'editor@pubone.example',email_source:THEIRS,status:'ready',qv:QUALIFY_VERSION,score:80,asset_url:ASSET,asset_title:'Guide',found_at:iso(Date.now()-2*DAY),history:[]},
    // The owner places citations (one went live last week), so cite-first holds pitches for them (cite-first.mjs ownerPlacesCitations).
    e:{id:'e',site:SITE,domain:'earlier.example',status:'rejected',reason:'closed',history:[],cite_first:{status:'live',page:'https://earlier.example/a',live_at:iso(Date.now()-5*DAY)}}}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(st),KEY)));
  const sent=[];
  const mailer={requiresDocumentedPermission:false,check:async()=>({status:'connected'}),close:async()=>{},send:async m=>{sent.push(m);return {ok:true}},draft:async()=>{},
    authorizeRecipient:async p=>{const now=Date.now();return {ok:true,email:p.email,publisher_domain:p.domain,evidence:{source:p.email_source||p.page_url,email:p.email,observed_at:iso(now-1000)},
      verification:{policy_version:2,email:p.email,status:'valid',smtp_check:true,accept_all:false,block:false,disposable:false,provider:'verifalia',checked_at:iso(now-1000),expires_at:iso(now+DAY-60e3)}}},
    verifierCredits:async()=>25,imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const env={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',SENDER_POSTAL_ADDRESS:'PO Box 1, Athens',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'send',
    VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25'};
  try{
    let {summary}=await runAutopilot({env,argv:[],fetchImpl:web,mailer,useCache:false,paths});
    let s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    const cf=summary.stages.cite_first.result;
    assert.deepEqual([cf.proposed,cf.open,cf.verified],[1,1,0]);
    assert.equal(s.prospects.a.cite_first.page,ARTICLE.replace(/\/$/,''));assert.equal(s.prospects.a.cite_first.site,C);
    assert.equal(sent.length,0,'the pitch waits for the citation');assert.equal(s.prospects.a.status,'ready');
    assert.ok(summary.attention.some(a=>a.code==='cite_first'&&a.level==='action'));
    assert.equal(summary.partnership_pilot.cite_first.open,1);
    assert.doesNotMatch(JSON.stringify(summary),/pubone|editor@/,'no publisher in the public summary');

    linked=true; // the owner adds the link in WordPress
    ({summary}=await runAutopilot({env,argv:[],fetchImpl:web,mailer,useCache:false,paths}));
    s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    assert.equal(summary.stages.cite_first.result.verified,1);assert.equal(s.prospects.a.cite_first.status,'live');
    assert.equal(s.prospects.a.cited_by_us.via,'cite_first');
    assert.equal(sent.length,1);assert.equal(s.prospects.a.status,'sent');
    const body=Buffer.from(String(sent[0].raw).split('\r\n\r\n').slice(1).join('').replace(/\s+/g,''),'base64').toString('utf8');
    assert.match(body,new RegExp(`I also run ${C.replace(/\./g,'\\.')}, where my article "Running shoes for new runners: cushioning and fit" already links to your article as a source\\.`));
    assert.match(body,/shoe-finder/);assert.doesNotMatch(body,/in return|exchange|link back|reciproc/i);
    assert.equal(summary.partnership_pilot.cite_first.pitched,1);
  }finally{await rm(dir,{recursive:true,force:true})}
});

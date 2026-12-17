// One whole cycle through the real pipeline (crawl, readiness, Sent check, recipient proof, writer, send, journalist requests),
// with only the web, Gmail and the vault folder stood in. Guards the gap that let a merged gate stop every send unnoticed:
// unit tests passed while no first pitch could leave a real cycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
const {runAutopilot}=await import('../../scripts/autopilot/run.mjs');const {sealJson,open}=await import('../../scripts/autopilot/vault.mjs');
const {QUALIFY_VERSION}=await import('../../scripts/autopilot/prospect.mjs');const {SITES}=await import('../../functions/_lib/sites.js');
const KEY='cycle-e2e-key-'.repeat(3),DAY=864e5,iso=ms=>new Date(ms).toISOString(),SITE=SITES[0].domain,ASSET=`https://${SITE}/shoe-finder/`;
const resp=(b,{status=200,type='text/html; charset=utf-8'}={})=>new Response(typeof b==='string'?b:JSON.stringify(b),{status,headers:{'content-type':type}});
const bsky={posts:[{uri:'at://did:plc:j1/app.bsky.feed.post/p1',indexedAt:iso(Date.now()-36e5),author:{handle:'jo.bsky.social',displayName:'Jo Writer'},
  record:{createdAt:iso(Date.now()-36e5),text:'Wanted right now: fitness expert for comment on gym mistakes (Hello!). Email jo@paper.example #JournoRequest',facets:[]}}]};
const web=async url=>{const u=new URL(url);
  if(u.hostname==='api.bsky.app')return resp(bsky,{type:'application/json'});
  if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/shoe-finder/</loc></url></urlset>`,{type:'application/xml'});
  if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});
  if(u.hostname.endsWith('.example'))return resp(`<html><head><title>Running shoes resources for new runners</title></head><body><main><h1>Running shoes resources</h1><p>Contact: editor@${u.hostname}</p><p>${'Choosing running shoes for road running, cushioning, stability and fit for new runners. '.repeat(40)}</p></main></body></html>`);
  return resp(`<html><head><title>Running Shoe Finder</title></head><body><main><h1>Running Shoe Finder: match running shoes to your gait</h1><form><select><option>neutral</option></select><button>Find</button></form><p>${'Running shoes for every runner: cushioning, stability, drop and fit explained with our shoe finder. '.repeat(60)}</p></main></body></html>`)};
async function cycle(extraEnv={}){
  const dir=await mkdtemp(join(tmpdir(),'lf-cyc-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const ready=id=>({id,site:SITE,domain:`${id}.example`,page_url:`https://${id}.example/resources/`,title:'Running shoes resources for new runners',email:`editor@${id}.example`,email_source:`https://${id}.example/resources/`,
    status:'ready',qv:QUALIFY_VERSION,score:80,asset_url:ASSET,asset_title:'Guide',found_at:iso(Date.now()-2*DAY),history:[]});
  const st={v:1,created_at:iso(Date.now()-60*DAY),suppression:{},queries:{},ledger:[],contacted:{},domains:{},first_send_at:iso(Date.now()-40*DAY),prospects:{a:ready('pubone')}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(st),KEY)));
  const sent=[],drafts=[];
  const mailer={requiresDocumentedPermission:extraEnv.CONTACT_PERMISSION==='strict',check:async()=>({status:'connected'}),close:async()=>{},
    send:async m=>{sent.push(m);return {ok:true}},draft:async raw=>{drafts.push(raw)},
    authorizeRecipient:async p=>{const now=Date.now();return {ok:true,email:p.email,publisher_domain:p.domain,evidence:{source:p.email_source||p.page_url,email:p.email,observed_at:iso(now-1000)},verification:{policy_version:2,email:p.email,status:'valid',smtp_check:true,accept_all:false,block:false,disposable:false,provider:'verifalia',checked_at:iso(now-1000),expires_at:iso(now+DAY-60e3)}}},
    verifierCredits:async()=>25,
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',SENDER_POSTAL_ADDRESS:'PO Box 1, Athens',GMAIL_ADDRESS:'me@owned.example',
    OUTREACH_MODE:'send',VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',EMAIL_VERIFICATION_ENABLED:'YES',EMAIL_VERIFY_DAILY_LIMIT:'25',...extraEnv},argv:[],fetchImpl:web,mailer,useCache:false,paths});
  const s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
  await rm(dir,{recursive:true,force:true});
  return {summary,sent,drafts,state:s};
}

test('a whole cycle sends a verified editorial pitch by default, and drafts the matching journalist request',async t=>{
  // Recipients' business hours decide whether a pitch may leave: the clock is a weekday afternoon (UTC), whenever the suite runs.
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T14:00:00Z')});
  const r=await cycle();
  assert.equal(r.summary.send_readiness.effective,'sending');assert.deepEqual(r.summary.send_readiness.blockers,[]);
  assert.equal(r.summary.stages.outreach.result.sent,1);assert.equal(r.sent.length,1);assert.equal(r.state.prospects.a.status,'sent');
  const body=Buffer.from(String(r.sent[0].raw).split('\r\n\r\n').slice(1).join('').replace(/\s+/g,''),'base64').toString('utf8');
  assert.equal(r.sent[0].to,'editor@pubone.example');assert.match(body,/shoe-finder/,'the pitch names our matching page');
  const j=r.summary.stages.journo_requests.result;assert.deepEqual([j.matched,j.drafted],[1,1]);
  const draft=r.drafts.find(d=>/^Message-ID: <jr-/m.test(d));assert.ok(draft,'the journalist request is a Gmail draft');assert.match(draft,/^To: <jo@paper\.example>/m);
  assert.ok(r.summary.attention.some(a=>a.code==='journo_requests'&&a.level==='action'));
  assert.doesNotMatch(JSON.stringify(r.summary),/jo@paper|editor@pubone/,'no address in the public summary');
});

test('CONTACT_PERMISSION=strict holds the same cycle until the owner records permission',async()=>{
  const r=await cycle({CONTACT_PERMISSION:'strict'});
  assert.equal(r.summary.send_readiness.effective,'blocked');assert.equal(r.summary.send_readiness.blockers[0].code,'recipient_permission_required');
  assert.equal(r.sent.length,0);assert.equal(r.state.prospects.a.status,'ready');
});

// Real-browser end-to-end test of the automatic vault unlock (Chromium through Playwright). The real dashboard (public/) is
// served locally with a real sealed vault; the browser runs its real WebCrypto, IndexedDB keystore, vault worker and
// vault-recovery.js. Only api.github.com is answered by this process: the "workflow" answer is made by the real
// scripts/autopilot/vault-bootstrap.mjs wrapKeys. Run: node tests/e2e/vault-recovery.e2e.mjs (needs Playwright + Chromium).
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {extname,join,normalize} from 'node:path';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {wrapKeys} from '../../scripts/autopilot/vault-bootstrap.mjs';
import {sealJson} from '../../scripts/autopilot/vault.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const ROOT=new URL('../../public/',import.meta.url).pathname,REPO='douphealth/backlink-command-center',OWNER_ID=258463698,REPO_ID=1428103298;
const KEY='e2e-vault-key-0123456789abcdef',TOKEN='github_pat_e2e_test_token';
const now=()=>new Date().toISOString();
const VAULT={v:1,created_at:now(),domains:{},suppression:{},contacted:{},queries:{},ledger:[],
  prospects:{p1:{id:'p1',site:'gearuptofit.com',domain:'e2e-publisher.example',page_url:'https://e2e-publisher.example/resources/',title:'Fitness resources',status:'ready',score:80,history:[]}}};
// E2E_VAULT_V=3: the same run against a chunked v3 vault (300 extra prospects so the prospects map is split into runs).
const V3=process.env.E2E_VAULT_V==='3';
if(V3)for(let i=0;i<300;i++)VAULT.prospects[`f${i}`]={id:`f${i}`,site:'gearuptofit.com',domain:`filler-${i}.example`,status:'rejected',history:[]};
const vaultText=JSON.stringify(await sealJson(JSON.stringify(VAULT),KEY,V3?{version:3}:{}));
if(V3&&!(JSON.parse(vaultText).chunks.length>3))throw Error('v3 fixture was not split');
const TYPES={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x');let p=u.pathname==='/'?'/index.html':u.pathname;
  if(p==='/data/vault.json'){res.writeHead(200,{'content-type':'application/json'});return res.end(vaultText)}
  // The live summary binds its own vault by hash (capabilities.vault_sha256): bound here to this test's vault, so the check runs.
  if(p==='/data/autopilot.json'){const s=JSON.parse(await readFile(join(ROOT,p),'utf8'));s.capabilities={...s.capabilities,vault_sha256:createHash('sha256').update(vaultText).digest('hex')};
    res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify(s))}
  try{const f=normalize(join(ROOT,p));if(!f.startsWith(ROOT))throw 0;const b=await readFile(f);res.writeHead(200,{'content-type':TYPES[extname(f)]||'application/octet-stream'});res.end(b)}
  catch{res.writeHead(404,{'content-type':'text/plain'});res.end('not found')}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const ORIGIN=`http://127.0.0.1:${server.address().port}`;

/** api.github.com as this test answers it. `mode`: owner | not_owner | expired | tamper. */
function github(mode){
  const g={dispatches:0,deleted:0,runs:[]};
  g.handler=async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname+url.search,method=req.method();
    const json=(o,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify(o)});
    if(method==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'}});
    if(url.pathname==='/user')return mode==='expired'?json({message:'Bad credentials'},401):json({id:mode==='not_owner'?4242:OWNER_ID,login:mode==='not_owner'?'mallory':'douphealth'});
    if(url.pathname===`/repos/${REPO}/actions/workflows/vault-bootstrap.yml`)return json({id:55,path:'.github/workflows/vault-bootstrap.yml',state:'active'});
    if(url.pathname==='/repos/'+REPO)return json({id:REPO_ID,full_name:REPO,owner:{id:OWNER_ID,login:'douphealth'}});
    if(url.pathname.endsWith('/vault-bootstrap.yml/dispatches')&&method==='POST'){
      const {inputs}=JSON.parse(req.postData());g.dispatches++;const id=900+g.dispatches;
      g.runs.push({id,inputs,polls:0,run:{id,workflow_id:55,display_title:'Vault access '+inputs.nonce,path:'.github/workflows/vault-bootstrap.yml',head_branch:'main',event:'workflow_dispatch',
        repository:{id:REPO_ID,full_name:REPO},actor:{id:OWNER_ID},triggering_actor:{id:OWNER_ID},created_at:now(),status:'queued',conclusion:null}});
      return route.fulfill({status:204,headers:{'access-control-allow-origin':'*'}})}
    if(url.pathname.endsWith('/vault-bootstrap.yml/runs')){for(const r of g.runs){r.polls++;if(r.polls>=2)Object.assign(r.run,{status:'completed',conclusion:'success'})}
      return json({workflow_runs:g.runs.map(r=>r.run)})}
    let m=url.pathname.match(/\/actions\/runs\/(\d+)\/jobs$/);
    if(m)return json({jobs:[{name:'envelope',run_id:Number(m[1]),conclusion:'success',check_run_url:`https://api.github.com/repos/${REPO}/check-runs/${Number(m[1])+1}`}]});
    m=url.pathname.match(/\/check-runs\/(\d+)\/annotations$/);
    if(m){const r=g.runs.find(x=>x.id+1===Number(m[1]));let msg=wrapKeys(r.inputs.public_key,r.inputs.nonce,[KEY],{runId:r.id});
      if(mode==='tamper'){const j=JSON.parse(Buffer.from(msg,'base64url'));const c=Buffer.from(j.ct,'base64');c[0]^=1;j.ct=c.toString('base64');msg=Buffer.from(JSON.stringify(j)).toString('base64url')}
      return json([{title:'linkforge-private-v1',annotation_level:'notice',message:msg}])}
    if(/\/actions\/runs\/\d+$/.test(url.pathname)&&method==='DELETE'){g.deleted++;return route.fulfill({status:204,headers:{'access-control-allow-origin':'*'}})}
    if(url.pathname.endsWith('/actions/secrets'))return json({secrets:[]});
    if(/\/actions\/workflows\/[^/]+$/.test(url.pathname))return json({state:'active'});
    if(/\/runs$/.test(url.pathname))return json({workflow_runs:[]});
    return json({});
  };
  return g;
}
async function session(browser,mode,{token=TOKEN}={}){
  const ctx=await browser.newContext(),g=github(mode),errors=[];
  await ctx.route('https://api.github.com/**',g.handler);
  await ctx.addInitScript(t=>{try{if(t)localStorage.setItem('linkforge-github-token',t)}catch{}},token);
  ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  return {ctx,g,errors};
}
const open=async(ctx)=>{const p=await ctx.newPage();await p.goto(ORIGIN+'/#autopilot');setInterval(()=>p.$$eval('.ap-recovery',x=>x.map(e=>e.textContent).join(' / ')).then(t=>{last=t}).catch(()=>{}),2000).unref();return p};
const prospects=async p=>{await p.click('[data-ap-tab="prospects"]').catch(()=>{});};
const results=[];
let last=null;const step=async(name,fn)=>{try{await fn();results.push(['ok',name])}catch(e){results.push(['FAIL',name+': '+e.message+(last?' | status: '+last:'')])}};
const browser=await chromium.launch();
try{
  await step('owner: unlocks with no key typed, shows the vault, deletes the run',async()=>{
    const {ctx,g,errors}=await session(browser,'owner');const p=await open(ctx);await prospects(p);
    await p.waitForFunction(()=>document.body.innerText.includes('e2e-publisher.example'),null,{timeout:60000});
    assert.equal(g.dispatches,1);assert.equal(g.deleted,1);
    // Refresh: still unlocked from the IndexedDB keystore, no new request.
    await p.reload();await prospects(p);
    await p.waitForFunction(()=>document.body.innerText.includes('e2e-publisher.example'),null,{timeout:30000});
    assert.equal(g.dispatches,1,'no second dispatch after a refresh');
    // Copy vault key gives the recovered key in this session? (after a reload the text is gone by design)
    assert.deepEqual(errors,[]);await ctx.close();
  });
  await step('two tabs at once: one dispatch, both unlock',async()=>{
    const {ctx,g}=await session(browser,'owner');
    const [a,b]=await Promise.all([open(ctx),open(ctx)]);
    for(const p of [a,b]){await prospects(p);await p.waitForFunction(()=>document.body.innerText.includes('e2e-publisher.example'),null,{timeout:60000})}
    assert.equal(g.dispatches,1);await ctx.close();
  });
  await step('not the owner: nothing requested, says why, manual form kept',async()=>{
    const {ctx,g}=await session(browser,'not_owner');const p=await open(ctx);await prospects(p);
    await p.waitForFunction(()=>/not the repository owner/.test(document.body.innerText),null,{timeout:30000});
    assert.equal(g.dispatches,0);assert.ok(await p.$('#ap-key'));await ctx.close();
  });
  await step('expired token: authentication required, nothing requested',async()=>{
    const {ctx,g}=await session(browser,'expired');const p=await open(ctx);await prospects(p);
    await p.waitForFunction(()=>/Authentication required/.test(document.body.innerText),null,{timeout:30000});
    assert.equal(g.dispatches,0);await ctx.close();
  });
  await step('tampered answer: recovery failed with Retry, vault stays locked; the manual key still unlocks',async()=>{
    const {ctx,g}=await session(browser,'tamper');const p=await open(ctx);await prospects(p);
    await p.waitForFunction(()=>/Recovery failed/.test(document.body.innerText),null,{timeout:60000});
    assert.ok(!(await p.innerText('body')).includes('e2e-publisher.example'));assert.ok(await p.$('#ap-recover-retry'));assert.equal(g.deleted,0);
    await p.fill('#ap-key',KEY);await p.click('#ap-unlock button[type="submit"]');
    await p.waitForFunction(()=>document.body.innerText.includes('e2e-publisher.example'),null,{timeout:30000});await ctx.close();
  });
  await step('no token: nothing requested; it says how to unlock automatically',async()=>{
    const {ctx,g}=await session(browser,'owner',{token:''});const p=await open(ctx);await prospects(p);
    await p.waitForFunction(()=>/Unlock automatically: save your GitHub control token/.test(document.body.innerText),null,{timeout:30000});
    assert.equal(g.dispatches,0);await ctx.close();
  });
}finally{await browser.close();server.close()}
for(const [s,n] of results)console.log(`${s} - ${n}`);
const failed=results.filter(r=>r[0]!=='ok').length;console.log(`# e2e pass ${results.length-failed} fail ${failed}`);process.exitCode=failed?1:0;

import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
globalThis.nacl=require('tweetnacl');
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
const {blake2b,sealedBox,toB64}=await import('../../public/sealed-box.js');
const control=await import('../../public/github-control.js');

test('BLAKE2b matches Node and libsodium at every block boundary',async()=>{
  const sodium=require('libsodium-wrappers');await sodium.ready;
  for(const len of [0,1,64,127,128,129,256,300]){
    const x=new Uint8Array(len).map((_,i)=>(i*31)&255);
    assert.deepEqual(Buffer.from(blake2b(x,64)),createHash('blake2b512').update(x).digest());
    assert.deepEqual(Buffer.from(blake2b(x,24)),Buffer.from(sodium.crypto_generichash(24,x)));
  }
});

test('sealed box opens with libsodium crypto_box_seal_open (GitHub secrets format)',async()=>{
  const sodium=require('libsodium-wrappers');await sodium.ready;
  const kp=sodium.crypto_box_keypair();
  const sealed=sealedBox(new TextEncoder().encode('app password ✓'),kp.publicKey);
  assert.equal(sodium.to_string(sodium.crypto_box_seal_open(sealed,kp.publicKey,kp.privateKey)),'app password ✓');
});

function mockGitHub(){
  const calls=[],sodiumKp=globalThis.nacl.box.keyPair();
  const state={wf:'active',runs:[{id:7,status:'in_progress',html_url:'u',run_started_at:'2026-10-23T05:00:00Z'}],secrets:{},vars:{}};
  globalThis.fetch=async(url,init={})=>{
    const path=new URL(url).pathname,method=init.method||'GET';calls.push(`${method} ${path}`);
    const json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});
    if(init.headers?.Authorization!=='Bearer tok'&&method!=='GET')return json({message:'Bad credentials'},401);
    if(path==='/user')return init.headers?.Authorization==='Bearer tok'?json({login:'douphealth'}):json({message:'Bad credentials'},401);
    if(state.publicOnly&&/\/actions\/(secrets|variables)|\/enable$|\/cancel$/.test(path))return json({message:'Resource not accessible by personal access token'},403);
    if(path.endsWith('/workflows/autopilot.yml'))return json({state:state.wf});
    if(path.endsWith('/workflows/autopilot.yml/runs'))return json({workflow_runs:new URL(url).searchParams.get('status')==='queued'?[]:state.runs});
    if(path.endsWith('/disable')){state.wf='disabled_manually';return new Response(null,{status:204})}
    if(path.endsWith('/enable')){state.wf='active';return new Response(null,{status:204})}
    if(path.endsWith('/dispatches'))return new Response(null,{status:204});
    if(path.endsWith('/cancel'))return state.runs.find(r=>path.endsWith(`/runs/${r.id}/cancel`))?.status==='completed'?json({message:'Cannot cancel a workflow run that is completed.'},409):json({},202);
    if(path.endsWith('/secrets/public-key'))return json({key_id:'k1',key:toB64(sodiumKp.publicKey)});
    if(path.includes('/secrets/')&&method==='PUT'){state.secrets[path.split('/').pop()]=JSON.parse(init.body);return new Response(null,{status:201})}
    if(path.endsWith('/secrets'))return json({secrets:Object.keys(state.secrets).map(name=>({name}))});
    if(path.includes('/variables/')&&method==='PATCH')return state.vars[path.split('/').pop()]?new Response(null,{status:204}):json({message:'Not Found'},404);
    if(path.endsWith('/variables')&&method==='POST'){const b=JSON.parse(init.body);state.vars[b.name]=b.value;return new Response(null,{status:201})}
    if(path.endsWith('/variables'))return json({variables:Object.entries(state.vars).map(([name,value])=>({name,value}))});
    return json({message:'unexpected '+path},500);
  };
  return {calls,state,kp:sodiumKp};
}

test('Run re-enables and dispatches; Stop disables and cancels the live run',async()=>{
  const gh=mockGitHub();control.token.set('tok');
  let s=await control.status();
  assert.equal(s.running,true);assert.equal(s.enabled,true);
  await control.stop();
  assert.equal(gh.state.wf,'disabled_manually');
  assert.ok(gh.calls.includes('POST /repos/douphealth/backlink-command-center/actions/runs/7/cancel'));
  gh.state.runs=[];
  // Only ▶ Run (enable:true) switches a stopped Autopilot back on; any other start refuses (UX4-1).
  await assert.rejects(control.run(),e=>e.stopped===true);assert.equal(gh.state.wf,'disabled_manually');
  await control.run({enable:true});
  assert.equal(gh.state.wf,'active');
  assert.ok(gh.calls.at(-1).endsWith('/actions/workflows/autopilot.yml/dispatches'));
});

test('secrets are sealed in the browser before upload',async()=>{
  const gh=mockGitHub();control.token.set('tok');
  await control.setSecret('GMAIL_APP_PASSWORD','abcdabcdabcdabcd');
  const put=gh.state.secrets.GMAIL_APP_PASSWORD;
  assert.equal(put.key_id,'k1');assert.ok(!put.encrypted_value.includes('abcd'));
  const sealed=Uint8Array.from(atob(put.encrypted_value),c=>c.charCodeAt(0));
  const nonce=blake2b(Uint8Array.from([...sealed.slice(0,32),...gh.kp.publicKey]),24);
  const opened=globalThis.nacl.box.open(sealed.slice(32),nonce,sealed.slice(0,32),gh.kp.secretKey);
  assert.equal(new TextDecoder().decode(opened),'abcdabcdabcdabcd');
  assert.ok((await control.diagnose()).secretNames.has('GMAIL_APP_PASSWORD'));
});

test('a bad token produces a clear message; the token link asks only for Actions + Secrets',async()=>{
  mockGitHub();control.token.set('wrong');
  await assert.rejects(control.run(),/rejected the token/);
  const u=new URL(control.TOKEN_URL);
  assert.equal(u.searchParams.get('actions'),'write');assert.equal(u.searchParams.get('secrets'),'write');
  assert.ok(!u.searchParams.has('variables')&&!u.searchParams.has('actions_variables'));
});

// A run that finished long ago: the Actions-write probe cancels it, which GitHub refuses with 409 (DASH-2).
const finished={id:5,status:'completed',conclusion:'success',html_url:'u',run_started_at:'2026-10-23T01:00:00Z',updated_at:'2026-10-23T01:04:00Z'};
test('diagnose names the missing permission; Actions + Secrets alone is enough',async()=>{
  const gh=mockGitHub();control.token.set('tok');gh.state.runs.push(finished);
  gh.state.publicOnly=true;
  let d=await control.diagnose({probeActions:true});
  assert.equal(d.valid,true);assert.equal(d.login,'douphealth');
  assert.equal(d.secrets,false);assert.equal(d.actions,false);
  assert.equal(control.diagnosisOk(d),false);
  // The owner's real token: Actions + Secrets read/write, no Variables permission.
  gh.state.publicOnly=false;gh.state.secrets.LINKFORGE_DATA_KEY={};
  d=await control.diagnose({probeActions:true});
  assert.equal(control.diagnosisOk(d),true);assert.ok(d.secretNames.has('LINKFORGE_DATA_KEY'));
  control.token.set('wrong');
  d=await control.diagnose();
  assert.equal(d.valid,false);assert.match(d.error,/rejected the token/);
});

test('token falls back to tab memory when the browser blocks storage',()=>{
  const saved=globalThis.localStorage;
  globalThis.localStorage={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')},removeItem(){throw Error('blocked')}};
  try{control.token.set('tok-mem');assert.equal(control.token.get(),'tok-mem');assert.equal(control.token.persistent,false)}
  finally{globalThis.localStorage=saved;control.token.set('')}
});

test('a dropped connection gives a clear message instead of "Failed to fetch"',async()=>{
  globalThis.fetch=async()=>{throw new TypeError('Failed to fetch')};
  control.token.set('tok');
  await assert.rejects(control.setSecret('X','y'),/Couldn't reach GitHub/);
  const d=await control.diagnose();assert.equal(d.valid,false);assert.match(d.error,/Couldn't reach GitHub/);
  control.token.set('');
});

test('token checks never write to the workflow: the explicit re-check cancels a long-finished run (409), routine checks only read',async()=>{
  const gh=mockGitHub();control.token.set('tok');gh.state.runs.push(finished);
  const p=await control.diagnose({probeActions:true});
  assert.equal(p.actions,true);
  assert.deepEqual(gh.calls.filter(c=>!c.startsWith('GET ')),['POST /repos/douphealth/backlink-command-center/actions/runs/5/cancel'],'never PUT /enable');
  assert.equal(gh.state.wf,'active');
  gh.calls.length=0;
  const d=await control.diagnose();
  assert.ok(gh.calls.every(c=>c.startsWith('GET ')),'routine checks only read');
  assert.equal(d.actions,true,'remembered result reused');
});

// DASH-P3: the module graph is preloaded in parallel, and TweetNaCl loads only when a secret is saved.
test('every module app.js imports (recursively) has a modulepreload link; no blocking nacl script on the page',async()=>{
  const {readFileSync}=await import('node:fs');
  const read=f=>readFileSync(new URL('../../public/'+f,import.meta.url),'utf8'),html=read('index.html');
  const graph=new Set(),walk=f=>{if(graph.has(f))return;graph.add(f);
    for(const m of read(f).matchAll(/^import\s[^;]*?from\s*'\.\/([\w-]+\.js)'/gm))walk(m[1])};
  walk('app.js');
  assert.ok(graph.size>=6,[...graph].join());
  const head=html.slice(0,html.indexOf('</head>')),pre=new Set([...head.matchAll(/<link rel="modulepreload" href="\/([\w-]+\.js)">/g)].map(m=>m[1]));
  assert.deepEqual([...pre].sort(),[...graph].sort(),'the preload list is exactly the static import graph');
  assert.doesNotMatch(html,/<script[^>]*nacl-fast/,'TweetNaCl is not loaded on every page');
  assert.match(html,/<script type="module" src="\/app\.js"><\/script>/);
});

test('setSecret loads TweetNaCl once, on first use, and still seals for GitHub',async()=>{
  const gh=mockGitHub();control.token.set('tok');
  const nacl=globalThis.nacl,saved=globalThis.document;delete globalThis.nacl;
  let appended=[];
  try{
    // The script fails to load: the save says so (sealed-box's message), nothing is sent, and the next save tries again.
    globalThis.document={createElement:()=>({}),head:{append(el){appended.push(el.src);setTimeout(()=>el.onerror(),1)}}};
    await assert.rejects(control.setSecret('D_SECRET','z'),/Encryption library failed to load/);
    assert.equal(gh.state.secrets.D_SECRET,undefined);assert.deepEqual(appended,['/vendor/nacl-fast.min.js']);
    appended=[];
    globalThis.document={createElement:()=>({}),head:{append(el){appended.push(el.src);setTimeout(()=>{globalThis.nacl=nacl;el.onload()},5)}}};
    await Promise.all([control.setSecret('A_SECRET','abcdabcdabcdabcd'),control.setSecret('B_SECRET','x')]);
    await control.setSecret('C_SECRET','y');
    assert.deepEqual(appended,['/vendor/nacl-fast.min.js'],'one script, once');
    assert.ok(gh.state.secrets.A_SECRET.encrypted_value&&gh.state.secrets.B_SECRET&&gh.state.secrets.C_SECRET);
  }finally{globalThis.nacl=nacl;globalThis.document=saved;control.token.set('')}
});

// DASH-P4: the Autopilot view needs neither /api/setup nor the legacy tracker's store, so its summary and GitHub's workflow state
// are asked for at boot, in parallel with /api/setup; the first render still waits for the control state (Run and Stop never
// show a guess). The real index.html and app.js run in jsdom against a timed fetch mock. No network.
async function boot(hash,{setupMs=500}={}){
  const {JSDOM}=await import('jsdom'),{readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../../public/index.html',import.meta.url),'utf8').replace(/<script type="module"[^>]*><\/script>/,'');
  const dom=new JSDOM(html,{url:'https://backlink-command-center.pages.dev/'+hash,pretendToBeVisual:true});
  const w=dom.window,t0=performance.now(),calls=[];
  Object.assign(globalThis,{window:w,document:w.document,location:w.location,history:w.history,MutationObserver:w.MutationObserver,getSelection:w.getSelection});
  w.HTMLElement.prototype.scrollIntoView=function(){};w.scrollTo=()=>{};
  const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
  const summary={generated_at:new Date().toISOString(),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},sites:[]};
  globalThis.fetch=async(url,init={})=>{const u=String(url),at=performance.now()-t0;calls.push({u,at});
    if(u==='/api/setup')return new Promise(r=>setTimeout(()=>r(new Response('<html></html>',{headers:{'content-type':'text/html'}})),setupMs));
    if(u==='/portfolio.json')return new Response('',{status:404});
    if(u==='/data/autopilot.json')return json(summary);
    // The production site reads the published data from GitHub's copy on main (data-source.js).
    if(u.startsWith('https://api.github.com/')&&u.includes('/contents/public/data/autopilot.json'))return json(summary);
    if(u.startsWith('https://api.github.com/'))return new Promise(r=>setTimeout(()=>r(u.includes('/runs')?json({workflow_runs:[]}):json({state:'active'})),50));
    return new Response('',{status:404});
  };
  await import('../../public/app.js?boot='+encodeURIComponent(hash));
  const until=async(f,ms=5000)=>{const end=Date.now()+ms;while(!f()){if(Date.now()>end)throw Error('timed out');await new Promise(r=>setTimeout(r,10))}};
  return {w,calls,until,close:()=>w.close()};
}
test('boot on Autopilot: the summary and the 3 GitHub status reads start before /api/setup answers; one summary fetch; Run/Stop wait for GitHub',async()=>{
  control.token.set('');
  const b=await boot('#autopilot');
  try{
    await b.until(()=>b.w.document.querySelector('.today-grid'));
    const setup=b.calls.find(c=>c.u==='/api/setup'),sum=b.calls.filter(c=>c.u==='/data/autopilot.json'||c.u.includes('/contents/public/data/autopilot.json')),gh=b.calls.filter(c=>c.u.startsWith('https://api.github.com/')&&!c.u.includes('/contents/')&&!c.u.endsWith('/commits/main')); // the commit lookup is part of the data read
    assert.ok(setup);assert.equal(sum.length,1,'the prefetched summary is used, not fetched again (GitHub\'s copy answered: the deployed one is not asked)');
    assert.equal(gh.length,3);
    for(const c of [...sum,...gh])assert.ok(c.at<setup.at+400,`${c.u} at ${Math.round(c.at)} ms, before /api/setup answers (500 ms)`);
    assert.ok(b.w.document.getElementById('hero-run')||b.w.document.getElementById('hero-stop'),'the hero shows Run or Stop from GitHub\'s answer');
  }finally{b.close()}
});
test('boot on a legacy view: nothing for Autopilot is fetched',async()=>{
  const b=await boot('#prospects',{setupMs:20});
  try{
    await b.until(()=>b.w.document.querySelector('#main .table-toolbar, #main .empty'));
    assert.deepEqual(b.calls.filter(c=>c.u==='/data/autopilot.json'||c.u.startsWith('https://api.github.com/')),[]);
  }finally{b.close()}
});

// DASH-M4: standalone text buttons ("Go to your to-do list", "Set up →", "Unlock to see each link") are at least 24 px tall
// (WCAG 2.2 2.5.8), and action buttons 44 px on a touch screen; links inside sentences are unchanged.
test('text buttons get a 24 px target, touch screens 44 px action buttons',async()=>{
  const {readFileSync}=await import('node:fs');
  const css=readFileSync(new URL('../../public/styles.css',import.meta.url),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
  const rule=sel=>[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m=>m[1].split(',').map(x=>x.trim()).includes(sel)).map(m=>m[2]).join(';');
  for(const sel of ['button.linklike','.hero-next']){const r=rule(sel);const h=r.match(/min-height:\s*(\d+)px/);assert.ok(h&&Number(h[1])>=24,`${sel} min-height ≥ 24px (${r})`)}
  const coarse=css.match(/@media\s*\(pointer:\s*coarse\)\s*\{([^{}]*\{[^{}]*\})+\s*\}/);assert.ok(coarse,'a pointer:coarse block');
  for(const sel of ['.outline-btn','.primary','.secondary'])assert.match(coarse[0],new RegExp(`\\${sel}[^{]*\\{[^}]*min-height:\\s*44px`),sel);
  assert.doesNotMatch(css,/(^|[},])\s*a\s*\{[^}]*min-height/,'plain links are not resized');
});

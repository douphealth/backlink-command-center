// Review 7, remote control. The real dashboard click handlers and github-control.js run against a stateful GitHub mock
// (one concurrency group: one run in progress, one waiting as "pending"; an in-progress run takes a moment to stop).
//  R7C-1  a one-tap action whose run a Stop elsewhere cancelled is kept on this device however long this device stays closed
//         (up to 30 days from the tap): the 36 h "dispatched but never applied" limit no longer drops it first.
//  R7C-2  with the vault locked on this device, a site Pause is never held back by a prospect action still waiting for its run:
//         only actions this device can send are carried, and a Pause that could not be sent never reads "sending…".
//  DASH-2 the token check never writes to the workflow as a permission probe on page load (it used PUT /enable, which can undo
//         a Stop pressed elsewhere between its read and its write): a page load reads the verdict cached for that token; only
//         saving the token or Check again probes, by cancelling a run that finished over an hour ago (GitHub answers 409 to a
//         token that may write Actions). A rate limit, a secondary limit, a 5xx or a dropped connection says nothing about the
//         token: it never shows a permission as missing, locks Settings or caches a false verdict.
// No network.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
const handlers={};
const fontHandlers={};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(t,f){(handlers[t]??=[]).push(f)},
  fonts:{addEventListener(t,f){(fontHandlers[t]??=[]).push(f)}}};
globalThis.confirm=()=>true;
globalThis.window={scrollTo(){}};
// Long timers (the page's refresh poll) never keep the test process alive; they are recorded so a test can fire one.
const realSetTimeout=globalThis.setTimeout,realClearTimeout=globalThis.clearTimeout,longTimers=[];
// A long timer is live until it fires or is cleared; firing one by hand (x.f()) counts as it firing.
globalThis.setTimeout=(f,ms,...a)=>{if(ms<10000)return realSetTimeout(f,ms,...a);const x={ms,live:true};x.f=()=>{x.live=false;realClearTimeout(x.t);return f(...a)};
  x.t=realSetTimeout(x.f,ms);x.t.unref?.();longTimers.push(x);return x.t};
globalThis.clearTimeout=t=>{const x=longTimers.find(y=>y.t===t);if(x)x.live=false;return realClearTimeout(t)};
const liveLong=()=>longTimers.filter(t=>t.live&&t.ms>=60000);
// The page's clock, moved forward by `skew` (days here): Date.now() and new Date() agree, as they do in a browser.
const RealDate=Date,realNow=RealDate.now;let skew=0;
globalThis.Date=class extends RealDate{constructor(...a){if(a.length)super(...a);else super(realNow()+skew)}static now(){return realNow()+skew}};
const view=await import('../../public/autopilot-panels.js');
const control=await import('../../public/github-control.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const H=36e5,iso=t=>new Date(t).toISOString(),SITE='gearuptofit.com',wait=ms=>new Promise(r=>realSetTimeout(r,ms));
// The page's own refreshes (the poll, act()) go through this: `lastRender` is the newest one, so a test can wait for it.
let lastRender=null;
view.bindAutopilot(()=>(lastRender=view.renderAutopilot(h)));

/** GitHub per the REST docs: one concurrency group (cancel-in-progress false). */
function github({wf='active'}={}){
  const st={wf,seq:500,runs:[],calls:[],cancelFail:null,listFail:null,dispatchDelay:0,offline:false,
    summary:{generated_at:iso(Date.now()-H),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},paused_sites:[],sites:[{domain:SITE,eligible:5}]}};
  const json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});
  st.create=(event,inputs={})=>{
    const live=st.runs.filter(r=>r.status!=='completed');
    if(live.some(r=>r.status==='in_progress'||r.status==='queued')){
      for(const r of live)if(r.status==='pending'){r.status='completed';r.conclusion='cancelled';r.updated=Date.now()}
      st.runs.push({id:++st.seq,status:'pending',event,inputs,created:Date.now(),updated:Date.now()});
    }else st.runs.push({id:++st.seq,status:'queued',event,inputs,created:Date.now(),updated:Date.now()});
    return st.runs.at(-1);
  };
  st.promote=()=>{if(!st.runs.some(r=>r.status==='in_progress'||r.status==='queued')){const p=st.runs.find(r=>r.status==='pending');if(p){p.status='queued';p.updated=Date.now()}}};
  st.finish=(id,conclusion='success')=>{const r=st.runs.find(x=>x.id===id);r.status='completed';r.conclusion=conclusion;r.updated=Date.now();st.promote()};
  const out=r=>({id:r.id,status:r.status,conclusion:r.conclusion||null,event:r.event,html_url:'https://github.com/x/y/actions/runs/'+r.id,run_started_at:iso(r.created),created_at:iso(r.created),updated_at:iso(r.updated)});
  globalThis.fetch=async(url,init={})=>{
    const method=init.method||'GET';
    if(String(url).startsWith('/data/')){
      if(st.offline)throw TypeError('Failed to fetch');
      if(url==='/data/autopilot.json')return st.summary?json(st.summary):new Response('<h1>503</h1>',{status:503,headers:{'content-type':'text/html'}});
      return new Response('',{status:404})}
    const u=new URL(url),p=u.pathname,body=init.body?JSON.parse(init.body):null;st.calls.push({method,path:p+(u.search||''),body});
    if(p==='/user')return json({login:'owner'});
    if(p.endsWith('/actions/secrets')){if(st.secretsFail){const r=st.secretsFail();if(r)return r}return json({secrets:[{name:'LINKFORGE_DATA_KEY',updated_at:iso(Date.now()-48*H)}]})}
    if(p.endsWith('/workflows/autopilot.yml'))return json({state:st.wf});
    if(p.endsWith('/workflows/autopilot.yml/runs')){
      const s=u.searchParams.get('status'),n=Number(u.searchParams.get('per_page')||30);
      if(st.listFail){const r=st.listFail(s);if(r)return r}
      return json({workflow_runs:[...st.runs].sort((a,b)=>b.id-a.id).filter(r=>!s||r.status===s).slice(0,n).map(out)})}
    if(p.endsWith('/disable')&&method==='PUT'){if(st.disableFail){const r=st.disableFail();if(r)return r}st.wf='disabled_manually';return new Response(null,{status:204})}
    if(p.endsWith('/enable')&&method==='PUT'){st.wf='active';return new Response(null,{status:204})}
    if(p.endsWith('/dispatches')){if(st.wf!=='active')return json({message:"Cannot trigger a 'workflow_dispatch' on a disabled workflow"},422);
      st.create('workflow_dispatch',body.inputs||{});
      // The run exists on GitHub at once; the answer can come back slowly (a phone on a weak connection).
      if(st.dispatchDelay)await new Promise(r=>realSetTimeout(r,st.dispatchDelay));
      return new Response(null,{status:204})}
    const m=p.match(/\/runs\/(\d+)\/cancel$/);
    if(m){if(st.cancelFail){const r=st.cancelFail(Number(m[1]));if(r)return r}
      const r=st.runs.find(x=>x.id===Number(m[1]));if(!r)return json({message:'Not Found'},404);
      if(r.status==='completed')return json({message:'Cannot cancel a workflow run that is completed.'},409);
      if(r.status==='in_progress')realSetTimeout(()=>{r.status='completed';r.conclusion='cancelled';r.updated=Date.now();st.promote()},40);
      else{r.status='completed';r.conclusion='cancelled';r.updated=Date.now();st.promote()}
      return json({},202)}
    return json({message:'unexpected '+p},500);
  };
  return st;
}
async function click(ap,extra={}){
  const b={dataset:{ap,...extra},getAttribute:()=>null};
  for(const f of handlers.click||[])await f({target:{closest:s=>s==='[data-ap]'?b:null,id:''}});
}
const pending=()=>JSON.parse(mem.get('linkforge-owner-actions')||'{}');
const dispatches=gh=>gh.calls.filter(c=>c.path.endsWith('/dispatches'));
const carried=d=>d.flatMap(x=>x.body.inputs?.owner_actions?JSON.parse(x.body.inputs.owner_actions).map(y=>[y.site||y.t,y.a]):[]);
const err5=()=>new Response('{"message":"Server Error"}',{status:502,headers:{'content-type':'application/json'}});
/** A fresh page: no stored marks, GitHub asked again (the 20 s status cache and any back-off are behind us). */
function fresh(){mem.clear();skew+=30*60e3;control.token.set('tok')}
/** Device A taps ❚❚ Pause while cycle 501 is sending: the dispatch waits as a pending run (502). */
async function pauseDuringCycle(){
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await click('resend');
  const run=gh.runs.at(-1);
  assert.equal(run.status,'pending','the pause waits behind the running cycle');
  assert.deepEqual([pending()['site:'+SITE].sent,pending()['site:'+SITE].hold],[true,'']);
  return {gh,cycle,run};
}
/** Ten minutes later the owner presses ▶ Run on device A: what does it carry? */
async function runOnA(gh){
  skew+=10*60e3;const n=dispatches(gh).length;
  await view.renderAutopilot(h);await click('run');
  return dispatches(gh).slice(n);
}


// ---- R7C-1 ----
test('R7C-1: prunePending keeps a dispatched tap that a Stop elsewhere cancelled at any age up to 30 days from the tap',()=>{
  const T=Date.parse('2026-11-27T18:00:00Z'),D=864e5;
  const mark={x:{site:SITE,a:'pause_site',at:iso(T)},at:iso(T),sent:true,d:'abcdefabcdef0123',sent_at:iso(T+2e3)};
  const summary={generated_at:iso(T-H),paused_sites:[]},stopped={enabled:false,running:false,state:'disabled_manually'};
  for(const hours of [1,20,35.9,36.1,40,72,24*29]){
    const now=T+hours*H,k=view.prunePending({k:mark},{paused:[],summary,control:stopped,readAt:now,now}).k;
    assert.ok(k,`kept at +${hours} h`);
    assert.deepEqual([k.sent,k.lost,k.hold],[false,false,'stopped'],`kept on this device at +${hours} h`);
  }
  assert.deepEqual(view.prunePending({k:mark},{paused:[],summary,control:stopped,readAt:T+31*D,now:T+31*D}),{},'the 30-day limit from the tap still applies');
  // While Autopilot is on (or its state unknown), a dispatched tap no run applied still expires 36 h after its dispatch.
  for(const control of [{enabled:true,running:false},null,{error:'offline'}])
    assert.deepEqual(view.prunePending({k:mark},{paused:[],summary,control,readAt:T+37*H,now:T+37*H}),{},JSON.stringify(control));
  // A dispatch GitHub answered after the stopped status was read is not something that status speaks for: the 36 h limit holds.
  assert.deepEqual(view.prunePending({k:mark},{paused:[],summary,control:stopped,readAt:T,now:T+37*H}),{});
  // An acknowledged one, or one the data shows, is dropped at any age.
  assert.deepEqual(view.prunePending({k:mark},{paused:[],summary:{...summary,owner_actions:{recent:[{input:mark.d,at:iso(T+H)}]}},control:stopped,readAt:T+40*H,now:T+40*H}),{});
  assert.deepEqual(view.prunePending({k:mark},{paused:[SITE],summary,control:stopped,readAt:T+40*H,now:T+40*H}),{});
});

for(const where of ['another device','GitHub\'s own page'])
  test(`R7C-1: a Pause whose run ■ Stop on ${where} cancelled survives this device staying closed 40 h, and ▶ Run here carries it`,async()=>{
    fresh();
    const {gh,cycle,run}=await pauseDuringCycle();
    if(where==='another device'){await control.stop({settle:20});await wait(80)}
    else{gh.wf='disabled_manually';for(const r of gh.runs)if(r.status!=='completed'){r.status='completed';r.conclusion='cancelled';r.updated=Date.now()}}
    assert.deepEqual(gh.runs.map(r=>[r.id,r.conclusion]),[[cycle.id,'cancelled'],[run.id,'cancelled']]);
    // The phone stays closed over the weekend: this page does not render again until 40 h after the dispatch.
    skew+=40*H;const html=await view.renderAutopilot(h);
    assert.match(html,/<h2 id="hero-title">Stopped<\/h2>/);
    const m=pending()['site:'+SITE];
    assert.ok(m,'the tap is still on this device');
    assert.deepEqual([m.sent,m.lost,m.hold],[false,false,'stopped']);
    assert.match(html,/Pause requested · on ▶ Run/);
    assert.match(html,/1 action you tapped is kept on this device until Autopilot runs again/);
    const d=await runOnA(gh);
    assert.equal(d.length,1);
    assert.deepEqual(carried(d),[[SITE,'pause_site']],'▶ Run on this device carries the Pause');
    assert.equal(pending()['site:'+SITE].sent,true);
  });

// ---- R7C-2 ----
const VAULT_KEY='linkforge-autopilot-key',KEY='vault-key-for-review7-tests-0123456789';
/** Cycle 501 is sending. With the vault open, "Never contact" on p9 is dispatched (run 502 waits); then Lock is pressed. */
async function skipThenLock(){
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  mem.set(VAULT_KEY,KEY);
  await view.renderAutopilot(h);
  await click('do',{act:'skip',id:'p9'});await click('resend');
  assert.equal(dispatches(gh).length,1);
  const [[token,a]]=carried(dispatches(gh));assert.match(token,/^[0-9a-f]{16}$/);assert.equal(a,'skip');
  assert.equal(pending()['skip:p9'].sent,true);
  mem.delete(VAULT_KEY); // Lock (the button clears the key)
  return {gh,cycle};
}
test('R7C-2: with the vault locked, a site Pause goes out at once although a prospect action from this device still waits for its run',async()=>{
  fresh();
  const {gh,cycle}=await skipThenLock();
  await click('do',{act:'pause_site',site:SITE});await click('resend');
  const d=dispatches(gh);
  assert.equal(d.length,2,'the Pause is dispatched');
  assert.deepEqual(carried(d.slice(1)),[[SITE,'pause_site']],'only what this device can send: no prospect token without the key');
  const m=pending()['site:'+SITE];
  assert.deepEqual([m.sent,m.hold],[true,'']);
  // The skip is left as it was (dispatched, waiting for a run to publish it); nothing failed.
  assert.equal(pending()['skip:p9'].sent,true);
  const html=await view.renderAutopilot(h);
  assert.doesNotMatch(html,/Unlock the vault on this device to send a prospect action/);
  assert.match(html,/Pause requested · next run/);
  // The cycle that applies it is the one waiting behind 501, and it carries the Pause.
  gh.finish(cycle.id);
  const next=gh.runs.find(r=>r.status==='queued');
  assert.deepEqual(JSON.parse(next.inputs.owner_actions).map(x=>[x.site,x.a]),[[SITE,'pause_site']]);
});

test('R7C-2: with the vault locked and only a prospect action to send, nothing is dispatched and the page says why',async()=>{
  fresh();
  const gh=github({wf:'active'});
  const at=iso(Date.now()-60e3);
  mem.set('linkforge-owner-actions',JSON.stringify({'skip:p9':{x:{id:'p9',a:'skip',at},at,sent:false}}));
  await view.renderAutopilot(h);
  await click('resend');
  assert.equal(dispatches(gh).length,0);
  assert.equal(pending()['skip:p9'].hold,'error');
  const html=await view.renderAutopilot(h);
  assert.match(html,/role="alert">[^<]*unlock the vault on this device to send a prospect action/i);
  assert.match(html,/1 action not sent to Autopilot yet/);
  // Unlocked again: Send now sends it.
  mem.set(VAULT_KEY,KEY);await click('resend');
  assert.equal(dispatches(gh).length,1);assert.equal(carried(dispatches(gh))[0][1],'skip');
  assert.equal(pending()['skip:p9'].sent,true);
});

test('R7C-2: a site action that could not be sent reads "not sent" on the Sites tab, never "sending…"',()=>{
  const at=iso(Date.now()-60e3);
  const marks={['site:'+SITE]:{x:{site:SITE,a:'pause_site',at},at,sent:false,hold:'error'}};
  const html=view.sitesPanel(view.siteRows({sites:[{domain:SITE}],paused_sites:[]},{pending:marks}),h,{keptAt:'sending'});
  assert.match(html,/Pause requested · not sent/);
  assert.match(html,/title="Not sent to Autopilot yet: Send now on the Today tab"/);
  assert.doesNotMatch(html,/sending…/);
  // One on its way still says so.
  const going={['site:'+SITE]:{...marks['site:'+SITE],hold:''}};
  assert.match(view.sitesPanel(view.siteRows({sites:[{domain:SITE}],paused_sites:[]},{pending:going}),h,{keptAt:'sending'}),/Pause requested · sending…/);
});

test('R7C-2: with the vault locked, a prospect action not sent yet waits visibly while the Pause beside it goes out',async()=>{
  fresh();
  const gh=github({wf:'active'});
  const at=iso(Date.now()-60e3);
  mem.set('linkforge-owner-actions',JSON.stringify({'skip:p9':{x:{id:'p9',a:'skip',at},at,sent:false}}));
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await click('resend');
  assert.deepEqual(carried(dispatches(gh)),[[SITE,'pause_site']]);
  assert.equal(pending()['site:'+SITE].sent,true);
  assert.deepEqual([pending()['skip:p9'].sent,pending()['skip:p9'].hold],[false,'error'],'not sent, and nothing says it is on its way');
  const html=await view.renderAutopilot(h);
  assert.match(html,/1 action not sent to Autopilot yet/);
  // Unlocked: Send now sends the skip (and carries the Pause again, harmless: the run applies the newest tap only).
  mem.set(VAULT_KEY,KEY);await click('resend');
  const d=dispatches(gh);assert.equal(d.length,2);
  assert.deepEqual(carried(d.slice(1)).map(x=>x[1]),['skip','pause_site'],'oldest tap first');
  assert.equal(pending()['skip:p9'].sent,true);
});

// ---- DASH-2 ----
const TOKEN='github_pat_dash2_0123456789abcdef',VERDICT='linkforge-actions-ok2:'+TOKEN.slice(-10);
const json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});
const writesTo=gh=>gh.calls.filter(c=>c.method!=='GET').map(c=>c.method+' '+c.path);
/** A device that has never checked this token: no diagnosis in memory, no cached verdict. */
async function newDevice(){fresh();mem.clear();await click('forget');control.token.set(TOKEN)}
/** A run that finished three hours ago: the only kind the probe touches. */
const oldRun=gh=>gh.runs.push({id:400,status:'completed',conclusion:'success',event:'schedule',created:Date.now()-3*H,updated:Date.now()-3*H+150e3});
async function saveToken(v=TOKEN){
  const get=document.getElementById;document.getElementById=id=>id==='ap-token'?{value:v}:null;
  try{for(const f of handlers.submit||[])await f({target:{id:'ap-token-form',matches:()=>false,closest:()=>null},preventDefault(){}})}finally{document.getElementById=get}
  return lastRender;
}
const row=(html,label)=>(html.match(new RegExp(`<span>(.)</span><div><strong>${label}`))||[])[1];

test('DASH-2: a page load with a saved token writes nothing to GitHub: no PUT /enable, no probe; the cached verdict is read',async()=>{
  await newDevice();
  const gh=github({wf:'active'});oldRun(gh);
  await view.renderAutopilot(h);
  assert.deepEqual(writesTo(gh),[],'no write of any kind on page load');
  assert.ok(!gh.calls.some(c=>c.path.endsWith('/enable')));
  // With a verdict cached for this token, the page shows it, still without writing.
  mem.set(VERDICT,'true');await click('forget');control.token.set(TOKEN);
  await click('open-connect');const html=await lastRender; // Settings shows the token's checks
  assert.equal(row(html,'Can press Run / Stop'),'✓');assert.deepEqual(writesTo(gh),[]);
  // A ■ Stop from another device is never undone by a page load (the old probe re-enabled an active workflow it had just read).
  gh.wf='disabled_manually';await click('forget');control.token.set(TOKEN);await view.renderAutopilot(h);
  assert.equal(gh.wf,'disabled_manually');assert.deepEqual(writesTo(gh),[]);
});

test('DASH-2: saving the token, and Check again, probe by cancelling a run that finished over an hour ago (409): never PUT /enable',async()=>{
  await newDevice();
  const gh=github({wf:'active'});oldRun(gh);
  gh.create('schedule').status='in_progress'; // a cycle is running now: it is never the one probed
  let html=await saveToken();
  assert.deepEqual(writesTo(gh),['POST /repos/douphealth/backlink-command-center/actions/runs/400/cancel'],'one side-effect-free write');
  assert.equal(gh.runs.find(r=>r.id===400).conclusion,'success','the finished run is unchanged');
  assert.equal(gh.runs.find(r=>r.id===501).status,'in_progress','the running cycle is untouched');
  assert.equal(row(html,'Can press Run / Stop'),'✓');assert.equal(mem.get(VERDICT),'true');
  // A token without Actions: write: GitHub refuses the cancel as an access problem. Check again says so and remembers it.
  gh.cancelFail=()=>json({message:'Resource not accessible by personal access token',documentation_url:'https://docs.github.com/rest'},403);
  await click('recheck');html=await lastRender;
  assert.equal(row(html,'Can press Run / Stop'),'✗');assert.equal(mem.get(VERDICT),'false');
  assert.ok(!gh.calls.some(c=>c.path.endsWith('/enable')));
  // No run old enough to probe: nothing is written and the cached verdict stands.
  gh.runs=gh.runs.filter(r=>r.id!==400);gh.cancelFail=null;const n=writesTo(gh).length;
  await click('recheck');html=await lastRender;
  assert.equal(writesTo(gh).length,n);assert.equal(mem.get(VERDICT),'false');assert.equal(row(html,'Can press Run / Stop'),'✗');
});

test('DASH-2: a secondary rate limit on the secrets read and a 502 on the probe never mark the token invalid, lock Settings or cache a false verdict',async()=>{
  await newDevice();
  const gh=github({wf:'active'});oldRun(gh);mem.set(VERDICT,'true');
  gh.secretsFail=()=>json({message:'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',documentation_url:'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api#about-secondary-rate-limits'},403);
  gh.cancelFail=()=>err5();
  const html=await saveToken();
  assert.doesNotMatch(html,/Your GitHub control token needs a fix/);
  assert.doesNotMatch(html,/<span>✗<\/span>/,'no permission is shown as missing');
  assert.doesNotMatch(html,/ap-step-card ap-locked/,'step 2 stays open');
  assert.equal(row(html,'Can press Run / Stop'),'✓','the cached verdict stands');assert.equal(mem.get(VERDICT),'true','nothing false is cached');
  assert.match(html,/<span>✓<\/span><div><strong>Token saved in this browser and accepted by GitHub/);
  assert.match(html,/<span>…<\/span><div><strong>Can save secrets \(DataForSEO, Gmail\): GitHub did not answer just now, so this is checked again in a minute/);
  // The same answers straight from diagnose(): unknown, never false, and the message never blames the token.
  let d=await control.diagnose({probeActions:true});
  assert.equal(d.valid,true);assert.equal(d.secrets,null);assert.equal(d.unknown,true);assert.equal(d.actions,true);
  assert.doesNotMatch(d.error,/missing a permission/);assert.match(d.error,/limiting requests from this token .*your token is fine/);
  assert.equal(control.diagnosisOk(d),true,'a permission GitHub did not answer about is not a missing one');
  for(const fail of [()=>err5(),()=>json({message:'API rate limit exceeded'},429),()=>{throw TypeError('Failed to fetch')}]){
    gh.secretsFail=fail;d=await control.diagnose({probeActions:true});
    assert.equal(d.secrets,null);assert.equal(d.unknown,true);assert.equal(mem.get(VERDICT),'true');
  }
  // GitHub's real refusal is still told apart: the token lacks the permission.
  gh.secretsFail=()=>json({message:'Resource not accessible by personal access token'},403);
  d=await control.diagnose();assert.equal(d.secrets,false);assert.ok(!d.unknown);assert.equal(control.diagnosisOk(d),false);
  gh.secretsFail=null;gh.cancelFail=null;
});

test('DASH-2: a false verdict cached by the old probe (possibly a blip) is not trusted; a true one is kept',async()=>{
  await newDevice();
  const gh=github({wf:'active'});
  mem.set('linkforge-actions-ok:'+TOKEN.slice(-10),'false');
  assert.equal((await control.diagnose()).actions,null);
  mem.set('linkforge-actions-ok:'+TOKEN.slice(-10),'true');
  assert.equal((await control.diagnose()).actions,true);
  assert.deepEqual(writesTo(gh),[]);
});

// ---- R2RC-3 (fix round 2): a ■ Stop that GitHub refuses or fails points to GitHub's own Disable workflow page ----
test('R2RC-3: a Stop refused by a rate limit or a server error links to the Actions page, where the workflow can be disabled by hand',async()=>{
  const actionsPage=/<a [^>]*href="https:\/\/github\.com\/douphealth\/backlink-command-center\/actions\/workflows\/autopilot\.yml"[^>]*>[^<]*Disable workflow/;
  for(const [label,fail] of [
    ['secondary rate limit',()=>new Response(JSON.stringify({message:'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.'}),{status:403,headers:{'content-type':'application/json','x-ratelimit-remaining':'4000','retry-after':'60'}})],
    ['hourly rate limit',()=>new Response(JSON.stringify({message:'API rate limit exceeded'}),{status:403,headers:{'content-type':'application/json','x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.floor(Date.now()/1000)+1800)}})],
    ['server error',()=>err5()],['dropped connection',()=>{throw TypeError('Failed to fetch')}]]){
    fresh();const gh=github({wf:'active'});gh.disableFail=fail;
    await view.renderAutopilot(h);await click('stop');const html=await view.renderAutopilot(h);
    assert.equal(gh.wf,'active',label);
    assert.match(html,actionsPage,label);
  }
  // A Stop GitHub accepted says nothing of the kind.
  fresh();const gh=github({wf:'active'});await view.renderAutopilot(h);await click('stop');const html=await view.renderAutopilot(h);
  assert.equal(gh.wf,'disabled_manually');assert.doesNotMatch(html,actionsPage);
});

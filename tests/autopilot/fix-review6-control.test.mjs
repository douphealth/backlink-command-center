// Review 6, remote control. The real dashboard click handlers and github-control.js run against a stateful GitHub mock
// (one concurrency group: one run in progress, one waiting as "pending"; an in-progress run takes a moment to stop).
//  R6C-1  a one-tap action whose run was cancelled by a Stop elsewhere (another device, GitHub's page) or whose dispatch answer
//         came back after this page's Stop is kept on this device again, so ▶ Run here carries it.
//  R6C-2  a cycle still sending is never hidden by five or more newer runs: the hero says so and Stop stays pressable.
//  R6C-3  stop() never reports "stopped" when GitHub did not list one of the live statuses in its last sweep.
//  R6C-4  an open page that waits for a kept action keeps looking after one failed refresh (offline, nothing published).
//  R6UI-1 "Show the whole reply" is fitted again when Today is shown and when a web font arrives (the layout itself is checked
//         in a browser: scratchpad review6-fixshots/check-r6ui.mjs).
//  R6UI-2 an action whose run was cancelled (a "lost" dispatch) never reads "sending it again" while nothing sends it.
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
const realNow=Date.now;let skew=0;Date.now=()=>realNow()+skew;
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
    if(p.endsWith('/actions/secrets'))return json({secrets:[{name:'LINKFORGE_DATA_KEY',updated_at:iso(Date.now()-48*H)}]});
    if(p.endsWith('/workflows/autopilot.yml'))return json({state:st.wf});
    if(p.endsWith('/workflows/autopilot.yml/runs')){
      const s=u.searchParams.get('status'),n=Number(u.searchParams.get('per_page')||30);
      if(st.listFail){const r=st.listFail(s);if(r)return r}
      return json({workflow_runs:[...st.runs].sort((a,b)=>b.id-a.id).filter(r=>!s||r.status===s).slice(0,n).map(out)})}
    if(p.endsWith('/disable')&&method==='PUT'){st.wf='disabled_manually';return new Response(null,{status:204})}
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

// ---- R6C-1 ----
test('R6C-1: a Pause whose run ■ Stop on another device cancelled is kept on this device, and ▶ Run here carries it',async()=>{
  fresh();
  const {gh,cycle,run}=await pauseDuringCycle();
  // Device B presses ■ Stop (its own page keeps nothing of A's: A's taps live in A's browser).
  await control.stop({settle:20});await wait(80);
  assert.deepEqual(gh.runs.map(r=>[r.id,r.status,r.conclusion]),[[cycle.id,'completed','cancelled'],[run.id,'completed','cancelled']]);
  skew+=30e3;const html=await view.renderAutopilot(h);
  assert.match(html,/<h2 id="hero-title">Stopped<\/h2>/);
  const m=pending()['site:'+SITE];
  assert.deepEqual([m.sent,m.lost,m.hold],[false,false,'stopped'],'GitHub says stopped after the dispatch: the tap is on its way again');
  assert.match(html,/Pause requested · on ▶ Run/);assert.doesNotMatch(html,/Pause requested · next run/);
  const d=await runOnA(gh);
  assert.equal(d.length,1);
  assert.deepEqual(carried(d),[[SITE,'pause_site']],'the pause travels with ▶ Run on this device');
  assert.equal(pending()['site:'+SITE].sent,true);
});

test('R6C-1: the same after the workflow was disabled and its runs cancelled on GitHub\'s own page',async()=>{
  fresh();
  const {gh}=await pauseDuringCycle();
  gh.wf='disabled_manually';for(const r of gh.runs)if(r.status!=='completed'){r.status='completed';r.conclusion='cancelled';r.updated=Date.now()}
  skew+=30e3;const html=await view.renderAutopilot(h);
  assert.equal(pending()['site:'+SITE].hold,'stopped');assert.match(html,/Pause requested · on ▶ Run/);
  assert.deepEqual(carried(await runOnA(gh)),[[SITE,'pause_site']]);
});

test('R6C-1: a dispatch whose answer comes back after this page\'s own Stop finished is kept too',async()=>{
  fresh();
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});
  gh.dispatchDelay=2600; // longer than Stop takes (its two sweeps 1.5 s apart)
  const flush=click('resend');await wait(30);
  assert.equal(gh.runs.length,2,'the dispatch reached GitHub');
  await click('stop');
  assert.equal(pending()['site:'+SITE].sent,false,'still in flight when Stop kept what it could');
  await flush;await wait(80);
  assert.deepEqual(gh.runs.map(r=>r.conclusion),['cancelled','cancelled']);
  skew+=30e3;const html=await view.renderAutopilot(h);
  assert.equal(pending()['site:'+SITE].hold,'stopped');assert.match(html,/Pause requested · on ▶ Run/);
  gh.dispatchDelay=0;
  assert.deepEqual(carried(await runOnA(gh)),[[SITE,'pause_site']]);
});

test('R6C-1: only a dispatch GitHub answered before the stopped status was read is kept again; an acknowledged one is dropped',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  await view.renderAutopilot(h); // GitHub read now: stopped (reused for 20 s)
  // Another tab of this browser dispatched after that read (Autopilot was switched on and off in between): not this read's call.
  const later=iso(Date.now()+5e3),old=iso(Date.now()-10*60e3);
  mem.set('linkforge-owner-actions',JSON.stringify({
    ['site:'+SITE]:{x:{site:SITE,a:'pause_site',at:later},at:later,sent:true,d:'1111111111111111',sent_at:later},
    'site:other.example':{x:{site:'other.example',a:'pause_site',at:old},at:old,sent:true,d:'2222222222222222',sent_at:old}}));
  gh.summary={...gh.summary,generated_at:iso(Date.now()-60e3),owner_actions:{recent:[{input:'2222222222222222',at:iso(Date.now()-2*60e3)}]}};
  skew+=6e3;await view.renderAutopilot(h);
  const p=pending();
  assert.deepEqual([p['site:'+SITE].sent,p['site:'+SITE].hold],[true,undefined],'dispatched after the read: left as it is');
  assert.equal(p['site:other.example'],undefined,'a run published that it applied it: dropped, never replayed');
});

test('R6C-1: while Autopilot is on, a dispatched action stays "next run" (nothing is kept back)',async()=>{
  fresh();
  const {gh}=await pauseDuringCycle();
  skew+=30e3;const html=await view.renderAutopilot(h);
  assert.equal(pending()['site:'+SITE].sent,true);assert.match(html,/Pause requested · next run/);
  assert.equal(dispatches(gh).length,1);
});

// ---- R6C-2 ----
/** Cycle 501 is sending; cron slots and one-tap dispatches create `newer` runs behind it, each replacing the waiting one. */
function busyCycle(newer){
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  for(let i=0;i<newer;i++)gh.create(i%2?'workflow_dispatch':'schedule');
  return {gh,cycle};
}
test('R6C-2: five newer runs never hide the cycle still sending: status says running, the hero says so and Stop stays pressable',async()=>{
  fresh();
  const {gh,cycle}=busyCycle(5);
  assert.equal(gh.runs.filter(r=>r.status==='completed').length,4);
  gh.cancelFail=id=>id===cycle.id?err5():null;
  await assert.rejects(control.stop({settle:20}),err=>{assert.match(err.message,new RegExp(`run #${cycle.id} could not be cancelled[^]*press Stop again`));assert.equal(err.scheduleOff,true);return true});
  assert.equal(gh.runs.find(r=>r.id===cycle.id).status,'in_progress');
  const st=await control.status();
  assert.deepEqual([st.enabled,st.running,st.run.id],[false,true,cycle.id],'the newest five are all finished, the cycle is not');
  skew+=30e3;const html=await view.renderAutopilot(h);
  assert.match(html,/<h2 id="hero-title">Running a cycle now<\/h2>/);
  assert.doesNotMatch(html,/data-ap="stop" disabled/);
  assert.doesNotMatch(html,/Nothing is sent until you press ▶ Run/);
});

test('R6C-2: after a Stop that GitHub could not finish, Stop stays pressable even when GitHub\'s listings do not show the live run',async()=>{
  fresh();
  const gh=github({wf:'active'});
  // A run waiting for an approval, older than the five newest runs (status() reads those, and the runs in progress).
  const waiting=gh.create('schedule');waiting.status='waiting';
  for(let i=0;i<5;i++){const r=gh.create('schedule');r.status='completed';r.conclusion='skipped'}
  gh.cancelFail=id=>id===waiting.id?err5():null;
  await view.renderAutopilot(h);
  await click('stop');
  let html=await view.renderAutopilot(h);
  assert.match(html,/role="alert">[^<]*could not be cancelled and may still be sending: press Stop again/);
  assert.doesNotMatch(html,/data-ap="stop" disabled/,'the error asks for Stop again: it can be pressed');
  // Pressed again once GitHub answers: it goes through, and Stop is off again (nothing left to stop).
  gh.cancelFail=null;await click('stop');
  html=await view.renderAutopilot(h);
  assert.match(html,/Autopilot stopped\. Press Run to start it again/);
  assert.match(html,/data-ap="stop" disabled/);
});

test('R6C-2: control: a finished history with nothing live reads as stopped, Stop off',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  for(let i=0;i<7;i++){const r=gh.create('schedule');r.status='completed';r.conclusion='cancelled'}
  const st=await control.status();
  assert.deepEqual([st.enabled,st.running,st.run.id],[false,false,gh.runs.at(-1).id]);
  const html=await view.renderAutopilot(h);
  assert.match(html,/<h2 id="hero-title">Stopped<\/h2>/);assert.match(html,/data-ap="stop" disabled/);
});

// ---- R6C-3 ----
test('R6C-3: when GitHub does not list the runs in progress in Stop\'s last sweep, Stop says one may still be sending',async()=>{
  for(const how of ['502','drop']){
    fresh();
    const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';gh.create('workflow_dispatch');
    gh.listFail=s=>{if(s!=='in_progress')return null;if(how==='drop')throw TypeError('fetch failed');return err5()};
    await assert.rejects(control.stop({settle:20}),err=>{assert.match(err.message,/did not list the runs that are in progress, so one may still be sending: press Stop again/);assert.equal(err.scheduleOff,true);return true},how);
    assert.equal(gh.wf,'disabled_manually');assert.equal(cycle.status,'in_progress');
    // Through the button: the error, never "Autopilot stopped".
    await click('stop');
    const html=await view.renderAutopilot(h);
    assert.match(html,/role="alert">[^<]*did not list the runs that are in progress/,how);
    assert.doesNotMatch(html,/Autopilot stopped\. Press Run to start it again/,how);
    assert.doesNotMatch(html,/data-ap="stop" disabled/,how);
  }
});

test('R6C-3: a listing that fails only in the first sweep is made good by the second: Stop goes through',async()=>{
  fresh();
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  let n=0;gh.listFail=s=>s==='in_progress'&&n++===0?err5():null;
  await control.stop({settle:20});await wait(80);
  assert.equal(cycle.conclusion,'cancelled');
});

// ---- R6C-4 ----
test('R6C-4: a stopped page with a kept action keeps looking every minute after a refresh that found the network down, or nothing published',async()=>{
  for(const how of ['offline','nosummary']){
    fresh();
    const gh=github({wf:'disabled_manually'});
    const at=iso(Date.now()-10*60e3);
    mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:{x:{site:SITE,a:'pause_site',at},at,sent:false,hold:'stopped'}}));
    longTimers.length=0;
    await view.renderAutopilot(h);
    assert.equal(liveLong().length,1,`${how}: one minute poll while stopped with a kept action`);
    // The laptop wakes before the Wi-Fi is back (or Pages answers with an error page): that refresh shows the offline card.
    const summary=gh.summary;if(how==='offline')gh.offline=true;else gh.summary=null;
    skew+=60e3;lastRender=null;liveLong()[0].f(); // the minute's look
    const html=await lastRender;
    assert.match(html,how==='offline'?/can't reach its server right now/:/has not published its first run yet/);
    const poll=liveLong();
    assert.equal(poll.length,1,`${how}: the page keeps looking`);assert.ok(poll[0].ms>=60000);
    // The network is back; another device pressed ▶ Run and its cycle finished. The next minute's look sends the kept pause.
    gh.offline=false;gh.summary=summary;gh.wf='active';const other=gh.create('workflow_dispatch');gh.finish(other.id,'success');
    skew+=2*60e3;poll[0].f();
    for(let i=0;i<200&&!dispatches(gh).length;i++)await wait(10);
    assert.deepEqual(carried(dispatches(gh)),[[SITE,'pause_site']],how);
  }
});

// ---- R6UI-2 ----
/** A dispatch no run applied (GitHub cancelled the waiting run), set back to unsent by prunePending. */
const lostMark=(x,at,tries=1)=>({x:{...x,at:iso(at)},at:iso(at),sent:false,lost:true,tries,d:'abababababababab',sent_at:iso(at+60e3),hold:''});
test('R6UI-2: an action whose run was cancelled reads "sending it again" only when the page is about to send it',()=>{
  const T=Date.now()-75*60e3;
  const marks={['site:'+SITE]:lostMark({site:SITE,a:'pause_site'},T),'decided:w':lostMark({id:'w',a:'decided'},T),'form:f':lostMark({id:'f',a:'form_sent'},T),'skip:k':lostMark({id:'k',a:'skip'},T)};
  const item={key:'decided:w',prio:20,tone:'urgent',kind:'decision',title:'w.example said yes',count:1,actions:[],queued:marks['decided:w']};
  const rows=view.siteRows({sites:[{domain:SITE}],paused_sites:[]},{pending:marks});
  const forms=[{id:'f',status:'form_ready',domain:'f.example',site:SITE,page_url:'https://f.example/p/',form_message:{subject:'Hi',body:'Hello',form_url:'https://f.example/contact/',at:iso(T)}}];
  const words=keptAt=>{
    const todo=view.todoPanel({items:[item],count:0},h,{marks,now:Date.now(),stopped:false,vaultOpen:true,keptAt});
    return {todo,site:view.sitesPanel(rows,h,{keptAt}),form:view.formsPanel(forms,h,{},marks,{token:true,keptAt}),skip:view.skipControl({id:'k',status:'sent',domain:'k.example'},marks,h,{keptAt})};
  };
  const sending=words('sending');
  assert.match(sending.todo,/sending it again…/);assert.match(sending.todo,/4 actions did not reach a run[^<]*: sending again\./);
  assert.match(sending.site,/Pause requested · resending/);
  for(const keptAt of ['running','waiting','unknown']){
    const w=words(keptAt),all=Object.values(w).join('\n');
    assert.doesNotMatch(all,/sending (it )?again|resending|applies in the next run|queued for the next run/,keptAt);
  }
  const running=words('running');
  assert.match(running.todo,/sent again when the current run ends/);assert.match(running.site,/Pause requested · after this run/);
  assert.match(running.skip,/Never contact: sent again when the current run ends/);
  const waiting=words('waiting');
  assert.match(waiting.todo,/4 actions did not reach a run[^<]*: not sent again yet\. <button[^>]*data-ap="resend"/);
  assert.match(waiting.site,/Pause requested · not sent/);assert.match(waiting.form,/Marked sent: not sent again yet/);
  const unknown=words('unknown');
  assert.match(unknown.todo,/GitHub could not be asked whether Autopilot is on/);assert.match(unknown.site,/Pause requested · kept here/);
  // Three tries and still not applied: nothing sends it by itself, whatever GitHub says.
  const failed={['site:'+SITE]:lostMark({site:SITE,a:'pause_site'},T,3)};
  const f=view.sitesPanel(view.siteRows({sites:[{domain:SITE}],paused_sites:[]},{pending:failed}),h,{keptAt:'sending'});
  assert.doesNotMatch(f,/resending|sending it again/);assert.match(f,/Pause requested · not applied/);
});

test('R6UI-2: on the page, actions lost before a Stop on another device read as kept until ▶ Run, and nothing is sent',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  const cancelled=gh.create('workflow_dispatch');gh.finish(cancelled.id,'cancelled');
  const T=Date.now()-75*60e3;
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:lostMark({site:SITE,a:'pause_site'},T),'decided:w':lostMark({id:'w',a:'decided'},T)}));
  const html=await view.renderAutopilot(h);
  assert.match(html,/<h2 id="hero-title">Stopped<\/h2>/);
  assert.doesNotMatch(html,/sending (it )?again|resending/);
  assert.match(html,/Pause requested · on ▶ Run/);
  assert.match(html,/2 actions you tapped are kept on this device until Autopilot runs again/);
  assert.deepEqual(Object.values(pending()).map(m=>[m.sent,m.lost,m.hold]),[[false,false,'stopped'],[false,false,'stopped']]);
  await wait(30);assert.equal(dispatches(gh).length,0);
  // ▶ Run here carries them (a prospect action once the vault is unlocked on this device: it stays kept until then).
  await click('run');
  assert.deepEqual(carried(dispatches(gh)),[[SITE,'pause_site']]);
  assert.deepEqual([pending()['decided:w'].sent,pending()['decided:w'].hold],[false,'stopped']);
});

// ---- R6UI-1 ----
test('R6UI-1: the reply button is fitted again when Today is shown and when a web font arrives; a quote in a hidden pane keeps it',()=>{
  // One clamped reply on Today. Measured inside a hidden pane, everything is 0.
  const hidden=new Set(),btn={classList:{toggle:(c,on)=>{on?hidden.add(c):hidden.delete(c)}},getAttribute:a=>a==='aria-controls'?'tdqt-x':a==='aria-expanded'?'false':null};
  let box={scrollHeight:0,clientHeight:0};
  const {querySelectorAll,getElementById}=document;
  document.querySelectorAll=sel=>sel==='.td-more'?[btn]:[];
  document.getElementById=id=>id==='tdqt-x'?{querySelector:()=>box}:null;
  const fontArrived=()=>(fontHandlers.loadingdone||[]).forEach(f=>f());
  try{
    assert.ok(fontHandlers.loadingdone?.length,'the page listens for web fonts');
    fontArrived();assert.equal(hidden.has('hidden'),false,'not measurable (hidden pane): the button stays as rendered');
    box={scrollHeight:98,clientHeight:78};view.showApTab('prospects');assert.equal(hidden.has('hidden'),false);
    // A short reply, measured once Today shows: no button that changes nothing.
    box={scrollHeight:78,clientHeight:78};view.showApTab('overview');assert.equal(hidden.has('hidden'),true,'fitted when Today is shown');
    // The wider italic face arrives: the same reply now takes one more line and is clamped: its button is back.
    box={scrollHeight:98,clientHeight:78};fontArrived();assert.equal(hidden.has('hidden'),false,'fitted again when the font arrives');
  }finally{document.querySelectorAll=querySelectorAll;document.getElementById=getElementById;mem.delete('linkforge-ap-tab')}
});

test('R6UI-1: every quoted reply carries its button in the markup (a short but wide reply can be clamped on a phone); the page hides the ones it does not need',()=>{
  const item=(key,quote)=>({key,prio:20,tone:'urgent',kind:'decision',title:'t',count:1,actions:[],quote,quoteCut:false});
  const html=view.todoPanel({items:[item('decided:a','WE CHARGE A FEE OF FORTY-FIVE DOLLARS FOR EVERY LINK ADDED TO THE PAGE, PAID IN ADVANCE BY WIRE.')],count:1},h,{});
  assert.match(html,/class="linklike td-more"[^>]*aria-controls="tdqt-decided_a"/);
});

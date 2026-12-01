// Review 5, remote control. The real dashboard click handlers and github-control.js run against a stateful GitHub mock
// (one concurrency group: one run in progress, one waiting as "pending"; an in-progress run takes a moment to stop).
//  R5C-1  a one-tap action whose run ■ Stop cancelled goes out again with the next ▶ Run.
//  R5C-2  a kept action dispatched long after the tap is protected like any dispatch (expires 36 h after the dispatch).
//  R5C-3  a cancel that fails is reported, and the hero keeps showing the run that is still live.
//  R5C-5  an open, stopped page sends its kept actions by itself once Autopilot is switched on elsewhere.
// No network.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
const handlers={};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(t,f){(handlers[t]??=[]).push(f)}};
globalThis.confirm=()=>true;
globalThis.window={scrollTo(){}};
// Long timers (the page's refresh poll) never keep the test process alive; they are recorded so a test can fire one.
const realSetTimeout=globalThis.setTimeout,longTimers=[];
globalThis.setTimeout=(f,ms,...a)=>{const t=realSetTimeout(f,ms,...a);if(ms>=10000){t.unref?.();longTimers.push({f,ms})}return t};
const realNow=Date.now;let skew=0;Date.now=()=>realNow()+skew;
const view=await import('../../public/autopilot-view.js');
const control=await import('../../public/github-control.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const H=36e5,iso=t=>new Date(t).toISOString(),SITE='gearuptofit.com',wait=ms=>new Promise(r=>realSetTimeout(r,ms));
view.bindAutopilot(()=>view.renderAutopilot(h));

/** GitHub per the REST docs: one concurrency group (cancel-in-progress false). */
function github({wf='active'}={}){
  const st={wf,seq:500,runs:[],calls:[],cancelFail:null,summary:{generated_at:iso(Date.now()-H),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},paused_sites:[],sites:[{domain:SITE,eligible:5}]}};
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
    if(String(url).startsWith('/data/')){if(url==='/data/autopilot.json')return json(st.summary);return new Response('',{status:404})}
    const u=new URL(url),p=u.pathname,body=init.body?JSON.parse(init.body):null;st.calls.push({method,path:p+(u.search||''),body});
    if(p==='/user')return json({login:'owner'});
    if(p.endsWith('/actions/secrets'))return json({secrets:[{name:'LINKFORGE_DATA_KEY',updated_at:iso(Date.now()-48*H)}]});
    if(p.endsWith('/workflows/autopilot.yml'))return json({state:st.wf});
    if(p.endsWith('/workflows/autopilot.yml/runs')){
      const s=u.searchParams.get('status'),n=Number(u.searchParams.get('per_page')||30);
      return json({workflow_runs:[...st.runs].sort((a,b)=>b.id-a.id).filter(r=>!s||r.status===s).slice(0,n).map(out)})}
    if(p.endsWith('/disable')&&method==='PUT'){st.wf='disabled_manually';return new Response(null,{status:204})}
    if(p.endsWith('/enable')&&method==='PUT'){st.wf='active';return new Response(null,{status:204})}
    if(p.endsWith('/dispatches')){if(st.wf!=='active')return json({message:"Cannot trigger a 'workflow_dispatch' on a disabled workflow"},422);
      st.create('workflow_dispatch',body.inputs||{});return new Response(null,{status:204})}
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
/** A fresh page: no stored marks, GitHub asked again (the 20 s status cache and any back-off are behind us). */
function fresh(){mem.clear();skew+=30*60e3;control.token.set('tok')}

test('R5C-1: a Pause whose waiting run ■ Stop cancelled goes out with the next ▶ Run',async()=>{
  fresh();
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await click('resend');
  const pauseRun=gh.runs.at(-1);
  assert.equal(pauseRun.status,'pending','the pause waits behind the running cycle');
  assert.equal(pending()['site:'+SITE].sent,true);
  await click('stop');await wait(80);
  assert.deepEqual(gh.runs.map(r=>[r.id,r.status,r.conclusion]),[[cycle.id,'completed','cancelled'],[pauseRun.id,'completed','cancelled']]);
  // The run that carried it is gone: the tap is kept on this device again, shown as kept (not "queued for the next run").
  const kept=pending()['site:'+SITE];
  assert.deepEqual([kept.sent,kept.lost,kept.hold],[false,false,'stopped']);
  const html=await view.renderAutopilot(h);
  assert.match(html,/Pause requested · on ▶ Run/);assert.doesNotMatch(html,/Pause requested · next run/);
  // Ten minutes later, ▶ Run on this device carries it.
  skew+=10*60e3;const n=dispatches(gh).length;
  await view.renderAutopilot(h);await click('run');
  const d=dispatches(gh).slice(n);
  assert.equal(d.length,1);
  assert.deepEqual(JSON.parse(d[0].body.inputs.owner_actions).map(x=>[x.site,x.a]),[[SITE,'pause_site']],'the pause travels with ▶ Run');
  assert.equal(pending()['site:'+SITE].sent,true);
});

test('R5C-1: a "Never contact" whose run had started (not yet applied) when Stop was pressed goes out with ▶ Run',async()=>{
  fresh();
  const gh=github({wf:'active'});
  await view.renderAutopilot(h);
  mem.set('linkforge-autopilot-key','vault-key-for-review5-tests-0123');
  await click('do',{act:'skip',id:'p00001'});await click('resend');
  const run=gh.runs.at(-1);run.status='in_progress';
  assert.equal(pending()['skip:p00001'].sent,true);
  await click('stop');await wait(80);
  assert.equal(gh.runs.at(-1).conclusion,'cancelled');
  assert.equal(pending()['skip:p00001'].hold,'stopped');
  skew+=10*60e3;const n=dispatches(gh).length;
  await view.renderAutopilot(h);await click('run');
  const d=dispatches(gh).slice(n);
  assert.deepEqual(JSON.parse(d[0].body.inputs.owner_actions).map(x=>x.a),['skip']);
});

test('R5C-1: Stop leaves alone a mark a published run already acknowledged',async()=>{
  fresh();
  const gh=github({wf:'active'});
  const at=iso(Date.now()-30*60e3);
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:{x:{site:SITE,a:'pause_site',at},at,sent:true,d:'abcdabcdabcdabcd',sent_at:at}}));
  gh.summary={...gh.summary,generated_at:iso(Date.now()-5*60e3),owner_actions:{recent:[{input:'abcdabcdabcdabcd',at:iso(Date.now()-6*60e3)}]}};
  await click('stop');
  assert.deepEqual(pending(),{},'acknowledged: dropped, never replayed');
});

test('R5C-2: a kept action dispatched 62 h after the tap stays protected: a run that never applied it is detected and it is sent again',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  const at=iso(Date.now()-62*H);
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:{x:{site:SITE,a:'pause_site',at},at,sent:false,hold:'stopped'}}));
  await view.renderAutopilot(h);
  assert.equal(pending()['site:'+SITE].hold,'stopped');
  await click('run');
  assert.equal(dispatches(gh).length,1);
  // The re-render right after ▶ Run keeps it: the 36 h limit runs from the dispatch, not from the tap.
  const after=pending()['site:'+SITE];
  assert.ok(after,'kept after the re-render that follows ▶ Run');assert.equal(after.sent,true);
  assert.match(await view.renderAutopilot(h),/Pause requested · next run/);
  // That run is cancelled without applying it; 70 minutes later the page finds the dispatch lost and sends it again.
  gh.finish(gh.runs.at(-1).id,'cancelled');
  skew+=70*60e3;await view.renderAutopilot(h);
  for(let i=0;i<100&&dispatches(gh).length<2;i++)await wait(10);
  assert.equal(dispatches(gh).length,2,'resent');
  const m=pending()['site:'+SITE];assert.equal(m.sent,true);assert.equal(m.tries,1);
});

test('R5C-2: prunePending measures the dispatched limit from the dispatch',()=>{
  const now=Date.parse('2026-11-30T12:00:00Z'),tap=iso(now-62*H);
  const mark=sentAt=>({k:{x:{site:SITE,a:'pause_site',at:tap},at:tap,sent:true,d:'abcdabcdabcdabcd',sent_at:sentAt}});
  const busy={enabled:true,running:true};
  assert.ok(view.prunePending(mark(iso(now-60e3)),{paused:[],summary:{generated_at:iso(now-H)},control:busy,now}).k,'dispatched a minute ago: kept');
  assert.deepEqual(view.prunePending(mark(iso(now-37*H)),{paused:[],summary:{generated_at:iso(now-H)},control:busy,now}),{},'dispatched 37 h ago: dropped');
  // A mark without sent_at (older dashboards) falls back to the tap.
  assert.deepEqual(view.prunePending({k:{...mark('').k,sent_at:undefined}},{paused:[],summary:{generated_at:iso(now-H)},control:busy,now}),{});
});

test('R5C-3: a cancel that fails twice is reported, and the run that is still live keeps the hero on Running with Stop enabled',async()=>{
  fresh();
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  gh.create('workflow_dispatch',{owner_actions:'[{"site":"gearuptofit.com","a":"pause_site"}]'});
  gh.cancelFail=id=>id===cycle.id?new Response('{"message":"Server Error"}',{status:502,headers:{'content-type':'application/json'}}):null;
  await assert.rejects(control.stop({settle:20}),err=>{assert.match(err.message,new RegExp(`run #${cycle.id} could not be cancelled and may still be sending`));assert.match(err.message,/press Stop again/);return true});
  assert.equal(gh.wf,'disabled_manually','the schedule is off either way');
  assert.equal(gh.runs.find(r=>r.id===cycle.id).status,'in_progress');
  const st=await control.status();
  assert.equal(st.running,true,'an older live run counts, not only the newest');assert.equal(st.run.id,cycle.id);
  const html=await view.renderAutopilot(h);
  assert.match(html,/<h2 id="hero-title">Running a cycle now<\/h2>/);
  assert.doesNotMatch(html,/data-ap="stop" disabled/,'Stop can be pressed again');
  // Pressed again once GitHub answers: it goes through.
  gh.cancelFail=null;await control.stop({settle:20});await wait(80);
  assert.ok(gh.runs.every(r=>r.status==='completed'));
});

test('R5C-3: a dropped connection on the cancel is reported too; a cancel GitHub accepted (still stopping) or a 409 is not',async()=>{
  fresh();
  let gh=github({wf:'active'});let cycle=gh.create('schedule');cycle.status='in_progress';
  gh.cancelFail=id=>{if(id===cycle.id)throw TypeError('fetch failed')};
  await assert.rejects(control.stop({settle:20}),/could not be cancelled/);
  // Accepted: the run is still in_progress for a moment after the 202, which is fine.
  gh=github({wf:'active'});cycle=gh.create('schedule');cycle.status='in_progress';
  await control.stop({settle:0});await wait(80);
  assert.equal(gh.runs[0].conclusion,'cancelled');
  // Finished on its own between the listing and the cancel: GitHub answers 409, nothing to report.
  gh=github({wf:'active'});cycle=gh.create('schedule');cycle.status='in_progress';
  gh.cancelFail=id=>{if(id===cycle.id){cycle.status='completed';cycle.conclusion='success';return new Response('{"message":"Cannot cancel a workflow run that is completed."}',{status:409,headers:{'content-type':'application/json'}})}};
  await control.stop({settle:0});
});

test('R5C-3: through the Stop button, a failed cancel is shown as an error and its taps are kept for ▶ Run',async()=>{
  fresh();
  const gh=github({wf:'active'});const cycle=gh.create('schedule');cycle.status='in_progress';
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await click('resend');
  gh.cancelFail=id=>id===cycle.id?new Response('{"message":"Server Error"}',{status:502,headers:{'content-type':'application/json'}}):null;
  await click('stop');
  const html=await view.renderAutopilot(h);
  assert.match(html,/role="alert">[^<]*could not be cancelled and may still be sending/);
  assert.doesNotMatch(html,/Autopilot stopped\. Press Run to start it again/);
  assert.equal(pending()['site:'+SITE].hold,'stopped','the schedule is off: the tap waits for ▶ Run');
});

test('R5C-5: an open, stopped page with a kept action looks again every minute and sends it once Autopilot is on elsewhere',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  const at=iso(Date.now()-10*60e3);
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:{x:{site:SITE,a:'pause_site',at},at,sent:false,hold:'stopped'}}));
  longTimers.length=0;
  const html=await view.renderAutopilot(h);
  assert.match(html,/this page sends it by itself once Autopilot is switched on elsewhere/);
  const poll=longTimers.filter(t=>t.ms>=60000).at(-1);
  assert.ok(poll,'a refresh is scheduled while stopped with a kept action');
  assert.equal(dispatches(gh).length,0,'nothing is sent while stopped');
  // Another device presses ▶ Run; its cycle runs and finishes. The next refresh here sends the kept pause.
  gh.wf='active';const other=gh.create('workflow_dispatch');gh.finish(other.id,'success');
  skew+=2*60e3;poll.f();
  for(let i=0;i<100&&!dispatches(gh).length;i++)await wait(10);
  assert.equal(dispatches(gh).length,1);
  assert.deepEqual(JSON.parse(dispatches(gh)[0].body.inputs.owner_actions).map(x=>[x.site,x.a]),[[SITE,'pause_site']]);
  assert.equal(pending()['site:'+SITE].sent,true);
});

test('R5C-5: with nothing kept, a stopped page schedules no refresh (no needless GitHub calls)',async()=>{
  fresh();
  github({wf:'disabled_manually'});
  longTimers.length=0;
  await view.renderAutopilot(h);
  assert.deepEqual(longTimers.filter(t=>t.ms>=60000),[]);
  control.token.set('');
});

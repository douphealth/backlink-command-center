// Review 4, dashboard: a return link whose page never loads is a task again (P4), the runway leaves out owner-held inboxes
// (E2E4-4), the hero never promises sends while stopped and says when the last run failed (UX4-3, UX4-4), a rate limit or a
// dropped connection never blames the token (UX4-2), a form message offering a paused partner site is held (S9), and only
// ▶ Run switches a stopped Autopilot back on (UX4-1). No network: fetch is injected, the DOM is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerActionToken as _oat} from '../../scripts/autopilot/owner-actions.mjs';
// Owner actions name a prospect only by a keyed token (R4R2-P-1): these tests write ids and key them here.
const TKEY='test-owner-actions-key-0123456789';
const keyed=list=>{let a=list;if(typeof a==='string'){try{a=JSON.parse(a)}catch{return list}}
  if(!Array.isArray(a)||!a.some(x=>x&&typeof x==='object'&&typeof x.id==='string'))return list;
  const out=a.map(x=>x&&typeof x==='object'&&typeof x.id==='string'?(({id,...r})=>({...r,t:_oat(TKEY,id)}))(x):x);return typeof list==='string'?JSON.stringify(out):out};

const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const control=await import('../../public/github-control.js');
const {applyOwnerActions}=await import('../../scripts/autopilot/owner-actions.mjs');
const {trackExchanges}=await import('../../scripts/autopilot/exchange.mjs');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const DAY=864e5,H=36e5,iso=t=>new Date(t).toISOString();
const NOW=Date.parse('2026-11-30T21:30:00Z');

test('P4: "I placed it" on a page that never answers 200 becomes a counted task that says the page could not be loaded',async()=>{
  const T0=Date.now();
  const p={id:'x1',site:'plantastichaven.com',domain:'xchpub.blog',status:'won',page_url:'https://xchpub.blog/resources/',email:'e@xchpub.blog',
    exchange:{status:'their_link_live',partner_site:'gearuptogrow.com',partner_page:'https://gearuptogrow.com/learning/spaced-repetition/',their_url:'https://xchpub.blog/resources/',
      offered_at:iso(T0-30*DAY),accepted_at:iso(T0-25*DAY),their_link_at:iso(T0-20*DAY),owed_by:iso(T0-6*DAY)},won:{target:'https://plantastichaven.com/x/'}};
  const state={prospects:{x1:p}};
  assert.equal(applyOwnerActions(state,keyed([{id:'x1',a:'link_placed',at:iso(T0-60e3)}]),{key:TKEY,sites:[{domain:'plantastichaven.com'},{domain:'gearuptogrow.com'}]}).applied,1);
  // Before any check: "Checking", not counted.
  let todo=view.todoItems({generated_at:iso(T0),attention:[]},{prospects:[p],pending:{},now:T0});
  assert.equal(todo.items.find(x=>x.key==='link_placed:x1').queued?.checking,true);assert.equal(todo.count,0);
  for(let c=0;c<6;c++)await trackExchanges({state,fetchImpl:async()=>new Response('',{status:503}),now:new Date(T0+c*6*H),cfg:{}});
  assert.equal(p.exchange.verify_now,true,'the engine keeps the check first in line');
  todo=view.todoItems({generated_at:iso(T0+36*H),attention:[]},{prospects:[p],pending:{},now:T0+36*H});
  const it=todo.items.find(x=>x.key==='link_placed:x1');
  assert.equal(it.queued,null);assert.equal(todo.count,1,'counted again');assert.match(it.note,/could not load that page/);
  const html=view.todoPanel(todo,h,{vaultOpen:true,token:true,now:T0+36*H});
  assert.match(html,/could not load that page/);assert.doesNotMatch(html,/Checking: Autopilot looks for your link/);
});

test('E2E4-4: the runway counts only inboxes that may be sent, and says how many the owner holds',()=>{
  const s={outreach:{ready:60,held_owner:48,sendable_now:12,cap_today:5},history:[]};
  const r=view.runway(s,{now:NOW});
  assert.deepEqual([r.ready,r.held,r.cap,r.days],[12,48,5,2.4]);
  const html=view.pipelinePanel(s,h,{now:NOW});
  assert.match(html,/pg-runway bad/);assert.match(html,/About 2 days of pitches left at 5 a day/);assert.match(html,/48 ready inboxes are held/);
  assert.equal(view.runway({outreach:{ready:10,cap_today:5}},{now:NOW}).days,2,'older summaries without the split are unchanged');
});

const summary=o=>({generated_at:iso(NOW-5.5*H),capabilities:{outreach_mode:'send'},outreach:{mode:'send',sent_today:0,cap_today:12,next_send_at:'2026-12-01T03:00:00Z'},
  stages:{a:{ok:true},b:{ok:true}},attention:[],...o});
test('UX4-3: while stopped the hero never promises a send time; a quiet schedule does not claim "Healthy"',()=>{
  const x=view.heroStatus(summary(),{control:{enabled:false,running:false,run:{conclusion:'success',started:iso(NOW-6*H)}},now:NOW});
  assert.equal(x.title,'Stopped');
  const f=Object.fromEntries(x.facts.map(y=>[y.k,y]));assert.deepEqual([f.next.label,f.next.value],['Sending','Stopped']);assert.match(f.next.note,/Nothing is sent until you press ▶ Run/);
  const stale=view.heroStatus(summary({generated_at:iso(NOW-14*H)}),{now:NOW});
  const g=Object.fromEntries(stale.facts.map(y=>[y.k,y]));
  assert.equal(stale.tone,'bad');assert.equal(g.next.value,'After the next cycle');assert.equal(g.health.value,'No recent cycle');assert.equal(g.health.tone,'bad');
});

test('UX4-4: a run that failed after the last summary turns the hero to "The last run failed", with the run log first',()=>{
  const ctl={enabled:true,running:false,run:{conclusion:'failure',started:iso(NOW-20*60e3),url:'https://github.com/o/r/actions/runs/9'}};
  const x=view.heroStatus(summary(),{control:ctl,now:NOW});
  assert.deepEqual([x.tone,x.title],['warn','The last run failed']);assert.match(x.sub,/Open the run log/);
  const f=Object.fromEntries(x.facts.map(y=>[y.k,y]));assert.equal(f.health.value,'Last run failed');assert.equal(f.health.tone,'bad');assert.equal(f.next.value,'After the next cycle');
  const html=view.heroPanel(summary(),h,{control:ctl,now:NOW,token:true,todo:3,next:{title:'x'}});
  assert.match(html,/class="hero hero-warn"/);assert.match(html,/<a class="hero-next hero-log" href="https:\/\/github\.com\/o\/r\/actions\/runs\/9"[^>]*>Open the run log ↗<\/a>/);
  // 14 h without a published cycle and the runs fail: the failure is named, not "GitHub may have skipped the schedule".
  const old=view.heroStatus(summary({generated_at:iso(NOW-14*H)}),{control:ctl,now:NOW});
  assert.deepEqual([old.tone,old.title],['bad','The last run failed']);assert.doesNotMatch(old.sub,/skipped the schedule/);
  // A failure from before the summary (it was followed by a good cycle) changes nothing; nor does a run in progress.
  assert.equal(view.heroStatus(summary(),{control:{...ctl,run:{...ctl.run,started:iso(NOW-7*H)}},now:NOW}).title,'Working on its own');
  assert.equal(view.heroStatus(summary(),{control:{...ctl,running:true},now:NOW}).tone,'run');
});

test('UX4-2: a rate limit or a dropped /user call is "unknown", never a rejected token; only a 401 is',async()=>{
  control.token.set('tok');
  const mock=status=>{globalThis.fetch=async()=>new Response(JSON.stringify({message:status===403?'API rate limit exceeded':'Bad credentials'}),{status,headers:{'content-type':'application/json','x-ratelimit-remaining':status===403?'0':'10','x-ratelimit-reset':String(Math.floor((Date.now()+30*60e3)/1000))}})};
  mock(403);
  const d=await control.diagnose();
  assert.equal(d.unknown,true);assert.equal(d.rateLimited,true);assert.ok(d.reset>Date.now());assert.match(d.error,/limiting requests from this token until .*your token is fine/);
  assert.doesNotMatch(d.error,/add your control token/);
  globalThis.fetch=async()=>{throw TypeError('Failed to fetch')};
  assert.equal((await control.diagnose()).unknown,true,'a dropped connection');
  mock(401);
  const bad=await control.diagnose();assert.equal(bad.unknown,undefined);assert.equal(bad.valid,false);assert.match(bad.error,/rejected the token/);
  // Without a token the old hint stays.
  control.token.set('');mock(403);await assert.rejects(control.status(),/add your control token to lift it/);
});

test('UX4-2: the whole page under a rate limit keeps the token task away and says the token is fine',async()=>{
  mem.clear();control.token.set('tok');
  globalThis.fetch=async url=>{const json=(b,status=200,hd={})=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json',...hd}});
    if(url==='/data/autopilot.json')return json({generated_at:new Date(Date.now()-H).toISOString(),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{}});
    return json({message:'API rate limit exceeded'},403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.floor((Date.now()+20*60e3)/1000))})};
  const html=await view.renderAutopilot(h);
  assert.doesNotMatch(html,/Your GitHub control token needs a fix/);assert.doesNotMatch(html,/Token rejected by GitHub/);
  control.token.set('');mem.clear();
});

test('S9: a prepared form message that offers a partner site paused since is held, not offered for pasting',()=>{
  const form=(id,partner)=>({id,site:'gearuptogrow.com',domain:id+'.example',status:'form_ready',form_message:{body:'Hello',subject:'S',form_url:`https://${id}.example/contact`,at:iso(NOW-DAY)},
    ...(partner?{exchange:{status:'offered',via:'form',partner_site:partner,partner_page:`https://${partner}/p/`}}:{})});
  const all=[form('a','efficientgptprompts.com'),form('b'),form('c','plantastichaven.com')];
  assert.deepEqual(view.formQueueView(all,{paused:['efficientgptprompts.com']}).map(p=>p.id).sort(),['b','c']);
  assert.equal(view.formsLeft(all,{},{paused:['efficientgptprompts.com']}),2);
  assert.equal(view.formQueueView(all).length,3);
});

test('UX4-1: only ▶ Run (enable) switches a stopped Autopilot on; any other start refuses and changes nothing',async()=>{
  const calls=[];let wf='disabled_manually';
  globalThis.fetch=async(url,init={})=>{const u=new URL(url),json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});calls.push((init.method||'GET')+' '+u.pathname);
    if(u.pathname.endsWith('/workflows/autopilot.yml'))return json({state:wf});if(u.pathname.endsWith('/runs'))return json({workflow_runs:[]});
    if(u.pathname.endsWith('/enable')){wf='active';return new Response(null,{status:204})}if(u.pathname.endsWith('/dispatches'))return new Response(null,{status:204});return json({},404)};
  control.token.set('tok');
  await assert.rejects(control.run(),e=>e.stopped===true&&/press ▶ Run/.test(e.message));
  assert.ok(!calls.some(c=>/^(PUT|POST) /.test(c)),'no PUT /enable, no dispatch');assert.equal(wf,'disabled_manually');
  globalThis.fetch=async()=>{throw TypeError('offline')};
  await assert.rejects(control.run(),e=>e.unknown===true);
  globalThis.fetch=async(url,init={})=>{const u=new URL(url),json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});calls.push((init.method||'GET')+' '+u.pathname);
    if(u.pathname.endsWith('/workflows/autopilot.yml'))return json({state:wf});if(u.pathname.endsWith('/runs'))return json({workflow_runs:[]});
    if(u.pathname.endsWith('/enable')){wf='active';return new Response(null,{status:204})}if(u.pathname.endsWith('/dispatches'))return new Response(null,{status:204});return json({},404)};
  await control.run({enable:true});assert.equal(wf,'active');
  calls.length=0;await control.run();assert.ok(calls.some(c=>c.endsWith('/dispatches'))&&!calls.some(c=>c.endsWith('/enable')),'while on, a plain start just dispatches');
  control.token.set('');
});

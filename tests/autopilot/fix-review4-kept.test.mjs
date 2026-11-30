// Review 4, R4-S3-kept-ttl / R4S-2: a one-tap action kept on the device while Autopilot is stopped (hold 'stopped') is the
// owner's tap still on its way. It is never dropped by the 36 h "dispatched but never applied" limit, so a Pause or a
// "Never contact" tapped before a weekend Stop travels with the ▶ Run on Monday; and once GitHub shows Autopilot switched on
// again (▶ Run on another device, Settings), this device sends the kept actions by itself. No network: GitHub is mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const control=await import('../../public/github-control.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const H=36e5,DAY=864e5,iso=t=>new Date(t).toISOString(),SITE='gearuptofit.com';
const FRIDAY=Date.parse('2026-11-27T18:00:00Z');

/** The mark queueOwnerAction stores while Autopilot is stopped. */
const keptMark=(x,at)=>({x:{...x,at:iso(at)},at:iso(at),sent:false,hold:'stopped'});

test('a kept action survives a weekend Stop; only a dispatched one expires after 36 h',()=>{
  const marks={['site:'+SITE]:keptMark({site:SITE,a:'pause_site'},FRIDAY),'skip:p1':keptMark({id:'p1',a:'skip'},FRIDAY+60e3)};
  const stopped={enabled:false,running:false,state:'disabled_manually'},summary={generated_at:iso(FRIDAY-H),paused_sites:[]};
  const prospects=[{id:'p1',status:'sent',history:[]}];
  for(const hours of [1,24,35,37,62,24*29])
    assert.deepEqual(Object.keys(view.prunePending(marks,{prospects,paused:[],summary,control:stopped,now:FRIDAY+hours*H})).sort(),['site:'+SITE,'skip:p1'],`kept at +${hours} h`);
  assert.deepEqual(view.prunePending(marks,{prospects,paused:[],summary,control:stopped,now:FRIDAY+31*DAY}),{},'a 30-day safety limit');
  // A lost dispatch set back to unsent is kept the same way (it is resent, not forgotten).
  const lost={k:{x:{site:SITE,a:'pause_site'},at:iso(FRIDAY),sent:false,lost:true,tries:1}};
  assert.ok(view.prunePending(lost,{paused:[],summary,control:stopped,now:FRIDAY+3*DAY}).k);
  // A dispatched mark that no run applied still expires after 36 h (the task shows again).
  const sent={k:{x:{site:SITE,a:'pause_site'},at:iso(FRIDAY),sent:true,d:'aaaaaaaaaaaaaaaa',sent_at:iso(FRIDAY)}};
  assert.deepEqual(view.prunePending(sent,{paused:[],summary,control:null,now:FRIDAY+37*H}),{});
  // Kept marks still leave once the data shows them (the site is paused) or a run acknowledged them.
  assert.deepEqual(Object.keys(view.prunePending(marks,{prospects:[{id:'p1',status:'owner_skipped'}],paused:[SITE],summary,control:stopped,now:FRIDAY+62*H})),[]);
});

test('▶ Run on Monday (+62 h) carries the pause and the skip tapped on Friday',async()=>{
  const calls=[];let wf='disabled_manually';
  globalThis.fetch=async(url,init={})=>{const u=new URL(url),json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});calls.push({method:init.method||'GET',path:u.pathname,body:init.body?JSON.parse(init.body):null});
    if(u.pathname.endsWith('/workflows/autopilot.yml'))return json({state:wf});if(u.pathname.endsWith('/runs'))return json({workflow_runs:[]});
    if(u.pathname.endsWith('/enable')){wf='active';return new Response(null,{status:204})}if(u.pathname.endsWith('/dispatches'))return new Response(null,{status:204});return json({},404)};
  control.token.set('tok');
  const marks={['site:'+SITE]:keptMark({site:SITE,a:'pause_site'},FRIDAY),'skip:p1':keptMark({id:'p1',a:'skip'},FRIDAY+60e3)};
  const kept=view.prunePending(marks,{prospects:[{id:'p1',status:'sent'}],paused:[],summary:{generated_at:iso(FRIDAY-H),paused_sites:[]},control:{enabled:false},now:FRIDAY+62*H});
  const r=await control.run({pending:view.unsentMarks(kept).map(m=>m.x),key:'vault-key-for-kept-tests-0123',enable:true});
  assert.equal(r.count,2);
  const d=calls.find(c=>c.path.endsWith('/dispatches'));
  const sentActs=JSON.parse(d.body.inputs.owner_actions);
  assert.deepEqual(sentActs.map(x=>x.a),['pause_site','skip']);assert.equal(sentActs[0].site,SITE);
  control.token.set('');
});

test('kept actions go out by themselves once GitHub shows Autopilot switched on again (Run pressed on another device)',async()=>{
  mem.clear();control.token.set('tok');
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:keptMark({site:SITE,a:'pause_site'},Date.now()-40*H)}));
  const calls=[];
  globalThis.fetch=async(url,init={})=>{const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
    calls.push({method:init.method||'GET',url,body:init.body?JSON.parse(init.body):null});
    if(url==='/data/autopilot.json')return json({generated_at:new Date(Date.now()-H).toISOString(),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},paused_sites:[]});
    const u=new URL(url,'https://x');
    if(u.pathname.endsWith('/workflows/autopilot.yml'))return json({state:'active'});
    if(u.pathname.endsWith('/runs'))return json({workflow_runs:[{id:9,status:'completed',conclusion:'success',run_started_at:new Date(Date.now()-50*60e3).toISOString(),updated_at:new Date(Date.now()-40*60e3).toISOString()}]});
    if(u.pathname==='/user')return json({login:'owner'});if(u.pathname.endsWith('/actions/secrets'))return json({secrets:[]});
    if(u.pathname.endsWith('/enable'))return new Response(null,{status:204});if(u.pathname.endsWith('/dispatches'))return new Response(null,{status:204});
    return json({},404)};
  let reloads=0;view.bindAutopilot(async()=>{reloads++});
  const html=await view.renderAutopilot(h);
  assert.match(html,/kept while Autopilot was stopped: sending it now that it is on again/);
  for(let i=0;i<50&&!calls.some(c=>c.url.endsWith('/dispatches'));i++)await new Promise(r=>setTimeout(r,10));
  const d=calls.find(c=>c.url.endsWith('/dispatches'));
  assert.ok(d,'the kept pause was dispatched without a tap');
  assert.deepEqual(JSON.parse(d.body.inputs.owner_actions).map(x=>[x.site,x.a]),[[SITE,'pause_site']]);
  const after=JSON.parse(mem.get('linkforge-owner-actions'))['site:'+SITE];
  assert.equal(after.sent,true);assert.equal(after.hold,'');
  control.token.set('');mem.clear();
});

test('kept actions are never sent while Autopilot is still stopped, and the note says Run on this device carries them',()=>{
  const marks={k:keptMark({site:SITE,a:'pause_site'},FRIDAY)};
  assert.equal(view.resendDue(marks),true);assert.equal(view.resendDue({k:{...marks.k,sent:true}}),false);
  assert.equal(view.resendDue({k:{...marks.k,hold:'error'}}),false,'a failed send waits for Send now');
  const item={key:'site:x',prio:20,tone:'urgent',kind:'decision',title:'t',count:1,actions:[],queued:marks.k};
  const html=view.todoPanel({items:[item],count:0},h,{marks,now:FRIDAY+H,stopped:true,vaultOpen:true});
  assert.match(html,/kept on this device until Autopilot runs again: ▶ Run on this device takes it along/);
});

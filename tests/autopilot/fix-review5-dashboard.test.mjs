// Review 5, dashboard. No network: fetch is injected, the DOM is a stub (the browser checks are Playwright scripts kept with
// the review's screenshots).
//  R5UI-2  a return link whose page could not be loaded offers no "I placed it" (a tap there could do nothing).
//  R5UI-3  a quoted reply carries all the text Autopilot stored, so a fee named late in it is on screen.
//  R5UI-4  actions kept while Autopilot was stopped are described from what GitHub says now, never "sending now" when nothing is.
//  R5UI-5  a save that cannot start a run never shows "started Autopilot", not even for one render.
//  R5UI-6  a failed run is never said to have sent nothing.
//  R5UI-7  a run that timed out or could not start is a failed run too.
//  R5UI-8  the stacked-table labels use the theme's muted ink.
//  R5E-3   "Mark handled" says which published data was on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
globalThis.nacl=require('tweetnacl');
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
const handlers={};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(t,f){(handlers[t]??=[]).push(f)}};
globalThis.confirm=()=>true;
// The Settings form, as the submit handler reads it.
globalThis.FormData=class{constructor(f){this.values=f.values||{}}get(k){return this.values[k]??null}};
const realSetTimeout=globalThis.setTimeout;
globalThis.setTimeout=(f,ms,...a)=>{const t=realSetTimeout(f,ms,...a);if(ms>=10000)t.unref?.();return t};
const realNow=Date.now;let skew=0;Date.now=()=>realNow()+skew;
const view=await import('../../public/autopilot-panels.js');
const control=await import('../../public/github-control.js');
const {sealJson}=await import('../../scripts/autopilot/vault.mjs');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const DAY=864e5,H=36e5,iso=t=>new Date(t).toISOString(),NOW=Date.parse('2026-11-30T21:30:00Z'),SITE='gearuptofit.com';
const renders=[];
view.bindAutopilot(async()=>{const html=await view.renderAutopilot(h);renders.push(html);return html});
async function click(ap,extra={}){
  const b={dataset:{ap,...extra},getAttribute:()=>null};
  for(const f of handlers.click||[])await f({target:{closest:s=>s==='[data-ap]'?b:null,id:''}});
}
const json=(b,s=200,hd={})=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json',...hd}});

// ---- R5UI-2 ----
test('R5UI-2: "could not load that page" keeps Copy HTML / Open your page but offers no "I placed it"; a check that found nothing still does',()=>{
  const x=o=>({status:'their_link_live',partner_site:'plantastichaven.com',partner_page:'https://plantastichaven.com/p/',partner_title:'Purple plants',their_url:'https://late.example/a/',owed_by:iso(NOW+2*DAY),...o});
  const p=o=>({id:'p00005',site:SITE,domain:'late.example',status:'won',history:[],exchange:x(o)});
  const tried=view.todoItems({},{prospects:[p({owner_placed_at:iso(NOW-10*H),verify_now:true,return_checked_at:iso(NOW-H)})],now:NOW});
  const it=tried.items[0];
  assert.match(it.note,/could not load that page/);assert.equal(tried.count,1,'still a counted task');
  assert.deepEqual(it.actions.map(a=>a.a||a.type),['copyopen'],'no button whose tap the next render drops');
  const html=view.todoPanel(tried,h,{now:NOW,vaultOpen:true,token:true});
  assert.doesNotMatch(html,/data-act="link_placed"/);assert.match(html,/Copy HTML &amp; open your page/);
  const checked=view.todoItems({},{prospects:[p({owner_placed_at:iso(NOW-10*H),verify_checked_at:iso(NOW-H),return_checked_at:iso(NOW-H)})],now:NOW}).items[0];
  assert.deepEqual(checked.actions.map(a=>a.a||a.type),['copyopen','link_placed']);
});

// ---- R5UI-3 ----
test('R5UI-3: the to-do quote carries the whole stored reply, so a fee named after 240 characters is on screen',()=>{
  const text='Hi Alex, thanks for reaching out about the guide. We looked at it with the team and we think it would make a genuinely useful addition for our readers, many of whom are beginners who keep asking us exactly this question. Before we go ahead, one thing: we do charge $45 for each link we add to an existing article, payable by PayPal. Let me know if that works and I will add it this week.';
  assert.ok(text.indexOf('$45')>240&&text.length<600);
  const p={id:'p00001',site:SITE,domain:'feepub.example',status:'positive',needs_owner:true,condition:'paid',awaiting_us:true,last_reply_at:iso(NOW-H),
    history:[{type:'reply',at:iso(NOW-H),excerpt:text,condition:'paid'}]};
  const m=view.todoItems({},{prospects:[p],now:NOW}),it=m.items[0];
  assert.equal(it.quote,text);assert.equal(it.quoteCut,false);
  const html=view.todoPanel(m,h,{now:NOW,vaultOpen:true,token:true});
  assert.match(html,/\$45 for each link/);assert.match(html,/Show the whole reply/);
  // Autopilot keeps 600 characters of a reply: one that long may go on in Gmail, and says so.
  const long='x'.repeat(320)+' we charge $45 '+'y'.repeat(265);assert.equal(long.length,600);
  const q=view.todoItems({},{prospects:[{...p,history:[{type:'reply',at:iso(NOW-H),excerpt:long,condition:'paid'}]}],now:NOW});
  assert.equal(q.items[0].quoteCut,true);
  const qh=view.todoPanel(q,h,{now:NOW,vaultOpen:true,token:true});
  assert.match(qh,/y…”/,'ends with an ellipsis');assert.match(qh,/Show more of the reply/);assert.match(qh,/we charge \$45/);
});

// ---- R5UI-6 / R5UI-7 ----
const summary=o=>({generated_at:iso(NOW-3*H),capabilities:{outreach_mode:'send'},outreach:{mode:'send',sent_today:0,cap_today:12},stages:{a:{ok:true}},attention:[],...o});
test('R5UI-6: a failed run is never said to have sent nothing (it may have sent before it failed)',()=>{
  const x=view.heroStatus(summary(),{control:{enabled:true,running:false,run:{conclusion:'failure',started:iso(NOW-20*60e3),url:'https://github.com/x/y/actions/runs/1'}},now:NOW});
  assert.equal(x.title,'The last run failed');
  const f=Object.fromEntries(x.facts.map(y=>[y.k,y]));
  assert.doesNotMatch(f.next.note,/nothing was sent/i);
  assert.match(f.next.note,/any emails it sent are read back from Gmail's Sent folder next cycle/);
});
test('R5UI-7: a run that timed out or could not start is reported as a failed run, with its conclusion named',()=>{
  for(const [c,word] of [['timed_out','timed out'],['startup_failure','could not start'],['action_required','waits for approval']])for(const age of [3,15]){
    const x=view.heroStatus(summary({generated_at:iso(NOW-age*H)}),{control:{enabled:true,running:false,run:{conclusion:c,started:iso(NOW-20*60e3),url:'https://github.com/x/y/actions/runs/1'}},now:NOW});
    assert.equal(x.failedRun,true,`${c}, ${age} h`);assert.equal(x.title,'The last run failed');assert.doesNotMatch(x.sub,/skipped the schedule/);
    const f=Object.fromEntries(x.facts.map(y=>[y.k,y]));assert.equal(f.health.value,'Last run failed');assert.match(f.health.note,new RegExp(word));
    assert.equal(x.runLog,'https://github.com/x/y/actions/runs/1');
  }
  for(const c of ['success','cancelled','skipped','neutral',null])
    assert.equal(view.heroStatus(summary(),{control:{enabled:true,running:false,run:{conclusion:c,started:iso(NOW-20*60e3)}},now:NOW}).failedRun,false,String(c));
});

// ---- R5UI-8 ----
test('R5UI-8: the labels of stacked tables use the theme\'s muted ink (light 4.5:1 and dark), not a fixed light grey',()=>{
  const css=readFileSync(new URL('../../public/styles.css',import.meta.url),'utf8');
  const tokens=css.indexOf(':root{--bg:#f6f8fa;--card:#fff;--card2');assert.ok(tokens>0);
  const rule=css.indexOf('.ap-stack td[data-th]::before{color:var(--muted)}');
  assert.ok(rule>tokens,'a later rule in the themed block wins over the fixed #919ba6');
  // --muted in light mode (#66727f) on white.
  const lum=hex=>{const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]};
  const muted=css.slice(tokens).match(/--muted:(#[0-9a-f]{6})/)[1];assert.ok((1.05)/(lum(muted)+0.05)>=4.5,muted);
});

// ---- R5UI-4 ----
const keptMark=(x,at)=>({x:{...x,at:iso(at)},at:iso(at),sent:false,hold:'stopped'});
test('R5UI-4: the kept-action note and cards follow what GitHub says now: unknown, a run in progress, about to send, stopped',()=>{
  const marks={['site:'+SITE]:keptMark({site:SITE,a:'pause_site'},NOW-H),'decided:w':keptMark({id:'w',a:'decided'},NOW-H)};
  const item={key:'decided:w',prio:20,tone:'urgent',kind:'decision',title:'w.example said yes',count:1,actions:[],queued:marks['decided:w']};
  const panel=keptAt=>view.todoPanel({items:[item],count:0},h,{marks,now:NOW,stopped:keptAt==='stopped',vaultOpen:true,keptAt});
  const unknown=panel('unknown');
  assert.doesNotMatch(unknown,/sending them now/);assert.doesNotMatch(unknown,/\(Autopilot is stopped\)/);
  assert.match(unknown,/2 actions kept on this device while Autopilot was stopped\. GitHub could not be asked whether Autopilot is on, so they wait here/);
  const running=panel('running');
  assert.match(running,/2 actions kept while Autopilot was stopped: sent when the current run ends/);assert.doesNotMatch(running,/sending them now/);
  assert.match(running,/Kept on this device: sent when the current run ends/);
  const sending=panel('sending');assert.match(sending,/sending them now that it is on again/);
  const stopped=panel('stopped');assert.match(stopped,/\(Autopilot is stopped\)/);
  // Sites and Prospects say the same.
  const rows=view.siteRows({sites:[{domain:SITE}],paused_sites:[]},{pending:marks});
  assert.doesNotMatch(view.sitesPanel(rows,h,{keptAt:'unknown'}),/title="Autopilot is stopped/);
  assert.match(view.sitesPanel(rows,h,{keptAt:'stopped'}),/Pause requested · on ▶ Run/);
  const p={id:'w',status:'sent',domain:'w.example'},skip={'skip:w':keptMark({id:'w',a:'skip'},NOW-H)};
  assert.match(view.skipControl(p,skip,h,{keptAt:'stopped'}),/Never contact: kept on this device until ▶ Run/);
  assert.match(view.skipControl(p,{'skip:w':{...skip['skip:w'],hold:'',sent:true}},h),/Never contact: queued for the next run/);
});
test('R5UI-4: on the page, a rate-limited GitHub never reads as "sending them now"',async()=>{
  mem.clear();skew+=60*60e3;control.token.set('tok');
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:keptMark({site:SITE,a:'pause_site'},Date.now()-H)}));
  const calls=[];
  globalThis.fetch=async(url,init={})=>{calls.push((init.method||'GET')+' '+url);
    if(url==='/data/autopilot.json')return json({generated_at:iso(Date.now()-H),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},paused_sites:[],sites:[{domain:SITE}]});
    if(String(url).startsWith('/data/'))return new Response('',{status:404});
    return json({message:'API rate limit exceeded'},403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.floor(Date.now()/1000)+1800)})};
  const html=await view.renderAutopilot(h);
  assert.doesNotMatch(html,/sending (it|them) now/);assert.match(html,/GitHub could not be asked whether Autopilot is on/);
  assert.ok(!calls.some(c=>/^(PUT|POST) /.test(c)),'nothing sent');
  control.token.set('');
});

// ---- R5UI-5 ----
test('R5UI-5: "Save & run now" while Autopilot was stopped on another device never shows "started Autopilot", even for one render',async()=>{
  mem.clear();skew+=60*60e3;control.token.set('tok');
  const kp=globalThis.nacl.box.keyPair();let wf='active';const writes=[];
  globalThis.fetch=async(url,init={})=>{const method=init.method||'GET';
    if(url==='/data/autopilot.json')return json({generated_at:iso(Date.now()-H),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},setup:[]});
    if(String(url).startsWith('/data/'))return new Response('',{status:404});
    const p=new URL(url).pathname;
    if(p==='/user')return json({login:'owner'});
    if(p.endsWith('/actions/secrets/public-key'))return json({key_id:'k1',key:Buffer.from(kp.publicKey).toString('base64')});
    if(/\/actions\/secrets\/[A-Z_]+$/.test(p)&&method==='PUT'){writes.push(p.split('/').pop());return new Response(null,{status:201})}
    if(p.endsWith('/actions/secrets'))return json({secrets:['LINKFORGE_SETTINGS','LINKFORGE_DATA_KEY'].map(name=>({name,updated_at:iso(Date.now()-DAY)}))});
    if(p.endsWith('/workflows/autopilot.yml'))return json({state:wf});
    if(p.endsWith('/runs'))return json({workflow_runs:[]});
    if(p.endsWith('/enable')||p.endsWith('/dispatches')){writes.push(p.split('/').pop());return new Response(null,{status:204})}
    return json({message:'Not Found'},404)};
  await view.renderAutopilot(h); // the page sees Autopilot on (checking the token's Actions permission re-enables it once)
  wf='disabled_manually';        // ... then it is stopped from another device
  renders.length=0;writes.length=0;
  for(const f of handlers.submit||[])await f({target:{id:'ap-connect-form',values:{DATAFORSEO_PASSWORD:'new-api-password'},matches:()=>false,closest:()=>null},preventDefault(){}});
  assert.deepEqual(writes,['DATAFORSEO_PASSWORD'],'only the secret: no enable, no dispatch');
  assert.ok(renders.length>=2);
  for(const r of renders)assert.doesNotMatch(r,/started Autopilot/,'no render claims a run started');
  assert.match(renders.at(-1),/role="status">Saved 1 item\. Autopilot is stopped, so no run was started: press ▶ Run to start it again\./);
  control.token.set('');
});

// ---- R5E-3 (dashboard side) ----
test('R5E-3: "Mark handled" carries the generated_at of the data on screen; the public input names nobody',async()=>{
  mem.clear();skew+=60*60e3;control.token.set('tok');
  const KEY='review5-dashboard-test-key-0123',G=iso(Date.now()-H);
  const p={id:'p00001',site:SITE,domain:'feepub.example',status:'positive',needs_owner:true,condition:'paid',awaiting_us:true,last_reply_at:iso(Date.now()-2*H),
    history:[{type:'reply',at:iso(Date.now()-2*H),shown_at:G,excerpt:'We charge $45 per link.',condition:'paid'}]};
  const files={'/data/autopilot.json':{generated_at:G,capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},paused_sites:[]},'/data/vault.json':await sealJson(JSON.stringify({prospects:{p00001:p}}),KEY)};
  const dispatched=[];
  globalThis.fetch=async(url,init={})=>{if(files[url])return json(files[url]);if(String(url).startsWith('/data/'))return new Response('',{status:404});
    const u=new URL(url);
    if(u.pathname==='/user')return json({login:'owner'});if(u.pathname.endsWith('/actions/secrets'))return json({secrets:[]});
    if(u.pathname.endsWith('/workflows/autopilot.yml'))return json({state:'active'});if(u.pathname.endsWith('/runs'))return json({workflow_runs:[]});
    if(u.pathname.endsWith('/enable'))return new Response(null,{status:204});
    if(u.pathname.endsWith('/dispatches')){dispatched.push(JSON.parse(init.body).inputs.owner_actions);return new Response(null,{status:204})}
    return json({message:'Not Found'},404)};
  mem.set('linkforge-autopilot-key',KEY);
  const html=await view.renderAutopilot(h);assert.match(html,/feepub\.example said yes, with a condition/);
  await click('do',{act:'decided',id:'p00001'});await click('resend');
  assert.equal(dispatched.length,1);
  const sent=JSON.parse(dispatched[0]);
  assert.deepEqual(Object.keys(sent[0]).sort(),['a','at','seen','t']);assert.equal(sent[0].seen,G);assert.equal(sent[0].a,'decided');
  assert.doesNotMatch(dispatched[0],/feepub|p00001/);
  // The payload keeps `seen` only for "decided".
  assert.deepEqual(control.ownerActionList([{id:'p1',a:'skip',seen:G}]),[{id:'p1',a:'skip'}]);
  control.token.set('');
});

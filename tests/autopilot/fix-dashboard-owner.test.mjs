// Owner actions on the dashboard: a dispatch GitHub cancelled while it waited is found and sent again (never shown as
// "queued" for 36 h), a dispatch a run acknowledged is dropped and never replayed by another device, a site shows as paused
// only once the summary says so, Stop is never undone by a one-tap action, "I placed it" says what the check found, and the
// hero counts drafts in drafts mode. No network: fetch is injected, the DOM is a stub.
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
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const NOW=Date.parse('2026-11-30T16:00:00Z'),M=60e3,H=36e5,iso=t=>new Date(t).toISOString();
const SITE='gearuptofit.com';

test('a dispatch GitHub cancelled while it waited is set back to unsent and sent again; nothing is replayed once a run acknowledged it',()=>{
  // 10:05 the owner pauses a site while a cycle runs; the dispatch waits; the :23 cron run replaces it (GitHub's documented rule).
  const pause={x:{site:SITE,a:'pause_site',at:iso(NOW-60*M)},at:iso(NOW-60*M),sent:true,d:'aaaaaaaaaaaaaaaa',sent_at:iso(NOW-59*M)};
  const marks={['site:'+SITE]:pause};
  // The cycle that was running when the owner tapped published at NOW-50 min, after the dispatch, without applying it.
  const summary=over=>({generated_at:iso(NOW-50*M),paused_sites:[],owner_actions:{at:iso(NOW-5*H),applied:1,recent:[{input:'bbbbbbbbbbbbbbbb',at:iso(NOW-5*H)}]},...over});
  // While a run is queued or running, or the latest one finished in the last 5 minutes (its results may still be deploying): wait.
  for(const control of [{enabled:true,running:true,run:{started:iso(NOW-50*M)}},{enabled:true,running:false,run:{started:iso(NOW-12*M),updated:iso(NOW-3*M)}},null,{error:'rate limit'}])
    assert.equal(view.prunePending(marks,{summary:summary(),paused:[],control,now:NOW})['site:'+SITE].sent,true,JSON.stringify(control));
  // The :23 cron run that replaced it finished 30 minutes ago and nothing applied the pause: lost, so unsent again.
  const idle={enabled:true,running:false,run:{started:iso(NOW-31*M),updated:iso(NOW-30*M),conclusion:'success',event:'schedule'}};
  const lost=view.prunePending(marks,{summary:summary(),paused:[],control:idle,now:NOW})['site:'+SITE];
  assert.deepEqual([lost.sent,lost.lost],[false,true]);assert.deepEqual(view.unsentMarks({k:lost}).map(m=>m.x.site),[SITE]);
  // No cycle published since the dispatch: wait up to an hour (a cycle may have crashed), then send it again.
  const quiet={generated_at:iso(NOW-2*H),paused_sites:[]};
  assert.equal(view.prunePending({k:{...pause,sent_at:iso(NOW-30*M)}},{summary:quiet,control:idle,paused:[],now:NOW}).k.sent,true);
  assert.equal(view.prunePending({k:{...pause,sent_at:iso(NOW-61*M)}},{summary:quiet,control:idle,paused:[],now:NOW}).k.lost,true);
  // A run that published this exact dispatch's digest acknowledged it: dropped, whatever the data shows.
  assert.deepEqual(view.prunePending(marks,{summary:summary({owner_actions:{recent:[{input:'aaaaaaaaaaaaaaaa',at:iso(NOW-20*M)}]}}),paused:[],control:idle,now:NOW}),{});
  // A sent, unacknowledged mark is never part of the next dispatch (the old "send everything pending" replayed stale actions).
  assert.deepEqual(view.unsentMarks(marks),[]);
});

test('another device: an action this phone sent that a run applied is dropped, never replayed over a newer decision',()=>{
  // 08:00 phone: resume (sent, digest d1). 10:00 desktop: pause (applied). 13:00 the phone opens: the summary acknowledges d1.
  const resume={x:{site:SITE,a:'resume_site',at:iso(NOW-8*H)},at:iso(NOW-8*H),sent:true,d:'d1d1d1d1d1d1d1d1',sent_at:iso(NOW-8*H)};
  const summary={generated_at:iso(NOW-60*M),paused_sites:[SITE],owner_actions:{recent:[{input:'d1d1d1d1d1d1d1d1',at:iso(NOW-7.8*H)},{input:'d2d2d2d2d2d2d2d2',at:iso(NOW-6*H)}]}};
  assert.deepEqual(view.prunePending({['site:'+SITE]:resume},{summary,paused:[SITE],control:{enabled:true,running:false},now:NOW}),{},'acknowledged: dropped although the data shows the site paused');
  // An old "decided" acknowledged before a new fee request arrived is dropped too, so the new request stays on the to-do.
  const decided={x:{id:'w',a:'decided',at:iso(NOW-8*H)},at:iso(NOW-8*H),sent:true,d:'d1d1d1d1d1d1d1d1'};
  const w={id:'w',site:SITE,domain:'w.example',status:'positive',needs_owner:true,awaiting_us:true,condition:'paid',last_reply_at:iso(NOW-2*H)};
  assert.deepEqual(view.prunePending({'decided:w':decided},{prospects:[w],summary,now:NOW}),{});
  const m=view.todoItems({},{prospects:[w],pending:{},now:NOW});assert.equal(m.items[0].key,'decided:w');assert.equal(m.items[0].queued,null);
});

test('Sites: a requested pause is not shown as Paused until the summary lists the site; a lost one says it is sent again',()=>{
  const s={sites:[{domain:SITE,eligible:20}],paused_sites:[],best_urls:[]};
  const sent={x:{site:SITE,a:'pause_site'},at:iso(NOW-60*M),sent:true},lost={...sent,sent:false,lost:true},kept={...sent,sent:false,hold:'stopped'};
  // A lost one is sent again by the page when GitHub shows Autopilot on and idle ('sending'); in any other state it says what
  // happens instead (R6UI-2, fix-review6-control.test.mjs).
  for(const [q,word,keptAt] of [[sent,'next run','stopped'],[lost,'resending','sending'],[kept,'on ▶ Run','stopped']]){
    const rows=view.siteRows(s,{pending:{['site:'+SITE]:q}});assert.equal(rows[0].paused,false);
    const html=view.sitesPanel(rows,h,{s,keptAt});assert.match(html,new RegExp(`Pause requested · ${word.replace(/[▶]/g,'.')}`));assert.ok(!/tag amber">Paused/.test(html));assert.match(html,/1 sites\. A paused/);
  }
  const done=view.siteRows({...s,paused_sites:[SITE]},{pending:{}});assert.equal(done[0].paused,true);
});

test('Stop is never undone by a one-tap action: the to-do says the actions wait for Run, with the Run button',()=>{
  const kept={'decided:w':{x:{id:'w',a:'decided'},at:iso(NOW-M),sent:false,hold:'stopped'}};
  const item={key:'decided:w',prio:20,tone:'urgent',kind:'decision',title:'w.example said yes',count:1,actions:[],queued:kept['decided:w']};
  const html=view.todoPanel({items:[item],count:0},h,{marks:kept,now:NOW,stopped:true,vaultOpen:true});
  assert.match(html,/<b>Autopilot is stopped\.<\/b> 1 action you tapped is kept on this device until Autopilot runs again: ▶ Run on this device takes it along/);
  assert.match(html,/data-ap="run">▶ Run now<\/button>/);assert.match(html,/Kept on this device: applied when you press ▶ Run on this device, or sent from here once Autopilot is on again \(Autopilot is stopped\)/);
  assert.ok(!/not sent to Autopilot yet/.test(html),'not reported as a failure');
  // The hero keeps saying Stopped.
  assert.equal(view.heroStatus({generated_at:iso(NOW-H)},{control:{enabled:false,running:false},now:NOW}).title,'Stopped');
});

test('the whole page while stopped: GitHub says disabled_manually, the to-do explains that actions wait for Run',async()=>{
  mem.clear();control.token.set('tok');
  const calls=[];
  globalThis.fetch=async(url,init={})=>{const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});calls.push((init.method||'GET')+' '+url);
    if(url==='/data/autopilot.json')return json({generated_at:new Date(Date.now()-H).toISOString(),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{}});
    const u=new URL(url,'https://x');
    if(u.pathname.endsWith('/autopilot.yml'))return json({state:'disabled_manually'});if(u.pathname.endsWith('/runs'))return json({workflow_runs:[]});
    if(u.pathname==='/user')return json({login:'owner'});if(u.pathname.endsWith('/actions/secrets'))return json({secrets:[]});
    return json({},404)};
  const html=await view.renderAutopilot(h);
  assert.match(html,/<h2 id="hero-title">Stopped<\/h2>/);assert.match(html,/Autopilot is stopped\.<\/b> One-tap actions are kept on this device until Autopilot runs again \(▶ Run on this device takes them along\)/);
  assert.ok(!calls.some(c=>/^(PUT|POST) /.test(c)),'rendering never enables or dispatches');
  control.token.set('');mem.clear();
});

test('"I placed it": a check after the tap that found nothing says so and offers the button again; a pending check is shown as checking',()=>{
  const x=o=>({status:'their_link_live',partner_site:'plantastichaven.com',partner_page:'https://plantastichaven.com/p/',partner_title:'Purple plants',their_url:'https://late.example/a/',owed_by:iso(NOW-2*86400e3),...o});
  const p=o=>({id:'late',site:SITE,domain:'late.example',status:'won',history:[],exchange:x(o)});
  const checked=view.todoItems({},{prospects:[p({owner_placed_at:iso(NOW-3*H),verify_checked_at:iso(NOW-H),return_checked_at:iso(NOW-H)})],now:NOW}).items[0];
  assert.match(checked.note,/^Checked 1 h ago: your link to their article was not found on that page yet/);assert.equal(checked.queued,null);
  assert.deepEqual(checked.actions.map(a=>a.a||a.type),['copyopen','link_placed']);
  const html=view.todoPanel({items:[checked],count:1},h,{now:NOW,vaultOpen:true});assert.match(html,/<p class="td-detail td-checked">Checked 1 h ago/);
  // The tap reached the vault (verify_now) but no check ran yet: "checking", out of the count.
  const waiting=view.todoItems({},{prospects:[p({owner_placed_at:iso(NOW-10*M),verify_now:true})],now:NOW});
  assert.equal(waiting.items[0].queued.checking,true);assert.equal(waiting.count,0);
  assert.match(view.todoPanel(waiting,h,{now:NOW,vaultOpen:true}),/Checking: Autopilot looks for your link on that page in its next run/);
  // A mark is dropped once a check ran after it, found or not.
  assert.equal(view.actionShown({id:'late',a:'link_placed'},{byId:new Map([['late',p({verify_checked_at:iso(NOW-H)})]]),since:iso(NOW-2*H)}),true);
  assert.equal(view.actionShown({id:'late',a:'link_placed'},{byId:new Map([['late',p({verify_checked_at:iso(NOW-3*H)})]]),since:iso(NOW-2*H)}),false);
});

test('hero: drafts mode counts drafts; the sub-line names the next task',()=>{
  const s={generated_at:iso(NOW-H),capabilities:{outreach_mode:'draft',daily_send_cap:12},outreach:{mode:'draft',sent_today:0,drafted_today:3,cap_today:12}};
  const f=view.heroStatus(s,{now:NOW}).facts.find(x=>x.k==='sent');assert.deepEqual([f.label,f.value],['Drafted today','3 / 12']);
  const x=view.heroStatus({generated_at:iso(NOW-H)},{now:NOW,todo:2,next:{title:'fee.example said yes, with a condition: fee'}});
  assert.equal(x.sub,'2 things on your to-do list. Next: fee.example said yes, with a condition: fee');
  assert.match(view.heroPanel({generated_at:iso(NOW-H)},h,{now:NOW,todo:2,next:{title:'t'}}),/data-ap="goto-todo">Go to your to-do list →<\/button>/);
});

test('funding: "Connect" when no DataForSEO login is saved, "Top up" when it is',()=>{
  const s=status=>({capabilities:{connections:{dataforseo:{status}}},attention:[{level:'warn',code:'prospect_inflow_low',message:'No new publisher addresses.'}]});
  assert.match(view.todoItems(s('missing'),{now:NOW}).items.find(x=>x.key==='funding').title,/^Connect DataForSEO or add a Brave Search key/);
  assert.match(view.todoItems(s('connected'),{now:NOW}).items.find(x=>x.key==='funding').title,/^Top up DataForSEO/);
});

test('to-do controls carry ids from the item key, so focus survives a refresh that reorders the list',()=>{
  const it=(key,prio)=>({key,prio,tone:'warn',kind:'reply',title:key,count:1,queued:null,actions:[{type:'link',href:'https://mail.google.com/x',label:'Open'},{type:'do',a:'decided',id:key.split(':')[1],label:'Mark handled'}]});
  const a=view.todoPanel({items:[it('decided:one',1),it('decided:two',2)],count:2},h,{now:NOW}),b=view.todoPanel({items:[it('decided:two',1),it('decided:one',2)],count:2},h,{now:NOW});
  for(const html of [a,b]){assert.match(html,/id="td-decided_one-decided" data-ap="do" data-act="decided" data-id="one"/);assert.match(html,/id="td-decided_two-link"/)}
  const ids=html=>[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);assert.equal(new Set(ids(a)).size,ids(a).length,'unique');
  const q=view.todoPanel({items:[{...it('decided:one',1),queued:{x:{id:'one',a:'decided'},at:iso(NOW),sent:true}}],count:0},h,{now:NOW});
  assert.match(q,/<p class="td-queued" tabindex="-1" id="tdq-decided_one"/,'the queued note focused after a tap has an id too');
});

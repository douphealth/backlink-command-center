// DASH-6: the unlocked Prospects table lists every engine status in its filter (owner_skipped, lost, delivery_uncertain,
// form_submitted, form_skipped, stale_asset were missing), sorts them after the live conversations instead of above positive
// and won, says when it shows only the first 200, and a search (domain, email or page URL) finds any publisher.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
const handlers={};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(t,f){(handlers[t]??=[]).push(f)}};
const view=await import('../../public/autopilot-view.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,statusTag:s=>`<span class="tag blue">${escapeHTML(s)}</span>`};

const ENGINE=['owner_skipped','lost','delivery_uncertain','form_submitted','form_skipped','stale_asset'];
const p=(id,status,extra={})=>({id,status,domain:`${id}.example`,page_url:`https://${id}.example/page`,score:50,...extra});
const all=[p('a','owner_skipped'),p('b','stale_asset'),p('c','form_skipped'),p('d','form_submitted'),p('e','delivery_uncertain'),p('f','lost'),p('g','positive'),p('h','won'),
  p('i','rejected'),p('j','weird_new_status'),p('k','sent'),p('l','replied')];

test('every engine status is in the filter, and none sorts above a live conversation',()=>{
  for(const st of ENGINE)assert.ok(view.STATUS_ORDER.includes(st),st);
  const order=view.prospectView(all,'all').map(x=>x.status);
  assert.deepEqual(order.slice(0,2),['positive','won'],'live conversations first');
  assert.ok(order.indexOf('lost')<order.indexOf('replied'),'a lost link right after won');
  assert.ok(order.indexOf('sent')<order.indexOf('delivery_uncertain'));
  assert.ok(order.indexOf('owner_skipped')>order.indexOf('replied')&&order.indexOf('stale_asset')<order.indexOf('rejected'));
  assert.equal(order.at(-1),'weird_new_status','an unknown status goes last');
  const opts=view.prospectFilterOptions(all,'all');
  for(const st of ENGINE)assert.match(opts,new RegExp(`<option value="${st}"`),st);
  assert.match(opts,/<option value="delivery_uncertain" >Sent, outcome unknown \(1\)<\/option>/);
});

test('lost and an uncertain delivery are amber, not red or blue',()=>{
  assert.match(view.prospectTag('lost',h),/tag amber[^>]*>Lost</);
  assert.match(view.prospectTag('delivery_uncertain',h),/tag amber[^>]*>Sent, outcome unknown</);
  assert.equal(view.prospectTag('won',h),h.statusTag('won'));
});

test('search finds any publisher by domain, email or page URL, whatever the status filter',()=>{
  const list=[...all,p('m','no_contact',{domain:'needle.example',page_url:'https://needle.example/x'}),p('n','rejected',{email:'ed@hay.example'})];
  assert.deepEqual(view.prospectView(list,'active','NEEDLE').map(x=>x.id),['m']);
  assert.deepEqual(view.prospectView(list,'active','ed@hay').map(x=>x.id),['n'],'a rejected one too');
  assert.deepEqual(view.prospectView(list,'active','h.example/page').map(x=>x.id),['h']);
  assert.equal(view.prospectView(list,'active','  ').length,view.prospectView(list,'active').length,'blank search: the filter as usual');
});

test('the 200-row cap says so',()=>{
  assert.equal(view.prospectCapNote(150,h),'');
  assert.match(view.prospectCapNote(404,h),/Showing 200 of 404: search to find one/);
});

// DASH-P8: a search, a status filter or Lock only changes what is shown: the page renders again from the summary it fetched
// less than a minute ago, without asking GitHub again. Polls and the refresh button stay hard.
test('search, filter and Lock render from the cached summary; a hard render fetches it once',async()=>{
  const {sealJson}=await import('../../scripts/autopilot/vault.mjs');
  const KEY='prospects-table-vault-key-0123456789',prospects={};
  for(let i=0;i<30;i++)prospects['x'+i]=p('x'+i,i%2?'ready':'no_contact');
  prospects.needle=p('needle','rejected',{domain:'needle-site.example'});
  const files={'/data/autopilot.json':{generated_at:new Date().toISOString(),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{ready:15},sites:[]},
    '/data/vault.json':await sealJson(JSON.stringify({prospects}),KEY)};
  const calls=[];
  globalThis.fetch=async url=>{calls.push(String(url));const json=b=>new Response(JSON.stringify(b),{headers:{'content-type':'application/json'}});
    if(files[url])return json(files[url]);if(String(url).startsWith('https://api.github.com/'))return json(String(url).includes('/runs')?{workflow_runs:[]}:{state:'active'});
    return new Response('',{status:404})};
  const H={...h,n:x=>String(x??0),external:(u,l)=>l||u,niceTime:t=>String(t),panel:(t,s,b)=>`<h2>${t}</h2>${b}`,table:(hd,r)=>`<table>${r.join('')}</table>`,empty:t=>t,intro:()=>''};
  let last='';view.bindAutopilot(async o=>{last=await view.renderAutopilot(H,o);return last});
  mem.set('linkforge-autopilot-key',KEY);
  last=await view.renderAutopilot(H);
  const summaries=()=>calls.filter(u=>u==='/data/autopilot.json').length,github=()=>calls.filter(u=>u.startsWith('https://api.github.com/')).length;
  assert.equal(summaries(),1,'a hard render fetches the summary');assert.equal(github(),3);
  assert.match(last,/x1\.example/);
  const before=calls.length;
  // A search (after its 250 ms pause), then a status filter: no request at all.
  for(const f of handlers.input)f({target:{id:'ap-search',value:'needle-site'}});
  await new Promise(r=>setTimeout(r,320));
  assert.equal(calls.length,before,'no request for a search');
  assert.match(last,/needle-site\.example/);assert.doesNotMatch(last,/x1\.example/,'the search filters the cached vault');
  for(const f of handlers.input)f({target:{id:'ap-search',value:''}});await new Promise(r=>setTimeout(r,320));
  for(const f of handlers.change)await f({target:{id:'ap-filter',value:'ready'}});
  assert.equal(calls.length,before,'no request for a filter change');assert.match(last,/x1\.example/);assert.doesNotMatch(last,/x2\.example/);
  // A hard render (a poll, ↻ Refresh) fetches the summary again.
  last=await view.renderAutopilot(H);assert.equal(summaries(),2);
  // Lock: soft too.
  const n=calls.length;mem.delete('linkforge-autopilot-key');
  for(const f of handlers.click)await f({target:{id:'ap-lock',closest:()=>null}});
  assert.equal(calls.length,n,'Lock asks for nothing');assert.doesNotMatch(last,/x1\.example/,'the vault closed');
});

// DASH-M1: on a phone the tab strip scrolls sideways; the tab shown is scrolled into the strip (only the strip moves, never the page).
test('showApTab scrolls the active tab into the tab strip',()=>{
  const rect=(left,width)=>()=>({left,right:left+width,top:0,bottom:40,width,height:40});
  const tabs=['overview','pages','index','prospects','sites','learning'].map((k,i)=>({dataset:{apTab:k},classList:{on:false,toggle(c,on){if(c==='active')this.on=on}},setAttribute(){},
    getBoundingClientRect:rect(8+i*110-0,100)}));
  const bar={scrollLeft:0,getBoundingClientRect:rect(0,386),querySelector:s=>s==='.ap-tab.active'?tabs.find(t=>t.classList.on):null};
  // The strip's content moves left as it scrolls.
  for(const t of tabs){const r=t.getBoundingClientRect;t.getBoundingClientRect=()=>{const x=r();return {...x,left:x.left-bar.scrollLeft,right:x.right-bar.scrollLeft}}}
  const saved={...globalThis.document};
  Object.assign(globalThis.document,{querySelector:s=>s==='.ap-tabs'?bar:null,querySelectorAll:s=>s==='[data-ap-tab]'?tabs:[]});
  try{
    view.showApTab('learning');
    const r=tabs[5].getBoundingClientRect();assert.ok(r.left>=0&&r.right<=386,`Learning is inside the strip (${r.left}..${r.right}, scrolled ${bar.scrollLeft})`);
    view.showApTab('overview');
    const o=tabs[0].getBoundingClientRect();assert.ok(o.left>=0&&o.right<=386,'back to Today: scrolled back');
    const before=bar.scrollLeft;view.showApTab('pages');assert.equal(bar.scrollLeft,before,'a tab already in view: the strip stays');
  }finally{Object.assign(globalThis.document,saved)}
});

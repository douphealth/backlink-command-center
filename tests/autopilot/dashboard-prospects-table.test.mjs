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
    {const m=String(url).match(/\/contents\/public\/data\/([a-z.]+)\?/);if(m&&files['/data/'+m[1]])return json(files['/data/'+m[1]])}if(files[url])return json(files[url]);if(String(url).startsWith('https://api.github.com/'))return json(String(url).includes('/runs')?{workflow_runs:[]}:{state:'active'});
    return new Response('',{status:404})};
  const H={...h,n:x=>String(x??0),external:(u,l)=>l||u,niceTime:t=>String(t),panel:(t,s,b)=>`<h2>${t}</h2>${b}`,table:(hd,r)=>`<table>${r.join('')}</table>`,empty:t=>t,intro:()=>''};
  let last='';for(const k in handlers)delete handlers[k];view.bindAutopilot(async o=>{last=await view.renderAutopilot(H,o);return last});
  mem.set('linkforge-autopilot-key',KEY);
  last=await view.renderAutopilot(H);
  const summaries=()=>calls.filter(u=>u==='/data/autopilot.json'||u.includes('/contents/public/data/autopilot.json')).length,github=()=>calls.filter(u=>u.startsWith('https://api.github.com/')&&!u.includes('/contents/')&&!u.endsWith('/commits/main')).length;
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

// DASH-M3: on a phone every Autopilot table becomes cards (.ap-stack, styles.css) instead of scrolling sideways: each table is
// wrapped, and every cell carries its column name.
test('Best pages, Indexation, Learning and the locked Backlinks tables stack on a phone, every cell labelled',async()=>{
  const now=new Date().toISOString(),day=now.slice(0,10);
  const s={generated_at:now,capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},sites:[{domain:'mysite.example'}],totals:{promotable:2},
    best_urls:[{url:'https://mysite.example/a',title:'A',site:'mysite.example',type:'guide',reasons:['r1'],promotion:80,linkability:70,demand:5,internal_inlinks:3,internal_link_suggestions:2,prospects:4}],
    internal_links:[{from:'https://mysite.example/b',from_title:'B',site:'mysite.example',anchor:'a guide',to:'https://mysite.example/a',to_title:'A'}],
    indexation:{total_issues:2,blocking:1,thin:0,sites:[{site:'mysite.example',checked:20,problems:2,critical:1,not_found:1,review:1,thin:0,healthy:18}],
      issues:[{url:'https://mysite.example/x',site:'mysite.example',label:'404',fix:'Restore or redirect'}]},
    search_performance:[{site:'mysite.example',to:day,clicks:5,impressions:100,position:12.5,pages_with_impressions:4,striking_distance:2}],
    google_index:{sites:[{site:'mysite.example',checked:10,indexed:7,not_indexed:3,unknown:1,discovered_not_indexed:1,crawled_not_indexed:1}],
      pages:[{url:'https://mysite.example/y',title:'Y',site:'mysite.example',class:'crawled_not_indexed',coverage:'Crawled - currently not indexed',fix:'Improve it'}]},
    learning:{footprints:[{footprint:'intent',queries:5,ready:2,rate:.4}],assets:[{url:'https://mysite.example/a',sent:3,replied:1,positive:1,won:0}]},
    backlinks:{won:1,already_linking:2,by_site:{'mysite.example':{won:1,already_linking:2}}}};
  globalThis.fetch=async url=>{const json=b=>new Response(JSON.stringify(b),{headers:{'content-type':'application/json'}});
    if(url==='/data/autopilot.json'||String(url).includes('/contents/public/data/autopilot.json'))return json(s);if(String(url).startsWith('https://api.github.com/'))return json(String(url).includes('/runs')?{workflow_runs:[]}:{state:'active'});return new Response('',{status:404})};
  const e=h.escapeHTML,H={...h,n:x=>String(x??0),external:(u,l)=>`<a href="${e(u)}">${e(l||u)}</a>`,niceTime:t=>String(t),panel:(t,sub,b)=>`<section class="panel"><h2>${e(t)}</h2>${b}</section>`,
    table:(hd,r)=>`<div class="table-wrap"><table><thead><tr>${hd.map(x=>`<th>${e(x)}</th>`).join('')}</tr></thead><tbody>${r.join('')}</tbody></table></div>`,empty:t=>`<div class="empty">${e(t)}</div>`,intro:()=>''};
  mem.delete('linkforge-autopilot-key');
  const html=await view.renderAutopilot(H);
  const pane=k=>{const i=html.indexOf(`data-ap-pane="${k}"`),j=html.indexOf('data-ap-pane=',i+20);return html.slice(i,j>0?j:html.length)};
  const backlinks=html.slice(html.indexOf('id="ap-backlinks"'),html.indexOf('data-ap-pane="sites"'));
  const expected={pages:2,index:5,learning:2,backlinks:1};
  for(const [k,part] of Object.entries({pages:pane('pages'),index:pane('index'),learning:pane('learning'),backlinks})){
    const tables=part.match(/<div class="table-wrap">/g)||[],stacked=part.match(/<div class="ap-stack"><div class="table-wrap">/g)||[];
    assert.equal(tables.length,expected[k],`${k}: tables rendered`);assert.equal(stacked.length,tables.length,`${k}: every table stacks on a phone`);
    const cells=part.match(/<td(?=[\s>])[^>]*>/g)||[];assert.ok(cells.length);
    for(const c of cells)assert.match(c,/data-th="[^"]+"/,`${k}: ${c}`);
  }
  assert.match(pane('pages'),/<td data-th="URL &amp; why">/);assert.match(pane('index'),/<td data-th="Striking distance \(4–20\)">/);
});

// DASH-M5: the Prospects table shows 50 rows at a time (a phone stacks every row as a card), with "Show 50 more" up to the
// 200-row cap; a search or a filter change starts again at 50, and a search still looks through every prospect.
test('prospects: 50 rows, then 50 more per tap up to 200; search and filter reset; search finds any row',async()=>{
  const {sealJson}=await import('../../scripts/autopilot/vault.mjs');
  const KEY='prospects-rows-vault-key-0123456789',prospects={};
  for(let i=0;i<300;i++){const id='r'+String(i).padStart(3,'0');prospects[id]=p(id,'ready',{score:1000-i})}
  const files={'/data/autopilot.json':{generated_at:new Date().toISOString(),capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{ready:300},sites:[]},
    '/data/vault.json':await sealJson(JSON.stringify({prospects}),KEY)};
  globalThis.fetch=async url=>{const json=b=>new Response(JSON.stringify(b),{headers:{'content-type':'application/json'}});
    {const m=String(url).match(/\/contents\/public\/data\/([a-z.]+)\?/);if(m&&files['/data/'+m[1]])return json(files['/data/'+m[1]])}if(files[url])return json(files[url]);if(String(url).startsWith('https://api.github.com/'))return json(String(url).includes('/runs')?{workflow_runs:[]}:{state:'active'});return new Response('',{status:404})};
  const H={...h,n:x=>String(x??0),external:(u,l)=>l||u,niceTime:t=>String(t),panel:(t,s,b)=>`<h2>${t}</h2>${b}`,table:(hd,r)=>`<table>${r.join('')}</table>`,empty:t=>t,intro:()=>''};
  let last='';for(const k in handlers)delete handlers[k];view.bindAutopilot(async o=>{last=await view.renderAutopilot(H,o);return last});
  mem.set('linkforge-autopilot-key',KEY);
  for(const f of handlers.change)await f({target:{id:'ap-filter',value:'active'}});
  last=await view.renderAutopilot(H);
  const rows=()=>(last.match(/<tr><td data-th="Publisher">/g)||[]).length;
  const more=async()=>{const b={dataset:{ap:'more-rows'},getAttribute:()=>null};for(const f of handlers.click)await f({target:{closest:s=>s==='[data-ap]'?b:null,id:''}})};
  assert.equal(rows(),50);assert.match(last,/data-ap="more-rows"[^>]*>Show 50 more<\/button>/);assert.match(last,/Showing 50 of 300/);
  assert.doesNotMatch(last,/Showing 200 of 300: search to find one/,'the cap note only once the cap is reached');
  await more();assert.equal(rows(),100);
  await more();await more();assert.equal(rows(),200);
  assert.doesNotMatch(last,/data-ap="more-rows"/,'never past the 200-row cap');assert.match(last,/Showing 200 of 300: search to find one/);
  // A search starts again at 50 and finds a row past the cap.
  for(const f of handlers.input)f({target:{id:'ap-search',value:'r280.example'}});await new Promise(r=>setTimeout(r,320));
  assert.equal(rows(),1);assert.match(last,/r280\.example/);
  for(const f of handlers.input)f({target:{id:'ap-search',value:''}});await new Promise(r=>setTimeout(r,320));
  assert.equal(rows(),50,'back to 50 after a search');
  await more();for(const f of handlers.change)await f({target:{id:'ap-filter',value:'ready'}});assert.equal(rows(),50,'a filter change resets to 50');
  mem.delete('linkforge-autopilot-key');
});

// T7-C2: the boot prefetch (DASH-P4) is used only by a first Autopilot render that comes soon after boot. A render long after
// (a cloud sign-in, or a user who left #autopilot while /api/setup was pending) asks for the summary and GitHub's workflow
// state again, so neither the summary nor ▶ Run / ■ Stop shows what was true at boot. No network: fetch is mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'#autopilot',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},fonts:{addEventListener(){}}};
globalThis.window={scrollTo(){}};globalThis.confirm=()=>true;
const realSetTimeout=globalThis.setTimeout;globalThis.setTimeout=(f,ms,...a)=>ms>=10000?{unref(){},ref(){}}:realSetTimeout(f,ms,...a);
let gen='2026-12-03T08:00:00Z',wf='disabled_manually';const calls=[];
globalThis.fetch=async url=>{calls.push(String(url));const json=b=>new Response(JSON.stringify(b),{headers:{'content-type':'application/json'}});
  if(url==='/data/autopilot.json')return json({generated_at:gen,capabilities:{outreach_mode:'send'},outreach:{mode:'send'},funnel:{},sites:[]});
  const p=new URL(url).pathname;if(p.endsWith('/workflows/autopilot.yml'))return json({state:wf});if(p.endsWith('/runs'))return json({workflow_runs:[]});
  return new Response('{}',{status:404,headers:{'content-type':'application/json'}})};
const view=await import('../../public/autopilot-view.js');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML:esc,n:x=>String(x),external:(u,l)=>esc(l||u),niceTime:t=>String(t),statusTag:s=>esc(s),panel:(t,s,b)=>`<h2>${esc(t)}</h2>${b}`,
  table:(hd,r)=>r.join(''),empty:t=>esc(t),intro:()=>''};
view.bindAutopilot(()=>view.renderAutopilot(h));
const now=Date.now;

test('a prefetch used soon after boot: no second summary fetch',async()=>{
  gen='2026-12-03T08:00:00Z';view.prefetchAutopilot();await new Promise(r=>realSetTimeout(r,20));
  const before=calls.filter(u=>u==='/data/autopilot.json').length;
  const html=await view.renderAutopilot(h);
  assert.equal(calls.filter(u=>u==='/data/autopilot.json').length,before,'the prefetched summary is used');
  assert.match(html,/2026-12-03T08/);
});
test('a prefetch older than its limit is dropped: the first render fetches the summary and GitHub\'s state again',async()=>{
  gen='2026-12-03T08:00:00Z';wf='disabled_manually';view.prefetchAutopilot();await new Promise(r=>realSetTimeout(r,20));
  gen='2026-12-03T14:00:00Z';wf='active';
  const t=now()+5*60000;Date.now=()=>t;
  try{
    const before=calls.length,html=await view.renderAutopilot(h),made=calls.slice(before);
    assert.ok(made.includes('/data/autopilot.json'),'the summary is fetched again');
    assert.ok(made.some(u=>u.endsWith('/workflows/autopilot.yml')),'GitHub\'s workflow state is read again');
    assert.match(html,/2026-12-03T14/);assert.doesNotMatch(html,/2026-12-03T08/);
  }finally{Date.now=now}
});

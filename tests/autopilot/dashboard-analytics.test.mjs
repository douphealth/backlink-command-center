// v8 GA-3: the Indexation tab's "Google Analytics (observed)" panel. Public counts per own site from summary.analytics (sessions,
// organic sessions, key events: observed in GA4, never estimates); revenue only from the unlocked vault (state.ga4, projected by
// the vault worker), never from the public summary; a clear "not connected" state with what unlocks it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const {sealJson}=await import('../../scripts/autopilot/vault.mjs');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`,
  intro:()=>'<section class="intro"></section>'};
const analytics=[
  {site:'gearuptofit.com',tracking:true,sessions_28d:1200,organic_sessions_28d:800,key_events_28d:31,ai_referral_sessions_28d:7,outbound_clicks_28d:64,from:'2026-11-05',to:'2026-12-02'},
  {site:'plantastichaven.com',tracking:true,sessions_28d:300,organic_sessions_28d:120,key_events_28d:0,from:'2026-11-05',to:'2026-12-02'},
  {site:'cabinvolt.shop',tracking:false,reason:'no_property'},
  {site:'bordercover.shop',tracking:false,reason:'no_data',from:'2026-11-05',to:'2026-12-02'},
  {site:'fixorrefund.shop',tracking:false,error:'no_permission'},
  {site:'solarpayback.com',tracking:null},
];

test('not connected: the panel says so and what unlocks it (the Search Console service account with GA4 Viewer access)',()=>{
  for(const s of [{},{analytics:null},{analytics:[]},{capabilities:{gsc:false}}]){
    const html=view.analyticsPanel(s,h);
    assert.match(html,/<h2>Google Analytics \(observed\)<\/h2>/);
    assert.match(html,/Not connected/);assert.match(html,/Viewer/);assert.match(html,/data-field="GSC_SERVICE_ACCOUNT_JSON"/);
  }
  // The key is saved and works, but no GA4 day has been read yet: "no data yet", not "not connected".
  const keyed=view.analyticsPanel({capabilities:{gsc:true,search_console:{key:true,connected:true}}},h);
  assert.match(keyed,/No Google Analytics data yet/);assert.doesNotMatch(keyed,/Not connected/);
});

test('per site: observed sessions, organic sessions and key events, with why a site has none, and the totals in the subtitle',()=>{
  const html=view.analyticsPanel({analytics,history:[{date:'2026-11-20',ga4_sessions_28d:1000},{date:'2026-12-03',ga4_sessions_28d:1500}]},h);
  assert.match(html,/observed in GA4/i);assert.match(html,/28 days to 2026-12-02/);
  assert.match(html,/1,500 sessions/);assert.match(html,/920 organic/);assert.match(html,/2 of 6 sites tracked/);
  assert.match(html,/\+500 since 2026-11-20/,'trend from history');
  const row=d=>html.slice(html.indexOf(d),html.indexOf('</tr>',html.indexOf(d)));
  assert.match(row('gearuptofit.com'),/1,200[\s\S]*800[\s\S]*31[\s\S]*7[\s\S]*64/);
  assert.match(row('cabinvolt.shop'),/No GA4 property found/);
  assert.match(row('bordercover.shop'),/no data/i);
  assert.match(row('fixorrefund.shop'),/no access/i);
  assert.match(row('solarpayback.com'),/not read yet/i);
  assert.doesNotMatch(html,/estimate/i,'observed data is never called an estimate');
});

test('revenue: never from the public summary; only from the unlocked vault, and "hidden" when GA4 withholds it',()=>{
  const leaky=analytics.map(x=>({...x,revenue_28d:98765,revenue:'observed'}));
  const locked=view.analyticsPanel({analytics:leaky},h);
  assert.doesNotMatch(locked,/98,?765|Revenue \(28/i,'no revenue in the locked view, whatever the summary carries');
  assert.match(locked,/unlock/i);
  const open=view.analyticsPanel({analytics},h,{revenue:{'gearuptofit.com':{revenue:'observed',revenue_28d:412.5,to:'2026-12-02'},'plantastichaven.com':{revenue:'restricted'}}});
  assert.match(open,/Revenue \(28 days\)/);assert.match(open,/412\.50/);
  const row=d=>open.slice(open.indexOf(d),open.indexOf('</tr>',open.indexOf(d)));
  assert.match(row('plantastichaven.com'),/hidden/i);assert.match(row('cabinvolt.shop'),/—/);
});

test('every value is escaped; a site that is not a domain is dropped; numbers are integers',()=>{
  const html=view.analyticsPanel({analytics:[{site:'<img src=x onerror=1>.com',tracking:true,sessions_28d:5},{site:'ok.example',tracking:true,sessions_28d:'<b>9</b>',key_events_28d:-3,to:'<i>x</i>'}]},h);
  assert.doesNotMatch(html,/<img|<b>9|<i>x/);assert.doesNotMatch(html,/-3/);
});

test('the whole page: the production summary of 2026-12-03 renders with the not-connected state; a summary with every new field renders, revenue only unlocked',async()=>{
  const prod=JSON.parse(readFileSync(new URL('../../public/data/autopilot.json',import.meta.url),'utf8'));
  // The live summary binds its own vault (capabilities.vault_sha256); this test serves a synthetic vault, so the binding is dropped.
  if(prod.capabilities)delete prod.capabilities.vault_sha256;
  // The live summary changes every cycle (Search Console and GA4 were connected on 2026-12-21): the base case pins the
  // not-connected state it checks.
  prod.analytics=null;prod.capabilities={...prod.capabilities,gsc:false,search_console:{key:false,connected:false,error:null},ga4:{key:false,connected:false,sites_tracking:0,sites_with_property:0,error:null}};
  const KEY='dashboard-analytics-test-key-123';
  const synthetic={...prod,analytics,capabilities:{...prod.capabilities,search_console:{key:true,connected:true,properties:18,sites_without_access:['cabinvolt.shop'],error:null}}};
  const files={'/data/autopilot.json':prod,'/data/vault.json':await sealJson(JSON.stringify({prospects:{},ga4:{by_site:{'gearuptofit.com':{tracking:true,revenue:'observed',revenue_28d:777.25,to:'2026-12-02'}}}}),KEY)};
  globalThis.fetch=async url=>{
    const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
    if(files[url])return json(files[url]);
    if(String(url).startsWith('https://api.github.com/')){const u=new URL(url);return u.pathname.endsWith('/runs')?json({workflow_runs:[]}):u.pathname.endsWith('/autopilot.yml')?json({state:'active'}):json({message:'Not Found'},404)}
    throw Error('unexpected fetch '+url);
  };
  const pane=(html,k)=>{const i=html.indexOf(`data-ap-pane="${k}"`);assert.ok(i>0,k);const j=html.indexOf('data-ap-pane=',i+20);return html.slice(i,j<0?undefined:j)};
  localStorage.removeItem('linkforge-autopilot-key');
  const base=await view.renderAutopilot(h);
  assert.match(pane(base,'index'),/Google Analytics \(observed\)[\s\S]*Not connected/);
  files['/data/autopilot.json']=synthetic;
  const locked=await view.renderAutopilot(h);
  assert.match(pane(locked,'index'),/1,200/);assert.doesNotMatch(locked,/777\.25/); // the locked revenue itself (a bare /777/ also matched bar widths such as 0.3478…7772868)
  localStorage.setItem('linkforge-autopilot-key',KEY);
  const open=await view.renderAutopilot(h);
  assert.match(pane(open,'index'),/777\.25/);
  localStorage.removeItem('linkforge-autopilot-key');
});

// Today at a glance: recovery first, then search data, sending, outcomes, freshness and cost, from the summary's own counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),panel:(title,sub,body)=>`<section><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`};
const rows=html=>[...html.matchAll(/data-brief="([a-z]+)"/g)].map(m=>m[1]);
const row=(html,k)=>{const i=html.indexOf(`data-brief="${k}"`);assert.ok(i>0,k);return html.slice(html.lastIndexOf("<li",i),html.indexOf("</li>",i))};

test('the production summary renders every row in priority order, with the real counts and no invented numbers',()=>{
  const s=JSON.parse(readFileSync(new URL('../../public/data/autopilot.json',import.meta.url),'utf8'));
  const now=Date.parse(s.generated_at)+3600e3,html=view.briefPanel(s,h,{now});
  assert.deepEqual(rows(html),['decisions','recovery','data','sending','outcomes','fresh','cost']);
  const fixes=Math.max(0,s.restoration.open_ours_confirmed-(s.restoration.owner_applied||0));
  if(fixes)assert.match(row(html,'decisions'),new RegExp(`1\\. Apply ${fixes} confirmed fix`));
  const po=s.publisher_outcomes;
  assert.match(row(html,'outcomes'),new RegExp(`${po.publishers_contacted} publishers contacted, ${po.matured} matured`));
  assert.match(row(html,'outcomes'),/Earned editorial domains: \d+/);
  assert.match(row(html,'fresh'),/Last cycle 1 h ago/);
  assert.match(row(html,'cost'),/DataForSEO \$\d+\.\d\d this month of \$\d+\.\d\d/);
});

test('recovery separates confirmed failures from pages still being re-checked, and offers review, not a fix',()=>{
  const s={restoration:{open_ours:7,open_ours_confirmed:2,open_source:1,resolved_30d:0},backlinks:{redirected_target_pages:5}};
  const r=row(view.briefPanel(s,h),'recovery');
  assert.match(r,/brief-row bad/);
  assert.match(r,/7 pages of ours that publishers link to are failing \(2 confirmed, 5 being re-checked\)/);
  assert.match(r,/1 link to ask a publisher to restore/);assert.match(r,/5 linked pages now redirect \(review only\)/);
  assert.match(r,/nothing on your sites is changed/);assert.match(r,/data-ap="goto-backlinks"/);
  // A summary from before the confirmation existed says nothing about confirmation (never "0 confirmed").
  const old=row(view.briefPanel({restoration:{open_ours:3,open_source:0,resolved_30d:1}},h),'recovery');
  assert.doesNotMatch(old,/confirmed/);assert.match(old,/brief-row warn/);
  const none=row(view.briefPanel({restoration:{open_ours:0,open_source:0,resolved_30d:0}},h),'recovery');
  assert.match(none,/brief-row good/);assert.doesNotMatch(none,/goto-backlinks/);
});

test('search data names each missing connection and what it blocks; sending shows the gate and its fix',()=>{
  const s={capabilities:{search_console:{connected:false},analytics:{connected:false},bing:{status:'missing'}},stages:{rank:{ok:true,result:{demand_basis:{observed_gsc:0,estimate_dataforseo:67,imputed_prior:488}}}},
    send_readiness:{configured_mode:'send',effective:'blocked',blockers:[{code:'postal_address_missing',fix:'Add your real postal address <now>'}]}};
  const html=view.briefPanel(s,h);
  const d=row(html,'data');
  assert.match(d,/brief-row bad/);assert.match(d,/Search Console: not connected · Google Analytics: not connected · Bing: not connected/);
  assert.match(d,/0 observed, 67 estimated, 488 assumed/);assert.match(d,/data-field="GSC_SERVICE_ACCOUNT_JSON"/);
  const sd=row(html,'sending');
  assert.match(sd,/brief-row bad/);assert.match(sd,/Paused: Add your real postal address &lt;now&gt;/,'escaped');assert.match(sd,/data-field="SENDER_POSTAL_ADDRESS"/);
  const ok=view.briefPanel({capabilities:{search_console:{connected:true},analytics:{connected:true},bing:{status:'connected'}},send_readiness:{configured_mode:'send',effective:'sending',blockers:[]}},h);
  assert.match(row(ok,'data'),/brief-row good/);assert.doesNotMatch(row(ok,'data'),/brief-go/);assert.match(row(ok,'sending'),/brief-row good/);assert.match(row(ok,'sending'),/Automatic sending is on/);
  // The real values sendReadiness publishes (run.mjs): 'sending' and 'drafts', never 'send'.
  assert.match(row(view.briefPanel({send_readiness:{configured_mode:'draft',effective:'drafts',blockers:[]}},h),'sending'),/brief-row warn[\s\S]*Draft mode/);
});

test('rows without a source are left out, a failed stage and the public gate show up, and costs warn near the cap',()=>{
  const now=Date.parse('2026-12-11T12:00:00Z');
  const html=view.briefPanel({generated_at:'2026-12-10T00:00:00Z',duration_s:90,stages:{crawl:{ok:true},prospects:{ok:false}},public_guard:{dropped_keys:1,withheld:2,kinds:{email:2}},
    spend:{month_usd:8.5,monthly_cap_usd:10,today_usd:0.1,daily_cap_usd:0.5,external:{last_7d_usd:2.03}}},h,{now});
  assert.deepEqual(rows(html),['data','fresh','cost']);
  const f=row(html,'fresh');assert.match(f,/brief-row bad/);assert.match(f,/1 stage failed: prospects/);assert.match(f,/withheld 2 value\(s\) and dropped 1 key\(s\)/);
  const c=row(html,'cost');assert.match(c,/brief-row warn/);assert.match(c,/\$8\.50 this month of \$10\.00/);assert.match(c,/Outside Autopilot, same account: \$2\.03 in 7 days/);
});

test('a restoration patch renders escaped, collapsed, as text to copy: no button applies anything, only the owner\'s record of it',()=>{
  const hh={...h,external:(u,l)=>`<a href="${escapeHTML(u)}">${escapeHTML(l||u)}</a>`,table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:()=>''};
  const x={id:'r1',side:'ours',status:'proposed',confirmed:true,cause:'target_broken',issue:'not_found',site:'gearuptofit.com',target_url:'https://gearuptofit.com/old/',
    redirect:{from:'/old/',to:'https://gearuptofit.com/new/',code:301},action:'301-redirect /old/',
    patch:{redirection_csv:'"/old/","https://gearuptofit.com/new/",0,301',htaccess:'Redirect 301 /old/ <img src=x onerror=alert(1)>',nginx:'location = /old/ { return 301 https://gearuptofit.com/new/; }',
      backup:'export first',validate:"curl -sS '...'",rollback:'Delete the rule'}};
  const html=view.restorationSection([x],hh);
  assert.match(html,/<details class="rs-patch"><summary>Exact rule, check and rollback<\/summary>/);
  assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);assert.doesNotMatch(html,/<img/);
  assert.match(html,/Rollback/);// Nothing applies the fix: the only buttons are the owner's own record ("I applied it", checked live next run; "Leave as is").
  assert.ok([...html.slice(html.indexOf('rs-patch')).matchAll(/<button[^>]*>/g)].every(m=>/data-ap="do"/.test(m[0])&&/data-act="restore_(?:applied|dismiss)"/.test(m[0])),'nothing to click that applies it');
  assert.doesNotMatch(view.restorationSection([{...x,patch:null}],hh),/rs-patch/);
});

test('the decision queue orders owner-only work by leverage and the brief shows the top three',()=>{
  const s={restoration:{open_ours:7,open_ours_confirmed:7,owner_applied:2,validation_failed:1},partnership_pilot:{decisions:{waiting:20,approved_unsent:1}},
    send_readiness:{effective:'blocked',blockers:[{code:'postal_address_missing',fix:'x'}]},funnel:{needs_owner:0,answers_due:2},outreach:{form_queue:{ready:20}}};
  const q=view.decisionQueue(s);
  assert.deepEqual(q.slice(0,3).map(x=>x.key),['restore','restore_failed','sending']);
  assert.equal(q[0].n,5,'fixes already marked applied are not asked again');assert.match(q[0].text,/5 confirmed fixes/);
  assert.ok(q.some(x=>x.key==='partnerships'&&x.n===20)&&q.some(x=>x.key==='forms'&&x.n===20));
  const html=view.briefPanel(s,h,{now:Date.now()});
  assert.match(html,/data-brief="decisions"/);assert.match(html,/1\. Apply 5 confirmed fixes/);assert.match(html,/\+\d+ more below/);
  assert.doesNotMatch(view.briefPanel({},h),/data-brief="decisions"/,'no claim without the data behind it');
  assert.match(view.briefPanel({restoration:{open_ours:0},send_readiness:{effective:'sending',blockers:[]}},h),/Nothing waits for you/);
});

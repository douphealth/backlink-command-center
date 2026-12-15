// Dec 2026 audit, item 7: a redirect is judged by where it ends, and the private recovery queue lists genuine failures apart
// from legitimate redirects. Offline: every fetch is answered by a mock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchPage,normUrl} from '../../scripts/autopilot/util.mjs';
import {targetHealth,brokenTargets,ledgerCounts,ledgerKey,TARGET_FAILURES,TARGET_REDIRECTS} from '../../scripts/autopilot/backlinks.mjs';
import {recoveryQueue,RECOVERY_ACTION,RECOVERY_FAILURES,RECOVERY_REDIRECTS} from '../../public/recovery-queue.js';
import {projectBacklinks} from '../../public/vault-worker.js';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');

const OURS=['gearuptofit.com','gearuptogrow.com'],T0=Date.parse('2026-12-09T00:00:00Z'),iso=t=>new Date(t).toISOString();
const PAD='<p>'+'Useful words about fitting running shoes. '.repeat(40)+'</p>';
const page=(url,{robots='',canonical=url}={})=>`<!doctype html><html><head><title>T</title><link rel="canonical" href="${canonical}">${robots?`<meta name="robots" content="${robots}">`:''}</head><body><article>${PAD}</article></body></html>`;
const html=(b,status=200)=>new Response(b,{status,headers:{'content-type':'text/html; charset=utf-8'}});
const go=(to,status=301)=>new Response(null,{status,headers:{location:to}});
const entry=(src,tgt,x={})=>({source_url:normUrl(src),source_domain:new URL(src).hostname,target_url:normUrl(tgt),site:new URL(tgt).hostname,anchor:'a',rel:'follow',nofollow:false,sponsored:false,ugc:false,
  placement:'content',origin:'outreach',state:'live',first_seen:iso(T0-9e8),last_seen:iso(T0),last_checked:iso(T0),...x});
const put=(L,e)=>{L[ledgerKey(e.source_url,e.target_url)]=e;return e};
const G='https://gearuptofit.com';
const WEB={
  [`${G}/moved-301`]:()=>go(`${G}/new`),[`${G}/moved-308`]:()=>go(`${G}/new`,308),[`${G}/new`]:()=>html(page(`${G}/new`)),
  [`${G}/moved-302`]:()=>go(`${G}/new`,302),
  [`${G}/to-404`]:()=>go(`${G}/gone`),[`${G}/gone`]:()=>html('',404),
  [`${G}/to-noindex`]:()=>go(`${G}/hidden`),[`${G}/hidden`]:()=>html(page(`${G}/hidden`,{robots:'noindex'})),
  [`${G}/to-canon`]:()=>go(`${G}/dupe`),[`${G}/dupe`]:()=>html(page(`${G}/dupe`,{canonical:`${G}/elsewhere`})),
  [`${G}/offsite`]:()=>go('https://someone-else.example/x'),
  [`${G}/loop-a`]:()=>go(`${G}/loop-b`),[`${G}/loop-b`]:()=>go(`${G}/loop-a`),
  [`${G}/fine`]:()=>html(page(`${G}/fine`)),
};
const fetchImpl=async u=>{const f=WEB[String(u)];if(!f)throw Error('unexpected fetch '+u);return f()};

test('fetchPage records the status of each redirect hop, only when there is one',async()=>{
  const r=await fetchPage(`${G}/moved-301`,{fetchImpl});assert.deepEqual(r.redirect_codes,[301]);assert.equal(r.redirected,true);
  const t=await fetchPage(`${G}/moved-302`,{fetchImpl});assert.deepEqual(t.redirect_codes,[302]);
  assert.equal('redirect_codes' in await fetchPage(`${G}/fine`,{fetchImpl}),false,'existing callers see the old shape');
  const loop=await fetchPage(`${G}/loop-a`,{fetchImpl});assert.equal(loop.error,'too_many_redirects');
});

test('targetHealth: a redirect is judged by its destination; a healthy 301 is not broken, a hidden failure behind a redirect is reported',async()=>{
  const L={},want={'moved-301':'redirect_ok','moved-308':'redirect_ok','moved-302':'redirect_review','to-404':'not_found','to-noindex':'noindex','to-canon':'canonical_elsewhere',
    offsite:'redirect_offsite','loop-a':'redirect_loop',fine:null};
  const e=Object.fromEntries(Object.keys(want).map((k,i)=>[k,put(L,entry(`https://pub${i}.example/post`,`${G}/${k}`))]));
  const s=await targetHealth(L,[],{fetchImpl,ourDomains:OURS,now:T0});
  for(const [k,v] of Object.entries(want))assert.equal(e[k].target_issue,v,k);
  assert.equal(e['moved-301'].target_final_url,`${G}/new`);assert.equal(e['to-404'].target_status,404);
  // Before the fix every one of these redirects was 'redirect' (broken) and the 404/noindex/canonical behind them was hidden.
  assert.equal(s.broken,5);assert.equal(s.redirects,3);assert.deepEqual(s.issues,{not_found:1,noindex:1,canonical_elsewhere:1,redirect_offsite:1,redirect_loop:1});
  assert.deepEqual(brokenTargets(L).map(x=>x.target_issue).sort(),['canonical_elsewhere','noindex','not_found','redirect_loop','redirect_offsite']);
  const c=ledgerCounts(L,{now:T0});assert.equal(c.broken_targets,5);assert.equal(c.redirected_targets,3);
  // Only our own hosts are ever fetched: the off-site destination is reported, never requested.
  assert.ok(!Object.values(L).some(x=>String(x.target_final_url||'').includes('someone-else')&&x.target_status));
});

test('targetHealth from the crawl: a redirect_requires_review page is judged by its destination, and a crawl 301 to a healthy page is not broken',async()=>{
  const L={},ok=put(L,entry('https://p1.example/a',`${G}/c-ok`)),bad=put(L,entry('https://p2.example/a',`${G}/c-canon`)),tmp=put(L,entry('https://p3.example/a',`${G}/c-unknown`));
  const crawl=[{pages:[
    {url:`${G}/c-ok`,final_url:`${G}/c-new`,status:200,technical_status:'redirect_requires_review',redirect_codes:[301],canonical:`${G}/c-new`,fetched_at:iso(T0)},
    {url:`${G}/c-canon`,final_url:`${G}/c-dupe`,status:200,technical_status:'redirect_requires_review',redirect_codes:[301],canonical:`${G}/c-other`,fetched_at:iso(T0)},
    {url:`${G}/c-unknown`,final_url:`${G}/c-new`,status:200,technical_status:'redirect_requires_review',canonical:`${G}/c-new`,fetched_at:iso(T0)}]}];
  await targetHealth(L,crawl,{fetchImpl:async u=>{throw Error('no GET expected: '+u)},ourDomains:OURS,now:T0});
  assert.equal(ok.target_issue,'redirect_ok');assert.equal(bad.target_issue,'canonical_elsewhere');assert.equal(tmp.target_issue,'redirect_review','no hop codes recorded: not assumed permanent');
});

test('a bare "redirect" stored before the fix stays a failure until it is re-checked: nothing broken is hidden meanwhile',()=>{
  assert.ok(TARGET_FAILURES.has('redirect'));assert.ok(!TARGET_REDIRECTS.has('redirect'));
  const L={};put(L,entry('https://p.example/a',`${G}/legacy`,{target_issue:'redirect',target_checked_at:iso(T0-864e5)}));
  assert.equal(ledgerCounts(L,{now:T0}).broken_targets,1);assert.equal(recoveryQueue(Object.values(L))[0].kind,'failure');
});

test('recoveryQueue: one row per page of ours, genuine failures first, most valuable (followed in-content referring domains) first',()=>{
  const L=[
    entry('https://a.example/1',`${G}/gone`,{target_issue:'not_found',target_status:404,target_checked_at:iso(T0)}),
    entry('https://b.example/1',`${G}/gone`,{target_issue:'not_found',target_status:404,target_checked_at:iso(T0),nofollow:true,rel:'nofollow'}),
    entry('https://b.example/2',`${G}/gone`,{target_issue:'not_found',target_status:404,target_checked_at:iso(T0)}),
    entry('https://c.example/1',`${G}/hidden`,{target_issue:'noindex',target_status:200,target_checked_at:iso(T0)}),
    entry('https://d.example/1',`${G}/hidden`,{target_issue:'noindex',target_status:200,target_checked_at:iso(T0)}),
    entry('https://e.example/1',`${G}/old`,{target_issue:'redirect_ok',target_status:200,target_final_url:`${G}/new`,target_checked_at:iso(T0)}),
    entry('https://f.example/1',`${G}/fine`,{target_issue:null,target_status:200}),
    entry('https://g.example/1',`${G}/gone2`,{target_issue:'not_found',state:'lost'}),
  ];
  const q=recoveryQueue(L);
  // Both failures have 2 followed in-content referring domains; /gone has more links, so it comes first. The healthy 301 is last.
  assert.deepEqual(q.map(r=>[r.target_url,r.kind,r.issue]),[[`${G}/gone`,'failure','not_found'],[`${G}/hidden`,'failure','noindex'],[`${G}/old`,'redirect','redirect_ok']]);
  const gone=q[0];assert.equal(gone.links,3);assert.equal(gone.referring_domains,2);assert.equal(gone.followed_editorial_domains,2,'b.example still has one followed in-content link');
  assert.equal(gone.action,RECOVERY_ACTION.not_found);assert.equal(q[2].final_url,`${G}/new`);assert.match(q[2].action,/nothing is broken/);
  assert.deepEqual(recoveryQueue([]),[]);assert.deepEqual(recoveryQueue(null),[]);
  for(const k of [...RECOVERY_FAILURES,...RECOVERY_REDIRECTS])assert.ok(RECOVERY_ACTION[k],k);
  assert.deepEqual(RECOVERY_FAILURES.slice().sort(),[...TARGET_FAILURES].sort(),'engine and dashboard agree on what is a failure');
  assert.deepEqual(RECOVERY_REDIRECTS.slice().sort(),[...TARGET_REDIRECTS].sort());
});

test('the queue stays private: the vault worker projects the target fields, the dashboard builds it only from the unlocked ledger',()=>{
  const L={};put(L,entry('https://a.example/1',`${G}/gone`,{target_issue:'not_found',target_status:404,target_final_url:null,target_checked_at:iso(T0),etag:'W/"x"'}));
  const [p]=projectBacklinks(L);assert.equal(p.target_status,404);assert.equal(p.target_checked_at,iso(T0));assert.equal('etag' in p,false);
  const h={escapeHTML:s=>String(s).replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`),n:x=>String(x),external:(u,t)=>`<a href="${u}">${t}</a>`,table:(hs,rs)=>`<table>${rs.join('')}</table>`};
  const html=view.recoverySection(projectBacklinks(L),h);
  assert.match(html,/Recovery queue/);assert.match(html,/1 page of yours with a genuine failure/);assert.match(html,/404 \/ 410/);assert.match(html,/linked from a\.example/);
  assert.equal(view.recoverySection([],h),'');
  // The public summary carries counts only (ledgerCounts): no URL.
  assert.doesNotMatch(JSON.stringify(ledgerCounts(L,{now:T0})),/https?:|gearuptofit\.com\/|a\.example/);
});

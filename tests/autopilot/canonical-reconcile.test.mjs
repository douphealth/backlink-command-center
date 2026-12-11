// Dec 2026 reconciliation: 26 of 37 live links read as "degraded", all for a canonical elsewhere. Scheme, www., a trailing slash,
// the query and the fragment never make another page; a link whose canonical page carries the same link is consolidated, not lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalElsewhere,reconcileCanonicals,checkCanonicals,consolidated,observe,classifyCheck} from '../../scripts/autopilot/backlinks.mjs';
import {backlinkCounts} from '../../scripts/autopilot/run.mjs';
import {causeOf} from '../../scripts/autopilot/restoration.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),A=SITES[0].domain;
const html=(canonical,body)=>`<!doctype html><html><head><title>t</title>${canonical?`<link rel="canonical" href="${canonical}">`:''}</head><body><main><p>${'words '.repeat(120)}</p>${body}</main></body></html>`;
const resp=(body,status=200)=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8'}});

test('canonicalElsewhere: the same page in another spelling is not elsewhere; another page is',()=>{
  const P='http://pub.example/guide/';
  for(const c of ['https://pub.example/guide/','https://www.pub.example/guide','HTTPS://PUB.EXAMPLE/guide/','/guide/','https://pub.example/guide/?utm_source=x','https://pub.example/guide/#top'])
    assert.equal(canonicalElsewhere(P,c),false,c);
  for(const c of ['https://pub.example/other/','https://pub.example/','https://syndicated.example/guide/'])assert.equal(canonicalElsewhere(P,c),true,c);
  assert.equal(canonicalElsewhere(P,''),false);assert.equal(canonicalElsewhere(P,null),false);
});

test('a fetched http page naming its https self as canonical is not flagged; a real canonical elsewhere is',()=>{
  const L={},T=`https://${A}/tool/`;
  const page=(url,canon)=>classifyCheck({status:200,url,body:html(canon,`<p>See <a href="${T}">our tool</a>.</p>`),type:'text/html'},{ourDomains:[A]});
  observe(L,{source_url:'http://pub.example/a/',target_url:T},page('http://pub.example/a/','https://www.pub.example/a/'),{now:Date.now()});
  observe(L,{source_url:'https://pub.example/b/',target_url:T},page('https://pub.example/b/','https://pub.example/hub/'),{now:Date.now()});
  const [a,b]=Object.values(L);
  assert.equal(a.flags,undefined);assert.equal(a.canonical,null);assert.equal(a.canonical_matches,true);
  assert.deepEqual(b.flags,['canonicalized']);assert.equal(b.canonical,'https://pub.example/hub/');
});

test('reconcileCanonicals clears flags the older https-only comparison set, offline, and keeps genuine ones',()=>{
  const L={
    a:{state:'live',source_url:'http://pub.example/a/',canonical:'https://pub.example/a/',canonical_matches:false,flags:['canonicalized'],changes:[]},
    b:{state:'live',source_url:'https://pub.example/a',canonical:'https://www.pub.example/a/',canonical_matches:false,flags:['canonicalized','rel_degraded'],changes:[]},
    c:{state:'live',source_url:'https://pub.example/p2/',canonical:'https://pub.example/p1/',canonical_matches:false,flags:['canonicalized'],changes:[]}};
  assert.equal(reconcileCanonicals(L),2);
  assert.equal(L.a.flags,undefined);assert.equal(L.a.canonical,null);assert.equal(L.a.canonical_matches,true);
  assert.deepEqual(L.b.flags,['rel_degraded'],'other flags stay');
  assert.deepEqual(L.c.flags,['canonicalized']);assert.equal(reconcileCanonicals(L),0,'idempotent');
});

test('checkCanonicals: one read per canonical page; the link there consolidates, its absence stays degraded; bounded and robots-aware',async()=>{
  const T=`https://${A}/tool/`,live=(src,canon,extra={})=>({state:'live',source_url:src,source_domain:new URL(src).hostname,target_url:T,site:A,nofollow:false,sponsored:false,ugc:false,
    placement:'content',canonical:canon,canonical_matches:false,flags:['canonicalized'],changes:[],last_checked:ago(1),...extra});
  const state={backlinks:{a:live('https://pub.example/a/?page=2','https://pub.example/a/'),b:live('https://pub.example/amp/a/','https://pub.example/a/'),
    c:live('https://other.example/x/','https://other.example/hub/'),d:live('https://fresh.example/x/','https://fresh.example/hub/',{canonical_checked_at:ago(3)})}};
  const calls=[];
  const fetchImpl=async url=>{const u=new URL(url);calls.push(u.href);if(u.pathname==='/robots.txt')return new Response('',{status:404});
    if(u.href==='https://pub.example/a/')return resp(html('https://pub.example/a/',`<p>Use <a href="${T}">this tool</a>.</p>`));
    if(u.href==='https://other.example/hub/')return resp(html('https://other.example/hub/','<p>No link here.</p>'));return resp('',404)};
  const r=await checkCanonicals({state,fetchImpl,ourDomains:[A]});
  assert.equal(r.fetched,2,'one read for the shared canonical page; the recently checked one waits 30 days');
  assert.equal(calls.filter(u=>!u.endsWith('/robots.txt')).length,2);
  assert.equal(state.backlinks.a.canonical_has_link,true);assert.equal(state.backlinks.b.canonical_has_link,true);assert.equal(state.backlinks.c.canonical_has_link,false);
  assert.equal(consolidated(state.backlinks.a),true);assert.equal(consolidated(state.backlinks.c),false);
  assert.equal(causeOf(state.backlinks.a),null,'consolidated: no restoration cause');assert.equal(causeOf(state.backlinks.c),'degraded');
  const c=backlinkCounts({prospects:{},backlinks:state.backlinks},SITES);
  assert.equal(c.canonical_consolidated,2);assert.equal(c.degraded,2,'c, and d not yet checked');assert.equal(c.degraded_domains,2);assert.equal(c.degraded_by_flag.canonicalized,2);
  const zero=await checkCanonicals({state:{backlinks:{x:live('https://p.example/a/','https://p.example/b/')}},fetchImpl,ourDomains:[A],max:0});
  assert.equal(zero.fetched,0);assert.equal(zero.deferred,1);
});

test('counts name their units: link records, referring domains and distinct pages of ours',()=>{
  const T1=`https://${A}/a/`,T2=`https://www.${A}/a`,e=(src,t,extra)=>({state:'live',source_url:src,source_domain:new URL(src).hostname,target_url:t,site:A,nofollow:false,sponsored:false,ugc:false,placement:'content',last_checked:ago(1),changes:[],...extra});
  const c=backlinkCounts({prospects:{},backlinks:{1:e('https://p1.example/x',T1,{target_issue:'not_found'}),2:e('https://p2.example/y',T2,{target_issue:'not_found'}),3:e('https://p2.example/z',`https://${A}/b/`,{target_issue:'redirect_ok'})}},SITES);
  assert.equal(c.broken_targets,2,'link records');assert.equal(c.broken_target_pages,1,'one page of ours, two spellings');
  assert.equal(c.redirected_targets,1);assert.equal(c.redirected_target_pages,1);assert.equal(c.referring_domains_live,2);
});

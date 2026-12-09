// v8 W1-T4: the persistent backlink ledger (scripts/autopilot/backlinks.mjs), BL-5/6/9/10, and fetchPage's truncated flag.
// Mocked fetch only: no network, no mail. Nothing in the engine calls the ledger yet (wave 2 wires it).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fetchPage,normUrl,DAY} from '../../scripts/autopilot/util.mjs';
import {ledgerKey,relFlags,inspectPage,classifyCheck,matchLink,observe,observePage,seedLedger,isDue,dueGroups,recheckLedger,
  targetHealth,brokenTargets,ledgerCounts,pruneLedger,RECHECK_MAX,TARGET_MAX} from '../../scripts/autopilot/backlinks.mjs';
import {seal,open} from '../../scripts/autopilot/vault.mjs';

const OURS=['gearuptofit.com','gearuptogrow.com','plantastichaven.com'];
const T0=Date.parse('2026-12-01T00:00:00Z'),iso=t=>new Date(t).toISOString();
const PAD='<p>'+'Editorial paragraph about training plans and shoe fitting. '.repeat(20)+'</p>';
const page=(inner,{title='Guide',canonical='',robots='',footer=''}={})=>`<!doctype html><html><head><title>${title}</title>${canonical?`<link rel="canonical" href="${canonical}">`:''}${robots?`<meta name="robots" content="${robots}">`:''}</head><body><nav><a href="/">Home</a></nav><article>${PAD}${inner}${PAD}</article><footer>${footer}</footer></body></html>`;
const html=(body,{status=200,headers={}}={})=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8',...headers}});
const res=(body,{status=200,url='https://pub.example/post',headers={},redirected=false,truncated=false}={})=>({url,status,type:'text/html',body,headers:new Headers(headers),redirected,...(truncated?{truncated:true}:{}),etag:headers.etag||'',lastModified:headers['last-modified']||''});
const A='https://gearuptofit.com/a',SRC='https://pub.example/post';
const LINK_A=`<a href="${A}">shoe fit calculator</a>`;

/* ---------- util.mjs: fetchPage reports a body cut at the byte cap (BL-2), strictly additively ---------- */
test('fetchPage: a streamed 200 body cut at maxBytes carries truncated:true; a whole body carries no new key',async()=>{
  const chunk='x'.repeat(16384),big=chunk.repeat(55)+LINK_A; // ~900 KB, the link at the very end
  const stream=()=>new ReadableStream({start(c){const e=new TextEncoder();for(let i=0;i<big.length;i+=16384)c.enqueue(e.encode(big.slice(i,i+16384)));c.close()}});
  const r=await fetchPage(SRC,{maxBytes:800000,fetchImpl:async()=>new Response(stream(),{status:200,headers:{'content-type':'text/html'}})});
  assert.equal(r.status,200);assert.equal(r.truncated,true);assert.ok(!r.body.includes(A),'the link sits past the cap');
  const small=await fetchPage(SRC,{fetchImpl:async()=>html(page(LINK_A))});
  assert.equal(small.status,200);assert.equal('truncated' in small,false,'existing callers see the exact old shape');
  // A fetch mock without a stream reader (res.text()) is cut the same way.
  const t=await fetchPage(SRC,{maxBytes:1000,fetchImpl:async()=>({status:200,headers:new Headers({'content-type':'text/html'}),text:async()=>'y'.repeat(5000)})});
  assert.equal(t.truncated,true);assert.equal(t.body.length,1000);
  const t2=await fetchPage(SRC,{maxBytes:1000,fetchImpl:async()=>({status:200,headers:new Headers({'content-type':'text/html'}),text:async()=>'y'.repeat(999)})});
  assert.equal('truncated' in t2,false);
  const nf=await fetchPage(SRC,{fetchImpl:async()=>html('gone',{status:404})});assert.equal('truncated' in nf,false);
});

/* ---------- pure page rules (BL-1, BL-2, BL-9) ---------- */
test('ledgerKey is normUrl(source)|normUrl(target), never the 32-bit hashId',()=>{
  assert.equal(ledgerKey('https://Pub.example/post/#c','https://gearuptofit.com/a/?utm_source=x'),'https://pub.example/post|https://gearuptofit.com/a');
  assert.deepEqual(relFlags('nofollow noopener'),{nofollow:true,sponsored:false,ugc:false});
  assert.deepEqual(relFlags('UGC sponsored'),{nofollow:false,sponsored:true,ugc:true});
  assert.deepEqual(relFlags(''),{nofollow:false,sponsored:false,ugc:false});
});
test('classifyCheck: content links are preferred and a followed link wins over a nofollow one to the same target',()=>{
  const c=classifyCheck(res(page(`<a rel="nofollow noopener" href="${A}">first</a> and <a href="${A}">second</a>`)),{ourDomains:OURS});
  assert.equal(c.status,'ok');assert.equal(c.links.length,1);
  const l=c.links[0];assert.equal(l.anchor,'second');assert.equal(l.nofollow,false);assert.equal(l.placement,'content');assert.equal(l.site,'gearuptofit.com');
});
test('classifyCheck: a footer-only link and a comment-section ugc link are recorded with boilerplate placement',()=>{
  const foot=classifyCheck(res(page('',{footer:`<a href="${A}">blogroll</a>`})),{ourDomains:OURS}).links[0];
  assert.equal(foot.placement,'boilerplate');assert.equal(foot.anchor,'blogroll');
  const com=classifyCheck(res(page(`<div class="comments-area"><a rel="nofollow ugc" href="${A}">me</a></div>`)),{ourDomains:OURS}).links[0];
  assert.equal(com.placement,'boilerplate');assert.equal(com.ugc,true);assert.equal(com.nofollow,true);
  assert.equal(classifyCheck(res(page('<a href="https://other.example/x">x</a>')),{ourDomains:OURS}).links.length,0,'links to other sites are not ours');
});
test('BL-9: a 200 challenge page is unverifiable with reason challenge, never a miss',()=>{
  const ch=res('<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>',{headers:{server:'cloudflare'}});
  const c=classifyCheck(ch,{ourDomains:OURS});
  assert.equal(c.status,'unverifiable');assert.equal(c.reason,'challenge');
  assert.deepEqual(matchLink(c,A,{source_url:SRC}),{outcome:'unverifiable',reason:'challenge',gone:false});
  assert.equal(inspectPage(ch).challenge,true);
});
test('BL-2: no link on a truncated page is unverifiable (truncated), a link found on it is still a hit',()=>{
  const miss=matchLink(classifyCheck(res(page('nothing'),{truncated:true}),{ourDomains:OURS}),A,{source_url:SRC});
  assert.deepEqual(miss,{outcome:'unverifiable',reason:'truncated',gone:false});
  assert.equal(matchLink(classifyCheck(res(page(LINK_A),{truncated:true}),{ourDomains:OURS}),A,{source_url:SRC}).outcome,'hit');
});
test('inspectPage reads canonical, noindex (X-Robots-Tag) and page nofollow through evaluatePublicPage',()=>{
  const p=inspectPage(res(page(LINK_A,{canonical:'https://elsewhere.example/copy',robots:'nofollow'}),{headers:{'x-robots-tag':'noindex'}}));
  assert.equal(p.noindex,true);assert.equal(p.page_nofollow,true);assert.equal(p.canonical,'https://elsewhere.example/copy');assert.equal(p.canonical_matches,false);
  const ok=inspectPage(res(page(LINK_A,{canonical:SRC+'/'})));assert.equal(ok.noindex,false);assert.equal(ok.canonical_matches,true);
});

/* ---------- BL-5: one entry per source|target, attributed to the linked site ---------- */
test('BL-5: one page pitched for two of our sites that links to one of them gives one entry, credited to the linked site',()=>{
  const L={},check=classifyCheck(res(page(LINK_A)),{ourDomains:OURS});
  // checkLinks (wave 2) observes the page once per prospect: gearuptofit.com and gearuptogrow.com both pitched it.
  const e1=observePage(L,SRC,check,{origin:'outreach',prospect_id:'p-fit',now:T0}),e2=observePage(L,SRC,check,{origin:'outreach',prospect_id:'p-grow',now:T0});
  assert.deepEqual(Object.keys(L),[ledgerKey(SRC,A)]);
  const e=L[ledgerKey(SRC,A)];
  assert.equal(e.site,'gearuptofit.com');assert.equal(e.state,'live');assert.equal(e.prospect_id,'p-fit');
  assert.deepEqual(e1.map(x=>x.event),['new']);assert.deepEqual(e2.map(x=>x.event),['live'],'the second prospect is not a second win');
  assert.deepEqual(ledgerCounts(L,{now:T0}).by_site,{'gearuptofit.com':{live:1,lost:0}});
  for(const f of ['source_url','source_domain','target_url','site','anchor','rel','nofollow','sponsored','ugc','placement','origin','prospect_id','first_seen','last_seen','last_checked','checks','http_status','final_url','canonical','canonical_matches','noindex','page_nofollow','state','missing_since','lost_at','lost_reason','recovered_at','etag','last_modified','next_check','fail_streak','changes'])
    assert.ok(f in e,`entry has ${f}`);
  const next=Date.parse(e.next_check)-T0;assert.ok(next>=13*DAY&&next<=15*DAY,'live: re-checked in 14 d +/- 1 d');
});
test('BL-5: noindex via X-Robots-Tag and a canonical to another host are recorded on the entry as degraded flags',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A,{canonical:'https://mirror.example/post'}),{headers:{'x-robots-tag':'noindex'}}),{ourDomains:OURS}),{now:T0});
  const e=L[ledgerKey(SRC,A)];
  assert.equal(e.noindex,true);assert.equal(e.canonical,'https://mirror.example/post');assert.equal(e.canonical_matches,false);assert.equal(e.state,'live');
  assert.deepEqual(e.flags.sort(),['canonicalized','noindexed']);
});
test('BL-5: a rel change follow -> nofollow is appended to changes[] and the link stays live (rel_degraded)',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0});
  const r=observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(`<a rel="nofollow" href="${A}">shoe fit calculator</a>`)),{ourDomains:OURS}),{now:T0+15*DAY});
  const e=L[ledgerKey(SRC,A)];
  assert.equal(r.event,'live');assert.equal(e.state,'live');assert.equal(e.nofollow,true);assert.equal(e.rel,'nofollow');
  assert.deepEqual(e.changes.at(-1),{at:iso(T0+15*DAY),field:'rel',from:'follow',to:'nofollow'});
  assert.ok(e.flags.includes('rel_degraded'));
  observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0+30*DAY});
  assert.ok(!(e.flags||[]).includes('rel_degraded'),'followed again: no longer degraded');
  for(let i=0;i<12;i++)observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(`<a href="${A}">anchor ${i}</a>`)),{ourDomains:OURS}),{now:T0+(31+i)*DAY});
  assert.equal(e.changes.length,10,'the last 10 changes only');
});
test('BL-5: content -> boilerplate and a moved target are degraded flags, not a state change; a second link of ours is its own entry',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0});
  observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page('',{footer:LINK_A})),{ourDomains:OURS}),{now:T0+DAY});
  const e=L[ledgerKey(SRC,A)];assert.equal(e.state,'live');assert.equal(e.placement,'boilerplate');assert.ok(e.flags.includes('moved_to_boilerplate'));
  const moved=observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page('<a href="https://gearuptofit.com/a-new">calc</a>')),{ourDomains:OURS}),{now:T0+2*DAY});
  assert.equal(moved.event,'live');assert.ok(e.flags.includes('target_changed'));assert.equal(e.current_target,'https://gearuptofit.com/a-new');
  // Both links on the page, one entry each: the old target missing is a miss, not a moved target.
  const two=classifyCheck(res(page('<a href="https://gearuptofit.com/b">b</a>')),{ourDomains:OURS});
  observe(L,{source_url:SRC,target_url:'https://gearuptofit.com/b'},two,{now:T0+3*DAY});
  assert.equal(observe(L,{source_url:SRC,target_url:A},two,{now:T0+3*DAY}).event,'missing');
});

/* ---------- BL-3 two strikes with reasons, recovered is not new, BL-4 backoff ---------- */
test('BL-3: one miss is missing, a second miss 3 d later is lost (link_removed); lost then found is recovered, not new',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0});
  const none=classifyCheck(res(page('nothing here')),{ourDomains:OURS});
  let r=observe(L,{source_url:SRC,target_url:A},none,{now:T0+14*DAY});const e=L[ledgerKey(SRC,A)];
  assert.equal(r.event,'missing');assert.equal(e.state,'missing');assert.equal(e.missing_since,iso(T0+14*DAY));assert.equal(e.next_check,iso(T0+17*DAY));
  r=observe(L,{source_url:SRC,target_url:A},none,{now:T0+15*DAY});assert.equal(r.event,'missing','a second miss within 3 d is not yet lost');
  r=observe(L,{source_url:SRC,target_url:A},none,{now:T0+17*DAY});
  assert.equal(r.event,'lost');assert.equal(e.state,'lost');assert.equal(e.lost_reason,'link_removed');assert.equal(e.lost_at,iso(T0+17*DAY));
  assert.equal(e.next_check,iso(T0+24*DAY),'lost: re-checked 7 d later');
  r=observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0+24*DAY});
  assert.equal(r.event,'recovered');assert.equal(e.state,'live');assert.equal(e.recovered_at,iso(T0+24*DAY));assert.equal(e.first_seen,iso(T0),'first_seen kept');
  assert.equal(e.lost_at,null);assert.equal(e.missing_since,null);
});
test('BL-3: a miss on a page that redirected elsewhere is lost with reason redirected',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0});
  const home=classifyCheck(res(page('home page'),{url:'https://pub.example/',redirected:true}),{ourDomains:OURS});
  observe(L,{source_url:SRC,target_url:A},home,{now:T0+DAY});observe(L,{source_url:SRC,target_url:A},home,{now:T0+5*DAY});
  const e=L[ledgerKey(SRC,A)];assert.equal(e.state,'lost');assert.equal(e.lost_reason,'redirected');
  // http -> https of the same page is not "redirected elsewhere".
  const L2={};observePage(L2,'http://pub.example/post',classifyCheck(res(page(LINK_A),{url:'http://pub.example/post'}),{ourDomains:OURS}),{now:T0});
  const r=observe(L2,{source_url:'http://pub.example/post',target_url:A},classifyCheck(res(page('x'),{url:'https://pub.example/post',redirected:true}),{ourDomains:OURS}),{now:T0+DAY});
  assert.equal(L2[r.key].missing_reason,'link_removed');
});
test('BL-4 / BL-9: a 403 or a 200 challenge keeps the link live with fail_streak+1 and backs off 4, 8, 16, 30 d',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0});const e=L[ledgerKey(SRC,A)];
  const ch=classifyCheck(res('<title>Just a moment...</title>',{headers:{server:'cloudflare'}}),{ourDomains:OURS});
  let r=observe(L,{source_url:SRC,target_url:A},ch,{now:T0+14*DAY});
  assert.equal(r.event,'unverifiable');assert.equal(e.state,'live');assert.equal(e.fail_streak,1);assert.equal(e.unverifiable_reason,'challenge');assert.equal(e.next_check,iso(T0+18*DAY));
  const forbidden=classifyCheck(res('',{status:403}),{ourDomains:OURS});
  observe(L,{source_url:SRC,target_url:A},forbidden,{now:T0+18*DAY});assert.equal(e.fail_streak,2);assert.equal(e.next_check,iso(T0+26*DAY));assert.equal(e.http_status,403);
  observe(L,{source_url:SRC,target_url:A},forbidden,{now:T0+26*DAY});assert.equal(e.next_check,iso(T0+42*DAY));assert.equal(e.state,'unverifiable','3 unreadable answers in a row: no longer shown as live');
  observe(L,{source_url:SRC,target_url:A},forbidden,{now:T0+42*DAY});assert.equal(e.next_check,iso(T0+72*DAY));
  observe(L,{source_url:SRC,target_url:A},forbidden,{now:T0+72*DAY});assert.equal(e.next_check,iso(T0+102*DAY),'capped at 30 d');
  assert.equal(e.last_seen,iso(T0),'never seen again, never invented');
  observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0+102*DAY});assert.equal(e.state,'live');assert.equal(e.fail_streak,0);
});
test('BL-6: a 404 then a 404 8 d later is lost with reason page_gone',()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{now:T0});const e=L[ledgerKey(SRC,A)];
  const gone=classifyCheck(res('',{status:404}),{ourDomains:OURS});
  assert.equal(observe(L,{source_url:SRC,target_url:A},gone,{now:T0+14*DAY}).event,'unverifiable');assert.equal(e.state,'live');
  assert.equal(observe(L,{source_url:SRC,target_url:A},gone,{now:T0+18*DAY}).event,'unverifiable','4 d apart is not yet gone');
  assert.equal(observe(L,{source_url:SRC,target_url:A},gone,{now:T0+22*DAY}).event,'lost');assert.equal(e.lost_reason,'page_gone');
});
test('a miss with no entry creates nothing (only links actually seen enter the ledger)',()=>{
  const L={};assert.equal(observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page('x')),{ourDomains:OURS}),{now:T0}).event,'none');
  assert.deepEqual(L,{});
});

/* ---------- seeding (one-time migration, idempotent) ---------- */
const prospects=()=>({
  w1:{id:'w1',site:'gearuptofit.com',status:'won',page_url:SRC,found_at:iso(T0-60*DAY),won:{target:A,anchor:'calc',rel:'follow',found_at:iso(T0-30*DAY),checked_at:iso(T0-2*DAY)},history:[]},
  w2:{id:'w2',site:'gearuptogrow.com',status:'won',page_url:SRC,found_at:iso(T0-50*DAY),won:{target:A,anchor:'calc',rel:'follow',found_at:iso(T0-29*DAY),checked_at:iso(T0-2*DAY)},history:[]},
  we:{id:'we',site:'gearuptofit.com',status:'won',page_url:'https://pub2.example/x',found_at:iso(T0-40*DAY),won:{page_url:'https://pub2.example/y',kind:'won_elsewhere',target:'https://gearuptofit.com/b',anchor:'b',rel:'nofollow',found_at:iso(T0-9*DAY),checked_at:iso(T0-9*DAY)}},
  l1:{id:'l1',site:'plantastichaven.com',status:'lost',page_url:'https://pub3.example/p',found_at:iso(T0-90*DAY),won:{target:'https://plantastichaven.com/c',anchor:'c',rel:'follow',found_at:iso(T0-80*DAY),checked_at:iso(T0-40*DAY)},history:[{type:'won',at:iso(T0-80*DAY)},{type:'lost',at:iso(T0-20*DAY),reason:'page_gone'}]},
  a1:{id:'a1',site:'plantastichaven.com',status:'already_linked',page_url:'https://pub4.example/q',found_at:iso(T0-10*DAY),existing_link:{url:'https://www.plantastichaven.com/d/',anchor:'',rel:'ugc'}},
  s1:{id:'s1',site:'gearuptofit.com',status:'sent',page_url:'https://pub5.example/r',found_at:iso(T0-5*DAY)},
  x1:{id:'x1',site:'gearuptofit.com',status:'already_linked',page_url:'https://pub6.example/s',found_at:iso(T0-5*DAY),existing_link:{url:'https://not-ours.example/z',anchor:'',rel:''}},
  l2:{id:'l2',site:'gearuptofit.com',status:'lost',page_url:'https://pub7.example/t',found_at:iso(T0-5*DAY)},
});
test('seedLedger: won, lost and already_linked prospects, nothing invented, idempotent, stamped once',()=>{
  const state={prospects:prospects()};
  const r=seedLedger(state,{ourDomains:OURS,now:T0});
  assert.equal(r.added,4);assert.equal(Object.keys(state.backlinks).length,4);assert.equal(state.migrations.backlink_ledger_v1,iso(T0));
  const w=state.backlinks[ledgerKey(SRC,A)];
  assert.equal(w.site,'gearuptofit.com');assert.equal(w.origin,'outreach');assert.equal(w.prospect_id,'w1');assert.equal(w.seeded,true);
  assert.equal(w.first_seen,iso(T0-30*DAY));assert.equal(w.last_seen,iso(T0-2*DAY));assert.equal(w.state,'live');
  assert.equal(w.http_status,null);assert.equal(w.canonical,null);assert.equal(w.noindex,null);assert.equal(w.last_checked,null);assert.equal(w.next_check,null);assert.equal(w.placement,null);
  const we=state.backlinks[ledgerKey('https://pub2.example/y','https://gearuptofit.com/b')];assert.equal(we.origin,'won_elsewhere');assert.equal(we.nofollow,true);
  const l=state.backlinks[ledgerKey('https://pub3.example/p','https://plantastichaven.com/c')];
  assert.equal(l.state,'lost');assert.equal(l.lost_at,iso(T0-20*DAY));assert.equal(l.lost_reason,'page_gone');assert.equal(l.last_seen,iso(T0-40*DAY));
  const a=state.backlinks[ledgerKey('https://pub4.example/q','https://www.plantastichaven.com/d/')];
  assert.equal(a.origin,'existing');assert.equal(a.site,'plantastichaven.com');assert.equal(a.ugc,true);assert.equal(a.first_seen,iso(T0-10*DAY));assert.equal(a.last_seen,iso(T0-10*DAY));
  const snap=JSON.stringify(state);
  assert.deepEqual(seedLedger(state,{ourDomains:OURS,now:T0+DAY}),{added:0});
  assert.equal(JSON.stringify(state),snap,'a second run changes nothing');
  // A prospect that turns already_linked later is picked up by the next run, and existing entries are never overwritten.
  state.prospects.s1.status='already_linked';state.prospects.s1.existing_link={url:'https://gearuptofit.com/e',anchor:'e',rel:''};
  state.backlinks[ledgerKey(SRC,A)].anchor='observed later';
  assert.deepEqual(seedLedger(state,{ourDomains:OURS,now:T0+2*DAY}),{added:1});
  assert.equal(state.backlinks[ledgerKey(SRC,A)].anchor,'observed later');assert.equal(state.migrations.backlink_ledger_v1,iso(T0));
  assert.deepEqual(seedLedger({},{ourDomains:OURS,now:T0}),{added:0},'old state without prospects loads');
});

/* ---------- BL-6: bounded re-check scheduler ---------- */
const entry=(src,tgt,extra={})=>({source_url:normUrl(src),source_domain:new URL(src).hostname,target_url:normUrl(tgt),site:'gearuptofit.com',anchor:'a',rel:'follow',nofollow:false,sponsored:false,ugc:false,placement:'content',origin:'outreach',prospect_id:null,
  first_seen:iso(T0-60*DAY),last_seen:iso(T0-20*DAY),last_checked:iso(T0-20*DAY),checks:1,http_status:200,final_url:normUrl(src),canonical:null,canonical_matches:null,noindex:false,page_nofollow:false,state:'live',
  missing_since:null,lost_at:null,lost_reason:null,recovered_at:null,etag:null,last_modified:null,next_check:iso(T0-DAY),fail_streak:0,changes:[],...extra});
const put=(L,e)=>{L[ledgerKey(e.source_url,e.target_url)]=e;return e};
test('BL-6: 40 due entries on 25 pages with max 10 give 10 fetches, one per page, missing first then the oldest live',async()=>{
  const L={},src=i=>`https://pub${i}.example/post`;
  for(let i=0;i<5;i++)put(L,entry(src(i),A,{state:'missing',missing_since:iso(T0-4*DAY),last_checked:iso(T0-(4+i)*DAY)}));
  for(let i=5;i<15;i++)put(L,entry(src(i),A,{last_checked:iso(T0-(15+i)*DAY)}));
  for(let i=15;i<20;i++)put(L,entry(src(i),A,{state:'unverifiable',fail_streak:3,last_checked:iso(T0-90*DAY)}));
  for(let i=20;i<25;i++)put(L,entry(src(i),A,{state:'lost',lost_at:iso(T0-30*DAY),last_checked:iso(T0-99*DAY)}));
  for(let i=0;i<15;i++)put(L,entry(src(i),'https://gearuptofit.com/second',{last_checked:iso(T0-2*DAY)}));
  assert.equal(Object.values(L).filter(e=>isDue(e,T0)).length,40);
  const groups=dueGroups(L,{now:T0});assert.equal(groups.length,25);
  const fetched=[];
  const state={backlinks:L};
  const stats=await recheckLedger({state,ourDomains:OURS,max:10,now:T0,fetchImpl:async u=>{fetched.push(String(u));return html(page(LINK_A))}});
  const live=[...Array(10)].map((_,k)=>5+k).sort((a,b)=>b-a).slice(0,5); // oldest last_checked first
  assert.deepEqual(fetched,[4,3,2,1,0,...live].map(src));
  assert.equal(stats.fetched,10);assert.equal(stats.pages_due,25);assert.equal(stats.deferred,15);
  // One fetch verified both links on each live page: the second target is missing there now.
  assert.equal(L[ledgerKey(src(14),'https://gearuptofit.com/second')].state,'missing');assert.equal(L[ledgerKey(src(14),A)].last_checked,iso(T0));
  assert.equal(RECHECK_MAX,30);
  const many={};for(let i=0;i<120;i++)put(many,entry(`https://many${i}.example/p`,A));
  const capped=await recheckLedger({state:{backlinks:many},ourDomains:OURS,max:500,now:T0,fetchImpl:async()=>html('',{status:500})});
  assert.equal(capped.fetched,100,'max is clamped to 100');assert.equal(capped.deferred,20);
  assert.equal((await recheckLedger({state:{backlinks:structuredClone(L)},ourDomains:OURS,max:0,now:T0,fetchImpl:async()=>{throw Error('no fetch at max 0')}})).fetched,0);
});
test('BL-6: an etag is sent and a 304 leaves last_seen alone; a parse older than 30 d forces a full GET',async()=>{
  const L={};const e=put(L,entry(SRC,A,{etag:'W/"v1"',last_parsed:iso(T0-14*DAY),last_seen:iso(T0-14*DAY)}));
  const D=put(L,entry('https://dated.example/p',A,{last_modified:'Mon, 30 Nov 2026 10:00:00 GMT',last_seen:iso(T0-2*DAY)}));
  const seen=[];const fetchImpl=async(u,o)=>{seen.push(o.headers);return new Response(null,{status:304,headers:{etag:'W/"v1"'}})};
  const stats=await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0,fetchImpl});
  assert.equal(seen.length,2);assert.equal(stats.not_modified,2);
  assert.equal(seen.find(h=>h['If-None-Match'])['If-None-Match'],'W/"v1"');
  assert.equal(seen.find(h=>h['If-Modified-Since'])['If-Modified-Since'],'Mon, 30 Nov 2026 10:00:00 GMT');assert.equal(D.last_seen,iso(T0-2*DAY));
  delete L[ledgerKey(D.source_url,D.target_url)];assert.equal(e.last_seen,iso(T0-14*DAY));assert.equal(e.last_checked,iso(T0));assert.equal(e.unchanged,true);assert.equal(e.state,'live');
  assert.ok(Date.parse(e.next_check)>=T0+13*DAY);
  e.last_parsed=iso(T0-31*DAY);e.next_check=iso(T0);seen.length=0;
  await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0+DAY,fetchImpl:async(u,o)=>{seen.push(o.headers);return html(page(LINK_A),{headers:{etag:'W/"v2"'}})}});
  assert.equal(seen[0]['If-None-Match'],undefined,'full GET');assert.equal(e.etag,'W/"v2"');assert.equal(e.last_seen,iso(T0+DAY));assert.equal(e.unchanged,undefined);
  // A missing link is never confirmed lost by a 304: its second look is a full GET.
  e.state='missing';e.missing_since=iso(T0);e.next_check=iso(T0);seen.length=0;
  await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0+4*DAY,fetchImpl:async(u,o)=>{seen.push(o.headers);return html(page(LINK_A))}});
  assert.equal(seen[0]['If-None-Match'],undefined);assert.equal(e.state,'live');
});
test('BL-6: 404 twice 8 d apart through the scheduler is page_gone; a 403 gives fail_streak 1 and +4 d',async()=>{
  const L={};const e=put(L,entry(SRC,A));const gone=async()=>html('',{status:404});
  let s=await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0,fetchImpl:gone});assert.equal(s.unverifiable,1);assert.equal(e.next_check,iso(T0+4*DAY));
  s=await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0+4*DAY,fetchImpl:gone});assert.equal(e.state,'live');
  s=await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0+12*DAY,fetchImpl:gone});
  assert.equal(e.state,'lost');assert.equal(e.lost_reason,'page_gone');assert.equal(s.lost,1);assert.equal(s.page_gone,1);
  const L2={};const f=put(L2,entry(SRC,A));
  await recheckLedger({state:{backlinks:L2},ourDomains:OURS,now:T0,fetchImpl:async()=>html('',{status:403})});
  assert.equal(f.fail_streak,1);assert.equal(f.next_check,iso(T0+4*DAY));assert.equal(f.state,'live');
});
test('BL-6: a lost entry more than 180 d old is not due; skipped pages, the deadline and not-yet-due entries are not fetched',async()=>{
  const old=entry(SRC,A,{state:'lost',lost_at:iso(T0-181*DAY),next_check:null});assert.equal(isDue(old,T0),false);
  assert.equal(isDue(entry(SRC,A,{state:'lost',lost_at:iso(T0-100*DAY),next_check:null}),T0),true);
  assert.equal(isDue(entry(SRC,A,{next_check:iso(T0+DAY)}),T0),false);
  const L={};put(L,entry(SRC,A));put(L,entry('https://pub9.example/x',A));
  const calls=[];const f=async u=>{calls.push(u);return html(page(LINK_A))};
  const s=await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0,deadline:Date.now()-1,fetchImpl:f});
  assert.equal(calls.length,0);assert.equal(s.deferred,2);
  await recheckLedger({state:{backlinks:L},ourDomains:OURS,now:T0,skip:new Set([SRC]),fetchImpl:f});
  assert.deepEqual(calls,['https://pub9.example/x'],'a page checkLinks already read this cycle is skipped');
  // Lost cadence: 7 d, then 14 d, then every 30 d, frozen 180 d after the loss.
  const L3={};const l=put(L3,entry(SRC,A,{state:'lost',lost_at:iso(T0),next_check:iso(T0)}));const none=async()=>html(page('no link'));
  await recheckLedger({state:{backlinks:L3},ourDomains:OURS,now:T0,fetchImpl:none});assert.equal(l.next_check,iso(T0+7*DAY));
  await recheckLedger({state:{backlinks:L3},ourDomains:OURS,now:T0+7*DAY,fetchImpl:none});assert.equal(l.next_check,iso(T0+21*DAY));
  await recheckLedger({state:{backlinks:L3},ourDomains:OURS,now:T0+21*DAY,fetchImpl:none});assert.equal(l.next_check,iso(T0+51*DAY));
  await recheckLedger({state:{backlinks:L3},ourDomains:OURS,now:T0+171*DAY,fetchImpl:none});assert.equal(l.next_check,iso(T0+180*DAY));
  await recheckLedger({state:{backlinks:L3},ourDomains:OURS,now:T0+180*DAY,fetchImpl:none});assert.equal(l.next_check,null);assert.equal(isDue(l,T0+181*DAY),false);
});
test('BL-6: an already_linked seed is re-checked within its first cycle, and a truncated page never turns it lost',async()=>{
  const state={prospects:{a1:prospects().a1}};seedLedger(state,{ourDomains:OURS,now:T0});
  const e=Object.values(state.backlinks)[0];assert.equal(isDue(e,T0),true);
  const s=await recheckLedger({state,ourDomains:OURS,now:T0,fetchImpl:async()=>html(page('<a rel="ugc" href="https://www.plantastichaven.com/d/">x</a>'))});
  assert.equal(s.fetched,1);assert.equal(s.live,1);assert.equal(e.last_checked,iso(T0));assert.equal(e.last_seen,iso(T0));assert.equal(e.http_status,200);assert.equal(e.placement,'content');
  e.next_check=iso(T0);
  const big='x'.repeat(16384*55)+'<a href="https://www.plantastichaven.com/d/">x</a>',stream=()=>new ReadableStream({start(c){const t=new TextEncoder();for(let i=0;i<big.length;i+=16384)c.enqueue(t.encode(big.slice(i,i+16384)));c.close()}});
  const t=await recheckLedger({state,ourDomains:OURS,now:T0+DAY,fetchImpl:async()=>new Response(stream(),{status:200,headers:{'content-type':'text/html'}})});
  assert.equal(t.truncated,1);assert.equal(e.state,'live');assert.equal(e.unverifiable_reason,'truncated');
});

/* ---------- BL-10: destination health ---------- */
test('BL-10: crawl map first, then at most 20 GETs to our own hosts; a 404 is a failure, a 301 to a healthy page is not, a foreign host is never fetched',async()=>{
  const L={};
  const ok=put(L,entry('https://p1.example/a','https://gearuptofit.com/ok'));
  const nf=put(L,entry('https://p2.example/a','https://gearuptofit.com/gone'));
  const rd=put(L,entry('https://p3.example/a','https://gearuptogrow.com/old'));
  const cr=put(L,entry('https://p4.example/a','https://plantastichaven.com/crawled/'));
  const fo=put(L,entry('https://p5.example/a','https://not-ours.example/page'));
  const lost=put(L,entry('https://p6.example/a','https://gearuptofit.com/lost',{state:'lost'}));
  const crawl=[{site:'plantastichaven.com',pages:[{url:'https://plantastichaven.com/crawled/',final_url:'https://plantastichaven.com/crawled/',status:200,technical_status:'technically_eligible',fetched_at:iso(T0-3600e3)}]}];
  const calls=[];
  const fetchImpl=async u=>{u=String(u);calls.push(u);
    if(u==='https://gearuptofit.com/ok')return html(page('',{canonical:'https://gearuptofit.com/ok'}));
    if(u==='https://gearuptofit.com/gone')return html('',{status:404});
    if(u==='https://gearuptogrow.com/old')return new Response(null,{status:301,headers:{location:'https://gearuptogrow.com/new'}});
    if(u==='https://gearuptogrow.com/new')return html(page('',{canonical:'https://gearuptogrow.com/new'}));
    throw Error('unexpected fetch '+u)};
  const s=await targetHealth(L,crawl,{fetchImpl,ourDomains:OURS,now:T0});
  assert.deepEqual(calls.sort(),['https://gearuptofit.com/gone','https://gearuptofit.com/ok','https://gearuptogrow.com/new','https://gearuptogrow.com/old']);
  assert.equal(ok.target_status,200);assert.equal(ok.target_issue,null);assert.equal(ok.target_checked_at,iso(T0));
  assert.equal(nf.target_status,404);assert.equal(nf.target_issue,'not_found');
  assert.equal(rd.target_issue,'redirect_ok','a 301 to a live, indexable, self-canonical page of ours is legitimate');assert.equal(rd.target_final_url,'https://gearuptogrow.com/new');assert.equal(rd.target_status,200);
  assert.equal(cr.target_status,200);assert.equal(cr.target_issue,null);assert.equal(cr.target_checked_at,iso(T0-3600e3),'the crawl time, not a new GET');
  assert.equal(fo.target_status,undefined);assert.equal(lost.target_status,undefined,'only live links');
  assert.deepEqual(s,{live:5,from_crawl:1,fetched:3,not_ours:1,broken:1,redirects:1,issues:{not_found:1}});
  assert.deepEqual(brokenTargets(L).map(x=>x.target_issue),['not_found']);
  assert.equal(ledgerCounts(L,{now:T0}).broken_targets,1);assert.equal(ledgerCounts(L,{now:T0}).redirected_targets,1);
  // The GET budget: 25 live targets of ours not in the crawl, 20 fetched.
  const M={};for(let i=0;i<25;i++)put(M,entry(`https://q${i}.example/a`,`https://gearuptofit.com/t${i}`));
  let n=0;const s2=await targetHealth(M,{},{fetchImpl:async()=>{n++;return html(page(''))},ourDomains:OURS,now:T0});
  assert.equal(n,20);assert.equal(TARGET_MAX,20);assert.equal(s2.fetched,20);
});

/* ---------- size, privacy, vault ---------- */
test('BL-5: 1,000 entries serialize to under 1 MB (typical URL lengths; about 1.1 KB a link with 95-character URLs)',()=>{
  const fill=(L,src,tgt,i)=>observePage(L,src,classifyCheck(res(page(`<a href="${tgt}">running shoe size calculator</a>`,{canonical:src}),{url:src,headers:{etag:'W/"5f2a-1b9c3d"','last-modified':'Mon, 30 Nov 2026 10:00:00 GMT'}}),{ourDomains:OURS}),{origin:'outreach',prospect_id:'p'+i,now:T0});
  // Our best URLs average 59 characters (public summary, 2026-12-03); publisher pages here are 66.
  const L={};for(let i=0;i<1000;i++)fill(L,`https://www.runner-blog-${i}.example/blog/running-shoe-sizing-guide/`,'https://gearuptofit.com/tools/running-shoe-size-calculator/',i);
  const bytes=Buffer.byteLength(JSON.stringify(L));
  assert.equal(Object.keys(L).length,1000);assert.ok(bytes<1e6,`${bytes} bytes`);
  const W={};for(let i=0;i<100;i++)fill(W,`https://www.some-publisher-number-${i}.example/2026/11/a-long-article-slug-about-training-plans-${i}/`,'https://gearuptofit.com/tools/running-shoe-size-calculator/',i);
  assert.ok(Buffer.byteLength(JSON.stringify(W))<120e3,'long URLs: under 1.2 KB a link');
});
test('ledgerCounts are counts only: no URL, anchor, publisher or origin; prune drops only lost entries older than 400 d',()=>{
  const L={};
  put(L,entry('https://secret-pub.example/a',A,{anchor:'secret anchor',origin:'exchange',last_checked:iso(T0-DAY)}));
  put(L,entry('https://secret-pub2.example/a',A,{state:'lost',lost_at:iso(T0-401*DAY)}));
  put(L,entry('https://secret-pub3.example/a',A,{state:'lost',lost_at:iso(T0-100*DAY),recovered_at:null}));
  put(L,entry('https://secret-pub4.example/a',A,{state:'missing',placement:'boilerplate',recovered_at:iso(T0-5*DAY)}));
  const c=ledgerCounts(L,{now:T0});
  assert.deepEqual(c,{total:4,live:1,missing:1,lost:2,unverifiable:0,editorial:1,followed:1,recovered:1,verified_14d:1,broken_targets:0,redirected_targets:0,by_site:{'gearuptofit.com':{live:1,lost:2}}});
  assert.doesNotMatch(JSON.stringify(c),/secret|https?:|anchor|exchange|outreach/);
  assert.deepEqual(ledgerCounts(undefined),{total:0,live:0,missing:0,lost:0,unverifiable:0,editorial:0,followed:0,recovered:0,verified_14d:0,broken_targets:0,redirected_targets:0,by_site:{}});
  assert.equal(pruneLedger(L,{now:T0}),1);assert.equal(Object.keys(L).length,3);
});
test('the vault seals and opens a state with a ledger unchanged (format untouched)',async()=>{
  const state={v:1,prospects:prospects()};seedLedger(state,{ourDomains:OURS,now:T0});
  const box=await seal(state,'ledger-vault-test-key-0123456789');
  assert.equal(box.v,2);assert.equal(box.z,'gzip');assert.equal(box.alg,'AES-256-GCM');
  assert.deepEqual(await open(box,'ledger-vault-test-key-0123456789'),state);
});
test('SEC-1: a whole cycle with a ledger in the vault keeps it there and publishes none of it',async()=>{
  const {runAutopilot}=await import('../../scripts/autopilot/run.mjs');const {sealJson,open:openBox}=await import('../../scripts/autopilot/vault.mjs');
  const KEY='backlink-ledger-test-key-'.repeat(2),dir=await mkdtemp(join(tmpdir(),'lf-ledger-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const L={};put(L,entry('https://ledger-secret-pub.example/guide',A,{anchor:'ledger secret anchor',canonical:'https://ledger-secret-mirror.example/guide'}));
  const state0={v:1,created_at:iso(Date.now()-60*DAY),suppression:{},queries:{},ledger:[],contacted:{},domains:{},prospects:{},backlinks:L};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('nothing is sent in this test')},draft:async()=>{},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  const printed=[],log=console.log;console.log=(...a)=>printed.push(a.join(' '));
  try{
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off'},argv:[],fetchImpl:async()=>html('',{status:404}),mailer,useCache:false,paths});
    console.log=log;
    for(const t of [JSON.stringify(summary),await readFile(paths.summary,'utf8'),printed.join('\n')])assert.doesNotMatch(t,/ledger-secret|ledger secret/i,'no ledger data in public or in the log');
    const after=await openBox(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    // Wave 2: the backlink_recheck stage re-reads due links, so the ledger is kept (same links, same anchors) and re-checked in the vault.
    assert.deepEqual(Object.keys(after.backlinks).sort(),Object.keys(L).sort(),'the vault keeps the same ledger entries');
    for(const [k,e] of Object.entries(L)){const a=after.backlinks[k];
      assert.equal(a.anchor,e.anchor,'the anchor is kept');assert.equal(a.source_url,e.source_url);assert.equal(a.target_url,e.target_url);
      assert.notEqual(a.last_checked,e.last_checked,'the due link was re-checked this cycle')}
  }finally{console.log=log;await rm(dir,{recursive:true,force:true})}
});
test('page changes between two reads are recorded; old or odd records never break a check and nothing is written to a state without a ledger',async()=>{
  const L={};observePage(L,SRC,classifyCheck(res(page(LINK_A,{canonical:SRC})),{ourDomains:OURS}),{now:T0});
  observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(LINK_A,{canonical:SRC})),{ourDomains:OURS}),{now:T0+14*DAY});
  observe(L,{source_url:SRC,target_url:A},classifyCheck(res(page(LINK_A,{canonical:'https://mirror.example/post'})),{ourDomains:OURS}),{now:T0+28*DAY});
  const e=L[ledgerKey(SRC,A)];
  assert.deepEqual(e.changes,[{at:iso(T0+28*DAY),field:'canonical_matches',from:true,to:false}]);assert.deepEqual(e.flags,['canonicalized']);
  const odd=put({},entry(SRC,A,{state:'missing',missing_since:null,next_check:'not a date'}));
  assert.equal(isDue(odd,T0),true,'an unreadable next_check is due, never stuck');
  const r=observe({[ledgerKey(SRC,A)]:odd},{source_url:SRC,target_url:A},classifyCheck(res(page('x')),{ourDomains:OURS}),{now:T0});
  assert.equal(r.event,'missing');assert.equal(odd.missing_since,iso(T0));
  const state={prospects:{}};
  assert.equal((await recheckLedger({state,ourDomains:OURS,now:T0,fetchImpl:async()=>{throw Error('nothing to fetch')}})).fetched,0);
  assert.equal('backlinks' in state,false);assert.deepEqual(seedLedger(state,{ourDomains:OURS}),{added:0});assert.equal('backlinks' in state,false);assert.equal('migrations' in state,false);
});

/* ---------- review fixes ---------- */
test('W1T4-C5: a whole streamed body whose last chunk reaches maxBytes is not flagged truncated',async()=>{
  const doc='<html><body>'+'x'.repeat(1000-26)+'</body></html>';
  const mk=chunks=>async()=>new Response(new ReadableStream({start(c){const e=new TextEncoder();for(const s of chunks)c.enqueue(e.encode(s));c.close()}}),{status:200,headers:{'content-type':'text/html'}});
  for(const [max,chunks] of [[1000,[doc]],[900,[doc.slice(0,500),doc.slice(500)]]]){
    const r=await fetchPage(SRC,{maxBytes:max,fetchImpl:mk(chunks)});
    assert.equal(r.body,doc);assert.equal('truncated' in r,false,`max ${max}: the whole document was read`)}
  const cut=await fetchPage(SRC,{maxBytes:900,fetchImpl:mk([doc.slice(0,500),doc.slice(500),'<p>more</p>'])});
  assert.equal(cut.truncated,true,'a chunk left unread is still a cut');
});
test('W1T4-C4: targetHealth checks the page a moved link now points to, not the old target',async()=>{
  const L={},old='https://gearuptofit.com/old-guide',nu='https://gearuptofit.com/new-guide';
  const e=put(L,entry(SRC,old,{flags:['target_changed'],current_target:nu}));
  const crawl=[{site:'gearuptofit.com',pages:[{url:old,status:404,technical_status:'unreachable_from_probe',fetched_at:iso(T0)},{url:nu,status:200,technical_status:'technically_eligible',fetched_at:iso(T0)}]}];
  await targetHealth(L,crawl,{ourDomains:OURS,now:T0,fetchImpl:async()=>{throw Error('no fetch')}});
  assert.equal(e.target_status,200);assert.equal(e.target_issue,null);
  assert.deepEqual(brokenTargets(L),[]);assert.equal(ledgerCounts(L,{now:T0}).broken_targets,0);
  // Not crawled: the GET goes to the current target, and the broken list names the URL that was checked.
  const M={},f=put(M,entry(SRC,old,{flags:['target_changed'],current_target:nu})),calls=[];
  await targetHealth(M,{},{ourDomains:OURS,now:T0,fetchImpl:async u=>{calls.push(String(u));return html('',{status:404})}});
  assert.deepEqual(calls,[nu]);assert.equal(f.target_issue,'not_found');assert.equal(brokenTargets(M)[0].target_url,nu);
});
test('W1T4-C1: observePage across a moved target keeps one entry: no duplicate new win, no false lost later',()=>{
  const L={},old='https://gearuptofit.com/old-guide',nu='https://gearuptofit.com/new-guide';
  const at=href=>classifyCheck(res(page(`<a href="${href}">fit</a>`)),{ourDomains:OURS});
  assert.deepEqual(observePage(L,SRC,at(old),{origin:'outreach',now:T0}).map(r=>r.event),['new']);
  assert.deepEqual(observePage(L,SRC,at(nu),{now:T0+15*DAY}).map(r=>r.event),['live'],'the moved link is the old entry, not a new win');
  assert.equal(Object.keys(L).length,1);const e=L[ledgerKey(SRC,old)];
  assert.ok(e.flags.includes('target_changed'));assert.equal(e.current_target,nu);
  for(const d of [20,25,40])assert.deepEqual(observePage(L,SRC,at(nu),{now:T0+d*DAY}).map(r=>r.event),['live'],`day ${d}`);
  assert.equal(Object.keys(L).length,1);assert.equal(e.state,'live');assert.equal(ledgerCounts(L,{now:T0+40*DAY}).live,1);
});
test('W1T4-C2: a www or http/https variant of a known link is that link, not a new entry',()=>{
  const S={prospects:{p1:{id:'p1',status:'already_linked',page_url:SRC,existing_link:{url:'https://www.gearuptofit.com/a',anchor:'fit',rel:''}},
    p2:{id:'p2',status:'already_linked',page_url:SRC,existing_link:{url:'http://gearuptofit.com/a/',anchor:'fit',rel:''}}}};
  assert.equal(seedLedger(S,{ourDomains:OURS,now:T0}).added,1,'two prospects naming one link in two spellings seed one entry');
  const r=observePage(S.backlinks,SRC,classifyCheck(res(page(LINK_A)),{ourDomains:OURS}),{origin:'outreach',now:T0+DAY});
  assert.deepEqual(r.map(x=>x.event),['live']);assert.equal(Object.keys(S.backlinks).length,1);
  assert.deepEqual(ledgerCounts(S.backlinks,{now:T0+DAY}).by_site,{'gearuptofit.com':{live:1,lost:0}});
  // A second link of ours stored in another spelling is that entry's link, not the first one moved.
  const L={};put(L,entry(SRC,A));put(L,entry(SRC,'https://www.gearuptofit.com/b'));
  const two=classifyCheck(res(page('<a href="https://gearuptofit.com/b">b</a>')),{ourDomains:OURS});
  const ev=Object.fromEntries(observePage(L,SRC,two,{now:T0+DAY}).map(x=>[x.entry.target_url,x.event]));
  assert.deepEqual(ev,{[normUrl(A)]:'missing','https://www.gearuptofit.com/b':'live'});assert.equal(Object.keys(L).length,2);
});
test('W1T4-C3: a publisher article whose title uses a challenge phrase is read normally; a link of ours found is never a challenge',()=>{
  const c=classifyCheck(res(page(LINK_A,{title:"Checking Your Browser's Cookie Settings: A Complete Guide"})),{ourDomains:OURS});
  assert.equal(c.status,'ok');assert.equal(matchLink(c,A,{source_url:SRC}).outcome,'hit');
  assert.equal(matchLink(classifyCheck(res(page('nothing',{title:'Just a Moment of Calm'})),{ourDomains:OURS}),A,{source_url:SRC}).outcome,'miss','a removed link on such a page is a miss, so it can become lost');
  // Even when the heuristic fires (here the edge header), a page that carries our link is the real page.
  const hdr=classifyCheck(res(page(LINK_A),{headers:{'cf-mitigated':'challenge'}}),{ourDomains:OURS});
  assert.equal(hdr.status,'ok');assert.equal(matchLink(hdr,A,{source_url:SRC}).outcome,'hit');
  assert.equal(classifyCheck(res(page('nothing'),{headers:{'cf-mitigated':'challenge'}}),{ourDomains:OURS}).reason,'challenge');
});

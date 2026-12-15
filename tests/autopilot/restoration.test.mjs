// Link restoration proposals: one cause per problem, a confident 301 or none, drafts only where allowed, closed loop, counts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {causeOf,bestReplacement,planRestorations,restorationCounts,restoreDraft,CAUSES} from '../../scripts/autopilot/restoration.mjs';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString();
const OURS='own-site.example';
const link=(src,target,extra={})=>({source_url:src,source_domain:new URL(src).hostname,target_url:target,site:OURS,anchor:'pace calculator',rel:'',nofollow:false,sponsored:false,ugc:false,
  placement:'content',origin:'outreach',prospect_id:null,first_seen:ago(90),last_seen:ago(2),last_checked:ago(2),state:'live',fail_streak:0,changes:[],...extra});
const page=(path,title,extra={})=>({site:OURS,url:`https://${OURS}${path}`,final_url:`https://${OURS}${path}`,status:200,technical_status:'technically_eligible',title,h1:title,...extra});
const PAGES=[page('/running-pace-calculator/','Running Pace Calculator'),page('/marathon-training-plan/','Marathon Training Plan'),page('/about/','About us'),
  page('/old-pace-tool/','Pace tool',{technical_status:'blocked_noindex'})];

test('each problem gets exactly one cause: our page, the publisher, gone, weaker, unconfirmed, exchange; healthy links none',()=>{
  const T=`https://${OURS}/x/`,S='https://pub.example/a/';
  assert.equal(causeOf(link(S,T)),null);
  assert.equal(causeOf(link(S,T,{target_issue:'redirect_ok'})),null,'a 301 to a healthy page is not a problem');
  assert.equal(causeOf(link(S,T,{target_issue:'not_found'})),'target_broken');
  assert.equal(causeOf(link(S,T,{target_issue:'redirect_review'})),'target_redirect');
  assert.equal(causeOf(link(S,T,{flags:['rel_degraded']})),'degraded');
  assert.equal(causeOf(link(S,T,{flags:['noindexed']})),'degraded');
  assert.equal(causeOf(link(S,T,{state:'missing'})),'transient');
  assert.equal(causeOf(link(S,T,{state:'unverifiable'})),'transient');
  assert.equal(causeOf(link(S,T,{state:'lost',lost_at:ago(5),lost_reason:'link_removed'})),'link_removed');
  assert.equal(causeOf(link(S,T,{state:'lost',lost_at:ago(5),lost_reason:'redirected',final_url:'https://pub.example/b/'})),'source_moved');
  assert.equal(causeOf(link(S,T,{state:'lost',lost_at:ago(5),lost_reason:'page_gone'})),'source_gone');
  assert.equal(causeOf(link(S,T,{state:'lost',lost_at:ago(5),lost_reason:'link_removed',origin:'exchange'})),'exchange_held');
  assert.equal(causeOf(link(S,T,{state:'lost',lost_at:ago(200),lost_reason:'link_removed'})),null,'past the 180-day window');
  assert.equal(causeOf(link(S,T,{target_issue:'not_found',flags:['rel_degraded']})),'target_broken','our side first: one cause');
});

test('bestReplacement: a confident match on the same site, healthy pages only; none rather than a guess',()=>{
  const r=bestReplacement(`https://${OURS}/pace-calculator-for-runners/`,{site:OURS,anchors:['running pace calculator'],pages:PAGES});
  assert.equal(r.url,`https://${OURS}/running-pace-calculator/`);assert.ok(r.shared.includes('pace')&&r.shared.includes('calculator'));
  assert.equal(bestReplacement(`https://${OURS}/pace-tool/`,{site:OURS,pages:PAGES}),null,'the noindexed page is not a candidate and nothing else matches');
  assert.equal(bestReplacement(`https://${OURS}/gardening-shed-ideas/`,{site:OURS,pages:PAGES}),null,'no overlap: no guess');
  assert.equal(bestReplacement(`https://${OURS}/running-pace-calculator-2/`,{site:'other.example',pages:PAGES}),null,'never another site');
});

test('our side: one proposal per broken page of ours, with the 301 and the links it restores',()=>{
  const T=`https://${OURS}/pace-calculator-for-runners/`;
  const state={prospects:{},suppression:{},backlinks:{
    a:link('https://pub-a.example/1/',T,{target_issue:'not_found',target_status:404}),
    b:link('https://pub-b.example/2/',T,{target_issue:'not_found',target_status:404,nofollow:true,rel:'nofollow'}),
    c:link('https://pub-c.example/3/',`https://${OURS}/loop/`,{target_issue:'redirect_review',target_final_url:`https://${OURS}/marathon-training-plan/`})}};
  const r=planRestorations({state,pages:PAGES});
  assert.equal(r.causes.target_broken,2);assert.equal(r.causes.target_redirect,1);assert.equal(r.proposed,2);
  const fix=Object.values(state.restorations).find(x=>x.cause==='target_broken');
  assert.equal(fix.links,2);assert.equal(fix.referring_domains,2);assert.equal(fix.followed_editorial_domains,1);
  assert.deepEqual(fix.redirect,{from:'/pace-calculator-for-runners/',to:`https://${OURS}/running-pace-calculator/`,code:301});
  const tmp=Object.values(state.restorations).find(x=>x.cause==='target_redirect');
  assert.equal(tmp.redirect.to,`https://${OURS}/marathon-training-plan/`);assert.match(tmp.action,/301/);
  // Planning again refreshes, never duplicates.
  const again=planRestorations({state,pages:PAGES});assert.equal(again.proposed,0);assert.equal(again.refreshed,2);assert.equal(Object.keys(state.restorations).length,2);
});

test('publisher side: one proposal per page, a draft only when allowed, acquired ranked above preexisting, no reciprocity',()=>{
  const T=`https://${OURS}/running-pace-calculator/`,lost=(src,extra)=>link(src,T,{state:'lost',lost_at:ago(4),lost_reason:'link_removed',...extra});
  const state={suppression:{'opted.example':{reason:'Opt-out',at:ago(1)}},owner_skipped_domains:{},prospects:{
    p1:{id:'p1',site:OURS,domain:'pub1.example',email:'ed@pub1.example',title:'Pace guide',author:'Jane Doe',status:'won'},
    p2:{id:'p2',site:OURS,domain:'opted.example',email:'ed@opted.example',status:'won'}},backlinks:{
    a:lost('https://pub1.example/guide/',{prospect_id:'p1'}),
    a2:lost('https://pub1.example/guide/',{prospect_id:'p1',target_url:`https://${OURS}/marathon-training-plan/`}),
    b:lost('https://opted.example/x/',{prospect_id:'p2'}),
    c:lost('https://organic.example/y/',{origin:'existing'}),
    d:link('https://moved.example/old/',T,{state:'lost',lost_at:ago(3),lost_reason:'redirected',final_url:'https://moved.example/new/',prospect_id:'p1'}),
    e:link('https://gone.example/z/',T,{state:'lost',lost_at:ago(9),lost_reason:'page_gone'}),
    f:link('https://weak.example/w/',T,{flags:['rel_degraded'],nofollow:true}),
    g:lost('https://swap.example/s/',{origin:'exchange'})}};
  const r=planRestorations({state,pages:PAGES,senderName:'Alex'});
  assert.equal(r.causes.link_removed,4);assert.equal(r.causes.source_moved,1);assert.equal(r.causes.source_gone,1);assert.equal(r.causes.degraded,1);assert.equal(r.causes.exchange_held,1);
  const R=Object.values(state.restorations),by=d=>R.find(x=>x.domain===d);
  assert.equal(R.filter(x=>x.domain==='pub1.example').length,1,'two lost links on one page: one proposal');
  assert.equal(by('pub1.example').targets.length,2);
  const d=by('pub1.example').draft;assert.match(d,/^Hi Jane,/);assert.match(d,/Pace guide/);assert.match(d,/running-pace-calculator/);assert.match(d,/no problem/);
  assert.doesNotMatch(d,/in return|exchange|reciproc|we('ll| will) link|swap|follow(ed)? link|nofollow|rank/i);
  assert.equal(by('opted.example').draft,null);assert.equal(by('opted.example').no_draft_reason,'suppressed');
  assert.equal(by('organic.example').no_draft_reason,'no_contact');assert.equal(by('organic.example').origin,'preexisting');
  assert.ok(by('pub1.example').priority>by('organic.example').priority,'acquired first');
  assert.match(by('moved.example').draft,/moved\.example\/new/);
  for(const d of ['gone.example','weak.example','swap.example'])assert.equal(by(d),undefined,`${d}: recorded, never asked`);
});

test('fix our page first: no publisher draft while the page it linked to fails',()=>{
  const T=`https://${OURS}/gone-page/`;
  const state={suppression:{},prospects:{p:{id:'p',email:'ed@pub.example',domain:'pub.example',site:OURS}},backlinks:{
    a:link('https://pub.example/a/',T,{state:'lost',lost_at:ago(2),lost_reason:'link_removed',prospect_id:'p',target_issue:'not_found'})}};
  planRestorations({state,pages:PAGES});
  assert.equal(Object.values(state.restorations)[0].no_draft_reason,'fix_our_page_first');
});

test('closed loop: resolved only when a check sees the fix; aged out is expired; dismissed is never rewritten',()=>{
  const T=`https://${OURS}/running-pace-calculator/`;
  const state={suppression:{},prospects:{},backlinks:{
    a:link('https://pub-a.example/1/',T,{state:'lost',lost_at:ago(3),lost_reason:'link_removed'}),
    b:link('https://pub-b.example/2/',T,{state:'lost',lost_at:ago(3),lost_reason:'link_removed'}),
    c:link('https://pub-c.example/3/',`https://${OURS}/x/`,{target_issue:'not_found'})}};
  planRestorations({state,pages:PAGES});
  const id=d=>Object.values(state.restorations).find(x=>x.domain===d||x.target_url===d).id;
  const ia=id('pub-a.example'),ib=id('pub-b.example'),ic=id(`https://${OURS}/x/`);
  Object.assign(state.backlinks.a,{state:'live',recovered_at:ago(0),lost_at:null,lost_reason:null});   // the link is back
  state.backlinks.b.lost_at=ago(400);                                                                  // aged out
  state.backlinks.c.target_issue=null;                                                                  // our page fixed
  const r=planRestorations({state,pages:PAGES});
  assert.equal(state.restorations[ia].status,'resolved');assert.equal(state.restorations[ic].status,'resolved');
  assert.equal(state.restorations[ib].status,'expired');assert.equal(r.resolved,2);assert.equal(r.expired,1);
  // An owner-dismissed proposal stays as the owner left it.
  state.backlinks.a.state='lost';state.backlinks.a.lost_at=ago(1);state.backlinks.a.lost_reason='link_removed';
  state.restorations[ia].status='dismissed';planRestorations({state,pages:PAGES});assert.equal(state.restorations[ia].status,'dismissed');
  const c=restorationCounts(state);
  assert.deepEqual(Object.keys(c.causes),CAUSES);assert.equal(c.resolved_30d,1,'the dismissed one no longer counts as resolved');
  assert.doesNotMatch(JSON.stringify(c),/https?:|example|@/,'counts only');
});

test('restoreDraft: an easy no and the opt-out line, nothing promised',()=>{
  const d=restoreDraft({prospect:null,source_url:'https://p.example/a',target_url:'https://o.example/t',target_title:'T',anchor:'a',senderName:'',site:'o.example'});
  assert.match(d,/^Hi there,/);assert.match(d,/won't follow up/);assert.match(d,/The editorial team/);
});

test('a whole cycle: the restorations stage runs, nothing is sent, and the public summary holds counts only',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-restore-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')},KEY='restore-test-key-'.repeat(2);
  const A=SITES[0].domain;
  const state0={v:1,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{},domains:{},prospects:{
    q:{id:'q',site:A,domain:'pub-secret.example',email:'ed@pub-secret.example',status:'won',history:[]}},backlinks:{
    k:{...link('https://pub-secret.example/a/',`https://${A}/`,{prospect_id:'q',state:'lost',lost_at:ago(3),lost_reason:'link_removed',next_check:ago(-20)}),site:A}}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  let sent=0;
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{sent++;throw Error('nothing is sent')},draft:async()=>{sent++},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  try{
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off'},argv:[],
      fetchImpl:async()=>new Response('',{status:404}),mailer,useCache:false,paths});
    assert.equal(summary.stages.restorations.ok,true);assert.equal(sent,0);
    assert.ok(summary.restoration.causes.link_removed>=1);
    assert.doesNotMatch(JSON.stringify({r:summary.restoration,s:summary.stages.restorations}),/secret|@|https?:/);
    const s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    const p=Object.values(s.restorations).find(x=>x.side==='source');
    assert.ok(p&&p.draft&&p.status==='proposed','the draft lives in the sealed vault');
  }finally{await rm(dir,{recursive:true,force:true})}
});

test('a second run with the same clock counts refreshes, not new proposals (no timing dependence)',()=>{
  const now=new Date(),T=`https://${OURS}/gone/`;
  const state={prospects:{},suppression:{},backlinks:{a:link('https://pub-a.example/1/',T,{target_issue:'not_found'})}};
  assert.equal(planRestorations({state,pages:PAGES,now}).proposed,1);
  const again=planRestorations({state,pages:PAGES,now});assert.equal(again.proposed,0);assert.equal(again.refreshed,1);
});

test('a failing page of ours is confirmed only when seen again later; one bad answer stays re-checking, with its evidence',async()=>{
  const {targetConfirmed,targetHealth}=await import('../../scripts/autopilot/backlinks.mjs');
  const H=3600e3,T=`https://${OURS}/gone/`,e={state:'live',source_url:'https://p.example/a',target_url:T,site:OURS};
  const first=new Date(Date.now()-30*H).toISOString(),L={k:e},crawlAt=at=>[{site:OURS,url:T,final_url:T,status:404,technical_status:'not_found',fetched_at:at}];
  await targetHealth(L,crawlAt(first),{ourDomains:[OURS]});
  assert.equal(e.target_issue,'not_found');assert.equal(e.target_fail_checks,1);assert.equal(targetConfirmed(e),false,'once: not confirmed');
  await targetHealth(L,crawlAt(first),{ourDomains:[OURS]});
  assert.equal(e.target_fail_checks,1,'the same cached observation does not count twice');
  await targetHealth(L,crawlAt(new Date().toISOString()),{ourDomains:[OURS]});
  assert.equal(e.target_fail_checks,2);assert.equal(targetConfirmed(e),true,'seen again 30 h later: confirmed');
  assert.equal(e.target_history.length,2);
  const state={prospects:{},suppression:{},backlinks:L};planRestorations({state,pages:PAGES});
  const r=Object.values(state.restorations)[0];assert.equal(r.confirmed,true);assert.equal(r.evidence.checks,2);assert.equal(r.evidence.history.length,2);
  assert.equal(restorationCounts(state).open_ours_confirmed,1);
  // A server error needs 3 observations over 48 h; a healthy answer clears the failure.
  const s5={target_issue:'server_error',target_fail_checks:2,target_failing_since:new Date(Date.now()-50*H).toISOString()};
  assert.equal(targetConfirmed(s5),false);assert.equal(targetConfirmed({...s5,target_fail_checks:3}),true);
  await targetHealth(L,[{site:OURS,url:T,final_url:T,status:200,technical_status:'technically_eligible',fetched_at:new Date(Date.now()+H).toISOString()}],{ourDomains:[OURS]});
  assert.equal(e.target_issue,null);assert.equal(e.target_fail_checks,undefined);assert.equal(e.target_history.length,3,'history kept');
  const fresh={k2:{state:'live',source_url:'https://q.example/b',target_url:`https://${OURS}/new-404/`,site:OURS,target_issue:'not_found',target_fail_checks:1,target_failing_since:new Date().toISOString()}};
  const st2={prospects:{},suppression:{},backlinks:fresh};planRestorations({state:st2,pages:PAGES});
  const p=Object.values(st2.restorations)[0];assert.equal(p.confirmed,false);assert.match(p.action,/not yet confirmed/);
});

test('a confirmed 404 carries an exact, safe 301 patch; a noindexed live page is never redirected; unconfirmed or unsafe gets none',async()=>{
  const {redirectPatch}=await import('../../scripts/autopilot/restoration.mjs');
  const conf={target_fail_checks:3,target_failing_since:ago(4),target_checked_at:ago(0)};
  const s={prospects:{},suppression:{},backlinks:{
    a:link('https://pub-a.example/1/',`https://${OURS}/pace-calculator-old/`,{target_issue:'not_found',...conf}),
    b:link('https://pub-b.example/2/',`https://${OURS}/pace-calculator/`,{target_issue:'noindex',...conf}),
    c:link('https://pub-c.example/3/',`https://${OURS}/pace-calc-x/`,{target_issue:'not_found',target_fail_checks:1,target_failing_since:ago(0)})}};
  planRestorations({state:s,pages:PAGES});
  const by=u=>Object.values(s.restorations).find(r=>r.target_url.endsWith(u));
  const a=by('/pace-calculator-old/'),b=by('/pace-calculator/'),c=by('/pace-calc-x/');
  assert.ok(a.redirect,'a confident replacement exists in the fixture');{assert.ok(a.patch,'confirmed + a confident match: a patch');assert.equal(a.patch.htaccess,`RedirectMatch 301 ^/pace-calculator-old/$ ${a.redirect.to}`);
    assert.match(a.patch.redirection_csv,/^"\/pace-calculator-old\/","https:\/\/[^"]+",0,301$/);assert.match(a.patch.validate,/expect: 301/);assert.match(a.patch.rollback,/Delete the rule/);assert.match(a.patch.backup,/export/i)}
  assert.equal(b.redirect,null,'noindex: no 301 for a live page');assert.equal(b.patch,null);assert.match(b.action,/remove the noindex/);
  assert.equal(c.confirmed,false);assert.equal(c.patch,null,'not confirmed: no patch yet');
  // Regex characters in a real path are escaped literally in RedirectMatch (a dot matches only a dot).
  assert.equal(redirectPatch(`https://${OURS}/old.page/`,`https://${OURS}/new/`).htaccess,`RedirectMatch 301 ^/old\\.page/$ https://${OURS}/new/`);
  // Untrusted paths (they come from publishers' links) never reach a shell, .htaccess or nginx line.
  for(const bad of [`https://${OURS}/x';rm -rf ~/`,`https://${OURS}/a?$(id)`,`https://${OURS}/`,'javascript:alert(1)',`https://${OURS}/a;b/`])
    assert.equal(redirectPatch(bad,`https://${OURS}/ok/`),null,bad);
  // What the URL parser percent-encodes (a space, a quote, a backtick) comes out inert; no output line ever holds a raw one.
  for(const odd of [`https://${OURS}/a b/`,`https://${OURS}/a"b/`,`https://${OURS}/a\`id\`/`,`http://${OURS}/plain-http/`,`https://${OURS}/a\nb/`]){
    const p=redirectPatch(odd,`https://${OURS}/ok/`);if(!p)continue;
    for(const u of [p.from,p.to])assert.doesNotMatch(u,/[\s'"`$;\\<>]/,odd);
    const path=new URL(p.from).pathname;assert.equal(p.htaccess,`RedirectMatch 301 ^${path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$ ${p.to}`);assert.equal(p.nginx,`location = ${path} { return 301 ${p.to}; }`);
  }
  assert.equal(redirectPatch(`https://${OURS}/ok/`,`https://${OURS}/x';id/`),null,'an unsafe destination too');
  // The dashboard shows it escaped, inside a collapsed block, with no button that applies anything.
  const {projectRestorations}=await import('../../public/vault-worker.js');
  const rows=projectRestorations({x:{...a,patch:{...redirectPatch(`https://${OURS}/old/`,`https://${OURS}/new/`),htaccess:'Redirect 301 /old/ <script>x</script>'},status:'proposed',side:'ours'}});
  assert.ok(rows[0].patch,'the worker passes the patch through');
});


test('redirect export rejects cross-site, non-HTTPS, credentials, explicit ports and encoded/control paths',async()=>{
  const {redirectPatch}=await import('../../scripts/autopilot/restoration.mjs');
  const from='https://'+OURS+'/old/',to='https://'+OURS+'/new/';
  for(const u of ['http://'+OURS+'/old/','https://user@'+OURS+'/old/','https://'+OURS+':8443/old/','https://'+OURS+'/old%0a/','https://'+OURS+'/old\n/'])assert.equal(redirectPatch(u,to),null,u);
  assert.equal(redirectPatch(from,'https://different.example/new/'),null);assert.ok(redirectPatch(from,to));
});

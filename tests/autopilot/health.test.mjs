import test from 'node:test';
import assert from 'node:assert/strict';
import {autotune,diagnose,TUNING} from '../../scripts/autopilot/health.mjs';

test('search budget follows new-site yield: grows only when productive, halves when saturated',()=>{
  const state={};
  assert.equal(autotune(state,{ok:true,result:{queries:24,candidates:40,deferred:0,failed_queries:1}}),28); // productive, used it all
  assert.equal(autotune(state,{ok:true,result:{queries:28,candidates:0,deferred:0}}),14);                // saturated: halve
  assert.equal(autotune(state,{ok:true,result:{queries:14,candidates:20,deferred:3}}),10);               // ran out of time
  assert.equal(autotune(state,{ok:false,error:'stopped at its time budget (600 s); continues next cycle'}),8);
  assert.equal(autotune(state,{ok:true,result:{queries:5,candidates:9,deferred:0}}),8); // used less than allowed: unchanged
  for(let i=0;i<20;i++)autotune(state,{ok:true,result:{queries:99,candidates:300,deferred:0}});assert.equal(state.tuning.max_queries,TUNING.maxQueries);
  for(let i=0;i<20;i++)autotune(state,{ok:true,result:{queries:40,candidates:0,deferred:0}});assert.equal(state.tuning.max_queries,TUNING.minQueries);
  assert.equal(autotune(state,{ok:true,result:{}},{envQueries:30}),30); // owner setting wins
});
test('self-diagnosis puts owner actions first with exact fixes and no private data',()=>{
  const list=diagnose({stages:{prospects:{ok:true,result:{queries:62,candidates:0,qualified:0,deferred:0,failed_queries:30}},link_checks:{ok:false,error:'boom'}},
    capabilities:{verifier:{ready:false,key:true},connections:{gmail:{status:'rejected'}}},outreach:{mode:'off',verified_ready:0},funnel:{ready:151},spend:{today_usd:0.5,daily_cap_usd:0.5}});
  assert.deepEqual(list.map(x=>x.code),['gmail_rejected','verifier_off','discovery_saturated','dataforseo_errors','stage_link_checks','spend_cap']);
  assert.match(list[1].fix,/Mailbox checks per day/);
  assert.doesNotMatch(JSON.stringify(list),/@/);
  const ready=diagnose({capabilities:{verifier:{ready:true}},outreach:{mode:'off',verified_ready:4},funnel:{ready:151},held:true});
  assert.equal(ready[0].code,'hold_with_verified');assert.match(ready[0].message,/4 verified inboxes/);
});
test('hold reasons are reported with counts (owner already decided the contact rule)',()=>{
  const d=diagnose({capabilities:{verifier:{ready:true}},outreach:{mode:'off',holds:{only_non_editorial_inbox_published:4,no_email_published:1}},funnel:{ready:150}});
  assert.equal(d[0].code,'holds');assert.equal(d[0].level,'info');assert.match(d[0].message,/5 queued inboxes are held; most often \(4\)/);
  const auto=diagnose({capabilities:{verifier:{ready:true}},outreach:{mode:'off',holds:{catch_all_domain:3}},funnel:{ready:150}});
  assert.equal(auto.find(x=>x.code==='holds').level,'info');
});
test('a rejected Verifalia login is a top owner action',()=>{
  for(const input of [{capabilities:{verifier:{ready:true,balance:{error:'login_rejected'}}},outreach:{}},{capabilities:{verifier:{ready:true}},outreach:{holds:{mailbox_verifalia_login_rejected:1}}}]){
    const d=diagnose({...input,funnel:{ready:100}});assert.equal(d[0].code,'verifier_rejected');assert.equal(d[0].level,'action');
  }
});
test('permission problems get their own fix, distinct from a wrong password',()=>{
  const p=diagnose({capabilities:{verifier:{ready:true,balance:{error:'permission_denied',endpoint:'credits_balance'}}},outreach:{},funnel:{ready:100}});
  assert.equal(p[0].code,'verifier_permission');assert.match(p[0].message,/view the credits balance/);
  const l=diagnose({capabilities:{verifier:{ready:true,balance:{error:'login_rejected'}}},outreach:{},funnel:{ready:100}});
  assert.equal(l[0].code,'verifier_rejected');assert.match(l[0].fix,/two-factor/);
});
test('a later successful Verifalia check clears the login warning even if old holds remain',()=>{
  const d=diagnose({capabilities:{verifier:{ready:true,balance:{provider:'verifalia',free_credits:19}}},outreach:{holds:{mailbox_verifalia_login_rejected:8}},funnel:{ready:100}});
  assert.ok(!d.some(x=>x.code==='verifier_rejected'),JSON.stringify(d));
});

// ---- v8 CC-5 / GA-2: Search Console and Bing report whether they work, not whether a key is saved ----
const sc=(search_console,more={})=>diagnose({capabilities:{verifier:{ready:true},search_console,...more},outreach:{mode:'off'},funnel:{ready:5}});
const only=(list,prefix)=>list.filter(a=>a.code.startsWith(prefix));
test('Search Console: a refused key, a disabled API and missing property access each get their own alert with the fix',()=>{
  for(const error of ['oauth_rejected','invalid_key']){const a=only(sc({key:true,connected:false,error}),'gsc_');
    assert.deepEqual(a.map(x=>[x.code,x.level]),[['gsc_rejected','action']],error);assert.match(a[0].fix,/new JSON key/);assert.match(a[0].fix,/⚙ Settings/)}
  const off=only(sc({key:true,connected:false,error:'api_disabled'}),'gsc_');
  assert.deepEqual(off.map(x=>[x.code,x.level]),[['gsc_api_disabled','action']]);assert.match(off[0].fix,/Google Search Console API/);
  const some=only(sc({key:true,connected:true,properties:20,sites_without_access:['a.com'],error:null}),'gsc_');
  assert.deepEqual(some.map(x=>[x.code,x.level]),[['gsc_no_access','warn']]);assert.match(some[0].message,/a\.com/);assert.match(some[0].fix,/Users and permissions/);
  const many=sc({key:true,connected:true,properties:0,sites_without_access:Array.from({length:21},(_,i)=>`s${i}.com`),error:null}).find(a=>a.code==='gsc_no_access');
  assert.match(many.message,/21 of our sites/);assert.match(many.message,/s0\.com/);assert.match(many.message,/and 16 more/);
  const denied=sc({key:true,connected:true,properties:21,sites_without_access:[],error:null,denied:3}).find(a=>a.code==='gsc_no_access');
  assert.equal(denied.level,'warn');assert.match(denied.message,/refused 3 requests/);assert.match(denied.fix,/Full/);
  assert.equal(sc({key:true,connected:false,error:'no_permission'}).find(a=>a.code==='gsc_no_access')?.level,'warn');
  // Nothing to fix: no key (optional), all properties readable, or a passing outage (quota, unreachable) that the next cycle retries.
  for(const s of [{key:false,connected:false,error:null},{key:true,connected:true,properties:21,sites_without_access:[],error:null},{key:true,connected:false,error:'unreachable'},{key:true,connected:false,error:'quota'},undefined])
    assert.deepEqual(only(sc(s),'gsc_'),[],JSON.stringify(s));
  assert.doesNotMatch(JSON.stringify(sc({key:true,connected:false,error:'oauth_rejected'})),/client_email|private_key/);
});
test('Bing: sites Bing does not know are named (warn); a key refused for every site is an action; the rest is quiet',()=>{
  const b=bing=>only(sc(undefined,{bing}),'bing_');
  const part=b({key:true,status:'partial',sites_ok:19,missing:['b.com','c.com']});
  assert.deepEqual(part.map(x=>[x.code,x.level]),[['bing_site_missing','warn']]);assert.match(part[0].message,/b\.com, c\.com/);assert.match(part[0].fix,/Import/);
  const rej=b({key:true,status:'rejected',sites_ok:0,missing:['b.com']});assert.deepEqual(rej.map(x=>[x.code,x.level]),[['bing_site_missing','action']]);assert.match(rej[0].fix,/API key/);
  for(const status of ['missing','unchecked','connected','unreachable'])assert.deepEqual(b({key:status!=='missing',status,sites_ok:status==='connected'?21:0,missing:[]}),[],status);
  assert.deepEqual(b(undefined),[],'an older summary without capabilities.bing');
});

// ---- v8 BL-7: a lost backlink reaches the owner (counts only) ----
test('backlinks_lost: links lost in the last 7 days give a counts-only warning with the reasons; none lost, none raised',()=>{
  const d=b=>diagnose({capabilities:{verifier:{ready:true}},outreach:{mode:'off'},funnel:{ready:5},signals:{backlinks:b}}).filter(a=>a.code==='backlinks_lost');
  const [a]=d({lost_7d:2,page_gone:1,link_removed:1,redirected:0});
  assert.equal(a.level,'warn');assert.equal(a.message,'2 backlinks lost in the last 7 days (1 page gone, 1 link removed).');
  assert.match(a.fix,/Backlinks/);assert.match(a.fix,/approval and suppression rules/);assert.doesNotMatch(a.message+a.fix,/https?:|@/);
  assert.match(d({lost_7d:1,page_gone:0,link_removed:0,redirected:1})[0].message,/^1 backlink lost in the last 7 days \(1 redirected\)\.$/);
  assert.deepEqual(d({lost_7d:0,page_gone:0,link_removed:0,redirected:0}),[]);assert.deepEqual(d(undefined),[]);
});
test('backlinks_lost opens a GitHub issue (a warning that needs the owner) and is not cleared by a cycle with the vault locked',async()=>{
  const {WARN_CODES,evaluated}=await import('../../scripts/autopilot/notify.mjs');
  assert.ok(WARN_CODES.has('backlinks_lost'));
  assert.equal(evaluated('backlinks_lost',{vault_open:false}),false);assert.equal(evaluated('backlinks_lost',{vault_open:true}),true);
  // Bing's status is read from the vault's quota records: a locked cycle cannot clear its issue either.
  assert.equal(evaluated('bing_site_missing',{vault_open:false}),false);assert.equal(evaluated('gsc_no_access',{vault_open:false}),true,'Search Console is read without the vault');
});

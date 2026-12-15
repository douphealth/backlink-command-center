import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {seal,sealJson,open,vaultFormat,VAULT_VERSION} from '../../scripts/autopilot/vault.mjs';
import {prune,vaultSealer,REJECTED_KEEP_DAYS} from '../../scripts/autopilot/run.mjs';

const KEY='vault-test-key-'.repeat(2);
const iso=days=>new Date(Date.now()-days*86400e3).toISOString();

/** A state shaped like production: mostly rejected and queued prospects with URLs, reasons, excerpts and history. */
function syntheticState(n=1500){
  const words='mouse proofing garage seal gaps traps pest control guide home safety winter checklist'.split(' ');
  const text=i=>Array.from({length:40},(_,k)=>words[(i*7+k*3)%words.length]).join(' ');
  const prospects={},domains={};
  for(let i=0;i<n;i++){
    const d=`publisher-${i%600}-${(i*7919)%1000}.example`,site=['mice.example','plants.example','tools.example'][i%3],id=`p${i.toString(36)}`;
    prospects[id]={id,site,domain:d,page_url:`https://${d}/blog/${words[i%words.length]}-${i}/`,asset_url:`https://${site}/guide/${words[(i+3)%words.length]}/`,
      asset_title:`The complete ${words[i%words.length]} guide`,query:`${words[i%words.length]} resources`,found_at:iso(i%40),
      status:['rejected','rejected','ready','contact_unverifiable','sent'][i%5],reason:i%5<2?`Low fit score; ${text(i).slice(0,80)}`:undefined,
      title:`${text(i).slice(0,60)} | ${d}`,excerpt:text(i+1),score:(i*37)%100,etv:(i*131)%5000,qv:7,email:i%5>=2?`editor@${d}`:undefined,
      history:i%5===4?[{type:'initial',at:iso(3),message_id:`<lf-${i}-abc@sender.example>`,subject:`A resource for your ${words[i%words.length]} page`,to:`editor@${d}`,mode:'send',writer:'template'}]:[]};
    domains[`${site}|${d}`]=id;
  }
  return {v:1,created_at:iso(60),prospects,domains,suppression:{},contacted:{},queries:{},ledger:[]};
}

test('vault v2 gzips before sealing, round-trips, and never exposes the plaintext',async()=>{
  const value={a:1,emails:['x@y.com'],nested:{t:'ünïcødé ✓'}};
  const box=await seal(value,KEY);
  assert.equal(VAULT_VERSION,2);assert.equal(box.v,2);assert.equal(box.z,'gzip');assert.equal(box.alg,'AES-256-GCM');assert.ok(box.ct&&box.iv&&box.salt);
  assert.ok(!JSON.stringify(box).includes('x@y.com'));
  assert.deepEqual(await open(box,KEY),value);
  await assert.rejects(open(box,'z'.repeat(24)),/wrong LINKFORGE_DATA_KEY/);
  await assert.rejects(seal({},'short'),/at least 16/);
  assert.equal(vaultFormat(box),'v2-gzip');assert.equal(vaultFormat(null),null);
});

test('vault v1 files (sealed before the gzip change) still open',async()=>{
  const legacy=await sealJson(JSON.stringify({prospects:{a:{email:'ed@pub.com'}}}),KEY,{version:1});
  assert.equal(legacy.v,1);assert.equal(legacy.z,undefined);assert.equal(vaultFormat(legacy),'v1');
  assert.deepEqual(await open(legacy,KEY),{prospects:{a:{email:'ed@pub.com'}}});
  await assert.rejects(open(legacy,'z'.repeat(24)),/wrong LINKFORGE_DATA_KEY/);
});

test('unknown vault formats are refused instead of guessed',async()=>{
  const box=await seal({a:1},KEY);
  await assert.rejects(open({...box,v:3},KEY),/Unrecognized vault format/);
  await assert.rejects(open({...box,z:undefined},KEY),/Unrecognized vault format/,'v2 without its compression marker');
  await assert.rejects(open({...box,z:'brotli'},KEY),/Unrecognized vault format/);
  await assert.rejects(open(null,KEY),/Unrecognized vault format/);
  // A tampered ciphertext fails authentication, never yields partial data.
  const ct=Buffer.from(box.ct,'base64');ct[5]^=1;
  await assert.rejects(open({...box,ct:ct.toString('base64')},KEY),/wrong LINKFORGE_DATA_KEY or corrupted/);
});

test('a realistic state seals at least 3x smaller as v2 than v1',async()=>{
  const state=syntheticState();
  const v1=JSON.stringify(await seal(state,KEY,{version:1})).length,v2=JSON.stringify(await seal(state,KEY)).length;
  assert.ok(v1>1e6,`synthetic state is production-like in size (${v1} B)`);
  assert.ok(v2*3<v1,`v2 ${v2} B vs v1 ${v1} B`);
  assert.deepEqual(await open(await seal(state,KEY),KEY),JSON.parse(JSON.stringify(state)));
});

// The dashboard decrypts in the browser with WebCrypto; Node 22 has the same globals (crypto.subtle, atob,
// DecompressionStream, Blob, Response), so its reader (public/vault-open.js, DASH-P5) is run here against vaults the engine sealed.
const reader=await import('../../public/vault-open.js');
const dashboardReader=()=>reader.openVault;
test('the dashboard reader opens both v1 and v2 vaults sealed by the engine',async()=>{
  const openVault=dashboardReader(),value={prospects:{a:{email:'ed@pub.com',status:'ready'}},note:'ünïcødé'};
  assert.deepEqual(await openVault(await seal(value,KEY),KEY),value);
  assert.deepEqual(await openVault(await sealJson(JSON.stringify(value),KEY,{version:1}),KEY),value);
  await assert.rejects(openVault(await seal(value,KEY),'z'.repeat(24)));
  await assert.rejects(openVault({...(await seal(value,KEY)),v:3},KEY),/Unrecognized vault format/);
  const big=syntheticState(400);assert.deepEqual(await openVault(await seal(big,KEY),KEY),JSON.parse(JSON.stringify(big)));
});

// DASH-P1: the base64 decode is a plain loop (or the native Uint8Array.fromBase64), never a callback per byte on the main thread.
test('the dashboard base64 decode equals Buffer for every length and padding, native and fallback',()=>{
  assert.doesNotMatch(readFileSync(new URL('../../public/vault-open.js',import.meta.url),'utf8'),/Uint8Array\.from\(atob/,'no per-byte callback');
  const {b64}=reader;
  const had=Object.getOwnPropertyDescriptor(Uint8Array,'fromBase64');let calls=0;
  const check=()=>{for(let i=0;i<500;i++){const len=i<8?i:Math.floor(Math.random()*4097),u=new Uint8Array(len);for(let j=0;j<len;j++)u[j]=Math.random()*256;
    const s=Buffer.from(u).toString('base64'),out=b64(s);assert.ok(out instanceof Uint8Array);assert.deepEqual(out,new Uint8Array(Buffer.from(s,'base64')),`length ${len}`)}};
  try{
    Uint8Array.fromBase64=s=>{calls++;return new Uint8Array(Buffer.from(s,'base64'))};check();assert.equal(calls,500,'the native decoder is used when the browser has it');
    delete Uint8Array.fromBase64;check();
  }finally{if(had)Object.defineProperty(Uint8Array,'fromBase64',had);else delete Uint8Array.fromBase64}
});
test('a 2 MB vault sealed by the engine opens in the dashboard reader',async()=>{
  const openVault=dashboardReader(),state=syntheticState(3200);
  for(const box of [await seal(state,KEY,{version:1}),await seal(syntheticState(1500),KEY)]){
    assert.deepEqual(await openVault(box,KEY),await open(box,KEY));
  }
  assert.ok((await seal(state,KEY,{version:1})).ct.length>2e6,'a 2 MB ciphertext');
});

// DASH-P5: the vault is opened in a module worker, which fetches it itself, gets the key only by postMessage (a CryptoKey),
// keeps nothing, and sends back only what the page reads.
const worker=await import('../../public/vault-worker.js');
const boxFetch=box=>{const calls=[];const f=async(url,init)=>{calls.push([url,init?.cache]);return box?new Response(JSON.stringify(box),{headers:{'content-type':'application/json'}}):new Response('',{status:404})};f.calls=calls;return f};
test('the vault worker opens the published vault and returns only the prospects, owner_skipped, the backlink ledger, GA4 revenue, partnership drafts and restoration proposals',async()=>{
  const state={...syntheticState(300),owner_skipped:{'pub.example':{at:iso(1)}},suppression:{'x@y.example':1},server_only_canary:'never-project-this-server-only-value'},box=await seal(state,KEY);
  const {base}=await import('../../public/keystore.js').then(k=>k.deriveKeys(KEY)),f=boxFetch(box);
  const r=await worker.handle({key:{base}},{fetchImpl:f});
  const full=await open(box,KEY);
  assert.deepEqual(Object.keys(r).sort(),['backlinks','box','ga4','ok','owner_skipped','partnerships','prospects','restorations','sealed_at']);
  assert.equal(r.backlinks,null,'an older vault without a ledger: null, so the page falls back to the prospects');assert.equal(r.ga4,null);assert.equal(r.partnerships,null);assert.equal(r.restorations,null);
  assert.equal(r.ok,true);assert.equal(r.sealed_at,box.sealed_at);
  assert.deepEqual(r.prospects,Object.values(full.prospects));assert.deepEqual(r.owner_skipped,full.owner_skipped);
  assert.ok(!JSON.stringify(r).includes(state.server_only_canary),'worker does not project arbitrary state');
  assert.deepEqual(await worker.openView(box,{base}),r,'main-thread fallback has exactly the same projection as the worker');
  assert.deepEqual(f.calls.map(c=>c[0]),['/data/vault.json']);
  // The same sealed file as on screen: not decrypted again.
  assert.deepEqual(await worker.handle({key:{base},skipSealed:box.sealed_at},{fetchImpl:f}),{box:true,same:true,sealed_at:box.sealed_at});
  // A wrong key: {ok:false}, never an error carrying anything; no file: {box:false}.
  const wrong=await worker.handle({key:{base:(await import('../../public/keystore.js').then(k=>k.deriveKeys('z'.repeat(24)))).base}},{fetchImpl:f});
  assert.deepEqual(wrong,{box:true,ok:false,sealed_at:box.sealed_at});
  assert.deepEqual(await worker.handle({key:{base}},{fetchImpl:boxFetch(null)}),{box:false});
  assert.deepEqual(await worker.handle({key:null},{fetchImpl:f}),{box:true,ok:false,sealed_at:box.sealed_at});
  assert.deepEqual(await worker.handle({key:{base}},{fetchImpl:boxFetch({...box,v:3})}),{box:true,ok:false,sealed_at:box.sealed_at});
});
test('the vault reader and worker never write to browser storage, and the page reads only prospects, owner_skipped, backlinks, ga4, partnerships and restorations',()=>{
  const src=f=>readFileSync(new URL('../../public/'+f,import.meta.url),'utf8');
  for(const f of ['vault-open.js','vault-worker.js'])assert.doesNotMatch(src(f),/localStorage|sessionStorage|indexedDB|caches\.|document\.cookie|importScripts/,f);
  // Lazy workspaces are first-party browser modules too. Inspect every first-party JS file,
  // including new nested modules, rather than weakening the six-field contract after code splitting.
  const files=readdirSync(new URL('../../public/',import.meta.url),{recursive:true})
    .filter(f=>f.endsWith('.js')&&!/^vendor[\\/]/.test(f));
  const allowed=['backlinks','ga4','owner_skipped','partnerships','prospects','restorations'];
  const read=new Set();
  for(const f of files){
    for(const m of src(f.replaceAll('\\','/')).matchAll(/\bui\.vault\??\.(\w+)/g)){
      assert.ok(allowed.includes(m[1]),`${f}: unexpected vault field ${m[1]}`);read.add(m[1]);
    }
  }
  assert.deepEqual([...read].sort(),allowed);
  assert.match(src('autopilot-view.js'),/new Worker\('\/vault-worker\.js',\{type:'module'\}\)/);
});

// v8 BL-8 / GA-3: the ledger and GA4 revenue reach the page only as the fields it shows: no ETag, change log, page list,
// property id or outbound domains, and nothing that is not an object of the expected shape.
test('the worker projects the backlink ledger and GA4 revenue to the fields the page shows, and nothing else',async()=>{
  const e={source_url:'https://pub.example/a',source_domain:'pub.example',target_url:'https://gearuptofit.com/x',site:'gearuptofit.com',anchor:'A',rel:'follow',nofollow:false,sponsored:false,ugc:false,
    placement:'content',origin:'outreach',prospect_id:'p1',first_seen:iso(9),last_seen:iso(1),last_checked:iso(1),checks:2,http_status:200,final_url:null,canonical:null,canonical_matches:true,noindex:false,
    page_nofollow:false,state:'lost',missing_since:iso(4),lost_at:iso(1),lost_reason:'link_removed',recovered_at:null,etag:'"abc"',last_modified:'Tue',next_check:iso(-7),fail_streak:0,
    changes:[{at:iso(1),field:'state',from:'missing',to:'lost'}],flags:['rel_degraded'],target_issue:'not_found',seeded:true};
  const ga4={properties:{day:'2026-12-03',map:{'gearuptofit.com':'properties/123'}},by_site:{'gearuptofit.com':{day:'2026-12-03',property:'properties/123',tracking:true,from:'2026-11-05',to:'2026-12-02',
    sessions_28d:900,revenue:'observed',revenue_28d:412.5,pages:[{url:'https://gearuptofit.com/x',sessions:10,revenue:3}],outbound_pages:[{url:'https://gearuptofit.com/x',clicks:2,domains:['amazon.com']}]},
    'plantastichaven.com':{day:'2026-12-03',tracking:true,revenue:'restricted',to:'2026-12-02'},'cabinvolt.shop':{tracking:false,reason:'no_property'}}};
  const box=await seal({prospects:{},backlinks:{k1:e,bad:'x',nul:null},ga4},KEY);
  const {base}=await import('../../public/keystore.js').then(k=>k.deriveKeys(KEY));
  const r=await worker.handle({key:{base}},{fetchImpl:boxFetch(box)});
  assert.equal(r.ok,true);assert.equal(r.backlinks.length,1,'only entries that are objects');
  const b=r.backlinks[0];
  for(const k of ['etag','last_modified','changes','next_check','checks'])assert.ok(!(k in b),k);
  for(const k of ['source_url','target_url','site','anchor','rel','nofollow','placement','origin','prospect_id','first_seen','last_seen','last_checked','http_status','noindex','canonical_matches','state','lost_at','lost_reason','missing_since','flags','target_issue','seeded'])assert.deepEqual(b[k],e[k],k);
  assert.deepEqual(r.ga4,{'gearuptofit.com':{revenue:'observed',revenue_28d:412.5,to:'2026-12-02'},'plantastichaven.com':{revenue:'restricted',to:'2026-12-02'}});
  assert.doesNotMatch(JSON.stringify(r.ga4),/properties\/|amazon|pages/);
  // The same projection runs on the page when no module worker starts (the page imports it from the worker module).
  assert.equal(typeof worker.openView,'function');
  assert.deepEqual(await worker.openView(box,{base}),r,'the page\'s fallback (a file it fetched itself) projects alike');
  assert.deepEqual(await worker.openView(null,{base}),{box:false});
});

test('prune deletes rejected records after 7 days, keeps their dedup keys and anything that ever emailed',()=>{
  assert.equal(REJECTED_KEEP_DAYS,7);
  const state={prospects:{
    old:{id:'old',site:'s.com',domain:'old.com',status:'rejected',found_at:iso(8),history:[]},
    orphan:{id:'orphan',site:'s.com',domain:'orphan.com',status:'rejected',found_at:iso(30)},
    young:{id:'young',site:'s.com',domain:'young.com',status:'rejected',found_at:iso(3),history:[]},
    mailed:{id:'mailed',site:'s.com',domain:'mailed.com',status:'rejected',found_at:iso(50),history:[{type:'initial',at:iso(49),to:'ed@mailed.com',mode:'send'}]},
    bounced:{id:'bounced',site:'s.com',domain:'b.com',status:'rejected',found_at:iso(50),history:[{type:'bounce',at:iso(40)}]},
    queued:{id:'queued',site:'s.com',domain:'q.com',status:'ready',found_at:iso(100),history:[]},
    baddate:{id:'baddate',site:'s.com',domain:'x.com',status:'rejected',found_at:'not a date',history:[]},
  },domains:{'s.com|old.com':'old','s.com|young.com':'young'},domain_rejections:{'s.com|old.com':{at:iso(8),kind:'page',code:'low_fit'}},
  ledger:[{at:iso(401)},{at:iso(1)}],seen_replies:{a:iso(61),b:iso(2)},restored_sent:{'ed@gone.com':iso(401),'ed@kept.com':iso(30)}};
  const r=prune(state);
  assert.equal(r.rejected,2);
  assert.deepEqual(Object.keys(state.prospects).sort(),['baddate','bounced','mailed','queued','young']);
  assert.equal(state.domains['s.com|old.com'],'old','dedup kept');assert.equal(state.domains['s.com|orphan.com'],'orphan','dedup key added before the record goes');
  assert.ok(state.domain_rejections['s.com|old.com'],'rejection memory untouched');
  assert.equal(state.ledger.length,1);assert.deepEqual(Object.keys(state.seen_replies),['b']);
  assert.deepEqual(Object.keys(state.restored_sent),['ed@kept.com']);
  prune({prospects:{}});
});

test('vault sealer publishes the size it writes and re-seals only when the state changed',async()=>{
  const state={prospects:{a:{status:'ready'}}},s=vaultSealer(state,KEY);
  const first=await s.seal(),same=await s.seal();
  assert.equal(same,first,'unchanged state: the sealed file is reused');
  assert.equal(first.bytes,Buffer.byteLength(first.text));assert.ok(first.text.endsWith('\n'));
  assert.equal(JSON.parse(first.text).v,2);
  state.paid_serp_paused_until=iso(-1);
  const later=await s.seal();
  assert.notEqual(later,first);assert.equal((await open(JSON.parse(later.text),KEY)).paid_serp_paused_until,state.paid_serp_paused_until,'a late change is not lost');
});

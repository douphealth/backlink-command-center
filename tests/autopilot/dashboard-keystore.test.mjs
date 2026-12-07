// DASH-P6: the vault key (LINKFORGE_DATA_KEY) is no longer kept as text in localStorage. An unlock keeps a non-extractable PBKDF2
// base key and a non-extractable HMAC key (IndexedDB, or this tab's memory); the vault opens from the base key with each box's
// salt and iterations, owner-action tokens come from the HMAC key unchanged, and the old localStorage item is imported, then
// removed. No network: GitHub and /data are mocked, IndexedDB is an in-memory fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
globalThis.nacl=require('tweetnacl');
const mem=new Map(),setLog=[];
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>{setLog.push([k,String(v)]);mem.set(k,String(v))},removeItem:k=>mem.delete(k)};
const LINK_KEY='link-key-from-the-unlock-link-0123456789';
globalThis.location={hash:'#key='+encodeURIComponent(LINK_KEY),pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
const replaced=[];globalThis.history={replaceState:(...a)=>replaced.push(a)};
const handlers={};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(t,f){(handlers[t]??=[]).push(f)},fonts:{addEventListener(){}}};
globalThis.confirm=()=>true;globalThis.window={scrollTo(){}};
let copied=null;Object.defineProperty(globalThis.navigator,'clipboard',{value:{writeText:async t=>{copied=t}},configurable:true});
const realSetTimeout=globalThis.setTimeout;globalThis.setTimeout=(f,ms,...a)=>ms>=10000?{unref(){},ref(){}}:realSetTimeout(f,ms,...a);

/** IndexedDB as the keystore uses it (open, one object store, get/put/delete in a transaction); values kept as they are. */
function fakeIndexedDB(){
  const dbs=new Map();
  return {dbs,open(name){const r={};realSetTimeout(()=>{const fresh=!dbs.has(name);if(fresh)dbs.set(name,new Map());const stores=dbs.get(name);
    r.result={createObjectStore:n=>stores.set(n,new Map()),transaction(n){const m=stores.get(n),t={};
      t.objectStore=()=>({get:k=>({result:m.get(k)}),put:(v,k)=>{m.set(k,v);return {result:k}},delete:k=>{m.delete(k);return {result:undefined}}});
      realSetTimeout(()=>t.oncomplete?.(),0);return t}};
    if(fresh)r.onupgradeneeded?.();r.onsuccess?.()},0);return r}};
}
const idb=fakeIndexedDB();globalThis.indexedDB=idb;
const view=await import('../../public/autopilot-view.js');
const control=await import('../../public/github-control.js');
const {createKeystore,deriveKeys,fingerprint,idbBackend,LEGACY_KEY}=await import('../../public/keystore.js');
const {seal,sealJson,open}=await import('../../scripts/autopilot/vault.mjs');
const {ownerActionToken}=await import('../../scripts/autopilot/owner-actions.mjs');
const {blake2b,toB64}=await import('../../public/sealed-box.js');
const {openVault}=await import('../../public/vault-open.js');
const vaultWorker=await import('../../public/vault-worker.js');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
view.bindAutopilot(()=>view.renderAutopilot(h));

const KP=globalThis.nacl.box.keyPair(),secrets={},files={};
const unseal=b64=>{const sealed=Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),epk=sealed.slice(0,32);
  return new TextDecoder().decode(globalThis.nacl.box.open(sealed.slice(32),blake2b(Uint8Array.from([...epk,...KP.publicKey]),24),epk,KP.secretKey))};
globalThis.fetch=async(url,init={})=>{
  const json=(b,status=200)=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json'}});
  if(String(url).startsWith('/data/'))return files[url]?json(files[url]):new Response('',{status:404});
  const u=new URL(url),p=u.pathname,method=init.method||'GET';
  if(p.endsWith('/actions/secrets/public-key'))return json({key_id:'k1',key:toB64(KP.publicKey)});
  const sec=p.match(/\/actions\/secrets\/([A-Z0-9_]+)$/);if(sec&&method==='PUT'){secrets[sec[1]]=unseal(JSON.parse(init.body).encrypted_value);return new Response(null,{status:201})}
  if(p.endsWith('/workflows/autopilot.yml'))return json({state:'disabled_manually'});
  if(p.endsWith('/runs'))return json({workflow_runs:[]});
  if(p==='/user')return json({login:'owner'});
  if(p.endsWith('/actions/secrets'))return json({secrets:Object.keys(secrets).map(name=>({name}))});
  return json({message:'Not Found'},404);
};
const summary=()=>({generated_at:new Date().toISOString(),capabilities:{outreach_mode:'send',vault:true},outreach:{mode:'send'},funnel:{},sites:[]});
const vaultOf=async(key,domain)=>sealJson(JSON.stringify({prospects:{p1:{id:'p1',site:'mysite.example',domain,status:'ready',score:80,page_url:`https://${domain}/p`,history:[]}}}),key);
async function click(ap,extra={}){const b={dataset:{ap,...extra},getAttribute:()=>null};for(const f of handlers.click||[])await f({target:{closest:s=>s==='[data-ap]'?b:null,id:''}})}
async function submitUnlock(value){
  const form={matches:s=>s==='form[data-unlock]',closest:()=>null,querySelector:()=>({value}),id:''};
  for(const f of handlers.submit||[])await f({target:form,preventDefault(){}});
}
/** Nothing the page wrote to localStorage holds `text` (every write is logged, not only what is left). */
const neverStored=(text,msg)=>{for(const [k,v] of setLog)assert.ok(!v.includes(text),`${msg}: localStorage['${k}'] holds the key`)};
const stored=()=>idb.dbs.get('linkforge-vault-key')?.get('keys')?.get('vault');
const mapBackend=(m=new Map())=>({m,get:async()=>m.get('vault'),put:async v=>{m.set('vault',v)},delete:async()=>{m.delete('vault')}});
const legacyOf=(m=new Map())=>({m,get:()=>m.get(LEGACY_KEY)||'',remove:()=>m.delete(LEGACY_KEY)});

test('an unlock keeps two non-extractable keys and no copy of the key text',async()=>{
  const b=mapBackend(),ks=createKeystore({backend:b,legacy:legacyOf()}),PASS='keystore-pass-0123456789abcdef';
  await ks.unlock(PASS);
  const r=b.m.get('vault');
  assert.equal(r.base.extractable,false);assert.equal(r.hmac.extractable,false);
  assert.deepEqual(r.base.usages,['deriveKey']);assert.deepEqual(r.hmac.usages,['sign']);
  assert.equal(r.base.algorithm.name,'PBKDF2');assert.equal(r.hmac.algorithm.name,'HMAC');
  assert.ok(!inspect(r,{depth:5}).includes(PASS)&&!JSON.stringify(r).includes(PASS),'the record holds no key text');
  await assert.rejects(crypto.subtle.exportKey('raw',r.hmac),'the HMAC key cannot be exported');
  assert.equal(ks.passphrase(),PASS,'this tab keeps the text in memory only');
  assert.ok(await ks.matches(PASS));assert.ok(!(await ks.matches(PASS+'x')));assert.ok(!(await ks.matches('')));
  // A reload: a new keystore on the same store has the keys, not the text.
  const again=createKeystore({backend:b,legacy:legacyOf()});
  assert.equal(await fingerprint(await again.keys()),await fingerprint(PASS));assert.equal(again.passphrase(),'');
  await again.lock();assert.equal(b.m.size,0,'Lock deletes the stored keys');assert.equal(await again.keys(),null);
});

test('the vault opens from the stored base key exactly as from the text (v1 and v2, the box iterations honoured)',async()=>{
  const PASS='vault-from-cryptokey-0123456789',value={prospects:{a:{email:'ed@pub.example',status:'ready'}},owner_skipped:{x:1},note:'ünïcødé'};
  const keys=await deriveKeys(PASS);
  const v2=await seal(value,PASS),v1=await sealJson(JSON.stringify(value),PASS,{version:1});
  assert.deepEqual(await openVault(v2,keys),await open(v2,PASS));
  assert.deepEqual(await openVault(v1,keys),await open(v1,PASS));
  assert.deepEqual(await openVault(v2,PASS),value,'the text still works');
  // A box sealed with other iterations (as an older engine might): the count is read from the box.
  const fewer={...v2,iterations:100000};await assert.rejects(openVault(fewer,keys),'the AES key depends on the box iterations');
  await assert.rejects(openVault(v2,await deriveKeys('wrong-key-0123456789abcdef')));
});

test('owner-action tokens from the HMAC key equal those from the text (owner-actions.mjs contract)',async()=>{
  const PASS='owner-token-pass-0123456789abc',{hmac}=await deriveKeys(PASS);
  for(const id of ['p1','abc_DEF-9','x'.repeat(40)]){
    assert.equal(await control.ownerToken(hmac,id),ownerActionToken(PASS,id));
    assert.equal(await control.ownerToken(PASS,id),ownerActionToken(PASS,id));
  }
  const p=await control.ownerActionPayload([{id:'p1',a:'skip'}],{key:hmac});
  assert.deepEqual(p.items,[{t:ownerActionToken(PASS,'p1'),a:'skip'}]);
});

test('the old localStorage item is imported, then removed; kept when nothing could store it',async()=>{
  const PASS='legacy-pass-0123456789abcdef',b=mapBackend(),old=legacyOf(new Map([[LEGACY_KEY,PASS]]));
  const ks=createKeystore({backend:b,legacy:old});
  assert.equal(await fingerprint(await ks.keys()),await fingerprint(PASS));
  assert.equal(old.m.size,0,'removed once stored');assert.ok(b.m.get('vault').base,'stored as keys');assert.equal(ks.passphrase(),PASS,'this tab still has the text');
  // The store refused the write: the only copy is not removed (the owner would be locked out), and it still opens.
  const broken={get:async()=>undefined,put:async()=>{throw Error('quota')},delete:async()=>{}},old2=legacyOf(new Map([[LEGACY_KEY,PASS]]));
  const ks2=createKeystore({backend:broken,legacy:old2});
  assert.ok(await ks2.keys());assert.equal(old2.m.get(LEGACY_KEY),PASS);
  // No store at all (this tab's memory only): read as before, and its removal locks, as before.
  const old3=legacyOf(new Map([[LEGACY_KEY,PASS]])),ks3=createKeystore({backend:null,legacy:old3});
  assert.ok(await ks3.keys());old3.m.delete(LEGACY_KEY);assert.equal(await ks3.keys(),null);
  // An unlock with a new key replaces the old item, never writes it.
  const old4=legacyOf(new Map([[LEGACY_KEY,PASS]])),ks4=createKeystore({backend:null,legacy:old4});
  await ks4.unlock('another-key-0123456789abcdef');assert.equal(old4.m.size,0);assert.equal(await fingerprint(await ks4.keys()),await fingerprint('another-key-0123456789abcdef'));
});

test('IndexedDB backend: put, get and delete one record',async()=>{
  const db=fakeIndexedDB(),b=idbBackend(db),keys=await deriveKeys('idb-pass-0123456789abcdef');
  assert.equal(await b.get(),undefined);await b.put({...keys});assert.equal((await b.get()).hmac,keys.hmac);
  await b.delete();assert.equal(await b.get(),undefined);
  assert.equal(idbBackend(null),null);assert.equal(idbBackend({}),null);
});

test('the page: an unlock link, the unlock form, a new vault key and Lock never put the key in localStorage',async()=>{
  // #key= at load: imported into the store, the hash cleared.
  files['/data/autopilot.json']=summary();files['/data/vault.json']=await vaultOf(LINK_KEY,'linkpub.example');
  let html=await view.renderAutopilot(h);
  assert.match(html,/linkpub\.example/,'the link unlocked the vault');
  assert.equal(replaced.length,1);neverStored(LINK_KEY,'unlock link');
  assert.equal(await fingerprint(stored()),await fingerprint(LINK_KEY));assert.equal(stored().hmac.extractable,false);
  // The unlock form with another key.
  const FORM_KEY='form-key-pasted-by-the-owner-0123456789';
  files['/data/vault.json']=await vaultOf(FORM_KEY,'formpub.example');
  await submitUnlock(FORM_KEY);
  html=await view.renderAutopilot(h);assert.match(html,/formpub\.example/);
  neverStored(FORM_KEY,'unlock form');assert.equal(await fingerprint(stored()),await fingerprint(FORM_KEY));
  // A pasted vault key in a provider's field is still recognised (compared by HMAC).
  assert.equal(await view.ownVaultKey([' bearer '+FORM_KEY,'something-else']),FORM_KEY);
  assert.equal(await view.ownVaultKey(['not-the-key-0123456789']),'');
  assert.match(view.secretProblem({kind:'secret',label:'Webclaw API key',name:'WEBCLAW_API_KEY'},FORM_KEY,{vaultKey:await view.ownVaultKey([FORM_KEY])}),/That is your vault key/);
  // A new vault key: saved on GitHub and in this browser's store, never as text; Copy vault key copies it in this session.
  control.token.set('tok');
  await click('newvault');
  const made=secrets.LINKFORGE_DATA_KEY;assert.match(made,/^[0-9a-f]{48}$/);
  neverStored(made,'new vault key');assert.equal(await fingerprint(stored()),await fingerprint(made));
  await click('copykey');assert.equal(copied,made);
  // Lock: the store is emptied and the vault closes.
  for(const f of handlers.click)await f({target:{id:'ap-lock',closest:()=>null}});
  assert.equal(stored(),undefined);
  files['/data/vault.json']=await vaultOf(made,'madepub.example');
  html=await view.renderAutopilot(h);assert.doesNotMatch(html,/madepub\.example/);
  // An old dashboard's item: imported on the next render, then removed.
  mem.set(LEGACY_KEY,made);
  html=await view.renderAutopilot(h);assert.match(html,/madepub\.example/);
  assert.equal(mem.has(LEGACY_KEY),false);assert.equal(await fingerprint(stored()),await fingerprint(made));
  for(const [k,v] of mem)assert.ok(![LINK_KEY,FORM_KEY,made].some(x=>v.includes(x)),`localStorage['${k}'] holds a vault key`);
  control.token.set('');
});

test('with module workers, the vault is opened in /vault-worker.js; it gets the PBKDF2 CryptoKey by postMessage, never the text',async()=>{
  const made=[],KEYTEXT='worker-key-0123456789abcdef-xyz';
  globalThis.Worker=class{constructor(url,opts){this.url=url;this.opts=opts;this.msgs=[];this.ended=false;made.push(this)}
    postMessage(m){this.msgs.push(m);vaultWorker.handle(m).then(r=>this.onmessage({data:r}))}terminate(){this.ended=true}};
  try{
    files['/data/autopilot.json']=summary();files['/data/vault.json']=await vaultOf(KEYTEXT,'workerpub.example');
    await submitUnlock(KEYTEXT);
    const html=await view.renderAutopilot(h);assert.match(html,/workerpub\.example/);
    assert.ok(made.length>=1);const w=made.at(-1);
    assert.equal(w.url,'/vault-worker.js');assert.deepEqual(w.opts,{type:'module'});assert.ok(w.ended,'terminated after the open');
    const m=w.msgs[0];assert.deepEqual(Object.keys(m.key),['base']);assert.equal(m.key.base.extractable,false);assert.equal(m.key.base.algorithm.name,'PBKDF2');
    assert.ok(!inspect(w.msgs,{depth:6}).includes(KEYTEXT),'the text never goes to the worker');
    // A worker that fails to start: the page opens the vault itself.
    globalThis.Worker=class{constructor(){throw Error('module workers unsupported')}};
    await submitUnlock(KEYTEXT);assert.match(await view.renderAutopilot(h),/workerpub\.example/);
  }finally{delete globalThis.Worker}
});

// T7-C1 / W1-T7-SAFE-1: every tab of one browser profile shares one IndexedDB record. A Lock, an unlock or a new vault key in
// one tab reaches the others at their next render, flush or action, as the old per-use localStorage read did.
test('several tabs on one store: Lock, a new vault key and an unlock in one tab reach the others',async()=>{
  const b=mapBackend(),tab=()=>createKeystore({backend:b,legacy:legacyOf()});
  const A=tab(),B=tab(),K1='tab-key-one-0123456789abcdef',K2='tab-key-two-9876543210fedcba';
  await A.unlock(K1);
  assert.equal(await fingerprint(await B.keys()),await fingerprint(K1));
  // A new vault key in tab A: tab B signs owner-action tokens with it, and no longer offers the old text.
  await B.unlock(K1);assert.equal(B.passphrase(),K1);
  await A.unlock(K2);
  const bk=await B.keys();assert.equal(await fingerprint(bk),await fingerprint(K2));
  assert.equal(await control.ownerToken(bk.hmac,'p1'),ownerActionToken(K2,'p1'));
  assert.equal(B.passphrase(),'','the old key text is not offered once another tab changed the key');
  assert.equal(await B.matches(K2),true);assert.equal(await B.matches(K1),false);
  assert.equal(A.passphrase(),K2,'the tab that made the key keeps its text');
  // Lock in tab A: tab B is locked at its next read.
  await A.lock();
  assert.equal(await B.keys(),null);assert.equal(B.passphrase(),'');assert.equal(await B.matches(K2),false);
  // A tab that loaded while locked sees a later unlock in another tab.
  const C=tab();assert.equal(await C.keys(),null);
  await A.unlock(K2);assert.equal(await fingerprint(await C.keys()),await fingerprint(K2));
});
test('a store that cannot be written keeps this tab unlocked from memory; a store read that fails reads as locked',async()=>{
  const m=new Map(),PASS='mem-only-key-0123456789abcdef';
  const noPut=createKeystore({backend:{get:async()=>m.get('vault'),put:async()=>{throw Error('quota')},delete:async()=>{m.delete('vault')}},legacy:legacyOf()});
  await noPut.unlock(PASS);assert.equal(await fingerprint(await noPut.keys()),await fingerprint(PASS));
  const b=mapBackend(),ks=createKeystore({backend:b,legacy:legacyOf()});await ks.unlock(PASS);
  const get=b.get;b.get=async()=>{throw Error('IndexedDB failed')};
  try{assert.equal(await ks.keys(),null)}finally{b.get=get}
  assert.equal(await fingerprint(await ks.keys()),await fingerprint(PASS));
});
test('the page follows another tab: its new key is used, the old text is not copied, its Lock closes the vault here',async()=>{
  const MINE='this-tab-key-0123456789abcdef',THEIRS='other-tab-key-9876543210fedcba';
  files['/data/autopilot.json']=summary();files['/data/vault.json']=await vaultOf(MINE,'minepub.example');
  await submitUnlock(MINE);assert.match(await view.renderAutopilot(h),/minepub\.example/);
  const other=createKeystore({backend:idbBackend(idb),legacy:legacyOf()});
  await other.unlock(THEIRS);
  copied=null;await click('copykey');
  assert.equal(copied,null,'the key text of this tab is not copied once another tab changed the key');
  files['/data/autopilot.json']=summary();files['/data/vault.json']=await vaultOf(THEIRS,'theirspub.example');
  assert.match(await view.renderAutopilot(h),/theirspub\.example/,'the next render opens the vault with the other tab\'s key');
  await other.lock();
  files['/data/autopilot.json']=summary();
  assert.doesNotMatch(await view.renderAutopilot(h),/theirspub\.example/,'Lock in another tab closes the vault here');
});

test('New key, keep my data: saves LINKFORGE_DATA_KEY_NEXT and the browser key; without a token a click says why and saves nothing',async()=>{
  files['/data/autopilot.json']=summary();
  for(const k of Object.keys(secrets))delete secrets[k];
  control.token.set('');
  await click('rekey');
  assert.deepEqual(Object.keys(secrets),[],'nothing is written without a token');
  assert.match(await view.renderAutopilot(h),/needs your GitHub control token/,'the click explains itself');
  control.token.set('tok');
  await click('rekey');
  const made=secrets.LINKFORGE_DATA_KEY_NEXT;assert.match(made,/^[0-9a-f]{48}$/);
  assert.equal(secrets.LINKFORGE_DATA_KEY,undefined,'the key that opens the vault today is left as it is');
  neverStored(made,'new key, keep my data');assert.equal(await fingerprint(stored()),await fingerprint(made));
  // The other two key buttons keep both secrets in step, so the next key can never override them.
  await click('newvault');assert.equal(secrets.LINKFORGE_DATA_KEY,secrets.LINKFORGE_DATA_KEY_NEXT);
});

// Vault v3 (chunked): exact round trip, unchanged chunks keep their bytes, every tampering is refused, the dashboard reader opens
// it, and a whole cycle writes it only when LINKFORGE_VAULT_FORMAT=v3 (v2 stays the default; every format is always read).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sealJson,open,vaultFormat,vaultText,splitState,joinState,V3_SPLIT_MIN} from '../../scripts/autopilot/vault.mjs';
import {runAutopilot,vaultSealer,vaultWriteVersion} from '../../scripts/autopilot/run.mjs';
import {openVault} from '../../public/vault-open.js';

const KEY='vault-v3-test-key-'.repeat(2),OTHER='another-vault-key-'.repeat(2);
const iso=ms=>new Date(ms).toISOString();
function state(n=1200){
  let prospects={};const domains={};
  for(let i=0;i<n;i++){const id=`p${i.toString(36)}`,d=`pub-${i}.example`;
    prospects[id]={id,domain:d,email:`editor@${d}`,status:['ready','rejected','sent'][i%3],history:i%3===2?[{type:'initial',at:iso(Date.UTC(2026,10,1)+i*6e4)}]:[]};domains[`site|${d}`]=id}
  prospects=Object.assign(JSON.parse('{"__proto__":{"id":"weird"}}'),prospects);
  return {v:1,created_at:'2026-11-01T00:00:00.000Z',prospects,domains,suppression:{'opted@out.example':{reason:'opt_out'}},ledger:Array.from({length:300},(_,i)=>({at:iso(Date.UTC(2026,11,1)+i*6e4),cost:0.002})),
    odd:JSON.parse('{"__proto__":{"x":1},"7":"seven","2":"two"}'),queries:{}};
}
const reseal=async(json,prev)=>sealJson(json,KEY,{version:3,reuse:prev?{salt:prev.salt,iterations:prev.iterations}:null});

test('v3 round-trips to the exact JSON text, publishes no plaintext and is named v3-chunked',async()=>{
  const json=JSON.stringify(state()),box=await reseal(json);
  assert.equal(box.v,3);assert.equal(vaultFormat(box),'v3-chunked');assert.equal(box.alg,'AES-256-GCM');
  const text=vaultText(box);assert.doesNotMatch(text,/editor@|opted@out|pub-\d/);
  assert.equal(JSON.stringify(await open(JSON.parse(text),KEY)),json);
  // "__proto__" stays an own key (never a prototype), integer-like keys keep JSON.parse order, undefined is dropped as JSON does.
  const back=await open(box,KEY);assert.ok(Object.hasOwn(back.odd,'__proto__'));assert.equal(Object.getPrototypeOf(back.odd),Object.prototype);
  assert.ok(Object.hasOwn(back.prospects,'__proto__'),'also in a split map');assert.equal(Object.getPrototypeOf(back.prospects),Object.prototype);
  const b2=await openVault(box,KEY);assert.ok(Object.hasOwn(b2.prospects,'__proto__'));assert.equal(Object.getPrototypeOf(b2.prospects),Object.prototype);
  assert.ok(box.chunks.length>Object.keys(state()).length,'the big maps and arrays are split');
  assert.deepEqual(joinState(splitState(JSON.parse(json)).map(c=>JSON.parse(c.json))),JSON.parse(json));
});

test('unchanged content keeps byte-identical chunks; a change, an append or a removal touches only its own run',async()=>{
  const s=state(),b1=await reseal(JSON.stringify(s)),b2=await reseal(JSON.stringify(s),b1);
  assert.deepEqual(b2.chunks,b1.chunks,'re-sealed unchanged: every chunk identical');
  const diff=(a,b)=>{const m=new Map(a.chunks.map(c=>[c[0],c[2]]));return b.chunks.filter(c=>m.get(c[0])!==c[2]).length};
  s.prospects.p1z.status='won';const b3=await reseal(JSON.stringify(s),b2);assert.equal(diff(b2,b3),1,'one prospect changed: one chunk');
  const n=Object.keys(s.prospects).length;s.prospects.znew={id:'znew',status:'ready'};const b4=await reseal(JSON.stringify(s),b3);
  assert.ok(diff(b3,b4)<=1,'an appended prospect changes at most the last run');
  delete s.prospects.p5;const b5=await reseal(JSON.stringify(s),b4);assert.ok(diff(b4,b5)<=2,'a removal changes its own run');
  assert.ok(n>=V3_SPLIT_MIN);
  // A different salt (another key, or no reuse) re-encrypts everything: nothing is shared across keys.
  const b6=await sealJson(JSON.stringify(s),OTHER,{version:3});assert.equal(diff(b5,b6),b6.chunks.length);
});

test('tampering is refused: a wrong key, a chunk rolled back, dropped, reordered, renamed or edited',async()=>{
  const s=state(),old=await reseal(JSON.stringify(s));s.prospects.p1z.status='won';const box=await reseal(JSON.stringify(s),old);
  const changed=box.chunks.findIndex((c,i)=>c[2]!==old.chunks[i]?.[2]);assert.ok(changed>=0);
  const clone=()=>JSON.parse(JSON.stringify(box));
  await assert.rejects(open(box,OTHER),/could not be decrypted/);
  const rolled=clone();rolled.chunks[changed]=old.chunks[changed];await assert.rejects(open(rolled,KEY),/do not match their manifest/,'an older chunk swapped in');
  const dropped=clone();dropped.chunks.splice(3,1);await assert.rejects(open(dropped,KEY),/do not match/);
  const swapped=clone();[swapped.chunks[1],swapped.chunks[2]]=[swapped.chunks[2],swapped.chunks[1]];await assert.rejects(open(swapped,KEY),/do not match/);
  const renamed=clone();renamed.chunks[2][0]='suppression';await assert.rejects(open(renamed,KEY),/do not match|could not be decrypted/);
  const edited=clone();const ct=Buffer.from(edited.chunks[4][2],'base64');ct[5]^=1;edited.chunks[4][2]=ct.toString('base64');await assert.rejects(open(edited,KEY),/could not be decrypted/);
  const oldManifest=clone();oldManifest.manifest=old.manifest;await assert.rejects(open(oldManifest,KEY),/do not match/,'a whole older manifest with newer chunks');
  // The dashboard's reader refuses the same and opens the genuine file.
  assert.equal(JSON.stringify(await openVault(box,KEY)),JSON.stringify(await open(box,KEY)));
  await assert.rejects(openVault(rolled,KEY),/do not match/);await assert.rejects(openVault(box,OTHER));
});

test('the dashboard reader still opens v1 and v2, and refuses an unknown format',async()=>{
  const s={prospects:{a:{email:'x@y.example'}}};
  for(const version of [1,2])assert.deepEqual(await openVault(await sealJson(JSON.stringify(s),KEY,{version}),KEY),s);
  await assert.rejects(openVault({v:4,chunks:[]},KEY),/Unrecognized/);
});

test('the writer is v2 unless LINKFORGE_VAULT_FORMAT=v3; the sealer reuses a v3 salt only when given one',async()=>{
  assert.equal(vaultWriteVersion({}),2);assert.equal(vaultWriteVersion({LINKFORGE_VAULT_FORMAT:'v2'}),2);assert.equal(vaultWriteVersion({LINKFORGE_VAULT_FORMAT:' V3 '}),3);
  const st=state(300),a=await vaultSealer(st,KEY,{version:3}).seal(),b=await vaultSealer(st,KEY,{version:3,reuse:{salt:a.box.salt,iterations:a.box.iterations}}).seal();
  assert.deepEqual(b.box.chunks,a.box.chunks);assert.equal(b.bytes,Buffer.byteLength(b.text));
  assert.equal(JSON.parse((await vaultSealer(st,KEY).seal()).text).v,2);
});

test('cycle: v3 is written on opt-in, reopened next cycle with stable chunks, survives a key rotation, and rolls back to v2',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-v3-')),paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const s0=state(400);
  const fetchImpl=async()=>new Response('not found',{status:404,headers:{'content-type':'text/plain'}});
  const env={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',OUTREACH_MODE:'draft',OUTREACH_HOLD:'YES',LINKFORGE_VAULT_FORMAT:'v3'};
  try{
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(s0),KEY)));
    const {summary:s1}=await runAutopilot({env,argv:[],fetchImpl,useCache:false,paths});
    assert.equal(s1.capabilities.vault,true);assert.equal(s1.capabilities.vault_format,'v3-chunked');
    const box1=JSON.parse(await readFile(paths.vault,'utf8'));assert.equal(box1.v,3);
    const v1=await open(box1,KEY);assert.equal(v1.prospects.p2.email,'editor@pub-2.example');assert.ok(v1.suppression['opted@out.example'],'opt-outs kept');
    await runAutopilot({env,argv:[],fetchImpl,useCache:false,paths});
    const box2=JSON.parse(await readFile(paths.vault,'utf8'));assert.equal(box2.salt,box1.salt,'same key: the salt is reused');
    const same=box2.chunks.filter(c=>box1.chunks.some(o=>o[2]===c[2])).length;assert.ok(same>=box2.chunks.length*0.5,`most chunks unchanged between cycles (${same}/${box2.chunks.length})`);
    // Key rotation: the new key opens it, the salt is fresh.
    await runAutopilot({env:{...env,LINKFORGE_DATA_KEY:KEY,LINKFORGE_DATA_KEY_NEXT:OTHER},argv:[],fetchImpl,useCache:false,paths});
    const box3=JSON.parse(await readFile(paths.vault,'utf8'));assert.notEqual(box3.salt,box2.salt);assert.ok((await open(box3,OTHER)).suppression['opted@out.example']);
    // Rollback: unset the variable and the next cycle writes v2 with the data kept.
    const {LINKFORGE_VAULT_FORMAT:_,...plain}=env;
    await runAutopilot({env:{...plain,LINKFORGE_DATA_KEY:OTHER},argv:[],fetchImpl,useCache:false,paths});
    const box4=JSON.parse(await readFile(paths.vault,'utf8'));assert.equal(box4.v,2);assert.ok((await open(box4,OTHER)).suppression['opted@out.example']);
  }finally{await rm(dir,{recursive:true,force:true})}
});

// A new vault key that keeps the data ("New key, keep my data" in the dashboard): the dashboard saves LINKFORGE_DATA_KEY_NEXT,
// the next cycle opens the vault still sealed with LINKFORGE_DATA_KEY and seals it with the new key. Nothing is lost, no fresh
// vault and no mailbox rebuild. No network: fetch is injected and answers 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutopilot,dataKeys,loadConfig} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';

const OLD='old-vault-key-'.repeat(2),NEW='new-vault-key-'.repeat(2),iso=ms=>new Date(ms).toISOString();

test('dataKeys: LINKFORGE_DATA_KEY_NEXT seals from now on, LINKFORGE_DATA_KEY only opens; a short or equal next key changes nothing',()=>{
  assert.deepEqual(dataKeys({LINKFORGE_DATA_KEY:OLD}),{dataKey:OLD,dataKeyPrevious:''});
  assert.deepEqual(dataKeys({LINKFORGE_DATA_KEY:OLD,LINKFORGE_DATA_KEY_NEXT:NEW}),{dataKey:NEW,dataKeyPrevious:OLD});
  assert.deepEqual(dataKeys({LINKFORGE_DATA_KEY_NEXT:NEW}),{dataKey:NEW,dataKeyPrevious:''});
  assert.deepEqual(dataKeys({LINKFORGE_DATA_KEY:OLD,LINKFORGE_DATA_KEY_NEXT:OLD}),{dataKey:OLD,dataKeyPrevious:''});
  assert.deepEqual(dataKeys({LINKFORGE_DATA_KEY:OLD,LINKFORGE_DATA_KEY_NEXT:'  short  '}),{dataKey:OLD,dataKeyPrevious:''},'a key under 16 characters is ignored');
  assert.deepEqual(dataKeys({LINKFORGE_DATA_KEY:OLD+'\n'}),{dataKey:OLD+'\n',dataKeyPrevious:''},'the saved key is used byte for byte');
  assert.deepEqual(dataKeys({}),{dataKey:'',dataKeyPrevious:''});
  const c=loadConfig({LINKFORGE_DATA_KEY:OLD,LINKFORGE_DATA_KEY_NEXT:NEW},[]);assert.equal(c.dataKey,NEW);assert.equal(c.dataKeyPrevious,OLD);
});

test('cycle: a vault sealed with the previous key is opened once and re-sealed with LINKFORGE_DATA_KEY_NEXT, data kept, no fresh vault',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-rekey-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  const found=iso(Date.now()-3*864e5);
  const state0={v:1,created_at:iso(Date.now()-30*864e5),suppression:{'x@kept.example':{at:found,reason:'opt_out'}},queries:{},ledger:[],contacted:{},domains:{},
    migrations:{reply_status_v2:found,reply_class_v4:found},prospects:{p1:{id:'p1',site:'gearuptofit.com',domain:'kept.example',page_url:'https://kept.example/r/',status:'declined',history:[]}}};
  const fetchImpl=async()=>new Response('not found',{status:404,headers:{'content-type':'text/plain'}});
  const env={LINKFORGE_DATA_KEY:OLD,LINKFORGE_DATA_KEY_NEXT:NEW,SENDER_NAME:'Alex',OUTREACH_MODE:'draft',OUTREACH_HOLD:'YES'};
  try{
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),OLD)));
    const {summary}=await runAutopilot({env,argv:[],fetchImpl,useCache:false,paths});
    assert.equal(summary.capabilities.vault,true,'the private stages ran');
    assert.ok(summary.log.some(l=>/opened with the previous key/.test(l)),'the log says the vault was re-keyed');
    assert.ok(!summary.log.some(l=>/starting a fresh vault|new vault, so outreach/.test(l)),'no fresh vault and no mailbox rebuild');
    const box=JSON.parse(await readFile(paths.vault,'utf8')),v=await open(box,NEW);
    assert.equal(v.prospects.p1.domain,'kept.example');assert.ok(v.suppression['x@kept.example'],'opt-outs kept');
    await assert.rejects(open(box,OLD),/could not be decrypted/,'the old key no longer opens it');
    // The next cycle opens it with the new key directly.
    const {summary:s2}=await runAutopilot({env,argv:[],fetchImpl,useCache:false,paths});
    assert.equal(s2.capabilities.vault,true);assert.ok(!s2.log.some(l=>/opened with the previous key/.test(l)));
    // Without the previous key the private stages are off, as before: nothing is reset or overwritten.
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),OLD)));const before=await readFile(paths.vault,'utf8');
    const {summary:s3}=await runAutopilot({env:{...env,LINKFORGE_DATA_KEY:''},argv:[],fetchImpl,useCache:false,paths});
    assert.equal(s3.capabilities.vault,false);assert.equal(await readFile(paths.vault,'utf8'),before,'the vault is left untouched');
  }finally{await rm(dir,{recursive:true,force:true})}
});

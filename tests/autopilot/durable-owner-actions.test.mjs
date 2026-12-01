// Durable owner actions (DOA-1, DOA-2). A one-tap action used to live only in the tapping browser until a run applied it: a
// tap made while Autopilot was stopped, a dispatch that failed or that GitHub replaced, or cleared site data could leave a
// "Never contact" or a Pause out of force when a cycle started from somewhere else. Now the dashboard also keeps its
// unacknowledged actions in one of four repository secrets (LINKFORGE_OWNER_PENDING_1..4, one slot per device, written with
// the control token's existing Secrets permission, sealed in the browser), the workflow hands them to the cycle step only,
// and every cycle applies each slot once, right after the vault opens and before any stage. With the vault closed nothing is
// applied and the digests are published as held, not as applied (DOA-2).
// The real dashboard click handlers, github-control.js and run.mjs run against a stateful GitHub mock. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
globalThis.nacl=require('tweetnacl');
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
const handlers={};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(t,f){(handlers[t]??=[]).push(f)},fonts:{addEventListener(){}}};
globalThis.confirm=()=>true;
globalThis.window={scrollTo(){}};
// The page's refresh poll (a long timer) never fires inside a test: each test renders the page itself.
const realSetTimeout=globalThis.setTimeout;
globalThis.setTimeout=(f,ms,...a)=>ms>=10000?{unref(){},ref(){}}:realSetTimeout(f,ms,...a);
// The clock moves on `skew` per fresh page, so the page's 20 s / 5 min GitHub caches never carry over from another test.
const RealDate=Date,realNow=RealDate.now;let skew=0;
globalThis.Date=class extends RealDate{constructor(...a){if(a.length)super(...a);else super(realNow()+skew)}static now(){return realNow()+skew}};
const view=await import('../../public/autopilot-view.js');
const control=await import('../../public/github-control.js');
const {blake2b,toB64}=await import('../../public/sealed-box.js');
const {runAutopilot}=await import('../../scripts/autopilot/run.mjs');
const {sealJson}=await import('../../scripts/autopilot/vault.mjs');
const {QUALIFY_VERSION,CONTACT_VERSION}=await import('../../scripts/autopilot/prospect.mjs');
const {SITES}=await import('../../functions/_lib/sites.js');
const owner=await import('../../scripts/autopilot/owner-actions.mjs');
const {ownerInputDigest,ownerActionToken}=owner;

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};
const H=36e5,DAY=864e5,iso=t=>new Date(t).toISOString(),SITE=SITES[0].domain,SLOTS=owner.PENDING_SLOTS;
view.bindAutopilot(()=>view.renderAutopilot(h));

// One key pair for the whole file: the page keeps GitHub's public key once it has read it.
const KP=globalThis.nacl.box.keyPair();
const unseal=b64=>{const sealed=Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),epk=sealed.slice(0,32);
  const nonce=blake2b(Uint8Array.from([...epk,...KP.publicKey]),24),open=globalThis.nacl.box.open(sealed.slice(32),nonce,epk,KP.secretKey);
  assert.ok(open,'sealed with the repository key');return new TextDecoder().decode(open)};
/** GitHub per the REST docs: Actions secrets (sealed values, updated_at), the workflow's state and runs, one concurrency group. */
function github({wf='active'}={}){
  const st={wf,seq:900,runs:[],calls:[],secrets:new Map(),clock:Date.parse('2026-12-01T10:00:00Z'),
    summary:{generated_at:iso(Date.now()-H),capabilities:{outreach_mode:'send',vault:true},outreach:{mode:'send'},funnel:{},paused_sites:[],sites:[{domain:SITE,eligible:5}]}};
  // GitHub's clock (second resolution), one second on at every write, so two writes never share an updated_at.
  st.tick=()=>new Date(st.clock+=1000).toISOString().replace(/\.\d{3}Z$/,'Z');
  st.value=name=>st.secrets.get(name)?.value;
  st.slots=()=>Object.fromEntries(SLOTS.map(n=>[n,st.value(n)||'']));
  const json=(b,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{'content-type':'application/json'}});
  globalThis.fetch=async(url,init={})=>{
    const method=init.method||'GET';
    if(String(url).startsWith('/data/')){if(url==='/data/autopilot.json')return json(st.summary);return new Response('',{status:404})}
    const u=new URL(url),p=u.pathname,body=init.body?JSON.parse(init.body):null;st.calls.push({method,path:p+(u.search||''),body});
    if(init.headers?.Authorization!=='Bearer tok')return json({message:'Bad credentials'},401);
    // A test may make GitHub fail one request (a 502 on a read-back, a listing): st.fault returns a Response or nothing.
    if(st.fault){const r=st.fault(method,p,json);if(r)return r}
    if(p==='/user')return json({login:'owner'});
    if(p.endsWith('/actions/secrets/public-key'))return json({key_id:'k1',key:toB64(KP.publicKey)});
    if(p.endsWith('/actions/secrets'))return json({total_count:st.secrets.size,secrets:[...st.secrets].map(([name,x])=>({name,created_at:x.updated_at,updated_at:x.updated_at}))});
    const sec=p.match(/\/actions\/secrets\/([A-Za-z0-9_]+)$/);
    if(sec){const name=sec[1];
      if(method==='PUT'){const had=st.secrets.has(name);assert.equal(body.key_id,'k1');st.secrets.set(name,{value:unseal(body.encrypted_value),updated_at:st.tick()});return new Response(null,{status:had?204:201})}
      if(method==='DELETE'){if(!st.secrets.delete(name))return json({message:'Not Found'},404);return new Response(null,{status:204})}
      const x=st.secrets.get(name);return x?json({name,created_at:x.updated_at,updated_at:x.updated_at}):json({message:'Not Found'},404)}
    if(p.endsWith('/workflows/autopilot.yml'))return json({state:st.wf});
    if(p.endsWith('/workflows/autopilot.yml/runs')){const s=u.searchParams.get('status');return json({workflow_runs:st.runs.filter(r=>!s||r.status===s)})}
    if(p.endsWith('/disable')&&method==='PUT'){st.wf='disabled_manually';return new Response(null,{status:204})}
    if(p.endsWith('/enable')&&method==='PUT'){st.wf='active';return new Response(null,{status:204})}
    if(p.endsWith('/dispatches')){if(st.wf!=='active')return json({message:"Cannot trigger a 'workflow_dispatch' on a disabled workflow"},422);
      st.runs.push({id:++st.seq,status:'queued',event:'workflow_dispatch',html_url:'u',created_at:iso(Date.now()),updated_at:iso(Date.now())});return new Response(null,{status:204})}
    if(/\/runs\/\d+\/cancel$/.test(p))return json({message:'Cannot cancel a workflow run that is completed.'},409);
    return json({message:'unexpected '+p},500);
  };
  return st;
}
async function click(ap,extra={}){
  const b={dataset:{ap,...extra},getAttribute:()=>null};
  for(const f of handlers.click||[])await f({target:{closest:s=>s==='[data-ap]'?b:null,id:''}});
}
const pending=()=>JSON.parse(mem.get('linkforge-owner-actions')||'{}');
const slotState=()=>JSON.parse(mem.get('linkforge-owner-slot')||'null');
const dispatches=gh=>gh.calls.filter(c=>c.path.endsWith('/dispatches'));
const writes=gh=>gh.calls.filter(c=>c.method!=='GET');
/** A fresh device: no stored marks or slot, GitHub asked again. */
function fresh(){mem.clear();skew+=30*60e3;control.token.set('tok')}
/** Wait until the page's slot writes (they never block a render or a tap) have all landed. */
const settled=()=>view.slotSettled();

// ---- the engine side: a vault with a form-only publisher on SITE, so a pause is visible in the forms stage ----
const KEY='durable-owner-actions-test-key-0123456789';
const resp=(body,{status=200,type='text/html; charset=utf-8'}={})=>new Response(body,{status,headers:{'content-type':type}});
const web=async url=>{const u=new URL(url);
  if(u.hostname.endsWith('.example')&&u.pathname==='/contact/')return resp('<html><body><h1>Contact</h1><form method="post"><input name="email"><textarea name="message"></textarea></form></body></html>');
  if(u.hostname===SITE&&u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${SITE}/shoe-finder/</loc></url></urlset>`,{type:'application/xml'});
  if(u.hostname===SITE&&u.pathname==='/shoe-finder/')return resp(`<!doctype html><html><head><title>Shoe Finder</title></head><body><main><h1>Shoe Finder</h1><p>${'Find running shoes that fit your gait and mileage. '.repeat(120)}</p></main></body></html>`);
  if(u.pathname==='/sitemap.xml')return resp('<urlset></urlset>',{type:'application/xml'});
  return resp('',{status:404})};
const gmail=()=>({check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{throw Error('nothing may be sent in this test')},draft:async()=>{},
  imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}});
const formProspect=(id,o={})=>({id,site:SITE,domain:`${id}pub.example`,page_url:`https://${id}pub.example/guide/`,title:'Running shoes for beginners',status:'contact_form',contact_form:`https://${id}pub.example/contact/`,
  qv:QUALIFY_VERSION,contact_v:CONTACT_VERSION,contact_checked_at:iso(Date.now()),broken_checked_at:iso(Date.now()),score:70,asset_url:`https://${SITE}/shoe-finder/`,asset_title:'Shoe Finder',found_at:iso(Date.now()-2*DAY),history:[],...o});
const ENV={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'draft'};
async function engine(prospects={f1:formProspect('f1')}){
  const dir=await mkdtemp(join(tmpdir(),'lf-doa-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify({v:1,created_at:iso(Date.now()-30*DAY),prospects,domains:{},suppression:{},contacted:{},queries:{},ledger:[]}),KEY)));
  /** One cron cycle: no workflow input, the four slots as the "Run Autopilot cycle" step passes them. */
  const cycle=(slots={},o={})=>runAutopilot({env:{...ENV,...slots,...(o.env||{})},argv:[],fetchImpl:web,mailer:gmail(),useCache:false,paths,...(o.write===false?{write:false}:{})});
  return {dir,paths,cycle,done:()=>rm(dir,{recursive:true,force:true})};
}
const strip=r=>{const {at,...x}=r;assert.ok(Date.parse(at)>0);return x};

// ---- DOA-1: the acceptance case ----
test('DOA-1: a Pause tapped while Autopilot is stopped goes into a slot on GitHub; a later cron cycle with no page open applies it once, before any stage; nothing ever starts a run',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});
  await settled();
  // Stopped stays stopped: no enable, no dispatch. The one write is the device's slot.
  assert.equal(gh.wf,'disabled_manually');
  assert.equal(dispatches(gh).length,0);
  assert.deepEqual(writes(gh).map(c=>c.method+' '+c.path.replace(/_\d$/,'_n')),['PUT /repos/douphealth/backlink-command-center/actions/secrets/LINKFORGE_OWNER_PENDING_n']);
  const names=[...gh.secrets.keys()];assert.equal(names.length,1);
  const slot=slotState();assert.ok(slot.n>=1&&slot.n<=4);assert.equal(names[0],SLOTS[slot.n-1],'the slot this device keeps');
  const value=gh.value(names[0]),items=JSON.parse(value),digest=ownerInputDigest(value);
  // The same validated payload as a dispatch: our own domain, the action and the tap time; nothing else.
  assert.deepEqual(items.map(x=>Object.keys(x).sort()),[['a','at','site']]);assert.deepEqual(items.map(x=>[x.site,x.a]),[[SITE,'pause_site']]);
  assert.deepEqual(pending()['site:'+SITE].sd,[digest],'the mark knows which slot content carried it');
  assert.equal(slot.d,digest);assert.equal(slot.at,gh.secrets.get(names[0]).updated_at,'the device remembers GitHub\'s time of its own write');

  // From here no page is open. Cron starts cycles (no workflow input): the slots are in the cycle step's environment.
  const e=await engine();
  try{
    const c1=await e.cycle(gh.slots());
    assert.deepEqual(c1.summary.paused_sites,[SITE]);
    assert.equal(c1.summary.stages.forms.result.skipped_by?.site_paused,1,'applied right after the vault opened, before the forms stage');
    assert.equal(c1.state.prospects.f1.status,'contact_form');
    assert.deepEqual(c1.summary.owner_actions.recent.map(strip),[{input:digest,applied:1,rejected:0,src:'pending'}]);
    assert.equal(c1.summary.owner_actions.applied,1);assert.equal(c1.summary.owner_actions.input,undefined,'no workflow input this cycle');
    const pub=readFileSync(e.paths.summary,'utf8');
    assert.ok(!pub.includes(value),'the slot\'s content is not republished');assert.doesNotMatch(pub,/LINKFORGE_OWNER_PENDING|pub\.example/);
    assert.match(pub,/owner actions kept on GitHub: 1 list applied \(1 applied, 0 rejected\)/);
    // The owner resumes from another device (a dispatch with a newer tap). The slot is still on GitHub (this page is closed).
    const c2=await e.cycle(gh.slots(),{env:{OWNER_ACTIONS:JSON.stringify([{site:SITE,a:'resume_site',at:iso(Date.now())}])}});
    assert.deepEqual(c2.summary.paused_sites,[]);
    // Exactly once: the next cycles see the same slot and leave it alone.
    const c3=await e.cycle(gh.slots());
    assert.deepEqual(c3.summary.paused_sites,[]);
    assert.equal(c3.summary.owner_actions.recent.filter(r=>r.input===digest).length,1,'published once');
    assert.equal(c3.summary.owner_actions.at,c2.summary.owner_actions.at,'nothing new applied');
    assert.match(c3.summary.log.join('\n'),/owner actions kept on GitHub: 1 already applied/);
    assert.ok(c3.state.owner_inputs[digest],'the vault remembers it');

    // The page opens again, Autopilot still stopped: the run's acknowledgement settles the tap and the device clears its slot.
    gh.summary=JSON.parse(readFileSync(e.paths.summary,'utf8'));
    await view.renderAutopilot(h);await settled();
    assert.equal(pending()['site:'+SITE],undefined,'acknowledged by the slot digest');
    assert.equal(gh.secrets.size,0,'its own slot is deleted');
    assert.equal(slotState().n,slot.n,'the device keeps its slot number');assert.ok(!slotState().d);
    assert.equal(gh.wf,'disabled_manually');assert.equal(dispatches(gh).length,0);assert.ok(!gh.calls.some(c=>c.path.endsWith('/enable')));
  }finally{await e.done()}
});

test('DOA-1: every flush writes the slot too; a cycle that gets the same list twice (dispatch and slot) applies it once',async()=>{
  fresh();
  const gh=github({wf:'active'});
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await click('resend');await settled();
  const d=dispatches(gh);assert.equal(d.length,1);
  const name=SLOTS[slotState().n-1],input=d[0].body.inputs.owner_actions;
  assert.equal(gh.value(name),input,'the slot holds the same payload the dispatch carried');
  const m=pending()['site:'+SITE];assert.equal(m.sent,true);assert.equal(m.d,ownerInputDigest(input));assert.deepEqual(m.sd,[m.d]);
  const e=await engine();
  try{
    const c=await e.cycle(gh.slots(),{env:{OWNER_ACTIONS:input}});
    assert.deepEqual(c.summary.paused_sites,[SITE]);
    assert.deepEqual(c.summary.owner_actions.recent.map(r=>r.input),[ownerInputDigest(input)],'one entry: the slot copy was the same list');
    assert.equal(c.summary.owner_actions.applied,1);
    gh.summary=JSON.parse(readFileSync(e.paths.summary,'utf8'));
    await view.renderAutopilot(h);await settled();
    assert.equal(pending()['site:'+SITE],undefined);assert.equal(gh.secrets.size,0,'acknowledged, so the slot is cleared');
  }finally{await e.done()}
});

test('DOA-1: a slot another device holds is never overwritten while a free one is left, and never deleted by this device',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  mem.set('linkforge-owner-slot',JSON.stringify({n:2}));
  gh.secrets.set(SLOTS[1],{value:'[{"site":"plantastichaven.com","a":"pause_site"}]',updated_at:gh.tick()});
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await settled();
  assert.equal(gh.value(SLOTS[1]),'[{"site":"plantastichaven.com","a":"pause_site"}]','the other device\'s actions are kept');
  const mine=slotState();assert.notEqual(mine.n,2,'this device moved to a free slot');
  assert.deepEqual(JSON.parse(gh.value(SLOTS[mine.n-1])).map(x=>x.site),[SITE]);
  // Its own slot is still its own: a second tap rewrites it in place with both actions.
  await click('do',{act:'pause_site',site:SITES[2].domain});await settled();
  assert.equal(slotState().n,mine.n);assert.equal(gh.secrets.size,2);
  assert.deepEqual(JSON.parse(gh.value(SLOTS[mine.n-1])).map(x=>x.site),[SITE,SITES[2].domain]);
  // A third device writes into this device's slot. When this device's digest is acknowledged later, the slot is not deleted.
  const d=slotState().d;
  gh.secrets.set(SLOTS[mine.n-1],{value:'[{"site":"gearuptogrow.com","a":"resume_site"}]',updated_at:gh.tick()});
  gh.summary={...gh.summary,owner_actions:{at:iso(Date.now()),applied:2,rejected:0,recent:[{input:d,at:iso(Date.now()),applied:2,rejected:0,src:'pending'}]}};
  await view.renderAutopilot(h);await settled();
  assert.deepEqual(pending(),{},'both taps acknowledged');
  assert.equal(gh.value(SLOTS[mine.n-1]),'[{"site":"gearuptogrow.com","a":"resume_site"}]','never deletes what another device wrote since');
  assert.equal(gh.value(SLOTS[1]),'[{"site":"plantastichaven.com","a":"pause_site"}]');
  assert.ok(!gh.calls.some(c=>c.method==='DELETE'));
});

test('DOA-1: with the vault locked, the slot still carries a prospect action as its keyed token (never the id); one never tokenised stays on the device',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  mem.set('linkforge-autopilot-key',KEY);
  await view.renderAutopilot(h);
  await click('do',{act:'skip',id:'p9'});await settled();
  assert.equal(pending()['skip:p9'].t,ownerActionToken(KEY,'p9'),'the keyed token is kept with the mark');
  mem.delete('linkforge-autopilot-key'); // Lock
  const at=iso(Date.now()-60e3);
  mem.set('linkforge-owner-actions',JSON.stringify({...pending(),'decided:q1':{x:{id:'q1',a:'decided',at},at,sent:false,hold:'stopped'}}));
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await settled();
  const value=gh.value(SLOTS[slotState().n-1]);
  assert.deepEqual(JSON.parse(value).map(x=>[x.t||x.site,x.a]),[[ownerActionToken(KEY,'p9'),'skip'],[SITE,'pause_site']]);
  assert.doesNotMatch(value,/p9|q1|"id"/);
  assert.equal(pending()['decided:q1'].sd,undefined,'not in the slot: it waits for the vault to be unlocked here');
});

// ---- the workflow: slots reach the cycle step only, and never make a stopped workflow run ----
const YML=readFileSync(new URL('../../.github/workflows/autopilot.yml',import.meta.url),'utf8');
function stepBlock(name){const lines=YML.split('\n'),i=lines.findIndex(l=>l.trim()==='- name: '+name);assert.ok(i>=0,name);
  const ind=lines[i].match(/^\s*/)[0].length,out=[lines[i]];for(let j=i+1;j<lines.length;j++){const l=lines[j];if(l.trim()&&l.match(/^\s*/)[0].length<=ind)break;out.push(l)}return out.join('\n')}
function stepScript(name){
  const lines=stepBlock(name).split('\n');let i=lines.findIndex(l=>/^\s+run: \|\s*$/.test(l));const ind=lines[i].match(/^\s*/)[0].length,body=[];
  for(i++;i<lines.length;i++){const l=lines[i];if(l.trim()&&l.match(/^\s*/)[0].length<=ind)break;body.push(l)}
  const cut=Math.min(...body.filter(l=>l.trim()).map(l=>l.match(/^\s*/)[0].length));return body.map(l=>l.slice(cut)).join('\n');
}
const noBash=spawnSync('bash',['-c','exit 0']).status!==0&&'bash is not available';
test('DOA-1: the four slots are passed to the "Run Autopilot cycle" step only, as secrets, never to the due check',()=>{
  const run=stepBlock('Run Autopilot cycle');
  for(const n of SLOTS)assert.match(run,new RegExp(`\\n\\s+${n}: \\$\\{\\{ secrets\\.${n} \\}\\}\\n`),n);
  assert.equal((YML.match(/LINKFORGE_OWNER_PENDING/g)||[]).length,(run.match(/LINKFORGE_OWNER_PENDING/g)||[]).length,'nowhere else in the workflow');
  assert.equal((run.match(/secrets\.LINKFORGE_OWNER_PENDING_[1-4]/g)||[]).length,4);
  assert.doesNotMatch(stepBlock('Is a cycle due?'),/PENDING|secrets\./);
  assert.doesNotMatch(stepScript('Run Autopilot cycle'),/PENDING/,'read by run.mjs from the environment, never written into the script');
  assert.deepEqual(control.PENDING_SLOTS,SLOTS,'the dashboard writes the secrets the cycle reads');
});
test('DOA-1: a slot never makes a stopped workflow run, nor forces a cycle on a running one',{skip:noBash},()=>{
  const script=stepScript('Is a cycle due?'),dir=mkdtempSync(join(tmpdir(),'due-slot-'));mkdirSync(join(dir,'public/data'),{recursive:true});
  const slots=Object.fromEntries(SLOTS.map(n=>[n,JSON.stringify([{site:SITE,a:'pause_site',at:'2026-12-01T09:00:00Z'}])]));
  const due=({state='active',event='schedule',ago=1}={})=>{
    writeFileSync(join(dir,'public/data/autopilot.json'),JSON.stringify({generated_at:iso(Date.now()-ago*H),sender:{saturday:true}}));writeFileSync(join(dir,'out'),'');
    const r=spawnSync('bash',['-e','-c',script],{cwd:dir,encoding:'utf8',env:{PATH:`${dirname(process.execPath)}:/usr/bin:/bin`,GITHUB_OUTPUT:join(dir,'out'),
      WORKFLOW_STATE:state,EVENT:event,DRY_RUN:'0',MIN_HOURS:'5',REF:'refs/heads/main',OWNER_ACTIONS:'',...slots}});
    assert.equal(r.status,0,r.stderr);return readFileSync(join(dir,'out'),'utf8').trim()};
  try{
    for(const state of ['disabled_manually','disabled_inactivity','unknown',''])for(const event of ['schedule','workflow_dispatch','workflow_run'])
      assert.equal(due({state,event,ago:30}),'due=false',`${state||'no state'} ${event}`);
    // Switched on: a slot changes nothing about when a cycle is due (a fresh cycle is never repeated for it).
    assert.equal(due({event:'schedule',ago:0.5}),'due=false');
    assert.equal(due({event:'workflow_dispatch',ago:0.05}),'due=false');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

// ---- run.mjs / owner-actions.mjs: once per slot content, before any stage ----
test('DOA-1: applyOwnerInputs applies each slot once (a "link_placed" re-applied would queue another check), the dispatch first',()=>{
  const now=()=>new Date('2026-12-01T12:00:00Z'),key='k-unit';
  const state={prospects:{x1:{id:'x1',domain:'pub.example',status:'won',exchange:{status:'accepted'}}}};
  const slot=JSON.stringify([{t:ownerActionToken(key,'x1'),a:'link_placed',at:'2026-12-01T11:00:00Z'}]),d=ownerInputDigest(slot);
  const r1=owner.applyOwnerInputs(state,{slots:['',slot,'',''],key,now});
  assert.equal(state.prospects.x1.exchange.verify_now,true);
  assert.deepEqual(r1.lists.map(x=>[x.input,x.src,x.applied,x.rejected]),[[d,'pending',1,0]]);assert.equal(r1.already,0);
  state.prospects.x1.exchange.verify_now=false; // the exchanges stage checked the page
  const r2=owner.applyOwnerInputs(state,{slots:['',slot,'',''],key,now:()=>new Date('2026-12-01T18:00:00Z')});
  assert.equal(state.prospects.x1.exchange.verify_now,false,'not queued again');assert.deepEqual(r2.lists,[]);assert.equal(r2.already,1);
  assert.equal(state.owner_inputs[d].at,'2026-12-01T12:00:00.000Z');assert.equal(state.owner_inputs[d].seen,'2026-12-01T18:00:00.000Z');
  // A dispatch and a slot with the same list in one cycle: applied once. Two devices with the same list: once.
  const pause=JSON.stringify([{site:SITE,a:'pause_site',at:'2026-12-01T11:30:00Z'}]),s2={prospects:{}};
  const r3=owner.applyOwnerInputs(s2,{input:pause,slots:[pause,pause,'',''],now});
  assert.deepEqual(r3.lists.map(x=>x.src),['input']);assert.equal(r3.already,2);assert.ok(s2.paused_sites[SITE]);
  // A remembered digest is forgotten 30 days after a cycle last saw it; one still in a slot is seen every cycle and kept.
  s2.owner_inputs.old={at:'2026-10-01T00:00:00.000Z',seen:'2026-10-20T00:00:00.000Z'};
  owner.applyOwnerInputs(s2,{slots:[pause],now:()=>new Date('2026-12-30T00:00:00Z')});
  assert.equal(s2.owner_inputs.old,undefined);assert.ok(s2.owner_inputs[ownerInputDigest(pause)]);
  // Nothing to apply: nothing changes.
  assert.equal(owner.applyOwnerInputs(s2,{slots:['','  ']}),null);
});

// ---- DOA-2: a closed vault holds the lists; they are not reported as applied ----
test('DOA-2: with the vault closed, the dispatch and the slot are published as held (not applied); the next cycle that opens the vault applies the slot',async()=>{
  const e=await engine();
  try{
    const base=await e.cycle({},{env:{OWNER_ACTIONS:JSON.stringify([{site:SITES[1].domain,a:'pause_site',at:iso(Date.now()-H)}])}});
    const before=base.summary.owner_actions;assert.equal(before.recent.length,1);
    const input=JSON.stringify([{site:SITE,a:'pause_site',at:iso(Date.now()-60e3)}]),slot=JSON.stringify([{site:SITE,a:'pause_site',at:iso(Date.now()-50e3)}]);
    const closed=await e.cycle({[SLOTS[2]]:slot},{env:{LINKFORGE_DATA_KEY:'wrong-key-'.repeat(3),OWNER_ACTIONS:input}});
    const oa=closed.summary.owner_actions;
    assert.deepEqual(oa.recent,before.recent,'nothing acknowledged: the dashboard keeps its marks');
    assert.deepEqual(oa.held.map(strip),[{input:ownerInputDigest(input),why:'vault_closed'},{input:ownerInputDigest(slot),why:'vault_closed',src:'pending'}]);
    assert.equal(oa.applied,before.applied);assert.equal(oa.rejected,before.rejected);assert.equal(oa.at,before.at,'the last real result stays');
    assert.deepEqual(closed.summary.paused_sites,[SITES[1].domain],'republished from the last real cycle');
    assert.match(closed.summary.log.join('\n'),/owner actions: 2 lists held until the vault opens/);
    // Still closed next cycle (no new input): the held list stays.
    const still=await e.cycle({[SLOTS[2]]:slot},{env:{LINKFORGE_DATA_KEY:'wrong-key-'.repeat(3)}});
    assert.deepEqual(still.summary.owner_actions.held.map(x=>x.input),[ownerInputDigest(input),ownerInputDigest(slot)]);
    // The vault opens: the slot (still on GitHub) is applied; the dispatch input is gone (inputs are one-shot), held is cleared.
    const open=await e.cycle({[SLOTS[2]]:slot});
    assert.deepEqual(open.summary.paused_sites,[SITE,SITES[1].domain].sort());
    assert.equal(open.summary.owner_actions.held,undefined);
    assert.deepEqual(open.summary.owner_actions.recent.at(-1).input,ownerInputDigest(slot));assert.equal(open.summary.owner_actions.recent.at(-1).src,'pending');
  }finally{await e.done()}
});

test('DOA-2: the dashboard keeps a mark whose list waits for the vault: never lost, never re-sent, and it says so',async()=>{
  const T=Date.parse('2026-11-27T18:00:00Z'),D='abcdefabcdef0123';
  const mark={x:{site:SITE,a:'pause_site',at:iso(T)},at:iso(T),sent:true,d:D,sent_at:iso(T+2e3)};
  const summary={generated_at:iso(T+3*H),paused_sites:[],owner_actions:{at:iso(T-DAY),applied:1,rejected:0,recent:[{input:'0000000000000000',at:iso(T-DAY)}],held:[{input:D,at:iso(T+H),why:'vault_closed'}]}};
  const on={enabled:true,running:false,run:{updated:iso(T+2*H)}};
  for(const hours of [2,3,37,24*29]){
    const k=view.prunePending({k:mark},{paused:[],summary,control:on,readAt:T+hours*H,now:T+hours*H}).k;
    assert.ok(k,`kept at +${hours} h`);assert.deepEqual([k.sent,!!k.lost,k.vault],[true,false,true],`waits for the vault at +${hours} h`);
  }
  assert.deepEqual(view.prunePending({k:mark},{paused:[],summary,control:on,now:T+31*DAY}),{},'the 30-day limit from the tap still applies');
  // A slot digest held counts the same; once the vault opens, the acknowledgement settles it.
  const viaSlot={...mark,d:'1111111111111111',sd:[D]};
  assert.equal(view.prunePending({k:viaSlot},{paused:[],summary,control:on,now:T+40*H}).k?.vault,true);
  assert.deepEqual(view.prunePending({k:viaSlot},{paused:[],summary:{...summary,owner_actions:{...summary.owner_actions,held:[],recent:[{input:D,at:iso(T+5*H)}]}},control:on,now:T+6*H}),{});
  assert.equal(view.acknowledged(viaSlot,summary),false,'held is not applied');
  assert.equal(view.resendDue({k:{...mark,sent:false,hold:'stopped',vault:true}}),false,'a re-send would only start another cycle that cannot open the vault');
  // On the page: Autopilot on and idle, the mark is not sent again and its card says it waits for the vault.
  fresh();
  const gh=github({wf:'active'});
  const now=Date.now(),m={x:{site:SITE,a:'pause_site',at:iso(now-3*H)},at:iso(now-3*H),sent:true,d:D,sent_at:iso(now-3*H)};
  mem.set('linkforge-owner-actions',JSON.stringify({['site:'+SITE]:m}));
  gh.summary={...gh.summary,generated_at:iso(now-H),owner_actions:{...summary.owner_actions,held:[{input:D,at:iso(now-2*H),why:'vault_closed'}]}};
  const html=await view.renderAutopilot(h);
  assert.equal(dispatches(gh).length,0,'not re-sent');
  assert.equal(pending()['site:'+SITE].vault,true);
  assert.match(html,/Pause requested · waits for the vault/);
  const card=view.todoPanel({items:[{key:'k',prio:20,tone:'urgent',kind:'decision',title:'t',count:1,actions:[],queued:pending()['site:'+SITE]}],count:0},h,{marks:pending(),now,keptAt:'sending',vaultOpen:true});
  assert.match(card,/Waiting for the vault: the last run could not open it, so the first run that can applies it/);
  assert.doesNotMatch(card,/not sent|sending it again|Send now/);
});

// ---- RC-1 / RC-2 (fix round 1): a slot is never orphaned and never written blind ----
/** Fail the next `n` requests matching `match` with a 502; then GitHub answers normally again. */
const failNext=(gh,match,n=1)=>{gh.fault=(method,p,json)=>{if(n>0&&match(method,p)){n--;return json({message:'Server Error'},502)}}};
const slotNames=gh=>[...gh.secrets.keys()].filter(k=>SLOTS.includes(k));
/** The summary a cycle publishes, as the dashboard reads it. */
const publish=(gh,e)=>{gh.summary=JSON.parse(readFileSync(e.paths.summary,'utf8'))};

test('RC-1: a write whose read-back GitHub did not answer is still this device\'s: no second slot, and it is cleared after acknowledgement',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  await view.renderAutopilot(h);
  // Both read-backs after the PUT fail (a 502, then another): the slot's time is unknown.
  let armed=false;gh.fault=(method,p,json)=>{if(method==='PUT'&&/OWNER_PENDING_\d$/.test(p)){armed=2;return}
    if(armed>0&&method==='GET'&&/OWNER_PENDING_\d$/.test(p)){armed--;return json({message:'Server Error'},502)}};
  await click('do',{act:'pause_site',site:SITE});await settled();gh.fault=null;
  assert.equal(slotNames(gh).length,1);const n=slotState().n;
  // Recorded as this device's (time unknown), or already confirmed by GitHub's time on the next read: never given up.
  assert.ok(slotState().at===gh.secrets.get(SLOTS[n-1]).updated_at||typeof slotState().after==='string',JSON.stringify(slotState()));
  assert.equal(slotState().d,ownerInputDigest(gh.value(SLOTS[n-1])));
  // Routine renders and a second tap: never a second slot.
  await view.renderAutopilot(h);await settled();
  await click('do',{act:'pause_site',site:SITES[2].domain});await settled();
  assert.deepEqual(slotNames(gh),[SLOTS[n-1]],'the device stayed in its own slot');
  assert.deepEqual(JSON.parse(gh.value(SLOTS[n-1])).map(x=>x.site),[SITE,SITES[2].domain]);
  const e=await engine();
  try{
    const c=await e.cycle(gh.slots());assert.deepEqual(c.summary.paused_sites,[SITE,SITES[2].domain].sort());
    publish(gh,e);await view.renderAutopilot(h);await settled();await view.renderAutopilot(h);await settled();
    assert.deepEqual(pending(),{},'acknowledged');assert.equal(slotNames(gh).length,0,'no orphaned slot on GitHub');
  }finally{await e.done()}
});

test('RC-1: writePendingSlot keeps a write whose read-backs both failed as its own ({after}: GitHub\'s time before it), and clears it later',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  mem.set('linkforge-owner-slot',JSON.stringify({n:2}));
  let armed=0;gh.fault=(method,p,json)=>{if(method==='PUT'&&/OWNER_PENDING_\d$/.test(p)){armed=2;return}
    if(armed>0&&method==='GET'&&/OWNER_PENDING_\d$/.test(p)){armed--;return json({message:'Server Error'},502)}};
  const list=[{site:SITE,a:'pause_site',at:iso(Date.now())}];
  const r=await control.writePendingSlot(list);gh.fault=null;
  assert.equal(r.slot,2);assert.deepEqual(slotState(),{n:2,after:'',d:r.digest},'this device\'s write, time unknown');
  // The same list again: no move, no second slot; GitHub's time now confirms it.
  await control.writePendingSlot(list);assert.deepEqual(slotNames(gh),[SLOTS[1]]);assert.equal(slotState().at,gh.secrets.get(SLOTS[1]).updated_at);
  // Acknowledged: cleared.
  await control.writePendingSlot([]);assert.equal(slotNames(gh).length,0);
  // Unconfirmed at the time of the clear: forgotten, never deleted by GitHub's time (R2RC-1: another device may own that time).
  // A cycle applies it once, and the dashboard then frees it (reclaimAppliedSlots).
  armed=0;gh.fault=(method,p,json)=>{if(method==='PUT'&&/OWNER_PENDING_\d$/.test(p)){armed=2;return}
    if(armed>0&&method==='GET'&&/OWNER_PENDING_\d$/.test(p)){armed--;return json({message:'Server Error'},502)}};
  await control.writePendingSlot(list);gh.fault=null;assert.equal(typeof slotState().after,'string');
  assert.equal(await control.clearPendingSlot(),true);assert.deepEqual(slotState(),{n:2});assert.deepEqual(slotNames(gh),[SLOTS[1]]);
  assert.equal(gh.calls.filter(c=>c.method==='DELETE').length,1,'only the confirmed write was ever deleted');
});

test('RC-1: the slots a cycle applied are freed whoever wrote them (cleared site data); a slot written since stays',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  await view.renderAutopilot(h);
  await click('do',{act:'pause_site',site:SITE});await settled();
  const orphan=SLOTS[slotState().n-1];
  // This browser's site data is cleared: the new page draws a fresh slot number and knows nothing of the old slot.
  fresh();mem.set('linkforge-owner-slot',JSON.stringify({n:1+SLOTS.indexOf(SLOTS.find(x=>x!==orphan))}));
  const e=await engine();
  try{
    // A cycle without the run's start time frees nothing (never guess).
    await e.cycle(gh.slots());publish(gh,e);
    assert.equal(gh.summary.owner_actions.slots,undefined);
    await view.renderAutopilot(h);await settled();assert.ok(gh.secrets.has(orphan),'kept: no proof the cycle read it');
    // The run started after the slot was written (GitHub's clock): it read that content, applied or already applied.
    const started=gh.tick();
    // Another device writes its slot after the run started: not read by this cycle, so it must stay.
    const late=SLOTS.find(x=>x!==orphan);gh.secrets.set(late,{value:JSON.stringify([{site:SITES[3].domain,a:'pause_site',at:iso(Date.now())}]),updated_at:gh.tick()});
    const c=await e.cycle({[orphan]:gh.value(orphan)},{env:{LINKFORGE_RUN_STARTED_AT:started}});
    assert.deepEqual(c.summary.owner_actions.slots,{read_before:started,done:[SLOTS.indexOf(orphan)+1]},'numbers and a time only');
    publish(gh,e);
    await view.renderAutopilot(h);await settled();
    assert.ok(!gh.secrets.has(orphan),'the applied slot is freed');assert.ok(gh.secrets.has(late),'a slot written after the run started is never freed');
    assert.equal(gh.calls.filter(x=>x.method==='DELETE').length,1);
    // A dry run publishes nothing to free.
    const dry=await e.cycle({[late]:gh.value(late)},{env:{LINKFORGE_RUN_STARTED_AT:gh.tick(),AUTOPILOT_DRY_RUN:'1'},write:false});
    assert.equal(dry.summary.owner_actions?.slots,undefined);
  }finally{await e.done()}
});

test('RC-1: a closed vault applies nothing, so nothing is freed',async()=>{
  const e=await engine();
  try{
    const slot=JSON.stringify([{site:SITE,a:'pause_site',at:iso(Date.now()-60e3)}]);
    const c=await e.cycle({[SLOTS[0]]:slot},{env:{LINKFORGE_DATA_KEY:'wrong-key-'.repeat(3),LINKFORGE_RUN_STARTED_AT:'2026-12-01T10:30:00Z'}});
    assert.equal(c.summary.owner_actions.slots,undefined);
  }finally{await e.done()}
});

test('RC-2: when GitHub does not list the slots, nothing is written (never over another device\'s unapplied actions); the retry uses a free slot',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  // The phone's unapplied Pause in slot 3.
  const phone=JSON.stringify([{site:SITE,a:'pause_site',at:iso(Date.now()-H)}]);gh.secrets.set(SLOTS[2],{value:phone,updated_at:gh.tick()});
  mem.set('linkforge-owner-slot',JSON.stringify({n:3})); // a new laptop that drew the same number
  await view.renderAutopilot(h);
  // GitHub does not list the secrets (a 502) while the laptop taps: it cannot know whose slot 3 is.
  gh.fault=(method,p,json)=>method==='GET'&&p.endsWith('/actions/secrets')?json({message:'Server Error'},502):undefined;
  await click('do',{act:'pause_site',site:SITES[2].domain});await settled();gh.fault=null;
  assert.equal(gh.value(SLOTS[2]),phone,'the phone\'s list is untouched');assert.equal(slotNames(gh).length,1,'nothing written blind');
  assert.ok(!gh.calls.some(c=>c.method==='PUT'&&/OWNER_PENDING/.test(c.path)));
  // The next tap (GitHub answers again): the laptop moves to a free slot.
  await click('do',{act:'pause_site',site:SITES[3].domain});await settled();
  assert.equal(gh.value(SLOTS[2]),phone);assert.notEqual(slotState().n,3);
  assert.deepEqual(JSON.parse(gh.value(SLOTS[slotState().n-1])).map(x=>x.site),[SITES[2].domain,SITES[3].domain]);
});

test('RC-1: the workflow passes the run\'s start time to the cycle step through the environment, from GitHub\'s own API',()=>{
  const step=stepBlock('When this run started');
  assert.match(step,/gh api "repos\/\$REPO\/actions\/runs\/\$GITHUB_RUN_ID" --jq \.run_started_at/);assert.match(step,/LINKFORGE_RUN_STARTED_AT=\$t" >> "\$GITHUB_ENV"/);
  assert.match(step,/continue-on-error: true/);assert.doesNotMatch(step,/secrets\./);
  assert.ok(YML.indexOf('- name: When this run started')<YML.indexOf('- name: Run Autopilot cycle'));
});

// ---- R2RC-1 (fix round 2): an unconfirmed claim never adopts another device's later write once its own content was applied ----
const snap=()=>new Map(mem);
const use=m=>{mem.clear();for(const [k,v] of m)mem.set(k,v);skew+=30*60e3;control.token.set('tok')};
// GitHub answers the slot PUTs but not the slot read-backs (a short outage of that endpoint) while A taps.
const failReadBacks=gh=>{gh.fault=(method,p,json)=>{if(method==='GET'&&/OWNER_PENDING_\d$/.test(p))return json({message:'Server Error'},502)}};

test('R2RC-1: device A (unconfirmed write) never deletes device C\'s unapplied Pause from the slot reclaimed in between',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  // Device A, slot 2: taps Pause while stopped; GitHub accepts the PUT but both read-backs fail.
  mem.set('linkforge-owner-slot',JSON.stringify({n:2}));
  await view.renderAutopilot(h);
  failReadBacks(gh);
  await click('do',{act:'pause_site',site:SITE});await settled();gh.fault=null;
  assert.equal(typeof slotState().after,'string','A holds an unconfirmed claim');
  const devA=snap();
  const e=await engine();
  try{
    // A cycle (after ▶ Run elsewhere) applies A's slot and reports it done.
    gh.wf='active';
    const started=gh.tick();
    await e.cycle(gh.slots(),{env:{LINKFORGE_RUN_STARTED_AT:started}});publish(gh,e);
    assert.deepEqual(gh.summary.paused_sites,[SITE]);
    assert.deepEqual(gh.summary.owner_actions.slots?.done,[2]);
    // Device B opens the page: it frees slot 2 (applied, written before the run started) as designed.
    use(new Map([['linkforge-owner-slot',JSON.stringify({n:1})]]));
    gh.wf='disabled_manually'; // the owner pressed Stop again
    await view.renderAutopilot(h);await settled();
    assert.equal(gh.secrets.has(SLOTS[1]),false,'slot 2 was freed');
    // Device C (a phone) draws slot 2, now free, and taps Pause on another site while stopped. Then its page is closed.
    use(new Map([['linkforge-owner-slot',JSON.stringify({n:2})]]));
    await view.renderAutopilot(h);
    const other=SITES[2].domain;
    await click('do',{act:'pause_site',site:other});await settled();
    const cValue=gh.value(SLOTS[1]);
    assert.deepEqual(JSON.parse(cValue).map(x=>x.site),[other],'C\'s unapplied Pause is in slot 2');
    const cTime=gh.secrets.get(SLOTS[1]).updated_at;
    // Device A opens its page again. Its own tap is acknowledged, so it clears "its" slot.
    use(devA);
    await view.renderAutopilot(h);await settled();
    // ▶ Run is pressed on device B: the cycle no longer sees C's Pause.
    gh.wf='active';
    const c2=await e.cycle(gh.slots(),{env:{LINKFORGE_RUN_STARTED_AT:gh.tick()}});
    assert.ok(gh.secrets.has(SLOTS[1]),'device C\'s unapplied action must still be on GitHub');
    assert.ok(c2.summary.paused_sites.includes(other),'C\'s Pause must be applied by the next cycle');
  }finally{await e.done()}
});

test('R2RC-1: device A (unconfirmed write) never overwrites device C\'s unapplied Pause with its next tap',async()=>{
  fresh();
  const gh=github({wf:'disabled_manually'});
  mem.set('linkforge-owner-slot',JSON.stringify({n:2}));
  await view.renderAutopilot(h);
  failReadBacks(gh);
  await click('do',{act:'pause_site',site:SITE});await settled();gh.fault=null;
  const devA=snap();
  const e=await engine();
  try{
    gh.wf='active';gh.clock+=3600e3; // a different run start than the first test (the page frees once per read_before)
    await e.cycle(gh.slots(),{env:{LINKFORGE_RUN_STARTED_AT:gh.tick()}});publish(gh,e);
    use(new Map([['linkforge-owner-slot',JSON.stringify({n:1})]]));gh.wf='disabled_manually';
    await view.renderAutopilot(h);await settled();
    assert.equal(gh.secrets.has(SLOTS[1]),false);
    use(new Map([['linkforge-owner-slot',JSON.stringify({n:2})]]));
    await view.renderAutopilot(h);
    const other=SITES[2].domain;
    await click('do',{act:'pause_site',site:other});await settled();
    // Device A: a new tap (Pause a third site) while stopped.
    use(devA);
    const third=SITES[3].domain;
    await view.renderAutopilot(h);
    await click('do',{act:'pause_site',site:third});await settled();
    const all=SLOTS.map(n=>gh.value(n)).filter(Boolean).flatMap(v=>JSON.parse(v).map(x=>x.site));
    assert.ok(all.includes(other),'C\'s Pause must still be in some slot');
  }finally{await e.done()}
});

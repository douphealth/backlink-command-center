// DASH-3: every attention code the engine can raise (health.mjs) maps to a to-do with a working action, or is a self-healing
// note shown in Engine health only (it never counts as an owner task). Settings codes open the exact field; a dead paid search
// points to its GitHub issue, not to a top-up; a failing stage links its run log; a locked vault offers to save this device's
// key only when that key opens the published vault.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const VIEW=await readFile(new URL('../../public/autopilot-view.js',import.meta.url),'utf8');
const HEALTH=await readFile(new URL('../../scripts/autopilot/health.mjs',import.meta.url),'utf8');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};

/** Every code health.mjs can raise, with the levels it can have. Dynamic codes are expanded; an unknown template fails. */
function emitted(){
  const out=new Map(),put=(code,levels)=>out.set(code,new Set([...(out.get(code)||[]),...levels]));
  for(const m of HEALTH.matchAll(/\badd\(([^,]*?),\s*([`'])([^`']+)\2/g)){
    const levels=[...m[1].matchAll(/'(action|warn|info)'/g)].map(x=>x[1]),code=m[3];
    assert.ok(levels.length,`a level for ${code}`);
    if(code==='${k}_rejected'){assert.match(HEALTH,/for\(const \[k,label\] of \[\['dataforseo','DataForSEO'\],\['gmail','Gmail'\]\]\)/);put('dataforseo_rejected',levels);put('gmail_rejected',levels)}
    else if(code==='stage_${name}'){for(const s of ['crawl','replies','sent_check','link_checks','exchanges'])put('stage_'+s,levels)}
    else{assert.match(code,/^[a-z_]+$/,`unexpected dynamic code ${code}: map it here`);put(code,levels)}
  }
  return out;
}
const AP_HANDLED=new Set([...VIEW.matchAll(/a===['"]([a-z-]+)['"]/g)].map(m=>m[1]));
const s0=(attention,over={})=>({generated_at:new Date().toISOString(),attention,capabilities:{verifier:{ready:true,key:true,daily_limit:25,used_today:3}},sender:{sender_name:true},funnel:{},outreach:{},...over});

test('every code the engine can raise is a self-healing note, an owner task, funding, or a to-do with a working action',()=>{
  const codes=emitted();
  assert.ok(codes.size>=30,`found ${codes.size} codes`);
  for(const [code,levels] of codes){
    for(const level of levels){
      if(level==='info')continue; // notes stay in Engine health
      const t=view.todoItems(s0([{level,code,message:'site.example: it broke',fix:'Do it.'}]),{runUrl:'https://github.com/douphealth/backlink-command-center/actions/runs/9'});
      if(view.NOTE_ONLY.has(code)){assert.ok(!t.items.length,`${code} is a self-healing note, not a task`);assert.equal(t.count,0);continue}
      if(view.OWNER_CODES.has(code)){assert.ok(!t.items.some(x=>x.key==='alert:'+code),`${code} is told by the owner tasks`);continue}
      const item=t.items.find(x=>x.key==='alert:'+code)||(view.FUNDING_CODES.has(code)&&t.items.find(x=>x.key==='funding'));
      assert.ok(item,`${code} (${level}) gives a to-do`);
      assert.ok(item.actions.length>0,`${code} (${level}) has an action`);
      for(const a of item.actions){
        if(a.type==='link')assert.match(a.href,/^https:\/\//,`${code}: a real link`);
        else if(a.type==='tab')assert.ok(['overview','pages','index','prospects','sites','learning'].includes(a.tab),`${code}: tab ${a.tab}`);
        else if(a.type==='ap'){assert.ok(AP_HANDLED.has(a.ap),`${code}: the page handles "${a.ap}"`);
          if(a.field)assert.ok(view.FIELDS.some(f=>f.name===a.field),`${code}: field ${a.field} exists`)}
        else assert.fail(`${code}: unknown action type ${a.type}`);
      }
    }
  }
  // Every code with its own handling is one the engine raises (no dead mappings).
  const all=[...codes.keys()];
  for(const c of [...view.NOTE_ONLY,...Object.keys(view.ALERT_FIX),...view.FUNDING_CODES,...view.OWNER_CODES])assert.ok(all.includes(c)||c==='stage_',`${c} is raised by health.mjs`);
});

test('self-healing notes never count as owner tasks, and still show in Engine health',()=>{
  const att=[{level:'warn',code:'discovery_saturated',message:'12 searches found nothing new.',fix:'Handled automatically.'},{level:'warn',code:'no_qualified',message:'0 qualified.',fix:'Usually transient.'},
    {level:'warn',code:'dataforseo_errors',message:'5 searches failed.',fix:'No action unless it persists for a day.'}];
  const t=view.todoItems(s0(att));assert.equal(t.count,0);assert.deepEqual(t.items,[]);
  const html=view.healthPanel(s0(att),h);assert.match(html,/12 searches found nothing new/);assert.match(html,/5 searches failed/);assert.doesNotMatch(html,/ap-fix/);
  // A failing stage is not self-healing: its run log is one tap away (falls back to the workflow's runs).
  const st=view.todoItems(s0([{level:'warn',code:'stage_replies',message:'The replies stage failed: timeout',fix:'It retries automatically next cycle.'}]));
  assert.deepEqual(st.items[0].actions,[{type:'link',href:'https://github.com/douphealth/backlink-command-center/actions/workflows/autopilot.yml',label:'Open the run log'}]);
  assert.equal(st.count,1);
});

test('settings codes open the field to fix; the AI writer code says none is connected',()=>{
  const field=(code,over)=>view.todoItems(s0([{level:'action',code,message:'m',fix:'f'}],over)).items[0].actions.find(a=>a.ap==='open-connect')?.field;
  assert.equal(field('gmail_send_blocked'),'GMAIL_APP_PASSWORD');assert.equal(field('gmail_rejected'),'GMAIL_APP_PASSWORD');assert.equal(field('mailbox_rebuild_pending'),'GMAIL_APP_PASSWORD');
  assert.equal(field('dataforseo_rejected'),'DATAFORSEO_LOGIN');assert.equal(field('webclaw_rejected'),'WEBCLAW_API_KEY');assert.equal(field('verifier_rejected'),'VERIFALIA_USERNAME');assert.equal(field('hold_with_verified'),'OUTREACH_MODE');
  assert.equal(field('verifier_off'),'EMAIL_VERIFY_DAILY_LIMIT','a saved login with the limit at 0: the limit');
  assert.equal(field('verifier_off',{capabilities:{verifier:{ready:false,key:false}}}),'VERIFALIA_USERNAME','no login: the login');
  assert.equal(field('templates_only'),'GROQ_API_KEY');
  assert.equal(field('sender_identity_incomplete'),'SENDER_POSTAL_ADDRESS');assert.equal(field('sender_identity_incomplete',{sender:{sender_name:false}}),'SENDER_NAME');
  const ai=view.todoItems(s0([{level:'warn',code:'templates_only',message:'All 30 pitches so far were fixed templates (2 replies).',fix:'Add a key.'}])).items[0];
  assert.equal(ai.title,'No AI pitch writer is connected');
  const perm=view.todoItems(s0([{level:'action',code:'verifier_permission',message:'m',fix:'f'}])).items[0].actions;
  assert.equal(perm[0].href,'https://app.verifalia.com/');
});

test('a dead paid search, a SERP format change and a large vault point to their GitHub issue, never to a top-up',()=>{
  for(const code of ['paid_discovery_dead','serp_format','vault_size']){
    const t=view.todoItems(s0([{level:'action',code,message:'m',fix:'f'}]));
    assert.ok(!t.items.some(x=>x.key==='funding'),`${code} is not a funding question`);
    const a=t.items.find(x=>x.key==='alert:'+code).actions[0];
    assert.equal(a.label,'Open the GitHub issue');
    assert.equal(a.href,`https://github.com/douphealth/backlink-command-center/issues?q=${encodeURIComponent(`is:issue is:open label:linkforge-alert "LinkForge: ${code}"`)}`);
  }
  assert.ok(!view.FUNDING_CODES.has('paid_discovery_dead'));
});

test('outcome stalls open Sending (and Verifalia when the credits are gone); sites, indexation and spend outside Autopilot have their own place',()=>{
  const st=view.todoItems(s0([{level:'action',code:'sending_stalled',message:'m',fix:'f'}])).items[0].actions;
  assert.deepEqual(st.map(a=>a.ap||a.href),['goto-sending']);
  const dry=view.todoItems(s0([{level:'warn',code:'low_throughput',message:'m',fix:'f'}],{capabilities:{verifier:{ready:true,key:true,daily_limit:25,used_today:25,balance:{free_credits:0}}}})).items[0].actions;
  assert.deepEqual(dry.map(a=>a.ap||a.href),['goto-sending','https://app.verifalia.com/']);
  const failing=view.todoItems(s0([{level:'action',code:'site_failing',message:'gearuptofit.com: 14 sitemap URLs answer 5xx',fix:'f'}])).items[0];
  assert.equal(failing.title,'gearuptofit.com is failing');assert.deepEqual(failing.actions[0],{type:'tab',tab:'index',label:'Open Indexation'});
  assert.deepEqual(view.todoItems(s0([{level:'warn',code:'no_pitchable_page',message:'m',fix:'f'}])).items[0].actions[0],{type:'tab',tab:'sites',label:'Open Sites'});
  assert.equal(view.todoItems(s0([{level:'warn',code:'dataforseo_external',message:'m',fix:'f'}])).items[0].actions[0].href,'https://app.dataforseo.com/');
});

test('a locked vault: one tap saves this device\'s key to GitHub only when that key opens the published vault',()=>{
  const att=[{level:'action',code:'vault_locked',message:'The private vault could not be opened with the saved key.',fix:'f'}];
  const opens=view.todoItems(s0(att),{keyOpens:true}).items[0].actions;
  assert.deepEqual(opens[0],{type:'ap',ap:'savekey',label:'Save this device\'s vault key to GitHub'});
  const not=view.todoItems(s0(att),{keyOpens:false}).items[0].actions;
  assert.deepEqual(not.map(a=>a.href),['https://github.com/douphealth/backlink-command-center/settings/secrets/actions']);
  assert.match(VIEW,/a==='savekey'/,'the page handles it');
  // Engine health shows the same first action as its fix button.
  const html=view.healthPanel(s0(att),h,undefined,{keyOpens:true});assert.match(html,/data-ap="savekey"/);
});

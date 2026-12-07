// RC-3, RC-4, RC-5 (docs part) and RC-6: the owner's documents describe the system the code runs, and stay that way.
//  - Every setting name the documents mention is read by the code, and every one they tell the owner to set has an effect
//    where they say it is set (a repository variable the workflow does not pass does nothing; RC-5).
//  - README's configuration reference lists every secret, variable and ⚙ Settings field, with the defaults and ranges
//    loadConfig really applies.
//  - OPERATIONS.md explains every alert code the self-diagnosis can raise, and which of them open a GitHub issue.
//  - RECIPIENT-SAFETY.md's "Rule → code → test" table names files, functions and tests that exist and belong together.
//  - SECURITY.md's workflow permissions are the ones the workflows ask for.
//  - The published schedule and the dashboard describe the send-window waker, not the old "about 4 a day" scheduler (RC-6).
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {join,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadConfig,withDashboardSettings,DASHBOARD_SETTINGS} from '../../scripts/autopilot/run.mjs';
import {WAKER,scheduleText} from '../../scripts/autopilot/waker.mjs';
import {WARN_CODES} from '../../scripts/autopilot/notify.mjs';
import {PROSPECT_ACTIONS,SITE_ACTIONS} from '../../scripts/autopilot/owner-actions.mjs';
import {workflow} from './workflow-yaml.mjs';

const mem=new Map();
globalThis.localStorage??={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location??={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history??={replaceState(){}};
globalThis.document??={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const {FIELDS}=await import('../../public/autopilot-view.js');
const {TOKEN_URL}=await import('../../public/github-control.js');

const ROOT=fileURLToPath(new URL('../../',import.meta.url));
const read=p=>readFileSync(join(ROOT,p),'utf8');
const DOCS=['README.md','OPERATIONS.md','SECURITY.md','RECIPIENT-SAFETY.md','DIRECT-GSC-OUTREACH.md'];
const doc=Object.fromEntries(DOCS.map(d=>[d,read(d)]));
const WORKFLOWS=readdirSync(join(ROOT,'.github/workflows')).filter(f=>/\.ya?ml$/.test(f));
const yml=Object.fromEntries(WORKFLOWS.map(f=>[f,read(`.github/workflows/${f}`)]));
const allYml=Object.values(yml).join('\n');

/** Every file of the running system: the engine, the Pages Functions, the dashboard, the workflows and the Pages config. */
function files(dir,re){
  const out=[];
  for(const n of readdirSync(join(ROOT,dir))){const p=join(dir,n),s=statSync(join(ROOT,p));
    if(s.isDirectory()){if(!['node_modules','data','vendor','__pycache__'].includes(n))out.push(...files(p,re))}else if(re.test(n))out.push(p)}
  return out;
}
const CODE_FILES=[...files('scripts',/\.(mjs|py)$/),...files('functions',/\.js$/),...files('public',/\.js$/),...WORKFLOWS.map(f=>`.github/workflows/${f}`),'wrangler.toml'];
const code=Object.fromEntries(CODE_FILES.map(f=>[f,read(f)]));
const corpus=Object.values(code).join('\n');
const word=name=>new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`);
/** The code outside the workflows, and each workflow step's env with the script that runs in it. */
const ENGINE=Object.entries(code).filter(([f])=>!f.startsWith('.github/')).map(([,t])=>t).join('\n');
const STEP_ENV=WORKFLOWS.flatMap(f=>Object.values(workflow(f).jobs).flatMap(j=>(j.steps||[]).flatMap(s=>Object.entries(s.env||{}).map(([k,v])=>({k,v:String(v),run:String(s.run||'')})))));
/** Read by the code: the engine, the Pages Functions or the dashboard name it, or a workflow passes it to a step that reads it. */
const readsName=n=>word(n).test(ENGINE)||STEP_ENV.some(e=>new RegExp(`\\b(?:vars|secrets)\\.${n}\\b`).test(e.v)&&(e.run.includes(e.k)||word(e.k).test(ENGINE)));

/** One `## Heading` section of a document (up to the next one). */
function section(text,heading){
  const lines=text.split('\n'),i=lines.findIndex(l=>l.replace(/^#+\s*/,'').trim()===heading&&/^##\s/.test(l));
  assert.ok(i>=0,`section "## ${heading}" exists`);
  const end=lines.findIndex((l,j)=>j>i&&/^##\s/.test(l));
  return lines.slice(i+1,end<0?undefined:end).join('\n');
}
/** The body rows of every Markdown table in a text, as arrays of trimmed cells. */
function rows(text){
  return text.split('\n').filter(l=>/^\|/.test(l.trim())).map(l=>l.trim().replace(/^\||\|$/g,'').split('|').map(c=>c.trim()))
    .filter(c=>!c.every(x=>/^:?-{3,}:?$/.test(x)));
}
const ticks=s=>[...String(s).matchAll(/`([^`]+)`/g)].map(m=>m[1]);
const ENV=/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

// ---- README: the configuration reference ----
let CONFIG=[],documented=new Map();
/** The configuration reference's rows: {names, where, def, range, cells}. */
function loadReference(){
  CONFIG=rows(section(doc['README.md'],'Configuration reference')).slice(1).map(c=>({names:ticks(c[0]).filter(x=>ENV.test(x)),where:c[1].toLowerCase(),def:c[2],range:c[3]||'',cells:c}))
    .filter(r=>r.names.length);
  documented=new Map(CONFIG.flatMap(r=>r.names.map(n=>[n,r])));
}
const passed=(kind,name)=>new RegExp(`\\b${kind}\\.${name}\\b`).test(allYml);
const setting=name=>withDashboardSettings({LINKFORGE_SETTINGS:JSON.stringify({[name]:'probe-value'})})[name]==='probe-value';

test('README: every secret, variable and ⚙ Settings field is in the configuration reference',()=>{
  loadReference();
  assert.ok(CONFIG.length>=30,`the reference has its rows (${CONFIG.length})`);
  const inWorkflows=new Set([...allYml.matchAll(/\b(?:vars|secrets)\.([A-Z][A-Z0-9_]+)\b/g)].map(m=>m[1]));
  for(const n of inWorkflows)assert.ok(documented.has(n),`${n} (passed by a workflow) is documented`);
  for(const f of FIELDS)assert.ok(documented.has(f.name),`⚙ Settings field ${f.name} is documented`);
  for(const n of DASHBOARD_SETTINGS)assert.ok(documented.has(n),`setting ${n} is documented`);
});

test('README: each setting works where the reference says it is set, and the code reads it',()=>{
  loadReference();
  for(const r of CONFIG)for(const n of r.names){
    assert.ok(readsName(n),`${n} is read by the code, not only named in a workflow`);
    const w=r.where;
    if(/\bsecret\b/.test(w))assert.ok(passed('secrets',n),`${n}: documented as a secret, so a workflow must pass secrets.${n}`);
    if(/\bvariable\b/.test(w))assert.ok(passed('vars',n),`${n}: documented as a repository variable, so a workflow must pass vars.${n}`);
    if(/⚙ settings/.test(w)){
      assert.ok(setting(n),`${n}: documented as a ⚙ Settings value, so LINKFORGE_SETTINGS must carry it`);
      assert.ok(n==='EMAIL_VERIFICATION_ENABLED'||FIELDS.some(f=>f.name===n&&f.kind==='setting'),`${n} has its ⚙ Settings field`);
    }
    if(/wrangler\.toml/.test(w))assert.match(read('wrangler.toml'),new RegExp(`^${n}\\s*=`,'m'),`${n} is in wrangler.toml`);
    if(/\bfixed\b/.test(w)){
      assert.ok(!passed('vars',n)&&!passed('secrets',n)&&!setting(n),`${n} is documented as fixed: nothing passes it in production`);
    }
    assert.ok(/\bsecret\b|\bvariable\b|⚙ settings|wrangler\.toml|\bfixed\b|dry run/.test(w),`${n}: "${r.cells[1]}" says where it is set`);
  }
});

test('README: documented defaults and ranges are the ones loadConfig applies',()=>{
  loadReference();
  const cfg=env=>loadConfig(env,[]);
  const GET={OUTREACH_DAILY_LIMIT:c=>c.outreach.dailyLimit,FOLLOWUP_DAYS:c=>c.outreach.followupDays,FOLLOWUP_MAX_DAYS:c=>c.outreach.followupMaxDays,
    DATAFORSEO_DAILY_USD:c=>c.dfs.dailyUsd,DATAFORSEO_MONTHLY_USD:c=>c.dfs.monthlyUsd,WEBCLAW_MONTHLY_CREDITS:c=>c.webclaw.monthlyCredits,BRAVE_MONTHLY_REQUESTS:c=>c.brave.monthlyRequests,
    AUTOPILOT_NEIGHBOR_PAGES:c=>c.neighborPages,AUTOPILOT_LINKGAP_CALLS:c=>c.linkGapCalls,AUTOPILOT_SECOND_LOOK:c=>c.secondLook,AUTOPILOT_PREVERIFY:c=>c.preverifyMax,
    EXCHANGE_PER_SITE_MONTH:c=>c.exchange.perPartnerSiteMonth,FORM_QUEUE_DAILY:c=>c.forms.daily,HUNTER_DAILY_LIMIT:c=>c.verifier.hunterDailyLimit};
  for(const [n,get] of Object.entries(GET)){
    const r=documented.get(n);assert.ok(r,`${n} is documented`);
    const d=Number(String(r.def).match(/-?\d+(?:\.\d+)?/)?.[0]);
    assert.equal(d,get(cfg({})),`${n}: documented default "${r.def}"`);
    const m=String(r.range).match(/(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)/);
    if(m){assert.equal(get(cfg({[n]:'-1e9'})),Number(m[1]),`${n}: documented minimum`);assert.equal(get(cfg({[n]:'1e9'})),Number(m[2]),`${n}: documented maximum`)}
  }
  // Saving a Verifalia login is the opt-in: 25 checks a day, free credits only.
  assert.equal(Number(documented.get('EMAIL_VERIFY_DAILY_LIMIT').def.match(/\d+/)[0]),loadConfig({VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p'},[]).verifier.dailyLimit);
  // The cron backup's threshold lives in the workflow itself.
  const minHours=yml['autopilot.yml'].match(/vars\.AUTOPILOT_MIN_HOURS \|\| '(\d+)'/)?.[1];
  assert.equal(Number(documented.get('AUTOPILOT_MIN_HOURS').def.match(/\d+/)[0]),Number(minHours));
  // OUTREACH_HOLD is the brake, and the README says next to OUTREACH_MODE that ⚙ Settings override the variable.
  assert.match(documented.get('OUTREACH_MODE').cells.join(' '),/OUTREACH_HOLD/);
  assert.match(section(doc['README.md'],'Configuration reference'),/ignored once/i);
});

test('docs: every setting name they mention is read by the code, and every one they tell the owner to set has an effect',()=>{
  for(const [d,text] of Object.entries(doc)){
    for(const t of ticks(text)){const n=t.replace(/=.*$/,'').trim();if(!ENV.test(n))continue;
      assert.match(corpus,word(n),`${d}: ${n} is read somewhere in the code`)}
    // "Set `X`", "set repository variable `X`": the workflow passes it, or ⚙ Settings carries it. The one exception is a
    // variable of the standalone Python GSC script, which runs on the operator's own machine, never in a workflow.
    const local=n=>word(n).test(code['scripts/direct_gsc_opportunities.py'])&&!word(n).test(ENGINE.replace(code['scripts/direct_gsc_opportunities.py'],''));
    for(const m of text.matchAll(/\b[Ss]et(?:ting)?\s+(?:the\s+)?(?:optional\s+)?(?:repository\s+|GitHub\s+)?(?:variable\s+|secret\s+)?`([A-Z][A-Z0-9_]+)/g)){
      const n=m[1];assert.ok(passed('vars',n)||passed('secrets',n)||DASHBOARD_SETTINGS.includes(n)||local(n),`${d}: "${m[0]}" has an effect in production`)}
  }
});

// ---- OPERATIONS: every alert code ----
/** Codes diagnose() can raise, with the levels each can have (scripts/autopilot/health.mjs), plus the workflow's own. */
function alertCodes(){
  const out=new Map();
  for(const m of read('scripts/autopilot/health.mjs').matchAll(/\badd\(\s*([^,]+?)\s*,\s*(`[^`]*`|'[^']*')\s*,/g)){
    const levels=[...m[1].matchAll(/'(action|warn|info)'/g)].map(x=>x[1]);assert.ok(levels.length,`levels of ${m[2]}`);
    const c=m[2].slice(1,-1).replace(/\$\{[^}]+\}/g,'*'),set=out.get(c)||out.set(c,new Set()).get(c);for(const l of levels)set.add(l);
  }
  out.set('public_guard_failed',new Set(['action']));
  return out;
}
test('OPERATIONS: the alert table explains every code the self-diagnosis raises, and says which open a GitHub issue',()=>{
  const codes=alertCodes(),table=rows(section(doc['OPERATIONS.md'],'Alerts')).slice(1);
  assert.ok(codes.size>=30,'the extraction found the codes');
  assert.ok(String(yml['autopilot.yml']).includes("code:'public_guard_failed'"),'the workflow still raises public_guard_failed');
  // Template codes stand for several: `${k}_rejected` (DataForSEO, Gmail) and `stage_${name}` (any failed stage).
  const EXPAND={'*_rejected':['dataforseo_rejected','gmail_rejected'],'stage_*':['stage_<name>']};
  const expected=new Map();for(const [c,l] of codes)for(const x of EXPAND[c]||[c]){assert.ok(EXPAND[c]||!c.includes('*'),`a new template code ${c} needs its expansion here`);expected.set(x,l)}
  const seen=new Map(table.map(c=>[ticks(c[0])[0],c]));
  for(const [c,levels] of expected){
    const r=seen.get(c);assert.ok(r,`${c} is in the OPERATIONS alert table`);
    for(const l of levels)assert.match(r[1].toLowerCase(),new RegExp(`\\b${l}\\b`),`${c}: level ${l} is listed`);
    const issue=r[4]?.toLowerCase()||'';
    const want=WARN_CODES.has(c)||c==='exchange_owed'?'yes':levels.has('action')?(levels.size>1?'only as an action':'yes'):'no';
    assert.equal(issue.replace(/[.*]/g,'').trim(),want,`${c}: GitHub issue column`);
    assert.ok(r[2]&&r[3],`${c}: meaning and owner action are filled in`);
  }
  for(const c of seen.keys())assert.ok(expected.has(c),`the table lists ${c}, which nothing raises any more`);
});

// ---- RECIPIENT-SAFETY: Rule → code → test ----
test('RECIPIENT-SAFETY: every row of the Rule → code → test table names code and tests that exist and belong together',()=>{
  const table=rows(section(doc['RECIPIENT-SAFETY.md'],'Rule → code → test')).slice(1);
  assert.ok(table.length>=15,`the table covers the rules (${table.length} rows)`);
  const all=table.map(c=>c.join(' ')).join('\n').toLowerCase();
  for(const k of ['first-party','24 h','catch-all','suppress','90 days','duplicate','contact form','paused','never contact','stop','paid','counts only','opt-out'])
    assert.ok(all.includes(k),`a row covers "${k}"`);
  for(const [rule,where,tests] of table){
    const items=ticks(where),paths=items.filter(x=>/\.(mjs|js|yml|py)$/.test(x)),fns=items.filter(x=>/^[\w$]+\(\)$/.test(x)).map(x=>x.slice(0,-2)),steps=items.filter(x=>/^".+"$/.test(x)).map(x=>x.slice(1,-1));
    assert.ok(paths.length,`"${rule}": names its code`);
    for(const p of paths)assert.ok(existsSync(join(ROOT,p)),`"${rule}": ${p} exists`);
    const src=paths.map(p=>read(p)).join('\n');
    for(const f of fns)assert.match(src,new RegExp(`(?:function\\*?\\s+|class\\s+|(?:const|let|var)\\s+|^\\s*(?:async\\s+)?|[,{;]\\s*)${f.replace('$','\\$')}\\s*(?:=|\\()`,'m'),`"${rule}": ${f}() is defined in ${paths.join(', ')}`);
    for(const s of steps)assert.ok(src.includes(s),`"${rule}": step "${s}" exists`);
    const ts=ticks(tests).filter(x=>/\.test\.mjs$/.test(x));assert.ok(ts.length,`"${rule}": names a test`);
    for(const t of ts){const p=t.includes('/')?t:`tests/autopilot/${t}`;assert.ok(existsSync(join(ROOT,p)),`"${rule}": ${p} exists`);
      const body=read(p);assert.ok([...paths.map(x=>basename(x)),...fns].some(x=>body.includes(x)),`"${rule}": ${t} exercises ${[...paths.map(x=>basename(x)),...fns].join(' / ')}`)}
  }
  assert.doesNotMatch(doc['RECIPIENT-SAFETY.md'],/^# Recipient safety repair/m,'retitled');
  assert.doesNotMatch(doc['RECIPIENT-SAFETY.md'],/not enabled by this repair|Keep the separate workflow safety hold|PR #25/,'no pre-launch steps');
  for(const k of ['owner_skipped','paused','robots.txt','parent','subdomain'])assert.ok(doc['RECIPIENT-SAFETY.md'].includes(k),`RECIPIENT-SAFETY covers ${k}`);
});

// ---- SECURITY: workflow permissions as the workflows ask for them ----
test('SECURITY: the workflow permissions table is exactly what each workflow job asks for; the control token is described as created',()=>{
  const table=rows(section(doc['SECURITY.md'],'Workflow permissions')).slice(1);
  const want=new Map();
  for(const f of WORKFLOWS){const w=workflow(f);for(const [j,job] of Object.entries(w.jobs))want.set(`${f}#${j}`,job.permissions||w.permissions||{})}
  const got=new Map(table.map(c=>{const [f,j]=ticks(c[0]);return [`${f}#${j}`,Object.fromEntries(ticks(c[1]).map(x=>x.split(':').map(y=>y.trim())))]}));
  for(const [k,perm] of want)assert.deepEqual(got.get(k),Object.fromEntries(Object.entries(perm).map(([a,b])=>[a,String(b)])),`${k} permissions`);
  for(const k of got.keys())assert.ok(want.has(k),`${k} is a real workflow job`);
  const u=new URL(TOKEN_URL);
  assert.ok(doc['SECURITY.md'].includes(`${u.searchParams.get('expires_in')} days`),'the token expiry the dashboard asks for');
  assert.equal(u.searchParams.get('actions'),'write');assert.equal(u.searchParams.get('secrets'),'write');
  assert.match(doc['SECURITY.md'],/Actions[^.\n]*Secrets[^.\n]*read (?:and|&) write/i);
  for(const n of ['LINKFORGE_OWNER_PENDING_1','LINKFORGE_SETTINGS','LINKFORGE_VAULT_RESET_AT','id-token: write','PBKDF2','210,000','AES-256-GCM'])assert.ok(doc['SECURITY.md'].includes(n),`SECURITY mentions ${n}`);
});

// ---- RC-6: the schedule as it really runs ----
test('RC-6: the published schedule describes the send-window waker, built from its own numbers and the cron backup',()=>{
  const text=scheduleText(),cron=workflow('autopilot.yml').on.schedule.length;
  assert.match(text,/waker/i);
  assert.ok(text.includes(`${WAKER.minGapHours} h`)&&text.includes(`${WAKER.keepaliveHours} h`)&&text.includes(`${WAKER.windowGapMinutes} min`),text);
  assert.ok(text.includes(WAKER.sundayHours.join(', ')),'Sunday verification slots');
  assert.ok(text.includes(`${cron} slots an hour`),`cron backup: ${cron} slots an hour`);
  assert.match(text,/business hours/);
  assert.match(read('scripts/autopilot/run.mjs'),/schedule:scheduleText\(\)/,'the summary publishes it');
  for(const f of ['scripts/autopilot/run.mjs','public/autopilot-view.js','.github/workflows/autopilot.yml','README.md','OPERATIONS.md'])
    assert.doesNotMatch(read(f),/twice a day|about 4 (?:cycles )?a day|Hourly check starts a cycle/i,`${f} no longer describes the old scheduler`);
  assert.doesNotMatch(read('public/autopilot-view.js'),/function nextRun\b/,'the dead nextRun() is gone');
  assert.doesNotMatch(yml['autopilot.yml'],/Verification is disabled until/,'the verification comment matches verifierDefaults');
});

// ---- README: the dashboard, the modules and the links ----
test('README: names the sidebar, every one-tap action and every engine module; links resolve; no hard-coded test count',()=>{
  const r=doc['README.md'],html=read('public/index.html');
  for(const m of html.matchAll(/data-view="autopilot" data-tab="[a-z]+"><span[^>]*>[^<]*<\/span>\s*([^<]+?)\s*</g))
    assert.ok(r.includes(m[1].replace('&amp;','&')),`sidebar entry "${m[1]}"`);
  for(const a of [...PROSPECT_ACTIONS,...SITE_ACTIONS])assert.ok(r.includes('`'+a+'`'),`one-tap action ${a}`);
  for(const f of readdirSync(join(ROOT,'scripts/autopilot')).filter(f=>f.endsWith('.mjs')))assert.ok(r.includes('`'+f.replace(/\.mjs$/,'')+'`')||r.includes(f),`module ${f}`);
  assert.doesNotMatch(r,/\b\d{3,}\s+tests\b/,'no hard-coded test count');
  // public/index.html links to README#one-cloudflare-deployment.
  assert.ok(html.includes('#one-cloudflare-deployment'));assert.match(r,/^## One Cloudflare deployment$/m);
  for(const gone of ['DEPLOYMENT.md','CLOUDFLARE-PAGES.md']){assert.ok(!existsSync(join(ROOT,gone)),`${gone} was folded into the README`);
    for(const [d,t] of Object.entries(doc))assert.ok(!t.includes(gone),`${d} no longer links to ${gone}`)}
  // Every repository path the documents name exists.
  for(const [d,t] of Object.entries(doc))for(const x of ticks(t)){
    const p=x.replace(/[#:].*$/,'');
    if(/^(?:scripts|functions|tests|public|\.github)\/[\w./[\]-]+\.\w+$/.test(p)&&!p.includes('*'))assert.ok(existsSync(join(ROOT,p)),`${d}: ${p} exists`);
    if(/^[A-Z-]+\.md$/.test(p))assert.ok(existsSync(join(ROOT,p)),`${d}: ${p} exists`);
  }
});

// ---- R4X-10, R4R1-E2E-4: when an answer goes out by itself, as loadConfig's defaults decide ----
test('RECIPIENT-SAFETY and README: every statement of when an answer goes out automatically names EXCHANGE_REPLIES, whose default sends',()=>{
  const cfg=loadConfig({},[]);assert.equal(cfg.outreach.replyMode,'draft');assert.equal(cfg.exchange.replies,'send');
  const rs=doc['RECIPIENT-SAFETY.md'],readme=read('README.md');
  // A sentence that says REPLY_MODE=send lets an answer go out automatically also says what EXCHANGE_REPLIES (default send) does.
  const said=rs.split(/(?<=[.!?])\s+/).filter(s=>/REPLY_MODE=send/.test(s)&&/automatic/i.test(s));
  assert.ok(said.length>=2,'the policy says when answers go out automatically');
  for(const s of said)assert.match(s,/EXCHANGE_REPLIES/,s.slice(0,200));
  assert.doesNotMatch(rs,/Paid-placement offers \([^)]*\) get no draft, only the owner flag/,'the first fee request is answered under EXCHANGE_REPLIES');
  assert.match(rs,/`REPLY_MODE=off` writes and sends no answer at all, the `EXCHANGE_REPLIES` ones included/);
  assert.doesNotMatch(readme,/Paid offers always go to the owner\./);assert.match(readme,/first fee request in a conversation gets the owner's standing no-fee 3-way answer \(`EXCHANGE_REPLIES=send`, the default: it goes out by itself under the automatic-answer gates while proactive exchange offers are on, `LINK_EXCHANGE=abc`, opt-in; with `LINK_EXCHANGE=abc_replies`, the default, it is a Gmail draft for you to review/);
  // Automatic answers keep the send window (RECIPIENT-SAFETY says every rule holds for them alike).
  assert.match(rs,/Automatic answers keep the same hours/);
});

// ---- 3-way exchange scope: answers only by default (2026-12-07), proactive offers with abc. The docs say what the code does ----
test('RECIPIENT-SAFETY and README: answers only by default with drafts, proactive offers (abc) within the caps, and offers already made are honoured',async()=>{
  const {exchangeScope}=await import('../../scripts/autopilot/outreach.mjs');
  // The production config sets the scope "replies" unless the owner opts in with abc.
  assert.equal(exchangeScope({exchange:loadConfig({},[]).exchange}),'replies');
  assert.equal(exchangeScope({exchange:loadConfig({LINK_EXCHANGE:'abc'},[]).exchange}),'pitches');
  assert.equal(exchangeScope({exchange:loadConfig({LINK_EXCHANGE:'abc_replies'},[]).exchange}),'replies');
  const rs=doc['RECIPIENT-SAFETY.md'],readme=read('README.md');
  assert.match(rs,/\*\*Answers only is the default again\*\*/);
  assert.match(rs,/count \*excessive\* link exchanges .* as a link scheme, which is why every offer is capped per partner site and page/);
  assert.match(rs,/\*\*Answers only: no proactive exchange offers\*\* \(`LINK_EXCHANGE=abc_replies`, the default/);
  assert.match(rs,/No first pitch, contact-form message or follow-up offers or restates a return link/);
  assert.match(rs,/only ever Gmail drafts for the owner to review, never sent automatically: `EXCHANGE_REPLIES=send` acts as `draft`/);
  assert.match(rs,/Offers already made stay on record and are tracked, verified and honoured/);
  // Every sentence that still says an exchange answer goes out by itself names the scope it needs.
  for(const s of rs.split(/(?<=[.!?])\s+/).filter(s=>/EXCHANGE_REPLIES=send/.test(s)&&/(?:go(?:es)? out|sent) (?:by itself|automatically)/i.test(s)))
    assert.match(s,/scope `pitches`|acts as `draft`/,s.slice(0,200));
  const row=r=>section(readme,'Configuration reference').split('\n').find(l=>l.startsWith(`| \`${r}\``))||'';
  assert.match(row('LINK_EXCHANGE'),/\| `abc_replies` \| `abc_replies`, `abc`, `off` \|/);
  assert.match(row('LINK_EXCHANGE'),/first pitches, contact-form messages, follow-ups and answers may offer a return link/);
  assert.match(row('LINK_EXCHANGE'),/`abc_replies` \(the default, exchange scope `replies`\)/);
  assert.match(row('LINK_EXCHANGE'),/first pitches, contact-form messages and follow-ups never offer one/);
  assert.match(row('LINK_EXCHANGE'),/The legacy value `abc_pitches` reads as `abc`/);
  assert.match(row('EXCHANGE_REPLIES'),/with `LINK_EXCHANGE=abc_replies` \(the default\), `send` and `draft` both save them in Gmail Drafts/);
  assert.match(row('EXCHANGE_REPLIES'),/`send` lets them go out by themselves under every automatic-answer gate while proactive offers are on/);
  assert.doesNotMatch(readme+rs,/abc_pitches` is the explicit opt-in|Value first: no proactive exchange offers/);
  // The values the docs name are the values the engine reads.
  assert.equal(loadConfig({LINK_EXCHANGE:'abc_pitches'},[]).exchange.scope,'pitches');
  assert.equal(loadConfig({LINK_EXCHANGE:'off'},[]).exchange.mode,'off');
});

// ---- Webclaw (W1INT-3, W1PRI-2, W1SPE-1): the spend promises say exactly when they hold ----
test('Webclaw: every promise about purchased credit packs says it holds only while the plan balance can be read',()=>{
  for(const d of ['README.md','OPERATIONS.md','SECURITY.md']){
    const hits=doc[d].split('\n').filter(l=>/purchased (credit )?packs/i.test(l));
    for(const l of hits)assert.match(l,/balance can be read|reports (the|its) balance|while (Webclaw|the plan('s)? balance)/i,`${d}: ${l.slice(0,160)}`);
  }
  assert.ok(doc['README.md'].split('\n').some(l=>/purchased/.test(l)&&/WEBCLAW_API_KEY/.test(l)),'the README Sources row still states the rule');
});
test('Webclaw: SECURITY says what a new vault key does to the monthly counts, and that the Webclaw and Brave counts carry over',()=>{
  const bullet=doc['SECURITY.md'].split('\n').find(l=>l.startsWith('- **What a stolen token can do**'));
  assert.match(bullet,/DataForSEO (cost )?ledger/i);assert.match(bullet,/published summary/i);assert.match(bullet,/WEBCLAW_MONTHLY_CREDITS/);
  assert.match(doc['OPERATIONS.md'],/only while every cycle is published|a cycle whose results are not published/i,'OPERATIONS says what an unpublished cycle does to the Webclaw count');
  // W2PRI-1 + W2SPE-1: the token can cancel a run so it never publishes; the next cycle counts it from GitHub's run records.
  assert.match(bullet,/cancel a run after its searches/i);assert.match(bullet,/unpublished\.mjs/);assert.match(bullet,/at most one day's share/);
  assert.match(doc['OPERATIONS.md'],/■ Stop or a cancel during a live cycle/);
  // W2API-1: the cap holds over any 31 days, so over any billing month.
  assert.match(doc['OPERATIONS.md'],/any 31 days in a row/);assert.match(doc['README.md'],/any 31 days in a row/);
});

test('SPEND-1/SPEND-2: SECURITY.md and OPERATIONS.md say what a dry run sends to Webclaw (the balance read only, never a search)',()=>{
  const sec=readFileSync(join(ROOT,'SECURITY.md'),'utf8'),ops=readFileSync(join(ROOT,'OPERATIONS.md'),'utf8'),run=readFileSync(join(ROOT,'scripts/autopilot/run.mjs'),'utf8');
  assert.match(run,/cfg\.dryRun\?\{maxSearches:0\}/,'the code: a dry run builds Webclaw with no search allowed');
  for(const [name,d] of [['SECURITY.md',sec],['OPERATIONS.md',ops]]){
    assert.match(d,/dry run never searches with Webclaw/i,`${name} says a dry run never searches with Webclaw`);
    assert.match(d,/free balance read/i,`${name} says the dry run's key check is the free balance read`);
    assert.doesNotMatch(d,/at most 2 real searches|dry run never calls Webclaw/i,`${name} has no stale dry-run wording`);
  }
});

// ---- v8 CC-7 / GA-9, CC-1: the connection steps and the progressive crawl, as the engine does them ----
test('docs: Search Console, Bing and Analytics connection steps, what stays private, and the progressive crawl, with the engine\'s numbers',async()=>{
  const ops=section(doc['OPERATIONS.md'],'Connect Search Console, Bing and Google Analytics'),readme=read('README.md'),sec=doc['SECURITY.md'];
  for(const s of ['Google Search Console API','Google Analytics Data API','Google Analytics Admin API','no project roles','Add key → JSON','Users and permissions','Restricted','Viewer','No Revenue Metrics','Outbound clicks','Import','API access → API key → Generate'])
    assert.ok(ops.includes(s),`OPERATIONS connection steps name "${s}"`);
  for(const c of ['gsc_rejected','gsc_api_disabled','gsc_no_access','bing_site_missing'])assert.ok(ops.includes('`'+c+'`'),c);
  const {GOOGLE_SCOPES}=await import('../../scripts/autopilot/google.mjs');
  assert.ok(Object.values(GOOGLE_SCOPES).every(s=>/\.readonly$/.test(s)),'the docs promise read-only scopes; the engine asks for read-only scopes only');
  const row=r=>section(readme,'Configuration reference').split('\n').find(l=>l.startsWith(`| \`${r}\``))||'';
  assert.match(row('GSC_SERVICE_ACCOUNT_JSON'),/Users and permissions/);assert.match(row('GSC_SERVICE_ACCOUNT_JSON'),/done only once Google accepts the key/);
  assert.match(row('BING_WEBMASTER_API_KEY'),/Import from Google Search Console/);
  assert.match(sec,/`client_email`, its key and the OAuth token are never published or logged/);assert.match(sec,/revenue[^.]*stay in the vault/i);
  const {CRAWL_BUDGET}=await import('../../scripts/autopilot/crawl.mjs');
  const crawl=readme.split('\n').find(l=>l.startsWith('| `crawl` |'));
  assert.ok(crawl.includes(`${CRAWL_BUDGET.min} to ${CRAWL_BUDGET.max} pages per site`)&&crawl.includes(`at most ${CRAWL_BUDGET.cycleCap.toLocaleString('en-US')} in all`),crawl);
  assert.match(crawl,/every 14 days \(7 when its sitemap gives no lastmod\)/);assert.doesNotMatch(readme,/up to 300 pages each/);
});

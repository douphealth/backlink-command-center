// DASH-4: the setup checklist the summary publishes (summary.setup) is shown at the top of Settings, each missing row with
// what it unlocks and a "Set up" that focuses its field; a required row that is missing is a to-do; stages skipped because
// something is not connected read "Not set up" (not a red hold); Indexation says what Search Console and Bing would add.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const {setupChecklist,loadConfig}=await import('../../scripts/autopilot/run.mjs');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag st-${escapeHTML(s)}">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};
// The live configuration of 2026-12-01: 7 of 13 done, the 6 left optional (Webclaw and Brave both offered while neither key is saved).
const cfg=loadConfig({LINKFORGE_DATA_KEY:'k'.repeat(32),DATAFORSEO_LOGIN:'a',DATAFORSEO_PASSWORD:'b',GMAIL_ADDRESS:'me@owned.example',GMAIL_APP_PASSWORD:'x'.repeat(16),SENDER_NAME:'Alex',
  VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p',OUTREACH_MODE:'send',LINKFORGE_AI_ENDPOINT:'https://backlink-command-center.pages.dev/api/ai/v1',
  ACTIONS_ID_TOKEN_REQUEST_URL:'https://token.actions.invalid/x',ACTIONS_ID_TOKEN_REQUEST_TOKEN:'not-a-token'},[]); // config only: nothing is fetched
const live={setup:setupChecklist(cfg),capabilities:{ai_writer:'cloudflare',outreach_mode:'send'},stages:{index_monitor:{ok:null,skipped:'Search Console not connected (GSC_SERVICE_ACCOUNT_JSON)'},
  search_performance:{ok:null,skipped:'Search Console not connected'},bing_submit:{ok:null,skipped:'Bing Webmaster API key not set (BING_WEBMASTER_API_KEY)'},outreach:{ok:null,skipped:'OUTREACH_MODE=off'},crawl:{ok:true}},attention:[],funnel:{},outreach:{}};

test('each setup row maps to the field that sets it up; the vault key to the unlock; the free AI writer says which one is active',()=>{
  const rows=view.setupRows(live);
  assert.equal(rows.length,13);
  const by=Object.fromEntries(rows.map(r=>[r.label,r]));
  assert.equal(by['Private vault key'].ap,'unlock');
  assert.equal(by['DataForSEO API'].field,'DATAFORSEO_LOGIN');assert.equal(by['Gmail app password'].field,'GMAIL_ADDRESS');
  assert.equal(by['Hands-free sending'].field,'OUTREACH_MODE');assert.equal(by['Mailbox verifier (needed to send)'].field,'VERIFALIA_USERNAME');
  assert.equal(by['Free AI pitch writer'].field,'GROQ_API_KEY');assert.equal(by['Free AI pitch writer'].note,'Cloudflare Workers AI (free) active');
  for(const r of rows)if(!r.ap)assert.ok(view.FIELDS.some(f=>f.name===r.field),`${r.label}: ${r.field}`);
  assert.deepEqual(rows.filter(r=>!r.done).map(r=>r.field),['SENDER_POSTAL_ADDRESS','ANTHROPIC_API_KEY','GSC_SERVICE_ACCOUNT_JSON','WEBCLAW_API_KEY','BRAVE_SEARCH_API_KEY','BING_WEBMASTER_API_KEY']);
});

test('Settings opens with the checklist: done, needed or optional, what each unlocks, and Set up on each missing one',()=>{
  const html=view.setupPanel(live,h);
  assert.match(html,/7 of 13 done · 6 optional left/);
  assert.match(html,/Search Console[\s\S]*?Real index status of every important page[\s\S]*?data-ap="open-connect" data-field="GSC_SERVICE_ACCOUNT_JSON"/);
  assert.match(html,/Bing Webmaster API[\s\S]*?data-field="BING_WEBMASTER_API_KEY"/);
  assert.match(html,/Cloudflare Workers AI \(free\) active/);
  assert.equal((html.match(/Set up →/g)||[]).length,6,'one per missing row');
  assert.equal(view.setupPanel({},h),'','an older summary without the checklist shows nothing');
  const missing=view.setupPanel({...live,setup:live.setup.map(r=>r.key==='SENDER_NAME'?{...r,done:false}:r)},h);
  assert.match(missing,/1 needed/);assert.match(missing,/Sender name[\s\S]*?Needed/);
});

test('with a Webclaw key saved and no Brave key, the Brave row is hidden: Brave stays the last fallback, not a to-do',()=>{
  const rows=view.setupRows({...live,setup:setupChecklist({...cfg,webclaw:{...cfg.webclaw,apiKey:'wc_live_abcdefghij'}})});
  assert.equal(rows.length,12);assert.ok(!rows.some(r=>/BRAVE/.test(r.key)));
  assert.equal(rows.find(r=>r.key==='WEBCLAW_API_KEY').done,true);assert.equal(rows.find(r=>r.key==='WEBCLAW_API_KEY').field,'WEBCLAW_API_KEY');
  assert.match(view.setupPanel({...live,setup:setupChecklist({...cfg,webclaw:{...cfg.webclaw,apiKey:'wc_live_abcdefghij'}})},h),/8 of 12 done · 4 optional left/);
  const both=view.setupRows({...live,setup:setupChecklist({...cfg,webclaw:{...cfg.webclaw,apiKey:'wc_live_abcdefghij'},brave:{...cfg.brave,apiKey:'brave-key-1234'}})});
  assert.equal(both.length,13,'a saved Brave key keeps its row');assert.equal(both.find(r=>r.key==='BRAVE_SEARCH_API_KEY').done,true);
  for(const r of setupChecklist(cfg))assert.doesNotMatch(r.unlocks,/webclaw\.io/i,'published setup text names no host');
});

test('the Settings form refuses a Webclaw key that cannot be right; other keys are not checked',()=>{
  const msg=view.apiKeyProblem('WEBCLAW_API_KEY','wc_abc def');assert.ok(msg);assert.match(msg,/Nothing was saved/);
  assert.equal(view.apiKeyProblem('WEBCLAW_API_KEY','Bearer wc_abcdefghij12'),'','a pasted Bearer prefix is allowed');
  assert.equal(view.apiKeyProblem('WEBCLAW_API_KEY',' wc_live_abcdefghij '),'','surrounding spaces are trimmed');
  assert.equal(view.apiKeyProblem('WEBCLAW_API_KEY','wc-other-prefix-123'),'','no prefix check');
  assert.ok(view.apiKeyProblem('WEBCLAW_API_KEY','short'));assert.ok(view.apiKeyProblem('WEBCLAW_API_KEY','x'.repeat(513)));
  assert.equal(view.apiKeyProblem('BRAVE_SEARCH_API_KEY','a b'),'');assert.equal(view.apiKeyProblem('ANTHROPIC_API_KEY','short'),'');
  const f=view.FIELDS.find(x=>x.name==='WEBCLAW_API_KEY');
  assert.equal(f.kind,'secret');assert.equal(f.type,'password');assert.equal(f.link,'https://webclaw.io/dashboard');
  assert.ok(view.FIELDS.findIndex(x=>x.name==='WEBCLAW_API_KEY')<view.FIELDS.findIndex(x=>x.name==='BRAVE_SEARCH_API_KEY'),'listed before Brave');
});

test('a required setup row that is missing is a to-do with the field to fill; optional ones are not',()=>{
  assert.ok(!view.todoItems(live).items.some(x=>x.key.startsWith('setup:')),'nothing required is missing');
  const s={...live,setup:live.setup.map(r=>r.key==='SENDER_NAME'||r.key==='LINKFORGE_DATA_KEY'?{...r,done:false}:r)};
  const t=view.todoItems(s);
  const name=t.items.find(x=>x.key==='setup:SENDER_NAME');
  assert.ok(name);assert.equal(name.kind,'settings');assert.deepEqual(name.actions[0],{type:'ap',ap:'open-connect',label:'Open Settings',field:'SENDER_NAME'});
  assert.match(name.detail,/Signs every pitch with your real name/);
  const vault=t.items.find(x=>x.key==='setup:LINKFORGE_DATA_KEY');assert.equal(vault.actions[0].ap,'unlock');
  assert.equal(t.count,2);
});

test('stages skipped because something is not connected read "Not set up"; Indexation says what connecting adds',()=>{
  const html=view.engineRoom(live,h,{now:Date.now()});
  const row=name=>{const i=html.indexOf(`<strong>${name}</strong>`),j=html.indexOf('<div class="site-row">',i);return html.slice(i,j<0?undefined:j)};
  assert.match(row('index monitor'),/Not set up/);assert.doesNotMatch(row('index monitor'),/st-hold/);
  assert.match(row('bing submit'),/Not set up/);
  assert.match(row('outreach'),/st-hold/,'a deliberate hold stays a hold');
  const ix=view.indexSetupLine(live,h);
  assert.match(ix,/Not connected: <b>Search Console<\/b>/);assert.match(ix,/data-field="GSC_SERVICE_ACCOUNT_JSON"/);assert.match(ix,/data-field="BING_WEBMASTER_API_KEY"/);
  assert.equal(view.indexSetupLine({setup:live.setup.map(r=>({...r,done:true}))},h),'','nothing to say once both are connected');
});

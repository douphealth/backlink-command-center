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
// The live configuration of 2026-12-01: 7 of 13 done (Webclaw and Brave both offered while neither key is saved). Since the Dec 2026
// audit the postal address is needed while sending is automatic (CAN-SPAM; run.mjs postalAddressMissing): 1 needed, 5 optional.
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
  assert.match(html,/7 of 13 done · 1 needed · 5 optional left/);
  assert.match(html,/Postal address in the email footer[\s\S]*?Required for automatic sending[\s\S]*?Needed/);
  assert.match(html,/Search Console[\s\S]*?Real index status of every important page[\s\S]*?data-ap="open-connect" data-field="GSC_SERVICE_ACCOUNT_JSON"/);
  assert.match(html,/Bing Webmaster API[\s\S]*?data-field="BING_WEBMASTER_API_KEY"/);
  assert.match(html,/Cloudflare Workers AI \(free\) active/);
  assert.equal((html.match(/Set up →/g)||[]).length,6,'one per missing row');
  assert.equal(view.setupPanel({},h),'','an older summary without the checklist shows nothing');
  const missing=view.setupPanel({...live,setup:live.setup.map(r=>r.key==='SENDER_NAME'?{...r,done:false}:r)},h);
  assert.match(missing,/2 needed/);assert.match(missing,/Sender name[\s\S]*?Needed/);
});

test('with a Webclaw key saved and no Brave key, the Brave row is hidden: Brave stays the last fallback, not a to-do',()=>{
  const rows=view.setupRows({...live,setup:setupChecklist({...cfg,webclaw:{...cfg.webclaw,apiKey:'wc_live_abcdefghij'}})});
  assert.equal(rows.length,12);assert.ok(!rows.some(r=>/BRAVE/.test(r.key)));
  assert.equal(rows.find(r=>r.key==='WEBCLAW_API_KEY').done,true);assert.equal(rows.find(r=>r.key==='WEBCLAW_API_KEY').field,'WEBCLAW_API_KEY');
  assert.match(view.setupPanel({...live,setup:setupChecklist({...cfg,webclaw:{...cfg.webclaw,apiKey:'wc_live_abcdefghij'}})},h),/8 of 12 done · 1 needed · 3 optional left/);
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
  assert.deepEqual(view.todoItems(live).items.filter(x=>x.key.startsWith('setup:')).map(x=>x.key),['setup:SENDER_POSTAL_ADDRESS'],'automatic sending needs the postal address');
  const drafts=setupChecklist(loadConfig({LINKFORGE_DATA_KEY:'k'.repeat(32),SENDER_NAME:'Alex',OUTREACH_MODE:'draft'},[]));
  assert.equal(drafts.find(r=>r.key==='SENDER_POSTAL_ADDRESS').required,false,'drafts (sent by hand) do not need it');
  const s={...live,setup:live.setup.map(r=>r.key==='SENDER_NAME'||r.key==='LINKFORGE_DATA_KEY'?{...r,done:false}:r)};
  const t=view.todoItems(s);
  const name=t.items.find(x=>x.key==='setup:SENDER_NAME');
  assert.ok(name);assert.equal(name.kind,'settings');assert.deepEqual(name.actions[0],{type:'ap',ap:'open-connect',label:'Open Settings',field:'SENDER_NAME'});
  assert.match(name.detail,/Signs every pitch with your real name/);
  const vault=t.items.find(x=>x.key==='setup:LINKFORGE_DATA_KEY');assert.equal(vault.actions[0].ap,'unlock');
  assert.equal(t.count,3);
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

// ---- Webclaw review round 1 ----
test('W1PRI-1: the Webclaw field refuses a vault key or a GitHub token; no secret field accepts this device\'s vault key or control token',()=>{
  const vaultKey='0123456789abcdef0123456789abcdef0123456789abcdef',token='github_pat_11ABCDEFG0123456789_abcdefghijklmnop';
  for(const v of [vaultKey,vaultKey.toUpperCase(),token,'ghp_abcdefghijklmnopqrstuvwxyz0123456789','gho_abcdefghijklmnopqrst',`Bearer ${vaultKey}`])
    assert.match(view.apiKeyProblem('WEBCLAW_API_KEY',v),/vault key or a GitHub token, not a Webclaw key\. Nothing was saved\./,v.slice(0,10));
  assert.equal(view.apiKeyProblem('WEBCLAW_API_KEY','wc_live_abcdefghij'),'');
  const field=n=>view.FIELDS.find(f=>f.name===n),ctx={vaultKey:'my-own-vault-key-123',token:'my-own-control-token-abc'};
  for(const n of ['WEBCLAW_API_KEY','BRAVE_SEARCH_API_KEY','HUNTER_API_KEY','DATAFORSEO_PASSWORD','BING_WEBMASTER_API_KEY'])for(const v of [ctx.vaultKey,` ${ctx.token} `,`Bearer ${ctx.vaultKey}`]){
    const m=view.secretProblem(field(n),v,ctx);assert.match(m,/Nothing was saved/,`${n}: ${v}`);assert.ok(!m.includes(ctx.vaultKey)&&!m.includes(ctx.token),'the message never repeats the value')}
  assert.equal(view.secretProblem(field('BRAVE_SEARCH_API_KEY'),'brave-key-1234',ctx),'');
  assert.equal(view.secretProblem(field('SENDER_NAME'),ctx.vaultKey,ctx),'','settings are not secrets');
  assert.equal(view.secretProblem(field('HUNTER_API_KEY'),'x'.repeat(12),{vaultKey:'',token:''}),'','nothing saved on this device: nothing to compare');
});

test('W1INT-2: a Webclaw key the last run found unusable marks its field "rejected" until it is saved again',()=>{
  const at='2026-12-02T10:00:00Z',s=b=>({generated_at:at,spend:{webclaw:{credits_this_month:10,monthly_cap:4000,...(b?{blocked:b}:{})}},capabilities:{connections:{dataforseo:{status:'connected'}}}});
  for(const b of ['rejected','not_allowed','not_a_key']){const r=view.rejectedLogins(s(b),{});assert.ok(r.fields.has('WEBCLAW_API_KEY'),b);assert.match(r.items.map(x=>x.join(' ')).join(' '),/Webclaw/)}
  for(const b of [null,'no_credits','rate_limited','refused'])assert.ok(!view.rejectedLogins(s(b),{}).fields.has('WEBCLAW_API_KEY'),String(b));
  assert.ok(!view.rejectedLogins(s('rejected'),{WEBCLAW_API_KEY:'2026-12-02T11:00:00Z'}).fields.has('WEBCLAW_API_KEY'),'saved again after that run: wait for the next one');
  const d=view.rejectedLogins({generated_at:at,capabilities:{connections:{dataforseo:{status:'rejected',error:'login refused'}}}},{});
  assert.ok(d.fields.has('DATAFORSEO_LOGIN')&&d.fields.has('DATAFORSEO_PASSWORD'),'DataForSEO as before');
  const html=view.settingsField(view.FIELDS.find(f=>f.name==='WEBCLAW_API_KEY'),{done:true,bad:true},h);assert.match(html,/rejected/);
});

test('W1INT-1 + W1API-2: the engine room names why Webclaw cannot search and says when the plan balance was not read',()=>{
  const er=w=>view.engineRoom({...live,spend:{today_usd:0,month_usd:0,daily_cap_usd:1,monthly_cap_usd:10,webclaw:{credits_this_month:4000,monthly_cap:4000,credits_per_search:10,...w}}},h,{now:Date.now()});
  assert.match(er({paused:'monthly_cap',plan_credits_left:900}),/Webclaw: 4,000 of 4,000 credits this month[^<]*paused: monthly budget used up/);
  assert.match(er({paused:'plan_credits',plan_credits_left:0}),/paused: no plan credits left \(purchased packs are never spent\)/);
  assert.match(er({paused:'rate_limited',balance_read:false}),/paused: waiting out a rate limit/);
  assert.match(er({balance_read:false}),/plan balance not readable: purchased packs are not excluded/);
  assert.match(er({blocked:'not_a_key'}),/stopped this cycle: the saved value is not a Webclaw key/);
});

// ---- v8 CC-5 = GA-2: whether Search Console and Bing actually work, not only whether a key is saved ----
const at='2026-12-03T13:27:00Z',sc=x=>({generated_at:at,setup:live.setup,capabilities:{gsc:true,connections:{},search_console:{key:true,connected:false,properties:0,sites_without_access:[],error:null,...x}}});
test('CC-5: a Search Console key Google rejected, and a Bing key refused for every site, are listed as rejected logins',()=>{
  for(const error of ['oauth_rejected','invalid_key']){const r=view.rejectedLogins(sc({error}),{});
    assert.ok(r.fields.has('GSC_SERVICE_ACCOUNT_JSON'),error);assert.match(r.items.map(x=>x.join(' ')).join(' '),/Search Console/)}
  // The engine's connection row (CC-5 shape) counts too.
  assert.ok(view.rejectedLogins({generated_at:at,capabilities:{connections:{search_console:{status:'rejected',error:'GSC OAuth HTTP 400'}}}},{}).fields.has('GSC_SERVICE_ACCOUNT_JSON'));
  // A disabled API, a quota or a network error is not a wrong key; a key saved again after that run waits for the next one.
  for(const error of ['api_disabled','quota','unreachable',null])assert.ok(!view.rejectedLogins(sc({error}),{}).fields.has('GSC_SERVICE_ACCOUNT_JSON'),String(error));
  assert.ok(!view.rejectedLogins(sc({error:'oauth_rejected'}),{GSC_SERVICE_ACCOUNT_JSON:'2026-12-03T14:00:00Z'}).fields.has('GSC_SERVICE_ACCOUNT_JSON'));
  const bing=view.rejectedLogins({generated_at:at,capabilities:{connections:{},bing:{key:true,status:'rejected',sites_ok:0,missing:['a.com']}}},{});
  assert.ok(bing.fields.has('BING_WEBMASTER_API_KEY'));assert.match(bing.items.map(x=>x.join(' ')).join(' '),/Bing/);
  for(const status of ['partial','connected','unchecked','unreachable','missing'])assert.ok(!view.rejectedLogins({generated_at:at,capabilities:{bing:{key:true,status,missing:[]}}},{}).fields.has('BING_WEBMASTER_API_KEY'),status);
  // An older summary without either: only the old services.
  assert.equal(view.rejectedLogins({generated_at:at,capabilities:{gsc:false,connections:{}}},{}).fields.size,0);
});

test('GA-2: Indexation says "Connected, no access to N sites" and names them; a disabled API or a rejected key says what to do',()=>{
  const ix=view.indexSetupLine(sc({connected:true,properties:18,sites_without_access:['cabinvolt.shop','bordercover.shop','fixorrefund.shop']}),h);
  assert.match(ix,/Search Console: connected, no access to 3 sites/);assert.match(ix,/cabinvolt\.shop, bordercover\.shop, fixorrefund\.shop/);
  assert.match(ix,/Users and permissions/);assert.doesNotMatch(ix,/Not connected: <b>Search Console<\/b>/,'the key is saved: not "not connected"');
  assert.match(view.indexSetupLine(sc({error:'api_disabled'}),h),/Google Search Console API/);
  assert.match(view.indexSetupLine(sc({error:'oauth_rejected'}),h),/rejected the key[\s\S]*data-field="GSC_SERVICE_ACCOUNT_JSON"/);
  assert.doesNotMatch(view.indexSetupLine(sc({connected:true,properties:21}),h),/Search Console/,'fully connected: nothing to say about it');
  // Only our own domains are named, escaped; anything else is dropped.
  const odd=view.indexSetupLine(sc({connected:true,sites_without_access:['<img src=x>','ok.example']}),h);
  assert.doesNotMatch(odd,/<img/);assert.match(odd,/no access to 1 site\b/);
  // Bing: sites that are not verified are named, with where to fix it.
  const b=view.indexSetupLine({generated_at:at,setup:live.setup,capabilities:{bing:{key:true,status:'partial',sites_ok:19,missing:['a.com','b.com']}}},h);
  assert.match(b,/Bing: 2 sites not verified: a\.com, b\.com/);assert.match(b,/Import from Google Search Console/);
  assert.doesNotMatch(b,/Not connected: <b>Bing Webmaster API<\/b>/);
  // The old summary still reads as before.
  assert.match(view.indexSetupLine(live,h),/Not connected: <b>Search Console<\/b>/);
});

// ---- v8 CC-7 = GA-9: the setup steps in the Settings help ----
test('CC-7/GA-9: the Search Console help names the API to enable, Users and permissions and the GA4 Viewer role; Bing names Import',()=>{
  const f=n=>view.FIELDS.find(x=>x.name===n);
  const gsc=f('GSC_SERVICE_ACCOUNT_JSON').help;
  for(const t of [/Search Console API/,/Users and permissions/,/client_email/,/Viewer/,/Google Analytics Data API/,/JSON/])assert.match(gsc,t);
  const bing=f('BING_WEBMASTER_API_KEY').help;
  assert.match(bing,/Import/);assert.match(bing,/API access/);assert.match(bing,/verif/i);
  assert.match(view.settingsField(f('GSC_SERVICE_ACCOUNT_JSON'),{},h),/Search Console API/);
});

test('W2-D1 health codes: each new warn/action code has its fix (Settings field, Google or Bing page, or the Backlinks tab)',()=>{
  const F=view.ALERT_FIX,acts=c=>F[c]({code:c},{s:{},runUrl:''});
  assert.deepEqual(acts('gsc_rejected').map(a=>a.field),['GSC_SERVICE_ACCOUNT_JSON']);
  assert.deepEqual(acts('gsc_api_disabled'),[{type:'link',href:'https://console.cloud.google.com/apis/library/searchconsole.googleapis.com',label:'Enable the API'}]);
  assert.deepEqual(acts('gsc_no_access'),[{type:'link',href:'https://search.google.com/search-console/users',label:'Open Search Console users'}]);
  const b=acts('bing_site_missing');assert.equal(b[0].href,'https://www.bing.com/webmasters');assert.equal(b[1].field,'BING_WEBMASTER_API_KEY');
  assert.equal(F.exchange_offers_proactive,undefined,'link exchanges are retired: the engine no longer raises that code');
  assert.deepEqual(acts('backlinks_lost'),[{type:'tab',tab:'prospects',label:'Open Backlinks'}]);
});

test('W2-D1: capabilities.analytics with a key Google rejected is a rejected login too; a working one is not',()=>{
  const s=x=>({generated_at:at,setup:live.setup,capabilities:{gsc:true,connections:{},search_console:{key:true,connected:true,properties:3,sites_without_access:[],error:null},analytics:x}});
  assert.ok(view.rejectedLogins(s({key:true,connected:false,error:'oauth_rejected'})).fields.has('GSC_SERVICE_ACCOUNT_JSON'));
  assert.equal(view.rejectedLogins(s({key:true,connected:true,sites_tracking:2,error:null})).fields.size,0);
  assert.equal(view.rejectedLogins(s({key:true,connected:false,error:'no_permission'})).fields.size,0,'no access is not a wrong key');
  // Search Console denied on some calls (denied: n) while connected: the setup line says so.
  assert.match(view.indexSetupLine({capabilities:{search_console:{key:true,connected:true,properties:3,sites_without_access:[],error:null,denied:4}}},{escapeHTML}),/4 Search Console requests were denied/);
});

test('W2-D1: sitemaps in Search Console per site (submitted, not submitted, errors), with a not-connected state; nothing for an older summary',()=>{
  const e=escapeHTML,h={escapeHTML:e,n:x=>Number(x||0).toLocaleString('en-US'),panel:(t,sub,b)=>`<section><h2>${e(t)}</h2><p>${e(sub)}</p>${b}</section>`,
    table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${e(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t,d)=>`<div class="empty"><strong>${e(t)}</strong>${e(d)}</div>`};
  assert.equal(view.sitemapsPanel({},h),'','an older summary: no panel');
  assert.match(view.sitemapsPanel({gsc_sitemaps:null},h),/Not connected/);
  const html=view.sitemapsPanel({gsc_sitemaps:{day:'2026-12-01',sites:[ // the shape run.mjs publishes
    {site:'a.com',submitted:2,checked:3,not_submitted:['https://a.com/post-sitemap.xml'],errors:1,warnings:2,pending:0,oldest_download_days:9},
    {site:'b.com',skipped:'no_property'},{site:'c.com',error:'quota'},{site:'<img src=x>.com',submitted:1,checked:1,not_submitted:[],errors:0,warnings:0}]}},h);
  assert.match(html,/checked 2026-12-01/);
  const row=d=>html.slice(html.indexOf(d),html.indexOf('</tr>',html.indexOf(d)));
  assert.match(row('a.com'),/1 not submitted[\s\S]*post-sitemap\.xml/);assert.match(row('a.com'),/1 error/);assert.match(row('a.com'),/read 9 days ago/);
  assert.match(row('b.com'),/no Search Console property/i);assert.match(row('c.com'),/quota/);
  assert.doesNotMatch(html,/<img/);
  assert.match(html,/class="ap-stack"/,'cards on a phone, like the other Indexation tables');assert.doesNotMatch(html,/colspan/);
  assert.match(row('b.com'),/data-th="Submitted">—/);
});

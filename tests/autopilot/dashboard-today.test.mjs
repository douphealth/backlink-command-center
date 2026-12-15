// The Today view: a status hero computed from the published summary alone (correct with no token and while GitHub
// rate-limits), one prioritised to-do list with one-tap owner actions, progress (this week against last week, 14 days of
// sends and inflow, the queue's runway, inflow by source), the Sites table with Pause/Resume, and owner actions kept as
// "queued" in this browser until the published data shows them applied. No network: fetch is injected, the DOM is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');
const control=await import('../../public/github-control.js');
const {sealJson}=await import('../../scripts/autopilot/vault.mjs');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`,
  intro:()=>'<section class="intro"></section>'};
const EMAIL=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const NOW=Date.parse('2026-11-30T16:00:00Z'),H=36e5,DAY=864e5,iso=t=>new Date(t).toISOString(),day=k=>iso(NOW-k*DAY).slice(0,10);
// History shaped like the live one: cumulative funnel counts every day, per-day sends only from Nov 28.
const history=[...Array.from({length:20},(_,i)=>({date:day(19-i),contacted:60+i*3,replied:i<9?1:i<14?2:3,positive:0,won:0})),
].map((x,i,a)=>i>=a.length-3?{...x,sent:[12,1,12][i-(a.length-3)],first_pitches:[10,1,6][i-(a.length-3)],followups:[2,0,6][i-(a.length-3)],new_with_email:[3,5,4][i-(a.length-3)],
  exchanges_offered:[10,15,23][i-(a.length-3)],positive:1,replied:i===a.length-1?6:5,cap:12}:x);
const ledger=[{date:day(12),emails_sent:6},{date:day(11),emails_sent:10},{date:day(10),emails_sent:5},{date:day(7),emails_sent:9},{date:day(6),emails_sent:6},{date:day(5),emails_sent:6},{date:day(4),emails_sent:7},
  {date:day(2),emails_sent:12},{date:day(1),emails_sent:1},{date:day(0),emails_sent:12}];
const SITES=['gearuptofit.com','plantastichaven.com','fixorrefund.shop'];
function summary(over={}){
  return {generated_at:iso(NOW-2*H),setup:[{key:'BRAVE_SEARCH_API_KEY',done:false}],totals:{promotable:5},spend:{today_usd:0,month_usd:7.4,daily_cap_usd:0.5,monthly_cap_usd:10,balance_usd:0},history,
    capabilities:{outreach_mode:'send',daily_send_cap:12,connections:{dataforseo:{status:'connected',out_of_funds:true}},verifier:{ready:true,daily_limit:25,used_today:8,ledger}},
    sender:{reply_mode:'draft',sender_name:true,postal_address:false},stages:{crawl:{ok:true},prospects:{ok:true,result:{candidates:20,qualified:4,with_email:0}},bing_submit:{ok:null,skipped:'no key'}},
    funnel:{prospects_evaluated:7371,qualified:1009,ready:47,contacted:119,replied:6,positive:1,won:0,existing_links:6,needs_owner:1,awaiting_reply:3},
    outreach:{mode:'send',ready:47,sent_today:12,cap_today:12,next_send_at:iso(NOW+11*H),sending_now:false,form_queue:{ready:15}},
    sites:SITES.map((d,i)=>({domain:d,eligible:20+i})),best_urls:[{site:'gearuptofit.com',url:'https://gearuptofit.com/body-fat/',title:'Body fat',pitchable:true},{site:'plantastichaven.com',url:'https://plantastichaven.com/purple/',pitchable:false}],
    learning:{assets:[{url:'https://gearuptofit.com/body-fat/',sent:7,replied:1},{url:'https://promptgrade.fixorrefund.shop/',sent:2,replied:0},{url:'https://elsewhere.example/x',sent:9,replied:9}]},
    indexation:{blocking:1,sites:[{site:'gearuptofit.com',critical:1}]},
    attention:[{level:'action',code:'owner_decision_pending',message:'1 publisher reply is waiting for your decision.',fix:'Read it in Gmail.'},
      {level:'action',code:'dataforseo_funds',message:'The DataForSEO balance is used up (0.00 USD).',fix:'Top up.'},
      {level:'warn',code:'prospect_inflow_low',message:'Only 45 queued inboxes are left to verify.',fix:'Fund discovery.'},
      {level:'warn',code:'sender_identity_incomplete',message:'Hands-free sending is on without a postal address.',fix:'Add it under Connect.'},
      {level:'warn',code:'replies_waiting',message:'2 publisher replies are waiting for an answer.',fix:'Answer in Gmail.'},
      {level:'info',code:'holds',message:'17 queued inboxes are held.',fix:'Handled automatically.'}],...over};
}

test('the status hero comes from the summary alone: last cycle, next sends, sent today against the cap, health',()=>{
  const limited={error:'GitHub rate limit reached — add your control token to lift it.'};
  const x=view.heroStatus(summary(),{control:limited,now:NOW,todo:6});
  assert.deepEqual([x.tone,x.title,x.sub],['ok','Working on its own','6 things on your to-do list.'],'funding and owner tasks are not engine faults');
  const f=Object.fromEntries(x.facts.map(y=>[y.k,y]));
  assert.equal(f.last.value,'2 h ago');assert.equal(f.next.value,'in 11 h');assert.match(f.next.note,/^Today's cap is used/);
  assert.equal(f.sent.value,'12 / 12');assert.equal(f.sent.pct,100);assert.equal(f.sent.note,'Daily cap reached');assert.equal(f.health.value,'Healthy');
  const html=view.heroPanel(summary(),h,{control:limited,now:NOW,todo:6});
  assert.ok(!/unavailable/i.test(html),'a rate-limited GitHub never shows as an unavailable status');
  assert.ok(!html.includes('Schedule on')&&!html.includes('rate limit'),'GitHub details only when GitHub answered');
  assert.match(html,/add it in Settings/,'without a token: one short instruction');
  // Yesterday's cycle: nothing has been sent today yet; overdue cycles turn amber, then red.
  const old=view.heroStatus(summary({generated_at:iso(NOW-17*H)}),{now:NOW});
  assert.equal(old.tone,'bad');assert.equal(old.title,'No cycle for 17 hours');assert.equal(old.facts.find(y=>y.k==='sent').value,'0 / 12');assert.equal(old.facts[0].tone,'bad');
  assert.equal(view.heroStatus(summary({generated_at:iso(NOW-8*H)}),{now:NOW}).facts[0].tone,'warn');
  // The live GitHub state refines it when available.
  assert.equal(view.heroStatus(summary(),{control:{enabled:true,running:true,run:{started:iso(NOW-60e3)}},now:NOW}).tone,'run');
  assert.equal(view.heroStatus(summary(),{control:{enabled:false,running:false},now:NOW}).title,'Stopped');
  const gh=view.heroPanel(summary(),h,{control:{enabled:true,running:false,run:{conclusion:'success',started:iso(NOW-3*H),url:'https://github.com/o/r/actions/runs/1'}},now:NOW,token:true});
  assert.match(gh,/Schedule on<\/span><span>Last run ✓ succeeded 3 h ago · <a href="https:\/\/github\.com\/o\/r\/actions\/runs\/1"/);assert.ok(!gh.includes('add it in Settings'));
  // A failed stage or an engine fault is a problem to fix; drafts mode and research-only say so.
  const bad=view.heroStatus(summary({stages:{outreach:{ok:false,error:'x'}},attention:[{level:'action',code:'gmail_send_blocked',message:'m'}]}),{now:NOW});
  assert.deepEqual([bad.tone,bad.title,bad.facts.find(y=>y.k==='health').value],['warn','Working, 2 problems to fix','2 to fix']);
  assert.equal(view.heroStatus(summary({capabilities:{outreach_mode:'draft'}}),{now:NOW}).facts.find(y=>y.k==='next').value,'Drafts only');
  assert.equal(view.heroStatus({},{now:NOW}).title,'No cycle recorded','an empty summary still renders');
  assert.match(view.heroPanel(summary({attention:[{level:'action',code:'x<script>',message:'<img src=x>'}]}),h,{now:NOW}),/Working, 1 problem to fix/);
});

test('the to-do list without the vault: one prioritised list from public counts, funding merged, short titles, the unlock prompt',()=>{
  const m=view.todoItems(summary(),{now:NOW});
  assert.deepEqual(m.items.map(x=>x.key),['decisions','replies','forms','funding','alert:sender_identity_incomplete','index']);
  assert.equal(m.count,7,'1 decision + 2 replies + the forms (once) + funding + the postal address + indexation');
  const by=Object.fromEntries(m.items.map(x=>[x.key,x]));
  assert.equal(by.replies.count,2,'replies waiting other than the decision');
  assert.equal(by.funding.title,'Top up DataForSEO or add a Webclaw key to find more prospects');
  assert.match(by.funding.detail,/balance is used up[\s\S]*Only 45 queued inboxes/,'both funding alerts in one item');
  assert.deepEqual(by.funding.actions.map(a=>a.href||a.field),['https://app.dataforseo.com/','WEBCLAW_API_KEY']);
  assert.ok(!view.todoItems(summary(),{now:NOW,searchKey:true}).items.find(x=>x.key==='funding').actions.some(a=>a.field),'no key button once a Webclaw or Brave key is saved');
  assert.equal(by['alert:sender_identity_incomplete'].title,'Add your postal address for the email footer');
  assert.deepEqual(by['alert:sender_identity_incomplete'].actions[0],{type:'ap',ap:'open-connect',label:'Open Settings',field:'SENDER_POSTAL_ADDRESS'});
  assert.deepEqual(by.index.actions[0],{type:'tab',tab:'index',label:'Open Indexation'});
  assert.ok(!m.items.some(x=>/holds|owner_decision|replies_waiting/.test(x.key)),'notes and the alerts covered by tasks are not listed twice');
  // A sending fault leads; a broken token comes right after.
  const blocked=view.todoItems(summary({attention:[{level:'action',code:'gmail_send_blocked',message:'Gmail refused.',fix:'Wait.'}]}),{now:NOW,tokenProblem:true});
  assert.deepEqual(blocked.items.slice(0,2).map(x=>x.key),['alert:gmail_send_blocked','token']);
  const html=view.todoPanel(m,h,{now:NOW});
  assert.match(html,/<form class="td-unlock" data-unlock>/);assert.ok(!EMAIL.test(html),'counts only');
  // Every control has a stable id (the in-place refresh restores focus by id: UX-6).
  assert.match(html,/<a class="primary td-btn" id="td-decisions-link" href="https:\/\/mail\.google\.com\/mail\/u\/0\/#inbox" target="_blank" rel="noopener noreferrer">Open Gmail ↗<\/a>/);
  // Locked: the first task comes before the unlock form, so a phone shows it on the first screen (UX-4).
  assert.ok(html.indexOf('data-key="decisions"')<html.indexOf('td-unlock')&&html.indexOf('td-unlock')<html.indexOf('data-key="replies"'));
  assert.match(html,/data-key="forms">[\s\S]*?15 optional contact-form messages to paste[\s\S]*?Optional: all of them count as one task in your to-do total\./,'the card explains why the headline counts it once (UX-13)');
  assert.ok(!/data-key="forms"><div class="td-head"><span class="td-kind">Contact form<\/span><span class="td-count">/.test(html),'no count badge on the optional forms card');
  assert.match(view.todoPanel({items:[],count:0},h,{}),/Nothing needs you today\./);
});

const prospect=(id,o={})=>({id,site:'gearuptofit.com',domain:`${id}.example`,page_url:`https://${id}.example/a/`,title:'Guide',status:'ready',history:[],...o});
const vault=()=>[
  prospect('fee',{status:'positive',needs_owner:true,condition:'paid',awaiting_us:true,email:'ed@fee.example',last_reply_at:iso(NOW-2*DAY),history:[{type:'initial',at:iso(NOW-9*DAY)},{type:'reply',at:iso(NOW-2*DAY),excerpt:'We charge <b>$45</b> "per link".'}]}),
  prospect('ask',{status:'replied',awaiting_us:true,email:'jo@ask.example',last_reply_at:iso(NOW-DAY),reply_draft:{at:iso(NOW-DAY+60e3),mode:'draft'},history:[{type:'reply',at:iso(NOW-DAY),excerpt:'Which page?'}]}),
  prospect('late',{status:'won',exchange:{status:'their_link_live',partner_site:'plantastichaven.com',partner_page:'https://plantastichaven.com/p/',partner_title:'Purple plants',their_url:'https://late.example/a/',their_title:'Their article | Late',owed_by:iso(NOW-2*DAY)}}),
  ...[1,2,3,4,5].map(i=>prospect('form'+i,{status:'form_ready',form_message:{subject:`Subject ${i}`,body:`Body <script>${i}</script>`,form_url:`https://form${i}.example/contact/`,at:iso(NOW-i*H)}})),
  prospect('r1'),prospect('r2',{site:'plantastichaven.com'}),prospect('s1',{status:'sent',history:[{type:'initial',at:iso(NOW-DAY)}],replied_at:iso(NOW-H)}),prospect('x',{status:'rejected'})];

test('the to-do list with the vault: each reply, return link and contact form by name, with its one-tap actions',()=>{
  const m=view.todoItems(summary(),{prospects:vault(),now:NOW});
  assert.deepEqual(m.items.map(x=>x.key),['decided:fee','link_placed:late','decided:ask','forms','funding','alert:sender_identity_incomplete','index']);
  const by=Object.fromEntries(m.items.map(x=>[x.key,x]));
  assert.equal(by['decided:fee'].title,'fee.example said yes, with a condition: fee');assert.match(by['decided:fee'].detail,/A fee needs your explicit approval/);
  assert.deepEqual(by['decided:fee'].actions.map(a=>a.href||`${a.a}:${a.id}`),['https://mail.google.com/mail/u/0/#search/ed%40fee.example','decided:fee']);
  // The draft for this publisher, not the whole Drafts folder (UX-10).
  assert.equal(by['decided:ask'].title,'ask.example replied: your answer is drafted');assert.equal(by['decided:ask'].actions[0].href,'https://mail.google.com/mail/u/0/#search/in%3Adrafts%20jo%40ask.example');
  assert.equal(by['link_placed:late'].tone,'urgent');assert.match(by['link_placed:late'].meta,/^Overdue since Sat, Nov 28 · on plantastichaven\.com/);
  assert.equal(by['link_placed:late'].snippet,'<a href="https://late.example/a/">Their article</a>');
  // Two taps: copy the HTML and open the page in one, then "I placed it" (UX-3).
  assert.deepEqual(by['link_placed:late'].actions.map(a=>a.type+':'+(a.a||a.href||a.part)),['copyopen:https://plantastichaven.com/p/','do:link_placed']);
  assert.equal(by.forms.rows.length,3,'the next three messages');assert.equal(by.forms.more,2);assert.equal(by.forms.count,5);
  assert.deepEqual(by.forms.actions[0],{type:'ap',ap:'goto-forms',label:'See all 5'});
  assert.equal(m.count,7,'decision, overdue link, reply, the forms (once), funding, postal address, indexation');
  // Rendered: everything from the vault is escaped; buttons carry only the opaque id; copy targets exist.
  const html=view.todoPanel(m,h,{vaultOpen:true,now:NOW});
  assert.ok(!/<script|<b>\$45/.test(html)&&html.includes('&lt;b&gt;$45&lt;/b&gt; &quot;per link&quot;'));
  for(const [,act,id] of html.matchAll(/data-ap="do" data-act="([a-z_]+)" data-id="([^"]+)"/g))assert.ok(['decided','link_placed','form_sent','form_skip'].includes(act)&&/^[a-z0-9]+$/.test(id),act+' '+id);
  const ids=new Set([...html.matchAll(/ id="([^"]+)"/g)].map(x=>x[1]));
  for(const [,t] of html.matchAll(/data-copy="([^"]+)"/g))assert.ok(ids.has(t),`copy target ${t}`);
  assert.ok(!html.includes('td-unlock'),'no unlock prompt with the vault open');
  // Pasted here: left out; queued owner actions stay visible as "queued" and leave the count.
  const pending={'decided:fee':{x:{id:'fee',a:'decided'},at:iso(NOW-60e3),sent:true},'form:form1':{x:{id:'form1',a:'form_sent'},at:iso(NOW-60e3),sent:true}};
  const q=view.todoItems(summary(),{prospects:vault(),now:NOW,pending,pasted:{form2:'x'}});
  assert.equal(q.items.find(x=>x.key==='decided:fee').queued.x.a,'decided');assert.equal(q.count,6);
  const f=q.items.find(x=>x.key==='forms');assert.deepEqual(f.rows.map(r=>r.id),['form3','form4','form5','form1'],'the next unqueued messages, then the queued one');assert.equal(f.count,3);
  const qh=view.todoPanel(q,h,{vaultOpen:true,now:NOW,marks:pending});
  assert.match(qh,/<li class="td-item td-urgent td-done" data-key="decided:fee">[\s\S]*?Queued: Autopilot applies it in its next run \(usually 5–10 minutes; this card updates by itself\)/);
  assert.ok(!/data-act="decided" data-id="fee"/.test(qh),'no second tap on a queued action');
  assert.match(qh,/data-key="form:form1"[\s\S]*?Marked sent from this device/);
});

test('owner actions stay queued here until the published data shows them; a run that never happened lets the task back',()=>{
  assert.equal(view.pendingKey({id:'a',a:'decided'}),'decided:a');assert.equal(view.pendingKey({id:'a',a:'form_skip'}),'form:a');assert.equal(view.pendingKey({site:'x.com',a:'resume_site'}),'site:x.com');
  const byId=new Map(vault().map(p=>[p.id,p]));
  assert.equal(view.actionShown({id:'fee',a:'decided'},{byId}),false);
  assert.equal(view.actionShown({id:'fee',a:'decided'},{byId:new Map([['fee',{...byId.get('fee'),owner_decided_at:iso(NOW)}]])}),true);
  assert.equal(view.actionShown({id:'form1',a:'form_sent'},{byId}),false);assert.equal(view.actionShown({id:'form1',a:'form_sent'},{byId:new Map([['form1',{status:'form_submitted'}]])}),true);
  assert.equal(view.actionShown({id:'late',a:'link_placed'},{byId:new Map([['late',{exchange:{status:'their_link_live',verify_now:true}}]])}),true);
  assert.equal(view.actionShown({id:'gone',a:'skip'},{byId}),true,'a prospect no longer in the vault');
  assert.equal(view.actionShown({id:'fee',a:'decided'},{}),false,'vault closed: cannot tell yet');
  assert.equal(view.actionShown({site:'a.com',a:'pause_site'},{paused:['a.com']}),true);assert.equal(view.actionShown({site:'a.com',a:'resume_site'},{paused:['a.com']}),false);
  assert.equal(view.actionShown({site:'a.com',a:'pause_site'},{paused:null}),false,'an older summary without paused_sites');
  const marks={'decided:fee':{x:{id:'fee',a:'decided'},at:iso(NOW-H)},'decided:old':{x:{id:'old',a:'decided'},at:iso(NOW-40*H)},'site:a.com':{x:{site:'a.com',a:'pause_site'},at:iso(NOW-H)},'bad':{at:iso(NOW)}};
  assert.deepEqual(Object.keys(view.prunePending(marks,{prospects:vault(),paused:[],now:NOW})),['decided:fee','site:a.com']);
  assert.deepEqual(Object.keys(view.prunePending(marks,{prospects:vault(),paused:['a.com'],now:NOW})),['decided:fee'],'the pause is published');
});

test('progress: this week against last week from the daily history, emails per day from the history or the verification ledger',()=>{
  const s=summary(),rows=view.dailySeries(s,{days:14,now:NOW});
  assert.equal(rows.length,14);assert.equal(rows.at(-1).date,day(0));
  assert.deepEqual(rows.slice(-3).map(r=>[r.sent,r.first,r.follow,r.newEmail]),[[12,10,2,3],[1,1,0,5],[12,6,6,4]]);
  assert.equal(rows.find(r=>r.date===day(3)).sent,0,'a day missing from the 14-day ledger had no sends');
  assert.equal(view.dailySeries(summary({capabilities:{}}),{days:14,now:NOW})[0].sent,null,'without a ledger an unrecorded day stays unknown');
  const w=view.weekCompare(s,{now:NOW});
  assert.deepEqual([w.now.emails.value,w.prev.emails.value],[44,30]);
  assert.deepEqual([w.now.replies.value,w.prev.replies.value],[4,1]);
  assert.deepEqual(w.now.exchanges,{value:13,since:day(2)},'a count first recorded this week starts from its first value');assert.equal(w.prev.exchanges,null);
  assert.deepEqual([w.from,w.to],[day(6),day(0)]);
  const html=view.progressPanel(s,h,{now:NOW});
  assert.match(html,/<span>Emails sent<\/span><strong>44<\/strong><small class="pg-d up"><span aria-hidden="true">▲<\/span> 14 more than last week \(30\)<\/small>/);
  assert.match(html,/<span>Exchanges offered<\/span><strong>13<\/strong><small class="pg-d">counted since/);
  assert.match(html,/All time:<\/b> 119 publishers contacted · 6 replies \(5%\) · 1 positive · 0 links won · 6 already linking/);
  assert.equal(view.weekCompare({},{now:NOW}).now.emails,null);assert.match(view.progressPanel({},h,{now:NOW}),/not recorded yet/);
});

test('the 14-day chart: inline SVG without inline styles, rounded tops, stacked parts, the cap line, a table for screen readers',()=>{
  const rows=[{date:'2026-11-26',value:7,parts:null},{date:'2026-11-28',value:12,parts:[10,2]},{date:'2026-11-29',value:1,parts:[1,0]},{date:'2026-11-30',value:0,parts:[0,0]},{date:'2026-11-27',value:null}];
  const svg=view.barChart(rows,{e:escapeHTML,id:'t',title:'Emails <sent>',unit:'emails',cap:12,stack:['First pitches','Follow-ups']});
  assert.ok(!/style=/.test(svg),'the CSP forbids inline styles');assert.ok(!svg.includes('<sent>')&&svg.includes('Emails &lt;sent&gt;'));
  assert.match(svg,/<svg class="pg-chart" viewBox="0 0 336 128" aria-hidden="true" focusable="false">/);
  assert.match(svg,/<title>Sat, Nov 28: 12 emails \(10 first pitches, 2 follow-ups\)<\/title>/);assert.match(svg,/<title>Sun, Nov 29: 1 email \(1 first pitch\)<\/title>/,'singular, and no zero parts');
  assert.equal((svg.match(/class="pg-a"/g)||[]).length,2,'two first-pitch marks');assert.equal((svg.match(/<path class="pg-b"/g)||[]).length,1,'follow-ups on top, rounded');
  assert.match(svg,/<path class="pg-a" d="M[\d.]+ 108\.0V[\d.]+Q/,'a lone part is a rounded column from the baseline');
  assert.match(svg,/<line class="pg-cap"[^>]*\/><text class="pg-caplabel"[^>]*>cap 12<\/text>/);
  assert.match(svg,/<rect class="pg-none"/,'an unrecorded day is marked, not drawn as zero');
  assert.match(svg,/<path class="pg-t" d=/,'a day recorded before the split is grey, not "first pitches"');
  assert.deepEqual([...svg.matchAll(/<text class="pg-val"[^>]*>(\d+)<\/text>/g)].map(m=>m[1]),['12'],'only the extreme and the latest non-zero values are labelled');
  assert.match(svg,/<table class="sr-only"><caption>Emails &lt;sent&gt;<\/caption>[\s\S]*<th scope="row">Fri, Nov 27<\/th><td>not recorded<\/td>/);
  assert.match(svg,/<p class="pg-legend" aria-hidden="true"><span><i class="pg-key pg-a"><\/i>First pitches<\/span><span><i class="pg-key pg-b"><\/i>Follow-ups<\/span><span><i class="pg-key pg-t"><\/i>Not split<\/span><span><i class="pg-key pg-capkey"><\/i>Daily cap<\/span><\/p>/);
  assert.match(view.barChart([{date:'2026-11-30',value:null}],{e:escapeHTML,title:'X',unit:'u',empty:'Later.'}),/<p class="pg-empty">Later\.<\/p>/);
});

test('the prospect pipeline: runway at the daily cap, inflow per day, and where new prospects come from (paid sources paused without credit)',()=>{
  const r=view.runway(summary(),{now:NOW});
  assert.deepEqual([r.ready,r.cap,Math.round(r.days*10)/10,r.inflow,r.inflowDays],[47,12,3.9,4,3]);
  const html=view.pipelinePanel(summary({sources7d:{neighbour:{candidates:140,qualified:27,with_email:9},hn:{candidates:38,qualified:7,with_email:2},search:{candidates:0,qualified:0,with_email:0},
    second_look:{candidates:60,qualified:0,with_email:4},'Bad Name':{with_email:99}}}),h,{now:NOW});
  assert.match(html,/About 4 days of pitches left at 12 a day/);assert.match(html,/47 ready now; about 4 new ones with a usable address arrive a day \(last 3 days\)\. Inflow is the limit/);
  assert.deepEqual([...html.matchAll(/<strong>([^<]+)<\/strong><span class="tag/g)].map(m=>m[1]),['Link neighbourhood','Second look','Hacker News stories','Search'],'most productive first; odd names dropped');
  assert.match(html,/<strong>Search<\/strong><span class="tag amber">paid · paused<\/span>/,'the DataForSEO balance is empty');
  // The second look re-checks pages already found: its addresses count, its re-checks are not "found" (F2).
  assert.match(html,/Last 7 days: 178 new publishers found, 34 qualified, <b>15<\/b> with an address the send rules accept \(4 of them from the second look\)\./);
  assert.match(html,/<strong>Second look<\/strong>[\s\S]*?60 qualified pages re-checked · 4 usable addresses found/);
  assert.match(html,/<li class="pg-idle">/,'a source that found nothing is dimmed');
  assert.match(view.pipelinePanel(summary(),h,{now:NOW}),/Counts per source appear after the next cycle\. Last cycle: 20 found, 4 qualified, 0 with a usable address\./);
  assert.deepEqual(view.sourceRows({}),null);assert.deepEqual(view.sourceRows({sources7d:[]}),null);
  assert.match(view.pipelinePanel(summary({outreach:{ready:5,cap_today:12}}),h,{now:NOW}),/Less than a day of pitches left/);
});

test('Sites: one row per site with ready, sent, replies, prospects and the page we pitch; Pause and Resume follow the summary and queued actions',()=>{
  const pub=view.siteRows(summary({paused_sites:['fixorrefund.shop']}));
  assert.deepEqual(pub.map(x=>[x.domain,x.paused,x.sent,x.replies,x.ready]),[['gearuptofit.com',false,7,1,null],['plantastichaven.com',false,0,0,null],['fixorrefund.shop',true,2,0,null]],
    'locked: sent and replies from the public per-page counts (a subdomain counts for its site), ready unknown');
  // An older summary knows only the portfolio's top 80 pages: no "nothing to pitch" verdict is drawn from it (UX-8).
  assert.deepEqual(pub[0].pitch,{url:'https://gearuptofit.com/body-fat/',title:'Body fat'});assert.equal(pub[1].pitch,null);assert.equal(pub[1].noPitch,false);assert.equal(pub[0].critical,1);
  const told=view.siteRows(summary({sites:[{domain:'gearuptofit.com',eligible:20,pitchable:4,pitch_url:'https://gearuptofit.com/body-fat/'},{domain:'plantastichaven.com',eligible:26,pitchable:3,pitch_url:'https://plantastichaven.com/philodendron/'},{domain:'fixorrefund.shop',eligible:2,pitchable:0,pitch_url:null}]}));
  assert.deepEqual(told.map(x=>[x.pitch?.url||null,x.noPitch,x.pitchable]),[['https://gearuptofit.com/body-fat/',false,4],['https://plantastichaven.com/philodendron/',false,3],[null,true,0]],'from the engine\'s per-site pitch data');
  const open=view.siteRows(summary(),{prospects:vault(),pending:{'site:plantastichaven.com':{x:{site:'plantastichaven.com',a:'pause_site'},at:iso(NOW),sent:true}}});
  assert.deepEqual(open.map(x=>[x.ready,x.sent,x.replies,x.prospects]),[[1,2,1,10],[1,0,0,1],[0,0,0,0]],'unlocked: counted from the vault');
  // A pause sent from here is "requested" until the published summary lists the site as paused (E2E-1, S4).
  assert.equal(open[1].paused,false);assert.equal(open[1].requested,'pause_site');assert.ok(open[1].queued);
  const html=view.sitesPanel(pub,h,{vaultOpen:false,s:summary({paused_sites:['fixorrefund.shop']})});
  assert.match(html,/data-ap="do" data-act="pause_site" data-site="gearuptofit\.com" aria-label="Pause outreach for gearuptofit\.com">❚❚ Pause<\/button>/);
  assert.match(html,/<tr class="st-paused"><td data-th="Site"><strong>fixorrefund\.shop<\/strong> <span class="tag amber">Paused<\/span>[\s\S]*?data-act="resume_site" data-site="fixorrefund\.shop"/);
  assert.ok(!/No page worth pitching/.test(html));assert.match(view.sitesPanel(told,h,{s:summary()}),/No page worth pitching/);
  assert.match(html,/Ready and prospects per site need the unlocked vault/);assert.ok(!EMAIL.test(html));
  const req=view.sitesPanel(open,h,{vaultOpen:true,s:summary()});
  assert.match(req,/Pause requested · next run/);assert.ok(!/plantastichaven\.com<\/strong> <span class="tag amber">Paused/.test(req));assert.match(req,/^[\s\S]*?3 sites\. A paused/,'not counted as paused yet');
  assert.match(view.sitesPanel([],h,{}),/No sites crawled yet/);
});

test('the whole page with GitHub rate-limited and no token: the hero still works, nothing says unavailable, nothing private leaks',async()=>{
  control.token.set('');mem.clear();
  let gh=0;
  globalThis.fetch=async url=>{const json=(b,status=200,headers={})=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json',...headers}});
    if(url==='/data/autopilot.json')return json(summary({generated_at:new Date(Date.now()-2*H).toISOString()}));
    if(String(url).startsWith('https://api.github.com/')){gh++;return json({message:'API rate limit exceeded'},403,{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.floor(Date.now()/1000)+1800)})}
    return json({},404)};
  const html=await view.renderAutopilot(h);
  assert.ok(!/STATUS UNAVAILABLE|unavailable/i.test(html.slice(0,html.indexOf('class="engine'))),'no "unavailable" outside the engine room');
  assert.match(html,/<h2 id="hero-title">Working on its own<\/h2>/);assert.match(html,/Sent today<\/dt><dd><strong>/);
  assert.match(html,/Live GitHub status unavailable: GitHub rate limit reached/,'the GitHub answer is kept for the engine room');
  assert.ok(!/style="/.test(html),'no inline styles anywhere (CSP)');
  assert.ok(!EMAIL.test(html.replace(/https?:\/\/\S+/g,'')),'no email address on the locked page');
  const calls=gh;await view.renderAutopilot(h);assert.equal(gh,calls,'rate-limited: GitHub is not asked again until the limit resets');
  for(const k of ['overview','prospects','sites','pages','index','learning'])assert.match(html,new RegExp(`role="tab" id="ap-tab-${k}" aria-controls="ap-pane-${k}"`),k);
});

test('W1INT-1: with DataForSEO empty, Search reads "paid · paused" while Webclaw is out of budget for the period, "paid" while it searches',()=>{
  const go=webclaw=>view.pipelinePanel(summary({spend:{balance_usd:0,webclaw},sources7d:{neighbour:{candidates:1,qualified:1,with_email:1},search:{candidates:1,qualified:0,with_email:0}}}),h,{now:NOW});
  for(const paused of ['monthly_cap','plan_credits','rate_limited'])assert.match(go({credits_this_month:4000,monthly_cap:4000,paused}),/<strong>Search<\/strong><span class="tag amber">paid · paused<\/span>/,paused);
  assert.match(go({credits_this_month:40,monthly_cap:4000}),/<strong>Search<\/strong><span class="tag blue">paid<\/span>/);
  assert.match(go({blocked:'rejected'}),/<strong>Search<\/strong><span class="tag amber">paid · paused<\/span>/);
});

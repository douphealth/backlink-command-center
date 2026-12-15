// The dashboard's draft-only partnership panel and the send-readiness line: escaped, read-only, and no send control.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-panels.js');
const {projectPartnerships}=await import('../../public/vault-worker.js');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,
  panel:(title,sub,body)=>`<section><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,
  empty:(t='',d='')=>`<div class="empty">${escapeHTML(t)} ${escapeHTML(d)}</div>`};
const entry=(id,extra={})=>({id,site:'own.example',domain:`${id}.example`,page_url:`https://${id}.example/a/`,asset_url:'https://own.example/tool/',offer_type:'broken_citation_fix',
  evidence:[{about:'their_page',fact:'A link on their page no longer works: "<b>x</b>"'}],score:72,arm:'value_led',status:'proposed',channel:'email',draft:'Hi <script>alert(1)</script>',created_at:'2026-12-01T00:00:00Z',...extra});

test('the partnership panel lists open and approved proposals, escapes every field and offers decisions only, never a send button',()=>{
  const html=view.partnershipsPanel([entry('a'),entry('b',{status:'sent'}),entry('c',{status:'withdrawn'})],h,
    {arms:{value_led:{contacted:2,matured:1,positive:0,reply_rate:{rate:1,low:0.21,high:1,n:1}},resource_pitch:{contacted:0,matured:0,positive:0}},exploratory:true,stop:false,stops:[]});
  assert.match(html,/Partnership proposals \(draft-only\)/);assert.match(html,/1 waiting for your decision/);
  assert.match(html,/a\.example/);assert.doesNotMatch(html,/b\.example|c\.example/);
  assert.doesNotMatch(html,/<script>|<b>x<\/b>/,'evidence and draft are escaped');
  assert.match(html,/no link is asked in return/);assert.match(html,/Exploratory/);assert.match(html,/95% CI 21–100%/);
  // One-tap decisions only (owner actions applied by the next run): approve or reject; nothing here sends.
  const buttons=[...html.matchAll(/<button[^>]*>/g)].map(m=>m[0]);
  assert.equal(buttons.length,2);assert.ok(buttons.every(b=>/data-ap="do"/.test(b)&&/data-act="partner_(?:approve|reject)"/.test(b)&&/data-id="a"/.test(b)));
  assert.doesNotMatch(html,/data-action|>\s*Send\b/i,'nothing here sends');
  assert.match(view.partnershipsPanel([],h),/No open proposals/);
});

test('the vault projection keeps only the panel fields, newest first',()=>{
  const p=projectPartnerships({x:{...entry('old'),created_at:'2026-01-01T00:00:00Z',email_secret:'ed@x.example',score_parts:{fit:1}},y:entry('new')});
  assert.deepEqual(p.map(e=>e.id),['new','old']);assert.ok(!('email_secret' in p[1])&&!('score_parts' in p[1]));
  assert.equal(projectPartnerships(undefined),null);
});

test('the readiness line shows configured and effective mode with every blocker fix',()=>{
  const html=view.readinessLine({send_readiness:{configured_mode:'send',effective:'blocked',blockers:[{code:'postal_address_missing',fix:'Add your real postal address (SENDER_POSTAL_ADDRESS) in ⚙ Settings.'}]}},h);
  assert.match(html,/send/);assert.match(html,/blocked/);assert.match(html,/SENDER_POSTAL_ADDRESS/);
  assert.equal(view.readinessLine({},h),'','nothing for an older summary');
});

test('the restoration section shows suggested 301s and publisher drafts, escaped, read-only; nothing when none is open',()=>{
  const list=[{id:'1',side:'ours',cause:'target_broken',site:'own.example',target_url:'https://own.example/old/',links:3,followed_editorial_domains:2,
      redirect:{from:'/old/',to:'https://own.example/new/',code:301},replacement:{shared:['pace','calculator'],score:0.5},action:'301-redirect /old/ to https://own.example/new/',status:'proposed',priority:30},
    {id:'2',side:'source',cause:'link_removed',domain:'pub.example',source_url:'https://pub.example/a/',target_url:'https://own.example/new/',origin:'acquired',followed:true,lost_at:'2026-12-01T00:00:00Z',
      draft:'Hi <img src=x onerror=alert(1)>',status:'proposed',priority:35},
    {id:'3',side:'source',cause:'link_removed',domain:'org.example',source_url:'https://org.example/b/',target_url:'https://own.example/new/',origin:'preexisting',no_draft_reason:'no_contact',draft:null,status:'proposed'},
    {id:'4',side:'source',cause:'link_removed',domain:'done.example',source_url:'https://done.example/c/',status:'resolved'}];
  const html=view.restorationSection(list,h);
  assert.match(html,/Restoration proposals/);assert.match(html,/1 fix on your side, 2 publisher pages/);
  assert.match(html,/<code>\/old\/<\/code>/);assert.match(html,/matched on: pace, calculator \(50%\)/);
  assert.match(html,/acquired link, followed/);assert.match(html,/preexisting link/);assert.match(html,/No draft: no contact on record/);
  assert.doesNotMatch(html,/<img|done\.example/);assert.doesNotMatch(html,/data-action|>\s*Send\b/i);
  // Our-side fixes that are confirmed get "I applied it" / "Leave as is" (checked live by the next run); publisher drafts get none.
  const buttons=[...html.matchAll(/<button[^>]*>/g)].map(m=>m[0]);
  assert.ok(buttons.every(b=>/data-ap="do"/.test(b)&&/data-act="restore_(?:applied|dismiss)"/.test(b)));
  assert.equal(view.restorationSection(list.slice(3),h),'');assert.equal(view.restorationSection(null,h),'');
});

test('one-tap decisions: each ledger action has its own pending key, and counts as shown only once its record changes',async()=>{
  const {ownerActionList}=await import('../../public/github-control.js');
  assert.deepEqual(ownerActionList([{id:'pa',a:'partner_approve'},{id:'r1',a:'restore_applied'}]).map(x=>x.a),['partner_approve','restore_applied']);
  assert.equal(view.pendingKey({id:'pa',a:'partner_approve'}),view.pendingKey({id:'pa',a:'partner_reject'}),'a later choice replaces an earlier one');
  assert.equal(view.pendingKey({id:'r1',a:'restore_applied'}),'restore:r1');
  const partners=new Map([['pa',{id:'pa',status:'proposed'}],['pb',{id:'pb',status:'approved'}]]);
  const restorations=new Map([['r1',{id:'r1',status:'proposed'}],['r2',{id:'r2',status:'proposed',owner_applied_at:'2026-12-13T10:00:00Z',verify_now:true}]]);
  assert.equal(view.actionShown({id:'pa',a:'partner_approve'},{byId:new Map(),partners}),false);
  assert.equal(view.actionShown({id:'pb',a:'partner_approve'},{byId:new Map(),partners}),true);
  assert.equal(view.actionShown({id:'pb',a:'partner_reject'},{byId:new Map(),partners}),false);
  assert.equal(view.actionShown({id:'r1',a:'restore_applied'},{restorations}),false);
  assert.equal(view.actionShown({id:'r2',a:'restore_applied'},{restorations}),true);
  assert.equal(view.actionShown({id:'r1',a:'restore_applied'},{}),false,'with the vault locked nothing is assumed');
  const marks={'partner:pa':{x:{id:'pa',a:'partner_approve'},at:'2026-12-13T10:00:00Z',sent:true}};
  assert.match(view.ledgerButtons({id:'pa'},{marks,e:escapeHTML,yes:'partner_approve',no:'partner_reject',yesLabel:'Approve',noLabel:'Reject'}),/Approved \(sent to Autopilot\)/);
});

// The dashboard's unlocked-vault views for the contact-form messages to paste; plus the Saturday wording and the live values
// of the new settings. No network: the DOM is a stub.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,10):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};
const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString();
test('link exchanges are retired and their code removed: no Exchanges view is left',()=>{
  assert.equal(view.exchangeView,undefined);assert.equal(view.exchangesPanel,undefined);
});

test('contact-form messages: only those ready to paste, newest first, with the form link and the exact text, escaped',()=>{
  const fp=(id,at,status='form_ready')=>({id,domain:`${id}.example`,page_url:`https://${id}.example/x/`,title:'Race day',status,
    form_message:{subject:`Suggestion for "${id}"`,body:`Hi there,\n\n<script>x</script> one link.\n\nIf it's not a fit, just say so and I won't follow up.`,form_url:`https://${id}.example/contact/`,at,variant:'template:form'}});
  const all=[fp('old',ago(3)),fp('new',ago(1)),fp('gone',ago(30),'form_expired'),{id:'x',status:'contact_form'}];
  assert.deepEqual(view.formQueueView(all).map(p=>p.id),['new','old']);
  const html=view.formsPanel(all,h);
  assert.match(html,/2 ready to paste/);assert.ok(html.includes('https://new.example/contact/'));assert.ok(html.includes('Copy message &amp; open form'));
  assert.ok(html.includes('&lt;script&gt;x&lt;/script&gt;')&&!html.includes('<script>'),'message text is escaped');
  assert.ok(html.includes('value="Suggestion for &quot;new&quot;"'),'the subject is ready to copy');
  assert.ok(!html.includes('gone.example'),'an expired message is not offered for pasting');
  // The prospect table counts form_ready as in progress.
  assert.deepEqual(view.prospectView(all,'active').map(p=>p.id).sort(),['new','old','x']);
});

test('the sending card says Saturday mornings unless they are turned off; the new settings show the engine\'s live values',()=>{
  const s=(sender)=>({capabilities:{outreach_mode:'send',daily_send_cap:12,verifier:{}},outreach:{mode:'send',sent_today:1,cap_today:12},sender});
  assert.match(view.sendingPanel(s({saturday:true}),h),/business hours \(weekdays and Saturday mornings\)/);
  assert.match(view.sendingPanel(s({saturday:false}),h),/business hours \(weekdays\)</);
  const field=k=>view.FIELDS.find(f=>f.name===k);
  const live={sender:{saturday:false,list_unsubscribe:true}};
  assert.equal(field('LINK_EXCHANGE'),undefined,'retired: no exchange setting');
  assert.equal(view.settingValue(field('SATURDAY_SENDS'),{},live),'NO');
  assert.equal(view.settingValue(field('LIST_UNSUBSCRIBE_HEADER'),{},live),'on');
  assert.equal(view.settingValue(field('LIST_UNSUBSCRIBE_HEADER'),{},{}),'off','default: off');
  assert.equal(view.settingValue(field('SATURDAY_SENDS'),{SATURDAY_SENDS:'YES'},live),'YES','this browser\'s own choice wins');
});

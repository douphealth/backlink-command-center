// DASH-1: the hero, the Sending panel and the runway stop promising sends once the day's free verification credits are used
// up and no queued inbox is verified; they say when the credits reset (00:00 UTC), never print a send time already past, and
// the runway is an estimate from the verification pass rate. Built from the real 2026-12-01 15:24 UTC summary's numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};
const GEN='2026-12-01T15:24:00.426Z',NOW=Date.parse('2026-12-01T15:30:00Z');
const ledger=[{date:'2026-11-28',checks:22,valid:14,emails_sent:12},{date:'2026-11-29',checks:15,valid:13,emails_sent:1},{date:'2026-11-30',checks:16,valid:9,emails_sent:12},{date:'2026-12-01',checks:25,valid:4,emails_sent:9}];
function summary(over={},verifier={},outreach={}){
  return {generated_at:GEN,stages:{outreach:{ok:true}},attention:[],history:[],funnel:{ready:44},sender:{saturday:true},
    capabilities:{outreach_mode:'send',daily_send_cap:12,verifier:{ready:true,key:true,enabled:true,providers:['verifalia'],daily_limit:25,used_today:25,hunter_daily_limit:0,hunter_used_today:0,
      balance:{provider:'verifalia',free_credits:0,reset_in:'08:36:00',checked_at:'2026-12-01T15:23:59.262Z'},credits_per_email:1.66,ledger,...verifier}},
    outreach:{mode:'send',ready:44,verified_ready:0,pending_verification:44,sendable_now:18,to_verify:18,retry_later:26,held_permanent:0,held_owner:0,sent_today:9,cap_today:12,
      next_send_at:'2026-12-01T15:24:00.415Z',sending_now:false,...outreach},...over};
}

test('capacity today: no verified inbox and no credit left means nothing more can go out before the 00:00 UTC reset',()=>{
  const c=view.capacityToday(summary(),{now:NOW});
  assert.deepEqual([c.verified,c.creditsLeft,c.canSend,new Date(c.resetAt).toISOString()],[0,0,false,'2026-12-02T00:00:00.000Z']);
  // Verified inboxes are sendable_now minus those still to verify (the split counts them after the owner holds).
  assert.equal(view.capacityToday(summary({},{},{to_verify:10}),{now:NOW}).verified,8);
  assert.equal(view.capacityToday(summary({},{},{to_verify:10}),{now:NOW}).canSend,true,'a verified inbox can still go out');
  // Hunter's own budget counts as checks left.
  const hunter=view.capacityToday(summary({},{hunter_daily_limit:10,hunter_used_today:2}),{now:NOW});
  assert.deepEqual([hunter.creditsLeft,hunter.canSend],[8,true]);
  // After a UTC rollover the day's credits are back, whatever the last summary said.
  const next=view.capacityToday(summary(),{now:Date.parse('2026-12-02T01:00:00Z')});
  assert.deepEqual([next.creditsLeft,next.canSend],[25,true]);
  // A free balance below the daily limit caps what is left.
  assert.equal(view.capacityToday(summary({},{used_today:10,balance:{free_credits:3,checked_at:GEN}}),{now:NOW}).creditsLeft,3);
  assert.equal(view.capacityToday(summary({},{ready:false}),{now:NOW}).canSend,false,'no verifier, nothing can be sent');
});

test('the hero says sends resume after the credit reset and the cap note stops promising more today',()=>{
  const x=view.heroStatus(summary(),{now:NOW});
  const f=Object.fromEntries(x.facts.map(y=>[y.k,y]));
  assert.equal(f.next.value,'After the credits reset');
  assert.match(f.next.note,/Today's 25 checks are used and no queued inbox is verified \(reset in 9 h\)/);
  assert.equal(f.next.tone,'warn');
  assert.equal(f.sent.value,'9 / 12');assert.equal(f.sent.note,'Cap allows 3 more; none can be verified today');
  // Credits back after midnight UTC: no such warning, nothing sent yet today.
  const y=view.heroStatus(summary(),{now:Date.parse('2026-12-02T01:00:00Z')});
  const g=Object.fromEntries(y.facts.map(z=>[z.k,z]));
  assert.notEqual(g.next.value,'After the credits reset');assert.equal(g.sent.value,'0 / 12');assert.equal(g.sent.note,'12 more allowed today');
  // A next send time after the reset is still shown as it is.
  const later=view.heroStatus(summary({},{},{next_send_at:'2026-12-02T09:00:00Z'}),{now:NOW});
  assert.equal(later.facts.find(z=>z.k==='next').value,'in 18 h');
});

test('the Sending panel: no past send time, the queue split by what it costs, and when the credits come back',()=>{
  const html=view.sendingPanel(summary(),h,{now:NOW});
  assert.doesNotMatch(html,/Next pitches from/,'a past time is never printed');
  assert.doesNotMatch(html,/Sendable now/);
  assert.match(html,/<strong>0<\/strong><span>Verified now<\/span>[\s\S]*<strong>18<\/strong><span>To verify \(1 credit each\)<\/span>[\s\S]*<strong>26<\/strong><span>Retry later<\/span>[\s\S]*<strong>0<\/strong><span>Held for good<\/span>/);
  assert.match(html,/credits are used up until 00:00 UTC \(in 9 h\)/);
  assert.match(html,/No queued inbox is verified and today(&#39;|')s checks are used: sends resume after 00:00 UTC/);
  // A future send time is still printed.
  assert.match(view.sendingPanel(summary({},{used_today:5,balance:null},{next_send_at:'2026-12-01T17:00:00Z'}),h,{now:NOW}),/Next pitches from 2026-12-01T17:00/);
  // Engine room's plain answer: no past "next pitches from" either.
  const er=view.engineRoom(summary(),h,{now:NOW});
  assert.doesNotMatch(er,/next pitches from/i);assert.match(er,/today(&#39;|')s verification credits are used and no queued inbox is verified/);
});

test('the runway is an estimate from the pass rate: queued inboxes times emails per credit, at the slower of the cap and the checks',()=>{
  const r=view.runway(summary(),{now:NOW});
  // 1 / 1.66 credits per email ≈ 0.6; (0 verified + 18 to verify + 26 retry later) × 0.6 ≈ 26.5 sends; min(12, 25 × 0.6) = 12 a day.
  assert.equal(r.estimate,true);assert.equal(Math.round(r.sends),27);assert.equal(Math.round(r.days*10)/10,2.2);assert.equal(r.perDay,12);
  const html=view.pipelinePanel(summary(),h,{now:NOW});
  assert.match(html,/About 2 days of pitches left at 12 a day \(estimate\)/);
  assert.match(html,/about 60% of queued inboxes pass the mailbox check/);
  // Without credits per email: the ledger's pass rate (40 valid of 78 checks), and the checks a day bound the pace.
  const led=view.runway(summary({},{credits_per_email:null,daily_limit:10}),{now:NOW});
  assert.equal(Math.round(led.rate*100),51);assert.equal(Math.round(led.perDay*10)/10,5.1);
  // Fewer than 10 checks and no credits per email: the plain count at the cap, as before.
  const plain=view.runway(summary({},{credits_per_email:null,ledger:[{date:'2026-12-01',checks:4,valid:2}]}),{now:NOW});
  assert.equal(plain.estimate,false);assert.equal(Math.round(plain.days*10)/10,3.7);
});

// R2UX-5 (fix round 2): drafts need a fresh mailbox proof too, so drafts mode never promises drafts no check can back.
test('R2UX-5: in drafts mode, with every check used and nothing verified, the hero never says more drafts are allowed today',()=>{
  const s=summary({capabilities:{...summary().capabilities,outreach_mode:'draft'}},{},{mode:'draft',sent_today:0,drafted_today:6,cap_today:12,sendable_now:10,to_verify:10});
  const sent=view.heroStatus(s,{now:NOW}).facts.find(f=>f.k==='sent');
  assert.equal(sent.label,'Drafted today');assert.doesNotMatch(sent.note,/more allowed today/);assert.match(sent.note,/none can be verified today/);
  // With checks left, the usual words.
  const d=summary({},{used_today:5,balance:{free_credits:20,checked_at:GEN}},{mode:'draft',drafted_today:6,cap_today:12});d.capabilities.outreach_mode='draft';
  const ok=view.heroStatus(d,{now:NOW}).facts.find(f=>f.k==='sent');
  assert.match(ok.note,/6 more allowed today/);
});
// R2UX-8 (fix round 2): the checks made count Hunter's too, against a total that includes Hunter's budget.
test('R2UX-8: "free credits used up" counts Verifalia\'s and Hunter\'s checks against the total',()=>{
  const c=view.capacityToday(summary({},{daily_limit:25,used_today:10,hunter_daily_limit:10,hunter_used_today:10,balance:{free_credits:0,checked_at:GEN}}),{now:NOW});
  assert.equal(c.cause,'free_credits');assert.equal(c.checks,35);
  assert.match(view.creditsWords(c),/\(20 of 35 checks made\)/);
});

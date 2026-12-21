// Dec 2026 audit: every reply counted as positive was a request for money, and the engine moved the sources that sell links up its
// queue. All texts here are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import {replyOutcome} from '../../scripts/autopilot/reply-outcome.mjs';
import {assetStats,linkLikelihood,MIN_KIND_SENDS} from '../../scripts/autopilot/learn.mjs';
import {footprintYield,oldEdition,rejectionKind,OUTCOME_MIN,QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {publisherCohorts} from '../../scripts/autopilot/cohorts.mjs';
import {sendStats,processReplies,runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {funnel} from '../../scripts/autopilot/run.mjs';
import {classifyReply} from '../../scripts/autopilot/mail.mjs';
import {verifyDrafts} from '../../scripts/autopilot/replies.mjs';
import {replySignals,diagnose} from '../../scripts/autopilot/health.mjs';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString();
const reply=(sentiment,excerpt,extra={})=>({type:'reply',at:ago(30),sentiment,excerpt,...extra});
const P=(id,status,replies=[],extra={})=>({id,domain:`${id}.example`,site:'own.example',email:`e@${id}.example`,asset_url:'https://own.example/a',kind:'linkgap',footprint:'link_gap',status,
  history:[{type:'initial',at:ago(40),mode:'send'},...replies],...(replies.length?{replied_at:ago(30)}:{}),...extra});
const FEE='Happy to add it to the article. Our fee is $90 per link.',YES='Sure, I have added it to the page.';

test('a yes with a price is a fee request, whether or not the condition was stored; a plain yes is a yes',()=>{
  assert.deepEqual(replyOutcome(P('a','positive',[reply('positive',FEE,{condition:'paid'})])),{kind:'fee',fee:true});
  assert.deepEqual(replyOutcome(P('b','positive',[reply('positive',FEE)])),{kind:'fee',fee:true},'an older record without a condition is read with the current rules');
  assert.deepEqual(replyOutcome(P('c','positive',[reply('positive',YES)])),{kind:'yes',fee:false});
  assert.equal(replyOutcome(P('d','positive',[reply('positive','Happy to add it if you link back to us.')])).kind,'open','a swap is an open answer, not a yes');
  assert.deepEqual(replyOutcome(P('e','declined',[reply('negative','We only take paid posts, so no thanks.')])),{kind:'fee',fee:true});
  assert.equal(replyOutcome(P('f','declined',[reply('negative','No thanks.')])).kind,'declined');
  assert.equal(replyOutcome(P('g','won',[reply('positive',FEE)])).kind,'won','a verified link stands');
  assert.equal(replyOutcome(P('h','positive',[reply('neutral',FEE),reply('positive',YES)])).kind,'yes','a later plain yes counts');
  assert.equal(replyOutcome(P('i','sent',[reply('auto','We received your message.')])).kind,null);
  assert.equal(replyOutcome(P('j','sent')).kind,null);assert.equal(replyOutcome(null).kind,null);
  assert.equal(replyOutcome({status:'positive'}).kind,'yes','the owner\'s own mark');assert.equal(replyOutcome({status:'replied'}).kind,'open');
});

const portfolio=text=>{const ps={};
  for(let i=0;i<MIN_KIND_SENDS+10;i++)ps['l'+i]=P('l'+i,i<4?'positive':'sent',i<4?[reply('positive',text)]:[]);
  for(let i=0;i<40;i++)ps['s'+i]=P('s'+i,i<2?'replied':'sent',i<2?[reply('neutral','Which page of yours is it?')]:[],{kind:'search',footprint:'intent',asset_url:'https://own.example/b'});
  return {queries:{},prospects:ps}};
test('a source that only answers with prices is not moved up the queue; one that says yes is',()=>{
  const sites=[{domain:'own.example',topic:'running'}],fee=portfolio(FEE),yes=portfolio(YES);
  const f=assetStats(fee),y=assetStats(yes);
  assert.ok(f.kinds.get('linkgap').lift<1,`fee lift ${f.kinds.get('linkgap').lift}`);assert.ok(y.kinds.get('linkgap').lift>1);
  assert.equal(f.kinds.get('linkgap').replied,4);assert.equal(f.kinds.get('linkgap').fee_requests,4);assert.equal(f.kinds.get('linkgap').positive,0);
  const p={kind:'linkgap',score:80,email:'e@x.example',domain:'x.example'};
  assert.ok(linkLikelihood(p,{assets:f})<linkLikelihood(p,{assets:y}));
  const ff=footprintYield(fee,sites).link_gap,yy=footprintYield(yes,sites).link_gap;assert.ok(ff.contacted>=OUTCOME_MIN);
  assert.ok(ff.lift<1);assert.ok(yy.lift>1);assert.equal(ff.positive,0);assert.equal(ff.fee_requests,4);assert.equal(yy.positive,4);
});

test('funnel, cohorts and send statistics count the same fee requests, and none as positive',()=>{
  const state={prospects:{a:P('a','positive',[reply('positive',FEE)]),b:P('b','positive',[reply('positive',YES)]),c:P('c','declined',[reply('negative','Our price is $50. No thanks otherwise.')])}};
  const f=funnel(state),c=publisherCohorts(state),s=sendStats(state).by_writer.template;
  assert.equal(f.positive,1);assert.equal(f.fee_requests,2);assert.equal(f.replied,3);
  assert.equal(c.positive,1);assert.equal(c.fee_requests,2);assert.equal(c.replied,3);
  assert.equal(s.positive,1);assert.equal(s.replied,3);
});

test('a new reply that says yes for a fee is not counted as positive when it is read',async()=>{
  const run=async body=>{const state={prospects:{a:{...P('a','sent'),history:[{type:'initial',at:ago(3),mode:'send',to:'e@a.example',message_id:'<lf-1@own.example>'}]}}};
    const msgs=Object.assign([{uid:1,from:'e@a.example',subject:'Re: hello',body,messageId:'<r1@a.example>',inReplyTo:'<lf-1@own.example>',references:''}],{complete:true});
    const stats=await processReplies({state,imap:{recentHeaders:async()=>msgs}});return {stats,p:state.prospects.a}};
  const fee=await run(FEE);assert.equal(fee.stats.replies,1);assert.equal(fee.stats.positive,0);assert.equal(fee.p.condition,'paid');
  const yes=await run(YES);assert.equal(yes.stats.positive,1);
});

test('"not good enough" about our site is a refusal; about their own page, or with a yes, it is not',()=>{
  const k=body=>classifyReply({from:'e@pub.example',subject:'Re: hello',body});
  assert.equal(k('I had a look at your website and found it is not good enough for us. Sorry.'),'negative');
  assert.equal(k("Sorry, the site isn't really good enough to reference."),'negative');
  assert.equal(k('Our current source is not good enough, so which page of yours covers this?'),'neutral');
  assert.equal(k('The intro was not good enough, so I have added your guide there.'),'neutral');
});

test('a page titled for a year long gone is an old edition; evergreen, current and historical titles are not',()=>{
  const now=new Date('2026-12-21T00:00:00Z'),old=(t,h)=>oldEdition(t,h,now);
  for(const t of ['Great Health Goals to Live By in 2018','Best Running Apps (2021)','Top Planners [Updated 2020]','The 2019 Guide to Houseplants','Best CRM Tools for 2022 | Blog','Holiday Gifts - 2017'])assert.match(old(t)||'',/Old edition/,t);
  for(const t of ['Best Running Apps','Best Running Apps in 2026','Best Running Apps (2024)','Best Apps in 2018 (updated for 2026)','The 2000 Calorie Meal Plan','Tips for 2000 Steps a Day','What the Equality Act 2010 Means','Vision 2020 Explained','Excel 2019 Guide','A History of Running'])assert.equal(old(t),null,t);
  assert.equal(old('Best Running Apps in 2018','Best Running Apps in 2026'),null,'the heading was updated');
  assert.deepEqual(rejectionKind(old('Best Running Apps (2021)')),{kind:'page',code:'old_edition'});
});

test('a queued prospect whose page is an old edition is dropped before any credit or email',async()=>{
  const sent=[],checked=[],asset={site:'own.example',url:'https://own.example/pace',title:'Running Pace Calculator',type:'tool',description:'Works out a running pace.'},at=ago(0);
  const p={id:'a',domain:'blog.example',site:'own.example',page_url:'https://blog.example/goals/',title:'Running Goals',asset_url:asset.url,email:'editor@blog.example',email_source:'https://blog.example/contact/',qv:QUALIFY_VERSION,status:'ready',history:[]};
  const state={prospects:{a:p},reply_health:{status:'ok',checked_at:at},sent_reconciled_at:at,suppression:{},contacted:{}};
  const r=await runOutreach({state,assets:[asset],sites:[{domain:'own.example',topic:'running'}],writer:{write:async()=>{throw Error('no pitch may be written')}},log:()=>{},
    mailer:{authorizeRecipient:async q=>{checked.push(q);return {ok:false}},send:async m=>sent.push(m),draft:async()=>{}},
    config:{mode:'send',dailyLimit:5,followupDays:6,fromAddress:'owner@own.example',senderName:'Alex',gapMs:()=>0,sendWindow:false,
      fetchImpl:async()=>new Response('<html><head><title>Running Goals to Keep in 2018</title></head><body><main><h1>Running Goals to Keep in 2018</h1><p>Running links.</p></main></body></html>',{status:200,headers:{'content-type':'text/html'}})}});
  assert.equal(r.old_edition,1);assert.equal(p.status,'rejected');assert.deepEqual([sent.length,checked.length],[0,0]);
});

test('a draft still in Gmail for a publisher who said no is reported, never deleted, until it is gone',()=>{
  const mk=(id,status)=>P(id,status,[reply(status==='declined'?'negative':'neutral','No thanks.')]);
  const a=mk('a','declined'),b=mk('b','replied');for(const p of [a,b])p.history.push({type:'answer',via:'draft',at:ago(29),message_id:`<LF-${p.id}@own.example>`,to:p.email});
  const state={prospects:{a,b}},box=Object.assign([{messageId:'<lf-a@own.example>',inReplyTo:'',to:a.email},{messageId:'<lf-b@own.example>',inReplyTo:'',to:b.email}],{complete:true});
  assert.equal(verifyDrafts(state,{drafts:box}).stale,1);assert.ok(a.stale_draft_at);assert.equal(b.stale_draft_at,undefined);
  const s=replySignals(state);assert.equal(s.stale_drafts,1);
  assert.ok(diagnose({signals:s}).some(x=>x.code==='draft_after_no'));
  assert.equal(verifyDrafts(state,{drafts:null}).stale,0);assert.ok(a.stale_draft_at,'an unreadable folder proves nothing');
  verifyDrafts(state,{drafts:Object.assign([],{complete:true})});assert.equal(a.stale_draft_at,undefined);
});

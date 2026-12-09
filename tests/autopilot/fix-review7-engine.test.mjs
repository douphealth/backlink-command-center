// Review 7, engine. No network: IMAP and mail are injected.
//  R7E-1  an opt-out that matches a prospect (an older one on the sender's own host, by its domain, its address or its thread)
//         is that publisher's opt-out all the same: every host of the publisher we emailed is suppressed, its parent or
//         subdomain included, with the addresses we wrote to there, exactly as for an opt-out that matches no prospect (R6E-1).
//         So a follow-up to the parent we pitched last week never goes out in the same cycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import {processReplies,runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {isSuppressed} from '../../scripts/autopilot/recipient-policy.mjs';

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
const SITE='mysite.example',ME=`me@${SITE}`;
const pitched=(id,domain,email,days,extra={})=>({id,site:SITE,domain,page_url:`https://${domain}/p-${id}/`,email,status:'sent',qv:99,asset_url:`https://${SITE}/g/`,asset_title:'G',
  history:[{type:'initial',mode:'send',to:email,at:ago(days),message_id:`<lf-${id}@${SITE}>`,subject:`A guide for your readers ${id}`,sender_name:'Sam'}],...extra});
/** An older prospect on news.pub.example: emailed 200 days ago, or only given to the owner as a contact-form message 160 days ago. */
const older=how=>how==='form'
  ?{id:'old',site:SITE,domain:'news.pub.example',page_url:'https://news.pub.example/x/',status:'form_submitted',qv:99,asset_url:`https://${SITE}/g/`,history:[{type:'form_prepared',at:ago(160)}]}
  :pitched('old','news.pub.example','tips@news.pub.example',200,{status:'followed_up',no_followup:true});
/** pub.example was pitched 8 days ago (its follow-up is due); then `msg` arrives. Real processReplies, then the real runOutreach. */
async function cycle({prospects,contacted,msg}){
  const state={prospects:Object.fromEntries(prospects.map(p=>[p.id,p])),contacted,suppression:{}};
  const imap={recentHeaders:async()=>Object.assign([{uid:'1',messageId:`<m1@${msg.from.split('@')[1]}>`,date:new Date().toUTCString(),inReplyTo:'',references:'',autoSubmitted:'',...msg}],{complete:true})};
  const stats=await processReplies({state,imap,self:ME});
  state.reply_health={status:'ok',checked_at:iso()};state.sent_reconciled_at=iso();
  const sent=[];
  await runOutreach({state,assets:[{url:`https://${SITE}/g/`,title:'G'}],sites:[{domain:SITE,topic:'g'}],writer:{write:async()=>({subject:'s',body:'hello'})},
    mailer:{send:async m=>sent.push(m.to),draft:async()=>{}},config:{mode:'send',dailyLimit:20,followupDays:6,fromAddress:ME,senderName:'Sam',gapMs:()=>0,sendWindow:false}});
  return {state,stats,sent};
}
const OPT_OUT={subject:'unsubscribe',body:'Please unsubscribe us and do not contact our writers again.'};

for(const [name,how,msg] of [
  ['a fresh email from the subdomain, matched to an older emailed prospect there','email',{from:'managing.editor@news.pub.example',...OPT_OUT}],
  ['a fresh email from the subdomain, matched to an older contact-form prospect there','form',{from:'managing.editor@news.pub.example',...OPT_OUT}],
  ['a reply in the old thread from the address we wrote to on the subdomain','email',{from:'tips@news.pub.example',subject:'Re: A guide for your readers old',inReplyTo:`<lf-old@${SITE}>`,body:OPT_OUT.body}],
  ['a reply from the old address without thread headers (matched by address)','email',{from:'tips@news.pub.example',subject:'Your emails',body:'Please remove us from your list.'}],
])
  test(`R7E-1: ${name}: the parent we pitched last week is suppressed and gets no follow-up`,async()=>{
    const recent=pitched('new','pub.example','ed@pub.example',8);
    const {state,stats,sent}=await cycle({prospects:[older(how),recent],contacted:{'news.pub.example':ago(200),'pub.example':ago(8)},msg});
    assert.equal(stats.negative,1,'matched to a prospect');assert.equal(stats.unmatched_optouts||0,0);
    assert.equal(state.prospects.old.status,'declined');
    assert.ok(state.suppression['news.pub.example'],'the sender\'s host');
    assert.ok(state.suppression['pub.example'],'and the parent we emailed: one publisher');
    assert.ok(state.suppression['ed@pub.example'],'and the address we wrote to there');
    assert.equal(isSuppressed(state,'ed@pub.example','pub.example'),true);
    assert.deepEqual(sent,[],'no follow-up to ed@pub.example');
    assert.notEqual(recent.status,'followed_up');
  });

test('R7E-1: control: the same opt-out with no older prospect on the subdomain (unmatched path) suppresses the parent too',async()=>{
  const {state,stats,sent}=await cycle({prospects:[pitched('new','pub.example','ed@pub.example',8)],contacted:{'news.pub.example':ago(200),'pub.example':ago(8)},msg:{from:'managing.editor@news.pub.example',...OPT_OUT}});
  assert.equal(stats.unmatched_optouts,1);assert.ok(state.suppression['pub.example']);assert.deepEqual(sent,[]);
});

test('R7E-1: an opt-out in the thread of the parent we pitched suppresses the subdomain we emailed too',async()=>{
  const sub=pitched('sub','blog.pub.example','writer@blog.pub.example',9);
  const {state,sent}=await cycle({prospects:[pitched('new','pub.example','ed@pub.example',8),sub],contacted:{'blog.pub.example':ago(9),'pub.example':ago(8)},
    msg:{from:'ed@pub.example',subject:'Re: A guide for your readers new',inReplyTo:`<lf-new@${SITE}>`,body:'No thanks, please remove us from your list.'}});
  assert.ok(state.suppression['blog.pub.example']);assert.ok(state.suppression['writer@blog.pub.example']);
  assert.deepEqual(sent,[]);
});

test('R7E-1: a matched opt-out never suppresses a sibling subdomain (another blogger on the same platform), nor our own address',async()=>{
  const jane=pitched('jane','jane.platform.example','jane@jane.platform.example',8),bob=pitched('bob','bob.platform.example','bob@bob.platform.example',8);
  // Our own address in a history entry (a copy to ourselves) is never suppressed.
  jane.history.push({type:'answer',to:ME,at:ago(7)});
  const {state,sent}=await cycle({prospects:[jane,bob],contacted:{'jane.platform.example':ago(8),'bob.platform.example':ago(8)},
    msg:{from:'jane@jane.platform.example',subject:'Re: A guide for your readers jane',inReplyTo:`<lf-jane@${SITE}>`,body:'Please remove me from your list.'}});
  assert.ok(state.suppression['jane.platform.example']);
  assert.equal(state.suppression['bob.platform.example'],undefined);assert.equal(state.suppression['platform.example'],undefined);
  assert.equal(state.suppression[ME],undefined);
  assert.deepEqual(sent,['bob@bob.platform.example'],'bob is another publisher: his follow-up goes out');
});

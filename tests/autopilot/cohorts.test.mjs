// Closed-loop learning per unique publisher, the exchange diagnosis, and footprints weighed by outcomes, not readiness alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {publisherCohorts,exchangeDiagnosis,MATURE_DAYS} from '../../scripts/autopilot/cohorts.mjs';
import {footprintYield,OUTCOME_MIN} from '../../scripts/autopilot/prospect.mjs';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString();
const sent=(d,extra={})=>({type:'initial',at:ago(d),mode:'send',...extra});
const P=(id,domain,status,history,extra={})=>({id,domain,site:'own.example',status,history,...extra});

test('outcomes count each publisher once, in its best outcome, on matured publishers only, with intervals',()=>{
  const state={suppression:{'opt.example':{reason:'Opt-out',at:ago(1)}},ledger:[{cost:1.5},{cost:0.5}],prospects:{
    a1:P('a1','a.example','sent',[sent(40)]),a2:P('a2','www.a.example','positive',[sent(39),{type:'reply',at:ago(30)}]),   // one publisher: positive
    b:P('b','b.example','replied',[sent(40),{type:'followup',at:ago(33),mode:'send'},{type:'reply',at:ago(30)}]),          // reply after follow-up
    c:P('c','c.example','won',[sent(60),{type:'reply',at:ago(55)}]),
    d:P('d','d.example','sent',[sent(5)]),                                                                                    // not matured
    e:P('e','opt.example','declined',[sent(30),{type:'reply',at:ago(29)}]),
    f:P('f','f.example','drafted',[{type:'initial',at:ago(40),mode:'draft'}]),                                                   // a draft is not a pitch
    g:P('g','g.example','ready',[])},
    backlinks:{
      1:{state:'live',source_domain:'c.example',origin:'outreach',nofollow:false,sponsored:false,ugc:false,placement:'content'},
      2:{state:'live',source_domain:'s.example',origin:'won_elsewhere',nofollow:false,sponsored:true,ugc:false,placement:'content'},
      3:{state:'live',source_domain:'x.example',origin:'existing',nofollow:false,sponsored:false,ugc:false,placement:'content'},
      4:{state:'live',source_domain:'y.example',origin:'exchange',nofollow:false,sponsored:false,ugc:false,placement:'content'},
      5:{state:'lost',source_domain:'z.example',origin:'outreach',nofollow:false,sponsored:false,ugc:false,placement:'content'}}};
  const o=publisherCohorts(state);
  assert.equal(o.publishers_contacted,5,'a, b, c, d, opt (the draft and the ready one are not contacted)');
  assert.equal(o.matured,4);assert.equal(o.replied,4);assert.equal(o.positive,2);assert.equal(o.won,1);assert.equal(o.declined,1);assert.equal(o.opted_out,1);
  assert.deepEqual(o.replies_after,{first_pitch:3,followup:1});
  assert.equal(o.reply_rate.n,4);assert.ok(o.reply_rate.low<1&&o.reply_rate.high===1);
  assert.equal(o.exploratory,true,'4 matured publishers is below the sample threshold');
  assert.deepEqual(o.links,{earned_editorial_domains:1,earned_qualified_domains:1,earned_other_domains:0,existing_domains:1,exchange_domains:1});
  assert.equal(o.dataforseo_usd_total,2);assert.equal(o.dataforseo_usd_per_earned_domain,2);
  assert.equal(Object.values(o.by_cohort).reduce((n,c)=>n+c.contacted,0),5);
  assert.doesNotMatch(JSON.stringify(o),/example|@|https?:/,'counts only');
  assert.equal(publisherCohorts({prospects:{}}).dataforseo_usd_per_earned_domain,null);
  assert.equal(MATURE_DAYS,21);
});

test('exchange diagnosis: offered vs not offered matured publishers, offers by channel, status and score; replies placed around the offer',()=>{
  const x=(status,via,score,offered)=>({exchange:{status,via,score,offered_at:ago(offered)}});
  const state={prospects:{
    a:P('a','a.example','sent',[sent(40)],x('lapsed','email',8,39)),
    b:P('b','b.example','replied',[sent(40),{type:'reply',at:ago(38)}],x('declined','email',16,37)),
    c:P('c','c.example','replied',[sent(40),{type:'reply',at:ago(30)}],x('offered','form',12,35)),
    d:P('d','d.example','replied',[sent(40),{type:'reply',at:ago(35)}]),
    e:P('e','e.example','sent',[sent(40)])}};
  const r=exchangeDiagnosis(state);
  assert.equal(r.offers,3);assert.deepEqual(r.by_via,{email:2,form:1});assert.deepEqual(r.by_status,{lapsed:1,declined:1,offered:1});
  assert.deepEqual(r.score_buckets,{below_10:1,from_10_to_14:1,from_15:1,unknown:0});
  assert.equal(r.reply_before_offer,1);assert.equal(r.reply_after_offer,1);assert.equal(r.no_reply,1);
  assert.equal(r.offered_publishers.matured,3);assert.equal(r.offered_publishers.replied,2);assert.equal(r.not_offered_publishers.matured,2);assert.equal(r.not_offered_publishers.replied,1);
  assert.equal(r.exploratory,true);assert.doesNotMatch(JSON.stringify(r),/example/);
});

test('footprints: readiness alone does not steer searches; outcomes do once enough publishers were contacted, within bounds',()=>{
  const sites=[{domain:'own.example',topic:'running'}];
  const mk=(n,fp,status,replyEvery=0)=>Object.fromEntries(Array.from({length:n},(_,i)=>[`${fp}${i}`,{id:`${fp}${i}`,domain:`${fp}${i}.example`,site:'own.example',email:`e@${fp}${i}.example`,footprint:fp,
    status:replyEvery&&i%replyEvery===0?'replied':status}]));
  // Footprint "busy" finds many ready prospects that never answer; "quiet" finds fewer that do.
  const state={queries:{},prospects:{...mk(40,'busy','sent'),...mk(25,'quiet','sent',2)}};
  for(let i=0;i<10;i++)state.queries[`own.example|q${i}`]=1;
  const y=footprintYield(state,sites);
  assert.equal(y.busy.contacted,40);assert.equal(y.busy.replied,0);assert.equal(y.quiet.replied,13);
  assert.ok(y.busy.lift<1&&y.busy.lift>=0.5,`busy lift ${y.busy.lift}`);assert.ok(y.quiet.lift>1&&y.quiet.lift<=2,`quiet lift ${y.quiet.lift}`);
  const few={queries:{},prospects:mk(OUTCOME_MIN-1,'new','sent')};
  assert.equal(footprintYield(few,sites).new.lift,1,'below the minimum: neutral');
  const dup={queries:{},prospects:{a:{domain:'one.example',footprint:'f',status:'sent',email:'a@one.example'},b:{domain:'one.example',footprint:'f',status:'replied',email:'b@one.example'}}};
  assert.equal(footprintYield(dup,sites).f.contacted,1,'one publisher counts once');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {impactWindows,measureLinkImpact,linkImpactSummary,IMPACT_NOTE} from '../../scripts/autopilot/impact.mjs';

const NOW=Date.parse('2026-12-03T12:00:00Z');
const SITES=[{domain:'a.com'},{domain:'b.com'}];
/** A fake Search Console client: page rows and site totals depend on the window (before the link date vs after). */
function fakeGsc({props={'a.com':'sc-domain:a.com'},fail=false}={}){
  const q=[];
  return {q,property:d=>props[d]||null,query:async(prop,b)=>{q.push({prop,...b});if(fail)throw Object.assign(new Error('x'),{code:'quota'});
    const before=b.startDate<'2026-10-15';
    if(!b.dimensions)return {rows:[{clicks:before?1000:1100,impressions:50000}]};
    return {rows:[{keys:['https://a.com/guide/'],clicks:before?20:40,impressions:900,position:before?14:9},{keys:['https://a.com/guide/sub/'],clicks:99,impressions:99,position:1},
      {keys:['https://a.com/guide?utm_source=x'],clicks:0,impressions:0,position:0}]}}};
}
const won=(id,o={})=>({id,site:'a.com',status:'won',page_url:`https://pub-${id}.example.org/post`,won:{target:'https://a.com/guide?utm_source=newsletter',anchor:'guide',rel:'follow',found_at:'2026-10-15T08:00:00Z',checked_at:'2026-12-01T00:00:00Z'},...o});

test('GA-4: exact windows: before found-28d..found-1d, after found+7d..found+34d; complete 3 days after the after window',()=>{
  const w=impactWindows('2026-10-15T08:00:00Z',{now:NOW});
  assert.deepEqual(w.before,{from:'2026-09-17',to:'2026-10-14',days:28});
  assert.deepEqual(w.after,{from:'2026-10-22',to:'2026-11-18',days:28});
  assert.equal(w.measurable_from,'2026-11-21');assert.equal(w.complete,true);
  assert.equal(impactWindows('2026-10-15',{now:Date.parse('2026-11-20T23:00:00Z')}).complete,false);
  assert.equal(impactWindows('2026-10-15',{now:Date.parse('2026-11-21T00:00:00Z')}).complete,true);
  assert.equal(impactWindows(null,{now:NOW}),null);assert.equal(impactWindows('not a date',{now:NOW}),null);
  // A lost link: the after window ends the day before it was lost.
  const lost=impactWindows('2026-10-15',{now:NOW,lost_at:'2026-11-01T10:00:00Z'});
  assert.deepEqual(lost.after,{from:'2026-10-22',to:'2026-10-31',days:10});assert.equal(lost.measurable_from,'2026-11-03');
  assert.equal(impactWindows('2026-10-15',{now:NOW,lost_at:'2026-10-20'}).after,null,'lost before the after window opened');
});

test('GA-4: an observed record with a site control; normUrl matching ignores utm_ and a sibling path; 4 queries, then frozen',async()=>{
  const gsc=fakeGsc(),state={prospects:{p1:won('p1')}};
  const st=await measureLinkImpact({state,gsc,sites:SITES,now:NOW});
  const r=state.prospects.p1.link_impact;
  assert.equal(r.kind,'observed');assert.equal(r.note,IMPACT_NOTE);assert.match(r.note,/not proof/);
  assert.deepEqual(r.windows.before,{from:'2026-09-17',to:'2026-10-14',days:28});
  assert.deepEqual(r.page,{before:{clicks:20,impressions:900,position:14},after:{clicks:40,impressions:900,position:9}},'the /guide/sub/ row is not counted; the utm row adds 0');
  assert.deepEqual(r.site,{before:{clicks:1000,impressions:50000},after:{clicks:1100,impressions:50000}});
  assert.equal(r.change.page_clicks,1);assert.equal(r.change.site_clicks,0.1);assert.equal(r.clicks_up,true);
  assert.equal(gsc.q.length,4);assert.equal(st.queries,4);
  const pageQ=gsc.q.find(x=>x.dimensions);assert.deepEqual(pageQ.dimensionFilterGroups,[{filters:[{dimension:'page',operator:'contains',expression:'/guide'}]}]);
  // Next cycle: complete windows are frozen and never re-queried.
  const again=await measureLinkImpact({state,gsc,sites:SITES,now:NOW+864e5});
  assert.equal(gsc.q.length,4);assert.equal(again.queries,0);assert.equal(state.prospects.p1.link_impact.measured_at,r.measured_at);
});

test('GA-4: pending with measurable_from; not_attributable without found_at or for already_linked; no_data without a property or a client',async()=>{
  const gsc=fakeGsc();
  const state={prospects:{
    pend:won('pend',{won:{target:'https://a.com/guide/',found_at:'2026-11-20T00:00:00Z'}}),
    nodate:won('nodate',{won:{target:'https://a.com/guide/'}}),
    already:{id:'already',site:'a.com',status:'already_linked',existing_link:{url:'https://a.com/guide/',anchor:'x',rel:'follow'}},
    other:won('other',{won:{target:'https://b.com/x',found_at:'2026-09-01T00:00:00Z'}}),
    foreign:won('foreign',{won:{target:'https://elsewhere.example.net/x',found_at:'2026-09-01T00:00:00Z'}}),
    sent:{id:'sent',status:'sent'},
  }};
  await measureLinkImpact({state,gsc,sites:SITES,now:NOW});
  const k=id=>state.prospects[id].link_impact;
  assert.equal(k('pend').kind,'pending');assert.equal(k('pend').measurable_from,'2026-12-27');
  assert.equal(k('nodate').kind,'not_attributable');assert.equal(k('nodate').reason,'no_first_seen_date');
  assert.equal(k('already').kind,'not_attributable');assert.equal(k('already').reason,'link_predates_first_observation');
  assert.equal(k('other').kind,'no_data');assert.equal(k('other').reason,'no_search_console_property');
  assert.equal(k('foreign').kind,'not_attributable');assert.equal(k('foreign').reason,'target_not_ours');
  assert.equal(state.prospects.sent.link_impact,undefined);
  assert.equal(gsc.q.length,0,'none of these needs a query');
  const s2={prospects:{p1:won('p1')}};await measureLinkImpact({state:s2,gsc:null,sites:SITES,now:NOW});
  assert.equal(s2.prospects.p1.link_impact.kind,'no_data');assert.equal(s2.prospects.p1.link_impact.reason,'search_console_not_connected');
});

test('GA-4: a lost link is measured on the clipped window; lost before the window is not attributable',async()=>{
  const gsc=fakeGsc();
  const lost=won('l1',{status:'lost',history:[{type:'won',at:'2026-10-15T08:00:00Z'},{type:'lost',at:'2026-11-01T10:00:00Z'}]});
  const early=won('l2',{status:'lost',history:[{type:'lost',at:'2026-10-18T00:00:00Z'}]});
  const state={prospects:{l1:lost,l2:early}};
  await measureLinkImpact({state,gsc,sites:SITES,now:NOW});
  const r=state.prospects.l1.link_impact;
  assert.equal(r.kind,'observed');assert.deepEqual(r.windows.after,{from:'2026-10-22',to:'2026-10-31',days:10});
  assert.ok(gsc.q.some(x=>x.startDate==='2026-10-22'&&x.endDate==='2026-10-31'));
  // Changes are per day, so a shorter window compares fairly: page 20/28 -> 40/10 per day.
  assert.equal(r.change.page_clicks,Number(((40/10)/(20/28)-1).toFixed(3)));
  assert.equal(state.prospects.l2.link_impact.kind,'not_attributable');assert.equal(state.prospects.l2.link_impact.reason,'lost_before_window');
});

test('GA-4: a failed query keeps the link unmeasured (retried next cycle); the budget caps queried links',async()=>{
  const bad=fakeGsc({fail:true}),state={prospects:{p1:won('p1')}};
  const st=await measureLinkImpact({state,gsc:bad,sites:SITES,now:NOW});
  assert.equal(state.prospects.p1.link_impact.kind,'no_data');assert.equal(state.prospects.p1.link_impact.error,'quota');assert.equal(st.errors,1);
  const ok=fakeGsc();await measureLinkImpact({state,gsc:ok,sites:SITES,now:NOW});
  assert.equal(state.prospects.p1.link_impact.kind,'observed');
  const many={prospects:Object.fromEntries(['x1','x2','x3'].map(id=>[id,won(id)]))},g=fakeGsc();
  const s3=await measureLinkImpact({state:many,gsc:g,sites:SITES,now:NOW,max:2});
  assert.equal(s3.measured,2);assert.equal(g.q.length,8);
  assert.equal(Object.values(many.prospects).filter(p=>p.link_impact?.kind==='observed').length,2);
});

test('GA-4: GA4 referral sessions from the publisher host to the target page, from the link date to yesterday, once a day',async()=>{
  const calls=[];
  const ga4={properties:{'a.com':'properties/123'},session:{call:async(url,body)=>{calls.push({url,body});
    return {dimensionHeaders:[{name:'sessionSource'}],metricHeaders:[{name:'sessions'},{name:'keyEvents'}],rows:[{dimensionValues:[{value:'pub-p1.example.org'}],metricValues:[{value:'4'},{value:'1'}]}]}}}};
  const state={prospects:{p1:won('p1')}};
  await measureLinkImpact({state,gsc:fakeGsc(),ga4,sites:SITES,now:NOW});
  const r=state.prospects.p1.link_impact;
  assert.deepEqual(r.referral,{sessions:4,key_events:1,from:'2026-10-15',to:'2026-12-02',day:'2026-12-03'});
  assert.equal(calls.length,1);assert.match(calls[0].url,/properties\/123:runReport$/);
  const f=JSON.stringify(calls[0].body.dimensionFilter);
  assert.match(f,/sessionMedium/);assert.match(f,/referral/);assert.match(f,/pub-p1\.example\.org/);assert.match(f,/www\.pub-p1\.example\.org/);assert.match(f,/"\/guide"/);
  await measureLinkImpact({state,gsc:fakeGsc(),ga4,sites:SITES,now:NOW+3600e3});
  assert.equal(calls.length,1,'once per UTC day');
  // Without GA4 the GSC record is still made and carries no referral numbers.
  const s2={prospects:{p1:won('p1')}};await measureLinkImpact({state:s2,gsc:fakeGsc(),sites:SITES,now:NOW});
  assert.equal(s2.prospects.p1.link_impact.referral,undefined);
});

test('GA-4: the public summary is counts only: no publisher host, page or target',async()=>{
  const ga4={properties:{'a.com':'properties/123'},session:{call:async()=>({dimensionHeaders:[{name:'sessionSource'}],metricHeaders:[{name:'sessions'},{name:'keyEvents'}],rows:[{dimensionValues:[{value:'pub-p1.example.org'}],metricValues:[{value:'4'},{value:'1'}]}]})}};
  const state={prospects:{p1:won('p1'),p2:won('p2',{won:{target:'https://a.com/guide/',found_at:'2026-11-25T00:00:00Z'}}),
    p3:{id:'p3',status:'already_linked',existing_link:{url:'https://a.com/guide/'}},p4:won('p4',{won:{target:'https://b.com/x',found_at:'2026-09-01T00:00:00Z'}}),p5:won('p5')}};
  await measureLinkImpact({state,gsc:fakeGsc(),ga4,sites:SITES,now:NOW,max:1});
  const s=linkImpactSummary(state);
  assert.deepEqual(s,{links:5,won:4,lost:0,already_linked:1,observed:1,pending:1,no_data:1,not_attributable:1,unmeasured:1,referral_sessions:4,referral_key_events:1,
    pages_clicks_up:1,pages_clicks_not_up:0,basis:'observed',note:IMPACT_NOTE});
  const j=JSON.stringify(s);
  for(const bad of ['example.org','a.com','b.com','guide','pub-'])assert.equal(j.includes(bad),false,bad);
  assert.equal(linkImpactSummary({prospects:{}}).links,0);assert.equal(linkImpactSummary(null),null);
});

// v8 BL-1..BL-4 + ACQ-LL-1: checkLinks reads only the page's content (a followed link preferred), a cut or challenged page is
// unverifiable, a link is lost only on a second miss 3+ days after the first (with a reason), a lost link found again is
// recovered (not a new win), pages that do not answer back off, and links found while prospecting are monitored too.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkLinks,backlinkOf} from '../../scripts/autopilot/outreach.mjs';
import {fetchPage} from '../../scripts/autopilot/util.mjs';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString(),inDays=t=>(Date.parse(t)-Date.now())/DAY;
const OURS=['gearuptofit.com','gearuptogrow.com'];
const resp=(body,{status=200,headers={}}={})=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8',...headers}});
const page=(main,{footer='',after=''}={})=>`<!doctype html><html><head><title>Running guide</title></head><body><nav><a href="/">Home</a></nav><main><article><h1>Guide</h1><p>${'Words about running and shoes. '.repeat(40)}</p>${main}</article>${after}</main><footer>${footer}</footer></body></html>`;
const A='<a href="https://gearuptofit.com/shoe-finder/">Shoe Finder</a>';
const sent=(extra={})=>({id:'p1',site:'gearuptofit.com',domain:'pub.example',page_url:'https://pub.example/guide/',status:'sent',history:[{type:'initial',at:ago(10),mode:'send'}],...extra});
const won=(extra={},w={})=>sent({status:'won',won:{target:'https://gearuptofit.com/shoe-finder',anchor:'Shoe Finder',rel:'follow',found_at:ago(40),checked_at:ago(20),...w},...extra});
/** A fetch serving one body (or a Response factory) and counting calls. */
const serve=body=>{const f=async u=>{f.calls.push(String(u));return typeof body==='function'?body(String(u)):resp(body)};f.calls=[];return f};
const run=(state,f,o={})=>checkLinks({state,ourDomains:OURS,fetchImpl:f,...o});
/** Simulates `d` days passing for a prospect's own clocks. */
const later=(p,d)=>{for(const o of [p,p.won,p.existing_link,p.link_check])if(o)for(const k of ['missing_since','checked_at','next_link_check','at','last_seen_at','lost_at'])
  if(typeof o[k]==='string')o[k]=new Date(Date.parse(o[k])-d*DAY).toISOString()};

test('BL-1: a footer-only link and a comment link are not won; placement is recorded',async()=>{
  const state={prospects:{p1:sent()}};
  let r=await run(state,serve(page('<p>No link in the article.</p>',{footer:`Blogroll: ${A.replace('Shoe Finder','blogroll')}`})));
  const p=state.prospects.p1;
  assert.equal(r.won,0);assert.equal(p.status,'sent');assert.equal(p.won,undefined);assert.equal(p.link_check.placement,'boilerplate');assert.equal(r.boilerplate,1);
  const q=sent();
  r=await run({prospects:{q}},serve(page('<p>Article.</p>',{after:'<div class="comments"><p>Nice! <a href="https://gearuptofit.com/" rel="nofollow ugc">me</a></p></div>'})));
  assert.equal(r.won,0);assert.equal(q.status,'sent');assert.equal(q.link_check.placement,'boilerplate');
});

test('BL-1: a followed link wins over a nofollow one; rel flags are stored; a link to the pitched site comes first',async()=>{
  const p=sent();
  await run({prospects:{p}},serve(page('<p>See <a rel="nofollow noopener" href="https://gearuptofit.com/shoe-finder/">this</a> and <a href="https://gearuptofit.com/shoe-finder/">Shoe Finder</a>.</p>')));
  assert.equal(p.status,'won');assert.equal(p.won.rel,'follow');assert.deepEqual(p.won.rel_flags,{nofollow:false,sponsored:false,ugc:false});assert.equal(p.won.placement,'content');
  assert.equal(p.won.anchor,'Shoe Finder');
  const q=sent();
  await run({prospects:{q}},serve(page('<p><a href="https://gearuptogrow.com/srs/">SRS</a> and <a rel="sponsored" href="https://gearuptofit.com/pace/">Pace</a></p>')));
  assert.equal(q.won.target,'https://gearuptofit.com/pace','the pitched site first, even when its link is not followed');
  assert.deepEqual(q.won.rel_flags,{nofollow:false,sponsored:true,ugc:false});
  const c=sent();
  await run({prospects:{c}},serve(page('<p><a href="https://gearuptogrow.com/srs/">SRS</a></p>')));
  assert.equal(c.status,'won','a link to another of our sites still counts');assert.equal(c.won.target,'https://gearuptogrow.com/srs');
});

test('BL-2: fetchPage flags a body cut at the cap; a miss past the cap is unverifiable and the won link stays won',async()=>{
  const chunk=16384,filler='<p>'+'x'.repeat(chunk-7)+'</p>';
  const big=(link,where)=>()=>{const parts=[`<html><head><title>Big</title></head><body><main>`];
    for(let i=0;i<55;i++)parts.push(i===where?`<p>${link}</p>`+filler.slice(link.length+7):filler);parts.push('</main></body></html>');
    const enc=new TextEncoder();let i=0;
    return new Response(new ReadableStream({pull(c){if(i<parts.length)c.enqueue(enc.encode(parts[i++]));else c.close()}}),{status:200,headers:{'content-type':'text/html'}})};
  const end=big(A,54);
  const res=await fetchPage('https://pub.example/guide/',{fetchImpl:end,maxBytes:800000});
  assert.equal(res.truncated,true);assert.ok(res.body.length<900000);
  const p=won();
  const r=await run({prospects:{p}},serve(end));
  assert.equal(p.status,'won');assert.equal(p.won.missing_since,undefined);assert.equal(r.unverifiable,1);assert.equal(r.truncated,1);assert.equal(r.lost,0);
  assert.equal(p.link_check.truncated,true);
  const q=won();
  const r2=await run({prospects:{q}},serve(big(A,3)));
  assert.equal(q.status,'won');assert.equal(r2.unverifiable,0);assert.ok(Date.parse(q.won.checked_at)>Date.now()-60e3,'a link inside the cap is found');
});

test('ACQ-LL-1: a 200 challenge page is unverifiable, never a miss',async()=>{
  const p=won();
  const r=await run({prospects:{p}},serve('<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>'));
  assert.equal(p.status,'won');assert.equal(p.won.missing_since,undefined);assert.equal(r.unverifiable,1);assert.equal(r.challenge,1);assert.equal(p.link_check.reason,'challenge');
});

test('BL-3: one miss marks the link missing (not lost); a second miss 3+ days later makes it lost with a reason',async()=>{
  const p=won(),state={prospects:{p}},none=serve(page('<p>No link any more.</p>'));
  let r=await run(state,none);
  assert.equal(p.status,'won');assert.equal(r.lost,0);assert.equal(r.missing,1);assert.ok(p.won.missing_since);assert.equal(p.won.missing_reason,'link_removed');
  assert.ok(Math.abs(inDays(p.next_link_check)-3)<0.01,'checked again in 3 days');
  r=await run(state,none);assert.equal(none.calls.length,1,'not before then');
  // A day later (forced due): still missing, the 3-day clock is kept.
  later(p,1);p.next_link_check=ago(0.001);r=await run(state,none);
  assert.equal(p.status,'won');assert.equal(r.lost,0);assert.ok(inDays(p.next_link_check)>1.9);
  later(p,2.1);p.next_link_check=ago(0.001);r=await run(state,none);
  assert.equal(p.status,'lost');assert.equal(r.lost,1);assert.equal(p.won.lost_reason,'link_removed');assert.ok(p.won.lost_at);
  const h=p.history.at(-1);assert.equal(h.type,'lost');assert.equal(h.reason,'link_removed');
});

test('BL-3: a hit clears the miss; a redirect to another page is the reason',async()=>{
  const p=won(),state={prospects:{p}};
  await run(state,serve(page('<p>No link.</p>')));assert.ok(p.won.missing_since);
  later(p,3.5);p.next_link_check=ago(0.001);
  await run(state,serve(page(`<p>${A}</p>`)));
  assert.equal(p.status,'won');assert.equal(p.won.missing_since,undefined);assert.equal(p.won.missing_reason,undefined);assert.ok(p.won.last_seen_at);
  const q=won({id:'q'}),moved=serve(u=>u.endsWith('/guide/')?new Response('',{status:301,headers:{location:'https://pub.example/'}}):resp(page('<p>Home page.</p>')));
  await run({prospects:{q}},moved);assert.equal(q.won.missing_reason,'redirected');
  later(q,3.5);q.next_link_check=ago(0.001);await run({prospects:{q}},moved);
  assert.equal(q.status,'lost');assert.equal(q.won.lost_reason,'redirected');assert.equal(q.history.at(-1).reason,'redirected');
});

test('BL-3: a lost link found again is recovered, not a new win; lost links are re-checked for 180 days whatever the first-contact age',async()=>{
  const p=won({status:'lost',history:[{type:'initial',at:ago(200),mode:'send'},{type:'won',at:ago(40)},{type:'lost',at:ago(10)}]},{lost_at:ago(10)});
  p.next_link_check=ago(1);const found=p.won.found_at;
  const f=serve(page(`<p>${A}</p>`)),r=await run({prospects:{p}},f);
  assert.equal(f.calls.length,1,'a contact 200 days ago does not stop the re-check');
  assert.equal(p.status,'won');assert.equal(r.won,0);assert.equal(r.recovered,1);assert.equal(p.history.at(-1).type,'recovered');
  assert.equal(p.won.found_at,found,'found_at is kept');
  assert.equal(p.won.lost_at,undefined);assert.ok(p.won.recovered_at);
  // An older record: no lost_at on p.won, the loss is read from the history.
  const old=won({status:'lost',history:[{type:'initial',at:ago(300),mode:'send'},{type:'lost',at:ago(30)}]});old.next_link_check=ago(1);
  const g=serve(page('<p>No link.</p>'));await run({prospects:{old}},g);assert.equal(g.calls.length,1);assert.equal(old.status,'lost');
  assert.ok(inDays(old.next_link_check)>6,'a lost link is re-read weekly at most');
  // Lost more than 180 days ago: left alone.
  const stale=won({status:'lost',history:[{type:'initial',at:ago(400),mode:'send'},{type:'lost',at:ago(190)}]},{lost_at:ago(190)});stale.next_link_check=ago(1);
  const s=serve(page(`<p>${A}</p>`));await run({prospects:{stale}},s);assert.equal(s.calls.length,0);
});

test('BL-4: a won page that does not answer 200 backs off 4, 8, 16, 30 days',async()=>{
  const p=won(),state={prospects:{p}},f=serve(()=>resp('Forbidden',{status:403}));
  await run(state,f);assert.equal(f.calls.length,1);assert.equal(p.link_check.fails,1);assert.ok(Math.abs(inDays(p.next_link_check)-4)<0.01);
  await run(state,f);assert.equal(f.calls.length,1,'not again on the next cycle');
  for(const want of [8,16,30,30]){p.next_link_check=ago(0.001);await run(state,f);assert.ok(Math.abs(inDays(p.next_link_check)-want)<0.01,`${want}`)}
  assert.equal(f.calls.length,5);assert.equal(p.status,'won');
  // A 200 resets the streak.
  p.next_link_check=ago(0.001);await run(state,serve(page(`<p>${A}</p>`)));assert.equal(p.link_check.fails,undefined);
});

test('ACQ-LL-1: links found while prospecting are monitored every 30 days (at most 15 a cycle), with first and last seen',async()=>{
  const ex=(id,extra={})=>({id,site:'gearuptofit.com',domain:`${id}.example`,page_url:`https://${id}.example/list/`,status:'already_linked',found_at:ago(60),history:[],
    existing_link:{url:'https://gearuptofit.com/shoe-finder',anchor:'Shoe Finder',rel:''},...extra});
  const p=ex('e1'),state={prospects:{e1:p}},f=serve(page(`<p>${A}</p>`));
  let r=await run(state,f);
  assert.equal(f.calls.length,1);assert.equal(r.existing_checked,1);assert.equal(r.won,0,'an existing link is not a win');assert.equal(p.status,'already_linked');
  assert.ok(p.existing_link.last_seen_at);assert.equal(p.existing_link.first_seen_at,p.found_at);assert.equal(p.existing_link.placement,'content');
  await run(state,f);assert.equal(f.calls.length,1,'not again within 30 days');
  later(p,31);const none=serve(page('<p>Gone.</p>'));
  r=await run(state,none);assert.equal(none.calls.length,1);assert.ok(p.existing_link.missing_since);assert.equal(backlinkOf(p).state,'missing');
  later(p,3.5);p.next_link_check=ago(0.001);r=await run(state,none);
  assert.equal(p.status,'already_linked','the publisher is still never pitched');assert.ok(p.existing_link.lost_at);assert.equal(p.existing_link.lost_reason,'link_removed');
  assert.equal(r.existing_lost,1);assert.equal(r.lost,0);assert.deepEqual([backlinkOf(p).kind,backlinkOf(p).state],['existing','lost']);
  // Found again: recovered.
  p.next_link_check=ago(0.001);r=await run(state,f);assert.equal(r.recovered,1);assert.equal(p.existing_link.lost_at,undefined);assert.equal(backlinkOf(p).state,'live');
  // At most 15 a cycle.
  const many=Object.fromEntries(Array.from({length:20},(_,i)=>[`x${i}`,ex(`x${i}`)]));const g=serve(page(`<p>${A}</p>`));
  r=await run({prospects:many},g);assert.equal(g.calls.length,15);
});

test('review: an existing link in the page furniture is still an existing link; existing links are not starved by a long queue',async()=>{
  const ex=(id)=>({id,site:'gearuptofit.com',domain:`${id}.example`,page_url:`https://${id}.example/list/`,status:'already_linked',found_at:ago(60),history:[],
    existing_link:{url:'https://gearuptofit.com/',anchor:'GearUpToFit',rel:''}});
  const p=ex('e1'),f=serve(page('<p>No link in the article.</p>',{footer:'<a href="https://gearuptofit.com/">GearUpToFit</a>'}));
  await run({prospects:{e1:p}},f);
  assert.equal(p.existing_link.missing_since,undefined,'a footer link is still there: not missing');assert.equal(p.existing_link.placement,'boilerplate');assert.ok(p.existing_link.last_seen_at);
  const prospects={};for(let i=0;i<70;i++)prospects[`s${i}`]=sent({id:`s${i}`,page_url:`https://s${i}.example/a/`});
  for(const i of [1,2,3])prospects[`e${i}`]=ex(`e${i}`);
  const g=serve(page('<p>No link.</p>'));const r=await run({prospects},g);
  assert.equal(g.calls.length,60);assert.equal(r.existing_checked,3,'existing links keep their slots within max');
});

test('backlinkOf reads every record shape, old ones included',()=>{
  const b=p=>{const r=backlinkOf(p);return r&&`${r.kind}:${r.state}`};
  assert.equal(b({status:'won',won:{}}),'won:live');assert.equal(b({status:'won'}),'won:live');assert.equal(b({status:'won',won:{missing_since:ago(1)}}),'won:missing');
  assert.equal(b({status:'lost'}),'won:lost');assert.equal(b({status:'already_linked',existing_link:{url:'x'}}),'existing:live');
  assert.equal(b({status:'already_linked'}),'existing:live');assert.equal(b({status:'already_linked',existing_link:{lost_at:ago(1)}}),'existing:lost');
  assert.equal(b({status:'sent'}),null);assert.equal(b(null),null);
  assert.equal(backlinkOf({status:'won',link_check:{at:'2026-12-01T00:00:00.000Z'}}).checked_at,'2026-12-01T00:00:00.000Z');
});

test('the ledger records what checkLinks read; pages read are reported for the ledger re-check; stats stay counts',async()=>{
  const p=sent(),state={prospects:{p1:p}},read=new Set();
  const r=await run(state,serve(page(`<p>${A}</p>`,{footer:'<a href="https://gearuptogrow.com/">us</a>'})),{read});
  assert.deepEqual([...read],['https://pub.example/guide/']);
  const entries=Object.values(state.backlinks);assert.equal(entries.length,2);
  const e=entries.find(x=>x.site==='gearuptofit.com');assert.equal(e.origin,'outreach');assert.equal(e.prospect_id,'p1');assert.equal(e.placement,'content');assert.equal(e.state,'live');
  assert.equal(entries.find(x=>x.site==='gearuptogrow.com').placement,'boilerplate');
  assert.doesNotMatch(JSON.stringify(r),/https?:|pub\.example|gearupto/,'counts only');
  // Nothing linked, nothing recorded: no ledger is created.
  const q=sent(),s2={prospects:{q}};await run(s2,serve(page('<p>No link.</p>')));assert.equal(s2.backlinks,undefined);
});

test('a legacy exchange record is never changed by the link check (exchanges retired), whether the read is unverifiable or a miss',async()=>{
  const x=()=>won({exchange:{partner_site:'gearuptogrow.com',status:'their_link_live',their_link_at:ago(20),owed_by:ago(13),offered_at:ago(30),via:'email'}});
  const p=x();await run({prospects:{p}},serve('<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>'));
  assert.equal(p.exchange.status,'their_link_live');
  const q=x(),before=structuredClone(q.exchange);await run({prospects:{q}},serve(page('<p>No link.</p>')));
  assert.equal(q.status,'won','one miss: still won');assert.deepEqual(q.exchange,before,'no obligation is cancelled or started');
});

// Dec 2026 master audit: dry-run isolation, effective send readiness, degraded-link causes, and the draft-only partnership
// planner and pilot (no conditional links, compensated links qualified and never earned, retired exchanges stay retired).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadConfig,sendReadiness,degradedByFlag,DEGRADED_FLAGS,runAutopilot} from '../../scripts/autopilot/run.mjs';
import {planPartnerships,pilotStatus,pilotArm,qualifyLink,offerFor,scoreProposal,draftProposal,wilson,PILOT,MIN_SCORE} from '../../scripts/autopilot/partnership.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const DAY=864e5,ago=d=>new Date(Date.now()-d*DAY).toISOString();
const PAID={DATAFORSEO_LOGIN:'l',DATAFORSEO_PASSWORD:'p',DATAFORSEO_DAILY_USD:'2',DATAFORSEO_MONTHLY_USD:'20',BRAVE_SEARCH_API_KEY:'brave-test',ANTHROPIC_API_KEY:'anthropic-test'};

// ---- Dry-run isolation ----
test('a dry run makes no paid call by default: DataForSEO caps are 0, Brave and every AI writer are off',()=>{
  const c=loadConfig({...PAID,AUTOPILOT_DRY_RUN:'1'},[]);
  assert.equal(c.dryRun,true);assert.equal(c.paidOff,true);
  assert.equal(c.dfs.dailyUsd,0);assert.equal(c.dfs.monthlyUsd,0);
  assert.equal(c.brave.apiKey,'');assert.equal(c.claude.apiKey,'');assert.deepEqual(c.claude.providers,[]);
  assert.equal(loadConfig({...PAID},['--dry-run']).dfs.dailyUsd,0,'the --dry-run flag too');
});
test('DRY_RUN_PAID=YES is the explicit opt-in, and a live run is unchanged',()=>{
  const opt=loadConfig({...PAID,AUTOPILOT_DRY_RUN:'1',DRY_RUN_PAID:'YES'},[]);
  assert.equal(opt.paidOff,false);assert.equal(opt.dfs.dailyUsd,2);assert.equal(opt.brave.apiKey,'brave-test');
  for(const v of ['yes','1','true',''])assert.equal(loadConfig({...PAID,AUTOPILOT_DRY_RUN:'1',DRY_RUN_PAID:v},[]).paidOff,true,`"${v}" is not the opt-in`);
  const live=loadConfig({...PAID},[]);
  assert.equal(live.paidOff,false);assert.equal(live.dfs.dailyUsd,2);assert.equal(live.dfs.monthlyUsd,20);assert.equal(live.brave.apiKey,'brave-test');assert.equal(live.claude.apiKey,'anthropic-test');
  assert.equal(loadConfig({...PAID,DRY_RUN_PAID:'YES'},[]).dfs.dailyUsd,2,'the opt-in does nothing outside a dry run');
});

// ---- Effective send readiness ----
test('send readiness: send mode with no postal address is blocked, with the exact fix and no address or secret',()=>{
  const r=sendReadiness({mode:'send',gmailOk:true,postalMissing:true});
  assert.equal(r.configured_mode,'send');assert.equal(r.effective,'blocked');
  assert.deepEqual(r.blockers.map(b=>b.code),['postal_address_missing']);assert.match(r.blockers[0].fix,/SENDER_POSTAL_ADDRESS/);
  assert.equal(sendReadiness({mode:'send',gmailOk:true}).effective,'sending');
  assert.deepEqual(sendReadiness({mode:'send',gmailOk:true}).blockers,[]);
});
test('send readiness: every blocker is listed, drafts are not blocked by the postal gate, off stays off',()=>{
  const all=sendReadiness({mode:'send',dryRun:true,vaultOk:false,gmailOk:false,senderName:false,postalMissing:true,noVerifier:true,hold:true,sentUnknown:true,unsettled:1,rebuildRequired:true});
  assert.deepEqual(all.blockers.map(b=>b.code),['dry_run','vault_locked','gmail_unavailable','postal_address_missing','sender_name_missing','verifier_missing','outreach_hold','sent_check_incomplete','stage_unsettled','rebuild_required']);
  assert.equal(all.effective,'blocked');
  assert.equal(sendReadiness({mode:'draft',gmailOk:true,postalMissing:true,noVerifier:true}).effective,'drafts');
  assert.equal(sendReadiness({mode:'off',gmailOk:true,postalMissing:true}).effective,'off');
  assert.doesNotMatch(JSON.stringify(all),/@|https?:|\d{3,}/,'codes and fixes only');
});

// ---- Degraded links by cause ----
test('degraded links are counted per cause: source-page problems apart from link problems',()=>{
  const live=[{flags:['noindexed']},{flags:['rel_degraded','moved_to_boilerplate']},{flags:['target_changed']},{flags:['canonicalized','noindexed']},{flags:['unknown_flag']},{},null];
  assert.deepEqual(degradedByFlag(live),{noindexed:2,canonicalized:1,rel_degraded:1,moved_to_boilerplate:1,target_changed:1});
  assert.deepEqual(Object.keys(degradedByFlag([])),DEGRADED_FLAGS);
});

// ---- Link qualification (Google link spam policy) ----
test('qualifyLink: a conditional link is refused; a compensated one needs sponsored/nofollow and is never earned; exchanges are not earned',()=>{
  assert.equal(qualifyLink({conditional:true}).allowed,false);
  assert.equal(qualifyLink({conditional:true,compensated:true}).allowed,false,'paying does not make a conditional link acceptable');
  const paid=qualifyLink({compensated:true});
  assert.deepEqual(paid.required_rel,['sponsored','nofollow']);assert.equal(paid.disclosure_required,true);assert.equal(paid.earned,false);
  assert.equal(qualifyLink({exchange:true}).earned,false);
  assert.equal(qualifyLink({}).earned,true);
});

// ---- Planner fixtures ----
const SITE={domain:'own-site.example',topic:'running'};
const TOOL={url:'https://own-site.example/pace-calculator/',site:SITE.domain,title:'Running Pace Calculator',type:'interactive_tool',interactive:true};
const prospect=(id,extra={})=>({id,site:SITE.domain,domain:`${id}.example`,email:`ed@${id}.example`,page_url:`https://${id}.example/guide/`,title:'Beginner running guide',
  status:'ready',score:80,found_at:ago(5),asset_url:TOOL.url,history:[],...extra});
const plan=(state,o={})=>planPartnerships({state,sites:[SITE],assets:[TOOL],blocked:new Set(),paused:[],senderName:'Alex',now:new Date(),...o});

test('the planner proposes a value-led draft only from stored evidence, with no reciprocity and no promise',()=>{
  const state={prospects:{a:prospect('pub-a',{broken_link:{anchor:'old pace chart',host:'dead.example',reason:'not_found'}})},suppression:{}};
  const r=plan(state);
  assert.equal(r.proposed,1);assert.equal(r.by_offer.broken_citation_fix,1);
  const e=Object.values(state.partnerships)[0];
  assert.equal(e.status,'proposed');assert.equal(e.owner_approval,null);assert.equal(e.conditional,false);assert.equal(e.compensated,false);
  assert.ok(e.score>=MIN_SCORE);assert.ok(['value_led','resource_pitch'].includes(e.arm));assert.equal(e.arm,pilotArm('pub-a.example'));
  assert.ok(e.evidence.some(x=>/no longer works/.test(x.fact)));assert.ok(e.evidence.some(x=>x.about==='our_page'));
  assert.match(e.draft,/old pace chart/);assert.match(e.draft,/pace-calculator/);assert.match(e.draft,/won't follow up/);
  assert.doesNotMatch(e.draft,/link (to|back to) (us|me|our)|in return|exchange|reciproc|swap|we('ll| will) link|guarantee|rank/i,'no reciprocity or promise');
  assert.equal(state.prospects.a.status,'ready','the prospect itself is untouched: nothing is sent or scheduled');
  assert.equal(state.prospects.a.history.length,0);
});

test('the planner rejects paused, held, suppressed, contacted, paid, contactless, stale, weak and evidence-free candidates',()=>{
  const state={paused_sites:{},owner_skipped_domains:{},suppression:{'sup.example':{reason:'Opt-out',at:ago(1)}},prospects:{
    paused:prospect('paused',{site:'paused-site.example'}),
    sup:prospect('sup',{domain:'sup.example'}),
    contacted:prospect('contacted',{history:[{type:'initial',at:ago(3),mode:'send'}]}),
    fee:prospect('fee',{fee_request:{amount:50}}),
    xch:prospect('xch',{exchange:{status:'offered'}}),
    nocontact:prospect('nocontact',{email:''}),
    stale:prospect('stale',{found_at:ago(400)}),
    weak:prospect('weak',{score:0,title:'',asset_url:TOOL.url}),
    noev:prospect('noev',{asset_url:'https://own-site.example/plain-post/'}),
    other:prospect('other',{asset_url:'https://own-site.example/not-ranked/'}),
  }};
  const plain={url:'https://own-site.example/plain-post/',site:SITE.domain,title:'A guide',type:'reference',words:1500,linkability:80};
  const r=planPartnerships({state,sites:[SITE,{domain:'paused-site.example'}],assets:[TOOL,plain],blocked:new Set(),paused:['paused-site.example'],senderName:'Alex',now:new Date()});
  assert.equal(r.proposed,0,JSON.stringify(r.rejected));
  assert.deepEqual(r.rejected,{site_paused:1,suppressed:1,already_contacted:1,consideration_involved:2,no_contact:1,stale:1,weak_match:1,no_concrete_benefit:1,asset_not_ranked:1});
});

test('one proposal per publisher, at most PILOT.perArm open per arm, and decided entries are never rewritten',()=>{
  const prospects={};for(let i=0;i<60;i++)prospects[`p${i}`]=prospect(`pub${i}`,{broken_link:{anchor:'x',host:'h.example',reason:'not_found'}});
  prospects.dup=prospect('pub0',{id:'dup',page_url:'https://pub0.example/other/',broken_link:{anchor:'y',host:'h.example',reason:'not_found'}});
  const state={prospects,suppression:{}};
  plan(state,{max:200});
  const open=Object.values(state.partnerships).filter(e=>e.status==='proposed');
  for(const arm of ['value_led','resource_pitch'])assert.ok(open.filter(e=>e.arm===arm).length<=PILOT.perArm,arm);
  assert.equal(new Set(open.map(e=>e.domain)).size,open.length,'no publisher twice');
  const first=open[0];first.owner_approval='rejected';first.status='rejected';
  const again=plan(state,{max:200});
  assert.equal(state.partnerships[first.id].status,'rejected','an owner decision stays');
  assert.ok(again.proposed<=1,'only the slot the rejection freed is refilled');
  for(const arm of ['value_led','resource_pitch'])assert.ok(Object.values(state.partnerships).filter(e=>e.status==='proposed'&&e.arm===arm).length<=PILOT.perArm);
  // A prospect that is now suppressed withdraws its open proposal.
  const victim=open[1];state.suppression[victim.domain]={reason:'Opt-out',at:ago(0)};plan(state,{max:200});
  assert.equal(state.partnerships[victim.id].status,'withdrawn');assert.equal(state.partnerships[victim.id].withdrawn_reason,'suppressed');
});

test('attribution: a hand-sent Gmail pitch marks the proposal sent; an engine pitch supersedes it; an engine draft withdraws it',()=>{
  const mk=()=>({prospects:{'pub-a':prospect('pub-a',{broken_link:{anchor:'x',host:'h.example',reason:'not_found'}})},suppression:{}});
  const later=ms=>new Date(Date.now()+ms).toISOString();
  let state=mk();plan(state);let e=Object.values(state.partnerships)[0];
  const at=later(2000);state.prospects['pub-a'].history.push({type:'initial',at,mode:'send',reconciled:true});state.prospects['pub-a'].status='sent';
  assert.equal(plan(state).marked_sent,1);assert.equal(state.partnerships[e.id].status,'sent');assert.equal(state.partnerships[e.id].sent_at,at);
  assert.equal(state.partnerships[e.id].attribution,'owner_gmail');
  state=mk();plan(state);e=Object.values(state.partnerships)[0];
  state.prospects['pub-a'].history.push({type:'initial',at:later(1000),mode:'send'});state.prospects['pub-a'].status='sent';
  assert.equal(plan(state).superseded,1);assert.equal(state.partnerships[e.id].status,'superseded');assert.equal(pilotStatus(state).arms[e.arm].contacted,0);
  state=mk();plan(state);e=Object.values(state.partnerships)[0];
  state.prospects['pub-a'].history.push({type:'initial',at:later(1000),mode:'draft'});
  assert.equal(plan(state).marked_sent,0);assert.equal(state.partnerships[e.id].status,'withdrawn');assert.equal(state.partnerships[e.id].withdrawn_reason,'already_contacted');
  state=mk();plan(state);e=Object.values(state.partnerships)[0];
  state.prospects['pub-a'].history.push({type:'form_submitted',at:later(1000)});state.prospects['pub-a'].status='form_submitted';plan(state);
  assert.equal(state.partnerships[e.id].attribution,'owner_form_unverified');
  const ps=pilotStatus(state);assert.equal(ps.unattributed,1);assert.equal(ps.arms[e.arm].contacted,0,'left out of the comparison');
});

test('offers need evidence; scoring weighs fit, quality, benefit, confidence and effort',()=>{
  assert.equal(offerFor({title:'t'},{title:'x'},'reference page'),null,'no concrete reason to link: no offer');
  assert.equal(offerFor({kind:'mention',title:'t'},{title:'x'},'reference page').type,'unlinked_mention');
  assert.equal(offerFor({title:'t',competitor_link:{match:'topic',anchor:'a'}},{title:'x'},'reference page'),null,'a loose competitor match is not evidence');
  const o=offerFor({title:'t'},{title:'x'},'free tool');
  const email=scoreProposal({score:80,title:'t'},o,'free tool'),form=scoreProposal({score:80,title:'t'},o,'free tool',{contactForm:true});
  assert.equal(email.score-form.score,5,'a contact form costs effort');
  assert.ok(scoreProposal({score:0},o,'free tool').score<email.score);
  assert.ok(draftProposal({offer_type:'tool_resource'},{title:'t'},TOOL,{senderName:'A',site:SITE}).includes(TOOL.url));
});

// ---- Pilot ----
test('pilot: arms split about evenly, outcomes count only on matured publishers, stop conditions fire, comparisons stay exploratory',()=>{
  const n={value_led:0,resource_pitch:0};for(let i=0;i<400;i++)n[pilotArm(`d${i}.example`)]++;
  assert.ok(n.value_led>150&&n.resource_pitch>150,JSON.stringify(n));
  const doms=[];for(let i=0;doms.length<8;i++)if(pilotArm(`v${i}.example`)==='value_led')doms.push(`v${i}.example`);
  const state={suppression:{},prospects:{},partnerships:{}};
  doms.forEach((d,i)=>{const pid='p'+i;state.prospects[pid]={status:i<2?'positive':i<3?'replied':'sent',email:`ed@${d}`};
    state.partnerships['e'+i]={id:'e'+i,arm:'value_led',domain:d,prospect_id:pid,status:'sent',sent_at:ago(i<6?30:5)}});
  state.suppression[doms[3]]={reason:'Opt-out',at:ago(1)};
  const s=pilotStatus(state);const a=s.arms.value_led;
  assert.equal(a.contacted,8);assert.equal(a.matured,6);assert.equal(a.replied,3);assert.equal(a.positive,2);assert.equal(a.opted_out,1);
  assert.deepEqual(a.reply_rate,wilson(3,6));assert.ok(a.reply_rate.low<0.5&&a.reply_rate.high>0.5);
  assert.equal(s.exploratory,true);assert.equal(s.stop,true);assert.match(s.stops.join(),/opt-outs/);
  assert.equal(s.arms.resource_pitch.reply_rate,null);
  assert.equal(wilson(0,0),null);
});

// ---- Whole cycle ----
test('a whole cycle runs the partnerships stage draft-only and the public summary holds counts, never a URL or an email',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-partner-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')},KEY='partner-test-key-'.repeat(2);
  const A=SITES[0].domain;
  const state0={v:1,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{},domains:{},prospects:{
    q1:{id:'q1',site:A,domain:'pub-secret.example',email:'ed@pub-secret.example',page_url:'https://pub-secret.example/a/',title:'Secret page',status:'ready',qv:QUALIFY_VERSION,
      found_at:ago(3),score:90,asset_url:`https://${A}/`,history:[],broken_link:{anchor:'secret anchor',host:'gone-secret.example',reason:'not_found'}}}};
  await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
  let sent=0;
  const mailer={check:async()=>({status:'connected'}),close:async()=>{},send:async()=>{sent++;throw Error('nothing is sent in this test')},draft:async()=>{sent++},
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
  try{
    const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'off'},argv:[],
      fetchImpl:async()=>new Response('',{status:404}),mailer,useCache:false,paths});
    assert.equal(summary.stages.partnerships.ok,true);
    assert.equal(sent,0,'the planner never sends or drafts in Gmail');
    assert.ok(summary.partnership_pilot&&summary.partnership_pilot.arms,'pilot counts are published');
    assert.deepEqual(Object.keys(summary.send_readiness).sort(),['blockers','configured_mode','deliverability','effective','gates']);
    assert.ok(summary.send_readiness.gates.every(g=>Object.keys(g).sort().join()==='evidence,key,state'),'gates carry a key, a state and fixed evidence text only');
    assert.deepEqual(Object.keys(summary.send_readiness.deliverability).sort(),['bounced','brake','days','rate','sent'],'counts only');
    assert.equal(summary.send_readiness.effective,'off');
    const pub=JSON.stringify({pilot:summary.partnership_pilot,stage:summary.stages.partnerships,readiness:summary.send_readiness});
    assert.doesNotMatch(pub,/secret|@|https?:/,'counts and codes only in public');
    const s=await open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
    assert.equal(s.prospects.q1.status,'ready');assert.equal(s.prospects.q1.history.length,0);
    assert.ok(s.partnerships&&typeof s.partnerships==='object','the ledger lives in the sealed vault');
  }finally{await rm(dir,{recursive:true,force:true})}
});

// ---- Lifecycle: acceptance, fulfilment, attributes, verification, retention; compensated apart ----
test('the ledger follows a sent proposal through acceptance, the verified link, its attributes and retention',async()=>{
  const {trackOutcomes,RETAIN_DAYS}=await import('../../scripts/autopilot/partnership.mjs');
  const sent=ago(120),mk=(id,extra={})=>({id,arm:'value_led',domain:`${id}.example`,prospect_id:id,status:'sent',sent_at:sent,created_at:ago(125),asset_url:TOOL.url,...extra});
  const state={suppression:{},prospects:{
      a:{id:'a',status:'won',history:[{type:'reply',at:ago(110)}]},b:{id:'b',status:'positive'},c:{id:'c',status:'declined'},d:{id:'d',status:'won'},e:{id:'e',status:'won'}},
    partnerships:{a:mk('a'),b:mk('b'),c:mk('c'),d:mk('d'),e:mk('e')},
    backlinks:{
      la:{prospect_id:'a',target_url:TOOL.url,origin:'outreach',checks:1,http_status:200,source_domain:'www.a.example',state:'live',rel:'',nofollow:false,sponsored:false,ugc:false,placement:'content',first_seen:ago(100),last_checked:ago(2)},
      ld:{prospect_id:'d',target_url:TOOL.url,origin:'outreach',checks:1,http_status:200,source_domain:'d.example',state:'live',rel:'sponsored',nofollow:false,sponsored:true,ugc:false,placement:'content',first_seen:ago(30),last_checked:ago(2)},
      le:{prospect_id:'e',target_url:TOOL.url,origin:'outreach',checks:1,http_status:200,source_domain:'e.example',state:'lost',lost_at:ago(5),rel:'',nofollow:false,sponsored:false,ugc:false,placement:'content',first_seen:ago(60),last_checked:ago(5)},
      old:{prospect_id:'b',target_url:TOOL.url,origin:'outreach',checks:1,http_status:200,source_domain:'b.example',state:'live',first_seen:ago(400),nofollow:false,sponsored:false,ugc:false},
      unrelated:{prospect_id:'b',source_domain:'b.example',target_url:'https://own-site.example/unrelated/',origin:'outreach',checks:1,http_status:200,last_checked:ago(1),first_seen:ago(20),state:'live'},
      existing:{prospect_id:'b',source_domain:'b.example',target_url:TOOL.url,origin:'existing',checks:1,http_status:200,last_checked:ago(1),first_seen:ago(10),state:'live'}}};
  const r=trackOutcomes(state,{now:new Date()});
  const P=state.partnerships;
  assert.equal(P.a.status,'fulfilled');assert.ok(P.a.accepted_at);assert.equal(P.a.replied_at,state.prospects.a.history[0].at);
  assert.equal(P.a.link.earned,true);assert.equal(P.a.link.followed,true);assert.ok(P.a.retained_at,`live ${RETAIN_DAYS}+ days`);
  assert.equal(P.b.status,'accepted');assert.equal(P.b.link,undefined,'a link seen before the send is not this proposal\'s');
  assert.equal(P.c.status,'declined');
  assert.equal(P.d.link.compensated,true);assert.equal(P.d.link.earned,false,'sponsored: never earned');assert.equal(P.d.retained_at,undefined);
  assert.equal(P.e.status,'link_lost');
  assert.deepEqual(r,{accepted:4,fulfilled:3,link_lost:1,retained:1});
  const s=pilotStatus(state).arms.value_led;
  assert.equal(s.links,2);assert.equal(s.compensated_links,1);assert.equal(s.earned_links,2);assert.equal(s.retained_90d,1);assert.equal(s.links_lost,1);
  assert.deepEqual(trackOutcomes(state,{now:new Date()}),{accepted:0,fulfilled:0,link_lost:0,retained:0},'idempotent');
});

// ---- Deliverability gate and per-gate evidence ----
test('deliverability: bounces per real send over 30 days brake sending above 5% with at least 20 sends; opt-outs never do',async()=>{
  const {deliverability}=await import('../../scripts/autopilot/run.mjs');
  const now=Date.now(),at=d=>new Date(now-d*DAY).toISOString(),P=(sends,bounces,extra=[])=>({history:[...Array.from({length:sends},(_,i)=>({type:'initial',at:at(1+i%20)})),...Array.from({length:bounces},()=>({type:'bounce',at:at(2)})),...extra]});
  const state={prospects:{a:P(30,2),b:{history:[{type:'initial',at:at(1),mode:'draft'},{type:'initial',at:at(45)},{type:'bounce',at:at(45)},{type:'reply',at:at(1),optout:true}]}}};
  const d=deliverability(state,{now});
  assert.deepEqual(d,{days:30,sent:30,bounced:2,rate:0.067,brake:true},'drafts and sends older than 30 days are left out');
  assert.equal(deliverability({prospects:{a:P(10,3)}},{now}).brake,false,'too few sends to judge');
  assert.equal(deliverability({prospects:{a:P(40,2)}},{now}).brake,false,'5% is the limit, not above it');
  const r=sendReadiness({mode:'send',gmailOk:true,delivery:d});
  assert.equal(r.effective,'blocked');assert.equal(r.blockers[0].code,'bounce_rate_high');assert.match(r.blockers[0].fix,/6\.7%.*2 of 30/);
  assert.equal(r.gates.find(g=>g.key==='deliverability').state,'fail');
  const ok=sendReadiness({mode:'send',gmailOk:true,postalMissing:true,delivery:{days:30,sent:3,bounced:0,rate:0,brake:false}});
  assert.deepEqual(Object.fromEntries(ok.gates.map(g=>[g.key,g.state])),{identity:'fail',permission:'pass',suppression:'pass',duplicate_guard:'pass',verification:'pass',deliverability:'unknown',jurisdiction_consent:'per_recipient'});
  assert.equal(sendReadiness({mode:'send',gmailOk:true}).gates.find(g=>g.key==='deliverability').state,'unknown','never a pass without the data');
});

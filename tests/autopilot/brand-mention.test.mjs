import test from 'node:test';
import assert from 'node:assert/strict';
import {mentionsUs,mentionJobs,brandNames,discoverProspects,footprintOf} from '../../scripts/autopilot/prospect.mjs';
import {readArticle} from '../../scripts/autopilot/article.mjs';
import {mentionPitch,claimProblem} from '../../scripts/autopilot/pitch.mjs';

// v8 ACQ-UM-1: brand names as people write them ("Plantastic Haven"), read from our own homepage title or H1 in the crawl.
const S={
  plantastichaven:{domain:'plantastichaven.com',topic:'houseplant care',home:'Plantastic Haven | Houseplant Care Guides'},
  gearuptofit:{domain:'gearuptofit.com',topic:'running shoes',home:'Gear Up To Fit - Running Shoe Tools'},
  micegoneguide:{domain:'micegoneguide.com',topic:'mouse proofing home',home:'Mice Gone Guide: Mouse Proofing for Every Room'},
  efficientgptprompts:{domain:'efficientgptprompts.com',topic:'AI prompt engineering tools',home:'Efficient GPT Prompts – Prompt Engineering Tools'},
  mysticaldigits:{domain:'mysticaldigits.com',topic:'numerology calculators',home:'Mystical Digits | Numerology Calculators'},
  stainsolver:{domain:'stainsolver.shop',topic:'stain removal',home:'Stain Solver — Stain Removal Guides'},
  checkthetag:{domain:'checkthetag.shop',topic:'laundry care symbols',home:'Check The Tag | Laundry Care Symbols'},
  frenchyfab:{domain:'frenchyfab.com',topic:'french bulldog care',home:'Frenchy Fab - French Bulldog Care'},
  stopthat:{domain:'stopthat.shop',topic:'notification settings',home:'STOP THAT! | Notification Settings Guides'},
  fixorrefund:{domain:'fixorrefund.shop',topic:'consumer rights',home:'Fix or Refund? | Consumer Rights Letters'},
};
const siteOf=k=>({domain:S[k].domain,topic:S[k].topic,assets:[]});
const homeOf=k=>({url:`https://${S[k].domain}/`,final_url:`https://${S[k].domain}/`,status:200,title:S[k].home,h1:''});
const namesOf=k=>brandNames(siteOf(k),homeOf(k));
// A realistic editorial page: on its own topic (the site's topic words appear), with the mention in one paragraph.
const page=(k,t)=>`<html><head><title>Notes</title></head><body><main><article><h2>Getting started</h2><p>${`Our notes on ${S[k].topic} for readers at home. `.repeat(30)}</p><h2>What we use</h2><p>${t}</p></article></main></body></html>`;
const CASES=[
  ['plantastichaven','I learned this from Plantastic Haven last year.'],
  ['plantastichaven','See plantastichaven.com for more.'],
  ['gearuptofit','The Gear Up To Fit watch matcher is handy.'],
  ['gearuptofit','GearUpToFit has a watch matcher.'],
  ['micegoneguide','The Mice Gone Guide explains it.'],
  ['efficientgptprompts','Efficient GPT Prompts has a framework.'],
  ['mysticaldigits','Mystical Digits calculator.'],
  ['stainsolver','Stain Solver says use vinegar.'],
  ['checkthetag','Check The Tag lists symbols.'],
  ['frenchyfab','Frenchy Fab breeding guide.'],
];
const NEGATIVES=[
  ['gearuptofit','A few gear up to fitness tips for spring.'],
  ['checkthetag','Always check the tag on your shirt.'],
  ['checkthetag','Check the tag on your shirt before washing.'],
  ['stopthat','Please stop that noise at night.'],
  ['plantastichaven','The results were plantastic this year.'],
];

test('brand names come from our homepage title or H1 segment whose letters equal the domain label (plus site.brand)',()=>{
  assert.deepEqual(namesOf('plantastichaven'),['Plantastic Haven']);
  assert.deepEqual(namesOf('micegoneguide'),['Mice Gone Guide']);
  assert.deepEqual(namesOf('stopthat'),['STOP THAT!']);
  assert.deepEqual(namesOf('fixorrefund'),['Fix or Refund?']);
  assert.deepEqual(brandNames(siteOf('gearuptofit'),{...homeOf('gearuptofit'),title:'Running shoes reviewed',h1:'Gear Up To Fit'}),['Gear Up To Fit'],'the H1 counts too');
  assert.deepEqual(brandNames(siteOf('gearuptofit'),{...homeOf('gearuptofit'),title:'Running Shoe Tools'}),[],'no segment equals the label');
  assert.deepEqual(brandNames(siteOf('gearuptofit'),null),[]);
  assert.deepEqual(brandNames({...siteOf('stainsolver'),brand:'Stain Solver'},null),['Stain Solver']);
});

test('the mention matcher finds 10 of 10 realistic mentions (2 of 10 before) and none of the negatives',()=>{
  let hits=0;for(const [k,t] of CASES)if(mentionsUs(page(k,t),siteOf(k),{names:namesOf(k)}))hits++;else assert.fail(`missed: ${t}`);
  assert.equal(hits,10);
  // Without the crawl's names only the domain and the joined label match (the old behaviour for those two forms).
  assert.equal(CASES.filter(([k,t])=>mentionsUs(page(k,t),siteOf(k))).length,2);
  for(const [k,t] of NEGATIVES)assert.equal(mentionsUs(page(k,t),siteOf(k),{names:namesOf(k)}),false,t);
  assert.equal(mentionsUs(page('plantastichaven','Plantastic on its own.'),siteOf('plantastichaven'),{names:namesOf('plantastichaven')}),false,'"plantastic" alone is not the brand');
});

test('a brand made of common words needs title or exact casing and a page on our topic',()=>{
  const off=`<main><article><p>${'Weekend football scores and match reports from the league. '.repeat(30)}</p><p>Check The Tag lists symbols.</p></article></main>`;
  assert.equal(mentionsUs(off,siteOf('checkthetag'),{names:namesOf('checkthetag')}),false,'an off-topic page with the words title-cased is not a mention');
  assert.equal(mentionsUs(page('stopthat','We liked STOP THAT! for muting apps.'),siteOf('stopthat'),{names:namesOf('stopthat')}),true,'exact casing');
  assert.equal(mentionsUs(page('fixorrefund','Fix or Refund has letter templates.'),siteOf('fixorrefund'),{names:namesOf('fixorrefund')}),true);
  assert.equal(mentionsUs(page('fixorrefund','You can fix or refund the item.'),siteOf('fixorrefund'),{names:namesOf('fixorrefund')}),false);
  // The domain itself is always a mention, whatever the page is about.
  assert.equal(mentionsUs(off.replace('Check The Tag','checkthetag.shop'),siteOf('checkthetag'),{names:namesOf('checkthetag')}),true);
});

test('mentionJobs searches the spaced brand when the crawl gave one, else the label; one search per site every 14 days',()=>{
  const sites=[siteOf('plantastichaven'),siteOf('gearuptofit')];
  const state={brand_names:{'plantastichaven.com':['Plantastic Haven']}};
  const jobs=mentionJobs(sites,state);
  assert.deepEqual(jobs.map(j=>j.query),['"Plantastic Haven" OR "plantastichaven.com" -site:plantastichaven.com','"gearuptofit" OR "gearuptofit.com" -site:gearuptofit.com']);
  assert.equal(jobs[0].brand,'Plantastic Haven');assert.equal(jobs[1].brand,'gearuptofit');
  assert.equal(footprintOf(jobs[0].query,sites[0]),'mention');
  // The old label query ran 3 days ago: the improved query waits for the 14 days to pass (no extra search credit).
  const old={...state,queries:{'plantastichaven.com|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com':new Date(Date.now()-3*864e5).toISOString()},
    mentions_at:{'plantastichaven.com':new Date(Date.now()-3*864e5).toISOString()}};
  assert.deepEqual(mentionJobs([sites[0]],old),[]);
  old.mentions_at['plantastichaven.com']=new Date(Date.now()-15*864e5).toISOString();
  assert.equal(mentionJobs([sites[0]],old).length,1);
  // A brand the owner set (site.brand) is searched as written.
  assert.equal(mentionJobs([{...siteOf('stainsolver'),brand:'Stain Solver'}],{})[0].query,'"Stain Solver" OR "stainsolver.shop" -site:stainsolver.shop');
});

const resp=(b,{status=200,type='text/html; charset=utf-8'}={})=>new Response(b,{status,headers:{'content-type':type}});
test('discovery caches the crawl\'s brand names (no new fetch) and stores the mention sentence and its section (vault only)',async()=>{
  const site=siteOf('plantastichaven');
  const crawl=[{site:site.domain,pages:[homeOf('plantastichaven'),{url:'https://plantastichaven.com/x',status:200,title:'X',h1:'X',external_links:[]}]}];
  const outs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">r</a>`).join('');
  const body=`<html><head><title>My favourite plant blogs</title></head><body><main><article><h1>My favourite plant blogs</h1><h2>Getting started</h2><p>${'Houseplant care is easier with good light and steady watering at home. '.repeat(30)}</p>`+
    `<h2>Watering help</h2><p>For watering schedules I learned a lot from Plantastic Haven last year. Their charts are clear.</p><p>${outs}</p></article></main></body></html>`;
  const fetched=[];
  const f=async url=>{fetched.push(url);const u=new URL(url);
    if(u.hostname==='plantblog.net'&&u.pathname==='/favourites')return resp(body);
    if(u.hostname==='plantblog.net'&&u.pathname==='/contact')return resp('<a href="mailto:editor@plantblog.net">mail</a>');
    return resp('nf',{status:404})};
  const queries=[];
  const dfs={canSpend:()=>true,affordable:()=>4,serp:async q=>{queries.push(q);return /Plantastic Haven/.test(q)?[{url:'https://plantblog.net/favourites',domain:'plantblog.net',title:'My favourite plant blogs',rank:1}]:[]},domainTraffic:async()=>({'plantblog.net':4000})};
  const state={};
  const stats=await discoverProspects({assets:[],sites:[site],state,dfs,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,crawl,hnQueries:0,deepdivePublishers:0});
  assert.deepEqual(state.brand_names,{'plantastichaven.com':['Plantastic Haven']});
  assert.ok(!fetched.some(u=>/plantastichaven\.com/.test(u)),'our homepage is read from the crawl, never fetched');
  assert.equal(queries[0],'"Plantastic Haven" OR "plantastichaven.com" -site:plantastichaven.com');
  assert.equal(stats.mentions,1);
  const p=Object.values(state.prospects).find(x=>x.domain==='plantblog.net');
  assert.equal(p.kind,'mention');assert.equal(p.status,'ready');assert.equal(p.asset_title,'Plantastic Haven');
  assert.equal(p.mention.sentence,'For watering schedules I learned a lot from Plantastic Haven last year.');
  assert.ok(readArticle(body,p.page_url).text.includes(p.mention.sentence),'the sentence is copied word for word from the article');
  assert.equal(p.mention.section,'Watering help');
  // The thank-you names the spot, and an AI draft that quotes the sentence passes the claim guard.
  const pitch=mentionPitch(p,{url:'https://plantastichaven.com/',title:p.asset_title},{senderName:'Alex',site});
  assert.match(pitch.body,/Thanks for mentioning Plantastic Haven in your "Watering help" section of "My favourite plant blogs"\./);
  const draft={subject:'Thanks for the mention',body:`Hi there,\n\nThanks for writing "${p.mention.sentence}" in your "Watering help" section. Would you consider linking it? https://plantastichaven.com/\n\nBest,\nAlex`};
  assert.equal(claimProblem(draft,{p,asset:{url:'https://plantastichaven.com/',title:'Plantastic Haven'},facts:{situation:'unlinked_mention'}}),null);
  assert.equal(claimProblem({...draft,body:draft.body.replace(p.mention.sentence,'Plantastic Haven is the best plant site')}, {p,asset:{url:'https://plantastichaven.com/',title:'Plantastic Haven'},facts:{situation:'unlinked_mention'}}),'unverified_quote');
});

// Topical relevance before a first pitch (Dec 17 2026 sends to a wealth manager's "Legacy Fish Tank" and a parish essay).
import test from 'node:test';
import assert from 'node:assert/strict';
import {pageDigest,offTopic,judgeFit,checkRelevance} from '../../scripts/autopilot/relevance.mjs';

const page=(title,body,extra='')=>`<html><head><title>${title}</title>${extra}</head><body><article>${body}</article></body></html>`;
const FISH={title:'Houseplant vs Fish Tank: Key Differences, Costs, and Which One Fits Your Home',url:'https://plantastichaven.com/houseplant-vs-fish-tank/',description:'Compare houseplants and aquariums on cost and care.'};
const PLANTS={topic:'houseplant care'};
const wealth=page('The Legacy Fish Tank - A&amp;I Wealth Management','<h1>The Legacy Fish Tank</h1><p>Your family wealth is like a fish tank: estate planning keeps the water clean for your heirs.</p><h2>Rabbit Fish</h2><p>Trusts.</p>','<meta property="og:site_name" content="A&amp;I Wealth Management">');
const aquarium=page('Aquarium basics','<h1>Setting up your first fish tank</h1><p>Live plants in a fish tank help water quality, and houseplants nearby need light too.</p>');
const yes={complete:async({check})=>{const t='{"fit":"yes","reason":"Aquarium readers comparing upkeep"}';return check(t)?{why:'bad'}:{text:t,writer:'test'}}};
const no={complete:async({check})=>{const t='{"fit":"no","reason":"Metaphor, page is about something else"}';return check(t)?{why:'bad'}:{text:t,writer:'test'}}};

test('rules: an organisation page about something else, or no shared subject, is off-topic',()=>{
  assert.equal(offTopic(pageDigest(wealth),{asset:FISH,site:PLANTS}),'organisation_page');
  assert.equal(offTopic(pageDigest(page('Bike repair','<h1>Fixing a flat</h1><p>Patch the inner tube.</p>')),{asset:FISH,site:PLANTS}),'no_shared_subject');
  assert.equal(offTopic(pageDigest(aquarium),{asset:FISH,site:PLANTS}),null);
  const parish=page('Are We the Pests? - SJV Kirkland','<h1>Are We the Pests</h1><p>A reflection on mice and creation.</p>','<meta property="og:site_name" content="St John Vianney Parish">');
  assert.equal(offTopic(pageDigest(parish),{asset:{title:'How to Get Rid of Mice in Walls'},site:{topic:'mouse proofing home'}}),'organisation_page');
});

test('model: a "no" rejects for good, a "yes" is kept and never asked again; no model leaves the rules to decide',async()=>{
  const p={id:'a',page_url:'https://pub.example/a',kind:'search'};
  assert.equal(await checkRelevance(p,{html:aquarium,asset:FISH,site:PLANTS,writer:no}),'off_topic');assert.equal(p.relevance.fit,'no');assert.equal(p.relevance.by,'model');
  const q={id:'b',page_url:'https://pub.example/b',kind:'search'};let asked=0;const counting={complete:async a=>{asked++;return yes.complete(a)}};
  assert.equal(await checkRelevance(q,{html:aquarium,asset:FISH,site:PLANTS,writer:counting}),'ok');assert.equal(q.relevance.fit,'yes');
  assert.equal(await checkRelevance(q,{html:aquarium,asset:FISH,site:PLANTS,writer:counting}),'ok');assert.equal(asked,1,'kept on the record');
  const r={id:'c',page_url:'https://pub.example/c',kind:'search'};
  assert.equal(await checkRelevance(r,{html:aquarium,asset:FISH,site:PLANTS,writer:null}),'ok');assert.equal(r.relevance.by,'rules');
  assert.equal(await checkRelevance({kind:'mention'},{html:wealth,asset:FISH,site:PLANTS,writer:no}),'ok','a page that already names us is not judged');
  assert.deepEqual(await judgeFit({writer:{complete:async({check})=>({why:check('maybe')})},digest:pageDigest(aquarium),asset:FISH,site:PLANTS}),{fit:null,why:'unparsable_verdict'});
});

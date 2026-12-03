// v8 AIP-8: the exact linking spot. A dead link's section heading and a mention's sentence are read from the page we fetched,
// kept in the sealed vault only, named in the template and passed to the AI as verified text. Every fetch is mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {findBrokenLink,sectionAt,contentHtml} from '../../scripts/autopilot/broken.mjs';
import {brokenLinkPitch,mentionPitch,followupPitch,templatePitch,claimProblem,PitchWriter,aiProviders,OPT_OUT} from '../../scripts/autopilot/pitch.mjs';
import {qualifyPage,discoverProspects} from '../../scripts/autopilot/prospect.mjs';

const filler=`<p>${'Pack light, check the forecast and tell someone your route before you leave the trailhead. '.repeat(12)}</p>`;
const pageWith=(heading,extra='')=>`<html><body><main><article><h1>Hiking gear guide</h1><h2>Before you go</h2>${filler}<h2>${heading}</h2><p>Our favourite <a href="https://deadgear.example/lists">hiking gear checklist</a> covers it all.</p>${extra}</article></main></body></html>`;
const dead=async url=>new Response('nf',{status:/deadgear/.test(url)?404:200,headers:{'content-type':'text/html'}});
const site={domain:'gearuptofit.com',topic:'hiking gear'};
const asset={url:'https://gearuptofit.com/hiking-checklist/',title:'Hiking Gear Checklist',type:'practical_guide',description:'A printable hiking gear checklist by trip length and season.'};

test('a dead link carries the section heading it sits under; page furniture headings give no section',async()=>{
  const b=await findBrokenLink(pageWith('Gear lists'),'https://trailblog.example/gear',{terms:['hiking','gear','checklist'],fetchImpl:dead,resolveHost:async()=>['1.1.1.1']});
  assert.equal(b.url,'https://deadgear.example/lists');assert.equal(b.section,'Gear lists');
  const boiler=await findBrokenLink(pageWith('Related posts'),'https://trailblog.example/gear',{terms:['hiking','gear','checklist'],fetchImpl:dead,resolveHost:async()=>['1.1.1.1']});
  assert.equal(boiler.section,null,'a "Related posts" heading is not a place an editor edits');
  const none=await findBrokenLink(`<html><body><main><article>${filler}<p><a href="https://deadgear.example/lists">hiking gear checklist</a></p></article></main></body></html>`,'https://trailblog.example/gear',{terms:['hiking','gear'],fetchImpl:dead,resolveHost:async()=>['1.1.1.1']});
  assert.equal(none.section,null);
  const c=contentHtml(pageWith('Gear lists'));assert.equal(sectionAt(c,c.indexOf('deadgear')),'Gear lists');assert.equal(sectionAt(c,0),null);
});

const p={id:'b1',kind:'resource',domain:'trailblog.example',page_url:'https://trailblog.example/gear',title:'Hiking gear guide',author:null,fit_section:null,
  broken_link:{url:'https://deadgear.example/lists',anchor:'hiking gear checklist',host:'deadgear.example',reason:'not_found',status:404,section:'Gear lists'}};
test('the broken-link template names the section; without one it reads as before',()=>{
  const t=brokenLinkPitch(p,asset,{senderName:'Alex',site});
  assert.match(t.body,/In the "Gear lists" section of "Hiking gear guide", the link to "hiking gear checklist" \(deadgear\.example\) returns a "page not found" error\./);
  const {section,...plain}=p.broken_link;
  assert.match(brokenLinkPitch({...p,broken_link:plain},asset,{senderName:'Alex',site}).body,/In "Hiking gear guide", the link to "hiking gear checklist"/);
  // A section stored before the boilerplate filter is not named.
  assert.doesNotMatch(brokenLinkPitch({...p,broken_link:{...plain,section:'Leave a comment'}},asset,{senderName:'Alex',site}).body,/Leave a comment/);
  assert.match(followupPitch({...p,history:[]},asset,{senderName:'Alex',site,subject:'Re: x'}).body,/still returns a "page not found" error/);
});

test('the AI writer gets the section and the mention sentence as verified facts, and may quote them',async()=>{
  const seen=[];const w=new PitchWriter({senderName:'Alex',providers:aiProviders({GROQ_API_KEY:'k'}),log:()=>{},
    fetchImpl:async(u,o)=>{if(String(u).endsWith('/models'))return new Response(JSON.stringify({data:[{id:'fixture-chat-70b'}]}),{headers:{'content-type':'application/json'}});
      const r=JSON.parse(o.body);seen.push(JSON.parse(r.messages[1].content.replace(/^[^\n]*\n/,'')));
      return new Response(JSON.stringify({choices:[{message:{content:`Subject: Broken link in your "Gear lists" section\n\nHi there,\n\nIn your "Gear lists" section of "Hiking gear guide", the link to "hiking gear checklist" (deadgear.example) returns a "page not found" error.\n\nIf you'd like a replacement, our Hiking Gear Checklist might work: https://gearuptofit.com/hiking-checklist/\n\nA printable hiking gear checklist by trip length and season.\n\nWould you consider pointing "hiking gear checklist" to the page above instead?\n\n${OPT_OUT}\n\nBest,\nAlex\ngearuptofit.com`}}]}),{headers:{'content-type':'application/json'}})}});
  const out=await w.write(p,asset,site);
  assert.equal(seen[0].broken_link.section,'Gear lists');assert.equal(out.writer,'groq',JSON.stringify(w.reasons));
  assert.equal(out.context,'broken_link','an AI first pitch carries the context of the spot it was given');
  // A section the model invents is still refused.
  const bad={subject:'x',body:'Hi there,\n\nIn your "Trail snacks" section the link is dead. https://gearuptofit.com/hiking-checklist/'};
  assert.equal(claimProblem(bad,{p,asset,facts:seen[0]}),'unverified_section');
  // Mentions: the sentence and section reach the facts (unlinked_mention only); the template thanks them for the spot.
  const m={id:'m1',kind:'mention',domain:'trailblog.example',page_url:'https://trailblog.example/gear',title:'Hiking gear guide',author:null,
    mention:{sentence:'We pack the list from Gear Up To Fit on every trip.',section:'Before you go'}};
  await w.write(m,{url:'https://gearuptofit.com/',title:'Gear Up To Fit',type:'brand'},site);
  assert.deepEqual(seen[1].mention,{sentence:'We pack the list from Gear Up To Fit on every trip.',section:'Before you go'});assert.equal(seen[1].situation,'unlinked_mention');
  assert.match(mentionPitch(m,{url:'https://gearuptofit.com/',title:'Gear Up To Fit'},{senderName:'Alex',site}).body,/Thanks for mentioning Gear Up To Fit in your "Before you go" section of "Hiking gear guide"\./);
  assert.match(mentionPitch({...m,mention:{sentence:m.mention.sentence,section:null}},{url:'https://gearuptofit.com/',title:'Gear Up To Fit'},{senderName:'Alex',site}).body,/Thanks for mentioning Gear Up To Fit in "Hiking gear guide"\./);
});

// W2-A hand-offs (BL-1, BL-2 of the backlink checks): where a link to us sits, and whether the page we read was cut off.
test('an existing link to us records its placement: in the article content or in the page furniture',async()=>{
  const ps={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
  const general={site:ps.domain,url:'https://plantastichaven.com/plan/',title:'Houseplant Care Plan',h1:'Houseplant Care Plan',type:'interactive_tool',terms:['houseplant','care']};
  const body=(inMain,inFooter)=>`<html><head><title>Houseplant care links</title></head><body><main><h1>Houseplant care links</h1><p>${'houseplant care watering light soil. '.repeat(80)}${inMain}</p></main><footer>${inFooter}</footer></body></html>`;
  const opts={asset:general,site:ps,ourDomains:[ps.domain]};
  const us='<a href="https://plantastichaven.com/plan/">Plan</a>';
  assert.equal(qualifyPage('https://blog.example/links',body(us,''),opts).linksToUs.placement,'content');
  assert.equal(qualifyPage('https://blog.example/links',body('',us),opts).linksToUs.placement,'boilerplate');
  const both=qualifyPage('https://blog.example/links',`<html><body><nav><a href="https://plantastichaven.com/">Home of plants</a></nav>${body(us,'').slice(12)}`,opts).linksToUs;
  assert.deepEqual([both.placement,both.url,both.anchor],['content','https://plantastichaven.com/plan','Plan'],'the content link is recorded, not the menu link before it');
  const outs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">r</a>`).join('');
  const cut='<html><head><title>Houseplant care links</title></head><body><main><h1>Houseplant care links</h1><h2>Watering</h2><p>'+'houseplant care watering light soil. '.repeat(80)+outs+us+'</p>';
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='plantlists.org')return new Response(`<main><h1>Best plant blogs</h1><p>${'houseplant care watering '.repeat(100)}</p><a href="https://blog.example/houseplant-links">Houseplant care links</a></main>`,{headers:{'content-type':'text/html'}});
    // A body longer than the read limit: fetchPage returns it cut off (truncated:true).
    if(u.hostname==='blog.example'&&u.pathname==='/houseplant-links'){const enc=new TextEncoder(),parts=[cut,'<p>'+'x '.repeat(300000),'</p></main></body></html>'];
      return new Response(new ReadableStream({start(c){for(const x of parts)c.enqueue(enc.encode(x));c.close()}}),{headers:{'content-type':'text/html'}})}
    return new Response('nf',{status:404})};
  const source={id:'src',site:ps.domain,domain:'plantlists.org',page_url:'https://plantlists.org/best',asset_url:general.url,status:'sent',resource_page:true,external_domains:14,score:80,history:[]};
  const state={prospects:{src:source},domains:{[`${ps.domain}|plantlists.org`]:'src'},mentions_at:{[ps.domain]:new Date().toISOString()},queries:{}};
  await discoverProspects({assets:[general],sites:[ps],state,fetchImpl:f,dfs:{canSpend:()=>false,affordable:()=>0},perAsset:0,linkGapCalls:0,hnQueries:0,deepdivePublishers:0});
  const p=Object.values(state.prospects).find(x=>x.domain==='blog.example');
  assert.equal(p.status,'already_linked');assert.equal(p.existing_link.placement,'content');assert.equal(p.page_truncated,true);
});

test('pitches say which spot they name (context), for the outreach statistics',()=>{
  const site={domain:'gearuptofit.com',topic:'hiking gear'};
  const a={url:'https://gearuptofit.com/hiking-checklist/',title:'Hiking Gear Checklist',type:'practical_guide'};
  const base={id:'c1',kind:'resource',domain:'trailblog.example',page_url:'https://trailblog.example/gear',title:'Hiking gear guide',author:null,fit_section:null};
  const ctx=(p,asset=a)=>templatePitch(p,asset,{senderName:'Alex',site}).context;
  assert.equal(ctx({...base,broken_link:{url:'https://deadgear.example/lists',anchor:'hiking gear checklist',host:'deadgear.example',reason:'not_found',section:'Packing'}}),'broken_link');
  assert.equal(ctx({...base,competitor_link:{host:'rival.example',anchor:'gear list',match:'specific',asset_url:'https://gearuptofit.com/other/'}}),'title_only','a competitor link paired with another of our pages is not named');
  assert.equal(ctx({...base,competitor_link:{host:'rival.example',anchor:'gear list',match:'specific',asset_url:a.url}}),'competitor_link');
  assert.equal(ctx({...base,list_page:{items:6,title:'Best hiking gear lists',other_section:'Other notable lists'}}),'list_section');
  assert.equal(ctx({...base,list_page:{items:6,title:'Best hiking gear lists'}}),'title_only');
  assert.equal(ctx({...base,fit_section:'Packing'}),'section');
  assert.equal(ctx({...base,cited_by_us:{our_url:a.url}}),'cited_by_us');
  assert.equal(ctx(base),'title_only');
  assert.equal(ctx({...base,fit_section:'Related posts'}),'title_only','a furniture heading is not named');
  assert.equal(mentionPitch({...base,kind:'mention'},{url:'https://gearuptofit.com/',title:'Gear Up To Fit'},{senderName:'Alex',site}).context,'mention');
});

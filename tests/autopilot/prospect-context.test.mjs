// v8 verified page context for pitches: the author we greet is a person (AIP-5), and the section we name is one of the
// article's own (AIP-4). Pure HTML fixtures; nothing is fetched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyPage,pageAuthor,siteOwnName} from '../../scripts/autopilot/prospect.mjs';
import {extractEditorialCandidates} from '../../scripts/autopilot/recipient-policy.mjs';
import {templatePitch} from '../../scripts/autopilot/pitch.mjs';

const site={domain:'g.com',topic:'running shoes'};
const para='Running shoes matter for beginners who start training. '.repeat(40);
const page=(ld,head='')=>`<html><head><title>Resources for New Runners</title>${head}${ld?`<script type="application/ld+json">${JSON.stringify(ld)}</script>`:''}</head><body><article><h1>Resources</h1><h2>Choosing running shoes</h2><p>${para}</p><p><a href="https://a.com/x">A</a> <a href="https://b.org/y">B</a> <a href="https://c.net/z">C</a></p></article></body></html>`;
const qualify=html=>qualifyPage('https://pub.example/r/',html,{asset:{title:'Running Shoe Guide'},site,ourDomains:['g.com']});
const greeting=q=>templatePitch({id:'a',title:q.title,author:q.author,fit_section:q.fit_section},{url:'https://g.com/x/',title:'Running Shoe Guide',description:''},{senderName:'A',site}).body.split('\n')[0];

test('AIP-5: only a person is the author: organisations, the site\'s own name and honorifics never become a greeting',()=>{
  const cases=[
    [{'@type':'Article',author:{'@type':'Organization',name:'Runner Weekly'}},'',null,'Hi there,'],
    [{'@type':'Article',author:[{'@type':'Organization',name:'Fit Media Group'}]},'',null,'Hi there,'],
    [{'@type':'Article',author:{'@type':'Person',name:'Jane Doe'}},'','Jane Doe','Hi Jane,'],
    [{'@type':'Article',author:{'@type':'Person',name:'Dr. Jane Doe'}},'','Dr. Jane Doe','Hi Jane,'],
    // An organisation listed first does not hide the person after it; an untyped author is read as a name.
    [{'@type':'Article',author:[{'@type':'Organization',name:'Fit Media Group'},{'@type':['Person'],name:'Sam Lee'}]},'','Sam Lee','Hi Sam,'],
    [{'@type':'Article',author:'Maria Lopez'},'','Maria Lopez','Hi Maria,'],
    // The site's own name typed as a Person is still not a person: an og:site_name that reads as a publication, or the name of a
    // publisher that is not a Person. (An og:site_name that reads as a person's name is a personal blog's: see W1T3-C2.)
    [{'@type':'Article',author:{'@type':'Person',name:'Trail Notes Daily'}},'<meta property="og:site_name" content="Trail Notes Daily">',null,'Hi there,'],
    [{'@type':'Article',author:{'@type':'Person',name:'Pace Lab'},publisher:{'@type':'Organization',name:'Pace Lab'}},'',null,'Hi there,'],
    [{'@type':'Article',author:{'@type':'Person',name:'admin'}},'',null,'Hi there,'],
  ];
  let wrong=0;
  for(const [ld,head,author,hi] of cases){const q=qualify(page(ld,head));
    assert.equal(q.author,author,JSON.stringify(ld));assert.equal(greeting(q),hi,JSON.stringify(ld));if(greeting(q)!==hi)wrong++}
  assert.equal(wrong,0);
});

test('AIP-4: the linking spot is a heading of the article itself, never a sidebar, widget or boilerplate heading',()=>{
  const p2='Running is a simple sport but beginners often pick the wrong gear and get injured in the first month of training. '.repeat(12);
  const outs='<p><a href="https://a.com/x">A</a> <a href="https://b.org/y">B</a> <a href="https://c.net/z">C</a> <a href="https://d.io/w">D</a></p>';
  const opts={asset:{title:'Running Shoe Buying Guide',h1:'Running Shoe Buying Guide'},site:{topic:'running shoes',domain:'gearuptofit.com'},ourDomains:['gearuptofit.com']};
  // The exp3 page: the article has "Getting started" and "Training plans"; the sidebar has "Popular running shoe reviews".
  const aside=`<html><head><title>Resources for New Runners</title></head><body><nav><a href="/">Home</a></nav>
<article><h1>Resources for New Runners</h1><h2>Getting started</h2><p>${p2}</p>${outs}<h2>Training plans</h2><p>${p2}</p></article>
<aside class="sidebar"><h2>Popular running shoe reviews</h2><ul><li><a href="/r1">Shoe review 1</a></li></ul></aside>
<footer><h2>Leave a reply</h2></footer></body></html>`;
  const q=qualifyPage('https://pub.example/new-runners/',aside,opts);
  assert.ok(['Getting started','Training plans',null].includes(q.fit_section),String(q.fit_section));assert.equal(q.qualified,true);
  // A boilerplate heading inside the article ("Related running shoe posts", first of the equal matches) is not a spot either; a real matching h3 is.
  const inside=`<html><head><title>Resources for New Runners</title></head><body><article><h1>Resources for New Runners</h1><h2>Getting started</h2><p>${p2}</p>${outs}
<h2>Related running shoe posts</h2><p>${p2}</p><h3>Choosing running shoes</h3><p>${p2}</p></article></body></html>`;
  const r=qualifyPage('https://pub.example/new-runners/',inside,opts);
  assert.equal(r.fit_section,'Choosing running shoes');assert.ok(r.fit_excerpt.startsWith('Running is a simple sport'),r.fit_excerpt.slice(0,60));
  let wrong=0;for(const x of [q,r])if(/popular|related|reply/i.test(String(x.fit_section)))wrong++;
  assert.equal(wrong,0);
});

test('W1T3-SAFE-1: the author is read from the article\'s own node only, never from a review or a related post',()=>{
  const graph={'@context':'https://schema.org','@graph':[{'@type':'Article',headline:'Best running shoes 2026',author:{'@type':'Organization',name:'Runner Weekly'}},
    {'@type':'Review',itemReviewed:{'@type':'Product',name:'Shoe X'},author:{'@type':'Person',name:'Bob Smith'}}]};
  const related=[{'@type':'NewsArticle',author:[{'@type':'Organization',name:'Fit Media Group'}]},{'@type':'BlogPosting',headline:'Related: marathon tips',author:{'@type':'Person',name:'Carol Jones'}}];
  for(const ld of [graph,related]){const q=qualify(page(ld));assert.equal(q.author,null,JSON.stringify(ld));assert.equal(greeting(q),'Hi there,')}
  // So a reviewer's published address never outranks the editorial inbox as the "named author".
  const body='<article><h1>Best running shoes</h1><p>Shoe X review by Bob Smith, guest writer: <a href="mailto:bob.smith@rw.example">bob.smith@rw.example</a>.</p><p>For editorial pitches and story ideas email <a href="mailto:editor@rw.example">editor@rw.example</a>.</p></article>';
  const html=`<html><head><script type="application/ld+json">${JSON.stringify(graph)}</script></head><body>${body}</body></html>`;
  const top=extractEditorialCandidates(html,'https://rw.example/best-shoes',{domain:'rw.example',author:pageAuthor(html)||''}).sort((a,b)=>b.rank-a.rank)[0];
  assert.equal(top.email,'editor@rw.example');assert.notEqual(top.role,'named_author');
  // The article's own Person author is still found, also after an Organization in its own list, and with no article type at all.
  assert.equal(qualify(page({'@context':'https://schema.org','@graph':[{'@type':'WebSite',name:'RW'},{'@type':'BlogPosting',author:[{'@type':'Organization',name:'RW'},{'@type':'Person',name:'Sam Lee'}]},
    {'@type':'Review',author:{'@type':'Person',name:'Bob Smith'}}]})).author,'Sam Lee');
  assert.equal(qualify(page({'@type':'Recipe',author:{'@type':'Person',name:'Maria Lopez'}})).author,'Maria Lopez');
});

test('W1T3-C2: a personal blog keeps its author when the site is named after the blogger',()=>{
  for(const [ld,head] of [[{'@type':'BlogPosting',author:{'@type':'Person',name:'Jane Doe'}},'<meta property="og:site_name" content="Jane Doe">'],
    [{'@type':'BlogPosting',author:{'@type':'Person',name:'Jane Doe'},publisher:{'@type':'Person',name:'Jane Doe'}},''],
    [{'@type':'BlogPosting',author:{'@type':'Person',name:'Jane Doe'},publisher:{'@type':['Person','Organization'],name:'Jane Doe'}},'<meta property="og:site_name" content="Jane Doe">'],
    [{'@type':'BlogPosting',author:'Jane Doe'},'<meta property="og:site_name" content="Jane Doe">']]){
    const q=qualify(page(ld,head));assert.equal(q.author,'Jane Doe',JSON.stringify(ld)+head);assert.equal(greeting(q),'Hi Jane,')}
  // The blogger's own address on the article is then found as the named author's.
  const html=`<html><head><meta property="og:site_name" content="Jane Doe"><script type="application/ld+json">${JSON.stringify({'@type':'BlogPosting',author:{'@type':'Person',name:'Jane Doe'}})}</script></head><body><article><p>I am the author of this blog. Email me at <a href="mailto:jane.doe@janedoe.example">jane.doe@janedoe.example</a>.</p></article></body></html>`;
  assert.deepEqual(extractEditorialCandidates(html,'https://janedoe.example/post/',{domain:'janedoe.example',author:pageAuthor(html)||''}).map(c=>[c.email,c.role]),[['jane.doe@janedoe.example','named_author']]);
  // A publication's name is still not a person: an Organization publisher, or an og:site_name that reads as an organisation.
  for(const [ld,head] of [[{'@type':'Article',author:{'@type':'Person',name:'Pace Lab'},publisher:{'@type':'Organization',name:'Pace Lab'}},''],
    [{'@type':'Article',author:{'@type':'Person',name:'Trail Running Weekly'}},'<meta property="og:site_name" content="Trail Running Weekly">']])
    assert.equal(qualify(page(ld,head)).author,null,JSON.stringify(ld));
  assert.equal(siteOwnName('Jane Doe','<meta property="og:site_name" content="Jane Doe">',[]),false);
  assert.equal(siteOwnName('Runner Weekly','<meta property="og:site_name" content="Runner Weekly">',[]),true);
  assert.equal(siteOwnName('Pace Lab','',[{'@type':'Article',publisher:{'@type':'Organization',name:'Pace Lab'}}]),true);
});

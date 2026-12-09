import test from 'node:test';
import assert from 'node:assert/strict';
import {extractFeatures} from '../../scripts/autopilot/crawl.mjs';
import {linkability,rankPortfolio} from '../../scripts/autopilot/score.mjs';
import {citationFeatures,citationReadiness,READINESS_BASIS,pageSignals} from '../../scripts/autopilot/citation.mjs';

const URL_='https://plants.example.com/pothos-water',DOMAIN='plants.example.com';
const footer='<footer><a href="https://en.wikipedia.org/wiki/A">W</a><a href="https://www.cdc.gov/x">CDC</a><a href="https://nih.gov/y">NIH</a><a href="https://shop.example.net/">shop</a></footer>';
const nav='<nav><ul><li><a href="/a">a</a></li><li><a href="https://www.who.int/">WHO</a></li></ul></nav>';
const body='<p>'+'word '.repeat(900)+'</p>';
const good=`<html><head><title>How long to water a pothos?</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Article","author":{"@id":"#jane"},"datePublished":"2025-01-02","dateModified":"2026-11-01"},{"@type":"Person","@id":"#jane","name":"Jane Roe"},{"@type":"FAQPage"}]}</script></head>
<body>${nav}<main><article><h1>How often to water a pothos</h1><p>Water a pothos every 7-10 days, when the top 2 inches (5 cm) of soil are dry; 63% of failures come from overwatering in winter, when growth slows.</p>
<h2>What is the best schedule?</h2>${body}<ul><li>one</li><li>two</li></ul><table><tr><td>Season</td></tr></table>
<h2>Why do leaves yellow?</h2><p>See <a href="https://extension.umn.edu/x">UMN Extension</a>, <a href="https://garden.example.org/y">a guide</a> and <a href="https://soil.example.info/z">soil notes</a>.</p>
<blockquote>Overwatering is the top killer.</blockquote></article></main>${footer}</body></html>`;
const weak=`<html><head><title>Pothos</title></head><body>${nav}<main><h1>Pothos</h1><h2>Intro</h2><p>${'pothos is a plant people like a lot. '.repeat(150)}</p></main>${footer}</body></html>`;

test('AEO-5: citations, external domains, lists and tables are counted in the content area only (nav and footer excluded)',()=>{
  const f=extractFeatures(URL_,good,DOMAIN);
  assert.equal(f.authority_citations,1,'only the in-content extension.umn.edu link; footer wikipedia/cdc/nih and nav who.int do not count');
  assert.equal(f.external_domains,3,'umn.edu, example.org, example.info: footer and nav hosts excluded');
  assert.equal(f.lists,1,'the nav <ul> is not a content list');
  assert.equal(f.tables,1);
  // Footer-only citations give no evidence at all.
  const w=extractFeatures('https://plants.example.com/pothos',weak,DOMAIN);
  assert.equal(w.authority_citations,0);assert.equal(w.external_domains,0);assert.equal(w.lists,0);
  // Internal links still come from the whole page (menus count as inbound links for the internal-link plan).
  assert.ok(f.internal_links.includes('https://plants.example.com/a'));
});

test('AEO-5: linkability drops for a page whose citations sit in the footer (snapshot)',()=>{
  const f={url:URL_,final_url:URL_,...extractFeatures(URL_,good,DOMAIN)};
  // What the old whole-page counting gave for the same page: 5 authority hosts, 8 domains, 2 lists.
  const old={...f,authority_citations:5,external_domains:8,lists:2};
  const now=linkability(f),before=linkability(old);
  assert.ok(now.score<before.score,`content-only evidence lowers the score (${before.score} -> ${now.score})`);
  assert.ok(!now.reasons.some(r=>/authoritative sources/.test(r)),'no "Cites N authoritative sources" reason from footer links');
  assert.ok(before.reasons.some(r=>/Cites 5 authoritative sources/.test(r)));
});

test('AEO-6: answer-first lead bounds (15-90 words before the first H2)',()=>{
  const page=lead=>`<html><body><main><article><h1>T</h1><p>${lead}</p><h2>Next</h2><p>${'x '.repeat(400)}</p></article></main></body></html>`;
  const w=n=>Array.from({length:n},(_,i)=>'w'+i).join(' ');
  for(const [n,want] of [[14,false],[15,true],[90,true],[91,false]])
    assert.equal(citationFeatures(page(w(n)),URL_,DOMAIN).answer_first,want,`${n} words`);
  // No paragraph before the first H2: no lead.
  const noLead=`<html><body><main><h2>Start</h2><p>${w(40)}</p></main></body></html>`;
  assert.equal(citationFeatures(noLead,URL_,DOMAIN).answer_first,false);assert.equal(citationFeatures(noLead,URL_,DOMAIN).lead_words,0);
});

test('AEO-6: features of a strong and a weak page; nav/footer links and lists are excluded',()=>{
  const f=citationFeatures(good,URL_,DOMAIN);
  assert.equal(f.answer_first,true);
  assert.equal(f.question_headings,2);
  assert.equal(f.content_tables,1);assert.equal(f.content_lists,1);
  assert.equal(f.quotes,1);
  assert.equal(f.cited_domains,3);assert.equal(f.authority_cited,1);
  assert.ok(f.stats_per_1k>0,'7-10 days, 2 inches, 5 cm, 63%');
  assert.equal(f.author,true,'@graph Person reached through the @id reference');
  assert.equal(f.published,true);assert.equal(f.modified,true);
  const w=citationFeatures(weak,'https://plants.example.com/pothos',DOMAIN);
  assert.deepEqual([w.answer_first,w.question_headings,w.content_lists,w.cited_domains,w.authority_cited,w.author,w.published,w.modified],[false,0,0,0,0,false,false,false]);
});

test('AEO-6: author from JSON-LD Person, meta author or rel=author; an Organization author is not a named author',()=>{
  const wrap=head=>`<html><head>${head}</head><body><main><p>x</p></main></body></html>`;
  const has=h=>citationFeatures(wrap(h),URL_,DOMAIN).author;
  assert.equal(has('<script type="application/ld+json">{"@type":"Article","author":{"@type":"Person","name":"Jane Roe"}}</script>'),true);
  assert.equal(has('<script type="application/ld+json">{"@type":"Article","author":[{"@type":"Organization","name":"Plants Inc"},{"@type":"Person","name":"Jane Roe"}]}</script>'),true);
  assert.equal(has('<script type="application/ld+json">{"@type":"Article","author":{"@type":"Organization","name":"Plants Inc"}}</script>'),false);
  assert.equal(has('<meta name="author" content="Jane Roe">'),true);
  assert.equal(has('<link rel="author" href="/about-jane">'),true);
  assert.equal(has(''),false);
  // Dates: meta article times count too.
  const d=citationFeatures(wrap('<meta property="article:published_time" content="2025-01-01">'),URL_,DOMAIN);
  assert.equal(d.published,true);assert.equal(d.modified,false);
});

test('AEO-6: the score is the sum of the weights of the present features; basis says it is not observed AI citations',()=>{
  const r=citationReadiness(citationFeatures(good,URL_,DOMAIN));
  assert.equal(r.basis,READINESS_BASIS);assert.match(r.basis,/not observed AI citations/);
  const weights={answer_first:20,question_headings:10,structured:10,statistics:15,cites_sources:20,author:15,dated:10};
  assert.equal(Object.values(weights).reduce((a,b)=>a+b,0),100);
  assert.equal(r.score,r.present.reduce((n,k)=>n+weights[k],0));
  assert.deepEqual([...r.present,...r.missing.map(m=>m.feature)].sort(),Object.keys(weights).sort());
  const w=citationReadiness(citationFeatures(weak,'https://plants.example.com/pothos',DOMAIN));
  assert.equal(w.score,w.present.reduce((n,k)=>n+weights[k],0));assert.match(w.basis,/not observed AI citations/);
  assert.ok(w.score<r.score);assert.ok(w.missing.every(m=>m.feature&&m.fix));
  // Never a claim of being cited by AI.
  assert.doesNotMatch(JSON.stringify([r,w]),/cited by AI|AI cites|is cited/i);
  // No features: score 0, every item missing.
  const none=citationReadiness(null);assert.equal(none,null);
});

test('AEO-6: extractFeatures stores rec.cite; rankPortfolio attaches citation {score,missing keys}, null for an old cache record',()=>{
  const f=extractFeatures(URL_,good,DOMAIN);
  assert.ok(f.cite&&typeof f.cite.answer_first==='boolean');
  const rec={site:DOMAIN,url:URL_,final_url:URL_,status:200,technical_status:'technically_eligible',...f};
  const {cite,...old}=rec;
  const ranked=rankPortfolio([{site:DOMAIN,pages:[rec,{...old,url:URL_+'-old',final_url:URL_+'-old'}]}],{topics:new Map()});
  const a=ranked.find(x=>x.url===URL_),b=ranked.find(x=>x.url===URL_+'-old');
  assert.equal(a.citation.score,citationReadiness(cite).score);
  assert.deepEqual(a.citation.missing,citationReadiness(cite).missing.map(m=>m.feature));
  assert.equal(a.citation.basis,'heuristic');
  assert.equal(b.citation,null,'not measured yet');
  // Display only: promotion is the same with and without the readiness features.
  assert.equal(a.promotion,b.promotion);assert.equal(a.linkability,b.linkability);
  // Public JSON carries keys, not HTML.
  assert.doesNotMatch(JSON.stringify(a.citation),/</);
});

test('AEO-6: per-site counts of pages missing an answer-first lead, author, dates or citations (counts only)',()=>{
  const f=extractFeatures(URL_,good,DOMAIN),w=extractFeatures('https://plants.example.com/pothos',weak,DOMAIN);
  const pages=[{url:URL_,status:200,...f},{url:'https://plants.example.com/pothos',status:200,...w},{url:'https://plants.example.com/old',status:200,title:'x'},{url:'https://plants.example.com/gone',status:404}];
  const [s]=pageSignals([{site:DOMAIN,pages}]);
  assert.deepEqual(s,{site:DOMAIN,pages:3,readiness_measured:2,missing_answer_first:1,missing_author:1,missing_dates:1,missing_citations:1,
    monetization_measured:2,monetized_pages:0,affiliate_links:0,basis:{readiness:'heuristic',monetization:'observed'}});
});

// A guard against quadratic time, not a benchmark: quadratic on 2.4 MB takes minutes; 3 s leaves room for a loaded CI runner
// (it ran 450-540 ms alone and once over 1 s with the whole suite on GitHub's runner, 2026-12-08).
test('AEO-6: a hostile 2.4 MB page finishes in linear time (under 3 seconds)',()=>{
  const big='<p>'+'<h2>x?</h2><p>1 % <a href="https://a.gov/">a</a> 1,2,3,4,5,6,7'.repeat(39000);
  assert.ok(big.length>2.4e6);
  const t=Date.now();citationFeatures(big,URL_,DOMAIN);const ms=Date.now()-t;
  assert.ok(ms<3000,`took ${ms} ms`);
  const digits='<main><p>'+'1,'.repeat(1.2e6)+'</p></main>';
  const t2=Date.now();citationFeatures(digits,URL_,DOMAIN);assert.ok(Date.now()-t2<3000,'a long run of number-like text stays linear');
});

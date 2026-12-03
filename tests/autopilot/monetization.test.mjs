import test from 'node:test';
import assert from 'node:assert/strict';
import {extractFeatures} from '../../scripts/autopilot/crawl.mjs';
import {rankPortfolio,internalLinkPlan,revenuePathPlan} from '../../scripts/autopilot/score.mjs';
import {monetization} from '../../scripts/autopilot/citation.mjs';
import {pitchable} from '../../scripts/autopilot/assets.mjs';

const D='plants.example.com',U=`https://${D}/pothos-water`;
const wrap=(content,extra='')=>`<html><head><title>Pothos</title></head><body><nav><a href="https://amzn.to/navlink">deal</a></nav><main><article><h1>Pothos</h1><p>${'word '.repeat(300)}</p>${content}</article></main>${extra}</body></html>`;

test('REV-1/GA-7: affiliate links from the content: amazon with tag=, amzn.to, rel=sponsored; the tag value is never stored',()=>{
  const html=wrap('<a href="https://www.amazon.com/dp/B0X?tag=papalex-20" rel="sponsored nofollow">Buy a meter</a><a href="https://amzn.to/abc">meter</a><a href="https://www.amazon.com/dp/B0Y">no tag</a>',
    '<footer><a href="https://www.amazon.com/dp/B0Z?tag=footer-20">footer</a></footer>');
  const f=extractFeatures(U,html,D);
  assert.deepEqual(f.monetization,{affiliate_links:2,networks:['amazon'],sponsored:1});
  const s=JSON.stringify(f);
  assert.equal(s.includes('papalex-20'),false);assert.equal(s.includes('footer-20'),false);
  assert.equal(s.includes('tag='),false,'no affiliate URL with its tag is kept anywhere in the record');
});

test('GA-7: the fixed pattern list: networks, Impact/CJ hosts, same-site cloaks and rel=sponsored; nav and footer excluded',()=>{
  const m=c=>monetization(c,U,D);
  const a=(h,rel='')=>`<a href="${h}"${rel?` rel="${rel}"`:''}>x</a>`;
  assert.deepEqual(m(a('https://shareasale.com/r.cfm?b=1&u=2')),{affiliate_links:1,networks:['shareasale'],sponsored:0});
  assert.deepEqual(m(a('https://www.awin1.com/cread.php?awinmid=1')),{affiliate_links:1,networks:['awin'],sponsored:0});
  assert.deepEqual(m(a('https://www.anrdoezrs.net/click-1')+a('https://www.kqzyfj.com/x')+a('https://www.tkqlhce.com/y')+a('https://www.jdoqocy.com/z')+a('https://www.dpbolvw.net/q')),{affiliate_links:5,networks:['cj'],sponsored:0});
  assert.deepEqual(m(a('https://brand.sjv.io/c/1')+a('https://brand.pxf.io/c/2')),{affiliate_links:2,networks:['impact'],sponsored:0});
  assert.deepEqual(m(a('https://click.linksynergy.com/deeplink?id=1')),{affiliate_links:1,networks:['rakuten'],sponsored:0});
  assert.deepEqual(m(a('https://prf.hn/click/camref:1')),{affiliate_links:1,networks:['partnerize'],sponsored:0});
  assert.deepEqual(m(a('https://abc.hop.clickbank.net/')),{affiliate_links:1,networks:['clickbank'],sponsored:0});
  assert.deepEqual(m(a('https://go.skimresources.com/?id=1')),{affiliate_links:1,networks:['skimlinks'],sponsored:0});
  assert.deepEqual(m(a('/go/meter')+a(`https://${D}/recommends/soil`)+a(`https://${D}/out/pot`)),{affiliate_links:3,networks:['own_redirect'],sponsored:0});
  assert.deepEqual(m(a('https://brand.example.net/p','sponsored')),{affiliate_links:1,networks:[],sponsored:1});
  // Not affiliate: amazon without tag=, a plain outbound link, a same-site page under /goals/, a lookalike host.
  assert.deepEqual(m(a('https://www.amazon.co.uk/dp/B0')+a('https://example.org/x')+a(`/goals/plan`)+a('https://notshareasale.com/r.cfm')+a('https://amzn.to.evil.example/x')),{affiliate_links:0,networks:[],sponsored:0});
  // Through extractFeatures the nav and footer are excluded.
  const f=extractFeatures(U,wrap(a('https://example.org/x'),`<footer>${a('https://amzn.to/f')+a('https://x.example.net/','sponsored')}</footer>`),D);
  assert.deepEqual(f.monetization,{affiliate_links:0,networks:[],sponsored:0});
});

const page=(slug,extra={})=>({site:D,url:`https://${D}/${slug}`,final_url:`https://${D}/${slug}`,status:200,technical_status:'technically_eligible',title:slug,h1:slug,
  words:2400,h2_count:8,tables:1,lists:4,images:6,videos:0,interactive:false,schema:[],external_domains:6,authority_citations:3,internal_links:[],terms:[],...extra});

test('REV-1: rankPortfolio passes the observed counts; pitchable is unchanged for commercial pages',()=>{
  const mon={affiliate_links:4,networks:['amazon'],sponsored:0};
  const crawl=[{site:D,pages:[page('best-moisture-meters-review',{title:'Best moisture meters: review',h1:'Best moisture meters: review',monetization:mon}),page('pothos-guide',{title:'Pothos watering guide',h1:'Pothos watering guide'})]}];
  const ranked=rankPortfolio(crawl,{topics:new Map()});
  const shop=ranked.find(a=>/meters/.test(a.url)),guide=ranked.find(a=>/guide/.test(a.url));
  assert.deepEqual(shop.monetization,{...mon,basis:'observed'});
  assert.equal(guide.monetization,null,'no measurement yet (old cache record)');
  const plain=rankPortfolio([{site:D,pages:crawl[0].pages.map(({monetization,...p})=>p)}],{topics:new Map()});
  for(const a of ranked){const b=plain.find(x=>x.url===a.url);assert.equal(a.promotion,b.promotion);assert.equal(a.linkability,b.linkability);
    assert.deepEqual(pitchable(a,{domain:D,assets:[]}),pitchable(b,{domain:D,assets:[]}))}
});

test('REV-1: revenue-path suggestions go from pitchable assets to monetized same-site pages with 2+ shared core terms, not yet linked; labelled prediction',()=>{
  const mon={affiliate_links:3,networks:['amazon'],sponsored:0};
  const guide=page('pothos-watering-guide',{title:'Pothos watering guide',h1:'Pothos watering guide',terms:['pothos','watering','moisture','meter','moisture meter','soil']});
  const linked=page('linked-guide',{title:'Pothos soil moisture guide',h1:'Pothos soil moisture guide',terms:['pothos','soil','moisture','meter','moisture meter'],internal_links:[`https://${D}/best-moisture-meter`]});
  const shop=page('best-moisture-meter',{title:'Best moisture meter for pothos',h1:'Best moisture meter for pothos',monetization:mon});
  const offTopic=page('best-pruning-shears',{title:'Best pruning shears',h1:'Best pruning shears',monetization:mon});
  const crawl=[{site:D,pages:[guide,linked,shop,offTopic]}];
  const assets=[{site:D,url:guide.url,title:guide.title,pitchable:true,promotion:80},{site:D,url:linked.url,title:linked.title,pitchable:true,promotion:70},
    {site:D,url:shop.url,title:shop.title,pitchable:false,promotion:60}];
  const plan=revenuePathPlan(crawl,assets);
  assert.deepEqual(plan.map(s=>[s.from,s.to]),[[guide.url,shop.url]],'the linked guide already links to the shop; the shears page shares no topic');
  assert.equal(plan[0].kind,'revenue_path');assert.equal(plan[0].basis,'prediction');assert.match(plan[0].why,/prediction/);
  assert.ok(plan[0].anchor);
  // Through internalLinkPlan with the option, and never without it.
  assert.ok(internalLinkPlan(crawl,assets,{revenuePaths:true}).some(s=>s.kind==='revenue_path'));
  assert.ok(!internalLinkPlan(crawl,assets).some(s=>s.kind==='revenue_path'));
  // A non-pitchable source gives nothing.
  assert.deepEqual(revenuePathPlan(crawl,assets.map(a=>({...a,pitchable:false}))),[]);
});

test('GA-7: an internal-link suggestion notes "passes readers to N monetized pages" (prediction) only when its target links to one',()=>{
  const mon={affiliate_links:2,networks:['amazon'],sponsored:0};
  const terms=['watering','calculator','watering calculator','houseplants'];
  const target=page('watering-calculator',{title:'Watering Calculator for Houseplants',h1:'Watering Calculator for Houseplants',internal_links:[`https://${D}/best-hose`,`https://${D}/best-can`]});
  const pages=[target,page('best-hose',{monetization:mon}),page('best-can',{monetization:mon}),...['s1','s2'].map(s=>page(s,{words:900,terms}))];
  const asset={site:D,url:target.url,title:target.title,h1:target.h1,promotion:80};
  const plan=internalLinkPlan([{site:D,pages}],[asset]);
  assert.ok(plan.length);
  for(const s of plan)assert.equal(s.revenue_note,'passes readers to 2 monetized pages (prediction)');
  const plain=internalLinkPlan([{site:D,pages:[{...target,internal_links:[]},...pages.slice(1)]}],[asset]);
  assert.ok(plain.length&&plain.every(s=>s.revenue_note===undefined));
});

test('GA-7 review: a monetized page linked from (nearly) every page sits in the menu: it is not counted as a revenue path',()=>{
  const mon={affiliate_links:2,networks:['amazon'],sponsored:0},menu=`https://${D}/best-hose`;
  const terms=['watering','calculator','watering calculator','houseplants'];
  const target=page('watering-calculator',{title:'Watering Calculator for Houseplants',h1:'Watering Calculator for Houseplants',internal_links:[menu]});
  const pages=[target,page('best-hose',{monetization:mon,internal_links:[menu]}),...['s1','s2','s3','s4'].map(s=>page(s,{words:900,terms,internal_links:[menu]}))];
  const plan=internalLinkPlan([{site:D,pages}],[{site:D,url:target.url,title:target.title,h1:target.h1,promotion:80}]);
  assert.ok(plan.length);assert.ok(plan.every(s=>s.revenue_note===undefined));
});

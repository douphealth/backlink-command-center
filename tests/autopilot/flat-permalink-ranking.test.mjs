import test from 'node:test';
import assert from 'node:assert/strict';
import {rankPortfolio} from '../../scripts/autopilot/score.mjs';
import {pitchable} from '../../scripts/autopilot/assets.mjs';

const site={domain:'garden.example.org',assets:[]};
function page(path,title){
  const url='https://'+site.domain+'/'+path.replace(/^\//,'')+'/';
  return {site:site.domain,url,final_url:url,status:200,technical_status:'technically_eligible',
    title,h1:title,words:1800,h2_count:8,tables:2,lists:4,images:5,authority_citations:5,
    external_domains:5,schema:['HowTo'],internal_links:[],terms:[]};
}

test('flat WordPress permalinks do not fabricate a 40+ page template family or suppress editorial candidates',()=>{
  const featured=[
    page('plant-light-requirements','Plant light requirements: measuring indoor sunlight'),
    page('split-leaf-philodendron-care','Split-leaf philodendron care guide'),
    page('soil-testing-methodology','Soil testing methodology for indoor plants'),
    page('watering-methodology','Watering methodology for houseplants'),
    page('root-health-methodology','Root health methodology for potted plants')
  ];
  const otherPages=Array.from({length:45},(_,i)=>page('article-'+i,'Editorial article '+i));
  const ranked=rankPortfolio([{site:site.domain,pages:[...featured,...otherPages]}],{maxPerSite:100});
  assert.equal(ranked.length,50);
  assert.ok(ranked.every(a=>!a.reasons.some(r=>r.includes('templated sibling'))));
  for(const p of featured.filter(p=>p.title.includes('methodology'))){
    const a=ranked.find(a=>a.url===p.url);
    assert.ok(a);
    assert.equal(pitchable(a,site).ok,true);
  }
});

test('explicit non-root comparison route retains existing sibling demotion',()=>{
  const pages=Array.from({length:8},(_,i)=>page('compare/a-vs-'+i,'A vs '+i+' comparison'));
  const ranked=rankPortfolio([{site:site.domain,pages}],{maxPerSite:100});
  assert.equal(ranked.length,8);
  assert.equal(ranked.filter(a=>a.reasons.some(r=>r.includes('templated sibling'))).length,6);
});

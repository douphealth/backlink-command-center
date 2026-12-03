import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyAsset} from '../../scripts/editorial-opportunity-engine.mjs';
import {rankPortfolio,linkability} from '../../scripts/autopilot/score.mjs';
import {pitchable} from '../../scripts/autopilot/assets.mjs';

// AEO-1: a site's own topic words and brand domain are not sales intent; "review" in the study sense is not either.
const AMFS={domain:'affiliatemarketingforsuccess.com',topic:'affiliate marketing',assets:['https://affiliatemarketingforsuccess.com/affiliate-marketing/']};
const YT='https://affiliatemarketingforsuccess.com/affiliate-marketing/how-to-use-youtube-for-affiliate-marketing/';
const PIN='https://affiliatemarketingforsuccess.com/affiliate-marketing/affiliate-marketing-on-pinterest/';
const ctx={topic:AMFS.topic,domain:AMFS.domain};

test('an affiliate-marketing guide on an affiliate-marketing site is a guide, not a sales page; no context keeps the old label',()=>{
  assert.equal(classifyAsset(YT,'How to Use YouTube for Affiliate Marketing',ctx).type,'practical_guide');
  assert.equal(classifyAsset(YT,'How to Use YouTube for Affiliate Marketing').type,'commercial');
  // Only the SALES test sees the stripped text: other branches still read the topic words.
  assert.equal(classifyAsset('https://ex.com/affiliate-calculator/','Affiliate commission calculator',{topic:'affiliate marketing',domain:'ex.com'}).type,'interactive_tool');
});

test('a spaced-repetition review schedule is not commercial and passes the review-title gate',()=>{
  const url='https://gearuptogrow.com/learning/spaced-repetition/',title='Spaced Repetition: A Simple Review Schedule';
  assert.notEqual(classifyAsset(url,title,{topic:'study skills spaced repetition',domain:'gearuptogrow.com'}).type,'commercial');
  // Every title reaches the SALES test (each is commercial on the old code); site context drops study-sense "review".
  for(const t of [title,'How long should a review session be','Choosing a review interval','The review cycle']){
    assert.notEqual(classifyAsset('https://gearuptogrow.com/x/',t,{domain:'gearuptogrow.com'}).type,'commercial',t);
    // No context keeps the old behaviour (the Cloudflare opportunity snapshot calls classifyAsset without context).
    assert.equal(classifyAsset('https://gearuptogrow.com/x/',t).type,'commercial',t);
  }
  const a={site:'gearuptogrow.com',url:'https://gearuptogrow.com/learning/review-schedule/',title,type:'practical_guide',words:2400,linkability:80,reasons:[]};
  assert.deepEqual(pitchable(a,{domain:'gearuptogrow.com',assets:[]}),{ok:true,why:'in-depth guide'});
  for(const t of ['A Review Session That Sticks','How to pick a review interval'])
    assert.equal(pitchable({...a,title:t},{domain:'gearuptogrow.com',assets:[]}).ok,true,t);
});

test('the site\'s own .shop brand domain in a title is not sales intent',()=>{
  const url='https://stainsolver.shop/red-wine-on-carpet',title='Red Wine on Carpet: What Works | StainSolver.shop';
  assert.equal(classifyAsset(url,title).type,'commercial');
  assert.notEqual(classifyAsset(url,title,{domain:'stainsolver.shop'}).type,'commercial');
  assert.notEqual(classifyAsset('https://www.checkthetag.shop/symbols/do-not-tumble-dry','Do Not Tumble Dry symbol meaning - CheckTheTag.shop',{domain:'checkthetag.shop'}).type,'commercial');
  // Another shop named in the title still counts.
  assert.equal(classifyAsset(url,'Red wine stain remover deals at OtherBrand.shop',{domain:'stainsolver.shop'}).type,'commercial');
});

test('genuinely commercial pages are still rejected with site context',()=>{
  const fit={topic:'running shoes',domain:'gearuptofit.com'},site={domain:'gearuptofit.com',assets:[]};
  assert.equal(classifyAsset('https://gearuptofit.com/health/ranking-the-best-cough-drops/','Top 10 Best Cough Drops',fit).type,'commercial');
  assert.equal(classifyAsset('https://affiliatemarketingforsuccess.com/review/jasper-ai/','Jasper AI',ctx).type,'commercial');
  assert.equal(classifyAsset('https://affiliatemarketingforsuccess.com/affiliate-programs-coupon/','Affiliate program coupon',ctx).type,'commercial');
  const base={site:AMFS.domain,type:'practical_guide',words:3000,linkability:90,reasons:[]};
  assert.equal(pitchable({...base,url:'https://affiliatemarketingforsuccess.com/review/jasper-ai/',title:'Jasper AI guide'},AMFS).ok,false);
  assert.equal(pitchable({...base,url:'https://affiliatemarketingforsuccess.com/x/',title:'Best affiliate programs for beginners'},AMFS).ok,false);
  assert.equal(pitchable({...base,url:'https://gearuptofit.com/x/',title:'Best running shoes for flat feet'},site).ok,false);
});

function page(url,title){
  return {url,final_url:url,status:200,technical_status:'technically_eligible',title,h1:title,words:3300,h2_count:12,tables:2,lists:6,
    images:8,videos:1,authority_citations:5,external_domains:8,schema:['HowTo'],modified:new Date(Date.now()-30*864e5).toISOString(),internal_links:[],terms:[]};
}
test('rankPortfolio passes each site\'s topic (default: functions/_lib/sites.js) so in-depth topic guides become pitchable',()=>{
  const crawl=[{site:AMFS.domain,pages:[page(YT,'How to Use YouTube for Affiliate Marketing'),page(PIN,'Affiliate Marketing on Pinterest: The Complete Guide')]}];
  for(const ranked of [rankPortfolio(crawl,{maxPerSite:100}),rankPortfolio(crawl,{maxPerSite:100,topics:new Map([[AMFS.domain,AMFS.topic]])})]){
    assert.equal(ranked.length,2);
    for(const a of ranked){
      assert.equal(a.type,'practical_guide',a.url);
      assert.ok(a.linkability>=75,a.url+' '+a.linkability);
      assert.deepEqual(pitchable(a,AMFS),{ok:true,why:'in-depth guide'});
    }
  }
  // An explicit empty topic map keeps the old (commercial) classification.
  const old=rankPortfolio(crawl,{maxPerSite:100,topics:new Map()});
  assert.ok(old.every(a=>a.type==='commercial'&&!pitchable(a,AMFS).ok));
  assert.equal(linkability(page(YT,'How to Use YouTube for Affiliate Marketing')).type,'commercial');
  assert.equal(linkability(page(YT,'How to Use YouTube for Affiliate Marketing'),ctx).type,'practical_guide');
});

// Which page of our OTHER sites (not the pitched site A, never on the publisher B's domain) is genuinely related to B's page:
// the page cite-first links from (our-pages.mjs). Nothing is offered or tracked in return.
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPageIndex,pickOurPage,relevance,failingSites} from '../../scripts/autopilot/our-pages.mjs';
import {topTerms,sameSite} from '../../scripts/autopilot/util.mjs';

const DAY=864e5,NOW=Date.parse('2026-11-28T12:00:00Z'),ago=d=>new Date(NOW-d*DAY).toISOString();
/** A crawl record as crawl.mjs writes it (status, canonical, words, headings, top terms, cited links). */
const rec=(site,path,{title,h1=title,words=900,h2=[],text='',links=[],...extra}={})=>({site,url:`https://${site}${path}`,final_url:`https://${site}${path}`,status:200,
  technical_status:'technically_eligible',canonical:`https://${site}${path}`,noindex:false,title,h1,words,h2,terms:topTerms(`${title} ${h1} ${h1} ${h2.join(' ')} ${text}`,60),
  external_links:links.map(u=>({url:u,anchor:'see this'})),...extra});
const flashcards=(site='lang.example',path='/flashcards-for-vocabulary/',extra={})=>rec(site,path,{title:'How to make flashcards for vocabulary',h2:['Choosing words','Spaced review','Apps vs paper'],
  text:'flashcards vocabulary language learners spaced repetition review apps anki memory words',...extra});
const crawl=()=>[
  {site:'study.example',pages:[rec('study.example','/spaced-repetition/',{title:'Spaced repetition: how to remember what you study',h2:['Why spaced repetition works','Flashcards and apps'],
    text:'spaced repetition review schedule flashcards memory retention forgetting curve language vocabulary apps anki'})]},
  {site:'lang.example',pages:[flashcards(),rec('lang.example','/grammar-drills/',{title:'Grammar drills that work',h2:['Verb tables'],text:'grammar verbs conjugation drills language practice'})]},
  {site:'plants.example',pages:[rec('plants.example','/watering-schedule/',{title:'A watering schedule for houseplants',h2:['How often to water','Signs of overwatering'],
    text:'watering houseplants soil drainage pots schedule overwatering roots'})]},
  {site:'stains.example',pages:[rec('stains.example','/grass-stains-shoes/',{title:'How to remove grass stains from shoes',h2:['Canvas shoes','Leather shoes'],
    text:'grass stains shoes canvas leather detergent scrub running trainers'})]},
];
const SITES=[{domain:'study.example'},{domain:'lang.example'},{domain:'plants.example'},{domain:'stains.example'}];
/** Publisher B: an article about spaced-repetition apps, pitched for our study site (A). */
const B=(extra={})=>({id:'b1',site:'study.example',domain:'langblog.example',page_url:'https://langblog.example/spaced-repetition-apps/',
  title:'The best spaced repetition apps for language learners',fit_section:'Flashcard apps compared',
  fit_excerpt:'Anki and other flashcard apps schedule reviews with spaced repetition so vocabulary sticks.',
  excerpt:'Learning a language means memorising thousands of words. Spaced repetition apps like Anki show each flashcard just before you forget it.',...extra});
test('the partner index keeps only indexable, substantial article pages of our own sites, from a crawl or the crawl cache',()=>{
  const pages=[flashcards(),
    rec('lang.example','/thin-note/',{title:'Flashcard note',words:300}),
    rec('lang.example','/privacy-policy-flashcards/',{title:'Flashcards privacy policy'}),
    rec('lang.example','/hidden/',{title:'Hidden flashcards',noindex:true}),
    rec('lang.example','/moved/',{title:'Moved flashcards',final_url:'https://lang.example/elsewhere/'}),
    rec('lang.example','/dupe/',{title:'Duplicate flashcards',canonical:'https://lang.example/flashcards-for-vocabulary/',technical_status:'blocked_canonical'}),
    rec('lang.example','/nocanon/',{title:'No canonical flashcards',canonical:null}),
    rec('lang.example','/gone/',{title:'Gone flashcards',status:404}),
    rec('lang.example','/untitled/',{title:'',h1:''}),
    rec('stranger.example','/flashcards/',{title:'Someone else\'s flashcards'})];
  const idx=buildPageIndex([{site:'lang.example',pages}],SITES);
  assert.deepEqual(idx.sites.get('lang.example').map(c=>c.url),['https://lang.example/flashcards-for-vocabulary']);
  assert.equal(idx.sites.has('stranger.example'),false,'only our own sites can carry a return link');
  assert.ok(idx.pages.has('https://lang.example/nocanon'),'every crawled page of ours is kept for the link checks');
  const fromCache=buildPageIndex(Object.fromEntries(pages.map(p=>[p.url,p])),SITES);
  assert.deepEqual(fromCache.sites.get('lang.example').map(c=>c.url),['https://lang.example/flashcards-for-vocabulary'],'the crawl cache (url -> record) works the same way');
  assert.equal(idx.sites.get('lang.example')[0].title,'How to make flashcards for vocabulary');
});

test('the partner is never the pitched site A nor on the publisher B\'s own domain, and always one of our sites',()=>{
  const idx=buildPageIndex(crawl(),SITES);
  const o=pickOurPage(B(),{domain:'study.example'},{index:idx,state:{}});
  assert.ok(o,'a related page on another of our sites is offered');
  assert.equal(o.site,'lang.example');assert.equal(o.page,'https://lang.example/flashcards-for-vocabulary');
  assert.equal(o.their_url,B().page_url,'the return link points to the article B wrote');assert.equal(o.their_title,B().title);assert.ok(o.score>=8);
  assert.ok(!sameSite(o.site,'study.example'),'study.example has the most relevant page of all, but it is A');
  // Pitched for lang.example instead: A is now lang.example, so the partner must come from another site.
  const forLang=pickOurPage(B({site:'lang.example'}),'lang.example',{index:idx,state:{}});
  assert.equal(forLang.site,'study.example');
  // One of our sites on B's domain (a subdomain of it, or B a subdomain of ours): no page is picked, so ours can never sit on B's domain.
  const sub=buildPageIndex([...crawl(),{site:'blog.langblog.example',pages:[flashcards('blog.langblog.example','/cards/')]}],[...SITES,{domain:'blog.langblog.example'}]);
  assert.equal(pickOurPage(B(),'study.example',{index:sub,state:{}}),null);
  const parent=buildPageIndex([...crawl(),{site:'langblog.example',pages:[flashcards('langblog.example','/cards/')]}],[...SITES,{domain:'langblog.example'}]);
  assert.equal(pickOurPage(B({domain:'blog.langblog.example',page_url:'https://blog.langblog.example/a/'}),'study.example',{index:parent,state:{}}),null);
  // Every pick over many publishers and targets: C is never A and never related to B.
  const idx3=buildPageIndex([...crawl(),{site:'words.example',pages:[flashcards('words.example','/cards/')]}],[...SITES,{domain:'words.example'}]);
  for(const a of ['study.example','lang.example','words.example','plants.example'])for(const b of ['langblog.example','cards.words.example','study.example','x.lang.example']){
    const x=pickOurPage(B({site:a,domain:b,page_url:`https://${b}/spaced-repetition-apps/`}),a,{index:idx3,state:{}});
    if(x)assert.ok(!sameSite(x.site,a)&&!sameSite(a,x.site)&&!sameSite(x.site,b)&&!sameSite(b,x.site),`${a} / ${b} -> ${x.site}`);
  }
  // A publisher that is one of our own sites gets no pick.
  assert.equal(pickOurPage(B({domain:'plants.example',page_url:'https://plants.example/x/'}),'study.example',{index:idx,state:{}}),null);
});

test('a real topical match is required: one shared word, generic words or a loose theme are not enough',()=>{
  const idx=buildPageIndex(crawl(),SITES);
  // Running shoes vs. grass stains on shoes: they share "shoes" and "grass", but that is not a genuinely related page.
  const shoes={site:'study.example',domain:'runblog.example',page_url:'https://runblog.example/flat-feet-shoes/',title:'Best running shoes for flat feet',fit_section:'Stability shoes',
    fit_excerpt:'Stability running shoes support flat feet on long runs.',excerpt:'Flat feet need support. We tested stability shoes on road and grass trails.'};
  assert.equal(pickOurPage(shoes,'study.example',{index:idx,state:{}}),null);
  // Only generic words in common ("guide", "tips", "best", "free", "online").
  const generic={site:'study.example',domain:'tips.example',page_url:'https://tips.example/best-free-online-guide/',title:'The best free online guide with tips',excerpt:'Our guide lists the best free online tips and resources for everyone.'};
  assert.equal(pickOurPage(generic,'study.example',{index:idx,state:{}}),null);
  // One specific word only.
  const one={site:'study.example',domain:'garden.example',page_url:'https://garden.example/roots/',title:'Tree roots under patios',excerpt:'Roots lift paving slabs.'};
  assert.equal(pickOurPage(one,'study.example',{index:idx,state:{}}),null);
  // A clear match passes: watering houseplants.
  const water={site:'study.example',domain:'garden.example',page_url:'https://garden.example/water-houseplants/',title:'How often should you water houseplants?',fit_section:'Watering by season',
    excerpt:'Overwatering kills more houseplants than underwatering. Check the soil first.'};
  assert.equal(pickOurPage(water,'study.example',{index:idx,state:{}})?.page,'https://plants.example/watering-schedule');
  // The scorer itself: two shared body words with no subject-level match score 0.
  const c={head:['grammar','drill'],body:['verb','table','soil','pot'],phrases:[]};
  assert.equal(relevance(c,{head:new Set(['houseplant']),ctx:new Set(['houseplant','soil','pot']),pairs:new Set()}),0);
  assert.ok(relevance(c,{head:new Set(['grammar','drill','verb']),ctx:new Set(['grammar','drill','verb']),pairs:new Set()})>=8);
});

test('pages that already link to B, failing sites, pages Google will not index and paused sites are skipped',()=>{
  const linked=crawl();linked[1].pages[0]=flashcards('lang.example','/flashcards-for-vocabulary/',{links:['https://www.langblog.example/older-post/']});
  const idx=buildPageIndex(linked,SITES);
  assert.equal(pickOurPage(B(),'study.example',{index:idx,state:{}}),null,'the only related page of another site already links to B');
  const base=buildPageIndex(crawl(),SITES);
  assert.equal(pickOurPage(B(),'study.example',{index:base,state:{},failing:new Set(['lang.example'])}),null,'a failing site is never picked');
  const report={sites:[{site:'lang.example',alert:'60 of 80 URLs answered HTTP 503.',server_error:60},{site:'plants.example',alert:null,server_error:0}]};
  assert.deepEqual([...failingSites(report)],['lang.example']);
  assert.equal(pickOurPage(B(),'study.example',{index:buildPageIndex(crawl(),SITES,{failing:failingSites(report)}),state:{}}),null,'the set can also travel with the index');
  const noindexed={index_status:{'https://lang.example/flashcards-for-vocabulary':{class:'noindex'}}};
  assert.equal(pickOurPage(B(),'study.example',{index:base,state:noindexed}),null,'Google reports the page as noindex');
  assert.equal(pickOurPage(B(),'study.example',{index:base,state:{paused_sites:{'lang.example':{at:'2026-11-01'}}}}),null,'a site the owner paused is never picked');
  assert.equal(pickOurPage(B({page_url:''}),'study.example',{index:base,state:{}}),null);
});

test('ties are broken deterministically: score, then the URL',()=>{
  const twins=[{site:'lang.example',pages:[flashcards('lang.example','/b-cards/')]},{site:'words.example',pages:[flashcards('words.example','/a-cards/')]}];
  const sites=[{domain:'study.example'},{domain:'lang.example'},{domain:'words.example'}];
  const idx=buildPageIndex(twins,sites);
  const first=pickOurPage(B(),'study.example',{index:idx,state:{}});
  assert.equal(first.page,'https://lang.example/b-cards','equal score: alphabetical URL');
  for(let i=0;i<5;i++)assert.deepEqual(pickOurPage(B(),'study.example',{index:buildPageIndex(twins.slice().reverse(),sites),state:{}}),first,'input order does not matter');
  });


test('a site B already links to (a link we won or found there) is not picked: the citation would be a swap in effect',()=>{
  const idx=buildPageIndex(crawl(),SITES);
  assert.equal(pickOurPage(B(),'study.example',{index:idx,state:{}})?.site,'lang.example');
  const won={prospects:{w:{id:'w',site:'lang.example',domain:'langblog.example',page_url:'https://langblog.example/old/',status:'won',won:{target:'https://lang.example/grammar-drills/'}}}};
  assert.equal(pickOurPage(B(),'study.example',{index:idx,state:won}),null);
  const other={prospects:{w:{id:'w',site:'lang.example',domain:'elsewhere.example',page_url:'https://elsewhere.example/old/',status:'won',won:{target:'https://lang.example/grammar-drills/'}}}};
  assert.equal(pickOurPage(B(),'study.example',{index:idx,state:other})?.site,'lang.example','a link from another publisher changes nothing');
  assert.deepEqual(Object.keys(pickOurPage(B(),'study.example',{index:idx,state:{}})).sort(),['page','score','site','their_title','their_url','title']);
});

// Quality gates added after reading the Sent folder and every reply on 2026-12-04 (209 pitches, 8 replies, nearly all asking for
// a fee, 0 links). What went out: our pages suggested for articles on another subject, return links offered from unrelated sites,
// an organisation greeted by the first word of its name, sales copy pasted from a meta description, run-on AI bodies, and pitches
// to publishers that sell placements. Each case below is one of those emails, with the recipient replaced by an example domain.
// No network: pages are inline HTML, the mailer and fetch are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {coreWords,pageSubject,topicalFit,coverNeed} from '../../scripts/autopilot/topical.mjs';
import {bestPitchAsset,pitchFit,pairingHolds,pitchable} from '../../scripts/autopilot/assets.mjs';
import {buildPageIndex,pickOurPage} from '../../scripts/autopilot/our-pages.mjs';
import {greetName,plainDescription,linkLabel,alternativePitch,templatePitch,shapeProblem,paragraphs,withGreeting,PitchWriter,OPT_OUT} from '../../scripts/autopilot/pitch.mjs';
import {placementSeller,siteKind,rejectionKind,QUALIFY_VERSION} from '../../scripts/autopilot/prospect.mjs';
import {runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {SITES} from '../../functions/_lib/sites.js';

const fit=SITES.find(s=>s.domain==='gearuptofit.com'),aff=SITES.find(s=>s.domain==='affiliatemarketingforsuccess.com');
const a=(url,title,o={})=>({site:new URL(url).hostname,url,title,h1:title,type:'practical_guide',words:2300,linkability:80,terms:[],...o});
const creatine=a('https://gearuptofit.com/running/creatine-for-runners/','Creatine for Runners: Benefits, Weight Gain & 2026 Guide',{terms:['creatine','runners','loading','weight']});
const breathing=a('https://gearuptofit.com/fitness/breathing-exercises-for-runners','7 Breathing Exercises for Runners to Boost Lung Power',{terms:['breathing','diaphragm','lung','cadence']});
const finder=a('https://gearuptofit.com/shoe-finder/','Running Shoe Finder',{type:'interactive_tool',interactive:true,terms:['shoe','gait','pronation']});
const niche=a('https://affiliatemarketingforsuccess.com/how-to-start/how-to-choose-your-niche/','How to Choose a Profitable Affiliate Niche: 2026 Strategy',{terms:['niche','affiliate','profitable','commission']});
// The editors' pages, as qualification stored them (title, section, start of the article).
const lung={page_url:'https://lungcharity.example/blog/breathing-basics-for-runners',title:'Breathing Basics for Runners | Example Lung Charity',
  excerpt:'Proper breathing helps runners go further. Breathe from the diaphragm, match your breath to your cadence and keep your lungs healthy when air quality is poor.'};
const enrichment={page_url:'https://fraudvendor.example/resources/data-enrichment/',title:'What Is Data Enrichment? Benefits, Use Cases & Tools | Vendor',fit_section:'How to Choose Data Enrichment for Your Business',
  excerpt:'Data enrichment adds third-party data to customer records. Businesses choose an enrichment provider by coverage, accuracy and marketing use cases.'};
const community={page_url:'https://bigrunner.example/believe-in-the-run-running-community/',title:'Believe in the Run Shows How to Empower a Running Community',
  excerpt:'The Baltimore crew built a running community around weekly group runs, shoe reviews and a bi-annual distance project called GRIT.'};

test('the core of a title is its subject before the subtitle, without filler; coverage asks for most of it',()=>{
  assert.deepEqual(coreWords('Cats vs Mice: How Much Rodent Control Can Cats Really Provide?'),['cat','mice']);
  assert.deepEqual(coreWords('Creatine for Runners: Benefits, Weight Gain & 2026 Guide'),['creatine','runner']);
  assert.deepEqual(coreWords('How to Choose a Profitable Affiliate Niche: 2026 Strategy'),['profitable','affiliate','niche']);
  assert.deepEqual(coreWords('Breathing Basics for Runners | American Lung Association'),['breath','runner']);
  assert.deepEqual([1,2,3,4,5,6].map(coverNeed),[1,2,2,2,3,3]);
});

test('a page is pitched only where its own subject is what the editor\'s page is about',()=>{
  // Sent 2026-12-04: "Creatine for Runners" for an article on breathing ("runners" is our site's topic, not the page's subject).
  assert.equal(pitchFit(lung,creatine,fit),null);
  assert.equal(pitchFit(lung,breathing,fit),'specific');
  // Sent 2026-12-04: an affiliate-niche guide for a "How to Choose Data Enrichment" section (the shared word was "choose").
  assert.equal(pitchFit(enrichment,niche,aff),null);
  // Sent 2026-12-04: a shoe-scoring methodology as "an alternative to" a link about a distance project.
  assert.equal(pitchFit({...community,competitor_link:{anchor:'GRIT',host:'grit.example',context:'a bi-annual distance project'}},a('https://gearuptofit.com/shoe-finder/methodology/','How RunMatch Scores Running Shoes: Methodology, Weights and Sources'),fit),null);
  // A resources page lists the niche: a specific page fits when the article names its subject, the lead page by topic alone.
  const resources={page_url:'https://runblog.example/resources/',title:'Our favourite running resources',excerpt:'Training plans, a note on creatine and other supplements for runners, and gear picks.'};
  assert.equal(pitchFit(resources,creatine,fit),'specific');
  assert.equal(topicalFit('',pageSubject({page_url:'https://runblog.example/resources/',title:'Our favourite running resources'}),{topic:fit.topic}),'topic');
});

test('re-pairing picks the page that fits, or nothing: no email is better than an off-topic one',()=>{
  const list=[finder,creatine,breathing];
  assert.deepEqual(bestPitchAsset(lung,list,fit),{asset:breathing,match:'specific'});
  assert.equal(bestPitchAsset(lung,[finder,creatine],fit),null,'a breathing article that never names running shoes gets neither the creatine guide nor the shoe finder');
  assert.equal(bestPitchAsset(enrichment,[niche],aff),null);
  assert.deepEqual(bestPitchAsset({page_url:'https://runblog.example/how-to-choose-running-shoes/',title:'How to choose running shoes for your first 10K',excerpt:'Running shoes differ in cushioning and drop.'},list,fit),{asset:finder,match:'topic'});
  // A stored pairing is kept only while it still fits; a topic-only fit is for the lead page (or a resources page).
  const shoes={page_url:'https://runblog.example/how-to-choose-running-shoes/',title:'How to choose running shoes',excerpt:'Running shoes differ in cushioning.'};
  assert.equal(pairingHolds(lung,creatine,list,fit),false);assert.equal(pairingHolds(lung,breathing,list,fit),true);
  assert.equal(pairingHolds(shoes,finder,list,fit),true,'the lead page on a page about the site\'s topic');
  assert.equal(pairingHolds(shoes,creatine,list,fit),false,'not any page of the site');
});

/* ---------- our page that cites their article (cite-first, our-pages.mjs) must be about their article ---------- */
const page=(url,title,o={})=>({site:new URL(url).hostname,url,final_url:url,canonical:url,status:200,technical_status:'technically_eligible',title,h1:title,words:1200,h2:[],terms:[],external_links:[],external_hosts:[],...o});
const CRAWL=Object.fromEntries([
  page('https://stopthat.shop/fix/linkedin-selective-push-android','Reduce LinkedIn push alerts but keep important messages (Android)',{h2:['Open notification settings','Keep important messages'],terms:['linkedin','notifications','android','alerts','important','messages','settings','reduce']}),
  page('https://micegoneguide.com/role-of-cats-in-controlling-mice-populations/','Cats vs Mice: How Much Rodent Control Can Cats Really Provide?',{h2:['Do cats control mice?','How to choose a mouser','Business of pest control'],terms:['cats','mice','rodent','control','business','choose','data','provide','benefits']}),
  page('https://plantastichaven.com/house-plant-appreciation-day/','Houseplant Appreciation Day: January 10 Ideas & Care Checklist',{h2:['Ideas for your community','Care checklist'],terms:['houseplant','community','care','checklist','january','running','water']}),
  page('https://tenderatlas.shop/cpv/research-development-uk','Research and development services and related consultancy services tenders in United Kingdom',{terms:['research','development','services','tenders','security','skills','guide']}),
  page('https://checkthetag.shop/symbols/wool/','Wool care symbols: how to read a sweater\'s laundry tag',{h2:['Hand wash and dry flat','Stains on wool'],terms:['wool','sweater','symbols','laundry','tag','wash','stains','care']}),
].map(p=>[p.url,p]));
const index=buildPageIndex(CRAWL,SITES),pick=(p,site)=>pickOurPage({id:'x',domain:new URL(p.page_url).hostname,...p},site,{index,state:{prospects:{}}});

test('no page of ours is picked to cite their article unless it is about their article',()=>{
  // The four return-link offers sent on 2026-12-04 (exchanges since retired), each from another of our sites: none of those pages could cite the editor's article.
  const openclaw={page_url:'https://devnotes.example/openclaw/',title:'OpenClaw skills: a security guide for developers',excerpt:'A guide to the security of OpenClaw skills, with research and development notes for services teams.'};
  assert.equal(pick(enrichment,aff),null,'a cats-and-mice page for an article on data enrichment');
  assert.equal(pick(community,fit),null,'a houseplant page for a running blog');
  assert.equal(pick(openclaw,SITES.find(s=>s.domain==='openclaw-skillshub.com')),null,'a tenders page for an OpenClaw guide');
  // A wool care-symbols page on our laundry-symbols site can cite an article on getting wine out of a wool sweater: picked.
  const wine={page_url:'https://homeblog.example/red-wine-stain-wool-sweater/',title:'How to get a red wine stain out of a wool sweater',
    excerpt:'Blot, do not rub. Check the care symbols on the laundry tag before you wash wool: most sweaters want a cold hand wash.'};
  const o=pick(wine,SITES.find(s=>s.domain==='stainsolver.shop'));
  assert.equal(o?.site,'checkthetag.shop');assert.match(o.title,/Wool care symbols/);assert.equal(o.their_url,wine.page_url);
  // The other direction matters too: their subject has to be on our page, not just our words in their long article.
  const long={page_url:'https://cityguide.example/things-to-do-in-january/',title:'Things to do in January: a city guide',excerpt:'Visit a houseplant appreciation day fair, join the community and care for your garden.'};
  assert.ok(index.sites.get('plantastichaven.com')?.length);
  assert.equal(pick(long,fit),null,'our page\'s words appear in a city guide; the guide\'s subject is nowhere on our page');
});

/* ---------- copy ---------- */
test('an organisation is never greeted by the first word of its name; a shouted or lower-case name is written as a name',()=>{
  for(const org of ['American Lung Association','National Geographic','The Editors','Royal Horticultural Society','Example Foundation','Staff Writer','Acme Marketing'])assert.equal(greetName(org),'',org);
  assert.equal(greetName('KRISHNA Kumar'),'Krishna');assert.equal(greetName("sam o'neil"),'Sam');assert.equal(greetName('jean-luc picard'),'Jean-Luc');
  for(const [name,want] of [['LJ','LJ'],['Lj','LJ'],['lj','LJ'],['LJ Carter','LJ'],['AJ Smith','AJ'],['AJ','AJ'],['JRR Tolkien','JRR'],['ED SMITH','Ed'],['AMY','Amy'],['Jo March','Jo'],['Ty Cobb','Ty'],['al green','Al']])
    assert.equal(greetName(name),want,`initials and short names: ${name}`);
  assert.equal(greetName('McKay Smith'),'McKay','mixed case is kept');assert.equal(greetName('Dr. Jane Doe'),'Jane');assert.equal(greetName('Agnes Csoka'),'Agnes');
});

test('sales copy from a meta description never reaches an editor; a plain description is kept word for word',()=>{
  assert.equal(plainDescription('Choose affiliate niche now & unlock your marketing goldmine! Frustrated? Discover proven steps for profit. Expert-approved. See how today!'),'');
  const plain='Learn habit stacking with copyable recipes: cue, existing habit, new habit, context. Works for mornings, work, and ADHD-style brains.';
  assert.equal(plainDescription(plain),plain);
  assert.equal(plainDescription('Compare 12 houseplant lights by PPFD, price and coverage. Unlock lush growth today!'),'Compare 12 houseplant lights by PPFD, price and coverage.');
  // In the email: the hype is gone, the checkable fact stays.
  const p={id:'p1',domain:'pub.example',page_url:'https://pub.example/affiliate-niches/',title:'Affiliate niches worth a look',author:'Jane Doe'};
  const body=templatePitch(p,{...niche,description:'Choose affiliate niche now & unlock your marketing goldmine! Expert-approved. See how today!',words:6600},{senderName:'Alex',site:aff}).body;
  assert.doesNotMatch(body,/goldmine|Expert-approved|See how today|unlock/i);assert.match(body,/in-depth 6600-word guide/);
});

test('a button label is not quoted as a link; an alternative pitch has a plain subject',()=>{
  assert.equal(linkLabel({anchor:'Open',host:'example.com'}),'example.com');assert.equal(linkLabel({anchor:'Learn more',host:'example.com'}),'example.com');
  assert.equal(linkLabel({anchor:'Doctors of Running review',host:'example.com'}),'"Doctors of Running review" (example.com)');
  const p={id:'p2',domain:'pub.example',page_url:'https://pub.example/shoes/',title:'How we test running shoes',author:'Jane Doe',kind:'linkgap',competitor_link:{anchor:'RunRepeat lab',host:'runrepeat.example',match:'specific'}};
  const out=alternativePitch(p,{...finder,type:'methodology',title:'How RunMatch Scores Running Shoes'},{senderName:'Alex',site:fit});
  assert.equal(out.subject,'A second resource for "How we test running shoes"');assert.doesNotMatch(out.subject,/Another transparent methodology/);
});

test('a page whose title names a past year is not pitched; this year\'s is',()=>{
  const y=new Date().getUTCFullYear(),g=t=>pitchable({url:'https://x.example/guide/',title:t,type:'practical_guide',words:2500,linkability:80},{domain:'x.example',assets:[]});
  assert.deepEqual(g(`Affiliate Marketing Trends ${y-1}: The Full Guide`),{ok:false,why:'title names a past year'});
  assert.equal(g(`Affiliate Marketing Trends ${y}: The Full Guide`).ok,true);assert.equal(g('Affiliate Marketing Trends: The Full Guide').ok,true);
});

const prospect={id:'a',domain:'pub.example',site:'gearuptofit.com',page_url:'https://pub.example/resources/',title:'Resources for New Runners',author:'Jane Doe',asset_url:finder.url};
const toolAsset={...finder,words:1900,description:'Answer six questions and get matched to running shoes by gait and terrain.',reasons:[]};
const completion=text=>new Response(JSON.stringify({choices:[{message:{content:text},finish_reason:'stop'}]}),{status:200,headers:{'content-type':'application/json'}});
const writerWith=text=>new PitchWriter({senderName:'Alex',providers:[{name:'groq',label:'Groq',base:'https://api.groq.example/v1',key:'k',model:'m'}],
  fetchImpl:async u=>String(u).endsWith('/models')?new Response(JSON.stringify({data:[{id:'m'}]}),{status:200,headers:{'content-type':'application/json'}}):completion(text)});

test('an AI body written with single line breaks is laid out in paragraphs and used; a missing greeting is added',async()=>{
  // The shape of three emails sent on 2026-12-04: single line breaks, no paragraphs.
  const runOn=`Hi Jane,\nI'm Alex from gearuptofit.com, a running shoes site. I'd like to suggest our Running Shoe Finder for your Resources for New Runners page.\nI propose adding a link to Running Shoe Finder.\n${OPT_OUT}\nAlex\ngearuptofit.com\n\n${toolAsset.url}`;
  assert.equal(shapeProblem({body:runOn}),'not_in_paragraphs');assert.equal(shapeProblem({body:paragraphs(runOn)}),null,'laid out, it is an email');
  assert.equal(paragraphs(runOn).split('\n\n').at(-2),'Alex\ngearuptofit.com','the sign-off stays one block');
  assert.equal(shapeProblem({body:paragraphs('One block with no line breaks at all. Still not an email.')}),'not_in_paragraphs','no line breaks: still the template');
  const w=writerWith(`Subject: running shoe finder for new runners\n\n${runOn}`),out=await w.write(prospect,toolAsset,fit,{senderName:'Alex'});
  assert.equal(w.reasons.not_in_paragraphs,undefined);assert.equal(out.writer,'groq','the AI pitch is used');assert.match(out.body,/^Hi Jane,\n\n/);assert.ok(out.body.split('\n\n').length>=4);
  // Well laid out but without a greeting: the greeting is added, the email is used.
  const good=`I'm Alex from gearuptofit.com, a site about running shoes. Would you consider adding Running Shoe Finder to Resources for New Runners?\n\n${toolAsset.url}\n\nThe edit would be one link with "Running Shoe Finder" as the link text.\n\n${OPT_OUT}\n\nBest,\nAlex\ngearuptofit.com`;
  assert.equal(withGreeting(good,'Jane').startsWith('Hi Jane,\n\nI\'m Alex'),true);assert.equal(withGreeting('Hi there,\n\nx'),'Hi there,\n\nx');
  const w2=writerWith(`Subject: running shoe finder for new runners\n\n${good}`),out2=await w2.write(prospect,toolAsset,fit,{senderName:'Alex'});
  assert.equal(out2.writer,'groq');assert.match(out2.body,/^Hi Jane,\n\nI'm Alex/);
});

/* ---------- publishers that sell what we would ask for ---------- */
const doc=(nav,main='<p>An article about running.</p>')=>`<!doctype html><html><head><title>Blog</title></head><body><nav>${nav}</nav><main><article><h1>Post</h1>${main}</article></main></body></html>`;
test('a publisher that sells placements is recognised from its own links and words; a display-ads link alone is not',()=>{
  const u='https://pub.example/post/';
  assert.match(placementSeller(doc('<a href="/write-for-us/">Write for us</a>'),u),/Sells placements/);
  assert.match(placementSeller(doc('<a href="/sponsored-post/">Work with us</a>'),u),/Sells placements/);
  assert.match(placementSeller(doc('<a href="/submit">Submit your tool</a>'),u),/submission process/);
  assert.match(placementSeller(doc('','<p>We accept sponsored posts on this blog. Guest post pricing starts at $80.</p>'),u),/Sells placements/);
  assert.match(placementSeller(doc('<a href="/advertise/">Advertise</a>','<p>Sponsored posts are welcome.</p>'),u),/Sells placements/);
  assert.equal(placementSeller(doc('<a href="/advertise/">Advertise</a><a href="/about/media-kit">Media Kit</a>'),u),null,'display advertising only');
  assert.equal(placementSeller(doc('<a href="/about/">About</a><a href="/contact/">Contact</a>'),u),null);
  assert.equal(placementSeller(doc('<a href="https://other.example/write-for-us/">Write for us</a>'),u),null,'another site\'s page says nothing about this one');
  assert.deepEqual(rejectionKind('Sells placements (sponsored or guest posts)'),{kind:'publisher',code:'sells_placements'});
  assert.deepEqual(rejectionKind('Directory with its own (often paid) submission process'),{kind:'publisher',code:'directory'});
});

test('a product company is recognised by its navigation, with or without a pricing page',()=>{
  assert.equal(siteKind(doc('<a href="/demo">Book a demo</a><a href="/blog">Blog</a>')),'software_vendor');
  assert.equal(siteKind(doc('<a href="/pricing">Pricing</a><a href="/login">Login</a>')),'software_vendor');
  assert.equal(siteKind(doc('<a href="/login">Log in</a><a href="/blog">Blog</a>')),'publisher','a members\' login alone is not a product');
  assert.equal(siteKind(doc('<a href="/about">About</a><a href="/contact">Contact</a>')),'publisher');
});

const DAY=864e5,iso=(ms=Date.now())=>new Date(ms).toISOString();
const verdict=email=>hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,Date.now());
const proof=q=>({ok:true,email:q.email,evidence:{source:`https://${q.domain}/contact/`,email:q.email,rank:95,observed_at:iso()},verification:verdict(q.email)});
function sendFixture({prospects,pageHtml,pickAsset}){
  const sent=[],checked=[],state={prospects,reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const args={state,assets:[toolAsset],sites:[{domain:'gearuptofit.com',topic:'running shoes'},{domain:'plantastichaven.com',topic:'houseplant care'}],writer:new PitchWriter({senderName:'Alex'}),log:()=>{},
    mailer:{authorizeRecipient:async q=>{checked.push(q.domain);return proof(q)},send:async m=>sent.push(m),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Alex',gapMs:()=>0,sendWindow:false,...(pickAsset?{pickAsset}:{}),
      ...(pageHtml?{fetchImpl:async()=>new Response(pageHtml,{status:200,headers:{'content-type':'text/html'}})}:{})}};
  return {sent,checked,state,args};
}
const ready=(id,domain,o={})=>({id,domain,site:'gearuptofit.com',page_url:`https://${domain}/resources/`,title:'Resources for New Runners',author:'Jane Doe',asset_url:toolAsset.url,
  email:`editor@${domain}`,email_source:`https://${domain}/contact/`,qv:QUALIFY_VERSION,status:'ready',history:[],...o});

test('a queued prospect whose page now shows it sells placements is rejected before any credit or email',async()=>{
  const f=sendFixture({prospects:{a:ready('a','seller.example')},pageHtml:doc('<a href="/write-for-us/">Write for us</a>','<h2>Resources</h2><p>Running links.</p>')});
  const r=await runOutreach(f.args);
  assert.equal(f.sent.length,0);assert.deepEqual(f.checked,[]);assert.equal(r.seller_or_vendor,1);
  assert.equal(f.state.prospects.a.status,'rejected');assert.match(f.state.prospects.a.reason,/Sells placements/);
  // The same prospect on an ordinary blog goes out.
  const ok=sendFixture({prospects:{a:ready('a','blog.example')},pageHtml:doc('<a href="/about/">About</a>','<h2>Resources</h2><p>Running links.</p>')});
  await runOutreach(ok.args);assert.equal(ok.sent.length,1);
});

test('a publisher that answered one site with a price is not pitched for another; nothing fitting means no email and no credit',async()=>{
  const paid={...ready('old','feeblog.example',{site:'plantastichaven.com',status:'replied',condition:'paid',needs_owner:true,history:[{type:'initial',at:iso(Date.now()-120*DAY),mode:'send'}]})};
  const f=sendFixture({prospects:{old:paid,b:ready('b','feeblog.example')}});
  f.state.contacted={}; // more than 90 days ago: the one-publisher-per-90-days rule no longer holds it back
  const r=await runOutreach(f.args);
  assert.equal(f.sent.length,0);assert.deepEqual(f.checked,[]);assert.equal(r.paid_publisher,1);
  assert.equal(f.state.prospects.b.status,'rejected');assert.match(f.state.prospects.b.reason,/asks for payment/);
  // The pairing gate (run.mjs pickAsset -> null when nothing we have belongs on their page): held, at no credit.
  const g=sendFixture({prospects:{a:ready('a','blog.example',lung)},pickAsset:(p,site)=>bestPitchAsset(p,[creatine],site)});
  const r2=await runOutreach(g.args);
  assert.equal(g.sent.length,0);assert.deepEqual(g.checked,[]);assert.equal(r2.no_pitchable_page,1);assert.equal(g.state.prospects.a.status,'ready','kept: a fitting page may be published later');
});

/* ---------- emails already sent: no second email about an off-topic first one ---------- */
const sentBefore=(o={})=>({status:'sent',history:[{type:'initial',at:iso(Date.now()-8*DAY),to:'editor@blog.example',mode:'send',message_id:'<lf-1@gmail.com>',subject:'Resource for your page',sender_name:'Alex'}],...o});

test('a first email that suggested an off-topic page gets no follow-up (and costs no credit); a fitting one is followed up',async()=>{
  const off=sendFixture({prospects:{a:ready('a','blog.example',{...lung,asset_url:creatine.url,asset_title:creatine.title,...sentBefore()})}});
  off.args.assets=[creatine];
  const r=await runOutreach(off.args);
  assert.equal(off.sent.length,0);assert.deepEqual(off.checked,[]);assert.equal(r.followups_off_topic,1);
  assert.equal(off.state.prospects.a.no_followup,true);assert.match(off.state.prospects.a.no_followup_reason,/does not match theirs/);
  const fits=sendFixture({prospects:{a:ready('a','blog.example',{...lung,asset_url:breathing.url,asset_title:breathing.title,...sentBefore()})}});
  fits.args.assets=[breathing];
  const r2=await runOutreach(fits.args);
  assert.equal(fits.sent.length,1,'the follow-up goes out');assert.equal(r2.followups,1);
});

test('nothing on its own site fits, but another of our sites has a page on their exact subject: re-paired there and pitched',async()=>{
  const plant={url:'https://plantastichaven.com/monstera-care/',site:'plantastichaven.com',title:'Monstera Care Guide',type:'guide',description:'Light, water and repotting for monstera.'};
  const pick=(p,site)=>site.domain==='plantastichaven.com'?{asset:plant,match:'specific'}:null;
  const f=sendFixture({prospects:{a:ready('a','blog.example',{competitor_link:{host:'rival.example',anchor:'rival'}})},pickAsset:pick});f.args.assets.push(plant);
  const r=await runOutreach(f.args);const a=f.state.prospects.a;
  assert.equal(f.sent.length,1);assert.equal(r.site_repaired,1);assert.equal(r.no_pitchable_page,undefined);
  assert.equal(a.site,'plantastichaven.com');assert.equal(a.site_repaired_from,'gearuptofit.com');assert.equal(a.asset_url,plant.url);
  assert.equal(a.competitor_link.asset_url,toolAsset.url,'the "instead of the rival" framing stays with the old page');
  // Only an exact-subject page moves it; a paused site or a topic-only fit does not.
  for(const [why,setup] of [['topic only',g=>{g.args.config.pickAsset=(p,site)=>site.domain==='plantastichaven.com'?{asset:plant,match:'topic'}:null}],
    ['paused',g=>{g.state.paused_sites={'plantastichaven.com':iso()}}],['dead-link replacement',g=>{g.state.prospects.a.broken_link={url:'https://x.example/gone'}}]]){
    const g=sendFixture({prospects:{a:ready('a','blog.example')},pickAsset:pick});g.args.assets.push(plant);setup(g);
    const q=await runOutreach(g.args);assert.equal(g.sent.length,0,why);assert.equal(q.no_pitchable_page,1,why);assert.equal(g.state.prospects.a.site,'gearuptofit.com',why);assert.deepEqual(g.checked,[],why);
  }
});

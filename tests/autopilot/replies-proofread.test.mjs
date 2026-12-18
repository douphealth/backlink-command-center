// Proofreading of answers (Dec 2026 live drafts: "The page offers their readers…", a link text cut with "…", a URL alone on a
// line, the answer outside the publisher's Gmail thread, and a paid-listing menu read as a yes).
import test from 'node:test';
import assert from 'node:assert/strict';
import {answerReplies,proseProblem,answerProblem,cleanAnchor,cleanDescription} from '../../scripts/autopilot/replies.mjs';
import {replyCondition} from '../../scripts/autopilot/mail.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';

const iso=(ms=Date.now())=>new Date(ms).toISOString(),older=iso(Date.now()-8*864e5);
const raw2text=raw=>{const i=raw.indexOf('\r\n\r\n');return Buffer.from(raw.slice(i+4).replace(/\r\n/g,''),'base64').toString('utf8').replace(/\r\n/g,'\n')};
const URL_='https://owned.example/review/neuronwriter-review/';
const ASSET={url:URL_,title:'NeuronWriter Review 2026: NLP Content Scoring, Pricing & Alternatives',description:'A 2026 NeuronWriter review covering NLP content scoring, plan limits and quotas, workflow, pricing and honest alternatives. It also has a free interactive tool and a data table with every plan…'};

test('proofreading rejects the live machine-sounding drafts and keeps a natural answer',()=>{
  const f={situation:'neutral'};
  assert.equal(proseProblem(`The page offers their readers a review of NeuronWriter.\n${URL_}\ncould be linked with NeuronWriter Review 2026: NLP Content Scoring, Pricing &… as the link text.`,f),'truncated_text');
  assert.equal(proseProblem(`Thanks. The page offers their readers a review of NeuronWriter: ${URL_}`,f),'third_person');
  assert.equal(proseProblem(`Thanks for the reply. The review is below.\n${URL_}\ncould be linked as is.`,f),'broken_sentence');
  assert.equal(proseProblem(`The review at ${URL_} covers NLP content scoring for your readers.`,f),'no_thanks');
  assert.equal(proseProblem(`Thanks for the reply. The review at ${URL_} covers plan limits and`,f),'unfinished_sentence');
  const good=`Thanks for getting back to me. The review at ${URL_} compares NeuronWriter's NLP content scoring, plan limits and alternatives, which may help your readers pick a tool.`;
  assert.equal(proseProblem(good,f),null);
  assert.equal(answerProblem(good,{url:URL_,facts:{situation:'neutral',our_page:{title:ASSET.title,url:URL_},suggested_anchor:'NeuronWriter Review 2026'}}),null);
});

test('link text and description are never cut mid-word or with "…"',()=>{
  assert.equal(cleanAnchor(ASSET.title),'NeuronWriter Review 2026');
  assert.equal(cleanAnchor('Fitness Watch Match'),'Fitness Watch Match');
  assert.equal(cleanAnchor('The Complete Beginner Guide To Growing Tomatoes In Containers On A Small Balcony'),'The Complete Beginner Guide To Growing Tomatoes');
  const d=cleanDescription(ASSET.description);
  assert.equal(d,'A 2026 NeuronWriter review covering NLP content scoring, plan limits and quotas, workflow, pricing and honest alternatives.');
  assert.equal(cleanDescription('Plan limits and…'),'');
});

test('a paid-listing menu is a fee request, even when the prices fall outside the excerpt',()=>{
  const t='Hi Alex, Thanks for reaching out, definitely NeuronWriter looks interesting. Sounds like a strong fit for our audience. Here are the ways NeuronWriter can be featured on AI Tool Curator: Tool listing (Standard or Premium) via our submission form: aitoolcurator.com/submit-a-tool/ Alternative solutions: Edito';
  assert.equal(replyCondition({body:t}),'paid');
  for(const x of ['Thanks, I added your link to the post.','Great resource, we featured it in our weekly roundup!','Sure, which section should it go in?'])assert.equal(replyCondition({body:x}),null,x);
});

test('an answer to a reply recorded without its Message-ID is threaded: the id is looked up in the INBOX',async()=>{
  const p={id:'a',site:'owned.example',domain:'pub.example',page_url:'https://pub.example/r/',email:'ed@pub.example',status:'replied',asset_url:URL_,asset_title:'NeuronWriter Review',awaiting_us:true,last_subject:'Suggestion',
    history:[{type:'initial',mode:'send',to:'ed@pub.example',at:older,message_id:'<lf-1@owned.example>',sender_name:'Alex'},
      {type:'reply',at:iso(Date.now()-3*36e5),from:'ed@pub.example',sentiment:'neutral',subject:'Re: Suggestion',excerpt:'Thanks for sending this, will take a look.'}]};
  const state={prospects:{a:p},suppression:{},contacted:{},reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso()};
  const asked=[],m={drafts:[],sent:[],draft:async raw=>{m.drafts.push(raw)},send:async x=>{m.sent.push(x)},
    authorizeRecipient:async q=>{const email=q.email,t=Date.now();return {ok:true,email,evidence:{source:'https://pub.example/contact/',email,rank:95,observed_at:iso(t)},
      verification:hunterVerdict({data:{email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},email,t)}},
    imap:{findMessageId:async q=>{asked.push(q);return '<their-77@pub.example>'}}};
  const r=await answerReplies({state,mailer:m,assets:[ASSET],config:{replyMode:'draft',mode:'send',fromAddress:'me@owned.example',senderName:'Sam',sendWindow:false}});
  assert.equal(asked.length,1);assert.equal(asked[0].from,'ed@pub.example');assert.equal(r.thread_ids_found,1);
  assert.equal(m.drafts.length,1);assert.match(m.drafts[0],/In-Reply-To: <their-77@pub\.example>/);
  const body=raw2text(m.drafts[0]);assert.doesNotMatch(body,/…/);assert.match(body,/NeuronWriter Review 2026/);
});

test('pitch proofreading: the Dec 17 sends that read as machine-written are replaced by the checked template',async()=>{
  const {pitchProseProblem,greetName}=await import('../../scripts/autopilot/pitch.mjs');
  const b=body=>({subject:'x',body});
  assert.equal(pitchProseProblem(b('Hi Laudato,\n\nthe earthkind link on your page suggests coexisting with wildlife.\n\nAlex\nmicegoneguide.com')),'broken_sentence');
  assert.equal(pitchProseProblem(b('Hi Tiffany,\n\nIt fits your page Why Do Mice Avoid Mouse Traps?.')),'broken_sentence');
  assert.equal(pitchProseProblem(b('Hi Tiffany,\n\nOur guide would fit well in The natural behaviors of mice help them avoid traps, too section of your page.')),'unquoted_heading');
  assert.equal(pitchProseProblem(b('Hi there,\n\nIt would fit the Rabbit Fish section of The Legacy Fish Tank - A&I Wealth Management.'),{titles:['The Legacy Fish Tank - A&I Wealth Management']}),'raw_page_title');
  assert.equal(pitchProseProblem(b('Hi Jane,\n\nYour "Natural behaviors" section lists traps. Our guide at https://x.example/a covers placement room by room.\n\nIf it is not a fit, just say so.\n\nBest,\nAlex\nmicegoneguide.com\n\nhttps://x.example/a\n\nKerkyras, Athens')),null);
  assert.equal(greetName('Laudato Si Ministry'),'');assert.equal(greetName('Tiffany Means'),'Tiffany');
});

test('a data-protection inbox is never a pitch recipient',async()=>{
  const {extractEmails,rankEmail}=await import('../../scripts/autopilot/util.mjs');
  assert.deepEqual(extractEmails('<p>Write to dataprotection@netmums.com or editor@netmums.com</p>',{domain:'netmums.com'}),['editor@netmums.com']);
  assert.ok(rankEmail('data-protection@netmums.com','netmums.com')<0);
});

test('greeting follows the address it goes to; questions end with "?"; their title is quoted; our title is not repeated',async()=>{
  const {greetFor,pitchProseProblem}=await import('../../scripts/autopilot/pitch.mjs');
  assert.equal(greetFor({author:'Aaron Pressman',email:'grethe.schepers@fortune.com'}),'Grethe');
  assert.equal(greetFor({author:'Annie Qureshi',email:'info@healthworkscollective.com'}),'Annie');
  assert.equal(greetFor({author:'Tiffany Means',email:'staff@sciencing.com'}),'Tiffany');
  assert.equal(greetFor({author:'John Smith',email:'jsmith@x.example'}),'John');
  assert.equal(greetFor({author:'Aaron Lee',email:'grethe@x.example'}),'');
  assert.equal(greetFor({author:'The Conversation',email:'us-editorial@theconversation.com'}),'');
  assert.equal(greetFor({author:'Jane Roe',email:'uk.news@x.example'}),'Jane');
  assert.equal(greetFor({author:'',email:'maria.lopez@x.example'}),'Maria');
  const asset={title:'Calorie Cycling Guide: Proven Strategies for Rapid Weight Loss'},titles=['Great Health Resolutions to Live By in 2018'];
  const sent='Hi Annie,\n\nOur page, Calorie Cycling Guide: Proven Strategies for Rapid Weight Loss, is a guide.\n\nWould you consider adding Calorie Cycling Guide: Proven Strategies for Rapid Weight Loss to your Great Health Resolutions to Live By in 2018 page as a link with Calorie Cycling Guide: Proven Strategies for Rapid Weight Loss as the link text.\n\nIf it is not a fit, just say so.';
  const {copyEdit}=await import('../../scripts/autopilot/pitch.mjs');
  const fixed=copyEdit(sent,{titles});
  assert.match(fixed,/to your "Great Health Resolutions to Live By in 2018" page/);assert.match(fixed,/as the link text\?/);
  assert.equal(copyEdit(fixed,{titles}),fixed,'already edited text is left alone');
  assert.equal(pitchProseProblem({body:fixed},{titles,asset}),'repetitive');
});

// v8 AIP-6: the editor's page is read again before any verification credit is spent and before the pitch is written. A page
// gone is rejected, a page that now links to us is an existing link (never pitched), a page that does not answer defers the
// prospect (no credit, no email), and a section heading no longer on the page is not named.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutreach} from '../../scripts/autopilot/outreach.mjs';
import {templatePitch,mentionPitch} from '../../scripts/autopilot/pitch.mjs';
import {hunterVerdict} from '../../scripts/autopilot/recipient-policy.mjs';

const iso=()=>new Date().toISOString();
const site={domain:'gearuptofit.com',topic:'running shoes'};
const finder={url:'https://gearuptofit.com/shoe-finder/',title:'Running Shoe Finder',type:'interactive_tool',interactive:true,description:'Answer six questions.',reasons:[]};
const mk=(id,o={})=>({id,domain:id+'.example',site:'gearuptofit.com',page_url:`https://${id}.example/resources/`,title:'Resources for New Runners',asset_url:finder.url,
  email:`editor@${id}.example`,email_source:`https://www.${id}.example/contact/`,qv:2,status:'ready',history:[],...o});
function proof(p){const t=Date.now();return {ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:new Date(t).toISOString()},
  verification:hunterVerdict({data:{email:p.email,status:'valid',regexp:true,gibberish:false,disposable:false,mx_records:true,smtp_server:true,smtp_check:true,accept_all:false,block:false}},p.email,t)}}
const decode=raw=>Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g,''),'base64').toString('utf8');
const html=(main,{title='Resources for New Runners'}={})=>`<!doctype html><html><head><title>${title}</title></head><body><nav><a href="/">Home</a></nav><main><article><h1>${title}</h1>${main}<p>${'Training plans, shoes and pacing for new runners. '.repeat(30)}</p></article></main><footer>Footer</footer></body></html>`;
const resp=(body,status=200)=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8'}});
/** pages: page URL -> Response factory; every request is recorded. */
const web=pages=>{const f=async u=>{u=String(u);f.calls.push(u);const v=pages[u];if(!v)return resp('nf',404);return v()};f.calls=[];return f};
function fixture(prospects,cfg={}){
  const sent=[],verified=[],written=[],state={prospects,reply_health:{status:'ok',checked_at:iso()},sent_reconciled_at:iso(),suppression:{},contacted:{}};
  const writer={write:async(p,a,s,o={})=>{written.push({id:p.id,fit_section:p.fit_section});return p.kind==='mention'?mentionPitch(p,a,{senderName:o.senderName,site:s}):templatePitch(p,a,{senderName:o.senderName,site:s})}};
  return {sent,verified,written,state,args:{state,assets:[finder],sites:[site],writer,
    mailer:{authorizeRecipient:async p=>{verified.push(p.id);return proof(p)},send:async m=>sent.push(m),draft:async()=>{}},
    config:{mode:'send',dailyLimit:12,followupDays:6,fromAddress:'owner@gmail.com',senderName:'Owner Name',gapMs:()=>0,sendWindow:false,...cfg}}};
}

test('a page gone (404/410) is rejected before any verification credit or email',async()=>{
  for(const status of [404,410]){
    const fetchImpl=web({'https://a.example/resources/':()=>resp('gone',status)}),f=fixture({a:mk('a')},{fetchImpl});
    const r=await runOutreach(f.args);const p=f.state.prospects.a;
    assert.equal(r.sent,0);assert.equal(f.sent.length,0);assert.deepEqual(f.verified,[],'no credit spent');
    assert.equal(p.status,'rejected');assert.equal(p.reason,'Page gone before sending');assert.equal(r.page_gone,1);
    assert.deepEqual(fetchImpl.calls,['https://a.example/resources/']);
  }
});

test('a page that now links to one of our sites is an existing link: no credit, no pitch, recorded in the ledger',async()=>{
  const fetchImpl=web({'https://a.example/resources/':()=>resp(html('<p>Try the <a href="https://gearuptofit.com/shoe-finder/">Shoe Finder</a>.</p>'))});
  const f=fixture({a:mk('a')},{fetchImpl}),r=await runOutreach(f.args),p=f.state.prospects.a;
  assert.equal(r.sent,0);assert.deepEqual(f.verified,[]);assert.equal(r.now_linking,1);
  assert.equal(p.status,'already_linked');assert.equal(p.existing_link.url,'https://gearuptofit.com/shoe-finder');assert.equal(p.existing_link.placement,'content');
  assert.ok(p.existing_link.first_seen_at);assert.ok(p.existing_link.last_seen_at);
  const e=Object.values(f.state.backlinks);assert.equal(e.length,1);assert.equal(e[0].origin,'existing');assert.equal(e[0].prospect_id,'a');
  assert.doesNotMatch(JSON.stringify(r),/https?:|example|gearup/,'counts only');
});

test('a section heading no longer on the page is not named; one still there is kept',async()=>{
  const fetchImpl=web({'https://a.example/resources/':()=>resp(html('<h2>Getting started</h2><p>Plans.</p>')),
    'https://b.example/resources/':()=>resp(html('<h2>Choosing  shoes</h2><p>Shoes.</p>'))});
  const f=fixture({a:mk('a',{fit_section:'Choosing shoes',fit_excerpt:'Old text'}),b:mk('b',{fit_section:'Choosing shoes'})},{fetchImpl});
  const r=await runOutreach(f.args);assert.equal(r.sent,2);assert.equal(r.section_dropped,1);
  const a=f.state.prospects.a,b=f.state.prospects.b;
  assert.equal(a.fit_section,undefined);assert.equal(a.fit_excerpt,undefined);assert.equal(a.fit_section_dropped.section,'Choosing shoes');
  assert.equal(b.fit_section,'Choosing shoes');
  const body=id=>decode(f.sent.find(m=>m.to===`editor@${id}.example`).raw);
  assert.doesNotMatch(body('a'),/Choosing shoes/);assert.match(body('b'),/your "Choosing shoes" section/);
  assert.equal(a.history[0].context,'title_only');assert.equal(b.history[0].context,'section');
});

test('a page that does not answer (network error, timeout, 5xx, 429) defers the prospect: status ready, no credit, no email',async()=>{
  for(const fail of [()=>{throw TypeError('fetch failed')},()=>resp('err',503),()=>resp('slow down',429)]){
    const fetchImpl=web({'https://a.example/resources/':fail}),f=fixture({a:mk('a')},{fetchImpl});
    const r=await runOutreach(f.args);
    assert.equal(f.state.prospects.a.status,'ready');assert.equal(r.page_deferred,1);assert.deepEqual(f.verified,[]);assert.equal(f.sent.length,0);
  }
});

test('a mention must still name us; a challenge or a 403 page leaves the stored record as it was',async()=>{
  const mention=mk('m',{kind:'mention',asset_url:'https://gearuptofit.com/'});
  const fetchImpl=web({'https://m.example/resources/':()=>resp(html('<p>Nothing about any shoe tools here.</p>')),
    'https://c.example/resources/':()=>resp('<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>'),
    'https://d.example/resources/':()=>resp('Forbidden',403)});
  const f=fixture({m:mention,c:mk('c',{fit_section:'Choosing shoes'}),d:mk('d')},{fetchImpl});
  const r=await runOutreach(f.args);
  assert.equal(f.state.prospects.m.status,'rejected');assert.equal(f.state.prospects.m.reason,'Brand no longer mentioned');assert.equal(r.mention_gone,1);
  assert.equal(f.state.prospects.c.status,'sent');assert.equal(f.state.prospects.c.fit_section,'Choosing shoes','an unreadable page drops nothing');
  assert.equal(f.state.prospects.d.status,'sent');assert.equal(r.page_unread,2);
});

test('at most 24 page reads a cycle; without a fetch in the config nothing is read (as before)',async()=>{
  const pages={},prospects={};
  for(let i=0;i<30;i++){const id=`p${i}`;prospects[id]=mk(id,{asset_url:`https://gearuptofit.com/a${i}/`});pages[`https://${id}.example/resources/`]=()=>resp(html('<p>Plain page.</p>'))}
  const fetchImpl=web(pages),f=fixture(prospects,{fetchImpl,mode:'draft',dailyLimit:40});delete f.args.mailer.authorizeRecipient;
  f.args.assets=Array.from({length:30},(_,i)=>({...finder,url:`https://gearuptofit.com/a${i}/`}));
  const r=await runOutreach(f.args);assert.equal(fetchImpl.calls.length,24);assert.equal(r.drafted,24);
  const g=fixture({a:mk('a')});const r2=await runOutreach(g.args);assert.equal(r2.sent,1);assert.equal(r2.page_reads,undefined);
});

test('a deep-dive page is read only where the publisher\'s robots.txt allows',async()=>{
  const fetchImpl=web({'https://a.example/robots.txt':()=>new Response('User-agent: *\nDisallow: /resources/\n',{status:200,headers:{'content-type':'text/plain'}}),
    'https://a.example/resources/':()=>resp('gone',404)});
  const f=fixture({a:mk('a',{kind:'deepdive'})},{fetchImpl});const r=await runOutreach(f.args);
  assert.deepEqual(fetchImpl.calls,['https://a.example/robots.txt'],'the page itself is not fetched');
  assert.equal(f.state.prospects.a.status,'sent','not readable: sent on the stored record, as before');assert.equal(r.page_unread,1);
});

test('review: a page that now redirects off the publisher\'s site is gone (rejected, no credit)',async()=>{
  const fetchImpl=web({'https://a.example/resources/':()=>new Response('',{status:301,headers:{location:'https://parked.example/'}}),
    'https://parked.example/':()=>resp(html('<p>This domain is for sale.</p>'))});
  const f=fixture({a:mk('a')},{fetchImpl}),r=await runOutreach(f.args);
  assert.equal(f.state.prospects.a.status,'rejected');assert.equal(r.page_gone,1);assert.deepEqual(f.verified,[]);assert.equal(f.sent.length,0);
  // A move within the publisher's own site is fine.
  const g=web({'https://b.example/resources/':()=>new Response('',{status:301,headers:{location:'https://www.b.example/resources-2/'}}),
    'https://www.b.example/resources-2/':()=>resp(html('<p>Moved.</p>'))});
  const h=fixture({b:mk('b')},{fetchImpl:g});await runOutreach(h.args);assert.equal(h.state.prospects.b.status,'sent');
});

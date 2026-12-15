// CONV-2: the address parser reads more of what publishers literally publish on their own domain, and nothing else.
// Step 0: every address discovery reads but the send gate holds is counted by its shape (public counts only).
// Then two parser gaps: contact pages named /contacts/, /contact-form/, /contact-page/, /contact-info/ or /say-hello/, and
// an address written out as "name (at) site (dot) com" ([at], {at}, (dot), [dot], {dot}). A written-out address is decoded
// only in those delimited forms and kept only on the publisher's own host: no third-party, webmail, prose or generated address.
// The parser's own version (PARSER_VERSION) re-screens retired prospects for free, without invalidating live mailbox proofs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {extractEditorialCandidates,pageKind,CONTACT_PAGE,POLICY_VERSION,PARSER_VERSION,usableVerification,RecipientVerifier} from '../../scripts/autopilot/recipient-policy.mjs';
import {findContact,contactFields,contactStatus,heldShape,CONTACT_VERSION,recontact,discoverProspects} from '../../scripts/autopilot/prospect.mjs';
import {findEmails,extractEmails,spellOut} from '../../scripts/autopilot/util.mjs';
import {screenQueue} from '../../scripts/autopilot/outreach.mjs';

const now=Date.parse('2026-12-01T09:00:00Z'),DAY=864e5;
const resp=(body,{status=200}={})=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8'}});
const cand=(html,url,o={})=>extractEditorialCandidates(`<html><body><main>${html}</main></body></html>`,url,{domain:new URL(url).hostname.replace(/^www\./,''),source:pageKind(url),now,...o});
const emails=list=>list.map(c=>c.email);

test('contact pages under the names sites use (/contacts/, /contact-form/, /contact-page/, /contact-info/, /say-hello/) are contact pages',()=>{
  for(const p of ['/contacts/','/contact-form/','/contact-page/','/contact-info/','/contact_us/','/contactme/','/say-hello/','/contact-form.html','/en/contacts'])
    assert.equal(pageKind('https://site.example'+p),'contact',p);
  for(const p of ['/contact-lens-guide/','/contacts-manager-review/','/contact-form-7-review/','/blog/contacting-editors/','/say-hello-to-spring/','/info/','/form/'])
    assert.equal(pageKind('https://site.example'+p),'page',p);
  assert.ok(CONTACT_PAGE.test('/contact-us/')&&CONTACT_PAGE.test('/get-in-touch'),'the earlier names still count');
});

test('a general inbox on such a page is the last-resort candidate on the publisher\'s own host only; nothing is generated',()=>{
  for(const p of ['/contacts/','/contact-form/','/contact-page/','/contact-info/','/say-hello/']){
    const [c,...rest]=cand('<p>Say hello: hello@site.example</p>','https://site.example'+p);
    assert.equal(c?.email,'hello@site.example',p);assert.equal(c.rank,60);assert.equal(c.role,'contact_page_inbox');assert.equal(rest.length,0);
  }
  // Third-party, webmail and another host of the same name are never a general-inbox route.
  assert.deepEqual(cand('<p>Say hello: hello@agency.example</p>','https://site.example/contact-form/'),[]);
  assert.deepEqual(cand('<p>Say hello: hello@gmail.com</p>','https://site.example/contact-form/'),[]);
  assert.deepEqual(cand('<p>Say hello: hello@shop.site.example</p>','https://site.example/contacts/'),[]);
  assert.deepEqual(cand('<p>Support: support@site.example. Sales: sales@site.example</p>','https://site.example/contact-info/'),[],'wrong departments stay excluded');
  // No address is ever constructed from a name, a role or the domain.
  assert.deepEqual(cand('<h1>Say hello</h1><p>Jane Doe, editor of site.example. Use the form below.</p>','https://site.example/contact-form/',{author:'Jane Doe'}),[]);
  // A do-not-pitch notice on the page still gives no address at all.
  assert.deepEqual(cand('<p>Please don\'t pitch us. hello@site.example</p>','https://site.example/contacts/'),[]);
});

test('an address written out with delimited (at)/(dot) forms is read on the publisher\'s own host',()=>{
  const forms=['hello (at) site (dot) example','hello(at)site(dot)example','hello [at] site [dot] example','hello [ at ] site [ dot ] example','hello {at} site {dot} example',
    'hello (AT) site (DOT) example','hello (@) site.example','hello (at) site.example'];
  for(const f of forms){const c=cand(`<p>Email ${f}</p>`,'https://site.example/contact/');
    assert.deepEqual(emails(c),['hello@site.example'],f);assert.equal(c[0].method,'written_out');assert.equal(c[0].rank,60)}
  const ed=cand('<p>Editorial submissions: editor (at) site (dot) example</p>','https://site.example/write-for-us/');
  assert.equal(ed[0]?.email,'editor@site.example');assert.equal(ed[0].role,'editorial');
  assert.deepEqual(emails(cand('<p>Email hello (at) site (dot) co (dot) uk</p>','https://site.co.uk/contact/')),['hello@site.co.uk']);
});

test('decoding never yields a third-party, webmail, prose or generated address',()=>{
  const none=(html,url='https://site.example/contact/',o)=>assert.deepEqual(cand(html,url,o),[],html);
  none('<p>Email hello (at) agency (dot) example</p>');                       // another publisher's host
  none('<p>Email hello (at) shop (dot) site (dot) example</p>');              // a subdomain is not the publisher's own host
  none('<p>Email jane (at) gmail (dot) com</p>','https://site.example/author/jane/',{author:'Jane Doe'}); // webmail, even for the author
  none('<p>You can reach me at home dot com or at the office.</p>');          // bare " at " / " dot " is prose
  none('<p>Email hello at site dot example</p>');
  none('<p>Find us (at) site (dot) example and follow us (at) social (dot) example</p>'); // a sentence, not a mailbox
  none('<p>Look (at) site (dot) example for details</p>');
  none('<p>Write to the editor (at) our office, site (dot) example</p>');      // words around a marker do not form an address
  none('<p>hello (at)</p><p>site (dot) example</p>'.replace('</p><p>',' ... '));
  // A literal third-party address next to a written-out own one: only the own one comes out, and the literal one is unchanged.
  assert.deepEqual(emails(cand('<p>hello (at) site (dot) example, partners: hello@agency.example</p>','https://site.example/contact/')),['hello@site.example']);
  // Discovery's reader keeps a written-out address only on the publisher's own host too.
  assert.deepEqual(findEmails('<p>hello (at) site (dot) example and hi {at} agency {dot} example; us (at) site (dot) example</p>',{domain:'site.example'}),
    [{email:'hello@site.example',via:'written_out'}]);
  assert.deepEqual(extractEmails('<p>reach me at home dot com</p>',{domain:'home.com'}),[]);
  assert.deepEqual(findEmails('<p>Editor: editor@site.example</p>',{domain:'site.example'}),[{email:'editor@site.example',via:'text'}]);
});

test('written-out decoding stays linear on hostile text',()=>{
  const runs=[' '.repeat(300000)+'(at',('( at ').repeat(60000),'[at]'.repeat(75000)+'x','a'.repeat(300000)+' (at) ','(dot) '.repeat(50000)+'@'];
  for(const r of runs){
    const t=Date.now();spellOut(r);findEmails(`<p>${r}</p>`,{domain:'site.example'});cand(`<p>${r}</p>`,'https://site.example/contact/');
    assert.ok(Date.now()-t<3000,`took ${Date.now()-t} ms`);
  }
});

const web=sites=>{const page=u=>{const x=new URL(u);return sites[x.hostname]?.[x.pathname.replace(/\/$/,'')||'/']};
  return {page,fetchImpl:async u=>{const b=page(u);return b!=null?resp(b):resp('nf',{status:404})},
    gate:()=>new RecipientVerifier({state:{},env:{},now:()=>now,fetchPage:async u=>{const b=page(u);return b!=null?{status:200,url:u,body:b}:{status:404,url:u,body:''}},resolveMx:async()=>[]})}};

test('discovery and the send gate agree: a written-out inbox on a /contact-form/ page makes a prospect ready, and the gate accepts it',async()=>{
  const w=web({'site.example':{'/post':'<article><p>Post. <a href="/contact-form/">Contact</a></p></article>','/':'<nav><a href="/contact-form/">Contact</a></nav>',
    '/contact-form':'<h1>Contact</h1><p>Email us: hello (at) site (dot) example</p>'},
    'other.example':{'/post':'<p>Post. <a href="/contacts/">Contacts</a></p>','/contacts':'<p>Our agency handles mail: hello (at) agency (dot) example</p>'}});
  const c=await findContact('https://site.example/post',w.page('https://site.example/post'),{fetchImpl:w.fetchImpl});
  assert.equal(c.email,'hello@site.example');assert.equal(c.email_source,'https://site.example/contact-form');assert.equal(contactStatus(c),'ready');
  const r=await w.gate().verify({domain:'site.example',page_url:'https://site.example/post',email:c.email,email_source:c.email_source,history:[]},{screenOnly:true});
  assert.equal(r.ok,true);assert.equal(r.email,'hello@site.example');
  const o=await findContact('https://other.example/post',w.page('https://other.example/post'),{fetchImpl:w.fetchImpl});
  assert.equal(o.email,null);assert.equal(o.held_email,undefined,'a third-party address is not even held');assert.equal(contactStatus(o),'no_contact');
});

test('Step 0: a held address is classified by its shape, kept in the vault and counted (counts only) in the prospects stage',async()=>{
  const shape=(email,source='https://site.example/post',via='text')=>heldShape({email,source,via},'site.example');
  assert.equal(shape('jane@gmail.com'),'freemail');
  assert.equal(shape('jane@site.example','https://site.example/post','written_out'),'obfuscated');
  assert.equal(shape('hello@site.example'),'generic_inbox_unrecognised_page');
  assert.equal(shape('hello@site.example','https://site.example/contact/'),'other');
  assert.equal(shape('kim.park@site.example','https://site.example/about/'),'personal_name');
  assert.equal(shape('editor@site.example'),'other');
  const w=web({'held.example':{'/post':'<p>Founder: Kim Park, kim.park@held.example</p>','/about':'<p>x</p>'}});
  const c=await findContact('https://held.example/post',w.page('https://held.example/post'),{fetchImpl:w.fetchImpl});
  assert.equal(c.email,null);assert.equal(c.held_email,'kim.park@held.example');assert.equal(c.held_shape,'personal_name');
  const f=contactFields(c,'2026-12-01T09:00:00.000Z');
  assert.equal(f.contact_quality.shape,'personal_name');assert.equal(f.screen_v,PARSER_VERSION);assert.ok(!('held_shape' in f));
  // A whole discovery pass publishes the counts by shape, never the address or the publisher.
  const site={domain:'plantastichaven.com',topic:'houseplant care',assets:[],competitors:[]};
  const asset={site:site.domain,url:'https://plantastichaven.com/plant-care-plan/',title:'Houseplant Care Plan Generator',h1:'Houseplant Care Plan Generator',type:'interactive_tool',terms:['houseplant','care','watering']};
  const para='Good houseplant care starts with watering. Most houseplants prefer the top inch of soil to dry out between waterings. Check with your finger before you water, and adjust the schedule for light, season and pot size. ';
  const article=`<html lang="en"><head><title>Houseplant Watering Guide</title></head><body><article><h1>Houseplant Watering Guide</h1><h2>Watering schedule</h2><p>${para.repeat(10)}</p>
    <p>${Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">reference ${i}</a>`).join(' ')}</p><p>Questions? info@leafyhome.blog</p></article></body></html>`;
  const f2=async url=>{const u=new URL(url);if(u.hostname==='leafyhome.blog'&&u.pathname.startsWith('/houseplant-watering-guide'))return resp(article);return resp('<p>home</p>')};
  const state={queries:{[`${site.domain}|"plantastichaven" OR "plantastichaven.com" -site:plantastichaven.com`]:new Date().toISOString()},mentions_at:{[site.domain]:new Date().toISOString()}};
  const logs=[];
  const stats=await discoverProspects({assets:[asset],sites:[site],state,dfs:{enabled:true,canSpend:()=>true,affordable:()=>4,
    serp:async()=>[{url:'https://leafyhome.blog/houseplant-watering-guide',domain:'leafyhome.blog',title:'Houseplant Watering Guide',rank:1}],domainTraffic:async()=>({})},
    fetchImpl:f2,perAsset:1,linkGapCalls:0,neighborPages:0,log:m=>logs.push(m)});
  const p=Object.values(state.prospects).find(x=>x.domain==='leafyhome.blog');
  assert.equal(p.status,'contact_unverifiable');assert.equal(p.contact_quality.shape,'generic_inbox_unrecognised_page');
  assert.equal(stats.held_address,1);assert.deepEqual(stats.held_by_shape,{generic_inbox_unrecognised_page:1});
  assert.match(logs.at(-1),/1 with only an address the send rules hold \(generic_inbox_unrecognised_page x1\)/);
  assert.doesNotMatch(JSON.stringify([stats.held_by_shape,logs.at(-1)]),/@|leafyhome/,'counts only');
});

test('the free re-reads: second look re-reads older contact lookups, and retired prospects are re-screened without spending a credit or voiding a live proof',async()=>{
  assert.equal(CONTACT_VERSION,4);assert.equal(POLICY_VERSION,2,'the send rules did not change');assert.ok(PARSER_VERSION>POLICY_VERSION);
  // Second look: a contact-form prospect read under contact_v 2 is read again and promoted when the new parser finds the address.
  const w=web({'form.example':{'/guide':'<p>Guide <a href="/contact-info/">Contact</a></p>','/':'<p>home</p>','/contact-info':'<p>Write to hello [at] form [dot] example</p>'}});
  const state={prospects:{f:{id:'f',domain:'form.example',page_url:'https://form.example/guide',status:'contact_form',contact_form:'https://form.example/contact-info/',contact_v:2,
    contact_checked_at:new Date(Date.now()-5*DAY).toISOString(),score:50,history:[]}}};
  const st=await recontact({state,fetchImpl:w.fetchImpl});
  assert.equal(st.found,1);assert.equal(state.prospects.f.status,'ready');assert.equal(state.prospects.f.email,'hello@form.example');assert.equal(state.prospects.f.contact_v,CONTACT_VERSION);
  // Re-screen: a prospect retired under parser v2 (screen_v 2) is screened again (no credit: screenOnly) and recovered.
  const g=web({'ret.example':{'/guide':'<p>Guide</p>','/contact':'<p>Email hello (at) ret (dot) example</p>'}});
  const paid=[],v=new RecipientVerifier({state:{},env:{},now:()=>Date.now(),resolveMx:async()=>[],fetchImpl:async(...a)=>{paid.push(a);throw Error('no paid call')},
    fetchPage:async u=>{const b=g.page(u);return b!=null?{status:200,url:u,body:b}:{status:404,url:u,body:''}}});
  const s2={prospects:{r:{id:'r',domain:'ret.example',page_url:'https://ret.example/guide',status:'contact_unverifiable',screen_v:2,score:50,history:[],
    reason:'No verifiable editorial inbox (no_email_published)',contact_quality:{status:'held',detail:'no_email_published',checked_at:new Date(Date.now()-20*DAY).toISOString()}}},
    suppression:{},contacted:{}};
  const out=await screenQueue({state:s2,mailer:{screenRecipient:(p,o)=>v.verify(p,{...o,screenOnly:true})}});
  assert.equal(out.recovered,1);assert.equal(s2.prospects.r.status,'ready');assert.equal(s2.prospects.r.email,'hello@ret.example');assert.equal(s2.prospects.r.screen_v,PARSER_VERSION);
  assert.equal(paid.length,0,'no verification credit');
  // A proof made under the unchanged send rules stays usable: no second credit for an inbox verified today.
  const proof={policy_version:POLICY_VERSION,email:'editor@pub.example',status:'valid',smtp_check:true,accept_all:false,block:false,disposable:false,
    checked_at:new Date(now-36e5).toISOString(),expires_at:new Date(now-36e5+DAY).toISOString()};
  assert.equal(usableVerification(proof,'editor@pub.example',now),true);
});

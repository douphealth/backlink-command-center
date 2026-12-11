import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {seal,open} from '../../scripts/autopilot/vault.mjs';
import {extractEmails,rankEmail,decodeCfEmail,normUrl,keyPhrase} from '../../scripts/autopilot/util.mjs';
import {discoverSite,extractFeatures,crawlable} from '../../scripts/autopilot/crawl.mjs';
import {rankPortfolio,internalLinkPlan,linkability} from '../../scripts/autopilot/score.mjs';
import {qualifyPage,queriesFor,BLOCKED} from '../../scripts/autopilot/prospect.mjs';
import {DataForSEO} from '../../scripts/autopilot/dataforseo.mjs';
import {smtpSend,Imap,parseFetch,classifyReply,replyCondition,buildMessage} from '../../scripts/autopilot/mail.mjs';
import {runOutreach,processReplies,checkLinks,dailyCap} from '../../scripts/autopilot/outreach.mjs';
import {templatePitch,validPitch} from '../../scripts/autopilot/pitch.mjs';
import {runAutopilot,chooseAssets} from '../../scripts/autopilot/run.mjs';

const html=(body,{title='T',extra=''}={})=>`<!doctype html><html><head><title>${title}</title><link rel="canonical" href="${extra}">${''}</head><body>${body}</body></html>`;
const resp=(body,{status=200,type='text/html; charset=utf-8',headers={}}={})=>new Response(body,{status,headers:{'content-type':type,...headers}});
const words=n=>Array.from({length:n},(_,i)=>['mice','home','seal','gaps','traps','garage','safe','plan'][i%8]).join(' ');

test('vault round-trips and rejects the wrong key',async()=>{
  const box=await seal({a:1,emails:['x@y.com']},'k'.repeat(24));
  assert.equal(box.alg,'AES-256-GCM');assert.ok(!JSON.stringify(box).includes('x@y.com'));
  assert.deepEqual(await open(box,'k'.repeat(24)),{a:1,emails:['x@y.com']});
  await assert.rejects(open(box,'z'.repeat(24)),/wrong LINKFORGE_DATA_KEY/);
  await assert.rejects(seal({},'short'),/at least 16/);
});

test('email extraction decodes Cloudflare protection and obfuscation, drops junk',()=>{
  const key=0x42,enc=s=>key.toString(16)+[...s].map(c=>(c.charCodeAt(0)^key).toString(16).padStart(2,'0')).join('');
  assert.equal(decodeCfEmail(enc('editor@site.com')),'editor@site.com');
  const found=extractEmails(`<a class="__cf_email__" data-cfemail="${enc('editor@site.com')}">[email]</a> jane [at] site [dot] com <a href="mailto:noreply@site.com">x</a> logo@2x.png privacy@site.com`);
  assert.ok(found.includes('editor@site.com'));assert.ok(found.includes('jane@site.com'));
  assert.ok(!found.some(e=>/noreply|privacy|png/.test(e)));
  assert.ok(rankEmail('editor@site.com','site.com')>rankEmail('support@site.com','site.com'));
  assert.equal(rankEmail('someone@other-company.com','site.com'),-1);
});

test('sitemap discovery follows robots + indexes, keeps original URLs for fetching',async()=>{
  const map={
    'https://ex.com/robots.txt':resp('Sitemap: https://ex.com/idx.xml',{type:'text/plain'}),
    'https://ex.com/idx.xml':resp('<sitemapindex><sitemap><loc>https://ex.com/post-sitemap.xml</loc></sitemap><sitemap><loc>https://ex.com/category-sitemap.xml</loc></sitemap></sitemapindex>',{type:'application/xml'}),
    'https://ex.com/post-sitemap.xml':resp('<urlset><url><loc>https://ex.com/guide/</loc><lastmod>2026-09-01</lastmod></url><url><loc>https://ex.com/tag/x/</loc></url><url><loc>https://ex.com/privacy-policy/</loc></url></urlset>',{type:'application/xml'}),
  };
  const seen=[];
  const f=async url=>{seen.push(url);return map[url]?.clone()??resp('nope',{status:404})};
  const r=await discoverSite({domain:'ex.com',assets:[]},{fetchImpl:f});
  assert.deepEqual(r.urls.map(x=>x.url),['https://ex.com/guide']);
  assert.equal(r.urls[0].fetch,'https://ex.com/guide/');
  assert.ok(!seen.includes('https://ex.com/category-sitemap.xml'),'taxonomy sitemaps skipped');
  assert.ok(crawlable('https://ex.com/about-running-shoes/','ex.com'),'only exact about pages are skipped');
  assert.ok(!crawlable('https://ex.com/about-us/','ex.com'));
});

test('feature extraction ignores newsletter forms and counts real tools',()=>{
  const page=html(`<main><h1>Calc</h1><form><input type="email" name="e"><input type="text" name="name"><button>Subscribe</button></form>${'<p>'+words(500)+'</p>'}</main>`);
  assert.equal(extractFeatures('https://ex.com/a',page,'ex.com').interactive,false);
  const tool=html(`<main><h1>Calc</h1><input type="number"><input type="number"><select></select><p>${words(400)}</p></main>`);
  assert.equal(extractFeatures('https://ex.com/a',tool,'ex.com').interactive,true);
});

test('ranking demotes templated siblings and thin pages; plans internal links',()=>{
  const base=(url,o={})=>({site:'ex.com',url,final_url:url,status:200,technical_status:'technically_eligible',title:'How to get rid of mice in garage',h1:'How to get rid of mice in garage',words:1500,h2_count:6,tables:1,lists:3,images:4,internal_links:[],terms:['mice','garage','rid','rid mice','get rid'],...o});
  const pages=[base('https://ex.com/hub',{title:'Rid mice hub guide'}),base('https://ex.com/thin',{words:120,title:'Thin page'}),
    ...Array.from({length:8},(_,i)=>base(`https://ex.com/compare/a-vs-${i}`,{title:`A vs ${i} comparison`}))];
  const ranked=rankPortfolio([{site:'ex.com',pages}]);
  const siblings=ranked.filter(a=>a.url.includes('/compare/'));
  assert.equal(siblings.filter(a=>a.reasons.some(r=>r.includes('templated'))).length,6);
  assert.ok(linkability(base('x',{words:120})).score<linkability(base('x')).score-15);
  const plan=internalLinkPlan([{site:'ex.com',pages}],ranked);
  assert.ok(plan.length>0&&plan.every(s=>s.from!==s.to));
});

test('prospect qualification detects existing links, stores and topical fit',()=>{
  const site={domain:'mice.com',topic:'mouse proofing home'},asset={title:'How to Get Rid of Mice: Safe Home Plan',url:'https://mice.com/plan'};
  const outs=Array.from({length:8},(_,i)=>`<a href="https://ref${i}.org/x">r${i}</a>`).join('');
  const good=qualifyPage('https://blog.org/pest-resources',html(`<h1>Mouse proofing resources</h1><h2>Keep mice out of your home</h2><p>${words(600)} mouse proofing home rid</p>${outs}`,{title:'Pest control resources for your home'}),{asset,site,ourDomains:['mice.com']});
  assert.equal(good.qualified,true);assert.equal(good.resource_page,true);
  const linked=qualifyPage('https://blog.org/p',html(`<p>${words(400)}</p><a href="https://www.mice.com/plan">plan</a>${outs}`),{asset,site,ourDomains:['mice.com']});
  assert.ok(linked.linksToUs);
  const shop=qualifyPage('https://shop.org/p',html(`<p>${words(600)}</p><button>Add to cart</button>${outs}`),{asset,site,ourDomains:['mice.com']});
  assert.equal(shop.qualified,false);
  assert.ok(BLOCKED.test('reddit.com')&&BLOCKED.test('m.facebook.com')&&!BLOCKED.test('runnersblog.com'));
  assert.ok(queriesFor({...asset,type:'practical_guide'},site).length>=4);
});

test('DataForSEO client enforces caps, records cost and parks forbidden endpoints',async()=>{
  const state={};let calls=0;
  const f=async(url)=>{calls++;if(url.includes('relevant_pages'))return resp(JSON.stringify({status_code:20000,cost:0,tasks:[{status_code:40204,status_message:'Access denied'}]}),{type:'application/json'});
    return resp(JSON.stringify({status_code:20000,cost:0.004,tasks:[{status_code:20000,result:[{items:[{type:'organic',url:'https://a.com/x',domain:'a.com',title:'A'}]}]}]}),{type:'application/json'})};
  const dfs=new DataForSEO({login:'l',password:'p',state,dailyUsd:0.01,monthlyUsd:1,reserve:{},fetchImpl:f}); // caps alone (no reserved share)
  assert.equal((await dfs.serp('q')).length,1);
  // Dec 2026: each attempt reserves the worst case (0.006 x 1.25 = 0.0075) first; after 0.004 spent only 0.006 is left under the
  // 0.01 cap, so the second search is not started: a cap can no longer be overrun by a charge above the average.
  assert.equal(await dfs.serp('q2'),null,'daily cap cannot hold a worst-case charge: search not run (and not marked done)');
  assert.equal(calls,1);assert.ok(Math.abs(dfs.spend('day')-0.004)<1e-9);
  assert.equal(await dfs.relevantPages('a.com').then(()=>dfs.canSpend('relevant_pages')),false,'forbidden endpoint parked');
});

class FakeSmtp extends EventEmitter{
  constructor(){super();this.lines=[];setImmediate(()=>this.emit('data','220 ready\r\n'))}
  setEncoding(){}
  write(s){this.lines.push(s);const r=s.startsWith('EHLO')?'250-hi\r\n250 AUTH PLAIN\r\n':s.startsWith('AUTH')?'235 ok\r\n':s.startsWith('MAIL')||s.startsWith('RCPT')?'250 ok\r\n':s.startsWith('DATA')?'354 go\r\n':s.startsWith('QUIT')?'221 bye\r\n':s.endsWith('\r\n.\r\n')?'250 queued\r\n':'';if(r)setImmediate(()=>this.emit('data',r))}
  end(){}
}
test('SMTP client authenticates, dot-stuffs and confirms delivery',async()=>{
  const sock=new FakeSmtp();
  const raw=buildMessage({from:'me@gmail.com',fromName:'Alex',to:'ed@pub.com',subject:'Résumé tool',text:'.leading dot\nline',messageId:'<lf-1@gmail.com>'});
  const r=await smtpSend({user:'me@gmail.com',pass:'pw',from:'me@gmail.com',to:'ed@pub.com',raw,connect:()=>sock});
  assert.equal(r.accepted,true);
  assert.ok(sock.lines.some(l=>l.startsWith('AUTH PLAIN '+Buffer.from('\0me@gmail.com\0pw').toString('base64'))));
  assert.ok(raw.includes('Subject: =?UTF-8?B?'),'non-ASCII subject encoded');
});

test('IMAP fetch parsing and reply classification',()=>{
  const raw='* 1 FETCH (UID 5 BODY[HEADER.FIELDS (FROM SUBJECT IN-REPLY-TO REFERENCES AUTO-SUBMITTED)] {80}\r\nFrom: Ed <ed@pub.com>\r\nSubject: Re: tool\r\nIn-Reply-To: <lf-abc@gmail.com>\r\n\r\n BODY[TEXT]<0> {20}\r\nAdded it, thanks!\r\n)\r\n';
  const [m]=parseFetch(raw);
  assert.equal(m.from,'ed@pub.com');assert.equal(m.inReplyTo,'<lf-abc@gmail.com>');
  assert.equal(classifyReply(m),'positive');
  assert.equal(classifyReply({...m,body:'Please remove me from your list'}),'negative');
  assert.equal(classifyReply({from:'mailer-daemon@googlemail.com',subject:'Delivery Status Notification',body:''}),'bounce');
  assert.equal(classifyReply({from:'a@b.com',subject:'Automatic reply: away',body:'',autoSubmitted:''}),'auto');
});

test('outreach respects warm-up, dedupes domains, honours opt-outs and follows up once',async()=>{
  const assets=Array.from({length:9},(_,i)=>({url:'https://mice.com/plan'+i,title:'Plan '+i,type:'practical_guide',description:'A plan.'}));const asset=assets[0];
  const prospects={};
  for(let i=0;i<9;i++)prospects['p'+i]={id:'p'+i,site:'mice.com',domain:i===8?'dup0.org':`pub${i}.org`,email:i===8?'ed@dup0.org':`ed@pub${i}.org`,status:'ready',score:i===8?99:90-i,asset_url:assets[i].url,qv:2,page_url:`https://pub${i}.org/r`,title:'Resources',history:[]};
  const state={prospects,contacted:{'dup0.org':new Date().toISOString()},suppression:{'pub1.org':{reason:'x'}}};
  const sent=[];const mailer={send:async m=>sent.push(m),draft:async()=>{}};
  const writer={write:async(p,a,s)=>templatePitch(p,a,{senderName:'Alex',site:s})};
  const config={mode:'send',fromAddress:'me@gmail.com',senderName:'Alex',dailyLimit:20,followupDays:6,gapMs:()=>0};
  const stats=await runOutreach({state,assets,sites:[{domain:'mice.com',topic:'mice'}],writer,mailer,config});
  assert.equal(dailyCap({},20),5);
  assert.equal(stats.sent,5,'warm-up cap on day one');
  assert.ok(!sent.some(m=>m.to==='ed@pub1.org'),'suppressed domain skipped');
  assert.equal(prospects.p8.status,'skipped_duplicate');
  // The List-Unsubscribe header is off by default (LIST_UNSUBSCRIBE_HEADER=on adds it); the closing sentence is the opt-out.
  assert.ok(sent.every(m=>!m.raw.includes('List-Unsubscribe')));
  // Age the first pitch past the follow-up window and simulate a reply on another.
  prospects.p0.history[0].at=new Date(Date.now()-7*864e5).toISOString();
  prospects.p2.history[0].at=new Date(Date.now()-7*864e5).toISOString();
  const imap={recentHeaders:async()=>[{from:'ed@pub2.org',subject:'Re: x',inReplyTo:prospects.p2.history[0].message_id,references:'',body:'not interested, please stop',autoSubmitted:''}]};
  const r=await processReplies({state,imap});
  assert.equal(r.negative,1);assert.ok(state.suppression['pub2.org']);
  sent.length=0;state.first_send_at=new Date(Date.now()-864e5).toISOString();
  await runOutreach({state,assets,sites:[{domain:'mice.com',topic:'mice'}],writer,mailer,config});
  const followups=sent.filter(m=>m.raw.includes('In-Reply-To'));
  assert.equal(followups.length,1);assert.equal(followups[0].to,'ed@pub0.org');
  assert.equal(prospects.p0.status,'followed_up');
});

test('link checks mark wins from the live page',async()=>{
  const state={prospects:{a:{id:'a',status:'sent',page_url:'https://pub.org/r',history:[{type:'initial',at:new Date(Date.now()-10*864e5).toISOString()}]}}};
  const f=async()=>resp(html('<a href="https://www.mice.com/plan" rel="nofollow">mouse plan</a>'));
  const r=await checkLinks({state,ourDomains:['mice.com'],fetchImpl:f});
  assert.equal(r.won,1);assert.equal(state.prospects.a.status,'won');assert.equal(state.prospects.a.won.rel,'nofollow');
});

test('pitch validation rejects foreign URLs and placeholders',()=>{
  const asset={url:'https://mice.com/plan'};
  const body='Hi there, '+'x'.repeat(220)+' https://mice.com/plan thanks';
  assert.equal(validPitch({subject:'A resource for your page',body},asset),true);
  assert.equal(validPitch({subject:'A resource for your page',body:body+' https://evil.com'},asset),false);
  assert.equal(validPitch({subject:'A resource for your page',body:body.replace('Hi there','Hi [Name]')},asset),false);
  const t=templatePitch({id:'x',title:'Pest resources',fit_section:'Prevention'},{...asset,title:'Plan',type:'interactive_tool',interactive:true},{senderName:'Alex',site:{domain:'mice.com',topic:'mice'}});
  assert.equal((t.body.match(/https:\/\/mice\.com\/plan/g)||[]).length,1);
});

test('full autopilot cycle with mocked network publishes a clean summary',async()=>{
  const sites=new Map();
  const f=async url=>{
    const u=new URL(url);
    if(u.pathname==='/robots.txt')return resp('',{status:404});
    if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url><url><loc>https://${u.hostname}/tool/</loc></url></urlset>`,{type:'application/xml'});
    if(/\.xml$/.test(u.pathname))return resp('',{status:404});
    sites.set(u.hostname,true);
    return resp(html(`<main><h1>${u.pathname} guide</h1><h2>Section</h2><p>${words(900)}</p><a href="https://${u.hostname}/guide/">g</a><a href="https://cdc.gov/x">c</a></main>`,{title:'Complete guide to mouse proofing'}));
  };
  const {summary}=await runAutopilot({env:{SENDER_NAME:'Alex'},argv:[],fetchImpl:f,write:false,useCache:false});
  assert.equal(summary.stages.crawl.ok,true);
  assert.ok(summary.totals.pages_crawled>=10);
  assert.ok(summary.best_urls.length>0);
  assert.equal(summary.stages.prospects.ok,null,'private stages skipped without a vault key');
  assert.ok(!/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(JSON.stringify(summary)),'no email in public summary');
  // The explicit gate (public-guard.mjs): every key is allowlisted, nothing leaks, and a normal cycle has nothing removed.
  {const {PUBLIC_SUMMARY_KEYS,publicLeaks}=await import('../../scripts/autopilot/public-guard.mjs');
    assert.deepEqual(Object.keys(summary).filter(k=>!PUBLIC_SUMMARY_KEYS.includes(k)),[]);
    const {SITES}=await import('../../functions/_lib/sites.js');assert.deepEqual(publicLeaks(summary,{own:SITES.map(s=>s.domain)}),[]);
    assert.deepEqual(summary.public_guard,{dropped_keys:0,withheld:0,kinds:{}})}
  assert.ok(summary.setup.some(x=>x.key==='LINKFORGE_DATA_KEY'&&!x.done));
  assert.ok(chooseAssets(summary.best_urls,{}).length>0);
});

test('URL helpers',()=>{
  assert.equal(normUrl('HTTPS://Ex.com/a/?utm_source=x#h'),'https://ex.com/a');
  assert.equal(keyPhrase('How to Get Rid of Mice: Safe Home Plan | Mice Gone'),'rid mice');
});

const BS=String.fromCharCode(92);
class FakeImap extends EventEmitter{
  constructor(){super();this.got=[];this.pending=null;setImmediate(()=>this.emit('data','* OK Gimap ready\r\n'))}
  setEncoding(){}
  write(s){
    if(this.pending){this.got.push('LITERAL:'+s.length);const tag=this.pending;this.pending=null;return setImmediate(()=>this.emit('data',`${tag} OK APPEND completed\r\n`))}
    this.got.push(s);const [tag,cmd]=s.trim().split(' ');let out='';
    if(cmd==='LOGIN')out=`${tag} OK logged in\r\n`;
    else if(cmd==='LIST')out=`* LIST (${BS}HasNoChildren) "/" "INBOX"\r\n* LIST (${BS}Drafts ${BS}HasNoChildren) "/" "[Gmail]/Entw&APw-rfe"\r\n${tag} OK done\r\n`;
    else if(cmd==='APPEND'){this.pending=tag;out='+ go ahead\r\n'}
    else if(cmd==='SELECT')out=`* 3 EXISTS\r\n${tag} OK [READ-WRITE] selected\r\n`;
    else if(cmd==='UID'&&s.includes('SEARCH'))out=`* SEARCH 7 9\r\n${tag} OK done\r\n`;
    else if(cmd==='UID'&&s.includes('FETCH'))out=`* 1 FETCH (UID 7 BODY[HEADER.FIELDS (FROM SUBJECT IN-REPLY-TO REFERENCES AUTO-SUBMITTED)] {40}\r\nFrom: <ed@pub.com>\r\nSubject: Re: hi\r\n\r\n BODY[TEXT]<0> {6}\r\nthanks)\r\n${tag} OK done\r\n`;
    else if(cmd==='LOGOUT')out=`* BYE\r\n${tag} OK bye\r\n`;
    setImmediate(()=>this.emit('data',out));
  }
  end(){}
}
test('IMAP session saves drafts to the special-use Drafts box and reads replies',async()=>{
  const sock=new FakeImap();
  const imap=await new Imap({user:'me@gmail.com',pass:'p"w',connect:()=>sock}).open();
  assert.ok(sock.got[0].includes('LOGIN "me@gmail.com" "p\\"w"'),'credentials quoted');
  const box=await imap.appendDraft('From: a\r\n\r\nbody');
  assert.equal(box,'[Gmail]/Entw&APw-rfe');
  assert.ok(sock.got.some(l=>l.startsWith('LITERAL:')));
  const msgs=await imap.recentHeaders(new Date('2026-10-01T00:00:00Z'));
  assert.ok(sock.got.some(l=>l.includes('UID SEARCH SINCE 01-Oct-2026')));
  assert.equal(msgs[0].from,'ed@pub.com');
  await imap.close();
});

test('engine refuses a wrong vault key but starts fresh after a dashboard key reset',async()=>{
  const f=async url=>{const u=new URL(url);if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url></urlset>`,{type:'application/xml'});
    if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});return resp(html(`<main><h1>Guide</h1><p>${words(900)}</p></main>`,{title:'Mouse proofing guide'}))};
  const sealed=await seal({prospects:{}},'old-key-'.repeat(3));
  const fs=await import('node:fs');const path='public/data/vault.json';const original=fs.existsSync(path)?fs.readFileSync(path,'utf8'):null;
  fs.writeFileSync(path,JSON.stringify(sealed));
  try{
    const wrong=await runAutopilot({env:{LINKFORGE_DATA_KEY:'new-key-'.repeat(3)},argv:[],fetchImpl:f,write:false,useCache:false});
    assert.equal(wrong.summary.capabilities.vault,false);
    assert.equal(wrong.summary.funnel_stale,true,'numbers republished from an earlier cycle are marked stale');
    assert.equal(wrong.summary.attention.find(a=>a.code==='vault_locked')?.level,'action','a locked vault raises an owner alert');
    const reset=await runAutopilot({env:{LINKFORGE_DATA_KEY:'new-key-'.repeat(3),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1000).toISOString()},argv:[],fetchImpl:f,write:false,useCache:false});
    assert.equal(reset.summary.capabilities.vault,true);
    assert.equal(reset.summary.funnel_stale,false);assert.ok(!reset.summary.attention.some(a=>a.code==='vault_locked'));
  }finally{original==null?fs.unlinkSync(path):fs.writeFileSync(path,original)}
});

test('dashboard settings secret overrides older repo variables',async()=>{
  const {withDashboardSettings}=await import('../../scripts/autopilot/run.mjs');
  const env=withDashboardSettings({SENDER_NAME:'Old',OUTREACH_MODE:'draft',LINKFORGE_SETTINGS:JSON.stringify({SENDER_NAME:'Alex',OUTREACH_MODE:'send',OUTREACH_DAILY_LIMIT:'15',EVIL:'x'})});
  assert.equal(env.SENDER_NAME,'Alex');assert.equal(env.OUTREACH_MODE,'send');assert.equal(env.OUTREACH_DAILY_LIMIT,'15');assert.equal(env.EVIL,undefined);
  assert.equal(withDashboardSettings({SENDER_NAME:'Kept',LINKFORGE_SETTINGS:'not json'}).SENDER_NAME,'Kept');
});

test('connection checks: DataForSEO rejection and Gmail rejection give exact reasons and skip safely',async()=>{
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='api.dataforseo.com')return resp(JSON.stringify({status_code:40100,status_message:'You are not authorized to access this resource.'}),{status:401,type:'application/json'});
    if(u.pathname==='/sitemap.xml')return resp(`<urlset><url><loc>https://${u.hostname}/guide/</loc></url></urlset>`,{type:'application/xml'});
    if(/\.(xml|txt)$/.test(u.pathname))return resp('',{status:404});return resp(html(`<main><h1>Guide</h1><p>${words(900)}</p></main>`,{title:'Mouse proofing guide'}))};
  const mailer={check:async()=>({status:'rejected',error:'Gmail rejected the login for me@gmail.com.'}),send:async()=>{throw Error('must not send')},draft:async()=>{},imap:{recentHeaders:async()=>[]},close:async()=>{}};
  const {summary}=await runAutopilot({env:{LINKFORGE_DATA_KEY:'k'.repeat(24),LINKFORGE_VAULT_RESET_AT:new Date(Date.now()+1e3).toISOString(),DATAFORSEO_LOGIN:'a@b.com',DATAFORSEO_PASSWORD:'wrong',SENDER_NAME:'Alex',OUTREACH_MODE:'send'},argv:[],fetchImpl:f,mailer,write:false,useCache:false});
  assert.equal(summary.capabilities.connections.dataforseo.status,'rejected');
  // Free discovery keeps running without paid sources (the stage is no longer skipped); why paid search did not run is published.
  assert.notEqual(summary.stages.prospects.ok,null);assert.match(summary.stages.prospects.paid_skipped,/rejected the login .*api password/i);
  assert.equal(summary.capabilities.connections.gmail.status,'rejected');
  assert.match(summary.stages.outreach.skipped,/Gmail rejected/);
  assert.ok(!JSON.stringify(summary).includes('me@gmail.com'),'addresses redacted from the public summary');
  assert.equal(summary.stages.connections.ok,false);
});

test('a failed IMAP login closes its socket so the run cannot hang',async()=>{
  let destroyed=false;
  class S extends EventEmitter{constructor(){super();setImmediate(()=>this.emit('data','* OK hi\r\n'))}setEncoding(){}end(){}destroy(){destroyed=true}
    write(s){const tag=s.split(' ')[0];setImmediate(()=>this.emit('data',`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n`))}}
  await assert.rejects(new Imap({user:'a',pass:'b',connect:()=>new S()}).open(),/AUTHENTICATIONFAILED/);
  assert.equal(destroyed,true);
});

test('prospect quality v2: wrong inboxes, vendors, local businesses, traffic band',async()=>{
  const {siteKind,trafficVerdict}=await import('../../scripts/autopilot/prospect.mjs');
  for(const bad of ['plus@shopify.com','press@pipedrive.com','pr@x.com','customercare@x.com','international.enquiries@x.com','support@x.com','advertising@x.com'])
    assert.equal(rankEmail(bad,bad.split('@')[1],{source:'contact'}),-1,bad);
  assert.ok(rankEmail('editor@blog.com','blog.com',{source:'other'})>0,'editorial role inbox ok from anywhere');
  assert.equal(rankEmail('rserraglio@org.org','org.org',{source:'other'}),-1,'unknown named person from a random page is rejected');
  assert.ok(rankEmail('paul@sl.com','sl.com',{source:'page',author:'Paul Main'})>rankEmail('hello@sl.com','sl.com',{source:'page'}),'article author beats generic inbox');
  assert.equal(siteKind(html('<a href="/pricing">Pricing</a><a href="/signup">Start your free trial</a>')),'software_vendor');
  assert.equal(siteKind(html('<p>Call now for a free inspection. Licensed & insured.</p>')),'local_business');
  assert.equal(siteKind(html('<a href="/blog">Blog</a><p>We write about study skills.</p>')),'publisher');
  assert.match(trafficVerdict(1_545_207),/large brand/);assert.match(trafficVerdict(10),/no search traffic/);
  assert.equal(trafficVerdict(102_085),null);assert.equal(trafficVerdict(undefined),null);
});

test('per-asset daily cap spreads pitches across assets',async()=>{
  const asset={url:'https://mice.com/plan',title:'Plan',type:'practical_guide',description:'A plan.'};
  const prospects={};for(let i=0;i<6;i++)prospects['q'+i]={id:'q'+i,site:'mice.com',domain:`s${i}.org`,email:`editor@s${i}.org`,status:'ready',score:90-i,asset_url:asset.url,page_url:`https://s${i}.org/r`,title:'R',history:[],qv:2};
  const sent=[];const state={prospects,contacted:{},suppression:{},first_send_at:new Date(Date.now()-10*864e5).toISOString()};
  const stats=await runOutreach({state,assets:[asset],sites:[{domain:'mice.com',topic:'mice'}],writer:{write:async(p,a,s)=>templatePitch(p,a,{senderName:'A',site:s})},mailer:{send:async m=>sent.push(m)},config:{mode:'send',fromAddress:'me@gmail.com',senderName:'A',dailyLimit:20,followupDays:6,gapMs:()=>0}});
  assert.equal(stats.sent,2);
});

test('requalify drops poor-fit queued prospects and cancels follow-ups to bad inboxes',async()=>{
  const {requalify}=await import('../../scripts/autopilot/prospect.mjs');
  const page=html(`<p>${words(400)}</p>`);
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='vendor.io'&&u.pathname==='/')return resp(html('<a href="/pricing">Pricing</a><p>Start your free trial</p>'));
    if(u.hostname==='giant.com'&&u.pathname==='/contact')return resp(html('<a href="mailto:press@giant.com">press</a>'));
    if(u.hostname==='indie.blog'&&u.pathname==='/contact')return resp(html('<a href="mailto:hello@indie.blog">hi</a>'));
    return resp(page)};
  const state={prospects:{
    a:{id:'a',domain:'vendor.io',page_url:'https://vendor.io/blog/x',status:'ready',email:'hello@vendor.io',history:[]},
    b:{id:'b',domain:'giant.com',page_url:'https://giant.com/blog/x',status:'sent',email:'press@giant.com',history:[{type:'initial',at:new Date().toISOString()}]},
    c:{id:'c',domain:'indie.blog',page_url:'https://indie.blog/post',status:'ready',email:'old@other.com',history:[]},
    d:{id:'d',domain:'uni.ac.uk',page_url:'https://uni.ac.uk/p',status:'ready',email:'x@uni.ac.uk',history:[]}}};
  const dfs={canSpend:()=>false};
  const r=await requalify({state,dfs,fetchImpl:f});
  assert.equal(state.prospects.a.status,'rejected');assert.match(state.prospects.a.reason,/vendor/i);
  assert.equal(state.prospects.b.no_followup,true);
  assert.equal(state.prospects.c.status,'ready');assert.equal(state.prospects.c.email,'hello@indie.blog');
  assert.equal(state.prospects.d.status,'rejected');
  assert.ok(Object.values(state.prospects).every(p=>p.qv===2));
  assert.equal(r.checked,4);
});

test('send windows follow the recipient region and skip Sundays and Saturday afternoons',async()=>{
  const {sendWindowOpen}=await import('../../scripts/autopilot/outreach.mjs');
  const at=(iso)=>new Date(iso);
  assert.equal(sendWindowOpen('blog.com',at('2026-10-27T15:00:00Z')),true,'US business hours (Tue)');
  assert.equal(sendWindowOpen('blog.com',at('2026-10-27T03:00:00Z')),false,'middle of the US night');
  assert.equal(sendWindowOpen('blog.co.uk',at('2026-10-27T10:00:00Z')),true);
  assert.equal(sendWindowOpen('blog.co.uk',at('2026-10-27T19:00:00Z')),false);
  assert.equal(sendWindowOpen('blog.com.au',at('2026-10-27T23:00:00Z')),true,'window wraps midnight UTC');
  assert.equal(sendWindowOpen('blog.com',at('2026-10-31T19:00:00Z')),false,'Saturday afternoon (only Saturday mornings send)');
  assert.equal(sendWindowOpen('blog.com',at('2026-11-01T15:00:00Z')),false,'Sunday');
  const prospects={w:{id:'w',site:'mice.com',domain:'night.com',email:'editor@night.com',status:'ready',score:90,asset_url:'https://mice.com/a',page_url:'https://night.com/r',title:'R',history:[],qv:2}};
  const stats=await runOutreach({state:{prospects},assets:[],sites:[{domain:'mice.com',topic:'mice'}],writer:{write:async()=>({subject:'s',body:'b'})},mailer:{send:async()=>{throw Error('must wait')}},
    config:{mode:'send',sendWindow:true,now:()=>at('2026-10-27T03:00:00Z'),fromAddress:'me@gmail.com',senderName:'A',dailyLimit:5,followupDays:6,gapMs:()=>0}});
  assert.equal(stats.deferred,1);assert.equal(stats.sent,0);assert.equal(prospects.w.status,'ready');
});

test('link likelihood puts warm and author-addressed prospects first',async()=>{
  const {linkLikelihood,learningSummary}=await import('../../scripts/autopilot/learn.mjs');
  const base={score:70,domain:'blog.com',etv:20000,resource_page:false,last_year_mentioned:2026};
  const mention=linkLikelihood({...base,kind:'mention',email:'hello@blog.com'});
  const author=linkLikelihood({...base,email:'jane@blog.com',email_rank:105});
  const generic=linkLikelihood({...base,email:'info@blog.com'});
  const giant=linkLikelihood({...base,etv:900000,email:'info@blog.com'});
  assert.ok(mention>author&&author>generic&&generic>giant,[mention,author,generic,giant].join(','));
  const sum=learningSummary({prospects:{a:{asset_url:'https://mice.com/a',status:'sent',email:'x@y.com',history:[{type:'initial',at:'2026-10-20'}]}},queries:{}},[{domain:'mice.com',topic:'mice'}]);
  assert.ok(!JSON.stringify(sum).includes('x@y.com'));
});

test('learned footprint yield decides which searches run first',async()=>{
  const {pickQueries,footprintOf}=await import('../../scripts/autopilot/prospect.mjs');
  const site={domain:'mice.com',topic:'mouse proofing home'};
  assert.equal(footprintOf('intitle:resources mouse proofing home',site),'intitle_resources');
  assert.equal(footprintOf('mouse proofing home "useful links"',site),'useful_links');
  assert.equal(footprintOf('"micegoneguide" -site:micegoneguide.com',site),'mention');
  const state={queries:{'mice.com|mouse proofing home resources':'2026-01-01','mice.com|other topic resources':'2026-01-01','mice.com|x resources':'2026-01-01'},
    prospects:{a:{site:'mice.com',status:'ready',email:'e@a.com',query:'intitle:resources old topic',footprint:'intitle_resources'},b:{site:'mice.com',status:'ready',email:'e@b.com',footprint:'intitle_resources'}}};
  const jobs=pickQueries([{site:'mice.com',url:'https://mice.com/g',title:'Mouse Proofing Guide',type:'practical_guide'}],[site],state,{perAsset:2});
  assert.equal(jobs[0].footprint,'intitle_resources','proven footprint first');
  assert.ok(!jobs.some(j=>j.footprint==='resources'&&j.query==='mouse proofing home resources'),'recently used query not repeated');
});

test('unlinked brand mentions become warm prospects with a thank-you pitch',async()=>{
  const {discoverProspects}=await import('../../scripts/autopilot/prospect.mjs');
  const {mentionPitch}=await import('../../scripts/autopilot/pitch.mjs');
  const site={domain:'micegoneguide.com',topic:'mouse proofing home',assets:[]};
  const outs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/">r</a>`).join('');
  const f=async url=>{const u=new URL(url);
    if(u.hostname==='homeblog.net'&&u.pathname==='/pests')return resp(html(`<main><h1>Pest tips</h1><p>${words(300)} We liked the plan from MiceGoneGuide for sealing gaps.</p>${outs}</main>`,{title:'Pest tips for renters'}));
    if(u.hostname==='homeblog.net'&&u.pathname==='/contact')return resp(html('<a href="mailto:editor@homeblog.net">mail</a>'));
    return resp(html('<p>home</p>'))};
  const dfs={canSpend:()=>true,serp:async()=>[{url:'https://homeblog.net/pests',domain:'homeblog.net',title:'Pest tips',rank:1}],domainTraffic:async()=>({'homeblog.net':4200})};
  const state={};
  const stats=await discoverProspects({assets:[],sites:[site],state,dfs,fetchImpl:f});
  const p=Object.values(state.prospects).find(x=>x.domain==='homeblog.net');
  assert.equal(stats.mention_queries,1);assert.equal(p.kind,'mention');assert.equal(p.status,'ready');assert.equal(p.email,'editor@homeblog.net');
  const pitch=mentionPitch(p,{url:'https://micegoneguide.com/',title:'micegoneguide'},{senderName:'Alex',site});
  assert.match(pitch.subject,/Thanks for mentioning/);assert.equal((pitch.body.match(/https:\/\/micegoneguide\.com\//g)||[]).length,1);
  assert.ok(pitch.body.includes("If it's not a fit, just say so and I won't follow up."));assert.doesNotMatch(pitch.body,/P\.S\.|reply "no"/);
  assert.ok(state.mentions_at['micegoneguide.com'],'mention search rotates (not repeated next run)');
});

test('failed searches are retried next run; giants that already mention us are kept',async()=>{
  const {discoverProspects,footprintOf,trafficVerdict}=await import('../../scripts/autopilot/prospect.mjs');
  const site={domain:'micegoneguide.com',topic:'mouse proofing home',assets:[]};
  const dfs={canSpend:()=>true,serp:async()=>null,domainTraffic:async()=>({})};
  const state={};
  const stats=await discoverProspects({assets:[],sites:[site],state,dfs,fetchImpl:async()=>resp('')});
  assert.equal(stats.failed_queries,1);assert.equal(Object.keys(state.queries).length,0,'query not marked done');
  assert.ok(!state.mentions_at?.['micegoneguide.com'],'mention search will run again next cycle');
  assert.equal(footprintOf('"micegoneguide" OR "micegoneguide.com" -site:micegoneguide.com',site),'mention');
  assert.equal(trafficVerdict(2_000_000,'mention'),null);assert.match(trafficVerdict(2_000_000,'resource'),/large brand/);
  const real=new (await import('../../scripts/autopilot/dataforseo.mjs')).DataForSEO({login:'l',password:'p',state:{},fetchImpl:async()=>resp(JSON.stringify({status_code:20000,cost:0.002,tasks:[{status_code:40102,status_message:'No Search Results.'}]}),{type:'application/json'})});
  assert.deepEqual(await real.serp('rare query'),[],'"No Search Results" is an empty answer, not a failure');
});

test('DataForSEO partial results are kept, not thrown away',async()=>{
  const dfs=new DataForSEO({login:'l',password:'p',state:{},fetchImpl:async()=>resp(JSON.stringify({status_code:20000,cost:0.002,tasks:[{status_code:40106,status_message:'Task completed with partial results.',result:[{items:[{type:'organic',url:'https://p.com/x',domain:'p.com',title:'P',rank_absolute:1}]}]}]}),{type:'application/json'})});
  const r=await dfs.serp('q');assert.equal(r.length,1);assert.equal(r[0].domain,'p.com');
});

test('outreach status says when the next pitches can go out',async()=>{
  const {nextSendWindow,outreachStatus}=await import('../../scripts/autopilot/outreach.mjs');
  const sat=new Date('2026-10-24T19:00:00Z'); // Saturday evening: the Saturday-morning windows have closed
  assert.equal(nextSendWindow('blog.com',sat).toISOString(),'2026-10-26T13:00:00.000Z','US: Monday 13:00 UTC');
  assert.equal(nextSendWindow('blog.co.uk',sat).toISOString(),'2026-10-26T07:00:00.000Z','UK: Monday 07:00 UTC');
  const tue=new Date('2026-10-27T15:30:00Z');assert.equal(nextSendWindow('blog.com',tue).getTime(),tue.getTime(),'already open');
  const s=outreachStatus({prospects:{a:{status:'ready',email:'e@a.com',domain:'a.com',qv:2}}},{limit:12,mode:'send',qualifyVersion:2});
  assert.equal(s.ready,1);assert.equal(s.cap_today,5);assert.ok(s.next_send_at);
  assert.ok(!JSON.stringify(s).includes('a.com'),'no publisher names in the public status');
});

test("weekday is judged in the recipient's time zone",async()=>{
  const {sendWindowOpen}=await import('../../scripts/autopilot/outreach.mjs');
  assert.equal(sendWindowOpen('blog.com.au',new Date('2026-10-25T22:00:00Z')),true,'Sunday 22:00 UTC is Monday 08:00 in Sydney');
  assert.equal(sendWindowOpen('blog.com.au',new Date('2026-10-23T22:00:00Z')),false,'Friday 22:00 UTC is Saturday in Sydney');
  assert.equal(sendWindowOpen('blog.com',new Date('2026-10-26T15:00:00Z')),true,'Monday US');
});

test('conditional yeses are recognised and flagged for the owner', () => {
  const quoted = '\n\nOn Mon, Nov 23, 2026 at 8:39 PM Alex <a@b.com> wrote:\n> If it is useful, it could sit next to the existing link. Not relevant? Just reply "no".';
  const r = body => ({from: 'ed@pub.com', subject: 'Re: guide', body: body + quoted});
  const swap = r('Hi Alex,\n\nYes, I can do that if you mention us on your blog.');
  assert.equal(classifyReply(swap), 'positive');
  assert.equal(replyCondition(swap), 'reciprocal');
  assert.equal(classifyReply(r('Sure, happy to.')), 'positive');
  assert.equal(replyCondition(r('Sure, happy to.')), null);
  assert.equal(replyCondition(r('We can add it, our fee is $50 per link.')), 'paid');
  assert.equal(replyCondition(r('Please send a guest post instead.')), 'guest_post');
  // Quoted original text (which contains "no" and "link") must not affect the result.
  assert.equal(classifyReply(r('Thanks, I will review it next week.')), 'neutral');
  assert.equal(replyCondition(r('Thanks, I will review it next week.')), null);
  assert.equal(classifyReply(r('No thanks.')), 'negative');
});

// Inflow and remote control through whole cycles, every track wired together: a publisher rejected for the page a source
// happened to find gets its sitemap's best page qualified (deep-dive), a Hacker News story becomes a candidate, the owner's
// dashboard actions (decided, form_sent, pause_site) apply before any stage, a paused site sends nothing and spends no
// verification credit, and the public summary carries counts per source (this cycle and 7 days) and nothing else.
// No network: the web, the HN API and Gmail are injected. No paid credentials at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAutopilot} from '../../scripts/autopilot/run.mjs';
import {sealJson,open} from '../../scripts/autopilot/vault.mjs';
import {QUALIFY_VERSION,CONTACT_VERSION,discoverProspects} from '../../scripts/autopilot/prospect.mjs';
import {verifaliaVerdict} from '../../scripts/autopilot/recipient-policy.mjs';
import {setSendPolicy} from '../../scripts/autopilot/outreach.mjs';
import {SOURCES,sourcesWindow,cycleSources,dailyEntry} from '../../scripts/autopilot/health.mjs';
import {SITES} from '../../functions/_lib/sites.js';
import {ownerActionToken} from '../../scripts/autopilot/owner-actions.mjs';

const KEY='integration-inflow-key-'.repeat(2),DAY=864e5,EMAIL=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,iso=ms=>new Date(ms).toISOString(),ago=d=>iso(Date.now()-d*DAY);
const site=d=>SITES.find(s=>s.domain===d);
// Our sites: P (houseplants) gets the new prospects, R (running) is paused from the dashboard, G (study skills) keeps sending.
const P=site('plantastichaven.com'),R=site('gearuptofit.com'),G=site('gearuptogrow.com');
const P_ASSET=P.assets[0],R_ASSET=R.assets[1],G_ASSET=G.assets[0];
// Publishers (never public): DD was rejected for an off-topic post; HN is linked from an HN story; the others are on record.
const DD='leafyhome.blog',HN='spiderplantdiary.blog',HELD='runnersnotes.blog',GO='studyhabits.blog',FORM='formpub.blog',POS='decidepub.blog';
const PRIVATE=new RegExp([DD,HN,HELD,GO,FORM,POS].map(d=>d.split('.')[0]).join('|'),'i');
const resp=(body,{status=200,type='text/html; charset=utf-8'}={})=>new Response(body,{status,headers:{'content-type':type}});
const json=o=>resp(JSON.stringify(o),{type:'application/json'});
const fill=(words,n)=>Array.from({length:n},(_,i)=>words[i%words.length]).join(' ');
const PLANT=['houseplant','care','spider','plants','watering','light','soil','repotting','humidity','leaves'];
const html=(title,main)=>`<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><article><h1>${title}</h1>${main}</article></main></body></html>`;
const refs=Array.from({length:6},(_,i)=>`<a href="https://ref${i}.org/guide/">reference ${i}</a>`).join(' ');
const urlset=locs=>resp(`<urlset>${locs.map(u=>`<url><loc>${u}</loc></url>`).join('')}</urlset>`,{type:'application/xml'});
const ours={
  [P_ASSET]:html('Plants that look like spider plants',`<h2>Spider plant look-alikes</h2><p>${fill(PLANT,1600)}</p>`),
  [R_ASSET]:html('Running Shoe Finder',`<h2>Find your running shoes</h2><p>${fill(['running','shoes','gait','cushion','trail','road','fit','mileage'],1600)}</p>`),
  [G_ASSET]:html('Spaced Repetition Study Planner',`<h2>Plan your reviews</h2><p>${fill(['spaced','repetition','study','skills','review','schedule','exam','memory'],1600)}</p>`)};
/** The web: our three sites' flagship pages, the publishers, the HN Search API. Everything else is a 404. */
function web(log){
  return async url=>{const u=new URL(url),host=u.hostname,path=u.pathname.replace(/(.)\/$/,'$1');log.push(host==='hn.algolia.com'?url:host+u.pathname);
    if(host==='hn.algolia.com'){const q=u.searchParams.get('query')||'';
      return json({hits:/houseplant|spider/.test(q)?[
        {title:'Spider plant babies: a year of propagating',url:`https://${HN}/spider-plant-babies/`,_tags:['story']},
        {title:'Show HN: my plant app',url:'https://plantapp.example/',_tags:['story','show_hn']},
        {title:'Plant code',url:'https://github.com/someone/plants',_tags:['story']}]:[]})}
    if([P,R,G].some(s=>s.domain===host)){
      if(path==='/sitemap.xml')return urlset([P_ASSET,R_ASSET,G_ASSET].filter(a=>new URL(a).hostname===host));
      const page=ours[`https://${host}${u.pathname}`]||ours[`https://${host}${path}/`];return page?resp(page):resp('',{status:404})}
    if(host===DD){
      if(path==='/robots.txt')return resp('User-agent: *\nDisallow: /drafts/\n',{type:'text/plain'});
      if(path==='/sitemap.xml')return urlset([`https://${DD}/my-trip-to-paris/`,`https://${DD}/drafts/houseplant-care-resources/`,`https://${DD}/houseplant-care-resources/`,`https://${DD}/about/`]);
      if(path==='/houseplant-care-resources')return resp(html('Houseplant care resources: spider plants, watering and light',`<h2>Watering schedule</h2><p>${fill(PLANT,420)} 2026</p><p>${refs}</p>`));
      if(path==='/contact')return resp(html('Contact',`<p>Write to <a href="mailto:hello@${DD}">hello@${DD}</a></p>`));
      if(path==='/')return resp(html('Leafy Home',`<p>A small blog about houseplants.</p><a href="/contact/">Contact</a>`));
      return resp('',{status:404})}
    if(host===HN){
      if(path==='/spider-plant-babies')return resp(html('Spider plant babies: a year of propagating',`<h2>Spider plant care</h2><p>${fill(PLANT,420)} 2026</p><p>${refs}</p>`));
      if(path==='/')return resp(html('Spider Plant Diary',`<p>Notes on growing houseplants.</p>`));
      return resp('',{status:404})}
    if(/^ref\d\.org$/.test(host))return resp(html('Reference',`<p>${fill(PLANT,200)}</p>`));
    if([HELD,GO,FORM,POS].includes(host))return resp(html('Resources',`<p>${fill(['resources','guide','tips','notes','study','spaced','repetition','running','shoes','houseplant','care'],300)}</p>`));
    return resp('',{status:404})};
}
/** Gmail with a mailbox verifier: every check is recorded and positive; sends are recorded. */
function gmail(){
  const sent=[],checked=[],drafts=[];
  const proof=p=>({ok:true,email:p.email,evidence:{source:`https://${p.domain}/contact/`,email:p.email,rank:95,observed_at:iso(Date.now())},
    verification:verifaliaVerdict({inputData:p.email,emailAddress:p.email,classification:'Deliverable',status:'Success',isDisposableEmailAddress:false},p.email,Date.now())});
  return {sent,checked,drafts,check:async()=>({status:'connected'}),close:async()=>{},
    send:async m=>{sent.push(m.to)},draft:async raw=>{drafts.push(raw)},
    authorizeRecipient:async p=>{checked.push(p.domain);return proof(p)},verifierCredits:async()=>25,
    imap:{recentHeaders:async()=>Object.assign([],{complete:true}),sentRecipients:async()=>Object.assign([],{complete:true})}};
}
const ready=(id,s,domain,asset,o={})=>({id,site:s.domain,domain,page_url:`https://${domain}/resources/`,title:`${s.topic} resources`,email:`editor@${domain}`,email_source:`https://${domain}/contact/`,email_rank:95,
  status:'ready',qv:QUALIFY_VERSION,contact_v:CONTACT_VERSION,score:70,asset_url:asset,asset_title:'Our page',found_at:ago(2),contact_checked_at:ago(1),screened_at:ago(1),broken_checked_at:ago(0),history:[],...o});
/** A saved pitch addressed to this publisher. */
const to=domain=>raw=>new RegExp(`^To: .*@${domain.replace(/\./g,'\\.')}`,'mi').test(raw);
const vaultOf=async paths=>open(JSON.parse(await readFile(paths.vault,'utf8')),KEY);
const assertPublic=async(summary,paths)=>{
  for(const s of [JSON.stringify(summary),await readFile(paths.summary,'utf8')]){
    assert.ok(!EMAIL.test(s),'no email address in public');
    assert.doesNotMatch(s,PRIVATE,'no publisher domain in public');
    assert.doesNotMatch(s,/spider-plant-babies|houseplant-care-resources|Spider plant babies/i,'no publisher URL or title in public');
  }
  const r=summary.stages.prospects.result;
  for(const [k,v] of Object.entries(r.sources))for(const [f,x] of Object.entries(v))assert.ok(typeof x==='number'||(typeof x==='object'&&Object.values(x).every(n=>typeof n==='number')),`${k}.${f} is a count`);
};

test('two cycles: deep-dive and Hacker News feed the inflow, owner actions apply before any stage, a paused site sends nothing, counts only in public',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'lf-inflow-'));
  const paths={vault:join(dir,'vault.json'),summary:join(dir,'autopilot.json'),cache:join(dir,'crawl.json')};
  try{
    const key=`${P.domain}|${DD}`;
    const state0={v:1,created_at:ago(60),suppression:{},queries:{},ledger:[],contacted:{},first_send_at:ago(40),migrations:{reply_status_v2:ago(5),reply_class_v4:ago(5)},
      // DD: rejected 3 days ago for an off-topic travel post (a page-level rejection; the record itself was pruned).
      domains:{[key]:'old',[`${R.domain}|${HELD}`]:'held',[`${G.domain}|${GO}`]:'go',[`${P.domain}|${FORM}`]:'form',[`${G.domain}|${POS}`]:'pos'},
      domain_rejections:{[key]:{at:ago(3),kind:'page',code:'weak_match'}},
      prospects:{
        held:ready('held',R,HELD,R_ASSET),go:ready('go',G,GO,G_ASSET),
        form:{id:'form',site:P.domain,domain:FORM,page_url:`https://${FORM}/resources/`,title:'Resources',status:'form_ready',contact_form:`https://${FORM}/contact/`,qv:QUALIFY_VERSION,score:60,
          asset_url:P_ASSET,asset_title:'Plants',found_at:ago(4),form_message:{form_url:`https://${FORM}/contact/`,subject:'x',body:'x',prepared_at:ago(1)},history:[]},
        pos:{id:'pos',site:G.domain,domain:POS,page_url:`https://${POS}/r/`,email:`ed@${POS}`,status:'positive',needs_owner:true,condition:'fee',awaiting_us:true,qv:QUALIFY_VERSION,asset_url:G_ASSET,
          found_at:ago(9),last_reply_at:ago(1),history:[{type:'initial',mode:'send',at:ago(8),to:`ed@${POS}`,message_id:'<lf-pos@owned.example>',subject:'S',sender_name:'Alex'},
            {type:'reply',at:ago(1),from:`ed@${POS}`,sentiment:'positive',message_id:'<r-pos@x.example>',subject:'Re: S',excerpt:'Happy to, for a small fee.'}]}}};
    await writeFile(paths.vault,JSON.stringify(await sealJson(JSON.stringify(state0),KEY)));
    // Draft mode with a verifier (pitches are checked and saved for the owner), no send-window wait; no DataForSEO, Brave or AI keys.
    const env={LINKFORGE_DATA_KEY:KEY,SENDER_NAME:'Alex',GMAIL_ADDRESS:'me@owned.example',OUTREACH_MODE:'draft',AUTOPILOT_SEND_WINDOW:'off',VERIFALIA_USERNAME:'u',VERIFALIA_PASSWORD:'p'};
    const actions=[{t:ownerActionToken(KEY,'pos'),a:'decided'},{t:ownerActionToken(KEY,'form'),a:'form_sent'},{site:R.domain,a:'pause_site'},{t:ownerActionToken(KEY,'nope'),a:'skip'},{site:'not-ours.example',a:'pause_site'}];

    // ---- Cycle 1: the owner's actions arrive with the run ----
    const log1=[],g1=gmail();
    const c1=await runAutopilot({env:{...env,OWNER_ACTIONS:JSON.stringify(actions)},argv:[],fetchImpl:web(log1),mailer:g1,useCache:false,paths});
    const st=c1.summary.stages;
    // Owner actions: applied before any stage, counts only in public.
    assert.deepEqual({applied:c1.summary.owner_actions.applied,rejected:c1.summary.owner_actions.rejected},{applied:3,rejected:2});
    assert.deepEqual(c1.summary.owner_actions.rejected_by,{unknown_id:1,unknown_site:1});
    assert.deepEqual(c1.summary.paused_sites,[R.domain]);
    let s=await vaultOf(paths);
    assert.ok(s.prospects.pos.owner_decided_at);assert.equal(s.prospects.pos.awaiting_us,false);assert.equal(c1.summary.funnel.needs_owner,0);
    assert.equal(s.prospects.form.status,'form_submitted');assert.ok(s.contacted[FORM],'a pasted form message counts as contact');
    assert.ok(s.paused_sites[R.domain]);
    // The prospects stage ran with no paid credentials; paid sources said why they did not run.
    assert.equal(st.prospects.ok,true);assert.match(st.prospects.paid_skipped,/credentials not set/);
    assert.ok(!log1.some(u=>/dataforseo|brave|webclaw/.test(u)),'no paid host was called');
    // Deep-dive: the rejected publisher's sitemap page about our topic qualified, with an address, in the same cycle.
    const r1=st.prospects.result;
    const dd=Object.values(s.prospects).find(p=>p.domain===DD&&p.status!=='rejected');
    assert.ok(dd,JSON.stringify(Object.values(s.prospects).filter(p=>[DD,HN].includes(p.domain)).map(({excerpt,fit_excerpt,...p})=>p)));
    assert.equal(dd.kind,'deepdive');assert.equal(dd.page_url,`https://${DD}/houseplant-care-resources`);assert.equal(dd.email,`hello@${DD}`);
    assert.ok(['ready','drafted'].includes(dd.status),dd.status);
    assert.equal(s.domains[key],dd.id,'one prospect per publisher and site');assert.equal(s.domain_rejections[key],undefined);
    assert.ok(log1.includes(`${DD}/robots.txt`)&&!log1.some(u=>u.startsWith(`${DD}/drafts/`)),'robots.txt is read first and its Disallow honoured');
    assert.equal(r1.sources.deepdive.publishers,1);assert.equal(r1.sources.deepdive.qualified,1);assert.equal(r1.sources.deepdive.with_email,1);
    // Hacker News: the story about our topic became a candidate (Show HN and code hosts did not), qualified like any page.
    assert.equal(r1.sources.hn.candidates,1);assert.ok(r1.sources.hn.queries>=1&&r1.sources.hn.queries<=8);
    const asked=log1.filter(u=>u.startsWith('https://hn.algolia.com/')).map(u=>new URL(u).searchParams.get('query'));
    assert.equal(asked.length,r1.sources.hn.queries);assert.ok(!asked.some(q=>/running|shoe/.test(q)),'a paused site spends none of the searches');assert.ok(r1.sources.hn.filtered.hn_post>=1&&r1.sources.hn.filtered.platform_or_giant>=1,'Show HN posts and code hosts are dropped');
    const hn=Object.values(s.prospects).find(p=>p.domain===HN);
    assert.ok(hn);assert.equal(hn.kind,'hn');assert.equal(hn.footprint,'hn');
    // with_email stays the total over every source, and every contract source has a row.
    assert.equal(r1.with_email,Object.values(r1.sources).reduce((n,x)=>n+x.with_email,0));
    for(const k of ['neighbour','cited','deepdive','hn','search','linkgap'])assert.equal(typeof r1.sources[k].with_email,'number',k);
    // The paused site: nothing sent, no verification credit, still ready (held, not retired); the other site still sends.
    assert.equal(g1.sent.length,0,'draft mode: the owner sends from Gmail');
    assert.ok(!g1.drafts.some(to(HELD)),'a paused site gets no pitch');assert.ok(!g1.checked.includes(HELD),'and no verification credit');
    assert.equal(s.prospects.held.status,'ready');assert.equal(s.contacted[HELD],undefined);
    assert.ok(g1.drafts.some(to(GO)),'a site that is not paused still pitches');assert.ok(g1.checked.includes(GO));assert.equal(s.prospects.go.status,'drafted');
    assert.equal(st.outreach.result.owner_held,1);
    assert.equal(c1.summary.outreach.held_owner,1);
    // 7-day inflow by source, from the daily history: every known source has a row.
    assert.deepEqual(Object.keys(c1.summary.sources7d).sort(),[...SOURCES].sort());
    assert.equal(c1.summary.sources7d.deepdive.with_email,1);assert.equal(c1.summary.sources7d.hn.candidates,1);
    const today=c1.summary.history.at(-1);assert.equal(today.sources.deepdive.with_email,1);
    await assertPublic(c1.summary,paths);
    const line=c1.summary.log.find(l=>/publisher deep-dive \(free\)/.test(l));assert.ok(line,'one counts-only deep-dive line');
    assert.ok(c1.summary.log.some(l=>/hacker news \(free\): \d+ searches/.test(l)));

    // ---- Cycle 2: no new actions. The pause holds from the vault, the summary keeps the last actions, nothing is dived twice ----
    const log2=[],g2=gmail();
    const c2=await runAutopilot({env,argv:[],fetchImpl:web(log2),mailer:g2,useCache:false,paths});
    s=await vaultOf(paths);
    assert.deepEqual(c2.summary.paused_sites,[R.domain]);assert.equal(c2.summary.owner_actions.at,c1.summary.owner_actions.at,'the last actions stay on the dashboard');
    assert.ok(!g2.drafts.some(to(HELD))&&!g2.checked.includes(HELD)&&!g2.sent.length,'still paused: no pitch, no credit');
    assert.equal(s.prospects.held.status,'ready');
    const r2=c2.summary.stages.prospects.result;
    assert.equal(r2.sources.deepdive.publishers,0,'a publisher rests 90 days after its dive');assert.ok(!log2.some(u=>u.startsWith(`${DD}/sitemap`)));
    assert.equal(r2.sources.hn.candidates,0,'each search waits 30 days and the publisher is already evaluated');
    // The 7-day window adds up both cycles of the day.
    assert.equal(c2.summary.history.at(-1).cycles,2);
    assert.equal(c2.summary.sources7d.deepdive.with_email,1);assert.equal(c2.summary.sources7d.hn.candidates,1);
    for(const k of SOURCES)assert.deepEqual(Object.keys(c2.summary.sources7d[k]).sort(),['candidates','qualified','with_email']);
    await assertPublic(c2.summary,paths);
  }finally{setSendPolicy({saturday:true});await rm(dir,{recursive:true,force:true})}
});

test('inflow by source: per-cycle rows add up per day and over a 7-day window, counts only, unknown names and fields dropped',()=>{
  const stages={prospects:{result:{sources:{neighbour:{candidates:20,qualified:4,with_email:2},deepdive:{publishers:9,candidates:6,qualified:2,with_email:1,urls:900},
    hn:{queries:8,candidates:5,qualified:1,with_email:0},'Bad Name':{candidates:9},evil:'x'}}},second_look:{result:{checked:30,found:3}}};
  const row=cycleSources(stages);
  assert.deepEqual(row.deepdive,{candidates:6,qualified:2,with_email:1},'only the three counts are kept per day');
  assert.deepEqual(row.second_look,{candidates:30,qualified:0,with_email:3});assert.equal(row['Bad Name'],undefined);assert.equal(row.evil,undefined);
  const base=d=>({date:d,ready:1});
  const day1=dailyEntry(null,base('2026-11-30'),{state:{},sources:row});
  const day1b=dailyEntry(day1,base('2026-11-30'),{state:{},sources:{neighbour:{candidates:1,qualified:1,with_email:1}}});
  assert.deepEqual(day1b.sources.neighbour,{candidates:21,qualified:5,with_email:3});assert.equal(day1b.cycles,2);
  assert.equal(dailyEntry(null,base('2026-11-30'),{state:{}}).sources,undefined,'no per-source row when nothing was reported');
  const old=dailyEntry(null,base('2026-11-23'),{state:{},sources:{neighbour:{candidates:100,qualified:50,with_email:40}}});
  const mid=dailyEntry(null,base('2026-11-24'),{state:{},sources:{hn:{candidates:2,qualified:1,with_email:1}}});
  const w=sourcesWindow([old,mid,{date:'2026-11-25',new_with_email:4},day1b],{now:new Date('2026-11-30T12:00:00Z')});
  assert.deepEqual(Object.keys(w).slice(0,SOURCES.length),SOURCES,'every known source has a row, in order');
  assert.deepEqual(w.neighbour,{candidates:21,qualified:5,with_email:3},'the day 7 days back is outside the window');
  assert.deepEqual(w.hn,{candidates:7,qualified:2,with_email:1});assert.deepEqual(w.linkgap,{candidates:0,qualified:0,with_email:0});
  assert.equal(Object.values(w).reduce((n,x)=>n+x.with_email,0),1+3+1+3,'days before per-source counts add nothing');
  assert.ok(!/@|https?:/.test(JSON.stringify(w)));
});

test('a publisher the owner skipped is never found again: not by a free source, not from the saved queue, for any of our sites',async()=>{
  const g={domain:'gearuptogrow.com',topic:'study skills spaced repetition',assets:[],competitors:[]};
  const asset={site:g.domain,url:'https://gearuptogrow.com/learning/spaced-repetition/',title:'Spaced Repetition Study Planner',h1:'Spaced Repetition Study Planner',type:'interactive_tool',terms:['spaced repetition','study skills']};
  const calls=[],f=async url=>{const u=new URL(url);calls.push(u.hostname);
    return u.hostname==='hn.algolia.com'?json({hits:[{title:'Spaced repetition notes',url:'https://skipped.blog/spaced-repetition-notes/',_tags:['story']}]}):resp('',{status:404})};
  const noFunds={enabled:false,canSpend:()=>false,affordable:()=>0,serp:async()=>{throw Error('no paid search')},domainTraffic:async()=>{throw Error('no paid sizing')}};
  const queued={site:g.domain,domain:'skipped.blog',url:'https://skipped.blog/other/',kind:'neighbor',footprint:'neighbor',query:'neighbor:x',asset,queued_at:iso(Date.now())};
  const state={owner_skipped:{'skipped.blog':iso(Date.now())},candidate_queue:[queued]};
  const r=await discoverProspects({assets:[asset],sites:[g],state,dfs:noFunds,fetchImpl:f,perAsset:0,linkGapCalls:0,neighborPages:0,deepdivePublishers:0});
  assert.equal(r.from_queue,0,'dropped from the saved queue');assert.ok(r.sources.hn.queries>=1);assert.equal(r.filtered.owner_skipped,1,'dropped at admission (later searches see it as a duplicate)');
  assert.equal(r.candidates,0);assert.ok(!calls.includes('skipped.blog'),'its pages are not even fetched');assert.deepEqual(state.prospects,{});
});

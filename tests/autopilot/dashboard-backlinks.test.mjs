// SEC-1 on the dashboard: the Backlinks panel shows counts from the public summary while the vault is locked (never a list,
// not even an older summary's `wins`), and each link (publisher, page, anchor, target) from the vault once it is unlocked.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');

const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)} ↗</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body,link='')=>`<section class="panel"><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p>${link}${body}</section>`,
  table:(hd,rows)=>`<table><tr>${hd.map(x=>`<th>${escapeHTML(x)}</th>`).join('')}</tr>${rows.join('')}</table>`,empty:(t='',d='')=>`<div class="empty"><strong>${escapeHTML(t)}</strong>${escapeHTML(d)}</div>`};
const A='gearuptofit.com',B='plantastichaven.com';
const legacy=[{site:A,publisher:'sitelike.org',page_url:'https://www.sitelike.org/similar/x',title:'Sites like x',kind:'existing',target:`https://${A}/`,anchor:'old anchor',rel:'nofollow',found_at:'2026-11-19T20:52:28.415Z'}];

test('locked: counts in all and per site of ours, and never a list, not even an older summary\'s',()=>{
  const html=view.backlinksPanel({backlinks:{won:1,already_linking:6,by_site:{[A]:{won:1,already_linking:4},[B]:{won:0,already_linking:2}}},wins:legacy},h);
  assert.doesNotMatch(html,/sitelike|old anchor/,'no publisher from the public file');
  assert.match(html,/data-bl="won"[^>]*>1</);assert.match(html,/data-bl="already"[^>]*>6</);
  assert.ok(html.includes(A)&&html.includes(B),'per site of ours');
  assert.match(html,/data-ap="unlock"/,'one tap to see each link');
  // An older summary without the counts: the funnel's totals, still no list.
  const old=view.backlinksPanel({funnel:{won:0,existing_links:6},wins:legacy},h);
  assert.doesNotMatch(old,/sitelike/);assert.match(old,/data-bl="already"[^>]*>6</);
  assert.match(view.backlinksPanel({},h),/No verified backlinks yet/);
});

test('unlocked: each link from the vault, newest first, with its page, anchor and target; a legacy exchange record gets no tag',()=>{
  const prospects=[
    {id:'a',site:A,domain:'older.example',status:'already_linked',page_url:'https://older.example/p',title:'Older page',found_at:'2026-10-01T00:00:00Z',existing_link:{url:`https://${A}/x`,anchor:'Older anchor',rel:'ugc nofollow'}},
    {id:'b',site:B,domain:'newer.example',status:'won',page_url:'https://newer.example/q',title:'Newer page',found_at:'2026-09-01T00:00:00Z',won:{target:`https://${B}/tool/`,anchor:'Tool anchor',rel:'follow',found_at:'2026-11-20T00:00:00Z'},
      exchange:{status:'fulfilled'}},
    {id:'c',site:A,domain:'pending.example',status:'sent',page_url:'https://pending.example/'}];
  const rows=view.backlinkRows(prospects);
  assert.deepEqual(rows.map(r=>[r.publisher,r.kind,r.anchor,r.exchange]),[['newer.example','won','Tool anchor',undefined],['older.example','existing','Older anchor',undefined]]);
  const html=view.backlinksPanel({backlinks:{won:1,already_linking:1,by_site:{}},wins:legacy},h,{prospects});
  assert.ok(html.indexOf('newer.example')<html.indexOf('older.example'));
  assert.match(html,/Tool anchor/);assert.doesNotMatch(html,/3-way exchange/);assert.doesNotMatch(html,/pending\.example|sitelike/);
});

// ---- v8 BL-8: the ledger-backed panel (state.backlinks in the vault), lost and missing links, indexability, honest copy ----
const T=`https://${A}/tool/`,DAYMS=864e5,iso=k=>new Date(Date.UTC(2026,11,3)-k*DAYMS).toISOString();
const entry=(over={})=>({source_url:'https://pub.example/list',source_domain:'pub.example',target_url:T,site:A,anchor:'Great tool',rel:'follow',nofollow:false,sponsored:false,ugc:false,
  placement:'content',origin:'outreach',prospect_id:'p1',first_seen:iso(40),last_seen:iso(2),last_checked:iso(2),checks:3,http_status:200,final_url:null,canonical:null,canonical_matches:true,
  noindex:false,page_nofollow:false,state:'live',missing_since:null,lost_at:null,lost_reason:null,recovered_at:null,fail_streak:0,...over});
const ledger=[
  entry(),
  entry({source_url:'https://gone.example/old',source_domain:'gone.example',anchor:'Old anchor',state:'lost',lost_at:iso(5),lost_reason:'page_gone',last_seen:iso(20),http_status:404}),
  entry({source_url:'https://moved.example/a',source_domain:'moved.example',state:'missing',missing_since:iso(1),missing_reason:'link_removed',noindex:true}),
  entry({source_url:'https://canon.example/b',source_domain:'canon.example',canonical_matches:false,canonical:'https://canon.example/other',rel:'nofollow sponsored',nofollow:true,sponsored:true,placement:'boilerplate'}),
  entry({source_url:'https://blocked.example/c',source_domain:'blocked.example',state:'unverifiable',http_status:403,unverifiable_reason:'http_403',fail_streak:3}),
  entry({source_url:'javascript:alert(1)//x',source_domain:'evil.example',anchor:'<img src=x onerror=alert(1)>',target_url:'javascript:alert(2)'}),
];

test('BL-8 unlocked from the ledger: a lost row with its reason and dates, missing since, unverifiable with its HTTP status',()=>{
  const rows=view.backlinkRows([],ledger);
  assert.equal(rows.length,6);
  const lost=rows.find(r=>r.publisher==='gone.example');assert.equal(lost.state,'lost');assert.equal(lost.lost_reason,'page_gone');
  const html=view.backlinksPanel({},h,{prospects:[],ledger});
  assert.match(html,/Lost: page gone[^<]*2026-11-28/,'reason and date of the loss');
  assert.match(html,/Missing since 2026-12-02/);assert.match(html,/Unverifiable: HTTP 403/);
  assert.match(html,/First seen[\s\S]*2026-10-24/);assert.match(html,/2026-12-01/,'last seen');
  assert.match(html,/1 lost/);
});

test('BL-8: indexability of the source page and the link attributes are shown (noindex, canonical elsewhere, nofollow, boilerplate)',()=>{
  const html=view.backlinksPanel({},h,{prospects:[],ledger});
  const row=d=>html.slice(html.indexOf(d),html.indexOf('</tr>',html.indexOf(d)));
  assert.match(row('moved.example'),/noindex/);
  assert.match(row('canon.example'),/canonical elsewhere/);assert.match(row('canon.example'),/nofollow/);assert.match(row('canon.example'),/sponsored/);assert.match(row('canon.example'),/boilerplate/);
  assert.match(row('pub.example'),/Indexable/);assert.match(row('pub.example'),/follow/);assert.match(row('pub.example'),/in content/);
});

test('BL-8: Live, Lost and All filter chips with counts; the chosen one filters the rows',()=>{
  const all=view.backlinksPanel({},h,{prospects:[],ledger});
  assert.match(all,/data-ap="bl-filter" data-blf="live"[^>]*>Live <b>3<\/b>/);assert.match(all,/data-blf="lost"[^>]*>Lost <b>1<\/b>/);assert.match(all,/data-blf="all"[^>]*aria-pressed="true"[^>]*>All <b>6<\/b>/);
  const lost=view.backlinksPanel({},h,{prospects:[],ledger,filter:'lost'});
  assert.match(lost,/gone\.example/);assert.doesNotMatch(lost,/pub\.example\/list/);
  const live=view.backlinksPanel({},h,{prospects:[],ledger,filter:'live'});
  assert.doesNotMatch(live,/gone\.example/);assert.match(live,/canon\.example/);
});

test('BL-8: a javascript: source or target is never a link, and every field is escaped',()=>{
  const html=view.backlinksPanel({},h,{prospects:[],ledger});
  assert.doesNotMatch(html,/href="javascript:/i);assert.doesNotMatch(html,/<img src=x/);assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('BL-8: an old vault without a ledger falls back to the prospects, lost links included; the copy says what is verified when',()=>{
  const prospects=[
    {id:'w',site:A,domain:'won.example',status:'won',page_url:'https://won.example/p',won:{target:T,anchor:'Won anchor',rel:'follow',found_at:iso(30),checked_at:iso(3)}},
    {id:'l',site:A,domain:'lostpub.example',status:'lost',page_url:'https://lostpub.example/p',won:{target:T,anchor:'Lost anchor',rel:'follow',found_at:iso(60),checked_at:iso(20)},history:[{type:'won',at:iso(60)},{type:'lost',at:iso(10)}]},
    {id:'e',site:B,domain:'old.example',status:'already_linked',page_url:'https://old.example/q',found_at:iso(50),existing_link:{url:`https://${B}/`,anchor:'Home',rel:'follow'}}];
  for(const L of [null,undefined,[]]){
    const html=view.backlinksPanel({},h,{prospects,ledger:L});
    assert.match(html,/won\.example/);assert.match(html,/lostpub\.example/);assert.match(html,/Lost[^<]*2026-11-23/);
    assert.match(html,/last verified 2026-11-30/,'a won link says when it was last verified');
    assert.match(html,/not re-checked since/,'an existing link is not claimed as re-verified');
  }
  for(const html of [view.backlinksPanel({},h,{prospects}),view.backlinksPanel({},h,{prospects:[]}),view.backlinksPanel({backlinks:{won:1,already_linking:6,by_site:{}}},h),view.backlinksPanel({},h)]){
    assert.doesNotMatch(html,/verified on the live page/,'no claim that existing links are re-verified');
    assert.doesNotMatch(html,/Pitched pages are re-checked every 4 days for 150 days\./,'not the old, wrong cadence alone');
  }
  assert.match(view.backlinksPanel({},h,{prospects:[]}),/Linked pages are re-checked every 14 days; pitched pages every 4 days for 150 days/);
});

test('BL-8 locked: Live and Lost (30 d) tiles from the counts when published (toInt-guarded); the old summary shape still renders',()=>{
  const html=view.backlinksPanel({backlinks:{won:2,already_linking:6,live:7,lost_30d:'3',missing:1,by_site:{[A]:{won:2,already_linking:4,live:5,lost:1}}}},h);
  assert.match(html,/data-bl="live"[^>]*>7</);assert.match(html,/data-bl="lost30"[^>]*>3</);
  assert.doesNotMatch(view.backlinksPanel({backlinks:{won:1,already_linking:2,live:-4,lost_30d:'<b>x</b>',by_site:{}}},h),/<b>x<\/b>|-4/);
  const old=view.backlinksPanel({backlinks:{won:0,already_linking:6,by_site:{[B]:{won:0,already_linking:6}}}},h);
  assert.doesNotMatch(old,/data-bl="live"|data-bl="lost30"/,'no Live or Lost tiles invented from an old summary');
  assert.match(old,/data-bl="already"[^>]*>6</);
});

test('BL-8: the filter chips and the four locked tiles are styled (not bare browser buttons), with a focus ring',async()=>{
  const {readFileSync}=await import('node:fs');
  const css=readFileSync(new URL('../../public/styles.css',import.meta.url),'utf8');
  for(const sel of ['.bl-chips{','.bl-chip{','.bl-chip.active{','.bl-chip:focus-visible{','.bl-counts.bl-counts-wide{'])assert.ok(css.includes(sel),sel);
});

// ---- W2-A shapes (outreach.mjs checkLinks/backlinkOf): two-strike loss on the prospect itself, existing links re-checked ----
test('W2-A: a won link missing once shows "Missing since"; a lost existing link shows its reason and date; placement and the last check come from the prospect',()=>{
  const T=`https://${A}/tool/`;
  const prospects=[
    {id:'m',site:A,domain:'miss.example',status:'won',page_url:'https://miss.example/a',found_at:'2026-11-01T00:00:00Z',link_check:{status:200,at:'2026-12-02T08:00:00Z'},
      won:{target:T,anchor:'A',rel:'follow',placement:'content',found_at:'2026-11-10T00:00:00Z',checked_at:'2026-11-25T00:00:00Z',last_seen_at:'2026-11-25T00:00:00Z',missing_since:'2026-12-02T08:00:00Z',missing_reason:'link_removed'}},
    {id:'x',site:A,domain:'gone.example',status:'already_linked',page_url:'https://gone.example/b',found_at:'2026-10-01T00:00:00Z',
      existing_link:{url:T,anchor:'B',rel:'follow',placement:'boilerplate',first_seen_at:'2026-10-01T00:00:00Z',last_seen_at:'2026-11-01T00:00:00Z',checked_at:'2026-11-29T00:00:00Z',lost_at:'2026-11-29T00:00:00Z',lost_reason:'link_removed'}},
    {id:'v',site:A,domain:'kept.example',status:'already_linked',page_url:'https://kept.example/c',found_at:'2026-10-01T00:00:00Z',
      existing_link:{url:T,anchor:'C',rel:'nofollow',rel_flags:{nofollow:true,sponsored:false,ugc:false},placement:'content',first_seen_at:'2026-10-01T00:00:00Z',last_seen_at:'2026-11-30T00:00:00Z',checked_at:'2026-11-30T00:00:00Z'}},
    {id:'l',site:A,domain:'lost.example',status:'lost',page_url:'https://lost.example/d',found_at:'2026-09-01T00:00:00Z',
      won:{target:T,anchor:'D',rel:'follow',found_at:'2026-09-10T00:00:00Z',checked_at:'2026-11-20T00:00:00Z',lost_at:'2026-11-20T00:00:00Z',lost_reason:'page_gone'},history:[{type:'lost',at:'2026-01-01T00:00:00Z',reason:'old'}]}];
  const rows=view.backlinkRows(prospects),by=Object.fromEntries(rows.map(r=>[r.publisher,r]));
  assert.equal(by['miss.example'].state,'missing');assert.equal(by['gone.example'].state,'lost');assert.equal(by['kept.example'].state,'live');assert.equal(by['lost.example'].state,'lost');
  const html=view.backlinksPanel({},h,{prospects}),row=d=>html.slice(html.indexOf(d),html.indexOf('</tr>',html.indexOf(d)));
  assert.match(row('miss.example'),/Missing since 2026-12-02/);
  assert.match(row('gone.example'),/Lost: link removed[^<]*2026-11-29/);assert.match(row('gone.example'),/boilerplate/);
  assert.match(row('lost.example'),/Lost: page gone[^<]*2026-11-20/,'the prospect\'s own loss date wins over an older history entry');
  assert.match(row('kept.example'),/last verified 2026-11-30/);assert.match(row('kept.example'),/nofollow/);assert.doesNotMatch(row('kept.example'),/not re-checked/);
  assert.match(row('kept.example'),/2026-10-01[\s\S]*2026-11-30/,'first and last seen');
  assert.match(html,/already linked are re-checked every 30 days/);
  // An older record (no re-check fields) keeps the honest "not re-checked since" note.
  assert.match(view.backlinksPanel({},h,{prospects:[{id:'o',site:A,domain:'old.example',status:'already_linked',page_url:'https://old.example/',found_at:'2026-10-01T00:00:00Z',existing_link:{url:T,anchor:'O'}}]}),/not re-checked since 2026-10-01/);
});

test('W2-A: locked counts show lost, missing and how many links were re-checked lately, when the summary has them',()=>{
  const html=view.backlinksPanel({backlinks:{won:1,already_linking:6,by_site:{},lost:2,missing:1,monitored:5}},h);
  assert.match(html,/data-bl="lost"[^>]*>2</);assert.match(html,/data-bl="missing"[^>]*>1</);assert.match(html,/5 links re-checked in the last 35 days/);
  const old=view.backlinksPanel({backlinks:{won:1,already_linking:6,by_site:{}}},h);
  assert.doesNotMatch(old,/data-bl="lost"|data-bl="missing"|re-checked in the last 35/);
});

test('GA-4 (W2-C): link impact is shown as observed around the link date, never as proof; counts locked, per link unlocked',()=>{
  const locked=view.backlinksPanel({backlinks:{won:2,already_linking:1,by_site:{}},link_impact:{links:3,won:2,lost:0,already_linked:1,observed:1,pending:1,no_data:0,not_attributable:1,unmeasured:0,pages_clicks_up:1,pages_clicks_not_up:0,referral_sessions:7,referral_key_events:0,basis:'observed',note:'observed change around the link date; not proof the link caused it'}},h);
  assert.match(locked,/Impact \(observed\): 1 measured \(1 with page clicks up more than the whole site\), 1 pending, 1 not attributable; 7 referral sessions/);
  assert.match(locked,/not proof the link caused it/);
  assert.doesNotMatch(view.backlinksPanel({backlinks:{won:2,already_linking:1,by_site:{}}},h),/Impact/);
  const T=`https://${A}/tool/`,base={site:A,status:'won',page_url:'https://pub.example/a',found_at:'2026-11-01T00:00:00Z',won:{target:T,anchor:'A',rel:'follow',found_at:'2026-11-02T00:00:00Z'}};
  const prospects=[{...base,id:'o',domain:'obs.example',link_impact:{kind:'observed',clicks_up:true,change:{page_clicks:0.424,site_clicks:0.031,per:'day'}}},
    {...base,id:'p',domain:'pend.example',link_impact:{kind:'pending',measurable_from:'2026-12-20'}},
    {...base,id:'n',domain:'nodata.example',link_impact:{kind:'no_data',reason:'search_console_not_connected'}},
    {...base,id:'x',domain:'old.example',status:'already_linked',existing_link:{url:T,anchor:'x'},link_impact:{kind:'not_attributable',reason:'link_predates_first_observation'}},
    {...base,id:'z',domain:'none.example'}];
  const html=view.backlinksPanel({},h,{prospects}),row=d=>html.slice(html.indexOf(d),html.indexOf('</tr>',html.indexOf(d)));
  assert.match(row('obs.example'),/Impact: page clicks \+42% vs site \+3% \(observed around the link date\)/);
  assert.match(row('pend.example'),/Impact: measurable from 2026-12-20/);
  assert.match(row('nodata.example'),/Impact: no data \(search console not connected\)/);
  assert.match(row('old.example'),/Impact: not attributable \(link predates first observation\)/);
  assert.doesNotMatch(row('none.example'),/Impact/);
  assert.doesNotMatch(html,/caused by|thanks to the link/i);
});

test('W2-D1: the ledger counts in the locked view (follow split, referring domains, recovered, degraded, unverifiable, verified, broken targets)',()=>{
  const b={won:1,already_linking:6,by_site:{},live:5,live_follow:4,live_nofollow:1,referring_domains_live:4,lost:1,missing:1,monitored:6,lost_30d:1,recovered_30d:2,degraded:1,unverifiable:1,verified_14d:5,broken_targets:1};
  const html=view.backlinksPanel({backlinks:b},h);
  assert.match(html,/5 live: 4 followed, 1 nofollow \/ sponsored \/ ugc, from 4 referring domains/);
  assert.match(html,/2 recovered in 30 days/);assert.match(html,/1 changed for the worse/);assert.match(html,/1 unverifiable/);assert.match(html,/5 verified in the last 14 days/);
  assert.match(html,/1 point at a page of yours that is broken/);
  assert.doesNotMatch(view.backlinksPanel({backlinks:{won:1,already_linking:6,by_site:{}}},h),/referring domains|verified in the last 14/);
});

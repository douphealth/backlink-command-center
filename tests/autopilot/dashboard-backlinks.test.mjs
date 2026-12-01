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

test('unlocked: each link from the vault, newest first, with its page, anchor and target; exchanges are marked',()=>{
  const prospects=[
    {id:'a',site:A,domain:'older.example',status:'already_linked',page_url:'https://older.example/p',title:'Older page',found_at:'2026-10-01T00:00:00Z',existing_link:{url:`https://${A}/x`,anchor:'Older anchor',rel:'ugc nofollow'}},
    {id:'b',site:B,domain:'newer.example',status:'won',page_url:'https://newer.example/q',title:'Newer page',found_at:'2026-09-01T00:00:00Z',won:{target:`https://${B}/tool/`,anchor:'Tool anchor',rel:'follow',found_at:'2026-11-20T00:00:00Z'},
      exchange:{status:'fulfilled'}},
    {id:'c',site:A,domain:'pending.example',status:'sent',page_url:'https://pending.example/'}];
  const rows=view.backlinkRows(prospects);
  assert.deepEqual(rows.map(r=>[r.publisher,r.kind,r.anchor,r.exchange]),[['newer.example','won','Tool anchor',true],['older.example','existing','Older anchor',false]]);
  const html=view.backlinksPanel({backlinks:{won:1,already_linking:1,by_site:{}},wins:legacy},h,{prospects});
  assert.ok(html.indexOf('newer.example')<html.indexOf('older.example'));
  assert.match(html,/Tool anchor/);assert.match(html,/3-way exchange/);assert.doesNotMatch(html,/pending\.example|sitelike/);
});

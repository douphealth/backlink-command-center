// DASH-8: focus never falls to <body> after an action. The hero buttons and the result line have stable ids (the in-place
// refresh restores focus by id), act() moves focus to the outcome, a jump to a section focuses its heading, and Settings'
// Close works while step 1 is not ready. The behaviour in a real browser is checked with Playwright (screenshots kept with
// the change); these are the parts a stubbed DOM can check.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const VIEW=await readFile(new URL('../../public/autopilot-view.js',import.meta.url),'utf8');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,n:x=>Number(x||0).toLocaleString('en-US'),external:(url,label)=>`<a href="${escapeHTML(url)}">${escapeHTML(label||url)}</a>`,niceTime:t=>t?String(t).slice(0,16):'Not recorded',
  statusTag:s=>`<span class="tag">${escapeHTML(s)}</span>`,panel:(title,sub,body)=>`<section class="panel"><div class="panel-head"><div><h2>${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p></div></div>${body}</section>`,
  table:(hd,rows)=>`<table>${rows.join('')}</table>`,empty:(t='')=>`<div class="empty">${escapeHTML(t)}</div>`,intro:()=>''};

test('the hero buttons have stable ids',()=>{
  const html=view.heroPanel({generated_at:new Date().toISOString(),capabilities:{outreach_mode:'send'},outreach:{}},h,{token:true});
  for(const id of ['hero-run','hero-stop','hero-settings'])assert.match(html,new RegExp(`id="${id}"`),id);
});

test('Settings: Close sits outside the locked fieldset, Save is disabled until step 1 is ready; anchored sections have focusable headings',async()=>{
  globalThis.fetch=async url=>url==='/data/autopilot.json'?new Response(JSON.stringify({generated_at:new Date().toISOString(),capabilities:{outreach_mode:'send'},outreach:{},funnel:{},
    setup:[{key:'SENDER_NAME',label:'Sender name',done:false,required:true,unlocks:'Signs every pitch'}],engine:{}}),{headers:{'content-type':'application/json'}}):new Response('',{status:404});
  const html=await view.renderAutopilot(h);
  const form=html.slice(html.indexOf('<form id="ap-connect-form">'),html.indexOf('</form>',html.indexOf('<form id="ap-connect-form">')));
  assert.ok(form.indexOf('</fieldset>')>0&&form.indexOf('</fieldset>')<form.indexOf('data-ap="close"'),'Close is outside the fieldset');
  assert.match(form,/<button class="primary" id="ap-save" type="submit" disabled>/,'no token yet: Save cannot be pressed');
  assert.doesNotMatch(form.slice(form.indexOf('data-ap="close"')-60),/data-ap="close"[^>]*disabled/);
  assert.match(html,/id="ap-backlinks"><section class="panel"><div class="panel-head"><div><h2 id="ap-backlinks-title" tabindex="-1">/);
  assert.match(html,/<h2 id="ap-sending-title" tabindex="-1">Sending<\/h2>/);
});

test('after an action focus goes to its outcome; a jump focuses the section heading',()=>{
  assert.match(VIEW,/ui\.busy='';ui\.controlAt=0;ui\.ghWaitUntil=0;await reloadView\(\);\n  focusOutcome\(kind\);/);
  assert.match(VIEW,/<div id="ap-status" class="ap-status" tabindex="-1">/);
  assert.match(VIEW,/function jumpTo\(id\)\{[\s\S]*?document\.getElementById\(id\+'-title'\)[\s\S]*?\.focus\(/);
});

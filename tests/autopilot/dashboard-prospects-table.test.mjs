// DASH-6: the unlocked Prospects table lists every engine status in its filter (owner_skipped, lost, delivery_uncertain,
// form_submitted, form_skipped, stale_asset were missing), sorts them after the live conversations instead of above positive
// and won, says when it shows only the first 200, and a search (domain, email or page URL) finds any publisher.
import test from 'node:test';
import assert from 'node:assert/strict';
const mem=new Map();
globalThis.localStorage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)};
globalThis.location={hash:'',pathname:'/',hostname:'backlink-command-center.pages.dev',host:'backlink-command-center.pages.dev'};
globalThis.history={replaceState(){}};
globalThis.document={getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
const view=await import('../../public/autopilot-view.js');
const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h={escapeHTML,statusTag:s=>`<span class="tag blue">${escapeHTML(s)}</span>`};

const ENGINE=['owner_skipped','lost','delivery_uncertain','form_submitted','form_skipped','stale_asset'];
const p=(id,status,extra={})=>({id,status,domain:`${id}.example`,page_url:`https://${id}.example/page`,score:50,...extra});
const all=[p('a','owner_skipped'),p('b','stale_asset'),p('c','form_skipped'),p('d','form_submitted'),p('e','delivery_uncertain'),p('f','lost'),p('g','positive'),p('h','won'),
  p('i','rejected'),p('j','weird_new_status'),p('k','sent'),p('l','replied')];

test('every engine status is in the filter, and none sorts above a live conversation',()=>{
  for(const st of ENGINE)assert.ok(view.STATUS_ORDER.includes(st),st);
  const order=view.prospectView(all,'all').map(x=>x.status);
  assert.deepEqual(order.slice(0,2),['positive','won'],'live conversations first');
  assert.ok(order.indexOf('lost')<order.indexOf('replied'),'a lost link right after won');
  assert.ok(order.indexOf('sent')<order.indexOf('delivery_uncertain'));
  assert.ok(order.indexOf('owner_skipped')>order.indexOf('replied')&&order.indexOf('stale_asset')<order.indexOf('rejected'));
  assert.equal(order.at(-1),'weird_new_status','an unknown status goes last');
  const opts=view.prospectFilterOptions(all,'all');
  for(const st of ENGINE)assert.match(opts,new RegExp(`<option value="${st}"`),st);
  assert.match(opts,/<option value="delivery_uncertain" >Sent, outcome unknown \(1\)<\/option>/);
});

test('lost and an uncertain delivery are amber, not red or blue',()=>{
  assert.match(view.prospectTag('lost',h),/tag amber[^>]*>Lost</);
  assert.match(view.prospectTag('delivery_uncertain',h),/tag amber[^>]*>Sent, outcome unknown</);
  assert.equal(view.prospectTag('won',h),h.statusTag('won'));
});

test('search finds any publisher by domain, email or page URL, whatever the status filter',()=>{
  const list=[...all,p('m','no_contact',{domain:'needle.example',page_url:'https://needle.example/x'}),p('n','rejected',{email:'ed@hay.example'})];
  assert.deepEqual(view.prospectView(list,'active','NEEDLE').map(x=>x.id),['m']);
  assert.deepEqual(view.prospectView(list,'active','ed@hay').map(x=>x.id),['n'],'a rejected one too');
  assert.deepEqual(view.prospectView(list,'active','h.example/page').map(x=>x.id),['h']);
  assert.equal(view.prospectView(list,'active','  ').length,view.prospectView(list,'active').length,'blank search: the filter as usual');
});

test('the 200-row cap says so',()=>{
  assert.equal(view.prospectCapNote(150,h),'');
  assert.match(view.prospectCapNote(404,h),/Showing 200 of 404: search to find one/);
});

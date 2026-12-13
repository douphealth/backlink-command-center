import test from 'node:test';
import assert from 'node:assert/strict';
import {controlSession} from '../../public/github-control.js';

function device(value=''){
  let record;
  const old={get:()=>value,remove:()=>{value=''}};
  const store={get:async()=>structuredClone(record),put:async r=>{record=structuredClone(r)},delete:async()=>{record=null}};
  return {old,store,open:()=>controlSession({store,old})};
}
test('An existing connection migrates once and survives local storage loss and reload',async()=>{
  const d=device('example-connection'),first=d.open();
  await first.restore();
  assert.equal(first.get(),'example-connection');
  assert.equal(d.old.get(),'');
  const box=await d.store.get();
  assert.equal(box.key.extractable,false);
  assert.ok(!new TextDecoder().decode(box.data).includes('example-connection'));
  const next=d.open();
  await next.restore();assert.equal(next.get(),first.get());
  await next.set('replacement');await first.restore();assert.equal(first.get(),'replacement');
  await first.set('');await next.restore();assert.equal(next.get(),'');
  assert.equal(await d.store.get(),null);
});
test('A missing or corrupt record never authorizes control',async()=>{
  const d=device(),tab=d.open();
  await tab.restore();assert.equal(tab.get(),'');
  await tab.set('dummy');
  const record=await d.store.get();
  new Uint8Array(record.data)[0]^=1;await d.store.put(record);
  await tab.restore();assert.equal(tab.get(),'');
});
test('Failed migration preserves legacy access until storage is available',async()=>{
  const d=device('existing');
  d.store.put=async()=>{throw Error('quota')};
  const tab=d.open();await tab.restore();
  assert.equal(tab.get(),'existing');assert.equal(d.old.get(),'existing');
  await tab.set('');assert.equal(d.old.get(),'');
});
test('New token is memory only with storage disabled. No plaintext fallback',async()=>{
  const d=device(),tab=controlSession({store:null,old:d.old});
  await tab.set('temporary');await tab.restore();
  assert.equal(tab.get(),'temporary');assert.equal(tab.persistent,false);assert.equal(d.old.get(),'');
  await tab.set('');assert.equal(tab.get(),'');
});
test('Cross-tab notices carry no credential. An explicit forget invalidates other tabs',async()=>{
  const d=device(),other=d.open(),notices=[];
  const tab=controlSession({store:d.store,old:d.old,notify:(...args)=>{notices.push(args);other.invalidate()}});
  await tab.set('saved');await other.restore();assert.equal(other.get(),'saved');
  await tab.set('');assert.equal(other.get(),'');
  await other.restore();assert.equal(other.get(),'');assert.deepEqual(notices,[[],[]]);
});

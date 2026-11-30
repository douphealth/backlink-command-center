// The linear-time address scan and reply-body cleanup read exactly what the regexes they replaced read. A capped local part
// once skipped a long run and then read a junk address out of the text after it ("pub.exampleeditor@pub.example"), and a
// literal "<>" in a reply stopped becoming a space. Checked against the old regexes on seeded random text, plus the cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {emailScanner,extractEditorialCandidates} from '../../scripts/autopilot/recipient-policy.mjs';
import {decodeReplyBody} from '../../scripts/autopilot/mail.mjs';

const VISIBLE="a-z0-9.!#$%&'*+/=?^_`{|}~-",PAGE='a-z0-9._%+-';
const oldRe=cls=>new RegExp(`[${cls}]+@[a-z0-9.-]+\\.[a-z]{2,63}`,'gi');
const both=(cls,s)=>[[...s.matchAll(oldRe(cls))].map(m=>[m.index,m[0]]),[...emailScanner(cls)(s)].map(m=>[m.index,m[0]])];
let seed=20261130;
const rnd=()=>{seed^=seed<<13;seed>>>=0;seed^=seed>>>17;seed^=seed<<5;seed>>>=0;return seed/4294967296};
const pick=a=>a[Math.floor(rnd()*a.length)];

test('emailScanner returns exactly the old regex matches (index and text) on seeded random text',()=>{
  const parts=['a','b','x'.repeat(70),'y'.repeat(64),'@','.','..','-','+','pub','example','.com','.co.uk',' ','\n','<','>','!','#','%','_','~','é','@@','editor@pub.example','jane.doe@pub.example.'];
  for(let i=0;i<4000;i++){
    let s='';const n=1+Math.floor(rnd()*30);for(let j=0;j<n;j++)s+=pick(parts);
    for(const cls of [VISIBLE,PAGE]){const [a,b]=both(cls,s);assert.deepEqual(b,a,`${cls} on ${JSON.stringify(s)}`)}
  }
});

test('a run longer than 64 characters before an address never yields a junk address read from the text after it',()=>{
  const s='jane.doe@pub.example'+'x'.repeat(70)+'@pub.exampleeditor@pub.example.';
  const [a,b]=both(VISIBLE,s);assert.deepEqual(b,a);
  assert.ok(!b.some(([,e])=>e==='pub.exampleeditor@pub.example'));
  const html=`<p>${s}</p>`,url='https://pub.example/contact';
  const found=extractEditorialCandidates(html,url,{domain:'pub.example',source:'contact',now:Date.parse('2026-11-30T00:00:00Z')}).map(c=>c.email);
  assert.ok(!found.includes('pub.exampleeditor@pub.example'),found.join(','));
});

test('emailScanner stays linear on hostile runs (500 KB in well under a second)',()=>{
  for(const s of ['a'.repeat(500000),'a@'.repeat(250000),'a@b.cc'+'d'.repeat(500000),'a.'.repeat(250000)+'@x.com']){
    const t=Date.now();[...emailScanner(VISIBLE)(s)];[...emailScanner(PAGE)(s)];
    assert.ok(Date.now()-t<1000,`took ${Date.now()-t} ms`);
  }
});

test('reply HTML: a literal "<>" still becomes a space, as before',()=>{
  const oldDecode=t=>t.replace(/<blockquote\b[\s\S]*?<\/blockquote>/gi,'').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi,'').replace(/<br\b[^>]*>|<\/(?:p|div)>/gi,'\n').replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').trim();
  const parts=['<br>','<BR/>','</p>','</div>','<blockquote>','</blockquote>','<script>','</script>','<style a>','</style>','<>','<','>','<<','hi','stop','&nbsp;','&amp;',' ','\n','<p>','<a href="x">','</a>','<b>'];
  for(let i=0;i<4000;i++){
    let s='';const n=1+Math.floor(rnd()*25);for(let j=0;j<n;j++)s+=pick(parts);
    assert.equal(decodeReplyBody(s,'','text/html'),oldDecode(s),JSON.stringify(s));
  }
});

// DASH-7 / RC-2: the legacy tracker (Suppression, Prospects, Outreach) runs in this browser only and Autopilot never reads it,
// so its copy must say so and point to Prospects › Never contact, the control Autopilot honours. No claim of campaign-wide
// suppression, of email being off, or of ten sites.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const APP=await readFile(new URL('../../public/app.js',import.meta.url),'utf8');
const portfolio=JSON.parse(await readFile(new URL('../../public/portfolio.json',import.meta.url),'utf8'));

test('legacy Suppression says browser-only and points to Never contact; no false campaign-wide claim',()=>{
  for(const claim of ['Publisher suppressed across the campaign','blocks it from future engine outreach','global no-contact registry','prevent duplicate pitches'])
    assert.ok(!APP.includes(claim),`no longer says: ${claim}`);
  const view=APP.slice(APP.indexOf('async function viewSuppression'),APP.indexOf('\n',APP.indexOf('async function viewSuppression')));
  assert.match(view,/this browser only/i);assert.match(view,/Autopilot never reads/);assert.match(view,/Never contact/);
  assert.match(view,/data-view="autopilot" data-tab="prospects"/,'one tap to the real control');
  assert.match(APP,/suppress-form[\s\S]*?toast\('Saved in this browser only/,'the toast says where it went');
  assert.match(APP,/suppression:\['Suppression',[^\]]*this browser only/i);
});

test('the legacy pipeline, outreach and the browser banner say they are browser-only; the site count is not hard-coded',()=>{
  assert.match(APP,/prospects:\['Prospects',[^\]]*this browser only/i);
  assert.match(APP,/outreach:\['Outreach',[^\]]*this browser only/i);
  assert.ok(!APP.includes('Paid API calls and outgoing emails are OFF'),'Autopilot does send email: the banner never says it is off');
  assert.match(APP.slice(APP.indexOf('function browserBanner')),/Autopilot never reads/);
  assert.ok(portfolio.sites.length>10);
  assert.ok(!/\b(10|ten) (websites|properties)\b/i.test(APP),'no stale "ten sites"');
});

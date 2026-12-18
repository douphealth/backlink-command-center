import test from 'node:test';
import assert from 'node:assert/strict';
import {PUBLIC_SUMMARY_KEYS,WITHHELD,leakKind,publicLeaks,guardPublicSummary} from '../../scripts/autopilot/public-guard.mjs';

const own=['gearuptofit.com','plantastichaven.com'];

test('leakKind names addresses, credential formats, high-entropy runs, foreign URLs and secret-named fields', () => {
  const cases=[
    ['write to editor@example.org today','email'],
    ['token ghp_'+'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8','github_token'],
    ['github_pat_'+'11ABCDEFG0abcdefghij_klmnop','github_token'],
    ['key sk-ant-'+'api03-abcdefghijklmnopqrstu','api_key'],
    ['AKIA'+'ABCDEFGHIJKLMNOP','aws_key'],
    ['AIza'+'SyA1234567890abcdefghijklmnopqrstuv','google_key'],
    ['ya29.'+'a0AfH6SMBabcdefghijklmnop','google_token'],
    ['xoxb-'+'123456789012-abcdef','slack_token'],
    ['eyJhbGciOiJIUzI1NiJ9.'+'eyJzdWIiOiIxMjM0NTY3ODkwIn0.'+'abcdEFGH','jwt'],
    ['-----BEGIN RSA PRIVATE KEY-----','private_key'],
    ['Authorization: Bearer '+'abcdefghijklmnopqrstuvwxyz0123','bearer'],
    ['sealed Qm9vdGlmdWxseVNlY3JldEJsb2JPZkNpcGhlcnRleHQxMjM0NTY3ODk','high_entropy'],
    ['see https://publisher-blog.net/resources/','foreign_url'],
  ];
  for(const [s,kind] of cases)assert.equal(leakKind(s,{own}),kind,s);
  assert.equal(leakKind('hunter2-is-long',{own,field:'client_secret'}),'secret_field');
});

test('leakKind passes what the summary legitimately holds: our URLs, slugs, digests, codes and dates', () => {
  for(const s of ['https://gearuptofit.com/weight-loss/a-long-walk-or-a-short-hiit-workout-which-burns-more-fat/',
    'https://www.plantastichaven.com/how-cold-can-philodendron-tolerate/','3f9a1c0b7d2e4a68','2026-12-11T17:10:04.512Z',
    'SENDER_POSTAL_ADDRESS not set: automatic sending is paused','[email] replied','dataforseo balance low','linkforge-autopilot/1',
    '07:12:33 crawl: 12073 pages, 400 requests'])
    assert.equal(leakKind(s,{own}),null,s);
  // A secret-named field holding a boolean or a short code is not a secret.
  assert.equal(leakKind('none',{own,field:'api_key'}),null);
});

test('publicLeaks walks nested objects and arrays and reports paths and kinds, never the text', () => {
  const leaks=publicLeaks({log:['ok','mail editor@example.org'],sites:[{top:'https://gearuptofit.com/x/'},{top:'https://evil.example/x'}],
    deep:{a:{token:'abcdefghijklmnop'}}},{own});
  assert.deepEqual(leaks.map(l=>[l.path,l.kind]),[['.log[1]','email'],['.sites[1].top','foreign_url'],['.deep.a.token','secret_field']]);
  assert.ok(!JSON.stringify(leaks).includes('example.org'));
});

test('guardPublicSummary drops unlisted keys and withholds leaking values in place, keeping everything else', () => {
  const summary={schema:'linkforge-autopilot/1',generated_at:'2026-12-11T00:00:00Z',log:['fine','sent to a@b.co'],
    backlinks:{live:37,note:'https://gearuptofit.com/ok/'},sites:[{domain:'gearuptofit.com',top:'https://other.example/page'}],
    prospects:[{email:'x@y.org'}],debug_dump:{k:1},spend:{today_usd:0.1,'editor@example.org':1}};
  const r=guardPublicSummary(summary,{own});
  assert.deepEqual(r.dropped_keys.sort(),['debug_dump','prospects']);
  assert.equal(r.withheld,3);
  assert.deepEqual(r.kinds,{email:1,foreign_url:1,key:1});
  assert.deepEqual(summary.log,['fine',WITHHELD]);
  assert.equal(summary.sites[0].top,WITHHELD);
  assert.equal(summary.backlinks.note,'https://gearuptofit.com/ok/');
  assert.deepEqual(summary.spend,{today_usd:0.1});
  assert.ok(!('prospects' in summary)&&!('debug_dump' in summary));
  assert.deepEqual(publicLeaks(summary,{own}),[]);
});

test('every key a cycle writes is on the allowlist, and the allowlist has no duplicates', () => {
  assert.equal(new Set(PUBLIC_SUMMARY_KEYS).size,PUBLIC_SUMMARY_KEYS.length);
  for(const k of ['restoration','publisher_outcomes','partnership_pilot','send_readiness','owner_actions','public_guard'])
    assert.ok(PUBLIC_SUMMARY_KEYS.includes(k),k);
  for(const k of ['exchange_diagnosis','exchanges'])assert.ok(!PUBLIC_SUMMARY_KEYS.includes(k),k+': link exchanges are retired and removed');
});

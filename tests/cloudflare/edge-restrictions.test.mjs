import test from 'node:test';import assert from 'node:assert/strict';import {evaluatePublicPage} from '../../scripts/refresh-public-intelligence.mjs';import {scoreOpportunity} from '../../scripts/editorial-opportunity-engine.mjs';
test('Plantastic 403 is restricted audit access, not a proven site outage',()=>{const r=evaluatePublicPage('https://plantastichaven.com/plants-that-look-like-spider-plants/',{status:403,contentType:'text/html',headers:new Headers({'server':'cloudflare','cf-ray':'abcd'})});assert.equal(r.technical_status,'probe_access_restricted');assert.equal(r.probe_access,'restricted');assert.equal(r.edge_hint,'cloudflare_detected');const opportunity=scoreOpportunity({url:'https://plantastichaven.com/plants-that-look-like-spider-plants/',site:'plantastichaven.com',technical_status:r.technical_status});assert.equal(opportunity.ready_to_send,false);assert.equal(opportunity.editorial_priority,0);assert.match(opportunity.technical_evidence,/does not prove/i);});
test('429 also means probe restricted, 500 is server or edge error',()=>{assert.equal(evaluatePublicPage('https://example.com/a',{status:429}).technical_status,'probe_access_restricted');assert.equal(evaluatePublicPage('https://example.com/a',{status:500}).technical_status,'origin_or_edge_error');});
// AEO-4 / BL-9: '\\b' inside a regex literal is a literal backslash plus 'b', so body-based challenge detection never fired.
const LONG='<link rel="canonical" href="https://example.com/a">'+'Plain editorial text about running shoes. '.repeat(30);
const CHALLENGE='<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><div>Checking your browser before accessing example.com.</div><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/jsch/v1"></script></body></html>';
test('a 200 Cloudflare challenge body is probe_challenged, not a page needing editorial review',()=>{
  const r=evaluatePublicPage('https://example.com/a',{status:200,contentType:'text/html',headers:new Headers({server:'cloudflare'}),body:CHALLENGE});
  assert.equal(r.technical_status,'probe_challenged');assert.equal(r.probe_access,'challenge');assert.equal(r.edge_hint,'cloudflare_detected');
  assert.equal(evaluatePublicPage('https://example.com/a',{status:200,contentType:'text/html',headers:{server:'nginx'},body:'<title>Wait</title>verify you are human'}).technical_status,'probe_challenged');
});
test('a normal page that says "moment" or names Cloudflare in passing stays technically eligible',()=>{
  const body='<title>A moment of calm</title>'+LONG+' This moment matters; the cloudflared tunnel guide is elsewhere.';
  const r=evaluatePublicPage('https://example.com/a',{status:200,contentType:'text/html',headers:{server:'cloudflared-proxy'},body});
  assert.equal(r.technical_status,'technically_eligible');assert.equal(r.probe_access,'observed');assert.equal(r.edge_hint,'not_confirmed');
});
test('meta robots "none" (noindex, nofollow) is noindex; a "none" value of another directive is not',()=>{
  const none=evaluatePublicPage('https://example.com/a',{status:200,contentType:'text/html',body:'<title>T</title><meta name="robots" content="none">'+LONG});
  assert.equal(none.technical_status,'blocked_noindex');assert.equal(none.noindex,true);assert.equal(none.nofollow,true);
  assert.equal(evaluatePublicPage('https://example.com/a',{status:200,contentType:'text/html',headers:{'x-robots-tag':'googlebot: none'},body:'<title>T</title>'+LONG}).noindex,true);
  const preview=evaluatePublicPage('https://example.com/a',{status:200,contentType:'text/html',headers:{'x-robots-tag':'max-image-preview: none'},body:'<title>T</title><meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:none">'+LONG});
  assert.equal(preview.technical_status,'technically_eligible');assert.equal(preview.noindex,false);assert.equal(preview.nofollow,false);
});
test('the 403 restricted case is unchanged by the challenge fix',()=>{
  const r=evaluatePublicPage('https://example.com/a',{status:403,contentType:'text/html',headers:new Headers({server:'cloudflare','cf-mitigated':'challenge'}),body:CHALLENGE});
  assert.equal(r.technical_status,'probe_access_restricted');assert.equal(r.probe_access,'restricted');
});

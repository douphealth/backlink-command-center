// DASH-P7: static files are revalidated (ETag, 304) instead of downloaded again on every load, poll and search. The API keeps
// its own no-store (functions/api/[[path]].js), and so do GitHub API reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=f=>readFileSync(new URL('../../'+f,import.meta.url),'utf8');
/** public/_headers as {path: {header: value}} (Cloudflare Pages format: a path line, then indented "Name: value" lines). */
function parseHeaders(text){
  const out={};let cur=null;
  for(const line of text.split('\n')){if(!line.trim()||line.trim().startsWith('#'))continue;
    if(!/^\s/.test(line)){cur=out[line.trim()]={};continue}
    const i=line.indexOf(':');cur[line.slice(0,i).trim().toLowerCase()]=line.slice(i+1).trim()}
  return out;
}
test('every static file revalidates (private, no-cache), never no-store; the security headers stay',()=>{
  const h=parseHeaders(read('public/_headers'))['/*'];
  assert.equal(h['cache-control'],'private, no-cache');
  assert.doesNotMatch(read('public/_headers'),/no-store/);
  assert.match(h['content-security-policy'],/script-src 'self';/);// Connect Google (google-connect.js) talks to Google's token, Search Console and Analytics Admin endpoints from the browser; nothing else.
  assert.match(h['content-security-policy'],/connect-src 'self' https:\/\/api\.github\.com https:\/\/raw\.githubusercontent\.com https:\/\/oauth2\.googleapis\.com https:\/\/searchconsole\.googleapis\.com https:\/\/analyticsadmin\.googleapis\.com;/);
  for(const k of ['x-content-type-options','referrer-policy','x-frame-options','x-robots-tag','permissions-policy'])assert.ok(h[k],k);
});
test('the dashboard fetches its data with no-cache (a conditional request); the API and GitHub stay no-store',()=>{
  const view=read('public/autopilot-view.js'),reader=read('public/vault-open.js');
  // Both data files go through data-source.js (GitHub's copy on main, else the deployed one): each request revalidates.
  assert.match(view.match(/const fetchJson=[\s\S]*?\n\};/)[0],/fetchData\(/);
  assert.match(reader.match(/export async function fetchBox[\s\S]*?\n\}/)[0],/fetchData\('vault\.json'/);
  const src=read('public/data-source.js').match(/export async function fetchData[\s\S]*?\n\}/)[0];
  assert.equal(src.match(/fetchImpl\([^;]*?cache:'no-cache'/g)?.length,3,'the commit lookup, the contents read and the deployed read revalidate');
  // The raw read is pinned to a commit id: its bytes cannot change, so it may use the browser cache.
  assert.match(src,/fetchImpl\(RAW_DATA\(head\.sha,name\)/);
  assert.match(read('public/github-control.js').match(/async function gh\([\s\S]*?\n\}/)[0],/cache:'no-store'/);
  assert.match(read('functions/api/[[path]].js'),/'cache-control':'no-store, private'/);
});

// RC-7: the never-deployed single-Worker + D1 backend is gone. What Autopilot and the Pages Functions import stays
// (functions/_lib/sites.js, gsc.js, db.js, ai-writer.js, actions-oidc.js), and /api/setup still answers
// browser_workspace, which the dashboard boots on.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {join,resolve,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {onRequest} from '../../functions/api/[[path]].js';
import {workflow} from '../autopilot/workflow-yaml.mjs';

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const REMOVED=['src','worker.wrangler.jsonc','.github/workflows/deploy-worker.yml','scripts/ci-deploy-worker.mjs','scripts/deploy-one-cloudflare.mjs',
  'scripts/cloudflare-deploy-guards.mjs','public/.assetsignore','functions/_lib/api.js','functions/_lib/auth.js','functions/_lib/operator-auth.js','functions/_lib/gmail.js'];
const KEPT=['functions/_lib/sites.js','functions/_lib/gsc.js','functions/_lib/db.js','functions/_lib/ai-writer.js','functions/_lib/actions-oidc.js',
  'functions/api/[[path]].js','functions/api/ai/v1/models.js','functions/api/ai/v1/chat/completions.js','wrangler.toml'];
const ctx=(path,env={})=>({request:new Request('https://backlink-command-center.pages.dev'+path),env,waitUntil:()=>{}});

test('the legacy Worker, its deploy workflow, scripts and Worker-only libraries are removed',()=>{
  for(const f of REMOVED)assert.equal(existsSync(join(root,f)),false,`${f} is removed`);
  for(const f of KEPT)assert.equal(existsSync(join(root,f)),true,`${f} is kept`);
  const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  for(const s of ['deploy','deploy:one','build:pages'])assert.equal(pkg.scripts[s],undefined,`npm script ${s} is removed`);
  assert.doesNotMatch(pkg.scripts.build,/src\//,'the build no longer checks the Worker entry');
  assert.match(pkg.scripts.build,/functions\/api\/\[\[path\]\]\.js/);
});

test('nothing in code, workflows or docs points at the removed Worker any more',()=>{
  const OLD=/worker\.wrangler\.jsonc|deploy-one-cloudflare|ci-deploy-worker|cloudflare-deploy-guards|deploy-worker\.yml|src\/(index|scheduler)\.js|npm run deploy|deploy:one|operator-auth\.js|_lib\/(api|auth|gmail)\.js/;
  const files=[];
  const walk=d=>{for(const n of readdirSync(join(root,d))){const p=join(d,n);if(['node_modules','.git','data','vendor'].includes(n))continue;
    const st=statSync(join(root,p));if(st.isDirectory())walk(p);else if(/\.(m?js|ya?ml|json|toml|md|py)$/.test(n))files.push(p)}};
  for(const d of ['.github','scripts','functions','tests'])walk(d);
  files.push(...readdirSync(root).filter(n=>/\.(md|json|toml)$/.test(n)&&n!=='package-lock.json'));
  const self=relative(root,fileURLToPath(import.meta.url));
  for(const f of files){if(f===self)continue;assert.doesNotMatch(readFileSync(join(root,f),'utf8'),OLD,f)}
  // CI checks the Pages files that exist, and no longer the Worker config.
  const ci=JSON.stringify(workflow('ci.yml'));
  assert.doesNotMatch(ci,/worker\.wrangler\.jsonc/);assert.match(ci,/test ! -f wrangler\.jsonc/);
});

test('the Pages API keeps health, readiness, setup and the asset check, with no hidden cloud mode',async()=>{
  const src=readFileSync(join(root,'functions/api/[[path]].js'),'utf8');
  assert.deepEqual([...src.matchAll(/^import .* from '([^']+)';$/gm)].map(m=>m[1]),['../_lib/sites.js']);
  // Even with a D1 binding and sign-in secrets present, nothing switches to a server-side backend any more.
  for(const env of [{},{DB:{},LINKFORGE_ADMIN_KEY:'A'.repeat(40),LINKFORGE_SESSION_SECRET:'S'.repeat(48)}]){
    const setup=await onRequest(ctx('/api/setup',env));assert.equal(setup.status,200);
    const s=await setup.json();assert.equal(s.mode,'browser_workspace');assert.equal(s.browser_workspace_available,true);assert.equal(s.cloud_automation_available,false);
    assert.ok(!JSON.stringify(s).includes('A'.repeat(40)));
    const h=await (await onRequest(ctx('/api/health',env))).json();assert.equal(h.status,'ok');assert.equal(h.mode,'browser_workspace');assert.equal(h.backend_ready,false);
    assert.equal((await onRequest(ctx('/api/readiness',env))).status,503);
    for(const route of ['/api/session','/api/login','/api/overview','/api/prospects']){
      const r=await onRequest(ctx(route,env));assert.equal(r.status,503,route);assert.match(r.headers.get('content-type'),/application\/json/);
    }
  }
  assert.equal((await onRequest(ctx('/api/asset-check?domain=attacker.example'))).status,404);
});

test('Autopilot\'s imports from functions/_lib still load',async()=>{
  for(const m of ['../../scripts/autopilot/demand.mjs','../../scripts/autopilot/searchconsole.mjs','../../functions/api/ai/v1/models.js','../../functions/api/ai/v1/chat/completions.js']){
    const mod=await import(m);assert.ok(Object.keys(mod).length>0,m);
  }
  const {getToken,rankUrls}=await import('../../functions/_lib/gsc.js');assert.equal(typeof getToken,'function');assert.equal(typeof rankUrls,'function');
});

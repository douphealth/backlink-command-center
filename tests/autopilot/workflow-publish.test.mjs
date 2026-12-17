// The Autopilot workflow's security shape (SEC-2, SEC-3, SEC-5), read from the parsed workflow file:
//  - the cycle job parses untrusted pages and mail with a read-only token that is never written to disk;
//  - a short publish job, the only one allowed to write, commits the results only when the guard passed, and no secret,
//    variable, dependency install or repository script reaches it;
//  - a summary that failed the guard is never uploaded anywhere: the alert job gets a reduced file (counts only) and a
//    public_guard_failed alert instead;
//  - the ai_endpoint dispatch input may only name the dashboard's own host;
//  - the send-window waker still waits long enough to see the results the publish job pushes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {workflow,step} from './workflow-yaml.mjs';
import {syncAlerts} from '../../scripts/autopilot/notify.mjs';

const WF=workflow('autopilot.yml'),J=WF.jobs,AP=J.autopilot,PUB=J.publish,ALERT=J.alert;
const EMAIL=/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const uses=(job,prefix)=>(job?.steps||[]).filter(s=>String(s.uses||'').startsWith(prefix));
const idx=(job,name)=>(job?.steps||[]).findIndex(s=>s.name===name);
const listOf=v=>Array.isArray(v)?v:v==null?[]:[v];
const noBash=spawnSync('bash',['-c','exit 0']).status!==0&&'bash is not available';
const noGit=(noBash||spawnSync('git',['--version']).status!==0)&&'git is not available';
const PATH=`${dirname(process.execPath)}:/usr/bin:/bin:/usr/local/bin`;
const bash=(script,{cwd,env={}})=>spawnSync('bash',['-e','-c',script],{cwd,encoding:'utf8',env:{PATH,HOME:cwd,...env}});

test('SEC-3: three jobs; the cycle job reads only, its token is never written to disk, and it never commits',()=>{
  assert.deepEqual(Object.keys(J),['autopilot','publish','alert']);
  assert.deepEqual(WF.permissions,{contents:'read'},'workflow default stays read-only');
  assert.deepEqual(AP.permissions,{contents:'read','id-token':'write',actions:'read'});
  const checkouts=uses(AP,'actions/checkout@');assert.equal(checkouts.length,1);
  assert.equal(checkouts[0].with?.ref,'${{ github.ref }}','always the newest commit of the branch, never the trigger commit');
  assert.equal(checkouts[0].with?.['persist-credentials'],false,'the job token must not sit in .git/config while pages and mail are parsed');
  for(const s of AP.steps)assert.doesNotMatch(String(s.run||''),/\bgit\s+(push|commit|config\b.*credential)|extraheader/,`no write path in "${s.name||s.uses}"`);
  assert.equal(AP.outputs?.due,'${{ steps.due.outputs.due }}');
  assert.equal(AP.outputs?.guard,'${{ steps.guard.outcome }}');
  assert.equal(AP.outputs?.start_vault,'${{ steps.start.outputs.vault }}');
  const start=AP.steps[idx(AP,'Note the state this cycle starts from')];
  assert.equal(start.id,'start');assert.match(start.run,/git rev-parse -q --verify HEAD:public\/data\/vault\.json/);
  assert.ok(idx(AP,'Note the state this cycle starts from')<idx(AP,'Run Autopilot cycle'));
});

test('SEC-3: only the publish job may write, only after a successful cycle whose guard passed, and no secret reaches it',()=>{
  assert.ok(PUB,'publish job exists');
  assert.deepEqual(listOf(PUB.needs),['autopilot']);
  assert.deepEqual(PUB.permissions,{contents:'write'},'contents: write and nothing else (no id-token, no actions)');
  assert.ok(Number(PUB['timeout-minutes'])>0&&Number(PUB['timeout-minutes'])<=10,'a short job');
  const cond=String(PUB.if||'');
  for(const part of ["needs.autopilot.result == 'success'","needs.autopilot.outputs.due == 'true'","needs.autopilot.outputs.guard == 'success'",'!inputs.dry_run'])
    assert.ok(cond.includes(part),`publish condition needs ${part}`);
  assert.doesNotMatch(cond,/always\(\)|failure\(\)|cancelled\(\)|\|\|/,'never runs after a failed or cancelled cycle');
  const text=JSON.stringify(PUB);
  assert.doesNotMatch(text,/secrets\.|vars\.|github\.token|GITHUB_TOKEN|id-token/,'no secret, variable or extra token reaches the commit job');
  assert.doesNotMatch(text,/LINKFORGE_|GMAIL|DATAFORSEO|VERIFALIA|HUNTER|API_KEY|OWNER_ACTIONS|inputs\.(owner_actions|ai_endpoint)/);
  assert.equal(PUB.env,undefined,'no job-level environment');
  // Only GitHub's own checkout and download actions; no setup-node (no npm cache), no dependency install, no repository script.
  assert.deepEqual([...new Set(PUB.steps.filter(s=>s.uses).map(s=>s.uses))].sort(),['actions/checkout@v4','actions/download-artifact@v4']);
  for(const s of PUB.steps){
    const run=String(s.run||'');
    assert.doesNotMatch(run,/\bnpm\b|\bnpx\b|node\s+(?!-\s|-e\b)\S|\.\/scripts\/|scripts\/autopilot/,`"${s.name||s.uses}" runs no dependency install and no repository script`);
    for(const [k,v] of Object.entries(s.env||{}))assert.match(String(v),/^\$\{\{ needs\.autopilot\.outputs\.[a-z_]+ \}\}$/,`${k} only carries a cycle output`);
  }
  const co=uses(PUB,'actions/checkout@')[0];assert.equal(co.with?.ref,'${{ github.ref }}');
  const dl=uses(PUB,'actions/download-artifact@')[0];assert.equal(dl.with?.name,'autopilot-results');assert.equal(dl.with?.path,'${{ runner.temp }}/cycle-results');
  // The guard runs again on the downloaded files, before the commit step copies them in.
  const reguard=idx(PUB,'Guard the results again before publishing'),commit=idx(PUB,'Commit results (data only, no Pages rebuild)');
  assert.ok(reguard>0&&commit>reguard);
  const c=PUB.steps[commit];
  assert.equal(c.env?.START_VAULT,'${{ needs.autopilot.outputs.start_vault }}');
  assert.match(c.run,/git commit -m "\[CF-Pages-Skip\] autopilot: \$\(date -u \+%Y-%m-%dT%H:%MZ\) cycle"/,'commit message format kept');
  // Optimistic concurrency (audit Dec 2026): a compare-and-swap on the state file, never a conflict strategy that picks a side.
  assert.doesNotMatch(c.run,/-X\s*theirs|-X\s*ours|--force|push\s+-f\b/,'no conflict strategy and no forced push');
  assert.match(c.run,/same_state HEAD/);assert.match(c.run,/same_state origin\/main/);
  assert.match(c.run,/for i in 1 2 3; do\n\s+git push origin HEAD:main && exit 0/,'a bounded retry loop around a plain push');
  assert.match(c.run,/::error::The sealed state on main changed while this cycle ran/);assert.doesNotMatch(c.run,/::warning::The state file on main changed/,"a changed state is refused, not overwritten with a warning");
});

test('SEC-2: results are uploaded only after the guard passed; the alert job never gets the summary itself',()=>{
  const g=AP.steps[idx(AP,'Guard against leaking private data')];
  assert.equal(g.id,'guard');assert.match(String(g.if),/steps\.due\.outputs\.due == 'true' && !inputs\.dry_run/);assert.doesNotMatch(String(g.if),/always\(\)/);
  const ups=uses(AP,'actions/upload-artifact@');assert.equal(ups.length,2);
  const results=ups.find(s=>s.with?.name==='autopilot-results'),alert=ups.find(s=>s.with?.name==='autopilot-alert');
  assert.ok(results&&alert);
  assert.deepEqual(String(results.with.path).trim().split('\n').map(x=>x.trim()),['public/data/autopilot.json','public/data/vault.json']);
  assert.equal(results.with['retention-days'],1);
  assert.match(String(results.if),/steps\.guard\.outcome == 'success'/);assert.doesNotMatch(String(results.if),/always\(\)/);
  assert.ok(AP.steps.indexOf(results)>AP.steps.indexOf(g),'uploaded after the guard');
  assert.equal(alert.with.path,'cycle-alert/cycle-alert.json');assert.doesNotMatch(JSON.stringify(alert),/public\/data/);
  assert.match(String(alert.if),/always\(\) && steps\.due\.outputs\.due == 'true' && !inputs\.dry_run/);assert.equal(alert['continue-on-error'],true);
  const prep=AP.steps[idx(AP,'Prepare the owner alert')];
  assert.match(String(prep.if),/always\(\) && steps\.due\.outputs\.due == 'true' && !inputs\.dry_run/);
  assert.equal(prep.env?.GUARD,'${{ steps.guard.outcome }}');
  assert.ok(AP.steps.indexOf(prep)>AP.steps.indexOf(g)&&AP.steps.indexOf(alert)>AP.steps.indexOf(prep));
  // The alert job: after publish, always (a failed guard must still alert), least privilege, reduced file only.
  assert.deepEqual(listOf(ALERT.needs),['autopilot','publish']);
  // Only on main (R2E2E-2): a run on another branch neither publishes nor opens issues from that branch's state.
  assert.match(String(ALERT.if),/^\$\{\{ always\(\) && needs\.autopilot\.outputs\.due == 'true' && !inputs\.dry_run && github\.ref == 'refs\/heads\/main' \}\}$/);
  assert.deepEqual(ALERT.permissions,{contents:'read',issues:'write'});
  assert.equal(uses(ALERT,'actions/checkout@')[0].with?.['persist-credentials'],false);
  assert.equal(uses(ALERT,'actions/download-artifact@')[0].with?.name,'autopilot-alert');
  assert.match(step(ALERT,'Alert the owner (GitHub issues)').run,/node scripts\/autopilot\/notify\.mjs cycle-summary\/cycle-alert\.json/);
  assert.doesNotMatch(JSON.stringify(ALERT),/secrets\.|npm ci|autopilot-results/);
});

test('SEC-2: the owner alert holds only what notify reads, with addresses masked, and a failed guard becomes an action alert',{skip:noBash},async()=>{
  const script=step(AP,'Prepare the owner alert').run,dir=mkdtempSync(join(tmpdir(),'alert-'));
  mkdirSync(join(dir,'public/data'),{recursive:true});
  const summary={generated_at:'2026-12-01T10:00:00.000Z',dry_run:false,best_urls:[{url:'https://publisher.example/page'}],log:['sent to ed@publisher.example'],
    attention:[{level:'warn',code:'replies_waiting',message:'1 reply from ed@publisher.example is waiting',fix:'Answer it',extra:'x'},{level:'action',code:'Bad Code',message:'m',fix:'f'},'junk'],
    watchdog:{quiet:false,vault_open:true,send_attempted:true,reason:'ed@publisher.example'}};
  const run=(guard,body=JSON.stringify(summary))=>{
    if(body==null)rmSync(join(dir,'public/data/autopilot.json'),{force:true});else writeFileSync(join(dir,'public/data/autopilot.json'),body);
    rmSync(join(dir,'cycle-alert'),{recursive:true,force:true});
    const r=bash(script,{cwd:dir,env:{GUARD:guard}});assert.equal(r.status,0,r.stderr);
    const raw=readFileSync(join(dir,'cycle-alert/cycle-alert.json'),'utf8');assert.doesNotMatch(raw,EMAIL,'no address in the uploaded file');
    return JSON.parse(raw);
  };
  try{
    const ok=run('success');
    assert.deepEqual(Object.keys(ok).sort(),['attention','dry_run','generated_at','watchdog']);
    assert.equal(ok.generated_at,summary.generated_at);assert.equal(ok.dry_run,false);
    assert.deepEqual(ok.attention,[{code:'replies_waiting',level:'warn',message:'1 reply from [email] is waiting',fix:'Answer it'}],'bad codes and extra fields dropped');
    assert.deepEqual(ok.watchdog,{quiet:false,vault_open:true,send_attempted:true},'watchdog flags only');
    assert.ok(!ok.attention.some(a=>a.code==='public_guard_failed'));
    const failed=run('failure');
    assert.equal(failed.attention[0].code,'public_guard_failed');assert.equal(failed.attention[0].level,'action');
    assert.match(failed.attention[0].message,/nothing was published/);assert.equal(failed.attention.length,2);
    assert.ok(!run('skipped').attention.some(a=>a.code==='public_guard_failed'),'a cycle that crashed before the guard is not a guard failure');
    const unreadable=run('failure','{not json');
    assert.deepEqual(unreadable.attention.map(a=>a.code),['public_guard_failed']);assert.ok(Date.parse(unreadable.generated_at),'a time is still given');
    assert.deepEqual(run('failure',null).attention.map(a=>a.code),['public_guard_failed']);
    // notify.mjs accepts the reduced shape and opens one issue for the failed guard (counts only, no address).
    const calls=[];
    const fetchImpl=async(url,o={})=>{const u=new URL(url),method=o.method||'GET';calls.push({method,path:u.pathname,body:o.body?JSON.parse(o.body):null});
      if(method==='GET'&&u.pathname.endsWith('/issues'))return new Response('[]',{status:200,headers:{'content-type':'application/json'}});
      if(method==='GET'&&u.pathname.includes('/labels/'))return new Response('{}',{status:200,headers:{'content-type':'application/json'}});
      return new Response('{}',{status:201,headers:{'content-type':'application/json'}})};
    const res=await syncAlerts({summary:failed,token:'t',repo:'owner/repo',fetchImpl});
    assert.equal(res.skipped,null);assert.equal(res.opened,2);assert.equal(res.errors,0);
    const opened=calls.filter(c=>c.method==='POST'&&c.path.endsWith('/issues')).map(c=>c.body);
    assert.deepEqual(opened.map(b=>b.title).sort(),['LinkForge: public_guard_failed','LinkForge: replies_waiting']);
    assert.doesNotMatch(JSON.stringify(opened),EMAIL);
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('SEC-3: the publish job re-checks the files, commits them on top of main with the old message, refuses a concurrent state change and pushes',{skip:noGit},()=>{
  const reguard=step(PUB,'Guard the results again before publishing').run,commit=step(PUB,'Commit results (data only, no Pages rebuild)').run;
  const dir=mkdtempSync(join(tmpdir(),'publish-')),origin=join(dir,'origin.git'),seed=join(dir,'seed'),work=join(dir,'work'),temp=join(dir,'temp'),results=join(temp,'cycle-results');
  const git=(cwd,...a)=>{const r=spawnSync('git',a,{cwd,encoding:'utf8',env:{PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:'1'}});assert.equal(r.status,0,`git ${a.join(' ')}: ${r.stderr}`);return r.stdout.trim()};
  const sealed=n=>JSON.stringify({v:2,alg:'AES-256-GCM',ct:`ciphertext-${n}`});
  try{
    mkdirSync(seed,{recursive:true});git(dir,'init','-q','--bare','-b','main',origin);
    git(seed,'init','-q','-b','main');git(seed,'config','user.name','t');git(seed,'config','user.email','t@t.invalid');
    mkdirSync(join(seed,'public/data'),{recursive:true});
    writeFileSync(join(seed,'public/data/autopilot.json'),'{"generated_at":"2026-12-01T08:00:00Z"}\n');writeFileSync(join(seed,'public/data/vault.json'),sealed(0));
    writeFileSync(join(seed,'README.md'),'x\n');
    git(seed,'add','.');git(seed,'commit','-q','-m','start');git(seed,'remote','add','origin',origin);git(seed,'push','-q','origin','main');
    const mainVault=()=>{git(seed,'fetch','-q','origin');return git(seed,'rev-parse','origin/main:public/data/vault.json')};
    // seed: a commit on main, made between this cycle's checkout and its push (another writer).
    const seedCommit=(file,text)=>{git(seed,'pull','-q','--ff-only','origin','main');writeFileSync(join(seed,file),text);git(seed,'add','.');git(seed,'commit','-q','-m','other');git(seed,'push','-q','origin','main')};
    const publish=({vault=sealed(1),summary='{"generated_at":"2026-12-01T10:00:00Z","attention":[]}',start=mainVault(),meanwhile=null}={})=>{
      const startVault=start;
      rmSync(work,{recursive:true,force:true});git(dir,'clone','-q',origin,work);
      if(meanwhile)meanwhile();
      rmSync(results,{recursive:true,force:true});mkdirSync(results,{recursive:true});
      writeFileSync(join(results,'autopilot.json'),summary);if(vault!=null)writeFileSync(join(results,'vault.json'),vault);
      const env={RUNNER_TEMP:temp,START_VAULT:startVault,GIT_CONFIG_NOSYSTEM:'1'};
      const g=bash(reguard,{cwd:work,env});if(g.status!==0)return {guard:g};
      return {guard:g,commit:bash(commit,{cwd:work,env})};
    };
    // 1. A normal cycle: committed with the old message format and pushed; no warning.
    let r=publish();assert.equal(r.commit.status,0,r.commit.stderr+r.commit.stdout);assert.doesNotMatch(r.commit.stdout,/::warning::/);
    git(seed,'fetch','-q','origin');
    assert.match(git(seed,'log','-1','--format=%s','origin/main'),/^\[CF-Pages-Skip\] autopilot: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z cycle$/);
    assert.equal(git(seed,'show','origin/main:public/data/vault.json'),sealed(1));
    assert.equal(git(seed,'show','origin/main:README.md'),'x');
    // 2. Main's state file changed after this cycle started: nothing is published, main's state is not overwritten.
    const stale=git(seed,'rev-parse','HEAD:public/data/vault.json'); // the state before cycle 1 published
    let head=git(seed,'rev-parse','origin/main');
    r=publish({vault:sealed(2),start:stale});assert.notEqual(r.commit.status,0);
    assert.match(r.commit.stdout,/::error::The sealed state on main changed while this cycle ran/);
    git(seed,'fetch','-q','origin');assert.equal(git(seed,'rev-parse','origin/main'),head,'nothing pushed');assert.equal(git(seed,'show','origin/main:public/data/vault.json'),sealed(1));
    // 2b. The same, when the change lands between this job's checkout and its push: the push is refused, the re-check stops it.
    r=publish({vault:sealed(2),meanwhile:()=>seedCommit('public/data/vault.json',sealed('other'))});assert.notEqual(r.commit.status,0);
    assert.match(r.commit.stdout,/::error::The sealed state on main changed/);
    git(seed,'fetch','-q','origin');assert.equal(git(seed,'show','origin/main:public/data/vault.json'),sealed('other'),'the other writer\'s state is kept');
    // 2c. An unrelated change in that window (code, docs) is replayed under this cycle's commit and published.
    r=publish({vault:sealed(2),meanwhile:()=>seedCommit('README.md','y\n')});assert.equal(r.commit.status,0,r.commit.stderr+r.commit.stdout);
    git(seed,'fetch','-q','origin');assert.equal(git(seed,'show','origin/main:public/data/vault.json'),sealed(2));assert.equal(git(seed,'show','origin/main:README.md'),'y');
    // 3. A summary with an address, or a vault that is not sealed, is refused before anything is copied or committed.
    const before=git(seed,'rev-parse','origin/main');
    r=publish({summary:'{"generated_at":"2026-12-01T12:00:00Z","x":"ed@publisher.example"}'});assert.notEqual(r.guard.status,0);assert.equal(r.commit,undefined);
    r=publish({vault:'{"plain":true}'});assert.notEqual(r.guard.status,0);
    r=publish({summary:'not json'});assert.notEqual(r.guard.status,0);
    git(seed,'fetch','-q','origin');assert.equal(git(seed,'rev-parse','origin/main'),before,'nothing pushed');
    // 4. No vault in the results (no data key): the summary alone is published and main's vault stays.
    r=publish({vault:null,summary:'{"generated_at":"2026-12-01T13:00:00Z"}'});assert.equal(r.commit.status,0,r.commit.stderr);
    git(seed,'fetch','-q','origin');assert.equal(git(seed,'show','origin/main:public/data/vault.json'),sealed(2));
    assert.match(git(seed,'show','origin/main:public/data/autopilot.json'),/13:00:00Z/);
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('SEC-5: the ai_endpoint input may only name the dashboard\'s own host (or be empty); anything else stops the run before it starts',{skip:noBash},()=>{
  const name='Check the AI writer endpoint input',s=AP.steps[idx(AP,name)];
  assert.ok(s,'the check exists');assert.equal(s.if,undefined,'runs for every event');
  assert.equal(s.env?.AI_ENDPOINT_INPUT,'${{ inputs.ai_endpoint }}','the input reaches the check only through the environment');
  assert.ok(idx(AP,name)<idx(AP,'Is a cycle due?')&&idx(AP,name)<idx(AP,'Run Autopilot cycle'),'checked before anything else runs');
  for(const st of [...AP.steps,...PUB.steps,...ALERT.steps])assert.doesNotMatch(String(st.run||''),/inputs\.ai_endpoint|github\.event\.inputs/,'never interpolated into a script');
  assert.match(WF.on.workflow_dispatch.inputs.ai_endpoint.description,/backlink-command-center\.pages\.dev/);
  const dir=mkdtempSync(join(tmpdir(),'ai-endpoint-'));
  const check=v=>bash(s.run,{cwd:dir,env:{AI_ENDPOINT_INPUT:v}});
  try{
    for(const ok of ['','  ','https://backlink-command-center.pages.dev/api/ai/v1','https://backlink-command-center.pages.dev','https://BACKLINK-COMMAND-CENTER.pages.dev/api/ai/v1/'])
      assert.equal(check(ok).status,0,`accepted: ${JSON.stringify(ok)}`);
    for(const bad of ['https://evil.example/api/ai/v1','http://backlink-command-center.pages.dev/api/ai/v1','https://backlink-command-center.pages.dev.evil.example/api/ai/v1',
      'https://preview.backlink-command-center.pages.dev/api/ai/v1','https://user@backlink-command-center.pages.dev/api/ai/v1','https://backlink-command-center.pages.dev:8443/api/ai/v1',
      'https://evil.example/#backlink-command-center.pages.dev','backlink-command-center.pages.dev','not a url','"; touch pwned; "','$(touch pwned)']){
      const r=check(bad);assert.notEqual(r.status,0,`refused: ${bad}`);
      // One fixed line: the value itself is never echoed into the public log.
      assert.equal(r.stdout.trim(),'::error::The ai_endpoint input may only name https://backlink-command-center.pages.dev (or be left empty). This run does nothing.');
    }
    assert.equal(existsSync(join(dir,'pwned')),false,'no shell expansion of the input');
  }finally{rmSync(dir,{recursive:true,force:true})}
});

test('the send-window waker still sees the results: its freshness wait outlasts the cycle job plus the publish job',()=>{
  const wk=workflow('autopilot-waker.yml').jobs.wake;
  const wait=step(wk,'Wait for the cycle that was just started to publish its results').run;
  const n=Number(wait.match(/seq 1 (\d+)/)?.[1]),pause=Number(wait.match(/sleep (\d+)/)?.[1]);
  assert.ok(n>0&&pause>0);
  assert.match(wait,/git checkout -q FETCH_HEAD -- public\/data\/autopilot\.json/);assert.match(wait,/waker\.mjs fresh "\$AFTER"/);
  const need=(Number(AP['timeout-minutes'])+Number(PUB['timeout-minutes']))*60;
  assert.ok(n*pause>=need,`waits ${n*pause} s, the cycle and its publish job may take ${need} s`);
  // The file the waker reads is the one the publish job commits.
  assert.match(step(PUB,'Commit results (data only, no Pages rebuild)').run,/cp "\$R\/autopilot\.json" public\/data\/autopilot\.json/);
});

test('CC-10 / ACT-2: the crawl cache is restored from main\'s entries and saved by main only, even when the cycle fails or is cancelled',()=>{
  const restores=uses(AP,'actions/cache/restore@'),saves=uses(AP,'actions/cache/save@');
  assert.equal(uses(AP,'actions/cache@').length,0,'no combined restore-and-save step (its post-step saves only on success, on every branch)');
  assert.equal(restores.length,1);assert.equal(saves.length,1,'exactly one save step');
  const [r]=restores,[s]=saves;
  assert.equal(r.with.path,'.autopilot-cache');assert.equal(s.with.path,'.autopilot-cache');
  assert.match(r.with.key,/^autopilot-crawl-main-\$\{\{ github\.run_id \}\}/);assert.equal(s.with.key,r.with.key,'saved under the key it was restored for');
  const keys=String(r.with['restore-keys']).trim().split('\n').map(x=>x.trim());
  assert.equal(keys[0],'autopilot-crawl-main-','main\'s own entries first');
  // On main only, the entries from before the split (autopilot-crawl-<run id>) are the fallback; a branch never falls back to its own old cache.
  assert.equal(keys[1],"${{ github.ref == 'refs/heads/main' && 'autopilot-crawl-' || 'autopilot-crawl-main-' }}");
  assert.match(String(r.if),/steps\.due\.outputs\.due == 'true'/);
  const cond=String(s.if);
  for(const part of ['always()',"steps.due.outputs.due == 'true'","github.ref == 'refs/heads/main'","hashFiles('.autopilot-cache/crawl.json') != ''"])assert.ok(cond.includes(part),`save condition needs ${part}`);
  assert.equal(s['continue-on-error'],true,'a failed save never fails the cycle job (that would block publishing)');
  const at=step=>AP.steps.indexOf(step);
  assert.ok(at(r)<idx(AP,'Run Autopilot cycle')&&at(s)===idx(AP,'Run Autopilot cycle')+1,'restored before the cycle, saved right after it');
});

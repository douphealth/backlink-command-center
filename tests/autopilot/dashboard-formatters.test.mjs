// DASH-P2: the dashboard's formatters build their Intl formatters once, not on every call (hundreds of calls per render).
// The old implementations are the oracle: the output must be identical on every input, edge cases included.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=f=>readFileSync(new URL('../../public/'+f,import.meta.url),'utf8');
const NAMES={'app.js':['niceTime','n','money'],'autopilot-view.js':['shortDate','shortDay']};
const CONSTS=/^const (?:NICE_TIME|NUM|MONEY|SHORT_DATE|SHORT_DAY)=.*$/gm;
/** The formatter lines of a file, with the module-level formatters they use. */
function load(file){
  const s=src(file),lines=[...s.matchAll(CONSTS)].map(m=>m[0]);
  for(const k of NAMES[file]){const m=s.match(new RegExp(`^const ${k}=.*$`,'m'));assert.ok(m,`${file}: ${k}`);lines.push(m[0])}
  return {fns:new Function(`${lines.join('\n')}\nreturn {${NAMES[file].join(',')}};`)(),lines:NAMES[file].map(k=>s.match(new RegExp(`^const ${k}=.*$`,'m'))[0])};
}
const old={
  niceTime:t=>{if(!t)return 'Not recorded';let d=new Date(t);return Number.isNaN(d.getTime())?String(t):new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Athens'}).format(d)},
  n:x=>Number(x||0).toLocaleString('en-US'),
  money:n=>'$'+Number(n??0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4}),
  shortDate:d=>{const t=new Date(String(d)+'T12:00:00Z');return Number.isNaN(t.getTime())?String(d||''):t.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'})},
  shortDay:d=>{const t=new Date(String(d)+'T12:00:00Z');return Number.isNaN(t.getTime())?String(d||''):t.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'})},
};
const EDGE=[null,undefined,'','bad date','42',0,-0,NaN,1e21,2**53,-1234.5678,0.00004,12.3456789,'2026-03-29T00:30:00Z','2026-03-29T01:30:00Z','2026-10-25T00:30:00Z','2026-10-25T01:30:00Z',
  '2026-12-03T16:54:00Z','2026-12-03',1764780000000,'2024-02-29','2026-02-30','0000-01-01',Infinity,-Infinity,true,false,[],{}];
const stamps=Array.from({length:4000},(_,i)=>Date.UTC(2024,0,1)+i*7919e3);

test('cached formatters give exactly the old output',()=>{
  const fns={...load('app.js').fns,...load('autopilot-view.js').fns};
  for(const [k,f] of Object.entries(fns)){
    for(const x of EDGE)assert.equal(f(x),old[k](x),`${k}(${String(x)})`);
    for(const t of stamps){const iso=new Date(t).toISOString(),x=['shortDate','shortDay'].includes(k)?iso.slice(0,10):k==='niceTime'?iso:t/1000;
      assert.equal(f(x),old[k](x),`${k}(${x})`)}
  }
});

test('no formatter builds an Intl object or calls toLocale* per call',()=>{
  for(const file of Object.keys(NAMES))for(const line of load(file).lines){
    assert.doesNotMatch(line,/new Intl\.|toLocale(?:Date|Time)?String/,line.slice(0,60));
  }
});

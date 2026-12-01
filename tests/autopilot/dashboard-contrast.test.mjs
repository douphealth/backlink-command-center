// DASH-9: the text colours that failed WCAG AA (4.5:1) now pass, in light and dark mode. The stylesheet is read as text: the
// rules that set them are found and their colours measured against the backgrounds they sit on. (The full-page scan in both
// themes is a Playwright script kept with the change.)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const CSS=await readFile(new URL('../../public/styles.css',import.meta.url),'utf8');
const lum=hex=>{const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]};
const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+0.05)/(y+0.05)};
/** The value of a custom property in the block that starts with `head` (the last such block wins, as in the cascade). */
const token=(name,head)=>{let v=null;for(const m of CSS.matchAll(new RegExp(head.replace(/[[\]().:=-]/g,'\\$&')+'\\{([^}]*)\\}','g'))){const t=m[1].match(new RegExp(`--${name}:(#[0-9a-f]{6})`,'i'));if(t)v=t[1]}return v};
const LIGHT=':root',DARK=':root[data-theme=dark]';

test('--muted is declared once for light mode (the failing first value is gone), and passes on cards and the table background',()=>{
  const first=CSS.slice(0,CSS.indexOf('}',CSS.indexOf(':root{')));
  assert.doesNotMatch(first,/--muted:/,'the first :root no longer declares --muted');
  const muted=token('muted',LIGHT);assert.equal(muted,'#66727f');
  assert.ok(ratio(muted,'#ffffff')>=4.5);assert.ok(ratio(token('muted',DARK),token('card',DARK))>=4.5);
});

test('the nine failing colours pass in both themes',()=>{
  const rule=sel=>{const i=CSS.lastIndexOf(sel+'{');assert.ok(i>=0,sel);return CSS.slice(i,CSS.indexOf('}',i))};
  assert.match(rule('td small.ap-why,.ap-why,.muted,.ap-split-item.muted strong'),/color:var\(--muted\)/);
  assert.match(rule('.ap-delta.up'),/color:var\(--good\)/);
  for(const [t,bg] of [[token('good',LIGHT),'#ffffff'],[token('good',DARK),token('card',DARK)]])assert.ok(ratio(t,bg)>=4.5,`good ${t} on ${bg}`);
  const tagLight=CSS.match(/:root\{--tag-ink:(#[0-9a-f]{6})\}/)[1];
  assert.ok(ratio(tagLight,token('line2',LIGHT))>=4.5,'tag ink on the tag background');
  assert.ok(ratio(CSS.match(/:root\[data-theme=dark\]\{--tag-ink:(#[0-9a-f]{6})\}/)[1],token('line2',DARK))>=4.5);
  assert.ok(ratio(CSS.match(/\n\.ap-tab span\.warn\{color:(#[0-9a-f]{6})\}/)[1],'#fbe6e3')>=4.5,'tab badge (light)');
  assert.match(CSS,/:root\[data-theme=dark\] \.ap-tab span\.warn\{background:var\(--bad-bg\);color:var\(--bad\)\}/,'tab badge (dark)');
  assert.ok(ratio(token('bad',DARK),token('bad-bg',DARK))>=4.5);
  assert.match(rule('.ap-meter.warn .ap-meter-top strong'),/var\(--warn\)/);assert.ok(ratio(token('warn',DARK),token('card',DARK))>=4.5);assert.ok(ratio(token('warn',LIGHT),'#ffffff')>=4.5);
  assert.match(rule('.panel-link'),/var\(--brand\)/);assert.ok(ratio(token('brand',DARK),token('card',DARK))>=4.5);assert.ok(ratio(token('brand',LIGHT),'#ffffff')>=4.5);
  // The sidebar is dark in both themes.
  assert.ok(ratio(rule('.nav-count').match(/color:(#[0-9a-f]{6})/)[1],'#27313d')>=4.5,'sidebar counts');
  assert.ok(ratio(CSS.match(/\.sidebar-label,\.nav-group summary small\{color:(#[0-9a-f]{6})\}/)[1],'#101721')>=4.5,'sidebar labels');
});

// R2UX-4 (fix round 2): the muted Sending meter ("Drafts only", "Off") follows the theme: no hard-coded grey left on it.
test('R2UX-4: the muted meter value uses the theme\'s --muted, which passes AA on the dark card too',()=>{
  const decl=[...CSS.matchAll(/\.ap-meter\.muted \.ap-meter-top strong\{color:([^;}]+)\}/g)].map(m=>m[1]);
  assert.ok(decl.length>0);for(const v of decl)assert.equal(v,'var(--muted)',v);
  assert.ok(ratio(token('muted',DARK),token('card',DARK))>=4.5);assert.ok(ratio(token('muted',DARK),token('card2',DARK))>=4.5);
  assert.ok(ratio(token('muted',LIGHT),'#ffffff')>=4.5);
});

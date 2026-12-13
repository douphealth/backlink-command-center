import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../public/autopilot-view.js',import.meta.url),'utf8');
test('deferred panes mount exactly once and only when selected',()=>{
 const body=source.slice(source.indexOf('export function mountWorkspacePane'),source.indexOf('export const currentApTab')).replace('export function','function');const mount=Function(body+';return mountWorkspacePane')();let count=0;
 const factories=new Map([['recover',()=>{count++;return '<p>verified recovery</p>'}]]),el={dataset:{apPane:'recover',apDeferred:'1'},innerHTML:''};
 assert.equal(count,0);assert.equal(mount(el,factories),true);assert.equal(el.innerHTML,'<p>verified recovery</p>');assert.equal(mount(el,factories),false);assert.equal(count,1);
});
test('the actual browser opts into five primary workspaces; old context IDs survive',()=>{
 const app=readFileSync(new URL('../../public/app.js',import.meta.url),'utf8'),html=readFileSync(new URL('../../public/index.html',import.meta.url),'utf8');
 assert.match(app,/workspaces:true/);assert.deepEqual([...html.matchAll(/data-view="autopilot" data-tab="([a-z]+)"/g)].map(x=>x[1]),['overview','prospects','recover','sites','learning']);
 for(const pane of ['pages','index'])assert.ok(source.includes("pane('"+pane+"'"));
});

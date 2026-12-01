/**
 * A small YAML reader for the repository's own GitHub workflow files (tests only; no YAML package is installed).
 * It reads the subset those files use: block mappings and sequences, `key: |` / `key: >` block scalars, single- and
 * double-quoted scalars, flow sequences ([a, b]), booleans, numbers and full-line or trailing comments. Anything else
 * throws, so a workflow that drifts outside the subset fails the tests instead of being misread.
 */
import {readFileSync} from 'node:fs';

export function parseYaml(text){
  const L=String(text).replace(/\r\n/g,'\n').split('\n');
  if(L.some(l=>/^\s*\t/.test(l)))throw Error('yaml: tabs in indentation');
  const ind=s=>s.match(/^ */)[0].length;
  const blank=s=>!s.trim()||s.trim().startsWith('#');
  const skip=i=>{while(i<L.length&&blank(L[i]))i++;return i};
  const isItem=(s,n)=>/^-( |$)/.test(s.slice(n));
  const KEY=/^((?:[^\s:'"#-]|-(?! ))[^:]*?|'[^']*'|"[^"]*"):(?:[ ]+(.*))?$/;
  function scalar(s){
    s=s.trim();
    if(s.startsWith("'")){const m=s.match(/^'((?:[^']|'')*)'\s*(#.*)?$/);if(!m)throw Error('yaml: bad quoted scalar '+s);return m[1].replace(/''/g,"'")}
    if(s.startsWith('"')){const m=s.match(/^"((?:[^"\\]|\\.)*)"\s*(#.*)?$/);if(!m)throw Error('yaml: bad quoted scalar '+s);return JSON.parse(`"${m[1]}"`)}
    s=s.replace(/\s+#.*$/,'');
    if(s.startsWith('[')){if(!s.endsWith(']'))throw Error('yaml: bad flow sequence '+s);const inner=s.slice(1,-1).trim();return inner?inner.split(',').map(scalar):[]}
    if(s.startsWith('{'))throw Error('yaml: flow mappings are not supported: '+s);
    if(s==='true')return true;if(s==='false')return false;
    if(s===''||s==='null'||s==='~')return null;
    if(/^-?\d+(\.\d+)?$/.test(s))return Number(s);
    return s;
  }
  function block(i,n){
    i=skip(i);if(i>=L.length)return [null,i];
    return isItem(L[i],n)?seq(i,n):map(i,n);
  }
  function value(rest,i,n){
    const head=rest.replace(/\s+#.*$/,'').trim();
    if(/^[|>][-+]?$/.test(head)){
      const body=[];
      while(i<L.length&&(!L[i].trim()||ind(L[i])>n)){body.push(L[i]);i++}
      while(body.length&&!body.at(-1).trim())body.pop();
      const cut=body.length?Math.min(...body.filter(l=>l.trim()).map(ind)):0;
      let s=body.map(l=>l.slice(cut)).join('\n');
      if(head.startsWith('>'))s=s.replace(/([^\n])\n(?=[^\n])/g,'$1 ');
      return [head.endsWith('-')?s:s+'\n',i];
    }
    if(!head){
      const j=skip(i);if(j>=L.length)return [null,j];
      const m=ind(L[j]);
      if(m>n)return block(j,m);
      if(m===n&&isItem(L[j],n))return seq(j,n);
      return [null,i];
    }
    return [scalar(rest),i];
  }
  function map(i,n){
    const out={};
    for(i=skip(i);i<L.length&&ind(L[i])===n&&!isItem(L[i],n);i=skip(i)){
      const m=L[i].slice(n).match(KEY);
      if(!m)throw Error(`yaml: cannot read line ${i+1}: ${L[i]}`);
      const key=String(scalar(m[1]));
      if(Object.hasOwn(out,key))throw Error(`yaml: duplicate key ${key} on line ${i+1}`);
      let v;[v,i]=value(m[2]||'',i+1,n);out[key]=v;
    }
    if(i<L.length&&ind(L[i])>n)throw Error(`yaml: unexpected indentation on line ${i+1}: ${L[i]}`);
    return [out,i];
  }
  function seq(i,n){
    const out=[];
    for(i=skip(i);i<L.length&&ind(L[i])===n&&isItem(L[i],n);i=skip(i)){
      const rest=L[i].slice(n+2);
      if(!rest.trim()){const j=skip(i+1);let v;[v,i]=block(j,ind(L[j]||''));out.push(v);continue}
      if(KEY.test(rest)){L[i]=' '.repeat(n+2)+rest;let v;[v,i]=map(i,n+2);out.push(v);continue}
      out.push(scalar(rest));i++;
    }
    return [out,i];
  }
  const [doc,end]=block(0,0);
  if(skip(end)<L.length)throw Error(`yaml: cannot read line ${skip(end)+1}: ${L[skip(end)]}`);
  return doc;
}

/** A workflow file of this repository, parsed. */
export const workflow=name=>parseYaml(readFileSync(new URL(`../../.github/workflows/${name}`,import.meta.url),'utf8'));
/** The step of a job with this name (exactly one must exist). */
export function step(job,name){
  const found=(job?.steps||[]).filter(s=>s?.name===name);
  if(found.length!==1)throw Error(`expected one step named "${name}", found ${found.length}`);
  return found[0];
}

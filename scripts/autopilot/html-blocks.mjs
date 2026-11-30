/**
 * Linear-time HTML block scanning for publisher-controlled pages and replies.
 *
 * The lazy regexes these replace (`<!--[\s\S]*?-->`, `<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>`) retry from every opener that
 * has no closer and rescan to the end of the page each time: 500 KB of `<!--x` took 86 s, synchronously, where no deadline can
 * stop it. Here every opener, every '>' and every closer is found once, left to right, so a page costs O(length) whatever it
 * holds. The result is the same as the regex's for well-formed and for unclosed markup: a block runs from its opener to the
 * first matching closer after the opener's '>', and an opener without a closer is left where it is (the scan moves on).
 */
const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

/** Each closed comment `<!-- … -->` replaced by `repl` (an unclosed one is left as it is, as the regex did). */
export function stripComments(html,repl=' '){
  const src=String(html??'');let out='',at=0;
  for(;;){
    const o=src.indexOf('<!--',at);if(o<0)break;
    const c=src.indexOf('-->',o+4);if(c<0)break; // no closer after this one, so none after any later opener either
    out+=src.slice(at,o)+repl;at=c+3;
  }
  return at?out+src.slice(at):src;
}

/**
 * The blocks `<name …>…</name>` of `html`, in order, never overlapping: what `matchAll(/<(names)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)`
 * returns, in linear time. Options:
 *  - names: tag names (case-insensitive), or null for any tag;
 *  - attr: a global RegExp the opener's attributes (the text between the name and the first '>') must contain;
 *  - ws: a closer may have whitespace before its '>' (`</div >`); false: only `</div>`;
 *  - after: 'gt' (the content starts after the opener's '>', the default) or 'name' (right after the tag name, as in
 *    `<(script)\b[\s\S]*?<\/\1>`);
 *  - pair: the closer must have the opener's name (default); false: any of `names` closes it (`<h[23]>…</h[23]>`).
 * Each block: {start, end, name, tag (the opener, '<' to '>'), attrs (between the name and '>'), inner, innerStart}.
 */
export function blocks(html,{names=null,attr=null,ws=true,after='gt',pair=true,limit=Infinity}={}){
  const src=String(html??''),set=names?new Set(names.map(x=>String(x).toLowerCase())):null,out=[];
  if(set&&!set.size)return out;
  const closers=new Map();
  for(const m of src.matchAll(/<\/([a-z][a-z0-9]*)(\s*)>/gi)){
    const n=m[1].toLowerCase();if(set&&!set.has(n)||!ws&&m[2])continue;
    const k=pair?n:'*';let list=closers.get(k);if(!list)closers.set(k,list=[]);list.push([m.index,m.index+m[0].length]);
  }
  if(!closers.size)return out;
  const ptr=new Map(),open=set?new RegExp(`<(${[...set].map(esc).join('|')})(?![a-z0-9_])`,'gi'):/<([a-z][a-z0-9]*)(?![a-z0-9_])/gi;
  // The first '>' at or after the scan point, and (for `attr`) where the last attribute match before it starts: openers that
  // share one '>' (`<a <a <a … >`) share one search, so neither is repeated per opener.
  let gt=-1,tested=-1,lastHit=-1;
  for(let m;(m=open.exec(src));){
    const o=m.index,ne=o+m[0].length,name=m[1].toLowerCase();
    if(gt<ne){gt=src.indexOf('>',ne);if(gt<0)break}
    if(attr){
      if(tested!==gt){tested=gt;lastHit=-1;attr.lastIndex=0;for(const a of src.slice(ne,gt).matchAll(attr))lastHit=ne+a.index}
      if(lastHit<ne)continue;
    }
    const from=after==='name'?ne:gt+1,k=pair?name:'*',list=closers.get(k);if(!list)continue;
    let i=ptr.get(k)||0;while(i<list.length&&list[i][0]<from)i++;ptr.set(k,i);
    if(i>=list.length)continue; // no closer: left as it is, and the scan moves on
    const [cs,ce]=list[i],tagEnd=Math.min(gt+1,cs),innerStart=after==='name'?ne:gt+1;
    out.push({start:o,end:ce,name,tag:src.slice(o,tagEnd),attrs:src.slice(ne,Math.max(ne,tagEnd-1)),inner:src.slice(innerStart,cs),innerStart});
    if(out.length>=limit)break;
    open.lastIndex=ce;
  }
  return out;
}
/** The first block (see blocks), or null. */
export const firstBlock=(html,opts={})=>blocks(html,{...opts,limit:1})[0]||null;
/** `html` with each block (see blocks) replaced by `repl`: a string, or a function of the block. */
export function replaceBlocks(html,opts,repl=' '){
  const src=String(html??''),list=blocks(src,opts);if(!list.length)return src;
  let out='',at=0;
  for(const b of list){out+=src.slice(at,b.start)+(typeof repl==='function'?repl(b):repl);at=b.end}
  return out+src.slice(at);
}
/** The opening tags `<name …>` of `html` (what `matchAll(/<(names)\b[^>]*>/gi)` returns), in linear time. */
export function openTags(html,names){
  const src=String(html??''),out=[],open=new RegExp(`<(?:${names.map(esc).join('|')})(?![a-z0-9_])`,'gi');
  for(let m;(m=open.exec(src));){const gt=src.indexOf('>',m.index+m[0].length);if(gt<0)break;out.push(src.slice(m.index,gt+1));open.lastIndex=gt+1}
  return out;
}
/** `html` with each opening tag `<name …>` replaced by `repl` (`replace(/<(names)\b[^>]*>/gi, repl)`), in linear time. */
export function replaceTags(html,names,repl=' '){
  const src=String(html??''),open=new RegExp(`<(?:${names.map(esc).join('|')})(?![a-z0-9_])`,'gi');let out='',at=0;
  for(let m;(m=open.exec(src));){const gt=src.indexOf('>',m.index+m[0].length);if(gt<0)break;out+=src.slice(at,m.index)+repl;at=gt+1;open.lastIndex=gt+1}
  return at?out+src.slice(at):src;
}

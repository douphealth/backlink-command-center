// Review 4, R4S-4: publisher HTML (pages found by Hacker News and the deep-dive, contact pages read by the send gate, reply
// bodies) is parsed synchronously, so no deadline can stop a slow parse. Every parser is linear time on hostile markup: 500 KB
// of unclosed comments, scripts, hidden elements, links, forms or bare '<' costs milliseconds, not the cycle. The linear
// helpers return what the lazy regexes they replace returned on real markup, closed or not.
import test from 'node:test';
import assert from 'node:assert/strict';
import {stripComments,blocks,firstBlock,replaceBlocks,openTags,replaceTags} from '../../scripts/autopilot/html-blocks.mjs';
import * as U from '../../scripts/autopilot/util.mjs';
import * as P from '../../scripts/autopilot/recipient-policy.mjs';
import * as Q from '../../scripts/autopilot/prospect.mjs';
import * as F from '../../scripts/autopilot/forms.mjs';
import * as B from '../../scripts/autopilot/broken.mjs';
import {decodeReplyBody} from '../../scripts/autopilot/mail.mjs';

const N=500_000,rep=s=>s.repeat(Math.ceil(N/s.length)).slice(0,N);
const HOSTILE={comment:rep('<!--x'),script:rep('<script>'),style:rep('<style>'),hidden:rep('<div hidden>'),commentDiv:rep('<div class="comment">'),
  link:rep('<a href="https://x.example/p">'),linkNoGt:rep('<a href=x '),lt:rep('<a'),form:rep('<form>'),main:rep('<main>'),h2:rep('<h2>'),nav:rep('<nav>'),
  meta:rep('<meta name=x '),letters:rep('abcdefghij'),atRun:'a@'+rep('a.b'),ldJson:rep('<script type="application/ld+json">'),cfEmail:rep('<span data-cfemail="ab12cd">'),
  mailto:rep('<a href="mailto:x@pub.example">'),svg:rep('<svg>'),blockquote:rep('<blockquote>'),br:rep('<br'),textarea:rep('<form><textarea>'),
  displayNone:rep('<p style="display:none">'),spaces:'<div class="'+' '.repeat(N),whitespace:rep(' \t\n'),atWords:rep(' [at'),idComment:rep('<div id="comment ')};
const PARSERS={
  mainText:h=>U.mainText(h),links:h=>U.links(h,'https://pub.example/'),jsonLd:h=>U.jsonLd(h),tagText:h=>U.tagText(h,'title'),metaContent:h=>U.metaContent(h,'og:site_name'),
  extractEmails:h=>U.extractEmails(h),stripTags:h=>U.stripTags(h),cleanPublisherHtml:h=>P.cleanPublisherHtml(h),structuredEmails:h=>P.structuredEmails(h,'pub.example'),
  extractEditorialCandidates:h=>P.extractEditorialCandidates(h,'https://pub.example/x',{domain:'pub.example',source:'contact'}),siteKind:h=>Q.siteKind(h),contactForm:h=>Q.contactForm(h),
  listShape:h=>Q.listShape(h,'https://pub.example/x','Best tools'),fitExcerpt:h=>Q.fitExcerpt(h,'Tools',['tools']),
  qualifyPage:h=>Q.qualifyPage('https://pub.example/x',h,{asset:{url:'https://plantastichaven.com/a/',title:'Snake plant care',terms:['snake','plant']},site:{domain:'plantastichaven.com',topic:'houseplants',competitors:[]},ourDomains:['plantastichaven.com']}),
  formPageVerdict:h=>F.formPageVerdict(h,'https://pub.example/contact/'),contentHtml:h=>B.contentHtml(h),outboundCandidates:h=>B.outboundCandidates(h,'https://pub.example/x'),
  replyBody:h=>decodeReplyBody(h,'','text/html'),
};

test('R4S-4: every publisher-HTML parser is linear on 500 KB of unclosed or hostile markup',()=>{
  const slow=[];
  for(const [kind,html] of Object.entries(HOSTILE))for(const [name,fn] of Object.entries(PARSERS)){
    const t=performance.now();fn(html);const ms=performance.now()-t;if(ms>400)slow.push(`${name} on ${kind}: ${Math.round(ms)} ms`);
  }
  assert.deepEqual(slow,[],'each one was seconds to minutes before (qualifyPage took 86 s on 500 KB of "<!--x")');
});

test('R4S-4: growth is linear, not quadratic (time for 4x the input stays near 4x)',()=>{
  const time=(fn,h)=>{let best=Infinity;for(let i=0;i<3;i++){const t=performance.now();fn(h);best=Math.min(best,performance.now()-t)}return best};
  for(const [kind,unit] of [['comment','<!--x'],['hidden','<div hidden>'],['lt','<a']]){
    const small=unit.repeat(25000),big=unit.repeat(100000);
    const a=Math.max(1,time(PARSERS.extractEditorialCandidates,small)),b=time(PARSERS.extractEditorialCandidates,big);
    assert.ok(b<a*12+20,`${kind}: ${a.toFixed(1)} ms → ${b.toFixed(1)} ms`);
  }
});

// The regexes the helpers replace, as reference implementations (run only on small inputs here).
const REF={
  comments:h=>h.replace(/<!--[\s\S]*?-->/g,' '),
  scripts:h=>h.replace(/<(script|style|noscript|template|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' '),
  commentSections:h=>h.replace(/<(section|div|li)\b[^>]*(?:id|class)=["'][^"']*(?:comment|reviews|testimonial)[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi,' '),
  hidden:h=>h.replace(/<([a-z][a-z0-9]*)\b[^>]*(?:\shidden\b|aria-hidden=["']true["']|display\s*:\s*none)[^>]*>[\s\S]*?<\/\1\s*>/gi,' '),
  nameScripts:h=>h.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi,' '),
  main:h=>h.match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2]??null,
  anchors:h=>[...h.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map(m=>[m[1],m[2]]),
  forms:h=>[...h.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form\s*>/gi)].map(m=>[m[1],m[2]]),
  heads:h=>[...h.matchAll(/<h[23]\b[^>]*>([\s\S]*?)<\/h[23]\s*>/gi)].map(m=>m[1]),
  metas:h=>[...h.matchAll(/<meta\b[^>]*>/gi)].map(m=>m[0]),
  tags:h=>h.replace(/<[^>]+>/g,' '),
  brs:h=>h.replace(/<br\b[^>]*>/gi,'\n'),
};
const SAMPLES=[
  '<html><head><title>Plant care</title><meta name="description" content="x"><meta property="og:site_name" content="Leafy"></head><body><!-- nav --><nav><a href="/">Home</a></nav><main><h2>1. Tools</h2><p>Text <a href="https://a.example/x" rel="nofollow">A tool</a></p><h3>2. More</h3></main><footer>f</footer></body></html>',
  '<div class="comments"><p>a@b.example</p></div><div class="post"><p>ed@pub.example</p></div><li id="review-3">r</li >',
  '<SCRIPT type="text/javascript">var a="</div>";</SCRIPT ><style>p{}</style><noscript>n</noscript><template><p>t</p></template><form action="/x"><textarea></textarea></form >',
  '<span hidden>h@pub.example</span><p aria-hidden="true">x</p><div style="display: none">y</div><img hidden src=x><input hidden><p>visible</p>',
  '<!-- a --><!-- b <!-- c --> d --><!-- unclosed <p>x</p>',
  '<script>unclosed <p>still here</p><style>p{}</style>',
  '<a href="/a">one<a href="/b">two</a> <a href=/c>three</A> <a>four</a > <a href="/d">five',
  '<div class="x"<div class="comment">c</div></div><div id=comment>no quotes</div>',
  '<main>short</main><article>'+'long text '.repeat(100)+'</article><main>second</main>',
  '<h2>a</h3><h3>b</h2><h2 class="x">c</h2 ><h2>unclosed',
  '<form><input name="budget"><textarea></textarea></form><form class="comment-form"><textarea></textarea></form><form>unclosed',
  '<meta name=a <meta content=b><meta>',
  'a <b> c <> d < e <<f> g <h',
  'line<br>two<BR/>three<br class="x" >four<br',
  '<svg/><p>between</p></svg><svg><path d="</svg"/></svg>',
];

test('R4S-4: the linear helpers give what the lazy regexes gave, on closed, nested and unclosed markup',()=>{
  for(const h of SAMPLES){
    assert.equal(stripComments(h),REF.comments(h),h);
    assert.equal(replaceBlocks(h,{names:['script','style','noscript','template','form']}),REF.scripts(h),h);
    assert.equal(replaceBlocks(h,{names:['section','div','li'],attr:/(?:id|class)=["'][^"']*(?:comment|reviews|testimonial)[^"']*["']/gi}),REF.commentSections(h),h);
    assert.equal(replaceBlocks(h,{attr:/\shidden\b|aria-hidden=["']true["']|display\s*:\s*none/gi}),REF.hidden(h),h);
    assert.equal(replaceBlocks(h,{names:['script','style','noscript','svg','template'],after:'name',ws:false}),REF.nameScripts(h),h);
    assert.equal(firstBlock(h,{names:['main','article'],ws:false})?.inner??null,REF.main(h),h);
    assert.deepEqual(blocks(h,{names:['a'],ws:false}).map(b=>[b.attrs,b.inner]),REF.anchors(h),h);
    assert.deepEqual(blocks(h,{names:['form']}).map(b=>[b.attrs,b.inner]),REF.forms(h),h);
    assert.deepEqual(blocks(h,{names:['h2','h3'],pair:false}).map(b=>b.inner),REF.heads(h),h);
    assert.deepEqual(openTags(h,['meta']),REF.metas(h),h);
    assert.equal(U.dropTags(h),REF.tags(h),h);
    assert.equal(replaceTags(h,['br'],'\n'),REF.brs(h),h);
  }
});

test('R4S-4: what the parsers read from a real page is unchanged',()=>{
  const page=`<html><head><title>Best houseplant tools | Leafy</title><meta property="og:site_name" content="Leafy"><script type="application/ld+json">{"@type":"Organization","url":"https://pub.example/","email":"editor@pub.example"}</script></head>
    <body><header><a href="/">Leafy</a></header><main><h1>Best houseplant tools</h1>${'<p>Watering plants well takes care and a good routine for every plant in the house. </p>'.repeat(12)}
    <p>Write to <a href="mailto:editor@pub.example">editor@pub.example</a> with suggestions for this resource page.</p><a href="https://tools.example/water">Watering calculator</a>
    <div class="comments"><p>Commenter: spam@pub.example</p></div><span style="display:none">hidden@pub.example</span><!-- old@pub.example --></main><footer><a href="/privacy">Privacy</a></footer></body></html>`;
  assert.deepEqual(U.tagText(page,'title'),['Best houseplant tools | Leafy']);assert.equal(U.metaContent(page,'og:site_name'),'Leafy');
  assert.equal(U.jsonLd(page)[0].email,'editor@pub.example');
  assert.deepEqual(U.links(page,'https://pub.example/x').map(l=>l.url),['https://pub.example','https://tools.example/water','https://pub.example/privacy']);
  assert.match(U.mainText(page),/^Best houseplant tools Watering plants well/);assert.doesNotMatch(U.mainText(page),/Privacy/);
  const clean=P.cleanPublisherHtml(page);
  for(const gone of ['spam@pub.example','hidden@pub.example','old@pub.example','application/ld+json'])assert.ok(!clean.includes(gone),gone);
  const c=P.extractEditorialCandidates(page,'https://pub.example/contact/',{domain:'pub.example',source:'contact'});
  assert.deepEqual(c.map(x=>[x.email,x.method]),[['editor@pub.example','mailto']]);
  assert.deepEqual(P.structuredEmails(page,'pub.example').map(x=>x.email),['editor@pub.example']);
  // Addresses in text: a local part is read from the start of its run and at most 64 characters long.
  assert.deepEqual(P.extractEditorialCandidates('<p>Pitch your idea to the editor at editor@pub.example please.</p>','https://pub.example/contact/',{domain:'pub.example',source:'contact'}).map(x=>x.email),['editor@pub.example']);
  assert.deepEqual(P.extractEditorialCandidates(`<p>Pitch the editor: ${'x'.repeat(70)}editor@pub.example</p>`,'https://pub.example/contact/',{domain:'pub.example',source:'contact'}),[],'never a truncated address');
  assert.equal(decodeReplyBody('<div>Thanks!<br>We added it.</div><blockquote>On Monday you wrote: pitch</blockquote><script>x()</script>','','text/html'),'Thanks!\nWe added it.');
});

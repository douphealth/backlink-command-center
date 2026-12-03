// v8 verified page context for pitches: the author we greet is a person (AIP-5), and the section we name is one of the
// article's own (AIP-4). Pure HTML fixtures; nothing is fetched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifyPage} from '../../scripts/autopilot/prospect.mjs';
import {templatePitch} from '../../scripts/autopilot/pitch.mjs';

const site={domain:'g.com',topic:'running shoes'};
const para='Running shoes matter for beginners who start training. '.repeat(40);
const page=(ld,head='')=>`<html><head><title>Resources for New Runners</title>${head}${ld?`<script type="application/ld+json">${JSON.stringify(ld)}</script>`:''}</head><body><article><h1>Resources</h1><h2>Choosing running shoes</h2><p>${para}</p><p><a href="https://a.com/x">A</a> <a href="https://b.org/y">B</a> <a href="https://c.net/z">C</a></p></article></body></html>`;
const qualify=html=>qualifyPage('https://pub.example/r/',html,{asset:{title:'Running Shoe Guide'},site,ourDomains:['g.com']});
const greeting=q=>templatePitch({id:'a',title:q.title,author:q.author,fit_section:q.fit_section},{url:'https://g.com/x/',title:'Running Shoe Guide',description:''},{senderName:'A',site}).body.split('\n')[0];

test('AIP-5: only a person is the author: organisations, the site\'s own name and honorifics never become a greeting',()=>{
  const cases=[
    [{'@type':'Article',author:{'@type':'Organization',name:'Runner Weekly'}},'',null,'Hi there,'],
    [{'@type':'Article',author:[{'@type':'Organization',name:'Fit Media Group'}]},'',null,'Hi there,'],
    [{'@type':'Article',author:{'@type':'Person',name:'Jane Doe'}},'','Jane Doe','Hi Jane,'],
    [{'@type':'Article',author:{'@type':'Person',name:'Dr. Jane Doe'}},'','Dr. Jane Doe','Hi Jane,'],
    // An organisation listed first does not hide the person after it; an untyped author is read as a name.
    [{'@type':'Article',author:[{'@type':'Organization',name:'Fit Media Group'},{'@type':['Person'],name:'Sam Lee'}]},'','Sam Lee','Hi Sam,'],
    [{'@type':'Article',author:'Maria Lopez'},'','Maria Lopez','Hi Maria,'],
    // The site's own name (og:site_name or the JSON-LD publisher) typed as a Person is still not a person.
    [{'@type':'Article',author:{'@type':'Person',name:'Trail Notes'}},'<meta property="og:site_name" content="Trail Notes">',null,'Hi there,'],
    [{'@type':'Article',author:{'@type':'Person',name:'Pace Lab'},publisher:{'@type':'Organization',name:'Pace Lab'}},'',null,'Hi there,'],
    [{'@type':'Article',author:{'@type':'Person',name:'admin'}},'',null,'Hi there,'],
  ];
  let wrong=0;
  for(const [ld,head,author,hi] of cases){const q=qualify(page(ld,head));
    assert.equal(q.author,author,JSON.stringify(ld));assert.equal(greeting(q),hi,JSON.stringify(ld));if(greeting(q)!==hi)wrong++}
  assert.equal(wrong,0);
});

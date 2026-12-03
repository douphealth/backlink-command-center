import test from 'node:test';
import assert from 'node:assert/strict';
import {formTemplate} from '../../scripts/autopilot/forms.mjs';

// v8 AIP-5 (forms part): a contact-form message greets a person by first name, never a publication or a title.
const asset={url:'https://ours.example/tool',title:'Running pace calculator',type:'interactive_tool',interactive:true};
const site={domain:'ours.example'};
const msg=author=>formTemplate({author,title:'Best running tools',url:'https://pub.example/a'},asset,site,{senderName:'Alex',from:'alex@ours.example'}).body;
test('forms greet: organisation bylines and honorifics are not greeted as first names',()=>{
  assert.doesNotMatch(msg('Runner Weekly'),/\bHi Runner\b/);
  assert.doesNotMatch(msg('Fit Media Group'),/\bHi Fit\b/);
  assert.match(msg('Dr. Jane Doe'),/\bHi Jane\b/);
  assert.match(msg('Jane Doe'),/\bHi Jane\b/);
});

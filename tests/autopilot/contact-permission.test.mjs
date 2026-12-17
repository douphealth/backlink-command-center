import test from 'node:test';
import assert from 'node:assert/strict';
import {contactScope,permissionValid,setContactPermission,stampPermissionScopes,permissionCounts} from '../../scripts/autopilot/contact-permission.mjs';
import {applyOwnerActions,ownerActionToken} from '../../scripts/autopilot/owner-actions.mjs';
import {RecipientVerifier} from '../../scripts/autopilot/recipient-policy.mjs';
const now=Date.now(),KEY='test-only-long-key',p=()=>({id:'p1',domain:'publisher.example',site:'owned.example',page_url:'https://publisher.example/article',email:'editor@publisher.example',email_source:'https://publisher.example/contact',asset_url:'https://owned.example/tool',status:'ready'});
test('permission is exact, private, expires, and cannot be replayed after revocation',()=>{
 const x=p(),state={prospects:{p1:x}};stampPermissionScopes(state);const scope=x.permission_scope;
 assert.ok(scope);assert.equal(permissionValid(x,{now}),false);
 const a={t:ownerActionToken(KEY,scope),a:'permit_contact',at:new Date(now).toISOString()};assert.equal(applyOwnerActions(state,[a],{key:KEY,now:()=>new Date(now)}).applied,1);assert.equal(permissionValid(x,{now}),true);
 assert.equal(permissionCounts(state,{now}).approved,1);assert.equal(permissionValid({...x,asset_url:'https://owned.example/other'},{now}),false);
 assert.equal(permissionValid(x,{now:now+31*864e5}),false);assert.equal(permissionValid(x,{now,email:'other@publisher.example'}),false);
 const revoke={...a,a:'revoke_contact',at:new Date(now+1000).toISOString()};assert.equal(applyOwnerActions(state,[revoke],{key:KEY,now:()=>new Date(now+1000)}).applied,1);
 assert.equal(permissionValid(x,{now:now+1000}),false);assert.equal(applyOwnerActions(state,[a],{key:KEY,now:()=>new Date(now+2000)}).rejected,1);
 x.email='new@publisher.example';assert.equal(applyOwnerActions(state,[a],{key:KEY,now:()=>new Date(now+2000)}).rejected_by.permission_scope_stale,1);
});
test('permission gate refuses a send or follow-up before network access or credit use',async()=>{
 const x=p(),state={prospects:{p1:x}};let calls=0;
 const v=new RecipientVerifier({state,requirePermission:true,now:()=>now,fetchPage:async()=>{calls++;throw Error('unexpected network')},env:{}});
 for(const options of [{},{followup:true},{prescreen:true}]){const r=await v.verify(x,options);assert.equal(r.reason,'recipient_permission_required')}
 assert.equal(calls,0);
});

test('CONTACT_PERMISSION: strict needs a recorded permission per recipient; unset or anything else uses the editorial checks',async()=>{
  const {contactPermissionMode}=await import('../../scripts/autopilot/contact-permission.mjs');
  const {gmailTransport}=await import('../../scripts/autopilot/outreach.mjs');
  assert.equal(contactPermissionMode({}),'editorial');assert.equal(contactPermissionMode({CONTACT_PERMISSION:' Strict '}),'strict');assert.equal(contactPermissionMode({CONTACT_PERMISSION:'off'}),'editorial');
  const base={GMAIL_ADDRESS:'me@example.com',GMAIL_APP_PASSWORD:'x'};
  assert.equal(gmailTransport(base).requiresDocumentedPermission,false);
  assert.equal(gmailTransport({...base,CONTACT_PERMISSION:'strict'}).requiresDocumentedPermission,true);
  // Either way the SMTP boundary still refuses an address no recipient check authorized this cycle.
  const proof={email:'ed@pub.example',publisher_domain:'pub.example',evidence:{source:'https://pub.example/contact'},verification:{status:'deliverable',email:'ed@pub.example',provider:'verifalia',at:new Date().toISOString()}};
  await assert.rejects(gmailTransport(base).send({to:'ed@pub.example',raw:'x',recipientProof:proof}),/SMTP blocked/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {authorProfiles,findContact} from '../../scripts/autopilot/prospect.mjs';
import {portfolioOrder,creditOrder} from '../../scripts/autopilot/outreach.mjs';
import {angleEvidence,siteWeights} from '../../scripts/autopilot/learn.mjs';

test('first-party author hints are bounded, deduplicated and screened normally',async()=>{
  const html='<a href="https://other.org/f" rel="author">Other</a><a href="/contributors/alice" rel="me author">A</a>'+
    '<script type="application/ld+json">{"author":{"url":"/bio/alice"}}</script><a href="/about/alice">Alice Miles</a><a href="/staff/extra">Z</a>';
  const page='https://publisher.com/story',calls=[];
  assert.deepEqual(authorProfiles(html,page,'Alice Miles'),['https://publisher.com/contributors/alice','https://publisher.com/bio/alice','https://publisher.com/about/alice']);
  const c=await findContact(page,html,{author:'Alice Miles',fetchImpl:async url=>{
    calls.push(url);return new Response(url.includes('/contributors/')?'<p>Author Alice Miles, editorial inquiries alice.miles@publisher.com</p>':'<p>Blog</p>',{headers:{'content-type':'text/html'}});
  }});
  assert.equal(c.email,'alice.miles@publisher.com');assert.ok(calls.length<=3);
});
test('verification pass bands outrank score, weighted sites share ties, no site is discarded',()=>{
  const shop='buyonce.site',core='plantastichaven.com';
  const items=[shop,core,shop,core,core,core].map(site=>({site}));
  assert.deepEqual(portfolioOrder(items,()=>50).map(x=>x.site),[core,shop,core,core,shop,core]);
  const weight=siteWeights({'https://buyonce.site/x':{source:'gsc',impressions:500},'https://plantastichaven.com/x':{source:'gsc',impressions:50}});
  assert.ok(weight(shop)>weight(core));
  const order=creditOrder([{site:core,mx_class:'low',v:99},{site:shop,mx_class:'high',v:25}],
    {verify_stats:{low:{n:20,valid:2},high:{n:20,valid:18}}},x=>x.v,Date.now());
  assert.equal(order[0].site,shop);
});
test('21-day publisher cohorts exclude drafts, follow-ups, late responses and immature contacts',()=>{
  const now=Date.parse('2026-12-14T12:00Z'),ago=d=>new Date(now-d*864e5).toISOString();
  const prospects={},add=(id,kind,positive=false,days=30,mode='send')=>{
    prospects[id]={kind,domain:id+'.org',history:[{type:'initial',at:ago(days),mode},
      {type:'followup',at:ago(22)}, {type:'reply',at:ago(1)},...(positive?[{type:'reply',sentiment:'positive',at:ago(25)}]:[])]};
  };
  for(let i=0;i<20;i++){add('r'+i,'resource');if(i<19)add('l'+i,'linkgap',i<3)}
  add('draft','resource',true,31,'draft');add('young','linkgap',true,7);
  assert.ok(angleEvidence({prospects},now).rows.every(x=>x.weight===1));
  add('l19','linkgap');prospects.repeat=prospects.r1;
  const {rows}=angleEvidence({prospects},now);
  assert.deepEqual(rows.map(r=>[r.matured,r.replied,r.weight]),[[20,0,.95],[20,3,1.05]]);
  assert.ok(!JSON.stringify(rows).includes('.org'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {gmailTransport} from '../../scripts/autopilot/outreach.mjs';

const BS=String.fromCharCode(92);
class FakeImap extends EventEmitter{
  constructor(log){super();this.log=log;this.pending=null;setImmediate(()=>this.emit('data','* OK Gimap ready\r\n'))}
  setEncoding(){}
  write(s){
    if(this.pending){const tag=this.pending;this.pending=null;this.log.push('literal');return setImmediate(()=>this.emit('data',`${tag} OK [APPENDUID 1 2] (Success)\r\n`))}
    const [tag,cmd]=s.trim().split(' ');this.log.push(cmd);let out='';
    if(cmd==='LOGIN')out=`${tag} OK logged in\r\n`;
    else if(cmd==='LIST')out=`* LIST (${BS}Drafts ${BS}HasNoChildren) "/" "[Gmail]/Drafts"\r\n${tag} OK done\r\n`;
    else if(cmd==='APPEND'){this.pending=tag;out='+ go ahead\r\n'}
    else if(cmd==='LOGOUT')out=`* BYE\r\n${tag} OK bye\r\n`;
    setImmediate(()=>this.emit('data',out));
  }
  end(){}destroy(){this.destroyed=true}
}

test('a mailbox connection that timed out while idle is replaced, so Gmail Drafts saves still work (2026-11-28 live cycle)',async()=>{
  const log=[],socks=[];
  const t=gmailTransport({GMAIL_ADDRESS:'me@example.com',GMAIL_APP_PASSWORD:'abcd efgh'},{connect:()=>{const s=new FakeImap(log);socks.push(s);return s}});
  assert.equal(await t.draft('From: a\r\n\r\nfirst'),'[Gmail]/Drafts');
  assert.equal(socks.length,1);
  socks[0].emit('timeout'); // 30 s idle: the TLS socket times out and is destroyed
  assert.equal(await t.draft('From: a\r\n\r\nsecond'),'[Gmail]/Drafts','the second save opens a fresh connection instead of failing');
  assert.equal(socks.length,2);assert.equal(log.filter(x=>x==='literal').length,2);
  await t.close();
});

test('an AI reply answer that left out our page gets its address; several-page answers are left to the checks',async()=>{
  const {tidyAnswer}=await import('../../scripts/autopilot/replies.mjs');
  assert.equal(tidyAnswer('Hi Sam,\n\nThanks for adding it. The page covers the full method.\n\nBest,\nAlex','https://gearuptofit.com/tools/x/'),'Thanks for adding it. The page covers the full method.\n\nhttps://gearuptofit.com/tools/x/');
  assert.equal(tidyAnswer('See https://gearuptofit.com/tools/x/ for details.','https://gearuptofit.com/tools/x/'),'See https://gearuptofit.com/tools/x/ for details.');
  assert.equal(tidyAnswer('Thanks, no links here.',['https://a.example/x','https://b.example/y']),'Thanks, no links here.');
});

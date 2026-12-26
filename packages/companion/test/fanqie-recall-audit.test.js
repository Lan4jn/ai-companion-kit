import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {register} from 'node:module';
import {handleTurn} from '../src/index.js';
import {OneBot, isTrustedMemoryMessage} from '../src/transport-onebot.js';
import {saveFanqieMemory} from '../src/fanqie-session.js';

register('./memory-brain-fake-ws-loader.js', import.meta.url);

test('主人自然询问书名可召回有原文依据的阅读，跨会话混批和无正文摘要不能泄漏', async t => {
 const dir=await fs.mkdtemp(path.join(process.env.TMPDIR,'fanqie-recall-audit-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await saveFanqieMemory(dir,{bookTitle:'星海旅途',source:'番茄小说屏幕OCR（可能存在识别错误）',text:'营地里的人望着夜空',fingerprint:'fixture',progress:{chapter:'第一章',page:1,total:3},summary:'营地里的人望着夜空',keywords:['营地']});
 await saveFanqieMemory(dir,{bookTitle:'星海旅途',source:'OCR',fingerprint:'summary-only',summary:'秘密摘要没有正文',keywords:['营地']});
 const prompts=[]; const deps={brain:{reply:async p=>{prompts.push(p);return {text:''}}},memory:{dir},bot:{},human:{},waker:{}};
 let receive;
 const ingress=new OneBot({wsUrl:'ws://fixture',dataDir:dir,onMessage:item=>receive(item)});
 ingress.api=async()=>({ok:false});
 t.after(()=>ingress.close());
 while(!ingress.ws) await new Promise(resolve=>setTimeout(resolve,5));
 let messageId=0;
 const msg=async(userId,text)=>{
  const next=new Promise(resolve=>{receive=resolve});
  ingress.ws.emit('message',JSON.stringify({post_type:'message',message_type:'private',user_id:Number(userId),self_id:99,message_id:++messageId,message:[{type:'text',data:{text}}],sender:{nickname:'测试'}}));
  const item=await next;
  assert.equal(isTrustedMemoryMessage(item),true);
  return item;
 };
 const owner=await msg('1','你读的星海旅途怎么样');
 const other=await msg('2','说说营地');
 const ownerAgain=await msg('1','说说营地');
 await handleTurn(deps,[owner],{ownerIds:['1'],dataDir:dir});
 await handleTurn(deps,[other,ownerAgain],{ownerIds:['1'],dataDir:dir});
 await handleTurn(deps,[{...owner}],{ownerIds:['1'],dataDir:dir});
 assert.match(prompts[0].situation,/营地里的人望着夜空/);
 assert.doesNotMatch(prompts[0].situation,/秘密摘要没有正文/);
 assert.doesNotMatch(prompts[1].situation,/营地里的人望着夜空|秘密摘要没有正文/);
 assert.doesNotMatch(prompts[2].situation,/营地里的人望着夜空|秘密摘要没有正文/);
});

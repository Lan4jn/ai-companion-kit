import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import https from 'node:https';
import http from 'node:http';
import {createHash, X509Certificate} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {register} from 'node:module';
import {startTrustedSenderService} from '../src/chat-trusted-sender-service.js';
import {EncryptedChatJournal} from '../src/chat-durable-journal-candidate.js';
import {DurableBatchCandidate,createTransportBoundMessageCandidate,createTrustedBatchGenerationCandidate} from '../src/chat-durable-batch-candidate.js';
import {inspectTrustedRecovery} from '../src/chat-trusted-recovery.js';
import {OneBot} from '../src/transport-onebot.js';
register('./memory-brain-fake-ws-loader.js',import.meta.url);
const ask=(socket,request)=>new Promise((resolve,reject)=>{let text='';const c=net.createConnection(socket,()=>c.write(JSON.stringify(request)+'\n'));c.on('data',b=>text+=b);c.on('end',()=>resolve(JSON.parse(text)));c.on('error',reject)});

test('sender service is opt-in and refuses missing endpoint identity evidence', async()=>{
 await assert.rejects(startTrustedSenderService(), /disabled/);
 await assert.rejects(startTrustedSenderService({enabled:true, endpoint:{port:1234}}), /identity/);
});

test('private Unix endpoint integrates with durable sender and never retries unknown', async()=>{
 const root=fs.mkdtempSync(path.join(process.env.TMPDIR,'sender-unix-'));let server,service,journal,bot;
 try {
  const dir=path.join(root,'journal');fs.mkdirSync(dir,{mode:0o700});
  const key=Buffer.alloc(32,1),seal=Buffer.alloc(32,2),keyPath=path.join(root,'key'),sealKeyPath=path.join(root,'seal'),socket=path.join(root,'sender.sock'),endpointPath=path.join(root,'onebot.sock');
  fs.writeFileSync(keyPath,key,{mode:0o600});fs.writeFileSync(sealKeyPath,seal,{mode:0o600});
  let receive;const message=new Promise(r=>receive=r);bot=new OneBot({wsUrl:'ws://fixture',onMessage:receive});while(!bot.ws)await new Promise(r=>setTimeout(r,1));
  bot.ws.emit('message',JSON.stringify({post_type:'message',message_type:'private',user_id:123,message_id:456,message:[{type:'text',data:{text:'fixture'}}]}));
  journal=new EncryptedChatJournal({directory:dir,key});const queue=new DurableBatchCandidate(journal);
  const {session}=createTransportBoundMessageCandidate({enabled:true,queue,bot,sealKey:seal}).accept(await message);
  await createTrustedBatchGenerationCandidate({enabled:true,queue,bot,sealKey:seal,ownerId:'123',generate:async()=>['synthetic output']}).form(session,1);
  const row=inspectTrustedRecovery(queue)[0];journal.close();journal=null;let calls=0;
  server=http.createServer((req,res)=>{calls++;assert.equal(req.headers.authorization,undefined);req.resume();req.on('end',()=>res.destroy());});
  await new Promise(r=>server.listen(endpointPath,r));fs.chmodSync(endpointPath,0o600);
  service=await startTrustedSenderService({enabled:true,directory:dir,keyPath,sealKeyPath,ownerId:'123',socket,endpoint:{unixSocketPath:endpointPath}});
  const request={id:row.id,snapshot:row.snapshot,confirm:true};
  assert.equal((await ask(socket,request)).status,'unknown');assert.equal((await ask(socket,request)).status,'blocked');assert.equal(calls,1);
  await service.close();service=null;journal=new EncryptedChatJournal({directory:dir,key});assert.equal(inspectTrustedRecovery(new DurableBatchCandidate(journal))[0].state,'unknown');
 } finally {if(service)await service.close();journal?.close();bot?.close();if(server)await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});}
});

for(const valid of [true,false]) test(`local TLS endpoint ${valid?'pinned':'wrong pin'}: signed segment ${valid?'ACK':'unknown and no retry'}`,async()=>{
 const root=fs.mkdtempSync(path.join(process.env.TMPDIR,'sender-service-'));let server,service,journal,bot;
 try {
  const dir=path.join(root,'journal');fs.mkdirSync(dir,{mode:0o700});
  const key=Buffer.alloc(32,1),seal=Buffer.alloc(32,2),keyPath=path.join(root,'key'),sealKeyPath=path.join(root,'seal'),tokenPath=path.join(root,'token'),socket=path.join(root,'sender.sock');
  fs.writeFileSync(keyPath,key,{mode:0o600});fs.writeFileSync(sealKeyPath,seal,{mode:0o600});fs.writeFileSync(tokenPath,'synthetic-test-token-123',{mode:0o600});
  let receive;const message=new Promise(r=>receive=r);bot=new OneBot({wsUrl:'ws://fixture',onMessage:receive});while(!bot.ws)await new Promise(r=>setTimeout(r,1));
  bot.ws.emit('message',JSON.stringify({post_type:'message',message_type:'private',user_id:123,message_id:456,message:[{type:'text',data:{text:'fixture'}}]}));
  journal=new EncryptedChatJournal({directory:dir,key});const queue=new DurableBatchCandidate(journal);
  const {session}=createTransportBoundMessageCandidate({enabled:true,queue,bot,sealKey:seal}).accept(await message);
  await createTrustedBatchGenerationCandidate({enabled:true,queue,bot,sealKey:seal,ownerId:'123',generate:async()=>['synthetic output']}).form(session,1);
  const row=inspectTrustedRecovery(queue)[0];journal.close();journal=null;
  const cert=path.join(root,'cert.pem'),certKey=path.join(root,'cert.key');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',certKey,'-out',cert,'-subj','/CN=fixture','-days','1'],{stdio:'ignore'});
  const pem=fs.readFileSync(cert),pin=createHash('sha256').update(new X509Certificate(pem).raw).digest('hex');let calls=0;
  server=https.createServer({key:fs.readFileSync(certKey),cert:pem},(req,res)=>{calls++;assert.equal(req.headers.authorization,'Bearer synthetic-test-token-123');assert.equal(req.url,'/send_private_msg');req.resume();res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({status:'ok',retcode:0}));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  service=await startTrustedSenderService({enabled:true,directory:dir,keyPath,sealKeyPath,ownerId:'123',socket,endpoint:{host:'127.0.0.1',port:server.address().port,certificateSha256:valid?pin:'0'.repeat(64),tokenPath}});
  const request={id:row.id,snapshot:row.snapshot,confirm:true};
  assert.equal((await ask(socket,request)).status,valid?'delivered':'unknown');
  assert.equal((await ask(socket,request)).status,'blocked');assert.equal(calls,valid?1:0);
  await service.close();service=null;
  journal=new EncryptedChatJournal({directory:dir,key});const rows=inspectTrustedRecovery(new DurableBatchCandidate(journal));
  assert.equal(rows.length,valid?0:1);if(!valid)assert.equal(rows[0].state,'unknown');
 } finally {if(service)await service.close();journal?.close();bot?.close();if(server)await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});}
});

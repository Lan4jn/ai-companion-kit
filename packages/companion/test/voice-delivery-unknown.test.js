import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
register('./onebot-no-network-loader.js', import.meta.url);
const { OneBot } = await import('../src/transport-onebot.js');
const { default: WeChatTransport } = await import('../src/transport-wechat.js');
const { handleTurn } = await import('../src/index.js');
const { Humanizer } = await import('../src/humanize.js');

async function turn(t, bot, reply = {text: '合成回复', voiceB64: 'synthetic-audio'}) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'voice-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const effects = [];
  const deps = { bot, brain: { reply: async () => reply },
    human: new Humanizer({enabled: false}), memory: {dir, touch: () => effects.push('touch')},
    waker: {wake: () => effects.push('wake')} };
  const result = await handleTurn(deps, [{key:'private:42', userId:'42', name:'test', isGroup:false, text:'你好'}], {ownerIds:[], dataDir:dir});
  return {result, effects};
}

test('OneBot receipt lost after voice submission: unknown, no text fallback or success effects', async t => {
  const old = globalThis.fetch; t.after(() => {globalThis.fetch = old});
  const requests = [];
  globalThis.fetch = async (_url, options) => { requests.push(JSON.parse(options.body)); throw new Error('private-secret-audio'); };
  const bot = new OneBot({httpUrl:'http://synthetic', wsUrl:'ws://synthetic'});
  const {result, effects} = await turn(t, bot);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].message[0].type, 'record');
  assert.deepEqual(result, {ok:false, sent:0, outcome:'unknown', error:'VOICE_DELIVERY_UNKNOWN'});
  assert.deepEqual(effects, []);
});

test('explicit OneBot rejection falls back to text', async t => {
  const old = globalThis.fetch; t.after(() => {globalThis.fetch = old});
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const body = requests.length === 1 ? {status:'failed', retcode:100, message:'secret'} : {status:'ok', retcode:0};
    return {ok:true, text:async () => JSON.stringify(body)};
  };
  const bot = new OneBot({httpUrl:'http://synthetic', wsUrl:'ws://synthetic'});
  bot.setTyping = async () => {};
  const {effects} = await turn(t, bot);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].message[0].type, 'record');
  assert.equal(requests[1].message, '合成回复');
  assert.deepEqual(effects, ['wake','touch']);
});

test('unclassified, partial, and thrown voice results are unknown and private', async t => {
  for (const sendVoice of [async () => null, async () => ({ok:false, error:'secret'}), async () => ({ok:false, outcome:'permanent', sent:1, error:'secret'}), async () => ({ok:true, outcome:'unknown'}), async () => {throw Error('secret')}]) {
    let texts = 0;
    const {result, effects} = await turn(t, {sendVoice, send:async () => {texts++; return {ok:true}}, setTyping:async () => {}});
    assert.deepEqual(result, {ok:false, sent:0, outcome:'unknown', error:'VOICE_DELIVERY_UNKNOWN'});
    assert.equal(texts, 0); assert.deepEqual(effects, []);
  }
});

test('confirmed voice success suppresses text fallback', async t => {
  let texts = 0;
  const bot = {sendVoice: async () => ({ok:true}), send: async () => {texts++;}, setTyping: async () => {}};
  const {effects} = await turn(t, bot);
  assert.equal(texts, 0);
  assert.deepEqual(effects, ['wake', 'touch']);
});

test('voice transport error details never appear in warnings', async t => {
  const original = console.warn; const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await turn(t, {sendVoice:async () => ({ok:false, outcome:'unknown', error:'private-secret'}), setTyping:async () => {}});
    assert.ok(warnings.some(line => line.includes('语音投递结果未知')));
    assert.ok(!warnings.join(' ').includes('private-secret'));
  } finally { console.warn = original; }
});

test('WeChat unsupported voice is explicitly not sent and falls back', async t => {
  const bot = new WeChatTransport({});
  const result = await bot.sendVoice('private:42', 'synthetic');
  assert.equal(result.ok, false);
  assert.equal(result.outcome, 'permanent');
  let sent = 0;
  bot.send = async (_key, text) => { sent++; assert.equal(text, '合成回复'); return {ok:true}; };
  const run = await turn(t, bot);
  assert.equal(sent, 1);
  assert.deepEqual(run.effects, ['wake', 'touch']);
});


test('multi-part voice stops after unknown delivery without replaying text', async t => {
  const sent = [], texts = [];
  const bot = { sendVoice: async (_key, b64) => { sent.push(b64); return sent.length === 2 ? {ok:false, outcome:'unknown'} : {ok:true}; }, send: async (_k, text) => {texts.push(text);return {ok:true}}, setTyping:async()=>{} };
  const reply = {text:'正文', voiceB64:'a', voiceText:'甲乙丙', voiceChunks:[{base64:'a',spokenText:'甲'},{base64:'b',spokenText:'乙'},{base64:'c',spokenText:'丙'}]};
  const {result,effects} = await turn(t,bot,reply);
  assert.deepEqual(sent,['a','b']); assert.deepEqual(texts,[]); assert.equal(result.outcome,'unknown'); assert.deepEqual(effects,[]);
});


test('partial rejection never sends an incomplete remainder when a chunk lacks its text', async t => {
  const sent = [], texts = [];
  const bot = { sendVoice: async (_key, b64) => { sent.push(b64); return b64 === 'b' ? {ok:false,outcome:'permanent',sent:0} : {ok:true}; }, send: async (_key, text) => { texts.push(text); return {ok:true}; }, setTyping:async()=>{} };
  const reply = {text:'正文',voiceB64:'a',voiceText:'甲乙丙',voiceChunks:[{base64:'a',spokenText:'甲'},{base64:'b',spokenText:'乙'},{base64:'c'}]};
  const {result} = await turn(t,bot,reply);
  assert.deepEqual(texts, []);
  assert.equal(result.ok, false);
});

test('first chunk rejection falls back to full spoken text even if chunk metadata is incomplete', async t => {
  const texts = [];
  const bot = {sendVoice: async () => ({ok:false,outcome:'permanent',sent:0}),send:async (_k,s)=>{texts.push(s);return {ok:true}},setTyping:async()=>{}};
  const reply = {text:'正文',voiceB64:'a',voiceText:'甲乙丙',voiceChunks:[{base64:'a',spokenText:'甲'},{base64:'b'}]};
  await turn(t,bot,reply);
  assert.deepEqual(texts, ['甲乙丙']);
});

test('multi-part success sends in order, rejection falls back only to unsent suffix', async t => {
  for (const reject of [false,true]) {
    const sent=[], texts=[];
    const bot={sendVoice:async (_k,b)=>{sent.push(b); return reject && b==='b' ? {ok:false,outcome:'permanent',sent:0} : {ok:true}},send:async (_k,s)=>{texts.push(s);return {ok:true}},setTyping:async()=>{}};
    const reply={text:'正文',voiceB64:'a',voiceText:'甲乙丙',voiceChunks:[{base64:'a',spokenText:'甲'},{base64:'b',spokenText:'乙'},{base64:'c',spokenText:'丙'}]};
    await turn(t,bot,reply);
    assert.deepEqual(sent,reject?['a','b']:['a','b','c']);
    assert.deepEqual(texts,reject?['乙丙']:[]);
  }
});

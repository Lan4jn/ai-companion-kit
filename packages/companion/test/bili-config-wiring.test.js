import test from 'node:test';
import assert from 'node:assert/strict';
import { __debug, startBiliLiving, stopBiliLiving } from '../src/bili-living.js';
import { readFileSync } from 'node:fs';
test('real start context receives disabled interaction and explicit caps', () => {
  const opts={danmakuEnabled:false,danmakuChance:0,coinChance:0,followEnabled:false,followDailyMax:3,dmDailyMax:4, commentEnabled:false,commentDailyMax:5};
  startBiliLiving({...opts,initialDelayMs:600000});
  try { for (const [k,v] of Object.entries(opts)) assert.equal(__debug.getInteractionContext()?.[k],v,k); }
  finally { stopBiliLiving(); }
});
test('comment disable applies to owner reach comments as well', () => {
  const s=readFileSync(new URL('../src/bili-living.js',import.meta.url),'utf8');
  assert.match(s,/reach\.via === 'comment' && ctx\.commentEnabled !== false/);
});

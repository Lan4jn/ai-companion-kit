import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startWebLiving, stopWebLiving } from '../src/web-living.js';

test('web stop waits for a pending scheduled decision and blocks browsing', async () => {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout, OriginalDate = globalThis.Date;
  const timers = []; let release, calls = 0;
  globalThis.setTimeout = (fn, ms) => { timers.push({fn, ms}); return timers.length; };
  globalThis.clearTimeout = () => {};
  globalThis.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : ['2025-01-01T12:00:00'])); } };
  try {
    startWebLiving({brain:{complete:() => {calls++; return new Promise(r => {release = r;});}}, memory:{dir:process.env.TMPDIR}});
    const task = timers.find(t => t.ms === 20000).fn();
    assert.equal(calls, 1);
    let done = false; const stopped = Promise.resolve(stopWebLiving()).then(() => {done = true;});
    await Promise.resolve(); assert.equal(done, false);
    release({want:true, reason:'test', keyword:'test'});
    await task; await stopped;
    assert.equal(calls, 1);
    assert.equal(done, true);
  } finally { stopWebLiving(); globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; globalThis.Date = OriginalDate; }
});

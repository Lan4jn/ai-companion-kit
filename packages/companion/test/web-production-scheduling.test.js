import test from 'node:test';
import assert from 'node:assert/strict';
import { setupProductionWeb } from '../src/index.js';

function withFakeTimers(fn) {
  const original = globalThis.setTimeout;
  const timers = [];
  globalThis.setTimeout = (callback, delay) => { timers.push({ callback, delay }); return timers.length; };
  try { return fn(timers); } finally { globalThis.setTimeout = original; }
}

test('production web scheduler honors explicit disable and dry run', () => {
  withFakeTimers(timers => {
    for (const cfg of [{ web: { enabled: false } }, { web: { enabled: true }, dryRun: true }, { dryRun: true }]) {
      setupProductionWeb({ cfg, brain: {}, memory: {} });
      assert.equal(timers.length, 0);
    }
  });
});

test('production web scheduler preserves default and explicit enable', () => {
  for (const cfg of [{}, { web: {} }, { web: { enabled: true } }]) {
    withFakeTimers(timers => {
      setupProductionWeb({ cfg, brain: {}, memory: {} });
      assert.equal(timers.length, 2);
      assert.ok(timers.some(timer => timer.delay === 20000));
    });
  }
});

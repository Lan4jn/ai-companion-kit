import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareConciseReply } from '../src/chat-concise-delivery.js';

test('a rewrite never splits fenced code at its internal blank lines', async () => {
  const draft = '```js\na()\n\nb()\n```\n\n说明一。\n\n说明二。';
  let calls = 0;
  const result = await prepareConciseReply(draft, async () => {
    calls++;
    return '```js\na()\n\nb()\n```\n说明一。\n\n说明二。';
  }, async () => true);
  assert.equal(calls, 1);
  assert.equal(result.failed, undefined);
  assert.ok(result.parts.some(part => part.includes('```js\na()\n\nb()\n```')));
});

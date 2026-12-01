'use strict';

// lib/notify.js: what the completion toast says.

const test = require('node:test');
const assert = require('node:assert/strict');

test('toast text is the part of the reply after its last tool call', () => {
  const { textAfterLastTool, firstSentence } = require('../lib/notify.js');
  const opening = "I'm checking the fix in a render. ";
  const middle = 'Edge is not installed, so I will use Chrome. ';
  const closing = 'The scrollbar no longer appears. Cause: the row is scaled.';
  const reply = { role: 'assistant', text: opening + middle + closing };
  const messages = [
    { role: 'user', text: 'fix it' },
    reply,
    { role: 'tool', offset: opening.length },
    { role: 'tool', offset: opening.length + middle.length },
  ];
  assert.equal(firstSentence(textAfterLastTool(reply, messages)), 'The scrollbar no longer appears.');
  // No tool calls, a reply missing from the list, or nothing written after the last tool: the whole reply.
  assert.equal(textAfterLastTool(reply, [{ role: 'user' }, reply]), reply.text);
  assert.equal(textAfterLastTool(reply, []), reply.text);
  assert.equal(textAfterLastTool(reply, [reply, { role: 'tool', offset: reply.text.length }]), reply.text);
  // Tools from an earlier turn (before the reply) do not cut it.
  assert.equal(textAfterLastTool(reply, [{ role: 'tool', offset: 20 }, reply]), reply.text);
});

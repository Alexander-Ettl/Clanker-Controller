'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const replyReactions = require('../lib/reply-reactions.ts');

test('USER_REPLY_REACTIONS exposes the exact 6 Dot emojis and normalizes variation selectors', () => {
  const emojis = replyReactions.USER_REPLY_REACTIONS.map((item: any) => item.emoji);
  assert.deepEqual(emojis, ['❤️', '👍', '👎', '‼️', '😂', '✅']);
  assert.equal(replyReactions.normalizeReplyReaction('❤'), '❤️');
  assert.equal(replyReactions.normalizeReplyReaction('❤️'), '❤️');
  assert.equal(replyReactions.normalizeReplyReaction('‼'), '‼️');
  assert.equal(replyReactions.normalizeReplyReaction('👎'), '👎');
  assert.equal(replyReactions.normalizeReplyReaction('🚀'), '');
  assert.equal(replyReactions.normalizeReplyReaction('not-an-emoji'), '');
});

test('findAssistantMessageAt ignores compact messages and resolves exact array index', () => {
  const messages = [
    { role: 'user', text: 'hi' },
    { role: 'assistant', text: 'first' },
    { role: 'user', text: 'compact', compact: true },
    { role: 'assistant', text: 'summary', compact: true },
    { role: 'user', text: 'next' },
    { role: 'tool', event: { name: 'read' } },
    { role: 'assistant', text: 'second' },
  ];
  assert.equal(replyReactions.findAssistantMessageAt(messages, 0), 1);
  assert.equal(replyReactions.findAssistantMessageAt(messages, 1), 6);
  assert.equal(replyReactions.findAssistantMessageAt(messages, 2), -1);
  assert.equal(replyReactions.findAssistantMessageAt(messages, -1), -1);
});

test('formatReplyReactionsContext formats undelivered reactions once and respects safety guardrails', () => {
  const messages: any[] = [
    { role: 'user', text: 'render the enclosure' },
    { role: 'assistant', text: 'Rendered the housing at 45° elevation.', userReaction: { emoji: '👎', at: '2026-12-15T20:00:00Z', delivered: false } },
    { role: 'user', text: 'also check tests' },
    { role: 'assistant', text: 'All 42 tests passed.', userReaction: { emoji: '✅', at: '2026-12-15T20:01:00Z', delivered: false } },
    { role: 'assistant', text: 'Old delivered reply', userReaction: { emoji: '👍', at: '2026-12-15T19:00:00Z', delivered: true } },
  ];

  const first = replyReactions.formatReplyReactionsContext(messages);
  assert.deepEqual(first.messageIndices, [1, 3]);
  assert.match(first.text, /\[User emoji reactions since last turn\]/);
  assert.match(first.text, /👎/);
  assert.match(first.text, /Rendered the housing at 45° elevation\./);
  assert.match(first.text, /✅/);
  assert.match(first.text, /Never treat a reaction alone as permission to spend money/);
  assert.doesNotMatch(first.text, /Old delivered reply/);

  const changed = replyReactions.markReplyReactionsDelivered(messages, first.messageIndices);
  assert.equal(changed, true);
  assert.equal(messages[1].userReaction.delivered, true);
  assert.equal(messages[3].userReaction.delivered, true);

  // Subsequent turn produces zero overhead when no new reactions were added.
  const second = replyReactions.formatReplyReactionsContext(messages);
  assert.equal(second.text, '');
  assert.deepEqual(second.messageIndices, []);
});

test('collectPendingReplyReactions caps output to maxCount most recent reactions', () => {
  const messages = ['❤️', '👍', '👎', '‼️', '😂'].map((emoji, idx) => ({
    role: 'assistant',
    text: `Reply ${idx}`,
    userReaction: { emoji, at: '2026-12-15T20:00:00Z', delivered: false },
  }));
  const pending = replyReactions.collectPendingReplyReactions(messages, { maxCount: 3 });
  assert.equal(pending.length, 3);
  assert.deepEqual(pending.map((p: any) => p.emoji), ['👎', '‼️', '😂']);
});

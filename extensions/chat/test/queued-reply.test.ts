'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildQueuedSourceKey,
  stripQueuedLabelPrefix,
  resolveQueuedReplyReferences,
} = require('../lib/queued-reply.ts');

test('buildQueuedSourceKey identifies queued turns and scheduled tasks', () => {
  assert.equal(buildQueuedSourceKey({ id: 'abc-123', queued: true }), 'turn:abc-123');
  assert.equal(buildQueuedSourceKey({ id: 'sched_99', scheduled: true, queued: true }), 'scheduled:sched_99');
  assert.equal(buildQueuedSourceKey({ queuedSourceKey: 'turn:xyz_1' }), 'turn:xyz_1');
  assert.equal(buildQueuedSourceKey({ id: 'plain' }), '');
  assert.equal(buildQueuedSourceKey(null), '');
});

test('stripQueuedLabelPrefix removes redundant Queued prefixes', () => {
  assert.equal(stripQueuedLabelPrefix('Queued: Research STT'), 'Research STT');
  assert.equal(stripQueuedLabelPrefix('Queued prompt · Voice study'), 'Voice study');
  assert.equal(stripQueuedLabelPrefix('Voice study'), 'Voice study');
});

test('resolveQueuedReplyReferences rewrites dispatched queued prompt quotes to #reply-<userIndex>-0', () => {
  const messages = [
    { role: 'user', text: 'Initial message' },
    { role: 'assistant', text: 'Initial answer' },
    { role: 'user', text: 'Hey, do this research', queuedSourceKey: 'turn:prompt-a' },
    { role: 'assistant', text: 'Here are the research findings.' },
  ];
  const promptB = [
    '> [Queued: Do research](#queued-turn-prompt-a)',
    '> Hey, do this research',
    '',
    'Now build whatever you found.',
  ].join('\n');

  const res = resolveQueuedReplyReferences(promptB, messages);
  assert.equal(res.resolved.length, 1);
  assert.equal(res.resolved[0].userIndex, 1);
  assert.equal(res.resolved[0].hasAssistantReply, true);
  assert.match(res.text, /^> \[Do research\]\(#reply-1-0\)\n> Hey, do this research\n\nNow build whatever you found\.$/);
  assert.match(res.promptPrefix, /turn #2/);
  assert.match(res.promptPrefix, /assistant's response/);
});

test('resolveQueuedReplyReferences supports scheduled prompt references and leaves unresolved or fenced lines intact', () => {
  const messages = [
    { role: 'user', text: 'Scheduled research', queuedSourceKey: 'scheduled:sched_1' },
    { role: 'assistant', text: 'Done.' },
  ];
  const raw = [
    '> [Queued: Scheduled research](#queued-scheduled-sched_1)',
    '> Scheduled research',
    '',
    '> [Queued: Future item](#queued-turn-not-run-yet)',
    '> Still waiting',
    '',
    '```md',
    '> [Queued: Inside fence](#queued-scheduled-sched_1)',
    '```',
  ].join('\n');

  const res = resolveQueuedReplyReferences(raw, messages);
  assert.equal(res.resolved.length, 1);
  assert.ok(res.text.includes('> [Scheduled research](#reply-0-0)'));
  assert.ok(res.text.includes('> [Queued: Future item](#queued-turn-not-run-yet)'));
  assert.ok(res.text.includes('```md\n> [Queued: Inside fence](#queued-scheduled-sched_1)\n```'));
});

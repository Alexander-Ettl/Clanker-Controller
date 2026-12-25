'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  VALID_MODES,
  EMOTE_TOOL_MAP,
  EMOTE_STATE_MAP,
  EMOTE_THINK_DECK,
  EARLY_DELAY_MS,
  FUN_STEP_MS,
  normalizeMode,
  pickStatusWord,
} = require('../webview-src/scripts/status-words.ts');

test('VALID_MODES starts with expressive (dot matrix) followed by emote, silly, unhinged and normalizes legacy plain', () => {
  assert.deepEqual(VALID_MODES, ['expressive', 'emote', 'silly', 'unhinged']);
  assert.equal(normalizeMode('plain'), 'expressive');
  assert.equal(normalizeMode('expressive'), 'expressive');
  assert.equal(normalizeMode('emote'), 'emote');
  assert.equal(normalizeMode('unknown'), 'expressive');
  assert.equal(normalizeMode(undefined), 'expressive');
  assert.deepEqual(EMOTE_THINK_DECK, ['💡', '🤔', '🧠', '✨']);
  assert.equal(EMOTE_TOOL_MAP.shell, '🚀');
  assert.equal(EMOTE_TOOL_MAP.edit, '✏️');
  assert.equal(EMOTE_TOOL_MAP.search, '🔍');
  assert.equal(EMOTE_TOOL_MAP.read, '📖');
  assert.equal(EMOTE_STATE_MAP.reasoning, '🧠');
  assert.equal(EMOTE_STATE_MAP.writing, '✍️');
});

test('emote mode at detailLevel 1 produces pure DOTS-style emoji bubble with truthful screen-reader announcements', () => {
  const initial = pickStatusWord({ mode: 'emote', detailLevel: 1, elapsedMs: 500, seed: 'turn-1' });
  assert.equal(initial.emoteOnly, true);
  assert.equal(initial.emoji, '💡');
  assert.equal(initial.label, '💡');
  assert.equal(initial.announced, 'Thinking');

  const shell = pickStatusWord({ mode: 'emote', detailLevel: 1, toolKind: 'shell', toolDisplay: 'Shell', elapsedMs: 4000 });
  assert.equal(shell.emoteOnly, true);
  assert.equal(shell.emoji, '🚀');
  assert.equal(shell.label, '🚀');
  assert.equal(shell.announced, 'Running command');
  assert.equal(shell.phase, 'fact');

  const edit = pickStatusWord({ mode: 'emote', detailLevel: 1, toolKind: 'edit', toolDisplay: 'Edit file', elapsedMs: 4000 });
  assert.equal(edit.emoteOnly, true);
  assert.equal(edit.emoji, '✏️');
  assert.equal(edit.label, '✏️');
  assert.equal(edit.announced, 'Running tool: Edit file');

  const reasoning = pickStatusWord({ mode: 'emote', detailLevel: 1, state: 'reasoning', elapsedMs: 5000 });
  assert.equal(reasoning.emoteOnly, true);
  assert.equal(reasoning.emoji, '🧠');
  assert.equal(reasoning.label, '🧠');
  assert.equal(reasoning.announced, 'Reasoning');
});

test('emote mode at detailLevel 2 pairs deterministic emoji with short human verbs', () => {
  const idle = pickStatusWord({ mode: 'emote', detailLevel: 2, elapsedMs: 1000, seed: 'turn-2' });
  assert.equal(idle.emoteOnly, false);
  assert.equal(idle.emoji, '💡');
  assert.equal(idle.label, 'Thinking');
  assert.equal(idle.announced, 'Thinking');

  const search = pickStatusWord({ mode: 'emote', detailLevel: 2, toolKind: 'search', toolDisplay: 'Search', elapsedMs: 3000 });
  assert.equal(search.emoteOnly, false);
  assert.equal(search.emoji, '🔍');
  assert.equal(search.label, 'Searching');
  assert.equal(search.announced, 'Running tool: Search');

  const edit = pickStatusWord({ mode: 'emote', detailLevel: 2, toolKind: 'edit', toolDisplay: 'Edit file', elapsedMs: 3000 });
  assert.equal(edit.emoteOnly, false);
  assert.equal(edit.emoji, '✏️');
  assert.equal(edit.label, 'Editing');

  const shell = pickStatusWord({ mode: 'emote', detailLevel: 2, toolKind: 'shell', toolDisplay: 'Shell', elapsedMs: 3000 });
  assert.equal(shell.emoteOnly, false);
  assert.equal(shell.emoji, '🚀');
  assert.equal(shell.label, 'Running command');

  const genericTool = pickStatusWord({ mode: 'emote', detailLevel: 2, toolKind: 'other', toolDisplay: 'Custom MCP', elapsedMs: 3000 });
  assert.equal(genericTool.emoteOnly, false);
  assert.equal(genericTool.emoji, '⚙️');
  assert.equal(genericTool.label, 'Running tool');

  const testingTool = pickStatusWord({ mode: 'emote', detailLevel: 2, toolDisplay: 'Run tests', elapsedMs: 3000 });
  assert.equal(testingTool.emoteOnly, false);
  assert.equal(testingTool.emoji, '🧪');
  assert.equal(testingTool.label, 'Testing');
});

test('emote mode at detailLevel 3, 4, 5, and omitted pairs emoji with truthful fact/state labels', () => {
  for (const detailLevel of [3, 4, 5, undefined]) {
    const read = pickStatusWord({ mode: 'emote', detailLevel, toolKind: 'read', toolDisplay: 'Read file', elapsedMs: 5000 });
    assert.equal(read.emoteOnly, false);
    assert.equal(read.emoji, '📖');
    assert.equal(read.label, 'Running tool · Read file');
    assert.equal(read.announced, 'Running tool: Read file');

    const writing = pickStatusWord({ mode: 'emote', detailLevel, state: 'writing', elapsedMs: 5000 });
    assert.equal(writing.emoteOnly, false);
    assert.equal(writing.emoji, '✍️');
    assert.equal(writing.label, 'Working');
    assert.equal(writing.announced, 'Working');

    const planning = pickStatusWord({ mode: 'emote', detailLevel, state: 'planning', elapsedMs: 5000 });
    assert.equal(planning.emoteOnly, false);
    assert.equal(planning.emoji, '📊');
    assert.equal(planning.label, 'Planning next step');
  }
});

test('liveEmote only fills thinking; tool and state labels keep the emoji that matches their words', () => {
  const shellL1 = pickStatusWord({ mode: 'emote', detailLevel: 1, liveEmote: '⚡', toolKind: 'shell', elapsedMs: 5000 });
  assert.equal(shellL1.emoteOnly, true);
  assert.equal(shellL1.emoji, EMOTE_TOOL_MAP.shell);
  assert.equal(shellL1.announced, 'Running command');

  const checking = pickStatusWord({ mode: 'emote', detailLevel: 2, liveEmote: '⚡', state: 'reading_results', elapsedMs: 5000 });
  assert.equal(checking.label, 'Checking');
  assert.equal(checking.emoji, '👀');

  const writing = pickStatusWord({ mode: 'emote', detailLevel: 2, liveEmote: '⚡', state: 'writing', elapsedMs: 5000 });
  assert.equal(writing.label, 'Writing');
  assert.equal(writing.emoji, '✍️');

  const edit = pickStatusWord({ mode: 'emote', detailLevel: 4, liveEmote: '🚀', toolKind: 'edit', toolDisplay: 'Patch', elapsedMs: 5000 });
  assert.equal(edit.emoji, EMOTE_TOOL_MAP.edit);
  assert.equal(edit.label, 'Running tool · Patch');

  const thinkingL2 = pickStatusWord({ mode: 'emote', detailLevel: 2, liveEmote: '🔥', state: 'reasoning', elapsedMs: 5000 });
  assert.equal(thinkingL2.emoji, '🔥', 'the model-picked emoji still shows while it is thinking');
  assert.equal(thinkingL2.label, 'Thinking');

  const seen = new Set();
  for (let step = 0; step < EMOTE_THINK_DECK.length; step++) {
    const res = pickStatusWord({
      mode: 'emote',
      detailLevel: 1,
      elapsedMs: EARLY_DELAY_MS + step * FUN_STEP_MS,
      seed: 'emote-deck-seed',
    });
    assert.ok(EMOTE_THINK_DECK.includes(res.emoji), `unexpected deck emoji "${res.emoji}"`);
    seen.add(res.emoji);
  }
  assert.equal(seen.size, EMOTE_THINK_DECK.length);
});

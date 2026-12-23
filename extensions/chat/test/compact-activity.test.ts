'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyCompactActivity: classify, settleCompactActivity: settle, compactActivityWord: word, dotGlyph, isTestCommand } =
  require('../webview-src/scripts/status-words.ts');

test('only known Clanker action identifiers get the dish', () => {
  for (const toolName of [
    'clanker_check_messages',
    'mcp__clanker__clanker_send_message',
    'clanker_controller__clanker_read_file',
    'mcp__codex_apps__clanker_controller__clanker_ack',
  ]) {
    assert.equal(classify({ toolName, toolKind: 'plug' }), 'bridge');
  }
  assert.equal(word('bridge', 'turn-A', '🧪').emoji, '📡');
  assert.equal(word('bridge', 'turn-A').announced, 'Contacting Clanker');
  for (const toolName of [
    'mcp__vendor__clanker_send_message', 'mcp__clanker__clanker_present',
    'mcp__clanker__react', 'mcp__clanker__clanker_search_preview',
    'clanker_check_messages\n', 'x'.repeat(97),
  ]) {
    assert.equal(classify({ toolName, toolKind: 'plug' }), 'other');
  }
});

test('maps existing public action kinds; arbitrary payload text has no influence', () => {
  assert.equal(classify({ toolKind: 'shell', command: 'clanker_check_messages', output: 'running tests', title: 'Search', thought: 'Editing' }), 'shell');
  for (const [toolKind, activity] of [['delete', 'edit'], ['move', 'edit'], ['search', 'search'], ['read', 'read'], ['test', 'test'], ['web', 'web'], ['handback', 'agent'], ['__proto__', 'other']]) {
    assert.equal(classify({ toolKind }), activity);
  }
  assert.equal(classify({ toolKind: 'read', writing: true }), 'read');
  assert.equal(classify({ writing: true }), 'writing');
  assert.equal(classify({ thought: 'Working on Clanker' }), 'working');
  assert.equal(classify({ preparing: true, waiting: true, toolName: 'clanker_search' }), 'preparing');
  assert.equal(classify({ waiting: true, toolName: 'clanker_search' }), 'waiting');
});

test('contextual variation is stable per turn and changes across turn seeds', () => {
  const seeds = Array.from({ length: 32 }, (_, i) => `turn-${i}`);
  assert.ok(seeds.every(seed => word('shell', seed).emoji === '🚀'));
  const result = seeds.map(seed => word('read', seed).emoji);
  assert.deepEqual(result, seeds.map(seed => word('read', seed).emoji));
  assert.deepEqual(new Set(result), new Set(['📖', '📄']));
  assert.equal(word('working', 'a', '💬').emoji, '💬'); // Existing explicit presentation still works.
});

test('rate limits automatic transitions; real waits and fresh turns do not inherit stale context', () => {
  const shell = settle(undefined, 'shell', 1000);
  assert.equal(settle(shell, 'read', 1300), shell);
  assert.equal(settle(shell, 'bridge', 3399), shell);
  const bridge = settle(shell, 'bridge', 3400);
  assert.deepEqual(bridge, { activity: 'bridge', since: 3400 });
  assert.equal(settle(bridge, 'bridge', 9999), bridge);
  const waiting = settle(bridge, 'waiting', 3401);
  assert.equal(waiting.activity, 'waiting');
  assert.equal(settle(waiting, 'working', 3402).activity, 'working');
  assert.equal(settle(undefined, 'working', 1100).activity, 'working');
});

test('every activity has its own dot-matrix glyph and unknown ones fall back', () => {
  const activities = ['working', 'preparing', 'waiting', 'bridge', 'writing', 'shell', 'read', 'edit', 'search', 'web', 'test', 'agent', 'other'];
  const glyphs = activities.map(dotGlyph);
  assert.equal(new Set(glyphs).size, activities.length);
  for (const svg of glyphs) assert.match(svg, /^<svg [^>]*aria-hidden="true">.*class="dg-(?:on|scan|blink|orbit|in)".*<\/svg>$/);
  assert.equal(dotGlyph('nope'), dotGlyph('other'));
});

test('only a test runner in command position is a test', () => {
  for (const command of ['npm test', 'cd app && npm run test -- --watch', 'npx vitest', 'uv run pytest -q', 'cargo test -p core', 'node --test a.test.ts']) assert.equal(isTestCommand(command), true, command);
  for (const command of ['cat test.txt', 'npm run build', 'echo "npm test"', 'ls test', 'git commit -m "fix jest"', '']) assert.equal(isTestCommand(command), false, command);
});

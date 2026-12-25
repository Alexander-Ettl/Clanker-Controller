'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyCompactActivity: classify, classifyDotMatrixActivity: classifyDotMatrix, settleCompactActivity: settle, compactActivityWord: word, isTestCommand } =
  require('../webview-src/scripts/status-words.ts');
const { SHAPES, svgFor } = require('../webview-src/scripts/dot-matrix.ts');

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

test('every activity has its own dot matrix, no activity means thinking and unknown ones fall back', () => {
  const coreActivities = ['working', 'preparing', 'waiting', 'bridge', 'writing', 'shell', 'read', 'edit', 'search', 'web', 'test', 'agent', 'other'];
  const extendedActivities = [
    'git', 'build', 'diff', 'debug', 'deploy', 'install', 'upload', 'delete',
    'cad', 'fea', 'pcb', 'image', 'video', 'voice', 'document', 'chart',
    'plan', 'question', 'memory', 'skill', 'queue', 'sync', 'lock', 'people',
    'done', 'warning', 'error', 'quota', 'offline', 'paused', 'idle',
  ];
  const allActivities = [...coreActivities, ...extendedActivities];
  assert.deepEqual(Object.keys(SHAPES).sort(), [...allActivities].sort());
  const glyphs = allActivities.map(svgFor);
  assert.equal(new Set(glyphs).size, allActivities.length);
  for (const svg of glyphs) assert.match(svg, /^<svg [^>]*>.*class="(?:on|scan|blink|orbit|in|rise|drop|spin|flex|breathe)".*<\/svg>$/);
  assert.equal(svgFor(null), svgFor('working'));
  assert.equal(svgFor('nope'), svgFor('other'));
});

test('classifyDotMatrixActivity maps real agent tools, shell commands, and live states to specific glyphs', () => {
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'git status' }), 'git');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'git diff HEAD' }), 'diff');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'git push origin main' }), 'upload');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'npm run build' }), 'build');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'npm test' }), 'test');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'npm install foo' }), 'install');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'wrangler deploy' }), 'deploy');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'clanker-preview render bracket.step' }), 'cad');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'clanker-preview fea bracket.step' }), 'fea');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'clanker-preview animate --out a.mp4 part.glb' }), 'video');
  assert.equal(classifyDotMatrix({ toolKind: 'shell', command: 'ls -la' }), 'shell');
  assert.equal(classifyDotMatrix({ toolName: 'clanker_present', toolKind: 'plug' }), 'chart');
  assert.equal(classifyDotMatrix({ toolName: 'clanker_module_install', toolKind: 'plug' }), 'install');
  assert.equal(classifyDotMatrix({ toolKind: 'image' }), 'image');
  assert.equal(classifyDotMatrix({ toolKind: 'plan' }), 'plan');
  assert.equal(classifyDotMatrix({ toolKind: 'question' }), 'question');
  assert.equal(classifyDotMatrix({ toolKind: 'skill' }), 'skill');
  assert.equal(classifyDotMatrix({ toolKind: 'delete' }), 'delete');
  assert.equal(classifyDotMatrix({ state: 'planning' }), 'plan');
  assert.equal(classifyDotMatrix({ state: 'reading_results' }), 'read');
  assert.equal(classifyDotMatrix({ writing: true }), 'writing');
  assert.equal(classifyDotMatrix({}), 'working');
});

test('only a test runner in command position is a test', () => {
  for (const command of ['npm test', 'cd app && npm run test -- --watch', 'npx vitest', 'uv run pytest -q', 'cargo test -p core', 'node --test a.test.ts']) assert.equal(isTestCommand(command), true, command);
  for (const command of ['cat test.txt', 'npm run build', 'echo "npm test"', 'ls test', 'git commit -m "fix jest"', '']) assert.equal(isTestCommand(command), false, command);
});

test('nothing but <dot-matrix> says that something is running', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const media = path.join(__dirname, '..', 'media');
  const css = fs.readdirSync(media).filter((name: string) => name.endsWith('.css')).map((name: string) => fs.readFileSync(path.join(media, name), 'utf8')).join('\n');
  const sign = /\.(?:pending-glyph|ia-spinner|history-spinner|rtn-spinner|qc-spinner|fb-spin|tool-state|agents-rail-state)(?![\w-])/;
  for (const rule of css.split('}')) {
    const [selector, body] = rule.split('{').slice(-2);
    if (!body || !sign.test(selector)) continue;
    // Page CSS may size and place the sign. A ring, a pulse or a spin of its own would drift from the others.
    assert.doesNotMatch(body, /animation|border(?:-[a-z]+)*-color|conic-gradient/, selector.trim());
  }
});

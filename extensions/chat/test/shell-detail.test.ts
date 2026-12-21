'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pickStatusWord } = require('../webview-src/scripts/status-words.ts');
const { unwrapCommand, stripAnsi } = require('../webview-src/scripts/tool-format.ts');

test('shell status remains a factual, command-free announcement at every detail level', () => {
  for (const detailLevel of [1, 2, 3, 4, 5]) {
    for (const mode of ['plain', 'expressive', 'silly', 'unhinged', 'emote']) {
      const status = pickStatusWord({ mode, detailLevel, toolKind: 'shell', toolDisplay: 'node demo-check.mjs --preview' });
      assert.equal(status.announced, 'Running command');
      if ((mode === 'emote' || mode === 'silly' || mode === 'unhinged') && detailLevel === 1) assert.equal(status.emoteOnly, true);
      else assert.equal(status.label, 'Running command');
    }
  }
});

test('the terminal formatter still supplies script and failure output for intentional details', () => {
  const script = 'node demo-check.mjs --preview\nprintf "fixture complete"';
  assert.equal(unwrapCommand('Bash', script).script, script);
  assert.equal(stripAnsi('\u001b[31mFixture validation failed.\u001b[0m'), 'Fixture validation failed.');
});

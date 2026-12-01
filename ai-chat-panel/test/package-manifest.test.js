'use strict';

// package.json: the contributed views, commands and settings the extension relies on.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./model-fixture').seedModels();

test('package.json declares the webview view, the injectPrompt command, and the 3 focus commands', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.contributes.views.aiChatPanel[0].id, 'aiChatPanel.mainView');
  const commandIds = pkg.contributes.commands.map((command) => command.command);
  assert.ok(commandIds.includes('aiChatPanel.newChatWindow'));
  assert.ok(commandIds.includes('aiChatPanel.injectPrompt'));
  assert.ok(commandIds.includes('aiChatPanel.runNextBatchInCleanSession'));
  assert.ok(commandIds.includes('aiChatPanel.focusClaude'));
  assert.ok(commandIds.includes('aiChatPanel.focusCodex'));
  assert.ok(commandIds.includes('aiChatPanel.focusGemini'));
  assert.deepEqual(pkg.contributes.configuration.properties['aiChatPanel.models'].default, {});
});

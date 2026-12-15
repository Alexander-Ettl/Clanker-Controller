'use strict';

// The agents viewer asks the extension host for a finished agent's answer; the host once read `this.streamEngine`,
// which only the ChatRun has, so the request threw and the answer never came.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
require('./model-fixture.ts').seedModels();

const load = Module._load;
let ChatWindowHost;
try {
  Module._load = function (request, ...args) {
    return request === 'vscode' ? { env: { language: 'en' }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } } : load.call(this, request, ...args);
  };
  ({ ChatWindowHost } = require('../extension.ts'));
} finally {
  Module._load = load;
}

test('requestSubagentDetails answers from the saved chat through the real host', async () => {
  const posted = [];
  const output = 'The answer.\nagentId: zz99zz99 (use SendMessage to continue)';
  const chat = { id: 'c1', messages: [{ role: 'tool', event: { name: 'Agent', toolId: 'toolu_1', output } }] };
  const host = Object.create(ChatWindowHost.prototype);
  Object.assign(host, { run: { chat, streamEngine: { cwd: '/work/app' } }, panel: { webview: { postMessage: (message) => posted.push(message) } } });
  await host.handleMessage({ type: 'requestSubagentDetails', chatId: 'c1', id: 'toolu_1' });
  for (let i = 0; i < 100 && !posted.length; i++) await new Promise((resolve) => setTimeout(resolve, 10)); // the model lookup reads the disk
  assert.deepEqual(posted, [{ type: 'subagentDetails', chatId: 'c1', id: 'toolu_1', output, model: '' }]);
});

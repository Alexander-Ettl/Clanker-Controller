'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { subagentDetails } = require('../lib/subagent-details.js');

test('a restored agent gets its saved answer and the model from Claude Code\'s subagent transcript', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-subagent-'));
  try {
    const dir = path.join(home, '.claude/projects/-work-app/session-1/subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-ab12cd34.jsonl'), [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'task' } }),
      JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [] } }),
    ].join('\n'));
    const output = '  The answer.\nagentId: ab12cd34 (use SendMessage to continue)';
    const messages = [{ role: 'tool', event: { name: 'Agent', toolId: 'toolu_1', output } }];
    assert.deepEqual(await subagentDetails(messages, 'toolu_1', { cwd: '/work/app', home }), { output, model: 'claude-haiku-5-5' });
    assert.deepEqual(await subagentDetails(messages, 'toolu_missing', { home }), { output: '', model: '' });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

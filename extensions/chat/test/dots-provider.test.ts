'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createDotsProvider, dotsModels, normalizeEvent } = require('../lib/providers/dots.ts');
const providers = require('../lib/providers/index.ts');

const DOT = '00000000-0000-4000-8000-00000000d071';

function session() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dots-provider-'));
  fs.mkdirSync(path.join(dir, 'people'));
  fs.writeFileSync(path.join(dir, 'contacts.json'), JSON.stringify({ contacts: [
    { id: DOT, name: 'Dot', handle: 'Dot', kind: 'agent' },
    { id: 'person-0001', name: 'Sam', handle: 'Sam', kind: 'person' },
  ] }));
  fs.writeFileSync(path.join(dir, 'people', 'bridge.json'), JSON.stringify({ version: 1, agents: [
    { contactId: DOT, tokenSha256: 'a'.repeat(64), projects: [] },
    { contactId: '00000000-0000-4000-8000-00000000c1a0', tokenSha256: 'b'.repeat(64), projects: [] }, // no contact: not a model
  ] }));
  return dir;
}

test('each connected agent contact is one model in the picker', () => {
  const dir = session();
  try {
    const models = dotsModels(dir);
    assert.equal(models.length, 1);
    assert.deepEqual({ id: models[0].id, agent: models[0].agent, model: models[0].model, label: models[0].label, isDefault: models[0].isDefault },
      { id: 'dots-00000000', agent: 'dots', model: DOT, label: 'GPT 6.3 Astra via Dot', isDefault: true });
    assert.deepEqual(dotsModels(null), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the descriptor registers and builds the clankerd dots command', async () => {
  const dir = session();
  try {
    const provider = createDotsProvider({ sessionDir: dir, binary: () => '/opt/clankerd' });
    assert.deepEqual(providers.validate(provider), []);
    assert.deepEqual(provider.locate(), ['/opt/clankerd']);
    assert.equal(provider.authStatus.interpret({}), 'connected');
    assert.equal(provider.authStatus.interpret({ missing: true }), 'missing');
    assert.equal((await provider.discoverModels()).length, 1);
    const fresh = provider.commandFor({ command: '/opt/clankerd', fullPrompt: 'fix the test', model: DOT, cwd: '/repo' });
    assert.deepEqual(fresh.args, ['dots', 'run', '--session-dir', dir, '--contact', DOT, '--name', 'Dot', '--cwd', '/repo']);
    assert.equal(fresh.input, 'fix the test\n');
    const follow = provider.commandFor({ command: '/opt/clankerd', fullPrompt: 'and docs', model: DOT, resume: 'task-1234abcd', cwd: '/repo' });
    assert.deepEqual(follow.args.slice(-4), ['--task', 'task-1234abcd', '--cwd', '/repo']);
    // A resume id that is not a task id never reaches the command line.
    assert.ok(!provider.commandFor({ command: 'x', fullPrompt: 'p', model: DOT, resume: '--upload-pack=evil' }).args.includes('--task'));
    assert.deepEqual(createDotsProvider({ sessionDir: dir, binary: () => null }).locate(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clankerd dots run lines become chat events', () => {
  assert.deepEqual(normalizeEvent({ type: 'session', sessionId: 'task-1' }), { type: 'session', sessionId: 'task-1', agent: 'dots' });
  assert.equal(normalizeEvent({ type: 'status', text: 'Task queued.' }).type, 'thought');
  assert.deepEqual(normalizeEvent({ type: 'reaction', emoji: '👍' }), { type: 'reaction', emoji: '👍', agent: 'dots' });
  assert.deepEqual(normalizeEvent({ type: 'text', text: 'Done: added tests.' }), { type: 'delta', text: 'Done: added tests.', model: 'dots', agent: 'dots' });
  const landed = normalizeEvent({ type: 'result', worktree: '/w/dots-1', branch: 'dots/task-1', taskId: 'task-1' });
  assert.equal(Array.isArray(landed), true);
  assert.match(landed[0].text, /\/w\/dots-1.*dots\/task-1/);
  assert.deepEqual(landed[1], { type: 'dots_worktree', worktree: '/w/dots-1', branch: 'dots/task-1', taskId: 'task-1', agent: 'dots' });
  assert.deepEqual(normalizeEvent({ type: 'done', status: 'done' }), { type: 'turn_complete', agent: 'dots' });
  assert.equal(normalizeEvent({ type: 'done', status: 'failed' }).error, true);
  const err = normalizeEvent({ type: 'error', message: 'Dot may not see this project yet.' });
  assert.deepEqual(err.map((e: any) => e.type), ['delta', 'turn_complete']);
  assert.equal(normalizeEvent({ type: 'mystery' }), null);
});

test('Dot CLI honours full access and plan mode, and sends actual attachments', () => {
  const dir = session();
  try {
    const provider = createDotsProvider({ sessionDir: dir, binary: () => 'clankerd' });
    const spec = { command: 'clankerd', fullPrompt: 'fix', model: DOT, attachments: ['/tmp/file.png'], permissionMode: 'fullAccess' };
    assert.deepEqual(provider.commandFor(spec).args.slice(-3), ['--auto-apply', '--attachment', '/tmp/file.png']);
    for (const extra of [{ permissionMode: 'ask' }, { permissionMode: 'auto' }, { choice: { planMode: true } }]) {
      assert.ok(!provider.commandFor({ ...spec, ...extra }).args.includes('--auto-apply'));
    }
    assert.deepEqual(provider.commandFor({ ...spec, choice: { planMode: true } }).args.slice(-4),
      ['--intent', 'review', '--attachment', '/tmp/file.png']);
    const result = normalizeEvent({ type: 'result', worktree: '/tmp/dots', applied: true, diffBase: 'a'.repeat(40) });
    assert.match(result[0].text, /Applied to your working tree/);
    assert.equal(result[1].applied, true);
    assert.equal(result[1].diffBase, 'a'.repeat(40));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('both queue shapes preserve the prompt and staged attachment paths', () => {
  const { queueItem } = require('../lib/providers/dots.ts');
  const root = os.tmpdir();
  const file = path.join(root, 'sample.png');
  for (const item of [{ text: 'fix', attachments: [file] }, { prompt: 'fix', attachments: [{ absolutePath: file }] }, { prompt: 'fix', attachments: [{ relativePath: 'sample.png' }] }]) {
    assert.deepEqual(queueItem('q', item, root), { sourceQueueId: 'q', title: 'fix', prompt: 'fix', attachmentPaths: [file] });
  }
  assert.equal(queueItem('q', { prompt: 'review it', planMode: true }, root).intent, 'review');
  assert.throws(() => queueItem('q', { prompt: 'fix', attachments: [{}] }, root), /missing/);
});

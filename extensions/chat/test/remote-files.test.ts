'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { remoteImage, answerProjectFile } = require('../lib/remote-files.ts');

test('concurrent previews share one transfer and an interrupted replacement leaves the original intact', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-image-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const run = {
    deps: { attachmentsDir: dir }, place: { nodeId: 'server', cwd: '/work/chat/sub' }, chat: { id: 'chat' },
    link: { call: async (method, params) => {
      assert.equal(method, 'clanker/code.readFile');
      assert.equal(params.path, '/work/chat/sub/out/a b.png');
      calls++;
      return { data: Buffer.from('abc').toString('base64'), size: 3, revision: 'v1' };
    } },
  };
  const load = () => remoteImage(run, 'out/a%20b.png');
  const [a, b] = await Promise.all([load(), load()]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.equal(path.basename(a), 'a b.png');
  const stamp = fs.statSync(a).ino;
  const seenHaveRevs = [];
  run.link.call = async (_, params) => {
    seenHaveRevs.push(params.haveRevision);
    if (params.haveRevision === 'v1') return { unchanged: true, size: 3, revision: 'v1' };
    return { data: Buffer.from('abc').toString('base64'), size: 3, revision: 'v1' };
  };
  assert.equal(await load(), a);
  assert.deepEqual(seenHaveRevs, ['v1']);
  assert.equal(fs.statSync(a).ino, stamp);
  run.link.call = async (_, { offset }) => ({ size: 6, revision: offset ? 'v3' : 'v2', data: 'YWJj' });
  assert.equal(await load(), null);
  run.link.call = async () => { throw new Error('offline'); };
  assert.equal(await load(), a);
  assert.equal(fs.readFileSync(a, 'utf8'), 'abc');
  run.chat.id = 'other';
  assert.equal(await load(), null);
});

test('project file requests only run in a matching live shared chat', async () => {
  const run = {
    deps: { workspaceDir: '/project', projects: { get: () => ({ private: false }) } },
    online: true, turnId: 'turn', place: { code: true }, chat: { id: 'chat', projectId: 'p1' },
  };
  const change = { chatId: 'chat', turnId: 'turn', fileRequest: { path: 'image.png' } };
  for (const overrides of [{ cloud: true }, { disposed: true }, { online: false }, { place: { code: false } },
    { chat: { id: 'other' } }, { chat: { id: 'chat', private: true } }, { turnId: 'old' },
    { deps: { workspaceDir: '/project', projects: { get: () => ({ private: true }) } } }]) {
    await answerProjectFile({ ...run, ...overrides }, change);
  }
  await answerProjectFile(run, { ...change, fileRequest: { ...change.fileRequest, computer: 'other-' + os.hostname() } });
});

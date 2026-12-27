'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readJsonStore, writeJsonStore, onRecovery } = require('../lib/json-store.ts');
const { KnowledgeStore } = require('../lib/knowledge.ts');
const { ReportStore } = require('../lib/feedback.ts');
const log = require('../lib/log.ts');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-json-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
};
const kept = (dir) => fs.readdirSync(dir).filter((name) => name.includes('.corrupt.'));

test('a damaged file is kept and the last good copy takes its place', (t) => {
  const file = path.join(folder(t), 'list.json');
  const told = [];
  onRecovery((text) => told.push(text));
  t.after(() => onRecovery(() => {}));
  assert.deepEqual(readJsonStore(file, Array.isArray), { value: null, state: 'missing' });
  writeJsonStore(file, ['a'], Array.isArray);
  writeJsonStore(file, ['a', 'b'], Array.isArray);
  fs.writeFileSync(file, '["a","b');
  assert.deepEqual(readJsonStore(file, Array.isArray), { value: ['a'], state: 'restored' });
  assert.deepEqual(readJsonStore(file, Array.isArray), { value: ['a'], state: 'ok' });
  const [aside] = kept(path.dirname(file));
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside), 'utf8'), '["a","b');
  assert.equal(told.length, 1);
  assert.match(told[0], /was damaged\. The last good copy is back/);
});

test('saving over a damaged file keeps it, and never makes it the backup', (t) => {
  const file = path.join(folder(t), 'list.json');
  fs.writeFileSync(file, 'half a fi');
  writeJsonStore(file, ['new'], Array.isArray);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), ['new']);
  assert.equal(kept(path.dirname(file)).length, 1);
  assert.equal(fs.existsSync(`${file}.bak`), false);
});

test('a file that cannot be read is not written over', (t) => {
  const file = path.join(folder(t), 'list.json');
  fs.mkdirSync(file); // reading a folder fails with EISDIR, on every system and for every user
  assert.equal(readJsonStore(file, Array.isArray).state, 'unreadable');
  assert.throws(() => writeJsonStore(file, ['x'], Array.isArray), /nothing was written over it/);
  const kb = new KnowledgeStore({ file, root: path.join(path.dirname(file), 'root') });
  assert.throws(() => kb.save(), /could not be read, so nothing was changed/);
});

test('knowledge bases and sent reports survive a damaged file', (t) => {
  const dir = folder(t);
  const source = { id: 's1', host: 'github.com', owner: 'acme', repo: 'notes', branch: '', scope: 'all', projects: [], status: 'ready' };
  const file = path.join(dir, 'knowledge.json');
  const kb = new KnowledgeStore({ file, root: path.join(dir, 'root') });
  kb.state.sources.push(source);
  kb.save(); kb.save();
  fs.writeFileSync(file, '');
  assert.deepEqual(new KnowledgeStore({ file, root: path.join(dir, 'root') }).list().map((s) => s.repo), ['notes']);

  const reports = new ReportStore(path.join(dir, 'reports.json'));
  reports.put({ id: 'r1', title: 'One' }); reports.put({ id: 'r2', title: 'Two' });
  fs.writeFileSync(reports.file, '[{"id":');
  reports.put({ id: 'r3', title: 'Three' });
  assert.deepEqual(reports.list().map((r) => r.id), ['r3', 'r1'], 'back to the copy before the last change, plus the new one');
  assert.equal(kept(dir).length, 2);
});

test('a hidden second implementation leaves one log line per cause', () => {
  const before = log.entries().length;
  for (let i = 0; i < 3; i++) log.fallback('search', 'The Rust search failed; the JavaScript one ran instead', new Error('socket closed'));
  log.fallback('search', 'The Rust search failed; the JavaScript one ran instead', new Error('timed out'));
  assert.deepEqual(log.entries().slice(before).map((entry) => [entry.level, entry.message.match(/\((.*)\)/)[1]]), [['warn', 'socket closed'], ['warn', 'timed out']]);
});

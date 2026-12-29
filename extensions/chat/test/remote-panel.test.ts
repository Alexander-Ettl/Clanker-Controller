'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { RemotePanel, daemonFor, sshHosts } = require('../lib/remote-panel.ts');

const tmp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-panel-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const fail = (code, message, data?) => Object.assign(new Error(message), { code, data });

/** The daemon's side, answered from a script. */
function fakeNodes(answers) {
  const calls = [];
  return Object.assign(new EventEmitter(), {
    available: true, known: [], version: '1.0.0', links: new Map(), calls,
    get(id) { return this.known.find((node) => node.id === id) || null; },
    async list() { return this.known; },
    async save(node) { const saved = { ...node, id: node.id || 'n1' }; this.known = [...this.known.filter((entry) => entry.id !== saved.id), saved]; return saved; },
    async remove(id) { this.known = this.known.filter((node) => node.id !== id); },
    async install(id, binaries) { calls.push(['install', binaries]); return answers.install?.(binaries); },
    async call(method) { calls.push([method]); return answers.check(); },
  });
}
const panelOf = (nodes, extra = {}) => { const terminals = []; return { terminals, panel: new RemotePanel({ nodes, fetchDaemon: async (platform) => `/cache/${platform}`, openTerminal: (...args) => terminals.push(args), confirmRemove: async () => true, ...extra }) }; };
const settled = async (panel) => { for (let i = 0; i < 50 && [...panel.status.values()].some((entry) => entry.busy); i++) await new Promise((resolve) => setImmediate(resolve)); };
const INFO = { platform: 'win32-x64', version: '1.0.0', tools: [{ agent: 'claude', signedIn: true }] };

test('adding a computer sets it up in one step, with a download when it runs another system', async () => {
  let installed = false;
  const nodes = fakeNodes({
    check: () => { if (!installed) throw fail('NODE_NOT_INSTALLED', 'Clanker is not on that computer.'); return INFO; },
    install: (binaries) => { if (!binaries?.['win32-x64']) throw fail('NODE_NO_BINARY', 'No build.', { platform: 'win32-x64' }); installed = true; },
  });
  const { panel } = panelOf(nodes);
  await panel.act({ action: 'save', node: { label: '', host: ' me@office ', port: '2222' } });
  await settled(panel);
  assert.deepEqual(nodes.calls, [['clanker/nodes.check'], ['install', undefined], ['install', { 'win32-x64': '/cache/win32-x64' }], ['clanker/nodes.check']]);
  const [row] = panel.view().nodes;
  assert.deepEqual([row.label, row.host, row.port, row.platform, row.problem, row.busy, row.update], ['me@office', 'me@office', 2222, 'win32-x64', null, '', false]);
});

test('an update is offered only to a computer that is behind this one', async () => {
  const nodes = fakeNodes({ check: () => INFO });
  const { panel } = panelOf(nodes);
  await panel.act({ action: 'save', node: { label: 'Office', host: 'office' } });
  await settled(panel);
  const offered = (mine) => { nodes.version = mine; return panel.view().nodes[0].update; };
  assert.deepEqual(['0.9.9', '1.0.0', '1.0.1', '1.10.0', ''].map(offered), [false, false, true, true, false]);
});

test('a problem stays visible and is never answered by installing something', async () => {
  const nodes = fakeNodes({ check: () => { throw fail('NODE_HOST_KEY', 'Confirm the fingerprint first.\nmore'); } });
  const { panel, terminals } = panelOf(nodes);
  await panel.act({ action: 'save', node: { label: 'Office', host: 'office' } });
  await settled(panel);
  assert.deepEqual(panel.view().nodes[0].problem, { code: 'NODE_HOST_KEY', text: 'Confirm the fingerprint first.' });
  assert.equal(nodes.calls.some(([name]) => name === 'install'), false);
  await panel.act({ action: 'terminal', nodeId: 'n1' });
  assert.deepEqual(terminals, [['Office', 'ssh', ['--', 'office']]]);
});

test('signing in runs the tool’s own sign-in over there, and nothing else can be started', async () => {
  const nodes = fakeNodes({ check: () => INFO });
  nodes.known = [{ id: 'n1', label: 'Office', host: 'me@office', port: 2222, platform: 'win32-x64' }];
  const { panel, terminals } = panelOf(nodes);
  await panel.act({ action: 'signIn', nodeId: 'n1', agent: 'codex' });
  for (const agent of ['sh', 'codex; rm -rf /', '--help']) await panel.act({ action: 'signIn', nodeId: 'n1', agent });
  assert.deepEqual(terminals, [['Office · sign in', 'ssh', ['-t', '-p', '2222', '--', 'me@office', '.clanker\\bin\\clankerd.exe sign-in codex']]]);
});

test('a build for another system is only used when it is the expected file', async (t) => {
  const dir = tmp(t), binDir = path.join(dir, 'bin'), cacheDir = path.join(dir, 'cache');
  const good = Buffer.from('the build');
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, 'manifest.json'), JSON.stringify({ release: '9.9.9', remoteDaemons: { 'linux-x64': { file: 'clankerd-linux-x64', sha256: crypto.createHash('sha256').update(good).digest('hex') } } }));
  let body = Buffer.from('something else');
  const urls = [];
  const download = async (url, { destFile }) => { urls.push(url); fs.writeFileSync(destFile, body); return { bytes: body.length, sha256: '' }; };
  const get = (platform, extra = {}) => daemonFor(platform, { binDir, cacheDir, download, ...extra });
  await assert.rejects(get('linux-x64'), /not the file this version of Clanker expects/);
  assert.deepEqual(fs.readdirSync(cacheDir), []);
  await assert.rejects(get('linux-x64', { downloads: false }), /organisation does not allow downloads/);
  await assert.rejects(get('darwin-arm64'), /no build for that computer/);
  body = good;
  const file = await get('linux-x64');
  assert.equal(await get('linux-x64'), file);
  assert.equal(urls.length, 2, 'the second time it is already here');
  assert.match(urls[0], /\/releases\/download\/v9\.9\.9\/clankerd-linux-x64$/);
});

test('addresses are offered from the SSH config without patterns and code hosts', (t) => {
  const file = path.join(tmp(t), 'config');
  fs.writeFileSync(file, 'Host server office-pc\n  HostName 10.0.0.2\nHost *\n  User me\nHost github.com\nhost lab?\nMatch host x\n');
  assert.deepEqual(sshHosts(file), ['server', 'office-pc']);
  assert.deepEqual(sshHosts(path.join(file, 'missing')), []);
});

test('a phone is invited with a code that disappears once it was used', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const nodes = fakeNodes({ check: () => INFO });
  nodes.known = [{ id: 'n1', label: 'Home', host: 'home' }];
  const web = { enabled: true, running: true, devices: [], invites: [] };
  const asked = [];
  nodes.link = () => ({ call: async (method, params) => {
    asked.push([method, params]);
    if (method === 'clanker/hub.autostart') return { on: false, possible: true, note: '' };
    if (params.action !== 'invite') return structuredClone(web);
    web.invites.push({ id: 'i1' });
    return { id: 'i1', code: 'AAAAA-BBBBB', url: 'http://100.64.0.7:8377/#pair=AAAAABBBBB', expiresAt: 1 };
  } });
  const { panel } = panelOf(nodes);
  const phone = () => panel.view().nodes[0].phone;
  await panel.act({ action: 'phone', nodeId: 'n1' });
  assert.equal(phone().web.running, true);
  await panel.act({ action: 'phoneSet', nodeId: 'n1', change: { reach: 'lan', devices: ['made up'] } });
  assert.deepEqual(asked.at(-1), ['clanker/hub.web', { action: 'set', reach: 'lan' }]);
  await panel.act({ action: 'phoneInvite', nodeId: 'n1', role: 'guest' });
  assert.equal(asked.find(([, params]) => params?.action === 'invite')[1].role, 'owner', 'guests are only invited from a chat');
  assert.match(phone().invite.qr, /^data:image\/svg\+xml,/);
  t.mock.timers.tick(2500);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(phone().invite, 'still waiting');
  web.invites = [];
  web.devices.push({ id: 'd1', name: 'Phone' });
  t.mock.timers.tick(2500);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(phone().invite, null);
  assert.equal(phone().web.devices.length, 1);

  const opened = [];
  panel.channelTools = { openPage: async (url) => { opened.push(url); } };
  await panel.act({ action: 'phoneOpen', nodeId: 'n1' });
  assert.deepEqual(opened, ['http://100.64.0.7:8377/#pair=AAAAABBBBB&auto=1']);

  nodes.link = () => ({ call: async () => { throw fail('UNKNOWN_METHOD', 'unknown'); } });
  await panel.act({ action: 'phone', nodeId: 'n1' });
  assert.match(phone().error, /too old/);
});

test('skills and instructions go along when asked, and are refreshed when that computer connects', async () => {
  const nodes = fakeNodes({ check: () => ({ on: true, there: 12, kept: ['.codex/AGENTS.md'] }) });
  nodes.known = [{ id: 'n1', label: 'Office', host: 'office' }, { id: 'n2', label: 'Other', host: 'other', personal: true }];
  const { panel } = panelOf(nodes);
  const row = (id) => panel.view().nodes.find((node) => node.id === id).personal;
  assert.deepEqual(row('n1'), { on: false, busy: false, error: '', there: null, kept: [] });
  nodes.emit('state', 'n1', 'online');
  assert.equal(nodes.calls.length, 0, 'nothing is copied before it was turned on');
  nodes.known[0].personal = true;
  await panel.act({ action: 'personal', nodeId: 'n1', on: true });
  assert.deepEqual(row('n1'), { on: true, busy: false, error: '', there: 12, kept: ['.codex/AGENTS.md'] });
  nodes.emit('state', 'n1', 'online');
  assert.equal(nodes.calls.length, 1, 'just done, so not again');
  nodes.emit('state', 'n2', 'online');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nodes.calls.length, 2);
  assert.equal(row('n2').there, 12);
});

test('a computer with an older Clanker says so instead of failing silently', async () => {
  const nodes = fakeNodes({ check: () => { throw fail('UNKNOWN_METHOD', 'unknown method'); } });
  nodes.known = [{ id: 'n1', label: 'Office', host: 'office' }];
  const { panel } = panelOf(nodes);
  await panel.act({ action: 'personal', nodeId: 'n1', on: true });
  assert.match(panel.view().nodes[0].personal.error, /Update it first/);
});

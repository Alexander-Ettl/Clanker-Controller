'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CliHub, providerBusy } = require('../lib/cli-tools.ts');

function fixture(overrides = {}) {
  let enabled = true, now = 100000;
  const calls = [];
  const hub = new CliHub({ store: { get: () => [] }, promptStore: { get: () => ({}) }, broadcast() {},
    autoUpdateEnabled: () => enabled, isBusy: () => false, now: () => now,
    updateCliImpl: async agent => { calls.push(agent); return { ok: true, message: 'Updated' }; },
    installedVersionImpl: async () => '2.0.0', releaseStatusImpl: async () => ({ latest: '2.0.0', error: null }), ...overrides });
  hub.versions = Object.fromEntries(['claude', 'codex', 'gemini'].map(agent => [agent, { version: '1.0.0', latest: '2.0.0', outdated: true }]));
  return { hub, calls, enable: value => { enabled = value; }, advance: ms => { now += ms; } };
}

test('provider activity protects only the busy provider, across chat windows and background runs', () => {
  for (const agent of ['claude', 'codex', 'gemini']) {
    const runs = [{ turn: {}, turnAgent: agent }];
    for (const target of ['claude', 'codex', 'gemini']) assert.equal(providerBusy(target, { runs }), agent === target);
  }
  assert.equal(providerBusy('claude', { runs: [{ remote: {} }] }), true);
  assert.equal(providerBusy('claude', { runs: [{ streamEngine: { hasBackgroundAgents: true }, activeAssistantMessage: { agent: 'codex' } }] }), true);
  assert.equal(providerBusy('codex', { runs: [{ externalCodexTurn: {} }] }), true);
  assert.equal(providerBusy('codex', { runs: [{ starting: true }] }), true);
  assert.equal(providerBusy('codex', { runs: [{ starting: true, startup: { agent: 'codex' } }] }), true);
  assert.equal(providerBusy('gemini', { runs: [{ starting: true, startup: { agent: 'codex' } }] }), false);
  assert.equal(providerBusy('codex', { runs: [{ turn: {} }] }), true, 'unknown dispatch protects every provider');
  assert.equal(providerBusy('codex', { runs: [{ queue: [{ modelId: 'auto' }] }] }), false);
  assert.equal(providerBusy('codex', { runs: [{ queue: [{ agentId: 'codex' }], queuePaused: true }] }), false);
});

test('recent typing protects an explicitly selected provider until the idle period expires', () => {
  const hosts = [{ activeAgent: 'codex', typingAt: 100 }];
  assert.equal(providerBusy('codex', { hosts, now: 30099 }), true);
  assert.equal(providerBusy('claude', { hosts, now: 30099 }), false);
  assert.equal(providerBusy('codex', { hosts, now: 30100 }), false);
  hosts.push({ activeAgent: 'auto', typingAt: 100 });
  assert.equal(providerBusy('claude', { hosts, now: 200 }), false);
  assert.equal(providerBusy('gemini', { hosts, now: 200 }), false);
  assert.equal(providerBusy('codex'), false);
});

test('pending Auto work allows other providers to update while the active provider waits until idle', async () => {
  const run = { turn: {}, turnAgent: 'claude', queue: [{ modelId: 'auto' }] };
  const f = fixture({ isBusy: agent => providerBusy(agent, { runs: [run] }) });
  await f.hub.autoUpdate();
  assert.deepEqual(f.calls, ['codex', 'gemini']);
  run.turn = null;
  await f.hub.autoUpdate();
  assert.deepEqual(f.calls, ['codex', 'gemini', 'claude']);
});

test('auto update skips busy, disconnected, current and unknown providers; reconsideration updates a newly idle provider', async () => {
  let busy = 'codex';
  const f = fixture({ isBusy: agent => agent === busy, accounts: { isEnabled: agent => agent !== 'gemini', enabledAgents: () => ['claude', 'codex'] } });
  await f.hub.autoUpdate();
  assert.deepEqual(f.calls, ['claude']);
  busy = null;
  await f.hub.autoUpdate();
  assert.deepEqual(f.calls, ['claude', 'codex']);
  assert.equal(f.hub.snapshot().versions.codex.outdated, false);
  f.hub.versions = { claude: { version: null, latest: '3.0.0', outdated: false } };
  await f.hub.autoUpdate();
  assert.equal(f.calls.length, 2);
});

test('toggle prevents automatic updates while manual update remains available', async () => {
  const f = fixture();
  f.enable(false);
  await f.hub.autoUpdate();
  assert.deepEqual(f.calls, []);
  await f.hub.update('codex');
  assert.deepEqual(f.calls, ['codex']);
  f.enable(true);
  await f.hub.autoUpdate();
  assert.deepEqual(f.calls, ['codex', 'claude', 'gemini']);
});

test('in-flight updates deduplicate manual and automatic requests and release the start-turn wait', async () => {
  let finish;
  const f = fixture({ updateCliImpl: () => new Promise(resolve => { finish = resolve; }) });
  f.hub.versions = { codex: f.hub.versions.codex };
  const pending = f.hub.autoUpdate();
  const wait = f.hub.updatePromises.get('codex');
  assert.equal(f.hub.update('codex'), wait);
  assert.equal(f.hub.snapshot().updating.codex.background, true);
  await f.hub.autoUpdate();
  await Promise.resolve();
  finish({ ok: true, message: 'Updated' });
  await pending;
  await wait;
  assert.equal(f.hub.updatePromises.size, 0);
  assert.deepEqual(f.hub.snapshot().updating, {});
});

test('failures stay manual, isolate providers, clear progress and back off for six hours', async () => {
  const calls = [];
  const f = fixture({ updateCliImpl: async agent => { calls.push(agent); throw new Error('Locked binary'); } });
  await f.hub.autoUpdate();
  assert.equal(calls.length, 3);
  assert.deepEqual(f.hub.snapshot().updating, {});
  assert.equal(f.hub.snapshot().notes.codex.ok, false);
  assert.equal(f.hub.snapshot().versions.codex.outdated, true);
  await f.hub.autoUpdate();
  assert.equal(calls.length, 3);
  await f.hub.update('codex');
  assert.equal(calls.length, 4, 'manual retry bypasses backoff');
  f.advance(6 * 60 * 60 * 1000);
  await f.hub.autoUpdate();
  assert.equal(calls.length, 7);
});

test('idle server cleanup completes before update and cleanup failure leaves the update manual', async () => {
  let release;
  const f = fixture({ beforeUpdate: () => new Promise(resolve => { release = resolve; }) });
  const pending = f.hub.update('codex');
  assert.deepEqual(f.calls, []);
  release();
  await pending;
  assert.deepEqual(f.calls, ['codex']);
  const failed = fixture({ beforeUpdate: async () => { throw new Error('Server still running'); } });
  await failed.hub.autoUpdate();
  assert.deepEqual(failed.calls, []);
  assert.equal(failed.hub.snapshot().versions.codex.outdated, true);
});

test('an external agy update clears stale version, update badge and already-in-progress error without auto-installing', async () => {
  let installed = '1.4.2';
  const snapshots = [];
  const f = fixture({ installedVersionImpl: async () => installed, broadcast: message => { if (message.type === 'cliStatus') snapshots.push(message); } });
  f.enable(false);
  f.hub.versions = { gemini: { version: installed, latest: '1.4.3', outdated: true } };
  f.hub.notes.gemini = { ok: false, text: 'Error: update already in progress' };
  await f.hub.refreshInstalled();
  assert.deepEqual(f.hub.snapshot().updates, ['gemini']);
  assert.equal(f.hub.snapshot().notes.gemini.ok, false, 'retain the failure while the binary is still old');
  installed = '1.4.3';
  await f.hub.refreshInstalled();
  assert.equal(f.hub.snapshot().versions.gemini.version, installed);
  assert.deepEqual(f.hub.snapshot().updates, []);
  assert.equal(f.hub.snapshot().notes.gemini, undefined);
  assert.deepEqual(snapshots.at(-1).updates, [], 'publish the refreshed state to webviews');
  assert.deepEqual(f.calls, [], 'status reconciliation never launches an updater');
});

test('local version refresh deduplicates reads and retains status on a failed read', async () => {
  let finish, calls = 0;
  const f = fixture({ installedVersionImpl: () => { calls++; return new Promise(resolve => { finish = resolve; }); } });
  f.hub.versions = { gemini: { version: '1.4.2', latest: '1.4.3', outdated: true } };
  const pending = f.hub.refreshInstalled();
  assert.equal(f.hub.refreshInstalled(), pending);
  assert.equal(calls, 1);
  finish(null);
  await pending;
  assert.equal(f.hub.snapshot().versions.gemini.version, '1.4.2');
  assert.equal(f.hub.snapshot().versions.gemini.outdated, true);
});

test('a delayed full version check cannot restore the old version after an update finishes', async () => {
  let finish;
  const f = fixture({ checkVersionsImpl: () => new Promise(resolve => { finish = resolve; }) });
  const pending = f.hub.check();
  await f.hub.update('gemini');
  finish({ gemini: { version: '1.0.0', latest: '2.0.0', outdated: true } });
  await pending;
  assert.equal(f.hub.snapshot().versions.gemini.version, '2.0.0');
  assert.equal(f.hub.snapshot().versions.gemini.outdated, false);
});

test('a delayed local version read cannot restore stale status after another check finishes', async () => {
  let finish;
  const f = fixture({ installedVersionImpl: () => new Promise(resolve => { finish = resolve; }),
    checkVersionsImpl: async () => ({ gemini: { version: '2.0.0', latest: '2.0.0', outdated: false } }) });
  f.hub.versions = { gemini: f.hub.versions.gemini };
  const pending = f.hub.refreshInstalled();
  await f.hub.check();
  finish('1.0.0');
  await pending;
  assert.equal(f.hub.snapshot().versions.gemini.version, '2.0.0');
  assert.equal(f.hub.snapshot().versions.gemini.outdated, false);
});

test('verified current version clears an updater error even if the follow-up release lookup fails', async () => {
  const f = fixture({ updateCliImpl: async () => ({ ok: false, message: 'Error: update already in progress' }),
    releaseStatusImpl: async () => ({ latest: null, error: 'Offline' }) });
  await f.hub.update('gemini');
  assert.equal(f.hub.snapshot().versions.gemini.latest, '2.0.0');
  assert.equal(f.hub.snapshot().versions.gemini.outdated, false);
  assert.equal(f.hub.snapshot().notes.gemini, undefined);
});

test('Claude release check follows autoUpdatesChannel in Claude settings (stable vs latest)', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const claude = require('../lib/providers/claude.ts');
  const { releaseStatus } = require('../lib/cli-tools.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-claude-channel-'));
  const prevDir = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = dir;
    assert.equal(claude.claudeUpdateChannel(), 'latest');
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ autoUpdatesChannel: 'stable' }));
    assert.equal(claude.claudeUpdateChannel(), 'stable');
    const seen = [];
    const status = await releaseStatus('claude', async (url) => {
      seen.push(url);
      return { ok: true, json: async () => ({ version: url.endsWith('/stable') ? '2.1.326' : '2.1.332' }) };
    });
    assert.equal(seen[0], 'https://registry.npmjs.org/@anthropic-ai/claude-code/stable');
    assert.deepEqual(status, { latest: '2.1.326', error: null });
    fs.writeFileSync(path.join(dir, 'settings.local.json'), JSON.stringify({ autoUpdatesChannel: 'latest' }));
    assert.equal(claude.claudeUpdateChannel(), 'latest', 'settings.local.json overrides settings.json');
  } finally {
    if (prevDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a CLI updater that exits 0 without upgrading surfaces a failure note instead of Update complete', async () => {
  const f = fixture({
    updateCliImpl: async () => ({ ok: true, message: '✔ Claude Code is up to date (2.1.326)' }),
    installedVersionImpl: async () => '2.1.326',
    releaseStatusImpl: async () => ({ latest: '2.1.332', error: null }),
  });
  f.hub.versions = { claude: { version: '2.1.326', latest: '2.1.332', outdated: true } };
  await f.hub.update('claude');
  const snap = f.hub.snapshot();
  assert.equal(snap.versions.claude.outdated, true);
  assert.equal(snap.notes.claude.ok, false);
  assert.match(snap.notes.claude.text, /up to date.*still v2\.1\.326.*latest v2\.1\.332/i);
});

// A process fixture records each invocation; running a live Grok binary, installer
// or network lookup in this suite is never necessary.
const grokBinary = '/fixture/grok';
const currentGrok = '1.0.106';
const latestGrok = '1.0.110';
const checkGrokArgs = ['--no-auto-update', 'update', '--check', '--json'];
const installGrokArgs = ['--no-auto-update', 'update'];
const cliResult = (overrides = {}) => ({ ok: true, code: 0, stdout: '', stderr: '', timedOut: false, signal: null, spawnError: null, ...overrides });
const grokStatus = (overrides = {}) => cliResult({ stdout: JSON.stringify({
  currentVersion: currentGrok, latestVersion: latestGrok, updateAvailable: true, installer: 'internal', channel: 'stable', error: null, ...overrides,
}) });
function fakeGrok(steps) {
  let index = 0;
  return {
    run: async (file, args, timeout, onLine, input, agent) => {
      assert.equal(file, grokBinary);
      assert.equal(agent, 'grok');
      assert.equal(input, '');
      const [expected, result, lines = []] = steps[index++] || [];
      assert.deepEqual(args, expected, 'no unplanned process call');
      assert.equal(timeout, expected.length === 4 ? 20000 : 180000);
      lines.forEach(line => onLine?.(line));
      return result;
    },
    done: () => assert.equal(index, steps.length),
  };
}
const { checkGrokUpdate, updateGrok } = require('../lib/cli-tools.ts');

test('Grok uses the selected binary, reported channel and full semver, not global npm latest', async () => {
  const mock = fakeGrok([[checkGrokArgs, grokStatus({
    channel: 'alpha', currentVersion: '1.0.110-alpha.1', latestVersion: '1.0.110', updateAvailable: true,
  })]]);
  const actual = await checkGrokUpdate(grokBinary, mock.run);
  assert.deepEqual(actual, { installer: 'internal', version: '1.0.110-alpha.1', latest: '1.0.110', outdated: true, error: null });
  mock.done();
});

test('Grok no-op does not launch an updater even when the channel reports a higher but policy-blocked release', async () => {
  const mock = fakeGrok([[checkGrokArgs, grokStatus({ updateAvailable: false })]]);
  const result = await updateGrok(grokBinary, undefined, mock.run);
  assert.equal(result.ok, true);
  assert.match(result.message, /no update available.*1\.0\.106/i);
  assert.equal(result.verifiedStatus.outdated, false);
  mock.done();
});

test('Grok updates the same installation, verifies the post-update version and hides raw process output', async () => {
  const mock = fakeGrok([
    [checkGrokArgs, grokStatus()],
    [installGrokArgs, cliResult(), ['Downloading package in /fixture/bin', 'Installing now', 'file details withheld']],
    [checkGrokArgs, grokStatus({ currentVersion: latestGrok, updateAvailable: false })],
  ]);
  const progress = [];
  const result = await updateGrok(grokBinary, line => progress.push(line), mock.run);
  assert.deepEqual(progress, ['Downloading Grok…', 'Installing Grok…']);
  assert.deepEqual(result, { ok: true, message: 'Grok updated to 1.0.110.',
    verifiedStatus: { version: latestGrok, latest: latestGrok, outdated: false, error: null } });
  mock.done();
});

test('Grok process failure clears the in-progress state and permits a fresh retry', async () => {
  const mock = fakeGrok([
    [checkGrokArgs, grokStatus()],
    [installGrokArgs, cliResult({ ok: false, timedOut: true, code: null, stderr: '/fixture/private' })],
    [checkGrokArgs, grokStatus()],
    [checkGrokArgs, grokStatus()],
    [installGrokArgs, cliResult()],
    [checkGrokArgs, grokStatus({ currentVersion: latestGrok, updateAvailable: false })],
  ]);
  const f = fixture({ updateCliImpl: (_agent, onLine) => updateGrok(grokBinary, onLine, mock.run),
    installedVersionImpl: () => { throw new Error('verified Grok status should avoid a separate poll'); },
    releaseStatusImpl: () => { throw new Error('verified Grok status should avoid a separate poll'); } });
  f.hub.versions = { grok: { version: currentGrok, latest: latestGrok, outdated: true, error: null } };
  await f.hub.update('grok');
  let snap = f.hub.snapshot();
  assert.equal(snap.updating.grok, undefined);
  assert.equal(snap.notes.grok.ok, false);
  assert.match(snap.notes.grok.text, /timed out.*retry/i);
  assert.doesNotMatch(snap.notes.grok.text, /fixture/);
  assert.deepEqual(snap.updates, ['grok']);
  await f.hub.update('grok');
  snap = f.hub.snapshot();
  assert.equal(snap.updating.grok, undefined);
  assert.equal(snap.notes.grok.ok, true);
  assert.equal(snap.versions.grok.version, latestGrok);
  assert.deepEqual(snap.updates, []);
  mock.done();
});

test('Grok does not claim success when the updater exits 0 but the version is unchanged or unreadable', async () => {
  for (const [resultAfter, message] of [
    [grokStatus(), /still on 1\.0\.106/],
    [cliResult({ stdout: 'could not parse' }), /version could not be verified/],
    [grokStatus({ currentVersion: '1.0.110', installer: 'npm', updateAvailable: false }), /could not be verified|still/i],
  ]) {
    const mock = fakeGrok([[checkGrokArgs, grokStatus()], [installGrokArgs, cliResult()], [checkGrokArgs, resultAfter]]);
    const result = await updateGrok(grokBinary, undefined, mock.run);
    assert.equal(result.ok, false);
    assert.match(result.message, message);
    mock.done();
  }
});

test('unknown version, npm probe errors, and WinGet never switch installers or start a write', async () => {
  for (const [probe, advice] of [
    [grokStatus({ currentVersion: null }), /could not confirm/],
    [grokStatus({ installer: null }), /did not identify its installer/],
    [grokStatus({ installer: 'npm', latestVersion: null, error: 'program not found (os error 2)' }), /Node\.js and npm on PATH/],
    [grokStatus({ installer: 'winget' }), /WinGet/],
  ]) {
    const mock = fakeGrok([[checkGrokArgs, probe]]);
    const result = await updateGrok(grokBinary, undefined, mock.run);
    assert.equal(result.ok, false);
    assert.equal(result.verifiedStatus.outdated, false);
    assert.match(result.message, advice);
    mock.done();
  }
});

test('Grok uses the matching npm/Node prefix for a positively identified POSIX npm install', { skip: process.platform === 'win32' }, () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { headlessEnv } = require('../lib/binary-locator.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-npm-'));
  const bin = path.join(root, 'bin');
  const pkg = path.join(root, 'lib', 'node_modules', '@xai-official', 'grok', 'bin');
  const before = process.env.PATH;
  try {
    fs.mkdirSync(bin);
    fs.mkdirSync(pkg, { recursive: true });
    const target = path.join(pkg, 'grok');
    // These are inert fixtures. They are never executed.
    for (const file of [target, path.join(bin, 'node'), path.join(bin, 'npm')]) fs.writeFileSync(file, '', { mode: 0o755 });
    const npmGrok = path.join(bin, 'grok');
    fs.symlinkSync(target, npmGrok);
    process.env.PATH = ['/fixture/other-node/bin', bin].join(path.delimiter);
    assert.deepEqual(headlessEnv(npmGrok), {
      PATH: [bin, '/fixture/other-node/bin'].join(path.delimiter), GROK_MANAGED_BY_NPM: '1',
    });
    fs.unlinkSync(npmGrok);
    fs.writeFileSync(npmGrok, '', { mode: 0o755 });
    assert.equal(headlessEnv(npmGrok).GROK_MANAGED_BY_NPM, undefined);
  } finally {
    if (before === undefined) delete process.env.PATH;
    else process.env.PATH = before;
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('a Windows npm shim that runs a native program resolves to that program', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { resolveShim } = require('../lib/binary-locator.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-npm-shim-'));
  const shim = path.join(dir, 'claude.cmd');
  const relative = 'node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe';
  const program = path.join(dir, relative);
  try {
    // As npm writes it for Claude Code 2.1.358.
    fs.writeFileSync(shim, '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\' + relative + '"   %*\r\n');
    assert.equal(resolveShim(shim), null, 'not there yet: npm is still installing');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '');
    assert.deepEqual(resolveShim(shim), { command: program, args: [] });
  } finally { fs.rmSync(dir, { force: true, recursive: true }); }
});

test('Grok Windows npm shim resolves the official extensionless launcher through adjacent Node', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { resolveShim } = require('../lib/binary-locator.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-npm-shim-'));
  const shim = path.join(dir, 'grok.cmd');
  const node = path.join(dir, 'node.exe');
  const relative = 'node_modules\\@xai-official\\grok\\bin\\grok';
  const launcher = path.join(dir, relative);
  try {
    fs.mkdirSync(path.dirname(launcher), { recursive: true });
    fs.writeFileSync(launcher, '');
    fs.writeFileSync(node, '');
    fs.writeFileSync(shim, '"%_prog%" "%dp0%\\' + relative + '" %*');
    assert.deepEqual(resolveShim(shim), { command: node, args: [launcher] });
    fs.writeFileSync(shim, '"%_prog%" "%dp0%\\node_modules\\unrelated\\bin\\program" %*');
    assert.equal(resolveShim(shim), null);
  } finally { fs.rmSync(dir, { force: true, recursive: true }); }
});

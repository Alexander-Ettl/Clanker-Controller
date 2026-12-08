'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const {
  resolveLinuxDesktopUri,
  summarizeActivity,
  createTaskbarBridge,
  LINUX_DBUS_BRIDGE,
  WIN32_TASKBAR_BRIDGE,
} = require('../lib/taskbar-status.js');

test('resolveLinuxDesktopUri selects matching .desktop file for VS Code, Insiders, and Antigravity', () => {
  const existing = new Set([
    '/home/u/.local/share/applications/antigravity-ide.desktop',
    '/usr/share/applications/code.desktop',
    '/usr/share/applications/code-insiders.desktop',
  ]);
  const existsSync = (p) => existing.has(p);

  assert.equal(resolveLinuxDesktopUri('Visual Studio Code', { existsSync, homeDir: '/home/u' }), 'application://code.desktop');
  assert.equal(resolveLinuxDesktopUri('Visual Studio Code - Insiders', { existsSync, homeDir: '/home/u' }), 'application://code-insiders.desktop');
  assert.equal(resolveLinuxDesktopUri('Antigravity IDE', { existsSync, homeDir: '/home/u' }), 'application://antigravity-ide.desktop');
});

test('summarizeActivity reports idle, single running tool, multi-run, and prioritizes approvals/gates over running', () => {
  // 1. Idle
  const idle = summarizeActivity({ runs: [], routines: [] });
  assert.equal(idle.state, 'idle');
  assert.equal(idle.statusBar.visible, false);
  assert.deepEqual(idle.taskbar, { state: 'idle', count: 0, runningCount: 0 });

  // 2. Single running tool
  const runningOne = summarizeActivity({
    runs: [{
      chat: { id: 'c1', title: 'Rust Slice 2' },
      state: 'running',
      pending: new Map(),
      waitingQuestion: null,
      activeToolName: 'edit_file',
    }],
  });
  assert.equal(runningOne.state, 'running');
  assert.equal(runningOne.statusBar.visible, true);
  assert.equal(runningOne.statusBar.text, '$(loading~spin) Clanker · edit_file');
  assert.equal(runningOne.statusBar.warning, false);
  assert.equal(runningOne.statusBar.targetChatId, 'c1');
  assert.deepEqual(runningOne.taskbar, { state: 'running', count: 0, runningCount: 1 });

  // 3. Multiple running chats
  const runningMany = summarizeActivity({
    runs: [
      { chat: { id: 'c1', title: 'Lane 1' }, state: 'running', pending: new Map(), activeToolName: 'Bash' },
      { chat: { id: 'c2', title: 'Lane 2' }, state: 'running', pending: new Map(), activeToolName: 'Read' },
    ],
  });
  assert.equal(runningMany.statusBar.text, '$(loading~spin) Clanker · 2 running');
  assert.equal(runningMany.taskbar.runningCount, 2);

  // 4. Approval & routine gate override running state with warning highlight and numeric badge count
  const approval = summarizeActivity({
    runs: [
      { chat: { id: 'c1', title: 'Main chat' }, state: 'waiting', pending: new Map([['a1', {}]]), waitingQuestion: null },
      { chat: { id: 'c2', title: 'Worker' }, state: 'running', pending: new Map(), activeToolName: 'run_command' },
    ],
    routines: [
      { parentChatId: 'c3', title: 'Slice 2', status: 'awaiting_gate_trust', lanes: {} },
    ],
  });
  assert.equal(approval.state, 'approval');
  assert.equal(approval.statusBar.warning, true);
  assert.equal(approval.statusBar.text, '$(bell-dot) Clanker · 2 approvals');
  assert.deepEqual(approval.taskbar, { state: 'approval', count: 2, runningCount: 1 });
});

test('createTaskbarBridge lazily spawns on Linux/Windows, deduplicates payloads, clears on disable, and exits cleanly on dispose', () => {
  for (const platform of ['linux', 'win32']) {
    const spawned = [];
    const lines = [];
    const fakeSpawn = (cmd, args, opts) => {
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdin.on('data', (chunk) => {
        for (const l of chunk.toString('utf8').split('\n').filter(Boolean)) lines.push(JSON.parse(l));
      });
      proc.killed = false;
      proc.kill = () => { proc.killed = true; proc.emit('exit', 0); };
      proc.unref = () => {};
      spawned.push({ cmd, args, opts, proc });
      return proc;
    };

    let isEnabled = true;
    const bridge = createTaskbarBridge({
      platform,
      appName: 'Visual Studio Code',
      spawnFn: fakeSpawn,
      enabled: () => isEnabled,
      idleExitMs: 60_000,
    });

    // Idle never spawns a helper process
    bridge.update({ state: 'idle', count: 0 });
    assert.equal(spawned.length, 0, `${platform}: idle must not spawn helper`);

    // Running spawns once and writes running payload
    bridge.update({ state: 'running', count: 0 });
    bridge.update({ state: 'running', count: 0 }); // duplicate ignored
    assert.equal(spawned.length, 1, `${platform}: spawned once`);
    assert.equal(spawned[0].cmd, platform === 'linux' ? 'python3' : 'powershell.exe');
    assert.equal(lines.length, 1);
    assert.equal(lines[0].state, 'running');

    // Approval sends count badge
    bridge.update({ state: 'approval', count: 2 });
    assert.equal(lines.length, 2);
    assert.equal(lines[1].state, 'approval');
    assert.equal(lines[1].count, 2);

    // Turning off setting sends idle clear
    isEnabled = false;
    bridge.update({ state: 'approval', count: 2 });
    assert.equal(lines.length, 3);
    assert.equal(lines[2].state, 'idle');

    // Dispose sends quit cleanly
    bridge.dispose();
    assert.equal(lines.at(-1).cmd, 'quit');
  }
});

test('OS taskbar helpers use smooth loading circles instead of choppy progress-bar sweeps', () => {
  assert.match(LINUX_DBUS_BRIDGE, /org\.kde\.JobViewServerV2/, 'Linux helper registers KDE native indeterminate spinner');
  assert.match(LINUX_DBUS_BRIDGE, /org\.kde\.JobViewV3/, 'Linux helper updates & terminates KDE JobView cleanly');
  assert.doesNotMatch(LINUX_DBUS_BRIDGE, /waves\s*=/, 'choppy 0.85s Unity progress sweep is removed');
  assert.match(WIN32_TASKBAR_BRIDGE, /DrawArc/, 'Windows helper draws a circular loading ring overlay');
  assert.doesNotMatch(WIN32_TASKBAR_BRIDGE, /TBPF_INDETERMINATE/, 'Windows helper replaces blocky progress bar sweep');
});

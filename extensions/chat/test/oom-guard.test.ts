'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { OomGuard, unitOf, AGENT_SLICE, RUNAWAY_CHILD_ADJ, HELPER_ADJ } = require('../lib/oom-guard.ts');

const USER = '/user.slice/user-1000.slice/user@1000.service';
const EDITOR = `${USER}/app.slice/app-code-466155.scope`;
const AGENT_SCOPE = `${USER}/${AGENT_SLICE}/clanker-agent-claude-10-1.scope`;

function fakeSystem({ floor = 100, memTotalKb = 16000000, memAvailableKb = 8000000, editorUnit = EDITOR, extraProcs = [] } = {}) {
  const files = new Map();
  const procs = [
    [10, 11, editorUnit, '/opt/vscode/code --type=utility --utility-sub-type=node.mojom.NodeService', 200, 300],
    [11, 1, editorUnit, '/opt/vscode/code', 200, 200],
    [12, 11, editorUnit, '/opt/vscode/code --type=renderer', 300, 250],
    [13, 10, editorUnit, '/opt/vscode/code ms-python.vscode-pylance-2026.4.1/dist/server.bundle.js', 200, 500],
    [14, 10, editorUnit, '/home/user/.local/bin/claude -p --input-format stream-json', 200, 250],
    [15, 14, editorUnit, '/bin/bash -c grep -rn tsserver vscode-pylance src', 200, 10],
    [20, 1, `${USER}/app.slice/app-ChatGPT-77.scope`, '/usr/lib/chatgpt/ChatGPT', 300, 200],
    [21, 1, `${USER}/app.slice/app-bitwarden@abc.service`, '/opt/Bitwarden/bitwarden-app', 300, 120],
    [22, 1, `${USER}/app.slice/app-org.kde.konsole@1.service`, '/usr/bin/konsole', 200, 80],
    [23, 1, `${USER}/session.slice/plasma-plasmashell.service`, '/usr/bin/plasmashell', 200, 300],
    [24, 1, `${USER}/app.slice/nextcloud-readonly.service`, '/usr/bin/rclone mount nextcloud:', 200, 60],
    [25, 1, `${USER}/app.slice/app-snapstore-9.scope`, '/snap/snapd', -900, 40],
    ...extraProcs,
  ];
  for (const [pid, ppid, cgroup, cmdline, adj, rssMb = 20] of procs) {
    files.set(`/proc/${pid}/cgroup`, `0::${cgroup}\n`);
    files.set(`/proc/${pid}/cmdline`, cmdline.split(' ').join('\0'));
    files.set(`/proc/${pid}/oom_score_adj`, `${adj}\n`);
    files.set(`/proc/${pid}/stat`, `${pid} (x) S ${ppid} ${Array(17).fill(1).join(' ')} 1000${pid} 0`);
    const pages = Math.round((rssMb * 1024) / 4);
    files.set(`/proc/${pid}/statm`, `${pages * 2} ${pages} 0 0 0 0 0\n`);
  }
  files.set('/proc/meminfo', `MemTotal: ${memTotalKb} kB\nMemAvailable: ${memAvailableKb} kB\n`);
  const writes = [];
  const fs = {
    readdirSync: (dir) => { assert.equal(dir, '/proc'); return [...new Set([...files.keys()].map((key) => key.split('/')[2]))]; },
    readFileSync: (file) => { if (!files.has(file)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(file); },
    writeFileSync: (file, value) => {
      if (/^\/proc\/\d+\/oom_score_adj$/.test(file) && Number(value) < floor) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      writes.push([file, String(value)]);
      files.set(file, String(value));
    },
    existsSync: (file) => files.has(file),
    mkdirSync: () => {},
  };
  const adj = (pid) => Number(files.get(`/proc/${pid}/oom_score_adj`));
  return { fs, files, writes, adj };
}

function guard(system, extra = {}) {
  const execs = [];
  const g = new OomGuard({
    fs: system.fs,
    platform: 'linux',
    selfPid: 10,
    totalMem: () => 16000000 * 1024,
    freeMem: () => 8000000 * 1024,
    configDir: '/home/user/.config/systemd/user',
    runtimeDir: '/run/user/1000/systemd/user',
    exec: (file, args, _options, done) => { execs.push([file, ...args]); done?.(null); },
    hasWork: () => false,
    ...extra,
  });
  return { g, execs };
}

test('editor core and agent CLIs drop to floor; language servers go to 500; child tools go above the desktop and runaway tools to 800', () => {
  const system = fakeSystem({
    extraProcs: [
      [16, 14, AGENT_SCOPE, '/usr/bin/node test/leak.mjs', 200, 4500],
    ],
  });
  const { g } = guard(system);
  g.tick();
  assert.deepEqual([10, 11, 12, 14].map(system.adj), [100, 100, 100, 100], 'extension host, main, renderer and direct agent CLI at the floor');
  assert.equal(system.adj(13), HELPER_ADJ, 'Pylance is the first editor helper the kernel may take');
  assert.equal(system.adj(15), HELPER_ADJ, 'a small tool call goes before the desktop (200), whose value it would otherwise undercut');
  assert.equal(system.adj(16), RUNAWAY_CHILD_ADJ, 'runaway child tool (>20% RAM) goes to 800 so kernel kills it before editor or desktop apps');
  assert.deepEqual([20, 21, 22, 23, 24, 25].map(system.adj), [300, 300, 200, 200, 200, -900], 'no work: other apps keep their values');
});

test('while prompts run or wait, launched apps become the first choice, and get their own values back afterwards', () => {
  const system = fakeSystem();
  let work = true;
  const { g } = guard(system, { hasWork: () => work });
  g.tick();
  assert.equal(system.adj(20), 1000, 'ChatGPT');
  assert.equal(system.adj(21), 1000, 'Bitwarden');
  assert.equal(system.adj(22), 200, 'a terminal may run your work');
  assert.equal(system.adj(23), 200, 'the desktop shell would take the editor down with it');
  assert.equal(system.adj(24), 200, 'a user service, not a launched app');
  assert.equal(system.adj(25), -900, 'a value root lowered stays');
  work = false;
  g.tick();
  assert.deepEqual([system.adj(20), system.adj(21)], [300, 300], 'restored to what they had');
});

test('a pid reused by another process is not "restored"', () => {
  const system = fakeSystem();
  let work = true;
  const { g } = guard(system, { hasWork: () => work });
  g.tick();
  system.files.set('/proc/20/stat', `20 (y) S 1 ${Array(17).fill(1).join(' ')} 999999 0`);
  work = false;
  g.tick();
  assert.equal(system.adj(20), 1000, 'left alone: it is not the process that was raised');
});

test('drop-ins: written with OOMPolicy=continue and MemoryHigh/MemoryMax/MemorySwapMax for editor and clanker-agents.slice', () => {
  const system = fakeSystem();
  const { g, execs } = guard(system, { maxRamPercent: () => 95 });
  assert.equal(g.ensureDropIns(), true);
  const scope = system.files.get('/home/user/.config/systemd/user/app-code-.scope.d/50-clanker-keep-running.conf');
  const service = system.files.get('/home/user/.config/systemd/user/app-code@.service.d/50-clanker-keep-running.conf');
  const slice = system.files.get(`/home/user/.config/systemd/user/${AGENT_SLICE}.d/50-clanker-memory.conf`);
  assert.match(scope, /\[Scope\]\nOOMPolicy=continue\nMemoryHigh=85%\nMemoryMax=95%\nMemorySwapMax=\d+M\n$/);
  assert.match(service, /\[Service\]\nOOMPolicy=continue\nMemoryHigh=85%\nMemoryMax=95%\nMemorySwapMax=\d+M\n$/);
  assert.match(slice, /\[Slice\]\nMemoryHigh=80%\nMemoryMax=90%\nMemorySwapMax=\d+M\n$/);
  assert.deepEqual(execs, [['systemctl', '--user', 'daemon-reload']]);
  assert.equal(g.ensureDropIns(), false, 'unchanged files');
  assert.equal(execs.length, 1);
});

test('an editor started outside the launcher gets a drop-in for its own unit, in the runtime directory', () => {
  const system = fakeSystem({ editorUnit: `${USER}/app.slice/app-org.kde.konsole@1.service/tab.scope` });
  const { g } = guard(system);
  g.ensureDropIns();
  const runtimeDropIn = system.files.get('/run/user/1000/systemd/user/tab.scope.d/50-clanker-keep-running.conf');
  assert.match(runtimeDropIn, /\[Scope\]\nOOMPolicy=continue\nMemoryHigh=85%\nMemoryMax=95%/);
});

test('wrapSpawn isolates Linux agent CLIs in memory-capped clanker-agents.slice scopes when supported', () => {
  const system = fakeSystem({ memTotalKb: 16000000, memAvailableKb: 10000000 });
  const { g } = guard(system, { maxRamPercent: () => 95 });
  // Before probing succeeds, falls back directly.
  const plain = g.wrapSpawn('/usr/bin/claude', ['-p'], { label: 'claude' });
  assert.equal(plain.command, '/usr/bin/claude');
  assert.equal(plain.scopeUnit, null);

  g.probeScope();
  assert.equal(g.scopeSupported, true);
  const wrapped = g.wrapSpawn('/usr/bin/claude', ['-p', '--verbose'], { label: 'claude' });
  assert.equal(wrapped.command, 'systemd-run');
  assert.ok(wrapped.scopeUnit.startsWith('clanker-agent-claude-'));
  assert.ok(wrapped.args.includes(`--slice=${AGENT_SLICE}`));
  assert.ok(wrapped.args.includes('OOMPolicy=continue'));
  assert.ok(wrapped.args.some((a) => /^MemoryMax=\d+M$/.test(a)));
  assert.ok(wrapped.args.some((a) => /^MemorySwapMax=\d+M$/.test(a)));
  assert.deepEqual(wrapped.args.slice(-4), ['--', '/usr/bin/claude', '-p', '--verbose']);
});

test('active memory watchdog trims caches at 85% and stops the largest runaway child tool at 95%', () => {
  const system = fakeSystem({
    memTotalKb: 16000000,
    memAvailableKb: 2000000,
    extraProcs: [
      [16, 14, AGENT_SCOPE, '/usr/bin/node ai-chat-panel/test/cad-3d-tools.mjs', 200, 9500],
      [17, 14, AGENT_SCOPE, '/usr/bin/chrome-headless', 200, 300],
    ],
  });
  let released = 0;
  const trimCalls = [];
  const signals = [];
  const stops = [];
  let clock = 20000;
  const { g } = guard(system, {
    maxRamPercent: () => 95,
    releaseIdle: () => ++released,
    trimMemory: (opts) => trimCalls.push(opts),
    listAgentPids: () => [14],
    signal: (pid, sig) => signals.push([pid, sig]),
    onEmergencyStop: (info) => stops.push(info),
    now: () => clock,
  });

  g.checkMemory();
  assert.equal(released, 1);
  assert.deepEqual(trimCalls, [{ critical: false }]);
  assert.equal(signals.length, 0);

  clock += 15000;
  g.checkMemory();
  assert.equal(trimCalls.length, 1);

  system.files.set('/proc/meminfo', 'MemTotal: 16000000 kB\nMemAvailable: 500000 kB\n');
  g.checkMemory();
  assert.deepEqual(trimCalls, [{ critical: false }, { critical: true }]);
  assert.deepEqual(signals, [[16, 'SIGTERM']]);
  assert.equal(stops.length, 1);
  assert.equal(stops[0].pid, 16);
  assert.equal(stops[0].name, 'node');
  assert.equal(stops[0].maxRamPercent, 95);
});

test('emergency stop never picks the daemon that carries the running turns', () => {
  const system = fakeSystem({
    memTotalKb: 16000000,
    memAvailableKb: 400000,
    extraProcs: [
      [18, 1, EDITOR, '/repo/extensions/chat/bin/linux-x64/clankerd --shared --state-file /run/user/1000/clankerd/session.json', 200, 900],
      [19, 14, EDITOR, '/usr/bin/node build.mjs', 200, 200],
    ],
  });
  system.files.delete('/proc/13/cmdline'); // no language server to stop either
  const signals = [];
  const { g } = guard(system, { maxRamPercent: () => 95, listAgentPids: () => [18, 14], signal: (pid) => signals.push(pid), now: () => 50000 });
  g.checkMemory();
  assert.deepEqual(signals, [19]);
  g.tick();
  assert.equal(system.adj(18), 100, 'the daemon is shielded like the editor');
});

// 2026-12-27: a test started 80 copies of clankerd below an agent. They had the service's name, so they were shielded and
// never stopped, and the kernel took the desktop instead, three times.
const testCopies = (count, cgroup) => Array.from({ length: count }, (_, i) => [100 + i, 41, cgroup, `/target/debug/clankerd --socket /tmp/clanker-remote-${i}/d.sock --idle-timeout-ms 0`, 100, 250]);
const crash = (cgroup = EDITOR) => [
  [40, 1, EDITOR, '/repo/extensions/chat/bin/linux-x64/clankerd --shared --state-file /run/user/1000/clankerd/session.json', 200, 40],
  [30, 40, cgroup, '/home/user/.local/bin/claude -p --input-format stream-json', 200, 250],
  [41, 30, cgroup, '/usr/bin/node --test remote-chat.test.ts', 100, 90],
  [42, 30, cgroup, '/usr/bin/node mcp-server.js', 100, 140],
  ...testCopies(40, cgroup),
];

test('a test copy of clankerd is a tool: the kernel takes it before the desktop, and the emergency stop ends the whole command', () => {
  const system = fakeSystem({ memTotalKb: 16000000, memAvailableKb: 400000, extraProcs: crash() });
  const signals = [], stops = [];
  const { g } = guard(system, { signal: (pid, sig) => signals.push([pid, sig]), onEmergencyStop: (info) => stops.push(info), now: () => 50000 });
  g.tick();
  assert.ok(system.adj(139) > system.adj(23) && system.adj(41) > system.adj(23), 'after the tools, not before them, comes the desktop shell');
  assert.deepEqual([system.adj(40), system.adj(30)], [100, 100], 'the real service and the agent stay shielded');
  g.checkMemory();
  assert.deepEqual(signals.map(([pid]) => pid).sort((a, b) => a - b), [41, ...Array.from({ length: 40 }, (_, i) => 100 + i)], 'the command with all its processes; not the agent, its other tools or the service');
  assert.deepEqual([stops.length, stops[0].name, stops[0].rssMb], [1, 'node', 10090]);
});

test('orphans of an agent in its slice are tools too, but the shared service never is', () => {
  const system = fakeSystem({ extraProcs: [
    [50, 1, AGENT_SCOPE, '/target/debug/clankerd --socket /tmp/x/d.sock', 100, 250],
    [51, 1, AGENT_SCOPE, '/repo/bin/linux-x64/clankerd --shared --state-file /run/user/1000/clankerd/session.json', 200, 40],
  ] });
  guard(system).g.tick();
  assert.deepEqual([system.adj(50), system.adj(51)], [HELPER_ADJ, 100]);
});

test('an agent that the service started moves into the limited slice once, with its tools', () => {
  const system = fakeSystem({ extraProcs: [...crash(), [60, 1, EDITOR, '/home/user/.local/bin/claude', 200, 100]] });
  let failing = 1;
  const { g, execs } = guard(system, { listAgentPids: () => [], exec: (file, args, _options, done) => { execs.push([file, ...args]); done?.(file === 'busctl' && args.includes('41') && failing-- > 0 ? new Error('No such process') : null); } });
  const moves = () => execs.filter(([file]) => file === 'busctl').map((args) => { const at = args.indexOf('au'); return args.slice(at + 2, at + 2 + Number(args[at + 1])).map(Number); });
  g.tick();
  g.tick();
  const all = [30, 41, 42, ...Array.from({ length: 40 }, (_, i) => 100 + i)];
  const byService = moves().filter((pids) => pids.includes(30));
  assert.deepEqual(byService.map((pids) => pids.length), [all.length, 1], 'all of it; when a tool ended meanwhile, the agent alone; and not again');
  assert.deepEqual([...byService[0]].sort((a, b) => a - b), all.sort((a, b) => a - b));
  assert.ok(!moves().some((pids) => pids.includes(60) || pids.includes(40) || pids.includes(10)), 'not a CLI you run in a terminal, not the service, not the editor');
});

test('agents together may use what the rest of the system leaves below the limit', () => {
  const system = fakeSystem({ memTotalKb: 16384000, memAvailableKb: 8192000, extraProcs: crash(AGENT_SCOPE) });
  const stat = (mb) => system.files.set(`/sys/fs/cgroup${USER}/${AGENT_SLICE}/memory.stat`, `anon ${mb * 1048576}\nfile ${5000 * 1048576}\nshmem ${1000 * 1048576}\n`);
  stat(2000);
  const { g, execs } = guard(system, { maxRamPercent: () => 95 });
  g.scopeProbed = true;
  const caps = () => execs.filter((args) => args.includes('set-property')).map((args) => args.at(-1));
  g.tick();
  // 16000 MB, 8000 used, 3000 of it by agents: the others need 5000, so 15200 - 5000 stays for agents.
  assert.deepEqual(caps(), ['MemoryMax=10200M']);
  g.tick();
  assert.equal(caps().length, 1, 'unchanged');
  system.files.set('/proc/meminfo', 'MemTotal: 16384000 kB\nMemAvailable: 4096000 kB\n');
  g.tick();
  assert.equal(caps().at(-1), 'MemoryMax=6200M', 'other apps grew by 4000 MB');
  system.files.set('/proc/meminfo', 'MemTotal: 16384000 kB\nMemAvailable: 100000 kB\n');
  g.tick();
  assert.equal(caps().at(-1), 'MemoryMax=3128M', 'never below what they use');
  g.enabled = () => false;
  g.tick();
  assert.equal(caps().at(-1), 'MemoryMax=infinity');
});

test('emergency stop strips space-joined Chromium renderer flags from info.name', () => {
  const chromiumCmd = '/opt/pw/chrome-headless-shell --type=renderer --headless=old --no-sandbox --disable-dev-shm-usage --disable-gpu';
  const system = fakeSystem({
    memTotalKb: 16000000,
    memAvailableKb: 400000,
    extraProcs: [[19, 14, AGENT_SCOPE, chromiumCmd, 500, 1900]],
  });
  // Chromium renderers overwrite /proc/<pid>/cmdline with spaces instead of NUL bytes.
  system.files.set('/proc/19/cmdline', chromiumCmd);
  const stops = [];
  const { g } = guard(system, {
    maxRamPercent: () => 95,
    listAgentPids: () => [14],
    signal: () => {},
    onEmergencyStop: (info) => stops.push(info),
    now: () => 50000,
  });
  g.checkMemory();
  assert.equal(stops.length, 1);
  assert.equal(stops[0].name, 'chrome-headless-shell');
  assert.match(stops[0].cmdline, /--type=renderer/);
});

test('queued work waits for memory at 90%+; interactive sends pass below 95% and gate at 95%', async () => {
  const system = fakeSystem({ memTotalKb: 16000000, memAvailableKb: 300 * 1024 });
  let clock = 0, released = 0, trimmed = 0, recovers = true;
  const { g } = guard(system, {
    maxRamPercent: () => 95,
    releaseIdle: () => { released++; return 2; },
    trimMemory: () => { trimmed++; },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      if (recovers && clock >= 30000) system.files.set('/proc/meminfo', 'MemTotal: 16000000 kB\nMemAvailable: 4000000 kB\n');
    },
  });
  const result = await g.waitForMemory({ pollMs: 15000 });
  assert.equal(released, 1);
  assert.equal(trimmed, 1);
  assert.equal(result.waitedMs, 30000);
  assert.ok(result.availableMb > 3000);

  system.files.set('/proc/meminfo', 'MemTotal: 16000000 kB\nMemAvailable: 1280000 kB\n');
  const interactiveOk = await g.waitForMemory({ interactive: true });
  assert.equal(interactiveOk.waitedMs, 0);

  // Hard cap on wait duration: never hangs the queue forever.
  clock = 0; recovers = false;
  system.files.set('/proc/meminfo', 'MemTotal: 16000000 kB\nMemAvailable: 100000 kB\n');
  const capped = await g.waitForMemory({ maxWaitMs: 60000, pollMs: 15000 });
  assert.equal(capped.waitedMs, 60000, 'gives up and lets the prompt start rather than hold the queue forever');
});

test('enough memory, another platform or the setting off: nothing waits and nothing is written', async () => {
  const system = fakeSystem();
  const { g } = guard(system);
  const res = await g.waitForMemory();
  assert.equal(res.waitedMs, 0);
  assert.equal(res.availableMb, 8000000 / 1024);

  const mac = new OomGuard({ fs: system.fs, platform: 'darwin', hasWork: () => true, totalMem: () => 16e9, freeMem: () => 8e9 });
  mac.tick();
  assert.equal((await mac.waitForMemory()).waitedMs, 0);

  const off = new OomGuard({ fs: system.fs, platform: 'linux', selfPid: 10, enabled: () => false, hasWork: () => true });
  off.tick();
  assert.equal(system.writes.length, 0);
  assert.equal((await off.waitForMemory()).waitedMs, 0);
});

test('unitOf names the systemd unit of a cgroup', () => {
  assert.equal(unitOf(EDITOR), 'app-code-466155.scope');
  assert.equal(unitOf(`${USER}/app.slice/app-org.kde.konsole@1.service/tab.scope`), 'tab.scope');
  assert.equal(unitOf('/'), '');
});

test('memoryStats on macOS counts vm_stat reclaimable pages instead of raw os.freemem()', () => {
  const { memoryStats, parseDarwinVmStat } = require('../lib/oom-guard.ts');
  const sample = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                                     4241.',
    'Pages active:                                  77165.',
    'Pages inactive:                                76014.',
    'Pages speculative:                               563.',
    'Pages wired down:                             123811.',
    'Pages purgeable:                                   4.',
  ].join('\n');
  const totalBytes = 8 * 1024 * 1024 * 1024;
  const parsed = parseDarwinVmStat(sample, totalBytes);
  assert.equal(parsed.pageSize, 16384);
  assert.equal(parsed.availableBytes, (4241 + 76014 + 563 + 4) * 16384);
  const stats = memoryStats(undefined, {
    platform: 'darwin',
    totalMem: () => totalBytes,
    freeMem: () => 4241 * 16384, // raw os.freemem() would wrongly report ~99.2% used
    vmStat: () => sample,
  });
  assert.ok(stats.availableMb > 1200 && stats.availableMb < 1300, `expected ~1263 MB available, got ${stats.availableMb}`);
  assert.ok(stats.usedPct < 86, `expected <86% used (well below 95% OOM limit), got ${stats.usedPct}`);
});

'use strict';
// Keeps the editor alive and enforces a hard system RAM ceiling (default 95%, aiChatPanel.maxRamPercent)
// so runaway agent tools or accumulated warm CLIs never max out RAM/swap and freeze VS Code.
//
// Four layers, none of which needs root:
//
//  1. Kernel cgroup v2 memory caps (Linux, systemd --user):
//     - VS Code units (app-code-.scope, app-code@.service): OOMPolicy=continue + MemoryHigh/MemoryMax/MemorySwapMax.
//     - Dedicated `clanker-agents.slice`: caps the sum of all spawned agent CLIs and their child tools, plus each CLI
//       launches in its own `clanker-agent-*.scope` via `systemd-run --user --scope` with OOMPolicy=continue so a
//       runaway build/test tool is killed by the kernel in seconds without touching VS Code or the agent CLI.
//  2. Selective oom_score_adj (Linux):
//     - VS Code core processes and direct agent CLI binaries go to the lowest user-allowed value (floor, usually 100).
//     - Language servers go to HELPER_ADJ (500).
//     - Child tools spawned by agents are NEVER shielded down to the floor; if one grows past 20% of RAM it goes to
//       RUNAWAY_CHILD_ADJ (800) so the kernel kills the leak instead of desktop apps or VS Code.
//  3. Active cross-platform memory watchdog (Linux, Windows, macOS):
//     - Adaptive polling (10s normal, 2s above limit-15%).
//     - At limit-10% (85%): closes idle warm CLI sessions (agy + Codex) and trims extension caches.
//     - At limit-5% (90%): holds queued/scheduled turns back until memory recovers.
//     - At limit (95%): emergency brake — sheds idle sessions/caches, and if still >= limit, terminates the largest
//       runaway non-core Clanker child process and notifies open chats.
//  4. Interactive + queued gating (`waitForMemory`): avoids launching new CLIs over the configured RAM ceiling.

const nodeFs = require('node:fs');
const path = require('node:path').posix;
const os = require('node:os');
const { execFile } = require('node:child_process');

const DEFAULT_MAX_RAM_PERCENT = 95;
const MIN_MAX_RAM_PERCENT = 60;
const MAX_MAX_RAM_PERCENT = 98;
const EXPENDABLE_ADJ = 1000;
const RUNAWAY_CHILD_ADJ = 800;
const HELPER_ADJ = 500;
const FLOOR_CANDIDATES = [-1000, 0, 50, 100, 150, 200];
const AGENT_SLICE = 'clanker-agents.slice';
const EMERGENCY_MIN_RSS_MB = 128;

// Restartable helpers that run inside the editor: language servers and their bundles. VS Code starts them again.
const LANGUAGE_SERVER = /pylance|server\.bundle\.js|tsserver|typescript-language-features|rust-analyzer|gopls|jdtls|clangd|languageserver|language[-_]server|eslintServer|jsonServerMain|cssServerMain|htmlServerMain|markdown-language-features/i;
// Core editor binaries shielded at the floor (never arbitrary child scripts).
const EDITOR_PROCESS = /(?:^|[\\/])(?:code|code-insiders|codium|cursor|windsurf|antigravity|electron)(?:\.exe)?$/i;
// Direct agent CLI binaries shielded at the floor; tools they spawn (node, python, chrome-headless, etc.) are not.
const AGENT_CLI = /(?:^|[\\/])(?:claude|codex|agy|copilot|grok|gemini)(?:\.exe)?$/i;
// Apps that are never made expendable: terminals (their shells may run your work) and other editors.
const KEEP_APP = /konsole|terminal|kitty|alacritty|wezterm|foot|tilix|yakuake|ghostty|xterm|code|codium|cursor|windsurf|antigravity|kate|zed/i;

const DROP_IN_HEADER = `# Written by Clanker Controller (aiChatPanel.oomGuard / aiChatPanel.maxRamPercent): keeps VS Code alive and caps
# memory use so a runaway tool or language server cannot max out RAM/swap and freeze the desktop.
# Delete this file and run \`systemctl --user daemon-reload\` to restore systemd's defaults.
`;
const FILE = '50-clanker-keep-running.conf';
const SLICE_FILE = '50-clanker-memory.conf';

function clampRamPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_MAX_RAM_PERCENT;
  return Math.max(MIN_MAX_RAM_PERCENT, Math.min(MAX_MAX_RAM_PERCENT, Math.round(n)));
}

function swapCapMb(totalMb, fraction, maxMb, minMb) {
  return Math.min(maxMb, Math.max(minMb, Math.round(totalMb * fraction)));
}

function dropIns(unitDir, { maxRamPercent = DEFAULT_MAX_RAM_PERCENT, totalMb = os.totalmem() / 1048576 } = {}) {
  const maxPct = clampRamPercent(maxRamPercent);
  const highPct = Math.max(55, maxPct - 10);
  const agentMaxPct = Math.max(55, maxPct - 5);
  const agentHighPct = Math.max(50, maxPct - 15);
  const editorSwap = swapCapMb(totalMb, 0.2, 4096, 512);
  const agentSwap = swapCapMb(totalMb, 0.1, 2048, 256);
  const editorLimits = `OOMPolicy=continue\nMemoryHigh=${highPct}%\nMemoryMax=${maxPct}%\nMemorySwapMax=${editorSwap}M\n`;
  return [
    { dir: path.join(unitDir, 'app-code-.scope.d'), file: FILE, body: `${DROP_IN_HEADER}[Scope]\n${editorLimits}` },
    { dir: path.join(unitDir, 'app-code@.service.d'), file: FILE, body: `${DROP_IN_HEADER}[Service]\n${editorLimits}` },
    {
      dir: path.join(unitDir, `${AGENT_SLICE}.d`),
      file: SLICE_FILE,
      body: `${DROP_IN_HEADER}[Slice]\nMemoryHigh=${agentHighPct}%\nMemoryMax=${agentMaxPct}%\nMemorySwapMax=${agentSwap}M\n`,
    },
  ];
}

/** cgroup v2 path of a process ("/user.slice/.../app-code-1.scope"), or '' when it cannot be read. */
function cgroupOf(pid, fs = nodeFs) {
  try {
    const line = String(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8')).split('\n').find((l) => l.startsWith('0::'));
    return line ? line.slice(3).trim() : '';
  } catch { return ''; }
}

/** The systemd unit a cgroup belongs to: its last path segment ending in .scope or .service. */
function unitOf(cgroup) {
  return String(cgroup).split('/').reverse().find((part) => /\.(scope|service)$/.test(part)) || '';
}

/** Resident memory of `pid` in MB from /proc/<pid>/statm (4 KB pages), or 0 when unavailable. */
function rssMbOf(pid, fs = nodeFs) {
  try {
    const parts = String(fs.readFileSync(`/proc/${pid}/statm`, 'utf8')).trim().split(/\s+/);
    const pages = Number(parts[1]);
    return Number.isFinite(pages) && pages > 0 ? (pages * 4) / 1024 : 0;
  } catch { return 0; }
}

/** Every process this user can read: pid, ppid, exe, cmdline, program, adj, start, rssMb, cgroup, unit. */
function listProcesses(fs = nodeFs) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync('/proc'); } catch { return out; }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const argv = String(fs.readFileSync(`/proc/${name}/cmdline`, 'utf8')).split('\0').filter(Boolean);
      if (!argv.length) continue; // kernel threads
      const cmdline = argv.join(' ');
      const exe = argv[0] || '';
      // What runs: the executable and its script (node server.bundle.js). Never the rest, which may be a prompt or a grep that
      // merely mentions a language server.
      const program = argv.slice(0, 2).join(' ');
      const adj = Number(String(fs.readFileSync(`/proc/${name}/oom_score_adj`, 'utf8')).trim());
      const stat = String(fs.readFileSync(`/proc/${name}/stat`, 'utf8'));
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const ppid = Number(fields[1]) || 0;
      const start = fields[19] || '';
      const cgroup = cgroupOf(name, fs);
      const rssMb = rssMbOf(name, fs);
      out.push({ pid: Number(name), ppid, exe, cmdline, program, adj, start, rssMb, cgroup, unit: unitOf(cgroup) });
    } catch { /* gone, or another user's */ }
  }
  return out;
}

/** System RAM snapshot: { totalMb, availableMb, usedMb, usedPct, swapTotalMb, swapFreeMb }. */
function memoryStats(fs = nodeFs, { platform = process.platform, totalMem = os.totalmem, freeMem = os.freemem } = {}) {
  if (platform === 'linux') {
    try {
      const text = String(fs.readFileSync('/proc/meminfo', 'utf8'));
      const readKb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
      const availKb = readKb('MemAvailable');
      const totalKb = readKb('MemTotal');
      const swapTotalKb = readKb('SwapTotal');
      const swapFreeKb = readKb('SwapFree');
      const totalMb = Number.isFinite(totalKb) && totalKb > 0 ? totalKb / 1024 : totalMem() / 1048576;
      const availableMb = Number.isFinite(availKb) ? availKb / 1024 : Infinity;
      const usedMb = Number.isFinite(availableMb) ? Math.max(0, totalMb - availableMb) : 0;
      const usedPct = totalMb > 0 && Number.isFinite(availableMb) ? (usedMb / totalMb) * 100 : 0;
      return {
        totalMb,
        availableMb,
        usedMb,
        usedPct,
        swapTotalMb: Number.isFinite(swapTotalKb) ? swapTotalKb / 1024 : 0,
        swapFreeMb: Number.isFinite(swapFreeKb) ? swapFreeKb / 1024 : 0,
      };
    } catch { /* fall through */ }
  }
  const totalMb = totalMem() / 1048576;
  const availableMb = freeMem() / 1048576;
  const usedMb = Math.max(0, totalMb - availableMb);
  const usedPct = totalMb > 0 ? (usedMb / totalMb) * 100 : 0;
  return { totalMb, availableMb, usedMb, usedPct, swapTotalMb: 0, swapFreeMb: 0 };
}

/** MemAvailable from /proc/meminfo in MB (Infinity when it cannot be read, so nothing ever waits on a guess). */
function memAvailableMb(fs = nodeFs) {
  try {
    const text = String(fs.readFileSync('/proc/meminfo', 'utf8'));
    const kb = Number(/^MemAvailable:\s+(\d+)/m.exec(text)?.[1]);
    return Number.isFinite(kb) ? kb / 1024 : Infinity;
  } catch { return Infinity; }
}

/** True when `proc` is a descendant of any pid in `roots` (using `ppid` links from `procs`). */
function descendantsOf(roots, procs) {
  const byParent = new Map();
  for (const proc of procs) {
    if (!byParent.has(proc.ppid)) byParent.set(proc.ppid, []);
    byParent.get(proc.ppid).push(proc);
  }
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const pid = stack.pop();
    for (const child of byParent.get(pid) || []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      stack.push(child.pid);
    }
  }
  return seen;
}

class OomGuard {
  /**
   * @param {object} o
   * @param {() => boolean} o.hasWork            prompts running, queued or scheduled in any chat
   * @param {() => number} [o.releaseIdle]       closes idle warm CLI sessions; returns how many
   * @param {() => void} [o.trimMemory]          drops regenerable extension-host caches (heads, tool output, find)
   * @param {() => number[]} [o.listAgentPids]   currently active agent CLI pids tracked by Clanker
   * @param {(info: object) => void} [o.onEmergencyStop]  notified when the emergency brake kills a runaway child
   * @param {() => number} [o.maxRamPercent]     system RAM ceiling in percent (default 95, clamped 60..98)
   * @param {() => boolean} [o.enabled]
   */
  constructor({
    hasWork = () => false,
    releaseIdle = () => 0,
    trimMemory = () => {},
    listAgentPids = () => [],
    onEmergencyStop = null,
    maxRamPercent = () => DEFAULT_MAX_RAM_PERCENT,
    enabled = () => true,
    log = () => {},
    fs = nodeFs,
    exec = execFile,
    signal = process.kill.bind(process),
    platform = process.platform,
    selfPid = process.pid,
    totalMem = os.totalmem,
    freeMem = os.freemem,
    configDir = path.join(os.homedir(), '.config', 'systemd', 'user'),
    runtimeDir = process.env.XDG_RUNTIME_DIR ? path.join(process.env.XDG_RUNTIME_DIR, 'systemd', 'user') : '',
    intervalMs = 30000,
    memPollMs = 10000,
    fastPollMs = 2000,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}) {
    Object.assign(this, {
      hasWork, releaseIdle, trimMemory, listAgentPids, onEmergencyStop, maxRamPercent, enabled, log,
      fs, exec, signal, platform, selfPid, totalMem, freeMem, configDir, runtimeDir,
      intervalMs, memPollMs, fastPollMs, now, sleep,
    });
    this.raised = new Map(); // pid -> { start, adj }: apps made expendable, and the value they had before
    this.floor = null;
    this.timer = null;
    this.memTimer = null;
    this.dropInsKey = '';
    this.scopeSupported = false;
    this.scopeProbed = false;
    this.scopeSeq = 0;
    this.lastTrimAt = -Infinity;
    this.lastEmergencyAt = -Infinity;
  }

  get supported() { return this.platform === 'linux'; }

  ramLimitPercent() {
    const raw = typeof this.maxRamPercent === 'function' ? this.maxRamPercent() : this.maxRamPercent;
    return clampRamPercent(raw);
  }

  memory() {
    return memoryStats(this.fs, { platform: this.platform, totalMem: this.totalMem, freeMem: this.freeMem });
  }

  start() {
    if (this.timer || this.memTimer) return;
    if (this.supported) {
      this.tick();
      this.timer = setInterval(() => this.tick(), this.intervalMs);
      this.timer.unref?.();
    }
    this.scheduleMemoryCheck(this.memPollMs);
  }

  dispose() {
    clearInterval(this.timer);
    this.timer = null;
    clearTimeout(this.memTimer);
    this.memTimer = null;
    if (this.supported) this.restore();
  }

  scheduleMemoryCheck(delayMs) {
    clearTimeout(this.memTimer);
    this.memTimer = setTimeout(() => {
      this.memTimer = null;
      const stats = this.checkMemory();
      const limit = this.ramLimitPercent();
      const elevated = stats && stats.usedPct >= limit - 15;
      this.scheduleMemoryCheck(elevated ? this.fastPollMs : this.memPollMs);
    }, delayMs);
    this.memTimer.unref?.();
  }

  /** Probes once whether unprivileged `systemd-run --user --scope` with cgroup v2 memory limits works here. */
  probeScope() {
    if (!this.supported || this.scopeProbed) return;
    this.scopeProbed = true;
    try {
      this.exec(
        'systemd-run',
        ['--user', '--scope', '--quiet', '--collect', '-p', 'MemoryMax=128M', '--', 'true'],
        { timeout: 4000 },
        (error) => {
          this.scopeSupported = !error;
          if (this.scopeSupported) this.log('oom guard: cgroup v2 agent memory scopes enabled');
        },
      );
    } catch { this.scopeSupported = false; }
  }

  /**
   * Wraps an agent CLI spawn in an isolated, memory-capped systemd user scope on Linux (`clanker-agents.slice`).
   * Returns `{ command, args, scopeUnit }` (falling back transparently to the original command when unavailable).
   */
  wrapSpawn(command, args, { label = 'cli' } = {}) {
    if (!this.supported || !this.enabled() || !this.scopeSupported || !command) {
      return { command, args, scopeUnit: null };
    }
    const stats = this.memory();
    const maxPct = this.ramLimitPercent();
    const agentMaxPct = Math.max(55, maxPct - 5);
    const ceilingMb = stats.totalMb * (maxPct / 100);
    const freeToCeilingMb = Math.max(0, ceilingMb - stats.usedMb);
    const hardFloorMb = Math.min(1024, Math.max(256, Math.round(stats.totalMb * 0.15)));
    const sliceCapMb = Math.round(stats.totalMb * (agentMaxPct / 100));
    const scopeMaxMb = Math.max(hardFloorMb, Math.min(sliceCapMb, Math.round(freeToCeilingMb + 256)));
    const scopeHighMb = Math.max(Math.round(hardFloorMb * 0.8), Math.round(scopeMaxMb * 0.85));
    const scopeSwapMb = swapCapMb(stats.totalMb, 0.08, 1024, 128);
    const cleanLabel = String(label || 'cli').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'cli';
    const unit = `clanker-agent-${cleanLabel}-${this.selfPid}-${++this.scopeSeq}.scope`;
    return {
      command: 'systemd-run',
      args: [
        '--user', '--scope', '--quiet', '--collect',
        `--unit=${unit}`,
        `--slice=${AGENT_SLICE}`,
        '-p', 'OOMPolicy=continue',
        '-p', `MemoryHigh=${scopeHighMb}M`,
        '-p', `MemoryMax=${scopeMaxMb}M`,
        '-p', `MemorySwapMax=${scopeSwapMb}M`,
        '--', command, ...args,
      ],
      scopeUnit: unit,
    };
  }

  /** Stops a systemd agent scope so the kernel reaps every remaining descendant, even detached orphans. */
  stopScope(unit) {
    if (!this.supported || !unit) return;
    try { this.exec('systemctl', ['--user', 'stop', '--no-block', unit], { timeout: 5000 }, () => {}); } catch { /* best effort */ }
  }

  /** One Linux maintenance pass: drop-ins, selective editor shield, expendable apps while working. */
  tick() {
    if (!this.supported) return;
    if (!this.enabled()) { this.restore(); return; }
    try {
      this.probeScope();
      const key = `${this.ramLimitPercent()}`;
      if (this.dropInsKey !== key) { this.dropInsKey = key; this.ensureDropIns(); }
      const procs = listProcesses(this.fs);
      this.shieldEditor(procs);
      if (this.hasWork()) this.markExpendable(procs); else this.restore(procs);
    } catch (error) { this.log(`oom guard: ${error.message}`); }
  }

  /**
   * Cross-platform active memory watchdog.
   * - >= limit - 10% (85%): release idle warm CLIs and trim caches.
   * - >= limit (95%): emergency brake — terminate the largest runaway Clanker child process so RAM stays <= limit.
   */
  checkMemory() {
    if (!this.enabled()) return null;
    try {
      const stats = this.memory();
      const limit = this.ramLimitPercent();
      const now = this.now();
      const critical = stats.usedPct >= limit - 5;
      const trimCooldownMs = critical ? 10000 : 60000;
      let trimmedNow = false;
      if (stats.usedPct >= limit - 10 && now - this.lastTrimAt >= trimCooldownMs) {
        this.lastTrimAt = now;
        trimmedNow = true;
        const released = this.releaseIdle() || 0;
        this.trimMemory({ critical });
        if (released > 0 || critical) {
          this.log(`memory guard: RAM at ${stats.usedPct.toFixed(1)}% (limit ${limit}%, ${Math.round(stats.availableMb)} MB free); closed ${released} idle CLI(s) and trimmed caches`);
        }
      }
      if (stats.usedPct >= limit && now - this.lastEmergencyAt >= 5000) {
        // Re-check immediately after releasing idle CLIs and trimming caches.
        if (!trimmedNow) {
          this.releaseIdle();
          this.trimMemory({ critical: true });
        }
        const after = this.memory();
        if (after.usedPct >= limit) {
          const stopped = this.stopLargestRunaway(after, limit);
          if (stopped) this.lastEmergencyAt = now;
        }
      }
      return stats;
    } catch (error) {
      this.log(`memory guard: ${error.message}`);
      return null;
    }
  }

  /** Finds and terminates the single largest RSS non-core Clanker child process when RAM hits the ceiling. */
  stopLargestRunaway(stats, limit) {
    if (!this.supported) return null;
    const procs = listProcesses(this.fs);
    const agentRoots = new Set((this.listAgentPids() || []).filter((pid) => Number.isInteger(pid) && pid > 1));
    const agentDescendants = descendantsOf(agentRoots, procs);
    const own = cgroupOf(this.selfPid, this.fs);
    const sliceSegment = `/${AGENT_SLICE}/`;

    const isCoreEditor = (proc) => proc.pid === this.selfPid || (EDITOR_PROCESS.test(proc.exe) && !LANGUAGE_SERVER.test(proc.program));
    const isAgentToolChild = (proc) => agentDescendants.has(proc.pid) && !isCoreEditor(proc);
    const isAgentSliceChild = (proc) => proc.cgroup.includes(sliceSegment) && !isCoreEditor(proc);
    const isOwnRunawayHelper = (proc) => own && proc.cgroup === own && !isCoreEditor(proc) && !AGENT_CLI.test(proc.exe) && (LANGUAGE_SERVER.test(proc.program) || proc.rssMb >= EMERGENCY_MIN_RSS_MB);

    // Prefer terminating a runaway tool subprocess spawned by an agent before touching an agent CLI itself.
    const toolCandidates = procs
      .filter((p) => (isAgentToolChild(p) || (isAgentSliceChild(p) && !AGENT_CLI.test(p.exe)) || isOwnRunawayHelper(p)) && p.rssMb >= EMERGENCY_MIN_RSS_MB)
      .sort((a, b) => b.rssMb - a.rssMb);
    const agentCandidates = procs
      .filter((p) => (agentRoots.has(p.pid) || isAgentSliceChild(p)) && !isCoreEditor(p) && p.rssMb >= EMERGENCY_MIN_RSS_MB)
      .sort((a, b) => b.rssMb - a.rssMb);
    const victim = toolCandidates[0] || agentCandidates[0];
    if (!victim) return null;

    const name = path.basename(victim.exe || '') || victim.program.split(' ')[0] || `pid ${victim.pid}`;
    try { this.signal(victim.pid, 'SIGTERM'); } catch { /* may already be exiting */ }
    const escalate = setTimeout(() => {
      try { this.signal(victim.pid, 'SIGKILL'); } catch { /* already gone */ }
    }, 1500);
    escalate.unref?.();

    const info = { pid: victim.pid, name, cmdline: victim.cmdline.slice(0, 160), rssMb: Math.round(victim.rssMb), usedPct: Number(stats.usedPct.toFixed(1)), maxRamPercent: limit };
    this.log(`memory guard: RAM ${info.usedPct}% >= ${limit}% limit — stopped runaway process ${info.name} (pid ${info.pid}, ${info.rssMb} MB RSS)`);
    try { this.onEmergencyStop?.(info); } catch { /* ignore listener errors */ }
    return info;
  }

  write(pid, value) {
    try { this.fs.writeFileSync(`/proc/${pid}/oom_score_adj`, String(value)); return true; } catch { return false; }
  }

  /** The lowest oom_score_adj this user may give its own processes: probed on the extension host, which should have it anyway. */
  lowestAllowed() {
    if (this.floor !== null) return this.floor;
    for (const value of FLOOR_CANDIDATES) if (this.write(this.selfPid, value)) return (this.floor = value);
    return (this.floor = Infinity);
  }

  shieldEditor(procs) {
    const own = cgroupOf(this.selfPid, this.fs);
    const totalMb = this.totalMem() / 1048576;
    const runawayMb = totalMb * 0.2;
    const floor = this.lowestAllowed();
    const sliceSegment = `/${AGENT_SLICE}/`;
    for (const proc of procs) {
      const inOwn = Boolean(own && proc.cgroup === own);
      const inAgentSlice = proc.cgroup.includes(sliceSegment);
      if (!inOwn && !inAgentSlice) continue;
      if (LANGUAGE_SERVER.test(proc.program)) {
        if (proc.adj < HELPER_ADJ) this.write(proc.pid, HELPER_ADJ);
        continue;
      }
      const isCore = proc.pid === this.selfPid || (inOwn && EDITOR_PROCESS.test(proc.exe)) || AGENT_CLI.test(proc.exe);
      if (isCore) {
        if (Number.isFinite(floor) && proc.adj > floor) this.write(proc.pid, floor);
      } else if (proc.rssMb > runawayMb && proc.adj < RUNAWAY_CHILD_ADJ) {
        // Never shield runaway child tools (node, python, chrome-headless, builds); make the kernel kill them first.
        this.write(proc.pid, RUNAWAY_CHILD_ADJ);
      }
    }
  }

  /** Launched desktop apps other than the editor's own unit, terminals and editors. */
  isExpendable(proc, ownUnit) {
    return proc.cgroup.includes('/app.slice/') && /^app-/.test(proc.unit) && proc.unit !== ownUnit && !KEEP_APP.test(proc.unit) && proc.adj >= 0;
  }

  markExpendable(procs) {
    const ownUnit = unitOf(cgroupOf(this.selfPid, this.fs));
    for (const proc of procs) {
      if (!this.isExpendable(proc, ownUnit) || proc.adj >= EXPENDABLE_ADJ) continue;
      if (this.write(proc.pid, EXPENDABLE_ADJ) && !this.raised.has(proc.pid)) this.raised.set(proc.pid, { start: proc.start, adj: proc.adj });
    }
  }

  /** Gives raised apps their own value back (an unprivileged process may lower down to the floor systemd set). */
  restore(procs = null) {
    if (!this.raised.size) return;
    const alive = new Map((procs || listProcesses(this.fs)).map((proc) => [proc.pid, proc]));
    for (const [pid, before] of this.raised) {
      const now = alive.get(pid);
      if (now && now.start === before.start && now.adj === EXPENDABLE_ADJ) this.write(pid, before.adj);
    }
    this.raised.clear();
  }

  /** Writes OOMPolicy=continue + MemoryHigh/MemoryMax drop-ins; reloads the user manager only when something changed. */
  ensureDropIns() {
    const maxRamPercent = this.ramLimitPercent();
    const totalMb = this.totalMem() / 1048576;
    const wanted = dropIns(this.configDir, { maxRamPercent, totalMb });
    // An editor started outside the launcher (a terminal, another desktop file) lives in another unit: cover that one too,
    // in the runtime directory, which is cleared at logout, so these one-off names never pile up.
    const ownUnit = unitOf(cgroupOf(this.selfPid, this.fs));
    if (ownUnit && !/^app-code(-|@)/.test(ownUnit) && this.runtimeDir) {
      const kind = ownUnit.endsWith('.scope') ? 'Scope' : 'Service';
      const highPct = Math.max(55, maxRamPercent - 10);
      const editorSwap = swapCapMb(totalMb, 0.2, 4096, 512);
      wanted.push({
        dir: path.join(this.runtimeDir, `${ownUnit}.d`),
        file: FILE,
        body: `${DROP_IN_HEADER}[${kind}]\nOOMPolicy=continue\nMemoryHigh=${highPct}%\nMemoryMax=${maxRamPercent}%\nMemorySwapMax=${editorSwap}M\n`,
      });
    }
    let changed = false;
    for (const { dir, file: name, body } of wanted) {
      const file = path.join(dir, name);
      try {
        if (this.fs.existsSync(file) && String(this.fs.readFileSync(file, 'utf8')) === body) continue;
        this.fs.mkdirSync(dir, { recursive: true });
        this.fs.writeFileSync(file, body);
        changed = true;
      } catch (error) { this.log(`oom guard: could not write ${file}: ${error.message}`); }
    }
    if (changed) this.exec('systemctl', ['--user', 'daemon-reload'], { timeout: 10000 }, (error) => { if (error) this.log(`oom guard: systemctl --user daemon-reload failed: ${error.message}`); });
    return changed;
  }

  /** Minimum free RAM floor for starting another CLI: at least 700 MB or (100 - maxRamPercent)% of RAM. */
  minimumMb() {
    const totalMb = this.totalMem() / 1048576;
    const reserveFraction = Math.max(0.05, (100 - this.ramLimitPercent()) / 100);
    return Math.max(700, totalMb * reserveFraction);
  }

  /**
   * Before starting a CLI turn: when memory is at or near the ceiling, close idle warm sessions and trim caches,
   * then wait for memory to recover (up to maxWaitMs). Returns { waitedMs, availableMb, usedPct }.
   * - Queued/scheduled (`interactive: false`): gates at `maxRamPercent - 5%` (or `< minimumMb()`), resumes below `maxRamPercent - 7%`.
   * - Interactive (`interactive: true`): only gates at `>= maxRamPercent` (95%), resumes below `maxRamPercent - 2%`.
   */
  async waitForMemory({ maxWaitMs = 10 * 60 * 1000, pollMs = 15000, interactive = false, onWait = null } = {}) {
    const started = this.now();
    if (!this.enabled()) return { waitedMs: 0, availableMb: Infinity, usedPct: 0 };
    const limit = this.ramLimitPercent();
    const enterPct = interactive ? limit : Math.max(50, limit - 5);
    const exitPct = interactive ? Math.max(50, limit - 2) : Math.max(48, limit - 7);
    const need = this.minimumMb();
    const isTight = (s) => (Number.isFinite(s.availableMb) && (s.usedPct >= enterPct || (!interactive && s.availableMb < need)));
    const isRecovered = (s) => (!Number.isFinite(s.availableMb) || (s.usedPct < exitPct && (interactive || s.availableMb >= need)));

    let stats = this.memory();
    if (!isTight(stats)) return { waitedMs: 0, availableMb: stats.availableMb, usedPct: stats.usedPct };

    const released = this.releaseIdle() || 0;
    this.trimMemory();
    stats = this.memory();
    if (isRecovered(stats)) return { waitedMs: 0, availableMb: stats.availableMb, usedPct: stats.usedPct };

    this.log(`oom guard: RAM at ${stats.usedPct.toFixed(1)}% (${Math.round(stats.availableMb)} MB available, limit ${limit}%); closed ${released} idle session(s), waiting`);
    onWait?.(stats.availableMb, need, stats.usedPct, limit);
    const capMs = interactive ? Math.min(maxWaitMs, 30000) : maxWaitMs;
    const stepMs = interactive ? Math.min(pollMs, 2000) : pollMs;
    while (!isRecovered(stats) && this.now() - started < capMs) {
      await this.sleep(stepMs);
      stats = this.memory();
    }
    return { waitedMs: this.now() - started, availableMb: stats.availableMb, usedPct: stats.usedPct };
  }
}

module.exports = {
  OomGuard,
  listProcesses,
  cgroupOf,
  unitOf,
  rssMbOf,
  memAvailableMb,
  memoryStats,
  clampRamPercent,
  descendantsOf,
  AGENT_SLICE,
  DEFAULT_MAX_RAM_PERCENT,
  MIN_MAX_RAM_PERCENT,
  MAX_MAX_RAM_PERCENT,
  LANGUAGE_SERVER,
  EDITOR_PROCESS,
  AGENT_CLI,
  KEEP_APP,
  EXPENDABLE_ADJ,
  RUNAWAY_CHILD_ADJ,
  HELPER_ADJ,
};

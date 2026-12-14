'use strict';

// Drop-in EventEmitter facade over the pure-Rust `clanker-core` stdio NDJSON sidecar / `clankerd`.
// Matches `StreamEngine`'s public interface, events, and synchronous inspection helpers while
// routing Node-only turns (Gemini API-key turns, Claude Remote Control `live`, Groq/Ollama)
// cleanly to an internal `StreamEngine`.

const { EventEmitter } = require('node:events');
const { spawn, execFile, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let _StreamEngine = null;
const getStreamEngine = () => (_StreamEngine ||= require('./stream-engine.js').StreamEngine);
let _AcpClient = null;
const getAcpClientClass = () => (_AcpClient ||= require('./acp-bridge.js').AcpClient);
let _agyQuestion = null;
const getAgyQuestion = () => (_agyQuestion ||= require('./agy-question.js'));
const readQuestion = (...args) => getAgyQuestion().readQuestion(...args);
const readThoughts = (...args) => getAgyQuestion().readThoughts(...args);
const readContext = (...args) => getAgyQuestion().readContext(...args);
const readCallUsage = (...args) => getAgyQuestion().readCallUsage(...args);
const readLatestCallIdx = (...args) => getAgyQuestion().readLatestCallIdx(...args);
const reactionMcpConfigFile = (...args) => require('./reaction-mcp.js').reactionMcpConfigFile(...args);

const { locate, resolveShim } = require('./binary-locator.js');
const { accountEnv, accountId } = require('./gemini-accounts.js');
const { cliTelemetry } = require('./cli-telemetry.js');
const { defaultModel } = require('./model-catalog.js');
const { getCurrent: geminiApiKeys } = require('./gemini-api-keys.js');
const { BridgeAgents } = require('./bridge-agents.js');
const { prepareCliEnv } = require('./cli-env.js');
const {
  NdjsonByteFramer,
  ClankerdClient,
  resolveDaemonConfig,
  isClankerdEnabled,
  resolveDaemonBinary,
  verifyDaemonHandshake,
  verifyDaemonHandshakeAsync,
  ensureLocalDaemon,
  getLocalDaemon,
  stopLocalDaemon,
  getSharedDaemonClient,
  shutdownSharedDaemons,
  connectWithFallback,
} = require('./clankerd-client.js');
const { coreTargetDirs } = require('./paths.js');
const {
  AcpHostCapabilities,
  ERR_METHOD_NOT_FOUND,
  formatCapabilityRpcError,
  rpcError,
} = require('./acp-host-capabilities.js');

const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const RUST_PROVIDERS = new Set(['claude', 'codex', 'copilot', 'gemini', 'grok']);
const AGY_IDLE_MS = 3 * 60 * 1000;
const CODEX_IDLE_MS = 5 * 60 * 1000;
const SETTLED_SUBAGENT = new Set(['completed', 'failed', 'stopped', 'killed', 'ended']);

const handshakeCache = new Map(); // binPath -> { mtimeMs, handshake }
const handshakeInFlight = new Map(); // binPath -> Promise<handshake>
const sharedClients = new Map(); // binPath -> CoreSidecarClient

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function descendantPidsUnix(rootPid) {
  if (process.platform === 'win32' || !Number.isInteger(rootPid) || rootPid <= 1) return [];
  const found = [];
  const walk = (parent) => {
    let out = '';
    try {
      out = execFileSync('pgrep', ['-P', String(parent)], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return;
    }
    for (const line of out.split('\n')) {
      const child = Number(line.trim());
      if (child > 1 && !found.includes(child)) {
        found.push(child);
        walk(child);
      }
    }
  };
  walk(rootPid);
  return found;
}

/** Kills a child PID and its entire process group/descendants (used when clanker-core crashes). */
function killPidTree(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return;
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch { /* best effort */ }
    return;
  }
  const descendants = descendantPidsUnix(pid);
  // Signal the dedicated process group created by clanker-core's `setpgid(0, 0)` first.
  try { process.kill(-pid, 'SIGTERM'); } catch { /* gone or not group leader */ }
  try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  for (const childPid of descendants.reverse()) {
    try { process.kill(childPid, 'SIGTERM'); } catch { /* gone */ }
  }
  const escalate = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    for (const childPid of descendants) {
      try { process.kill(childPid, 'SIGKILL'); } catch { /* gone */ }
    }
  }, 150);
  escalate.unref?.();
}

function runGitSync(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      env: prepareCliEnv({ ...process.env }),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function quickRepoSnapshots(cwd) {
  const map = new Map();
  if (!cwd || !fs.existsSync(cwd)) return map;
  const add = (dir) => {
    const rawRoot = runGitSync(['rev-parse', '--show-toplevel'], dir);
    if (!rawRoot) return;
    let root = rawRoot;
    try { root = fs.realpathSync(rawRoot); } catch { /* keep lexical */ }
    if (map.has(root)) return;
    const ref = runGitSync(['stash', 'create'], root) || runGitSync(['rev-parse', 'HEAD'], root);
    if (ref) map.set(root, ref);
  };
  add(cwd);
  try {
    for (const entry of fs.readdirSync(cwd, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(cwd, entry.name);
      if (fs.existsSync(path.join(sub, '.git'))) add(sub);
    }
  } catch { /* ignore unreadable dirs */ }
  return map;
}

/**
 * Resolves the `clanker-core` binary path for the current platform/arch.
 * Returns `null` when no matching binary exists (e.g. macOS/ARM64/source install without build).
 */
function resolveCoreBinary({ coreBinaryPath = null, allowDevTarget = false } = {}) {
  const binName = process.platform === 'win32' ? 'clanker-core.exe' : 'clanker-core';

  // Explicit path override (`coreBinaryPath` or `CLANKER_CORE_BIN`): check ONLY that path
  // (never silently fall through to a dev target or bundled binary).
  const explicitOverride = (coreBinaryPath && typeof coreBinaryPath === 'string')
    ? coreBinaryPath
    : (process.env.CLANKER_CORE_BIN || null);
  if (explicitOverride) {
    const resolved = path.resolve(explicitOverride);
    try {
      return fs.statSync(resolved).isFile() ? resolved : null;
    } catch {
      return null;
    }
  }

  const candidates = [];

  // Packaged VSIX binary location: ai-chat-panel/bin/<platform>-<arch>/clanker-core[.exe]
  candidates.push(path.join(__dirname, '..', 'bin', `${process.platform}-${process.arch}`, binName));

  const devAllowed = allowDevTarget
    || process.env.CLANKER_RUST_CORE === '1'
    || String(process.env.CLANKER_TEST_ENGINE || '').toLowerCase() === 'rust'
    || Boolean(process.env.CARGO_TARGET_DIR);

  if (devAllowed) {
    for (const dir of coreTargetDirs({ env: process.env, fromDir: __dirname })) {
      candidates.push(path.join(dir, binName));
    }
  }

  for (const candidate of candidates) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch { /* continue */ }
  }
  return null;
}

/**
 * Resolves the `clanker-core` stdio sidecar target, preferring a standalone `clanker-core`
 * binary when present and falling back to multi-call `clankerd core` when only `clankerd`
 * is installed/built. Respects explicit `coreBinaryPath` / `CLANKER_CORE_BIN` overrides
 * without silently falling back to `clankerd`.
 * Returns `{ binary: string, prefixArgs: string[] }` or `null`.
 */
function locateCoreBinary({ coreBinaryPath = null, allowDevTarget = false, daemonBinaryPath = null } = {}) {
  const explicitOverride = (coreBinaryPath && typeof coreBinaryPath === 'string')
    ? coreBinaryPath
    : (process.env.CLANKER_CORE_BIN || null);
  const standalone = resolveCoreBinary({ coreBinaryPath, allowDevTarget });
  if (standalone) return { binary: standalone, prefixArgs: [] };
  if (explicitOverride) return null;

  const daemonBin = resolveDaemonBinary({ daemonBinaryPath, allowDevTarget });
  if (daemonBin) return { binary: daemonBin, prefixArgs: ['core'] };
  return null;
}

function normalizeCoreTarget(target, prefixArgs = null) {
  if (target && typeof target === 'object' && typeof target.binary === 'string') {
    const args = Array.isArray(prefixArgs)
      ? prefixArgs
      : (Array.isArray(target.prefixArgs) ? target.prefixArgs : []);
    return { binary: target.binary, prefixArgs: args.map(String) };
  }
  return {
    binary: String(target),
    prefixArgs: Array.isArray(prefixArgs) ? prefixArgs.map(String) : [],
  };
}

function coreTargetCacheKey(target) {
  return target.prefixArgs.length > 0
    ? `${target.binary}\0${target.prefixArgs.join('\0')}`
    : target.binary;
}

/** Resolves `.cmd`/`.bat` sidecar shims on Windows so Node 24 never raises `EINVAL` without a shell. */
function resolveCoreSpawn(target, args = []) {
  const { binary: binPath, prefixArgs } = normalizeCoreTarget(target);
  const fullArgs = prefixArgs.length > 0 ? [...prefixArgs, ...args] : args;
  const isCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath);
  if (!isCmd) return { command: binPath, args: fullArgs, shell: false };
  const shim = resolveShim(binPath);
  if (shim) return { command: shim.command, args: [...shim.args, ...fullArgs], shell: false };
  return { command: `"${binPath}"`, args: fullArgs, shell: true };
}

function parseCoreHandshake(binPath, raw) {
  const line = String(raw || '').split(/\r?\n/).find((l) => l.trim());
  if (!line) throw new Error(`clanker-core --version returned empty output (${binPath})`);
  const handshake = JSON.parse(line);
  if (handshake.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported clanker-core protocolVersion=${handshake.protocolVersion} (expected ${PROTOCOL_VERSION})`);
  }
  if (!Array.isArray(handshake.providers)) {
    throw new Error('clanker-core handshake missing providers array');
  }
  return handshake;
}

/** Verifies the `clanker-core --version` (or multi-call `clankerd core --version`) handshake and caches it per target + mtime. */
function verifyCoreHandshake(target, { prefixArgs = null } = {}) {
  const resolved = normalizeCoreTarget(target, prefixArgs);
  const cacheKey = coreTargetCacheKey(resolved);
  const stat = fs.statSync(resolved.binary);
  const cached = handshakeCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.handshake;

  const spec = resolveCoreSpawn(resolved, ['--version']);
  const raw = execFileSync(spec.command, spec.args, {
    encoding: 'utf8',
    timeout: 4000,
    windowsHide: true,
    shell: spec.shell,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const handshake = parseCoreHandshake(resolved.binary, raw);
  handshakeCache.set(cacheKey, { mtimeMs: stat.mtimeMs, handshake });
  return handshake;
}

/** Non-blocking `clanker-core --version` handshake verifier sharing `handshakeCache` with sync callers. */
async function verifyCoreHandshakeAsync(target, { prefixArgs = null } = {}) {
  const resolved = normalizeCoreTarget(target, prefixArgs);
  const cacheKey = coreTargetCacheKey(resolved);
  const stat = await fs.promises.stat(resolved.binary);
  const cached = handshakeCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.handshake;

  const existing = handshakeInFlight.get(cacheKey);
  if (existing) return existing;

  const spec = resolveCoreSpawn(resolved, ['--version']);
  const pending = new Promise((resolve, reject) => {
    execFile(spec.command, spec.args, {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
      shell: spec.shell,
    }, (error, stdout) => {
      if (error) return reject(error);
      try {
        const handshake = parseCoreHandshake(resolved.binary, stdout);
        handshakeCache.set(cacheKey, { mtimeMs: stat.mtimeMs, handshake });
        resolve(handshake);
      } catch (parseError) {
        reject(parseError);
      }
    });
  }).finally(() => {
    if (handshakeInFlight.get(cacheKey) === pending) handshakeInFlight.delete(cacheKey);
  });
  handshakeInFlight.set(cacheKey, pending);
  return pending;
}

/** Shared stdio NDJSON client managing one `clanker-core` (or `clankerd core`) sidecar process across chats. */
class CoreSidecarClient {
  constructor(target, handshake, { sharedKey = null, prefixArgs = null } = {}) {
    const resolved = normalizeCoreTarget(target, prefixArgs);
    this.transport = 'stdio';
    this.binPath = resolved.binary;
    this.prefixArgs = resolved.prefixArgs;
    this.handshake = handshake;
    this.providers = new Set(handshake.providers || []);
    this.sharedKey = sharedKey;
    this.child = null;
    this.engines = new Map(); // chatId -> RustStreamEngine
    this.pendingCmds = new Map(); // cmdId -> { resolve, reject, chatId }
    this.trackedChildPids = new Map(); // chatId -> Set<number>
    this.cmdSeq = 0;
    this.framer = new NdjsonByteFramer(MAX_FRAME_BYTES);
    this.intentionalShutdown = false;
    this.dead = false;
    this._onProcessExit = () => {
      this.shutdownNow();
    };
  }

  ensureStarted() {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null && !this.dead) {
      return;
    }
    this.intentionalShutdown = false;
    this.dead = false;
    this.framer = new NdjsonByteFramer(MAX_FRAME_BYTES);

    const spec = resolveCoreSpawn({ binary: this.binPath, prefixArgs: this.prefixArgs }, []);
    const child = spawn(spec.command, spec.args, {
      windowsHide: true,
      shell: spec.shell,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: prepareCliEnv({ ...process.env }),
    });
    this.child = child;

    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => {
      if (this.child !== child) return;
      this.framer.push(
        chunk,
        (line) => this._handleLine(line),
        (err) => this._emitDiagnostic(null, `clanker-core framing error: ${err.message}`),
      );
    });
    child.stderr.on('data', (chunk) => {
      if (this.child !== child) return;
      const text = chunk.toString('utf8').trim();
      if (text) this._emitDiagnostic(null, text);
    });
    child.on('error', (error) => {
      if (this.child !== child) return;
      this._handleUnexpectedExit(null, null, error);
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (!this.intentionalShutdown) {
        this._handleUnexpectedExit(code, signal, null);
      } else {
        this._rejectAllPending(new Error('clanker-core shut down'));
      }
    });

    process.once('exit', this._onProcessExit);
  }

  get pid() {
    return this.child?.pid || null;
  }

  registerEngine(chatId, engine) {
    this.engines.set(chatId, engine);
  }

  unregisterEngine(chatId, engine) {
    if (this.engines.get(chatId) === engine) {
      this.engines.delete(chatId);
    }
    this.trackedChildPids.delete(chatId);
    if (this.engines.size === 0) {
      this.shutdownGraceful();
    }
  }

  sendCommand(chatId, turnId, command, { expectReply = false } = {}) {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null || !this.child.stdin?.writable) {
      return expectReply ? Promise.reject(new Error('clanker-core is not running')) : null;
    }
    const id = expectReply ? `cmd-${++this.cmdSeq}` : undefined;
    const envelope = {
      v: PROTOCOL_VERSION,
      kind: 'cmd',
      ...(id ? { id } : {}),
      ...(chatId ? { chatId } : {}),
      ...(turnId ? { turnId } : {}),
      command,
    };
    const payload = `${JSON.stringify(envelope)}\n`;

    if (!expectReply) {
      try {
        this.child.stdin.write(payload);
      } catch { /* exit handler will handle crash */ }
      return null;
    }

    return new Promise((resolve, reject) => {
      this.pendingCmds.set(id, { resolve, reject, chatId });
      try {
        this.child.stdin.write(payload);
      } catch (err) {
        this.pendingCmds.delete(id);
        reject(err);
      }
    });
  }

  sendCapabilityResponse(id, ok, resultOrError) {
    if (!this.child || !this.child.stdin?.writable) return;
    const frame = ok
      ? { v: PROTOCOL_VERSION, kind: 'res', id, ok: true, result: resultOrError }
      : {
          v: PROTOCOL_VERSION,
          kind: 'res',
          id,
          ok: false,
          error: resultOrError || { code: 'CAPABILITY_ERROR', message: 'Host capability failed' },
        };
    try {
      this.child.stdin.write(`${JSON.stringify(frame)}\n`);
    } catch { /* sidecar gone */ }
  }

  updateTrackedPids(chatId, pids) {
    if (!chatId || !Array.isArray(pids)) return;
    const valid = pids.filter((p) => Number.isInteger(p) && p > 1);
    if (valid.length === 0) {
      this.trackedChildPids.delete(chatId);
    } else {
      this.trackedChildPids.set(chatId, new Set(valid));
    }
  }

  shutdownGraceful() {
    if (this.sharedKey && sharedClients.get(this.sharedKey) === this) {
      sharedClients.delete(this.sharedKey);
    }
    process.removeListener('exit', this._onProcessExit);
    const child = this.child;
    if (!child) return;
    this.intentionalShutdown = true;
    this.dead = true;
    try {
      if (child.stdin?.writable) {
        child.stdin.write(`${JSON.stringify({ v: PROTOCOL_VERSION, kind: 'cmd', command: { type: 'shutdown', reason: 'idle' } })}\n`);
        child.stdin.end();
      }
    } catch { /* already closed */ }
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }
    }, 1500);
    timer.unref?.();
    child.unref?.();
  }

  shutdownNow() {
    if (this.sharedKey && sharedClients.get(this.sharedKey) === this) {
      sharedClients.delete(this.sharedKey);
    }
    process.removeListener('exit', this._onProcessExit);
    const child = this.child;
    this.intentionalShutdown = true;
    this.dead = true;
    for (const pidSet of this.trackedChildPids.values()) {
      for (const pid of pidSet) killPidTree(pid);
    }
    this.trackedChildPids.clear();
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.stdin?.end(); } catch { /* ignore */ }
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    this.child = null;
  }

  _handleLine(line) {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;

    if (frame.kind === 'event') {
      const engine = this.engines.get(frame.chatId);
      if (engine) engine._onCoreEvent(frame.event, frame.turnId);
      return;
    }

    if (frame.kind === 'res') {
      const pending = this.pendingCmds.get(frame.id);
      if (pending) {
        this.pendingCmds.delete(frame.id);
        if (frame.ok) {
          if (pending.chatId && frame.result && Array.isArray(frame.result.pids)) {
            this.updateTrackedPids(pending.chatId, frame.result.pids);
            const engine = this.engines.get(pending.chatId);
            engine?._updateCoreState(frame.result.pids, frame.result.idleWarm);
          }
          pending.resolve(frame.result);
        } else {
          pending.reject(new Error(frame.error?.message || 'clanker-core command failed'));
        }
      }
      return;
    }

    if (frame.kind === 'req') {
      void this._handleCapabilityRequest(frame);
    }
  }

  async _handleCapabilityRequest(frame) {
    const { id, chatId, method, params } = frame;
    const acpCapsEnabled = this.handshake?.capabilities?.acpClient !== false;
    const isAcpCap = acpCapsEnabled && AcpHostCapabilities.isCapabilityMethod(method);
    if (method !== 'agy_trajectory_read' && !isAcpCap) {
      this.sendCapabilityResponse(id, false, {
        code: 'METHOD_NOT_IMPLEMENTED',
        message: `${method} is not implemented in protocol v${PROTOCOL_VERSION}`,
      });
      return;
    }

    const engine = chatId ? this.engines.get(chatId) : null;
    if (!engine) {
      this.sendCapabilityResponse(id, false, {
        code: 'CHAT_NOT_FOUND',
        message: `No active engine registered for chatId ${chatId || ''}`,
      });
      return;
    }

    try {
      const result = typeof engine._handleHostCapability === 'function'
        ? await engine._handleHostCapability(method, params || {})
        : (method === 'agy_trajectory_read'
            ? await engine._handleAgyTrajectoryRead(params || {})
            : (() => { throw rpcError(ERR_METHOD_NOT_FOUND, `${method} is not implemented`); })());
      this.sendCapabilityResponse(id, true, result);
    } catch (error) {
      this.sendCapabilityResponse(id, false, formatCapabilityRpcError(error));
    }
  }

  _emitDiagnostic(chatId, text) {
    const diag = { agent: 'clanker-core', text, timestamp: new Date().toISOString() };
    if (chatId) {
      this.engines.get(chatId)?.emit('diagnostic', diag);
      return;
    }
    for (const engine of this.engines.values()) {
      engine.emit('diagnostic', diag);
    }
  }

  _rejectAllPending(error) {
    for (const pending of this.pendingCmds.values()) {
      pending.reject(error);
    }
    this.pendingCmds.clear();
  }

  _handleUnexpectedExit(code, signal, error) {
    if (this.dead) return;
    this.dead = true;
    this.child = null;
    if (this.sharedKey && sharedClients.get(this.sharedKey) === this) {
      sharedClients.delete(this.sharedKey);
    }
    process.removeListener('exit', this._onProcessExit);

    const detail = error
      ? error.message
      : signal
        ? `signal ${signal}`
        : `exit code ${code}`;

    // Reap every child process tree clanker-core had spawned so SIGKILL leaves zero orphans.
    for (const pidSet of this.trackedChildPids.values()) {
      for (const pid of pidSet) killPidTree(pid);
    }
    this.trackedChildPids.clear();

    this._rejectAllPending(new Error(`clanker-core exited unexpectedly (${detail})`));

    for (const engine of [...this.engines.values()]) {
      engine._onSidecarCrash(detail);
    }
  }
}

function getSharedCoreClient(target, { isolatedSidecar = false, prefixArgs = null } = {}) {
  const resolved = normalizeCoreTarget(target, prefixArgs);
  const cacheKey = coreTargetCacheKey(resolved);
  const handshake = verifyCoreHandshake(resolved);
  if (isolatedSidecar) {
    const client = new CoreSidecarClient(resolved, handshake, { sharedKey: null });
    client.ensureStarted();
    return client;
  }
  let client = sharedClients.get(cacheKey);
  if (!client || client.dead) {
    client = new CoreSidecarClient(resolved, handshake, { sharedKey: cacheKey });
    sharedClients.set(cacheKey, client);
  }
  client.ensureStarted();
  return client;
}

function shutdownSharedCore() {
  for (const client of [...sharedClients.values()]) {
    client.shutdownNow();
  }
  sharedClients.clear();
  shutdownSharedDaemons();
}

function acpSpecFingerprint(spec) {
  if (!spec) return null;
  if (typeof spec === 'function') return spec;
  if (typeof spec !== 'object') return String(spec);
  return JSON.stringify({
    command: spec.command || null,
    args: Array.isArray(spec.args) ? spec.args : [],
    env: spec.env && typeof spec.env === 'object' ? spec.env : null,
    model: spec.model || null,
    mode: spec.mode || null,
    clientCapabilities: spec.clientCapabilities || null,
  });
}

class RustStreamEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    const {
      cwd,
      attachmentsDir = null,
      chatId = null,
      models = {},
      interactive = false,
      permissionMode = null,
      keepAgyWarm = true,
      promptReactions = null,
      agyIdleMs = AGY_IDLE_MS,
      codexIdleMs = CODEX_IDLE_MS,
      wrapSpawn = null,
      stopScope = null,
      spawnImpl = spawn,
      locateImpl = locate,
      codexServerFactory,
      agyQuestionReader = readQuestion,
      agyThoughtReader = readThoughts,
      agyContextReader = readContext,
      agyUsageReader = readCallUsage,
      agyLatestIdxReader = readLatestCallIdx,
      costPricer,
      agyHome = undefined,
      binaryPaths = null,
      coreBinaryPath = null,
      requireRustCore = false,
      isolatedSidecar = false,
      acpAgents = null,
      workspaceRoots = null,
    } = options;

    this._rawOptions = options;
    this.cwd = cwd || process.cwd();
    this.workspaceRoots = Array.isArray(workspaceRoots) && workspaceRoots.length > 0 ? [...workspaceRoots] : null;
    this.attachmentsDir = attachmentsDir || null;
    this.knowledgeDirs = [];
    this.models = models;
    this.interactive = Boolean(interactive);
    this.permissionMode = permissionMode;
    this.sessionName = '';
    this.keepAgyWarm = keepAgyWarm !== false;
    this.promptReactions = typeof promptReactions === 'function' ? promptReactions : () => promptReactions === true;
    this.agyIdleMs = Number.isFinite(agyIdleMs) ? agyIdleMs : AGY_IDLE_MS;
    this.codexIdleMs = Number.isFinite(codexIdleMs) ? codexIdleMs : CODEX_IDLE_MS;
    this.wrapSpawn = wrapSpawn;
    this.stopScope = stopScope;
    this.spawn = spawnImpl;
    this.locate = locateImpl;
    this.codexServerFactory = codexServerFactory;
    this.agyQuestionReader = agyQuestionReader;
    this.agyThoughtReader = agyThoughtReader;
    this.agyContextReader = agyContextReader;
    this.agyUsageReader = agyUsageReader;
    this.agyLatestIdxReader = agyLatestIdxReader;
    this.costPricer = costPricer;
    this.agyHome = agyHome;
    this.binaryPaths = binaryPaths;
    this.coreBinaryPath = coreBinaryPath;
    this.requireRustCore = Boolean(requireRustCore);
    this.isolatedSidecar = Boolean(isolatedSidecar);
    this._acpAgents = acpAgents && typeof acpAgents === 'object' ? { ...acpAgents } : null;

    this._daemonConfig = resolveDaemonConfig(options);
    this._daemonFallbackToStdio = false;
    this._pendingDaemonStart = null;
    this._transport = null; // 'daemon' | 'stdio' | 'acp' | 'node' | null

    this.chatId = chatId || `rust-chat-${crypto.randomUUID()}`;
    this.chatEnv = chatId ? { CLANKER_CHAT_ID: chatId } : {};

    this.turnBases = null;
    this.turnStartedAt = 0;
    this.lastWarmAt = 0;

    this.bridgeAgents = new BridgeAgents(chatId, (event) => this.emit('event', event));
    this.bridgeTimer = setInterval(() => this.bridgeAgents.poll(this.cwd), 2000);
    this.bridgeTimer.unref?.();

    this._client = null;
    this._nodeEngine = null;
    this._acpClients = new Map(); // agent -> AcpClient
    this._acpSpecs = new Map(); // agent -> fingerprint
    this._acpHostCapabilities = null;
    this._activeAcpClient = null;
    this._acpPermissionMode = null;
    this._activeBackend = null; // 'rust' | 'acp' | 'node' | null
    this._activeTurn = false;
    this._turnDispatched = false;
    this._activeAgent = null;
    this._turnSeq = 0;
    this._currentTurnId = null;
    this._retiredTurnIds = new Set();
    this._cachedPids = [];
    this._hasIdleWarm = false;
    this._pendingApprovals = new Set();
    this._pendingQuestions = new Set();
    this._runningSubagents = new Set();
    this._crashedFallbackToNode = false;
    this._disposed = false;

    if (this._daemonConfig.requireDaemon && !this._daemonConfig.enabled) {
      throw new Error('clankerd endpoint not configured. Refusing silent fallback to stdio.');
    }

    if (this.requireRustCore && !this._daemonConfig.enabled) {
      // Eagerly resolve & verify handshake so missing/broken binaries fail immediately without silent Node fallback.
      this._ensureClient();
    }
  }

  get live() {
    return this._nodeEngine?.live || null;
  }

  get hasBackgroundAgents() {
    return Boolean(
      this.bridgeAgents.active
      || this._nodeEngine?.hasBackgroundAgents
      || (!this._activeTurn && this._runningSubagents.size > 0),
    );
  }

  get _corePid() {
    return this._client?.pid || null;
  }

  _getNodeEngine() {
    if (this._nodeEngine) {
      this._nodeEngine.cwd = this.cwd;
      this._nodeEngine.attachmentsDir = this.attachmentsDir;
      this._nodeEngine.knowledgeDirs = this.knowledgeDirs;
      this._nodeEngine.models = this.models;
      this._nodeEngine.permissionMode = this.permissionMode;
      this._nodeEngine.interactive = this.interactive;
      this._nodeEngine.sessionName = this.sessionName;
      this._nodeEngine.keepAgyWarm = this.keepAgyWarm;
      this._nodeEngine.agyIdleMs = this.agyIdleMs;
      this._nodeEngine.codexIdleMs = this.codexIdleMs;
      this._nodeEngine.chatEnv = { ...(this.chatEnv || {}) };
      return this._nodeEngine;
    }
    const StreamEngineCtor = getStreamEngine();
    const engine = new StreamEngineCtor({
      ...this._rawOptions,
      cwd: this.cwd,
      attachmentsDir: this.attachmentsDir,
      chatId: this._rawOptions.chatId || null,
      models: this.models,
      interactive: this.interactive,
      permissionMode: this.permissionMode,
      keepAgyWarm: this.keepAgyWarm,
      promptReactions: this.promptReactions,
      agyIdleMs: this.agyIdleMs,
      codexIdleMs: this.codexIdleMs,
      pollBridgeAgents: false,
    });
    engine.knowledgeDirs = this.knowledgeDirs;
    engine.sessionName = this.sessionName;
    engine.chatEnv = { ...(this.chatEnv || {}) };
    engine.on('event', (event) => {
      if (event?.type === 'turn_complete') {
        this._activeTurn = false;
        this._activeBackend = null;
      }
      this.emit('event', event);
    });
    engine.on('diagnostic', (diag) => this.emit('diagnostic', diag));
    this._nodeEngine = engine;
    return engine;
  }

  _ensureStdioClient() {
    if (this._client && this._client.transport === 'stdio' && !this._client.dead) return this._client;
    const coreTarget = locateCoreBinary({
      coreBinaryPath: this.coreBinaryPath,
      allowDevTarget: this.requireRustCore,
    });
    if (!coreTarget) {
      if (this.requireRustCore) {
        throw new Error('clanker-core binary not found. Refusing silent fallback to Node.');
      }
      return null;
    }
    try {
      const client = getSharedCoreClient(coreTarget, { isolatedSidecar: this.isolatedSidecar });
      client.registerEngine(this.chatId, this);
      this._client = client;
      this._transport = 'stdio';
      return client;
    } catch (error) {
      if (this.requireRustCore) {
        const label = coreTarget.prefixArgs.length
          ? `${coreTarget.binary} ${coreTarget.prefixArgs.join(' ')}`
          : coreTarget.binary;
        throw new Error(`Failed to launch clanker-core (${label}): ${error.message}. Refusing silent fallback to Node.`);
      }
      return null;
    }
  }

  _resolveActiveDaemonTarget() {
    const cfg = this._daemonConfig;
    if (!cfg.enabled || this._daemonFallbackToStdio) return null;
    if (cfg.endpoint) return { endpoint: cfg.endpoint, token: cfg.token || '' };
    if (cfg.useHostDaemon) {
      const host = getLocalDaemon();
      if (host?.endpoint) return { endpoint: host.endpoint, token: host.token || '' };
    }
    return null;
  }

  /**
   * Optional async pre-connection helper for `clankerd` mode with clean stdio fallback.
   * Returns `{ transport: 'daemon' | 'stdio' | null, client, handshake, fallbackReason }`.
   */
  async connectDaemon() {
    const cfg = this._daemonConfig;
    const target = this._resolveActiveDaemonTarget();
    const result = await connectWithFallback({
      endpoint: target ? target.endpoint : null,
      token: target ? target.token : '',
      connectTimeoutMs: cfg.connectTimeoutMs,
      authTimeoutMs: cfg.authTimeoutMs,
      requireDaemon: cfg.requireDaemon,
      isolated: this.isolatedSidecar,
      ownsDaemon: cfg.ownsDaemon,
      handshake: cfg.handshake,
      killPidTree: cfg.killPidTree || killPidTree,
      createStdioFallback: () => this._ensureStdioClient(),
    });
    if (result.client) {
      result.client.registerEngine(this.chatId, this);
      this._client = result.client;
      this._transport = result.transport;
      this._daemonFallbackToStdio = result.transport !== 'daemon';
    }
    if (result.fallbackReason && result.transport === 'stdio') {
      this.emit('diagnostic', {
        agent: 'clankerd',
        text: `clankerd unavailable (${result.fallbackReason}); using stdio clanker-core fallback.`,
        timestamp: new Date().toISOString(),
      });
    }
    return result;
  }

  _ensureClient() {
    if (this._client && !this._client.dead) return this._client;
    const target = this._resolveActiveDaemonTarget();
    if (target) {
      const daemonClient = getSharedDaemonClient({
        endpoint: target.endpoint,
        token: target.token,
        connectTimeoutMs: this._daemonConfig.connectTimeoutMs,
        authTimeoutMs: this._daemonConfig.authTimeoutMs,
        ownsDaemon: this._daemonConfig.ownsDaemon,
        handshake: this._daemonConfig.handshake,
        killPidTree: this._daemonConfig.killPidTree || killPidTree,
      }, { isolated: this.isolatedSidecar });
      daemonClient.registerEngine(this.chatId, this);
      this._client = daemonClient;
      this._transport = 'daemon';
      if (!daemonClient.isReady) {
        daemonClient.connect().then(
          () => {
            if (this._client === daemonClient) {
              this._pendingDaemonStart = null;
            }
          },
          (error) => {
            this._handleDaemonConnectFailure(daemonClient, error);
          },
        );
      }
      return daemonClient;
    }
    return this._ensureStdioClient();
  }

  _handleDaemonConnectFailure(daemonClient, error) {
    if (this._disposed || this._client !== daemonClient) return;
    const pending = this._pendingDaemonStart;
    this._pendingDaemonStart = null;
    this._client = null;
    daemonClient.unregisterEngine(this.chatId, this);

    const reason = error?.message || String(error);
    if (this._daemonConfig.requireDaemon) {
      this._activeTurn = false;
      this._turnDispatched = false;
      this._activeBackend = null;
      this._transport = null;
      const agent = pending?.command?.agent || this._activeAgent || 'claude';
      this.emit('diagnostic', {
        agent: 'clankerd',
        text: `clankerd connection failed (${reason}); requireDaemon is enabled so stdio fallback is disabled.`,
        timestamp: new Date().toISOString(),
      });
      if (pending) {
        this.emit('event', { type: 'error', code: error?.code || 'DAEMON_CONNECT_ERROR', message: reason, agent });
        this.emit('event', { type: 'turn_complete', interrupted: true, agent });
      }
      return;
    }

    this._daemonFallbackToStdio = true;
    this.emit('diagnostic', {
      agent: 'clankerd',
      text: `clankerd unavailable (${reason}); falling back to stdio clanker-core.`,
      timestamp: new Date().toISOString(),
    });

    if (!pending || !this._activeTurn) return;

    let stdioClient = null;
    try {
      stdioClient = this._ensureStdioClient();
    } catch (stdioError) {
      if (this.requireRustCore) {
        this._onSidecarCrash(`clankerd fallback failed (${stdioError.message})`);
        return;
      }
      stdioClient = null;
    }

    if (stdioClient && stdioClient.providers.has(pending.command.agent)) {
      this._transport = 'stdio';
      stdioClient.sendCommand(this.chatId, pending.turnId, pending.command, { expectReply: true })?.catch(() => {});
      return;
    }

    if (this.requireRustCore) {
      this._onSidecarCrash(`clankerd unavailable (${reason}) and stdio clanker-core unavailable`);
      return;
    }

    this._crashedFallbackToNode = true;
    this._transport = 'node';
    this._activeBackend = 'node';
    const node = this._getNodeEngine();
    node.start(pending.opts);
  }

  get acpAgents() {
    return this._acpAgents;
  }

  set acpAgents(value) {
    const next = value && typeof value === 'object' ? { ...value } : null;
    this._acpAgents = next;
    if (!this._acpClients) return;
    for (const [agent, client] of [...this._acpClients.entries()]) {
      const prevFp = this._acpSpecs.get(agent);
      const nextFp = acpSpecFingerprint(next?.[agent]);
      if (!nextFp || prevFp !== nextFp) {
        this._acpClients.delete(agent);
        this._acpSpecs.delete(agent);
        if (this._activeAcpClient === client) this._activeAcpClient = null;
        try { client.dispose(); } catch { /* ignore */ }
      }
    }
  }

  _getAcpClient(agent) {
    let client = this._acpClients.get(agent);
    if (client && !client._closed) {
      client.cwd = this.cwd;
      return client;
    }
    const spec = this._acpAgents?.[agent];
    if (!spec) return null;
    const cfg = typeof spec === 'function' ? spec({ agent, cwd: this.cwd, chatId: this.chatId }) : spec;
    const AcpClientCtor = getAcpClientClass();
    if (cfg instanceof AcpClientCtor) {
      client = cfg;
    } else {
      const mergedEnv = {
        ...process.env,
        ...(this.chatEnv || {}),
        ...(cfg?.env && typeof cfg.env === 'object' ? cfg.env : {}),
      };
      client = new AcpClientCtor({
        agent,
        cwd: this.cwd,
        spawnImpl: this.spawn,
        ...cfg,
        env: mergedEnv,
      });
    }
    client.on('event', (event) => {
      if (this._disposed) return;
      if (event?.type === 'approval_required' && event.actionId) {
        const effPerm = this._acpPermissionMode || this.effectivePermissionMode(agent);
        if (effPerm === 'fullAccess' || effPerm === 'bypassPermissions') {
          client.respondToApproval(event.actionId, true, { always: false });
          return;
        }
        this._pendingApprovals.add(event.actionId);
      } else if (event?.type === 'approval_cancelled' && event.actionId) {
        this._pendingApprovals.delete(event.actionId);
      } else if (event?.type === 'turn_complete') {
        this._activeTurn = false;
        this._turnDispatched = false;
        this._pendingApprovals.clear();
        this._acpPermissionMode = null;
        if (this._activeAcpClient === client) this._activeAcpClient = null;
      }
      this.emit('event', event);
    });
    client.on('diagnostic', (diag) => {
      if (!this._disposed) this.emit('diagnostic', diag);
    });
    this._acpClients.set(agent, client);
    this._acpSpecs.set(agent, acpSpecFingerprint(spec));
    return client;
  }

  _startAcp(opts) {
    const {
      agent,
      prompt = '',
      attachments = [],
      resume = null,
      attempt = 0,
      live = false,
      model = null,
      mode = null,
      planMode = false,
      permissionMode = null,
    } = opts;
    if (this._activeBackend === 'rust' && this._activeTurn) this._cancelRust();
    if (this._activeBackend === 'node') this._nodeEngine?.cancel();
    if (this._activeAcpClient) this._activeAcpClient.cancel();

    if (!attempt && !live) {
      this.turnStartedAt = Date.now();
      this.turnBases = quickRepoSnapshots(this.cwd);
    }

    const spec = this._acpAgents?.[agent];
    const specObj = spec && typeof spec === 'object' ? spec : null;
    const effPerm = this.effectivePermissionMode(agent, permissionMode);
    const effModel = (model && model !== agent ? model : null)
      || specObj?.model
      || (this.models?.[agent] && this.models[agent] !== agent ? this.models[agent] : null)
      || null;
    const effMode = mode || specObj?.mode || null;

    const client = this._getAcpClient(agent);
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._activeBackend = 'acp';
    this._transport = 'acp';
    this._activeAcpClient = client;
    this._acpPermissionMode = effPerm;
    this._activeTurn = true;
    this._turnDispatched = true;
    this._activeAgent = agent;

    client.prompt(prompt, {
      resume,
      attachments,
      cwd: this.cwd,
      ...(effModel ? { model: effModel } : {}),
      ...(effMode ? { mode: effMode } : {}),
      planMode: Boolean(planMode),
    }).catch(() => {
      // Errors already emitted as `error` + `turn_complete` by `AcpClient.prompt()`.
    });
    return null;
  }

  async setAcpMode(modeId, agent = this._activeAgent) {
    const client = this._activeAcpClient || (agent ? this._acpClients.get(agent) : null);
    if (!client || client._closed) return false;
    await client.setSessionMode(modeId);
    return true;
  }

  async setAcpModel(modelId, agent = this._activeAgent) {
    const client = this._activeAcpClient || (agent ? this._acpClients.get(agent) : null);
    if (!client || client._closed) return false;
    await client.setSessionModel(modelId);
    return true;
  }

  _isRustAcpTurn(agent, opts = {}) {
    const isAcpId = agent === 'acp' || (typeof agent === 'string' && agent.startsWith('acp:') && agent.length > 4);
    return isAcpId && Boolean(typeof opts?.acpCommand === 'string' && opts.acpCommand.trim());
  }

  _shouldRouteToNode(opts) {
    const { agent, model, live = false, compact = false, autoCompact = false, billing = null } = opts;
    if (agent === 'groq') return true;
    if (live || this._nodeEngine?.live) return true;
    if (this._isRustAcpTurn(agent, opts)) return this._crashedFallbackToNode;
    if (!RUST_PROVIDERS.has(agent)) return true;
    if (agent === 'gemini') {
      const effModel = model || this.models.gemini || defaultModel('gemini')?.model;
      const effectiveBilling = compact || autoCompact ? { ...(billing || {}), skipApiKey: true } : (billing || {});
      const keyPlan = geminiApiKeys()?.plan(effModel, effectiveBilling) || null;
      if (keyPlan?.use || keyPlan?.blocked) return true;
    }
    if (this._crashedFallbackToNode) return true;
    return false;
  }

  effectivePermissionMode(agent, override = null) {
    const mode = override || this.permissionMode;
    if (mode) return mode;
    if (agent === 'claude') return 'auto';
    return 'fullAccess';
  }

  start(opts = {}) {
    const {
      agent,
      prompt = '',
      attachments = [],
      model = null,
      effort = null,
      resume = null,
      freshPrompt = null,
      codexCommand = null,
      codexCommandArgs = [],
      acpCommand = null,
      acpCommandArgs = [],
      acpClientCapabilities = null,
      attempt = 0,
      live = false,
      permissionMode = null,
      planMode = false,
      codexProfile = null,
      compact = false,
      autoCompact = false,
      billing = null,
    } = opts;

    if (this.acpAgents && this.acpAgents[agent]) {
      return this._startAcp(opts);
    }

    if (this._shouldRouteToNode(opts)) {
      if (this._activeBackend === 'rust' && this._activeTurn) {
        this._cancelRust();
      }
      if (this._activeBackend === 'acp' && this._activeAcpClient) {
        this._activeAcpClient.cancel();
      }
      const node = this._getNodeEngine();
      this._activeBackend = 'node';
      this._transport = 'node';
      this._activeTurn = !live;
      this._activeAgent = agent;
      const res = node.start(opts);
      this.turnBases = node.turnBases;
      this.turnStartedAt = node.turnStartedAt;
      return res;
    }

    // Ensure clanker-core is available before dispatching; if missing on non-strict builds, fall back cleanly.
    let client = null;
    try {
      client = this._ensureClient();
    } catch (error) {
      if (this.requireRustCore) throw error;
      client = null;
    }
    if (!client) {
      this._crashedFallbackToNode = true;
      const node = this._getNodeEngine();
      this._activeBackend = 'node';
      this._activeTurn = true;
      this._activeAgent = agent;
      const res = node.start(opts);
      this.turnBases = node.turnBases;
      this.turnStartedAt = node.turnStartedAt;
      return res;
    }

    const rustAcpTurn = this._isRustAcpTurn(agent, opts);
    const providerSupported = rustAcpTurn
      ? (Boolean(client.handshake?.capabilities?.acpClient) || client.providers.has('acp'))
      : client.providers.has(agent);
    if (!providerSupported) {
      if (this.requireRustCore) {
        throw new Error(`clanker-core handshake does not advertise provider "${agent}". Refusing silent fallback to Node.`);
      }
      const node = this._getNodeEngine();
      this._activeBackend = 'node';
      this._activeTurn = true;
      this._activeAgent = agent;
      return node.start(opts);
    }

    // Cancel any previous Node or ACP turn if switching back to Rust.
    if (this._activeBackend === 'node') {
      this._nodeEngine?.cancel();
    } else if (this._activeBackend === 'acp' && this._activeAcpClient) {
      this._activeAcpClient.cancel();
    }

    // Resolve CLI binary path (same `locateImpl` contract as Node StreamEngine).
    let binaryPath = null;
    if (rustAcpTurn) {
      binaryPath = acpCommand;
    } else {
      const located = this.locate(agent);
      binaryPath = located?.path || this.binaryPaths?.[agent] || null;
      if (!binaryPath) {
        const checked = located?.checked || [];
        queueMicrotask(() => {
          this.emit('event', { type: 'binary_missing', agent, checked });
          this.emit('event', { type: 'turn_complete', agent });
        });
        return null;
      }
    }

    // Rust `clanker-core` computes git repo snapshots off-thread and emits `turn_bases`.
    // Avoid blocking the host event loop with synchronous `git stash create` here.
    if (!attempt && !live) {
      this.turnStartedAt = Date.now();
      this.turnBases = null;
    }

    const effModel = model || this.models[agent] || defaultModel(agent)?.model || null;
    const effPermission = this.effectivePermissionMode(agent, permissionMode);
    const isCompacting = Boolean(compact || autoCompact);
    const useReactions = agent === 'claude' && Boolean(this.promptReactions());
    const activeAccountId = agent === 'codex' && codexProfile?.id
      ? codexProfile.id
      : accountId(agent);
    const activeAccountEnv = agent === 'codex' && codexProfile?.env
      ? codexProfile.env
      : accountEnv(agent);

    const env = {};
    Object.assign(env, cliTelemetry(agent).env || {});
    Object.assign(env, activeAccountEnv || {});
    Object.assign(env, this.chatEnv || {});
    if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
    if (useReactions) env.CLANKER_REACTION_MCP_CONFIG = reactionMcpConfigFile();
    if (isCompacting) {
      env.NO_CHIME = '1';
      env.ANTIGRAVITY_NO_CHIME = '1';
      env.CLAUDE_NO_CHIME = '1';
      env.CODEX_NO_CHIME = '1';
      env.AI_CHAT_PANEL_COMPACT = '1';
    }
    // Strip undefined values so serde receives Map<String, String>.
    for (const [k, v] of Object.entries(env)) {
      if (typeof v !== 'string') delete env[k];
    }

    const turnId = `turn-${++this._turnSeq}`;
    const command = {
      type: 'start_turn',
      agent,
      prompt: String(prompt ?? ''),
      cwd: this.cwd,
      ...(attachments?.length ? { attachments: [...attachments] } : {}),
      ...(this.attachmentsDir ? { attachmentsDir: this.attachmentsDir } : {}),
      ...(this.knowledgeDirs?.length ? { knowledgeDirs: [...this.knowledgeDirs] } : {}),
      ...(effModel ? { model: effModel } : {}),
      ...(effort ? { effort } : {}),
      ...(resume ? { resume } : {}),
      ...(freshPrompt ? { freshPrompt } : {}),
      permissionMode: effPermission,
      interactive: this.interactive,
      planMode: Boolean(planMode),
      ...(this.sessionName ? { sessionName: this.sessionName } : {}),
      compact: Boolean(compact),
      autoCompact: Boolean(autoCompact),
      keepAgyWarm: this.keepAgyWarm,
      agyIdleMs: this.agyIdleMs,
      codexIdleMs: this.codexIdleMs,
      promptReactions: useReactions,
      ...(codexCommand ? { codexCommand } : {}),
      ...(codexCommandArgs?.length ? { codexCommandArgs: [...codexCommandArgs] } : {}),
      ...(acpCommand ? { acpCommand } : {}),
      ...(acpCommandArgs?.length ? { acpCommandArgs: [...acpCommandArgs] } : {}),
      ...(acpClientCapabilities && typeof acpClientCapabilities === 'object' ? { acpClientCapabilities } : {}),
      attempt: Number(attempt) || 0,
      ...(activeAccountId ? { accountId: String(activeAccountId) } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      binaryPath,
      ...(this.agyHome ? { agyHome: this.agyHome } : {}),
    };

    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._hasIdleWarm = false;
    this._activeBackend = 'rust';
    this._transport = client.transport || 'stdio';
    this._activeTurn = true;
    this._turnDispatched = true;
    this._activeAgent = agent;
    this._currentTurnId = turnId;
    this._pendingDaemonStart = (client.transport === 'daemon' && !client.isReady)
      ? { turnId, command, opts }
      : null;

    client.sendCommand(this.chatId, turnId, command, { expectReply: true })?.catch(() => {
      // Unexpected crash or pre-ready daemon fallback is handled centrally.
    });
    return null;
  }

  respondToApproval(actionId, approved, { always = false, optionId = null, outcome = null } = {}) {
    if (this._activeBackend === 'node' && this._nodeEngine) {
      return this._nodeEngine.respondToApproval(actionId, approved, { always });
    }
    if (this._activeBackend === 'acp' && this._activeAcpClient) {
      if (!this._pendingApprovals.has(actionId)) return false;
      this._pendingApprovals.delete(actionId);
      return this._activeAcpClient.respondToApproval(actionId, approved, { always, optionId, outcome });
    }
    if (!this._pendingApprovals.has(actionId)) return false;
    this._pendingApprovals.delete(actionId);
    if (!this._client || this._client.dead) return false;
    const cmd = {
      type: 'respond_approval',
      actionId,
      ...(optionId ? { optionId } : {}),
      ...(outcome ? { outcome } : {}),
      ...(optionId || outcome === 'cancelled' ? {} : { approved: Boolean(approved), always: Boolean(always) }),
    };
    this._client.sendCommand(this.chatId, null, cmd, { expectReply: false });
    return true;
  }

  respondToQuestion(actionId, answers) {
    if (this._activeBackend === 'node' && this._nodeEngine) {
      return this._nodeEngine.respondToQuestion(actionId, answers);
    }
    if (!this._pendingQuestions.has(actionId)) return false;
    this._pendingQuestions.delete(actionId);
    if (!this._client || this._client.dead) return false;
    this._client.sendCommand(
      this.chatId,
      null,
      { type: 'respond_question', actionId, answers: answers || {} },
      { expectReply: false },
    );
    return true;
  }

  interrupt() {
    if (this._activeBackend === 'node' && this._nodeEngine) {
      const ok = this._nodeEngine.interrupt();
      if (ok) this._activeTurn = false;
      return ok;
    }
    if (this._activeBackend === 'acp' && this._activeAcpClient) {
      if (!this._activeTurn) return false;
      return this._activeAcpClient.cancel();
    }
    if (!this._activeTurn) return false;
    const agent = this._activeAgent;
    if (this._currentTurnId) this._retireTurnId(this._currentTurnId);
    this._currentTurnId = null;
    this._activeTurn = false;
    this._turnDispatched = false;
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._acpHostCapabilities?.cleanupTerminals();
    this._hasIdleWarm = false;
    if (this._client && !this._client.dead) {
      this._client.sendCommand(
        this.chatId,
        null,
        { type: 'stop_turn', mode: 'interrupt' },
        { expectReply: true },
      )?.catch(() => {});
    }
    this.emit('event', { type: 'turn_complete', interrupted: true, ...(agent ? { agent } : {}) });
    return true;
  }

  _retireTurnId(turnId) {
    if (!turnId) return;
    this._retiredTurnIds.add(turnId);
    while (this._retiredTurnIds.size > 64) {
      this._retiredTurnIds.delete(this._retiredTurnIds.values().next().value);
    }
  }

  _cancelRust() {
    if (this._currentTurnId) this._retireTurnId(this._currentTurnId);
    this._currentTurnId = null;
    this._activeTurn = false;
    this._turnDispatched = false;
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._acpHostCapabilities?.cleanupTerminals();
    this._hasIdleWarm = false;
    if (this._client && !this._client.dead) {
      this._client.sendCommand(
        this.chatId,
        null,
        { type: 'stop_turn', mode: 'cancel' },
        { expectReply: true },
      )?.catch(() => {});
    }
  }

  cancel() {
    this._pendingDaemonStart = null;
    this._cancelRust();
    if (this._activeAcpClient) {
      this._activeAcpClient.cancel();
      this._activeAcpClient = null;
    }
    this._nodeEngine?.cancel();
    this._activeBackend = null;
  }

  hasIdleWarm() {
    return Boolean(this._hasIdleWarm || this._nodeEngine?.hasIdleWarm?.());
  }

  activeChildPids() {
    const pids = new Set();
    for (const pid of this._cachedPids) {
      if (isPidAlive(pid)) pids.add(pid);
    }
    for (const acp of this._acpClients.values()) {
      if (acp.pid && isPidAlive(acp.pid)) pids.add(acp.pid);
    }
    for (const pid of this._acpHostCapabilities?.activeTerminalPids?.() || []) {
      if (isPidAlive(pid)) pids.add(pid);
    }
    for (const pid of this._nodeEngine?.activeChildPids?.() || []) {
      if (isPidAlive(pid)) pids.add(pid);
    }
    return [...pids];
  }

  releaseIdleWarm() {
    let closed = false;
    if (this._hasIdleWarm && !this._activeTurn) {
      this._hasIdleWarm = false;
      this._cachedPids = [];
      if (this._client && !this._client.dead) {
        this._client.sendCommand(
          this.chatId,
          null,
          { type: 'release_idle_warm', chatId: this.chatId },
          { expectReply: true },
        )?.catch(() => {});
      }
      closed = true;
    }
    if (this._nodeEngine?.releaseIdleWarm?.()) {
      closed = true;
    }
    return closed;
  }

  async enableRemote(opts) {
    if (this._activeBackend === 'rust' && this._activeTurn) {
      this._cancelRust();
    }
    return this._getNodeEngine().enableRemote(opts);
  }

  async disableRemote() {
    if (!this._nodeEngine) return;
    return this._nodeEngine.disableRemote();
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    clearInterval(this.bridgeTimer);
    this._pendingDaemonStart = null;
    this._activeTurn = false;
    this._turnDispatched = false;
    this._hasIdleWarm = false;
    this._cachedPids = [];
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._runningSubagents.clear();
    this._acpHostCapabilities?.cleanupTerminals();
    this._acpHostCapabilities = null;
    for (const acp of this._acpClients.values()) {
      acp.dispose();
    }
    this._acpClients.clear();
    this._acpSpecs.clear();
    if (this._activeAcpClient) {
      try { this._activeAcpClient.dispose(); } catch { /* ignore */ }
    }
    this._activeAcpClient = null;
    this._acpPermissionMode = null;
    if (this._client) {
      const client = this._client;
      this._client = null;
      if (!client.dead) {
        client.sendCommand(
          this.chatId,
          null,
          { type: 'dispose_chat', chatId: this.chatId },
          { expectReply: false },
        );
      }
      client.unregisterEngine(this.chatId, this);
    }
    this._nodeEngine?.dispose();
    this._nodeEngine = null;
  }

  _updateCoreState(pids, idleWarm) {
    if (Array.isArray(pids)) {
      this._cachedPids = pids.filter((p) => Number.isInteger(p) && p > 1);
    }
    if (typeof idleWarm === 'boolean') {
      this._hasIdleWarm = idleWarm;
      if (idleWarm) this.lastWarmAt = Date.now();
    }
  }

  _onCoreEvent(rawEvent, turnId = null) {
    if (this._disposed || !rawEvent || typeof rawEvent !== 'object') return;
    const event = { ...rawEvent };

    // Internal sidecar metadata attached to `turn_complete` for synchronous `activeChildPids()` / `releaseIdleWarm()`.
    if (event._clankerState && typeof event._clankerState === 'object') {
      const { pids, idleWarm } = event._clankerState;
      this._updateCoreState(pids, idleWarm);
      this._client?.updateTrackedPids(this.chatId, pids);
      delete event._clankerState;
    }

    if (event.type === 'diagnostic') {
      this.emit('diagnostic', {
        agent: event.agent || this._activeAgent || 'clanker-core',
        text: event.text || '',
        timestamp: event.timestamp || new Date().toISOString(),
      });
      return;
    }

    // Drop stale events belonging to an already-interrupted/cancelled turn.
    if (turnId && (this._retiredTurnIds.has(turnId) || (this._currentTurnId && turnId !== this._currentTurnId))) {
      return;
    }

    if (event.type === 'turn_bases') {
      if (Array.isArray(event.bases) && event.bases.length > 0) {
        this.turnBases = new Map(event.bases.map((b) => [b.root, b.ref]));
      }
      if (Number.isFinite(event.startedAt)) {
        this.turnStartedAt = event.startedAt;
      }
      this.emit('turn_bases', { bases: this.turnBases, startedAt: this.turnStartedAt });
      return;
    }

    if (event.type === 'approval_required' && event.actionId) {
      this._pendingApprovals.add(event.actionId);
    } else if (event.type === 'approval_cancelled' && event.actionId) {
      this._pendingApprovals.delete(event.actionId);
    } else if (event.type === 'question_required' && event.actionId && !event.deferred) {
      this._pendingQuestions.add(event.actionId);
    } else if (event.type === 'subagent_start' && event.id) {
      this._runningSubagents.add(event.id);
    } else if (event.type === 'subagent_end' && event.id && !event.launched) {
      this._runningSubagents.delete(event.id);
    } else if (event.type === 'subagent_status' && event.id && SETTLED_SUBAGENT.has(event.status)) {
      this._runningSubagents.delete(event.id);
    } else if (event.type === 'turn_complete') {
      this._activeTurn = false;
      this._turnDispatched = false;
      this._pendingApprovals.clear();
      this._pendingQuestions.clear();
      this._acpHostCapabilities?.cleanupTerminals();
      if (!this._hasIdleWarm) {
        this._cachedPids = [];
      }
    }

    this.emit('event', event);
  }

  _getAcpHostCapabilities() {
    if (!this._acpHostCapabilities) {
      this._acpHostCapabilities = new AcpHostCapabilities({
        getCwd: () => this.cwd,
        getWorkspaceRoots: () => this.workspaceRoots,
        getEnv: () => ({ ...process.env, ...(this.chatEnv || {}) }),
        spawnImpl: this.spawn,
      });
    }
    return this._acpHostCapabilities;
  }

  async _handleHostCapability(method, params = {}) {
    if (method === 'agy_trajectory_read') {
      return this._handleAgyTrajectoryRead(params || {});
    }
    if (AcpHostCapabilities.isCapabilityMethod(method)) {
      return this._getAcpHostCapabilities().handleRequest(method, params || {});
    }
    throw rpcError(ERR_METHOD_NOT_FOUND, `${method} is not implemented in protocol v${PROTOCOL_VERSION}`);
  }

  async _handleAgyTrajectoryRead(params) {
    const mode = params.mode;
    if (mode === 'question') {
      const questions = await this.agyQuestionReader(params.conversationId, params.stepIndex);
      const list = Array.isArray(questions) ? questions : null;
      return { found: Boolean(list && list.length > 0), questions: list };
    }
    if (mode === 'thoughts') {
      const thoughts = await this.agyThoughtReader(params.conversationId, params.after, params.before);
      return { thoughts: Array.isArray(thoughts) ? thoughts : [] };
    }
    if (mode === 'context') {
      const ctx = await this.agyContextReader(params.conversationId);
      const tokens = Number(ctx?.tokens);
      const limit = Number(ctx?.limit);
      return {
        context: Number.isFinite(tokens) && tokens > 0
          ? { tokens, ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}) }
          : null,
      };
    }
    if (mode === 'call_usage') {
      const usage = await this.agyUsageReader(params.conversationId, params.afterIdx);
      return { usage: usage || null };
    }
    if (mode === 'latest_idx') {
      const idx = await this.agyLatestIdxReader(params.conversationId);
      return { idx: Number.isInteger(idx) ? idx : -1 };
    }
    throw new Error(`Unknown agy_trajectory_read mode: ${mode}`);
  }

  _onSidecarCrash(detail) {
    if (this._disposed) return;
    const wasDispatched = this._turnDispatched;
    const agent = this._activeAgent || 'claude';
    this._client = null;
    this._activeTurn = false;
    this._turnDispatched = false;
    this._hasIdleWarm = false;
    this._cachedPids = [];
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._runningSubagents.clear();
    this._acpHostCapabilities?.cleanupTerminals();
    this._crashedFallbackToNode = true;

    if (wasDispatched) {
      this.emit('event', {
        type: 'notice',
        agent,
        text: `clanker-core exited unexpectedly (${detail}); interrupted the active turn and switched to the built-in Node engine for subsequent turns.`,
      });
      this.emit('event', {
        type: 'turn_complete',
        agent,
        interrupted: true,
      });
    }
  }
}

function isRustCoreEnabled(getSetting = null) {
  if (process.env.CLANKER_RUST_CORE === '0') return false;
  if (process.env.CLANKER_RUST_CORE === '1') return true;
  if (typeof getSetting === 'function') {
    try {
      return getSetting() === true;
    } catch {
      return false;
    }
  }
  return false;
}

function isRealStreamEngine(ctor) {
  if (!ctor) return false;
  if (_StreamEngine) return ctor === _StreamEngine;
  const cached = require.cache[require.resolve('./stream-engine.js')];
  if (cached?.exports?.StreamEngine) return ctor === cached.exports.StreamEngine;
  return ctor === getStreamEngine();
}

module.exports = {
  RustStreamEngine,
  CoreSidecarClient,
  ClankerdClient,
  NdjsonByteFramer,
  resolveCoreBinary,
  locateCoreBinary,
  verifyCoreHandshake,
  verifyCoreHandshakeAsync,
  resolveDaemonBinary,
  verifyDaemonHandshake,
  verifyDaemonHandshakeAsync,
  ensureLocalDaemon,
  getLocalDaemon,
  stopLocalDaemon,
  isRustCoreEnabled,
  isClankerdEnabled,
  isRealStreamEngine,
  getSharedCoreClient,
  shutdownSharedCore,
  shutdownSharedDaemons,
  connectWithFallback,
};

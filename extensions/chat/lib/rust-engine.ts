'use strict';

// Drop-in EventEmitter facade over the pure-Rust `clanker-core` stdio NDJSON sidecar / `clankerd`.
// Matches `StreamEngine`'s public interface, events, and synchronous inspection helpers while
// routing Node-only turns (Gemini API-key turns, Claude Remote Control `live`, Groq/Ollama)
// cleanly to an internal `StreamEngine`.

import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { EventEmitter as EventEmitterType } from 'node:events';

const { EventEmitter } = require('node:events') as typeof import('node:events');
const { spawn, execFile, execFileSync } = require('node:child_process') as typeof import('node:child_process');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface LocateResult {
  path: string | null;
  checked: string[];
}

interface ShimSpec {
  command: string;
  args: string[];
}

interface CoreTarget {
  binary: string;
  prefixArgs: string[];
}

type CoreTargetInput = string | { binary: string; prefixArgs?: string[] | null };

interface CoreHandshake {
  protocolVersion: number;
  providers: string[];
  capabilities?: {
    acpClient?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface CoreCommandEnvelope {
  v: number;
  kind: 'cmd';
  id?: string;
  chatId?: string;
  turnId?: string;
  command: Record<string, unknown>;
}

interface CorePendingCommand {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  chatId: string | null;
}

interface CoreClientLike {
  transport: string;
  dead: boolean;
  isReady?: boolean;
  acpHostCapabilities?: boolean;
  pid: number | null;
  handshake?: CoreHandshake | null;
  providers: Set<string>;
  registerEngine(chatId: string, engine: RustStreamEngine): void;
  unregisterEngine(chatId: string, engine: RustStreamEngine): void;
  sendCommand(
    chatId: string | null,
    turnId: string | null,
    command: Record<string, unknown>,
    opts?: { expectReply?: boolean },
  ): Promise<unknown> | null;
  updateTrackedPids(chatId: string, pids: unknown[]): void;
  connect?(): Promise<unknown>;
  attachSession?(chatId: string, opts?: { replay?: boolean }): Promise<unknown>;
  detachSession?(chatId: string): Promise<unknown>;
  supportsService?(name: string, minVersion?: number): boolean;
  syncQueue?(params: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  getQueue?(chatId: string): Promise<Record<string, unknown> | null>;
  clearQueue?(chatId: string): Promise<boolean>;
  shutdownNow?(): void;
  shutdownGraceful?(): void;
}

interface DaemonConfig {
  enabled: boolean;
  endpoint?: string | null;
  token?: string;
  useHostDaemon?: boolean;
  requireDaemon?: boolean;
  connectTimeoutMs?: number;
  authTimeoutMs?: number;
  ownsDaemon?: boolean;
  handshake?: CoreHandshake | null;
  killPidTree?: (pid: number) => void;
}

interface NdjsonByteFramerLike {
  push(chunk: Buffer | string, onLine: (line: string) => void, onError: (err: Error) => void): void;
}

interface AgyQuestionModule {
  readQuestion: (conversationId: string | undefined, stepIndex: number) => Promise<unknown> | unknown;
  readThoughts: (conversationId: string | undefined, after: number, before: number) => unknown;
  readContext: (conversationId: string | undefined) => { tokens?: unknown; limit?: unknown } | null | undefined;
  readCallUsage: (conversationId: string | undefined, afterIdx: number) => unknown;
  readLatestCallIdx: (conversationId: string | undefined) => number;
}

interface KeyPlanLike {
  use?: boolean;
  blocked?: string;
  [key: string]: unknown;
}

interface BridgeAgentsLike {
  active: boolean;
  poll(cwd: string): void;
}

interface AcpHostCapabilitiesLike {
  handleRequest(method: string, params: Record<string, unknown>): Promise<unknown>;
  cleanupTerminals(): void;
  activeTerminalPids?(): number[];
}

interface AcpHostCapabilitiesConstructor {
  new (opts: {
    getCwd: () => string;
    getWorkspaceRoots: () => string[] | null;
    getEnv: () => Record<string, string | undefined>;
    spawnImpl: SpawnFn;
  }): AcpHostCapabilitiesLike;
  isCapabilityMethod(method: unknown): boolean;
}

interface AcpAgentSpecConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string | undefined>;
  model?: string;
  mode?: string;
  clientCapabilities?: Record<string, unknown>;
  [key: string]: unknown;
}

type AcpAgentSpecFactory = (ctx: { agent: string; cwd: string; chatId: string }) => AcpAgentSpecConfig | AcpClientLike;
type AcpAgentSpecEntry = AcpAgentSpecConfig | AcpAgentSpecFactory | AcpClientLike;

interface AcpClientLike extends EventEmitterType {
  _closed?: boolean;
  cwd?: string;
  pid?: number | null;
  prompt(prompt: string, opts?: Record<string, unknown>): Promise<unknown>;
  respondToApproval(actionId: string, approved: boolean, opts?: { always?: boolean; optionId?: string | null; outcome?: string | null }): boolean;
  setSessionMode(modeId: string): Promise<unknown>;
  setSessionModel(modelId: string): Promise<unknown>;
  cancel(): boolean;
  dispose(): void;
}

type AcpClientConstructor = new (opts: Record<string, unknown>) => AcpClientLike;

interface StreamEngineLike extends EventEmitterType {
  cwd: string;
  attachmentsDir: string | null;
  knowledgeDirs: string[];
  hooksTrusted: boolean;
  models: Record<string, string | undefined>;
  permissionMode: string | null;
  interactive: boolean;
  sessionName?: string;
  keepAgyWarm: boolean;
  agyIdleMs: number;
  codexIdleMs: number;
  chatEnv: Record<string, string>;
  live: unknown;
  hasBackgroundAgents: boolean;
  turnBases: Map<string, string> | null;
  /** Full copies of the same folders, for those with uncommitted work. */
  turnKept?: Map<string, string> | null;
  turnStartedAt?: number;
  start(opts: StartTurnOptions): unknown;
  respondToApproval(actionId: string, approved: boolean, opts?: { always?: boolean }): boolean;
  respondToQuestion(actionId: string, answers: Record<string, unknown> | null | undefined): boolean;
  backgroundTask?(toolUseId?: string): Promise<{ ok: boolean; unsupported?: boolean; error?: string }>;
  steerTurn?(prompt: string, opts?: { attachments?: string[]; mode?: 'steer' | 'side_question' }): Promise<{ ok: boolean; unsupported?: boolean; answer?: string; error?: string }>;
  interrupt(): boolean;
  cancel(): void;
  hasIdleWarm?(): boolean;
  activeChildPids?(): number[];
  releaseIdleWarm?(): boolean;
  enableRemote(opts: Record<string, unknown>): Promise<unknown>;
  disableRemote(): Promise<void>;
  dispose(): void;
}

type StreamEngineConstructor = new (opts?: Record<string, unknown>) => StreamEngineLike;

type SpawnFn = (command: string, args: ReadonlyArray<string>, options: SpawnOptions) => ChildProcess;

interface PendingDaemonStart {
  turnId: string;
  command: Record<string, unknown> & { agent: string };
  opts: StartTurnOptions;
}

interface StartTurnOptions {
  agent: string;
  prompt?: string;
  attachments?: string[];
  model?: string | null;
  effort?: string | null;
  mode?: string | null;
  resume?: string | null;
  freshPrompt?: string | null;
  codexCommand?: string | null;
  codexCommandArgs?: string[];
  acpCommand?: string | null;
  acpCommandArgs?: string[];
  acpClientCapabilities?: Record<string, unknown> | null;
  attempt?: number;
  live?: boolean;
  permissionMode?: string | null;
  planMode?: boolean;
  codexProfile?: { id?: string | null; env?: Record<string, string | undefined> } | null;
  compact?: boolean;
  autoCompact?: boolean;
  billing?: Record<string, unknown> | null;
  sessionDir?: string | null;
  workspaceRoots?: string[] | null;
  [key: string]: unknown;
}

interface RustStreamEngineOptions {
  cwd?: string;
  attachmentsDir?: string | null;
  sessionDir?: string | null;
  chatId?: string | null;
  models?: Record<string, string | undefined>;
  interactive?: boolean;
  permissionMode?: string | null;
  keepAgyWarm?: boolean;
  promptReactions?: boolean | (() => boolean) | null;
  /** Offer the local `clanker` MCP server; default: as `promptReactions`. */
  clankerTools?: boolean | (() => boolean) | null;
  agyIdleMs?: number;
  codexIdleMs?: number;
  daemonStartAckTimeoutMs?: number;
  wrapSpawn?: unknown;
  stopScope?: unknown;
  spawnImpl?: SpawnFn;
  locateImpl?: (agent: string) => LocateResult;
  codexServerFactory?: unknown;
  agyQuestionReader?: (conversationId: string | undefined, stepIndex: number) => Promise<unknown> | unknown;
  agyThoughtReader?: (conversationId: string | undefined, after: number, before: number) => Promise<unknown> | unknown;
  agyContextReader?: (conversationId: string | undefined) => Promise<{ tokens?: unknown; limit?: unknown } | null | undefined> | { tokens?: unknown; limit?: unknown } | null | undefined;
  agyUsageReader?: (conversationId: string | undefined, afterIdx: number) => Promise<unknown> | unknown;
  agyLatestIdxReader?: (conversationId: string | undefined) => Promise<number> | number;
  costPricer?: unknown;
  agyHome?: string;
  binaryPaths?: Record<string, string | undefined> | null;
  coreBinaryPath?: string | null;
  requireRustCore?: boolean;
  isolatedSidecar?: boolean;
  acpAgents?: Record<string, AcpAgentSpecEntry> | null;
  workspaceRoots?: string[] | null;
  [key: string]: unknown;
}

let _StreamEngine: StreamEngineConstructor | null = null;
const getStreamEngine = (): StreamEngineConstructor => (_StreamEngine ||= (require('./stream-engine.ts') as { StreamEngine: StreamEngineConstructor }).StreamEngine);
let _AcpClient: AcpClientConstructor | null = null;
const getAcpClientClass = (): AcpClientConstructor => (_AcpClient ||= (require('./acp-bridge.ts') as { AcpClient: AcpClientConstructor }).AcpClient);
let _agyQuestion: AgyQuestionModule | null = null;
const getAgyQuestion = (): AgyQuestionModule => (_agyQuestion ||= require('./agy-question.ts') as AgyQuestionModule);
const readQuestion = (conversationId: string | undefined, stepIndex: number): Promise<unknown> | unknown => getAgyQuestion().readQuestion(conversationId, stepIndex);
const readThoughts = (conversationId: string | undefined, after: number, before: number): unknown => getAgyQuestion().readThoughts(conversationId, after, before);
const readContext = (conversationId: string | undefined): { tokens?: unknown; limit?: unknown } | null | undefined => getAgyQuestion().readContext(conversationId);
const readCallUsage = (conversationId: string | undefined, afterIdx: number): unknown => getAgyQuestion().readCallUsage(conversationId, afterIdx);
const readLatestCallIdx = (conversationId: string | undefined): number => getAgyQuestion().readLatestCallIdx(conversationId);
interface InlineReactionScannerLike {
  reset(): void;
  push(chunk: string): { emoji: string; text: string };
  flush(): { emoji: string; text: string };
}

const log = require('./log.ts') as { warn: (source: string, ...parts: unknown[]) => void; info: (source: string, ...parts: unknown[]) => void };
/** How long the backup runs before the usual engine is tried again (doubling), and after how many failures it is left alone. */
const ENGINE_RETRY_MS = 60_000;
const ENGINE_MAX_FAILURES = 3;
const saidPerWindow = new Set<string>(); // facts about this installation, the same in every chat
const { claudeGuardFile } = require('./command-guard.ts') as { claudeGuardFile: (dir?: string | null, options?: { trusted?: boolean }) => string };
const reactionMcpConfigFile = (...args: unknown[]): string => (require('./reaction-mcp.ts') as { reactionMcpConfigFile: (...a: unknown[]) => string }).reactionMcpConfigFile(...args);
const createInlineReactionScanner = (): InlineReactionScannerLike => {
  const { InlineReactionScanner } = require('./reaction-mcp.ts') as { InlineReactionScanner: new () => InlineReactionScannerLike };
  return new InlineReactionScanner();
};

const { locate, resolveShim } = require('./binary-locator.ts') as {
  locate: (agent: string) => LocateResult;
  resolveShim: (file: string) => ShimSpec | null;
};
const { accountEnv, accountId } = require('./gemini-accounts.ts') as {
  accountEnv: (agent: string) => Record<string, string | undefined>;
  accountId: (agent: string) => string | null;
};
const { cliTelemetry } = require('./cli-telemetry.ts') as {
  cliTelemetry: (agent: string) => { args: string[]; env?: Record<string, string | undefined> };
};
const { defaultModel } = require('./model-catalog.ts') as {
  defaultModel: (agent: string) => { model?: string } | undefined;
};
const { getCurrent: geminiApiKeys } = require('./gemini-api-keys.ts') as {
  getCurrent: () => { plan: (model: string | undefined, billing?: Record<string, unknown> | null) => KeyPlanLike | null } | null | undefined;
};
const { BridgeAgents } = require('./bridge-agents.ts') as {
  BridgeAgents: new (chatId: string | null, emit: (event: Record<string, unknown>) => void) => BridgeAgentsLike;
};
const { prepareCliEnv } = require('./cli-env.ts') as {
  prepareCliEnv: (env: Record<string, string | undefined>) => NodeJS.ProcessEnv;
};
const {
  NdjsonByteFramer,
  ClankerdClient,
  DEFAULT_SHARED_IDLE_TIMEOUT_MS,
  hashFileSha256,
  prepareDaemonLaunchBinary,
  resolveDaemonConfig,
  isClankerdEnabled,
  resolveDaemonBinary,
  verifyDaemonHandshake,
  verifyDaemonHandshakeAsync,
  ensureSharedDaemon,
  ensureLocalDaemon,
  getLocalDaemon,
  getReadyDaemonClient,
  getActiveServiceClient,
  disconnectLocalDaemon,
  stopLocalDaemon,
  restartLocalDaemon,
  listAllActiveSessions,
  readDrainingDaemons,
  pruneDrainingDaemons,
  getSharedDaemonClient,
  shutdownSharedDaemons,
  connectWithFallback,
} = require('./clankerd-client.ts') as {
  NdjsonByteFramer: new (maxBytes: number) => NdjsonByteFramerLike;
  ClankerdClient: unknown;
  DEFAULT_SHARED_IDLE_TIMEOUT_MS: number;
  hashFileSha256: (filePath: string) => string;
  prepareDaemonLaunchBinary: (...args: unknown[]) => string;
  resolveDaemonConfig: (options: Record<string, unknown>) => DaemonConfig;
  isClankerdEnabled: (...args: unknown[]) => boolean;
  resolveDaemonBinary: (opts?: { daemonBinaryPath?: string | null; allowDevTarget?: boolean }) => string | null;
  verifyDaemonHandshake: unknown;
  verifyDaemonHandshakeAsync: unknown;
  ensureSharedDaemon: unknown;
  ensureLocalDaemon: unknown;
  getLocalDaemon: () => { endpoint?: string; token?: string } | null | undefined;
  getReadyDaemonClient: (endpoint: string | null | undefined) => CoreClientLike | null;
  getActiveServiceClient: (serviceName?: string | null, minVersion?: number) => CoreClientLike | null;
  disconnectLocalDaemon: () => Promise<void>;
  stopLocalDaemon: unknown;
  restartLocalDaemon: unknown;
  listAllActiveSessions: unknown;
  readDrainingDaemons: unknown;
  pruneDrainingDaemons: unknown;
  getSharedDaemonClient: (cfg: Record<string, unknown>, opts?: { isolated?: boolean }) => CoreClientLike;
  shutdownSharedDaemons: () => void;
  connectWithFallback: (opts: Record<string, unknown>) => Promise<{
    transport: 'daemon' | 'stdio' | null;
    client: CoreClientLike | null;
    handshake: CoreHandshake | null;
    fallbackReason: string | null;
  }>;
};
const { coreTargetDirs } = require('./paths.ts') as {
  coreTargetDirs: (opts: { env: NodeJS.ProcessEnv; fromDir: string }) => string[];
};
const {
  AcpHostCapabilities,
  ERR_METHOD_NOT_FOUND,
  formatCapabilityRpcError,
  rpcError,
} = require('./acp-host-capabilities.ts') as {
  AcpHostCapabilities: AcpHostCapabilitiesConstructor;
  ERR_METHOD_NOT_FOUND: number;
  formatCapabilityRpcError: (error: unknown) => { code: string | number; message: string; data?: unknown };
  rpcError: (code: number, message: string) => Error;
};

const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const RUST_PROVIDERS = new Set(['claude', 'codex', 'copilot', 'gemini', 'grok']);
const AGY_IDLE_MS = 3 * 60 * 1000;
const CODEX_IDLE_MS = 5 * 60 * 1000;
const SETTLED_SUBAGENT = new Set(['completed', 'failed', 'stopped', 'killed', 'ended']);

const handshakeCache = new Map<string, { mtimeMs: number; handshake: CoreHandshake }>(); // binPath -> { mtimeMs, handshake }
const handshakeInFlight = new Map<string, Promise<CoreHandshake>>(); // binPath -> Promise<handshake>
const sharedClients = new Map<string, CoreSidecarClient>(); // binPath -> CoreSidecarClient

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

function descendantPidsUnix(rootPid: number): number[] {
  if (process.platform === 'win32' || !Number.isInteger(rootPid) || rootPid <= 1) return [];
  const found: number[] = [];
  const walk = (parent: number): void => {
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
function killPidTree(pid: number): void {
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

function runGitSync(args: string[], cwd: string): string {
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

function quickRepoSnapshots(cwd: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!cwd || !fs.existsSync(cwd)) return map;
  const add = (dir: string): void => {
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
function resolveCoreBinary({ coreBinaryPath = null, allowDevTarget = false }: { coreBinaryPath?: string | null; allowDevTarget?: boolean } = {}): string | null {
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

  const candidates: string[] = [];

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
function locateCoreBinary({ coreBinaryPath = null, allowDevTarget = false, daemonBinaryPath = null }: { coreBinaryPath?: string | null; allowDevTarget?: boolean; daemonBinaryPath?: string | null } = {}): CoreTarget | null {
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

function normalizeCoreTarget(target: CoreTargetInput, prefixArgs: string[] | null = null): CoreTarget {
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

function coreTargetCacheKey(target: CoreTarget): string {
  return target.prefixArgs.length > 0
    ? `${target.binary}\0${target.prefixArgs.join('\0')}`
    : target.binary;
}

/** Resolves `.cmd`/`.bat` sidecar shims on Windows so Node 24 never raises `EINVAL` without a shell. */
function resolveCoreSpawn(target: CoreTargetInput, args: string[] = []): { command: string; args: string[]; shell: boolean } {
  const { binary: binPath, prefixArgs } = normalizeCoreTarget(target);
  const fullArgs = prefixArgs.length > 0 ? [...prefixArgs, ...args] : args;
  const isCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath);
  if (!isCmd) return { command: binPath, args: fullArgs, shell: false };
  const shim = resolveShim(binPath);
  if (shim) return { command: shim.command, args: [...shim.args, ...fullArgs], shell: false };
  return { command: `"${binPath}"`, args: fullArgs, shell: true };
}

function parseCoreHandshake(binPath: string, raw: string | null | undefined): CoreHandshake {
  const line = String(raw || '').split(/\r?\n/).find((l) => l.trim());
  if (!line) throw new Error(`clanker-core --version returned empty output (${binPath})`);
  const handshake = JSON.parse(line) as CoreHandshake;
  if (handshake.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported clanker-core protocolVersion=${handshake.protocolVersion} (expected ${PROTOCOL_VERSION})`);
  }
  if (!Array.isArray(handshake.providers)) {
    throw new Error('clanker-core handshake missing providers array');
  }
  return handshake;
}

/** Verifies the `clanker-core --version` (or multi-call `clankerd core --version`) handshake and caches it per target + mtime. */
function verifyCoreHandshake(target: CoreTargetInput, { prefixArgs = null }: { prefixArgs?: string[] | null } = {}): CoreHandshake {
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
async function verifyCoreHandshakeAsync(target: CoreTargetInput, { prefixArgs = null }: { prefixArgs?: string[] | null } = {}): Promise<CoreHandshake> {
  const resolved = normalizeCoreTarget(target, prefixArgs);
  const cacheKey = coreTargetCacheKey(resolved);
  const stat = await fs.promises.stat(resolved.binary);
  const cached = handshakeCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.handshake;

  const existing = handshakeInFlight.get(cacheKey);
  if (existing) return existing;

  const spec = resolveCoreSpawn(resolved, ['--version']);
  const pending = new Promise<CoreHandshake>((resolve, reject) => {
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
class CoreSidecarClient implements CoreClientLike {
  transport: string;
  binPath: string;
  prefixArgs: string[];
  handshake: CoreHandshake;
  providers: Set<string>;
  sharedKey: string | null;
  child: ChildProcess | null;
  engines: Map<string, RustStreamEngine>;
  pendingCmds: Map<string, CorePendingCommand>;
  trackedChildPids: Map<string, Set<number>>;
  cmdSeq: number;
  framer: NdjsonByteFramerLike;
  intentionalShutdown: boolean;
  dead: boolean;
  _onProcessExit: () => void;

  constructor(target: CoreTargetInput, handshake: CoreHandshake, { sharedKey = null, prefixArgs = null }: { sharedKey?: string | null; prefixArgs?: string[] | null } = {}) {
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

  ensureStarted(): void {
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

    child.stdin?.on('error', () => {});
    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (this.child !== child) return;
      this.framer.push(
        chunk,
        (line) => this._handleLine(line),
        (err) => this._emitDiagnostic(null, `clanker-core framing error: ${err.message}`),
      );
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (this.child !== child) return;
      const text = chunk.toString('utf8').trim();
      if (text) this._emitDiagnostic(null, text);
    });
    child.on('error', (error: Error) => {
      if (this.child !== child) return;
      this._handleUnexpectedExit(null, null, error);
    });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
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

  get pid(): number | null {
    return this.child?.pid || null;
  }

  registerEngine(chatId: string, engine: RustStreamEngine): void {
    this.engines.set(chatId, engine);
  }

  unregisterEngine(chatId: string, engine: RustStreamEngine): void {
    if (this.engines.get(chatId) === engine) {
      this.engines.delete(chatId);
    }
    this.trackedChildPids.delete(chatId);
    if (this.engines.size === 0) {
      this.shutdownGraceful();
    }
  }

  sendCommand(chatId: string | null, turnId: string | null, command: Record<string, unknown>, { expectReply = false }: { expectReply?: boolean } = {}): Promise<unknown> | null {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null || !this.child.stdin?.writable) {
      return expectReply ? Promise.reject(new Error('clanker-core is not running')) : null;
    }
    const id = expectReply ? `cmd-${++this.cmdSeq}` : undefined;
    const envelope: CoreCommandEnvelope = {
      v: PROTOCOL_VERSION,
      kind: 'cmd',
      ...(id ? { id } : {}),
      ...(chatId ? { chatId } : {}),
      ...(turnId ? { turnId } : {}),
      command,
    };
    const payload = `${JSON.stringify(envelope)}\n`;

    if (!expectReply || !id) {
      try {
        this.child.stdin.write(payload);
      } catch { /* exit handler will handle crash */ }
      return null;
    }

    return new Promise((resolve, reject) => {
      this.pendingCmds.set(id, { resolve, reject, chatId });
      try {
        this.child!.stdin!.write(payload);
      } catch (err) {
        this.pendingCmds.delete(id);
        reject(err);
      }
    });
  }

  sendCapabilityResponse(id: unknown, ok: boolean, resultOrError: unknown): void {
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

  updateTrackedPids(chatId: string, pids: unknown[]): void {
    if (!chatId || !Array.isArray(pids)) return;
    const valid = pids.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 1);
    if (valid.length === 0) {
      this.trackedChildPids.delete(chatId);
    } else {
      this.trackedChildPids.set(chatId, new Set(valid));
    }
  }

  shutdownGraceful(): void {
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

  shutdownNow(): void {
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

  _handleLine(line: string): void {
    let frame: any;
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

  async _handleCapabilityRequest(frame: { id: unknown; chatId?: string; method: string; params?: Record<string, unknown> }): Promise<void> {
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

  _emitDiagnostic(chatId: string | null, text: string): void {
    const diag = { agent: 'clanker-core', text, timestamp: new Date().toISOString() };
    if (chatId) {
      this.engines.get(chatId)?.emit('diagnostic', diag);
      return;
    }
    for (const engine of this.engines.values()) {
      engine.emit('diagnostic', diag);
    }
  }

  _rejectAllPending(error: Error): void {
    for (const pending of this.pendingCmds.values()) {
      pending.reject(error);
    }
    this.pendingCmds.clear();
  }

  _handleUnexpectedExit(code: number | null, signal: NodeJS.Signals | null, error: Error | null): void {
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

function getSharedCoreClient(target: CoreTargetInput, { isolatedSidecar = false, prefixArgs = null }: { isolatedSidecar?: boolean; prefixArgs?: string[] | null } = {}): CoreSidecarClient {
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

function shutdownSharedCore(): void {
  for (const client of [...sharedClients.values()]) {
    client.shutdownNow();
  }
  sharedClients.clear();
  shutdownSharedDaemons();
}

function acpSpecFingerprint(spec: unknown): string | ((...args: any[]) => unknown) | null {
  if (!spec) return null;
  if (typeof spec === 'function') return spec as (...args: any[]) => unknown;
  if (typeof spec !== 'object') return String(spec);
  const obj = spec as AcpAgentSpecConfig;
  return JSON.stringify({
    command: obj.command || null,
    args: Array.isArray(obj.args) ? obj.args : [],
    env: obj.env && typeof obj.env === 'object' ? obj.env : null,
    model: obj.model || null,
    mode: obj.mode || null,
    clientCapabilities: obj.clientCapabilities || null,
  });
}

class RustStreamEngine extends EventEmitter {
  _rawOptions: RustStreamEngineOptions;
  cwd: string;
  workspaceRoots: string[] | null;
  attachmentsDir: string | null;
  sessionDir: string | null;
  knowledgeDirs: string[];
  hooksTrusted: boolean;
  models: Record<string, string | undefined>;
  interactive: boolean;
  permissionMode: string | null;
  sessionName: string;
  keepAgyWarm: boolean;
  promptReactions: () => boolean;
  clankerTools: () => boolean;
  agyIdleMs: number;
  codexIdleMs: number;
  wrapSpawn: unknown;
  stopScope: unknown;
  spawn: SpawnFn;
  locate: (agent: string) => LocateResult;
  codexServerFactory: unknown;
  agyQuestionReader: (conversationId: string | undefined, stepIndex: number) => Promise<unknown> | unknown;
  agyThoughtReader: (conversationId: string | undefined, after: number, before: number) => Promise<unknown> | unknown;
  agyContextReader: (conversationId: string | undefined) => Promise<{ tokens?: unknown; limit?: unknown } | null | undefined> | { tokens?: unknown; limit?: unknown } | null | undefined;
  agyUsageReader: (conversationId: string | undefined, afterIdx: number) => Promise<unknown> | unknown;
  agyLatestIdxReader: (conversationId: string | undefined) => Promise<number> | number;
  costPricer: unknown;
  agyHome: string | undefined;
  binaryPaths: Record<string, string | undefined> | null;
  coreBinaryPath: string | null;
  requireRustCore: boolean;
  isolatedSidecar: boolean;
  _acpAgents: Record<string, AcpAgentSpecEntry> | null;
  _daemonConfig: DaemonConfig;
  _daemonFallbackToStdio: boolean;
  _daemonStartAckTimeoutMs: number;
  _startAckTimer: ReturnType<typeof setTimeout> | null;
  _startAckTurnId: string | null;
  _daemonStalled: boolean;
  _pendingDaemonStart: PendingDaemonStart | null;
  _transport: 'daemon' | 'stdio' | 'acp' | 'node' | string | null;
  chatId: string;
  chatEnv: Record<string, string>;
  turnBases: Map<string, string> | null;
  /** Full copies of the same folders, for those with uncommitted work. */
  turnKept?: Map<string, string> | null;
  turnStartedAt: number;
  lastWarmAt: number;
  bridgeAgents: BridgeAgentsLike;
  bridgeTimer: ReturnType<typeof setInterval>;
  _client: CoreClientLike | null;
  _nodeEngine: StreamEngineLike | null;
  _acpClients: Map<string, AcpClientLike>;
  _acpSpecs: Map<string, string | ((...args: any[]) => unknown) | null>;
  _acpHostCapabilities: AcpHostCapabilitiesLike | null;
  _activeAcpClient: AcpClientLike | null;
  _acpPermissionMode: string | null;
  _activeBackend: 'rust' | 'acp' | 'node' | null;
  _activeTurn: boolean;
  _turnDispatched: boolean;
  _activeAgent: string | null;
  _turnSeq: number;
  _currentTurnId: string | null;
  _retiredTurnIds: Set<string>;
  _cachedPids: number[];
  _hasIdleWarm: boolean;
  _pendingApprovals: Set<string>;
  _pendingQuestions: Set<string>;
  _runningSubagents: Set<string>;
  _attachingLiveBuffer: Array<{ event: Record<string, any>; turnId: string | null }> | null;
  _crashedFallbackToNode: boolean;
  _engineFailures: number;
  _coreLaunchError: string;
  _engineRetryAt: number;
  _onBackup: boolean;
  _backupNote: string;
  _daemonFailures: number;
  _daemonRetryAt: number;
  _disposed: boolean;
  _inlineReactionScanner: InlineReactionScannerLike;
  _stripLeadingNewlinesAfterReact: boolean;
  _streamHadText: boolean;
  _emittedTextLen: number;
  _reconnectingDaemon: boolean;

  constructor(options: RustStreamEngineOptions = {}) {
    super();
    const {
      cwd,
      attachmentsDir = null,
      sessionDir = null,
      chatId = null,
      models = {},
      interactive = false,
      permissionMode = null,
      keepAgyWarm = true,
      promptReactions = null,
      clankerTools = null,
      agyIdleMs = AGY_IDLE_MS,
      codexIdleMs = CODEX_IDLE_MS,
      daemonStartAckTimeoutMs = 12000,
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
    this.sessionDir = sessionDir || null;
    this.knowledgeDirs = [];
    this.hooksTrusted = false;
    this.models = models;
    this.interactive = Boolean(interactive);
    this.permissionMode = permissionMode;
    this.sessionName = '';
    this.keepAgyWarm = keepAgyWarm !== false;
    this.promptReactions = typeof promptReactions === 'function' ? promptReactions : () => promptReactions === true;
    this.clankerTools = typeof clankerTools === 'function' ? clankerTools : () => clankerTools ?? this.promptReactions();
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
    this._daemonStartAckTimeoutMs = Number.isFinite(daemonStartAckTimeoutMs) ? Math.max(0, Number(daemonStartAckTimeoutMs)) : 12000;
    this._startAckTimer = null;
    this._startAckTurnId = null;
    this._daemonStalled = false;
    this._pendingDaemonStart = null;
    this._transport = null; // 'daemon' | 'stdio' | 'acp' | 'node' | null

    this.chatId = chatId || `rust-chat-${crypto.randomUUID()}`;
    this.chatEnv = chatId ? { CLANKER_CHAT_ID: chatId } : {};

    this.turnBases = null;
    this.turnKept = null;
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
    this._attachingLiveBuffer = null;
    this._crashedFallbackToNode = false;
    this._engineFailures = 0;
    this._coreLaunchError = '';
    this._engineRetryAt = 0;
    this._onBackup = false;
    this._backupNote = '';
    this._daemonFailures = 0;
    this._daemonRetryAt = 0;
    this._disposed = false;
    this._inlineReactionScanner = createInlineReactionScanner();
    this._stripLeadingNewlinesAfterReact = false;
    this._streamHadText = false;
    this._emittedTextLen = 0;
    this._reconnectingDaemon = false;

    if (this._daemonConfig.requireDaemon && !this._daemonConfig.enabled) {
      throw new Error('clankerd endpoint not configured. Refusing silent fallback to stdio.');
    }

    if (this.requireRustCore && !this._daemonConfig.enabled) {
      // Eagerly resolve & verify handshake so missing/broken binaries fail immediately without silent Node fallback.
      this._ensureClient();
    }
  }

  get live(): unknown {
    return this._nodeEngine?.live || null;
  }

  get hasBackgroundAgents(): boolean {
    return Boolean(
      this.bridgeAgents.active
      || this._nodeEngine?.hasBackgroundAgents
      || (!this._activeTurn && this._runningSubagents.size > 0),
    );
  }

  get _corePid(): number | null {
    return this._client?.pid || null;
  }

  /** Returns the active `ClankerdClient` for this engine when using daemon transport, or `null`. */
  getDaemonClient(): CoreClientLike | null {
    if (this._transport === 'daemon' && this._client && !this._client.dead) {
      return this._client;
    }
    if (this.isolatedSidecar) return null;
    const target = this._resolveActiveDaemonTarget();
    if (target?.endpoint) {
      const ready = getReadyDaemonClient(target.endpoint);
      if (ready) return ready;
    }
    return null;
  }

  /** True when connected to a `clankerd` daemon that natively handles ACP `fs/*` & `terminal/*` capabilities. */
  get daemonHandlesAcpCapabilities(): boolean {
    const client = this.getDaemonClient();
    return Boolean(client && client.acpHostCapabilities === true);
  }

  _getNodeEngine(): StreamEngineLike {
    if (this._nodeEngine) {
      this._nodeEngine.cwd = this.cwd;
      this._nodeEngine.attachmentsDir = this.attachmentsDir;
      this._nodeEngine.knowledgeDirs = this.knowledgeDirs;
      this._nodeEngine.hooksTrusted = this.hooksTrusted;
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
      clankerTools: this.clankerTools,
      agyIdleMs: this.agyIdleMs,
      codexIdleMs: this.codexIdleMs,
      pollBridgeAgents: false,
    });
    engine.knowledgeDirs = this.knowledgeDirs;
    engine.hooksTrusted = this.hooksTrusted;
    engine.sessionName = this.sessionName;
    engine.chatEnv = { ...(this.chatEnv || {}) };
    engine.on('event', (event: { type?: string }) => {
      if (event?.type === 'turn_complete') {
        this._activeTurn = false;
        this._activeBackend = null;
      }
      this.emit('event', event);
    });
    engine.on('diagnostic', (diag: unknown) => this.emit('diagnostic', diag));
    this._nodeEngine = engine;
    return engine;
  }

  _ensureStdioClient(): CoreClientLike | null {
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
        throw new Error(`Failed to launch clanker-core (${label}): ${errorMessage(error)}. Refusing silent fallback to Node.`);
      }
      this._coreLaunchError = `it could not be started: ${errorMessage(error)}`;
      return null;
    }
  }

  _resolveActiveDaemonTarget(): { endpoint: string; token: string } | null {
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
  async connectDaemon(): Promise<{
    transport: 'daemon' | 'stdio' | null;
    client: CoreClientLike | null;
    handshake: CoreHandshake | null;
    fallbackReason: string | null;
  }> {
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
      if (target) this._useStdioInstead(result.fallbackReason);
      this.emit('diagnostic', {
        agent: 'clankerd',
        text: `clankerd unavailable (${result.fallbackReason}); using stdio clanker-core fallback.`,
        timestamp: new Date().toISOString(),
      });
    }
    return result;
  }

  _ensureClient(): CoreClientLike | null {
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
      if (!daemonClient.isReady && typeof daemonClient.connect === 'function') {
        daemonClient.connect().then(
          () => {
            if (this._client === daemonClient) {
              this._pendingDaemonStart = null;
            }
          },
          (error: unknown) => {
            this._handleDaemonConnectFailure(daemonClient, error);
          },
        );
      }
      return daemonClient;
    }
    return this._ensureStdioClient();
  }

  _clearStartAckWatchdog({ recovered = false }: { recovered?: boolean } = {}): void {
    if (this._startAckTimer) {
      clearTimeout(this._startAckTimer);
      this._startAckTimer = null;
    }
    this._startAckTurnId = null;
    if (recovered && this._daemonStalled) {
      this._daemonStalled = false;
      this.emit('event', { type: 'daemon_recovered', chatId: this.chatId });
    } else if (!recovered) {
      this._daemonStalled = false;
    }
  }

  _armStartAckWatchdog(turnId: string, client: CoreClientLike): void {
    this._clearStartAckWatchdog();
    if (client.transport !== 'daemon' || this._daemonStartAckTimeoutMs <= 0) return;
    this._startAckTurnId = turnId;
    const timeoutMs = this._daemonStartAckTimeoutMs;
    this._startAckTimer = setTimeout(() => {
      this._startAckTimer = null;
      if (this._disposed || !this._activeTurn || this._startAckTurnId !== turnId) return;
      this._daemonStalled = true;
      this.emit('event', {
        type: 'daemon_stalled',
        chatId: this.chatId,
        turnId,
        pid: client.pid ?? null,
        elapsedMs: timeoutMs,
        ...(this._activeAgent ? { agent: this._activeAgent } : {}),
      });
    }, timeoutMs);
    this._startAckTimer.unref?.();
  }

  _handleDaemonConnectFailure(daemonClient: CoreClientLike, error: unknown): void {
    if (this._disposed || this._client !== daemonClient) return;
    this._clearStartAckWatchdog();
    const pending = this._pendingDaemonStart;
    this._pendingDaemonStart = null;
    this._client = null;
    daemonClient.unregisterEngine(this.chatId, this);

    const reason = errorMessage(error);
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
        this.emit('event', { type: 'error', code: errorCode(error) || 'DAEMON_CONNECT_ERROR', message: reason, agent });
        this.emit('event', { type: 'turn_complete', interrupted: true, agent });
      }
      return;
    }

    this._useStdioInstead(reason);
    this.emit('diagnostic', {
      agent: 'clankerd',
      text: `clankerd unavailable (${reason}); falling back to stdio clanker-core.`,
      timestamp: new Date().toISOString(),
    });

    if (!pending || !this._activeTurn) return;

    let stdioClient: CoreClientLike | null = null;
    try {
      stdioClient = this._ensureStdioClient();
    } catch (stdioError) {
      if (this.requireRustCore) {
        this._onSidecarCrash(`clankerd fallback failed (${errorMessage(stdioError)})`);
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

    this._useBackup(`neither the background service nor its replacement started: ${reason}`);
    this._transport = 'node';
    this._activeBackend = 'node';
    const node = this._getNodeEngine();
    node.start(pending.opts);
  }

  get acpAgents(): Record<string, AcpAgentSpecEntry> | null {
    return this._acpAgents;
  }

  set acpAgents(value: Record<string, AcpAgentSpecEntry> | null) {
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

  _getAcpClient(agent: string): AcpClientLike | null {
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
      const cfgObj = cfg as AcpAgentSpecConfig;
      const mergedEnv = {
        ...process.env,
        ...(this.chatEnv || {}),
        ...(cfgObj?.env && typeof cfgObj.env === 'object' ? cfgObj.env : {}),
      };
      client = new AcpClientCtor({
        agent,
        cwd: this.cwd,
        spawnImpl: this.spawn,
        promptReactions: Boolean(this.promptReactions()),
        clankerTools: Boolean(this.clankerTools()),
        ...cfgObj,
        env: mergedEnv,
      });
    }
    client.on('event', (rawEvent: Record<string, any>) => {
      if (this._disposed) return;
      const event = rawEvent && typeof rawEvent === 'object' ? { ...rawEvent } : rawEvent;
      if (event?.type === 'approval_required' && event.actionId) {
        const effPerm = this._acpPermissionMode || this.effectivePermissionMode(agent);
        if (effPerm === 'fullAccess' || effPerm === 'bypassPermissions') {
          client!.respondToApproval(event.actionId, true, { always: false });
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
      this._emitWithInlineReactionFilter(event, agent);
    });
    client.on('diagnostic', (diag: unknown) => {
      if (!this._disposed) this.emit('diagnostic', diag);
    });
    this._acpClients.set(agent, client);
    this._acpSpecs.set(agent, acpSpecFingerprint(spec));
    return client;
  }

  _startAcp(opts: StartTurnOptions): null {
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
      this.turnKept = null;
    }

    const spec = this._acpAgents?.[agent];
    const specObj = spec && typeof spec === 'object' ? (spec as AcpAgentSpecConfig) : null;
    const effPerm = this.effectivePermissionMode(agent, permissionMode);
    const effModel = (model && model !== agent ? model : null)
      || specObj?.model
      || (this.models?.[agent] && this.models[agent] !== agent ? this.models[agent] : null)
      || null;
    const effMode = mode || specObj?.mode || null;

    const client = this._getAcpClient(agent)!;
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._resetInlineReactionState();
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
      promptReactions: Boolean(this.promptReactions()),
      clankerTools: Boolean(this.clankerTools()),
      ...(effModel ? { model: effModel } : {}),
      ...(effMode ? { mode: effMode } : {}),
      planMode: Boolean(planMode),
    }).catch(() => {
      // Errors already emitted as `error` + `turn_complete` by `AcpClient.prompt()`.
    });
    return null;
  }

  async setAcpMode(modeId: string, agent: string | null = this._activeAgent): Promise<boolean> {
    const client = this._activeAcpClient || (agent ? this._acpClients.get(agent) : null);
    if (!client || client._closed) return false;
    await client.setSessionMode(modeId);
    return true;
  }

  async setAcpModel(modelId: string, agent: string | null = this._activeAgent): Promise<boolean> {
    const client = this._activeAcpClient || (agent ? this._acpClients.get(agent) : null);
    if (!client || client._closed) return false;
    await client.setSessionModel(modelId);
    return true;
  }

  _isRustAcpTurn(agent: string, opts: StartTurnOptions = { agent }): boolean {
    const isAcpId = agent === 'acp' || (typeof agent === 'string' && agent.startsWith('acp:') && agent.length > 4);
    return isAcpId && Boolean(typeof opts?.acpCommand === 'string' && opts.acpCommand.trim());
  }

  /** Tells the chat and the log about a swap. Nobody should find out from the behaviour that another engine is running. */
  _say(text: string): void {
    log.warn('engine', text);
    this.emit('event', { type: 'notice', agent: this._activeAgent || undefined, text });
  }

  /** The usual engine failed: the built-in one takes over for a while. The chat hears it now, or with its next turn when none is running. */
  _useBackup(reason: string, { now = true }: { now?: boolean } = {}): string {
    this._crashedFallbackToNode = true;
    this._onBackup = true;
    this._engineFailures += 1;
    const wait = ENGINE_RETRY_MS * 2 ** (this._engineFailures - 1);
    this._engineRetryAt = this._engineFailures >= ENGINE_MAX_FAILURES ? Infinity : Date.now() + wait;
    const next = this._engineRetryAt === Infinity
      ? `It failed ${this._engineFailures} times, so this chat stays on the backup until the window is reloaded.`
      : `The usual one is tried again in ${Math.round(wait / 60_000)} min.`;
    const text = `The usual engine stopped working (${reason}). This chat runs on the built-in backup engine. ${next}`;
    this._backupNote = now ? '' : text;
    if (now) this._say(text); else log.warn('engine', text);
    return text;
  }

  /** Says once that this installation has no usual engine for a turn. Checked anew each turn, so nothing sticks. */
  _noteMissing(text: string): void {
    this._onBackup = true;
    if (saidPerWindow.has(text)) return;
    saidPerWindow.add(text);
    this._say(text);
  }

  /** Before a turn: is it time to try the usual engine, or the background service, again? */
  _retryUsualEngine(): void {
    if (this._crashedFallbackToNode && Date.now() >= this._engineRetryAt) {
      this._crashedFallbackToNode = false;
      if (this._backupNote) { this._backupNote = ''; this._onBackup = false; } // it failed between turns and no turn ran on the backup
    }
    if (!this._daemonFallbackToStdio || this._activeTurn || Date.now() < this._daemonRetryAt) return;
    this._daemonFallbackToStdio = false;
    if (!this._resolveActiveDaemonTarget()) { this._daemonFallbackToStdio = true; return; }
    if (this._client?.transport === 'stdio') {
      this._client.unregisterEngine(this.chatId, this);
      this._client = null;
    }
  }

  _useStdioInstead(reason: string): void {
    this._daemonFallbackToStdio = true;
    this._daemonFailures += 1;
    this._daemonRetryAt = this._daemonFailures >= ENGINE_MAX_FAILURES ? Infinity : Date.now() + ENGINE_RETRY_MS * 2 ** (this._daemonFailures - 1);
    this._onBackup = true;
    this._say(`The background service cannot be reached (${reason}). This chat runs without it, so closing the editor ends a running turn.${this._daemonRetryAt === Infinity ? ' It stays that way until the window is reloaded.' : ''}`);
  }

  /** The usual engine took a turn. */
  _usualEngineAnswered(): void {
    if (!this._onBackup || this._crashedFallbackToNode || this._daemonFallbackToStdio) return;
    this._onBackup = false;
    this._say('The usual engine is running this chat again.');
  }

  _shouldRouteToNode(opts: StartTurnOptions): boolean {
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

  effectivePermissionMode(agent: string, override: string | null = null): string {
    const mode = override || this.permissionMode;
    if (mode) return mode;
    // No setting reached this turn. Never read that as permission for everything.
    return agent === 'claude' ? 'auto' : 'ask';
  }

  start(opts: StartTurnOptions = {} as StartTurnOptions): unknown {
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
    } = opts;

    if (this.acpAgents && this.acpAgents[agent]) {
      return this._startAcp(opts);
    }

    this._retryUsualEngine();
    if (this._shouldRouteToNode(opts)) {
      if (this._backupNote) { const note = this._backupNote; this._backupNote = ''; this._say(note); }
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
      this.turnStartedAt = node.turnStartedAt || 0;
      return res;
    }

    // Ensure clanker-core is available before dispatching; if missing on non-strict builds, fall back and say so.
    let client: CoreClientLike | null = null;
    this._coreLaunchError = '';
    try {
      client = this._ensureClient();
    } catch (error) {
      if (this.requireRustCore) throw error;
      client = null;
    }
    if (!client) {
      this._activeAgent = agent;
      if (this._coreLaunchError) this._useBackup(this._coreLaunchError);
      else this._noteMissing('The usual engine (clanker-core) is not part of this installation, so chats run on the built-in backup engine. Reinstall Clanker Controller to get it back.');
      const node = this._getNodeEngine();
      this._activeBackend = 'node';
      this._activeTurn = true;
      this._activeAgent = agent;
      const res = node.start(opts);
      this.turnBases = node.turnBases;
      this.turnStartedAt = node.turnStartedAt || 0;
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
      this._activeAgent = agent;
      this._noteMissing(`The running engine does not know ${agent} yet, so its chats run on the built-in backup engine. Reload the window to start the current version.`);
      const node = this._getNodeEngine();
      this._activeBackend = 'node';
      this._activeTurn = true;
      return node.start(opts);
    }

    // Cancel any previous Node or ACP turn if switching back to Rust.
    if (this._activeBackend === 'node') {
      this._nodeEngine?.cancel();
    } else if (this._activeBackend === 'acp' && this._activeAcpClient) {
      this._activeAcpClient.cancel();
    }

    // Resolve CLI binary path (same `locateImpl` contract as Node StreamEngine).
    let binaryPath: string | null = null;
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
      this.turnKept = null;
    }

    const effModel = model || this.models[agent] || defaultModel(agent)?.model || null;
    const effPermission = this.effectivePermissionMode(agent, permissionMode);
    const isCompacting = Boolean(compact || autoCompact);
    const useReactions = (agent === 'claude' || agent === 'copilot' || rustAcpTurn) && Boolean(this.promptReactions());
    const activeAccountId = agent === 'codex' && codexProfile?.id
      ? codexProfile.id
      : accountId(agent);
    const activeAccountEnv = agent === 'codex' && codexProfile?.env
      ? codexProfile.env
      : accountEnv(agent);

    const env: Record<string, string | undefined> = {};
    Object.assign(env, cliTelemetry(agent).env || {});
    Object.assign(env, activeAccountEnv || {});
    Object.assign(env, this.chatEnv || {});
    if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
    // Only the Claude driver draws `react` and `clanker_present` calls; the others get the host tools and use fenced blocks.
    if ((agent === 'claude' || agent === 'copilot' || agent === 'codex' || rustAcpTurn) && this.clankerTools()) {
      env.CLANKER_REACTION_MCP_CONFIG = reactionMcpConfigFile({ react: useReactions, ui: agent === 'claude' });
    }
    // The project's PreToolUse rules, asked before every tool call in every permission mode (lib/command-guard.ts).
    if (agent === 'claude') {
      const guardFile = claudeGuardFile(this.cwd, { trusted: this.hooksTrusted });
      if (guardFile) env.CLANKER_CLAUDE_SETTINGS = guardFile;
    }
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
    const effectiveSessionDir = (typeof opts.sessionDir === 'string' && opts.sessionDir)
      ? opts.sessionDir
      : this.sessionDir;
    const rawWorkspaceRoots = Array.isArray(opts.workspaceRoots) && opts.workspaceRoots.length > 0
      ? opts.workspaceRoots
      : (Array.isArray(this.workspaceRoots) && this.workspaceRoots.length > 0
          ? this.workspaceRoots
          : (this.cwd ? [this.cwd] : []));
    const effectiveWorkspaceRoots = rawWorkspaceRoots.filter((r): r is string => typeof r === 'string' && r.length > 0);
    const command: Record<string, unknown> & { agent: string } = {
      type: 'start_turn',
      agent,
      prompt: String(prompt ?? ''),
      cwd: this.cwd,
      ...(effectiveWorkspaceRoots.length ? { workspaceRoots: effectiveWorkspaceRoots } : {}),
      ...(effectiveSessionDir ? { sessionDir: effectiveSessionDir } : {}),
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
    this._resetInlineReactionState();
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

    this._armStartAckWatchdog(turnId, client);
    client.sendCommand(this.chatId, turnId, command, { expectReply: true })?.then(
      () => {
        if (this._startAckTurnId === turnId) {
          this._clearStartAckWatchdog({ recovered: true });
        }
        if (!this._disposed && this._currentTurnId === turnId) this._usualEngineAnswered();
      },
      (err: unknown) => {
        // Unexpected crash or pre-ready daemon fallback is handled centrally; if the daemon
        // socket stayed open and rejected `start_turn`, surface a stalled alert rather than hanging silently.
        if (
          !this._disposed
          && this._activeTurn
          && this._currentTurnId === turnId
          && client.transport === 'daemon'
          && client.isReady
          && !this._daemonStalled
        ) {
          this._clearStartAckWatchdog();
          this._daemonStalled = true;
          this.emit('event', {
            type: 'daemon_stalled',
            chatId: this.chatId,
            turnId,
            pid: client.pid ?? null,
            elapsedMs: 0,
            reason: errorMessage(err),
            ...(this._activeAgent ? { agent: this._activeAgent } : {}),
          });
        }
      },
    );
    return null;
  }

  respondToApproval(actionId: string, approved: boolean, { always = false, optionId = null, outcome = null }: { always?: boolean; optionId?: string | null; outcome?: string | null } = {}): boolean {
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
    const cmd: Record<string, unknown> = {
      type: 'respond_approval',
      actionId,
      ...(optionId ? { optionId } : {}),
      ...(outcome ? { outcome } : {}),
      ...(optionId || outcome === 'cancelled' ? {} : { approved: Boolean(approved), always: Boolean(always) }),
    };
    this._client.sendCommand(this.chatId, null, cmd, { expectReply: false });
    return true;
  }

  respondToQuestion(actionId: string, answers: Record<string, unknown> | null | undefined): boolean {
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

  async backgroundTask(toolUseId?: string): Promise<{ ok: boolean; unsupported?: boolean; provider?: string; error?: string }> {
    if (this._activeBackend === 'node' && this._nodeEngine?.backgroundTask) {
      return this._nodeEngine.backgroundTask(toolUseId);
    }
    if (this._activeBackend === 'acp' || !this._activeTurn || !this._client || this._client.dead) {
      return { ok: false, unsupported: true };
    }
    try {
      const cmd: Record<string, unknown> = { type: 'background_task' };
      if (toolUseId && String(toolUseId).trim()) cmd.toolUseId = String(toolUseId).trim();
      const res = await this._client.sendCommand(this.chatId, null, cmd, { expectReply: true }) as { ok?: boolean; provider?: string } | undefined;
      return { ok: res?.ok !== false, provider: res?.provider };
    } catch (err) {
      const msg = (err as Error)?.message || '';
      const code = (err as { code?: string })?.code || '';
      if (code === 'UNSUPPORTED' || /unsupported/i.test(msg)) return { ok: false, unsupported: true, error: msg };
      return { ok: false, error: msg || 'Could not move task to background.' };
    }
  }

  async steerTurn(
    prompt: string,
    { attachments = [], mode = 'steer' }: { attachments?: string[]; mode?: 'steer' | 'side_question' } = {},
  ): Promise<{ ok: boolean; unsupported?: boolean; provider?: string; answer?: string; error?: string }> {
    if (this._activeBackend === 'node' && this._nodeEngine?.steerTurn) {
      return this._nodeEngine.steerTurn(prompt, { attachments, mode });
    }
    if (this._activeBackend === 'acp' || !this._activeTurn || !this._client || this._client.dead) {
      return { ok: false, unsupported: true };
    }
    try {
      const res = await this._client.sendCommand(
        this.chatId,
        null,
        { type: 'steer_turn', prompt, attachments, mode },
        { expectReply: true },
      ) as { ok?: boolean; provider?: string } | undefined;
      return { ok: res?.ok !== false, provider: res?.provider };
    } catch (err) {
      const msg = (err as Error)?.message || '';
      const code = (err as { code?: string })?.code || '';
      if (code === 'UNSUPPORTED' || /unsupported/i.test(msg)) return { ok: false, unsupported: true, error: msg };
      return { ok: false, error: msg || 'Could not steer active turn.' };
    }
  }

  interrupt(): boolean {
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
    this._clearStartAckWatchdog();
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

  _retireTurnId(turnId: string | null | undefined): void {
    if (!turnId) return;
    this._retiredTurnIds.add(turnId);
    while (this._retiredTurnIds.size > 64) {
      const oldest = this._retiredTurnIds.values().next().value;
      if (oldest !== undefined) this._retiredTurnIds.delete(oldest);
    }
  }

  _cancelRust(): void {
    this._clearStartAckWatchdog();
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

  cancel(): void {
    this._pendingDaemonStart = null;
    this._resetInlineReactionState();
    this._cancelRust();
    if (this._activeAcpClient) {
      this._activeAcpClient.cancel();
      this._activeAcpClient = null;
    }
    this._nodeEngine?.cancel();
    this._activeBackend = null;
  }

  hasIdleWarm(): boolean {
    return Boolean(this._hasIdleWarm || this._nodeEngine?.hasIdleWarm?.());
  }

  activeChildPids(): number[] {
    const pids = new Set<number>();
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

  releaseIdleWarm(): boolean {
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

  async enableRemote(opts: Record<string, unknown>): Promise<unknown> {
    if (this._activeBackend === 'rust' && this._activeTurn) {
      this._cancelRust();
    }
    return this._getNodeEngine().enableRemote(opts);
  }

  async disableRemote(): Promise<void> {
    if (!this._nodeEngine) return;
    return this._nodeEngine.disableRemote();
  }

  /** Returns true when this engine is streaming an active turn on a shared `clankerd` that survives window reload/close. */
  isSurvivingInDaemon(): boolean {
    return Boolean(
      this._transport === 'daemon'
      && this._activeTurn
      && !this._daemonConfig.ownsDaemon
      && this._client
      && !this._client.dead,
    );
  }

  /**
   * Reattaches this engine to an existing turn running on a primary or draining `clankerd` daemon.
   * Connects to the owning daemon, calls `clankerd/attach_session`, emits `reattached` (plus a synthetic
   * snapshot delta when needed), replays buffered events and pending approvals, and streams live events.
   */
  async attachToExistingTurn({
    chatId = this.chatId,
    daemonEndpoint = null,
    daemonToken = null,
    replay = true,
  }: {
    chatId?: string;
    daemonEndpoint?: string | null;
    daemonToken?: string | null;
    replay?: boolean;
  } = {}): Promise<{
    attached: boolean;
    active: boolean;
    chatId: string;
    turnId: string | null;
    agent: string | null;
    model: string | null;
    activeQueueId: string | null;
    snapshot: unknown;
    replayedCount: number;
    pendingApprovalCount: number;
  }> {
    const targetChatId = chatId || this.chatId;
    const fallbackTarget = this._resolveActiveDaemonTarget();
    const endpoint = daemonEndpoint || fallbackTarget?.endpoint || null;
    const token = daemonToken ?? fallbackTarget?.token ?? '';
    if (!endpoint) {
      return {
        attached: false,
        active: false,
        chatId: targetChatId,
        turnId: null,
        agent: null,
        model: null,
        activeQueueId: null,
        snapshot: null,
        replayedCount: 0,
        pendingApprovalCount: 0,
      };
    }

    const client = getSharedDaemonClient({
      endpoint,
      token,
      connectTimeoutMs: this._daemonConfig.connectTimeoutMs,
      authTimeoutMs: this._daemonConfig.authTimeoutMs,
      ownsDaemon: false,
      handshake: this._daemonConfig.handshake,
      killPidTree: this._daemonConfig.killPidTree || killPidTree,
    }, { isolated: this.isolatedSidecar });

    if (typeof client.connect === 'function') {
      await client.connect();
    }
    if (typeof client.attachSession !== 'function') {
      return {
        attached: false,
        active: false,
        chatId: targetChatId,
        turnId: null,
        agent: null,
        model: null,
        activeQueueId: null,
        snapshot: null,
        replayedCount: 0,
        pendingApprovalCount: 0,
      };
    }

    if (this._client && this._client !== client) {
      this._client.unregisterEngine(this.chatId, this);
    }
    this.chatId = targetChatId;
    this._client = client;
    this._transport = 'daemon';
    this._activeBackend = 'rust';
    this._attachingLiveBuffer = [];
    client.registerEngine(this.chatId, this);

    let res: Record<string, any> | null = null;
    try {
      res = (await client.attachSession(this.chatId, { replay })) as Record<string, any> | null;
    } catch (error) {
      this._attachingLiveBuffer = null;
      client.unregisterEngine(this.chatId, this);
      if (this._client === client) this._client = null;
      throw error;
    }

    const liveBuffer = this._attachingLiveBuffer || [];
    this._attachingLiveBuffer = null;

    if (!res || typeof res !== 'object') {
      client.unregisterEngine(this.chatId, this);
      if (this._client === client) this._client = null;
      return {
        attached: false,
        active: false,
        chatId: this.chatId,
        turnId: null,
        agent: null,
        model: null,
        activeQueueId: null,
        snapshot: null,
        replayedCount: 0,
        pendingApprovalCount: 0,
      };
    }

    const active = Boolean(res.active);
    const turnId = typeof res.turnId === 'string' && res.turnId ? res.turnId : null;
    const agent = typeof res.agent === 'string' && res.agent ? res.agent : this._activeAgent;
    const model = typeof res.model === 'string' && res.model ? res.model : null;
    const activeQueueId = typeof res.activeQueueId === 'string' && res.activeQueueId ? res.activeQueueId : null;
    const snapshot = res.snapshot ?? null;

    const unwrapEvent = (item: unknown): { event: Record<string, any>; turnId: string | null } | null => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, any>;
      if (rec.kind === 'event' && rec.event && typeof rec.event === 'object') {
        return { event: rec.event as Record<string, any>, turnId: typeof rec.turnId === 'string' ? rec.turnId : turnId };
      }
      if (typeof rec.type === 'string') {
        return { event: rec, turnId: typeof rec.turnId === 'string' ? rec.turnId : turnId };
      }
      return null;
    };

    const rawReplayed = Array.isArray(res.replayed)
      ? res.replayed
      : (Array.isArray(res.buffered) ? res.buffered : []);
    const replayed = rawReplayed.map(unwrapEvent).filter((x): x is { event: Record<string, any>; turnId: string | null } => x !== null);
    const rawApprovals = Array.isArray(res.pendingApprovals) ? res.pendingApprovals : [];
    const pendingApprovals = rawApprovals.map(unwrapEvent).filter((x): x is { event: Record<string, any>; turnId: string | null } => x !== null);

    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._activeAgent = agent;
    this._currentTurnId = turnId;
    this._activeTurn = active;
    this._turnDispatched = active;

    this.emit('event', {
      type: 'reattached',
      chatId: this.chatId,
      turnId,
      agent,
      model,
      active,
      activeQueueId,
      snapshot,
      daemonEndpoint: endpoint,
      replayedCount: replayed.length,
      pendingApprovalCount: pendingApprovals.length,
    });

    // If a snapshot carries accumulated text that precedes (or replaces) the buffered replay ring,
    // emit a synthetic delta for the missing prefix so downstream listeners observe the full reply.
    const snapshotText = typeof snapshot === 'string'
      ? snapshot
      : (snapshot && typeof snapshot === 'object' && typeof (snapshot as { text?: unknown }).text === 'string'
          ? (snapshot as { text: string }).text
          : '');
    if (snapshotText) {
      let replayedDeltaText = '';
      for (const item of replayed) {
        if (item.event.type === 'delta' && typeof item.event.text === 'string') {
          replayedDeltaText += item.event.text;
        }
      }
      if (replayedDeltaText.length === 0) {
        this._onCoreEvent({ type: 'delta', text: snapshotText, ...(agent ? { agent } : {}), reattached: true }, turnId);
      } else if (snapshotText.length > replayedDeltaText.length && snapshotText.endsWith(replayedDeltaText)) {
        const missingPrefix = snapshotText.slice(0, snapshotText.length - replayedDeltaText.length);
        if (missingPrefix) {
          this._onCoreEvent({ type: 'delta', text: missingPrefix, ...(agent ? { agent } : {}), reattached: true }, turnId);
        }
      }
    }

    for (const item of replayed) {
      this._onCoreEvent(item.event, item.turnId);
    }

    for (const item of pendingApprovals) {
      const actionId = typeof item.event.actionId === 'string' ? item.event.actionId : null;
      if (actionId && (this._pendingApprovals.has(actionId) || this._pendingQuestions.has(actionId))) {
        continue;
      }
      this._onCoreEvent(item.event, item.turnId);
    }

    for (const bufferedLive of liveBuffer) {
      this._onCoreEvent(bufferedLive.event, bufferedLive.turnId);
    }

    if (this._activeTurn && client.transport === 'daemon') {
      const probeTurnId = this._currentTurnId || turnId || `reattach-${this.chatId}`;
      this._armStartAckWatchdog(probeTurnId, client);
      client.sendCommand(this.chatId, null, { type: 'active_pids' }, { expectReply: true })?.then(
        () => {
          if (this._startAckTurnId === probeTurnId) {
            this._clearStartAckWatchdog({ recovered: true });
          }
        },
        () => { /* handled by watchdog or close handler */ },
      );
    }

    return {
      attached: true,
      active: this._activeTurn,
      chatId: this.chatId,
      turnId,
      agent,
      model,
      activeQueueId,
      snapshot,
      replayedCount: replayed.length,
      pendingApprovalCount: pendingApprovals.length,
    };
  }

  attachExistingSession(opts: Parameters<RustStreamEngine['attachToExistingTurn']>[0] = {}): ReturnType<RustStreamEngine['attachToExistingTurn']> {
    return this.attachToExistingTurn(opts);
  }

  /**
   * Detaches from a shared `clankerd` session cleanly during window reload/close
   * without calling `stop_turn` or `dispose_chat` so active CLI turns keep running.
   */
  detach(): void {
    this.dispose({ detach: true });
  }

  dispose({ detach = false }: { detach?: boolean } = {}): void {
    if (this._disposed) return;
    const shouldDetach = detach || this.isSurvivingInDaemon();
    this._disposed = true;
    clearInterval(this.bridgeTimer);
    this._clearStartAckWatchdog();
    this._pendingDaemonStart = null;
    this._attachingLiveBuffer = null;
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
        if (shouldDetach && client.transport === 'daemon' && typeof client.detachSession === 'function') {
          client.detachSession(this.chatId).catch(() => {});
        } else if (!shouldDetach) {
          client.sendCommand(
            this.chatId,
            null,
            { type: 'dispose_chat', chatId: this.chatId },
            { expectReply: false },
          );
        }
      }
      client.unregisterEngine(this.chatId, this);
    }
    this._nodeEngine?.dispose();
    this._nodeEngine = null;
  }

  _updateCoreState(pids: unknown, idleWarm: unknown): void {
    if (Array.isArray(pids)) {
      this._cachedPids = pids.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p > 1);
    }
    if (typeof idleWarm === 'boolean') {
      this._hasIdleWarm = idleWarm;
      if (idleWarm) this.lastWarmAt = Date.now();
    }
  }

  _onCoreEvent(rawEvent: Record<string, any> | null | undefined, turnId: string | null = null): void {
    if (this._disposed || !rawEvent || typeof rawEvent !== 'object') return;
    if (this._attachingLiveBuffer) {
      this._attachingLiveBuffer.push({ event: { ...rawEvent }, turnId });
      return;
    }
    const event: Record<string, any> = { ...rawEvent };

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

    if (this._startAckTimer || this._daemonStalled) {
      this._clearStartAckWatchdog({ recovered: true });
    }

    if (event.type === 'turn_bases') {
      if (Array.isArray(event.bases) && event.bases.length > 0) {
        this.turnBases = new Map(event.bases.map((b: { root: string; ref: string }) => [b.root, b.ref]));
        this.turnKept = new Map(event.bases.filter((b: { kept?: string }) => b.kept).map((b: { root: string; kept: string }) => [b.root, b.kept]));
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
      if (!event.interrupted) {
        this._engineFailures = 0;
        if (this._transport === 'daemon') this._daemonFailures = 0;
      }
      if (!this._hasIdleWarm) {
        this._cachedPids = [];
      }
    }

    this._emitWithInlineReactionFilter(event, event.agent || this._activeAgent || undefined);
  }

  _resetInlineReactionState(): void {
    this._inlineReactionScanner.reset();
    this._stripLeadingNewlinesAfterReact = false;
    this._streamHadText = false;
    this._emittedTextLen = 0;
  }

  _emitWithInlineReactionFilter(event: Record<string, any>, fallbackAgent?: string): void {
    const agent = (typeof event?.agent === 'string' && event.agent) || fallbackAgent;
    if (event?.type === 'delta' && typeof event.text === 'string' && event.text && !event.reattached) {
      const scanned = this._inlineReactionScanner.push(event.text);
      if (scanned.emoji) {
        this.emit('event', { type: 'reaction', emoji: scanned.emoji, ...(agent ? { agent } : {}) });
        if (!this._streamHadText && !scanned.text) this._stripLeadingNewlinesAfterReact = true;
      }
      let outText = scanned.text;
      if (outText && this._stripLeadingNewlinesAfterReact && !this._streamHadText) {
        outText = outText.replace(/^(?:\r?\n)+/, '');
        if (outText) this._stripLeadingNewlinesAfterReact = false;
      }
      event.text = outText;
      if (!event.text && !event.images?.length && !event.resourceLink) return;
      if (event.text) {
        this._streamHadText = true;
        this._emittedTextLen += event.text.length;
      }
      this.emit('event', event);
      return;
    }
    if (event?.type === 'delta' && typeof event.text === 'string' && event.text && event.reattached) {
      this._streamHadText = true;
      this._emittedTextLen += event.text.length;
      this.emit('event', event);
      return;
    }
    if (event?.type === 'turn_complete') {
      const flushed = this._inlineReactionScanner.flush();
      let outText = flushed.text;
      if (outText && this._stripLeadingNewlinesAfterReact && !this._streamHadText) {
        outText = outText.replace(/^(?:\r?\n)+/, '');
      }
      this._resetInlineReactionState();
      if (flushed.emoji) {
        this.emit('event', { type: 'reaction', emoji: flushed.emoji, ...(agent ? { agent } : {}) });
      }
      if (outText) {
        this.emit('event', { type: 'delta', text: outText, ...(agent ? { model: agent, agent } : {}) });
      }
      this.emit('event', event);
      return;
    }
    this.emit('event', event);
  }

  _getAcpHostCapabilities(): AcpHostCapabilitiesLike {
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

  async _handleHostCapability(method: string, params: Record<string, any> = {}): Promise<unknown> {
    if (method === 'agy_trajectory_read') {
      return this._handleAgyTrajectoryRead(params || {});
    }
    if (AcpHostCapabilities.isCapabilityMethod(method)) {
      return this._getAcpHostCapabilities().handleRequest(method, params || {});
    }
    throw rpcError(ERR_METHOD_NOT_FOUND, `${method} is not implemented in protocol v${PROTOCOL_VERSION}`);
  }

  async _handleAgyTrajectoryRead(params: Record<string, any>): Promise<Record<string, unknown>> {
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

  _onSidecarCrash(
    detail: string,
    meta?: { fromDaemonDisconnect?: boolean; ownsDaemon?: boolean; endpoint?: string | null; token?: string | null },
  ): void {
    if (this._disposed) return;
    const wasDispatched = this._turnDispatched;
    const agent = this._activeAgent || 'claude';
    this._client = null;

    // A dropped IPC pipe to a still-alive shared clankerd does NOT mean the provider CLI died.
    // Reattach first so we keep streaming the live turn instead of spawning a second Codex CLI
    // on the built-in backup engine and deadlocking against clankerd's own Codex writer lock.
    if (
      meta?.fromDaemonDisconnect
      && !meta.ownsDaemon
      && wasDispatched
      && meta.endpoint
      && !this._reconnectingDaemon
    ) {
      this._reconnectingDaemon = true;
      void this._recoverSharedDaemonDisconnect(detail, meta.endpoint, meta.token ?? '', agent);
      return;
    }

    this._finalizeSidecarCrash(detail, wasDispatched, agent);
  }

  async _recoverSharedDaemonDisconnect(
    detail: string,
    endpoint: string,
    token: string,
    agent: string,
  ): Promise<void> {
    let client: CoreClientLike | null = null;
    try {
      client = getSharedDaemonClient({
        endpoint,
        token,
        connectTimeoutMs: 1500,
        authTimeoutMs: 1500,
        ownsDaemon: false,
        handshake: this._daemonConfig.handshake,
        killPidTree: this._daemonConfig.killPidTree || killPidTree,
      }, { isolated: this.isolatedSidecar });

      if (typeof client.connect === 'function') {
        await client.connect();
      }
      if (this._disposed || !this._turnDispatched) {
        return;
      }

      this._client = client;
      this._transport = 'daemon';
      this._activeBackend = 'rust';
      this._attachingLiveBuffer = [];
      client.registerEngine(this.chatId, this);

      let attachTimer: ReturnType<typeof setTimeout> | null = null;
      const res = (typeof client.attachSession === 'function'
        ? await Promise.race([
            client.attachSession(this.chatId, { replay: false }),
            new Promise<never>((_resolve, reject) => {
              attachTimer = setTimeout(() => reject(new Error('Timed out reattaching to clankerd session')), 1500);
              attachTimer.unref?.();
            }),
          ]).finally(() => { if (attachTimer) clearTimeout(attachTimer); })
        : null) as Record<string, any> | null;

      const liveBuffer = this._attachingLiveBuffer || [];
      this._attachingLiveBuffer = null;

      if (this._disposed) {
        client.unregisterEngine(this.chatId, this);
        if (this._client === client) this._client = null;
        return;
      }

      const snapshot = res?.snapshot && typeof res.snapshot === 'object'
        ? (res.snapshot as Record<string, any>)
        : null;
      const active = Boolean(res?.active);
      const completed = Boolean(snapshot?.completed);

      if (res && (active || completed)) {
        if (typeof res.turnId === 'string' && res.turnId) this._currentTurnId = res.turnId;
        if (typeof res.agent === 'string' && res.agent) this._activeAgent = res.agent;
        const snapshotText = typeof snapshot?.text === 'string' ? snapshot.text : '';
        if (snapshotText.length > this._emittedTextLen) {
          const missingSuffix = snapshotText.slice(this._emittedTextLen);
          if (missingSuffix) {
            this._onCoreEvent({
              type: 'delta',
              text: missingSuffix,
              ...(this._activeAgent ? { agent: this._activeAgent } : {}),
              reattached: true,
            }, this._currentTurnId);
          }
        }

        const rawApprovals = Array.isArray(res.pendingApprovals) ? res.pendingApprovals : [];
        for (const item of rawApprovals) {
          const ev = item?.kind === 'event' && item.event ? item.event : item;
          const actionId = typeof ev?.actionId === 'string' ? ev.actionId : null;
          if (!ev?.type || (actionId && (this._pendingApprovals.has(actionId) || this._pendingQuestions.has(actionId)))) {
            continue;
          }
          this._onCoreEvent(ev, this._currentTurnId);
        }

        for (const bufferedLive of liveBuffer) {
          this._onCoreEvent(bufferedLive.event, bufferedLive.turnId);
        }

        this.emit('diagnostic', {
          agent: 'clankerd',
          text: `Reconnected to live clankerd session after ${detail} (active=${active}, completed=${completed}).`,
          timestamp: new Date().toISOString(),
        });

        if (!active && completed && this._turnDispatched) {
          this._onCoreEvent({
            type: 'turn_complete',
            agent: this._activeAgent || agent,
            interrupted: Boolean(snapshot?.interrupted),
            ...(snapshot?.costUsd != null ? { costUsd: snapshot.costUsd } : {}),
            ...(snapshot?.totalTokens != null ? { totalTokens: snapshot.totalTokens } : {}),
            ...(snapshot?.usage ? { usage: snapshot.usage } : {}),
          }, this._currentTurnId);
        }
        return;
      }

      // Daemon is alive, but this turn is no longer recoverable there. Dispose the chat on
      // clankerd first so any lingering warm Codex app-server releases its writer lock before
      // the backup engine tries to resume the thread.
      client.unregisterEngine(this.chatId, this);
      if (this._client === client) this._client = null;
      try {
        client.sendCommand(this.chatId, null, { type: 'dispose_chat', chatId: this.chatId }, { expectReply: false });
      } catch { /* best effort */ }
    } catch {
      this._attachingLiveBuffer = null;
      if (client) {
        try { client.unregisterEngine(this.chatId, this); } catch { /* ignore */ }
        if (this._client === client) this._client = null;
        if (client.isReady) {
          try {
            client.sendCommand(this.chatId, null, { type: 'dispose_chat', chatId: this.chatId }, { expectReply: false });
          } catch { /* best effort */ }
        }
      }
    } finally {
      this._reconnectingDaemon = false;
    }

    if (!this._disposed && this._turnDispatched) {
      this._finalizeSidecarCrash(detail, true, agent);
    }
  }

  _finalizeSidecarCrash(detail: string, wasDispatched: boolean, agent: string): void {
    this._client = null;
    this._activeTurn = false;
    this._turnDispatched = false;
    this._hasIdleWarm = false;
    this._cachedPids = [];
    this._pendingApprovals.clear();
    this._pendingQuestions.clear();
    this._runningSubagents.clear();
    this._acpHostCapabilities?.cleanupTerminals();
    const text = this._useBackup(`clanker-core exited unexpectedly: ${detail}`, { now: false });

    if (wasDispatched) {
      this._backupNote = '';
      this.emit('event', {
        type: 'notice',
        agent,
        text: `This turn was interrupted. ${text}`,
      });
      this.emit('event', {
        type: 'turn_complete',
        agent,
        interrupted: true,
        interruptionReason: 'engine_stopped',
      });
    }
  }
}

function isRustCoreEnabled(getSetting: (() => unknown) | null = null): boolean {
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

function isRealStreamEngine(ctor: unknown): boolean {
  if (!ctor) return false;
  if (_StreamEngine) return ctor === _StreamEngine;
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
  DEFAULT_SHARED_IDLE_TIMEOUT_MS,
  hashFileSha256,
  prepareDaemonLaunchBinary,
  resolveDaemonBinary,
  verifyDaemonHandshake,
  verifyDaemonHandshakeAsync,
  ensureSharedDaemon,
  ensureLocalDaemon,
  getLocalDaemon,
  getReadyDaemonClient,
  getActiveServiceClient,
  disconnectLocalDaemon,
  stopLocalDaemon,
  restartLocalDaemon,
  listAllActiveSessions,
  readDrainingDaemons,
  pruneDrainingDaemons,
  isRustCoreEnabled,
  isClankerdEnabled,
  isRealStreamEngine,
  getSharedCoreClient,
  shutdownSharedCore,
  shutdownSharedDaemons,
  connectWithFallback,
};

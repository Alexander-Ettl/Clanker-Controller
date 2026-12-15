'use strict';

// Authenticated Unix domain socket / Windows named-pipe NDJSON client for `clankerd`.
// Speaks the frozen Clanker Core v1 envelope (`core/protocol/schema/envelope.schema.json`)
// after an initial bearer-token auth handshake, with clean fallback to the v0.4 stdio
// `clanker-core` sidecar transport.

const { EventEmitter } = require('node:events') as typeof import('node:events');
const { spawn, execFile, execFileSync } = require('node:child_process') as typeof import('node:child_process');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const net = require('node:net') as typeof import('node:net');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

import type { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';

interface ShimResolution {
  command: string;
  args: string[];
}

interface RpcErrorPayload {
  code: string;
  message: string;
  data?: Record<string, unknown>;
}

interface AcpHostCapabilitiesStatic {
  isCapabilityMethod(method: unknown): boolean;
}

const { resolveShim } = require('./binary-locator.js') as {
  resolveShim: (binPath: string) => ShimResolution | null;
};
const { coreTargetDirs } = require('./paths.ts') as {
  coreTargetDirs: (opts?: { env?: NodeJS.ProcessEnv; fromDir?: string }) => string[];
};
const {
  AcpHostCapabilities,
  ERR_METHOD_NOT_FOUND,
  formatCapabilityRpcError,
  rpcError,
} = require('./acp-host-capabilities.js') as {
  AcpHostCapabilities: AcpHostCapabilitiesStatic;
  ERR_METHOD_NOT_FOUND: number;
  formatCapabilityRpcError: (err: unknown) => RpcErrorPayload;
  rpcError: (code: number, message: string, data?: unknown) => Error & { code: number; data?: unknown };
};

interface DaemonHandshakeCapabilities {
  hostRpc?: string[];
  reservedHostRpc?: string[];
  acpEvents?: boolean;
  acpClient?: boolean;
  [key: string]: unknown;
}

interface DaemonHandshake {
  name: string;
  version: string;
  protocolVersion: number;
  providers: string[];
  capabilities?: DaemonHandshakeCapabilities;
  authMethod?: string;
  pid?: number;
  [key: string]: unknown;
}

interface DaemonWelcome {
  daemon?: string;
  name?: string;
  pid?: number;
  protocolVersion?: number;
  core?: Partial<DaemonHandshake> & Record<string, unknown>;
  handshake?: Partial<DaemonHandshake> & Record<string, unknown>;
  services?: Record<string, number | string>;
  [key: string]: unknown;
}

interface SharedDaemonState {
  endpoint: string;
  token: string;
  pid: number | null;
  protocolVersion: number;
  startedAt: number;
}

interface DaemonHandshakeCacheEntry {
  mtimeMs: number;
  handshake: DaemonHandshake;
}

interface ClankerdClientError extends Error {
  code: string;
  cause?: unknown;
}

interface ClankerdClientEngineLike {
  _onCoreEvent(event: unknown, turnId?: string): void;
  _updateCoreState(pids: number[], idleWarm?: unknown): void;
  _onSidecarCrash(detail: string): void;
  _handleHostCapability?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  _handleAgyTrajectoryRead?: (params: Record<string, unknown>) => Promise<unknown>;
  emit(event: string, ...args: unknown[]): boolean;
}

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  chatId: string | null;
}

interface OutboundQueueItem {
  payload: string;
  id: string | undefined;
  chatId: string | null;
  turnId: string | null;
  command: unknown;
}

type ClientState = 'idle' | 'connecting' | 'authenticating' | 'ready' | 'closed';

interface AuthFrameBuilderInput {
  id: string;
  token: string;
  protocolVersion: number;
}

interface ClankerdClientOptions {
  endpoint?: string | null;
  socketPath?: string | null;
  token?: string | null;
  handshake?: DaemonHandshake | null;
  connectTimeoutMs?: number;
  authTimeoutMs?: number;
  maxFrameBytes?: number;
  ownsDaemon?: boolean;
  sharedKey?: string | null;
  killPidTree?: ((pid: number) => void) | null;
  connectImpl?: ((endpoint: string) => Socket) | null;
  authFrameBuilder?: ((input: AuthFrameBuilderInput) => Record<string, unknown>) | null;
}

interface DaemonConfigOptions {
  transport?: string;
  useHostDaemon?: boolean;
  daemonEndpoint?: string | null;
  daemonToken?: string | null;
  requireDaemon?: boolean;
  clankerd?: {
    endpoint?: string | null;
    socketPath?: string | null;
    token?: string | null;
    tokenFile?: string | null;
    useHostDaemon?: boolean;
    requireDaemon?: boolean;
    connectTimeoutMs?: number;
    authTimeoutMs?: number;
    ownsDaemon?: boolean;
    handshake?: DaemonHandshake | null;
    killPidTree?: ((pid: number) => void) | null;
  } | null;
}

type ResolvedDaemonConfig =
  | { enabled: false; mode: 'stdio' }
  | {
      enabled: boolean;
      requested: true;
      useHostDaemon: boolean;
      mode: string;
      endpoint: string | null;
      token: string | null;
      requireDaemon: boolean;
      connectTimeoutMs: number;
      authTimeoutMs: number;
      ownsDaemon: boolean;
      handshake: DaemonHandshake | null;
      killPidTree: ((pid: number) => void) | null;
    };

interface IncomingFrame {
  v?: number;
  kind?: string;
  id?: string;
  chatId?: string;
  turnId?: string;
  event?: unknown;
  ok?: boolean;
  result?: Record<string, unknown> & { pids?: unknown; idleWarm?: unknown };
  error?: { code?: string; message?: string; [key: string]: unknown } | string;
  method?: string;
  params?: Record<string, unknown>;
  [key: string]: unknown;
}

interface DaemonExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  child?: ChildProcess;
}

interface SpawnLocalDaemonOptions {
  daemonBinaryPath?: string | null;
  allowDevTarget?: boolean;
  parentPid?: number;
  idleTimeoutMs?: number;
  authTimeoutMs?: number;
  startupTimeoutMs?: number;
  socketPath?: string | null;
  token?: string | null;
  env?: NodeJS.ProcessEnv;
  onExit?: ((info: DaemonExitInfo) => void) | null;
}

interface LocalDaemonHandle {
  endpoint: string | null;
  token: string;
  pid: number | null;
  version: string | null;
  transport: string | null;
  authMethod: string;
  binPath: string;
  child: ChildProcess;
  dead: boolean;
  stop: () => Promise<void>;
}

interface StdioFallbackClientLike {
  handshake?: DaemonHandshake | null;
  [key: string]: unknown;
}

interface ConnectWithFallbackOptions extends ClankerdClientOptions {
  requireDaemon?: boolean;
  isolated?: boolean;
  createStdioFallback?: ((error: unknown) => Promise<StdioFallbackClientLike | null> | StdioFallbackClientLike | null) | null;
}

interface ConnectWithFallbackResult {
  transport: 'daemon' | 'stdio' | null;
  client: ClankerdClient | StdioFallbackClientLike | null;
  handshake: DaemonHandshake | null;
  fallbackReason: string | null;
}

interface DaemonGatewayBridge {
  start: (params?: Record<string, unknown>) => Promise<unknown>;
  status: () => Promise<unknown>;
  stop: () => Promise<unknown>;
}

const PROTOCOL_VERSION = 1;
const AUTH_METHOD = 'clankerd/authenticate';
const AUTH_SCHEME = 'bearer';
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const DEFAULT_CONNECT_TIMEOUT_MS = 3000;
const DEFAULT_AUTH_TIMEOUT_MS = 5000;
const DEFAULT_STARTUP_TIMEOUT_MS = 5000;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_PROVIDERS = Object.freeze(['claude', 'codex', 'copilot', 'gemini', 'grok'] as const);

const sharedDaemonClients = new Map<string, ClankerdClient>(); // endpoint -> ClankerdClient
const daemonHandshakeCache = new Map<string, DaemonHandshakeCacheEntry>(); // binPath -> { mtimeMs, handshake }
const daemonHandshakeInFlight = new Map<string, Promise<DaemonHandshake>>(); // binPath -> Promise<handshake>
let hostDaemonHandle: LocalDaemonHandle | null = null;
let hostDaemonPromise: Promise<LocalDaemonHandle | null> | null = null;
let hostDaemonExitHooked = false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return undefined;
}

/** Byte-safe incremental NDJSON framer (16 MiB cap, CRLF-safe, split-UTF-8-safe). */
class NdjsonByteFramer {
  maxBytes: number;
  chunks: Buffer[];
  bufferedBytes: number;
  discarding: boolean;

  constructor(maxBytes: number = MAX_FRAME_BYTES) {
    this.maxBytes = maxBytes;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.discarding = false;
  }

  push(buf: Buffer | string | Uint8Array, onLine: (line: string) => void, onError?: (err: Error) => void): void {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    let offset = 0;
    while (offset < data.length) {
      const nl = data.indexOf(0x0a, offset);
      if (this.discarding) {
        if (nl === -1) return;
        this.discarding = false;
        offset = nl + 1;
        continue;
      }

      if (nl === -1) {
        const rest = data.subarray(offset);
        if (this.bufferedBytes + rest.length > this.maxBytes + 1) {
          this.chunks = [];
          this.bufferedBytes = 0;
          this.discarding = true;
          onError?.(new Error(`NDJSON frame exceeded ${this.maxBytes} bytes`));
          return;
        }
        this.chunks.push(Buffer.from(rest));
        this.bufferedBytes += rest.length;
        return;
      }

      const part = data.subarray(offset, nl);
      const total = this.bufferedBytes + part.length;
      if (total > this.maxBytes + 1) {
        this.chunks = [];
        this.bufferedBytes = 0;
        onError?.(new Error(`NDJSON frame exceeded ${this.maxBytes} bytes`));
        offset = nl + 1;
        continue;
      }

      let lineBuf = this.chunks.length === 0
        ? part
        : Buffer.concat([...this.chunks, part], total);
      this.chunks = [];
      this.bufferedBytes = 0;

      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      if (lineBuf.length > this.maxBytes) {
        onError?.(new Error(`NDJSON frame exceeded ${this.maxBytes} bytes`));
      } else if (lineBuf.length > 0) {
        onLine(lineBuf.toString('utf8'));
      }
      offset = nl + 1;
    }
  }
}

function isWindowsPipe(endpoint: unknown): boolean {
  return typeof endpoint === 'string' && /^\\\\\.\\pipe\\/.test(endpoint);
}

/** Computes a platform-appropriate local IPC endpoint path (Unix socket or Windows named pipe). */
function defaultClankerdEndpoint({
  env = process.env,
  platform = process.platform,
  suffix = null,
}: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  suffix?: string | null;
} = {}): string {
  const explicit = env.CLANKER_DAEMON_SOCKET || env.CLANKERD_SOCKET || null;
  if (explicit && typeof explicit === 'string' && explicit.trim()) return explicit.trim();

  const tag = suffix
    || (platform !== 'win32' && typeof process.getuid === 'function'
      ? String(process.getuid())
      : (env.USERNAME || env.USER || 'user'))
      .replace(/[^A-Za-z0-9_-]/g, '_');

  if (platform === 'win32') {
    return `\\\\.\\pipe\\clankerd-${tag}`;
  }
  return path.join(os.tmpdir(), `clankerd-${tag}.sock`);
}

function defaultSharedStatePath({
  platform = process.platform,
  env = process.env,
}: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(env.USERPROFILE || os.homedir(), '.clanker');
    return env.LOCALAPPDATA
      ? path.join(base, 'clanker', 'clankerd-shared.json')
      : path.join(base, 'clankerd-shared.json');
  }
  if (env.XDG_RUNTIME_DIR) {
    return path.join(env.XDG_RUNTIME_DIR, 'clankerd', 'session.json');
  }
  return path.join(env.HOME || os.homedir(), '.clanker', 'clankerd-shared.json');
}

function readSharedDaemonState(statePath: string = defaultSharedStatePath()): SharedDaemonState | null {
  if (!statePath) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.endpoint !== 'string' || !raw.endpoint || typeof raw.token !== 'string' || !raw.token) return null;
    return {
      endpoint: raw.endpoint,
      token: raw.token,
      pid: Number.isInteger(raw.pid) ? (raw.pid as number) : null,
      protocolVersion: Number.isInteger(raw.protocolVersion) ? (raw.protocolVersion as number) : PROTOCOL_VERSION,
      startedAt: Number.isFinite(raw.startedAt) ? (raw.startedAt as number) : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Resolves daemon configuration from engine options and environment variables.
 * Keeps v0.4 stdio `clanker-core` as the default unless daemon transport is explicitly requested.
 */
function resolveDaemonConfig(options: DaemonConfigOptions = {}, env: NodeJS.ProcessEnv = process.env): ResolvedDaemonConfig {
  const raw = options && typeof options === 'object' ? options : {};
  const clankerd = raw.clankerd && typeof raw.clankerd === 'object' ? raw.clankerd : null;
  const transportOpt = typeof raw.transport === 'string' ? raw.transport.toLowerCase() : null;
  const envOptIn = env.CLANKER_USE_DAEMON === '1' || env.CLANKERD_ENABLED === '1';

  const mode = transportOpt
    || (clankerd ? (clankerd.requireDaemon ? 'daemon' : 'auto') : (envOptIn ? 'auto' : 'stdio'));

  if (mode === 'stdio') {
    return { enabled: false, mode: 'stdio' };
  }

  const useHostDaemon = Boolean(clankerd?.useHostDaemon ?? raw.useHostDaemon ?? false);
  const endpoint = clankerd?.endpoint
    || clankerd?.socketPath
    || raw.daemonEndpoint
    || env.CLANKER_DAEMON_SOCKET
    || env.CLANKERD_SOCKET
    || null;
  const token = clankerd?.token
    ?? raw.daemonToken
    ?? env.CLANKER_DAEMON_TOKEN
    ?? env.CLANKERD_TOKEN
    ?? null;
  const tokenFile = clankerd?.tokenFile || env.CLANKER_DAEMON_TOKEN_FILE || env.CLANKERD_TOKEN_FILE || null;

  let resolvedToken: string | null = typeof token === 'string' ? token : null;
  if (resolvedToken === null && tokenFile) {
    try {
      resolvedToken = fs.readFileSync(tokenFile, 'utf8').trim();
    } catch {
      resolvedToken = null;
    }
  }

  const requireDaemon = Boolean(
    clankerd?.requireDaemon
    ?? raw.requireDaemon
    ?? (mode === 'daemon'),
  );

  return {
    enabled: Boolean(endpoint) || useHostDaemon,
    requested: true,
    useHostDaemon,
    mode,
    endpoint,
    token: resolvedToken,
    requireDaemon,
    connectTimeoutMs: Number.isFinite(clankerd?.connectTimeoutMs) ? (clankerd!.connectTimeoutMs as number) : DEFAULT_CONNECT_TIMEOUT_MS,
    authTimeoutMs: Number.isFinite(clankerd?.authTimeoutMs) ? (clankerd!.authTimeoutMs as number) : DEFAULT_AUTH_TIMEOUT_MS,
    ownsDaemon: Boolean(clankerd?.ownsDaemon),
    handshake: clankerd?.handshake || null,
    killPidTree: clankerd?.killPidTree || null,
  };
}

function makeClientError(message: string, code: string, cause: unknown = null): ClankerdClientError {
  const err = new Error(message) as ClankerdClientError;
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

/**
 * Authenticated NDJSON client for `clankerd` over a Unix domain socket or Windows named pipe.
 * Implements the same command/event/capability interface as `CoreSidecarClient` so
 * `RustStreamEngine` can swap transports seamlessly without altering provider or UI behavior.
 */
class ClankerdClient extends EventEmitter {
  endpoint: string | null;
  token: string;
  handshake: DaemonHandshake;
  welcome: DaemonWelcome | null;
  providers: Set<string>;
  connectTimeoutMs: number;
  authTimeoutMs: number;
  maxFrameBytes: number;
  ownsDaemon: boolean;
  sharedKey: string | null;
  killPidTree: ((pid: number) => void) | null;
  connectImpl: ((endpoint: string) => Socket) | null;
  authFrameBuilder: ((input: AuthFrameBuilderInput) => Record<string, unknown>) | null;

  transport: 'daemon';
  socket: Socket | null;
  state: ClientState;
  dead: boolean;
  intentionalShutdown: boolean;
  daemonPid: number | null;

  engines: Map<string, ClankerdClientEngineLike>;
  pendingCmds: Map<string, PendingCommand>;
  trackedChildPids: Map<string, Set<number>>;
  outboundQueue: OutboundQueueItem[];
  cmdSeq: number;
  framer: NdjsonByteFramer;

  _connectPromise: Promise<DaemonHandshake> | null;
  _authId: string | null;
  _authResolve: ((handshake: DaemonHandshake) => void) | null;
  _authReject: ((err: Error) => void) | null;
  _connectTimer: ReturnType<typeof setTimeout> | null;
  _authTimer: ReturnType<typeof setTimeout> | null;
  _onProcessExit: () => void;

  constructor(options: ClankerdClientOptions = {}) {
    super();
    const {
      endpoint,
      socketPath = null,
      token = '',
      handshake = null,
      connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
      authTimeoutMs = DEFAULT_AUTH_TIMEOUT_MS,
      maxFrameBytes = MAX_FRAME_BYTES,
      ownsDaemon = false,
      sharedKey = null,
      killPidTree = null,
      connectImpl = null,
      authFrameBuilder = null,
    } = options;

    this.endpoint = endpoint || socketPath || null;
    this.token = typeof token === 'string' ? token : '';
    this.handshake = handshake || {
      name: 'clankerd',
      version: '0.5.0',
      protocolVersion: PROTOCOL_VERSION,
      providers: [...DEFAULT_PROVIDERS],
      capabilities: {
        hostRpc: [
          'agy_trajectory_read',
          'fs/read_text_file',
          'fs/write_text_file',
          'terminal/create',
          'terminal/output',
          'terminal/wait_for_exit',
          'terminal/kill',
          'terminal/release',
        ],
        reservedHostRpc: [
          'fs/read_text_file',
          'fs/write_text_file',
          'terminal/create',
          'terminal/output',
          'terminal/wait_for_exit',
          'terminal/kill',
          'terminal/release',
        ],
        acpEvents: true,
        acpClient: true,
      },
    };
    this.welcome = null;
    this.providers = new Set(this.handshake.providers || DEFAULT_PROVIDERS);
    this.connectTimeoutMs = Number.isFinite(connectTimeoutMs) ? connectTimeoutMs : DEFAULT_CONNECT_TIMEOUT_MS;
    this.authTimeoutMs = Number.isFinite(authTimeoutMs) ? authTimeoutMs : DEFAULT_AUTH_TIMEOUT_MS;
    this.maxFrameBytes = Number.isFinite(maxFrameBytes) ? maxFrameBytes : MAX_FRAME_BYTES;
    this.ownsDaemon = Boolean(ownsDaemon);
    this.sharedKey = sharedKey;
    this.killPidTree = typeof killPidTree === 'function' ? killPidTree : null;
    this.connectImpl = typeof connectImpl === 'function' ? connectImpl : null;
    this.authFrameBuilder = typeof authFrameBuilder === 'function' ? authFrameBuilder : null;

    this.transport = 'daemon';
    this.socket = null;
    this.state = 'idle'; // 'idle' | 'connecting' | 'authenticating' | 'ready' | 'closed'
    this.dead = false;
    this.intentionalShutdown = false;
    this.daemonPid = null;

    this.engines = new Map(); // chatId -> RustStreamEngine
    this.pendingCmds = new Map(); // cmdId -> { resolve, reject, chatId }
    this.trackedChildPids = new Map(); // chatId -> Set<number>
    this.outboundQueue = []; // { payload, id, chatId, command, turnId }
    this.cmdSeq = 0;
    this.framer = new NdjsonByteFramer(this.maxFrameBytes);

    this._connectPromise = null;
    this._authId = null;
    this._authResolve = null;
    this._authReject = null;
    this._connectTimer = null;
    this._authTimer = null;
    this._onProcessExit = () => {
      this.shutdownNow();
    };
  }

  get pid(): number | null {
    return this.daemonPid;
  }

  get isReady(): boolean {
    return this.state === 'ready' && Boolean(this.socket) && !this.socket!.destroyed && !this.dead;
  }

  connect(): Promise<DaemonHandshake> {
    if (this.isReady) return Promise.resolve(this.handshake);
    if (this._connectPromise) return this._connectPromise;
    if (!this.endpoint) {
      return Promise.reject(makeClientError('clankerd endpoint is required', 'DAEMON_NO_ENDPOINT'));
    }

    const endpoint = this.endpoint;
    this.intentionalShutdown = false;
    this.dead = false;
    this.state = 'connecting';
    this.framer = new NdjsonByteFramer(this.maxFrameBytes);

    this._connectPromise = new Promise<DaemonHandshake>((resolve, reject) => {
      let settled = false;
      const finishOk = (handshake: DaemonHandshake): void => {
        if (settled) return;
        settled = true;
        this._clearHandshakeTimers();
        this._authResolve = null;
        this._authReject = null;
        this._connectPromise = null;
        this.state = 'ready';
        this._flushOutboundQueue();
        this.emit('ready', handshake);
        resolve(handshake);
      };
      const finishErr = (err: Error): void => {
        if (settled) return;
        settled = true;
        this._clearHandshakeTimers();
        this._authResolve = null;
        this._authReject = null;
        this._connectPromise = null;
        this.dead = true;
        this.state = 'closed';
        if (this.sharedKey && sharedDaemonClients.get(this.sharedKey) === this) {
          sharedDaemonClients.delete(this.sharedKey);
        }
        process.removeListener('exit', this._onProcessExit);
        if (this.socket && !this.socket.destroyed) {
          try { this.socket.destroy(); } catch { /* ignore */ }
        }
        this.socket = null;
        this._rejectAllPending(err);
        this.outboundQueue = [];
        reject(err);
      };

      this._authResolve = finishOk;
      this._authReject = finishErr;

      let socket: Socket;
      try {
        socket = this.connectImpl
          ? this.connectImpl(endpoint)
          : net.createConnection({ path: endpoint });
      } catch (error) {
        finishErr(makeClientError(`Failed to open clankerd IPC socket (${endpoint}): ${errorMessage(error)}`, errorCode(error) || 'DAEMON_CONNECT_ERROR', error));
        return;
      }

      this.socket = socket;
      process.once('exit', this._onProcessExit);

      this._connectTimer = setTimeout(() => {
        finishErr(makeClientError(`Timed out connecting to clankerd at ${endpoint}`, 'DAEMON_CONNECT_TIMEOUT'));
      }, this.connectTimeoutMs);
      this._connectTimer.unref?.();

      socket.on('connect', () => {
        if (this.socket !== socket) return;
        if (this._connectTimer) {
          clearTimeout(this._connectTimer);
          this._connectTimer = null;
        }
        this.state = 'authenticating';
        this._authId = `auth-${crypto.randomBytes(4).toString('hex')}`;
        const authFrame = this.authFrameBuilder
          ? this.authFrameBuilder({ id: this._authId, token: this.token, protocolVersion: PROTOCOL_VERSION })
          : {
              v: PROTOCOL_VERSION,
              kind: 'req',
              id: this._authId,
              method: AUTH_METHOD,
              params: {
                scheme: AUTH_SCHEME,
                token: this.token,
              },
            };

        this._authTimer = setTimeout(() => {
          finishErr(makeClientError(`Timed out awaiting clankerd auth handshake at ${endpoint}`, 'DAEMON_AUTH_TIMEOUT'));
        }, this.authTimeoutMs);
        this._authTimer.unref?.();

        try {
          socket.write(`${JSON.stringify(authFrame)}\n`);
        } catch (error) {
          finishErr(makeClientError(`Failed to write clankerd auth frame: ${errorMessage(error)}`, 'DAEMON_AUTH_WRITE_ERROR', error));
        }
      });

      socket.on('data', (chunk: Buffer | string) => {
        if (this.socket !== socket) return;
        this.framer.push(
          chunk,
          (line) => this._handleLine(line),
          (err) => {
            this._emitDiagnostic(null, `clankerd framing error: ${err.message}`);
            if (this.state === 'authenticating') {
              finishErr(makeClientError(`clankerd auth framing error: ${err.message}`, 'DAEMON_FRAME_ERROR', err));
            }
          },
        );
      });

      socket.on('error', (error: NodeJS.ErrnoException) => {
        if (this.socket !== socket) return;
        if (!settled) {
          finishErr(makeClientError(`clankerd IPC error (${endpoint}): ${error.message}`, error.code || 'DAEMON_IPC_ERROR', error));
          return;
        }
        if (!this.intentionalShutdown) {
          this._handleUnexpectedDisconnect(error.message || error.code || 'socket error');
        }
      });

      socket.on('close', () => {
        if (this.socket !== socket) return;
        this.socket = null;
        if (!settled) {
          finishErr(makeClientError(`clankerd closed connection before completing handshake (${endpoint})`, 'DAEMON_CLOSED_EARLY'));
          return;
        }
        if (!this.intentionalShutdown) {
          this._handleUnexpectedDisconnect('connection closed');
        } else {
          this.state = 'closed';
          this.dead = true;
          this._rejectAllPending(makeClientError('clankerd client disconnected', 'DAEMON_DISCONNECTED'));
        }
      });
    });

    return this._connectPromise;
  }

  ensureStarted(): Promise<DaemonHandshake> | null {
    if (this.isReady || this._connectPromise) return this._connectPromise;
    return this.connect();
  }

  registerEngine(chatId: string, engine: ClankerdClientEngineLike): void {
    this.engines.set(chatId, engine);
  }

  unregisterEngine(chatId: string, engine: ClankerdClientEngineLike): void {
    if (this.engines.get(chatId) === engine) {
      this.engines.delete(chatId);
    }
    this.trackedChildPids.delete(chatId);
    if (this.engines.size === 0) {
      this.shutdownGraceful({ shutdownDaemon: this.ownsDaemon });
    }
  }

  sendCommand(
    chatId: string | null,
    turnId: string | null,
    command: unknown,
    { expectReply = false }: { expectReply?: boolean } = {},
  ): Promise<unknown> | null {
    if (this.dead || this.state === 'closed') {
      return expectReply ? Promise.reject(makeClientError('clankerd client is closed', 'DAEMON_CLOSED')) : null;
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

    const enqueueOrWrite = (onWriteError?: (err: unknown) => void): void => {
      if (this.isReady && this.socket?.writable) {
        try {
          this.socket.write(payload);
        } catch (err) {
          onWriteError?.(err);
        }
      } else if (this.state === 'connecting' || this.state === 'authenticating' || this.state === 'idle') {
        this.outboundQueue.push({ payload, id, chatId, turnId, command });
        if (this.state === 'idle') {
          this.connect().catch(() => {});
        }
      } else {
        onWriteError?.(makeClientError('clankerd socket is not writable', 'DAEMON_NOT_WRITABLE'));
      }
    };

    if (!expectReply || !id) {
      enqueueOrWrite();
      return null;
    }

    return new Promise<unknown>((resolve, reject) => {
      this.pendingCmds.set(id, { resolve, reject, chatId });
      enqueueOrWrite((err) => {
        this.pendingCmds.delete(id);
        reject(err);
      });
    });
  }

  sendRpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.dead || this.state === 'closed') {
      return Promise.reject(makeClientError('clankerd client is closed', 'DAEMON_CLOSED'));
    }
    const id = `rpc-${++this.cmdSeq}`;
    const payload = `${JSON.stringify({ v: PROTOCOL_VERSION, kind: 'req', id, method, params })}\n`;
    return new Promise<unknown>((resolve, reject) => {
      this.pendingCmds.set(id, { resolve, reject, chatId: null });
      const onErr = (err: unknown): void => {
        this.pendingCmds.delete(id);
        reject(err);
      };
      if (this.isReady && this.socket?.writable) {
        try { this.socket.write(payload); } catch (err) { onErr(err); }
      } else if (this.state === 'connecting' || this.state === 'authenticating' || this.state === 'idle') {
        this.outboundQueue.push({ payload, id, chatId: null, turnId: null, command: null });
        if (this.state === 'idle') this.connect().catch(() => {});
      } else {
        onErr(makeClientError('clankerd socket is not writable', 'DAEMON_NOT_WRITABLE'));
      }
    });
  }

  listSessions(): Promise<unknown> {
    return this.sendRpc('clankerd/list_sessions', {});
  }

  attachSession(chatId: string, { replay = true }: { replay?: boolean } = {}): Promise<unknown> {
    return this.sendRpc('clankerd/attach_session', { chatId, replay: Boolean(replay) });
  }

  detachSession(chatId: string): Promise<unknown> {
    return this.sendRpc('clankerd/detach_session', { chatId });
  }

  /** Returns true when the connected `clankerd` advertised `services.<name> >= minVersion` in its welcome payload. */
  supportsService(name: string, minVersion: number = 1): boolean {
    if (!this.isReady || this.dead || this.state === 'closed') return false;
    const version = Number(this.welcome?.services?.[name] || 0);
    return Number.isFinite(version) && version >= minVersion;
  }

  servicePing(): Promise<unknown> {
    return this.sendRpc('clanker/ping', {});
  }

  searchMessages(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/search.messages', params || {});
  }

  usageSummarize(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/usage.summarize', params || {});
  }

  costBatch(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/cost.batch', params || {});
  }

  chatsList(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/chats.list', params || {});
  }

  chatsLoad(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/chats.load', params || {});
  }

  chatsSave(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/chats.save', params || {});
  }

  chatsDelete(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/chats.delete', params || {});
  }

  schedulerList(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/scheduler.list', params || {});
  }

  schedulerUpsert(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/scheduler.upsert', params || {});
  }

  schedulerRemove(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/scheduler.remove', params || {});
  }

  schedulerEvaluate(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/scheduler.evaluate', params || {});
  }

  gatewayStart(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/gateway.start', params || {});
  }

  gatewayStatus(): Promise<unknown> {
    return this.sendRpc('clanker/gateway.status', {});
  }

  gatewayStop(): Promise<unknown> {
    return this.sendRpc('clanker/gateway.stop', {});
  }

  routineReduce(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/routine.reduce', params || {});
  }

  listProjects(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/projects.list', params || {});
  }

  saveProjects(params?: Record<string, unknown>): Promise<unknown> {
    return this.sendRpc('clanker/projects.save', params || {});
  }

  sendCapabilityResponse(id: string | undefined, ok: boolean, resultOrError: unknown): void {
    if (!this.isReady || !this.socket?.writable) return;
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
      this.socket.write(`${JSON.stringify(frame)}\n`);
    } catch { /* socket gone */ }
  }

  updateTrackedPids(chatId: string, pids: unknown): void {
    if (!chatId || !Array.isArray(pids)) return;
    const valid = pids.filter((p): p is number => Number.isInteger(p) && p > 1);
    if (valid.length === 0) {
      this.trackedChildPids.delete(chatId);
    } else {
      this.trackedChildPids.set(chatId, new Set(valid));
    }
  }

  shutdownGraceful({ shutdownDaemon = this.ownsDaemon }: { shutdownDaemon?: boolean } = {}): void {
    if (this.sharedKey && sharedDaemonClients.get(this.sharedKey) === this) {
      sharedDaemonClients.delete(this.sharedKey);
    }
    process.removeListener('exit', this._onProcessExit);
    this._clearHandshakeTimers();
    this.intentionalShutdown = true;
    this.dead = true;
    this.state = 'closed';
    this.outboundQueue = [];

    const socket = this.socket;
    if (!socket) {
      this._rejectAllPending(makeClientError('clankerd client shut down', 'DAEMON_SHUTDOWN'));
      return;
    }

    try {
      if (shutdownDaemon && socket.writable) {
        socket.write(`${JSON.stringify({ v: PROTOCOL_VERSION, kind: 'cmd', command: { type: 'shutdown', reason: 'idle' } })}\n`);
      }
      socket.end();
    } catch { /* already closed */ }

    const timer = setTimeout(() => {
      if (!socket.destroyed) {
        try { socket.destroy(); } catch { /* ignore */ }
      }
    }, 1000);
    timer.unref?.();
    this._rejectAllPending(makeClientError('clankerd client shut down', 'DAEMON_SHUTDOWN'));
  }

  shutdownNow({ shutdownDaemon = false }: { shutdownDaemon?: boolean } = {}): void {
    if (this.sharedKey && sharedDaemonClients.get(this.sharedKey) === this) {
      sharedDaemonClients.delete(this.sharedKey);
    }
    process.removeListener('exit', this._onProcessExit);
    this._clearHandshakeTimers();
    this.intentionalShutdown = true;
    this.dead = true;
    this.state = 'closed';
    this.outboundQueue = [];

    if (this.killPidTree && shutdownDaemon) {
      for (const pidSet of this.trackedChildPids.values()) {
        for (const pid of pidSet) this.killPidTree(pid);
      }
    }
    this.trackedChildPids.clear();

    const socket = this.socket;
    this.socket = null;
    if (socket && !socket.destroyed) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    this._rejectAllPending(makeClientError('clankerd client closed', 'DAEMON_SHUTDOWN'));
  }

  _clearHandshakeTimers(): void {
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (this._authTimer) {
      clearTimeout(this._authTimer);
      this._authTimer = null;
    }
  }

  _flushOutboundQueue(): void {
    if (!this.isReady || !this.socket?.writable || this.outboundQueue.length === 0) return;
    const queued = this.outboundQueue.splice(0, this.outboundQueue.length);
    for (const item of queued) {
      try {
        this.socket.write(item.payload);
      } catch (err) {
        if (item.id && this.pendingCmds.has(item.id)) {
          const pending = this.pendingCmds.get(item.id)!;
          this.pendingCmds.delete(item.id);
          pending.reject(err);
        }
      }
    }
  }

  _handleLine(line: string): void {
    let frame: IncomingFrame;
    try {
      frame = JSON.parse(line) as IncomingFrame;
    } catch {
      if (this.state === 'authenticating' && this._authReject) {
        this._authReject(makeClientError('clankerd returned malformed JSON during auth handshake', 'DAEMON_BAD_HANDSHAKE'));
      } else {
        this._emitDiagnostic(null, `clankerd ignored malformed JSON line: ${line.slice(0, 120)}`);
      }
      return;
    }
    if (!frame || typeof frame !== 'object') return;

    if (this.state === 'authenticating') {
      this._handleAuthResponse(frame);
      return;
    }

    if (frame.kind === 'event') {
      const engine = frame.chatId ? this.engines.get(frame.chatId) : undefined;
      if (engine) engine._onCoreEvent(frame.event, frame.turnId);
      return;
    }

    if (frame.kind === 'res') {
      const pending = frame.id ? this.pendingCmds.get(frame.id) : undefined;
      if (pending && frame.id) {
        this.pendingCmds.delete(frame.id);
        if (frame.ok) {
          if (pending.chatId && frame.result && Array.isArray(frame.result.pids)) {
            this.updateTrackedPids(pending.chatId, frame.result.pids);
            const engine = this.engines.get(pending.chatId);
            engine?._updateCoreState(frame.result.pids as number[], frame.result.idleWarm);
          }
          pending.resolve(frame.result);
        } else {
          const errObj = typeof frame.error === 'object' && frame.error ? frame.error : undefined;
          pending.reject(makeClientError(
            errObj?.message || 'clankerd command failed',
            errObj?.code || 'DAEMON_COMMAND_ERROR',
          ));
        }
      }
      return;
    }

    if (frame.kind === 'req') {
      void this._handleCapabilityRequest(frame);
    }
  }

  _handleAuthResponse(frame: IncomingFrame): void {
    const rejectAuth = this._authReject;
    const resolveAuth = this._authResolve;
    if (!rejectAuth || !resolveAuth) return;

    // Accept both standard v1 ResponseFrame (`kind: 'res', ok: true/false`) and simple `{ ok, ... }` replies.
    if (frame.ok === false || frame.kind === 'auth_error' || frame.error) {
      const errObj = typeof frame.error === 'object' && frame.error ? frame.error : undefined;
      const code = errObj?.code || 'UNAUTHORIZED';
      const msg = errObj?.message || (typeof frame.error === 'string' ? frame.error : 'clankerd authentication rejected');
      rejectAuth(makeClientError(msg, code));
      return;
    }

    const isExpectedAuthReply =
      (frame.kind === 'res' && frame.ok === true && (!frame.id || frame.id === this._authId))
      || frame.kind === 'auth_ok'
      || frame.ok === true;

    if (!isExpectedAuthReply) {
      rejectAuth(makeClientError('Unexpected frame from clankerd during auth handshake', 'DAEMON_BAD_HANDSHAKE'));
      return;
    }

    const result: DaemonWelcome = (frame.result && typeof frame.result === 'object') ? frame.result : frame;
    this.welcome = result;
    const hs: Partial<DaemonHandshake> & Record<string, unknown> = (result.core && typeof result.core === 'object')
      ? result.core
      : ((result.handshake && typeof result.handshake === 'object') ? result.handshake : result);

    const reportedVersion = result.protocolVersion ?? hs.protocolVersion;
    if (reportedVersion !== undefined && reportedVersion !== PROTOCOL_VERSION) {
      rejectAuth(makeClientError(
        `Unsupported clankerd protocolVersion=${reportedVersion} (expected ${PROTOCOL_VERSION})`,
        'DAEMON_PROTOCOL_MISMATCH',
      ));
      return;
    }

    if (Number.isInteger(result.pid) && (result.pid as number) > 1) {
      this.daemonPid = result.pid as number;
    } else if (Number.isInteger(hs.pid) && (hs.pid as number) > 1) {
      this.daemonPid = hs.pid as number;
    }

    const daemonName = typeof result.daemon === 'string' ? result.daemon : (typeof result.name === 'string' ? result.name : null);
    if (Array.isArray(hs.providers) && hs.providers.length > 0) {
      this.handshake = {
        ...this.handshake,
        ...hs,
        ...(daemonName ? { name: daemonName } : {}),
        protocolVersion: PROTOCOL_VERSION,
        providers: [...hs.providers],
      };
      this.providers = new Set(hs.providers);
    } else {
      this.handshake = {
        ...this.handshake,
        ...(daemonName || typeof hs.name === 'string' ? { name: daemonName || (hs.name as string) } : {}),
        ...(typeof hs.version === 'string' ? { version: hs.version } : {}),
        ...(hs.capabilities && typeof hs.capabilities === 'object'
          ? { capabilities: { ...this.handshake.capabilities, ...hs.capabilities } }
          : {}),
        protocolVersion: PROTOCOL_VERSION,
      };
    }

    resolveAuth(this.handshake);
  }

  async _handleCapabilityRequest(frame: IncomingFrame): Promise<void> {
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
        ? await engine._handleHostCapability(method as string, params || {})
        : (method === 'agy_trajectory_read' && typeof engine._handleAgyTrajectoryRead === 'function'
            ? await engine._handleAgyTrajectoryRead(params || {})
            : (() => { throw rpcError(ERR_METHOD_NOT_FOUND, `${method} is not implemented`); })());
      this.sendCapabilityResponse(id, true, result);
    } catch (error) {
      this.sendCapabilityResponse(id, false, formatCapabilityRpcError(error));
    }
  }

  _emitDiagnostic(chatId: string | null, text: string): void {
    const diag = { agent: 'clankerd', text, timestamp: new Date().toISOString() };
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

  _handleUnexpectedDisconnect(detail: string): void {
    if (this.dead) return;
    this.dead = true;
    this.state = 'closed';
    this.socket = null;
    this.outboundQueue = [];
    if (this.sharedKey && sharedDaemonClients.get(this.sharedKey) === this) {
      sharedDaemonClients.delete(this.sharedKey);
    }
    process.removeListener('exit', this._onProcessExit);
    this._clearHandshakeTimers();

    if (this.killPidTree && this.ownsDaemon) {
      for (const pidSet of this.trackedChildPids.values()) {
        for (const pid of pidSet) this.killPidTree(pid);
      }
    }
    this.trackedChildPids.clear();

    this._rejectAllPending(makeClientError(`clankerd disconnected unexpectedly (${detail})`, 'DAEMON_DISCONNECTED'));
    this.emit('disconnect', detail);

    for (const engine of [...this.engines.values()]) {
      engine._onSidecarCrash(`clankerd ${detail}`);
    }
  }
}

function getSharedDaemonClient(
  options: ClankerdClientOptions = {},
  { isolated = false }: { isolated?: boolean } = {},
): ClankerdClient {
  const endpoint = options.endpoint || options.socketPath;
  if (!endpoint) {
    throw makeClientError('clankerd endpoint is required', 'DAEMON_NO_ENDPOINT');
  }
  if (isolated) {
    return new ClankerdClient({ ...options, endpoint, sharedKey: null });
  }
  let client = sharedDaemonClients.get(endpoint);
  if (!client || client.dead || client.state === 'closed') {
    client = new ClankerdClient({ ...options, endpoint, sharedKey: endpoint });
    sharedDaemonClients.set(endpoint, client);
  }
  return client;
}

function shutdownSharedDaemons({ shutdownDaemon = false }: { shutdownDaemon?: boolean } = {}): void {
  for (const client of [...sharedDaemonClients.values()]) {
    client.shutdownNow({ shutdownDaemon });
  }
  sharedDaemonClients.clear();
}

/**
 * Attempts to connect and authenticate to `clankerd`, falling back cleanly to a stdio
 * `clanker-core` client factory when the daemon is unavailable and `requireDaemon` is false.
 */
async function connectWithFallback({
  endpoint,
  token = '',
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  authTimeoutMs = DEFAULT_AUTH_TIMEOUT_MS,
  requireDaemon = false,
  isolated = false,
  ownsDaemon = false,
  handshake = null,
  killPidTree = null,
  connectImpl = null,
  authFrameBuilder = null,
  createStdioFallback = null,
}: ConnectWithFallbackOptions = {}): Promise<ConnectWithFallbackResult> {
  if (endpoint) {
    const client = getSharedDaemonClient({
      endpoint,
      token,
      connectTimeoutMs,
      authTimeoutMs,
      ownsDaemon,
      handshake,
      killPidTree,
      connectImpl,
      authFrameBuilder,
    }, { isolated });
    try {
      const negotiated = await client.connect();
      return {
        transport: 'daemon',
        client,
        handshake: negotiated,
        fallbackReason: null,
      };
    } catch (error) {
      if (requireDaemon) throw error;
      if (typeof createStdioFallback === 'function') {
        const stdioClient = await createStdioFallback(error);
        if (stdioClient) {
          return {
            transport: 'stdio',
            client: stdioClient,
            handshake: stdioClient.handshake || null,
            fallbackReason: errorMessage(error),
          };
        }
      }
      return {
        transport: null,
        client: null,
        handshake: null,
        fallbackReason: errorMessage(error),
      };
    }
  }

  if (requireDaemon) {
    throw makeClientError('clankerd endpoint is not configured', 'DAEMON_NO_ENDPOINT');
  }
  if (typeof createStdioFallback === 'function') {
    const stdioClient = await createStdioFallback(null);
    if (stdioClient) {
      return {
        transport: 'stdio',
        client: stdioClient,
        handshake: stdioClient.handshake || null,
        fallbackReason: 'no daemon endpoint configured',
      };
    }
  }
  return {
    transport: null,
    client: null,
    handshake: null,
    fallbackReason: 'no daemon endpoint configured',
  };
}

/** Resolves whether the local `clankerd` daemon is enabled via env override or setting. */
function isClankerdEnabled(getSetting: () => unknown = () => true, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.CLANKER_USE_DAEMON ?? env.CLANKERD_ENABLED;
  if (raw !== undefined && raw !== '') {
    const norm = String(raw).trim().toLowerCase();
    if (norm === '0' || norm === 'false' || norm === 'off' || norm === 'no') return false;
    if (norm === '1' || norm === 'true' || norm === 'on' || norm === 'yes') return true;
  }
  try {
    return Boolean(getSetting());
  } catch {
    return false;
  }
}

/** Resolves `.cmd`/`.bat` shims on Windows so Node never raises `EINVAL` without a shell. */
function resolveDaemonSpawn(binPath: string, args: string[] = []): { command: string; args: string[]; shell: boolean } {
  const isCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath);
  if (!isCmd) return { command: binPath, args, shell: false };
  const shim = resolveShim(binPath);
  if (shim) return { command: shim.command, args: [...shim.args, ...args], shell: false };
  return { command: `"${binPath}"`, args, shell: true };
}

/**
 * Resolves the `clankerd` binary path for the current platform/arch.
 * Returns `null` when no matching binary exists.
 */
function resolveDaemonBinary({
  daemonBinaryPath = null,
  allowDevTarget = false,
  env = process.env,
}: {
  daemonBinaryPath?: string | null;
  allowDevTarget?: boolean;
  env?: NodeJS.ProcessEnv;
} = {}): string | null {
  const binName = process.platform === 'win32' ? 'clankerd.exe' : 'clankerd';

  const explicitOverride = (daemonBinaryPath && typeof daemonBinaryPath === 'string')
    ? daemonBinaryPath
    : (env.CLANKERD_BIN || null);
  if (explicitOverride) {
    const resolved = path.resolve(explicitOverride);
    try {
      return fs.statSync(resolved).isFile() ? resolved : null;
    } catch {
      return null;
    }
  }

  const candidates: string[] = [];
  // Packaged VSIX binary location: ai-chat-panel/bin/<platform>-<arch>/clankerd[.exe]
  candidates.push(path.join(__dirname, '..', 'bin', `${process.platform}-${process.arch}`, binName));

  const devAllowed = allowDevTarget
    || env.CLANKER_RUST_CORE === '1'
    || env.CLANKER_USE_DAEMON === '1'
    || env.CLANKERD_ENABLED === '1'
    || String(env.CLANKER_TEST_ENGINE || '').toLowerCase() === 'rust'
    || Boolean(env.CARGO_TARGET_DIR);

  if (devAllowed) {
    for (const dir of coreTargetDirs({ env, fromDir: __dirname })) {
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

function parseDaemonHandshake(binPath: string, raw: unknown): DaemonHandshake {
  const line = String(raw || '').split(/\r?\n/).find((l) => l.trim());
  if (!line) throw new Error(`clankerd --version returned empty output (${binPath})`);
  const handshake = JSON.parse(line) as DaemonHandshake;
  if (handshake.name !== 'clankerd') {
    throw new Error(`Unexpected clankerd binary name="${handshake.name}" (${binPath})`);
  }
  if (handshake.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`Unsupported clankerd protocolVersion=${handshake.protocolVersion} (expected ${PROTOCOL_VERSION})`);
  }
  if (handshake.authMethod && handshake.authMethod !== AUTH_METHOD) {
    throw new Error(`Unsupported clankerd authMethod="${handshake.authMethod}" (expected "${AUTH_METHOD}")`);
  }
  return handshake;
}

/** Verifies `clankerd --version` JSON handshake synchronously and caches by path + mtime. */
function verifyDaemonHandshake(binPath: string): DaemonHandshake {
  const stat = fs.statSync(binPath);
  const cached = daemonHandshakeCache.get(binPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.handshake;

  const spec = resolveDaemonSpawn(binPath, ['--version']);
  const raw = execFileSync(spec.command, spec.args, {
    encoding: 'utf8',
    timeout: 4000,
    windowsHide: true,
    shell: spec.shell,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const handshake = parseDaemonHandshake(binPath, raw);
  daemonHandshakeCache.set(binPath, { mtimeMs: stat.mtimeMs, handshake });
  return handshake;
}

/** Non-blocking `clankerd --version` handshake verifier sharing `daemonHandshakeCache` with sync callers. */
async function verifyDaemonHandshakeAsync(binPath: string): Promise<DaemonHandshake> {
  const stat = await fs.promises.stat(binPath);
  const cached = daemonHandshakeCache.get(binPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.handshake;

  const existing = daemonHandshakeInFlight.get(binPath);
  if (existing) return existing;

  const spec = resolveDaemonSpawn(binPath, ['--version']);
  const pending = new Promise<DaemonHandshake>((resolve, reject) => {
    execFile(spec.command, spec.args, {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
      shell: spec.shell,
    }, (error, stdout) => {
      if (error) return reject(error);
      try {
        const handshake = parseDaemonHandshake(binPath, stdout);
        daemonHandshakeCache.set(binPath, { mtimeMs: stat.mtimeMs, handshake });
        resolve(handshake);
      } catch (parseError) {
        reject(parseError);
      }
    });
  }).finally(() => {
    if (daemonHandshakeInFlight.get(binPath) === pending) daemonHandshakeInFlight.delete(binPath);
  });
  daemonHandshakeInFlight.set(binPath, pending);
  return pending;
}

/**
 * Spawns a supervised `clankerd` process (`--parent-pid`) with a fresh 256-bit bearer token
 * passed exclusively via `CLANKERD_TOKEN` (wiped immediately by `clankerd` at startup).
 * Resolves with `{ endpoint, token, pid, version, transport, authMethod, binPath, child, dead, stop }`.
 */
async function spawnLocalDaemon({
  daemonBinaryPath = null,
  allowDevTarget = false,
  parentPid = process.pid,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  authTimeoutMs = DEFAULT_AUTH_TIMEOUT_MS,
  startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
  socketPath = null,
  token = null,
  env = process.env,
  onExit = null,
}: SpawnLocalDaemonOptions = {}): Promise<LocalDaemonHandle | null> {
  const binPath = resolveDaemonBinary({ daemonBinaryPath, allowDevTarget, env });
  if (!binPath) return null;

  await verifyDaemonHandshakeAsync(binPath);

  const resolvedToken = (typeof token === 'string' && token.trim().length >= 32)
    ? token.trim()
    : crypto.randomBytes(32).toString('hex');

  const args: string[] = [];
  if (socketPath) args.push('--socket', socketPath);
  if (Number.isInteger(parentPid) && parentPid > 1) args.push('--parent-pid', String(parentPid));
  if (Number.isInteger(idleTimeoutMs) && idleTimeoutMs >= 0) args.push('--idle-timeout-ms', String(idleTimeoutMs));
  if (Number.isInteger(authTimeoutMs) && authTimeoutMs > 0) args.push('--auth-timeout-ms', String(authTimeoutMs));

  const spec = resolveDaemonSpawn(binPath, args);
  const childEnv: NodeJS.ProcessEnv = { ...env, CLANKERD_TOKEN: resolvedToken };

  return new Promise<LocalDaemonHandle>((resolve, reject) => {
    let settled = false;
    let stderrTail = '';
    let child: ChildProcess;
    try {
      child = spawn(spec.command, spec.args, {
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: spec.shell,
      });
    } catch (error) {
      reject(makeClientError(`Failed to spawn clankerd (${binPath}): ${errorMessage(error)}`, 'DAEMON_SPAWN_ERROR', error));
      return;
    }

    const framer = new NdjsonByteFramer(MAX_FRAME_BYTES);
    const handle: LocalDaemonHandle = {
      endpoint: null,
      token: resolvedToken,
      pid: child.pid || null,
      version: null,
      transport: null,
      authMethod: AUTH_METHOD,
      binPath,
      child,
      dead: false,
      stop(): Promise<void> {
        if (handle.dead || child.exitCode !== null || child.signalCode !== null) {
          handle.dead = true;
          return Promise.resolve();
        }
        return new Promise<void>((done) => {
          let finished = false;
          const finish = (): void => {
            if (finished) return;
            finished = true;
            clearTimeout(hardTimer);
            handle.dead = true;
            done();
          };
          child.once('exit', finish);
          const hardTimer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
              try { child.kill('SIGKILL'); } catch { /* gone */ }
            }
            finish();
          }, 1500);
          hardTimer.unref?.();
          try { child.kill('SIGTERM'); } catch { finish(); }
        });
      },
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      handle.dead = true;
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(makeClientError(`Timed out waiting for clankerd startup line (${startupTimeoutMs}ms)`, 'DAEMON_START_TIMEOUT'));
    }, startupTimeoutMs);
    timer.unref?.();

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      framer.push(chunk, (line) => {
        if (settled) return;
        let info: Record<string, unknown>;
        try {
          info = JSON.parse(line) as Record<string, unknown>;
        } catch {
          fail(makeClientError(`clankerd printed non-JSON startup line: ${line.slice(0, 160)}`, 'DAEMON_BAD_STARTUP'));
          return;
        }
        if (info?.protocolVersion !== PROTOCOL_VERSION || typeof info?.endpoint !== 'string' || !info.endpoint) {
          fail(makeClientError(`Invalid clankerd startup announcement: ${line.slice(0, 160)}`, 'DAEMON_BAD_STARTUP'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        handle.endpoint = info.endpoint;
        handle.pid = Number.isInteger(info.pid) ? (info.pid as number) : (child.pid || null);
        handle.version = typeof info.version === 'string' ? info.version : null;
        handle.transport = typeof info.transport === 'string' ? info.transport : null;
        handle.authMethod = typeof info.authMethod === 'string' ? info.authMethod : AUTH_METHOD;
        resolve(handle);
      }, (err) => {
        fail(makeClientError(`clankerd startup framing error: ${err.message}`, 'DAEMON_BAD_STARTUP', err));
      });
    });

    child.once('error', (error: Error) => {
      fail(makeClientError(`clankerd process error: ${error.message}`, 'DAEMON_SPAWN_ERROR', error));
    });

    child.once('exit', (code, signal) => {
      handle.dead = true;
      if (!settled) {
        const detail = stderrTail.trim().split(/\r?\n/).pop() || `exit code ${code ?? signal}`;
        fail(makeClientError(`clankerd exited before ready (${detail})`, 'DAEMON_EXITED_EARLY'));
        return;
      }
      onExit?.({ code, signal, stderr: stderrTail.trim() });
    });
  });
}

/** Returns the active host-managed `clankerd` handle synchronously if ready, else `null`. */
function getLocalDaemon(): LocalDaemonHandle | null {
  if (!hostDaemonHandle || hostDaemonHandle.dead || !hostDaemonHandle.endpoint) return null;
  return hostDaemonHandle;
}

/**
 * Returns an already-connected, ready `ClankerdClient` that advertises the requested
 * `clanker/*` service (e.g. `'search'`, `'usage'`, `'cost'`), or `null` if none is active.
 */
function getActiveServiceClient(serviceName: string | null = null, minVersion: number = 1): ClankerdClient | null {
  for (const client of sharedDaemonClients.values()) {
    if (!client || client.dead || !client.isReady) continue;
    if (!serviceName || client.supportsService(serviceName, minVersion)) return client;
  }
  return null;
}

/** Ensures a single shared local `clankerd` daemon is running for this extension host. */
function ensureLocalDaemon(options: SpawnLocalDaemonOptions = {}): Promise<LocalDaemonHandle | null> {
  const existing = getLocalDaemon();
  if (existing) return Promise.resolve(existing);
  if (hostDaemonPromise) return hostDaemonPromise;

  if (!hostDaemonExitHooked) {
    hostDaemonExitHooked = true;
    process.once('exit', () => {
      const active = hostDaemonHandle;
      hostDaemonHandle = null;
      if (active && !active.dead && active.child && active.child.exitCode === null) {
        try { active.child.kill('SIGTERM'); } catch { /* ignore */ }
      }
    });
  }

  hostDaemonPromise = spawnLocalDaemon({
    ...options,
    onExit: (info) => {
      if (hostDaemonHandle?.child === info?.child || hostDaemonHandle?.dead) {
        hostDaemonHandle = null;
      }
      options.onExit?.(info);
    },
  }).then((handle) => {
    if (handle) {
      hostDaemonHandle = handle;
      handle.child.once('exit', () => {
        if (hostDaemonHandle === handle) hostDaemonHandle = null;
      });
    }
    return handle;
  }).finally(() => {
    hostDaemonPromise = null;
  });

  return hostDaemonPromise;
}

/**
 * CORE-01 Tier 3: Returns a lightweight controller for `clankerd`'s embedded Tokio HTTP
 * remote gateway when the daemon advertises the `gateway` service (or `null` if unavailable).
 */
function getDaemonGatewayBridge(daemonClient: ClankerdClient | null = null): DaemonGatewayBridge | null {
  const svc = daemonClient || getActiveServiceClient('gateway', 1);
  if (!svc || typeof svc.gatewayStart !== 'function') return null;
  return {
    start: (params?: Record<string, unknown>) => svc.gatewayStart(params),
    status: () => svc.gatewayStatus(),
    stop: () => svc.gatewayStop(),
  };
}

/** Stops the host-managed local `clankerd` daemon and disconnects shared clients. */
async function stopLocalDaemon(): Promise<void> {
  const pending = hostDaemonPromise;
  if (pending) {
    await pending.catch(() => {});
  }
  const active = hostDaemonHandle;
  hostDaemonHandle = null;
  shutdownSharedDaemons({ shutdownDaemon: Boolean(active) });
  if (active) {
    await active.stop().catch(() => {});
  }
}

module.exports = {
  PROTOCOL_VERSION,
  AUTH_METHOD,
  AUTH_SCHEME,
  MAX_FRAME_BYTES,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_AUTH_TIMEOUT_MS,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  NdjsonByteFramer,
  ClankerdClient,
  isWindowsPipe,
  defaultClankerdEndpoint,
  defaultSharedStatePath,
  readSharedDaemonState,
  resolveDaemonConfig,
  isClankerdEnabled,
  resolveDaemonBinary,
  verifyDaemonHandshake,
  verifyDaemonHandshakeAsync,
  spawnLocalDaemon,
  ensureLocalDaemon,
  getLocalDaemon,
  getActiveServiceClient,
  getDaemonGatewayBridge,
  stopLocalDaemon,
  getSharedDaemonClient,
  shutdownSharedDaemons,
  connectWithFallback,
};

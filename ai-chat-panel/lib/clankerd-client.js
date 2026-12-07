'use strict';

// Authenticated Unix domain socket / Windows named-pipe NDJSON client for `clankerd`.
// Speaks the frozen Clanker Core v1 envelope (`rust/protocol/schema/envelope.schema.json`)
// after an initial bearer-token auth handshake, with clean fallback to the v0.4 stdio
// `clanker-core` sidecar transport.

const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const DEFAULT_CONNECT_TIMEOUT_MS = 3000;
const DEFAULT_AUTH_TIMEOUT_MS = 5000;
const DEFAULT_PROVIDERS = Object.freeze(['claude', 'codex', 'copilot', 'gemini']);

const sharedDaemonClients = new Map(); // endpoint -> ClankerdClient

/** Byte-safe incremental NDJSON framer (16 MiB cap, CRLF-safe, split-UTF-8-safe). */
class NdjsonByteFramer {
  constructor(maxBytes = MAX_FRAME_BYTES) {
    this.maxBytes = maxBytes;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.discarding = false;
  }

  push(buf, onLine, onError) {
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

function isWindowsPipe(endpoint) {
  return typeof endpoint === 'string' && /^\\\\\.\\pipe\\/.test(endpoint);
}

/** Computes a platform-appropriate local IPC endpoint path (Unix socket or Windows named pipe). */
function defaultClankerdEndpoint({
  env = process.env,
  platform = process.platform,
  suffix = null,
} = {}) {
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

/**
 * Resolves daemon configuration from engine options and environment variables.
 * Keeps v0.4 stdio `clanker-core` as the default unless daemon transport is explicitly requested.
 */
function resolveDaemonConfig(options = {}, env = process.env) {
  const raw = options && typeof options === 'object' ? options : {};
  const clankerd = raw.clankerd && typeof raw.clankerd === 'object' ? raw.clankerd : null;
  const transportOpt = typeof raw.transport === 'string' ? raw.transport.toLowerCase() : null;
  const envOptIn = env.CLANKER_USE_DAEMON === '1' || env.CLANKERD_ENABLED === '1';

  const mode = transportOpt
    || (clankerd ? (clankerd.requireDaemon ? 'daemon' : 'auto') : (envOptIn ? 'auto' : 'stdio'));

  if (mode === 'stdio') {
    return { enabled: false, mode: 'stdio' };
  }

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

  let resolvedToken = typeof token === 'string' ? token : null;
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
    enabled: Boolean(endpoint),
    requested: true,
    mode,
    endpoint,
    token: resolvedToken,
    requireDaemon,
    connectTimeoutMs: Number.isFinite(clankerd?.connectTimeoutMs) ? clankerd.connectTimeoutMs : DEFAULT_CONNECT_TIMEOUT_MS,
    authTimeoutMs: Number.isFinite(clankerd?.authTimeoutMs) ? clankerd.authTimeoutMs : DEFAULT_AUTH_TIMEOUT_MS,
    ownsDaemon: Boolean(clankerd?.ownsDaemon),
    handshake: clankerd?.handshake || null,
    killPidTree: clankerd?.killPidTree || null,
  };
}

function makeClientError(message, code, cause = null) {
  const err = new Error(message);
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
  constructor(options = {}) {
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
        hostRpc: ['agy_trajectory_read'],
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

  get pid() {
    return this.daemonPid;
  }

  get isReady() {
    return this.state === 'ready' && Boolean(this.socket) && !this.socket.destroyed && !this.dead;
  }

  connect() {
    if (this.isReady) return Promise.resolve(this.handshake);
    if (this._connectPromise) return this._connectPromise;
    if (!this.endpoint) {
      return Promise.reject(makeClientError('clankerd endpoint is required', 'DAEMON_NO_ENDPOINT'));
    }

    this.intentionalShutdown = false;
    this.dead = false;
    this.state = 'connecting';
    this.framer = new NdjsonByteFramer(this.maxFrameBytes);

    this._connectPromise = new Promise((resolve, reject) => {
      let settled = false;
      const finishOk = (handshake) => {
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
      const finishErr = (err) => {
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

      let socket;
      try {
        socket = this.connectImpl
          ? this.connectImpl(this.endpoint)
          : net.createConnection({ path: this.endpoint });
      } catch (error) {
        finishErr(makeClientError(`Failed to open clankerd IPC socket (${this.endpoint}): ${error.message}`, error.code || 'DAEMON_CONNECT_ERROR', error));
        return;
      }

      this.socket = socket;
      process.once('exit', this._onProcessExit);

      this._connectTimer = setTimeout(() => {
        finishErr(makeClientError(`Timed out connecting to clankerd at ${this.endpoint}`, 'DAEMON_CONNECT_TIMEOUT'));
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
              kind: 'auth',
              id: this._authId,
              token: this.token,
            };

        this._authTimer = setTimeout(() => {
          finishErr(makeClientError(`Timed out awaiting clankerd auth handshake at ${this.endpoint}`, 'DAEMON_AUTH_TIMEOUT'));
        }, this.authTimeoutMs);
        this._authTimer.unref?.();

        try {
          socket.write(`${JSON.stringify(authFrame)}\n`);
        } catch (error) {
          finishErr(makeClientError(`Failed to write clankerd auth frame: ${error.message}`, 'DAEMON_AUTH_WRITE_ERROR', error));
        }
      });

      socket.on('data', (chunk) => {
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

      socket.on('error', (error) => {
        if (this.socket !== socket) return;
        if (!settled) {
          finishErr(makeClientError(`clankerd IPC error (${this.endpoint}): ${error.message}`, error.code || 'DAEMON_IPC_ERROR', error));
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
          finishErr(makeClientError(`clankerd closed connection before completing handshake (${this.endpoint})`, 'DAEMON_CLOSED_EARLY'));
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

  ensureStarted() {
    if (this.isReady || this._connectPromise) return this._connectPromise;
    return this.connect();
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
      this.shutdownGraceful({ shutdownDaemon: this.ownsDaemon });
    }
  }

  sendCommand(chatId, turnId, command, { expectReply = false } = {}) {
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

    const enqueueOrWrite = (onWriteError) => {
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

    if (!expectReply) {
      enqueueOrWrite();
      return null;
    }

    return new Promise((resolve, reject) => {
      this.pendingCmds.set(id, { resolve, reject, chatId });
      enqueueOrWrite((err) => {
        this.pendingCmds.delete(id);
        reject(err);
      });
    });
  }

  sendCapabilityResponse(id, ok, resultOrError) {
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

  updateTrackedPids(chatId, pids) {
    if (!chatId || !Array.isArray(pids)) return;
    const valid = pids.filter((p) => Number.isInteger(p) && p > 1);
    if (valid.length === 0) {
      this.trackedChildPids.delete(chatId);
    } else {
      this.trackedChildPids.set(chatId, new Set(valid));
    }
  }

  shutdownGraceful({ shutdownDaemon = this.ownsDaemon } = {}) {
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

  shutdownNow({ shutdownDaemon = false } = {}) {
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

  _clearHandshakeTimers() {
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
    if (this._authTimer) {
      clearTimeout(this._authTimer);
      this._authTimer = null;
    }
  }

  _flushOutboundQueue() {
    if (!this.isReady || !this.socket?.writable || this.outboundQueue.length === 0) return;
    const queued = this.outboundQueue.splice(0, this.outboundQueue.length);
    for (const item of queued) {
      try {
        this.socket.write(item.payload);
      } catch (err) {
        if (item.id && this.pendingCmds.has(item.id)) {
          const pending = this.pendingCmds.get(item.id);
          this.pendingCmds.delete(item.id);
          pending.reject(err);
        }
      }
    }
  }

  _handleLine(line) {
    let frame;
    try {
      frame = JSON.parse(line);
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
          pending.reject(makeClientError(
            frame.error?.message || 'clankerd command failed',
            frame.error?.code || 'DAEMON_COMMAND_ERROR',
          ));
        }
      }
      return;
    }

    if (frame.kind === 'req') {
      void this._handleCapabilityRequest(frame);
    }
  }

  _handleAuthResponse(frame) {
    const rejectAuth = this._authReject;
    const resolveAuth = this._authResolve;
    if (!rejectAuth || !resolveAuth) return;

    // Accept both standard v1 ResponseFrame (`kind: 'res', ok: true/false`) and simple `{ ok, ... }` replies.
    if (frame.ok === false || frame.kind === 'auth_error' || frame.error) {
      const code = frame.error?.code || 'UNAUTHORIZED';
      const msg = frame.error?.message || (typeof frame.error === 'string' ? frame.error : 'clankerd authentication rejected');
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

    const result = (frame.result && typeof frame.result === 'object') ? frame.result : frame;
    const hs = (result.handshake && typeof result.handshake === 'object') ? result.handshake : result;

    if (hs.protocolVersion !== undefined && hs.protocolVersion !== PROTOCOL_VERSION) {
      rejectAuth(makeClientError(
        `Unsupported clankerd protocolVersion=${hs.protocolVersion} (expected ${PROTOCOL_VERSION})`,
        'DAEMON_PROTOCOL_MISMATCH',
      ));
      return;
    }

    if (Number.isInteger(result.pid) && result.pid > 1) {
      this.daemonPid = result.pid;
    } else if (Number.isInteger(hs.pid) && hs.pid > 1) {
      this.daemonPid = hs.pid;
    }

    if (Array.isArray(hs.providers) && hs.providers.length > 0) {
      this.handshake = {
        ...this.handshake,
        ...hs,
        protocolVersion: PROTOCOL_VERSION,
        providers: [...hs.providers],
      };
      this.providers = new Set(hs.providers);
    } else {
      this.handshake = {
        ...this.handshake,
        ...(typeof hs.name === 'string' ? { name: hs.name } : {}),
        ...(typeof hs.version === 'string' ? { version: hs.version } : {}),
        ...(hs.capabilities && typeof hs.capabilities === 'object'
          ? { capabilities: { ...this.handshake.capabilities, ...hs.capabilities } }
          : {}),
        protocolVersion: PROTOCOL_VERSION,
      };
    }

    resolveAuth(this.handshake);
  }

  async _handleCapabilityRequest(frame) {
    const { id, chatId, method, params } = frame;
    if (method !== 'agy_trajectory_read') {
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
      const result = await engine._handleAgyTrajectoryRead(params || {});
      this.sendCapabilityResponse(id, true, result);
    } catch (error) {
      this.sendCapabilityResponse(id, false, {
        code: 'CAPABILITY_ERROR',
        message: error?.message || String(error),
      });
    }
  }

  _emitDiagnostic(chatId, text) {
    const diag = { agent: 'clankerd', text, timestamp: new Date().toISOString() };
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

  _handleUnexpectedDisconnect(detail) {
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

function getSharedDaemonClient(options = {}, { isolated = false } = {}) {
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

function shutdownSharedDaemons({ shutdownDaemon = false } = {}) {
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
} = {}) {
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
            fallbackReason: error.message || String(error),
          };
        }
      }
      return {
        transport: null,
        client: null,
        handshake: null,
        fallbackReason: error.message || String(error),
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

module.exports = {
  PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_AUTH_TIMEOUT_MS,
  NdjsonByteFramer,
  ClankerdClient,
  isWindowsPipe,
  defaultClankerdEndpoint,
  resolveDaemonConfig,
  getSharedDaemonClient,
  shutdownSharedDaemons,
  connectWithFallback,
};

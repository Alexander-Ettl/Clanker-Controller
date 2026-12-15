'use strict';

// Shared workspace-confined ACP v1 host capability handlers (`fs/*` & `terminal/*`).
// Used by both `AcpClient` (JS ACP bridge) and `RustStreamEngine` / `CoreSidecarClient` /
// `ClankerdClient` (when Rust `AcpDriver` forwards host callbacks via `RequestCapability`)
// so zero path-containment or terminal-cleanup security logic is duplicated.

const { spawn, execFile, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { resolveShim } = require('./binary-locator.ts');
const { prepareCliEnv } = require('./cli-env.ts');

const DEFAULT_TERMINAL_OUTPUT_LIMIT = 256 * 1024;
const MAX_TERMINAL_OUTPUT_LIMIT = 4 * 1024 * 1024;
const MAX_RELEASED_TERMINAL_CACHE = 64;

const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_INTERNAL = -32603;

const ACP_HOST_CAPABILITY_METHODS = new Set([
  'fs/read_text_file',
  'fs/write_text_file',
  'terminal/create',
  'terminal/output',
  'terminal/wait_for_exit',
  'terminal/kill',
  'terminal/release',
]);

function rpcError(code, message, data = undefined) {
  const err: any = new Error(message);
  err.code = code;
  if (data !== undefined) err.data = data;
  return err;
}

/** Converts an error (including JSON-RPC `-32602` path-escape errors) to a Clanker Core v1 `RpcError` payload. */
function formatCapabilityRpcError(err) {
  const rawCode = err?.code;
  const message = err?.message || String(err);
  if (rawCode === ERR_INVALID_PARAMS) {
    return {
      code: 'INVALID_PARAMS',
      message,
      data: {
        rpcCode: ERR_INVALID_PARAMS,
        ...(err?.data !== undefined ? { detail: err.data } : {}),
      },
    };
  }
  if (rawCode === ERR_METHOD_NOT_FOUND) {
    return {
      code: 'METHOD_NOT_IMPLEMENTED',
      message,
      data: {
        rpcCode: ERR_METHOD_NOT_FOUND,
        ...(err?.data !== undefined ? { detail: err.data } : {}),
      },
    };
  }
  return {
    code: typeof rawCode === 'string' && rawCode ? rawCode : 'CAPABILITY_ERROR',
    message,
    ...(Number.isInteger(rawCode) || err?.data !== undefined
      ? {
          data: {
            ...(Number.isInteger(rawCode) ? { rpcCode: rawCode } : {}),
            ...(err?.data !== undefined ? { detail: err.data } : {}),
          },
        }
      : {}),
  };
}

function killChildTree(child) {
  if (!child) return;
  const pid = child.pid;
  if (Number.isInteger(pid) && pid > 1) {
    if (process.platform === 'win32') {
      try { child.kill(); } catch { /* best effort */ }
      try {
        const killer = execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        killer.unref?.();
      } catch { /* best effort */ }
      return;
    }
    const descendants = [];
    const walk = (parent) => {
      let out = '';
      try {
        out = execFileSync('pgrep', ['-P', String(parent)], {
          encoding: 'utf8',
          timeout: 1500,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch { return; }
      for (const line of out.split('\n')) {
        const n = Number(line.trim());
        if (n > 1 && !descendants.includes(n)) {
          descendants.push(n);
          walk(n);
        }
      }
    };
    walk(pid);
    try { child.kill('SIGTERM'); } catch { /* gone */ }
    for (const d of descendants.reverse()) {
      try { process.kill(d, 'SIGTERM'); } catch { /* gone */ }
    }
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); } catch { /* gone */ }
      }
      for (const d of descendants) {
        try { process.kill(d, 'SIGKILL'); } catch { /* gone */ }
      }
    }, 200);
    timer.unref?.();
    return;
  }
  try { child.kill('SIGTERM'); } catch { /* gone */ }
}

function resolveSpawnSpec(command, args = []) {
  const isCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
  if (!isCmd) return { command, args, shell: false };
  const shim = resolveShim(command);
  if (shim) return { command: shim.command, args: [...shim.args, ...args], shell: false };
  return { command: `"${command}"`, args, shell: true };
}

function isPathInsideRoot(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function tryRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

/**
 * Resolves `targetPath` relative to `cwd` and strictly validates that both its lexical path
 * and its symlink-resolved real path remain inside `workspaceRoots` (or `[cwd]`).
 * Rejects `..` traversals and symlink escapes with JSON-RPC error `-32602`.
 */
function resolveWorkspacePath(targetPath, { cwd = process.cwd(), workspaceRoots = null, forWrite = false } = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    throw rpcError(ERR_INVALID_PARAMS, 'Invalid file path');
  }
  const baseCwd = path.resolve(cwd || process.cwd());
  const rawRoots = Array.isArray(workspaceRoots) && workspaceRoots.length > 0 ? workspaceRoots : [baseCwd];
  const lexRoots = [];
  const realRoots = [];
  for (const r of rawRoots) {
    if (typeof r !== 'string' || !r.trim()) continue;
    const lex = path.resolve(r);
    lexRoots.push(lex);
    realRoots.push(tryRealpath(lex) || lex);
  }
  if (lexRoots.length === 0) {
    lexRoots.push(baseCwd);
    realRoots.push(tryRealpath(baseCwd) || baseCwd);
  }

  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(baseCwd, targetPath);

  const lexicalAllowed = lexRoots.some((r) => isPathInsideRoot(candidate, r))
    || realRoots.some((r) => isPathInsideRoot(candidate, r));
  if (!lexicalAllowed) {
    throw rpcError(ERR_INVALID_PARAMS, `Path escapes workspace root: ${targetPath}`);
  }

  // Walk upward to find the deepest existing entry (including dangling symlinks via lstatSync)
  // so symlink targets can never escape outside workspace roots on read or write.
  const trailingSegments = [];
  let cur = candidate;
  let existingStat = null;
  for (;;) {
    try {
      existingStat = fs.lstatSync(cur);
      break;
    } catch (err) {
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        throw rpcError(ERR_INVALID_PARAMS, `Cannot access path: ${targetPath}`);
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      trailingSegments.unshift(path.basename(cur));
      cur = parent;
    }
  }

  let resolvedReal = candidate;
  if (existingStat) {
    if (existingStat.isSymbolicLink()) {
      const realLink = tryRealpath(cur);
      if (realLink) {
        resolvedReal = trailingSegments.length ? path.join(realLink, ...trailingSegments) : realLink;
      } else {
        // Dangling symlink: resolve its link target relative to its directory and verify containment.
        const linkTarget = fs.readlinkSync(cur);
        const linkBase = tryRealpath(path.dirname(cur)) || path.dirname(cur);
        const resolvedLink = path.resolve(linkBase, linkTarget);
        const fullDangling = trailingSegments.length ? path.join(resolvedLink, ...trailingSegments) : resolvedLink;
        if (!realRoots.some((r) => isPathInsideRoot(fullDangling, r))) {
          throw rpcError(ERR_INVALID_PARAMS, `Symlink escapes workspace root: ${targetPath}`);
        }
        resolvedReal = fullDangling;
      }
    } else {
      const realCur = tryRealpath(cur) || cur;
      resolvedReal = trailingSegments.length ? path.join(realCur, ...trailingSegments) : realCur;
    }
  }

  if (!realRoots.some((r) => isPathInsideRoot(resolvedReal, r))) {
    throw rpcError(ERR_INVALID_PARAMS, `Path escapes workspace root via symlink: ${targetPath}`);
  }

  if (!forWrite && trailingSegments.length > 0) {
    // Allow readFile caller to handle ENOENT cleanly after containment passed.
    return resolvedReal;
  }
  return resolvedReal;
}

function mergeTerminalEnv(baseEnv, extraEnv) {
  const merged = { ...(baseEnv || process.env) };
  if (Array.isArray(extraEnv)) {
    for (const entry of extraEnv) {
      if (entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name && typeof entry.value === 'string') {
        merged[entry.name] = entry.value;
      }
    }
  } else if (extraEnv && typeof extraEnv === 'object') {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (k && typeof v === 'string') merged[k] = v;
    }
  }
  return prepareCliEnv(merged);
}

function appendBoundedBuffer(record, chunk) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
  if (buf.length === 0) return;
  const limit = record.outputByteLimit;
  if (buf.length >= limit) {
    record.chunks = [buf.subarray(buf.length - limit)];
    record.outputBytes = limit;
    record.truncated = true;
    return;
  }
  record.chunks.push(buf);
  record.outputBytes += buf.length;
  if (record.outputBytes > limit) {
    let overflow = record.outputBytes - limit;
    record.truncated = true;
    while (overflow > 0 && record.chunks.length > 0) {
      const head = record.chunks[0];
      if (head.length <= overflow) {
        record.chunks.shift();
        overflow -= head.length;
      } else {
        record.chunks[0] = head.subarray(overflow);
        overflow = 0;
      }
    }
    record.outputBytes = limit;
  }
}

function readBoundedBufferUtf8(record) {
  if (!record.chunks || record.chunks.length === 0) return '';
  const combined = record.chunks.length === 1 ? record.chunks[0] : Buffer.concat(record.chunks);
  // If truncated mid-UTF-8 sequence, skip leading continuation bytes (10xxxxxx).
  let start = 0;
  if (record.truncated) {
    while (start < combined.length && (combined[start] & 0xc0) === 0x80) start += 1;
  }
  return combined.subarray(start).toString('utf8');
}

function isCapabilityMethod(method) {
  return ACP_HOST_CAPABILITY_METHODS.has(method);
}

function canHandleMethod(method, clientCapabilities) {
  if (method === 'fs/read_text_file') return clientCapabilities?.fs?.readTextFile === true;
  if (method === 'fs/write_text_file') return clientCapabilities?.fs?.writeTextFile === true;
  if (
    method === 'terminal/create'
    || method === 'terminal/output'
    || method === 'terminal/wait_for_exit'
    || method === 'terminal/kill'
    || method === 'terminal/release'
  ) {
    return clientCapabilities?.terminal === true;
  }
  return false;
}

/**
 * Stateful host capability executor owning workspace-confined `fs/*` operations and
 * bounded-buffer `terminal/*` child processes for one ACP client or chat engine.
 */
class AcpHostCapabilities {
  _cwd: any;
  _getCwd: any;
  _workspaceRoots: any;
  _getWorkspaceRoots: any;
  _env: any;
  _getEnv: any;
  spawn: any;
  killTree: any;
  _terminals: Map<any, any>;
  _releasedTerminalOutputs: Map<any, any>;

  constructor(options: Record<string, any> = {}) {
    const {
      cwd = process.cwd(),
      getCwd = null,
      workspaceRoots = null,
      getWorkspaceRoots = null,
      env = process.env,
      getEnv = null,
      spawnImpl = spawn,
      killTree = killChildTree,
    } = options;

    this._cwd = cwd || process.cwd();
    this._getCwd = typeof getCwd === 'function' ? getCwd : null;
    this._workspaceRoots = Array.isArray(workspaceRoots) && workspaceRoots.length > 0 ? [...workspaceRoots] : null;
    this._getWorkspaceRoots = typeof getWorkspaceRoots === 'function' ? getWorkspaceRoots : null;
    this._env = env || process.env;
    this._getEnv = typeof getEnv === 'function' ? getEnv : null;
    this.spawn = spawnImpl;
    this.killTree = killTree;

    this._terminals = new Map(); // terminalId -> TerminalRecord
    this._releasedTerminalOutputs = new Map(); // terminalId -> string
  }

  static isCapabilityMethod(method) {
    return isCapabilityMethod(method);
  }

  static canHandleMethod(method, clientCapabilities) {
    return canHandleMethod(method, clientCapabilities);
  }

  get cwd() {
    return (this._getCwd ? this._getCwd() : this._cwd) || process.cwd();
  }

  get workspaceRoots() {
    return this._getWorkspaceRoots ? this._getWorkspaceRoots() : this._workspaceRoots;
  }

  get env() {
    return (this._getEnv ? this._getEnv() : this._env) || process.env;
  }

  getTerminalOutput(terminalId) {
    if (!terminalId || typeof terminalId !== 'string') return '';
    const active = this._terminals.get(terminalId);
    if (active) return readBoundedBufferUtf8(active);
    return this._releasedTerminalOutputs.get(terminalId) || '';
  }

  activeTerminalPids() {
    const pids = [];
    for (const rec of this._terminals.values()) {
      const pid = rec.child?.pid;
      if (!rec.exited && Number.isInteger(pid) && pid > 1) pids.push(pid);
    }
    return pids;
  }

  _cacheReleasedTerminalOutput(terminalId, output) {
    this._releasedTerminalOutputs.set(terminalId, output);
    while (this._releasedTerminalOutputs.size > MAX_RELEASED_TERMINAL_CACHE) {
      const oldest = this._releasedTerminalOutputs.keys().next().value;
      this._releasedTerminalOutputs.delete(oldest);
    }
  }

  cleanupTerminals() {
    for (const [id, rec] of this._terminals.entries()) {
      this._terminals.delete(id);
      if (!rec.exited && rec.child) {
        try { this.killTree(rec.child); } catch { /* ignore */ }
      }
      if (!rec.exited) {
        rec.exited = true;
        rec.resolveExit({ exitCode: rec.exitCode, signal: rec.signal });
      }
    }
    this._releasedTerminalOutputs.clear();
  }

  async handleRequest(method, params: Record<string, any> = {}) {
    const cwd = this.cwd;
    const workspaceOpts = { cwd, workspaceRoots: this.workspaceRoots };

    if (method === 'fs/read_text_file') {
      const resolved = resolveWorkspacePath(params?.path, { ...workspaceOpts, forWrite: false });
      const hasLine = params?.line !== undefined && params?.line !== null;
      const hasLimit = params?.limit !== undefined && params?.limit !== null;
      if (hasLine && (!Number.isInteger(params.line) || params.line < 1)) {
        throw rpcError(ERR_INVALID_PARAMS, 'fs/read_text_file line must be a positive 1-based integer');
      }
      if (hasLimit && (!Number.isInteger(params.limit) || params.limit < 0)) {
        throw rpcError(ERR_INVALID_PARAMS, 'fs/read_text_file limit must be a non-negative integer');
      }
      let content = await fs.promises.readFile(resolved, 'utf8');
      if (hasLine || hasLimit) {
        const normalized = content.replace(/\r\n/g, '\n');
        const lines = normalized.endsWith('\n')
          ? normalized.slice(0, -1).split('\n')
          : (normalized.length > 0 ? normalized.split('\n') : []);
        const from = hasLine ? Math.max(0, params.line - 1) : 0;
        const sliced = hasLimit ? lines.slice(from, from + params.limit) : lines.slice(from);
        content = sliced.join('\n');
      }
      return { content };
    }

    if (method === 'fs/write_text_file') {
      if (typeof params?.content !== 'string') {
        throw rpcError(ERR_INVALID_PARAMS, 'fs/write_text_file requires string content');
      }
      const resolved = resolveWorkspacePath(params?.path, { ...workspaceOpts, forWrite: true });
      await fs.promises.mkdir(path.dirname(resolved), { recursive: true });
      // Re-validate after mkdir to prevent symlink races.
      const verified = resolveWorkspacePath(resolved, { ...workspaceOpts, forWrite: true });
      await fs.promises.writeFile(verified, params.content, 'utf8');
      return {};
    }

    if (method === 'terminal/create') {
      const cmd = typeof params?.command === 'string' ? params.command.trim() : '';
      if (!cmd) throw rpcError(ERR_INVALID_PARAMS, 'terminal/create requires a non-empty command');
      const rawArgs = Array.isArray(params?.args) ? params.args.map((a) => String(a)) : [];
      const termCwd = params?.cwd
        ? resolveWorkspacePath(params.cwd, { ...workspaceOpts, forWrite: false })
        : cwd;
      const limit = (Number.isInteger(params?.outputByteLimit) && params.outputByteLimit > 0)
        ? Math.min(params.outputByteLimit, MAX_TERMINAL_OUTPUT_LIMIT)
        : DEFAULT_TERMINAL_OUTPUT_LIMIT;

      const useShell = rawArgs.length === 0 && /\s|[|&;<>()$`"']/.test(cmd);
      const spawnSpec = useShell ? { command: cmd, args: [], shell: true } : resolveSpawnSpec(cmd, rawArgs);
      const child = this.spawn(spawnSpec.command, spawnSpec.args, {
        cwd: termCwd,
        windowsHide: true,
        shell: spawnSpec.shell,
        env: mergeTerminalEnv(this.env, params?.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const terminalId = `term-${crypto.randomUUID()}`;
      let resolveExit;
      const exitPromise = new Promise((resolve) => { resolveExit = resolve; });
      const record = {
        id: terminalId,
        child,
        chunks: [],
        outputBytes: 0,
        outputByteLimit: limit,
        truncated: false,
        exited: false,
        exitCode: null,
        signal: null,
        exitPromise,
        resolveExit,
      };
      this._terminals.set(terminalId, record);

      child.stdout?.on('data', (chunk) => appendBoundedBuffer(record, chunk));
      child.stderr?.on('data', (chunk) => appendBoundedBuffer(record, chunk));
      child.on('error', (err) => {
        appendBoundedBuffer(record, `${err.message}\n`);
        if (!record.exited) {
          record.exited = true;
          record.exitCode = 1;
          record.resolveExit({ exitCode: 1, signal: null });
        }
      });
      child.on('exit', (code, signal) => {
        if (!record.exited) {
          record.exited = true;
          record.exitCode = typeof code === 'number' ? code : null;
          record.signal = signal || null;
          record.resolveExit({ exitCode: record.exitCode, signal: record.signal });
        }
      });

      return { terminalId };
    }

    if (method === 'terminal/output') {
      const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
      const record = this._terminals.get(terminalId);
      if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
      return {
        output: readBoundedBufferUtf8(record),
        truncated: record.truncated,
        ...(record.exited ? { exitStatus: { exitCode: record.exitCode, signal: record.signal } } : {}),
      };
    }

    if (method === 'terminal/wait_for_exit') {
      const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
      const record = this._terminals.get(terminalId);
      if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
      const status = await record.exitPromise;
      return { exitCode: status.exitCode, signal: status.signal };
    }

    if (method === 'terminal/kill') {
      const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
      const record = this._terminals.get(terminalId);
      if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
      if (!record.exited && record.child) {
        this.killTree(record.child);
      }
      return {};
    }

    if (method === 'terminal/release') {
      const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
      const record = this._terminals.get(terminalId);
      if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
      this._cacheReleasedTerminalOutput(terminalId, readBoundedBufferUtf8(record));
      this._terminals.delete(terminalId);
      if (!record.exited && record.child) {
        this.killTree(record.child);
      }
      if (!record.exited) {
        record.exited = true;
        record.resolveExit({ exitCode: record.exitCode, signal: record.signal });
      }
      return {};
    }

    throw rpcError(ERR_METHOD_NOT_FOUND, `Method not implemented: ${method}`);
  }
}

module.exports = {
  ACP_HOST_CAPABILITY_METHODS,
  AcpHostCapabilities,
  DEFAULT_TERMINAL_OUTPUT_LIMIT,
  ERR_INTERNAL,
  ERR_INVALID_PARAMS,
  ERR_METHOD_NOT_FOUND,
  MAX_RELEASED_TERMINAL_CACHE,
  MAX_TERMINAL_OUTPUT_LIMIT,
  appendBoundedBuffer,
  canHandleMethod,
  formatCapabilityRpcError,
  isCapabilityMethod,
  isPathInsideRoot,
  killChildTree,
  mergeTerminalEnv,
  readBoundedBufferUtf8,
  resolveSpawnSpec,
  resolveWorkspacePath,
  rpcError,
  tryRealpath,
};

'use strict';

// ACP v1 JSON-RPC 2.0 client adapter for Clanker Controller.
// Implements the full wire mapping documented in `rust/protocol/ACP-MAPPING.md` onto the
// frozen Clanker Core v1 event schema (`rust/protocol/schema/events.schema.json`):
//   - Client -> Agent: `initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`
//   - Agent -> Client: `session/update` (`agent_message_chunk`, `agent_thought_chunk`,
//     `user_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `current_mode_update`,
//     `available_commands_update`) and `session/request_permission`.

const { EventEmitter } = require('node:events');
const { spawn, execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { resolveShim } = require('./binary-locator.js');
const { prepareCliEnv } = require('./cli-env.js');
const { NdjsonByteFramer, MAX_FRAME_BYTES } = require('./clankerd-client.js');

const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_CANCEL_GRACE_MS = 2000;

const ERR_METHOD_NOT_FOUND = -32601;

const TOOL_KINDS = new Set([
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
]);
const TOOL_STATUSES = new Set(['pending', 'in_progress', 'completed', 'failed']);
const TERMINAL_TOOL_STATUSES = new Set(['completed', 'failed']);
const APPROVAL_OPTION_KINDS = new Set(['allow_once', 'allow_always', 'reject_once', 'reject_always']);
const STOP_REASONS = new Set(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']);

const IMAGE_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
});

const DEFAULT_CLIENT_CAPABILITIES = Object.freeze({
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
});

const DEFAULT_CLIENT_INFO = Object.freeze({
  name: 'clanker-controller',
  title: 'Clanker Controller',
  version: '0.5.0',
});

function killChildTree(child) {
  if (!child) return;
  const pid = child.pid;
  if (Number.isInteger(pid) && pid > 1) {
    if (process.platform === 'win32') {
      try {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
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

/** Relativizes `targetPath` against `cwd` when inside `cwd` (works for POSIX paths on Windows too). */
function relativizePath(targetPath, cwd) {
  if (typeof targetPath !== 'string' || !targetPath) return undefined;
  if (typeof cwd !== 'string' || !cwd) return targetPath;
  const bothPosix = cwd.startsWith('/') && targetPath.startsWith('/');
  const rel = bothPosix
    ? path.posix.relative(cwd, targetPath)
    : path.relative(cwd, targetPath);
  if (!rel || rel.startsWith('..') || (bothPosix ? path.posix.isAbsolute(rel) : path.isAbsolute(rel))) {
    return targetPath;
  }
  return rel;
}

function splitDiffLines(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.length === 0 ? [] : trimmed.split('\n');
}

/** Formats an ACP `{ type: "diff", oldText, newText }` block into a compact `-`/`+` diff string. */
function formatAcpDiff(oldText, newText) {
  const oldLines = splitDiffLines(oldText);
  const newLines = splitDiffLines(newText);
  let prefix = 0;
  const maxPrefix = Math.min(oldLines.length, newLines.length);
  while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) prefix += 1;

  let suffix = 0;
  const maxSuffix = Math.min(oldLines.length - prefix, newLines.length - prefix);
  while (
    suffix < maxSuffix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const out = [];
  const ctxBefore = Math.min(prefix, 2);
  for (let i = prefix - ctxBefore; i < prefix; i += 1) {
    out.push(` ${oldLines[i]}`);
  }
  for (let i = prefix; i < oldLines.length - suffix; i += 1) {
    out.push(`-${oldLines[i]}`);
  }
  for (let i = prefix; i < newLines.length - suffix; i += 1) {
    out.push(`+${newLines[i]}`);
  }
  const ctxAfter = Math.min(suffix, 2);
  const suffixStart = oldLines.length - suffix;
  for (let i = suffixStart; i < suffixStart + ctxAfter; i += 1) {
    out.push(` ${oldLines[i]}`);
  }
  return out.join('\n');
}

function normalizeLocations(rawLocations) {
  if (!Array.isArray(rawLocations) || rawLocations.length === 0) return undefined;
  const normalized = [];
  for (const loc of rawLocations) {
    if (!loc || typeof loc !== 'object' || typeof loc.path !== 'string' || !loc.path) continue;
    const entry = { path: loc.path };
    if (Number.isInteger(loc.line) && loc.line >= 1) entry.line = loc.line;
    normalized.push(entry);
  }
  return normalized.length > 0 ? normalized : undefined;
}

function extractRawInputHints(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { command: undefined, file: undefined };
  }
  const pick = (keys) => {
    for (const k of keys) {
      if (typeof rawInput[k] === 'string' && rawInput[k].trim()) return rawInput[k];
    }
    return undefined;
  };
  return {
    command: pick(['command', 'cmd', 'script', 'query', 'url']),
    file: pick(['path', 'file_path', 'filePath', 'file', 'target']),
  };
}

function extractToolContent(contentBlocks) {
  const texts = [];
  const diffs = [];
  const images = [];
  if (!Array.isArray(contentBlocks)) return { output: '', diff: '', images: [] };

  for (const block of contentBlocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'content' && block.content && typeof block.content === 'object') {
      if (block.content.type === 'text' && typeof block.content.text === 'string') {
        texts.push(block.content.text);
      } else if (block.content.type === 'image' && typeof block.content.data === 'string') {
        images.push({
          data: block.content.data,
          ...(typeof block.content.mimeType === 'string'
            ? { mime: block.content.mimeType, mediaType: block.content.mimeType }
            : {}),
        });
      }
    } else if (block.type === 'diff' && typeof block.newText === 'string') {
      const formatted = formatAcpDiff(block.oldText, block.newText);
      if (formatted) diffs.push(formatted);
    }
  }
  return {
    output: texts.join('\n'),
    diff: diffs.join('\n'),
    images,
  };
}

function normalizeAvailableModes(modes) {
  if (!Array.isArray(modes)) return undefined;
  const out = [];
  for (const mode of modes) {
    if (!mode || typeof mode !== 'object') continue;
    if (typeof mode.id !== 'string' || !mode.id || typeof mode.name !== 'string') continue;
    out.push({
      id: mode.id,
      name: mode.name,
      ...(typeof mode.description === 'string' ? { description: mode.description } : {}),
    });
  }
  return out;
}

/** Maps a `session/new` response into frozen Clanker Core events (`session` + optional `mode_change`). */
function mapSessionNewResult(result, { agent } = {}) {
  const events = [];
  if (!result || typeof result !== 'object') return events;
  if (typeof result.sessionId === 'string' && result.sessionId) {
    events.push({
      type: 'session',
      sessionId: result.sessionId,
      ...(agent ? { agent } : {}),
    });
  }
  const modes = result.modes;
  if (modes && typeof modes === 'object' && typeof modes.currentModeId === 'string' && modes.currentModeId) {
    const availableModes = normalizeAvailableModes(modes.availableModes);
    events.push({
      type: 'mode_change',
      modeId: modes.currentModeId,
      ...(availableModes ? { availableModes } : {}),
      ...(agent ? { agent } : {}),
    });
  }
  return events;
}

/** Maps a `session/load` response into frozen Clanker Core events (`session` + optional `mode_change`). */
function mapSessionLoadResult(result, sessionId, { agent } = {}) {
  const effectiveId = (result && typeof result.sessionId === 'string' && result.sessionId) || sessionId;
  return mapSessionNewResult(
    { ...(result && typeof result === 'object' ? result : {}), sessionId: effectiveId },
    { agent },
  );
}

/** Maps a `session/prompt` response into a frozen `turn_complete` event. */
function mapPromptResult(result, { agent } = {}) {
  const stopReason = (result && typeof result.stopReason === 'string' && STOP_REASONS.has(result.stopReason))
    ? result.stopReason
    : undefined;
  const interrupted = stopReason === 'cancelled';
  return {
    type: 'turn_complete',
    ...(interrupted ? { interrupted: true } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(agent ? { agent } : {}),
  };
}

/** Maps an ACP `session/update` notification payload into a frozen Clanker Core event (or `null` if non-text/ignored). */
function mapSessionUpdate(params, { agent, cwd } = {}) {
  const update = params?.update;
  if (!update || typeof update !== 'object') return null;
  const variant = update.sessionUpdate;

  if (variant === 'agent_message_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return {
        type: 'delta',
        text: content.text,
        ...(agent ? { model: agent, agent } : {}),
      };
    }
    return null;
  }

  if (variant === 'agent_thought_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return {
        type: 'thought',
        text: content.text,
        ...(agent ? { agent } : {}),
      };
    }
    return null;
  }

  if (variant === 'user_message_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return {
        type: 'user_message',
        text: content.text,
        ...(agent ? { agent } : {}),
      };
    }
    return null;
  }

  if (variant === 'tool_call') {
    const toolId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
    const kind = TOOL_KINDS.has(update.kind) ? update.kind : undefined;
    const status = TOOL_STATUSES.has(update.status) ? update.status : undefined;
    const title = typeof update.title === 'string' && update.title ? update.title : undefined;
    const locations = normalizeLocations(update.locations);
    const content = Array.isArray(update.content) && update.content.length > 0 ? update.content : undefined;
    const hints = extractRawInputHints(update.rawInput);
    const file = hints.file || (locations?.[0]?.path ? relativizePath(locations[0].path, cwd) : undefined);
    const command = hints.command || file || title;
    const name = kind || title || 'other';
    const extracted = extractToolContent(content);

    return {
      type: 'tool_start',
      ...(toolId ? { toolId } : {}),
      name,
      ...(title ? { title } : {}),
      ...(command ? { command } : {}),
      ...(file ? { file } : {}),
      ...(kind ? { kind } : {}),
      ...(status ? { status } : {}),
      ...(locations ? { locations } : {}),
      ...(content ? { content } : {}),
      ...(extracted.output ? { output: extracted.output } : {}),
      ...(extracted.diff ? { diff: extracted.diff } : {}),
      ...(agent ? { agent } : {}),
    };
  }

  if (variant === 'tool_call_update') {
    const toolId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : '';
    const kind = TOOL_KINDS.has(update.kind) ? update.kind : undefined;
    const status = TOOL_STATUSES.has(update.status) ? update.status : undefined;
    const title = typeof update.title === 'string' && update.title ? update.title : undefined;
    const locations = normalizeLocations(update.locations);
    const content = Array.isArray(update.content) && update.content.length > 0 ? update.content : undefined;
    const extracted = extractToolContent(content);

    if (status && TERMINAL_TOOL_STATUSES.has(status)) {
      return {
        type: 'tool_end',
        ...(toolId ? { toolId } : {}),
        ...(title ? { title } : {}),
        ...(kind ? { kind } : {}),
        status,
        error: status === 'failed',
        ...(extracted.output ? { output: extracted.output } : {}),
        ...(extracted.diff ? { diff: extracted.diff } : {}),
        ...(extracted.images.length > 0 ? { images: extracted.images } : {}),
        ...(locations ? { locations } : {}),
        ...(content ? { content } : {}),
        ...(agent ? { agent } : {}),
      };
    }

    return {
      type: 'tool_progress',
      toolId,
      ...(title ? { title } : {}),
      ...(kind ? { kind } : {}),
      ...(status ? { status } : {}),
      ...(extracted.output ? { output: extracted.output } : {}),
      ...(locations ? { locations } : {}),
      ...(content ? { content } : {}),
      ...(agent ? { agent } : {}),
    };
  }

  if (variant === 'plan') {
    const entries = Array.isArray(update.entries)
      ? update.entries
        .filter((e) => e && typeof e === 'object' && typeof e.content === 'string' && typeof e.status === 'string')
        .map((e) => ({
          content: e.content,
          ...(typeof e.priority === 'string' ? { priority: e.priority } : {}),
          status: e.status,
        }))
      : [];
    return {
      type: 'plan',
      entries,
      ...(agent ? { agent } : {}),
    };
  }

  if (variant === 'current_mode_update') {
    if (typeof update.currentModeId !== 'string' || !update.currentModeId) return null;
    return {
      type: 'mode_change',
      modeId: update.currentModeId,
      ...(agent ? { agent } : {}),
    };
  }

  if (variant === 'available_commands_update') {
    const commands = Array.isArray(update.availableCommands)
      ? update.availableCommands
        .filter((c) => c && typeof c === 'object' && typeof c.name === 'string' && c.name)
        .map((c) => ({
          name: c.name,
          ...(typeof c.description === 'string' ? { description: c.description } : {}),
          ...('input' in c ? { input: c.input } : {}),
        }))
      : [];
    return {
      type: 'available_commands',
      commands,
      ...(agent ? { agent } : {}),
    };
  }

  return null;
}

/** Maps an incoming ACP `session/request_permission` JSON-RPC request into an `approval_required` event + pending record. */
function mapPermissionRequest(id, params, { agent, cwd } = {}) {
  const actionId = String(id);
  const toolCall = params?.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {};
  const kind = TOOL_KINDS.has(toolCall.kind) ? toolCall.kind : undefined;
  const toolId = typeof toolCall.toolCallId === 'string' && toolCall.toolCallId ? toolCall.toolCallId : undefined;
  const description = typeof toolCall.title === 'string' && toolCall.title ? toolCall.title : undefined;
  const locations = normalizeLocations(toolCall.locations);
  const hints = extractRawInputHints(toolCall.rawInput);
  const file = hints.file || (locations?.[0]?.path ? relativizePath(locations[0].path, cwd) : undefined);
  const command = hints.command;
  const tool = kind || description || 'other';

  const options = Array.isArray(params?.options)
    ? params.options
      .filter((o) => o && typeof o === 'object' && typeof o.optionId === 'string' && o.optionId && typeof o.name === 'string' && APPROVAL_OPTION_KINDS.has(o.kind))
      .map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind }))
    : [];

  const canAlwaysAllow = options.some((o) => o.kind === 'allow_always');

  const event = {
    type: 'approval_required',
    actionId,
    tool,
    ...(toolId ? { toolId } : {}),
    ...(description ? { description } : {}),
    ...(command ? { command } : {}),
    ...(file ? { file } : {}),
    ...(kind ? { kind } : {}),
    ...(locations ? { locations } : {}),
    canAlwaysAllow,
    options,
    ...(agent ? { agent } : {}),
  };

  return {
    event,
    pending: {
      rawId: id,
      actionId,
      sessionId: params?.sessionId || null,
      options,
    },
  };
}

/** Builds an ACP `session/request_permission` result payload from ACP (`optionId`/`outcome`) or legacy (`approved`/`always`) inputs. */
function buildPermissionResponse(pending, decision = {}) {
  if (!decision || typeof decision !== 'object') {
    return { outcome: { outcome: 'cancelled' } };
  }
  if (decision.outcome === 'cancelled') {
    return { outcome: { outcome: 'cancelled' } };
  }
  if (typeof decision.optionId === 'string' && decision.optionId) {
    return {
      outcome: {
        outcome: 'selected',
        optionId: decision.optionId,
      },
    };
  }
  if (typeof decision.approved === 'boolean') {
    const options = Array.isArray(pending?.options) ? pending.options : [];
    const wantKinds = decision.approved
      ? (decision.always ? ['allow_always', 'allow_once'] : ['allow_once', 'allow_always'])
      : (decision.always ? ['reject_always', 'reject_once'] : ['reject_once', 'reject_always']);
    for (const kind of wantKinds) {
      const match = options.find((o) => o.kind === kind);
      if (match) {
        return {
          outcome: {
            outcome: 'selected',
            optionId: match.optionId,
          },
        };
      }
    }
    return { outcome: { outcome: 'cancelled' } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

/** Converts a prompt string (or prebuilt ContentBlock array) + attachments into ACP `ContentBlock[]`. */
function buildPromptBlocks(prompt, attachments = [], { capabilities = null, cwd = null } = {}) {
  const blocks = [];
  if (Array.isArray(prompt)) {
    for (const block of prompt) {
      if (block && typeof block === 'object' && typeof block.type === 'string') {
        blocks.push(block);
      }
    }
  } else {
    const text = String(prompt ?? '');
    if (text.length > 0 || !attachments?.length) {
      blocks.push({ type: 'text', text });
    }
  }

  const promptCaps = capabilities?.promptCapabilities || {};
  const allowImages = promptCaps.image !== false;

  for (const att of Array.isArray(attachments) ? attachments : []) {
    if (!att) continue;
    if (typeof att === 'object' && typeof att.type === 'string') {
      blocks.push(att);
      continue;
    }
    if (typeof att !== 'string') continue;
    const resolved = path.isAbsolute(att) || !cwd ? att : path.resolve(cwd, att);
    const ext = path.extname(resolved).toLowerCase();
    const imageMime = IMAGE_MIME_BY_EXT[ext];

    if (imageMime && allowImages && fs.existsSync(resolved)) {
      try {
        const data = fs.readFileSync(resolved).toString('base64');
        blocks.push({ type: 'image', mimeType: imageMime, data });
        continue;
      } catch { /* fall through to resource link */ }
    }

    let uri = resolved;
    try { uri = pathToFileURL(resolved).href; } catch { /* keep raw path */ }
    blocks.push({
      type: 'resource_link',
      uri,
      name: path.basename(resolved),
    });
  }

  return blocks;
}

/**
 * Bidirectional JSON-RPC 2.0 ACP v1 client over either a spawned stdio agent process
 * or injected readable/writable streams.
 */
class AcpClient extends EventEmitter {
  constructor(options = {}) {
    super();
    const {
      agent = 'acp',
      command = null,
      args = [],
      cwd = process.cwd(),
      env = process.env,
      clientInfo = DEFAULT_CLIENT_INFO,
      clientCapabilities = DEFAULT_CLIENT_CAPABILITIES,
      requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
      cancelGraceMs = DEFAULT_CANCEL_GRACE_MS,
      maxFrameBytes = MAX_FRAME_BYTES,
      spawnImpl = spawn,
      killTree = killChildTree,
      stdin = null,
      stdout = null,
      stderr = null,
    } = options;

    this.agent = agent;
    this.command = command;
    this.args = Array.isArray(args) ? [...args] : [];
    this.cwd = cwd || process.cwd();
    this.env = env || process.env;
    this.clientInfo = { ...DEFAULT_CLIENT_INFO, ...(clientInfo || {}) };
    this.clientCapabilities = clientCapabilities || DEFAULT_CLIENT_CAPABILITIES;
    this.requestTimeoutMs = Number.isFinite(requestTimeoutMs) ? requestTimeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
    this.cancelGraceMs = Number.isFinite(cancelGraceMs) ? cancelGraceMs : DEFAULT_CANCEL_GRACE_MS;
    this.maxFrameBytes = Number.isFinite(maxFrameBytes) ? maxFrameBytes : MAX_FRAME_BYTES;
    this.spawn = spawnImpl;
    this.killTree = killTree;

    this._injectedStdin = stdin;
    this._injectedStdout = stdout;
    this._injectedStderr = stderr;

    this.child = null;
    this._stdin = null;
    this._stdout = null;
    this._stderr = null;

    this.initialized = false;
    this.agentCapabilities = null;
    this.agentInfo = null;
    this.authMethods = [];
    this.protocolVersion = null;
    this.sessionId = null;

    this._nextId = 1;
    this._pendingRequests = new Map(); // String(id) -> { resolve, reject, timer, method }
    this._pendingPermissions = new Map(); // actionId -> { rawId, actionId, sessionId, options }
    this._activePrompt = null; // { id, sessionId, cancelTimer, cancelled, settled }
    this._framer = new NdjsonByteFramer(this.maxFrameBytes);
    this._connected = false;
    this._closed = false;
    this._initPromise = null;
  }

  get pid() {
    return this.child?.pid || null;
  }

  get hasActiveTurn() {
    return Boolean(this._activePrompt && !this._activePrompt.settled);
  }

  _ensureTransport() {
    if (this._connected) return;
    this._closed = false;
    this._framer = new NdjsonByteFramer(this.maxFrameBytes);

    if (this._injectedStdin && this._injectedStdout) {
      this._stdin = this._injectedStdin;
      this._stdout = this._injectedStdout;
      this._stderr = this._injectedStderr || null;
      this._connected = true;
      this._attachStreams(this._stdin, this._stdout, this._stderr, null);
      return;
    }

    if (!this.command) {
      throw new Error('AcpClient requires either a command to spawn or injected stdin/stdout streams');
    }

    const spec = resolveSpawnSpec(this.command, this.args);
    const child = this.spawn(spec.command, spec.args, {
      cwd: this.cwd,
      windowsHide: true,
      shell: spec.shell,
      env: prepareCliEnv({ ...this.env }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this._stdin = child.stdin;
    this._stdout = child.stdout;
    this._stderr = child.stderr;
    this._connected = true;
    this._attachStreams(child.stdin, child.stdout, child.stderr, child);
  }

  _attachStreams(stdin, stdout, stderr, child) {
    stdin.on('error', (error) => {
      if (this._stdin !== stdin) return;
      this._handleTransportClose(error);
    });
    stdout.on('data', (chunk) => {
      if (this._stdout !== stdout) return;
      this._framer.push(
        chunk,
        (line) => this._handleLine(line),
        (err) => this._emitDiagnostic(`ACP framing error: ${err.message}`),
      );
    });
    stdout.on('end', () => {
      if (this._stdout !== stdout) return;
      if (!child) this._handleTransportClose(new Error('ACP stream ended'));
    });
    if (stderr) {
      stderr.on('data', (chunk) => {
        if (this._stderr !== stderr) return;
        const text = chunk.toString('utf8').trim();
        if (text) this._emitDiagnostic(text);
      });
    }
    if (child) {
      child.on('error', (error) => {
        if (this.child !== child) return;
        this._handleTransportClose(error);
      });
      child.on('exit', (code, signal) => {
        if (this.child !== child) return;
        const detail = signal ? `signal ${signal}` : `exit code ${code}`;
        this._handleTransportClose(new Error(`ACP agent exited (${detail})`));
      });
    }
  }

  async initialize() {
    if (this.initialized) {
      return {
        protocolVersion: this.protocolVersion,
        agentCapabilities: this.agentCapabilities,
        agentInfo: this.agentInfo,
        authMethods: this.authMethods,
      };
    }
    if (this._initPromise) return this._initPromise;

    this._ensureTransport();
    this._initPromise = (async () => {
      const result = await this.request('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: this.clientCapabilities,
        clientInfo: this.clientInfo,
      });
      if (!result || typeof result !== 'object') {
        throw new Error('ACP initialize returned an empty result');
      }
      if (result.protocolVersion !== undefined && result.protocolVersion !== ACP_PROTOCOL_VERSION) {
        throw new Error(`Unsupported ACP protocolVersion=${result.protocolVersion} (expected ${ACP_PROTOCOL_VERSION})`);
      }
      this.protocolVersion = result.protocolVersion ?? ACP_PROTOCOL_VERSION;
      this.agentCapabilities = result.agentCapabilities || {};
      this.agentInfo = result.agentInfo || null;
      this.authMethods = Array.isArray(result.authMethods) ? result.authMethods : [];
      this.initialized = true;
      return result;
    })().finally(() => {
      this._initPromise = null;
    });

    return this._initPromise;
  }

  async newSession({ cwd = this.cwd, mcpServers = [] } = {}) {
    await this.initialize();
    const result = await this.request('session/new', {
      cwd: cwd || this.cwd,
      mcpServers: Array.isArray(mcpServers) ? mcpServers : [],
    }, {
      onResult: (res) => {
        if (res && typeof res.sessionId === 'string' && res.sessionId) {
          this.sessionId = res.sessionId;
        }
        for (const ev of mapSessionNewResult(res, { agent: this.agent })) {
          this.emit('event', ev);
        }
      },
    });
    return result;
  }

  async loadSession(sessionId, { cwd = this.cwd, mcpServers = [] } = {}) {
    await this.initialize();
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('session/load requires a non-empty sessionId');
    }
    const result = await this.request('session/load', {
      sessionId,
      cwd: cwd || this.cwd,
      mcpServers: Array.isArray(mcpServers) ? mcpServers : [],
    }, {
      onResult: (res) => {
        this.sessionId = (res && typeof res.sessionId === 'string' && res.sessionId) || sessionId;
        for (const ev of mapSessionLoadResult(res, this.sessionId, { agent: this.agent })) {
          this.emit('event', ev);
        }
      },
    });
    return result || { sessionId: this.sessionId };
  }

  async ensureSession({ resume = null, cwd = this.cwd, mcpServers = [] } = {}) {
    await this.initialize();
    if (resume && resume === this.sessionId) {
      return { sessionId: this.sessionId };
    }
    if (resume && this.agentCapabilities?.loadSession) {
      return this.loadSession(resume, { cwd, mcpServers });
    }
    if (this.sessionId && !resume) {
      return { sessionId: this.sessionId };
    }
    return this.newSession({ cwd, mcpServers });
  }

  async prompt(promptInput, {
    sessionId = null,
    resume = null,
    attachments = [],
    cwd = this.cwd,
    mcpServers = [],
    timeoutMs = 0,
  } = {}) {
    await this.initialize();
    if (cwd) this.cwd = cwd;

    let activeSessionId = sessionId;
    if (!activeSessionId) {
      await this.ensureSession({ resume, cwd: this.cwd, mcpServers });
      activeSessionId = this.sessionId;
    } else {
      this.sessionId = activeSessionId;
    }

    const promptBlocks = buildPromptBlocks(promptInput, attachments, {
      capabilities: this.agentCapabilities,
      cwd: this.cwd,
    });

    const active = {
      sessionId: activeSessionId,
      cancelTimer: null,
      cancelled: false,
      settled: false,
    };
    this._activePrompt = active;

    try {
      const result = await this.request(
        'session/prompt',
        { sessionId: activeSessionId, prompt: promptBlocks },
        {
          timeoutMs,
          onResult: (res) => {
            if (active.cancelTimer) {
              clearTimeout(active.cancelTimer);
              active.cancelTimer = null;
            }
            if (!active.settled) {
              active.settled = true;
              if (this._activePrompt === active) this._activePrompt = null;
              this._clearPendingPermissions(false);
              this.emit('event', mapPromptResult(res, { agent: this.agent }));
            }
          },
        },
      );
      return result;
    } catch (error) {
      if (active.cancelTimer) {
        clearTimeout(active.cancelTimer);
        active.cancelTimer = null;
      }
      const wasSettled = active.settled;
      active.settled = true;
      if (this._activePrompt === active) this._activePrompt = null;
      this._clearPendingPermissions(false);
      if (!wasSettled) {
        if (active.cancelled) {
          this.emit('event', { type: 'turn_complete', interrupted: true, stopReason: 'cancelled', agent: this.agent });
          return { stopReason: 'cancelled' };
        }
        this.emit('event', { type: 'error', message: error?.message || String(error), agent: this.agent });
        this.emit('event', { type: 'turn_complete', interrupted: true, agent: this.agent });
      }
      throw error;
    }
  }

  /** Sends ACP `session/cancel` notification and falls back to killing the process if it fails to settle in time. */
  cancel({ sessionId = this.sessionId } = {}) {
    const active = this._activePrompt;
    const targetSession = sessionId || active?.sessionId || this.sessionId;
    if (!targetSession && !active) return false;

    this._clearPendingPermissions(true);

    if (active) active.cancelled = true;
    if (targetSession && this._connected && !this._closed) {
      try {
        this.notify('session/cancel', { sessionId: targetSession });
      } catch { /* transport already gone */ }
    }

    if (active && !active.settled && !active.cancelTimer && this.cancelGraceMs > 0) {
      active.cancelTimer = setTimeout(() => {
        active.cancelTimer = null;
        if (active.settled) return;
        active.settled = true;
        if (this._activePrompt === active) this._activePrompt = null;
        this._emitDiagnostic(`ACP session/cancel grace timeout (${this.cancelGraceMs}ms) expired; terminating agent.`);
        this.emit('event', { type: 'turn_complete', interrupted: true, stopReason: 'cancelled', agent: this.agent });
        if (this.child) {
          this.killTree(this.child);
        } else if (this._stdin && typeof this._stdin.end === 'function') {
          try { this._stdin.end(); } catch { /* ignore */ }
        }
      }, this.cancelGraceMs);
      active.cancelTimer.unref?.();
    }

    return true;
  }

  /** Responds to a pending `session/request_permission` request by `actionId`. */
  respondToPermission(actionId, decision) {
    const key = String(actionId);
    const pending = this._pendingPermissions.get(key);
    if (!pending) return false;
    this._pendingPermissions.delete(key);
    if (!this._connected || this._closed) return false;
    const result = buildPermissionResponse(pending, decision);
    this.respond(pending.rawId, result);
    return true;
  }

  /** Compatibility alias matching `StreamEngine.respondToApproval(actionId, approved, opts)`. */
  respondToApproval(actionId, approved, { always = false, optionId = null, outcome = null } = {}) {
    return this.respondToPermission(actionId, {
      ...(optionId ? { optionId } : {}),
      ...(outcome ? { outcome } : {}),
      ...(optionId || outcome === 'cancelled' ? {} : { approved: Boolean(approved), always: Boolean(always) }),
    });
  }

  writeMessage(message) {
    if (!this._stdin || this._closed || this._stdin.destroyed || this._stdin.writableEnded) {
      throw new Error('ACP transport is not writable');
    }
    this._stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  request(method, params = {}, { timeoutMs = this.requestTimeoutMs, onResult = null } = {}) {
    this._ensureTransport();
    const id = this._nextId++;
    const key = String(id);
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this._pendingRequests.delete(key);
          reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }
      this._pendingRequests.set(key, { resolve, reject, timer, method, onResult });
      try {
        this.writeMessage({ id, method, params });
      } catch (error) {
        if (timer) clearTimeout(timer);
        this._pendingRequests.delete(key);
        reject(error);
      }
    });
  }

  notify(method, params = {}) {
    this._ensureTransport();
    this.writeMessage({ method, params });
  }

  respond(id, result) {
    this.writeMessage({ id, result });
  }

  respondError(id, code, message, data = undefined) {
    this.writeMessage({
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    });
  }

  dispose() {
    if (this._closed) return;
    this._closed = true;
    this._connected = false;
    this._clearPendingPermissions(false);
    if (this._activePrompt?.cancelTimer) {
      clearTimeout(this._activePrompt.cancelTimer);
      this._activePrompt.cancelTimer = null;
    }
    this._activePrompt = null;
    this._rejectAllPending(new Error('ACP client disposed'));

    const child = this.child;
    this.child = null;
    const stdin = this._stdin;
    this._stdin = null;
    this._stdout = null;
    this._stderr = null;

    if (stdin && typeof stdin.end === 'function') {
      try { stdin.end(); } catch { /* ignore */ }
    }
    if (child) {
      this.killTree(child);
    }
  }

  _clearPendingPermissions(sendCancelled) {
    for (const [actionId, pending] of this._pendingPermissions.entries()) {
      this._pendingPermissions.delete(actionId);
      if (sendCancelled && this._connected && !this._closed) {
        try {
          this.respond(pending.rawId, { outcome: { outcome: 'cancelled' } });
        } catch { /* transport gone */ }
      }
      this.emit('event', { type: 'approval_cancelled', actionId, agent: this.agent });
    }
  }

  _handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this._emitDiagnostic(`ACP ignored malformed JSON line: ${line.slice(0, 120)}`);
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null && msg.id !== undefined;
    const hasMethod = typeof msg.method === 'string' && msg.method.length > 0;

    // 1. Response to one of our outgoing requests.
    if (hasId && !hasMethod) {
      const key = String(msg.id);
      const pending = this._pendingRequests.get(key);
      if (!pending) return;
      this._pendingRequests.delete(key);
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || JSON.stringify(msg.error));
        err.code = msg.error.code;
        err.data = msg.error.data;
        pending.reject(err);
      } else {
        if (typeof pending.onResult === 'function') {
          try {
            pending.onResult(msg.result);
          } catch (err) {
            pending.reject(err);
            return;
          }
        }
        pending.resolve(msg.result);
      }
      return;
    }

    // 2. Incoming Agent -> Client request.
    if (hasId && hasMethod) {
      if (msg.method === 'session/request_permission') {
        const { event, pending } = mapPermissionRequest(msg.id, msg.params || {}, {
          agent: this.agent,
          cwd: this.cwd,
        });
        this._pendingPermissions.set(pending.actionId, pending);
        this.emit('event', event);
        return;
      }

      if (this.listenerCount('request') > 0) {
        this.emit('request', msg);
        return;
      }

      this.respondError(
        msg.id,
        ERR_METHOD_NOT_FOUND,
        `Method not implemented: ${msg.method}`,
      );
      return;
    }

    // 3. Incoming Agent -> Client notification.
    if (hasMethod) {
      if (msg.method === 'session/update') {
        const event = mapSessionUpdate(msg.params || {}, {
          agent: this.agent,
          cwd: this.cwd,
        });
        if (event) this.emit('event', event);
        return;
      }
      this.emit('notification', msg);
    }
  }

  _emitDiagnostic(text) {
    this.emit('diagnostic', {
      agent: this.agent,
      text,
      timestamp: new Date().toISOString(),
    });
  }

  _rejectAllPending(error) {
    for (const pending of this._pendingRequests.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this._pendingRequests.clear();
  }

  _handleTransportClose(error) {
    if (this._closed) return;
    this._closed = true;
    this._connected = false;
    this.child = null;
    this._stdin = null;
    this._stdout = null;
    this._stderr = null;
    if (this._activePrompt?.cancelTimer) {
      clearTimeout(this._activePrompt.cancelTimer);
      this._activePrompt.cancelTimer = null;
    }
    this._clearPendingPermissions(false);
    this._rejectAllPending(error || new Error('ACP transport closed'));
    this.emit('close', error || null);
  }
}

module.exports = {
  ACP_PROTOCOL_VERSION,
  DEFAULT_CLIENT_CAPABILITIES,
  DEFAULT_CLIENT_INFO,
  ERR_METHOD_NOT_FOUND,
  AcpClient,
  buildPermissionResponse,
  buildPromptBlocks,
  formatAcpDiff,
  mapPermissionRequest,
  mapPromptResult,
  mapSessionLoadResult,
  mapSessionNewResult,
  mapSessionUpdate,
  relativizePath,
};

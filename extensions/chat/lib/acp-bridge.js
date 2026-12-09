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
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { resolveShim, unixBinDirs } = require('./binary-locator.js');
const { prepareCliEnv } = require('./cli-env.js');
const { NdjsonByteFramer, MAX_FRAME_BYTES } = require('./clankerd-client.js');
const { extractAcpToolDetails } = require('./acp-tools.js');

const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_CANCEL_GRACE_MS = 2000;
const DEFAULT_TERMINAL_OUTPUT_LIMIT = 256 * 1024;
const MAX_TERMINAL_OUTPUT_LIMIT = 4 * 1024 * 1024;
const MAX_RELEASED_TERMINAL_CACHE = 64;

const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_INTERNAL = -32603;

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
  fs: Object.freeze({ readTextFile: true, writeTextFile: true }),
  terminal: true,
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

function rpcError(code, message, data = undefined) {
  const err = new Error(message);
  err.code = code;
  if (data !== undefined) err.data = data;
  return err;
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

function extractMetaToolName(update) {
  if (!update || typeof update !== 'object') return undefined;
  const candidates = [
    update._meta?.claudeCode?.toolName,
    update._meta?.toolName,
    update.rawInput?.tool_name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return undefined;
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
    command: pick(['command', 'cmd', 'script', 'query', 'pattern', 'url']),
    file: pick(['path', 'file_path', 'filePath', 'file', 'target', 'new_path', 'old_path']),
  };
}

function extractRawOutput(rawOutput) {
  if (typeof rawOutput === 'string') return rawOutput;
  if (!rawOutput || typeof rawOutput !== 'object' || Array.isArray(rawOutput)) return '';
  const parts = [];
  if (typeof rawOutput.stdout === 'string' && rawOutput.stdout) parts.push(rawOutput.stdout);
  if (typeof rawOutput.stderr === 'string' && rawOutput.stderr) parts.push(rawOutput.stderr);
  if (parts.length > 0) return parts.join('\n');
  for (const key of ['output', 'text', 'error', 'content', 'message']) {
    if (typeof rawOutput[key] === 'string' && rawOutput[key]) return rawOutput[key];
  }
  return '';
}

function extractToolContent(contentBlocks, { resolveTerminalOutput = null } = {}) {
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
    } else if (block.type === 'terminal' && typeof block.terminalId === 'string' && block.terminalId) {
      const termOut = typeof resolveTerminalOutput === 'function' ? resolveTerminalOutput(block.terminalId) : '';
      if (typeof termOut === 'string' && termOut) {
        texts.push(termOut);
      }
    }
  }
  return {
    output: texts.join('\n'),
    diff: diffs.join('\n'),
    images,
  };
}

function normalizeAvailableModels(models) {
  if (!Array.isArray(models)) return undefined;
  const out = [];
  for (const model of models) {
    if (!model || typeof model !== 'object') continue;
    const modelId = typeof model.modelId === 'string' && model.modelId
      ? model.modelId
      : (typeof model.id === 'string' && model.id ? model.id : null);
    if (!modelId) continue;
    out.push({
      modelId,
      name: typeof model.name === 'string' && model.name ? model.name : modelId,
      ...(typeof model.description === 'string' ? { description: model.description } : {}),
    });
  }
  return out;
}

function firstFiniteNumber(...values) {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && v !== null && v !== undefined && v !== '') return n;
  }
  return undefined;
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

/**
 * Maps an ACP `session/update` notification payload into zero or more Clanker Core events.
 * Single-shot terminal `tool_call` notifications (`status: 'completed' | 'failed'`) emit
 * both `tool_start` and `tool_end` so UI tool cards never get stuck spinning.
 */
function mapSessionUpdateEvents(params, { agent, cwd, resolveTerminalOutput } = {}) {
  const update = params?.update;
  if (!update || typeof update !== 'object') return [];
  const variant = update.sessionUpdate;

  if (variant === 'agent_message_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return [{
        type: 'delta',
        text: content.text,
        ...(agent ? { model: agent, agent } : {}),
      }];
    }
    if (content && content.type === 'image' && typeof content.data === 'string') {
      return [{
        type: 'delta',
        text: '',
        images: [{
          data: content.data,
          ...(typeof content.mimeType === 'string'
            ? { mime: content.mimeType, mediaType: content.mimeType }
            : {}),
        }],
        ...(agent ? { model: agent, agent } : {}),
      }];
    }
    if (content && content.type === 'resource_link' && typeof content.uri === 'string' && content.uri) {
      const label = (typeof content.name === 'string' && content.name)
        || (typeof content.title === 'string' && content.title)
        || content.uri;
      return [{
        type: 'delta',
        text: `[${label}](${content.uri})`,
        resourceLink: {
          uri: content.uri,
          ...(typeof content.name === 'string' && content.name ? { name: content.name } : {}),
          ...(typeof content.mimeType === 'string' && content.mimeType ? { mimeType: content.mimeType } : {}),
        },
        ...(agent ? { model: agent, agent } : {}),
      }];
    }
    return [];
  }

  if (variant === 'agent_thought_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return [{
        type: 'thought',
        text: content.text,
        ...(agent ? { agent } : {}),
      }];
    }
    return [];
  }

  if (variant === 'user_message_chunk') {
    const content = update.content;
    if (content && content.type === 'text' && typeof content.text === 'string') {
      return [{
        type: 'user_message',
        text: content.text,
        ...(agent ? { agent } : {}),
      }];
    }
    return [];
  }

  if (variant === 'tool_call') {
    const toolId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined;
    const kind = TOOL_KINDS.has(update.kind) ? update.kind : undefined;
    const status = TOOL_STATUSES.has(update.status) ? update.status : undefined;
    const title = typeof update.title === 'string' && update.title ? update.title : undefined;
    const locations = normalizeLocations(update.locations);
    const content = Array.isArray(update.content) && update.content.length > 0 ? update.content : undefined;
    const hints = extractRawInputHints(update.rawInput);
    const extracted = extractToolContent(content, { resolveTerminalOutput });
    const rich = (update.rawInput || !extracted.diff) ? extractAcpToolDetails(update, cwd) : null;
    const file = hints.file || (locations?.[0]?.path ? relativizePath(locations[0].path, cwd) : undefined) || rich?.file;
    const command = hints.command || file || rich?.command || title;
    const metaToolName = extractMetaToolName(update);
    const name = metaToolName || kind || title || 'other';
    const diff = extracted.diff || rich?.diff || '';
    const output = extracted.output || extractRawOutput(update.rawOutput) || (rich?.todo?.text || '');
    const images = extracted.images.length > 0 ? extracted.images : (rich?.images || []);

    const startEvent = {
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
      ...(output ? { output } : {}),
      ...(diff ? { diff } : {}),
      ...(agent ? { agent } : {}),
    };

    if (status && TERMINAL_TOOL_STATUSES.has(status)) {
      const endEvent = {
        type: 'tool_end',
        ...(toolId ? { toolId } : {}),
        ...(metaToolName ? { name: metaToolName } : {}),
        ...(title ? { title } : {}),
        ...(kind ? { kind } : {}),
        status,
        error: status === 'failed',
        ...(output ? { output } : {}),
        ...(diff ? { diff } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(locations ? { locations } : {}),
        ...(content ? { content } : {}),
        ...(agent ? { agent } : {}),
      };
      return [startEvent, endEvent];
    }

    return [startEvent];
  }

  if (variant === 'tool_call_update') {
    const toolId = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : '';
    const kind = TOOL_KINDS.has(update.kind) ? update.kind : undefined;
    const status = TOOL_STATUSES.has(update.status) ? update.status : undefined;
    const title = typeof update.title === 'string' && update.title ? update.title : undefined;
    const metaToolName = extractMetaToolName(update);
    const locations = normalizeLocations(update.locations);
    const content = Array.isArray(update.content) && update.content.length > 0 ? update.content : undefined;
    const extracted = extractToolContent(content, { resolveTerminalOutput });
    const rich = (!extracted.diff && (update.rawInput || update.rawOutput)) ? extractAcpToolDetails(update, cwd) : null;
    const diff = extracted.diff || rich?.diff || '';
    const output = extracted.output || extractRawOutput(update.rawOutput);
    const images = extracted.images.length > 0 ? extracted.images : (rich?.images || []);

    if (status && TERMINAL_TOOL_STATUSES.has(status)) {
      return [{
        type: 'tool_end',
        ...(toolId ? { toolId } : {}),
        ...(metaToolName ? { name: metaToolName } : {}),
        ...(title ? { title } : {}),
        ...(kind ? { kind } : {}),
        status,
        error: status === 'failed',
        ...(output ? { output } : {}),
        ...(diff ? { diff } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(locations ? { locations } : {}),
        ...(content ? { content } : {}),
        ...(agent ? { agent } : {}),
      }];
    }

    return [{
      type: 'tool_progress',
      toolId,
      ...(metaToolName ? { name: metaToolName } : {}),
      ...(title ? { title } : {}),
      ...(kind ? { kind } : {}),
      ...(status ? { status } : {}),
      ...(output ? { output } : {}),
      ...(diff ? { diff } : {}),
      ...(locations ? { locations } : {}),
      ...(content ? { content } : {}),
      ...(agent ? { agent } : {}),
    }];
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
    return [{
      type: 'plan',
      entries,
      ...(agent ? { agent } : {}),
    }];
  }

  if (variant === 'current_mode_update') {
    if (typeof update.currentModeId !== 'string' || !update.currentModeId) return [];
    return [{
      type: 'mode_change',
      modeId: update.currentModeId,
      ...(agent ? { agent } : {}),
    }];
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
    return [{
      type: 'available_commands',
      commands,
      ...(agent ? { agent } : {}),
    }];
  }

  if (variant === 'usage_update') {
    const tokens = firstFiniteNumber(update.used, update.tokens, update.contextTokens, update.totalTokens);
    const limit = firstFiniteNumber(update.size, update.limit, update.contextWindow, update.maxTokens);
    const cost = update.cost && typeof update.cost === 'object' ? update.cost : undefined;
    if (tokens === undefined && limit === undefined && !cost) return [];
    return [{
      type: 'usage',
      ...(tokens !== undefined ? { contextTokens: tokens, tokens } : {}),
      ...(limit !== undefined ? { contextWindow: limit, limit } : {}),
      ...(cost ? { cost } : {}),
      ...(agent ? { agent } : {}),
    }];
  }

  if (variant === 'config_option_update') {
    const configOptions = Array.isArray(update.configOptions) ? update.configOptions : [];
    return [{
      type: 'config_options',
      configOptions,
      ...(agent ? { agent } : {}),
    }];
  }

  if (variant === 'session_info_update') {
    const title = typeof update.title === 'string' ? update.title : undefined;
    const updatedAt = typeof update.updatedAt === 'string' ? update.updatedAt : undefined;
    return [{
      type: 'session_info',
      ...(title !== undefined ? { title } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...(agent ? { agent } : {}),
    }];
  }

  return [];
}

/** Maps an ACP `session/update` notification payload into a frozen Clanker Core event (or `null` if non-text/ignored). */
function mapSessionUpdate(params, opts = {}) {
  const events = mapSessionUpdateEvents(params, opts);
  return events.length > 0 ? events[0] : null;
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

function normalizeClientCapabilities(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      fs: {
        readTextFile: DEFAULT_CLIENT_CAPABILITIES.fs.readTextFile,
        writeTextFile: DEFAULT_CLIENT_CAPABILITIES.fs.writeTextFile,
      },
      terminal: DEFAULT_CLIENT_CAPABILITIES.terminal,
    };
  }
  const rawFs = raw.fs && typeof raw.fs === 'object' ? raw.fs : {};
  return {
    fs: {
      readTextFile: rawFs.readTextFile === undefined
        ? DEFAULT_CLIENT_CAPABILITIES.fs.readTextFile
        : Boolean(rawFs.readTextFile),
      writeTextFile: rawFs.writeTextFile === undefined
        ? DEFAULT_CLIENT_CAPABILITIES.fs.writeTextFile
        : Boolean(rawFs.writeTextFile),
    },
    terminal: raw.terminal === undefined ? DEFAULT_CLIENT_CAPABILITIES.terminal : Boolean(raw.terminal),
  };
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

/**
 * Resolves a command binary path using direct path checks, PATH, and standard Unix install directories.
 * @param {string} command
 * @param {Record<string, string> | null} [env]
 * @returns {{ found: boolean, resolvedPath: string | null }}
 */
function resolveCommandPath(command, env = null) {
  const raw = typeof command === 'string' ? command.trim() : '';
  if (!raw) return { found: false, resolvedPath: null };

  const isWin = process.platform === 'win32';
  const checkFile = (filePath) => {
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile()) return false;
      if (!isWin) fs.accessSync(filePath, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (path.isAbsolute(raw) || raw.includes('/') || raw.includes('\\')) {
    const resolved = path.resolve(raw);
    if (checkFile(resolved)) return { found: true, resolvedPath: resolved };
    if (isWin && !/\.(?:exe|cmd|bat|com)$/i.test(resolved)) {
      for (const ext of ['.exe', '.cmd', '.bat']) {
        if (checkFile(resolved + ext)) return { found: true, resolvedPath: resolved + ext };
      }
    }
    return { found: false, resolvedPath: null };
  }

  const effEnv = env ? { ...process.env, ...env } : process.env;
  const pathVal = effEnv.PATH || effEnv.Path || '';
  const dirs = pathVal
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  if (!isWin) {
    for (const extra of unixBinDirs()) {
      if (!dirs.includes(extra)) dirs.push(extra);
    }
    for (const dir of dirs) {
      const candidate = path.join(dir, raw);
      if (checkFile(candidate)) return { found: true, resolvedPath: candidate };
    }
    return { found: false, resolvedPath: null };
  }

  const exts = /\.(?:exe|cmd|bat|com)$/i.test(raw)
    ? ['']
    : (effEnv.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, raw + ext);
      if (checkFile(candidate)) return { found: true, resolvedPath: candidate };
    }
  }
  return { found: false, resolvedPath: null };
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
      workspaceRoots = null,
      env = process.env,
      model = null,
      mode = null,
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
    this.workspaceRoots = Array.isArray(workspaceRoots) && workspaceRoots.length > 0 ? [...workspaceRoots] : null;
    this.env = env || process.env;
    this.model = typeof model === 'string' && model.trim() ? model.trim() : null;
    this.mode = typeof mode === 'string' && mode.trim() ? mode.trim() : null;
    this.clientInfo = { ...DEFAULT_CLIENT_INFO, ...(clientInfo || {}) };
    this.clientCapabilities = normalizeClientCapabilities(clientCapabilities);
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

    this.availableModes = [];
    this.currentModeId = null;
    this.availableModels = [];
    this.currentModelId = null;
    this.configOptions = [];
    this.sessionInfo = null;

    this._nextId = 1;
    this._pendingRequests = new Map(); // String(id) -> { resolve, reject, timer, method }
    this._pendingPermissions = new Map(); // actionId -> { rawId, actionId, sessionId, options }
    this._terminals = new Map(); // terminalId -> TerminalRecord
    this._releasedTerminalOutputs = new Map(); // terminalId -> string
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

  _ingestSessionMeta(res) {
    if (!res || typeof res !== 'object') return;
    if (res.modes && typeof res.modes === 'object') {
      const avail = normalizeAvailableModes(res.modes.availableModes);
      if (avail) this.availableModes = avail;
      if (typeof res.modes.currentModeId === 'string' && res.modes.currentModeId) {
        this.currentModeId = res.modes.currentModeId;
      }
    }
    if (res.models && typeof res.models === 'object') {
      const availModels = normalizeAvailableModels(res.models.availableModels);
      if (availModels) this.availableModels = availModels;
      if (typeof res.models.currentModelId === 'string' && res.models.currentModelId) {
        this.currentModelId = res.models.currentModelId;
      }
    }
    if (Array.isArray(res.configOptions)) {
      this.configOptions = res.configOptions;
    }
  }

  _ingestSessionUpdateMeta(params) {
    const update = params?.update;
    if (!update || typeof update !== 'object') return;
    if (update.sessionUpdate === 'current_mode_update' && typeof update.currentModeId === 'string' && update.currentModeId) {
      this.currentModeId = update.currentModeId;
    } else if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
      this.configOptions = update.configOptions;
    } else if (update.sessionUpdate === 'session_info_update') {
      this.sessionInfo = {
        ...(this.sessionInfo || {}),
        ...(typeof update.title === 'string' ? { title: update.title } : {}),
        ...(typeof update.updatedAt === 'string' ? { updatedAt: update.updatedAt } : {}),
      };
    }
  }

  async setSessionMode(modeId, { sessionId = this.sessionId } = {}) {
    await this.initialize();
    const targetMode = typeof modeId === 'string' ? modeId.trim() : '';
    const targetSession = sessionId || this.sessionId;
    if (!targetMode) throw new Error('session/set_mode requires a non-empty modeId');
    if (!targetSession) throw new Error('session/set_mode requires an active sessionId');
    const result = await this.request('session/set_mode', {
      sessionId: targetSession,
      modeId: targetMode,
    });
    const changed = this.currentModeId !== targetMode;
    this.currentModeId = targetMode;
    if (changed) {
      this.emit('event', {
        type: 'mode_change',
        modeId: targetMode,
        ...(this.availableModes.length > 0 ? { availableModes: this.availableModes } : {}),
        agent: this.agent,
      });
    }
    return result || {};
  }

  async setSessionModel(modelId, { sessionId = this.sessionId } = {}) {
    await this.initialize();
    const targetModel = typeof modelId === 'string' ? modelId.trim() : '';
    const targetSession = sessionId || this.sessionId;
    if (!targetModel) throw new Error('session/set_model requires a non-empty modelId');
    if (!targetSession) throw new Error('session/set_model requires an active sessionId');
    const result = await this.request('session/set_model', {
      sessionId: targetSession,
      modelId: targetModel,
    });
    this.currentModelId = targetModel;
    return result || {};
  }

  async setConfigOption(configId, value, { sessionId = this.sessionId } = {}) {
    await this.initialize();
    const targetConfig = typeof configId === 'string' ? configId.trim() : '';
    const targetSession = sessionId || this.sessionId;
    if (!targetConfig) throw new Error('session/set_config_option requires a non-empty configId');
    if (!targetSession) throw new Error('session/set_config_option requires an active sessionId');
    const result = await this.request('session/set_config_option', {
      sessionId: targetSession,
      configId: targetConfig,
      value,
    });
    if (result && Array.isArray(result.configOptions)) {
      this.configOptions = result.configOptions;
      this.emit('event', {
        type: 'config_options',
        configOptions: this.configOptions,
        agent: this.agent,
      });
    }
    return result || {};
  }

  _resolveTargetMode({ mode = null, planMode = false } = {}) {
    const requested = typeof mode === 'string' && mode.trim() ? mode.trim() : null;
    if (planMode) {
      if (this.availableModes.length > 0) {
        const exact = this.availableModes.find((m) => m.id === 'plan');
        if (exact) return exact.id;
        const fuzzy = this.availableModes.find((m) => /plan/i.test(m.id));
        if (fuzzy) return fuzzy.id;
        return requested;
      }
      return 'plan';
    }
    return requested;
  }

  async _applySessionPreferences({ sessionId = this.sessionId, mode = null, model = null, planMode = false } = {}) {
    if (!sessionId || this._closed || !this._connected) return;
    const targetMode = this._resolveTargetMode({ mode, planMode });
    if (targetMode && targetMode !== this.currentModeId) {
      try {
        await this.setSessionMode(targetMode, { sessionId });
      } catch (err) {
        if (err?.code === ERR_METHOD_NOT_FOUND) {
          this._emitDiagnostic(`ACP agent does not implement session/set_mode (ignored for mode "${targetMode}").`);
        } else {
          this._emitDiagnostic(`ACP session/set_mode("${targetMode}") failed: ${err?.message || err}`);
        }
      }
    }

    const targetModel = typeof model === 'string' && model.trim() ? model.trim() : null;
    if (targetModel && targetModel !== this.currentModelId) {
      try {
        await this.setSessionModel(targetModel, { sessionId });
      } catch (err) {
        if (err?.code === ERR_METHOD_NOT_FOUND) {
          this._emitDiagnostic(`ACP agent does not implement session/set_model (ignored for model "${targetModel}").`);
        } else {
          this._emitDiagnostic(`ACP session/set_model("${targetModel}") failed: ${err?.message || err}`);
        }
      }
    }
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
        this._ingestSessionMeta(res);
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
        this._ingestSessionMeta(res);
        for (const ev of mapSessionLoadResult(res, this.sessionId, { agent: this.agent })) {
          this.emit('event', ev);
        }
      },
    });
    return result || { sessionId: this.sessionId };
  }

  async ensureSession({
    resume = null,
    cwd = this.cwd,
    mcpServers = [],
    mode = this.mode,
    model = this.model,
    planMode = false,
  } = {}) {
    await this.initialize();
    let res;
    if (resume && resume === this.sessionId) {
      res = { sessionId: this.sessionId };
    } else if (resume && this.agentCapabilities?.loadSession) {
      try {
        res = await this.loadSession(resume, { cwd, mcpServers });
      } catch (err) {
        if (this._closed || !this._connected) throw err;
        this._emitDiagnostic(`ACP session/load("${resume}") failed (${err?.message || err}); falling back to session/new.`);
        this.sessionId = null;
        res = await this.newSession({ cwd, mcpServers });
      }
    } else if (this.sessionId && !resume) {
      res = { sessionId: this.sessionId };
    } else {
      res = await this.newSession({ cwd, mcpServers });
    }

    await this._applySessionPreferences({
      sessionId: this.sessionId,
      mode,
      model,
      planMode,
    });
    return res;
  }

  async prompt(promptInput, {
    sessionId = null,
    resume = null,
    attachments = [],
    cwd = this.cwd,
    mcpServers = [],
    timeoutMs = 0,
    mode = this.mode,
    model = this.model,
    planMode = false,
  } = {}) {
    await this.initialize();
    if (cwd) this.cwd = cwd;

    let activeSessionId = sessionId;
    if (!activeSessionId) {
      await this.ensureSession({ resume, cwd: this.cwd, mcpServers, mode, model, planMode });
      activeSessionId = this.sessionId;
    } else {
      this.sessionId = activeSessionId;
      await this._applySessionPreferences({ sessionId: activeSessionId, mode, model, planMode });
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

  getTerminalOutput(terminalId) {
    if (!terminalId || typeof terminalId !== 'string') return '';
    const active = this._terminals.get(terminalId);
    if (active) return readBoundedBufferUtf8(active);
    return this._releasedTerminalOutputs.get(terminalId) || '';
  }

  _cacheReleasedTerminalOutput(terminalId, output) {
    this._releasedTerminalOutputs.set(terminalId, output);
    while (this._releasedTerminalOutputs.size > MAX_RELEASED_TERMINAL_CACHE) {
      const oldest = this._releasedTerminalOutputs.keys().next().value;
      this._releasedTerminalOutputs.delete(oldest);
    }
  }

  _cleanupTerminals() {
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

  _canHandleHostMethod(method) {
    if (method === 'fs/read_text_file') return this.clientCapabilities?.fs?.readTextFile === true;
    if (method === 'fs/write_text_file') return this.clientCapabilities?.fs?.writeTextFile === true;
    if (
      method === 'terminal/create'
      || method === 'terminal/output'
      || method === 'terminal/wait_for_exit'
      || method === 'terminal/kill'
      || method === 'terminal/release'
    ) {
      return this.clientCapabilities?.terminal === true;
    }
    return false;
  }

  async _handleHostRequest(msg) {
    const { id, method, params = {} } = msg;
    const safeRespond = (res) => {
      if (this._closed || !this._connected) return;
      try { this.respond(id, res); } catch { /* transport gone */ }
    };
    const safeError = (err) => {
      if (this._closed || !this._connected) return;
      const code = Number.isInteger(err?.code) ? err.code : ERR_INTERNAL;
      const message = err?.message || String(err);
      try { this.respondError(id, code, message, err?.data); } catch { /* transport gone */ }
    };

    try {
      const workspaceOpts = { cwd: this.cwd, workspaceRoots: this.workspaceRoots };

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
        safeRespond({ content });
        return;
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
        safeRespond({});
        return;
      }

      if (method === 'terminal/create') {
        const cmd = typeof params?.command === 'string' ? params.command.trim() : '';
        if (!cmd) throw rpcError(ERR_INVALID_PARAMS, 'terminal/create requires a non-empty command');
        const rawArgs = Array.isArray(params?.args) ? params.args.map((a) => String(a)) : [];
        const termCwd = params?.cwd
          ? resolveWorkspacePath(params.cwd, { ...workspaceOpts, forWrite: false })
          : this.cwd;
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

        safeRespond({ terminalId });
        return;
      }

      if (method === 'terminal/output') {
        const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
        const record = this._terminals.get(terminalId);
        if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
        safeRespond({
          output: readBoundedBufferUtf8(record),
          truncated: record.truncated,
          ...(record.exited ? { exitStatus: { exitCode: record.exitCode, signal: record.signal } } : {}),
        });
        return;
      }

      if (method === 'terminal/wait_for_exit') {
        const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
        const record = this._terminals.get(terminalId);
        if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
        const status = await record.exitPromise;
        safeRespond({ exitCode: status.exitCode, signal: status.signal });
        return;
      }

      if (method === 'terminal/kill') {
        const terminalId = typeof params?.terminalId === 'string' ? params.terminalId : '';
        const record = this._terminals.get(terminalId);
        if (!record) throw rpcError(ERR_INVALID_PARAMS, `Unknown terminalId: ${terminalId}`);
        if (!record.exited && record.child) {
          this.killTree(record.child);
        }
        safeRespond({});
        return;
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
        safeRespond({});
        return;
      }

      safeError(rpcError(ERR_METHOD_NOT_FOUND, `Method not implemented: ${method}`));
    } catch (err) {
      safeError(err);
    }
  }

  dispose() {
    if (this._closed) return;
    this._closed = true;
    this._connected = false;
    this._clearPendingPermissions(false);
    this._cleanupTerminals();
    if (this._activePrompt?.cancelTimer) {
      clearTimeout(this._activePrompt.cancelTimer);
      this._activePrompt.cancelTimer = null;
    }
    this._activePrompt = null;
    this._rejectAllPending(new Error('ACP client disposed'));

    const child = this.child;
    this.child = null;
    const stdin = this._stdin;
    const stdout = this._stdout;
    const stderr = this._stderr;
    this._stdin = null;
    this._stdout = null;
    this._stderr = null;

    if (stdin && typeof stdin.end === 'function') {
      try { stdin.end(); } catch { /* ignore */ }
    }
    if (stdout && typeof stdout.destroy === 'function') {
      try { stdout.destroy(); } catch { /* ignore */ }
    }
    if (stderr && typeof stderr.destroy === 'function') {
      try { stderr.destroy(); } catch { /* ignore */ }
    }
    if (child) {
      this.killTree(child);
      try { child.unref?.(); } catch { /* ignore */ }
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

      if (this._canHandleHostMethod(msg.method)) {
        void this._handleHostRequest(msg);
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
        const params = msg.params || {};
        this._ingestSessionUpdateMeta(params);
        const events = mapSessionUpdateEvents(params, {
          agent: this.agent,
          cwd: this.cwd,
          resolveTerminalOutput: (terminalId) => this.getTerminalOutput(terminalId),
        });
        for (const event of events) {
          this.emit('event', event);
        }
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
    this._cleanupTerminals();
    this._rejectAllPending(error || new Error('ACP transport closed'));
    this.emit('close', error || null);
  }
}

/**
 * Live-probes an ACP v1 stdio agent by resolving its binary on PATH, spawning a short-lived
 * `AcpClient`, running `initialize()`, capturing agent capabilities & latency, and disposing cleanly.
 */
async function probeAcpAgent({
  id = 'acp-probe',
  command,
  args = [],
  env = null,
  cwd = process.cwd(),
  timeoutMs = 8000,
  clientCapabilities = DEFAULT_CLIENT_CAPABILITIES,
} = {}) {
  const startedAt = Date.now();
  const { found, resolvedPath } = resolveCommandPath(command, env);
  if (!found) {
    return {
      ok: false,
      commandFound: false,
      resolvedPath: null,
      protocolVersion: null,
      agentInfo: null,
      agentCapabilities: null,
      authMethods: [],
      latencyMs: Date.now() - startedAt,
      error: `Command not found: ${command || '(empty)'}`,
    };
  }

  const client = new AcpClient({
    agent: id || 'acp-probe',
    command: resolvedPath || command,
    args: Array.isArray(args) ? args : [],
    env: env && typeof env === 'object' ? { ...process.env, ...env } : process.env,
    cwd: cwd || process.cwd(),
    requestTimeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 8000,
    clientCapabilities,
  });

  try {
    await client.initialize();
    return {
      ok: true,
      commandFound: true,
      resolvedPath,
      protocolVersion: client.protocolVersion,
      agentInfo: client.agentInfo,
      agentCapabilities: client.agentCapabilities,
      authMethods: client.authMethods,
      latencyMs: Date.now() - startedAt,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      commandFound: true,
      resolvedPath,
      protocolVersion: client.protocolVersion,
      agentInfo: client.agentInfo,
      agentCapabilities: client.agentCapabilities,
      authMethods: client.authMethods || [],
      latencyMs: Date.now() - startedAt,
      error: err?.message || String(err),
    };
  } finally {
    client.dispose();
  }
}

module.exports = {
  ACP_PROTOCOL_VERSION,
  DEFAULT_CLIENT_CAPABILITIES,
  DEFAULT_CLIENT_INFO,
  ERR_INTERNAL,
  ERR_INVALID_PARAMS,
  ERR_METHOD_NOT_FOUND,
  AcpClient,
  buildPermissionResponse,
  buildPromptBlocks,
  extractRawOutput,
  formatAcpDiff,
  mapPermissionRequest,
  mapPromptResult,
  mapSessionLoadResult,
  mapSessionNewResult,
  mapSessionUpdate,
  mapSessionUpdateEvents,
  probeAcpAgent,
  relativizePath,
  resolveCommandPath,
  resolveWorkspacePath,
};

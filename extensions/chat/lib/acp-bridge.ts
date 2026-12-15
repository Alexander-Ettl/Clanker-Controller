'use strict';

// ACP v1 JSON-RPC 2.0 client adapter for Clanker Controller.
// Implements the full wire mapping documented in `rust/protocol/ACP-MAPPING.md` onto the
// frozen Clanker Core v1 event schema (`rust/protocol/schema/events.schema.json`):
//   - Client -> Agent: `initialize`, `session/new`, `session/load`, `session/prompt`, `session/cancel`
//   - Agent -> Client: `session/update` (`agent_message_chunk`, `agent_thought_chunk`,
//     `user_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `current_mode_update`,
//     `available_commands_update`) and `session/request_permission`.

const { EventEmitter } = require('node:events') as typeof import('node:events');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { pathToFileURL } = require('node:url') as typeof import('node:url');

import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

interface NdjsonByteFramerLike {
  push(buf: Buffer | string | Uint8Array, onLine: (line: string) => void, onError?: (err: Error) => void): void;
}

interface SpawnSpec {
  command: string;
  args: string[];
  shell: boolean;
}

interface AcpImageBlock {
  data: string;
  mime?: string;
  mediaType?: string;
}

interface AcpToolDetails {
  file?: string;
  command?: string;
  diff?: string;
  todo?: { text?: string };
  images?: AcpImageBlock[];
}

interface AcpHostCapabilitiesInstance {
  _terminals: Map<string, unknown>;
  _releasedTerminalOutputs: Map<string, string>;
  getTerminalOutput(terminalId: string): string;
  cleanupTerminals(): void;
  handleRequest(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

interface AcpHostCapabilitiesConstructor {
  new (options?: {
    getCwd?: () => string;
    getWorkspaceRoots?: () => string[] | null;
    getEnv?: () => NodeJS.ProcessEnv;
    spawnImpl?: typeof spawn;
    killTree?: (child: ChildProcess) => void;
  }): AcpHostCapabilitiesInstance;
  canHandleMethod(method: string, clientCapabilities: AcpClientCapabilities): boolean;
}

const { unixBinDirs } = require('./binary-locator.js') as {
  unixBinDirs: () => string[];
};
const { prepareCliEnv } = require('./cli-env.js') as {
  prepareCliEnv: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
};
const { NdjsonByteFramer, MAX_FRAME_BYTES } = require('./clankerd-client.ts') as {
  NdjsonByteFramer: new (maxBytes?: number) => NdjsonByteFramerLike;
  MAX_FRAME_BYTES: number;
};
const { extractAcpToolDetails } = require('./acp-tools.js') as {
  extractAcpToolDetails: (update: Record<string, unknown>, cwd?: string) => AcpToolDetails | null;
};
const {
  AcpHostCapabilities,
  ERR_INTERNAL,
  ERR_INVALID_PARAMS,
  ERR_METHOD_NOT_FOUND,
  killChildTree,
  resolveSpawnSpec,
  resolveWorkspacePath,
} = require('./acp-host-capabilities.js') as {
  AcpHostCapabilities: AcpHostCapabilitiesConstructor;
  ERR_INTERNAL: number;
  ERR_INVALID_PARAMS: number;
  ERR_METHOD_NOT_FOUND: number;
  killChildTree: (child: ChildProcess) => void;
  resolveSpawnSpec: (command: string, args?: string[]) => SpawnSpec;
  resolveWorkspacePath: (targetPath: unknown, opts?: { cwd?: string; workspaceRoots?: string[] | null; forWrite?: boolean }) => string;
};

interface AcpClientCapabilities {
  fs: {
    readTextFile: boolean;
    writeTextFile: boolean;
  };
  terminal: boolean;
}

interface AcpClientInfo {
  name: string;
  title?: string;
  version: string;
  [key: string]: unknown;
}

interface AcpLocation {
  path: string;
  line?: number;
}

interface AcpModeInfo {
  id: string;
  name: string;
  description?: string;
}

interface AcpModelInfo {
  modelId: string;
  name: string;
  description?: string;
}

interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

interface PendingPermission {
  rawId: string | number;
  actionId: string;
  sessionId: string | null;
  options: AcpPermissionOption[];
}

interface PermissionDecision {
  outcome?: string;
  optionId?: string;
  approved?: boolean;
  always?: boolean;
}

type PermissionOutcome =
  | { outcome: { outcome: 'cancelled' } }
  | { outcome: { outcome: 'selected'; optionId: string } };

interface AcpCoreEvent {
  type: string;
  [key: string]: unknown;
}

interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: {
    image?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface AcpInitializeResult {
  protocolVersion?: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: Record<string, unknown> | null;
  authMethods?: unknown[];
  [key: string]: unknown;
}

interface AcpSessionResult {
  sessionId?: string;
  modes?: {
    currentModeId?: string;
    availableModes?: unknown[];
  };
  models?: {
    currentModelId?: string;
    availableModels?: unknown[];
  };
  configOptions?: unknown[];
  [key: string]: unknown;
}

interface AcpPromptResult {
  stopReason?: string;
  [key: string]: unknown;
}

interface AcpSessionInfo {
  title?: string;
  updatedAt?: string;
}

interface PendingRpcRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
  method: string;
  onResult: ((result: unknown) => void) | null;
}

interface ActivePromptState {
  sessionId: string | null;
  cancelTimer: ReturnType<typeof setTimeout> | null;
  cancelled: boolean;
  settled: boolean;
}

interface RpcErrorObject extends Error {
  code?: number | string;
  data?: unknown;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

interface AcpClientOptions {
  agent?: string;
  command?: string | null;
  args?: string[];
  cwd?: string;
  workspaceRoots?: string[] | null;
  env?: NodeJS.ProcessEnv;
  model?: string | null;
  mode?: string | null;
  clientInfo?: Partial<AcpClientInfo> | null;
  clientCapabilities?: {
    fs?: { readTextFile?: boolean; writeTextFile?: boolean };
    terminal?: boolean;
  } | null;
  requestTimeoutMs?: number;
  cancelGraceMs?: number;
  maxFrameBytes?: number;
  spawnImpl?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  killTree?: (child: ChildProcess) => void;
  stdin?: Writable | null;
  stdout?: Readable | null;
  stderr?: Readable | null;
}

interface ProbeAcpAgentOptions {
  id?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string | undefined> | null;
  cwd?: string;
  timeoutMs?: number;
  clientCapabilities?: AcpClientOptions['clientCapabilities'];
}

interface ProbeAcpAgentResult {
  ok: boolean;
  commandFound: boolean;
  resolvedPath: string | null;
  protocolVersion: number | null;
  agentInfo: Record<string, unknown> | null;
  agentCapabilities: AcpAgentCapabilities | null;
  authMethods: unknown[];
  latencyMs: number;
  error: string | null;
}

const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_CANCEL_GRACE_MS = 2000;

const TOOL_KINDS = new Set<string>([
  'read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other',
]);
const TOOL_STATUSES = new Set<string>(['pending', 'in_progress', 'completed', 'failed']);
const TERMINAL_TOOL_STATUSES = new Set<string>(['completed', 'failed']);
const APPROVAL_OPTION_KINDS = new Set<string>(['allow_once', 'allow_always', 'reject_once', 'reject_always']);
const STOP_REASONS = new Set<string>(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled']);

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
});

const DEFAULT_CLIENT_CAPABILITIES: Readonly<AcpClientCapabilities> = Object.freeze({
  fs: Object.freeze({ readTextFile: true, writeTextFile: true }),
  terminal: true,
});

const DEFAULT_CLIENT_INFO: Readonly<AcpClientInfo> = Object.freeze({
  name: 'clanker-controller',
  title: 'Clanker Controller',
  version: '0.5.0',
});

function getErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return String(err);
}

function getErrorCode(err: unknown): unknown {
  return err && typeof err === 'object' && 'code' in err ? (err as { code?: unknown }).code : undefined;
}

function getErrorData(err: unknown): unknown {
  return err && typeof err === 'object' && 'data' in err ? (err as { data?: unknown }).data : undefined;
}

/** Relativizes `targetPath` against `cwd` when inside `cwd` (works for POSIX paths on Windows too). */
function relativizePath(targetPath: unknown, cwd?: unknown): string | undefined {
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

function splitDiffLines(text: unknown): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.length === 0 ? [] : trimmed.split('\n');
}

/** Formats an ACP `{ type: "diff", oldText, newText }` block into a compact `-`/`+` diff string. */
function formatAcpDiff(oldText: unknown, newText: unknown): string {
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

  const out: string[] = [];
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

function normalizeLocations(rawLocations: unknown): AcpLocation[] | undefined {
  if (!Array.isArray(rawLocations) || rawLocations.length === 0) return undefined;
  const normalized: AcpLocation[] = [];
  for (const loc of rawLocations) {
    if (!loc || typeof loc !== 'object') continue;
    const rec = loc as Record<string, unknown>;
    if (typeof rec.path !== 'string' || !rec.path) continue;
    const entry: AcpLocation = { path: rec.path };
    if (Number.isInteger(rec.line) && (rec.line as number) >= 1) entry.line = rec.line as number;
    normalized.push(entry);
  }
  return normalized.length > 0 ? normalized : undefined;
}

function extractMetaToolName(update: Record<string, unknown> | null | undefined): string | undefined {
  if (!update || typeof update !== 'object') return undefined;
  const meta = update._meta && typeof update._meta === 'object' ? (update._meta as Record<string, unknown>) : undefined;
  const claudeCode = meta?.claudeCode && typeof meta.claudeCode === 'object' ? (meta.claudeCode as Record<string, unknown>) : undefined;
  const rawInput = update.rawInput && typeof update.rawInput === 'object' ? (update.rawInput as Record<string, unknown>) : undefined;
  const candidates = [
    claudeCode?.toolName,
    meta?.toolName,
    rawInput?.tool_name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return undefined;
}

function extractRawInputHints(rawInput: unknown): { command: string | undefined; file: string | undefined } {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return { command: undefined, file: undefined };
  }
  const obj = rawInput as Record<string, unknown>;
  const pick = (keys: string[]): string | undefined => {
    for (const k of keys) {
      const val = obj[k];
      if (typeof val === 'string' && val.trim()) return val;
    }
    return undefined;
  };
  return {
    command: pick(['command', 'cmd', 'script', 'query', 'pattern', 'url']),
    file: pick(['path', 'file_path', 'filePath', 'file', 'target', 'new_path', 'old_path']),
  };
}

function extractRawOutput(rawOutput: unknown): string {
  if (typeof rawOutput === 'string') return rawOutput;
  if (!rawOutput || typeof rawOutput !== 'object' || Array.isArray(rawOutput)) return '';
  const obj = rawOutput as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof obj.stdout === 'string' && obj.stdout) parts.push(obj.stdout);
  if (typeof obj.stderr === 'string' && obj.stderr) parts.push(obj.stderr);
  if (parts.length > 0) return parts.join('\n');
  for (const key of ['output', 'text', 'error', 'content', 'message']) {
    const val = obj[key];
    if (typeof val === 'string' && val) return val;
  }
  return '';
}

function extractToolContent(
  contentBlocks: unknown,
  { resolveTerminalOutput = null }: { resolveTerminalOutput?: ((terminalId: string) => string) | null } = {},
): { output: string; diff: string; images: AcpImageBlock[] } {
  const texts: string[] = [];
  const diffs: string[] = [];
  const images: AcpImageBlock[] = [];
  if (!Array.isArray(contentBlocks)) return { output: '', diff: '', images: [] };

  for (const rawBlock of contentBlocks) {
    if (!rawBlock || typeof rawBlock !== 'object') continue;
    const block = rawBlock as Record<string, unknown>;
    if (block.type === 'content' && block.content && typeof block.content === 'object') {
      const inner = block.content as Record<string, unknown>;
      if (inner.type === 'text' && typeof inner.text === 'string') {
        texts.push(inner.text);
      } else if (inner.type === 'image' && typeof inner.data === 'string') {
        images.push({
          data: inner.data,
          ...(typeof inner.mimeType === 'string'
            ? { mime: inner.mimeType, mediaType: inner.mimeType }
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

function normalizeAvailableModels(models: unknown): AcpModelInfo[] | undefined {
  if (!Array.isArray(models)) return undefined;
  const out: AcpModelInfo[] = [];
  for (const rawModel of models) {
    if (!rawModel || typeof rawModel !== 'object') continue;
    const model = rawModel as Record<string, unknown>;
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

function firstFiniteNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && v !== null && v !== undefined && v !== '') return n;
  }
  return undefined;
}

function normalizeAvailableModes(modes: unknown): AcpModeInfo[] | undefined {
  if (!Array.isArray(modes)) return undefined;
  const out: AcpModeInfo[] = [];
  for (const rawMode of modes) {
    if (!rawMode || typeof rawMode !== 'object') continue;
    const mode = rawMode as Record<string, unknown>;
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
function mapSessionNewResult(result: AcpSessionResult | null | undefined, { agent }: { agent?: string } = {}): AcpCoreEvent[] {
  const events: AcpCoreEvent[] = [];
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
function mapSessionLoadResult(
  result: AcpSessionResult | null | undefined,
  sessionId: string,
  { agent }: { agent?: string } = {},
): AcpCoreEvent[] {
  const effectiveId = (result && typeof result.sessionId === 'string' && result.sessionId) || sessionId;
  return mapSessionNewResult(
    { ...(result && typeof result === 'object' ? result : {}), sessionId: effectiveId },
    { agent },
  );
}

/** Maps a `session/prompt` response into a frozen `turn_complete` event. */
function mapPromptResult(result: AcpPromptResult | null | undefined, { agent }: { agent?: string } = {}): AcpCoreEvent {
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
function mapSessionUpdateEvents(
  params: Record<string, unknown> | null | undefined,
  {
    agent,
    cwd,
    resolveTerminalOutput,
  }: {
    agent?: string;
    cwd?: string;
    resolveTerminalOutput?: ((terminalId: string) => string) | null;
  } = {},
): AcpCoreEvent[] {
  const rawUpdate = params?.update;
  if (!rawUpdate || typeof rawUpdate !== 'object') return [];
  const update = rawUpdate as Record<string, unknown>;
  const variant = update.sessionUpdate;

  if (variant === 'agent_message_chunk') {
    const content = update.content && typeof update.content === 'object' ? (update.content as Record<string, unknown>) : null;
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
    const content = update.content && typeof update.content === 'object' ? (update.content as Record<string, unknown>) : null;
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
    const content = update.content && typeof update.content === 'object' ? (update.content as Record<string, unknown>) : null;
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
    const kind = typeof update.kind === 'string' && TOOL_KINDS.has(update.kind) ? update.kind : undefined;
    const status = typeof update.status === 'string' && TOOL_STATUSES.has(update.status) ? update.status : undefined;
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

    const startEvent: AcpCoreEvent = {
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
      const endEvent: AcpCoreEvent = {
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
    const kind = typeof update.kind === 'string' && TOOL_KINDS.has(update.kind) ? update.kind : undefined;
    const status = typeof update.status === 'string' && TOOL_STATUSES.has(update.status) ? update.status : undefined;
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
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && typeof (e as Record<string, unknown>).content === 'string' && typeof (e as Record<string, unknown>).status === 'string'))
        .map((e) => ({
          content: e.content as string,
          ...(typeof e.priority === 'string' ? { priority: e.priority } : {}),
          status: e.status as string,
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
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string' && (c as Record<string, unknown>).name))
        .map((c) => ({
          name: c.name as string,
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
function mapSessionUpdate(
  params: Record<string, unknown> | null | undefined,
  opts: {
    agent?: string;
    cwd?: string;
    resolveTerminalOutput?: ((terminalId: string) => string) | null;
  } = {},
): AcpCoreEvent | null {
  const events = mapSessionUpdateEvents(params, opts);
  return events.length > 0 ? events[0] : null;
}

/** Maps an incoming ACP `session/request_permission` JSON-RPC request into an `approval_required` event + pending record. */
function mapPermissionRequest(
  id: string | number,
  params: Record<string, unknown> | null | undefined,
  { agent, cwd }: { agent?: string; cwd?: string } = {},
): { event: AcpCoreEvent; pending: PendingPermission } {
  const actionId = String(id);
  const toolCall = params?.toolCall && typeof params.toolCall === 'object'
    ? (params.toolCall as Record<string, unknown>)
    : {};
  const kind = typeof toolCall.kind === 'string' && TOOL_KINDS.has(toolCall.kind) ? toolCall.kind : undefined;
  const toolId = typeof toolCall.toolCallId === 'string' && toolCall.toolCallId ? toolCall.toolCallId : undefined;
  const description = typeof toolCall.title === 'string' && toolCall.title ? toolCall.title : undefined;
  const locations = normalizeLocations(toolCall.locations);
  const hints = extractRawInputHints(toolCall.rawInput);
  const file = hints.file || (locations?.[0]?.path ? relativizePath(locations[0].path, cwd) : undefined);
  const command = hints.command;
  const tool = kind || description || 'other';

  const options: AcpPermissionOption[] = Array.isArray(params?.options)
    ? params.options
      .filter((o): o is Record<string, unknown> => Boolean(
        o && typeof o === 'object'
        && typeof (o as Record<string, unknown>).optionId === 'string'
        && (o as Record<string, unknown>).optionId
        && typeof (o as Record<string, unknown>).name === 'string'
        && typeof (o as Record<string, unknown>).kind === 'string'
        && APPROVAL_OPTION_KINDS.has((o as Record<string, unknown>).kind as string),
      ))
      .map((o) => ({ optionId: o.optionId as string, name: o.name as string, kind: o.kind as string }))
    : [];

  const canAlwaysAllow = options.some((o) => o.kind === 'allow_always');

  const event: AcpCoreEvent = {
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
      sessionId: typeof params?.sessionId === 'string' ? params.sessionId : null,
      options,
    },
  };
}

/** Builds an ACP `session/request_permission` result payload from ACP (`optionId`/`outcome`) or legacy (`approved`/`always`) inputs. */
function buildPermissionResponse(pending: Pick<PendingPermission, 'options'> | null | undefined, decision: PermissionDecision = {}): PermissionOutcome {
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
function buildPromptBlocks(
  prompt: unknown,
  attachments: unknown[] = [],
  {
    capabilities = null,
    cwd = null,
  }: {
    capabilities?: AcpAgentCapabilities | null;
    cwd?: string | null;
  } = {},
): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  if (Array.isArray(prompt)) {
    for (const block of prompt) {
      if (block && typeof block === 'object' && typeof (block as Record<string, unknown>).type === 'string') {
        blocks.push(block as Record<string, unknown>);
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
    if (typeof att === 'object' && typeof (att as Record<string, unknown>).type === 'string') {
      blocks.push(att as Record<string, unknown>);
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

function normalizeClientCapabilities(raw: AcpClientOptions['clientCapabilities']): AcpClientCapabilities {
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

/**
 * Resolves a command binary path using direct path checks, PATH, and standard Unix install directories.
 */
function resolveCommandPath(
  command: unknown,
  env: Record<string, string | undefined> | null = null,
): { found: boolean; resolvedPath: string | null } {
  const raw = typeof command === 'string' ? command.trim() : '';
  if (!raw) return { found: false, resolvedPath: null };

  const isWin = process.platform === 'win32';
  const checkFile = (filePath: string): boolean => {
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

  const effEnv: NodeJS.ProcessEnv = env ? { ...process.env, ...env } : process.env;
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
  agent: string;
  command: string | null;
  args: string[];
  cwd: string;
  workspaceRoots: string[] | null;
  env: NodeJS.ProcessEnv;
  model: string | null;
  mode: string | null;
  clientInfo: AcpClientInfo;
  clientCapabilities: AcpClientCapabilities;
  requestTimeoutMs: number;
  cancelGraceMs: number;
  maxFrameBytes: number;
  spawn: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  killTree: (child: ChildProcess) => void;

  _injectedStdin: Writable | null;
  _injectedStdout: Readable | null;
  _injectedStderr: Readable | null;

  child: ChildProcess | null;
  _stdin: Writable | null;
  _stdout: Readable | null;
  _stderr: Readable | null;

  initialized: boolean;
  agentCapabilities: AcpAgentCapabilities | null;
  agentInfo: Record<string, unknown> | null;
  authMethods: unknown[];
  protocolVersion: number | null;
  sessionId: string | null;

  availableModes: AcpModeInfo[];
  currentModeId: string | null;
  availableModels: AcpModelInfo[];
  currentModelId: string | null;
  configOptions: unknown[];
  sessionInfo: AcpSessionInfo | null;

  _nextId: number;
  _pendingRequests: Map<string, PendingRpcRequest>;
  _pendingPermissions: Map<string, PendingPermission>;
  _hostCapabilities: AcpHostCapabilitiesInstance;
  _terminals: Map<string, unknown>;
  _releasedTerminalOutputs: Map<string, string>;
  _activePrompt: ActivePromptState | null;
  _framer: NdjsonByteFramerLike;
  _connected: boolean;
  _closed: boolean;
  _initPromise: Promise<AcpInitializeResult> | null;

  constructor(options: AcpClientOptions = {}) {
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
    this._hostCapabilities = new AcpHostCapabilities({
      getCwd: () => this.cwd,
      getWorkspaceRoots: () => this.workspaceRoots,
      getEnv: () => this.env,
      spawnImpl: this.spawn as typeof spawn,
      killTree: this.killTree,
    });
    this._terminals = this._hostCapabilities._terminals;
    this._releasedTerminalOutputs = this._hostCapabilities._releasedTerminalOutputs;
    this._activePrompt = null; // { id, sessionId, cancelTimer, cancelled, settled }
    this._framer = new NdjsonByteFramer(this.maxFrameBytes);
    this._connected = false;
    this._closed = false;
    this._initPromise = null;
  }

  get pid(): number | null {
    return this.child?.pid || null;
  }

  get hasActiveTurn(): boolean {
    return Boolean(this._activePrompt && !this._activePrompt.settled);
  }

  _ensureTransport(): void {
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
    this._attachStreams(child.stdin!, child.stdout!, child.stderr, child);
  }

  _attachStreams(stdin: Writable, stdout: Readable, stderr: Readable | null, child: ChildProcess | null): void {
    stdin.on('error', (error: Error) => {
      if (this._stdin !== stdin) return;
      this._handleTransportClose(error);
    });
    stdout.on('data', (chunk: Buffer | string) => {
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
      stderr.on('data', (chunk: Buffer | string) => {
        if (this._stderr !== stderr) return;
        const text = chunk.toString('utf8').trim();
        if (text) this._emitDiagnostic(text);
      });
    }
    if (child) {
      child.on('error', (error: Error) => {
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

  async initialize(): Promise<AcpInitializeResult> {
    if (this.initialized) {
      return {
        protocolVersion: this.protocolVersion ?? undefined,
        agentCapabilities: this.agentCapabilities ?? undefined,
        agentInfo: this.agentInfo,
        authMethods: this.authMethods,
      };
    }
    if (this._initPromise) return this._initPromise;

    this._ensureTransport();
    this._initPromise = (async () => {
      const result = await this.request<AcpInitializeResult>('initialize', {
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

  _ingestSessionMeta(res: AcpSessionResult | null | undefined): void {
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

  _ingestSessionUpdateMeta(params: Record<string, unknown> | null | undefined): void {
    const rawUpdate = params?.update;
    if (!rawUpdate || typeof rawUpdate !== 'object') return;
    const update = rawUpdate as Record<string, unknown>;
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

  async setSessionMode(modeId: unknown, { sessionId = this.sessionId }: { sessionId?: string | null } = {}): Promise<Record<string, unknown>> {
    await this.initialize();
    const targetMode = typeof modeId === 'string' ? modeId.trim() : '';
    const targetSession = sessionId || this.sessionId;
    if (!targetMode) throw new Error('session/set_mode requires a non-empty modeId');
    if (!targetSession) throw new Error('session/set_mode requires an active sessionId');
    const result = await this.request<Record<string, unknown>>('session/set_mode', {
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

  async setSessionModel(modelId: unknown, { sessionId = this.sessionId }: { sessionId?: string | null } = {}): Promise<Record<string, unknown>> {
    await this.initialize();
    const targetModel = typeof modelId === 'string' ? modelId.trim() : '';
    const targetSession = sessionId || this.sessionId;
    if (!targetModel) throw new Error('session/set_model requires a non-empty modelId');
    if (!targetSession) throw new Error('session/set_model requires an active sessionId');
    const result = await this.request<Record<string, unknown>>('session/set_model', {
      sessionId: targetSession,
      modelId: targetModel,
    });
    this.currentModelId = targetModel;
    return result || {};
  }

  async setConfigOption(
    configId: unknown,
    value: unknown,
    { sessionId = this.sessionId }: { sessionId?: string | null } = {},
  ): Promise<Record<string, unknown>> {
    await this.initialize();
    const targetConfig = typeof configId === 'string' ? configId.trim() : '';
    const targetSession = sessionId || this.sessionId;
    if (!targetConfig) throw new Error('session/set_config_option requires a non-empty configId');
    if (!targetSession) throw new Error('session/set_config_option requires an active sessionId');
    const result = await this.request<Record<string, unknown>>('session/set_config_option', {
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

  _resolveTargetMode({ mode = null, planMode = false }: { mode?: string | null; planMode?: boolean } = {}): string | null {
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

  async _applySessionPreferences({
    sessionId = this.sessionId,
    mode = null,
    model = null,
    planMode = false,
  }: {
    sessionId?: string | null;
    mode?: string | null;
    model?: string | null;
    planMode?: boolean;
  } = {}): Promise<void> {
    if (!sessionId || this._closed || !this._connected) return;
    const targetMode = this._resolveTargetMode({ mode, planMode });
    if (targetMode && targetMode !== this.currentModeId) {
      try {
        await this.setSessionMode(targetMode, { sessionId });
      } catch (err) {
        if (getErrorCode(err) === ERR_METHOD_NOT_FOUND) {
          this._emitDiagnostic(`ACP agent does not implement session/set_mode (ignored for mode "${targetMode}").`);
        } else {
          this._emitDiagnostic(`ACP session/set_mode("${targetMode}") failed: ${getErrorMessage(err)}`);
        }
      }
    }

    const targetModel = typeof model === 'string' && model.trim() ? model.trim() : null;
    if (targetModel && targetModel !== this.currentModelId) {
      try {
        await this.setSessionModel(targetModel, { sessionId });
      } catch (err) {
        if (getErrorCode(err) === ERR_METHOD_NOT_FOUND) {
          this._emitDiagnostic(`ACP agent does not implement session/set_model (ignored for model "${targetModel}").`);
        } else {
          this._emitDiagnostic(`ACP session/set_model("${targetModel}") failed: ${getErrorMessage(err)}`);
        }
      }
    }
  }

  async newSession({ cwd = this.cwd, mcpServers = [] }: { cwd?: string; mcpServers?: unknown[] } = {}): Promise<AcpSessionResult> {
    await this.initialize();
    const result = await this.request<AcpSessionResult>('session/new', {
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

  async loadSession(
    sessionId: string,
    { cwd = this.cwd, mcpServers = [] }: { cwd?: string; mcpServers?: unknown[] } = {},
  ): Promise<AcpSessionResult> {
    await this.initialize();
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('session/load requires a non-empty sessionId');
    }
    const result = await this.request<AcpSessionResult>('session/load', {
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
    return result || { sessionId: this.sessionId ?? undefined };
  }

  async ensureSession({
    resume = null,
    cwd = this.cwd,
    mcpServers = [],
    mode = this.mode,
    model = this.model,
    planMode = false,
  }: {
    resume?: string | null;
    cwd?: string;
    mcpServers?: unknown[];
    mode?: string | null;
    model?: string | null;
    planMode?: boolean;
  } = {}): Promise<AcpSessionResult> {
    await this.initialize();
    let res: AcpSessionResult;
    if (resume && resume === this.sessionId) {
      res = { sessionId: this.sessionId };
    } else if (resume && this.agentCapabilities?.loadSession) {
      try {
        res = await this.loadSession(resume, { cwd, mcpServers });
      } catch (err) {
        if (this._closed || !this._connected) throw err;
        this._emitDiagnostic(`ACP session/load("${resume}") failed (${getErrorMessage(err)}); falling back to session/new.`);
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

  async prompt(
    promptInput: unknown,
    {
      sessionId = null,
      resume = null,
      attachments = [],
      cwd = this.cwd,
      mcpServers = [],
      timeoutMs = 0,
      mode = this.mode,
      model = this.model,
      planMode = false,
    }: {
      sessionId?: string | null;
      resume?: string | null;
      attachments?: unknown[];
      cwd?: string;
      mcpServers?: unknown[];
      timeoutMs?: number;
      mode?: string | null;
      model?: string | null;
      planMode?: boolean;
    } = {},
  ): Promise<AcpPromptResult> {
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

    const active: ActivePromptState = {
      sessionId: activeSessionId,
      cancelTimer: null,
      cancelled: false,
      settled: false,
    };
    this._activePrompt = active;

    try {
      const result = await this.request<AcpPromptResult>(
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
        this.emit('event', { type: 'error', message: getErrorMessage(error), agent: this.agent });
        this.emit('event', { type: 'turn_complete', interrupted: true, agent: this.agent });
      }
      throw error;
    }
  }

  /** Sends ACP `session/cancel` notification and falls back to killing the process if it fails to settle in time. */
  cancel({ sessionId = this.sessionId }: { sessionId?: string | null } = {}): boolean {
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
  respondToPermission(actionId: string | number, decision: PermissionDecision): boolean {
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
  respondToApproval(
    actionId: string | number,
    approved: boolean,
    { always = false, optionId = null, outcome = null }: { always?: boolean; optionId?: string | null; outcome?: string | null } = {},
  ): boolean {
    return this.respondToPermission(actionId, {
      ...(optionId ? { optionId } : {}),
      ...(outcome ? { outcome } : {}),
      ...(optionId || outcome === 'cancelled' ? {} : { approved: Boolean(approved), always: Boolean(always) }),
    });
  }

  writeMessage(message: Record<string, unknown>): void {
    if (!this._stdin || this._closed || this._stdin.destroyed || this._stdin.writableEnded) {
      throw new Error('ACP transport is not writable');
    }
    this._stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    {
      timeoutMs = this.requestTimeoutMs,
      onResult = null,
    }: {
      timeoutMs?: number;
      onResult?: ((result: T) => void) | null;
    } = {},
  ): Promise<T> {
    this._ensureTransport();
    const id = this._nextId++;
    const key = String(id);
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this._pendingRequests.delete(key);
          reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }
      this._pendingRequests.set(key, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        method,
        onResult: onResult as ((result: unknown) => void) | null,
      });
      try {
        this.writeMessage({ id, method, params });
      } catch (error) {
        if (timer) clearTimeout(timer);
        this._pendingRequests.delete(key);
        reject(error);
      }
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this._ensureTransport();
    this.writeMessage({ method, params });
  }

  respond(id: string | number, result: unknown): void {
    this.writeMessage({ id, result });
  }

  respondError(id: string | number, code: number, message: string, data: unknown = undefined): void {
    this.writeMessage({
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    });
  }

  getTerminalOutput(terminalId: string): string {
    return this._hostCapabilities.getTerminalOutput(terminalId);
  }

  _cleanupTerminals(): void {
    this._hostCapabilities.cleanupTerminals();
  }

  _canHandleHostMethod(method: string): boolean {
    return AcpHostCapabilities.canHandleMethod(method, this.clientCapabilities);
  }

  async _handleHostRequest(msg: JsonRpcMessage): Promise<void> {
    const id = msg.id as string | number;
    const method = msg.method as string;
    const params = msg.params || {};
    const safeRespond = (res: unknown): void => {
      if (this._closed || !this._connected) return;
      try { this.respond(id, res); } catch { /* transport gone */ }
    };
    const safeError = (err: unknown): void => {
      if (this._closed || !this._connected) return;
      const rawCode = getErrorCode(err);
      const code = Number.isInteger(rawCode) ? (rawCode as number) : ERR_INTERNAL;
      const message = getErrorMessage(err);
      try { this.respondError(id, code, message, getErrorData(err)); } catch { /* transport gone */ }
    };

    try {
      const result = await this._hostCapabilities.handleRequest(method, params);
      safeRespond(result);
    } catch (err) {
      safeError(err);
    }
  }

  dispose(): void {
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

  _clearPendingPermissions(sendCancelled: boolean): void {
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

  _handleLine(line: string): void {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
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
        const err = new Error(msg.error.message || JSON.stringify(msg.error)) as RpcErrorObject;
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
      const reqId = msg.id as string | number;
      const reqMethod = msg.method as string;
      if (reqMethod === 'session/request_permission') {
        const { event, pending } = mapPermissionRequest(reqId, msg.params || {}, {
          agent: this.agent,
          cwd: this.cwd,
        });
        this._pendingPermissions.set(pending.actionId, pending);
        this.emit('event', event);
        return;
      }

      if (this._canHandleHostMethod(reqMethod)) {
        void this._handleHostRequest(msg);
        return;
      }

      if (this.listenerCount('request') > 0) {
        this.emit('request', msg);
        return;
      }

      this.respondError(
        reqId,
        ERR_METHOD_NOT_FOUND,
        `Method not implemented: ${reqMethod}`,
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

  _emitDiagnostic(text: string): void {
    this.emit('diagnostic', {
      agent: this.agent,
      text,
      timestamp: new Date().toISOString(),
    });
  }

  _rejectAllPending(error: Error): void {
    for (const pending of this._pendingRequests.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this._pendingRequests.clear();
  }

  _handleTransportClose(error?: Error | null): void {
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
}: ProbeAcpAgentOptions = {}): Promise<ProbeAcpAgentResult> {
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
    command: resolvedPath || command || null,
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
      error: getErrorMessage(err),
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

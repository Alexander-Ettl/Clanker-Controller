'use strict';

const STANDALONE_ENTRY_FILE = __filename;
// A one-tool MCP server Clanker hands to Claude Code, so the agent can react to the user's prompt with an emoji
// (👍 "read it, on it"), like Claude does in the desktop app's threads and its Slack/Telegram channels.
// The tool does nothing itself: the panel reads the call from the stream-json output and pins the emoji to the prompt.
// Dependency-free, newline-delimited JSON-RPC over stdio, so it starts in a few milliseconds.

const SERVER_NAME = 'clanker';
const TOOL_NAME = 'react';
const PRESENT_TOOL_NAME = 'clanker_present';
const INSPECT_TOOL_NAME = 'clanker_inspect';
const APPLY_TOOL_NAME = 'clanker_apply';
/** Claude Code names the tool `mcp__<server>__<tool>`. Channel servers use the same `__react` / `__add_reaction` suffixes. */
const REACTION_TOOL_RE = /__(?:react|add_reaction)$/;
const QUALIFIED_TOOL = `mcp__${SERVER_NAME}__${TOOL_NAME}`;
const PRESENT_TOOL_RE = /__(?:clanker_present|present)$/;
const QUALIFIED_PRESENT_TOOL = `mcp__${SERVER_NAME}__${PRESENT_TOOL_NAME}`;

const PRESENT_KINDS = ['chart', 'plot', 'calc', 'metric', 'compare', 'map', 'flowchart', 'timeline', 'diff', 'checklist', 'group'];
const PRESENT_KIND_SET = new Set(PRESENT_KINDS);
const FORBIDDEN_SPEC_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PRESENT_JSON_BYTES = 64 * 1024;
const MAX_PRESENT_DEPTH = 32;

const PRESENT_SCHEMA_HINTS = {
  chart: 'chart spec: { variant?: "bar"|"hbar"|"line"|"area"|"donut"|"stacked"|"waterfall"|"dumbbell", data: [{ label, value }] OR labels: string[] + series: [{ name, values: number[] }], unit?, headline?, delta? }',
  plot: 'plot spec: { domain?: [min, max], range?: [min, max], curves: [{ label, expr }], params?: [{ name, label, min, max, step, value }] }',
  calc: 'calc spec: { inputs: [{ name, label, min, max, step, value, unit?, prefix? }], outputs: [{ label, expr, prefix?, unit?, decimals?, highlight? }] }',
  metric: 'metric spec: { items: [{ label, value, delta?, trend?: "up"|"down"|"neutral", sparkline?: number[], note? }] }',
  compare: 'compare spec: { featureLabel?, columns: [{ label, badge?, highlight? }], rows: [{ feature, values: (string|number|boolean)[] }] }',
  flowchart: 'flowchart spec: { nodes: [{ id, label, detail?, kind?: "decision" }], edges: [[fromId, toId, label?]] }',
  map: 'map spec: { route?: boolean, pins: [{ label, lat: number, lng: number, note? }] }',
  timeline: 'timeline spec: { events: [{ label, start, end?, status?, note? }] OR tracks: [{ label, items: [{ label, start, end?, status? }] }] }',
  diff: 'diff spec: { before: string, after: string, language?, beforeLabel?, afterLabel? } OR { hunks: [{ header?, lines: string[] }] }',
  checklist: 'checklist spec: { items: [{ label, done?: boolean, status?, note? }] }',
  group: 'group spec: { layout?: "stack"|"grid"|"tabs", state?: { [k]: number }, items: [childBlock, ...] (<=6, never "secure") }',
};

const PRESENT_TOOL = {
  name: PRESENT_TOOL_NAME,
  description: 'Render an interactive visual block inline in chat. Pass kind + spec; missing fields return the exact 1-line schema.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: PRESENT_KINDS },
      title: { type: 'string' },
      spec: { type: 'object' },
    },
    required: ['kind', 'spec'],
    additionalProperties: false,
  },
  annotations: { title: 'Present visual block', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const INSPECT_TOOL = {
  name: INSPECT_TOOL_NAME,
  description: 'Inspect Clanker Controller routine status, prompt queue, git worktrees, branch tree, allowlisted VS Code commands, Secret Drop names (never secret values), or People/Dot threads (pass contact to read and mark read).',
  inputSchema: {
    type: 'object',
    properties: {
      target: { type: 'string', enum: ['routine', 'queue', 'wt', 'tree', 'vscode.commands', 'secrets', 'people'] },
      runId: { type: 'string' },
      prefix: { type: 'string', description: 'Optional command ID prefix filter when target is "vscode.commands".' },
      contact: { type: 'string', description: 'Optional contact name or id when target is "people" (omit to list contacts).' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Optional message limit when reading a People/Dot thread.' },
    },
    required: ['target'],
    additionalProperties: false,
  },
  annotations: { title: 'Inspect Clanker state', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const APPLY_TOOL = {
  name: APPLY_TOOL_NAME,
  description: 'Control Clanker routines, parallel queue splits, worktrees, run allowlisted VS Code commands, react to People/Dot messages, or send a redacted message to a connected Dot (updates live UI automatically).',
  inputSchema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['routine.start', 'routine.wait', 'routine.control', 'queue.split', 'wt.create', 'vscode.command', 'people.react', 'people.send'] },
      params: { type: 'object' },
    },
    required: ['op'],
    additionalProperties: false,
  },
  annotations: { title: 'Control Clanker workflow', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

const TOOL = {
  name: TOOL_NAME,
  description: [
    "React to the user's latest prompt with one emoji, shown on their message in the chat like a tapback.",
    'Drop a quick human acknowledgement when starting a task, agreeing, or celebrating a win (never instead of a reply):',
    '👍 understood/on it, 👀 looking into it, 🎉 good news, 🙏 thanks received, 😅 my mistake.',
    'Call it at most once per prompt, early in the turn. It takes no time and has no side effects.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { emoji: { type: 'string', description: 'A single emoji, e.g. "👍".' } },
    required: ['emoji'],
    additionalProperties: false,
  },
  annotations: { title: 'React to prompt', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasNonEmptyArray(obj, key) {
  return Array.isArray(obj?.[key]) && obj[key].length > 0;
}

function findForbiddenSpecIssue(value, depth = 0) {
  if (depth > MAX_PRESENT_DEPTH) return 'Spec exceeds maximum nesting depth.';
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const issue = findForbiddenSpecIssue(value[i], depth + 1);
      if (issue) return issue;
    }
    return '';
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_SPEC_KEYS.has(key)) return `Forbidden key "${key}" in spec.`;
    if (key === 'type' && typeof value[key] === 'string' && value[key].trim().toLowerCase() === 'secure') {
      return 'Block kind "secure" is not allowed via clanker_present.';
    }
    const issue = findForbiddenSpecIssue(value[key], depth + 1);
    if (issue) return issue;
  }
  return '';
}

function presentSchemaHint(kind) {
  const key = typeof kind === 'string' ? kind.trim().toLowerCase() : '';
  return PRESENT_SCHEMA_HINTS[key] || `kind must be one of: ${PRESENT_KINDS.join(', ')} (never "secure").`;
}

function validatePresentArgs(args) {
  if (!isPlainObject(args)) {
    return { ok: false, error: 'Missing arguments object.', hint: presentSchemaHint('') };
  }
  for (const key of Object.getOwnPropertyNames(args)) {
    if (FORBIDDEN_SPEC_KEYS.has(key)) {
      return { ok: false, error: `Forbidden key "${key}" in arguments.`, hint: presentSchemaHint('') };
    }
  }
  const rawKind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : '';
  if (rawKind === 'secure') {
    return { ok: false, error: 'Block kind "secure" is not allowed via clanker_present.', hint: presentSchemaHint('') };
  }
  if (!PRESENT_KIND_SET.has(rawKind)) {
    return { ok: false, error: rawKind ? `Unsupported kind "${rawKind}".` : 'Missing required "kind".', hint: presentSchemaHint('') };
  }
  const hint = presentSchemaHint(rawKind);
  if (!isPlainObject(args.spec)) {
    return { ok: false, error: `Missing required "spec" object for "${rawKind}".`, hint };
  }
  const forbidden = findForbiddenSpecIssue(args.spec);
  if (forbidden) {
    return { ok: false, error: forbidden, hint };
  }
  const spec = args.spec;
  let missing = '';
  switch (rawKind) {
    case 'chart':
      if (!hasNonEmptyArray(spec, 'data') && !(hasNonEmptyArray(spec, 'labels') && hasNonEmptyArray(spec, 'series'))) {
        missing = 'Missing chart data: provide non-empty "data" or both "labels" and "series".';
      }
      break;
    case 'flowchart':
      if (!hasNonEmptyArray(spec, 'nodes') || !hasNonEmptyArray(spec, 'edges')) {
        missing = 'Missing flowchart fields: provide non-empty "nodes" and "edges".';
      }
      break;
    case 'compare':
      if (!hasNonEmptyArray(spec, 'columns') || !hasNonEmptyArray(spec, 'rows')) {
        missing = 'Missing compare fields: provide non-empty "columns" and "rows".';
      }
      break;
    case 'metric':
    case 'checklist':
    case 'group':
      if (!hasNonEmptyArray(spec, 'items')) {
        missing = `Missing "${rawKind}" field: provide non-empty "items" array.`;
      }
      break;
    case 'plot':
      if (!hasNonEmptyArray(spec, 'curves')) {
        missing = 'Missing plot field: provide non-empty "curves" array.';
      }
      break;
    case 'calc':
      if (!hasNonEmptyArray(spec, 'inputs') || !hasNonEmptyArray(spec, 'outputs')) {
        missing = 'Missing calc fields: provide non-empty "inputs" and "outputs".';
      }
      break;
    case 'map':
      if (!hasNonEmptyArray(spec, 'pins')) {
        missing = 'Missing map field: provide non-empty "pins" array.';
      }
      break;
    case 'timeline':
      if (!hasNonEmptyArray(spec, 'tracks') && !hasNonEmptyArray(spec, 'events')) {
        missing = 'Missing timeline data: provide non-empty "events" or "tracks".';
      }
      break;
    case 'diff': {
      const hasBeforeAfter = typeof spec.before === 'string' && typeof spec.after === 'string';
      if (!hasBeforeAfter && !hasNonEmptyArray(spec, 'hunks')) {
        missing = 'Missing diff data: provide string "before" + "after" or non-empty "hunks".';
      }
      break;
    }
    default:
      break;
  }
  if (missing) {
    return { ok: false, error: missing, hint };
  }
  const merged = { ...spec, type: rawKind };
  if (typeof args.title === 'string' && args.title.trim() && !(typeof merged.title === 'string' && merged.title.trim())) {
    merged.title = args.title.trim();
  }
  let json;
  try {
    json = JSON.stringify(merged);
  } catch {
    return { ok: false, error: 'Spec could not be serialized to JSON.', hint };
  }
  if (Buffer.byteLength(json, 'utf8') > MAX_PRESENT_JSON_BYTES) {
    return { ok: false, error: 'Spec exceeds 64 KiB limit.', hint };
  }
  return { ok: true, kind: rawKind, spec: merged, json };
}

function extractPresentMarkdown(args) {
  const res = validatePresentArgs(args);
  if (!res.ok || !res.json) return null;
  return `\`\`\`clanker-ui\n${res.json}\n\`\`\``;
}

/** One visible emoji (a grapheme), or '' if the input isn't one. Text like ":thumbsup:" or "ok" is rejected. */
function cleanEmoji(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 32) return '';
  const graphemes = typeof Intl?.Segmenter === 'function'
    ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(raw)].map((part) => part.segment)
    : [raw];
  const first = graphemes[0] || '';
  return graphemes.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(first) ? first : '';
}

function hasCtlEnv(env = process.env) {
  return Boolean(env?.CLANKER_CTL_TOKEN && (env?.CLANKER_CTL_SOCKET || env?.CLANKER_CTL_MAILBOX));
}

function handle(message, env = process.env) {
  const { id, method, params } = message || {};
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER_NAME, version: '1.0.0' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return { tools: hasCtlEnv(env) ? [TOOL, PRESENT_TOOL, INSPECT_TOOL, APPLY_TOOL] : [TOOL, PRESENT_TOOL] };
  }
  if (method === 'tools/call') {
    const name = params?.name;
    if (name === TOOL_NAME) {
      const emoji = cleanEmoji(params?.arguments?.emoji);
      return emoji
        ? { content: [{ type: 'text', text: `Reacted ${emoji}` }] }
        : { content: [{ type: 'text', text: 'Pass exactly one emoji, e.g. "👍".' }], isError: true };
    }
    if (name === PRESENT_TOOL_NAME) {
      const checked = validatePresentArgs(params?.arguments);
      return checked.ok
        ? { content: [{ type: 'text', text: 'Rendered visual block inline.' }] }
        : { isError: true, content: [{ type: 'text', text: `${checked.error} Expected ${checked.hint}` }] };
    }
    if (name === INSPECT_TOOL_NAME || name === APPLY_TOOL_NAME) {
      const { ctlRequest } = require('./clanker-ctl.ts');
      const args = params?.arguments || {};
      const op = name === INSPECT_TOOL_NAME
        ? (args.target === 'people'
            ? (args.contact ? 'people.read' : 'people.list')
            : ({ routine: 'routine.status', queue: 'queue.inspect', wt: 'wt.list', tree: 'tree.summary', 'vscode.commands': 'vscode.commands', secrets: 'secret.list' }[args.target] || ''))
        : String(args.op || '');
      const opParams = name === INSPECT_TOOL_NAME
        ? {
            ...(args.runId ? { runId: args.runId } : {}),
            ...(args.prefix ? { prefix: args.prefix } : {}),
            ...(args.contact ? { contact: args.contact } : {}),
            ...(args.limit ? { limit: args.limit } : {}),
          }
        : (args.params && typeof args.params === 'object' ? args.params : {});
      if (!op) return { content: [{ type: 'text', text: 'Invalid target or op.' }], isError: true };
      return ctlRequest(op, opParams, { env }).then((res) => ({
        content: [{ type: 'text', text: JSON.stringify(res.ok ? res.result : { error: res.error }) }],
        ...(res.ok ? {} : { isError: true }),
      }));
    }
    throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
  if (id === undefined) return undefined; // notifications (initialized, cancelled) need no answer
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

function serve(input = process.stdin, output = process.stdout, env = process.env) {
  let buffer = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      Promise.resolve()
        .then(() => handle(message, env))
        .then((result) => {
          if (result === undefined || message.id === undefined) return;
          output.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
        })
        .catch((error) => {
          if (message.id === undefined) return;
          output.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: error.code || -32603, message: error.message } })}\n`);
        });
    }
  });
  input.on('end', () => process.exit(0));
}

/**
 * ACP v1 stdio MCP server descriptor for `session/new` and `session/load`.
 * The extension host is Electron, so its binary runs this file as plain Node only with ELECTRON_RUN_AS_NODE set.
 */
function reactionMcpEntry({ execPath = process.execPath, script = STANDALONE_ENTRY_FILE } = {}) {
  return {
    name: SERVER_NAME,
    command: execPath,
    args: [script],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
  };
}

/**
 * The `--mcp-config` JSON for a Claude run. The extension host is Electron, so its binary runs this file as plain
 * Node only with ELECTRON_RUN_AS_NODE set.
 */
function reactionMcpConfig({ execPath = process.execPath, script = STANDALONE_ENTRY_FILE } = {}) {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'stdio', command: execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } } } });
}

const INLINE_CLANKER_UI_BLOCK_RE = /(^|\r?\n)[ \t]*```[ \t]*clanker-ui[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*(?=\r?\n|$)/g;
const POTENTIAL_CLANKER_UI_FENCE_TAIL_RE = /(?:^|\r?\n)[ \t]*```(?:[ \t]*(?:c(?:l(?:a(?:n(?:k(?:e(?:r(?:-u?i?)?)?)?)?)?)?)?)?)?[ \t]*$/;
const OPEN_CLANKER_UI_TAIL_RE = /(?:^|\r?\n)[ \t]*```[ \t]*clanker-ui[ \t]*\r?\n([\s\S]*)$/;
const MAX_INLINE_REACT_BUFFER = 256;

function isPotentialInlineReactBody(body) {
  if (body.length > MAX_INLINE_REACT_BUFFER) return false;
  if (/(?:^|\r?\n)[ \t]*```[ \t]*(?:\r?\n|$)/.test(body)) return false;
  const trimmed = body.trimStart();
  if (!trimmed) return true;
  if (!trimmed.startsWith('{')) return false;
  const typeMatch = /"type"\s*:\s*"([^"]*)"/.exec(trimmed);
  if (typeMatch && typeMatch[1].trim().toLowerCase() !== 'react') return false;
  return true;
}

/**
 * Finds any fenced ```clanker-ui {"type":"react","emoji":"..."}``` block with a valid single emoji.
 * Strips valid react blocks cleanly while leaving every other clanker-ui block, malformed JSON, and
 * non-emoji react blocks untouched.
 */
function extractInlineReaction(markdown) {
  if (typeof markdown !== 'string' || !markdown) {
    return { emoji: '', cleaned: typeof markdown === 'string' ? markdown : '' };
  }
  let emoji = '';
  let stripped = false;
  const replaced = markdown.replace(INLINE_CLANKER_UI_BLOCK_RE, (fullMatch, _lead, body) => {
    let parsed;
    try {
      parsed = JSON.parse(String(body || '').trim());
    } catch {
      return fullMatch;
    }
    if (!isPlainObject(parsed)) return fullMatch;
    if (typeof parsed.type !== 'string' || parsed.type.trim().toLowerCase() !== 'react') return fullMatch;
    const candidate = cleanEmoji(parsed.emoji);
    if (!candidate) return fullMatch;
    if (!emoji) emoji = candidate;
    stripped = true;
    return '';
  });
  if (!stripped) return { emoji: '', cleaned: markdown };
  const cleaned = replaced
    .replace(/(?:\r?\n){3,}/g, '\n\n')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/(?:\r?\n[ \t]*)+$/, '');
  return { emoji, cleaned: cleaned.trim() ? cleaned : '' };
}

function stripInlineReactBlocks(markdown) {
  return extractInlineReaction(markdown).cleaned;
}

const FENCE_LINE_COUNT_RE = /(?:^|\r?\n)[ \t]*```/g;

function countFenceLines(text) {
  if (!text) return 0;
  const matches = text.match(FENCE_LINE_COUNT_RE);
  return matches ? matches.length : 0;
}

/**
 * Bounded O(1) streaming filter that detects fenced ```clanker-ui {"type":"react",...}``` blocks even
 * when split across incremental token deltas, without delaying regular prose, code, or chart blocks.
 */
class InlineReactionScanner {
  pending: string = '';
  emittedFenceLines: number = 0;

  reset() {
    this.pending = '';
    this.emittedFenceLines = 0;
  }

  push(chunk: string) {
    if (typeof chunk !== 'string' || !chunk) return { emoji: '', text: '' };
    const combined = this.pending + chunk;
    this.pending = '';
    const { emoji, cleaned } = extractInlineReaction(combined);
    if (!cleaned) return { emoji, text: '' };

    const totalFences = this.emittedFenceLines + countFenceLines(cleaned);
    // Only hold a trailing fence when its parity is odd (an opening fence, never a closing ```).
    if (totalFences % 2 === 1) {
      const openMatch = OPEN_CLANKER_UI_TAIL_RE.exec(cleaned);
      if (openMatch && isPotentialInlineReactBody(openMatch[1])) {
        const cut = openMatch.index;
        const head = cleaned.slice(0, cut);
        this.pending = cleaned.slice(cut);
        this.emittedFenceLines += countFenceLines(head);
        return { emoji, text: head };
      }
      const fenceMatch = POTENTIAL_CLANKER_UI_FENCE_TAIL_RE.exec(cleaned);
      if (fenceMatch) {
        const cut = fenceMatch.index;
        const head = cleaned.slice(0, cut);
        this.pending = cleaned.slice(cut);
        this.emittedFenceLines += countFenceLines(head);
        return { emoji, text: head };
      }
    }
    this.emittedFenceLines = totalFences;
    return { emoji, text: cleaned };
  }

  flush() {
    if (!this.pending) return { emoji: '', text: '' };
    const leftover = this.pending;
    this.pending = '';
    const { emoji, cleaned } = extractInlineReaction(leftover);
    this.emittedFenceLines += countFenceLines(cleaned);
    return { emoji, text: cleaned };
  }
}

/**
 * The config as a file: a JSON string argument can lose its quotes through a Windows command shim, a path cannot.
 * Written once per extension-host process, beside the OS temp files.
 */
let configFile = '';
function reactionMcpConfigFile({ dir = require('node:os').tmpdir() } = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  const text = reactionMcpConfig();
  const file = path.join(dir, `clanker-reaction-mcp-${require('node:crypto').createHash('sha1').update(text).digest('hex').slice(0, 10)}.json`);
  if (configFile === file && fs.existsSync(file)) return configFile;
  try { if (fs.readFileSync(file, 'utf8') !== text) throw new Error('stale'); } catch { fs.writeFileSync(file, text, 'utf8'); }
  configFile = file;
  return file;
}

if (require.main === module || require.main?.filename === __filename) serve();

module.exports = {
  SERVER_NAME,
  REACTION_TOOL_RE,
  QUALIFIED_TOOL,
  PRESENT_TOOL_NAME,
  QUALIFIED_PRESENT_TOOL,
  PRESENT_TOOL_RE,
  TOOL,
  PRESENT_TOOL,
  INSPECT_TOOL,
  APPLY_TOOL,
  cleanEmoji,
  presentSchemaHint,
  validatePresentArgs,
  extractPresentMarkdown,
  extractInlineReaction,
  stripInlineReactBlocks,
  InlineReactionScanner,
  handle,
  serve,
  reactionMcpEntry,
  reactionMcpConfig,
  reactionMcpConfigFile,
};

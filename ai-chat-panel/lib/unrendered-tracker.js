'use strict';

// Lightweight, privacy-safe tracker for CLI stream events, content blocks, and tool shapes
// that Clanker Controller does not render yet.
//
// Design goals (resource efficiency & safety):
// - Zero allocations on the 99% hot path (already-rendered normal events).
// - O(1) in-memory deduplication by structural signature (capped at MAX_ENTRIES).
// - Never stores prompt text, file contents, command outputs, paths, or tokens — only key names & value types.
// - Single debounced atomic write to `<sessionDir>/unrendered-events.json` only when a brand-new signature appears.

const fs = require('node:fs');
const path = require('node:path');
const log = require('./log.js');

const MAX_ENTRIES = 250;
const FLUSH_DELAY_MS = 10000;
const MAX_KEYS = 12;
const MAX_DEPTH = 3;

const BENIGN_CLAUDE = new Set(['ping', 'keep_alive', 'stream_event', 'rate_limit_event', 'control_response']);
const BENIGN_CLAUDE_SYSTEM = new Set(['', 'init', 'hook_started', 'hook_progress', 'hook_response', 'files_persisted', 'status', 'compact_boundary', 'bridge_state', 'thinking_tokens']);
const BENIGN_CODEX_TYPES = new Set(['thread.started', 'turn.started']);
const BENIGN_CODEX_METHODS = new Set([
  'thread/started', 'thread/status/changed', 'thread/tokenUsage/updated', 'thread/compacted', 'thread/name/updated',
  'turn/started', 'turn/diff/updated', 'turn/moderationMetadata', 'thread/readState/changed',
  'item/reasoning/summaryPartAdded', 'item/fileChange/outputDelta', 'item/mcpToolCall/progress',
]);
const BENIGN_CODEX_ITEMS = new Set(['agent_message', 'agentMessage', 'reasoning', 'contextCompaction', 'userMessage', 'user_message', 'enteredReviewMode', 'exitedReviewMode']);
const BENIGN_GEMINI_STEP_TYPES = new Set(['', 'text', 'model_response', 'thinking', 'thought', 'assistant', 'agent_response', 'system_message', 'user_input', 'checkpoint']);
const BENIGN_COPILOT = new Set(['assistant.usage', 'session.idle', 'assistant.turn_start', 'assistant.turn_end', 'pending_messages.modified', 'session.title_changed', 'session.task_complete', 'session.shutdown', 'hook.start', 'hook.end', 'session.info']);
const BENIGN_GROK = new Set(['available_commands', 'auto_compact_start', 'usage']);

let ledgerPath = null;
let wikiFilePath = null;
let loaded = false;
let flagEnabled = () => false;
let dirty = false;
let flushTimer = null;
const entries = new Map();

const WIKI_START = '<!-- AUTO-FLAGGED-START -->';
const WIKI_END = '<!-- AUTO-FLAGGED-END -->';

function renderWikiSection(list) {
  if (!list.length) {
    return '_No unrendered provider events recorded yet. Enable **Settings → Developer → Flag unrendered provider events** (or switch Detail Level to **5 · Everything**) to surface newly discovered harness schemas live in chat._';
  }
  const rows = list.map((item) => {
    const keys = item.shape && typeof item.shape === 'object' && !Array.isArray(item.shape) ? Object.keys(item.shape).slice(0, 6).join(', ') : '';
    const sig = String(item.signature || '').replace(/\|/g, '\\|');
    const seen = String(item.lastSeen || '').slice(0, 10);
    return `| \`${item.provider}\` | \`${item.kind}\` | \`${sig}\` | ${item.count} | ${seen} | ${keys ? `\`${keys}\`` : '—'} |`;
  });
  return [
    '| Provider | Kind | Signature | Count | Last Seen | Schema Keys |',
    '| :--- | :--- | :--- | :---: | :--- | :--- |',
    ...rows,
  ].join('\n');
}

/** Syncs deduplicated privacy-safe unrendered schemas into docs/provider-outputs-wiki.md if markers exist. */
function syncWiki(targetPath = wikiFilePath) {
  if (!targetPath) return false;
  try {
    if (!fs.existsSync(targetPath)) return false;
    const current = fs.readFileSync(targetPath, 'utf8');
    const startIdx = current.indexOf(WIKI_START);
    const endIdx = current.indexOf(WIKI_END);
    if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) return false;
    const list = snapshot();
    const next = `${current.slice(0, startIdx + WIKI_START.length)}\n${renderWikiSection(list)}\n${current.slice(endIdx)}`;
    if (next === current) return true;
    const tmp = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, next, 'utf8');
    fs.renameSync(tmp, targetPath);
    return true;
  } catch { return false; }
}

/** Structural skeleton of a JSON value: keys and types only, never raw strings or secrets. */
function shapeOf(value, depth = 0) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const t = typeof value;
  if (t !== 'object') return t;
  if (Array.isArray(value)) {
    if (!value.length) return [];
    if (depth >= MAX_DEPTH) return [`[${value.length}]`];
    const seen = [];
    for (const item of value.slice(0, 6)) {
      const s = shapeOf(item, depth + 1);
      const k = JSON.stringify(s);
      if (!seen.some((x) => x.k === k)) seen.push({ k, s });
      if (seen.length >= 3) break;
    }
    return seen.map((x) => x.s);
  }
  const keys = Object.keys(value);
  if (depth >= MAX_DEPTH) return `{${keys.slice(0, 6).join(',')}${keys.length > 6 ? ',…' : ''}}`;
  const out = {};
  for (const key of keys.slice(0, MAX_KEYS)) out[key] = shapeOf(value[key], depth + 1);
  if (keys.length > MAX_KEYS) out['…'] = `+${keys.length - MAX_KEYS} keys`;
  return out;
}

function topKeys(obj) {
  return obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj).slice(0, 8) : [];
}

/**
 * Inspects one raw CLI event alongside its normalized result.
 * Returns `{ kind, signature, shape, keys }` when something went unrendered, else `null`.
 */
function inspect(agent, raw, normalized) {
  if (!raw || typeof raw !== 'object') return null;
  const list = Array.isArray(normalized) ? normalized.filter(Boolean) : normalized ? [normalized] : [];
  const primary = list[0] || null;

  // 1. Handled tool_start that lost its target (e.g., renamed parameter like agy view_file -> read_file).
  const emptyTool = list.find((ev) => ev?.type === 'tool_start' && !ev.command && !ev.file);
  if (emptyTool) {
    const rawParams = agent === 'gemini' ? raw.step_update?.tool_info?.parameters
      : agent === 'copilot' ? raw.data?.arguments
      : agent === 'grok' ? raw.rawInput
      : raw.message?.content?.find?.((b) => b?.type === 'tool_use' && (!emptyTool.toolId || b.id === emptyTool.toolId))?.input;
    const paramKeys = topKeys(rawParams);
    if (paramKeys.length) {
      const name = String(emptyTool.name || 'tool');
      return { kind: 'empty_tool_target', signature: `${name}(${paramKeys.join(',')})`, shape: shapeOf(rawParams), keys: paramKeys };
    }
    return null;
  }

  // 2. Truly unknown / unrendered content blocks inside handled messages.
  if (agent === 'claude' && raw.type === 'assistant' && Array.isArray(raw.message?.content)) {
    const blocks = raw.message.content.filter((b) => b && typeof b === 'object');
    const types = blocks.map((b) => String(b.type || 'unknown'));
    const unknown = types.filter((t) => t !== 'text' && t !== 'thinking' && t !== 'redacted_thinking' && t !== 'tool_use');
    if (unknown.length) {
      return { kind: 'dropped_block', signature: `assistant:${[...new Set(unknown)].join('+')}`, shape: { blockTypes: types, sample: shapeOf(blocks.find((b) => unknown.includes(String(b.type || 'unknown')))) }, keys: [...new Set(unknown)] };
    }
    return null;
  }
  if (agent === 'claude' && raw.type === 'user' && Array.isArray(raw.message?.content)) {
    const results = raw.message.content.filter((b) => b?.type === 'tool_result');
    const unknown = [];
    for (const res of results) {
      if (!Array.isArray(res.content)) continue;
      for (const c of res.content) {
        const ct = c && typeof c === 'object' ? String(c.type || '') : '';
        if (ct && ct !== 'text' && ct !== 'image' && ct !== 'resource' && ct !== 'tool_reference') unknown.push(ct);
      }
    }
    if (unknown.length) {
      const unique = [...new Set(unknown)];
      return { kind: 'dropped_block', signature: `tool_result:${unique.join('+')}`, shape: { contentTypes: unique }, keys: unique };
    }
    return null;
  }
  if (agent === 'copilot') {
    if (raw.type === 'tool.execution_complete' && Array.isArray(raw.data?.result?.contents)) {
      const rich = raw.data.result.contents.filter((c) => c?.type && c.type !== 'text' && c.type !== 'image').map((c) => String(c.type));
      if (rich.length) return { kind: 'dropped_block', signature: `tool_result:${[...new Set(rich)].join('+')}`, shape: { contentTypes: rich }, keys: [...new Set(rich)] };
    }
    if (raw.type === 'assistant.message' && Array.isArray(raw.data?.attachments) && raw.data.attachments.length) {
      return { kind: 'dropped_block', signature: 'assistant.message:attachments', shape: shapeOf(raw.data.attachments), keys: ['attachments'] };
    }
  }

  // Anything else that normalized to a real event is rendered.
  if (primary) return null;

  // 3. Unmapped / silently dropped events (normalized === null).
  if (agent === 'claude') {
    const t = String(raw.type || '');
    if (!t || BENIGN_CLAUDE.has(t)) return null;
    if (t === 'system') {
      const sub = String(raw.subtype || '');
      if (BENIGN_CLAUDE_SYSTEM.has(sub)) return null;
      return { kind: 'unmapped_event', signature: `system:${sub}`, shape: shapeOf(raw), keys: topKeys(raw) };
    }
    if (t === 'user' || t === 'assistant' || t === 'result') return null;
    return { kind: 'unmapped_event', signature: t, shape: shapeOf(raw), keys: topKeys(raw) };
  }

  if (agent === 'codex') {
    if (raw.__appServer) {
      const method = String(raw.method || '');
      if (!method || BENIGN_CODEX_METHODS.has(method) || method.startsWith('account/')) return null;
      if (method === 'mcpServer/startupStatus/updated' && ['starting', 'ready', 'cancelled'].includes(raw.params?.status)) return null;
      if (method === 'item/started' || method === 'item/completed') {
        const itemType = String(raw.params?.item?.type || 'unknown');
        if (BENIGN_CODEX_ITEMS.has(itemType)) return null;
        return { kind: 'unmapped_event', signature: `${method}:${itemType}`, shape: shapeOf(raw.params?.item || raw.params), keys: topKeys(raw.params?.item || raw.params) };
      }
      return { kind: 'unmapped_event', signature: method, shape: shapeOf(raw.params || raw), keys: topKeys(raw.params || raw) };
    }
    const t = String(raw.type || '');
    if (!t || BENIGN_CODEX_TYPES.has(t)) return null;
    if (t === 'item.started' || t === 'item.completed') {
      const itemType = String(raw.item?.type || 'unknown');
      if (BENIGN_CODEX_ITEMS.has(itemType)) return null;
      return { kind: 'unmapped_event', signature: `${t}:${itemType}`, shape: shapeOf(raw.item || raw), keys: topKeys(raw.item || raw) };
    }
    return { kind: 'unmapped_event', signature: t, shape: shapeOf(raw), keys: topKeys(raw) };
  }

  if (agent === 'gemini') {
    const ev = String(raw.event || '');
    if (!ev || ev === 'init' || ev === 'result') return null;
    if (ev === 'step_update') {
      const step = raw.step_update || {};
      const st = String(step.step_type || '').toLowerCase();
      if (BENIGN_GEMINI_STEP_TYPES.has(st)) return null;
      if (st === 'tool' && step.tool_name === 'ask_question') return null;
      return { kind: 'unmapped_event', signature: `step_update:${st}`, shape: shapeOf(step), keys: topKeys(step) };
    }
    return { kind: 'unmapped_event', signature: ev, shape: shapeOf(raw), keys: topKeys(raw) };
  }

  if (agent === 'copilot') {
    const t = String(raw.type || '');
    if (!t || BENIGN_COPILOT.has(t) || raw.data?.parentToolCallId || raw.agentId) return null;
    if ((t === 'tool.execution_start' || t === 'tool.execution_complete') && raw.data?.toolName === 'report_intent') return null;
    if (t === 'session.start' || t === 'assistant.message' || t === 'assistant.reasoning' || t === 'session.usage_info' || t === 'session.warning' || t === 'tool.execution_partial_result' || t === 'tool.shell_output') return null;
    return { kind: 'unmapped_event', signature: t, shape: shapeOf(raw.data || raw), keys: topKeys(raw.data || raw) };
  }

  if (agent === 'grok') {
    const t = String(raw.type || '');
    if (!t || BENIGN_GROK.has(t)) return null;
    if (t === 'tool_call_update' && (!raw.status || raw.status === 'pending' || raw.status === 'in_progress')) return null;
    if (t === 'thought' || t === 'text' || t === 'plan') return null;
    return { kind: 'unmapped_event', signature: t, shape: shapeOf(raw), keys: topKeys(raw) };
  }

  const fallback = String(raw.type || raw.event || raw.method || 'unknown');
  return { kind: 'unmapped_event', signature: fallback, shape: shapeOf(raw), keys: topKeys(raw) };
}

function loadOnce() {
  if (loaded || !ledgerPath) return;
  loaded = true;
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    for (const item of Array.isArray(parsed?.entries) ? parsed.entries : []) {
      if (item?.key && entries.size < MAX_ENTRIES) entries.set(item.key, item);
    }
  } catch { /* first run or missing file */ }
}

function flush() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!dirty || !ledgerPath) return;
  dirty = false;
  try {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    const tmp = `${ledgerPath}.${process.pid}.tmp`;
    const list = [...entries.values()].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries: list }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, ledgerPath);
    if (wikiFilePath) syncWiki(wikiFilePath);
  } catch { /* best-effort diagnostic ledger */ }
}

function scheduleFlush() {
  if (flushTimer || !ledgerPath) return;
  flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
  flushTimer.unref?.();
}

function configure({ sessionDir = null, flagInChat = null, wikiPath = null } = {}) {
  if (sessionDir) {
    const next = path.join(sessionDir, 'unrendered-events.json');
    if (next !== ledgerPath) { ledgerPath = next; loaded = false; entries.clear(); }
  }
  if (typeof wikiPath === 'string') wikiFilePath = wikiPath;
  if (typeof flagInChat === 'function') flagEnabled = flagInChat;
}

/**
 * Records an unrendered event if detected. Returns `{ key, provider, kind, signature, keys, isNew, flagInChat }`
 * or `null` when the event is already cleanly rendered.
 */
function record(agent, raw, normalized) {
  const found = inspect(agent, raw, normalized);
  if (!found) return null;
  loadOnce();
  const provider = String(agent || 'unknown');
  const key = `${provider}|${found.kind}|${found.signature}`;
  const now = new Date().toISOString();
  const existing = entries.get(key);
  let isNew = false;
  if (existing) {
    existing.count += 1;
    existing.lastSeen = now;
  } else if (entries.size < MAX_ENTRIES) {
    isNew = true;
    entries.set(key, { key, provider, kind: found.kind, signature: found.signature, shape: found.shape, count: 1, firstSeen: now, lastSeen: now });
    log.warn('unrendered', `${provider} ${found.kind}: ${found.signature}`, found.shape);
  }
  dirty = true;
  scheduleFlush();
  return { key, provider, kind: found.kind, signature: found.signature, keys: found.keys, isNew, flagInChat: Boolean(flagEnabled()) };
}

function snapshot() {
  loadOnce();
  return [...entries.values()].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
}

function reset() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  entries.clear();
  ledgerPath = null;
  wikiFilePath = null;
  loaded = false;
  dirty = false;
  flagEnabled = () => false;
}

module.exports = { configure, inspect, record, flush, snapshot, syncWiki, reset, shapeOf };

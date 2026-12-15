'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readStatus, indexedJobs, readJobMetadata } = require('./clanker-agent.ts');
const { normalizeEvent: normalizeCopilot } = require('./providers/copilot.ts');
const { normalizeEvent: normalizeGrok } = require('./providers/grok.ts');

const MAX_RESULT_BYTES = 128 * 1024;
const MAX_PROMPT_BYTES = 64 * 1024;
const MAX_TOOL_OUTPUT_CHARS = 16 * 1024;
const LOG_EVENT_TYPES = new Set(['tool_start', 'tool_progress', 'tool_end', 'thought', 'notice', 'provider_notice', 'delta', 'context_reset', 'upstream_error']);

function readBoundedText(file, maxBytes) {
  let fd;
  try {
    if (!fs.lstatSync(file).isFile()) return '';
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0) return '';
    const len = Math.min(stat.size, maxBytes);
    const buf = Buffer.allocUnsafe(len);
    const bytes = fs.readSync(fd, buf, 0, len, 0);
    return buf.toString('utf8', 0, bytes).trim();
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Reads the full original task prompt from `prompt.md` (untruncated), falling back to `request.task`. */
function readFullPrompt(dir, request) {
  const raw = readBoundedText(path.join(dir, 'prompt.md'), MAX_PROMPT_BYTES);
  if (raw) {
    const marker = raw.indexOf('\nTask:\n');
    if (marker >= 0) {
      const body = raw.slice(marker + 7).trim();
      if (body) return body;
    }
  }
  return typeof request?.task === 'string' ? request.task : '';
}

/** Reads the finished markdown answer written to `result.md` (or custom `status.resultFile`). */
function readResultFile(dir, status) {
  const name = typeof status?.resultFile === 'string' && status.resultFile ? path.basename(status.resultFile) : 'result.md';
  return readBoundedText(path.join(dir, name), MAX_RESULT_BYTES);
}

function relativeToCwd(value, cwd) {
  if (typeof value !== 'string' || !value || !cwd) return value;
  const root = path.resolve(cwd);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (value.startsWith(prefix)) return value.slice(prefix.length);
  return value;
}

// The worker appends complete JSON lines for every vendor (Claude, Codex, Gemini, Copilot).
// A bounded read keeps a large tool result from blocking the extension host.
function readJobLog(dir, agent, cwd, cursor, terminal, emit) {
  let fd;
  try {
    const file = path.join(dir, 'log.jsonl');
    if (!fs.lstatSync(file).isFile()) return true;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
  } catch { return true; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return true;
    const { size } = stat;
    if (cursor.offset >= size) return true;
    const buffer = Buffer.allocUnsafe(Math.min(size - cursor.offset, 512 * 1024));
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, cursor.offset);
    const end = buffer.subarray(0, bytes).lastIndexOf(10) + 1;
    const atEnd = cursor.offset + bytes >= size;
    cursor.offset += terminal && atEnd ? bytes : end || (bytes === buffer.length && !atEnd ? bytes : 0);
    // Lazy require avoids circular load with stream-engine.js.
    const normalizeEvents = (agent === 'copilot' || agent === 'grok') ? null : require('./stream-engine.ts').normalizeEvents;
    const started = cursor.startedTools || (cursor.startedTools = new Set());
    const emitStep = (event) => {
      if (!event || !LOG_EVENT_TYPES.has(event.type)) return;
      if (event.type === 'tool_end' && event.fallbackStart && (!event.toolId || !started.has(event.toolId))) {
        emitStep(event.fallbackStart);
      }
      if (event.type === 'tool_start') {
        if (event.toolId) {
          if (started.has(event.toolId)) return;
          started.add(event.toolId);
        }
        const clean = { ...event };
        if (clean.file) clean.file = relativeToCwd(clean.file, cwd);
        if (clean.command) clean.command = relativeToCwd(clean.command, cwd);
        emit(clean);
        return;
      }
      if (event.type === 'tool_end' && typeof event.output === 'string' && event.output.length > MAX_TOOL_OUTPUT_CHARS) {
        emit({ ...event, output: `${event.output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… (truncated)` });
        return;
      }
      if (event.type === 'delta' && typeof event.text === 'string' && event.text.length > MAX_RESULT_BYTES) {
        emit({ ...event, text: `${event.text.slice(0, MAX_RESULT_BYTES)}\n… (truncated)` });
        return;
      }
      emit(event);
    };
    const chunk = buffer.toString('utf8', 0, terminal && atEnd ? bytes : end);
    let pendingText = null;
    const flushPendingText = () => {
      if (!pendingText) return;
      emitStep(pendingText);
      pendingText = null;
    };
    const emitOrCoalesce = (event) => {
      if (!event || !LOG_EVENT_TYPES.has(event.type)) return;
      if (event.type === 'delta' && typeof event.text === 'string') {
        if (pendingText && (pendingText.text.length + event.text.length) <= MAX_RESULT_BYTES) {
          pendingText.text += event.text;
          return;
        }
        flushPendingText();
        pendingText = { ...event };
        return;
      }
      flushPendingText();
      emitStep(event);
    };
    for (const line of chunk.split('\n')) {
      if (!line.trim()) continue;
      let raw;
      try { raw = JSON.parse(line); } catch { continue; }
      if (raw?.type === 'clanker_notice' && typeof raw.text === 'string' && raw.text.trim()) {
        emitOrCoalesce({ type: 'notice', text: raw.text, ...(raw.kind ? { kind: raw.kind } : {}), ...(raw.detail ? { detail: raw.detail } : {}), agent });
        continue;
      }
      if (agent === 'copilot') {
        if (!/^(tool\.(?:execution_(?:start|complete|partial_result)|shell_output)|skill\.invoked|assistant\.reasoning|session\.warning)$/.test(raw?.type)) continue;
        const event = normalizeCopilot(raw);
        if (event) emitOrCoalesce(event);
        continue;
      }
      if (agent === 'grok') {
        if (!/^(tool_call|tool_call_update|thought|plan|max_turns_reached)$/.test(raw?.type)) continue;
        const normalized = normalizeGrok(raw);
        for (const event of Array.isArray(normalized) ? normalized : normalized ? [normalized] : []) emitOrCoalesce(event);
        continue;
      }
      if (raw?.parent_tool_use_id && raw?.type !== 'tool_progress') continue; // skip nested sub-subagents in Claude logs
      for (const event of normalizeEvents(raw, agent)) {
        if (agent === 'gemini' && event.type === 'tool_end') {
          const step = raw?.step_update;
          if (!event.output && typeof step?.tool_info?.output === 'string') event.output = step.tool_info.output;
          if (typeof step?.duration_seconds === 'number' && Number.isFinite(step.duration_seconds)) {
            event.durationMs = Math.round(step.duration_seconds * 1000);
          }
        }
        emitOrCoalesce(event);
      }
    }
    flushPendingText();
    return cursor.offset >= size;
  } finally { fs.closeSync(fd); }
}

// Poll durable job files so detached workers also survive a host reload.
class BridgeAgents {
  chatId: any;
  emit: any;
  home: any;
  seen: Map<string, any>;
  active: boolean;
  constructor(chatId, emit, { home }: Record<string, any> = {}) { this.chatId = chatId; this.emit = emit; this.home = home; this.seen = new Map(); this.active = false; }
  /** The job folders to look at: the project's own `_work/clanker`, plus every job this chat started under any other --cwd. */
  jobDirs(cwd) {
    const root = path.resolve(cwd, '_work', 'clanker');
    const dirs = new Set(indexedJobs(this.chatId, this.home));
    try { for (const name of fs.readdirSync(root)) dirs.add(path.join(root, name)); } catch { /* no local jobs */ }
    return dirs;
  }
  poll(cwd) {
    if (!this.chatId) return;
    this.active = false;
    const seenThisPoll = new Set();
    for (const dir of this.jobDirs(cwd)) {
      try {
        const request = readJobMetadata(path.join(dir, 'request.json'));
        if (request?.from !== this.chatId) continue;
        const status = readStatus(dir, { readOnly: true });
        const id = `bridge:${dir}`;
        seenThisPoll.add(id);
        const previous = this.seen.get(id);
        const working = status.state === 'queued' || status.state === 'running';
        this.active ||= working;
        const launchedAt = Date.parse(request.createdAt || status.createdAt || status.startedAt) || null;
        const reportedActivityAt = Date.parse(status.lastActivityAt || '') || null;
        const activityAt = reportedActivityAt || Date.parse(status.startedAt || status.updatedAt) || launchedAt;
        const finishedAt = Date.parse(status.finishedAt) || Date.parse(status.updatedAt) || activityAt;
        const base = { id, agent: request.agent, model: request.model, effort: request.effort, external: true };
        if (!previous) {
          this.emit({
            ...base,
            type: 'subagent_start',
            at: launchedAt,
            launchedAt,
            description: request.id,
            subagentType: 'Cross-vendor task',
            prompt: readFullPrompt(dir, request),
            ...(!working ? { historical: true } : {}),
          });
        }
        const cursor = previous || { offset: 0, state: null, startedTools: new Set(), lastActivityAt: activityAt || 0, dir, base, startedAt: launchedAt };
        cursor.dir = dir;
        cursor.base = base;
        cursor.startedAt = Date.parse(status.startedAt || '') || cursor.startedAt || launchedAt;
        this.seen.set(id, cursor);
        const jobCwd = request.cwd || cwd;
        const beforeOffset = cursor.offset;
        let emittedEvents = 0;
        const drained = (!working && cursor.state === status.state)
          || readJobLog(dir, request.agent, jobCwd, cursor, !working, (event) => {
            emittedEvents += 1;
            this.emit({ ...base, type: 'subagent_event', at: working ? activityAt : finishedAt, event });
          });
        if (!drained) this.active = true;
        if (!working && !drained) continue;
        const logGrew = cursor.offset > beforeOffset;
        const activityAdvanced = working && ((reportedActivityAt && reportedActivityAt > (cursor.lastActivityAt || 0)) || (logGrew && !emittedEvents));
        if (cursor.state !== status.state || activityAdvanced) {
          const statusAt = working ? Math.max(activityAt || 0, logGrew ? Date.now() : 0) || activityAt : finishedAt;
          this.emit({ ...base, type: 'subagent_status', at: statusAt, status: working ? 'background' : status.state === 'done' ? 'completed' : status.state === 'cancelled' ? 'stopped' : 'failed' });
          if (statusAt) cursor.lastActivityAt = Math.max(cursor.lastActivityAt || 0, statusAt);
          if (!working && cursor.state !== status.state) {
            const content = readResultFile(dir, status);
            const fallback = status.error ? `${status.state}: ${status.error}` : '';
            const output = content || fallback;
            const durationMs = status.startedAt && status.finishedAt
              ? Math.max(0, Date.parse(status.finishedAt) - Date.parse(status.startedAt))
              : 0;
            this.emit({
              ...base,
              type: 'subagent_end',
              at: finishedAt,
              output,
              error: status.state !== 'done',
              launched: false,
              ...(durationMs ? { durationMs } : {}),
            });
          }
        }
        cursor.state = status.state;
      } catch { /* A worker may be replacing its status file; retry next poll. */ }
    }
    for (const [id, cursor] of this.seen.entries()) {
      if (seenThisPoll.has(id)) continue;
      if (cursor.state !== 'queued' && cursor.state !== 'running') continue;
      const folderGone = !cursor.dir || !fs.existsSync(cursor.dir);
      const metadataGone = !folderGone
        && !fs.existsSync(path.join(cursor.dir, 'request.json'))
        && !fs.existsSync(path.join(cursor.dir, 'status.json'));
      if (!folderGone && !metadataGone) {
        this.active = true;
        continue;
      }
      const finishedAt = Date.now();
      const durationMs = cursor.startedAt ? Math.max(0, finishedAt - cursor.startedAt) : 0;
      this.emit({ ...cursor.base, type: 'subagent_status', at: finishedAt, status: 'completed' });
      this.emit({
        ...cursor.base,
        type: 'subagent_end',
        at: finishedAt,
        output: '',
        error: false,
        launched: false,
        ...(durationMs ? { durationMs } : {}),
      });
      cursor.state = 'done';
      cursor.lastActivityAt = Math.max(cursor.lastActivityAt || 0, finishedAt);
    }
  }
}
module.exports = { BridgeAgents, readJobLog, readResultFile, readFullPrompt };

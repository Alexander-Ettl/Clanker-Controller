'use strict';

// Small pieces the editor's scheduler and the headless runner both need, kept out of extension.js (which needs `vscode`).

const { RECORDED_OUTPUT_CHARS } = require('./chat-transcript.ts');
const { quotaFor } = require('./model-catalog.ts');
const { stopTarget } = require('../webview-src/scripts/tool-format.ts');
const { randomUUID } = require('node:crypto');
const { buildRunTelemetry } = require('./run-telemetry.ts');

const hostBuild = require('./paths.ts').hostBuild();

function scheduledTiming(task) {
  // Deliberate scheduling and backoff are not time spent ready in the queue.
  const ready = [task.createdAt, task.notBefore, task.dispatchTime, task.retryAfter]
    .map(value => Date.parse(value)).filter(Number.isFinite);
  return { scheduled: true, historyQueuedAt: ready.length ? Math.max(...ready) : undefined, retryCount: task.retryCount };
}

function recordDispatch(reply, message, previous, planningAt, now = Date.now()) {
  if (!reply || reply.historyMetrics) return;
  const queuedAt = message.historyQueuedAt;
  const queued = message.queued || message.scheduled || Number.isFinite(queuedAt);
  const retry = message.retry === true || message.fromConnectionRetry || message.retryOf;
  const parent = message.retryOf || message.followUpOf || previous?.historyRunId;
  const kind = retry ? 'retry' : message.postTurnMeta?.mode === 'command' ? 'autoFix'
    : message.postTurnMeta ? 'skill' : queued || message.pipelineBuild || message.questionAnswer || reply.compact ? null
    : /^(?:no[,!]|actually[, ]|that (?:didn't|did not|doesn't|does not) work|still (?:broken|fails|not working)|please (?:undo|revert)|try again\b)/i.test(String(message.text || '').trim()) ? 'possibleCorrection' : null;
  reply.historyMetrics = {
    build: hostBuild, dispatchedAt: now,
    queueMs: !queued ? 0 : Number.isSafeInteger(queuedAt) && queuedAt > 0 && queuedAt <= planningAt ? planningAt - queuedAt : null,
    setupMs: planningAt <= now ? now - planningAt : null,
    scheduled: !!message.scheduled, queued: !!queued, engineRetries: 0, steers: 0,
    retryCount: Number.isSafeInteger(message.retryCount) && message.retryCount >= 0 ? message.retryCount
      : retry ? (previous?.historyMetrics?.retryCount || 0) + 1 : 0,
    ...(kind && parent ? { followUpOf: parent, followUpKind: kind } : {}),
  };
}

function observeRunEvent(reply, event, now = Date.now()) {
  const metrics = reply?.historyMetrics;
  if (!metrics || (event.agent && reply.agent && event.agent !== reply.agent)) return;
  if (event.type === 'delta' && !event.fallback && typeof event.text === 'string' && event.text.trim()
    && metrics.firstTextMs == null && now >= metrics.dispatchedAt) metrics.firstTextMs = now - metrics.dispatchedAt;
  if (event.type === 'notice' && /upstream is unavailable\. Retrying/i.test(event.text || '')) metrics.engineRetries++;
  if (event.type === 'upstream_error' && Number.isSafeInteger(event.retries)) {
    metrics.engineRetries = Math.max(metrics.engineRetries, event.retries);
  }
}

/** A fork copies these fields. Reattaching to a live reply must keep its original identity and clock. */
function recordRunStart(reply, now = Date.now()) {
  reply.historyRunId ??= randomUUID();
  reply.historyStartedAt ??= now;
  reply.hostVersion ??= require('../package.json').version;
  return reply.historyStartedAt;
}

function recordScheduledTelemetry(reply, event, failed, messages = []) {
  if (event.usage) reply.usage = event.usage;
  if (event.totalTokens) reply.tokens = event.totalTokens;
  const tokenUsage = reply.agent === 'gemini'
    ? require('./api-cost.ts').agyTurnUsage(messages, reply, event.usage, event.totalTokens)
    : event.usage || event.totalTokens;
  reply.runTelemetry = buildRunTelemetry({
    tokenUsage,
    startedAt: reply.historyStartedAt, endedAt: Date.now(), agent: reply.agent, model: reply.modelId,
    interrupted: event.interrupted, error: failed || event.error, stopReason: event.stopReason,
    quotaLimited: Boolean(event.limitError || event.capStop || event.capBlocked),
    timedOut: event.timedOut, maxTurns: event.maxTurns,
  });
}

/** Provider IDs can start over on the next turn. Late completions must not rewrite a previous run. */
function currentTool(chat, toolId) {
  if (!toolId) return;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const entry = chat.messages[i];
    if (entry.role === 'assistant' || entry.role === 'user') break;
    if (entry.role === 'tool' && entry.event?.toolId === toolId) return entry;
  }
}

function recordToolStart(chat, reply, event, replay = false) {
  const existing = (event.update || replay) && currentTool(chat, event.toolId);
  if (existing) {
    existing.event = { ...existing.event, ...event };
    existing.done = Boolean(event.done);
    return;
  }
  if (!Number.isFinite(event.startedAt)) event.startedAt = Date.now();
  chat.messages.push({ role: 'tool', historyRunId: reply?.historyRunId, event, offset: reply?.text.length,
    done: Boolean(event.done), startedAt: event.startedAt });
}

const STOP_TOOL = /^(?:task_?stop|kill_?(?:shell|bash))$/i;
const THOUGHT_MAX_CHARS = 16384; // 16 KiB per thought fold; head + tail preserves both opening premise and conclusion
const THOUGHT_HEAD_CHARS = 12288;
const THOUGHT_TAIL_CHARS = 4096;

/** Caps a persisted thought to THOUGHT_MAX_CHARS on clean char boundaries, keeping head and tail. */
function capThoughtText(text) {
  const raw = String(text || '');
  if (raw.length <= THOUGHT_MAX_CHARS) return { text: raw, truncated: 0 };
  const head = raw.slice(0, THOUGHT_HEAD_CHARS).trimEnd();
  const tail = raw.slice(-THOUGHT_TAIL_CHARS).trimStart();
  return { text: `${head}\n\n…\n\n${tail}`, truncated: raw.length };
}

/**
 * Records a streaming or discrete thought event into `chat.messages` as a `role: 'thought'` entry interleaved by reply
 * offset. Returns the active thought entry (or null if skipped, e.g. whitespace-only or compaction turn).
 */
function recordThought(chat, activeThought, event, { reply = null, now = Date.now() } = {}) {
  if (!chat || !Array.isArray(chat.messages) || reply?.compact) return activeThought || null;
  const chunk = String(event?.text || '');
  if (!chunk) return activeThought || null;
  if (!activeThought) {
    if (!chunk.trim()) return null;
    const entry = {
      role: 'thought',
      text: chunk,
      agent: event?.agent || reply?.agent || undefined,
      offset: reply ? String(reply.text || '').length : 0,
      startedAt: Number.isFinite(event?.startedAt) ? event.startedAt : now,
      done: false,
    };
    if (!entry.agent) delete entry.agent;
    chat.messages.push(entry);
    return entry;
  }
  const sep = event?.discrete && activeThought.text && !activeThought.text.endsWith('\n') && !chunk.startsWith('\n') ? '\n\n' : '';
  activeThought.text += sep + chunk;
  return activeThought;
}

/** Finalizes an open thought entry (on delta, tool_start, turn_complete, or interrupt). Removes whitespace-only entries. */
function finishThought(chat, activeThought, { now = Date.now(), interrupted = false } = {}) {
  if (!activeThought) return null;
  const raw = String(activeThought.text || '');
  if (!raw.trim()) {
    const idx = chat?.messages ? chat.messages.lastIndexOf(activeThought) : -1;
    if (idx >= 0) chat.messages.splice(idx, 1);
    return null;
  }
  const capped = capThoughtText(raw);
  activeThought.text = capped.text;
  if (capped.truncated) activeThought.truncated = capped.truncated;
  activeThought.done = true;
  if (interrupted) activeThought.interrupted = true;
  if (!Number.isFinite(activeThought.durationMs) && Number.isFinite(activeThought.startedAt)) {
    activeThought.durationMs = Math.max(0, now - activeThought.startedAt);
  }
  return null;
}

function recordProviderNotice(chat, event, reply) {
  const previous = chat.messages.findLast(entry => entry.role === 'user' ||
    (entry.event?.type === event.type && entry.event.agent === event.agent && entry.event.text === event.text && entry.event.url === event.url));
  if (previous?.event?.type === event.type) return false;
  chat.messages.push({ role: 'tool', event, offset: reply?.text.length, done: true });
  return true;
}

/** Marks a recorded tool step finished and keeps its (capped) output, diff and duration. */
function recordToolEnd(chat, event) {
  const step = currentTool(chat, event.toolId);
  if (!step) return;
  const startedAt = step.startedAt ?? step.event?.startedAt;
  step.finishedAt = Date.now();
  const supplied = Number.isFinite(event.durationMs);
  const durationMs = supplied ? event.durationMs : (Number.isFinite(startedAt) ? Math.max(0, step.finishedAt - startedAt) : undefined);
  if (Number.isFinite(durationMs)) step.durationSource = supplied ? 'event' : 'host';
  step.outputChars = String(event.output || '').length;
  step.outputTruncated = step.outputChars > RECORDED_OUTPUT_CHARS;
  if (Number.isFinite(durationMs)) { step.durationMs = durationMs; event.durationMs = durationMs; }
  step.done = true;
  step.error = Boolean(event.error);
  const stopped = STOP_TOOL.test(String(step.event?.name || '')) ? stopTarget(event.output, step.event?.command || '') : '';
  const command = stopped || event.command;
  step.event = { ...step.event, ...(event.name ? { name: event.name } : {}), ...(command ? { command } : {}), ...(Number.isFinite(durationMs) ? { durationMs } : {}), ...(event.livePreview ? { livePreview: event.livePreview } : {}), output: String(event.output || '').slice(0, RECORDED_OUTPUT_CHARS), diff: event.diff || step.event.diff, ...(Number.isInteger(event.exitCode) ? { exitCode: event.exitCode } : {}) };
  return step;
}

/**
 * True when the model behind a task (or an agent name) has usage left. A missing number (an API key, an agent without a usage
 * display, a reading that failed) never blocks Antigravity, nor a prompt whose own time has come: it is sent as if you had
 * pressed Send. Only a prompt that waits for a reset nobody can date stays.
 */
function quotaAvailable(quotas, modelOrTask, enabledAgents = null) {
  const agent = typeof modelOrTask === 'string' ? modelOrTask : modelOrTask?.model;
  if (agent === 'auto') {
    const { MODEL_CATALOG } = require('./model-catalog.ts');
    const candidates = MODEL_CATALOG.filter((entry) => !enabledAgents || enabledAgents.includes(entry.agent));
    if (candidates.length) return candidates.some((entry) => quotaAvailable(quotas, { ...modelOrTask, model: entry.agent, modelId: entry.id }));
    const agents = Array.isArray(enabledAgents) && enabledAgents.length ? enabledAgents : Object.keys(quotas || {});
    return agents.some((name) => name !== 'auto' && quotaAvailable(quotas, { ...modelOrTask, model: name, modelId: '' }));
  }
  const quota = typeof modelOrTask === 'string' ? quotas?.[agent] : quotaFor(quotas, modelOrTask?.modelId, agent);
  if (agent === 'gemini') {
    const { getCurrent: geminiApiKeys } = require('./gemini-api-keys.ts');
    const modelId = typeof modelOrTask === 'string' ? '' : (modelOrTask?.modelId || modelOrTask?.model || '');
    if (geminiApiKeys()?.hasAvailableBudget(modelId, { source: 'scheduled' })) return true;
  }
  if (quota?.secondary?.remaining === 0) return false;
  if (typeof quota?.remaining === 'number') return quota.remaining > 0;
  return agent === 'gemini' || modelOrTask?.dispatchTrigger === 'fixed-time' || Date.parse(modelOrTask?.notBefore) <= Date.now();
}

/**
 * Returns active runs sharing the same provider + account so account-wide quota telemetry
 * explicitly flags concurrent runs and never misattributes account usage to one run.
 */
function activeAccountRuns(runs, { agent, accountId = 'default', includeRun = null }: Record<string, any> = {}) {
  const targetAgent = String(agent || '').trim();
  const targetAccount = String(accountId || 'default').trim() || 'default';
  if (!targetAgent) return includeRun ? [includeRun] : [];
  const matches = [];
  const seen = new Set();
  for (const run of runs || []) {
    if (!run || seen.has(run)) continue;
    const isSelf = includeRun && run === includeRun;
    if (!isSelf && !run.turn && !run.starting) continue;
    const runAgent = String(run.turnAgent || run.turn?.agentId || run.activeAssistantMessage?.agent || '').trim();
    const runAccount = String(run.turnAccountId || 'default').trim() || 'default';
    if (runAgent === targetAgent && runAccount === targetAccount) {
      seen.add(run);
      matches.push(run);
    }
  }
  if (includeRun && !seen.has(includeRun)) matches.push(includeRun);
  return matches;
}

/** Updates peak concurrent run count across all active runs sharing `(agent, accountId)`. */
function noteConcurrentAccountRuns(runs, targetRun, { agent, accountId = 'default' }: Record<string, any> = {}) {
  const matching = activeAccountRuns(runs, { agent, accountId, includeRun: targetRun });
  const count = Math.max(1, matching.length);
  for (const run of matching) {
    if (run && typeof run === 'object') {
      run.turnPeakConcurrentRuns = Math.max(Number(run.turnPeakConcurrentRuns) || 1, count);
    }
  }
  return count;
}

/** Final concurrent run count for `targetRun`: max of peak overlap during the turn and live active peers. */
function countConcurrentAccountRuns(runs, targetRun, { agent, accountId = 'default' }: Record<string, any> = {}) {
  const live = activeAccountRuns(runs, { agent, accountId, includeRun: targetRun }).length;
  return Math.max(1, Number(targetRun?.turnPeakConcurrentRuns) || 1, live);
}

/** Attaches persisted per-run telemetry to an assistant reply record. */
function attachRunTelemetry(reply, telemetry) {
  if (!reply || !telemetry || typeof telemetry !== 'object') return null;
  reply.runTelemetry = telemetry;
  return telemetry;
}

/** Records a non-interrupting mid-turn user message / side question in `chat.messages` at the active reply's text offset. */
function recordSideExchange(chat, reply, { id, prompt, mode = 'side_question', agent = '', modelLabel = '', at = new Date().toISOString() }: Record<string, any> = {}) {
  if (!chat || !Array.isArray(chat.messages) || !id) return null;
  const existing = chat.messages.findLast((entry) => entry?.role === 'side_exchange' && entry.id === id);
  if (existing) return existing;
  const entry: Record<string, any> = {
    role: 'side_exchange',
    id: String(id),
    prompt: String(prompt || ''),
    mode: mode === 'steer' ? 'steer' : 'side_question',
    status: 'running',
    at: at || new Date().toISOString(),
    offset: reply ? String(reply.text || '').length : 0,
  };
  if (agent) entry.agent = String(agent);
  if (modelLabel) entry.modelLabel = String(modelLabel);
  if (reply?.historyRunId) entry.historyRunId = reply.historyRunId;
  chat.messages.push(entry);
  return entry;
}

/** Updates a persisted `role: 'side_exchange'` entry as it delivers, streams, finishes, or errors. */
function updateSideExchange(chat, id, patch: Record<string, any> = {}) {
  if (!chat || !Array.isArray(chat.messages) || !id) return null;
  const entry = chat.messages.findLast((item) => item?.role === 'side_exchange' && item.id === id);
  if (!entry) return null;
  if (typeof patch.status === 'string' && patch.status) entry.status = patch.status;
  if (typeof patch.modelLabel === 'string' && patch.modelLabel) entry.modelLabel = patch.modelLabel;
  if (typeof patch.note === 'string' && patch.note) entry.note = patch.note;
  if (typeof patch.delta === 'string' && patch.delta) entry.answer = `${entry.answer || ''}${patch.delta}`;
  if (typeof patch.answer === 'string' && patch.answer) entry.answer = patch.answer;
  if (typeof patch.error === 'string' && patch.error) entry.error = patch.error;
  return entry;
}

/** Removes a temporary `role: 'side_exchange'` entry (e.g. when the side model escalates to interrupting the main turn). */
function removeSideExchange(chat, id) {
  if (!chat || !Array.isArray(chat.messages) || !id) return false;
  const idx = chat.messages.findLastIndex((item) => item?.role === 'side_exchange' && item.id === id);
  if (idx < 0) return false;
  chat.messages.splice(idx, 1);
  return true;
}

module.exports = {
  recordDispatch,
  scheduledTiming,
  observeRunEvent,
  recordRunStart,
  recordScheduledTelemetry,
  recordToolStart,
  recordProviderNotice,
  recordToolEnd,
  recordThought,
  finishThought,
  recordSideExchange,
  updateSideExchange,
  removeSideExchange,
  capThoughtText,
  THOUGHT_MAX_CHARS,
  quotaAvailable,
  activeAccountRuns,
  noteConcurrentAccountRuns,
  countConcurrentAccountRuns,
  attachRunTelemetry,
};

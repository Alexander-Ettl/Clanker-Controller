'use strict';

// Small pieces the editor's scheduler and the headless runner both need, kept out of extension.js (which needs `vscode`).

const { RECORDED_OUTPUT_CHARS } = require('./chat-transcript.ts');
const { quotaFor } = require('./model-catalog.ts');
const { stopTarget } = require('../webview-src/scripts/tool-format.ts');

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
  if (!event.toolId) return;
  const step = chat.messages.findLast(entry => entry.role === 'tool' && entry.event?.toolId === event.toolId);
  if (!step) return;
  const startedAt = step.startedAt ?? step.event?.startedAt;
  const durationMs = Number.isFinite(event.durationMs) ? event.durationMs : (Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : undefined);
  if (Number.isFinite(durationMs)) { step.durationMs = durationMs; event.durationMs = durationMs; }
  step.done = true;
  step.error = Boolean(event.error);
  const stopped = STOP_TOOL.test(String(step.event?.name || '')) ? stopTarget(event.output, step.event?.command || '') : '';
  const command = stopped || event.command;
  step.event = { ...step.event, ...(event.name ? { name: event.name } : {}), ...(command ? { command } : {}), ...(Number.isFinite(durationMs) ? { durationMs } : {}), ...(event.livePreview ? { livePreview: event.livePreview } : {}), output: String(event.output || '').slice(0, RECORDED_OUTPUT_CHARS), diff: event.diff || step.event.diff, ...(Number.isInteger(event.exitCode) ? { exitCode: event.exitCode } : {}) };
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

module.exports = {
  recordProviderNotice,
  recordToolEnd,
  recordThought,
  finishThought,
  capThoughtText,
  THOUGHT_MAX_CHARS,
  quotaAvailable,
  activeAccountRuns,
  noteConcurrentAccountRuns,
  countConcurrentAccountRuns,
  attachRunTelemetry,
};

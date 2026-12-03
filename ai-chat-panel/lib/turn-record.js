'use strict';

// Small pieces the editor's scheduler and the headless runner both need, kept out of extension.js (which needs `vscode`).

const { RECORDED_OUTPUT_CHARS } = require('./chat-transcript.js');
const { quotaFor } = require('./model-catalog.js');
const { stopTarget } = require('../media/tool-format.js');

const STOP_TOOL = /^(?:task_?stop|kill_?(?:shell|bash))$/i;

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

/** True when the model behind a task (or an agent name) has usage left. A missing live Antigravity number never blocks it. */
function quotaAvailable(quotas, modelOrTask, enabledAgents = null) {
  const agent = typeof modelOrTask === 'string' ? modelOrTask : modelOrTask?.model;
  if (agent === 'auto') {
    const { MODEL_CATALOG } = require('./model-catalog.js');
    const candidates = MODEL_CATALOG.filter((entry) => !enabledAgents || enabledAgents.includes(entry.agent));
    if (candidates.length) return candidates.some((entry) => quotaAvailable(quotas, { model: entry.agent, modelId: entry.id }));
    const agents = Array.isArray(enabledAgents) && enabledAgents.length ? enabledAgents : Object.keys(quotas || {});
    return agents.some((name) => name !== 'auto' && quotaAvailable(quotas, name));
  }
  const quota = typeof modelOrTask === 'string' ? quotas?.[agent] : quotaFor(quotas, modelOrTask?.modelId, agent);
  if (quota?.secondary?.remaining === 0) return false;
  return agent === 'gemini' && typeof quota?.remaining !== 'number'
    ? true // no live Antigravity number: never block it
    : typeof quota?.remaining === 'number' && quota.remaining > 0;
}

module.exports = { recordProviderNotice, recordToolEnd, quotaAvailable };

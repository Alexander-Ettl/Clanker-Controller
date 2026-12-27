'use strict';

// Compact per-chat subagent persistence and hydration.
// Reduces a ChatRun's in-memory `subagentLog` into a bounded snapshot (`chat.subagents`)
// saved alongside the chat JSON, and hydrates it back into settled synthetic replay events
// when the chat is reloaded after a VS Code restart or idle cache eviction.

const MAX_SUBAGENTS = 24;
const MAX_EVENTS_PER_AGENT = 60;
const MAX_SNAPSHOT_BYTES = 220 * 1024;
const MAX_TOOL_OUTPUT_BYTES = 4096;
const MAX_TEXT_FIELD_BYTES = 8192;
const MAX_ERROR_SUMMARY_BYTES = 512;

const LEGACY_BRIDGE_RESULT_RE = /^(?:done|failed|cancelled)(?::[^\n]*)?\nResult:\s+\S+result\.md\s*$/i;
const SETTLED_STATUSES = new Set(['done', 'failed', 'stopped', 'ended']);
const STATUS_MAP: Record<string, PersistedSubagentStatus> = {
  background: 'background',
  completed: 'done',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
  killed: 'stopped',
  ended: 'ended',
};

type AnyRecord = Record<string, any>;
type PersistedSubagentStatus = 'running' | 'background' | 'done' | 'failed' | 'stopped' | 'ended';
type SettledSubagentStatus = 'done' | 'failed' | 'stopped' | 'ended';

interface PersistedSubagent {
  id: string;
  agent: string;
  model?: string;
  effort?: string;
  description?: string;
  subagentType?: string;
  prompt?: string;
  external?: boolean;
  launchedAt?: number;
  lastAt?: number;
  durationMs?: number;
  status: PersistedSubagentStatus;
  error?: boolean;
  errorSummary?: string;
  output?: string;
  events: AnyRecord[];
}

interface SnapshotOptions {
  maxSubagents?: number;
  maxEventsPerAgent?: number;
  maxBytes?: number;
  maxToolOutputBytes?: number;
  maxTextFieldBytes?: number;
}

function truncateUtf8(value: unknown, maxBytes: number): string {
  const str = typeof value === 'string' ? value : '';
  if (!str || maxBytes <= 0) return '';
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  const suffix = maxBytes >= 32 ? '\n… [truncated]' : '…';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBytes);
  if (budget === 0) return suffix.slice(0, maxBytes);
  let lo = 0;
  let hi = Math.min(str.length, budget);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= budget) lo = mid;
    else hi = mid - 1;
  }
  // Avoid leaving an orphaned high UTF-16 surrogate at the cut boundary.
  if (lo > 0) {
    const code = str.charCodeAt(lo - 1);
    if (code >= 0xd800 && code <= 0xdbff) lo -= 1;
  }
  return str.slice(0, lo) + suffix;
}

function isSettledStatus(status: unknown): status is SettledSubagentStatus {
  return typeof status === 'string' && SETTLED_STATUSES.has(status);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function compactInnerEvent(
  raw: AnyRecord,
  fallbackAt: number | undefined,
  maxToolOutputBytes: number,
  maxTextFieldBytes: number,
): AnyRecord | null {
  if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string') return null;
  if (raw.type === 'delta' && LEGACY_BRIDGE_RESULT_RE.test(String(raw.text || '').trim())) return null;
  const out: AnyRecord = { ...raw };
  const at = finiteNumber(raw.at) ?? fallbackAt;
  if (at !== undefined) out.at = at;

  if (raw.type === 'tool_start' || raw.type === 'tool_end' || raw.type === 'tool_progress') {
    for (const key of ['output', 'diff', 'stdout', 'stderr', 'content', 'result', 'command']) {
      if (typeof out[key] === 'string') out[key] = truncateUtf8(out[key], maxToolOutputBytes);
    }
    if (typeof out.summary === 'string') out.summary = truncateUtf8(out.summary, 512);
    if (typeof out.title === 'string') out.title = truncateUtf8(out.title, 256);
    return out;
  }

  for (const key of ['text', 'detail', 'output']) {
    if (typeof out[key] === 'string') out[key] = truncateUtf8(out[key], maxTextFieldBytes);
  }
  return out;
}

function stripEmptyFields(entry: PersistedSubagent): PersistedSubagent {
  const clean: PersistedSubagent = {
    id: entry.id,
    agent: entry.agent || 'claude',
    status: entry.status,
    events: entry.events,
  };
  if (entry.model) clean.model = entry.model;
  if (entry.effort) clean.effort = entry.effort;
  if (entry.description) clean.description = entry.description;
  if (entry.subagentType) clean.subagentType = entry.subagentType;
  if (entry.prompt) clean.prompt = entry.prompt;
  if (entry.external) clean.external = true;
  if (entry.launchedAt !== undefined) clean.launchedAt = entry.launchedAt;
  if (entry.lastAt !== undefined) clean.lastAt = entry.lastAt;
  if (entry.durationMs !== undefined) clean.durationMs = entry.durationMs;
  if (entry.error) clean.error = true;
  if (entry.errorSummary) clean.errorSummary = entry.errorSummary;
  if (entry.output) clean.output = entry.output;
  return clean;
}

function enforceByteBudget(agents: PersistedSubagent[], maxBytes: number): PersistedSubagent[] {
  const itemSize = (item: PersistedSubagent) => Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
  const sizes = agents.map(itemSize);
  let total = 2 + sizes.reduce((sum, n) => sum + n, 0);
  if (total <= maxBytes) return agents;

  // Phase 1: Trim oldest events from whichever agent currently holds the most events. Each event is measured once:
  // measuring the whole agent again after every cut took the extension host over a second on a long chat.
  const eventSizes: Array<number[] | undefined> = [];
  while (total > maxBytes) {
    let bestIdx = -1;
    let bestLen = 0;
    for (let i = 0; i < agents.length; i++) {
      if (agents[i].events.length > bestLen) {
        bestLen = agents[i].events.length;
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || bestLen === 0) break;
    const events = agents[bestIdx].events;
    const known = eventSizes[bestIdx] ||= events.map((event) => Buffer.byteLength(JSON.stringify(event), 'utf8'));
    const drop = Math.max(1, Math.min(bestLen, Math.ceil(bestLen * 0.25)));
    events.splice(0, drop);
    // Every dropped event takes its comma along, except the last one of an emptied list.
    const freed = known.splice(0, drop).reduce((sum, n) => sum + n, 0) + drop - (events.length ? 0 : 1);
    total -= freed;
    sizes[bestIdx] -= freed;
  }

  // Phase 2: Progressively tighten oversized prompt/output strings if still over budget.
  for (const cap of [2048, 1024, 512, 256]) {
    if (total <= maxBytes) break;
    for (let i = 0; i < agents.length; i++) {
      const item = agents[i];
      if (!item.output && !item.prompt) continue;
      if (item.output) item.output = truncateUtf8(item.output, cap);
      if (item.prompt) item.prompt = truncateUtf8(item.prompt, cap);
      const nextSize = itemSize(item);
      total += nextSize - sizes[i];
      sizes[i] = nextSize;
      if (total <= maxBytes) break;
    }
  }

  // Phase 3: Drop oldest subagents if still over budget.
  while (agents.length > 1 && total > maxBytes) {
    agents.shift();
    total -= sizes.shift() || 0;
  }

  // Phase 4: Last-resort clamp on a single remaining entry.
  if (agents.length === 1 && Buffer.byteLength(JSON.stringify(agents), 'utf8') > maxBytes) {
    const only = agents[0];
    only.events = [];
    delete only.output;
    delete only.prompt;
    if (only.description) only.description = truncateUtf8(only.description, 256);
    if (only.errorSummary) only.errorSummary = truncateUtf8(only.errorSummary, 128);
  }
  return agents;
}

/**
 * Reduces a ChatRun's `subagentLog` into a compact, bounded array suitable for saving in `chat.subagents`.
 */
function buildSubagentSnapshot(log: AnyRecord[], options: SnapshotOptions = {}): PersistedSubagent[] {
  if (!Array.isArray(log) || !log.length) return [];
  const maxSubagents = Math.max(1, options.maxSubagents ?? MAX_SUBAGENTS);
  const maxEventsPerAgent = Math.max(1, options.maxEventsPerAgent ?? MAX_EVENTS_PER_AGENT);
  const maxBytes = Math.max(512, options.maxBytes ?? MAX_SNAPSHOT_BYTES);
  const maxToolOutputBytes = Math.max(128, options.maxToolOutputBytes ?? MAX_TOOL_OUTPUT_BYTES);
  const maxTextFieldBytes = Math.max(256, options.maxTextFieldBytes ?? MAX_TEXT_FIELD_BYTES);

  const byId = new Map<string, PersistedSubagent>();

  const getOrCreate = (id: string, at: number | undefined, provider?: string): PersistedSubagent => {
    let entry = byId.get(id);
    if (!entry) {
      entry = {
        id,
        agent: provider || 'claude',
        status: 'running',
        ...(at !== undefined ? { lastAt: at } : {}),
        events: [],
      };
      byId.set(id, entry);
    }
    return entry;
  };

  for (const event of log) {
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') continue;
    const at = finiteNumber(event.at);

    if (event.type === 'subagent_settle') {
      for (const entry of byId.values()) {
        if (entry.status !== 'running' || entry.external) continue;
        entry.status = event.interrupted ? 'stopped' : 'done';
        if (at !== undefined) entry.lastAt = Math.max(entry.lastAt || 0, at);
      }
      continue;
    }

    const id = typeof event.id === 'string' && event.id.trim() ? event.id : '';
    if (!id) continue;
    if (event.type === 'subagent_status' && !byId.has(id)) continue;

    const existed = byId.has(id);
    const provider = typeof event.agent === 'string' && event.agent.trim() ? event.agent.trim() : undefined;
    const entry = getOrCreate(id, at, provider);
    if (provider) entry.agent = provider;
    if (typeof event.model === 'string' && event.model.trim()) entry.model = event.model.trim();
    if (typeof event.effort === 'string' && event.effort.trim()) entry.effort = event.effort.trim();
    if (event.external) entry.external = true;

    if (event.type === 'subagent_start') {
      const alreadySettled = existed && isSettledStatus(entry.status);
      const launchedAt = finiteNumber(event.launchedAt) ?? at;
      if (launchedAt !== undefined && (!entry.launchedAt || event.launchedAt !== undefined)) {
        entry.launchedAt = launchedAt;
      }
      if (!alreadySettled) {
        if (at !== undefined) entry.lastAt = Math.max(entry.lastAt || 0, at);
        if (typeof event.description === 'string' && event.description.trim()) entry.description = truncateUtf8(event.description.trim(), 512);
        if (typeof event.subagentType === 'string' && event.subagentType.trim()) entry.subagentType = truncateUtf8(event.subagentType.trim(), 128);
        entry.status = event.historical ? 'done' : 'running';
      } else {
        if (!entry.description && typeof event.description === 'string' && event.description.trim()) entry.description = truncateUtf8(event.description.trim(), 512);
        if (!entry.subagentType && typeof event.subagentType === 'string' && event.subagentType.trim()) entry.subagentType = truncateUtf8(event.subagentType.trim(), 128);
      }
      if (!entry.prompt && typeof event.prompt === 'string' && event.prompt.trim()) {
        entry.prompt = truncateUtf8(event.prompt, maxToolOutputBytes);
      }
      continue;
    }

    if (event.type === 'subagent_event') {
      const compacted = compactInnerEvent(event.event, at, maxToolOutputBytes, maxTextFieldBytes);
      if (!compacted) continue;
      if (at !== undefined && at > (entry.lastAt || 0)) entry.lastAt = at;

      if (compacted.type === 'task') {
        if (!entry.prompt && typeof compacted.text === 'string' && compacted.text.trim()) {
          entry.prompt = truncateUtf8(compacted.text, maxToolOutputBytes);
        }
        continue;
      }

      if (compacted.type === 'thought' && compacted.text && entry.events.some((e) => e.type === 'thought' && e.text === compacted.text)) {
        continue;
      }
      if (compacted.type === 'tool_start' && compacted.toolId && entry.events.some((e) => e.type === 'tool_start' && e.toolId === compacted.toolId)) {
        continue;
      }
      if (compacted.type === 'tool_end' && compacted.toolId && entry.events.some((e) => e.type === 'tool_end' && e.toolId === compacted.toolId)) {
        continue;
      }

      const prev = entry.events[entry.events.length - 1];
      if (
        prev
        && compacted.type === 'delta'
        && prev.type === 'delta'
        && typeof prev.text === 'string'
        && typeof compacted.text === 'string'
      ) {
        prev.text = truncateUtf8(prev.text + compacted.text, maxTextFieldBytes);
        if (compacted.at !== undefined) prev.at = compacted.at;
        continue;
      }
      if (
        prev
        && compacted.type === 'tool_progress'
        && prev.type === 'tool_progress'
        && compacted.toolId
        && prev.toolId === compacted.toolId
      ) {
        entry.events[entry.events.length - 1] = compacted;
        continue;
      }
      entry.events.push(compacted);
      continue;
    }

    if (event.type === 'subagent_end') {
      if (at !== undefined) entry.lastAt = Math.max(entry.lastAt || 0, at);
      entry.status = event.launched ? 'background' : event.error ? 'failed' : 'done';
      entry.error = Boolean(event.error);
      const dur = finiteNumber(event.durationMs);
      if (dur !== undefined) entry.durationMs = dur;
      if (!event.launched && typeof event.output === 'string' && event.output.trim()) {
        entry.output = truncateUtf8(event.output, maxTextFieldBytes);
      }
      continue;
    }

    if (event.type === 'subagent_status') {
      const mapped = STATUS_MAP[String(event.status || '').toLowerCase()];
      if (mapped) {
        entry.status = mapped;
        if (mapped === 'failed' && typeof event.summary === 'string' && event.summary.trim()) {
          entry.errorSummary = truncateUtf8(event.summary.trim(), MAX_ERROR_SUMMARY_BYTES);
          entry.error = true;
        } else if (mapped !== 'failed') {
          delete entry.errorSummary;
        }
        if (at !== undefined && at > (entry.lastAt || 0)) entry.lastAt = at;
      }
    }
  }

  let list = [...byId.values()];
  if (list.length > maxSubagents) {
    list = list.slice(-maxSubagents);
  }
  const cleaned = list.map((entry) => {
    if (entry.events.length > maxEventsPerAgent) {
      entry.events = entry.events.slice(-maxEventsPerAgent);
    }
    return stripEmptyFields(entry);
  });

  return enforceByteBudget(cleaned, maxBytes);
}

/**
 * Hydrates a persisted `chat.subagents` snapshot back into synthetic `subagentLog` replay events.
 * Every hydrated agent is guaranteed to end in a settled state (`done` | `failed` | `stopped` | `ended`)
 * so restored chats never display stuck spinners.
 */
function hydrateSubagentLog(snapshot: PersistedSubagent[]): AnyRecord[] {
  if (!Array.isArray(snapshot) || !snapshot.length) return [];
  const events: AnyRecord[] = [];

  for (const item of snapshot) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim()) continue;
    const provider = typeof item.agent === 'string' && item.agent.trim() ? item.agent.trim() : 'claude';
    const launchedAt = finiteNumber(item.launchedAt);
    const lastAt = finiteNumber(item.lastAt) ?? launchedAt;
    const startAt = launchedAt ?? lastAt;
    const endAt = lastAt ?? launchedAt;
    const settledStatus: SettledSubagentStatus = isSettledStatus(item.status) ? item.status : 'ended';

    const startEvent: AnyRecord = {
      type: 'subagent_start',
      historical: true,
      id: item.id,
      agent: provider,
      ...(item.model ? { model: item.model } : {}),
      ...(item.effort ? { effort: item.effort } : {}),
      ...(item.description ? { description: item.description } : {}),
      ...(item.subagentType ? { subagentType: item.subagentType } : {}),
      ...(item.prompt ? { prompt: item.prompt } : {}),
      ...(item.external ? { external: true } : {}),
      ...(launchedAt !== undefined ? { launchedAt } : {}),
      ...(startAt !== undefined ? { at: startAt } : {}),
    };
    events.push(startEvent);

    const innerEvents = Array.isArray(item.events) ? item.events : [];
    const endedToolIds = new Set<string>();
    for (const ev of innerEvents) {
      if (ev?.type === 'tool_end' && typeof ev.toolId === 'string' && ev.toolId) {
        endedToolIds.add(ev.toolId);
      }
    }

    for (const rawEv of innerEvents) {
      if (!rawEv || typeof rawEv !== 'object' || typeof rawEv.type !== 'string') continue;
      // Ensure any tool_start whose tool_end was not captured does not spin forever after reload.
      const ev = rawEv.type === 'tool_start' && (!rawEv.toolId || !endedToolIds.has(rawEv.toolId))
        ? { ...rawEv, done: true }
        : rawEv;
      const evAt = finiteNumber(rawEv.at) ?? endAt;
      events.push({
        type: 'subagent_event',
        id: item.id,
        agent: provider,
        ...(item.external ? { external: true } : {}),
        ...(evAt !== undefined ? { at: evAt } : {}),
        event: ev,
      });
    }

    const durationMs = finiteNumber(item.durationMs);
    const hasOutput = typeof item.output === 'string' && item.output.length > 0;

    if (settledStatus === 'done' || settledStatus === 'failed') {
      events.push({
        type: 'subagent_end',
        id: item.id,
        agent: provider,
        ...(item.external ? { external: true } : {}),
        ...(endAt !== undefined ? { at: endAt } : {}),
        ...(settledStatus === 'failed' ? { error: true } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(hasOutput ? { output: item.output } : {}),
      });
      if (settledStatus === 'failed' && item.errorSummary) {
        events.push({
          type: 'subagent_status',
          id: item.id,
          agent: provider,
          ...(item.external ? { external: true } : {}),
          status: 'failed',
          summary: item.errorSummary,
          ...(endAt !== undefined ? { at: endAt } : {}),
        });
      }
    } else {
      if (hasOutput || durationMs !== undefined) {
        events.push({
          type: 'subagent_end',
          id: item.id,
          agent: provider,
          ...(item.external ? { external: true } : {}),
          ...(endAt !== undefined ? { at: endAt } : {}),
          ...(item.error ? { error: true } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(hasOutput ? { output: item.output } : {}),
        });
      }
      events.push({
        type: 'subagent_status',
        id: item.id,
        agent: provider,
        ...(item.external ? { external: true } : {}),
        status: settledStatus,
        ...(endAt !== undefined ? { at: endAt } : {}),
      });
    }
  }

  return events;
}

module.exports = {
  MAX_SUBAGENTS,
  MAX_EVENTS_PER_AGENT,
  MAX_SNAPSHOT_BYTES,
  MAX_TOOL_OUTPUT_BYTES,
  MAX_TEXT_FIELD_BYTES,
  truncateUtf8,
  buildSubagentSnapshot,
  hydrateSubagentLog,
};

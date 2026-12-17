'use strict';

// Live Thought-to-Emoji Translator (Host Micro-Emoter) for Clanker Controller.
//
// Layer 1 (`deterministicEmote`): instant 0ms mapping of active tools, states,
// and lightweight thought cues to a single status emoji + short label.
// Layer 2 (`TurnEmoteTracker`): debounced, capped micro-LLM translator that sends
// only the trailing ~250 chars of thought text with an ultra-compact JSON prompt
// and optionally emits at most one early user-prompt tapback per turn.
// Strictly fail-open: network errors, timeouts, invalid JSON, and non-emoji
// outputs are swallowed silently and never disrupt a turn.

const { cleanEmoji } = require('./reaction-mcp.ts') as {
  cleanEmoji: (value: unknown) => string;
};

const DEFAULT_EMOTE_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_DEBOUNCE_MS = 4500;
const DEFAULT_MAX_CALLS_PER_TURN = 3;
const DEFAULT_MIN_THOUGHT_CHARS = 40;
const DEFAULT_TIMEOUT_MS = 2500;
const MAX_THOUGHT_TAIL_CHARS = 250;
const MAX_THOUGHT_CUE_SCAN_CHARS = 400;

const TAPBACK_ALLOWLIST: ReadonlySet<string> = new Set([
  '👍',
  '👀',
  '💡',
  '🎉',
  '🔥',
  '🙏',
]);

const EMOTE_SYSTEM_PROMPT =
  'Classify the AI\'s current thought into JSON: {"emoji":"<1 emoji>","tapback":"<optional 1 emoji ONLY if clearly agreeing 👍, celebrating 🎉, or intrigued 👀 at the user\'s idea, else empty string>"}';

interface DeterministicEmoteInput {
  toolKind?: string;
  toolName?: string;
  state?: string;
  thoughtText?: string;
  error?: boolean;
}

interface DeterministicEmoteResult {
  emoji: string;
  label: string;
}

interface ParsedEmoteResponse {
  emoji: string;
  tapback: string;
}

interface EmoteCompletionPayload {
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  model: string;
  reasoning_effort: 'low';
  temperature: number;
  max_tokens: number;
  timeout_ms: number;
}

interface TurnEmoteEvent {
  emoji: string;
  label?: string;
  source: 'deterministic' | 'llm';
}

interface TurnTapbackEvent {
  emoji: string;
  source: 'llm';
}

interface TurnEmoteTrackerOptions {
  complete?: (payload: EmoteCompletionPayload) => Promise<string>;
  debounceMs?: number;
  maxCallsPerTurn?: number;
  minThoughtChars?: number;
  timeoutMs?: number;
  allowCloud?: () => boolean;
  onEmote?: (ev: TurnEmoteEvent) => void;
  onTapback?: (ev: TurnTapbackEvent) => void;
  now?: () => number;
}

interface ObserveToolInput {
  toolKind?: string;
  toolName?: string;
  error?: boolean;
}

interface ObserveThoughtOptions {
  isEarly?: boolean;
}

interface PendingThought {
  tail: string;
  fingerprint: string;
  isEarly: boolean;
}

// --- Layer 1: Deterministic tool, state, and thought-cue matchers ---

const RE_TOOL_CAD = /(?:^|[^a-z0-9])(?:cad|3d|solidcraft|blender|onshape|freecad|openscad|step|stl|mesh|geometry)(?:$|[^a-z0-9])/i;
const RE_TOOL_VISUAL = /(?:^|[^a-z0-9])(?:image|render|draw|canvas|screenshot|visual|present|sketch|diagram)(?:$|[^a-z0-9])/i;
const RE_TOOL_TEST = /(?:^|[^a-z0-9])(?:test|tests|spec|jest|vitest|pytest|playwright|mocha|rspec)(?:$|[^a-z0-9])/i;
const RE_TOOL_SHELL = /(?:^|[^a-z0-9])(?:shell|bash|sh|zsh|powershell|pwsh|cmd|exec|run_command|command|terminal)(?:$|[^a-z0-9])/i;
const RE_TOOL_WEB = /(?:^|[^a-z0-9])(?:web|fetch|url|http|browser|navigate|search_web|read_url|open_url|curl)(?:$|[^a-z0-9])/i;
const RE_TOOL_SEARCH = /(?:^|[^a-z0-9])(?:search|grep|glob|find|ripgrep|rg|lookup|query|list_dir|find_by_name)(?:$|[^a-z0-9])/i;
const RE_TOOL_EDIT = /(?:^|[^a-z0-9])(?:edit|write|patch|replace|create_file|multi_replace|apply_diff|modify|delete|remove)(?:$|[^a-z0-9])/i;
const RE_TOOL_READ = /(?:^|[^a-z0-9])(?:read|view|cat|open|inspect|outline|stat|head|tail)(?:$|[^a-z0-9])/i;
const RE_TOOL_PLAN = /(?:^|[^a-z0-9])(?:todo|todos|plan|steps|checklist|task|roadmap|schedule)(?:$|[^a-z0-9])/i;

const RE_CUE_SUCCESS = /(?<!\bnot\s)(?<!\bnever\s)\b(?:success(?:ful(?:ly)?)?|passed|all\s+green|shipped|tests?\s+pass(?:ed|ing)?|succeeded)\b/i;
const RE_CUE_TARGET = /\b(?:bingo|aha|eureka|root\s+cause|found\s+(?:it|the\s+(?:cause|root\s+cause|culprit|answer))|nailed\s+it)\b/i;
const RE_CUE_ERROR = /\b(?:errors?|bugs?|crash(?:ed|es|ing)?|exceptions?|stack\s*traces?|panick?(?:ed|ing)?|broken|segfaults?|regressions?)\b/i;
const RE_CUE_WARNING = /\b(?:warnings?|risks?|risky|careful(?:ly)?|caution|caveats?|pitfalls?|watch\s+out|danger(?:ous)?)\b/i;
const RE_CUE_INSIGHT = /\b(?:fix(?:ed|ing)?|solv(?:ed|ing|e)|found|figured\s+out|realized?|insight)\b/i;
const RE_CUE_AGREE = /\b(?:agree[ds]?|good\s+idea|great\s+idea|makes\s+sense|sounds\s+good|good\s+point|fair\s+point)\b/i;
const RE_CUE_CHART = /\b(?:charts?|graphs?|benchmarks?|metrics?|histograms?|plots?|profil(?:e|ing))\b/i;

function matchToolEmote(toolKind: string, toolName: string): DeterministicEmoteResult | null {
  const kind = toolKind.trim().toLowerCase();
  const name = toolName.trim().toLowerCase();
  if (!kind && !name) return null;

  // 1. Explicit toolKind takes precedence (with narrow refinements for shell→test and read/search→web).
  if (kind) {
    if (kind === 'error') return { emoji: '🐛', label: 'Error' };
    if (kind === 'cad' || kind === '3d') return { emoji: '📐', label: 'Designing' };
    if (kind === 'image' || kind === 'render') return { emoji: '🎨', label: 'Rendering' };
    if (kind === 'test') return { emoji: '🧪', label: 'Testing' };
    if (kind === 'shell' || kind === 'bash' || kind === 'exec' || kind === 'terminal') {
      return RE_TOOL_TEST.test(name) ? { emoji: '🧪', label: 'Testing' } : { emoji: '⚡', label: 'Running' };
    }
    if (kind === 'web' || kind === 'browser' || kind === 'fetch') return { emoji: '🌐', label: 'Browsing' };
    if (kind === 'search' || kind === 'grep' || kind === 'glob' || kind === 'find') {
      return RE_TOOL_WEB.test(name) ? { emoji: '🌐', label: 'Browsing' } : { emoji: '🔍', label: 'Searching' };
    }
    if (kind === 'edit' || kind === 'write' || kind === 'patch' || kind === 'delete') return { emoji: '🔨', label: 'Editing' };
    if (kind === 'read' || kind === 'view') {
      return RE_TOOL_WEB.test(name) ? { emoji: '🌐', label: 'Browsing' } : { emoji: '📖', label: 'Reading' };
    }
    if (kind === 'todo' || kind === 'plan' || kind === 'steps' || kind === 'task') return { emoji: '🗺️', label: 'Planning' };
  }

  // 2. Fallback to toolName when toolKind is omitted or generic (e.g. MCP tool names).
  if (!name) return null;
  if (RE_TOOL_CAD.test(name)) return { emoji: '📐', label: 'Designing' };
  if (RE_TOOL_VISUAL.test(name)) return { emoji: '🎨', label: 'Rendering' };
  if (RE_TOOL_TEST.test(name)) return { emoji: '🧪', label: 'Testing' };
  if (RE_TOOL_SHELL.test(name)) return { emoji: '⚡', label: 'Running' };
  if (RE_TOOL_WEB.test(name)) return { emoji: '🌐', label: 'Browsing' };
  if (RE_TOOL_SEARCH.test(name)) return { emoji: '🔍', label: 'Searching' };
  if (RE_TOOL_EDIT.test(name)) return { emoji: '🔨', label: 'Editing' };
  if (RE_TOOL_READ.test(name)) return { emoji: '📖', label: 'Reading' };
  if (RE_TOOL_PLAN.test(name)) return { emoji: '🗺️', label: 'Planning' };

  return null;
}

function matchThoughtCue(thoughtText: string): DeterministicEmoteResult | null {
  const trimmed = thoughtText.trim();
  if (!trimmed) return null;
  const window = trimmed.length > MAX_THOUGHT_CUE_SCAN_CHARS
    ? trimmed.slice(-MAX_THOUGHT_CUE_SCAN_CHARS)
    : trimmed;

  if (RE_CUE_SUCCESS.test(window)) return { emoji: '🎉', label: 'Success' };
  if (RE_CUE_TARGET.test(window)) return { emoji: '🎯', label: 'Found it' };
  if (RE_CUE_ERROR.test(window)) return { emoji: '🐛', label: 'Debugging' };
  if (RE_CUE_WARNING.test(window)) return { emoji: '⚠️', label: 'Caution' };
  if (RE_CUE_INSIGHT.test(window)) return { emoji: '💡', label: 'Insight' };
  if (RE_CUE_AGREE.test(window)) return { emoji: '👍', label: 'Agreed' };
  if (RE_CUE_CHART.test(window)) return { emoji: '📊', label: 'Analyzing' };

  return null;
}

function deterministicEmote(input: DeterministicEmoteInput = {}): DeterministicEmoteResult {
  const state = typeof input.state === 'string' ? input.state.trim().toLowerCase() : '';
  const toolKind = typeof input.toolKind === 'string' ? input.toolKind : '';
  const toolName = typeof input.toolName === 'string' ? input.toolName : '';
  const thoughtText = typeof input.thoughtText === 'string' ? input.thoughtText : '';

  if (input.error === true || state === 'error') {
    return { emoji: '🐛', label: 'Error' };
  }

  const toolMatch = matchToolEmote(toolKind, toolName);
  if (toolMatch) return toolMatch;

  // Lightweight thought-cue scan only when no active tool was matched.
  if (thoughtText) {
    const cueMatch = matchThoughtCue(thoughtText);
    if (cueMatch) return cueMatch;
  }

  if (state === 'writing' || state === 'responding' || state === 'streaming') {
    return { emoji: '✍️', label: 'Writing' };
  }
  if (state === 'reasoning' || state === 'thinking') {
    return { emoji: '💡', label: 'Thinking' };
  }

  return { emoji: '💡', label: 'Thinking' };
}

// --- Response parsing & validation ---

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function parseEmoteResponse(raw: unknown): ParsedEmoteResponse {
  if (typeof raw !== 'string') return { emoji: '', tapback: '' };
  const cleaned = stripCodeFence(raw);
  if (!cleaned) return { emoji: '', tapback: '' };

  let parsed: unknown = undefined;
  let parsedAsJson = false;
  try {
    parsed = JSON.parse(cleaned);
    parsedAsJson = true;
  } catch {
    const objMatch = /\{[\s\S]*\}/.exec(cleaned);
    if (objMatch) {
      try {
        parsed = JSON.parse(objMatch[0]);
        parsedAsJson = true;
      } catch {
        parsedAsJson = false;
      }
    }
  }

  if (parsedAsJson && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    const emoji = cleanEmoji(record.emoji);
    const candidateTapback = cleanEmoji(record.tapback);
    const tapback = candidateTapback && TAPBACK_ALLOWLIST.has(candidateTapback) ? candidateTapback : '';
    return { emoji, tapback };
  }

  // Bare emoji fallback (including a JSON-quoted single emoji like `"🔍"`).
  const candidate = parsedAsJson && typeof parsed === 'string' ? parsed : cleaned;
  const bare = cleanEmoji(candidate);
  if (bare) return { emoji: bare, tapback: '' };

  return { emoji: '', tapback: '' };
}

// --- Layer 2: Debounced Live Thought-to-Emoji Micro-Translator ---

function normalizePositiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

class TurnEmoteTracker {
  complete: ((payload: EmoteCompletionPayload) => Promise<string>) | null;
  debounceMs: number;
  maxCallsPerTurn: number;
  minThoughtChars: number;
  timeoutMs: number;
  allowCloud: (() => boolean) | null;
  onEmote: ((ev: TurnEmoteEvent) => void) | null;
  onTapback: ((ev: TurnTapbackEvent) => void) | null;
  now: () => number;

  callsUsed: number;
  lastCallAt: number;
  lastEmote: string;
  lastThoughtFingerprint: string;
  tapbackSent: boolean;
  inFlight: boolean;
  turnGen: number;
  disposed: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  requestTimer: ReturnType<typeof setTimeout> | null;
  pendingThought: PendingThought | null;

  constructor(options: TurnEmoteTrackerOptions = {}) {
    this.complete = typeof options.complete === 'function' ? options.complete : null;
    this.debounceMs = normalizePositiveNumber(options.debounceMs, DEFAULT_DEBOUNCE_MS);
    this.maxCallsPerTurn = Math.floor(normalizePositiveNumber(options.maxCallsPerTurn, DEFAULT_MAX_CALLS_PER_TURN));
    this.minThoughtChars = Math.floor(normalizePositiveNumber(options.minThoughtChars, DEFAULT_MIN_THOUGHT_CHARS));
    this.timeoutMs = normalizePositiveNumber(options.timeoutMs, DEFAULT_TIMEOUT_MS);
    this.allowCloud = typeof options.allowCloud === 'function' ? options.allowCloud : null;
    this.onEmote = typeof options.onEmote === 'function' ? options.onEmote : null;
    this.onTapback = typeof options.onTapback === 'function' ? options.onTapback : null;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();

    this.callsUsed = 0;
    this.lastCallAt = 0;
    this.lastEmote = '';
    this.lastThoughtFingerprint = '';
    this.tapbackSent = false;
    this.inFlight = false;
    this.turnGen = 0;
    this.disposed = false;
    this.debounceTimer = null;
    this.requestTimer = null;
    this.pendingThought = null;
  }

  reset(): void {
    this.turnGen += 1;
    this.callsUsed = 0;
    this.lastCallAt = 0;
    this.lastEmote = '';
    this.lastThoughtFingerprint = '';
    this.tapbackSent = false;
    this.inFlight = false;
    this.pendingThought = null;
    this._clearTimers();
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
  }

  observeTool(input: ObserveToolInput = {}): DeterministicEmoteResult {
    const result = deterministicEmote({
      toolKind: input.toolKind,
      toolName: input.toolName,
      state: input.error ? 'error' : undefined,
      error: input.error,
    });
    if (!this.disposed) {
      this._emitEmote(result.emoji, result.label, 'deterministic');
    }
    return result;
  }

  observeThought(thoughtText: string, options: ObserveThoughtOptions = {}): void {
    if (this.disposed) return;
    const text = typeof thoughtText === 'string' ? thoughtText : '';
    const trimmed = text.trim();
    if (!trimmed) return;

    const isEarly = options?.isEarly === true;
    const cloudAllowed = this._isCloudAllowed();

    // 1. Instant 0ms deterministic feedback if no emote has been emitted yet,
    //    or for specific thought cues when cloud translation is disabled.
    if (!this.lastEmote) {
      const det = deterministicEmote({ state: 'reasoning', thoughtText: trimmed });
      this._emitEmote(det.emoji, det.label, 'deterministic');
    } else if (!cloudAllowed) {
      const cue = matchThoughtCue(trimmed);
      if (cue) this._emitEmote(cue.emoji, cue.label, 'deterministic');
    }

    // 2. Debounced micro-LLM translation (strictly gated & capped).
    if (!cloudAllowed) return;
    if (this.callsUsed >= this.maxCallsPerTurn) return;
    if (this.inFlight) return;
    if (trimmed.length < this.minThoughtChars) return;

    const tail = trimmed.length > MAX_THOUGHT_TAIL_CHARS
      ? trimmed.slice(-MAX_THOUGHT_TAIL_CHARS)
      : trimmed;
    const fingerprint = tail.replace(/\s+/g, ' ').trim();
    if (!fingerprint || fingerprint === this.lastThoughtFingerprint) return;

    const nowMs = this.now();
    const elapsed = this.callsUsed > 0 ? nowMs - this.lastCallAt : this.debounceMs;

    if (elapsed >= this.debounceMs) {
      this._clearDebounceTimer();
      this.pendingThought = null;
      void this._runLlm(tail, fingerprint, isEarly);
      return;
    }

    this.pendingThought = { tail, fingerprint, isEarly };
    if (!this.debounceTimer) {
      const waitMs = Math.max(0, this.debounceMs - elapsed);
      const gen = this.turnGen;
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        if (this.disposed || gen !== this.turnGen) return;
        const pending = this.pendingThought;
        this.pendingThought = null;
        if (!pending) return;
        if (!this._isCloudAllowed()) return;
        if (this.callsUsed >= this.maxCallsPerTurn || this.inFlight) return;
        if (pending.fingerprint === this.lastThoughtFingerprint) return;
        void this._runLlm(pending.tail, pending.fingerprint, pending.isEarly);
      }, waitMs);
      this.debounceTimer.unref?.();
    }
  }

  _isCloudAllowed(): boolean {
    if (!this.complete) return false;
    if (!this.allowCloud) return true;
    try {
      return this.allowCloud() !== false;
    } catch {
      return false;
    }
  }

  _emitEmote(emoji: string, label: string | undefined, source: 'deterministic' | 'llm'): void {
    const clean = cleanEmoji(emoji);
    if (!clean || clean === this.lastEmote) return;
    this.lastEmote = clean;
    if (!this.onEmote) return;
    try {
      const ev: TurnEmoteEvent = label ? { emoji: clean, label, source } : { emoji: clean, source };
      this.onEmote(ev);
    } catch {
      // Fail-open: listener errors never disrupt the turn.
    }
  }

  _emitTapback(emoji: string): void {
    if (this.tapbackSent) return;
    const clean = cleanEmoji(emoji);
    if (!clean || !TAPBACK_ALLOWLIST.has(clean)) return;
    this.tapbackSent = true;
    if (!this.onTapback) return;
    try {
      this.onTapback({ emoji: clean, source: 'llm' });
    } catch {
      // Fail-open: listener errors never disrupt the turn.
    }
  }

  async _runLlm(tail: string, fingerprint: string, isEarly: boolean): Promise<void> {
    if (this.disposed || !this.complete || this.inFlight || this.callsUsed >= this.maxCallsPerTurn) return;
    const gen = this.turnGen;
    this.inFlight = true;
    this.callsUsed += 1;
    this.lastCallAt = this.now();
    this.lastThoughtFingerprint = fingerprint;

    const payload: EmoteCompletionPayload = {
      messages: [
        { role: 'system', content: EMOTE_SYSTEM_PROMPT },
        { role: 'user', content: tail },
      ],
      model: DEFAULT_EMOTE_MODEL,
      reasoning_effort: 'low',
      temperature: 0,
      max_tokens: 48,
      timeout_ms: this.timeoutMs,
    };

    try {
      const raw = await this._awaitWithTimeout(Promise.resolve().then(() => this.complete!(payload)), this.timeoutMs);
      if (this.disposed || gen !== this.turnGen || typeof raw !== 'string') return;
      const parsed = parseEmoteResponse(raw);
      if (parsed.emoji) {
        this._emitEmote(parsed.emoji, undefined, 'llm');
      }
      if (parsed.tapback && isEarly && !this.tapbackSent) {
        this._emitTapback(parsed.tapback);
      }
    } catch {
      // Strictly fail-open: swallow timeouts, network errors, and malformed outputs.
    } finally {
      if (gen === this.turnGen) {
        this.inFlight = false;
      }
    }
  }

  _awaitWithTimeout(promise: Promise<string>, ms: number): Promise<string | null> {
    if (!(ms > 0)) return promise;
    this._clearRequestTimer();
    return new Promise<string | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.requestTimer === timer) this.requestTimer = null;
        resolve(null);
      }, ms);
      timer.unref?.();
      this.requestTimer = timer;

      promise.then(
        (value) => {
          if (this.requestTimer === timer) this.requestTimer = null;
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          if (this.requestTimer === timer) this.requestTimer = null;
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  _clearDebounceTimer(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  _clearRequestTimer(): void {
    if (this.requestTimer) {
      clearTimeout(this.requestTimer);
      this.requestTimer = null;
    }
  }

  _clearTimers(): void {
    this._clearDebounceTimer();
    this._clearRequestTimer();
  }
}

module.exports = {
  DEFAULT_EMOTE_MODEL,
  TAPBACK_ALLOWLIST,
  deterministicEmote,
  parseEmoteResponse,
  TurnEmoteTracker,
};

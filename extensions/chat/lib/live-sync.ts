'use strict';

// Ephemeral RAM-only live turn streaming across computers sharing a Clanker hub (`clanker/nodes.live`).
// Publishers push tiny throttled deltas (thoughts, tool cards, viewed-image micro-thumbnails, text)
// while a local turn is running; subscribers maintain one lightweight long-poll that wakes in <50ms
// and renders the exact same live UI without ever touching `chat.json` on disk.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const zlib = require('node:zlib') as typeof import('node:zlib');
const { shrinkImage } = require('./image-shrink.ts');

type Json = Record<string, any>;

const FLUSH_DEBOUNCE_MS = 350;
const HEARTBEAT_MS = 20_000;
const LONG_POLL_WAIT_MS = 15_000;
const IDLE_POLL_MS = 8_000;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const ANSWER_MS = 15_000;
const UNSUPPORTED_RETRY_MS = 5 * 60_000;

const CMD_MAX = 512;
const SUMMARY_MAX = 240;
const TODO_OUT_MAX = 4096;
const SHORT_OUT_MAX = 320;
const INLINE_DIFF_MAX = 2048;
const MAX_STEPS = 64;
const MAX_THUMBS_PER_TURN = 4;
const THUMB_MAX_BYTES = 14_000;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i;
const TODO_TOOL_RE = /^(?:update_steps|todowrite|todo_write|update_plan|plan)$|todo/i;
const STATUS_TOOL_RE = /^(?:task|agent|invoke_subagent|subagent|task_?stop|kill_?(?:shell|bash))$/i;
const READ_TOOL_RE = /^(?:read|read_file|view_file|cat|open_file)$/i;

function clip(value: unknown, max: number): string {
  const text = String(value || '');
  return text.length <= max ? text : text.slice(0, max);
}

function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added++;
    else if (line.startsWith('-') && !line.startsWith('---')) removed++;
  }
  return { added, removed };
}

function looksLikeImagePath(target: string): boolean {
  const clean = String(target || '').trim().replace(/^["']|["']$/g, '');
  return Boolean(clean && IMAGE_EXT_RE.test(clean));
}

function isReadTool(name: string, kind = ''): boolean {
  return String(kind || '').toLowerCase() === 'read' || READ_TOOL_RE.test(String(name || ''));
}

/** Converts a live `tool_start`/`tool_end` event into the compact wire step format shared with `shelf_sync.rs`. */
function compactToolStep(event: Json, { offset = 0, done = false, error = null, interrupted = false, durationMs = undefined as number | undefined }: Json = {}): Json | null {
  const name = String(event?.name || '').trim();
  if (!name) return null;
  const step: Json = { t: 'tl', o: Math.max(0, Math.round(Number(offset) || 0)), n: name };
  if (event.toolId) step.id = String(event.toolId);
  if (event.kind) step.k = String(event.kind);
  if (event.title) step.ti = clip(event.title, SUMMARY_MAX);
  if (event.command) step.c = clip(event.command, CMD_MAX);
  if (event.file) step.f = clip(event.file, CMD_MAX);
  if (event.summary) step.s = clip(event.summary, SUMMARY_MAX);
  const dur = Number.isFinite(Number(durationMs)) ? Math.round(Number(durationMs)) : (Number.isFinite(Number(event.durationMs)) ? Math.round(Number(event.durationMs)) : undefined);
  if (dur !== undefined && dur >= 0) step.d = dur;
  if (!done) step.dn = false;
  if (error) step.e = typeof error === 'string' ? clip(error.trim(), 160) : true;
  if (interrupted) step.i = true;
  if (Number.isInteger(event.exitCode) && event.exitCode !== 0) step.xc = event.exitCode;
  if (typeof event.diff === 'string' && event.diff.length) {
    const { added, removed } = countDiff(event.diff);
    if (added > 0) step.da = added;
    if (removed > 0) step.dr = removed;
    const diffBytes = Buffer.byteLength(event.diff, 'utf8');
    if (diffBytes <= INLINE_DIFF_MAX) step.df = event.diff;
    else step.dt = diffBytes;
  }
  const rawOut = typeof event.output === 'string' ? event.output : '';
  if (rawOut) {
    const outBytes = Buffer.byteLength(rawOut, 'utf8');
    if (TODO_TOOL_RE.test(name)) {
      step.out = clip(rawOut, TODO_OUT_MAX);
      if (outBytes > Buffer.byteLength(step.out, 'utf8')) step.ot = outBytes;
    } else if (error || STATUS_TOOL_RE.test(name)) {
      step.out = clip(rawOut, SHORT_OUT_MAX);
      if (outBytes > Buffer.byteLength(step.out, 'utf8')) step.ot = outBytes;
    } else {
      step.ot = outBytes;
    }
  }
  if (Array.isArray(event.images) && event.images.length) {
    const imgs: Json[] = [];
    for (const img of event.images) {
      const m = img?.mime || img?.mediaType;
      const d = img?.data;
      if (typeof m === 'string' && typeof d === 'string' && d.length <= 24 * 1024 && imgs.length < 2) {
        imgs.push({ m, d });
      }
    }
    if (imgs.length) step.im = imgs;
  }
  return step;
}

/** Expands a compact wire step (from `livePoll` or `shelf_sync`) into the native webview/store `ChatMessage` shape. */
function expandCompactStep(step: Json, device = '', parentAgent = ''): Json | null {
  if (!step || typeof step !== 'object') return null;
  const offset = Math.max(0, Math.round(Number(step.o) || 0));
  const done = step.dn !== false;
  if (step.t === 'th') {
    const text = String(step.x || '');
    if (!text.trim()) return null;
    return {
      role: 'thought',
      text,
      offset,
      done,
      ...(Number.isFinite(Number(step.tr)) && Number(step.tr) > 0 ? { truncated: Math.round(Number(step.tr)) } : {}),
      ...(Number.isFinite(Number(step.d)) ? { durationMs: Math.round(Number(step.d)) } : {}),
      ...(step.i ? { interrupted: true } : {}),
      ...(step.ag || parentAgent ? { agent: String(step.ag || parentAgent) } : {}),
      ...(device ? { syncedFrom: device } : {}),
    };
  }
  if (step.t === 'tl') {
    const name = String(step.n || '');
    if (!name) return null;
    const event: Json = {
      type: String(step.et || 'tool_start'),
      name,
      output: typeof step.out === 'string' ? step.out : '',
      ...(step.id ? { toolId: String(step.id) } : {}),
      ...(step.k ? { kind: String(step.k) } : {}),
      ...(step.ti ? { title: String(step.ti) } : {}),
      ...(step.c ? { command: String(step.c) } : {}),
      ...(step.f ? { file: String(step.f) } : {}),
      ...(step.s ? { summary: String(step.s) } : {}),
      ...(Number.isFinite(Number(step.d)) ? { durationMs: Math.round(Number(step.d)) } : {}),
      ...(Number.isInteger(step.xc) ? { exitCode: step.xc } : {}),
      ...(Number.isFinite(Number(step.da)) && Number(step.da) > 0 ? { diffAdded: Math.round(Number(step.da)) } : {}),
      ...(Number.isFinite(Number(step.dr)) && Number(step.dr) > 0 ? { diffRemoved: Math.round(Number(step.dr)) } : {}),
      ...(typeof step.df === 'string' && step.df ? { diff: step.df } : {}),
      ...(Number.isFinite(Number(step.dt)) && Number(step.dt) > 0 ? { diffTruncated: Math.round(Number(step.dt)) } : {}),
      ...(Number.isFinite(Number(step.ot)) && Number(step.ot) > 0 ? { outputTruncated: Math.round(Number(step.ot)) } : {}),
      ...(device ? { syncedFrom: device } : {}),
    };
    if (Array.isArray(step.im) && step.im.length) {
      const images = step.im
        .filter((img: Json) => (img?.m || img?.mime) && (img?.d || img?.data))
        .slice(0, 2)
        .map((img: Json) => ({ mime: String(img.m || img.mime), data: String(img.d || img.data) }));
      if (images.length) event.images = images;
    }
    return {
      role: 'tool',
      offset,
      done,
      ...(step.e ? { error: step.e } : {}),
      ...(step.i ? { interrupted: true } : {}),
      ...(Number.isFinite(Number(step.d)) ? { durationMs: Math.round(Number(step.d)) } : {}),
      ...(device ? { syncedFrom: device } : {}),
      event,
    };
  }
  return null;
}

/** Expands a hub `LiveChatState` into ready-to-render webview payload with native step messages. */
function expandLiveChat(raw: Json | null | undefined): Json | null {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const device = String(raw.device || '');
  const agent = String(raw.agent || '');
  const steps = Array.isArray(raw.steps)
    ? raw.steps.map((s: Json) => expandCompactStep(s, device, agent)).filter(Boolean)
    : [];
  return {
    id: String(raw.id),
    turnId: String(raw.turnId || ''),
    device,
    agent,
    modelLabel: String(raw.modelLabel || ''),
    startedAt: Number(raw.startedAt || 0),
    updatedAt: Number(raw.updatedAt || 0),
    rev: Number(raw.rev || 0),
    userText: typeof raw.userText === 'string' ? raw.userText : '',
    text: typeof raw.text === 'string' ? raw.text : '',
    steps,
    done: Boolean(raw.done),
  };
}

interface PublishedTurn {
  chatId: string;
  turnId: string;
  agent: string;
  modelLabel: string;
  startedAt: number;
  userText: string;
  textLen: number;
  stepCount: number;
  activeThoughtIdx: number | null;
  activeThoughtStartedAt: number;
  toolIndices: Map<string, number>;
  thumbCount: number;
  pendingReset: boolean;
  pendingText: string;
  pendingThought: Json | null;
  pendingSteps: Array<{ idx: number; step: Json; patch?: boolean }>;
  pendingDone: boolean;
  flushing: boolean;
  again: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  heartbeat: ReturnType<typeof setInterval> | null;
}

class LiveSync {
  nodes: any;
  sessionDir: string;
  device: string;
  through: () => string;
  awake: () => boolean;
  isPrivateChat: (chatId: string) => boolean;
  activeChatId: () => string;
  onActiveSummary: (active: Json[]) => void;
  onLiveChat: (chatId: string, live: Json | null) => void;
  onRemoteTurnDone: (chatId: string) => void;
  log: { warn(...args: unknown[]): void };
  debounceMs: number;
  longPollWaitMs: number;
  idlePollMs: number;

  closed = false;
  unsupportedUntil = 0;
  directHub = false;
  directComputer = '';
  published = new Map<string, PublishedTurn>();
  thumbCache = new Map<string, string>();
  activeSummaries = new Map<string, Json>();
  liveChats = new Map<string, Json>();
  doneNotified = new Map<string, string>();

  pollEpoch = '';
  pollRev = 0;
  pollChatId = '';
  pollChatRev = 0;
  pollRunning: Promise<void> | null = null;
  pollTimer: ReturnType<typeof setTimeout> | null = null;
  pollFails = 0;
  pollFailedAt = 0;

  constructor(deps: Json) {
    this.nodes = deps.nodes;
    this.sessionDir = deps.sessionDir;
    this.device = deps.device || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '') || 'another computer';
    this.through = deps.through;
    this.awake = deps.awake || (() => true);
    this.isPrivateChat = deps.isPrivateChat || (() => false);
    this.activeChatId = deps.activeChatId || (() => '');
    this.onActiveSummary = deps.onActiveSummary || (() => {});
    this.onLiveChat = deps.onLiveChat || (() => {});
    this.onRemoteTurnDone = deps.onRemoteTurnDone || (() => {});
    this.log = deps.log || { warn() {} };
    this.debounceMs = typeof deps.debounceMs === 'number' ? deps.debounceMs : FLUSH_DEBOUNCE_MS;
    this.longPollWaitMs = typeof deps.longPollWaitMs === 'number' ? deps.longPollWaitMs : LONG_POLL_WAIT_MS;
    this.idlePollMs = typeof deps.idlePollMs === 'number' ? deps.idlePollMs : IDLE_POLL_MS;
  }

  activeNode(): string {
    if (this.closed || Date.now() < this.unsupportedUntil) return '';
    return String(this.through() || '');
  }

  start(): void {
    if (this.activeNode()) this.schedulePoll(200);
  }

  restart(): void {
    this.unsupportedUntil = 0;
    this.directHub = false;
    this.pollEpoch = '';
    this.pollRev = 0;
    this.pollChatId = '';
    this.pollChatRev = 0;
    this.pollFails = 0;
    this.pollFailedAt = 0;
    this.activeSummaries.clear();
    this.liveChats.clear();
    this.doneNotified.clear();
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    if (this.activeNode()) this.schedulePoll(0);
  }

  focused(): void {
    if (!this.activeNode()) return;
    if (this.pollFails > 0 && Date.now() - this.pollFailedAt < 15_000) return;
    this.schedulePoll(0);
  }

  /** Called when the user switches the open chat tab so we immediately fetch any live turn for it. */
  focusChat(chatId: string): void {
    const next = String(chatId || '');
    if (next === this.pollChatId) return;
    this.pollChatId = next;
    const cached = this.liveChats.get(next);
    this.pollChatRev = cached ? Number(cached.rev || 0) : 0;
    if (this.activeNode() && this.activeSummaries.has(next)) {
      void this.pollNow();
    }
  }

  /** Returns the latest remote live snapshot for `chatId` (or null when none is active). */
  liveFor(chatId: string): Json | null {
    const live = this.liveChats.get(chatId);
    if (!live || live.done) return null;
    return live;
  }

  /** Returns compact activity summaries of chats currently running on other machines. */
  activeRemoteTurns(): Json[] {
    return [...this.activeSummaries.values()].filter((s) => !s.done);
  }

  dispose(): void {
    this.closed = true;
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    for (const pub of this.published.values()) {
      if (pub.timer) clearTimeout(pub.timer);
      if (pub.heartbeat) clearInterval(pub.heartbeat);
    }
    this.published.clear();
  }

  // --- Publisher side (Machine A running a local turn) -------------------------------------------

  startTurn(chatId: string, { turnId = '', agent = '', modelLabel = '', startedAt = Date.now(), userText = '' }: Json = {}): void {
    if (!chatId || !this.activeNode() || this.isPrivateChat(chatId)) return;
    this.stopTimers(chatId);
    const pub: PublishedTurn = {
      chatId,
      turnId: String(turnId || crypto.randomUUID()),
      agent: String(agent || ''),
      modelLabel: String(modelLabel || ''),
      startedAt: Number(startedAt) || Date.now(),
      userText: clip(userText, 2048),
      textLen: 0,
      stepCount: 0,
      activeThoughtIdx: null,
      activeThoughtStartedAt: 0,
      toolIndices: new Map(),
      thumbCount: 0,
      pendingReset: true,
      pendingText: '',
      pendingThought: null,
      pendingSteps: [],
      pendingDone: false,
      flushing: false,
      again: false,
      timer: null,
      heartbeat: null,
    };
    pub.heartbeat = setInterval(() => {
      if (this.closed || !this.published.has(chatId)) return;
      void this.flushPublish(chatId);
    }, HEARTBEAT_MS);
    pub.heartbeat.unref?.();
    this.published.set(chatId, pub);
    this.schedulePublish(pub, 80);
  }

  noteEvent(chatId: string, event: Json): void {
    const pub = this.published.get(chatId);
    if (!pub || !event || typeof event !== 'object') return;
    if (event.type === 'thought') {
      const chunk = String(event.text || '');
      if (!chunk) return;
      if (pub.activeThoughtIdx === null) {
        if (!chunk.trim() || pub.stepCount >= MAX_STEPS) return;
        pub.activeThoughtIdx = pub.stepCount++;
        pub.activeThoughtStartedAt = Date.now();
        pub.pendingThought = { idx: pub.activeThoughtIdx, offset: pub.textLen, append: chunk, done: false };
      } else if (pub.pendingThought && pub.pendingThought.idx === pub.activeThoughtIdx) {
        const sep = event.discrete && pub.pendingThought.append && !pub.pendingThought.append.endsWith('\n') && !chunk.startsWith('\n') ? '\n\n' : '';
        pub.pendingThought.append += sep + chunk;
      } else {
        pub.pendingThought = { idx: pub.activeThoughtIdx, offset: pub.textLen, append: chunk, done: false };
      }
      this.schedulePublish(pub, this.debounceMs);
      return;
    }
    if (event.type === 'delta') {
      const chunk = String(event.text || '');
      if (!chunk) return;
      this.closeActiveThought(pub);
      pub.textLen += chunk.length;
      pub.pendingText += chunk;
      if (event.agent && !pub.agent) pub.agent = String(event.agent);
      this.schedulePublish(pub, this.debounceMs);
      return;
    }
    if (event.type === 'tool_start') {
      if (!event.update) this.closeActiveThought(pub);
      const toolId = event.toolId ? String(event.toolId) : '';
      let idx = toolId && pub.toolIndices.has(toolId) ? pub.toolIndices.get(toolId)! : -1;
      if (idx < 0) {
        if (pub.stepCount >= MAX_STEPS) return;
        idx = pub.stepCount++;
        if (toolId) pub.toolIndices.set(toolId, idx);
      }
      const step = compactToolStep(event, { offset: pub.textLen, done: Boolean(event.done) });
      if (!step) return;
      pub.pendingSteps.push({ idx, step, patch: Boolean(event.update) });
      this.schedulePublish(pub, 40);
      if (!step.im && pub.thumbCount < MAX_THUMBS_PER_TURN && isReadTool(step.n, step.k)) {
        const target = String(event.command || event.file || '').trim().replace(/^["']|["']$/g, '');
        if (looksLikeImagePath(target)) {
          pub.thumbCount++;
          void this.attachThumbAsync(pub, idx, target);
        }
      }
      return;
    }
    if (event.type === 'tool_end') {
      const toolId = event.toolId ? String(event.toolId) : '';
      const idx = toolId && pub.toolIndices.has(toolId) ? pub.toolIndices.get(toolId)! : -1;
      if (idx < 0) return;
      const patch: Json = { dn: true };
      if (event.error) patch.e = typeof event.error === 'string' ? clip(event.error.trim(), 160) : true;
      if (Number.isFinite(Number(event.durationMs))) patch.d = Math.round(Number(event.durationMs));
      if (Number.isInteger(event.exitCode) && event.exitCode !== 0) patch.xc = event.exitCode;
      if (typeof event.diff === 'string' && event.diff.length) {
        const { added, removed } = countDiff(event.diff);
        if (added > 0) patch.da = added;
        if (removed > 0) patch.dr = removed;
        const diffBytes = Buffer.byteLength(event.diff, 'utf8');
        if (diffBytes <= INLINE_DIFF_MAX) patch.df = event.diff;
        else patch.dt = diffBytes;
      }
      if (typeof event.output === 'string' && event.output.length) {
        const outBytes = Buffer.byteLength(event.output, 'utf8');
        if (TODO_TOOL_RE.test(String(event.name || ''))) {
          patch.out = clip(event.output, TODO_OUT_MAX);
          if (outBytes > Buffer.byteLength(patch.out, 'utf8')) patch.ot = outBytes;
        } else if (event.error || STATUS_TOOL_RE.test(String(event.name || ''))) {
          patch.out = clip(event.output, SHORT_OUT_MAX);
          if (outBytes > Buffer.byteLength(patch.out, 'utf8')) patch.ot = outBytes;
        } else {
          patch.ot = outBytes;
        }
      }
      if (Array.isArray(event.images) && event.images.length) {
        const imgs = event.images
          .filter((img: Json) => (img?.mime || img?.mediaType) && typeof img?.data === 'string' && img.data.length <= 24 * 1024)
          .slice(0, 2)
          .map((img: Json) => ({ m: String(img.mime || img.mediaType), d: String(img.data) }));
        if (imgs.length) patch.im = imgs;
      }
      pub.pendingSteps.push({ idx, step: patch, patch: true });
      this.schedulePublish(pub, 40);
    }
  }

  endTurn(chatId: string, { interrupted = false } = {}): void {
    const pub = this.published.get(chatId);
    if (!pub) return;
    this.closeActiveThought(pub, interrupted);
    pub.pendingDone = true;
    this.stopTimers(chatId);
    void this.flushPublish(chatId).finally(() => {
      if (this.published.get(chatId) === pub) this.published.delete(chatId);
    });
  }

  private closeActiveThought(pub: PublishedTurn, interrupted = false): void {
    if (pub.activeThoughtIdx === null) return;
    const dur = pub.activeThoughtStartedAt > 0 ? Math.max(0, Date.now() - pub.activeThoughtStartedAt) : undefined;
    if (pub.pendingThought && pub.pendingThought.idx === pub.activeThoughtIdx) {
      pub.pendingThought.done = true;
      if (dur !== undefined) pub.pendingThought.durationMs = dur;
      if (interrupted) pub.pendingThought.interrupted = true;
    } else {
      pub.pendingSteps.push({
        idx: pub.activeThoughtIdx,
        step: { dn: true, ...(dur !== undefined ? { d: dur } : {}), ...(interrupted ? { i: true } : {}) },
        patch: true,
      });
    }
    pub.activeThoughtIdx = null;
    pub.activeThoughtStartedAt = 0;
  }

  private async attachThumbAsync(pub: PublishedTurn, idx: number, filePath: string): Promise<void> {
    try {
      const st = await fs.promises.stat(filePath);
      if (!st.isFile() || st.size === 0 || st.size > 40 * 1024 * 1024) return;
      const key = `${filePath}:${st.size}:${Math.round(st.mtimeMs)}`;
      let b64 = this.thumbCache.get(key) || '';
      if (!b64) {
        const encoded = await shrinkImage(filePath, { width: 320, maxBytes: THUMB_MAX_BYTES });
        if (!encoded) return;
        b64 = encoded;
        if (this.thumbCache.size > 64) this.thumbCache.clear();
        this.thumbCache.set(key, b64);
      }
      if (this.published.get(pub.chatId) !== pub) return;
      pub.pendingSteps.push({ idx, step: { im: [{ m: 'image/jpeg', d: b64 }] }, patch: true });
      this.schedulePublish(pub, 40);
    } catch { /* file unreadable or ffmpeg missing */ }
  }

  private stopTimers(chatId: string): void {
    const pub = this.published.get(chatId);
    if (!pub) return;
    if (pub.timer) { clearTimeout(pub.timer); pub.timer = null; }
    if (pub.heartbeat) { clearInterval(pub.heartbeat); pub.heartbeat = null; }
  }

  private schedulePublish(pub: PublishedTurn, delayMs: number): void {
    if (this.closed || pub.timer) return;
    pub.timer = setTimeout(() => {
      pub.timer = null;
      void this.flushPublish(pub.chatId);
    }, delayMs);
    pub.timer.unref?.();
  }

  private async flushPublish(chatId: string): Promise<void> {
    const pub = this.published.get(chatId);
    const nodeId = this.activeNode();
    if (!pub || !nodeId) return;
    if (pub.flushing) { pub.again = true; return; }
    pub.flushing = true;
    try {
      const payload: Json = {
        nodeId,
        sessionDir: this.sessionDir,
        device: this.device,
        op: 'put',
        chatId: pub.chatId,
        turnId: pub.turnId,
        agent: pub.agent || undefined,
        modelLabel: pub.modelLabel || undefined,
        startedAt: pub.startedAt,
        ...(pub.pendingReset ? { reset: true, ...(pub.userText ? { userText: pub.userText } : {}) } : {}),
        ...(pub.pendingText ? { textAppend: pub.pendingText } : {}),
        ...(pub.pendingThought ? { thoughtAppend: pub.pendingThought } : {}),
        ...(pub.pendingSteps.length ? { steps: pub.pendingSteps } : {}),
        ...(pub.pendingDone ? { done: true } : {}),
      };
      pub.pendingReset = false;
      pub.pendingText = '';
      pub.pendingThought = null;
      pub.pendingSteps = [];
      const res = await this.callLive(payload);
      if (res?.unsupported) {
        this.unsupportedUntil = Date.now() + UNSUPPORTED_RETRY_MS;
      }
    } catch {
      // Ephemeral live updates are best-effort; never interrupt or block a running turn.
    } finally {
      pub.flushing = false;
      if (pub.again && this.published.get(chatId) === pub) {
        pub.again = false;
        this.schedulePublish(pub, 80);
      }
    }
  }

  // --- Subscriber side (Machine B watching remote turns) -----------------------------------------

  private schedulePoll(ms: number): void {
    if (this.closed || !this.activeNode()) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.pollOnce();
    }, ms);
    this.pollTimer.unref?.();
  }

  async pollNow(): Promise<void> {
    if (this.closed || !this.activeNode()) return;
    if (this.pollRunning) return;
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    await this.pollOnce({ waitMs: 0 });
  }

  private pollOnce({ waitMs }: { waitMs?: number } = {}): Promise<void> {
    if (this.pollRunning) return this.pollRunning;
    this.pollRunning = this.runPoll(waitMs).finally(() => { this.pollRunning = null; });
    return this.pollRunning;
  }

  private async runPoll(overrideWaitMs?: number): Promise<void> {
    const nodeId = this.activeNode();
    if (!nodeId || this.closed) return;
    const awake = this.awake();
    const activeChat = this.activeChatId() || this.pollChatId || '';
    if (activeChat !== this.pollChatId) {
      this.pollChatId = activeChat;
      const cached = this.liveChats.get(activeChat);
      this.pollChatRev = cached ? Number(cached.rev || 0) : 0;
    }
    const wait = overrideWaitMs !== undefined
      ? overrideWaitMs
      : (awake && this.pollEpoch ? this.longPollWaitMs : 0);
    let nextDelay = awake ? 120 : this.idlePollMs;
    try {
      const res = await this.callLive({
        nodeId,
        sessionDir: this.sessionDir,
        device: this.device,
        op: 'poll',
        ...(this.pollEpoch ? { since: this.pollRev, epoch: this.pollEpoch } : {}),
        ...(activeChat ? { chatId: activeChat, ...(this.pollChatRev ? { chatRev: this.pollChatRev } : {}) } : {}),
        waitMs: wait,
      });
      if (this.closed || this.activeNode() !== nodeId) return;
      if (res?.unsupported) {
        this.unsupportedUntil = Date.now() + UNSUPPORTED_RETRY_MS;
        return;
      }
      this.pollFails = 0;
      this.pollFailedAt = 0;
      if (res?.epoch) this.pollEpoch = String(res.epoch);
      if (Number.isFinite(Number(res?.rev))) this.pollRev = Number(res.rev);

      if (!res?.unchanged) {
        const list: Json[] = Array.isArray(res?.active) ? res.active : [];
        const prevIds = new Set(this.activeSummaries.keys());
        this.activeSummaries.clear();
        for (const item of list) {
          if (!item?.id) continue;
          const id = String(item.id);
          this.activeSummaries.set(id, item);
          if (item.done && this.doneNotified.get(id) !== String(item.turnId || '')) {
            this.doneNotified.set(id, String(item.turnId || ''));
            this.liveChats.delete(id);
            if (id === activeChat) {
              this.pollChatRev = 0;
              this.onLiveChat(id, null);
            }
            this.onRemoteTurnDone(id);
          }
        }
        // Clear any live chat that disappeared from the active list (finished or expired).
        for (const prevId of prevIds) {
          if (!this.activeSummaries.has(prevId)) {
            const had = this.liveChats.delete(prevId);
            if (had && prevId === activeChat) {
              this.pollChatRev = 0;
              this.onLiveChat(prevId, null);
              this.onRemoteTurnDone(prevId);
            }
          }
        }
        if (res?.chat && typeof res.chat === 'object') {
          const expanded = expandLiveChat(res.chat);
          if (expanded) {
            if (expanded.done) {
              this.liveChats.delete(expanded.id);
              if (expanded.id === activeChat) {
                this.pollChatRev = expanded.rev;
                this.onLiveChat(expanded.id, null);
              }
              if (this.doneNotified.get(expanded.id) !== expanded.turnId) {
                this.doneNotified.set(expanded.id, expanded.turnId);
                this.onRemoteTurnDone(expanded.id);
              }
            } else {
              this.liveChats.set(expanded.id, expanded);
              if (expanded.id === activeChat) {
                this.pollChatRev = expanded.rev;
                this.onLiveChat(expanded.id, expanded);
              }
            }
          }
        }
        this.onActiveSummary(this.activeRemoteTurns());
      }
      if (!awake) nextDelay = this.idlePollMs;
      else if (!wait) nextDelay = 120;
    } catch (error) {
      if (this.closed || this.activeNode() !== nodeId) return;
      const code = String((error as { code?: unknown } | null)?.code || '');
      if (code === 'UNKNOWN_METHOD') {
        this.unsupportedUntil = Date.now() + UNSUPPORTED_RETRY_MS;
        return;
      }
      this.pollFailedAt = Date.now();
      nextDelay = Math.min(RETRY_BASE_MS * 2 ** Math.min(this.pollFails++, 5), RETRY_MAX_MS);
    } finally {
      this.schedulePoll(nextDelay);
    }
  }

  private computerId(): string {
    if (this.directComputer) return this.directComputer;
    const file = path.join(this.sessionDir, 'chat-sync', 'computer');
    try {
      const existing = fs.readFileSync(file, 'utf8').trim();
      if (existing) { this.directComputer = existing; return existing; }
    } catch { /* generate below */ }
    const generated = crypto.randomBytes(8).toString('hex');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, generated, 'utf8');
    } catch { /* in-memory fallback */ }
    this.directComputer = generated;
    return generated;
  }

  private async callDirectHub(payload: Json): Promise<Json> {
    if (typeof this.nodes?.link !== 'function') return { unsupported: true };
    const link = this.nodes.link(payload.nodeId);
    const computer = this.computerId();
    const req: Json = payload.op === 'put'
      ? {
          op: 'livePut',
          id: payload.chatId,
          turnId: payload.turnId,
          computer,
          device: payload.device,
          agent: payload.agent,
          modelLabel: payload.modelLabel,
          startedAt: payload.startedAt,
          userText: payload.userText,
          reset: payload.reset,
          textAppend: payload.textAppend,
          thoughtAppend: payload.thoughtAppend,
          steps: payload.steps,
          done: payload.done,
          clear: payload.clear,
        }
      : {
          op: 'livePoll',
          computer,
          since: payload.since,
          epoch: payload.epoch,
          chatId: payload.chatId,
          chatRev: payload.chatRev,
          z: true,
          waitMs: payload.waitMs || 0,
        };
    try {
      const res = await link.call('clanker/hub.shelf', req);
      if (typeof res?.chatZ === 'string' && res.chatZ) {
        res.chat = JSON.parse(zlib.inflateRawSync(Buffer.from(res.chatZ, 'base64')).toString('utf8'));
        delete res.chatZ;
      }
      return res;
    } catch (error) {
      const msg = String((error as Error)?.message || error);
      if (/unknown variant `live(?:Put|Poll)`|UNKNOWN_METHOD/i.test(msg)) return { unsupported: true };
      throw error;
    }
  }

  private async callLive(payload: Json): Promise<Json> {
    const run = async (): Promise<Json> => {
      if (this.directHub) return this.callDirectHub(payload);
      try {
        return await this.nodes.call('clanker/nodes.live', payload);
      } catch (error) {
        const code = String((error as { code?: unknown } | null)?.code || '');
        if (code === 'UNKNOWN_METHOD' && typeof this.nodes?.link === 'function') {
          this.directHub = true;
          return this.callDirectHub(payload);
        }
        throw error;
      }
    };
    const waitMs = Number(payload.waitMs || 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Live sync timed out.')), ANSWER_MS + waitMs);
      timer.unref?.();
    });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }
}

module.exports = { LiveSync, compactToolStep, expandCompactStep, expandLiveChat };

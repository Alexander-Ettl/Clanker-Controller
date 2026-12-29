'use strict';

// Real-time multi-device workspace sync over `clanker/nodes.workspace` (and direct `clanker/hub.shelf`
// fallback): prompt queues, composer drafts, scheduled prompts (`scheduler-queue.json`), and live
// presence across desktops, laptops, and `hub-web` phones.
//
// Design:
// - Optimistic local-first UX: every local edit applies instantaneously; compact delta patches flush
//   in the background (150ms for queue/scheduler, 400ms for drafts, 300ms for presence).
// - Item-level LWW + tombstones: deleted or dispatched prompts stay deleted even if an offline device
//   reconnects with stale state; remote text edits preserve local attachment file paths.
// - Near-zero idle bandwidth: one Condvar-backed long-poll wakes in <50ms on change and sends ~75B when idle.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const zlib = require('node:zlib') as typeof import('node:zlib');

type Json = Record<string, any>;

const QUEUE_DEBOUNCE_MS = 150;
const DRAFT_DEBOUNCE_MS = 400;
const SCHEDULER_DEBOUNCE_MS = 150;
const PRESENCE_DEBOUNCE_MS = 300;
const PRESENCE_HEARTBEAT_MS = 25_000;
const LONG_POLL_WAIT_MS = 15_000;
const IDLE_POLL_MS = 10_000;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const ANSWER_MS = 15_000;
const UNSUPPORTED_RETRY_MS = 5 * 60_000;

function clip(value: unknown, max: number): string {
  const s = String(value || '');
  return s.length <= max ? s : s.slice(0, max);
}

function stableHash(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);
}

function safeBaseName(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return path.posix.basename(s.replace(/\\/g, '/'));
}

function exportAttachmentMeta(attachments: unknown, device: string): Json[] {
  if (!Array.isArray(attachments) || !attachments.length) return [];
  const out: Json[] = [];
  for (const item of attachments) {
    if (out.length >= 16) break;
    if (typeof item === 'string') {
      const name = safeBaseName(item);
      if (name) out.push({ name: clip(name, 256), size: 0, mimeType: '', originDevice: clip(device, 80) });
    } else if (item && typeof item === 'object') {
      const obj = item as Json;
      const name = safeBaseName(obj.name || obj.relativePath || obj.absolutePath || obj.path || '');
      if (!name) continue;
      out.push({
        name: clip(name, 256),
        size: Number.isFinite(Number(obj.size)) ? Math.max(0, Math.round(Number(obj.size))) : 0,
        mimeType: clip(obj.mimeType || obj.mime || '', 128),
        originDevice: clip(obj.originDevice || device || '', 80),
      });
    }
  }
  return out;
}

/**
 * Pure LWW + tombstone merge of a hub `SyncedChatQueue` into local queue state.
 * Preserves local attachment paths on turns that already exist locally (so phone/laptop text edits
 * never strip screenshots attached on the home PC).
 */
function mergeQueueState(
  local: { turns: Json[]; paused: boolean; order: string[]; pausedAt?: number; orderAt?: number; tombstones?: Map<string, number> },
  remote: Json,
): { changed: boolean; turns: Json[]; paused: boolean; order: string[]; pausedAt: number; orderAt: number } {
  const remoteTurnsObj = remote?.turns && typeof remote.turns === 'object' ? remote.turns as Record<string, Json> : {};
  const localById = new Map<string, Json>();
  for (const t of local.turns || []) {
    if (t?.id) localById.set(String(t.id), { ...t });
  }
  const tombstones = local.tombstones || new Map<string, number>();
  let changed = false;

  for (const [id, rt] of Object.entries(remoteTurnsObj)) {
    if (!rt || typeof rt !== 'object') continue;
    const existing = localById.get(id);
    const rUpdated = Number(rt.updatedAt || 0);
    const rDeletedAt = Number(rt.deletedAt || rUpdated || 0);
    const localTs = existing ? Number(existing.syncedUpdatedAt || existing.historyQueuedAt || 0) : (tombstones.get(id) || 0);

    if (rt.deleted) {
      if (existing && rDeletedAt >= localTs) {
        localById.delete(id);
        tombstones.set(id, rDeletedAt);
        changed = true;
      } else if (!existing && rDeletedAt > (tombstones.get(id) || 0)) {
        tombstones.set(id, rDeletedAt);
      }
      continue;
    }

    const deadAt = tombstones.get(id) || 0;
    if (deadAt > 0 && rUpdated <= deadAt) continue;

    if (!existing) {
      const nextTurn: Json = {
        id,
        text: String(rt.text || ''),
        queued: true,
        editing: false,
        scheduling: false,
        ...(rt.promptTitle ? { promptTitle: String(rt.promptTitle) } : {}),
        ...(rt.modelId ? { modelId: String(rt.modelId) } : {}),
        ...(rt.planMode ? { planMode: true } : {}),
        ...(rt.pauseBefore ? { pauseBefore: true } : {}),
        ...(rt.priority ? { priority: true } : {}),
        ...(rt.placeId ? { placeId: String(rt.placeId) } : {}),
        ...(rt.placeLabel ? { placeLabel: String(rt.placeLabel) } : {}),
        ...(rt.placePlatform ? { placePlatform: String(rt.placePlatform) } : {}),
        ...(Array.isArray(rt.attachments) && rt.attachments.length ? { syncedAttachments: rt.attachments } : {}),
        historyQueuedAt: rUpdated || Date.now(),
        syncedUpdatedAt: rUpdated || Date.now(),
        ...(rt.device ? { syncedFrom: String(rt.device) } : {}),
      };
      localById.set(id, nextTurn);
      changed = true;
      continue;
    }

    if (rUpdated < localTs) continue;
    // Never clobber a turn currently open in the local inline editor.
    if (existing.editing) continue;

    const merged: Json = {
      ...existing,
      text: String(rt.text ?? existing.text ?? ''),
      planMode: Boolean(rt.planMode),
      pauseBefore: Boolean(rt.pauseBefore),
      priority: Boolean(rt.priority),
      syncedUpdatedAt: rUpdated || Date.now(),
    };
    if (rt.promptTitle) merged.promptTitle = String(rt.promptTitle); else delete merged.promptTitle;
    if (rt.modelId) merged.modelId = String(rt.modelId); else delete merged.modelId;
    if (rt.placeId) {
      merged.placeId = String(rt.placeId);
      if (rt.placeLabel) merged.placeLabel = String(rt.placeLabel);
      if (rt.placePlatform) merged.placePlatform = String(rt.placePlatform);
    } else {
      delete merged.placeId; delete merged.placeLabel; delete merged.placePlatform;
    }
    if (Array.isArray(rt.attachments) && rt.attachments.length && !Array.isArray(existing.attachments)?.valueOf()) {
      merged.syncedAttachments = rt.attachments;
    }
    // Preserve existing local `attachments` file paths untouched!
    if (existing.attachments) merged.attachments = existing.attachments;

    if (
      merged.text !== existing.text
      || merged.promptTitle !== existing.promptTitle
      || merged.modelId !== existing.modelId
      || Boolean(merged.planMode) !== Boolean(existing.planMode)
      || Boolean(merged.pauseBefore) !== Boolean(existing.pauseBefore)
      || Boolean(merged.priority) !== Boolean(existing.priority)
      || merged.placeId !== existing.placeId
    ) {
      localById.set(id, merged);
      changed = true;
    }
  }

  let paused = Boolean(local.paused);
  let pausedAt = Number(local.pausedAt || 0);
  const rPausedAt = Number(remote?.pausedAt || 0);
  if (typeof remote?.paused === 'boolean' && rPausedAt >= pausedAt && remote.paused !== paused) {
    paused = remote.paused;
    pausedAt = rPausedAt;
    changed = true;
  }

  let order = Array.isArray(local.order) ? [...local.order] : [];
  let orderAt = Number(local.orderAt || 0);
  const rOrderAt = Number(remote?.orderAt || 0);
  if (Array.isArray(remote?.order) && rOrderAt >= orderAt) {
    const clean = remote.order.filter((k: unknown) => typeof k === 'string' && k.length);
    if (JSON.stringify(clean) !== JSON.stringify(order)) {
      order = clean;
      orderAt = rOrderAt;
      changed = true;
    }
  }

  // Order turns cleanly according to `order` (preserving any newly added turns at the tail).
  const ordered: Json[] = [];
  const seen = new Set<string>();
  for (const key of order) {
    const id = key.startsWith('turn:') ? key.slice(5) : key;
    const item = localById.get(id);
    if (item && !seen.has(id)) {
      ordered.push(item);
      seen.add(id);
    }
  }
  for (const [id, item] of localById) {
    if (!seen.has(id)) ordered.push(item);
  }
  if (!changed && ordered.length === (local.turns || []).length) {
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i].id !== local.turns[i]?.id) { changed = true; break; }
    }
  }

  return { changed, turns: ordered, paused, order, pausedAt, orderAt };
}

/**
 * Pure LWW + tombstone merge of hub `SyncedScheduler` tasks into local `SchedulerQueue.tasks`.
 * Preserves local staged `attachments` and `ownerComputer` execution ownership.
 */
function mergeSchedulerTasks(
  localTasks: Json[],
  remoteSched: Json,
  { localOrderAt = 0, tombstones = new Map<string, number>() }: { localOrderAt?: number; tombstones?: Map<string, number> } = {},
): { changed: boolean; tasks: Json[]; orderAt: number } {
  const incoming: Json[] = Array.isArray(remoteSched?.tasks) ? remoteSched.tasks : [];
  const byId = new Map<string, Json>();
  const origOrder: string[] = [];
  for (const t of localTasks || []) {
    if (t?.id) {
      byId.set(String(t.id), { ...t });
      origOrder.push(String(t.id));
    }
  }
  let changed = false;

  for (const rt of incoming) {
    if (!rt?.id) continue;
    const id = String(rt.id);
    const existing = byId.get(id);
    const rUpdated = Number(rt.updatedAt || 0);
    const rDeletedAt = Number(rt.deletedAt || rUpdated || 0);
    const localTs = existing
      ? Number(existing.syncedUpdatedAt || Date.parse(existing.completedAt || existing.dispatchedAt || existing.createdAt || '') || 0)
      : (tombstones.get(id) || 0);

    if (rt.deleted) {
      if (existing && rDeletedAt >= localTs) {
        if (existing.status !== 'cancelled') {
          existing.status = 'cancelled';
          existing.syncedUpdatedAt = rDeletedAt;
          changed = true;
        }
        tombstones.set(id, rDeletedAt);
      } else if (rDeletedAt > (tombstones.get(id) || 0)) {
        tombstones.set(id, rDeletedAt);
      }
      continue;
    }

    const deadAt = tombstones.get(id) || 0;
    if (deadAt > 0 && rUpdated <= deadAt) continue;

    if (!existing) {
      const created: Json = {
        id,
        model: String(rt.model || 'auto'),
        ...(rt.modelId ? { modelId: String(rt.modelId) } : {}),
        ...(rt.resetWindow ? { resetWindow: String(rt.resetWindow) } : {}),
        ...(rt.resetAgent ? { resetAgent: String(rt.resetAgent) } : {}),
        ...(rt.projectId ? { projectId: String(rt.projectId) } : {}),
        ...(rt.chatId ? { chatId: String(rt.chatId) } : {}),
        prompt: String(rt.prompt || ''),
        ...(rt.promptTitle ? { promptTitle: String(rt.promptTitle) } : {}),
        attachments: [],
        ...(Array.isArray(rt.attachments) && rt.attachments.length ? { syncedAttachments: rt.attachments } : {}),
        dispatchTrigger: rt.dispatchTrigger === 'fixed-time' ? 'fixed-time' : 'quota-reset',
        ...(rt.dispatchTime ? { dispatchTime: String(rt.dispatchTime) } : {}),
        ...(rt.notBefore ? { notBefore: String(rt.notBefore) } : {}),
        ...(rt.fromLimit ? { fromLimit: true } : {}),
        ...(rt.unrun ? { unrun: true } : {}),
        ...(rt.manual ? { manual: true } : {}),
        ...(rt.pauseBefore ? { pauseBefore: true } : {}),
        ...(rt.recurrence ? { recurrence: rt.recurrence } : {}),
        status: String(rt.status || 'pending'),
        retryCount: Number(rt.retryCount || 0),
        createdAt: String(rt.createdAt || new Date(rUpdated || Date.now()).toISOString()),
        ...(rt.dispatchedAt ? { dispatchedAt: String(rt.dispatchedAt) } : {}),
        ...(rt.completedAt ? { completedAt: String(rt.completedAt) } : {}),
        ...(rt.outputPreview ? { outputPreview: String(rt.outputPreview) } : {}),
        ...(rt.error ? { error: String(rt.error) } : {}),
        ...(rt.retryAfter ? { retryAfter: String(rt.retryAfter) } : {}),
        ...(rt.interruptedAt ? { interruptedAt: String(rt.interruptedAt) } : {}),
        ...(rt.interruptedReason ? { interruptedReason: String(rt.interruptedReason) } : {}),
        ...(rt.ownerComputer ? { ownerComputer: String(rt.ownerComputer) } : {}),
        ...(rt.ownerDevice ? { ownerDevice: String(rt.ownerDevice) } : {}),
        syncedUpdatedAt: rUpdated || Date.now(),
      };
      byId.set(id, created);
      origOrder.push(id);
      changed = true;
      continue;
    }

    if (rUpdated < localTs || existing.editing) continue;

    const merged: Json = {
      ...existing,
      model: String(rt.model || existing.model || 'auto'),
      prompt: String(rt.prompt ?? existing.prompt ?? ''),
      dispatchTrigger: rt.dispatchTrigger === 'fixed-time' ? 'fixed-time' : (rt.dispatchTrigger === 'quota-reset' ? 'quota-reset' : existing.dispatchTrigger),
      status: String(rt.status || existing.status || 'pending'),
      retryCount: Number.isFinite(Number(rt.retryCount)) ? Number(rt.retryCount) : (existing.retryCount || 0),
      syncedUpdatedAt: rUpdated || Date.now(),
    };
    const optStrings = [
      'modelId', 'resetWindow', 'resetAgent', 'projectId', 'chatId', 'promptTitle',
      'dispatchTime', 'notBefore', 'dispatchedAt', 'completedAt', 'outputPreview',
      'error', 'retryAfter', 'interruptedAt', 'interruptedReason',
    ];
    for (const k of optStrings) {
      if (rt[k]) merged[k] = String(rt[k]);
      else delete merged[k];
    }
    for (const k of ['fromLimit', 'unrun', 'manual', 'pauseBefore']) {
      if (rt[k]) merged[k] = true; else delete merged[k];
    }
    if (rt.recurrence) merged.recurrence = rt.recurrence; else delete merged.recurrence;
    if (rt.ownerComputer) merged.ownerComputer = String(rt.ownerComputer);
    if (rt.ownerDevice) merged.ownerDevice = String(rt.ownerDevice);
    // Preserve local staged attachment paths untouched!
    if (Array.isArray(existing.attachments)) merged.attachments = existing.attachments;

    const prevSnap = { ...existing, syncedUpdatedAt: 0 };
    const nextSnap = { ...merged, syncedUpdatedAt: 0 };
    if (JSON.stringify(prevSnap) !== JSON.stringify(nextSnap)) {
      byId.set(id, merged);
      changed = true;
    }
  }

  let orderAt = localOrderAt;
  let finalIds = origOrder.filter((id) => byId.has(id));
  const rOrderAt = Number(remoteSched?.orderAt || 0);
  if (Array.isArray(remoteSched?.order) && remoteSched.order.length && rOrderAt >= localOrderAt) {
    const wanted: string[] = [];
    const seen = new Set<string>();
    for (const id of remoteSched.order) {
      if (typeof id === 'string' && byId.has(id) && !seen.has(id)) {
        wanted.push(id);
        seen.add(id);
      }
    }
    for (const id of finalIds) {
      if (!seen.has(id)) { wanted.push(id); seen.add(id); }
    }
    if (JSON.stringify(wanted) !== JSON.stringify(finalIds)) {
      finalIds = wanted;
      changed = true;
    }
    orderAt = rOrderAt;
  }

  return {
    changed,
    tasks: finalIds.map((id) => byId.get(id)!).filter(Boolean),
    orderAt,
  };
}

class WorkspaceSync {
  nodes: any;
  sessionDir: string;
  device: string;
  platform: string;
  through: () => string;
  awake: () => boolean;
  isPrivateChat: (chatId: string) => boolean;
  isPrivateProject: (projectId: string) => boolean;
  onRemoteQueue: (chatId: string, remoteQueue: Json) => void;
  onRemoteDraft: (chatId: string, remoteDraft: Json) => void;
  onRemoteScheduler: (remoteSched: Json) => void;
  onPresence: (peers: Json[]) => void;
  log: { warn(...args: unknown[]): void };
  longPollWaitMs: number;
  idlePollMs: number;

  closed = false;
  unsupportedUntil = 0;
  directHub = false;
  directComputer = '';

  pollEpoch = '';
  pollRev = 0;
  pollPresenceRev = 0;
  pollRunning: Promise<void> | null = null;
  pollTimer: ReturnType<typeof setTimeout> | null = null;
  pollFails = 0;
  pollFailedAt = 0;

  // Deduplication hashes & known IDs so we send minimal delta patches + tombstones.
  queueHashes = new Map<string, string>();
  knownQueueIds = new Map<string, Set<string>>();
  draftHashes = new Map<string, string>();
  schedulerHash = '';
  knownSchedulerIds = new Set<string>();
  remotePeers: Json[] = [];

  // Pending debounced outgoing batches
  pendingQueues = new Map<string, Json>();
  pendingDrafts = new Map<string, Json>();
  pendingScheduler: Json | null = null;
  pendingPresence: Json | null = null;
  lastPresenceState: Json | null = null;
  flushTimer: ReturnType<typeof setTimeout> | null = null;
  flushRunning = false;
  flushAgain = false;
  presenceHeartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(deps: Json) {
    this.nodes = deps.nodes;
    this.sessionDir = deps.sessionDir;
    this.device = deps.device || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '') || 'another computer';
    this.platform = deps.platform || process.platform;
    this.through = deps.through;
    this.awake = deps.awake || (() => true);
    this.isPrivateChat = deps.isPrivateChat || (() => false);
    this.isPrivateProject = deps.isPrivateProject || (() => false);
    this.onRemoteQueue = deps.onRemoteQueue || (() => {});
    this.onRemoteDraft = deps.onRemoteDraft || (() => {});
    this.onRemoteScheduler = deps.onRemoteScheduler || (() => {});
    this.onPresence = deps.onPresence || (() => {});
    this.log = deps.log || { warn() {} };
    this.longPollWaitMs = typeof deps.longPollWaitMs === 'number' ? deps.longPollWaitMs : LONG_POLL_WAIT_MS;
    this.idlePollMs = typeof deps.idlePollMs === 'number' ? deps.idlePollMs : IDLE_POLL_MS;
  }

  activeNode(): string {
    if (this.closed || Date.now() < this.unsupportedUntil) return '';
    return String(this.through() || '');
  }

  computerId(): string {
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

  start(): void {
    if (!this.activeNode()) return;
    this.schedulePoll(250);
    if (!this.presenceHeartbeat) {
      this.presenceHeartbeat = setInterval(() => {
        if (this.closed || !this.activeNode() || !this.awake() || !this.lastPresenceState) return;
        this.pendingPresence = { ...this.lastPresenceState };
        this.scheduleFlush(50);
      }, PRESENCE_HEARTBEAT_MS);
      this.presenceHeartbeat.unref?.();
    }
  }

  restart(): void {
    this.unsupportedUntil = 0;
    this.directHub = false;
    this.pollEpoch = '';
    this.pollRev = 0;
    this.pollPresenceRev = 0;
    this.pollFails = 0;
    this.pollFailedAt = 0;
    this.queueHashes.clear();
    this.draftHashes.clear();
    this.schedulerHash = '';
    this.remotePeers = [];
    this.onPresence([]);
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    if (this.activeNode()) this.start();
  }

  focused(): void {
    if (!this.activeNode()) return;
    if (this.pollFails > 0 && Date.now() - this.pollFailedAt < 15_000) return;
    this.schedulePoll(0);
    if (this.lastPresenceState) {
      this.pendingPresence = { ...this.lastPresenceState };
      this.scheduleFlush(80);
    }
  }

  blurred(): void {
    if (!this.activeNode()) return;
    if (this.lastPresenceState?.typing) {
      this.lastPresenceState = { ...this.lastPresenceState, typing: false };
      this.pendingPresence = { ...this.lastPresenceState };
      this.scheduleFlush(50);
    }
  }

  peersFor(chatId?: string): Json[] {
    if (!chatId) return this.remotePeers.slice();
    return this.remotePeers.filter((p) => p.chatId === chatId);
  }

  dispose(): void {
    if (this.activeNode() && this.lastPresenceState) {
      void this.callWorkspace({
        nodeId: this.activeNode(),
        sessionDir: this.sessionDir,
        device: this.device,
        op: 'put',
        presence: { clear: true },
      }).catch(() => {});
    }
    this.closed = true;
    if (this.pollTimer) { clearTimeout(this.pollTimer); this.pollTimer = null; }
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (this.presenceHeartbeat) { clearInterval(this.presenceHeartbeat); this.presenceHeartbeat = null; }
  }

  // --- Outgoing publishers -----------------------------------------------------------------------

  pushQueue(chatId: string, state: { turns?: Json[]; paused?: boolean; order?: string[]; pausedAt?: number; orderAt?: number }, { immediate = false } = {}): void {
    if (!chatId || !this.activeNode() || this.isPrivateChat(chatId)) return;
    const now = Date.now();
    const activeTurns = (Array.isArray(state?.turns) ? state.turns : []).filter((t) => t?.id && !t.questionAnswer);
    const currentIds = new Set<string>(activeTurns.map((t) => String(t.id)));
    const prevIds = this.knownQueueIds.get(chatId) || new Set<string>();
    const wireTurns: Json[] = activeTurns.map((t) => ({
      id: String(t.id),
      text: clip(t.text || '', 64 * 1024),
      ...(t.promptTitle ? { promptTitle: clip(t.promptTitle, 512) } : {}),
      ...(t.modelId ? { modelId: clip(t.modelId, 128) } : {}),
      ...(t.planMode ? { planMode: true } : {}),
      ...(t.pauseBefore ? { pauseBefore: true } : {}),
      ...(t.priority ? { priority: true } : {}),
      ...(t.placeId ? { placeId: clip(t.placeId, 128) } : {}),
      ...(t.placeLabel ? { placeLabel: clip(t.placeLabel, 128) } : {}),
      ...(t.placePlatform ? { placePlatform: clip(t.placePlatform, 64) } : {}),
      attachments: exportAttachmentMeta(t.attachments || t.syncedAttachments, this.device),
      updatedAt: Number(t.syncedUpdatedAt || now),
      computer: this.computerId(),
      device: this.device,
    }));
    // Emit tombstones for any turn removed or dispatched since our last sync.
    for (const oldId of prevIds) {
      if (!currentIds.has(oldId)) {
        wireTurns.push({
          id: oldId,
          text: '',
          deleted: true,
          deletedAt: now,
          updatedAt: now,
          computer: this.computerId(),
          device: this.device,
        });
      }
    }
    this.knownQueueIds.set(chatId, currentIds);

    const order = Array.isArray(state?.order) ? state.order.filter((k) => typeof k === 'string') : [];
    const paused = Boolean(state?.paused);
    const sig = stableHash({
      paused,
      order,
      turns: wireTurns.map((t) => ({
        id: t.id, text: t.text, promptTitle: t.promptTitle, modelId: t.modelId,
        planMode: t.planMode, pauseBefore: t.pauseBefore, priority: t.priority,
        placeId: t.placeId, deleted: t.deleted, attachments: t.attachments,
      })),
    });
    if (this.queueHashes.get(chatId) === sig) return;
    this.queueHashes.set(chatId, sig);

    this.pendingQueues.set(chatId, {
      chatId,
      turns: wireTurns,
      order,
      orderAt: Number(state?.orderAt || now),
      paused,
      pausedAt: Number(state?.pausedAt || now),
      replaceAttachments: true,
    });
    this.scheduleFlush(immediate ? 10 : QUEUE_DEBOUNCE_MS);
  }

  /** Seeds known turn IDs from an incoming remote queue so we don't accidentally drop tombstones. */
  noteSyncedQueue(chatId: string, state: { turns?: Json[]; paused?: boolean; order?: string[] }): void {
    const activeTurns = (Array.isArray(state?.turns) ? state.turns : []).filter((t) => t?.id && !t.questionAnswer);
    this.knownQueueIds.set(chatId, new Set(activeTurns.map((t) => String(t.id))));
    const sig = stableHash({
      paused: Boolean(state?.paused),
      order: Array.isArray(state?.order) ? state.order.filter((k) => typeof k === 'string') : [],
      turns: activeTurns.map((t) => ({
        id: String(t.id), text: clip(t.text || '', 64 * 1024), promptTitle: t.promptTitle ? clip(t.promptTitle, 512) : undefined,
        modelId: t.modelId ? clip(t.modelId, 128) : undefined, planMode: Boolean(t.planMode) || undefined,
        pauseBefore: Boolean(t.pauseBefore) || undefined, priority: Boolean(t.priority) || undefined,
        placeId: t.placeId ? clip(t.placeId, 128) : undefined, deleted: undefined,
        attachments: exportAttachmentMeta(t.attachments || t.syncedAttachments, this.device),
      })),
    });
    this.queueHashes.set(chatId, sig);
  }

  pushDraft(chatId: string, text: string, { immediate = false } = {}): void {
    if (!chatId || !this.activeNode() || this.isPrivateChat(chatId)) return;
    const clipped = clip(text || '', 64 * 1024);
    const sig = stableHash(clipped);
    if (this.draftHashes.get(chatId) === sig) return;
    this.draftHashes.set(chatId, sig);
    this.pendingDrafts.set(chatId, {
      chatId,
      text: clipped,
      updatedAt: Date.now(),
    });
    this.scheduleFlush(immediate ? 10 : DRAFT_DEBOUNCE_MS);
  }

  noteSyncedDraft(chatId: string, text: string): void {
    this.draftHashes.set(chatId, stableHash(clip(text || '', 64 * 1024)));
  }

  pushScheduler(tasks: Json[], { orderAt, immediate = false }: { orderAt?: number; immediate?: boolean } = {}): void {
    if (!this.activeNode()) return;
    const now = Date.now();
    const myComp = this.computerId();
    const shareable = (Array.isArray(tasks) ? tasks : []).filter((t) => {
      if (!t?.id) return false;
      if (t.chatId && this.isPrivateChat(String(t.chatId))) return false;
      if (t.projectId && this.isPrivateProject(String(t.projectId))) return false;
      return true;
    });

    const currentIds = new Set<string>(shareable.map((t) => String(t.id)));
    const wireTasks: Json[] = shareable.map((t) => ({
      id: String(t.id),
      model: String(t.model || 'auto'),
      ...(t.modelId ? { modelId: String(t.modelId) } : {}),
      ...(t.resetWindow ? { resetWindow: String(t.resetWindow) } : {}),
      ...(t.resetAgent ? { resetAgent: String(t.resetAgent) } : {}),
      ...(t.projectId ? { projectId: String(t.projectId) } : {}),
      ...(t.chatId ? { chatId: String(t.chatId) } : {}),
      prompt: clip(t.prompt || '', 64 * 1024),
      ...(t.promptTitle ? { promptTitle: clip(t.promptTitle, 512) } : {}),
      attachments: exportAttachmentMeta(t.attachments || t.syncedAttachments, t.ownerDevice || this.device),
      dispatchTrigger: t.dispatchTrigger === 'fixed-time' ? 'fixed-time' : 'quota-reset',
      ...(t.dispatchTime ? { dispatchTime: String(t.dispatchTime) } : {}),
      ...(t.notBefore ? { notBefore: String(t.notBefore) } : {}),
      ...(t.fromLimit ? { fromLimit: true } : {}),
      ...(t.unrun ? { unrun: true } : {}),
      ...(t.manual ? { manual: true } : {}),
      ...(t.pauseBefore ? { pauseBefore: true } : {}),
      ...(t.recurrence ? { recurrence: t.recurrence } : {}),
      status: String(t.status || 'pending'),
      retryCount: Number(t.retryCount || 0),
      createdAt: String(t.createdAt || ''),
      ...(t.dispatchedAt ? { dispatchedAt: String(t.dispatchedAt) } : {}),
      ...(t.completedAt ? { completedAt: String(t.completedAt) } : {}),
      ...(t.outputPreview ? { outputPreview: clip(t.outputPreview, 1024) } : {}),
      ...(t.error ? { error: clip(t.error, 1024) } : {}),
      ...(t.retryAfter ? { retryAfter: String(t.retryAfter) } : {}),
      ...(t.interruptedAt ? { interruptedAt: String(t.interruptedAt) } : {}),
      ...(t.interruptedReason ? { interruptedReason: clip(t.interruptedReason, 512) } : {}),
      ownerComputer: String(t.ownerComputer || myComp),
      ownerDevice: String(t.ownerDevice || this.device),
      updatedAt: Number(t.syncedUpdatedAt || now),
      computer: myComp,
      device: this.device,
    }));

    for (const oldId of this.knownSchedulerIds) {
      if (!currentIds.has(oldId)) {
        wireTasks.push({
          id: oldId,
          prompt: '',
          status: 'cancelled',
          deleted: true,
          deletedAt: now,
          updatedAt: now,
          computer: myComp,
          device: this.device,
        });
      }
    }
    this.knownSchedulerIds = currentIds;

    const order = shareable.map((t) => String(t.id));
    const sig = stableHash({
      order,
      tasks: wireTasks.map((t) => ({
        id: t.id, model: t.model, modelId: t.modelId, prompt: t.prompt, promptTitle: t.promptTitle,
        dispatchTrigger: t.dispatchTrigger, dispatchTime: t.dispatchTime, notBefore: t.notBefore,
        pauseBefore: t.pauseBefore, status: t.status, retryCount: t.retryCount, deleted: t.deleted,
        ownerComputer: t.ownerComputer, error: t.error, completedAt: t.completedAt,
      })),
    });
    if (this.schedulerHash === sig) return;
    this.schedulerHash = sig;

    this.pendingScheduler = {
      tasks: wireTasks,
      order,
      orderAt: Number(orderAt || now),
      replaceAttachments: true,
    };
    this.scheduleFlush(immediate ? 10 : SCHEDULER_DEBOUNCE_MS);
  }

  noteSyncedScheduler(tasks: Json[]): void {
    const shareable = (Array.isArray(tasks) ? tasks : []).filter((t) => t?.id && (!t.chatId || !this.isPrivateChat(String(t.chatId))) && (!t.projectId || !this.isPrivateProject(String(t.projectId))));
    this.knownSchedulerIds = new Set(shareable.map((t) => String(t.id)));
    this.schedulerHash = stableHash({
      order: shareable.map((t) => String(t.id)),
      tasks: shareable.map((t) => ({
        id: String(t.id), model: String(t.model || 'auto'), modelId: t.modelId ? String(t.modelId) : undefined,
        prompt: clip(t.prompt || '', 64 * 1024), promptTitle: t.promptTitle ? clip(t.promptTitle, 512) : undefined,
        dispatchTrigger: t.dispatchTrigger === 'fixed-time' ? 'fixed-time' : 'quota-reset',
        dispatchTime: t.dispatchTime ? String(t.dispatchTime) : undefined,
        notBefore: t.notBefore ? String(t.notBefore) : undefined,
        pauseBefore: t.pauseBefore ? true : undefined,
        status: String(t.status || 'pending'), retryCount: Number(t.retryCount || 0), deleted: undefined,
        ownerComputer: String(t.ownerComputer || this.computerId()),
        error: t.error ? clip(t.error, 1024) : undefined,
        completedAt: t.completedAt ? String(t.completedAt) : undefined,
      })),
    });
  }

  updatePresence({ chatId = '', typing = false, editingQueueId = '', clear = false }: { chatId?: string; typing?: boolean; editingQueueId?: string; clear?: boolean } = {}): void {
    if (!this.activeNode()) return;
    if (clear) {
      this.lastPresenceState = null;
      this.pendingPresence = { clear: true };
      this.scheduleFlush(40);
      return;
    }
    const safeChat = chatId && !this.isPrivateChat(chatId) ? String(chatId) : '';
    const next: Json = {
      platform: this.platform,
      chatId: safeChat,
      typing: Boolean(typing && safeChat),
      ...(editingQueueId && safeChat ? { editingQueueId: String(editingQueueId) } : {}),
    };
    if (JSON.stringify(this.lastPresenceState) === JSON.stringify(next)) return;
    this.lastPresenceState = next;
    this.pendingPresence = { ...next };
    this.scheduleFlush(PRESENCE_DEBOUNCE_MS);
  }

  private scheduleFlush(delayMs: number): void {
    if (this.closed || !this.activeNode()) return;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushOut();
    }, delayMs);
    this.flushTimer.unref?.();
  }

  async flushNow(): Promise<void> {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    await this.flushOut();
  }

  private async flushOut(): Promise<void> {
    const nodeId = this.activeNode();
    if (!nodeId || this.closed) return;
    if (this.flushRunning) { this.flushAgain = true; return; }
    const queues = [...this.pendingQueues.values()];
    const drafts = [...this.pendingDrafts.values()];
    const scheduler = this.pendingScheduler;
    const presence = this.pendingPresence;
    if (!queues.length && !drafts.length && !scheduler && !presence) return;

    this.pendingQueues.clear();
    this.pendingDrafts.clear();
    this.pendingScheduler = null;
    this.pendingPresence = null;
    this.flushRunning = true;
    try {
      const res = await this.callWorkspace({
        nodeId,
        sessionDir: this.sessionDir,
        device: this.device,
        op: 'put',
        ...(queues.length ? { queues } : {}),
        ...(drafts.length ? { drafts } : {}),
        ...(scheduler ? { scheduler } : {}),
        ...(presence ? { presence } : {}),
      });
      if (res?.unsupported) {
        this.unsupportedUntil = Date.now() + UNSUPPORTED_RETRY_MS;
      }
    } catch {
      // Best-effort background sync; re-queued automatically on next local change or poll.
    } finally {
      this.flushRunning = false;
      if (this.flushAgain && !this.closed) {
        this.flushAgain = false;
        this.scheduleFlush(60);
      }
    }
  }

  // --- Incoming long-poll subscriber -------------------------------------------------------------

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
    const wait = overrideWaitMs !== undefined
      ? overrideWaitMs
      : (awake && this.pollEpoch ? this.longPollWaitMs : 0);
    let nextDelay = awake ? 120 : this.idlePollMs;
    try {
      const res = await this.callWorkspace({
        nodeId,
        sessionDir: this.sessionDir,
        device: this.device,
        op: 'poll',
        ...(this.pollEpoch ? { since: this.pollRev, presenceSince: this.pollPresenceRev, epoch: this.pollEpoch } : {}),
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
      if (Number.isFinite(Number(res?.presenceRev))) this.pollPresenceRev = Number(res.presenceRev);

      if (!res?.unchanged && res?.delta && typeof res.delta === 'object') {
        const delta = res.delta as Json;
        const myComp = this.computerId();
        if (delta.queues && typeof delta.queues === 'object') {
          for (const [chatId, q] of Object.entries(delta.queues as Record<string, Json>)) {
            if (!chatId || !q || this.isPrivateChat(chatId)) continue;
            if (q.computer && q.computer === myComp) continue;
            this.onRemoteQueue(chatId, q);
          }
        }
        if (delta.drafts && typeof delta.drafts === 'object') {
          for (const [chatId, d] of Object.entries(delta.drafts as Record<string, Json>)) {
            if (!chatId || !d || this.isPrivateChat(chatId)) continue;
            if (d.computer && d.computer === myComp) continue;
            this.onRemoteDraft(chatId, d);
          }
        }
        if (delta.scheduler && typeof delta.scheduler === 'object') {
          const sched = delta.scheduler as Json;
          const foreignTasks = Array.isArray(sched.tasks)
            ? sched.tasks.filter((t: Json) => !t.computer || t.computer !== myComp)
            : [];
          if (foreignTasks.length || (Array.isArray(sched.order) && sched.order.length)) {
            this.onRemoteScheduler({ ...sched, tasks: foreignTasks });
          }
        }
        if (Array.isArray(delta.presence)) {
          this.remotePeers = delta.presence.filter((p: Json) => p && (!p.computer || p.computer !== myComp));
          this.onPresence(this.remotePeers);
        }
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

  private async callDirectHub(payload: Json): Promise<Json> {
    if (typeof this.nodes?.link !== 'function') return { unsupported: true };
    const link = this.nodes.link(payload.nodeId);
    const computer = this.computerId();
    const req: Json = payload.op === 'put'
      ? {
          op: 'workspacePut',
          computer,
          device: payload.device,
          ...(payload.queues ? { queues: payload.queues } : {}),
          ...(payload.drafts ? { drafts: payload.drafts } : {}),
          ...(payload.scheduler ? { scheduler: payload.scheduler } : {}),
          ...(payload.presence ? { presence: payload.presence } : {}),
        }
      : {
          op: 'workspacePoll',
          computer,
          since: payload.since,
          presenceSince: payload.presenceSince,
          epoch: payload.epoch,
          z: true,
          waitMs: payload.waitMs || 0,
        };
    try {
      const res = await link.call('clanker/hub.shelf', req);
      if (typeof res?.deltaZ === 'string' && res.deltaZ) {
        res.delta = JSON.parse(zlib.inflateRawSync(Buffer.from(res.deltaZ, 'base64')).toString('utf8'));
        delete res.deltaZ;
      }
      return res;
    } catch (error) {
      const msg = String((error as Error)?.message || error);
      if (/unknown variant `workspace(?:Put|Poll)`|UNKNOWN_METHOD/i.test(msg)) return { unsupported: true };
      throw error;
    }
  }

  private async callWorkspace(payload: Json): Promise<Json> {
    const run = async (): Promise<Json> => {
      if (this.directHub) return this.callDirectHub(payload);
      try {
        return await this.nodes.call('clanker/nodes.workspace', payload);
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
      timer = setTimeout(() => reject(new Error('Workspace sync timed out.')), ANSWER_MS + waitMs);
      timer.unref?.();
    });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }
}

module.exports = { WorkspaceSync, exportAttachmentMeta, mergeQueueState, mergeSchedulerTasks };

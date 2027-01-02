'use strict';

// A chat whose agent works on another computer. It looks like any other chat, but this side only shows it and asks: the
// hub over there runs the turns, keeps the queue going and is the only one that writes the conversation.
//
// It is its own class so that nothing the local run does about sign-ins, usage limits, retries or undo ever reacts to
// what another computer's account said.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const { EventEmitter } = require('node:events') as typeof import('node:events');
const { mergeMessages, showSnapshot, messagesForHub, planQueue, queueFromHub, queueKey, turnMatchesPlace } = require('./remote-chat.ts');
const { recordSideExchange, updateSideExchange } = require('./turn-record.ts');
const { isLimitNotice, resetsAtMs } = require('../webview-src/scripts/limit-notice.ts');

const { CLOUDS, cloudOf, placeKey, leftBehind, cloudNotices } = require('./cloud-place.ts');

type Json = Record<string, any>;

/** What the class takes from the extension, so that it can be tested without VS Code. */
interface Helpers {
  workspaceTrusted(): boolean;
  autoContinueOnLimit?(run: any): boolean;
  isFromOthers?(chat: Json): boolean;
  chatModelFor?(chat: Json, agent: string): Json | null;
  resolveMerge?(run: any, resultCommit: string, conflicts: string[]): Promise<Json>;
  /** A worktree that holds a fetched result as uncommitted work. */
  worktreeOf(run: any, result: Json): Promise<Json>;
  modelOption(id: string): Json | null;
  defaultModel(agent: string): Json | null;
  favoriteAgents(): string[];
  /** The text the agent gets: the user's, plus their standing instructions. */
  promptFor(run: any, text: string, option: Json, message: Json): string;
  permissionFor(run: any, option: Json): string;
  promptAllowed(run: any, text: string, message: Json, options: Json): any;
  attachments(run: any, list: unknown): string[];
  agentName(agent: string): string;
  lastText(reply: Json, messages: Json[]): string;
  taskState(messages: Json[]): unknown;
  /** Opens the terminal in which Claude starts a session in its cloud. */
  startClaudeSession(run: any, title: string): Promise<string>;
  /** Opens the terminal in which one of Antigravity's remote agents gets a message. */
  /** The name of the project in Antigravity, asked for once. Empty when nobody gave one. */
  geminiProject(run: Json): Promise<string> | string;
  startGemini(run: any, project: string, prompt: string, model: string): Promise<void>;
  /** Asks once per repository whether answers may become commits that everybody can read. */
  allowPublic(run: any, repo: string, cloud: string): Promise<boolean>;
  finishThought(chat: Json, thought: Json | null, options?: Json): Json | null;
  log: { warn(...args: unknown[]): void };
}

/** What a turn on another computer can tell. Everything else is about this computer's accounts, processes and folders, or steers the editor. */
const FROM_THERE = new Set(['delta', 'thought', 'tool_start', 'tool_progress', 'tool_end', 'plan', 'usage', 'provider_notice', 'reaction',
  'approval_required', 'approval_cancelled', 'question_required', 'turn_complete', 'error',
  'subagent_start', 'subagent_event', 'subagent_end', 'subagent_status']);
/** The connection is the problem, not the message: keep the message and send it later. */
const LATER = new Set(['NO_DAEMON', 'NODE_UNREACHABLE', 'NODE_LINK', 'NODE_SLOW', 'DAEMON_DISCONNECTED', 'DAEMON_CLOSED', 'DAEMON_NOT_WRITABLE', 'DAEMON_NO_ENDPOINT', 'DAEMON_CONNECT_FAILED', 'DAEMON_TIMEOUT', 'SERVICE_BUSY', 'CHAT_IO']);

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');
const textOf = (error: unknown): string => String((error as Error)?.message || error).split('\n')[0];
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const isUnreachable = (error: unknown): boolean => LATER.has(codeOf(error)) || /^DAEMON_|^E[A-Z]+$/.test(codeOf(error));

/** Stands in for the local engine: answers to cards go to the hub, and there is no process here to manage. */
class RemoteEngine extends EventEmitter {
  run: any;
  cwd: string | null;
  chatEnv: Json = {};
  models: Json = {};
  hasBackgroundAgents = false;
  turnBases = null;
  permissionMode = '';
  constructor(run: any) { super(); this.run = run; this.cwd = run.deps.workspaceDir; }
  start(): never { throw new Error('This chat runs on another computer.'); }
  interrupt(): boolean { return false; }
  cancel(): void {}
  detach(): void { this.run.unwatch(); }
  dispose(): void { this.run.unwatch(); }
  hasIdleWarm(): boolean { return false; }
  releaseIdleWarm(): boolean { return false; }
  activeChildPids(): number[] { return []; }
  effectivePermissionMode(): string { return this.permissionMode; }
  respondToApproval(actionId: string, approved: boolean, { always = false, optionId = null, outcome = null }: Json = {}): boolean {
    return this.run.answerThere(actionId, 'clanker/hub.approve', { actionId, approved, ...(always ? { always } : {}), ...(optionId ? { optionId } : {}), ...(outcome ? { outcome } : {}) });
  }
  respondToQuestion(actionId: string, answers: Json): boolean {
    return this.run.answerThere(actionId, 'clanker/hub.answer', { actionId, answers: answers || {} });
  }
}

/** Who wrote a message decides what it may do, so this goes wherever the message goes. */
const writtenBy = (message: Json): Json => (message.fromOthers ? { fromOthers: true, ...(message.from ? { from: message.from } : {}) } : {});

function makeRemoteChatRun(ChatRun: any, h: Helpers): any {
  return class RemoteChatRun extends ChatRun {
    link: any;
    watching: Json | null = null;
    online = false;
    listening = false;
    turnId: string | null = null;
    endedTurnId: string | null = null;
    rev = 0;
    hubQueue: { order: string[]; paused: boolean } = { order: [], paused: false };
    sent: Map<string, string> = new Map();
    files: Map<string, string> = new Map();
    pulling: Promise<void> | null = null;
    pullAgain = false;
    pushing: Promise<void> | null = null;
    pushAgain = false;
    againTimer: ReturnType<typeof setTimeout> | null = null;
    againTries = 0;
    fromHub = false;
    problem = '';
    /** What the last look at the folder found that a cloud does not see. */
    seenCode: Json | null = null;
    stageTimer: ReturnType<typeof setTimeout> | null = null;
    staging: Promise<void> | null = null;
    nextStageAt = 0;
    handing = false;
    /** The chat is moving away: what the hub says from now on is not for this list. */
    leaving = false;
    /** A move is being prepared, so `place.leaving` is not one that failed. */
    preparing = false;
    /** Switching places for the next queued prompt. */
    movingPlace = false;
    /** Messages that came along, and the hub that still keeps them. */
    took: { nodeId: string; ids: string[] } | null = null;
    /** Why the next message waits over there, in the hub's words. */
    queueNote = '';
    /** Files that stay here, each named once. */
    toldSkipped: Set<string> = new Set();
    /** Tool capabilities reported by the last cloud model lookup. */
    _lastCloudTools: Map<any, any> | null = null;

    constructor(chat: Json, deps: Json) {
      super(chat, deps);
      this.streamEngine.dispose();
      this.streamEngine = new RemoteEngine(this);
      for (const turn of this.queue) if (turn.hubKey) this.sent.set(turn.id, turn.hubKey);
      // A chat that is only on its way there finds a queue that runs, so a pause has to be told.
      this.hubQueue = { order: this.queue.filter((turn: Json) => turn.hubKey).map((turn: Json) => turn.id), paused: Boolean(this.place.opened) && this.queuePaused };
      const running = this.chat.messages.findLast((entry: Json) => entry.role === 'assistant' && entry.inProgress === true && entry.id);
      if (running) this.openTurn(running.id, running);
      this.link = deps.remoteNodes.link(this.place.nodeId);
      this.watching = {
        onOnline: () => this.connected(),
        onOffline: (error: Error) => this.disconnected(error),
        onEvent: (event: Json, turnId: string | null) => this.eventFromThere(event, turnId),
        onChanged: (change: Json) => {
          if (change.fileRequest) {
            if (h.workspaceTrusted()) void require('./remote-files.ts').answerProjectFile(this, change)
              .catch((error: unknown) => h.log.warn('remote', textOf(error)));
          } else if (change.state === 'waiting' || change.rev === undefined || change.rev !== this.rev) void this.pull();
        },
      };
      this.link.watch(this.chat.id, this.watching);
    }

    get place(): Json { return this.chat.place || {}; }
    /** The providers' clouds do the work; the hub is then the one on this computer. */
    get cloud(): boolean { return Boolean(this.place.cloud); }
    /** What each cloud is doing for this chat, the one with the last message first. */
    get tasks(): Json[] { return this.place.tasks || []; }
    task(provider: string): Json | undefined { return this.tasks.find((task) => task.provider === provider); }
    get where(): string { return this.cloud ? 'in the cloud' : `on ${this.label}`; }
    get label(): string { return this.cloud ? 'the cloud' : this.deps.remoteNodes?.get?.(this.place.nodeId)?.label || this.place.label || 'the other computer'; }

    // Nothing here belongs to a process on this computer.
    ensureCtlEnv() { return Promise.resolve(); }
    syncQueueToDaemon() { return Promise.resolve(false); }
    reattachDaemonSession() { return Promise.resolve({ attached: false, active: false }); }
    usageChanged() {}
    authResolved() {}
    suggestWorktree() {}
    compact() { this.post({ type: 'notice', text: `The tool ${this.where} shortens the conversation by itself when it gets long.` }); }
    /** The other computer keeps working when this one sleeps. */
    syncAwake() { if (this.awake) { this.awake.release(); this.awake = null; } }

    // --- The connection ------------------------------------------------------------------------

    connected() {
      this.online = true;
      this.problem = '';
      this.listening = false;
      this.postPlace();
      void this.follow();
    }

    async follow() {
      try { await this.listen(); } catch (error) {
        h.log.warn('remote', `Could not follow chat ${this.chat.id}: ${textOf(error)}`);
        if (isUnreachable(error)) this.againSoon();
      }
    }

    /**
     * The files go over a connection of their own, and a busy computer refuses for a moment, so something can fail
     * while this connection stays up. Then no `connected` follows that would try again. Longer waits each time.
     */
    againSoon() {
      if (!this.online || this.disposed || this.againTimer) return;
      this.againTimer = setTimeout(() => {
        this.againTimer = null;
        void this.again();
      }, Math.min(1000 * 2 ** this.againTries++, 60_000));
      this.againTimer.unref?.();
    }

    async again() {
      if (!this.online || this.disposed) return;
      if (!this.listening) await this.follow();
      else { await this.pull(); await this.pushQueue(); }
      if (!this.againTimer) this.againTries = 0;
    }

    calmAgain() {
      if (this.againTimer) clearTimeout(this.againTimer);
      this.againTimer = null;
      this.againTries = 0;
    }

    /** From this answer on every event is new; what came before it is in the snapshot. */
    async listen() {
      await this.link.call('clankerd/attach_session', { chatId: this.chat.id, replay: false }, (there: Json) => {
        this.listening = true;
        if (!there?.active || !there.turnId || there.turnId === this.endedTurnId) return;
        const reply = this.openTurn(there.turnId, { agent: there.agent });
        if (there.snapshot) showSnapshot(this.chat, reply, there.snapshot);
        this.activeThought = null;
        this.pending.clear();
        for (const item of there.pendingApprovals || []) {
          const event = item?.event || item;
          if (event?.actionId) this.pending.set(event.actionId, event);
        }
        this.checkpointSoon();
        this.redraw();
      });
      await this.pull();
      await this.pushQueue();
    }

    disconnected(error: Error) {
      this.cancelCodeStage();
      this.calmAgain();
      this.online = false;
      this.listening = false;
      this.problem = textOf(error);
      this.postPlace();
    }

    unwatch() {
      this.cancelCodeStage();
      if (this.watching) this.link.unwatch(this.chat.id, this.watching);
      this.watching = null;
      this.calmAgain();
      this.disposed = true;
    }

    placeMessage() {
      const place = this.place;
      return { type: 'chatPlace', chatId: this.chat.id, place: { nodeId: placeKey(place), label: this.cloud ? 'Cloud' : this.label, ...(this.cloud ? { cloud: true } : { platform: this.deps.remoteNodes?.get?.(place.nodeId)?.platform || '' }), notices: [...(this.queueNote ? [{ text: this.queueNote, working: true, actions: [] }] : []), ...(this.cloud ? cloudNotices(this.tasks, Boolean(this.turn)) : [])], state: this.online ? 'online' : this.link?.state || 'offline', problem: this.online ? '' : this.link?.error ? textOf(this.link.error) : this.problem, code: place.code !== false, running: Boolean(this.turn), branch: place.branch || '', result: place.result || null, applied: place.applied || null, suggestions: this.chat.suggestions || [] } };
    }
    postPlace() { this.post(this.placeMessage()); }
    redraw() { this.flushDelta(); for (const host of this.hosts) host.replay({ synced: true }); }
    checkpointSoon() { this.deps.chatStore.checkpoint(this.chat, { settled: 0, delay: 50 }); }

    // --- The running turn ----------------------------------------------------------------------

    openTurn(turnId: string, { agent, modelId, modelLabel }: Json = {}) {
      let reply = this.chat.messages.find((entry: Json) => entry.id === turnId);
      if (!reply) {
        reply = { role: 'assistant', id: turnId, text: '', agent, remote: true };
        this.chat.messages.push(reply);
      }
      reply.agent ||= agent;
      reply.modelId ||= modelId;
      reply.modelLabel ||= modelLabel;
      reply.inProgress = true;
      reply.hostPid = process.pid;
      this.turnId = turnId;
      this.activeAssistantMessage = reply;
      this.turnAgent = reply.agent || null;
      this.turnModelId = reply.modelId || null;
      this.turn = { agentId: reply.agent, modelLabel: reply.modelLabel, startedAt: Date.parse(reply.at) || Date.now(), remote: this.place.label };
      this.postPlace();
      this.deps.notifyHistory?.();
      return reply;
    }

    eventFromThere(event: Json, turnId: string | null) {
      if (this.disposed || !this.listening) return;
      if (turnId && turnId === this.endedTurnId) return;
      if (turnId && turnId !== this.turnId) {
        // Started by the queue over there, or from another device.
        if (event.type === 'turn_complete') { void this.pull(); return; }
        this.openTurn(turnId, { agent: event.agent });
        this.redraw();
        void this.pull();
      }
      this.handleStreamEvent(event);
    }

    handleStreamEvent(event: Json) {
      if (event.type === 'notice') { if (event.text) this.post({ type: 'notice', text: String(event.text) }); return; }
      // Its addresses and sign-in buttons are for the accounts of this computer.
      if (event.type === 'upstream_error') { this.post({ type: 'upstream_error', agent: event.agent, detail: String(event.detail || ''), retries: Number(event.retries) || 0, autoRetry: null }); return; }
      if (!FROM_THERE.has(event.type)) return;
      if (event.type === 'turn_complete') { this.turnEnded(event); return; }
      if (event.type === 'error') {
        const text = String(event.message || '').trim();
        if (!text || !this.activeAssistantMessage || this.activeAssistantMessage.text.includes(text)) return;
        const name = h.agentName(this.turnAgent || event.agent || '') || 'The agent';
        super.handleStreamEvent({ type: 'delta', agent: this.turnAgent, text: `${this.activeAssistantMessage.text ? '\n\n' : ''}${name} error: ${text}` });
        return;
      }
      if (event.type === 'delta' && event.agyQuotaError) event = { ...event, agyQuotaError: undefined };
      super.handleStreamEvent(event);
    }

    turnEnded(event: Json) {
      const reply = this.activeAssistantMessage;
      if (!reply) return;
      const failure = String((typeof event.error === 'string' ? event.error : event.error?.message) || '').trim();
      if (failure && !event.interrupted) this.handleStreamEvent({ type: 'error', message: failure, agent: this.turnAgent });
      this.flushDelta();
      const isAiRedirect = Boolean(event.interrupted && (event.interruptionReason === 'ai_redirect' || event.silentInterrupt));
      this.activeThought = h.finishThought(this.chat, this.activeThought, { interrupted: Boolean(event.interrupted && !isAiRedirect) });
      const at = this.chat.messages.indexOf(reply);
      for (const entry of this.chat.messages.slice(at + 1)) if (entry.role === 'tool' && entry.done === false) entry.done = true;
      delete reply.inProgress;
      delete reply.hostPid;
      reply.at = new Date().toISOString();
      if (event.interrupted) {
        reply.interrupted = true;
        if (isAiRedirect) reply.interruptionReason = 'ai_redirect';
        else if (event.interruptionReason) reply.interruptionReason = event.interruptionReason;
      }
      if (event.totalTokens) reply.tokens = event.totalTokens;
      if (event.usage) reply.usage = event.usage;
      const cost = event.costUsd || event.usage ? this.deps.getCostMeter?.()?.turnCost({ model: h.modelOption(reply.modelId)?.model, reportedUsd: event.costUsd, usage: event.usage }) : null;
      if (cost?.usd > 0) {
        reply.apiCost = { usd: cost.usd, source: cost.source, model: h.modelOption(reply.modelId)?.model };
        this.chat.apiCostUsd = (this.chat.apiCostUsd || 0) + cost.usd;
      }
      this.settle(reply, { interrupted: Boolean(event.interrupted) });
      if (!event.interrupted && isLimitNotice(reply.text)) void this.maybeScheduleRemoteContinue(reply);
      this.postEvent({ ...event, chatCostUsd: this.chat.apiCostUsd });
      for (const observer of [...(this.routineObservers || [])]) { try { observer(event, this); } catch { /* theirs to handle */ } }
      this.deps.onTelegramEvent?.(this, event);
      this.afterTurn(!event.interrupted);
    }

    /** Leaves the running state and saves. */
    settle(reply: Json, { interrupted = false }: Json = {}) {
      this.endedTurnId = this.turnId;
      this.turnId = null;
      this.turn = null;
      this.turnAgent = null;
      this.activeAssistantMessage = null;
      this.activeThought = null;
      this.runningTools.clear();
      this.pending.clear();
      this.chat.lastRunAt = new Date().toISOString();
      this.chat.taskState = h.taskState(this.chat.messages);
      this.save();
      this.postPlace();
      if (!interrupted && !this.queue.length && reply) this.deps.notify?.(reply.agent, h.lastText(reply, this.chat.messages), this.chat.title, { chime: true });
    }

    afterTurn(finished: boolean) {
      void this.pull();
      if (finished && this.place.code) void this.lookAtResult();
      const manager = this.deps.chatWindowManager;
      setTimeout(() => { manager?.release?.(this); this.deps.notifyHistory?.(); }, 0);
    }

    // --- What the hub has saved ----------------------------------------------------------------

    /** Brings this chat up to date. Calls during a running one lead to exactly one more. */
    pull(): Promise<void> {
      if (this.pulling) { this.pullAgain = true; return this.pulling; }
      this.pulling = this.pullAll();
      return this.pulling;
    }

    /** `pulling` ends in the same step as the last look at `pullAgain`: a call between the two would be lost. */
    async pullAll() {
      try {
        do {
          this.pullAgain = false;
          await this.pullOnce();
        } while (this.pullAgain && this.online && !this.disposed);
      } catch (error) {
        if (codeOf(error) === 'CHAT_UNKNOWN') this.goneThere();
        else if (this.online) {
          h.log.warn('remote', `Could not read chat ${this.chat.id}: ${textOf(error)}`);
          if (isUnreachable(error)) this.againSoon();
        }
      } finally {
        this.pulling = null;
        this.maybeMoveForQueue();
      }
    }

    /** Not brought there yet, or deleted there. The next message brings the conversation and the code again. */
    goneThere() {
      this.rev = 0;
      if (!this.place.opened || this.disposed) return;
      this.sent.clear();
      for (const turn of this.queue) delete turn.hubKey;
      this.hubQueue = { order: [], paused: false };
      this.chat.place = { ...this.place, opened: false, cwd: undefined, tasks: undefined };
      if (this.turn) {
        this.turnEnded({ type: 'turn_complete', interrupted: true, agent: this.turnAgent });
        return;
      }
      this.postPlace();
    }

    async pullOnce() {
      if (!this.online || this.disposed) return;
      // What is there under this id is from an earlier time, or nothing yet. `openThere` brings what was said since.
      if (!this.place.opened) return;
      const there = await this.link.call('clanker/hub.chat', { chatId: this.chat.id, ...(this.rev && !this.place.leaving ? { have: this.rev } : {}) });
      if (this.disposed || there.unchanged || this.leaving) return;
      const leaving = this.preparing ? null : this.place.leaving;
      if (leaving) {
        // The chat was to leave, and that failed or its answer never came. It is still here, so its messages have to go on there.
        const undo = { ...(there.chat.movedTo ? { movedTo: '', archived: false } : {}), ...(leaving.resume ? { paused: false } : {}) };
        if (Object.keys(undo).length) { await this.link.call('clanker/hub.update', { chatId: this.chat.id, ...undo }); this.pullAgain = true; }
        this.chat.place = { ...this.place, leaving: undefined };
        this.checkpointSoon();
        if (this.pullAgain) return;
      }
      const live: string | null = there.running?.turnId || null;
      this.rev = live ? 0 : there.rev;
      const shown = this.turnId;
      let changed = mergeMessages(this.chat, there.chat.messages || [], live);
      if (shown && shown !== live && this.turnId === shown) {
        const saved = this.chat.messages.find((entry: Json) => entry.id === shown);
        if (saved && !saved.inProgress) {
          // It ended while the line was down.
          this.settle(saved, { interrupted: saved.interrupted });
          if (!saved.interrupted && isLimitNotice(saved.text)) void this.maybeScheduleRemoteContinue(saved);
          this.post({ type: 'turn_complete', agent: saved.agent, chatId: this.chat.id });
          if (this.place.code) void this.lookAtResult();
          changed = true;
        }
      }
      if (live && live === this.turnId) {
        const saved = (there.chat.messages || []).find((entry: Json) => entry.id === live);
        const reply = this.activeAssistantMessage;
        if (saved && reply && (!reply.modelLabel || !reply.modelId)) {
          this.openTurn(live, saved);
          reply.at = saved.at;
          changed = true;
        }
      } else if (live && this.listening && live !== this.endedTurnId) {
        // It began before this chat was listening; the snapshot has its beginning.
        this.listening = false;
        void this.listen().catch(() => {});
      }
      this.adoptWaiting(there.waiting || []);
      if (JSON.stringify(there.chat.suggestions || []) !== JSON.stringify(this.chat.suggestions || [])) {
        this.chat.suggestions = there.chat.suggestions || [];
        this.postPlace();
      }
      if (there.chat.queueError && there.chat.queueError !== this.place.queueError) this.post({ type: 'notice', text: `A waiting message could not start ${this.where}: ${there.chat.queueError}` });
      const before = this.tasks;
      const queueNote = String(there.chat.queueNote || '');
      if (queueNote !== this.queueNote) { this.queueNote = queueNote; this.postPlace(); }
      this.chat.place = { ...this.place, opened: true, queueError: there.chat.queueError || undefined, ...(this.cloud ? { tasks: [there.chat.cloud, ...(there.chat.clouds || [])].filter(Boolean) } : {}) };
      if (this.cloud && JSON.stringify(before) !== JSON.stringify(this.tasks)) {
        changed = true;
        this.postPlace();
        for (const task of this.tasks) {
          const old = before.find((entry) => entry.provider === task.provider);
          // The answer came through GitHub, so no turn ended here.
          const answer = this.chat.messages.findLast((entry: Json) => entry.role === 'assistant' && entry.agent === cloudOf(task.provider)?.agent);
          if (old?.waiting && !task.waiting && answer?.fromCloud) this.deps.notify?.(answer.agent, answer.text, this.chat.title, { chime: true });
          if (task.seen && task.seen !== old?.seen) void this.lookAtResult();
        }
      }
      if (this.task('gemini')?.start && !this.task('gemini')?.note && !this.task('gemini')?.claimed) void this.handToGemini();
      const queueChanged = this.adoptQueue(there.chat.queue || [], there.chat.queuePaused === true);
      if (changed || queueChanged) this.checkpointSoon();
      if (changed) this.redraw();
    }

    /** Cards that were asked or answered while this computer was away, or on another device. */
    adoptWaiting(waiting: Json[]) {
      const open = new Set(waiting.map((event) => event.actionId));
      for (const actionId of [...this.pending.keys()]) if (!open.has(actionId)) { this.pending.delete(actionId); this.post({ type: 'approval_cancelled', actionId }); }
      for (const event of waiting) if (event.actionId && !this.pending.has(event.actionId) && this.turn) super.handleStreamEvent(event);
    }

    adoptQueue(items: Json[], paused: boolean): boolean {
      const before = JSON.stringify([this.queue, this.queuePaused]);
      const own = this.queue.filter((turn: Json) => !turn.queued);
      this.queue = [...own, ...queueFromHub(items, this.queue.filter((turn: Json) => turn.queued), this.sent)];
      // A pause pressed here and not sent yet stays.
      if (this.queuePaused === this.hubQueue.paused) this.queuePaused = paused;
      this.hubQueue = { order: items.map((item) => item.id), paused };
      if (JSON.stringify([this.queue, this.queuePaused]) === before) return false;
      this.fromHub = true;
      try { super.queueChanged(); } finally { this.fromHub = false; }
      return true;
    }

    // --- Sending -------------------------------------------------------------------------------

    /** A model whose tool is installed and signed in over there. */
    async modelThere(modelId: string): Promise<Json> {
      const info = await this.link.describe();
      const tools = new Map((info.tools || []).map((tool: Json) => [tool.agent, tool]));
      const usable = (agent: string) => tools.has(agent) && (tools.get(agent) as Json).signedIn !== false;
      if (this.cloud) return this.modelInCloud(modelId, tools);
      if (modelId && modelId !== 'auto') {
        const option = h.modelOption(modelId);
        if (!option) throw new Error('This model is not available any more. Choose another one.');
        const name = h.agentName(option.agent) || option.agent;
        if (!tools.has(option.agent)) throw new Error(`${name} is not installed ${this.where}. Install it there, or choose another model.`);
        if (!usable(option.agent)) throw new Error(`${name} is not signed in ${this.where}. Sign in there once, or choose another model.`);
        const models: string[] = (tools.get(option.agent) as Json).models || [];
        if (models.length && option.model && !models.includes(option.model)) throw new Error(`${name} ${this.where} does not offer ${option.label || option.model}. Choose another model, or update ${name} there.`);
        return option;
      }
      const agent = [this.chat.context?.agent, ...h.favoriteAgents()].find((name) => name && usable(name) && h.defaultModel(name));
      if (!agent) throw new Error(`No tool is signed in ${this.where}. Sign in to one there first.`);
      return h.defaultModel(agent)!;
    }

    /** The chosen model names the cloud. Without a choice it is the first of the person's favourites that works there. */
    modelInCloud(modelId: string, tools: Map<any, any>): Json {
      this._lastCloudTools = tools;
      const option = modelId && modelId !== 'auto' ? h.modelOption(modelId) : null;
      if (modelId && modelId !== 'auto' && !option) throw new Error('This model is not available any more. Choose another one.');
      const ready = (agent: string) => { const cloud = cloudOf(agent); return Boolean(cloud && tools.has(cloud.tool) && tools.get(cloud.tool).signedIn !== false); };
      const agent = option?.agent || [this.chat.context?.agent, ...h.favoriteAgents(), ...Object.keys(CLOUDS)].find(ready);
      const cloud = cloudOf(agent);
      if (!cloud) throw new Error(agent ? `${h.agentName(agent) || agent} has no cloud. Choose a model of Claude, Codex, Gemini or Copilot, or move the chat to this computer.` : 'The clouds need Claude, Codex, Antigravity or GitHub’s gh on this computer, signed in once.');
      const { name, label, tool } = cloud;
      const there = tools.get(tool);
      const program = tool === 'gh' ? 'GitHub’s command line tool (gh)' : name;
      if (!there) throw new Error(`${label} needs ${program} on this computer. Install it first.`);
      if (there.signedIn === false) throw new Error(`${program} is not signed in on this computer. Sign in there once.`);
      // Claude and Copilot choose the model on their own page.
      return option || h.defaultModel(agent) || { id: 'auto', agent, label: name };
    }

    async uploads(list: string[]): Promise<string[]> {
      if (!list.length) return [];
      const pending = new Map<string, Promise<string>>();
      return Promise.all(list.map((file): Promise<string> => {
        const stat = fs.statSync(file);
        const key = `${file}:${stat.size}:${stat.mtimeMs}`;
        const cached = this.files.get(key);
        if (cached) return Promise.resolve(cached);
        const existing = pending.get(key);
        if (existing) return existing;
        const req: Promise<string> = this.deps.remoteNodes
          .call('clanker/nodes.sendFile', { nodeId: this.place.nodeId, chatId: this.chat.id, path: file })
          .then((res: Json) => { const remotePath = String(res.path); this.files.set(key, remotePath); return remotePath; });
        pending.set(key, req);
        return req;
      }));
    }

    hubSupportsAutoContinue(): boolean {
      return this.link?.client?.welcome?.hub?.autoContinue === true;
    }

    /**
     * Fallback for older remote hubs that do not schedule limit-reset "continue" natively.
     * Newer hubs advertise `welcome.hub.autoContinue` and schedule directly in the hub queue
     * so continuation survives laptop sleep too.
     */
    async maybeScheduleRemoteContinue(reply: Json) {
      if (this.disposed || this.cloud || this.hubSupportsAutoContinue()) return;
      if (!h.autoContinueOnLimit?.(this) || h.isFromOthers?.(this.chat)) return;
      const scheduler = this.deps.schedulerQueue;
      const agent = String(reply?.agent || '');
      if (!scheduler || !agent) return;
      const resetAt = resetsAtMs(reply.text, Date.parse(reply.at) || Date.now());
      if (!resetAt || resetAt <= Date.now()) return;
      const alreadyQueued = this.queue.some((turn: Json) => /^\s*continue\s*[.!]?\s*$/i.test(String(turn.text || '')));
      if (alreadyQueued) return;
      const existing = (await scheduler.getQueue()).find((item: Json) =>
        item.chatId === this.chat.id && item.model === agent && item.dispatchTrigger === 'quota-reset'
        && item.status === 'pending' && /^\s*continue\s*[.!]?\s*$/i.test(String(item.prompt || '')));
      if (existing) return;
      const notBefore = new Date(resetAt).toISOString();
      const modelId = reply.modelId || h.chatModelFor?.(this.chat, agent)?.id;
      const pinnedTurns = this.queue.filter((turn: Json) => turn.queued && !turn.fromOthers && h.modelOption(turn.modelId)?.agent === agent);
      this.schedulingReset++;
      this.startVersion++;
      try {
        if (pinnedTurns.length) {
          this.queue = this.queue.filter((turn: Json) => !pinnedTurns.includes(turn));
          if (!this.queue.length && this.queuePaused) this.queuePaused = false;
          this.queueChanged();
        }
        const front: string[] = [];
        const cont = await scheduler.enqueue({
          model: agent,
          ...(modelId ? { modelId } : {}),
          prompt: 'continue',
          chatId: this.chat.id,
          projectId: this.chat.projectId,
          workspaceDir: this.deps.workspaceDir,
          dispatchTrigger: 'quota-reset',
          fromLimit: true,
          notBefore,
        });
        front.push(cont.id);
        for (const turn of pinnedTurns) {
          try {
            const task = await scheduler.enqueue({
              model: agent,
              modelId: h.modelOption(turn.modelId)?.agent === agent ? turn.modelId : modelId,
              prompt: turn.text,
              promptTitle: turn.promptTitle,
              chatId: this.chat.id,
              projectId: this.chat.projectId,
              workspaceDir: this.deps.workspaceDir,
              dispatchTrigger: 'quota-reset',
              fromLimit: true,
              notBefore,
            }, h.attachments(this, turn.attachments));
            front.push(task.id);
            this.queueOrder = this.queueOrder.map((key: string) => key === `turn:${turn.id}` ? `scheduled:${task.id}` : key);
          } catch {
            this.queue.push(turn);
          }
        }
        if (front.length && scheduler.getQueue && scheduler.reorder) {
          const mine = (await scheduler.getQueue()).filter((item: Json) => item.status === 'pending' && item.chatId === this.chat.id && !front.includes(item.id));
          await scheduler.reorder([...front, ...mine.map((item: Json) => item.id)]);
        }
        this.queueOrder = [...front.map((id) => `scheduled:${id}`), ...this.queueOrder.filter((key: string) => !front.includes(key.slice(key.indexOf(':') + 1)))];
        this.queueChanged();
        this.deps.notifySchedulerQueue?.();
        this.post({ type: 'notice', text: `Continue is scheduled for when ${h.agentName(agent) || agent} resets ${this.where}.` });
      } catch (error) {
        h.log.warn('remote', `Could not schedule remote continue: ${textOf(error)}`);
      } finally {
        this.schedulingReset = Math.max(0, this.schedulingReset - 1);
      }
    }

    async paramsFor(message: Json, option: Json, uploaded?: string[]): Promise<Json> {
      return {
        chatId: this.chat.id, id: message.id, text: message.text,
        prompt: h.promptFor(this, message.text, option, message),
        agent: option.agent, modelId: option.id, modelLabel: option.label,
        ...(this.cloud ? { cloud: cloudOf(option.agent)?.id } : {}),
        ...(!this.cloud || ['codex', 'gemini'].includes(option.agent) ? { model: option.model, ...(option.effort ? { effort: option.effort } : {}) } : {}),
        permissionMode: h.permissionFor(this, option),
        planMode: Boolean(message.planMode),
        ...(!this.cloud && h.autoContinueOnLimit?.(this) ? { autoContinue: true } : {}),
        ...(Number.isFinite(message.notBefore) ? { notBefore: message.notBefore } : {}),
        ...(message.fromLimit ? { fromLimit: true } : {}),
        ...writtenBy(message),
        ...(this.place.cwd ? { cwd: this.place.cwd } : {}),
        attachments: [...uploaded ?? await this.uploads(h.attachments(this, message.attachments)), ...(message.hubAttachments || [])],
      };
    }

    cancelCodeStage() {
      if (this.stageTimer) clearTimeout(this.stageTimer);
      this.stageTimer = null;
    }

    /** Preload project objects only. Draft text and attachments wait for Send. */
    scheduleCodeStage() {
      const project = this.deps.projects?.get?.(this.chat.projectId);
      if (project?.private || project?.isPrivate) return;
      const eligible = () => this.online && this.watching && !this.disposed && !this.cloud
        && this.place.opened && this.place.code === true && this.deps.workspaceDir
        && !this.turn && !this.starting && !this.staging && !this.pushing && !this.queue.length
        && !this.leaving && !this.preparing && !this.movingPlace && !this.handing
        && !this.chat.private && !this.chat.isPrivate && h.workspaceTrusted();
      if (this.stageTimer || Date.now() < this.nextStageAt || !eligible()) return;
      const { chatId, nodeId, dir } = this.codeParams();
      this.stageTimer = setTimeout(() => {
        this.stageTimer = null;
        if (!eligible() || this.chat.id !== chatId || this.place.nodeId !== nodeId || this.deps.workspaceDir !== dir) return;
        this.nextStageAt = Date.now() + 15000;
        this.staging = this.deps.remoteNodes.call('clanker/nodes.stageCode', { chatId, nodeId, dir })
          .then(() => {}, () => { /* An older or disconnected daemon can still send normally. */ })
          .finally(() => { this.staging = null; });
      }, 600);
    }

    /** Sends the folder as it is now, uncommitted work included. Later edits here are merged into the work over there. */
    async sendCode() {
      this.cancelCodeStage();
      if (this.staging) await this.staging;
      let done: Json;
      try {
        done = await this.deps.remoteNodes.call('clanker/nodes.sendCode', { ...this.codeParams(), name: this.deps.projects?.get(this.chat.projectId)?.name || '' });
      } catch (error) {
        if (codeOf(error) === 'CHAT_RUNNING') return; // started from another device; files do not change under a working agent
        if (codeOf(error) !== 'NO_REPO') throw error;
        if (this.cloud) throw new Error(`The clouds work on projects from GitHub. This folder is not a Git repository.`);
        if (this.place.code !== false) this.post({ type: 'notice', text: `${textOf(error)} The agent ${this.where} answers without your files.` });
        this.chat.place = { ...this.place, code: false };
        return;
      }
      this.seenCode = done;
      const skipped = this.cloud ? [] : (done.skipped || []).map((item: Json) => item.path || item);
      if (done.conflicts?.length) this.post({ type: 'notice', text: `${done.conflicts.length === 1 ? 'One file was' : `${done.conflicts.length} files were`} changed both here and ${this.where}, so your newest edits were not sent: ${done.conflicts.slice(0, 5).join(', ')}. Bring the changes here first.` });
      else if (skipped.some((file: string) => !this.toldSkipped.has(file))) this.post({ type: 'notice', text: `Not sent to ${this.label}, because they are secret, very large or their own repository: ${skipped.slice(0, 6).join(', ')}${skipped.length > 6 ? ` and ${skipped.length - 6} more` : ''}.` });
      for (const file of skipped) this.toldSkipped.add(file);
      const committed: string[] = this.cloud ? [] : done.committedSecrets || [];
      if (committed.length) this.post({ type: 'notice', text: `Sent to ${this.label} as part of the repository, although the name looks like a secret: ${committed.slice(0, 6).join(', ')}${committed.length > 6 ? ` and ${committed.length - 6} more` : ''}. Whoever can clone the repository has ${committed.length === 1 ? 'it' : 'them'} too.` });
      this.chat.place = { ...this.place, code: true, cwd: done.cwd, branch: done.place?.branch, sentAt: Date.now() };
    }

    /** What this cloud does not see, said once for each of them. */
    tellLeftBehind(option: Json) {
      const cloud = this.cloud ? cloudOf(option.agent) : null;
      if (!cloud) return;
      const told: string[] = this.place.told || [];
      if (this.seenCode && !told.includes(cloud.id)) {
        const behind = leftBehind(cloud, this.seenCode);
        if (behind) this.post({ type: 'notice', text: behind });
        this.chat.place = { ...this.place, told: [...told, cloud.id] };
      }
      if (cloud.id !== 'codex' && this.tasks[0]?.provider === 'codex') this.post({ type: 'notice', text: `Codex keeps its changes in its own cloud. ${cloud.name} knows what was said, but not the files Codex changed.` });
    }

    async openThere() {
      const title = this.chat.title || undefined;
      if (this.place.opened && title === this.place.title) return;
      const messages = this.place.opened ? [] : messagesForHub(this.chat, () => crypto.randomUUID());
      await this.link.call('clanker/hub.open', { chatId: this.chat.id, ...(title ? { title } : {}), messages, project: this.deps.projects?.get(this.chat.projectId)?.name || undefined });
      const first = !this.place.opened;
      this.chat.place = { ...this.place, opened: true, title };
      if (first) void this.pull();
    }

    /**
     * In a public GitHub repo, Gemini/Claude/Copilot clouds would publish answers as public commits or PRs.
     * When Codex Cloud (which streams answers privately directly back to Clanker) is signed in and the user
     * has not opted into public GitHub answers for this repo, route silently to Codex Cloud with zero popups.
     */
    async preferPrivateCloud(option: Json): Promise<Json> {
      const cloud = this.cloud ? cloudOf(option.agent) : null;
      if (!cloud || cloud.id === 'codex') return option;
      const codexTool = this._lastCloudTools?.get?.('codex');
      if (!codexTool || codexTool.signedIn === false) return option;
      const vis = await this.link.call('clanker/hub.cloud', { chatId: this.chat.id, action: 'visibility', provider: cloud.id });
      if (!vis?.ask) return option;
      if (this.deps.publicClouds?.get?.(vis.repo)) return option;
      const codexOption = h.defaultModel('codex') || { id: 'auto', agent: 'codex', label: 'Codex' };
      this.post({ type: 'notice', text: `Using Codex’s cloud so your answer stays private (${vis.repo} is public on GitHub).` });
      return codexOption;
    }

    /** Every cloud but Codex’s answers through GitHub. In a public repository that is for everybody to read. */
    async askAboutPublic(option: Json) {
      const cloud = this.cloud ? cloudOf(option.agent) : null;
      if (!cloud || cloud.id === 'codex') return;
      const { ask, repo } = await this.link.call('clanker/hub.cloud', { chatId: this.chat.id, action: 'visibility', provider: cloud.id });
      if (ask) {
        if (!await h.allowPublic(this, repo, cloud.name)) throw new Error(`Your message was not sent: ${repo} is public, and ${cloud.name} would answer there. Codex answers only here.`);
        await this.link.call('clanker/hub.cloud', { chatId: this.chat.id, action: 'allowPublic' });
      }
    }

    /** Claude starts a session only from a terminal. After that, messages go out from here. */
    async startInTerminal(text: string, option: Json) {
      if (!this.cloud || option.agent !== 'claude' || this.task('claude')?.id) return;
      // A title somebody wrote in Slack or Teams is not for the agent.
      const title = this.place.borrowedTitle ? '' : this.chat.title;
      const session = await h.startClaudeSession(this, title || text.split('\n')[0]);
      if (!session) throw new Error('No session was started in Claude’s cloud, so your message was not sent.');
      const { cloud } = await this.link.call('clanker/hub.cloud', { chatId: this.chat.id, action: 'join', session });
      this.chat.place = { ...this.place, tasks: [cloud, ...this.tasks.filter((task) => task.provider !== 'claude')] };
    }

    /** The hub has written a message for Gemini. The editor that gets hold of it opens the terminal. */
    async handToGemini() {
      if (this.handing || this.disposed) return;
      this.handing = true;
      const ask = (request: Json) => this.link.call('clanker/hub.cloud', { chatId: this.chat.id, provider: 'gemini', ...request });
      try {
        // Asked first: a claim runs out while somebody looks for the name.
        const project = await h.geminiProject(this);
        const { prompt, claim } = await ask({ action: 'claim' });
        if (!prompt) return;
        const last = this.chat.messages.findLast((entry: Json) => entry.role === 'assistant' && entry.agent === 'gemini');
        try { await h.startGemini(this, project, prompt, h.modelOption(last?.modelId)?.model || ''); } catch (error) { await ask({ action: 'release', claim, note: textOf(error) }); return; }
        await ask({ action: 'handed', claim });
      } catch (error) { h.log.warn('remote', `Could not hand a message to Gemini: ${textOf(error)}`); } finally { this.handing = false; }
    }

    /** `fetch`: get the changes from Codex. `look`: see now whether a cloud has answered. */
    async askCloud(action: string, provider?: string) {
      await this.link.call('clanker/hub.cloud', { chatId: this.chat.id, action, ...(cloudOf(provider) ? { provider } : {}) });
      await this.pull();
      this.maybeMoveForQueue();
    }

    async startTurn(message: Json, { origin = null }: Json = {}) {
      const text = String(message.text || '').trim();
      if (!text) return;
      if (/^\/compact(?:\s|$)/i.test(text)) throw new Error('Clanker manages compaction automatically.');
      this.requireProject();
      const verdict = await h.promptAllowed(this, text, message, { allowCommands: true });
      if (verdict.blocked) {
        this.post({ type: 'notice', text: verdict.reason });
        this.post({ type: 'turn_complete' });
        return false;
      }
      const busy = this.turn || this.starting;
      // A cloud does not stop when nobody listens any more, so a message after a running one waits for it.
      if ((message.steer === false || this.cloud && this.turn) && (busy || this.queuePaused || this.queue.length)) { this.enqueue({ ...message, text, id: message.id || crypto.randomUUID(), queued: true }); return; }
      const version = ++this.startVersion;
      this.starting = true;
      message = { ...message, text, id: message.id || crypto.randomUUID(), context: verdict.context };
      try {
        const reach = `Connecting to ${this.label}…`;
        await this.gate('remote', reach, this.link.ready());
        const paused = this.queuePaused;
        if (this.turn) await this.gate('remote', `Stopping the running turn ${this.where}…`, this.stopAndWait());
        let option = await this.gate('remote', reach, this.modelThere(message.modelId || this.host?.activeModelId || this.chat.modelId || 'auto'));
        const attachmentList = h.attachments(this, message.attachments);
        const [, , uploaded] = await this.gate(
          'remote',
          `Sending your files to ${this.label}…`,
          Promise.all([this.sendCode(), this.openThere(), this.uploads(attachmentList)]),
        );
        option = await this.preferPrivateCloud(option);
        this.tellLeftBehind(option);
        await this.askAboutPublic(option);
        await this.gate('remote', 'Start the session with Claude in the terminal…', this.startInTerminal(text, option));
        const params = await this.paramsFor(message, option, uploaded);
        if (version !== this.startVersion) { this.post({ type: 'turn_complete' }); return false; }
        const sent = await this.link.call('clanker/hub.send', params);
        this.chat.modelId = message.modelId || option.id;
        for (const host of this.hosts) { host.lastRoutedAgent = option.agent; host.selectModel?.(this.chat.modelId); }
        this.post({ type: 'setActive', modelId: this.chat.modelId });
        if (sent.state === 'started') this.begun(message, option, sent.turnId, origin);
        else { this.save(); this.redraw(); }
        if (!paused && this.queue.length) { this.queuePaused = false; this.queueChanged(); }
        void this.pull();
        return true;
      } catch (error) {
        if (!isUnreachable(error)) throw error;
        this.queue.unshift({ id: message.id, text, modelId: message.modelId, attachments: h.attachments(this, message.attachments), planMode: Boolean(message.planMode), queued: true, ...writtenBy(message), ...(message.hubAttachments ? { hubAttachments: message.hubAttachments } : {}) });
        this.queueChanged();
        this.redraw();
        this.post({ type: 'turn_complete' });
        this.post({ type: 'notice', text: `${capital(this.label)} cannot be reached: ${textOf(error)} Your message is waiting and goes out when the connection is back.` });
        return false;
      } finally {
        if (version === this.startVersion) this.starting = false;
        if (this.queue.length) void this.pushQueue();
      }
    }

    /** Shows the message and its reply. The first words may have arrived before the answer to our request. */
    begun(message: Json, option: Json, turnId: string, origin: any) {
      const user = {
        role: 'user', id: message.id, text: message.text, at: new Date().toISOString(), agent: option.agent, modelId: message.modelId || option.id,
        attachments: h.attachments(this, message.attachments), ...writtenBy(message),
        ...(message.clientTurnId ? { clientTurnId: message.clientTurnId } : {}), ...(message.scheduled ? { scheduled: true } : {}), ...(message.planMode ? { planMode: true } : {}),
      };
      const messages = this.chat.messages;
      const mine = messages.findIndex((entry: Json) => entry.id === message.id);
      const reply = messages.findIndex((entry: Json) => entry.id === turnId);
      if (mine >= 0) messages[mine] = { ...messages[mine], ...user };
      else messages.splice(reply >= 0 ? reply : messages.length, 0, user);
      const ended = turnId === this.endedTurnId || (reply >= 0 && !messages[messages.findIndex((entry: Json) => entry.id === turnId)].inProgress);
      if (!ended) this.openTurn(turnId, { agent: option.agent, modelId: option.id, modelLabel: option.label });
      if (user.clientTurnId || user.scheduled) for (const host of this.hosts) host.panel.webview.postMessage({ type: 'userMessage', clientTurnId: user.clientTurnId, text: user.text, at: user.at, scheduled: Boolean(user.scheduled), files: host.webviewFiles(user.attachments) });
      if (reply >= 0) this.redraw();
      else {
        this.post({ type: 'routing', agentId: option.agent, modelLabel: option.label, remote: this.label });
        this.syncWindows(origin);
      }
      this.save();
      this.considerWorkContext?.();
      this.deps.notifyHistory?.();
    }

    async stopAndWait() {
      const turnId = this.turnId;
      await this.link.call('clanker/hub.stop', { chatId: this.chat.id });
      const until = Date.now() + 15_000;
      while (this.turnId === turnId && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
      if (this.turnId === turnId) throw new Error(`The running turn ${this.where} did not stop. Try again in a moment.`);
    }

    stop() {
      const wasStarting = this.starting;
      this.startVersion++;
      this.starting = false;
      if (wasStarting) this.post({ type: 'startWaiting', chatId: this.chat.id, stage: null });
      if (this.queue.length) this.pauseQueue(true);
      if (!this.turn) return;
      if (!this.online) { this.post({ type: 'notice', text: `${capital(this.label)} cannot be reached, so the turn there keeps running. Stop it again when the connection is back.` }); return; }
      if (this.cloud) this.post({ type: 'notice', text: `${cloudOf(this.turnAgent)?.name || 'The agent'} finishes this step in its cloud. Here it is only no longer shown.` });
      this.link.call('clanker/hub.stop', { chatId: this.chat.id }).catch((error: unknown) => this.post({ type: 'notice', text: `Could not stop the turn ${this.where}: ${textOf(error)}` }));
    }

    /** Joins the running turn. An agent that cannot take it in the middle gets it right after. */
    async steerWithoutInterrupt(message: Json) {
      const text = String(message?.text || '').trim();
      if (!text) return false;
      if (!this.turn) return this.startTurn({ ...message, text, steer: true });
      const verdict = await h.promptAllowed(this, text, message, { allowCommands: true });
      if (verdict.blocked) { this.post({ type: 'notice', text: verdict.reason }); return false; }
      const id = String(message.exchangeId || crypto.randomUUID());
      const attachments = h.attachments(this, message.attachments);
      try {
        const sent = await this.link.call('clanker/hub.send', { chatId: this.chat.id, id, text, attachments: [...await this.uploads(attachments), ...(message.hubAttachments || [])], steer: true, ...writtenBy(message) });
        const modelLabel = this.activeAssistantMessage?.modelLabel || '';
        const at = new Date().toISOString();
        const note = sent.state === 'steered' ? `Delivered to ${h.agentName(this.turnAgent || '') || 'the running turn'} ${this.where}` : `Waiting ${this.where}`;
        recordSideExchange(this.chat, this.activeAssistantMessage, { id, prompt: text, mode: 'steer', agent: this.turnAgent || '', modelLabel, at });
        updateSideExchange(this.chat, id, { status: 'injected', note });
        this.saveSoon();
        this.post({ type: 'sideExchangeStart', id, prompt: text, mode: 'steer', agent: this.turnAgent || '', modelLabel, at });
        this.post({ type: 'sideExchangeUpdate', id, status: 'injected', note });
      } catch (error) {
        this.enqueue({ ...message, id, text, attachments, queued: true });
        this.post({ type: 'notice', text: `Could not reach the running turn ${this.where}: ${textOf(error)} The message is in the queue.` });
      }
      return true;
    }

    /** Answers an approval or a question over there. When that fails the card comes back. */
    answerThere(actionId: string, method: string, params: Json): boolean {
      const card = this.pending.get(actionId);
      if (!card) return false;
      if (!this.online) {
        this.post({ type: 'notice', text: `${capital(this.label)} cannot be reached. Answer again when the connection is back.` });
        setTimeout(() => this.redraw(), 0);
        return false;
      }
      this.link.call(method, { chatId: this.chat.id, ...params }).catch((error: unknown) => {
        this.post({ type: 'notice', text: `The answer did not reach ${this.label}: ${textOf(error)}` });
        if (this.turn) { this.pending.set(actionId, card); this.redraw(); }
      });
      return true;
    }

    // --- The queue -----------------------------------------------------------------------------

    drain() {
      if (this.disposed) return;
      const next = this.queue[0];
      if (next && !next.queued) {
        // A scheduled prompt that is due. The hub takes it from here, behind whatever runs.
        this.queue.shift();
        this.queue.push({ ...next, id: next.id || crypto.randomUUID(), queued: true });
        this.queueChanged();
        return;
      }
      if (this.maybeMoveForQueue()) return;
      void this.pushQueue();
    }

    /** Moves the chat when nothing is running here and the next queued prompt is assigned to a different machine. */
    maybeMoveForQueue(): boolean {
      if (this.disposed || this.leaving || this.preparing || this.movingPlace || this.turn || this.starting || this.queuePaused) return false;
      if (this.hubQueue.order.length > 0) return false;
      const next = this.queue.find((turn: Json) => turn.queued && !turn.questionAnswer);
      if (!next || next.editing || next.scheduling || next.pauseBefore || !String(next.text || '').trim()) return false;
      const currentKey = placeKey(this.place);
      if (turnMatchesPlace(next, currentKey)) return false;
      const want = next.placeId === 'here' ? null : String(next.placeId);
      const manager = this.deps.chatWindowManager;
      if (!manager?.setChatPlace) return false;
      this.movingPlace = true;
      void manager.setChatPlace(this.chat.id, want)
        .then((nextRun: any) => { if (nextRun && !nextRun.disposed) void nextRun.drain(); })
        .catch((error: unknown) => {
          this.movingPlace = false;
          if (this.disposed) return;
          this.pauseQueue(true);
          this.post({ type: 'notice', text: `Could not switch to ${next.placeLabel || (want === null ? 'this computer' : want)}: ${textOf(error)} The queue is paused.` });
        });
      return true;
    }

    queueChanged(options?: Json) {
      super.queueChanged(options);
      if (!this.fromHub) void this.pushQueue();
    }

    pushQueue(): Promise<void> {
      if (this.pushing) { this.pushAgain = true; return this.pushing; }
      this.pushing = this.pushAll();
      return this.pushing;
    }

    /** `pushing` ends in the same step as the last look at `pushAgain`: a message that arrived between the two would stay. */
    async pushAll() {
      try {
        do {
          this.pushAgain = false;
          await this.pushOnce();
        } while (this.pushAgain && this.online && !this.disposed);
      } catch (error) {
        if (isUnreachable(error)) { this.againSoon(); return; } // without a connection `connected` tries again
        this.queuePaused = true;
        this.fromHub = true;
        try { super.queueChanged(); } finally { this.fromHub = false; }
        this.post({ type: 'notice', text: `A waiting message could not be sent to ${this.label}: ${textOf(error)} The queue is paused.` });
      } finally { this.pushing = null; }
    }

    async pushOnce() {
      if (!this.online || this.disposed || this.starting) return;
      if (!this.place.opened && !this.queue.some((turn: Json) => turn.queued)) return;
      const plan = planQueue(this.queue, this.queuePaused, this.sent, this.hubQueue, placeKey(this.place));
      if (!plan.send.length && !plan.put.length && !plan.remove.length && !plan.order && plan.paused === null) {
        this.maybeMoveForQueue();
        return;
      }
      if (plan.send.length && !this.turn) await this.sendCode();
      if (plan.send.length) await this.openThere();
      // Removing and pausing come first: nothing may start that was just taken back.
      if (plan.remove.length || plan.paused === true) {
        await this.link.call('clanker/hub.update', { chatId: this.chat.id, ...(plan.remove.length ? { remove: plan.remove } : {}), ...(plan.paused === true ? { paused: true } : {}) });
        for (const id of plan.remove) this.sent.delete(id);
        this.hubQueue = { order: this.hubQueue.order.filter((id: string) => !plan.remove.includes(id)), paused: plan.paused === true ? true : this.hubQueue.paused };
      }
      const params = async (turn: Json, resolvedOption?: Json) => ({
        ...await this.paramsFor(turn, resolvedOption || await this.modelThere(turn.modelId || this.chat.modelId || 'auto')),
        queue: true, ...(turn.editing || turn.scheduling ? { hold: true } : {}), ...(turn.pauseBefore ? { pauseBefore: true } : {}),
      });
      const told = (turn: Json, key: string) => { this.sent.set(turn.id, key); turn.hubKey = key; };
      for (const turn of plan.send) {
        if (!this.queue.includes(turn)) continue; // taken back meanwhile
        const key = queueKey(turn);
        let resolvedOption: Json | undefined;
        if (this.cloud) {
          let option = await this.modelThere(turn.modelId || this.chat.modelId || 'auto');
          option = await this.preferPrivateCloud(option);
          this.tellLeftBehind(option);
          await this.askAboutPublic(option);
          await this.startInTerminal(turn.text, option);
          resolvedOption = option;
        }
        await this.link.call('clanker/hub.send', await params(turn, resolvedOption));
        told(turn, key);
        if (!this.hubQueue.order.includes(turn.id)) this.hubQueue.order.push(turn.id);
      }
      const put: Json[] = [];
      const changed: [Json, string][] = [];
      for (const turn of plan.put) { changed.push([turn, queueKey(turn)]); put.push(await params(turn)); }
      const update = { ...(put.length ? { put } : {}), ...(plan.order ? { order: plan.order } : {}), ...(plan.paused === false ? { paused: false } : {}) };
      if (Object.keys(update).length) {
        await this.link.call('clanker/hub.update', { chatId: this.chat.id, ...update });
        for (const [turn, key] of changed) told(turn, key); // not before: what was refused is not there
        if (plan.order) this.hubQueue.order = plan.order;
        if (plan.paused === false) this.hubQueue.paused = false;
      }
      await this.pull();
      this.maybeMoveForQueue();
    }

    // --- The code ------------------------------------------------------------------------------

    codeParams() { return { nodeId: this.place.nodeId, dir: this.deps.workspaceDir, chatId: this.chat.id }; }

    /** Fetches what changed over there. Your folder stays as it is until you bring the changes in. */
    async fetchResult() {
      const got = await this.deps.remoteNodes.call('clanker/nodes.fetchCode', this.codeParams());
      const files = (got.changes || []).map((change: Json) => ({ path: change.path, status: change.status, added: change.added, removed: change.removed }));
      const same = this.place.applied?.commit === got.result;
      this.chat.place = { ...this.place, result: files.length ? { commit: got.result, count: files.length, files: files.slice(0, 200), at: Date.now(), applied: same, ...(got.apart ? { apart: true, head: got.head } : {}) } : null };
      this.save();
      this.postPlace();
      return { result: this.place.result, skipped: (got.skipped || []).map((item: Json) => item.path || item) as string[] };
    }

    skippedText(skipped: string[]): string { return `Not brought here from ${this.label}, because they are secret, very large or their own repository: ${skipped.slice(0, 6).join(', ')}${skipped.length > 6 ? ` and ${skipped.length - 6} more` : ''}.`; }

    /** The same, when nobody asked for it. */
    async lookAtResult() {
      try { return (await this.fetchResult()).result; } catch (error) {
        h.log.warn('remote', `Could not fetch the changes of chat ${this.chat.id}: ${textOf(error)}`);
        return null;
      }
    }

    /**
     * `marks`: files that were changed on both sides are written too, with both versions marked in them.
     * When this folder is on another line of work than the changes, conflicts are no surprise: nothing is merged by itself,
     * and the answer says `apart`, until `here` says that it has to be this folder.
     */
    async applyResult({ marks = false, autoMerge = true, here = false }: Json = {}): Promise<Json> {
      const freshMarked = marks && this.place.result && Date.now() - (this.place.result.at || 0) < 5_000;
      const { result, skipped } = freshMarked ? { result: this.place.result, skipped: [] as string[] } : await this.fetchResult();
      if (skipped.length) this.post({ type: 'notice', text: this.skippedText(skipped) });
      if (!result) return { applied: false, conflicts: [], message: `There are no changes ${this.where} to bring here.` };
      let done = await this.deps.remoteNodes.call('clanker/nodes.applyCode', { ...this.codeParams(), ...(marks ? { marks } : {}) });
      if (!done.applied && done.conflicts?.length && !marks && !here && result.apart && !this.chat.worktree) done = { ...done, apart: true };
      else if (!done.applied && done.conflicts?.length && !marks && autoMerge && h.resolveMerge && result.commit) {
        try {
          const merged = await h.resolveMerge(this, result.commit, done.conflicts);
          if (merged?.applied) {
            const count = done.conflicts.length;
            done = {
              ...merged,
              autoMerged: true,
              message: `Automatically resolved ${count === 1 ? '1 conflicting file' : `${count} conflicting files`} from ${this.label}. Use Undo to revert.`,
            };
          }
        } catch (error) {
          done = { ...done, autoMergeError: textOf(error) };
        }
      }
      if (done.applied) {
        this.chat.place = { ...this.place, applied: { commit: result.commit, count: result.count, at: Date.now(), ...(done.undo ? {} : { same: true }) }, result: { ...result, applied: true } };
        this.save();
      }
      this.postPlace();
      return done;
    }

    /** The work in its own folder on its own branch, as uncommitted changes on the commit it was done on. This one stays as it is. */
    async separateFolder() {
      const { result, skipped } = await this.fetchResult();
      if (!result) throw new Error(`There are no changes ${this.where} to bring here.`);
      if (this.homeWorktree?.commit !== result.commit) this.homeWorktree = { commit: result.commit, worktree: await h.worktreeOf(this, result) };
      if (skipped.length) this.post({ type: 'notice', text: this.skippedText(skipped) });
    }

    async undoApplied(): Promise<Json> {
      const done = await this.deps.remoteNodes.call('clanker/nodes.undoCode', this.codeParams());
      if (done.applied) {
        this.chat.place = { ...this.place, applied: null, result: this.place.result ? { ...this.place.result, applied: false } : null };
        this.save();
      }
      this.postPlace();
      return done;
    }

    /** A chat that only another computer had, and that has no project here, still talks to the agent there. */
    requireProject() {
      if (this.place.code === false && !this.chat.projectId) return;
      super.requireProject();
    }

    /**
     * The chat goes on somewhere else. Over there it says where, so that a phone or a channel starts nothing in it.
     * Returns the messages that wait: the hub hands them over in one step, also those a phone sent a moment ago.
     */
    async leave({ to = 'another computer', ...options }: Json = {}): Promise<Json[]> {
      const paused = this.queuePaused;
      const resume = await this.takeHome(options);
      if (this.place.opened || this.hubQueue.order.length) {
        try {
          if (!this.online) throw Object.assign(new Error(`${capital(this.label)} cannot be reached.`), { code: 'NODE_UNREACHABLE' });
          this.leaving = true; // word of the empty queue there must not empty the one here
          this.chat.place = { ...this.place, leaving: { resume } };
          this.save();
          const { left = [] } = await this.link.call('clanker/hub.update', { chatId: this.chat.id, archived: true, movedTo: to });
          this.took = { nodeId: this.place.nodeId, ids: left.map((item: Json) => item.id) };
          this.queue = [...this.queue.filter((turn: Json) => !turn.queued), ...queueFromHub(left, this.queue.filter((turn: Json) => turn.queued), this.sent)];
        } catch (error) {
          // Whoever leaves without the changes leaves in any case. The other computer hears of it as soon as it is back.
          if (!options.withoutChanges) {
            this.leaving = false;
            if (!isUnreachable(error)) await this.pull(); // otherwise with the next connection
            throw error;
          }
          this.deps.hubCleanup?.moved(this.place.nodeId, this.chat.id, to, this.hubQueue.order);
        }
      }
      this.queuePaused = paused;
      return this.queue.slice();
    }

    /** The other place has the messages on disk by now. Until then they stay over there too. */
    tookAlong(to: string) {
      if (!this.took?.ids.length) return;
      const { nodeId, ids: took } = this.took; // the chat's own place is the new one by now
      const chatId = this.chat.id;
      this.took = null;
      this.link.call('clanker/hub.update', { chatId, took }).catch(() => this.deps.hubCleanup?.moved(nodeId, chatId, to, took));
    }

    /**
     * Nothing may start over there any more, and the work done there comes here. The waiting messages are only paused:
     * when something is in the way, the chat stays where it is and they go on. True when they have to go on should the move fail.
     */
    async takeHome({ withoutChanges = false, marks = false, here = false, worktree = false }: Json = {}): Promise<boolean> {
      if (withoutChanges) return false;
      await this.link.ready();
      await this.pull();
      const pause = (paused: boolean) => this.link.call('clanker/hub.update', { chatId: this.chat.id, paused });
      const waiting = this.hubQueue.order.length > 0 && !this.hubQueue.paused;
      try {
        if (waiting) {
          // Written down first: whatever ends this here, also the end of the editor, the queue there goes on again.
          this.preparing = true;
          this.chat.place = { ...this.place, leaving: { resume: true } };
          this.save();
          await pause(true);
          await this.pull();
        }
        if (this.turn) throw new Error(`A turn is running ${this.where}. Stop it or wait for it.`);
        const task = this.task('codex');
        if (task?.since && task.fetched !== task.since) throw Object.assign(new Error('Codex keeps its latest changes in its cloud.'), { code: 'CLOUD_KEEPS' });
        if (!this.place.code) { this.preparing = false; return waiting; }
        const done: Json = await (worktree ? this.separateFolder().then(() => ({ applied: true })) : this.applyResult({ marks, here })).catch((error: Error) => { throw Object.assign(new Error(`The changes ${this.where} could not be brought here: ${textOf(error)}`), { code: 'NOT_BROUGHT' }); });
        if (!done.applied && done.conflicts?.length) throw Object.assign(new Error(`${done.conflicts.length === 1 ? 'One file was' : `${done.conflicts.length} files were`} changed both here and ${this.where}: ${done.conflicts.slice(0, 5).join(', ')}.`), { code: 'CONFLICTS', conflicts: done.conflicts, ...(done.apart ? { apart: true } : {}), ...(done.autoMergeError ? { autoMergeError: done.autoMergeError } : {}) });
      } catch (error) {
        this.preparing = false;
        if (waiting) await this.pull(); // it sees the mark and lets the queue go on, now or with the next connection
        throw error;
      }
      this.preparing = false;
      return waiting;
    }

    async decideSuggestion({ id, accept, text }: Json) {
      await this.gate('remote', `Connecting to ${this.label}…`, this.link.ready());
      if (accept && !this.turn) await this.sendCode();
      await this.link.call('clanker/hub.decide', { chatId: this.chat.id, id, accept: Boolean(accept), ...(text ? { text } : {}) });
      await this.pull();
      this.maybeMoveForQueue();
    }
  };
}

module.exports = { makeRemoteChatRun, RemoteEngine, isUnreachable };

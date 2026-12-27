'use strict';

// Installing modules while a chat runs. An agent asks for one; depending on the permission mode the user gets a card in that chat or
// the module is installed quietly with a note. Everyone who waits for the same module (cards, settings, several chats) shares one download.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { forAgent, missingPrograms } = require('./modules.ts');
const { downloadUrl } = require('./vendor-asset-cache.ts');

/** asking → installing → on; or declined, failed (Try again → installing). */
type CardState = 'asking' | 'installing' | 'on' | 'declined' | 'failed';
interface ModuleCard {
  type: 'module_card';
  actionId: string;
  id: string;
  title: string;
  summary: string;
  reason: string;
  size: number;
  permissions: string[];
  missing: { title: string; install: string }[];
  state: CardState;
  /** 0 to 1 while installing. */
  progress?: number;
  /** Installed without asking, because the user's permission mode allows it. */
  silent?: boolean;
  error?: string;
}
interface Info { id: string; title: string; summary: string; status: string; size: number; permissions: string[]; url?: string; file?: string; update?: boolean }
interface Chat {
  id: string;
  /** Changes with every user message, so "Not now" holds for the rest of that turn and a new request may ask again. */
  turnKey: string;
  permissionMode: string;
  /** Adds the card to the conversation and saves it. */
  show: (card: ModuleCard) => void;
  /** The card changed. `settled`: it no longer waits for the user. */
  update: (card: ModuleCard) => void;
  /** The module arrived and the agent is no longer waiting for it. */
  resume: (card: ModuleCard) => void;
}
interface Answer { status: 'on' | 'waiting' | 'installing' | 'declined' | 'failed' | 'refused'; message: string; module?: Record<string, unknown> }
interface Pending { card: ModuleCard; chat: Chat; waiters: number; changed: Set<() => void>; heard?: boolean }

const MAX_REASON = 200;
/** One step of a wait. The daemon that may carry the request gives up after 15 s, so clients ask again until their time is over. */
const STEP_MS = 8000;
/** A client between two steps is still waiting. */
const GRACE_MS = 4000;
const DONE = new Set<CardState>(['on', 'declined', 'failed']);

class ModuleHost {
  modules: any;
  onChanged: () => void;
  onProgress: (id: string, progress: number | null, error?: string) => void;
  download: (url: string, options: Record<string, unknown>) => Promise<unknown>;
  running = new Map<string, Promise<void>>();
  pending = new Map<string, Pending>();
  declined = new Map<string, string>();
  graceMs = GRACE_MS;

  constructor({ modules, onChanged = () => {}, onProgress = () => {}, download = downloadUrl }: { modules: any; onChanged?: () => void; onProgress?: (id: string, progress: number | null, error?: string) => void; download?: (url: string, options: Record<string, unknown>) => Promise<unknown> }) {
    this.modules = modules;
    this.onChanged = onChanged;
    this.onProgress = onProgress;
    this.download = download;
  }

  /** What Settings shows: every module, also the blocked ones, with a running or failed installation. */
  view(): { modules: Record<string, unknown>[]; policy: { downloads: boolean; error: string | null } } {
    const policy = this.modules.policy();
    return {
      policy: { downloads: policy.downloads, error: policy.error },
      modules: this.modules.list().map((m: Info) => ({
        id: m.id, title: m.title, summary: m.summary, status: m.status, size: m.size, permissions: m.permissions, update: Boolean(m.update), missing: missingPrograms(m),
        ...(this.shares.has(m.id) ? { progress: this.shares.get(m.id) } : {}), ...(this.errors.has(m.id) ? { error: this.errors.get(m.id) } : {}),
      })),
    };
  }

  /** A button in Settings. Problems are shown there, so this never throws. */
  async act(id: string, action: string, archive = ''): Promise<void> {
    if (!this.modules.get(id)) return;
    try {
      this.errors.delete(id);
      if (action === 'install') { await this.install(id, { archive }); return; }
      if (this.running.has(id)) return;
      if (action === 'enable' || action === 'disable') await this.modules.setEnabled(id, action === 'enable');
      else if (action === 'remove') await this.modules.remove(id);
      else return;
      this.onChanged();
    } catch (error) { this.progressed(id, null, (error as Error).message); }
  }

  private shares = new Map<string, number>();
  private errors = new Map<string, string>();
  private progressed(id: string, share: number | null, error?: string): void {
    if (share === null) this.shares.delete(id); else this.shares.set(id, share);
    if (error) this.errors.set(id, error); else this.errors.delete(id);
    this.onProgress(id, share, error);
  }

  /** What an agent may know: modules the organisation blocks are left out. */
  listForAgent(): Record<string, unknown>[] {
    return this.modules.list().filter((m: Info) => m.status !== 'blocked').map(forAgent);
  }

  /** Gets the archive, checks and installs it. Calls for the same module share one run. `archive`: a file the user chose. */
  install(id: string, { archive = '', onProgress = () => {} }: { archive?: string; onProgress?: (share: number) => void } = {}): Promise<void> {
    const listeners = this.progress.get(id) || new Set();
    listeners.add(onProgress);
    this.progress.set(id, listeners);
    let run = this.running.get(id);
    if (!run) {
      run = this.fetchAndInstall(id, archive).finally(() => { this.running.delete(id); this.progress.delete(id); });
      this.running.set(id, run);
    }
    return run;
  }
  private progress = new Map<string, Set<(share: number) => void>>();

  private async fetchAndInstall(id: string, archive: string): Promise<void> {
    const tell = (share: number) => { this.progressed(id, share); for (const listener of this.progress.get(id) || []) listener(share); };
    const info: Info | null = this.modules.get(id);
    if (!info) throw new Error(`There is no module "${id}".`);
    let dir = '';
    try {
      tell(0);
      if (info.status === 'on' && !info.update && !archive) { /* installed meanwhile, e.g. from another chat */ }
      else if (info.status === 'off' && !info.update && !archive) await this.modules.setEnabled(id, true); // already here
      else {
        let file = archive || (info.file ? path.join(path.dirname(this.modules.catalogPath), info.file) : '');
        if (!file) {
          if (!this.modules.policy().downloads) throw new Error('Your organisation does not allow downloads. Install the module from a file in Settings > Skills.');
          if (!info.url) throw new Error('This version of Clanker does not say where the module is.');
          dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-module-'));
          file = path.join(dir, 'module.tgz');
          let last = 0;
          await this.download(info.url, { destFile: file, onProgress: (bytes: number) => {
            const share = Math.min(0.9, (bytes / (info.size || 1)) * 0.9); // the rest is checking and unpacking
            if (share - last >= 0.02) { last = share; tell(share); }
          } });
        }
        tell(0.9);
        await this.modules.install(id, file);
      }
      tell(1);
      this.progressed(id, null);
      this.onChanged();
      // Cards elsewhere that still ask for it have their answer.
      for (const entry of [...this.pending.values()]) if (entry.card.id === id && (entry.card.state === 'asking' || entry.card.state === 'failed')) void this.arrived(entry);
    } catch (error) {
      this.progressed(id, null, (error as Error).message);
      throw error;
    } finally { if (dir) fs.rmSync(dir, { recursive: true, force: true }); }
  }

  /** An agent asks for a module. Resolves when it is on, when the user said no, or after a few seconds with where things stand. */
  async request({ id, reason, waitMs = STEP_MS }: { id: string; reason: string; waitMs?: number }, chat: Chat): Promise<Answer> {
    const info: Info | null = this.modules.get(id);
    if (!info || info.status === 'blocked') return { status: 'refused', message: `There is no module "${id}" to install. Known: ${this.listForAgent().map((m) => m.id).join(', ') || 'none'}.` };
    if (info.status === 'on') {
      for (const p of this.pending.values()) if (p.chat.id === chat.id && p.card.id === id) p.heard = true;
      return this.ready(id);
    }
    const key = `${chat.id}\0${id}`;
    let entry = [...this.pending.values()].find((p) => p.chat.id === chat.id && p.card.id === id && !DONE.has(p.card.state));
    if (!entry) {
      if (this.declined.get(key) === chat.turnKey) return { status: 'declined', message: `The user does not want the ${info.title} module now. Go on without it and say what that means for the result.` };
      const silent = chat.permissionMode === 'fullAccess' && !this.modules.policy().alwaysAsk;
      const card: ModuleCard = {
        type: 'module_card', actionId: `module-${crypto.randomUUID()}`, id, title: info.title, summary: info.summary, reason: reason.replace(/\s+/g, ' ').trim().slice(0, MAX_REASON),
        size: info.size, permissions: info.permissions, missing: missingPrograms(info), state: silent ? 'installing' : 'asking', ...(silent ? { silent: true, progress: 0 } : {}),
      };
      entry = { card, chat, waiters: 0, changed: new Set() };
      this.pending.set(card.actionId, entry);
      chat.show(card);
      if (silent) void this.run(entry);
    }
    await this.settled(entry, Math.min(waitMs, STEP_MS));
    return this.answerFor(entry.card);
  }

  /** The user pressed a button on a card. `stored` brings back one from before a restart. */
  answer(actionId: string, install: boolean, stored?: { card: ModuleCard; chat: Chat }): void {
    let entry = this.pending.get(actionId);
    if (!entry && stored) { entry = { ...stored, waiters: 0, changed: new Set() }; this.pending.set(actionId, entry); }
    if (!entry || (entry.card.state !== 'asking' && entry.card.state !== 'failed')) return;
    if (install) { void this.run(entry); return; }
    this.declined.set(`${entry.chat.id}\0${entry.card.id}`, entry.chat.turnKey);
    this.set(entry, { state: 'declined', error: undefined });
  }

  private async run(entry: Pending): Promise<void> {
    this.set(entry, { state: 'installing', progress: 0, error: undefined });
    try {
      await this.install(entry.card.id, { onProgress: (progress) => this.set(entry, { progress }) });
    } catch (error) {
      this.set(entry, { state: 'failed', progress: undefined, error: (error as Error).message });
      return;
    }
    await this.arrived(entry);
  }

  /** The module is on: whoever waits hears it now, and a chat where nobody does is told to go on. */
  private async arrived(entry: Pending): Promise<void> {
    entry.heard = entry.waiters > 0;
    this.set(entry, { state: 'on', progress: undefined, error: undefined });
    if (!entry.heard) await new Promise((resolve) => { setTimeout(resolve, this.graceMs); });
    this.pending.delete(entry.card.actionId);
    if (!entry.heard) entry.chat.resume(entry.card);
  }

  private set(entry: Pending, change: Partial<ModuleCard>): void {
    Object.assign(entry.card, change);
    entry.chat.update(entry.card);
    if (!DONE.has(entry.card.state)) return;
    if (entry.card.state === 'declined') this.pending.delete(entry.card.actionId);
    for (const wake of entry.changed) wake();
  }

  private settled(entry: Pending, ms: number): Promise<void> {
    if (DONE.has(entry.card.state)) return Promise.resolve();
    entry.waiters += 1;
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); entry.changed.delete(done); entry.waiters -= 1; resolve(); };
      const timer = setTimeout(done, ms);
      entry.changed.add(done);
    });
  }

  private ready(id: string): Answer {
    const info = this.modules.get(id);
    return { status: 'on', message: `${info.title} is ready. Read its guide first, then use its commands.`, module: forAgent(info) };
  }

  private answerFor(card: ModuleCard): Answer {
    if (card.state === 'on') return this.ready(card.id);
    if (card.state === 'declined') return { status: 'declined', message: `The user does not want the ${card.title} module now. Go on without it and say what that means for the result.` };
    if (card.state === 'failed') return { status: 'failed', message: `${card.title} could not be installed: ${card.error} The user can try again on the card.` };
    return card.state === 'asking'
      ? { status: 'waiting', message: 'The user has not answered yet. Call again to keep waiting, or end your turn: you will be told when it is installed.' }
      : { status: 'installing', message: 'Still installing. Call again to keep waiting.' };
  }

  /** After an extension update: modules that are on move to the version this extension knows. The old one works until then. */
  async updateInstalled(log: (line: string) => void = () => {}): Promise<void> {
    for (const info of this.modules.list() as Info[]) {
      if (info.status !== 'on' || !info.update || (!info.file && !this.modules.policy().downloads)) continue;
      try { await this.install(info.id); log(`updated ${info.id}`); } catch (error) { log(`could not update ${info.id}: ${(error as Error).message}`); }
    }
  }
}

/** What a reload may show. An installation does not survive one, so its card asks again. */
function stored(card: ModuleCard): ModuleCard {
  const { progress: _progress, ...rest } = card;
  if (rest.state !== 'installing') return rest;
  delete rest.silent;
  return { ...rest, state: 'asking' };
}

/** A chat of the extension as the module host sees it. `runOf` is asked every time, because a chat can be reloaded while a card waits. */
function chatOfRun(runOf: () => any, permissionMode: string): Chat {
  const run = runOf();
  const messages = run.chat.messages as any[];
  return {
    id: run.chat.id,
    turnKey: String(messages.filter((m) => m.role === 'user').length),
    permissionMode,
    show(card) {
      const now = runOf();
      if (!now) return;
      now.chat.messages.push({ role: 'tool', event: stored(card), offset: now.activeAssistantMessage?.text.length, done: true });
      if (card.state === 'asking' && now.turn) now.pending.set(card.actionId, card);
      now.save();
      now.post({ ...card });
      now.deps.notifyHistory?.();
    },
    update(card) {
      const now = runOf();
      if (!now) return;
      const entry = now.chat.messages.findLast((m: any) => m.event?.type === 'module_card' && m.event.actionId === card.actionId);
      const changed = entry && entry.event.state !== stored(card).state;
      if (entry) entry.event = stored(card);
      if (card.state !== 'asking' && now.pending.delete(card.actionId)) now.deps.notifyHistory?.();
      if (changed) now.save();
      now.post({ ...card });
    },
    resume(card) {
      const now = runOf();
      if (!now) return;
      const id = crypto.randomUUID();
      const text = `The ${card.title} module is installed. ${card.reason ? `Go on with what you needed it for: ${card.reason}` : 'Go on with the task.'}`;
      now.queue.unshift({ id, text, modelId: now.chat.modelId, attachments: [], queued: true, priority: true });
      now.queueOrder = [`turn:${id}`, ...now.queueOrder.filter((key: string) => key !== `turn:${id}`)];
      now.queueChanged();
      now.save();
      void now.drain();
    },
  };
}

module.exports = { ModuleHost, chatOfRun };

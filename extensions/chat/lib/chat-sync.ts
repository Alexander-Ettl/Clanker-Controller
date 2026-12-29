'use strict';

// The same chats on all of the user's computers. The background service compares them and moves what was said
// (core/clankerd/src/shelf_sync.rs); this decides when, writes what arrived into the chats here, and says what the person and
// the agent should know about it.

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

type Json = Record<string, any>;

/** While somebody looks at the window. A round without news is one small question. */
const EVERY_MS = 30_000;
/** A message asks for news unless somebody just did. A round without news takes a fraction of a second. */
const FRESH_MS = 3_000;
const WAIT_BEFORE_SENDING_MS = 2_500;
/** Nobody sits in front of a turn that starts by itself. */
const WAIT_BY_ITSELF_MS = 20_000;
/** For so long after something new appeared, a message was probably written without having read it. */
const READ_MS = 5_000;
/** After a failure messages go out without asking for so long. The network may be back long before the next round. */
const NOT_WORTH_ASKING_MS = 30_000;
const AFTER_TURN_MS = 800;
const RETRY_MAX_MS = 5 * 60_000;
/** A chat must not be corrected back and forth without a pause, whatever the reason. */
const ROUNDS_IN_A_ROW = 30;
/** The service answers after 12 seconds at the latest, plus the time for one long chat. */
const ANSWER_MS = 2 * 60_000;
/** A chat that cannot be written here is left alone for a while after a few tries. */
const TRIES = 3;
const TRY_AGAIN_MS = 10 * 60_000;

const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');
/** Why the computer in the middle takes nothing at the moment. */
const closedText = (closed: Json): string => (closed.code === 'HUB_FULL' ? 'The computer that keeps your chats has no room left. New messages are not shared until there is space on its disk.' : String(closed.text || 'The computer that keeps your chats takes nothing at the moment.'));
/** Which chats stay behind, by the name the person knows. */
function problemText(problems: Json[]): string {
  if (!problems.length) return '';
  const { title, text } = problems[0];
  const name = title ? `“${title}”` : 'A chat';
  return problems.length === 1 ? `${name} could not be shared: ${text}` : `${problems.length} chats could not be shared. ${name}: ${text}`;
}
const count = (n: number, one: string, many: string): string => (n === 1 ? `one ${one}` : `${n} ${many}`);

/** Where a chat was last, when its code there is not the code here. */
interface CameFrom {
  device?: string;
  project?: string | null;
  projectMissing?: boolean;
  code?: {
    branch?: string | null;
    commit?: string | null;
    changed?: number;
    trackedChanged?: number;
    untrackedChanged?: number;
    files?: string[];
    wip?: { commit?: string; base?: string; bytes?: number; skipped?: Array<{ path?: string; reason?: string }> } | null;
    wipSkipped?: Array<{ path?: string; reason?: string }>;
  } | null;
  here?: { hasCommit?: boolean; head?: string | null } | null;
  told?: boolean;
  /** Latest WIP snapshot commit that was already auto-applied, undone, opened in a worktree, or dismissed. */
  wipHandled?: string;
  wipState?: 'syncing' | 'applied' | 'ready' | 'conflicts' | 'undone' | 'worktree';
  wipReason?: string;
  wipFiles?: string[];
  wipConflicts?: string[];
  wipWorktreeBranch?: string;
  wipHasUndo?: boolean;
}

interface HandoffBanner {
  kind: 'handoff';
  state: 'syncing' | 'applied' | 'ready' | 'conflicts' | 'undone' | 'worktree' | 'info';
  device: string;
  title: string;
  detail?: string;
  files: string[];
  totalFiles: number;
  skippedSecrets?: number;
  hasWip: boolean;
  canApply?: boolean;
  canWorktree?: boolean;
  canUndo?: boolean;
  canApplyMarks?: boolean;
  canDismiss?: boolean;
  wipCommit?: string;
}

/** For the person, or '' when there is nothing they would trip over. */
function arrivalNotice(from: CameFrom | null | undefined): string {
  if (!from?.device || from.told) return '';
  if (from.projectMissing) return `Continued from ${from.device}. Its project${from.project ? ` “${from.project}”` : ''} is not in the list on this computer, so choose the folder before the agent changes files.`;
  const missing: string[] = [];
  if (from.code?.changed) missing.push(count(from.code.changed, 'changed file', 'changed files'));
  if (from.here && !from.here.hasCommit) missing.push('its latest commit');
  if (missing.length) return `Continued from ${from.device}. The chat is complete, but the code is not: ${missing.join(' and ')} ${missing.length > 1 || (from.code?.changed || 0) > 1 ? 'are' : 'is'} only on ${from.device}.`;
  if (from.here?.head && from.code?.commit && from.here.head !== from.code.commit) return `Continued from ${from.device}. The project was on another commit there than it is here.`;
  return '';
}

/** Structured handoff banner with exact filenames and one-click Apply / Worktree / Undo / Dismiss actions. */
function arrivalBanner(from: CameFrom | null | undefined): HandoffBanner | null {
  if (!from?.device || from.told) return null;
  const device = from.device;
  const files = Array.isArray(from.wipFiles) && from.wipFiles.length
    ? from.wipFiles
    : (Array.isArray(from.code?.files) ? from.code.files : []);
  const totalFiles = Math.max(files.length, Number(from.code?.changed || 0));
  const wipCommit = from.code?.wip?.commit || '';
  const hasWip = Boolean(wipCommit);
  const skippedList = from.code?.wip?.skipped || from.code?.wipSkipped || [];
  const skippedSecrets = skippedList.filter((item) => item?.reason === 'secret').length;

  if (from.projectMissing) {
    return {
      kind: 'handoff',
      state: 'info',
      device,
      title: `Continued from ${device}`,
      detail: `Its project${from.project ? ` “${from.project}”` : ''} is not in the list on this computer, so choose the folder before the agent changes files.`,
      files: [],
      totalFiles: 0,
      hasWip: false,
      canDismiss: true,
    };
  }

  if (from.wipState === 'syncing') {
    return {
      kind: 'handoff',
      state: 'syncing',
      device,
      title: `Syncing ${count(totalFiles || 1, 'uncommitted file', 'uncommitted files')} from ${device}…`,
      files,
      totalFiles,
      hasWip,
      wipCommit,
    };
  }

  if (from.wipState === 'applied') {
    const detail = skippedSecrets
      ? `${count(skippedSecrets, 'local secret file', 'local secret files')} stayed on ${device}.`
      : undefined;
    return {
      kind: 'handoff',
      state: 'applied',
      device,
      title: `Synced ${count(totalFiles || 1, 'uncommitted file', 'uncommitted files')} from ${device}`,
      detail,
      files,
      totalFiles,
      skippedSecrets,
      hasWip,
      canUndo: from.wipHasUndo !== false,
      canDismiss: true,
      wipCommit,
    };
  }

  if (from.wipState === 'undone') {
    return {
      kind: 'handoff',
      state: 'undone',
      device,
      title: `Undid handoff from ${device}`,
      detail: 'Your folder is back to how it was before applying.',
      files,
      totalFiles,
      hasWip,
      canApply: hasWip,
      canWorktree: hasWip,
      canDismiss: true,
      wipCommit,
    };
  }

  if (from.wipState === 'worktree') {
    return {
      kind: 'handoff',
      state: 'worktree',
      device,
      title: `Opened handoff from ${device} in worktree${from.wipWorktreeBranch ? ` ${from.wipWorktreeBranch}` : ''}`,
      detail: 'Your main folder was left untouched.',
      files,
      totalFiles,
      hasWip,
      canDismiss: true,
      wipCommit,
    };
  }

  if (from.wipState === 'conflicts') {
    const conflicts = Array.isArray(from.wipConflicts) ? from.wipConflicts : [];
    return {
      kind: 'handoff',
      state: 'conflicts',
      device,
      title: `Handoff from ${device} overlaps ${count(conflicts.length || 1, 'local file', 'local files')}`,
      detail: 'Nothing was overwritten. Open it in an isolated worktree or apply with conflict markers.',
      files: conflicts.length ? conflicts : files,
      totalFiles: conflicts.length || totalFiles,
      hasWip,
      canWorktree: hasWip,
      canApplyMarks: hasWip,
      canDismiss: true,
      wipCommit,
    };
  }

  if (hasWip && (from.wipState === 'ready' || from.code?.changed)) {
    let detail = '';
    if (from.wipReason === 'dirty') detail = 'Your folder here has local edits, so nothing was overwritten.';
    else if (from.wipReason === 'different_commit') detail = `This folder is on another commit${from.here?.head ? ` (${from.here.head.slice(0, 7)})` : ''}.`;
    else if (from.wipReason === 'missing_base') detail = 'Its base commit is not pulled on this computer yet.';
    else if (from.wipReason === 'auto_off') detail = 'Auto-sync for uncommitted edits is off.';
    const baseReady = from.wipReason !== 'missing_base' && !(from.here && from.here.hasCommit === false);
    return {
      kind: 'handoff',
      state: 'ready',
      device,
      title: `Continued from ${device} · ${count(totalFiles || 1, 'uncommitted file', 'uncommitted files')} ready`,
      detail: detail || undefined,
      files,
      totalFiles,
      skippedSecrets,
      hasWip: true,
      canApply: baseReady,
      canWorktree: baseReady,
      canDismiss: true,
      wipCommit,
    };
  }

  const fallback = arrivalNotice(from);
  if (!fallback) return null;
  const onlyMissingCommit = !totalFiles && from.here && !from.here.hasCommit;
  const title = totalFiles
    ? `Continued from ${device} · ${count(totalFiles, 'uncommitted file', 'uncommitted files')} only there`
    : (onlyMissingCommit ? `Continued from ${device} · latest commit is not pulled here` : fallback);
  const detail = totalFiles && from.here && !from.here.hasCommit
    ? 'Its latest commit is also only there.'
    : (skippedSecrets ? `${count(skippedSecrets, 'local secret file', 'local secret files')} stayed on ${device}.` : undefined);
  return {
    kind: 'handoff',
    state: 'info',
    device,
    title,
    detail,
    files,
    totalFiles,
    skippedSecrets,
    hasWip: false,
    canDismiss: true,
  };
}

/** Prompts and answers in `after` that were not in `before`: the person has not read them. */
function newWords(before: Json[], after: Json[]): Json[] {
  const nameOf = ({ role, at, text }: Json) => `${role} ${at} ${text}`;
  const known = new Set(before.map(nameOf));
  return after.filter((message) => (message.role === 'user' || message.role === 'assistant') && !known.has(nameOf(message)));
}

/** The last words were said on another computer: what was broken off here must not go on by itself. */
function wentOn(chat: Json): boolean {
  return Boolean(chat.messages.findLast(({ role }: Json) => role === 'user' || role === 'assistant')?.elsewhere);
}

/** What a message is made of elsewhere (`body` in shelf_sync.rs). */
const TRAVELS = ['agent', 'modelId', 'modelLabel', 'roleName', 'auto', 'background', 'scheduled', 'from', 'fromOthers', 'interrupted', 'interruptionReason', 'aiRedirect'];
const CHECKPOINT_NEWS_CHARS = 20_000;

/** A briefing starts at the last compaction. What was said before it on another computer would be missing there. */
function tellCheckpoint(chat: Json, news: Json[]): void {
  const at = chat.messages.findLastIndex((message: Json) => message.role === 'assistant' && message.checkpoint);
  const before = news.filter((message) => chat.messages.indexOf(message) < at);
  if (at < 0 || !before.length) return;
  const words = before.map(({ role, text }) => `${role === 'user' ? 'User' : 'Agent'}: ${text}`).join('\n\n').slice(-CHECKPOINT_NEWS_CHARS);
  chat.messages[at].compactContext = [`Said on another computer before this summary was written, and not part of it:\n${words}`, chat.messages[at].compactContext].filter(Boolean).join('\n\n');
}

/** Puts what was said on another computer into a chat. The background service has worked out where it belongs. */
function insertWords(chat: Json, news: Json): Json {
  chat.messages ||= [];
  const added: Json[] = news.insert || [];
  const changed: Json[] = (news.change || []).map(({ at }: Json) => chat.messages[at]).filter(Boolean);
  for (const { at, message } of news.change || []) {
    if (!chat.messages[at]) continue;
    // A field that is no longer set there has to go here too, or this computer would send it back.
    for (const field of TRAVELS) delete chat.messages[at][field];
    Object.assign(chat.messages[at], message);
  }
  const places: number[] = [...added, ...(news.change || [])].map(({ at }: Json) => at).sort((a, b) => a - b);
  for (const { at, message } of added) chat.messages.splice(at, 0, message);
  // Compact synced tool/thought steps arriving for already-stored assistant messages.
  const stepsFor: Json[] = Array.isArray(news.stepsFor) ? news.stepsFor : [];
  for (const patch of stepsFor) {
    const steps: Json[] = Array.isArray(patch?.steps) ? patch.steps : [];
    if (!steps.length) continue;
    const key = typeof patch.key === 'string' ? patch.key : '';
    let parentIdx = key ? chat.messages.findIndex((m: Json) => m?.role === 'assistant' && m?.elsewhere?.key === key) : -1;
    if (parentIdx < 0 && Number.isInteger(patch.at) && chat.messages[patch.at]?.role === 'assistant') {
      parentIdx = patch.at;
    }
    if (parentIdx < 0) continue;
    let end = parentIdx + 1;
    while (end < chat.messages.length && (chat.messages[end]?.role === 'tool' || chat.messages[end]?.role === 'thought')) {
      end++;
    }
    const existingBlock = chat.messages.slice(parentIdx + 1, end);
    // Never overwrite local native steps on the originating computer; only populate empty blocks or replace previously synced steps.
    if (existingBlock.length && existingBlock.some((entry: Json) => !entry?.syncedFrom)) continue;
    chat.messages.splice(parentIdx + 1, end - parentIdx - 1, ...steps);
  }
  // Sent again here it still is what a guest wrote.
  const guests = [...changed, ...added.map(({ message }) => message)].filter((message) => message.role === 'user' && message.fromOthers).map((message) => String(message.text || '').trim());
  if (guests.length) chat.othersWrote = [...new Set([...(chat.othersWrote || []), ...guests])].slice(-50);
  if (places.length) {
    // An agent hears what came after the point up to which it knows the chat. What is new before that it would never see.
    for (const [agent, session] of Object.entries<Json>(chat.sessions || {})) {
      const seen = session?.seen || 0;
      // An answer to a question before that point would come without it, and a briefing leaves such an answer out.
      const answer = chat.messages[places[0]]?.role === 'assistant' && !chat.messages.slice(seen, places[0]).some((message: Json) => message.role === 'user');
      if (seen > places[0] || answer) delete chat.sessions[agent];
    }
    // It would read on in the file of a session that knows nothing of this.
    delete chat.externalSource;
    if (news.cameFrom) chat.cameFrom = news.cameFrom;
    tellCheckpoint(chat, [...changed, ...added.map(({ message }) => message)]);
  }
  if (news.title) {
    if (news.title.title) chat.title = news.title.title; else delete chat.title;
    if (news.title.customTitle) chat.customTitle = true; else delete chat.customTitle;
  }
  if (news.project && !chat.projectId) { chat.projectId = news.project.id; chat.projectRoot = news.project.root; }
  const latest = added.map(({ message }: Json) => String(message.at || '')).sort().at(-1) || '';
  if (latest > String(chat.updatedAt || '')) chat.updatedAt = latest;
  return chat;
}

/** For the agent: earlier messages describe files that may look different here. */
function arrivalBrief(from: CameFrom | null | undefined): string {
  if (!from?.device || from.told) return '';
  const lines = [`This chat was continued from another computer (${from.device}). You now work in the folder on this one; paths in earlier messages may be from there. Only what was said is here, not the steps and command output from there.`];
  const { code, here } = from;
  if (code) {
    lines.push(`The project there: ${[code.branch ? `branch ${code.branch}` : '', code.commit ? `commit ${code.commit.slice(0, 12)}` : ''].filter(Boolean).join(', ') || 'no commit'}, ${count(code.changed || 0, 'uncommitted file', 'uncommitted files')}.`);
    if (from.wipState === 'applied') lines.push('Those uncommitted changes were synced into this folder automatically.');
    else if (from.wipState === 'worktree') lines.push(`Those uncommitted changes were checked out into this chat's worktree${from.wipWorktreeBranch ? ` (${from.wipWorktreeBranch})` : ''}.`);
    else if (code.changed) lines.push('Uncommitted changes from there are not here.');
    if (here && !here.hasCommit) lines.push('That commit is not known here.');
    else if (here?.head && code.commit && here.head !== code.commit) lines.push(`This folder is on another commit (${here.head.slice(0, 12)}).`);
  }
  lines.push('Check the actual state of the files before relying on earlier results.');
  return lines.join(' ');
}

class ChatSync {
  nodes: any;
  store: any;
  sessionDir: string;
  device: string;
  /** The computer everything goes through, '' for off. */
  through: () => string;
  projects: () => Json[];
  /** Projects that must not leave this computer, by folder, name or id. */
  neverSend: () => string[];
  /** A turn runs in this window, or something still writes into the chat. */
  busy: (id: string) => boolean;
  /** Whether anything here is worth asking for: the window is in front, or an agent works in it. */
  awake: () => boolean;
  /** An agent or a queue here is bound to the folder of this chat, also without a window. */
  bound: (id: string) => boolean;
  /** A chat here has new content, or is gone. */
  changed: (ids: string[], gone: string[]) => void;
  /** The chat is on the screen here. */
  open: (id: string) => boolean;
  /** Deletes a chat that was deleted elsewhere, unless it was written in here since. */
  drop: (id: string, made: { size: number; mtimeMs: number }) => boolean;
  onStatus: () => void;
  log: { warn(...args: unknown[]): void };

  status: { busy: boolean; at: number; left: number; chats: number; problem: string } = { busy: false, at: 0, left: 0, chats: 0, problem: '' };
  running: Promise<void> | null = null;
  timer: ReturnType<typeof setTimeout> | null = null;
  due = 0;
  fails = 0;
  failedAt = 0;
  closed = false;
  shown = '';
  /** There is news here, so the next round takes place also when nobody looks at the window. */
  news = false;
  /** Something happened during a round that it may have missed. */
  again = false;
  /** How long a message waits for news. */
  patience = WAIT_BEFORE_SENDING_MS;
  /** Another window here was just asking. */
  occupied = false;
  /** When something new was put into a chat. */
  arrivedAt = new Map<string, number>();
  /** Chats that could not take something new because they were just being saved. */
  refused = new Set<string>();
  /** The chat somebody waits for. The next question is only about it. */
  first = '';
  /** Busy chats that must not use up the next round too, while others wait. */
  behind: string[] = [];
  /** Chats that could not be written here. */
  unsaved = new Map<string, { title: string; text: string; times: number; until: number }>();

  constructor(deps: Json) {
    this.nodes = deps.nodes;
    this.store = deps.store;
    this.sessionDir = deps.sessionDir;
    this.device = deps.device || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '') || 'another computer';
    this.through = deps.through;
    this.projects = deps.projects || (() => []);
    this.neverSend = deps.neverSend || (() => []);
    this.busy = deps.busy || (() => false);
    this.drop = deps.drop || ((id, made) => this.store.dropUnchanged(id, made));
    this.awake = deps.awake || (() => true);
    this.changed = deps.changed || (() => {});
    this.open = deps.open || (() => false);
    this.bound = deps.bound || this.open;
    this.onStatus = deps.onStatus || (() => {});
    this.log = deps.log || { warn() {} };
  }

  dispose(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** The editor closes: what was said last must not wait until one is opened here again. The service goes on without this window. */
  leave(): void {
    if (this.closed || !this.through()) return this.dispose();
    try { this.call(this.through(), '', true).catch(() => {}); } catch { /* still starting */ }
    this.dispose();
  }

  /** What Settings shows. */
  view(): Json {
    return { through: this.through(), ...this.status };
  }

  /** Settings hears only of what it shows. */
  show(): void {
    const { left, chats, problem } = this.status;
    const now = JSON.stringify([this.through(), Boolean(this.status.at), left, chats, problem]);
    if (now === this.shown) return;
    this.shown = now;
    this.onStatus();
  }

  /** Switched on, off or to another computer. */
  restart(): void {
    this.status = { busy: false, at: 0, left: 0, chats: 0, problem: '' };
    this.fails = 0;
    this.failedAt = 0;
    this.unsaved.clear();
    this.show();
    this.soon(0);
  }

  /** The next round in `ms` at the latest. */
  soon(ms: number): void {
    if (this.closed || !this.through()) return;
    const due = Date.now() + ms;
    if (this.timer && this.due <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) { this.again = true; return; }
      if (!this.news && !this.awake()) { this.soon(EVERY_MS); return; }
      void this.round();
    }, ms);
    this.timer.unref?.();
  }

  /** A prompt went out, an answer is finished, or a chat was deleted. */
  said(): void {
    this.news = true;
    if (this.fails > 0 && Date.now() - this.failedAt < NOT_WORTH_ASKING_MS) return;
    this.soon(AFTER_TURN_MS);
  }
  /** The window came to the front, perhaps after the computer slept. */
  focused(): void {
    if (this.closed || !this.through()) return;
    if (this.fails > 0) {
      // Rate-limit focus retries while offline and keep `fails` intact until a round succeeds.
      if (Date.now() - this.failedAt < NOT_WORTH_ASKING_MS) return;
      this.soon(0);
      return;
    }
    if (Date.now() - this.status.at > 3_000) this.soon(0);
  }

  /**
   * Before a message goes out: what was said on the other computer comes first, unless it takes too long to find out.
   * False when something came that the person can hardly have read. `byItself`: nobody wrote it, so it can wait longer.
   */
  async fresh(id: string, { age = FRESH_MS, byItself = false } = {}): Promise<boolean> {
    if (!this.through() || this.closed) return true;
    const unread = () => Date.now() - (this.arrivedAt.get(id) || 0) < READ_MS;
    // A round just now does not count if it did not get to all chats, or if this one could not take what it brought.
    const asked = Date.now() - this.status.at < age && !this.status.left && !this.refused.has(id);
    // Not reachable a moment ago: then it is not worth waiting for either.
    const offline = !this.running && this.fails > 0 && Date.now() - this.failedAt < NOT_WORTH_ASKING_MS;
    if (byItself || (!unread() && !asked && !offline)) {
      const wait = byItself ? WAIT_BY_ITSELF_MS : this.patience;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.bring(id, wait, byItself), new Promise((resolve) => { timer = setTimeout(resolve, wait); })]);
      clearTimeout(timer);
    }
    const read = !unread();
    this.arrivedAt.delete(id);
    return read;
  }

  /** A round, and another one when the draft of this chat was just being saved. */
  async bring(id: string, wait: number, byItself = false): Promise<void> {
    const until = Date.now() + wait;
    const round = () => { this.first = id; return this.round(); };
    if (this.running) { this.first = id; await this.running; } // it may have asked before the news was there
    await round();
    // The network is often not back yet when the computer wakes up.
    while ((this.occupied || (byItself && this.fails)) && Date.now() < until && !this.closed && this.through()) {
      await new Promise((resolve) => setTimeout(resolve, this.occupied ? 150 : 1_000));
      await round();
    }
    if (!this.refused.has(id)) return;
    await this.store.written(id);
    await round();
  }

  round(): Promise<void> {
    this.running ??= this.rounds().finally(() => { this.running = null; });
    return this.running;
  }

  async rounds(): Promise<void> {
    const nodeId = this.through();
    if (!nodeId || this.closed) return;
    this.status.busy = true;
    this.show();
    let next = EVERY_MS;
    let failed = false;
    this.occupied = false;
    try {
      for (let n = 1; !this.closed && this.through() === nodeId; n++) {
        if (n > ROUNDS_IN_A_ROW) { this.news = true; next = 5_000; break; }
        this.news = false;
        const { first } = this;
        this.first = '';
        this.behind = this.behind.filter((id) => id !== first);
        const skipped = this.behind.length > 0;
        const done = await this.call(nodeId, first);
        if (this.closed || this.through() !== nodeId) return;
        if (done.busy) { this.occupied = true; this.news = true; next = 3_000; break; }
        const { parts, placed } = await this.place(done);
        const problems: Json[] = [...this.unsaved.values(), ...(done.problems || [])];
        if (problems.length) this.log.warn('Some chats could not be shared:', problems.length, problems[0].text);
        // Settings speaks of all chats, not of the one that was asked for.
        Object.assign(this.status, { ...(first && done.left ? {} : { at: Date.now(), left: done.left || 0 }), chats: done.chats || 0, problem: done.closed ? closedText(done.closed) : problemText(problems) });
        this.fails = 0;
        this.failedAt = 0;
        this.show();
        if (parts) { this.first ||= first; continue; } // the rest of a long chat
        // Somebody waits for this one. The others follow at once.
        if (first && done.left) { this.news = true; next = 0; break; }
        this.behind = done.left ? [...this.refused] : [];
        if (!done.left && !skipped) break;
        if (done.left && !done.sent && !placed) { next = 5_000; break; }
      }
    } catch (error) {
      failed = true;
      if (this.closed || this.through() !== nodeId) return;
      this.news = true;
      const code = codeOf(error);
      const text = code === 'UNKNOWN_METHOD' || (code === 'SHELF_OLD_HUB' && nodeId === 'local') ? 'Reload the window: Clanker’s background service on this computer is from an older version.' : String((error as Error)?.message || error);
      this.status.problem = text;
      this.failedAt = Date.now();
      next = Math.min(EVERY_MS * 2 ** Math.min(this.fails++, 4), RETRY_MAX_MS);
      if (this.fails === 1) this.log.warn('Chats could not be shared:', code, text);
    } finally {
      this.status.busy = false;
      if (!failed && this.again) next = 0;
      this.again = false;
      this.show();
      this.soon(next);
    }
  }

  async call(nodeId: string, first = '', leaving = false): Promise<Json> {
    const unsaved = [...this.unsaved].filter(([, { times, until }]) => times >= TRIES && Date.now() < until).map(([id]) => id);
    const skip = [...unsaved, ...this.behind];
    const answer = this.nodes.call('clanker/nodes.shelf', { nodeId, leaving, skip, compactMarks: true, ...(first ? { first } : {}), sessionDir: this.sessionDir, device: this.device, projects: this.projects(), neverSend: this.neverSend() });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Clanker’s background service did not answer.')), ANSWER_MS); timer.unref?.(); });
    try { return await Promise.race([answer, late]); } finally { clearTimeout(timer); }
  }

  /** What is the same on both sides now. Deleted right after this, a chat stays deleted also when the connection broke in between. */
  confirm(id: string, mark: Json | null, markFile?: string | null): void {
    const file = path.join(this.sessionDir, 'chat-sync', 'known', `${id}.json`);
    if (markFile) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.renameSync(markFile, file);
        return;
      } catch (error) {
        if (!mark) { this.log.warn('Could not note what arrived:', (error as Error)?.message); return; }
      }
    }
    if (!mark) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(mark));
      fs.renameSync(`${file}.${process.pid}`, file);
    } catch (error) { this.log.warn('Could not note what arrived:', (error as Error)?.message); }
  }

  /** Writes what arrived. A chat that is in use here hears of it in the next round. */
  async place(done: Json): Promise<{ parts: number; placed: number }> {
    const took: string[] = [];
    let parts = 0;
    const gone: string[] = [];
    this.refused = new Set(this.behind); // these were left out now, so they still wait
    const arrived: Json[] = done.arrived || [];
    const applyOne = async (news: Json) => {
      const { id } = news;
      // An open chat is bound to its folder. Without a project it gets one with the next words that come while it is closed.
      if (this.open(id) || this.bound(id)) news.project = null;
      const free = () => !this.busy(id) && !fs.existsSync(this.deletion(id));
      try {
        if (!free() || !await this.store.addWords(id, news, (chat: Json) => insertWords(chat, news), free)) {
          this.refused.add(id);
          if (news.markFile) try { fs.rmSync(news.markFile, { force: true }); } catch { /* already gone */ }
          return;
        }
        this.unsaved.delete(id);
        this.confirm(id, news.mark, news.markFile);
        if (news.insert?.length || news.change?.length) this.arrivedAt.set(id, Date.now());
        took.push(id);
        if (!news.whole) parts++;
      } catch (error) {
        if (news.markFile) try { fs.rmSync(news.markFile, { force: true }); } catch { /* already gone */ }
        const text = String((error as Error)?.message || error);
        this.log.warn('What was said on another computer could not be saved:', text);
        this.unsaved.set(id, { title: news.name, text: `It cannot be saved on this computer (${text}).`, times: (this.unsaved.get(id)?.times || 0) % TRIES + 1, until: Date.now() + TRY_AGAIN_MS });
      }
    };
    const CONCURRENCY = 6;
    if (arrived.length <= 1) {
      for (const news of arrived) await applyOne(news);
    } else {
      for (let i = 0; i < arrived.length; i += CONCURRENCY) {
        await Promise.all(arrived.slice(i, i + CONCURRENCY).map(applyOne));
      }
    }
    for (const chat of done.gone || []) {
      // On the screen it stays until it is closed; writing on in it brings it back everywhere.
      if (this.busy(chat.id) || this.open(chat.id)) continue;
      try {
        if (!this.drop(chat.id, chat)) continue;
        gone.push(chat.id);
        // Brought back from Recently Deleted it counts as new. Otherwise it would be taken away again.
        fs.rmSync(path.join(this.sessionDir, 'chat-sync', 'known', `${chat.id}.json`), { force: true });
      } catch (error) { this.log.warn('A deleted chat could not be removed:', (error as Error)?.message); }
    }
    if (took.length || gone.length) this.changed(took, gone);
    return { parts, placed: took.length + gone.length };
  }

  /** Where it is written down that the person deleted a chat here, for the next round. */
  deletion(id: string): string { return path.join(this.sessionDir, 'chat-sync', 'deleted', id); }

  /** It is noted also without a connection and while this is switched off, so the chat does not come back later. */
  deleted(id: string): void {
    this.unsaved.delete(id);
    if (!/^[\w-]+$/.test(id) || !fs.existsSync(path.join(this.sessionDir, 'chat-sync'))) return; // never used here
    try {
      fs.mkdirSync(path.dirname(this.deletion(id)), { recursive: true });
      fs.writeFileSync(this.deletion(id), '');
    } catch (error) { this.log.warn('Could not note a deleted chat:', (error as Error)?.message); }
    this.said();
  }
  restored(id: string): void {
    if (/^[\w-]+$/.test(id)) fs.rmSync(this.deletion(id), { force: true });
    this.said();
  }
}

module.exports = { ChatSync, arrivalNotice, arrivalBanner, arrivalBrief, insertWords, newWords, wentOn };

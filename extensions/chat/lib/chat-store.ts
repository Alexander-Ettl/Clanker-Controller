'use strict';

import type { Chat, ChatMessage, ChatSummary } from '../types/chat';

interface ChatRecovery {
  list(): string[];
  file(file: string): string;
  deleted(file: string): boolean;
  inspectAsync(bytes: Buffer): Promise<{ bytes: Buffer; sealed: boolean }>;
  read<T>(file: string, validate: (bytes: Buffer) => T): T;
  readAsync<T>(file: string, validate: (bytes: Buffer) => T): Promise<T>;
  restore<T>(file: string, validate: (bytes: Buffer) => T): T | null;
  delete(file: string): void;
  undelete(file: string): void;
  signed(value: string | Buffer | Array<string | Buffer>): Buffer;
  signParts(value: string | Buffer | Array<string | Buffer>): Buffer[];
  signCheckpoint(value: string | Buffer | Array<string | Buffer>): Promise<Buffer[]>;
  enqueue(file: string, validate: (bytes: Buffer) => any, options?: { seed?: boolean; checkpoint?: boolean; chat?: any }): void;
  restoreAssets(chat: any): void;
  flush(): Promise<void>;
}

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface SearchableMessage {
  role: 'user' | 'assistant';
  agent: string | null;
  text: string;
}

interface SearchHit {
  role: 'user' | 'assistant';
  agent: string | null;
  snippet: string;
  matchCount: number;
}

interface ChatSearchIndexLike {
  load(): void;
  isFresh(file: string, stamp: string): boolean;
  idFor(file: string): string | null;
  upsert(file: string, entry: { stamp: string; id: string; messages?: Array<{ role?: string; compact?: boolean; agent?: string | null; text?: unknown }> }): void;
  remove(file: string): void;
  prune(presentFiles: Set<string>): void;
  candidateFiles(query: string): Set<string> | null;
  flushSync(): void;
  clear(): void;
}

interface ToolOutputStoreLike {
  clearCache(): void;
  encode(chat: Chat): Chat;
  decode(chat: Chat): Chat;
  release(chat: Chat): void;
}

const { ChatSearchIndex, extractSearchableMessages, matchMessages } = require('./chat-search-index.ts') as {
  ChatSearchIndex: new (indexFile: string) => ChatSearchIndexLike;
  extractSearchableMessages: (messages: Array<{ role?: string; compact?: boolean; agent?: string | null; text?: unknown }> | null | undefined) => SearchableMessage[];
  matchMessages: (messages: Array<{ role?: string; compact?: boolean; agent?: string | null; text?: unknown }>, query: string) => SearchHit | null;
};
const providers = require('./providers/index.ts') as { has: (agent: string) => boolean };
const { ToolOutputStore } = require('./tool-output-store.ts') as {
  ToolOutputStore: new (chatDir: string) => ToolOutputStoreLike;
};
const { renderTranscript } = require('./chat-transcript.ts') as {
  renderTranscript: (chat: Chat) => { text: string; locate: unknown; turnOf: unknown };
};
const { readStored } = require('./work-context.ts') as {
  readStored: (workContext: unknown) => ChatSummary['workContext'];
};
const { normalize } = require('./chat-find.ts') as {
  normalize: (value: unknown) => string;
};

interface CommitOptions {
  trusted?: string | null;
  recovery?: ChatRecovery;
  backupEveryMs?: number;
  stagedBackup?: string | null;
}

interface PendingCheckpoint {
  chat: Chat;
  settled: number;
  due: number;
  timer: ReturnType<typeof setTimeout> | null;
  skipRecovery?: boolean;
}

interface ChatWrite {
  chat: Chat;
  settled?: number;
  promise?: Promise<void>;
  error?: unknown;
}

interface SettledHead {
  count: number;
  first: ChatMessage | undefined;
  last: ChatMessage | undefined;
  at: number;
  bytes: Buffer;
}

interface CachedSummary {
  stamp: string;
  summary: ChatSummary;
  files: string[];
}

interface CachedSearchMessages {
  stamp: string;
  id: string;
  messages: SearchableMessage[];
}

interface CachedPackedSearch {
  stamp: string;
  id: string;
  flat: string;
  meta: string[];
  lower?: string;
}

interface ScheduleStateRecord {
  stamp?: string;
  held: boolean;
  projectId: string | null;
  worktree: Chat['worktree'] | null;
  place?: { nodeId?: string; cloud?: boolean } | null;
  turnQueue: { paused?: boolean; order?: string[]; turns?: { id: string }[] };
}

const codeOf = (error: unknown): string | undefined => (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : undefined);
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function safeId(value: unknown): string { return String(value).replace(/[^a-zA-Z0-9_-]/g, ''); }

function writeTranscript(file: string, text: string): void {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  let renamed = false;
  try {
    fs.writeFileSync(temporary, text, 'utf8');
    try { fs.renameSync(temporary, file); renamed = true; } catch { fs.writeFileSync(file, text, 'utf8'); }
  } finally { if (!renamed && fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return codeOf(error) === 'EPERM'; }
}
/** The process id of the other, still living host that runs a turn in this chat; 0 when there is none. */
function otherHostPid(chat: { messages?: ChatMessage[] }): number {
  for (const { inProgress, hostPid: pid } of chat.messages || []) {
    if (inProgress && typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && pid !== process.pid && processAlive(pid)) return pid;
  }
  return 0;
}
function ownedByAnotherHost(chat: { messages?: ChatMessage[] }): boolean { return otherHostPid(chat) > 0; }

function unfinishedReply(message: ChatMessage): boolean {
  return message.role === 'assistant' && (message.inProgress || (!message.at && !message.interrupted));
}

// Only called when a run is restored from disk, never against a live run.
function recoverInterruptedChat(chat: Chat): boolean {
  if (ownedByAnotherHost(chat)) return false;
  let recovered = false;
  let interruptedTurn = false;
  for (const message of chat.messages || []) {
    if (message.role === 'user') interruptedTurn = false;
    if ((message.role === 'tool' || message.role === 'thought') && interruptedTurn && message.done === false) {
      message.interrupted = true;
      if (message.role === 'thought') message.done = true;
    }
    if (message.role === 'side_exchange' && (message.status === 'running' || message.status === 'streaming')) {
      if (typeof message.answer === 'string' && message.answer.trim()) {
        message.status = 'done';
      } else {
        message.status = 'error';
        message.error = 'Interrupted before answering.';
      }
      recovered = true;
    }
    if (message.role === 'assistant') interruptedTurn = message.interruptionReason === 'host_shutdown';
    if (!unfinishedReply(message)) continue;
    delete message.inProgress;
    delete message.hostPid;
    message.interrupted = true;
    message.interruptionReason = 'host_shutdown';
    message.at = chat.updatedAt || new Date().toISOString();
    recovered = true;
    interruptedTurn = true;
  }
  return recovered;
}

function parseChat(bytes: string | Buffer): Chat {
  const chat = JSON.parse(bytes.toString());
  if (!chat?.id || !Array.isArray(chat.messages)) throw new Error('Invalid chat snapshot');
  delete chat._clankerSeal;
  return chat as Chat;
}

function readChat(file: string, recovery?: ChatRecovery): Chat {
  return recovery ? recovery.read(file, validateChat(file)) : parseChat(fs.readFileSync(file));
}

async function readChatAsync(file: string, recovery?: ChatRecovery): Promise<Chat> {
  return recovery ? recovery.readAsync(file, validateChat(file)) : parseChat(await fs.promises.readFile(file));
}

function validateChat(file: string): (bytes: Buffer) => Chat {
  return (bytes: Buffer) => {
    const chat = parseChat(bytes);
    if (!path.basename(file).replace(/\.bak$/, '').endsWith(`_${chat.id}.json`)) throw new Error('Chat snapshot ID does not match its filename');
    return chat;
  };
}

// A checkpoint of a long chat used to re-read and parse the whole existing file just to see whether another IDE window owned
// it (over 100 ms for 18 MB), then copy it to .bak, all on the extension host's thread. `trusted` is the stamp this store left
// on the files after its own last commit: while it still matches nobody else has written, so the parse is skipped, and the
// backup (only a few hundred milliseconds older than the file itself) is refreshed at most every BACKUP_EVERY_MS.
const BACKUP_EVERY_MS = 15000;
const LARGE_CHECKPOINT_BYTES = 4 * 1024 * 1024;
const LARGE_BACKUP_EVERY_MS = 60000;
const MAX_SMALL_WRITE_COST_MS = 2000;
const MAX_LARGE_WRITE_COST_MS = 15000;
const CHECKPOINT_MS = 250;
const HEAD_MAX_AGE_MS = 60000;
const HEAD_MAX_ENTRIES = 2; // bound in-memory serialised head buffers so multi-chat usage never hoards RAM
// A head over this size is not kept, so every checkpoint stringifies the whole chat again on the extension host's thread
// (about 700 ms for a 94 MB chat, every ~2 s while a turn runs). The open chat's objects already take several times
// their serialised size, so keeping its bytes costs little; the OOM guard's trimMemory() drops them under pressure.
const HEAD_MAX_BYTES = 256 * 1024 * 1024;
const SUMMARY_SCHEMA = 3;
const SEARCH_TEXT_SCHEMA = 1;
const SEARCH_TEXT_SEP = '\x1e';
const SEARCH_TEXT_MAX_CHAT_CHARS = 512 * 1024;
const SEARCH_TEXT_MAX_ENTRIES = 600;
const SEARCH_SNIPPET_RADIUS = 56;
const SEARCH_SNIPPET_MAX = 140;
const INDEX_WRITE_DELAY_MS = 2000;
const MESSAGES_TOKEN = `__clanker_messages_${crypto.randomUUID()}__`;

function payloadByteLength(payload: unknown): number {
  if (Array.isArray(payload)) return payload.reduce((sum, part) => sum + (Buffer.isBuffer(part) ? part.length : Buffer.byteLength(String(part))), 0);
  if (Buffer.isBuffer(payload)) return payload.length;
  return typeof payload === 'string' ? Buffer.byteLength(payload) : 0;
}

function checkpointWriteCost(elapsedMs: number, payloadBytes: number): number {
  if (payloadBytes >= LARGE_CHECKPOINT_BYTES) {
    return Math.min(MAX_LARGE_WRITE_COST_MS, Math.max(Math.round(elapsedMs * 2), Math.round((payloadBytes / (1024 * 1024)) * 180)));
  }
  return Math.min(MAX_SMALL_WRITE_COST_MS, Math.round(elapsedMs * 1.5));
}

function primaryFileStamp(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch { return null; }
}

function isBackupFresh(file: string, intervalMs: number): boolean {
  try { return Date.now() - fs.statSync(file + '.bak').mtimeMs < intervalMs; } catch { return false; }
}

// The snapshot about to be replaced becomes the backup by name alone: chat files are only ever swapped, never written in
// place, so nothing is copied (seconds for a long chat). A disk without hard links gets the copy.
let hardLinks = true;
function keepAsBackup(file: string): void {
  if (hardLinks) {
    const staged = `${file}.bak.${crypto.randomUUID()}.tmp`;
    try {
      fs.linkSync(file, staged);
      fs.renameSync(staged, file + '.bak');
      return;
    } catch (error) {
      if (!isRenameContention(error) || !fs.existsSync(staged)) hardLinks = false;
    } finally { if (fs.existsSync(staged)) fs.unlinkSync(staged); }
  }
  fs.copyFileSync(file, file + '.bak');
}

function commitChat(file: string, temporary: string, { trusted = null, recovery, backupEveryMs = BACKUP_EVERY_MS, stagedBackup = null }: CommitOptions = {}): void {
  if (recovery?.deleted(file)) throw new Error('This chat was deleted in another IDE window.');
  let previous: Chat | undefined;
  let exists = false;
  if (trusted && snapshotStamp(file) === trusted) exists = true;
  else {
    try { previous = readChat(file, recovery); exists = true; } catch (error) {
      const damaged = ['Invalid chat snapshot', 'Invalid Clanker snapshot seal', 'Unverified change to protected Clanker snapshot', 'Chat snapshot ID does not match its filename'].includes(messageOf(error));
      if (codeOf(error) !== 'ENOENT' && !(error instanceof SyntaxError) && !damaged) throw error;
    }
    if (previous && ownedByAnotherHost(previous)) throw new Error('This chat is running in another IDE window. Continue it in that window.');
  }
  // Never overwrite a good backup with a damaged primary snapshot.
  if (exists) {
    const fresh = Boolean(trusted) && isBackupFresh(file, backupEveryMs);
    if (!fresh) {
      if (stagedBackup && fs.existsSync(stagedBackup)) {
        try { fs.renameSync(stagedBackup, file + '.bak'); }
        catch { fs.copyFileSync(file, file + '.bak'); }
      } else keepAsBackup(file);
    }
  }
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    // Windows scanners can briefly block replacement. Keep the write atomic and never retry over a newer snapshot.
    if (!isRenameContention(error)) throw error;
    const before = snapshotStamp(file);
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (const delay of [15, 30, 60, 120]) {
      Atomics.wait(wait, 0, 0, delay);
      if (recovery?.deleted(file) || snapshotStamp(file) !== before) throw error;
      try { fs.renameSync(temporary, file); return; }
      catch (retryError) { if (!isRenameContention(retryError)) throw retryError; }
    }
    throw error;
  }
}

function isRenameContention(error: unknown): boolean {
  const code = codeOf(error);
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
}

function writeChat(file: string, chat: unknown, recovery?: ChatRecovery, options?: { trusted?: string | null }): void {
  const payload = typeof chat === 'string' || Buffer.isBuffer(chat) || Array.isArray(chat) ? chat : JSON.stringify(chat);
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  let committed = false;
  try {
    const fd = fs.openSync(temporary, 'wx');
    try {
      if (Array.isArray(payload)) {
        const parts = recovery ? recovery.signParts(payload) : payload;
        for (const part of parts) fs.writeFileSync(fd, part);
      } else {
        fs.writeFileSync(fd, recovery ? recovery.signed(payload) : payload, 'utf8');
      }
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    commitChat(file, temporary, { trusted: options?.trusted || null, recovery });
    committed = true;
  } finally { if (!committed && fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

async function writeChatAsync(
  file: string,
  chat: unknown,
  isCurrent: () => boolean,
  options?: CommitOptions,
): Promise<boolean> {
  const payload = typeof chat === 'string' || Buffer.isBuffer(chat) || Array.isArray(chat) ? chat : JSON.stringify(chat);
  const parts = options?.recovery
    ? await options.recovery.signCheckpoint(payload)
    : (Array.isArray(payload) ? payload : [payload]);
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  let backupTmp: string | null = null;
  let committed = false;
  try {
    const fd = await fs.promises.open(temporary, 'wx');
    try {
      for (const part of parts) await fd.writeFile(part, 'utf8');
      await fd.sync();
    } finally { await fd.close(); }
    // Without hard links, stage `.bak` asynchronously off the extension-host thread so multi-MB chats never stall on `copyFileSync`.
    const backupEveryMs = options?.backupEveryMs ?? BACKUP_EVERY_MS;
    const primaryBefore = primaryFileStamp(file);
    if (!hardLinks && primaryBefore && (!options?.trusted || !isBackupFresh(file, backupEveryMs))) {
      const candidate = `${file}.bak.${crypto.randomUUID()}.tmp`;
      try {
        await fs.promises.copyFile(file, candidate);
        backupTmp = candidate;
      } catch {
        await fs.promises.unlink(candidate).catch(() => {});
      }
    }
    // The commit is synchronous and guarded: an intervening final save, delete or
    // shutdown flush invalidates this checkpoint before it can replace newer data.
    if (!isCurrent()) return false;
    const backupStillValid = Boolean(backupTmp && primaryBefore && primaryFileStamp(file) === primaryBefore);
    commitChat(file, temporary, { ...options, stagedBackup: backupStillValid ? backupTmp : null });
    committed = true;
    return true;
  } finally {
    if (!committed) await fs.promises.unlink(temporary).catch(error => { if (codeOf(error) !== 'ENOENT') throw error; });
    if (backupTmp) await fs.promises.unlink(backupTmp).catch(() => {});
  }
}

function deriveFallbackTitle(messages: ChatMessage[] | undefined): string {
  const firstUser = (messages || []).find((m) => m.role === 'user' && typeof m.text === 'string' && m.text.trim());
  if (!firstUser) return 'New chat';
  const cleaned = (firstUser.text || '')
    .split(/\r?\n/).find((line) => line.trim())
    ?.replace(/^(?:\/[a-z0-9_-]+\s*|\s*[-*+]\s+|\s*\d+[.)]\s+|\s*#+\s*)/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*`~]/g, '')
    .replace(/["'(){}\[\]]/g, '')
    .trim() || '';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (!words.length) return 'New chat';
  return words.slice(0, 5).join(' ');
}

// The rail sorts chats by `updatedAt`, which has millisecond precision; saves within one millisecond tied and came out in
// directory order, so cleanup could drop a newer draft. Every stamp this process issues is later than the one before.
let lastStamp = 0;
function stamp(): string {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

function lastActivityAt(chat: Chat): string | undefined {
  const messages = chat.messages || [];
  if (messages.some((message) => message.inProgress)) return chat.updatedAt;
  let newest = '';
  for (const message of messages) if ((message.role === 'user' || message.role === 'assistant') && typeof message.at === 'string' && message.at > newest) newest = message.at;
  return newest && newest < String(chat.updatedAt) ? newest : chat.updatedAt;
}

function findLastMessage(messages: ChatMessage[] | undefined): ChatSummary['lastMessage'] {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim()) {
      return {
        role: m.role,
        agent: m.agent || null,
        modelLabel: m.modelLabel || null,
        text: m.text.trim().slice(0, 400),
        at: m.at || null,
      };
    }
  }
  return null;
}

/** Which content a chat file holds. Without the ctime: linking the file as its backup changes that, not the chat. */
function contentStamp(file: string): string {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}` : '-';
}

function snapshotStamp(file: string, dirEntries: Set<string> | null = null): string {
  const base = dirEntries ? path.basename(file) : '';
  let primary = '-';
  if (!dirEntries || dirEntries.has(base)) {
    try {
      const stat = fs.statSync(file);
      primary = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
  }
  let backup = '-';
  if (!dirEntries || dirEntries.has(`${base}.bak`)) {
    try {
      const stat = fs.statSync(`${file}.bak`);
      backup = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
  }
  return `${primary}|${backup}`;
}

/**
 * Packs non-compact user/assistant messages into a compact whitespace-normalized string
 * separated by `\x1e`, paired with per-message role/agent tags. Returns `null` when any
 * message contains `\x1e` or exceeds the per-chat cache cap (falls back to full snapshot).
 */
function packSearchableMessages(
  messages: ChatMessage[] | Array<{ role?: string; compact?: boolean; agent?: string | null; text?: unknown }> | null | undefined,
): { flat: string; meta: string[] } | null {
  const parts: string[] = [];
  const meta: string[] = [];
  let totalChars = 0;
  if (Array.isArray(messages)) {
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || m.compact) continue;
      if ((m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim()) {
        if (m.text.includes(SEARCH_TEXT_SEP)) return null;
        const collapsed = m.text.replace(/\s+/g, ' ');
        totalChars += collapsed.length + 1;
        if (totalChars > SEARCH_TEXT_MAX_CHAT_CHARS) return null;
        parts.push(collapsed);
        meta.push(m.role === 'user' ? 'u' : (typeof m.agent === 'string' && m.agent ? `a:${m.agent}` : 'a'));
      }
    }
  }
  return { flat: parts.join(SEARCH_TEXT_SEP), meta };
}

function decodePackedMeta(tag: string): { role: 'user' | 'assistant'; agent: string | null } {
  if (tag === 'u') return { role: 'user', agent: null };
  return { role: 'assistant', agent: tag.length > 2 && tag.startsWith('a:') ? tag.slice(2) : null };
}

function buildPackedSnippet(flatText: string, index: number, matchLen: number): string {
  const flat = flatText.trim();
  if (!flat) return '';
  const start = Math.max(0, index - SEARCH_SNIPPET_RADIUS);
  const end = Math.min(flat.length, index + matchLen + SEARCH_SNIPPET_RADIUS);
  let slice = flat.slice(start, end).trim();
  if (start > 0) slice = `…${slice}`;
  if (end < flat.length) slice = `${slice}…`;
  return slice.length > SEARCH_SNIPPET_MAX ? `${slice.slice(0, SEARCH_SNIPPET_MAX - 1)}…` : slice;
}

function matchPackedMessages(packed: { flat: string; meta: string[]; lower?: string }, needle: string): SearchHit | null {
  if (!packed.flat || !needle) return null;
  const lower = packed.lower ?? (packed.lower = packed.flat.toLowerCase());
  if (lower.length !== packed.flat.length || needle.includes(SEARCH_TEXT_SEP)) {
    const texts = packed.flat.split(SEARCH_TEXT_SEP);
    const unpacked = texts.map((text, idx) => ({ ...decodePackedMeta(packed.meta[idx] || 'u'), text }));
    return matchMessages(unpacked, needle);
  }
  let at = lower.indexOf(needle);
  if (at >= 0) {
    let matchCount = 0;
    let lastAt = at;
    while (at >= 0) {
      matchCount++;
      lastAt = at;
      at = lower.indexOf(needle, at + needle.length);
    }
    const msgStart = packed.flat.lastIndexOf(SEARCH_TEXT_SEP, lastAt) + 1;
    let msgEnd = packed.flat.indexOf(SEARCH_TEXT_SEP, lastAt);
    if (msgEnd < 0) msgEnd = packed.flat.length;
    const firstInMsg = lower.indexOf(needle, msgStart);
    let msgIdx = 0;
    let sepPos = packed.flat.indexOf(SEARCH_TEXT_SEP);
    while (sepPos >= 0 && sepPos < msgStart) {
      msgIdx++;
      sepPos = packed.flat.indexOf(SEARCH_TEXT_SEP, sepPos + 1);
    }
    const { role, agent } = decodePackedMeta(packed.meta[msgIdx] || 'u');
    const msgText = packed.flat.slice(msgStart, msgEnd);
    return {
      role,
      agent,
      snippet: buildPackedSnippet(msgText, firstInMsg - msgStart, needle.length),
      matchCount,
    };
  }
  const texts = packed.flat.split(SEARCH_TEXT_SEP);
  const unpacked = texts.map((text, idx) => ({ ...decodePackedMeta(packed.meta[idx] || 'u'), text }));
  return matchMessages(unpacked, needle);
}

/** Exact JSON closing-bracket finder starting just after `[` (respects strings and escapes). */
function findJsonArrayEnd(buf: Buffer, start: number): number {
  let depth = 1;
  let inStr = false;
  for (let i = start; i < buf.length; i++) {
    const b = buf[i];
    if (inStr) {
      if (b === 0x5c /* '\\' */) { i++; continue; }
      if (b === 0x22 /* '"' */) inStr = false;
    } else if (b === 0x22 /* '"' */) {
      inStr = true;
    } else if (b === 0x5b /* '[' */) {
      depth++;
    } else if (b === 0x5d /* ']' */) {
      if (--depth === 0) return i;
    }
  }
  return -1;
}

class ChatStore {
  dir: string;
  trashDir: string;
  recovery: ChatRecovery | undefined;
  checkpoints: Map<string, PendingCheckpoint>;
  writes: Map<string, ChatWrite>;
  stamps: Map<string, string>;
  seen: Map<string, string>;
  shown: Map<string, string>;
  paths: Map<string, string>;
  heads: Map<string, SettledHead>;
  writeCost: Map<string, number>;
  outputs: ToolOutputStoreLike;
  summaries: Map<string, CachedSummary>;
  searchCache: Map<string, CachedSearchMessages>;
  searchTexts: Map<string, CachedPackedSearch>;
  searchTextFile: string;
  searchTextsLoaded: boolean;
  searchTextsDirty: boolean;
  searchIndex: ChatSearchIndexLike;
  scheduleStates: Map<string, ScheduleStateRecord>;
  transcripts: Map<string, string>;
  indexFile: string;
  indexLoaded: boolean;
  indexDirty: boolean;
  indexTimer: ReturnType<typeof setTimeout> | null;

  constructor(sessionDir: string, recovery?: ChatRecovery) {
    this.dir = path.join(sessionDir, 'chats');
    this.trashDir = path.join(this.dir, 'trash');
    this.recovery = recovery;
    this.checkpoints = new Map();
    this.writes = new Map();
    this.stamps = new Map();
    this.seen = new Map(); // chat id -> the file as this process last read or wrote it
    this.shown = new Map(); // the same for the copy an open chat works on, only for open chats: see changedOutside()
    this.paths = new Map();
    this.heads = new Map();
    this.writeCost = new Map();
    this.outputs = new ToolOutputStore(this.dir);
    this.summaries = new Map(); // metadata only; never retain full transcripts or tool output
    this.searchCache = new Map();
    this.searchTexts = new Map();
    this.searchTextFile = path.join(sessionDir, 'chat-search-texts.json');
    this.searchTextsLoaded = false;
    this.searchTextsDirty = false;
    this.searchIndex = new ChatSearchIndex(path.join(sessionDir, 'chat-search-index.json'));
    this.scheduleStates = new Map();
    this.transcripts = new Map();
    this.indexFile = path.join(sessionDir, 'chat-summaries.json');
    this.indexLoaded = false;
    this.indexDirty = false;
    this.indexTimer = null;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  loadIndex(): void {
    if (this.indexLoaded) return;
    this.indexLoaded = true;
    try {
      const index = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (index?.v !== SUMMARY_SCHEMA || !index.entries || typeof index.entries !== 'object') return;
      for (const [name, entry] of Object.entries(index.entries as Record<string, any>)) {
        if (entry && typeof entry.stamp === 'string' && typeof entry.summary?.id === 'string' && Array.isArray(entry.files) && Array.isArray(entry.summary.models)) this.summaries.set(path.join(this.dir, name), entry as CachedSummary);
      }
    } catch {   }
  }

  scheduleIndex(): void {
    if (!this.indexDirty || this.indexTimer) return;
    this.indexTimer = setTimeout(() => { this.indexTimer = null; void this.writeIndex(); }, INDEX_WRITE_DELAY_MS);
    this.indexTimer.unref?.();
  }

  writeIndexSync(): void {
    if (this.indexTimer) {
      clearTimeout(this.indexTimer);
      this.indexTimer = null;
    }
    this.indexDirty = false;
    const entries: Record<string, CachedSummary> = {};
    for (const [file, cached] of this.summaries) entries[path.basename(file)] = cached;
    const temporary = `${this.indexFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ v: SUMMARY_SCHEMA, entries }), 'utf8');
      fs.renameSync(temporary, this.indexFile);
    } catch (error) {
      this.indexDirty = true;
      try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch {   }
      require('./log.ts').error('chat store', 'Could not write the chat summary index:', error);
    }
  }

  async writeIndex(): Promise<void> {
    this.indexDirty = false;
    const entries: Record<string, CachedSummary> = {};
    for (const [file, cached] of this.summaries) entries[path.basename(file)] = cached;
    const temporary = `${this.indexFile}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temporary, JSON.stringify({ v: SUMMARY_SCHEMA, entries }), 'utf8');
      await fs.promises.rename(temporary, this.indexFile);
    } catch (error) {
      this.indexDirty = true;
      await fs.promises.unlink(temporary).catch(() => {});
      require('./log.ts').error('chat store', 'Could not write the chat summary index:', error);
    }
  }

  loadSearchTexts(): void {
    if (this.searchTextsLoaded) return;
    this.searchTextsLoaded = true;
    try {
      const raw = JSON.parse(fs.readFileSync(this.searchTextFile, 'utf8'));
      if (raw?.v !== SEARCH_TEXT_SCHEMA || !raw.entries || typeof raw.entries !== 'object') return;
      for (const [name, entry] of Object.entries(raw.entries as Record<string, unknown>)) {
        if (Array.isArray(entry) && entry.length === 4 && typeof entry[0] === 'string' && typeof entry[1] === 'string' && typeof entry[2] === 'string' && Array.isArray(entry[3])) {
          this.searchTexts.set(path.join(this.dir, name), { stamp: entry[0], id: entry[1], flat: entry[2], meta: entry[3] as string[] });
        }
      }
    } catch {   }
  }

  writeSearchTextsSync(): void {
    if (!this.searchTextsDirty) return;
    this.searchTextsDirty = false;
    const entries: Record<string, [string, string, string, string[]]> = {};
    for (const [file, cached] of this.searchTexts) {
      entries[path.basename(file)] = [cached.stamp, cached.id, cached.flat, cached.meta];
    }
    const temporary = `${this.searchTextFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify({ v: SEARCH_TEXT_SCHEMA, entries }), 'utf8');
      fs.renameSync(temporary, this.searchTextFile);
    } catch {
      this.searchTextsDirty = true;
      try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch {   }
    }
  }

  setPackedSearchText(
    file: string,
    stamp: string,
    id: string,
    messages: ChatMessage[] | Array<{ role?: string; compact?: boolean; agent?: string | null; text?: unknown }>,
  ): CachedPackedSearch | null {
    const packed = packSearchableMessages(messages);
    if (!packed) {
      if (this.searchTexts.delete(file)) this.searchTextsDirty = true;
      return null;
    }
    if (!this.searchTexts.has(file) && this.searchTexts.size >= SEARCH_TEXT_MAX_ENTRIES) {
      const oldest = this.searchTexts.keys().next().value;
      if (oldest) this.searchTexts.delete(oldest);
    }
    const entry: CachedPackedSearch = { stamp, id, flat: packed.flat, meta: packed.meta };
    this.searchTexts.set(file, entry);
    this.searchTextsDirty = true;
    return entry;
  }

  transcriptFile(id: string): string { return path.join(this.dir, 'transcripts', `${safeId(id)}.md`); }

  /**
   * Writes (when it changed) and indexes the chat's transcript for a briefing: `{ file, locate, turnOf }`,
   * or null when it cannot be written, so a briefing never points at a file that is not there.
   */
  transcript(chat: Chat): { file: string; locate: unknown; turnOf: unknown } | null {
    try {
      const model = renderTranscript(chat);
      const file = this.transcriptFile(chat.id);
      const hash = crypto.createHash('sha256').update(model.text).digest('hex');
      if (this.transcripts.get(chat.id) !== hash || !fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeTranscript(file, model.text);
        this.transcripts.set(chat.id, hash);
      }
      return { file, locate: model.locate, turnOf: model.turnOf };
    } catch (error) {
      require('./log.ts').error('chat store', 'Could not write chat transcript:', error);
      return null;
    }
  }

  create(): Chat {
    const now = stamp();
    return { id: crypto.randomUUID(), createdAt: now, updatedAt: now, messages: [] };
  }

  fileFor(id: string): string {
    const clean = safeId(id);
    if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir, { recursive: true });
    const names = fs.readdirSync(this.dir);
    const match = this.recovery?.list().find(name => name.endsWith(`_${clean}.json`)) || names.find((name) => name.endsWith(`_${clean}.json`)) || names.find((name) => name.endsWith(`_${clean}.json.bak`))?.slice(0, -4);
    return match ? path.join(this.dir, match) : path.join(this.dir, `${Date.now()}_${clean}.json`);
  }

  seedRecovery(): void {
    if (!this.recovery) return;
    for (const name of fs.readdirSync(this.dir).filter(name => /\.json(?:\.bak)?$/.test(name)).sort().reverse()) {
      const file = path.join(this.dir, name);
      if (name.endsWith('.bak') && fs.existsSync(file.slice(0, -4))) continue;
      this.recovery.enqueue(file, validateChat(file), { seed: true });
    }
  }

  readSnapshot(file: string): Chat | null {
    if (this.recovery?.deleted(file)) return null;
    try { return readChat(file, this.recovery); } catch {
      if (this.recovery) {
        try {
          const restored = this.recovery.restore(file, validateChat(file));
          if (restored) {
            require('./log.ts').info('chat recovery', 'Restored chat snapshot', path.basename(file));
            return restored;
          }
        } catch (error) {
          if (codeOf(error) !== 'ENOENT') require('./log.ts').error('chat recovery', 'Could not restore chat:', error);
        }
      }
      try { return readChat(file + '.bak', this.recovery); } catch { return null; }
    }
  }

  async readSnapshotAsync(file: string): Promise<{ chat: Chat; recovered: boolean } | null> {
    if (this.recovery?.deleted(file)) return null;
    try { return { chat: await readChatAsync(file, this.recovery), recovered: false }; } catch {
      if (this.recovery) {
        try {
          const restored = this.recovery.restore(file, validateChat(file));
          if (restored) {
            require('./log.ts').info('chat recovery', 'Restored chat snapshot', path.basename(file));
            return { chat: restored, recovered: true };
          }
        } catch (error) {
          if (codeOf(error) !== 'ENOENT') require('./log.ts').error('chat recovery', 'Could not restore chat:', error);
        }
      }
      try { return { chat: await readChatAsync(file + '.bak', this.recovery), recovered: true }; } catch { return null; }
    }
  }

  save(chat: Chat, { settled = 0 }: { settled?: number } = {}): Chat {
    const clean: Chat = { ...chat, id: safeId(chat.id), updatedAt: stamp(), messages: Array.isArray(chat.messages) ? chat.messages : [] };
    const file = this.cachedFile(clean.id);
    const trusted = this.stamps.get(file) || null;
    const payload = settled > 0 ? this.serialise(clean, settled) : this.outputs.encode(clean);
    writeChat(file, payload, this.recovery, { trusted });
    this.paths.set(clean.id, file);
    const nextStamp = snapshotStamp(file);
    if (ownedByAnotherHost(clean)) this.stamps.delete(file);
    else this.stamps.set(file, nextStamp);
    this.noteWritten(clean.id, file);
    this.recovery?.enqueue(file, validateChat(file), { chat: clean });
    this.cancelCheckpoint(chat.id, { keepHead: settled > 0 });
    this.outputs.release(clean);
    this.cacheSummary(file, clean, nextStamp);
    return clean;
  }

  // Throttle rather than debounce: a continuous response is saved every 250 ms (longer when a write of a very long chat
  // takes longer than that, so saving never becomes the thing the host spends its time on).
  // `settled`: how many leading messages cannot change while this turn runs. Their serialised form is kept between
  // checkpoints, so a long chat is not stringified again for every few words of the reply. Whatever edits one of those messages
  // in place must save() the chat (which drops the kept form) rather than checkpoint it. `delay` brings a checkpoint
  // forward (tool boundaries), never beyond the throttle.
  checkpoint(chat: Chat, { settled = 0, delay = CHECKPOINT_MS, skipRecovery = false }: { settled?: number; delay?: number; skipRecovery?: boolean } = {}): void {
    const wait = delay === 0 ? 0 : Math.max(delay, this.writeCost.get(chat.id) || 0); // delay 0 (a new session id) is never held back by the cost of earlier writes
    const pending = this.checkpoints.get(chat.id);
    if (pending) {
      pending.chat = chat; pending.settled = settled;
      if (!skipRecovery) pending.skipRecovery = false;
      if (!(wait < pending.due - Date.now())) return;
      if (pending.timer) clearTimeout(pending.timer);
    }
    const entry: PendingCheckpoint = pending || { chat, settled, due: 0, timer: null, skipRecovery };
    entry.due = Date.now() + wait;
    entry.timer = setTimeout(() => this.runCheckpoint(entry), wait);
    entry.timer.unref?.();
    this.checkpoints.set(chat.id, entry);
  }

  runCheckpoint(entry: PendingCheckpoint): void {
    const id = entry.chat.id;
    if (this.checkpoints.get(id) !== entry) return;
    const { chat: latest, settled, skipRecovery = false } = entry;
    this.checkpoints.delete(id);
    const write: ChatWrite = { chat: latest, settled };
    const previous = this.writes.get(id);
    this.writes.set(id, write);
    write.promise = (async () => {
      if (previous) await previous.promise;
      if (this.writes.get(id) !== write) return;
      const started = Date.now();
      const clean: Chat = { ...latest, updatedAt: stamp() };
      const file = this.cachedFile(id);
      const trusted = this.stamps.get(file) || null;
      const text = this.serialise(clean, settled);
      const payloadBytes = payloadByteLength(text);
      const backupEveryMs = payloadBytes >= LARGE_CHECKPOINT_BYTES ? LARGE_BACKUP_EVERY_MS : BACKUP_EVERY_MS;
      if (await writeChatAsync(file, text, () => this.writes.get(id) === write && !this.outdated(latest), { trusted, recovery: this.recovery, backupEveryMs })) {
        const nextStamp = snapshotStamp(file);
        if (ownedByAnotherHost(clean)) this.stamps.delete(file);
        else this.stamps.set(file, nextStamp);
        this.noteWritten(id, file);
        if (!skipRecovery) this.recovery?.enqueue(file, validateChat(file), { checkpoint: true, chat: clean });
        this.outputs.release(clean);
        // Streaming checkpoints skip full search-index re-tokenization; final save() at turn completion updates it.
        this.cacheSummary(file, clean, nextStamp, { indexSearch: false });
        this.writeCost.set(id, checkpointWriteCost(Date.now() - started, payloadBytes));
      }
    })().catch(error => {
      require('./log.ts').error('chat store', 'Could not checkpoint chat:', error);
      write.error = error;
    }).finally(() => { if (!write.error && this.writes.get(id) === write) this.writes.delete(id); });
  }

  /** Resolves when no background write of this chat is pending (a failed one stays pending for flush() to retry). */
  async written(id: string): Promise<void> {
    for (;;) {
      const pending = this.checkpoints.get(id);
      if (pending) { if (pending.timer) clearTimeout(pending.timer); this.runCheckpoint(pending); }
      const write = this.writes.get(id);
      if (!write || write.error) return;
      await write.promise;
    }
  }

  /** A late update to a completed message invalidates the cached serialized prefix. */
  invalidateSettled(id: string): void { this.heads.delete(id); }

  serialise(chat: Chat, settled: number): string | Buffer[] {
    const messages = chat.messages || [];
    if (!(settled > 0 && settled <= messages.length)) { this.heads.delete(chat.id); return JSON.stringify(this.outputs.encode(chat)); }
    let head = this.heads.get(chat.id);
    if (!head || head.count !== settled || head.first !== messages[0] || head.last !== messages[settled - 1] || Date.now() - head.at > HEAD_MAX_AGE_MS) {
      const encoded = this.outputs.encode({ ...chat, messages: messages.slice(0, settled) }).messages;
      const bytes = Buffer.from(encoded.map(message => JSON.stringify(message)).join(','), 'utf8');
      head = { count: settled, first: messages[0], last: messages[settled - 1], at: Date.now(), bytes };
      this.heads.delete(chat.id);
      if (bytes.length <= HEAD_MAX_BYTES) {
        this.heads.set(chat.id, head);
        this.pruneHeads();
      }
    } else {
      this.heads.delete(chat.id);
      this.heads.set(chat.id, head);
    }
    const tail = this.outputs.encode({ ...chat, messages: messages.slice(settled) });
    const shell = JSON.stringify({ ...tail, messages: MESSAGES_TOKEN });
    const at = shell.indexOf(`"${MESSAGES_TOKEN}"`);
    if (at < 0) return JSON.stringify(this.outputs.encode(chat));
    const rest = tail.messages.map(message => JSON.stringify(message)).join(',');
    return [
      Buffer.from(`${shell.slice(0, at)}[`, 'utf8'),
      head.bytes,
      Buffer.from(`${head.bytes.length && rest ? ',' : ''}${rest}]${shell.slice(at + MESSAGES_TOKEN.length + 2)}`, 'utf8'),
    ];
  }

  cachedFile(id: string): string {
    const known = this.paths.get(id);
    if (known && fs.existsSync(known)) return known;
    const file = this.fileFor(id);
    this.paths.set(id, file);
    return file;
  }

  /** File stamp (primary + .bak) and primary byte size for freshness/budget checks without reading the file. */
  fileMeta(id: string): { file: string; stamp: string; bytes: number } {
    const file = this.cachedFile(id);
    let primary = '-';
    let bytes = 0;
    try {
      const stat = fs.statSync(file);
      bytes = stat.size;
      primary = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
    let backup = '-';
    try {
      const stat = fs.statSync(`${file}.bak`);
      backup = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
    }
    return { file, stamp: `${primary}|${backup}`, bytes };
  }

  pruneHeads(): void {
    let total = 0;
    for (const entry of this.heads.values()) total += entry.bytes.length;
    while (this.heads.size > HEAD_MAX_ENTRIES || (total > HEAD_MAX_BYTES && this.heads.size > 1)) {
      const oldest = this.heads.keys().next().value;
      if (oldest === undefined) break;
      total -= this.heads.get(oldest)?.bytes.length || 0;
      this.heads.delete(oldest);
    }
  }

  /**
   * Releases regenerable in-memory buffers (settled heads, search text cache and tool-output cache) under memory pressure.
   * `scheduleStates` (~200 B/chat) is intentionally retained because dropping it forces the watchdog to re-parse multi-MB chats.
   */
  trimMemory({ critical = true }: { critical?: boolean } = {}): void {
    if (critical) this.heads.clear();
    this.searchCache.clear();
    this.searchTexts.clear();
    this.searchTextsLoaded = false;
    this.searchTextsDirty = false;
    this.searchIndex.clear();
    this.outputs.clearCache();
  }

  noteScheduleState(chat: Chat): void {
    if (!chat?.id) return;
    const file = this.cachedFile(chat.id);
    this.scheduleStates.set(chat.id, { stamp: snapshotStamp(file), ...extractScheduleState(chat) });
  }

  /**
   * Lightweight scheduler gate state (paused/in-progress/question hold and queue order), cached by file stamp so
   * periodic watchdog ticks never re-read and JSON.parse multi-MB idle chats from disk.
   */
  scheduleState(id: string): ScheduleStateRecord {
    if (!id) return { held: true, projectId: null, worktree: null, turnQueue: {} };
    const file = this.cachedFile(id);
    const stampVal = snapshotStamp(file);
    const cached = this.scheduleStates.get(id);
    if (cached && cached.stamp === stampVal) return cached;
    const chat = this.load(id);
    const state: ScheduleStateRecord = { stamp: snapshotStamp(file), ...extractScheduleState(chat) };
    this.scheduleStates.set(id, state);
    return state;
  }

  cancelCheckpoint(id: string, { keepHead = false }: { keepHead?: boolean } = {}): void {
    const timer = this.checkpoints.get(id)?.timer;
    if (timer) clearTimeout(timer);
    this.checkpoints.delete(id);
    this.writes.delete(id);
    if (!keepHead) this.heads.delete(id);
    this.writeCost.delete(id);
  }

  flush(id: string | null = null): void {
    const dirty = new Map<string, { chat: Chat; settled: number }>([...this.writes.values(), ...this.checkpoints.values()].map(({ chat, settled = 0 }) => [chat.id, { chat, settled }]));
    for (const { chat, settled } of dirty.values()) {
      if (id !== null && chat.id !== id) continue;
      if (this.outdated(chat)) this.cancelCheckpoint(chat.id);
      else this.save(chat, { settled });
    }
  }

  cacheSummary(file: string, chat: Chat, stampVal: string = snapshotStamp(file), { indexSearch = true }: { indexSearch?: boolean } = {}): CachedSummary {
    const messages = chat.messages || [];
    const title = chat.title || deriveFallbackTitle(messages);
    // Single pass over `messages` instead of 7 separate scans/array allocations per checkpoint.
    const modelSet = new Set<string>();
    const fileSet = new Set<string>();
    let latestAgent: string | null = null;
    let messageCount = 0;
    let anyInProgress = false;
    let assistantInProgress = false;
    let newestAt = '';
    let lastTextMsg: ChatMessage | null = null;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const role = m.role;
      if (m.inProgress) {
        anyInProgress = true;
        if (role === 'assistant' && m.inProgress === true) assistantInProgress = true;
      }
      if (role !== 'thought' && m.agent && providers.has(m.agent)) modelSet.add(m.agent);
      if (role === 'user' || role === 'assistant') {
        messageCount++;
        if (typeof m.at === 'string' && m.at > newestAt) newestAt = m.at;
        if (typeof m.text === 'string' && m.text.trim()) lastTextMsg = m;
        if (role === 'assistant' && !m.compact && m.agent && providers.has(m.agent)) latestAgent = m.agent;
      } else if (role === 'tool' && typeof m.event?.file === 'string') {
        const f = String(m.event.file);
        fileSet.delete(f);
        fileSet.add(f);
      }
    }
    const lastMessage = lastTextMsg ? {
      role: lastTextMsg.role as 'user' | 'assistant',
      agent: lastTextMsg.agent || null,
      modelLabel: lastTextMsg.modelLabel || null,
      text: String(lastTextMsg.text).trim().slice(0, 400),
      at: lastTextMsg.at || null,
    } : null;
    const updatedAt = anyInProgress ? chat.updatedAt : (newestAt && newestAt < String(chat.updatedAt) ? newestAt : chat.updatedAt);
    const summary: ChatSummary = {
      id: chat.id, projectId: chat.projectId || null, title, customTitle: Boolean(chat.customTitle),
      lastMessage, createdAt: chat.createdAt, updatedAt,
      lastRunAt: chat.lastRunAt, telegramTopicId: chat.telegramTopicId, telegramChatId: chat.telegramChatId,
      preview: title,
      models: [...modelSet],
      latestAgent,
      workContext: readStored(chat.workContext),
      messageCount,
      hasTypedMessage: Boolean(chat.textEntered || chat.draft?.length || chat.draftAttachments?.length),
      empty: messages.length === 0 && !chat.turnQueue?.turns?.length,
      recoveryPending: assistantInProgress
        || chat.turnQueue?.turns?.some(turn => turn.restartRecovery === true) || false,
      ...(chat.forkedFrom ? { forkedFrom: chat.forkedFrom } : {}),
      ...(chat.mergedInto ? { mergedInto: chat.mergedInto } : {}),
      ...(chat.mergedAt ? { mergedAt: chat.mergedAt } : {}),
      ...(Number.isInteger(chat.forkedAtIndex) ? { forkedAtIndex: chat.forkedAtIndex } : {}),
      ...(chat.forkedAtCommit ? { forkedAtCommit: chat.forkedAtCommit } : {}),
      ...(chat.gitBranch ? { gitBranch: chat.gitBranch } : {}),
      ...(chat.gitCommit ? { gitCommit: chat.gitCommit } : {}),
      ...(chat.worktree?.branch ? { worktreeBranch: chat.worktree.branch } : {}),
      ...(chat.worktree?.path ? { worktreePath: chat.worktree.path } : {}),
      ...(chat.place ? { elsewhere: true } : {}),
    };
    const files = [...fileSet].reverse();
    const cached: CachedSummary = { stamp: stampVal, summary, files };
    this.summaries.set(file, cached);
    this.scheduleStates.set(chat.id, { stamp: stampVal, ...extractScheduleState(chat) });
    this.searchCache.delete(file);
    this.searchTexts.delete(file);
    if (indexSearch) this.searchIndex.upsert(file, { stamp: stampVal, id: chat.id, messages: chat.messages });
    this.indexDirty = true;
    return cached;
  }

  list(projectOf: ((file: string) => string | null | undefined) | null = null): Array<ChatSummary & { touchedProjectIds: Array<string | null | undefined> }> {
    this.loadIndex();
    let rawEntries: string[];
    try {
      rawEntries = fs.readdirSync(this.dir);
    } catch (error) {
      if (codeOf(error) !== 'ENOENT') throw error;
      fs.mkdirSync(this.dir, { recursive: true });
      rawEntries = [];
    }
    const dirEntries = new Set(rawEntries);
    const nameSet = new Set<string>();
    for (let i = 0; i < rawEntries.length; i++) {
      const name = rawEntries[i];
      if (name.endsWith('.json')) nameSet.add(name);
      else if (name.endsWith('.json.bak')) nameSet.add(name.slice(0, -4));
    }
    if (this.recovery) {
      for (const name of this.recovery.list()) nameSet.add(name);
    }
    const present = new Set<string>();
    let rebuilt = 0;
    const listed: Array<ChatSummary & { touchedProjectIds: Array<string | null | undefined> }> = [];
    for (const name of nameSet) {
      const file = path.join(this.dir, name);
      present.add(file);
      try {
        if (this.recovery?.deleted(file)) continue;
        const stampVal = snapshotStamp(file, dirEntries);
        let cached = this.summaries.get(file);
        if (!cached || cached.stamp !== stampVal) {
          const chat = this.readSnapshot(file);
          if (!chat) continue;
          // Recovery may have recreated a missing primary file; re-stat only when primary wasn't present on disk.
          const finalStamp = dirEntries.has(name) ? stampVal : snapshotStamp(file);
          cached = this.cacheSummary(file, chat, finalStamp, { indexSearch: false });
          rebuilt++;
        }
        const { summary, files } = cached;
        this.paths.set(summary.id, file);
        listed.push({
          ...summary,
          lastMessage: summary.lastMessage && { ...summary.lastMessage },
          models: [...summary.models],
          workContext: summary.workContext && { ...summary.workContext },
          touchedProjectIds: projectOf ? [...new Set(files.map(projectOf).filter(Boolean))] : [],
        });
      } catch {   }
    }
    for (const file of this.summaries.keys()) {
      if (!present.has(file)) {
        this.summaries.delete(file);
        this.indexDirty = true;
      }
    }
    listed.sort((a, b) => {
      const sa = String(a.updatedAt);
      const sb = String(b.updatedAt);
      return sb < sa ? -1 : sb > sa ? 1 : 0;
    });
    if (rebuilt > 0) this.writeIndexSync();
    else this.scheduleIndex();
    return listed;
  }

  /**
   * Fast existence check for whether at least one non-deleted chat snapshot exists on disk or in recovery.
   * Uses `readdirSync` only — zero file reads or JSON parses (<0.2 ms).
   */
  hasAnyChats(): boolean {
    if (fs.existsSync(this.dir)) {
      try {
        for (const name of fs.readdirSync(this.dir)) {
          if (!/\.json(?:\.bak)?$/.test(name)) continue;
          const clean = name.replace(/\.bak$/, '');
          if (!this.recovery?.deleted(path.join(this.dir, clean))) return true;
        }
      } catch {   }
    }
    if (this.recovery && typeof this.recovery.list === 'function') {
      for (const name of this.recovery.list() || []) {
        if (!this.recovery.deleted?.(path.join(this.dir, name))) return true;
      }
    }
    return false;
  }

  /**
   * True only when `this.recovery` holds a non-deleted snapshot whose file is missing from `this.dir`
   * (recovery-only). Normal mirrored backups of live chats do NOT return true, so Rust `clankerd` RPCs
   * remain active in production.
   */
  hasRecoveryOnlySnapshots(): boolean {
    if (!this.recovery || typeof this.recovery.list !== 'function') return false;
    const recovered = this.recovery.list();
    if (!Array.isArray(recovered) || recovered.length === 0) return false;
    let liveNames: Set<string>;
    try {
      liveNames = fs.existsSync(this.dir)
        ? new Set(fs.readdirSync(this.dir).filter((name) => /\.json(?:\.bak)?$/.test(name)).map((name) => name.replace(/\.bak$/, '')))
        : new Set();
    } catch {
      return true;
    }
    for (const name of recovered) {
      if (liveNames.has(name)) continue;
      if (this.recovery.deleted?.(path.join(this.dir, name))) continue;
      return true;
    }
    return false;
  }

  /**
   * Searches every saved chat's user prompts and AI replies ONLY (never tool calls/outputs or thoughts) for `query`.
   * Delegates to Rust `clankerd` (`clanker/search.messages`) when a daemon is connected and no recovery-only snapshots
   * are pending, falling back cleanly to the local inverted index.
   * Returns a map from chat id to `{ role, agent, snippet, matchCount }`.
   */
  async searchMessages(
    query: string,
    { liveChats = null, signal = null, daemonClient = null }: {
      liveChats?: Map<string, Chat> | null;
      signal?: AbortSignal | null;
      daemonClient?: { supportsService?: (name: string, min?: number) => boolean; searchMessages?: (params: unknown) => Promise<unknown> } | null;
    } = {},
  ): Promise<Map<string, SearchHit>> {
    const results = new Map<string, SearchHit>();
    const needle = normalize(query).trim();
    if (!needle) return results;
    const svc = daemonClient || (() => {
      try { return require('./clankerd-client.ts').getActiveServiceClient('search', 1); } catch { return null; }
    })();
    if (svc && typeof svc.searchMessages === 'function' && !this.hasRecoveryOnlySnapshots()) {
      try {
        const livePayload: Array<{ id: string; messages: Array<{ role: string; agent: string | null; compact: boolean; text: string }> }> = [];
        if (liveChats) {
          for (const [id, chat] of liveChats) {
            livePayload.push({
              id: String(id),
              messages: (Array.isArray(chat?.messages) ? chat.messages : [])
                .filter((m) => m && !m.compact && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
                .map((m) => ({ role: String(m.role), agent: typeof m.agent === 'string' ? m.agent : null, compact: false, text: String(m.text) })),
            });
          }
        }
        const rpcRes = (await svc.searchMessages({
          query: needle,
          sessionDir: fs.existsSync(this.dir) ? path.resolve(this.dir) : null,
          liveChats: livePayload,
        })) as { matches?: Record<string, SearchHit> } | null;
        if (signal?.aborted) return results;
        if (rpcRes && rpcRes.matches && typeof rpcRes.matches === 'object') {
          for (const [id, hit] of Object.entries(rpcRes.matches)) {
            if (hit && (hit.role === 'user' || hit.role === 'assistant')) results.set(id, hit);
          }
          return results;
        }
        throw new Error('no usable answer');
      } catch (error) { require('./log.ts').fallback('search', 'The Rust search failed; the JavaScript one ran instead', error); }
    }
    const checkedIds = new Set<string>();
    if (liveChats) {
      for (const [id, chat] of liveChats) {
        if (signal?.aborted) return results;
        checkedIds.add(id);
        const hit = matchMessages(chat?.messages || [], needle);
        if (hit) results.set(id, hit);
      }
    }
    let rawEntries: string[];
    try {
      rawEntries = fs.readdirSync(this.dir);
    } catch {
      return results;
    }
    this.searchIndex.load();
    this.loadSearchTexts();
    const dirEntries = new Set(rawEntries);
    const nameSet = new Set<string>();
    for (let i = 0; i < rawEntries.length; i++) {
      const name = rawEntries[i];
      if (name.endsWith('.json')) nameSet.add(name);
      else if (name.endsWith('.json.bak')) nameSet.add(name.slice(0, -4));
    }
    if (this.recovery) {
      for (const name of this.recovery.list()) nameSet.add(name);
    }
    const present = new Set<string>();
    const fileStamps = new Map<string, string>();
    const staleFiles: string[] = [];
    for (const name of nameSet) {
      const file = path.join(this.dir, name);
      present.add(file);
      if (this.recovery?.deleted(file)) continue;
      const stampVal = snapshotStamp(file, dirEntries);
      if (!stampVal) continue;
      fileStamps.set(file, stampVal);
      const indexedId = this.searchIndex.idFor(file);
      if (indexedId && checkedIds.has(indexedId)) continue;
      if (!this.searchIndex.isFresh(file, stampVal)) staleFiles.push(file);
    }
    for (const file of this.searchCache.keys()) if (!present.has(file)) this.searchCache.delete(file);
    for (const file of this.searchTexts.keys()) if (!present.has(file)) { this.searchTexts.delete(file); this.searchTextsDirty = true; }
    this.searchIndex.prune(present);

    const BATCH = 16;
    let reindexed = 0;
    for (let i = 0; i < staleFiles.length; i += BATCH) {
      if (signal?.aborted) return results;
      await Promise.all(staleFiles.slice(i, i + BATCH).map(async (file) => {
        if (signal?.aborted) return;
        try {
          const loaded = await this.readSnapshotAsync(file);
          if (!loaded?.chat || signal?.aborted) return;
          const stampVal = loaded.recovered ? snapshotStamp(file) : (fileStamps.get(file) || snapshotStamp(file, dirEntries));
          fileStamps.set(file, stampVal);
          const slim = extractSearchableMessages(loaded.chat.messages || []);
          this.searchIndex.upsert(file, { stamp: stampVal, id: loaded.chat.id, messages: slim });
          this.setPackedSearchText(file, stampVal, loaded.chat.id, slim);
          if (this.searchCache.size >= 600) {
            const oldest = this.searchCache.keys().next().value;
            if (oldest) this.searchCache.delete(oldest);
          }
          this.searchCache.set(file, { stamp: stampVal, id: loaded.chat.id, messages: slim });
          reindexed++;
        } catch {   }
      }));
    }
    if (signal?.aborted) return results;

    const candidates = this.searchIndex.candidateFiles(needle);
    const targetFiles = candidates
      ? [...candidates].filter((f) => present.has(f) && !this.recovery?.deleted(f))
      : [...present].filter((f) => !this.recovery?.deleted(f));

    const uncachedFiles: string[] = [];
    for (let i = 0; i < targetFiles.length; i++) {
      if (signal?.aborted) return results;
      const file = targetFiles[i];
      const indexedId = this.searchIndex.idFor(file);
      if (indexedId && checkedIds.has(indexedId)) continue;
      const stampVal = fileStamps.get(file) || snapshotStamp(file, dirEntries);
      const packed = this.searchTexts.get(file);
      if (packed && packed.stamp === stampVal) {
        if (checkedIds.has(packed.id)) continue;
        const hit = matchPackedMessages(packed, needle);
        if (hit) results.set(packed.id, hit);
        continue;
      }
      const entry = this.searchCache.get(file);
      if (entry && entry.stamp === stampVal) {
        if (checkedIds.has(entry.id)) continue;
        const hit = matchMessages(entry.messages, needle);
        if (hit) results.set(entry.id, hit);
        continue;
      }
      uncachedFiles.push(file);
    }

    for (let i = 0; i < uncachedFiles.length; i += BATCH) {
      if (signal?.aborted) return results;
      await Promise.all(uncachedFiles.slice(i, i + BATCH).map(async (file) => {
        if (signal?.aborted) return;
        try {
          const stampVal = fileStamps.get(file) || snapshotStamp(file, dirEntries);
          const loaded = await this.readSnapshotAsync(file);
          if (!loaded?.chat || signal?.aborted) return;
          const finalStamp = loaded.recovered ? snapshotStamp(file) : stampVal;
          const slim = extractSearchableMessages(loaded.chat.messages || []);
          const nextPacked = this.setPackedSearchText(file, finalStamp, loaded.chat.id, slim);
          const entry: CachedSearchMessages = { stamp: finalStamp, id: loaded.chat.id, messages: slim };
          if (this.searchCache.size >= 600) {
            const oldest = this.searchCache.keys().next().value;
            if (oldest) this.searchCache.delete(oldest);
          }
          this.searchCache.set(file, entry);
          if (checkedIds.has(entry.id)) return;
          const hit = nextPacked ? matchPackedMessages(nextPacked, needle) : matchMessages(entry.messages, needle);
          if (hit) results.set(entry.id, hit);
        } catch {   }
      }));
    }
    if (reindexed > 0) this.searchIndex.flushSync();
    if (this.searchTextsDirty) this.writeSearchTextsSync();
    return results;
  }

  noteWritten(id: string, file: string): void {
    const now = contentStamp(file);
    this.seen.set(id, now);
    if (this.shown.has(id)) this.shown.set(id, now);
  }

  /** A chat is open here and works on the state last read or written here. */
  noteShown(id: string): void { this.shown.set(id, this.seen.get(id) || '-'); }
  noteClosed(id: string): void { this.shown.delete(id); }

  /** Another window, or the runner that works with the editor closed, has saved this chat since the open copy was read or saved here. */
  changedOutside(id: string): boolean {
    const shown = this.shown.get(id);
    if (!shown || shown === '-') return false; // not open here, or never saved yet
    const now = contentStamp(this.cachedFile(id));
    return now !== '-' && now !== shown;
  }
  /**
   * A background save of an idle chat (a draft, a name) whose file has moved on: it would put the old messages back. It is
   * dropped; the open chat takes the new state and saves the draft on top of that (ChatWindowManager.applyOutside).
   */
  outdated(chat: Chat): boolean {
    return !chat.place && !chat.messages.some((message) => message.inProgress) && this.changedOutside(chat.id);
  }

  load(id: string): Chat | null {
    const file = this.cachedFile(id);
    const before = snapshotStamp(file);
    this.seen.set(id, contentStamp(file));
    try {
      let chat: Chat | null;
      let recovered = false;
      if (this.recovery?.deleted(file)) return null;
      try { chat = readChat(file, this.recovery); } catch {
        chat = this.readSnapshot(file);
        recovered = true;
      }
      if (!chat) return null;
      if (!recovered && before !== '0:0|0:0' && snapshotStamp(file) === before) {
        if (!ownedByAnotherHost(chat)) this.stamps.set(file, before);
        this.scheduleStates.set(id, { stamp: before, ...extractScheduleState(chat) });
      }
      this.recovery?.restoreAssets(chat);
      return this.outputs.decode(chat);
    } catch { return null; }
  }

  async loadAsync(id: string): Promise<Chat | null> {
    const file = this.cachedFile(id);
    const before = snapshotStamp(file);
    const seen = contentStamp(file);
    try {
      const result = await this.readSnapshotAsync(file);
      if (!result?.chat) return null;
      if (!result.recovered && before !== '0:0|0:0' && snapshotStamp(file) === before) {
        if (!ownedByAnotherHost(result.chat)) this.stamps.set(file, before);
        this.scheduleStates.set(id, { stamp: before, ...extractScheduleState(result.chat) });
      }
      if (result.recovered) this.recovery?.restoreAssets(result.chat);
      this.seen.set(id, seen);
      return this.outputs.decode(result.chat);
    } catch { return null; }
  }

  /** Sets a chat's name; an empty name falls back to its first message. */
  rename(id: string, title: unknown): Chat | null {
    const chat = this.load(id);
    if (!chat) return null;
    const name = String(title || '').trim().slice(0, 120);
    if (name) {
      chat.title = name;
      chat.customTitle = true;
    } else {
      delete chat.title;
      delete chat.customTitle;
    }
    const file = this.cachedFile(chat.id);
    writeChat(file, this.outputs.encode(chat), this.recovery);
    this.noteWritten(chat.id, file);
    this.recovery?.enqueue(file, validateChat(file), { chat });
    this.cancelCheckpoint(chat.id);
    this.outputs.release(chat);
    this.cacheSummary(file, chat);
    return chat;
  }

  /** Whether nothing was written here since a file of this size and time. Both 0: whether there is no file. */
  isStill(id: string, file: string, made: { size: number; mtimeMs: number }): boolean {
    if (this.checkpoints.has(id) || this.writes.has(id)) return false;
    // As whole numbers: as a fraction the time can be rounded up to the next millisecond.
    const now = fs.existsSync(file) ? fs.statSync(file, { bigint: true }) : null;
    // It may be there under another name, brought back from Recently Deleted.
    if (!made.size && fs.existsSync(this.fileFor(id))) return false;
    return Number(now?.size || 0) === made.size && Number((now?.mtimeNs || 0n) / 1_000_000n) === made.mtimeMs;
  }

  /**
   * Zero-parse raw-buffer append for large chats when synced messages are purely appended at the end.
   * Avoids JSON.parse + ToolOutputStore.decode/encode + JSON.stringify of 100+ MB chats on the extension host thread.
   */
  async fastAppendWords(
    id: string,
    file: string,
    made: { size: number; mtimeMs: number; baseCount?: number; msgStart?: number; msgEnd?: number; insert?: any[]; title?: any; project?: any; cameFrom?: any },
    mayCommit: () => boolean,
  ): Promise<boolean | null> {
    const inserted = made.insert;
    if (!Array.isArray(inserted) || !inserted.length || !Number.isInteger(made.baseCount)) return null;
    const beforeStamp = snapshotStamp(file);
    let raw: Buffer;
    try {
      raw = await fs.promises.readFile(file);
    } catch { return null; }
    let body = raw;
    if (this.recovery) {
      try {
        const inspected = await this.recovery.inspectAsync(raw);
        if (!inspected.sealed) return null; // unsealed/legacy file: let normal recovery path handle it
        // Strip the trailing `,"_clankerSeal":"<64 hex>"}` in-place (zero-copy) and restore `}`
        const sealLen = 17 + 64 + 2;
        if (raw.length <= sealLen) return null;
        raw[raw.length - sealLen] = 0x7d /* '}' */;
        body = raw.subarray(0, raw.length - sealLen + 1);
      } catch { return null; }
    }
    const needle = Buffer.from('"messages":[');
    let msgStart = -1;
    let msgEnd = -1;
    if (
      Number.isInteger(made.msgStart) &&
      Number.isInteger(made.msgEnd) &&
      (made.msgStart as number) >= needle.length &&
      (made.msgEnd as number) >= (made.msgStart as number) &&
      (made.msgEnd as number) < body.length &&
      body.subarray((made.msgStart as number) - needle.length, made.msgStart as number).equals(needle) &&
      body[made.msgEnd as number] === 0x5d /* ']' */
    ) {
      msgStart = made.msgStart as number;
      msgEnd = made.msgEnd as number;
    } else {
      const headPos = body.subarray(0, Math.min(body.length, 4096)).indexOf(needle);
      if (headPos < 0) return null;
      msgStart = headPos + needle.length;
      msgEnd = findJsonArrayEnd(body, msgStart);
    }
    if (msgStart < 0 || msgEnd < msgStart) return null;
    let shell: any = null;
    try {
      const cand = JSON.parse(Buffer.concat([body.subarray(0, msgStart), Buffer.from(']'), body.subarray(msgEnd + 1)]).toString('utf8'));
      if (cand && cand.id === safeId(id)) shell = cand;
    } catch { return null; }
    if (!shell) return null;
    const existingMsgs = body.subarray(msgStart, msgEnd);
    // Guard: if any existing message is in progress, fall back to full path.
    if (existingMsgs.includes('"inProgress":true') || existingMsgs.includes('"inProgress": true')) return null;
    // Guard: if an existing agent session might need the `answer without preceding user` check, fall back cleanly.
    const baseCount = made.baseCount as number;
    const firstInsertedRole = inserted[0]?.message?.role;
    if (shell.sessions && typeof shell.sessions === 'object') {
      for (const [agent, session] of Object.entries<any>(shell.sessions)) {
        const seen = session?.seen || 0;
        if (seen > baseCount) {
          delete shell.sessions[agent];
        } else if (firstInsertedRole === 'assistant') {
          return null;
        }
      }
    }
    delete shell.externalSource;
    if (made.cameFrom) shell.cameFrom = made.cameFrom;
    const guests = inserted
      .map(({ message }) => message)
      .filter((m) => m?.role === 'user' && m.fromOthers)
      .map((m) => String(m.text || '').trim());
    if (guests.length) shell.othersWrote = [...new Set([...(shell.othersWrote || []), ...guests])].slice(-50);
    if (made.title) {
      if (made.title.title) shell.title = made.title.title; else delete shell.title;
      if (made.title.customTitle) shell.customTitle = true; else delete shell.customTitle;
    }
    if (made.project && !shell.projectId) {
      shell.projectId = made.project.id;
      shell.projectRoot = made.project.root;
    }
    const latestAt = inserted.map(({ message }) => String(message?.at || '')).sort().at(-1) || '';
    if (latestAt > String(shell.updatedAt || '')) shell.updatedAt = latestAt;
    delete shell._clankerSeal;

    const shellText = JSON.stringify({ ...shell, messages: MESSAGES_TOKEN });
    const tokAt = shellText.indexOf(`"${MESSAGES_TOKEN}"`);
    if (tokAt < 0) return null;
    const hasExisting = existingMsgs.some((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
    const appendedText = inserted.map(({ message }) => JSON.stringify(message)).join(',');
    const parts = [
      Buffer.from(`${shellText.slice(0, tokAt)}[`, 'utf8'),
      existingMsgs,
      Buffer.from(`${hasExisting ? ',' : ''}${appendedText}]${shellText.slice(tokAt + MESSAGES_TOKEN.length + 2)}`, 'utf8'),
    ];
    if (!await writeChatAsync(file, parts, mayCommit, { recovery: this.recovery, trusted: beforeStamp })) return false;
    this.paths.set(id, file);
    this.stamps.delete(file);
    this.heads.delete(id);
    const nextStamp = snapshotStamp(file);
    this.scheduleStates.set(id, { stamp: nextStamp, ...extractScheduleState({ ...shell, messages: [] }) });
    // If recovery already has an archive copy for this file, skip re-parsing 100+ MB just to check assets
    // (newly appended remote messages carry no local attachments or tool-output blobs).
    const hasArchive = this.recovery && fs.existsSync(this.recovery.file(file));
    this.recovery?.enqueue(file, validateChat(file), hasArchive ? { chat: { id: shell.id, messages: [] } } : {});
    // Update summary cache incrementally without walking tens of thousands of untouched messages.
    const prevCached = this.summaries.get(file);
    const titleCleared = Boolean(made.title && !made.title.title);
    if (prevCached && prevCached.stamp === beforeStamp && !titleCleared) {
      const prev = prevCached.summary;
      const modelSet = new Set(prev.models || []);
      let latestAgent = prev.latestAgent || null;
      let messageCount = prev.messageCount || 0;
      let lastMessage = prev.lastMessage;
      let newestAt = String(prev.updatedAt || '');
      for (const { message: m } of inserted) {
        if (!m) continue;
        if (m.role !== 'thought' && m.agent && providers.has(m.agent)) modelSet.add(m.agent);
        if (m.role === 'user' || m.role === 'assistant') {
          messageCount++;
          if (typeof m.at === 'string' && m.at > newestAt) newestAt = m.at;
          if (typeof m.text === 'string' && m.text.trim()) {
            lastMessage = {
              role: m.role,
              agent: m.agent || null,
              modelLabel: m.modelLabel || null,
              text: m.text.trim().slice(0, 400),
              at: m.at || null,
            };
          }
          if (m.role === 'assistant' && !m.compact && m.agent && providers.has(m.agent)) latestAgent = m.agent;
        }
      }
      const nextTitle = shell.title || prev.title;
      const updatedSummary: ChatSummary = {
        ...prev,
        projectId: shell.projectId || null,
        title: nextTitle,
        customTitle: Boolean(shell.customTitle),
        preview: nextTitle,
        lastMessage,
        updatedAt: newestAt > String(shell.updatedAt || '') ? newestAt : (shell.updatedAt || prev.updatedAt),
        models: [...modelSet],
        latestAgent,
        messageCount,
        empty: false,
      };
      this.summaries.set(file, { stamp: nextStamp, summary: updatedSummary, files: prevCached.files });
      this.searchCache.delete(file);
      this.searchTexts.delete(file);
      this.indexDirty = true;
      this.scheduleIndex();
    } else {
      this.summaries.delete(file);
      this.searchCache.delete(file);
      this.searchTexts.delete(file);
    }
    return true;
  }

  /**
   * Adds what was said on another computer to a chat, or makes the chat. `made`: size and time of the file it was worked out
   * for (0 when there was none). If something was written here since, or the chat is not `free` when it would be saved, it is
   * refused and has to be worked out again. An open chat notices it as it notices what another window saves.
   */
  async addWords(id: string, made: { size: number; mtimeMs: number; append?: boolean; baseCount?: number; msgStart?: number; msgEnd?: number; insert?: any[]; change?: any[]; title?: any; project?: any; cameFrom?: any; created?: { createdAt?: string; modelId?: string } | null }, add: (chat: Chat) => Chat, free: () => boolean = () => true): Promise<boolean> {
    let file = this.fileFor(id);
    if (!this.isStill(id, file, made)) return false;
    const mayCommit = () => {
      if (!free() || !this.isStill(id, file, made)) return false;
      this.recovery?.undelete(file);
      return true;
    };
    // Zero-parse raw-buffer append for large chats when purely appending at the end of `messages`.
    if (made.size >= 128 * 1024 && made.append && (!made.change || made.change.length === 0) && made.insert?.length) {
      const fast = await this.fastAppendWords(id, file, made, mayCommit);
      if (fast !== null) return fast;
    }
    let chat: Chat | null;
    if (made.size) {
      // Read asynchronously without decoding/re-encoding untouched tool-output blobs.
      const loaded = await this.readSnapshotAsync(file);
      chat = loaded?.chat || null;
    } else {
      const { createdAt = '', modelId } = made.created || {};
      const created = Date.parse(createdAt) || Date.now();
      chat = { ...this.create(), id: safeId(id), createdAt: new Date(created).toISOString(), updatedAt: new Date(created).toISOString(), ...(modelId ? { modelId } : {}) } as Chat;
      if (!this.recovery?.deleted(file) && !fs.existsSync(`${file}.bak`) && !this.recovery?.list().includes(path.basename(file))) file = path.join(this.dir, `${Math.max(0, created)}_${safeId(id)}.json`);
    }
    if (!chat || chat.messages.some((message) => message.inProgress)) return false;
    chat = add(chat);
    const payload = made.size ? chat : this.outputs.encode(chat);
    if (!await writeChatAsync(file, payload, mayCommit, { recovery: this.recovery, trusted: made.size ? snapshotStamp(file) : null })) return false;
    this.paths.set(id, file);
    this.stamps.delete(file);
    this.heads.delete(id);
    this.recovery?.enqueue(file, validateChat(file), { chat });
    // Many can arrive at once. The list would read all of them in one go otherwise, and the editor would stand still.
    this.cacheSummary(file, chat, snapshotStamp(file), { indexSearch: false });
    this.indexDirty = true;
    this.scheduleIndex();
    return true;
  }

  /** Deletes a chat that was deleted on another computer, unless something was written here since. It stays in Recently Deleted. */
  dropUnchanged(id: string, made: { size: number; mtimeMs: number }, remove: () => unknown = () => this.delete(id)): boolean {
    const file = this.fileFor(id);
    if (!fs.existsSync(file)) return true;
    if (!this.isStill(id, file, made)) return false;
    remove();
    return true;
  }

  trashMetaFile(id: string): string { return path.join(this.trashDir, `${safeId(id)}.meta.json`); }

  delete(id: string, now: number = Date.now()): boolean {
    const file = this.fileFor(id);
    const snapshot = this.readSnapshot(file);
    if (ownedByAnotherHost(snapshot || {})) throw new Error('This chat is running in another IDE window. Stop it there before deleting it.');
    this.cancelCheckpoint(id);
    const source = fs.existsSync(file) ? file : fs.existsSync(file + '.bak') ? file + '.bak' : null;
    const exists = Boolean(source);
    // A blank page that was opened and left again is nothing to recover: it would only fill Recently Deleted.
    const blank = snapshot && !snapshot.messages?.length && !snapshot.draft?.trim() && !snapshot.draftAttachments?.length && !snapshot.turnQueue?.turns?.length && !snapshot.customTitle;
    if (source && snapshot && !blank) {
      try {
        fs.mkdirSync(this.trashDir, { recursive: true });
        const fileName = path.basename(file);
        const trashFile = path.join(this.trashDir, fileName);
        fs.copyFileSync(source, trashFile);
        const { summary, files } = this.cacheSummary(file, snapshot);
        const meta = {
          id: snapshot.id,
          fileName,
          deletedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + DELETED_RETENTION_MS).toISOString(),
          summary,
          files,
        };
        const metaFile = this.trashMetaFile(snapshot.id);
        const temp = `${metaFile}.${crypto.randomUUID()}.tmp`;
        try {
          fs.writeFileSync(temp, JSON.stringify(meta), 'utf8');
          fs.renameSync(temp, metaFile);
        } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
      } catch (error) {
        require('./log.ts').error('chat trash', 'Could not archive deleted chat:', error);
      }
    }
    if (exists) this.recovery?.delete(file);
    for (const target of [file, file + '.bak', this.transcriptFile(id)]) if (fs.existsSync(target)) fs.unlinkSync(target);
    this.summaries.delete(file);
    this.searchCache.delete(file);
    if (this.searchTexts.delete(file)) this.searchTextsDirty = true;
    this.searchIndex.remove(file);
    this.scheduleStates.delete(id);
    this.seen.delete(id);
    this.shown.delete(id);
    this.transcripts.delete(id);
    this.paths.delete(id);
    this.stamps.delete(file);
    this.indexDirty = true;
    this.scheduleIndex();
    return exists;
  }

  pruneDeleted(now: number = Date.now()): number {
    if (!fs.existsSync(this.trashDir)) return 0;
    let removed = 0;
    const referenced = new Set<string>();
    for (const name of fs.readdirSync(this.trashDir)) {
      if (!name.endsWith('.meta.json')) continue;
      const metaFile = path.join(this.trashDir, name);
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        const deletedMs = Date.parse(meta?.deletedAt || '');
        const expiresMs = Date.parse(meta?.expiresAt || '') || (Number.isFinite(deletedMs) ? deletedMs + DELETED_RETENTION_MS : 0);
        const fileName = typeof meta?.fileName === 'string' ? path.basename(meta.fileName) : '';
        const trashFile = fileName ? path.join(this.trashDir, fileName) : '';
        if (!fileName || !fs.existsSync(trashFile) || !Number.isFinite(expiresMs) || now >= expiresMs) {
          for (const target of [metaFile, trashFile]) if (target && fs.existsSync(target)) fs.unlinkSync(target);
          removed++;
        } else {
          referenced.add(fileName);
        }
      } catch {
        try { fs.unlinkSync(metaFile); removed++; } catch {   }
      }
    }
    for (const name of fs.readdirSync(this.trashDir)) {
      if (name.endsWith('.meta.json') || referenced.has(name)) continue;
      try { fs.unlinkSync(path.join(this.trashDir, name)); } catch {   }
    }
    return removed;
  }

  listDeleted(projectOf: ((file: string) => string | null | undefined) | null = null, now: number = Date.now()): Array<any> {
    this.pruneDeleted(now);
    if (!fs.existsSync(this.trashDir)) return [];
    const items: Array<any> = [];
    for (const name of fs.readdirSync(this.trashDir)) {
      if (!name.endsWith('.meta.json')) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(this.trashDir, name), 'utf8'));
        if (!meta?.summary?.id || !meta.fileName) continue;
        const files: string[] = Array.isArray(meta.files) ? meta.files : [];
        items.push({
          ...meta.summary,
          lastMessage: meta.summary.lastMessage && { ...meta.summary.lastMessage },
          models: Array.isArray(meta.summary.models) ? [...meta.summary.models] : [],
          workContext: meta.summary.workContext && { ...meta.summary.workContext },
          touchedProjectIds: projectOf ? [...new Set(files.map(projectOf).filter(Boolean))] : [],
          deletedAt: meta.deletedAt,
          expiresAt: meta.expiresAt,
        });
      } catch {   }
    }
    return items.sort((a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || '')));
  }

  restoreDeleted(id: string, now: number = Date.now()): Chat | null {
    const metaFile = this.trashMetaFile(id);
    if (!fs.existsSync(metaFile)) return null;
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      const deletedMs = Date.parse(meta?.deletedAt || '');
      const expiresMs = Date.parse(meta?.expiresAt || '') || (Number.isFinite(deletedMs) ? deletedMs + DELETED_RETENTION_MS : 0);
      const fileName = typeof meta?.fileName === 'string' ? path.basename(meta.fileName) : '';
      const trashFile = fileName ? path.join(this.trashDir, fileName) : '';
      if (!fileName || !fs.existsSync(trashFile) || !Number.isFinite(expiresMs) || now >= expiresMs) {
        this.purgeDeleted(id);
        return null;
      }
      const chat = parseChat(fs.readFileSync(trashFile));
      const destFile = path.join(this.dir, fileName);
      this.recovery?.undelete(destFile);
      writeChat(destFile, chat, this.recovery);
      this.recovery?.enqueue(destFile, validateChat(destFile));
      for (const target of [trashFile, metaFile]) if (fs.existsSync(target)) fs.unlinkSync(target);
      this.cacheSummary(destFile, chat);
      this.scheduleIndex();
      this.recovery?.restoreAssets(chat);
      return this.outputs.decode(chat);
    } catch (error) {
      require('./log.ts').error('chat trash', 'Could not restore deleted chat:', error);
      return null;
    }
  }

  purgeDeleted(id: string): boolean {
    const metaFile = this.trashMetaFile(id);
    if (!fs.existsSync(metaFile)) return false;
    let fileName = '';
    try { fileName = path.basename(String(JSON.parse(fs.readFileSync(metaFile, 'utf8'))?.fileName || '')); } catch {   }
    const trashFile = fileName ? path.join(this.trashDir, fileName) : '';
    for (const target of [trashFile, metaFile]) if (target && fs.existsSync(target)) fs.unlinkSync(target);
    return true;
  }

  emptyTrash(): number {
    if (!fs.existsSync(this.trashDir)) return 0;
    let removed = 0;
    for (const name of fs.readdirSync(this.trashDir)) {
      if (name.endsWith('.meta.json')) removed++;
      try { fs.unlinkSync(path.join(this.trashDir, name)); } catch {   }
    }
    return removed;
  }
}

const ACTIVE_WINDOW_MS = 5 * 60 * 1000;
const DELETED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function markActive<S extends { id: string; lastRunAt?: string }>(
  sessions: S[],
  live: Map<string, string> = new Map(),
  now: number = Date.now(),
): Array<S & { state: string | null; active: boolean }> {
  return sessions.map((session) => {
    const state = live.get(session.id) || null;
    const ranAt = session.lastRunAt ? Date.parse(session.lastRunAt) : NaN;
    return { ...session, state, active: Boolean(state) || now - ranAt < ACTIVE_WINDOW_MS };
  });
}

function scheduledChatHeld(chat: Chat | null): boolean {
  return Boolean(!chat || chat.turnQueue?.paused || chat.messages.some(entry => (entry.role === 'assistant' && entry.inProgress === true)
    || (entry.event?.deferred && entry.event.type === 'question_required' && !entry.event.settled)));
}

function extractScheduleState(chat: Chat | null): Omit<ScheduleStateRecord, 'stamp'> {
  if (!chat) return { held: true, projectId: null, worktree: null, place: null, turnQueue: {} };
  const tq = chat.turnQueue;
  const place = chat.place as { nodeId?: string; cloud?: boolean } | null | undefined;
  return {
    held: Boolean(scheduledChatHeld(chat)),
    projectId: chat.projectId || null,
    worktree: chat.worktree ? { ...chat.worktree } : null,
    place: place ? { nodeId: place.nodeId, cloud: Boolean(place.cloud) } : null,
    turnQueue: tq ? {
      paused: Boolean(tq.paused),
      ...(Array.isArray(tq.order) ? { order: tq.order.slice() } : {}),
      turns: Array.isArray(tq.turns) ? tq.turns.map(turn => ({ id: turn.id })) : [],
    } : {},
  };
}

module.exports = { scheduledChatHeld, ChatStore, markActive, ACTIVE_WINDOW_MS, DELETED_RETENTION_MS, deriveFallbackTitle, findLastMessage, recoverInterruptedChat, ownedByAnotherHost, otherHostPid, processAlive };

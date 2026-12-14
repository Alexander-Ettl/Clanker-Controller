'use strict';

// Persistent incremental inverted token index for cross-chat message search (SEARCH-01).
// Zero external dependencies; indexes ONLY non-compact user prompts and assistant replies
// (never tool outputs or thoughts) so Manage Chats search stays sub-millisecond across
// hundreds of saved conversations without re-reading unchanged JSON snapshots on restart.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const INDEX_VERSION = 1;
const MAX_TOKENS_PER_CHAT = 4000;
const MAX_QUERY_TERMS = 12;
const MIN_TOKEN_LEN = 2;
const MAX_TOKEN_LEN = 48;
const SNIPPET_RADIUS = 56;
const SNIPPET_MAX = 140;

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

interface IndexedDoc {
  stamp: string;
  id: string;
  tokens: string[];
}

interface RawMessageLike {
  role?: string;
  compact?: boolean;
  agent?: string | null;
  text?: unknown;
}

/** Normalizes text for case-insensitive, whitespace-collapsed matching. */
function normalizeSearchText(text: unknown): string {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ');
}

/** Extracts unique normalized word tokens (`2..48` chars) from text. */
function tokenizeInto(text: string, into: Set<string> = new Set(), cap: number = MAX_TOKENS_PER_CHAT): Set<string> {
  if (!text || into.size >= cap) return into;
  const lower = String(text).toLowerCase();
  const parts = lower.split(/[^\p{L}\p{N}_]+/u);
  for (let i = 0; i < parts.length; i++) {
    const tok = parts[i];
    if (tok.length < MIN_TOKEN_LEN) continue;
    into.add(tok.length > MAX_TOKEN_LEN ? tok.slice(0, MAX_TOKEN_LEN) : tok);
    if (into.size >= cap) break;
  }
  return into;
}

/** Splits a search query into unique normalized tokens (up to `MAX_QUERY_TERMS`). */
function tokenizeQuery(query: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const parts = String(query || '').toLowerCase().split(/[^\p{L}\p{N}_]+/u);
  for (const part of parts) {
    if (part.length < MIN_TOKEN_LEN) continue;
    const tok = part.length > MAX_TOKEN_LEN ? part.slice(0, MAX_TOKEN_LEN) : part;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
      if (out.length >= MAX_QUERY_TERMS) break;
    }
  }
  return out;
}

/** Extracts only non-compact user prompts and assistant replies from raw chat messages. */
function extractSearchableMessages(messages: RawMessageLike[] | null | undefined): SearchableMessage[] {
  const out: SearchableMessage[] = [];
  if (!Array.isArray(messages)) return out;
  for (const m of messages) {
    if (!m || m.compact) continue;
    if ((m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim()) {
      out.push({
        role: m.role === 'user' ? 'user' : 'assistant',
        agent: typeof m.agent === 'string' ? m.agent : null,
        text: m.text,
      });
    }
  }
  return out;
}

/** Builds a concise centered snippet around `index` in `text`. */
function buildSnippet(text: string, index: number, matchLen: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const start = Math.max(0, index - SNIPPET_RADIUS);
  const end = Math.min(flat.length, index + matchLen + SNIPPET_RADIUS);
  let slice = flat.slice(start, end).trim();
  if (start > 0) slice = `…${slice}`;
  if (end < flat.length) slice = `${slice}…`;
  return slice.length > SNIPPET_MAX ? `${slice.slice(0, SNIPPET_MAX - 1)}…` : slice;
}

/**
 * Matches `query` against user/assistant messages:
 *   1. Exact normalized substring match (latest matching message wins snippet, full count returned).
 *   2. Multi-term AND fallback when query has >= 2 terms (every term must appear across the chat's
 *      user/assistant messages; the final term may match as a prefix for live search-as-you-type).
 */
function matchMessages(messages: RawMessageLike[], query: string): SearchHit | null {
  const needle = normalizeSearchText(query).trim();
  if (!needle) return null;
  const slim = extractSearchableMessages(messages);
  if (!slim.length) return null;

  // Phase 1: exact substring match (preserves exact compatibility for phrases & symbols)
  let matchCount = 0;
  let best: SearchHit | null = null;
  for (let i = slim.length - 1; i >= 0; i--) {
    const msg = slim[i];
    const hay = normalizeSearchText(msg.text);
    const at = hay.indexOf(needle);
    if (at < 0) continue;
    let from = at;
    while (from >= 0) {
      matchCount++;
      from = hay.indexOf(needle, from + needle.length);
    }
    if (!best) {
      best = {
        role: msg.role,
        agent: msg.agent,
        snippet: buildSnippet(msg.text, at, needle.length),
        matchCount: 0,
      };
    }
  }
  if (best) {
    best.matchCount = matchCount;
    return best;
  }

  // Phase 2: multi-term AND match across user/assistant messages (e.g. "stateright hub")
  const terms = tokenizeQuery(needle);
  if (terms.length < 2) return null;

  const foundTerms = new Set<number>();
  let bestScore = 0;
  let bestMsg: { msg: SearchableMessage; at: number; len: number } | null = null;
  let totalTermHits = 0;

  for (let i = slim.length - 1; i >= 0; i--) {
    const msg = slim[i];
    const hay = normalizeSearchText(msg.text);
    let msgTerms = 0;
    let firstAt = -1;
    let firstLen = 0;
    for (let t = 0; t < terms.length; t++) {
      const term = terms[t];
      const at = hay.indexOf(term);
      if (at >= 0) {
        foundTerms.add(t);
        msgTerms++;
        totalTermHits++;
        if (firstAt < 0 || at < firstAt) {
          firstAt = at;
          firstLen = term.length;
        }
      }
    }
    if (msgTerms > bestScore) {
      bestScore = msgTerms;
      bestMsg = { msg, at: firstAt, len: firstLen };
    }
  }

  if (foundTerms.size < terms.length || !bestMsg) return null;
  return {
    role: bestMsg.msg.role,
    agent: bestMsg.msg.agent,
    snippet: buildSnippet(bestMsg.msg.text, bestMsg.at, bestMsg.len),
    matchCount: totalTermHits,
  };
}

/** Persistent incremental inverted index keyed by snapshot file path. */
class ChatSearchIndex {
  indexFile: string;
  docs: Map<string, IndexedDoc>;
  postings: Map<string, Set<string>>;
  loaded: boolean;
  dirty: boolean;
  saveTimer: NodeJS.Timeout | null;

  constructor(indexFile: string) {
    this.indexFile = indexFile;
    this.docs = new Map();
    this.postings = new Map();
    this.loaded = false;
    this.dirty = false;
    this.saveTimer = null;
  }

  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.indexFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (!raw || raw.version !== INDEX_VERSION || !raw.docs || typeof raw.docs !== 'object') return;
      for (const [file, doc] of Object.entries(raw.docs as Record<string, any>)) {
        if (!doc || typeof doc !== 'object') continue;
        const stamp = typeof doc.stamp === 'string' ? doc.stamp : '';
        const id = typeof doc.id === 'string' ? doc.id : '';
        const tokens: string[] = Array.isArray(doc.tokens)
          ? doc.tokens.filter((t: unknown): t is string => typeof t === 'string' && t.length >= MIN_TOKEN_LEN)
          : [];
        if (!id || !stamp) continue;
        this.addDocInternal(file, { stamp, id, tokens });
      }
    } catch {
      // Corrupt index file is rebuilt lazily from chat snapshots.
    }
  }

  addDocInternal(file: string, doc: IndexedDoc): void {
    this.removeDocInternal(file);
    this.docs.set(file, doc);
    for (const tok of doc.tokens) {
      let set = this.postings.get(tok);
      if (!set) {
        set = new Set();
        this.postings.set(tok, set);
      }
      set.add(file);
    }
  }

  removeDocInternal(file: string): void {
    const prev = this.docs.get(file);
    if (!prev) return;
    this.docs.delete(file);
    for (const tok of prev.tokens) {
      const set = this.postings.get(tok);
      if (!set) continue;
      set.delete(file);
      if (set.size === 0) this.postings.delete(tok);
    }
  }

  isFresh(file: string, stamp: string): boolean {
    const doc = this.docs.get(file);
    return Boolean(doc && doc.stamp === stamp);
  }

  idFor(file: string): string | null {
    return this.docs.get(file)?.id || null;
  }

  /** Indexes a chat's non-compact user/assistant messages. */
  upsert(file: string, { stamp, id, messages = [] }: { stamp: string; id: string; messages?: RawMessageLike[] }): void {
    this.load();
    if (!file || !id || !stamp) return;
    const tokenSet = new Set<string>();
    const slim = extractSearchableMessages(messages);
    for (const msg of slim) {
      tokenizeInto(msg.text, tokenSet, MAX_TOKENS_PER_CHAT);
      if (tokenSet.size >= MAX_TOKENS_PER_CHAT) break;
    }
    this.addDocInternal(file, { stamp, id, tokens: [...tokenSet] });
    this.dirty = true;
    this.scheduleSave();
  }

  remove(file: string): void {
    if (!this.docs.has(file)) return;
    this.removeDocInternal(file);
    this.dirty = true;
    this.scheduleSave();
  }

  prune(presentFiles: Set<string>): void {
    let removed = false;
    for (const file of [...this.docs.keys()]) {
      if (!presentFiles.has(file)) {
        this.removeDocInternal(file);
        removed = true;
      }
    }
    if (removed) {
      this.dirty = true;
      this.scheduleSave();
    }
  }

  /**
   * Returns the set of indexed snapshot files that match all query tokens
   * (with substring/prefix expansion on tokens so partial word typing hits accurately),
   * or `null` when the query has no indexable tokens (e.g. single-char or symbol-only)
   * and should fall back to scanning all chats.
   */
  candidateFiles(query: string): Set<string> | null {
    this.load();
    const terms = tokenizeQuery(query);
    if (!terms.length) return null;

    let acc: Set<string> | null = null;
    for (let i = 0; i < terms.length; i++) {
      const term = terms[i];
      const termMatches = new Set<string>();
      // Match exact token plus any token containing `term` (supports substring and live prefix typing
      // like "stater" -> "stateright" or "gateway" -> "remote_gateway" while still scanning only unique vocabulary).
      const exact = this.postings.get(term);
      if (exact) {
        for (const f of exact) termMatches.add(f);
      }
      for (const [vocabTok, files] of this.postings.entries()) {
        if (vocabTok !== term && vocabTok.includes(term)) {
          for (const f of files) termMatches.add(f);
        }
      }
      if (termMatches.size === 0) return new Set();
      if (acc === null) {
        acc = termMatches;
      } else {
        for (const f of [...acc]) {
          if (!termMatches.has(f)) acc.delete(f);
        }
        if (acc.size === 0) return acc;
      }
    }
    return acc;
  }

  scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 600);
    this.saveTimer.unref?.();
  }

  flushSync(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.indexFile), { recursive: true });
      const docs: Record<string, IndexedDoc> = {};
      for (const [file, doc] of this.docs.entries()) docs[file] = doc;
      const tmp = `${this.indexFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: INDEX_VERSION, docs }), 'utf8');
      fs.renameSync(tmp, this.indexFile);
    } catch {
      // Non-fatal: index is an accelerator and can be rebuilt from snapshots.
    }
  }

  clear(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.docs.clear();
    this.postings.clear();
    this.dirty = false;
  }
}

module.exports = {
  INDEX_VERSION,
  normalizeSearchText,
  tokenizeInto,
  tokenizeQuery,
  extractSearchableMessages,
  matchMessages,
  ChatSearchIndex,
};

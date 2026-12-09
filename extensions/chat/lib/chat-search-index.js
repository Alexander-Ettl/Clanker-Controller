// @ts-check
'use strict';

// Persistent incremental inverted token index for cross-chat message search (SEARCH-01).
// Zero external dependencies; indexes ONLY non-compact user prompts and assistant replies
// (never tool outputs or thoughts) so Manage Chats search stays sub-millisecond across
// hundreds of saved conversations without re-reading unchanged JSON snapshots on restart.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const INDEX_VERSION = 1;
const MAX_TOKENS_PER_CHAT = 4000;
const MAX_QUERY_TERMS = 12;
const MIN_TOKEN_LEN = 2;
const MAX_TOKEN_LEN = 48;
const SNIPPET_RADIUS = 56;
const SNIPPET_MAX = 140;

/**
 * @typedef {{ role: 'user' | 'assistant', agent: string | null, text: string }} SearchableMessage
 * @typedef {{ role: 'user' | 'assistant', agent: string | null, snippet: string, matchCount: number }} SearchHit
 * @typedef {{ stamp: string, id: string, tokens: string[] }} IndexedDoc
 */

/**
 * Normalizes text for case-insensitive, whitespace-collapsed matching.
 * @param {unknown} text
 * @returns {string}
 */
function normalizeSearchText(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Extracts unique normalized word tokens (`2..48` chars) from text.
 * @param {string} text
 * @param {Set<string>} [into]
 * @param {number} [cap]
 * @returns {Set<string>}
 */
function tokenizeInto(text, into = new Set(), cap = MAX_TOKENS_PER_CHAT) {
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

/**
 * Splits a search query into unique normalized tokens (up to `MAX_QUERY_TERMS`).
 * @param {string} query
 * @returns {string[]}
 */
function tokenizeQuery(query) {
  const seen = new Set();
  const out = [];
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

/**
 * Extracts only non-compact user prompts and assistant replies from raw chat messages.
 * @param {Array<{ role?: string, compact?: boolean, agent?: string | null, text?: unknown }> | null | undefined} messages
 * @returns {SearchableMessage[]}
 */
function extractSearchableMessages(messages) {
  /** @type {SearchableMessage[]} */
  const out = [];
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

/**
 * Builds a concise centered snippet around `index` in `text`.
 * @param {string} text
 * @param {number} index
 * @param {number} matchLen
 * @returns {string}
 */
function buildSnippet(text, index, matchLen) {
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
 *
 * @param {Array<{ role?: string, compact?: boolean, agent?: string | null, text?: unknown }>} messages
 * @param {string} query
 * @returns {SearchHit | null}
 */
function matchMessages(messages, query) {
  const needle = normalizeSearchText(query).trim();
  if (!needle) return null;
  const slim = extractSearchableMessages(messages);
  if (!slim.length) return null;

  // Phase 1: exact substring match (preserves exact compatibility for phrases & symbols)
  let matchCount = 0;
  /** @type {SearchHit | null} */
  let best = null;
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

  const foundTerms = new Set();
  let bestScore = 0;
  /** @type {{ msg: SearchableMessage, at: number, len: number } | null} */
  let bestMsg = null;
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

/**
 * Persistent incremental inverted index keyed by snapshot file path.
 */
class ChatSearchIndex {
  /** @param {string} indexFile */
  constructor(indexFile) {
    this.indexFile = indexFile;
    /** @type {Map<string, IndexedDoc>} */
    this.docs = new Map();
    /** @type {Map<string, Set<string>>} */
    this.postings = new Map();
    this.loaded = false;
    this.dirty = false;
    /** @type {NodeJS.Timeout | null} */
    this.saveTimer = null;
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(this.indexFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (!raw || raw.version !== INDEX_VERSION || !raw.docs || typeof raw.docs !== 'object') return;
      for (const [file, doc] of Object.entries(raw.docs)) {
        if (!doc || typeof doc !== 'object') continue;
        const stamp = typeof doc.stamp === 'string' ? doc.stamp : '';
        const id = typeof doc.id === 'string' ? doc.id : '';
        const tokens = Array.isArray(doc.tokens)
          ? doc.tokens.filter((/** @type {unknown} */ t) => typeof t === 'string' && t.length >= MIN_TOKEN_LEN)
          : [];
        if (!id || !stamp) continue;
        this.addDocInternal(file, { stamp, id, tokens });
      }
    } catch {
      // Corrupt index file is rebuilt lazily from chat snapshots.
    }
  }

  /**
   * @param {string} file
   * @param {IndexedDoc} doc
   */
  addDocInternal(file, doc) {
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

  /** @param {string} file */
  removeDocInternal(file) {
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

  /**
   * @param {string} file
   * @param {string} stamp
   * @returns {boolean}
   */
  isFresh(file, stamp) {
    const doc = this.docs.get(file);
    return Boolean(doc && doc.stamp === stamp);
  }

  /**
   * @param {string} file
   * @returns {string | null}
   */
  idFor(file) {
    return this.docs.get(file)?.id || null;
  }

  /**
   * Indexes a chat's non-compact user/assistant messages.
   * @param {string} file
   * @param {{ stamp: string, id: string, messages?: Array<{ role?: string, compact?: boolean, agent?: string | null, text?: unknown }> }} entry
   */
  upsert(file, { stamp, id, messages = [] }) {
    this.load();
    if (!file || !id || !stamp) return;
    const tokenSet = new Set();
    const slim = extractSearchableMessages(messages);
    for (const msg of slim) {
      tokenizeInto(msg.text, tokenSet, MAX_TOKENS_PER_CHAT);
      if (tokenSet.size >= MAX_TOKENS_PER_CHAT) break;
    }
    this.addDocInternal(file, { stamp, id, tokens: [...tokenSet] });
    this.dirty = true;
    this.scheduleSave();
  }

  /** @param {string} file */
  remove(file) {
    if (!this.docs.has(file)) return;
    this.removeDocInternal(file);
    this.dirty = true;
    this.scheduleSave();
  }

  /** @param {Set<string>} presentFiles */
  prune(presentFiles) {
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
   *
   * @param {string} query
   * @returns {Set<string> | null}
   */
  candidateFiles(query) {
    this.load();
    const terms = tokenizeQuery(query);
    if (!terms.length) return null;

    /** @type {Set<string> | null} */
    let acc = null;
    for (let i = 0; i < terms.length; i++) {
      const term = terms[i];
      /** @type {Set<string>} */
      const termMatches = new Set();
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

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 600);
    this.saveTimer.unref?.();
  }

  flushSync() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.indexFile), { recursive: true });
      /** @type {Record<string, IndexedDoc>} */
      const docs = {};
      for (const [file, doc] of this.docs.entries()) docs[file] = doc;
      const tmp = `${this.indexFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: INDEX_VERSION, docs }), 'utf8');
      fs.renameSync(tmp, this.indexFile);
    } catch {
      // Non-fatal: index is an accelerator and can be rebuilt from snapshots.
    }
  }

  clear() {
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

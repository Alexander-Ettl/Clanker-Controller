'use strict';
// Find in chat (Ctrl+F in the chat window, media/chat-find.js): counts where a phrase occurs in the whole conversation,
// including the history the window has not loaded yet. A turn is numbered like the window numbers it (data-user-index): the how-many-th user message
// it starts with, so a hit in history that was never sent to the window can still be loaded and shown.
//
// Cheap per keystroke: each message's searchable text is normalised once and cached against its length, so only a reply
// that is still streaming is normalised again; a search is one indexOf pass per message.

const { lazyOutputRef } = require('./tool-output-store.ts');

const LINK = /!?\[([^\]\r\n]*)\]\((?:<([^<>\r\n]+)>|((?:[^()\r\n]|\([^()\r\n]*\))+?))\)/g;

/** Markdown as the reader sees it: no fences, emphasis markers, link targets, list or heading marks. */
function plainText(markdown) {
  return String(markdown || '')
    .replace(/^\s*(```|~~~)[^\n]*$/gm, ' ') // fence lines and their language tags
    .replace(LINK, '$1') // links and images: their label or alt text
    .replace(/<((?:https?:\/\/|mailto:)[^>]+)>/gi, '$1')
    .replace(/<\/?[a-z][\w-]*(?=[\s/>])[^>]*>/gi, ' ') // inline HTML tags
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, '') // heading, quote and list marks
    .replace(/\*\*|__|~~|`/g, '') // strong, strike and code marks
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)\*(?!\w)/g, '$1$2') // *emphasis*
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, ' ') // table rules
    .replace(/\|/g, ' '); // table cells
}

/** What both sides compare: lower case, every run of whitespace one space. */
function normalize(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ');
}

/** Non-overlapping occurrences, the way a find bar steps through them. */
function countIn(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count++;
  return count;
}

class ChatFind {
  texts: WeakMap<any, any>;
  tools: WeakMap<any, any>;
  constructor() {
    this.texts = new WeakMap();
    this.tools = new WeakMap();
  }

  /** Drops cached normalised text and tool outputs so GC can reclaim RAM under pressure. */
  clear() {
    this.texts = new WeakMap();
    this.tools = new WeakMap();
  }

  textOf(message) {
    const raw = typeof message.text === 'string' ? message.text : '';
    const cached = this.texts.get(message);
    const files = message.attachments || message.files;
    const fileKey = Array.isArray(files) ? files.map(file => typeof file === 'string' ? file : file?.path || file?.name || '').join('\n') : '';
    if (cached && cached.raw === raw && cached.fileKey === fileKey) return cached;
    const text = normalize(plainText(raw));
    const aliases = [...raw.matchAll(LINK)].map(([, label, wrapped, target]) => {
      let destination = (wrapped || target).trim().replace(/^([^\s]+)\s+["'][\s\S]*["']$/, '$1');
      if (!/^(https?|mailto):/i.test(destination)) {
        try { destination = decodeURIComponent(destination); } catch { /* keep the original path */ }
        destination = destination.replace(/^file:\/\/(?:localhost)?/i, '').replace(/^\/(?=[a-z]:\/)/i, '');
      }
      return [normalize(destination), normalize(plainText(label))];
    });
    for (const file of fileKey.split('\n').filter(Boolean)) aliases.push([normalize(file), '']);
    const entry = { raw, fileKey, text, aliases };
    this.texts.set(message, entry);
    return entry;
  }

  toolText(event, previewChars) {
    const cached = this.tools.get(event);
    if (cached?.previewChars === previewChars) return cached;
    const isLazyBlob = Boolean(lazyOutputRef(event));
    const raw = event.output;
    const output = typeof raw === 'string' ? raw : '';
    const fields = [event.name, event.command || event.file, event.summary];
    const diff = typeof event.diff === 'string' ? event.diff : event.diff?.text || event.diff?.diff;
    for (const question of Array.isArray(event.questions) ? event.questions : []) {
      fields.push(question?.header, question?.question);
      for (const option of Array.isArray(question?.options) ? question.options : []) fields.push(option?.label, option?.description);
    }
    const entry = {
      fields: normalize(fields.filter(s => typeof s === 'string').join('\n')),
      output: normalize(output),
      preview: isLazyBlob ? '' : normalize(output.slice(0, previewChars)),
      length: output.length,
      diff: normalize(typeof diff === 'string' ? diff : ''),
      diffLength: typeof event.diff === 'string' ? event.diff.length : 0,
      previewChars,
    };
    this.tools.set(event, entry);
    return entry;
  }

  /**
   * [[turn, count], ...] for every turn with a match, oldest first. Hidden turns (a compaction the window shows as a
   * divider) and the record of a compaction's summary are skipped, as the window skips them.
   */
  find(messages = [], query = '', { onLazyToolMatch, previewMax = Infinity, previewChars = 0, repliesOnly = false }: Record<string, any> = {}) {
    const needle = normalize(query);
    if (!needle.trim()) return [];
    const out = [];
    let turn = -1, hidden = false, count = 0;
    const close = () => { if (turn >= 0 && !hidden && count) out.push([turn, count]); count = 0; };
    for (const [index, message] of messages.entries()) {
      if (message?.role === 'user') {
        close();
        turn++;
        hidden = Boolean(message.compact);
      }
      if (turn < 0 || hidden || message?.compact) continue;
      if (message?.role === 'assistant' || (!repliesOnly && message?.role === 'user')) {
        const { text, aliases } = this.textOf(message);
        count += countIn(text, needle) + aliases.filter(([value, label]) => value.includes(needle) && !label.includes(needle)).length;
      } else if (!repliesOnly && message?.role === 'thought') {
        const { text } = this.textOf(message);
        count += countIn(text, needle);
      } else if (!repliesOnly && message?.role === 'tool' && message.event) {
        const tool = this.toolText(message.event, previewChars);
        const outputCount = countIn(tool.output, needle);
        const diffCount = countIn(tool.diff, needle);
        count += countIn(tool.fields, needle) + outputCount + diffCount;
        if (onLazyToolMatch && message.done !== false) {
          const extraOutput = outputCount && tool.length > previewMax ? outputCount - countIn(tool.preview, needle) : 0;
          const extraDiff = diffCount && tool.diffLength > previewMax ? diffCount : 0;
          const extra = extraOutput + extraDiff;
          if (extra > 0) onLazyToolMatch(turn, index, extra);
        }
      }
    }
    close();
    return out;
  }
}

/**
 * The stored records from the start of turn `fromTurn` up to `before`: kept for callers that want the full stretch.
 * Same shape as historyPage(). Null when the turn is not before `before`.
 */
function historyRange(messages = [], fromTurn, before) {
  if (!Number.isSafeInteger(fromTurn) || fromTurn < 0) return null;
  const end = Math.min(before, messages.length);
  let turn = -1;
  for (let index = 0; index < end; index++) {
    if (messages[index].role !== 'user' || ++turn !== fromTurn) continue;
    let userEnd = fromTurn;
    for (let j = index; j < end; j++) if (messages[j].role === 'user') userEnd++;
    return { messages: messages.slice(index, end), historyStart: index, historyEnd: end, historyUserStart: fromTurn, historyUserEnd: userEnd, rangeStart: 0, rangeEnd: end };
  }
  return null;
}

/**
 * A small window of whole turns around `targetTurn` inside the unloaded stretch `[rangeStart, rangeEnd)`.
 * Keeps jumps instant and memory flat on huge chats: only the target turn plus a few neighbours cross IPC,
 * leaving any remaining stretch as a lazy gap the reader can scroll or click into.
 */
function historyWindow(messages = [], targetTurn, rangeStart = 0, rangeEnd = messages.length, { beforeTurns = 1, afterTurns = 4, maxRecords = 120 } = {}) {
  if (!Number.isSafeInteger(targetTurn) || targetTurn < 0) return null;
  const lo = Number.isSafeInteger(rangeStart) ? Math.max(0, Math.min(rangeStart, messages.length)) : 0;
  const hi = Number.isSafeInteger(rangeEnd) ? Math.max(lo, Math.min(rangeEnd, messages.length)) : messages.length;
  const turnStarts = [];
  let turn = -1;
  for (let index = 0; index < hi; index++) {
    if (messages[index].role !== 'user') continue;
    turn++;
    if (index >= lo) turnStarts.push({ turn, index });
  }
  const pos = turnStarts.findIndex((entry) => entry.turn === targetTurn);
  if (pos === -1) return null;
  const endOf = (i) => (i + 1 < turnStarts.length ? turnStarts[i + 1].index : hi);

  let left = pos;
  let right = pos;
  while (right + 1 < turnStarts.length && right - pos < afterTurns && endOf(right + 1) - turnStarts[left].index <= maxRecords) right++;
  while (left > 0 && pos - left < beforeTurns && endOf(right) - turnStarts[left - 1].index <= maxRecords) left--;

  // Avoid leaving tiny 1-2 turn stub gaps when the edge is already right next to the window.
  const snapBudget = Math.round(maxRecords * 1.5);
  if (left > 0 && left <= 2 && endOf(right) - turnStarts[0].index <= snapBudget) left = 0;
  if (right < turnStarts.length - 1 && turnStarts.length - 1 - right <= 2 && hi - turnStarts[left].index <= snapBudget) right = turnStarts.length - 1;

  const start = turnStarts[left].index;
  const end = endOf(right);
  const userStart = turnStarts[left].turn;
  const userEnd = right + 1 < turnStarts.length ? turnStarts[right + 1].turn : turnStarts[right].turn + 1;
  return { messages: messages.slice(start, end), historyStart: start, historyEnd: end, historyUserStart: userStart, historyUserEnd: userEnd, rangeStart: lo, rangeEnd: hi };
}

/**
 * Extracts a compact, word-aligned snippet around the first occurrence of `needle` inside `clean`
 * (single-line plain text) so Manage Chats can show where the searched term appears.
 */
function buildMatchSnippet(clean, needle, { maxLen = 190, lead = 48 } = {}) {
  if (!clean || clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  const at = lower.indexOf(needle);
  if (at === -1) return clean.slice(0, maxLen).trimEnd() + '…';
  let start = Math.max(0, at - lead);
  if (start > 0) {
    const space = clean.indexOf(' ', start);
    if (space !== -1 && space < at) start = space + 1;
  }
  let end = Math.min(clean.length, start + maxLen);
  if (end < clean.length) {
    const minEnd = Math.min(clean.length, at + needle.length);
    const space = clean.lastIndexOf(' ', end);
    if (space >= minEnd) end = space;
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

/**
 * Searches a chat's user prompts and AI replies ONLY (never tool calls, tool outputs, thoughts, or external links).
 * Prefers the last AI reply containing the query, falling back to the last user prompt containing the query.
 * @returns {{ role: 'user' | 'assistant', agent: string | null, snippet: string, matchCount: number } | null}
 */
function findHistoryMatch(messages = [], query = '') {
  const needle = normalize(query).trim();
  if (!needle || !Array.isArray(messages) || !messages.length) return null;
  let totalMatches = 0;
  let chosenAssistant = null;
  let chosenUser = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || message.compact) continue;
    if (message.role !== 'assistant' && message.role !== 'user') continue;
    if (typeof message.text !== 'string' || !message.text.trim()) continue;
    const clean = plainText(message.text).replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const hits = countIn(clean.toLowerCase(), needle);
    if (!hits) continue;
    totalMatches += hits;
    if (message.role === 'assistant' && !chosenAssistant) {
      chosenAssistant = { role: 'assistant', agent: message.agent || null, clean };
    } else if (message.role === 'user' && !chosenUser) {
      chosenUser = { role: 'user', agent: null, clean };
    }
  }
  const chosen = chosenAssistant || chosenUser;
  if (!chosen) return null;
  return {
    role: chosen.role,
    agent: chosen.agent,
    snippet: buildMatchSnippet(chosen.clean, needle),
    matchCount: totalMatches,
  };
}

module.exports = { ChatFind, plainText, normalize, countIn, historyRange, historyWindow, buildMatchSnippet, findHistoryMatch };

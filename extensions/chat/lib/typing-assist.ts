'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { LocalDecisionManager, LOCAL_TYPING_MODELS, resolveLocalDecisionDir } = require('./local-decision.ts');
const { mask, words, fold, seed, predictionTarget } = require('../webview-src/scripts/prose-mask.ts');
const { buildAllowedSet, isKnownWord, suggestFromVocabulary } = require('./tech-dictionary.ts');
const { extensionRoot } = require('./paths.ts');

const DEFAULTS = Object.freeze({ spelling: false, suggestions: false, prediction: 'off', model: 'off', fallback: 'off', grammar: false, grammarLanguage: 'auto' });
const GRAMMAR_RETRY_MS = 60_000;
const PROMPT_EXAMPLES = 'User: Fix the layout of the settings panel.\nUser: Prüfe die Reihenfolge der Projekte.\nUser: ';
function availableMemoryBytes(
  platform: NodeJS.Platform = process.platform,
  readMeminfo: () => string = () => fs.readFileSync('/proc/meminfo', 'utf8'),
): number {
  if (platform === 'linux') {
    try {
      const m = /^MemAvailable:\s*(\d+)\s*kB/m.exec(readMeminfo());
      if (m) return Number(m[1]) * 1024;
    } catch { /* fall back to os.freemem() */ }
  }
  return os.freemem();
}

function preferences(value: Record<string, any> = {}) {
  const prediction = ['off', 'pills', 'ghost', 'both'].includes(value?.prediction) ? value.prediction : DEFAULTS.prediction;
  const suggestions = typeof value?.suggestions === 'boolean' ? value.suggestions : prediction !== 'off';
  return {
    spelling: value?.spelling === true,
    suggestions,
    prediction,
    model: LOCAL_TYPING_MODELS.some(entry => entry.id === value?.model) ? value.model : 'off',
    fallback: ['groq', 'cloudflare-chat'].includes(value?.fallback) ? value.fallback : 'off',
    grammar: value?.grammar === true,
    grammarLanguage: ['en-US', 'de-DE'].includes(value?.grammarLanguage) ? value.grammarLanguage : 'auto',
  };
}

function suggestionsEnabled(prefs) {
  if (!prefs) return false;
  const on = typeof prefs.suggestions === 'boolean' ? prefs.suggestions : true;
  return on && Boolean(prefs.prediction && prefs.prediction !== 'off');
}

function predictions(text, target, terms, history) {
  if (!target) return [];
  const previous = words(mask(text.slice(0, target.start))).at(-1)?.word;
  const prefix = fold(target.prefix), scores = new Map();
  const offer = (candidate, score) => {
    if (candidate.length > 60 || !/^[\p{L}][\p{L}\p{M}\d_.-]*$/u.test(candidate)) return;
    if (!fold(candidate).startsWith(prefix) || fold(candidate) === prefix) return;
    scores.set(candidate, (scores.get(candidate) || 0) + score);
  };
  if (prefix.length >= 2) for (const term of terms) offer(term, 3);
  for (const line of history) {
    const tokens = words(mask(line));
    for (let i = 0; i < tokens.length; i++) {
      const match = previous && i > 0 && fold(tokens[i - 1].word) === fold(previous)
        && /^\s+$/.test(line.slice(tokens[i - 1].end, tokens[i].start));
      if (match || prefix.length >= 2) offer(tokens[i].word, match ? 8 : 1);
    }
  }
  const seen = new Set();
  return [...scores].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .map(([candidate]) => candidate).filter(candidate => !seen.has(fold(candidate)) && seen.add(fold(candidate))).slice(0, 3);
}

function spellTargets(text, cursor, terms) {
  const allowed = buildAllowedSet([...seed, ...terms]);
  return words(mask(text)).filter(token => token.word.length >= 3 && !/^[A-ZÄÖÜ]+$/.test(token.word)
    && !(cursor > token.start && cursor <= token.end) && !isKnownWord(token.word, allowed)).slice(-240);
}

function allowsRemoteTyping({ id, name, root, workspace, private: isPrivate }, config) {
  return Boolean(id && !isPrivate && Array.isArray(config?.never_send)
    && !require('./routing.ts').privateProject({ project: id, project_aliases: [name, root, workspace] }, config));
}

function phrase(content, prefix) {
  const match = /^[ \t\p{L}\p{M}\d,'’.-]+/u.exec(String(content || '').slice(0, 100))?.[0] || '';
  if (prefix && /^\s/.test(match)) return '';
  const result = (prefix + match).trim().slice(0, 64);
  return result.length > prefix.length && /\p{L}/u.test(result) ? result : '';
}

function localPhrase(content, prefix, prompt, preferClause) {
  // After a typed space, require the model to start a new word in its continuation.
  if ((!prefix && !/^[ \t]/.test(content)) || !/^\p{L}/u.test(content.trimStart())) return '';
  const result = phrase(content.split(/(?<=[.!?])\s/, 1)[0], prefix);
  if (!result || /\p{N}/u.test(result.slice(prefix.length))) return '';

  const source = ` ${words(prompt).map(({ word }) => fold(word)).join(' ')} `;
  const tokens = words(result).map(({ word }) => fold(word));
  const seen = new Set();
  for (let i = 0; i + 2 < tokens.length; i++) {
    const part = tokens.slice(i, i + 3).join(' ');
    if (source.includes(` ${part} `) || seen.has(part)) return '';
    seen.add(part);
  }
  const parts = result.split(/\s+/);
  // Prefer a complete short clause to cutting off the next one after six words.
  if (preferClause && parts.length > 6) {
    const boundary = parts.findIndex((word, i) => i > 0 && /^(?:and|but|und|aber)$/i.test(word));
    if (boundary > 0 && boundary <= 6) return parts.slice(0, boundary).join(' ');
  }
  return parts.slice(0, 6).join(' ');
}

class TypingAssist {
  model: any;
  cache: string;
  pending: Map<any, any>;
  id: number;
  grammarRetryAt: number;
  worker?: any;
  pauseUntil?: number;
  lastRemoteAt?: number;
  constructor() {
    this.model = new LocalDecisionManager({ role: 'typing', idleTimeoutMs: 45000 });
    this.cache = path.join(resolveLocalDecisionDir(), 'dictionaries');
    this.pending = new Map();
    this.id = 0;
    this.grammarRetryAt = 0;
  }
  spell(payload, signal) {
    signal?.throwIfAborted();
    if (!this.worker) {
      const ext = extensionRoot();
      const workerFile = [
        path.join(ext, 'lib', 'spell-worker.js'),
        path.join(ext, 'out', 'lib', 'spell-worker.js'),
        path.join(ext, 'lib', 'spell-worker.ts'),
      ].find((p) => fs.existsSync(p)) || path.join(ext, 'lib', 'spell-worker.ts');
      this.worker = new Worker(workerFile, { workerData: this.cache });
      this.worker.on('message', ({ id, result, error }) => {
        const finish = this.pending.get(id);
        this.pending.delete(id);
        finish?.(error ? new Error(error) : null, result);
      });
      const stop = error => {
        for (const finish of this.pending.values()) finish(error);
        this.pending.clear();
        this.worker = null;
      };
      this.worker.on('error', stop);
      this.worker.on('exit', () => { if (this.worker === worker) stop(new Error('Spell checker stopped.')); });
      const worker = this.worker;
      worker.unref();
    }
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const worker = this.worker;
      const abort = () => {
        this.pending.delete(id);
        worker.postMessage({ id, cancel: true });
        reject(signal.reason);
      };
      signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(id, (error, value) => {
        signal?.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(value);
      });
      worker.postMessage({ ...payload, id });
    });
  }
  async grammar(text, language, signal) {
    if (Date.now() < this.grammarRetryAt) return [];
    try {
      const response = await fetch('http://127.0.0.1:8081/v2/check', {
        method: 'POST', redirect: 'error', body: new URLSearchParams({ text, language, ...(language === 'auto' ? { preferredVariants: 'en-US,de-DE' } : {}) }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(1600)]),
      });
      if (!response.ok) throw new Error(`LanguageTool returned HTTP ${response.status}.`);
      this.grammarRetryAt = 0;
      const { matches }: any = await response.json();
      return (matches || []).slice(0, 30).flatMap(({ offset, length, message, replacements }) =>
        Number.isInteger(offset) && Number.isInteger(length) && offset >= 0 && length > 0 && offset + length <= text.length
          && text.slice(offset, offset + length).trim()
          ? [{ start: offset, end: offset + length, grammar: String(message).slice(0, 240), suggestions: (replacements || []).slice(0, 5).map(item => String(item.value).slice(0, 120)) }]
          : []);
    } catch (error) {
      if (!signal?.aborted) this.grammarRetryAt = Date.now() + GRAMMAR_RETRY_MS;
      throw error;
    }
  }
  availableMemory() {
    return availableMemoryBytes();
  }
  async complete(text, target, prefs, signal, remote, bestWord = '') {
    const suffix = text.slice(-1200);
    // Reserve room for loading the weights once. A resident model already occupies that memory.
    const minimumFree = this.model.server?.modelId === prefs.model ? 1 : this.model.modelById(prefs.model).ramGb;
    if (prefs.model !== 'off' && Date.now() >= (this.pauseUntil || 0) && this.availableMemory() >= minimumFree * 1024 ** 3 && this.model.isModelInstalled(prefs.model)) {
      try {
        // Qwen3.5 copied topics from the old examples. Anchor partial words
        // with a project term and let the model generate its own word boundary.
        const modern = prefs.model.startsWith('qwen3.5-');
        const tail = modern && target.prefix && bestWord.startsWith(target.prefix) ? bestWord.slice(target.prefix.length) : '';
        const prompt = (modern ? '' : PROMPT_EXAMPLES) + suffix.trimEnd() + tail;
        const content = await this.model.complete(prompt, { modelId: prefs.model, signal });
        if (tail && !/^[ \t]/.test(content)) return bestWord;
        const result = localPhrase(tail + content, target.prefix, prompt, modern);
        if (result) return result;
      } catch { signal.throwIfAborted(); }
    }
    if (prefs.fallback === 'off' || !remote || Date.now() - (this.lastRemoteAt || 0) < 4000) return '';
    signal.throwIfAborted();
    const { redact } = require('./routing.ts');
    if (redact(text) !== text) return '';
    const draft = mask(suffix);
    if (!draft.trim()) return '';
    this.lastRemoteAt = Date.now();
    const messages = [
      { role: 'system', content: 'Continue the draft with only the missing characters or next few words in its language. No explanation, quotes or markdown.' },
      { role: 'user', content: draft },
    ];
    const content = await remote(prefs.fallback, {
      messages, model: 'openai/gpt-oss-20b', reasoning_effort: 'low',
      max_tokens: 96, temperature: 0, timeout_ms: 2500, signal,
    });
    return phrase(content, target.prefix);
  }

  shedMemory() {
    this.pauseUntil = Date.now() + 15000;
    this.model.stop();
  }
  dispose() {
    this.model.stop();
    void this.worker?.terminate();
  }
}

module.exports = { DEFAULTS, preferences, availableMemoryBytes, suggestionsEnabled, predictions, spellTargets, suggestFromVocabulary, allowsRemoteTyping, TypingAssist };

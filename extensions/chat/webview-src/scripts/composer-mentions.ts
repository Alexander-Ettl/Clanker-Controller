'use strict';

// Shared typed composer mention & directive engine (UMD: webview window.ComposerMentions + Node require).
// Owns span-tracked entities (@file, @model, @council, @project, @chat, @context, @wt, @lane, @person, #pr/#issue/#branch/#commit, $skill),
// slash path-word guards, >= 32 KiB paste threshold, voice "add ..." mention resolution, and host prompt directive compilation.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.ComposerMentions = api;
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, () => {
  const PASTE_FOLD_BYTES = 32 * 1024;

  const CONTEXT_CHIPS = Object.freeze([
    { id: 'selection', token: '@selection', label: 'Selection', hint: 'Active editor selection & line range', kind: 'context' },
    { id: 'problems', token: '@problems', label: 'Problems', hint: 'Workspace errors & warnings from VS Code', kind: 'context' },
    { id: 'diff', token: '@diff', label: 'Git diff', hint: 'Current working tree diff against HEAD', kind: 'context' },
    { id: 'terminal', token: '@terminal', label: 'Terminal', hint: 'Active terminal & recent shell output', kind: 'context' },
    { id: 'view', token: '@view', label: 'Live view', hint: 'Latest CAD render, video frame grab, or contact sheet', kind: 'context' },
  ]);

  const CONTEXT_BY_ID = new Map(CONTEXT_CHIPS.map((c) => [c.id, c]));

  /**
   * Returns true when a leading `/...` token looks like a filesystem path (e.g. `/home/user`, `/src/app.ts`, `/tmp/a.log`)
   * rather than a slash command, so the `/` command menu does not hijack pasted or typed Unix paths.
   */
  function isPathWord(raw) {
    const text = String(raw || '').trim();
    if (!text.startsWith('/')) return false;
    const body = text.slice(1);
    if (!body) return false;
    if (body.includes('/') || body.includes('\\') || body.includes('..')) return true;
    if (/\.[a-z0-9]{1,8}$/i.test(body)) return true;
    return false;
  }

  function slugModelToken(labelOrId) {
    return String(labelOrId || '')
      .trim()
      .replace(/^[^:]+:/, '')
      .replace(/\s+/g, '-')
      .replace(/[^A-Za-z0-9._-]+/g, '')
      .replace(/^-+|-+$/g, '');
  }

  function normalizeModelWords(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9.]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  /** Fuzzy-matches a model query against the available model catalog (same semantics as clanker-agent.js). */
  function matchModels(query, catalog = []) {
    const q = String(query || '').trim();
    const list = (Array.isArray(catalog) ? catalog : []).filter((m) => m && m.id && m.id !== 'auto' && m.agent !== 'auto');
    if (!q) return list.slice(0, 8);
    const low = q.toLowerCase();
    const words = normalizeModelWords(q);
    const scored = [];
    for (const entry of list) {
      const id = String(entry.id || '').toLowerCase();
      const label = String(entry.label || '').toLowerCase();
      const model = String(entry.model || '').toLowerCase();
      const agent = String(entry.agent || '').toLowerCase();
      const token = slugModelToken(entry.label || entry.id).toLowerCase();
      const hay = `${label} ${id} ${model} ${agent} ${token}`;
      let score = 0;
      if (token === low || id === low || label === low || model === low) score = 200;
      else if (token.startsWith(low) || label.startsWith(low) || id.startsWith(low)) score = 140;
      else if (words.length && words.every((w) => hay.includes(w))) score = 100 - Math.min(30, label.length / 4);
      else if (hay.includes(low)) score = 60;
      if (score > 0) scored.push([entry, score]);
    }
    scored.sort((a, b) => b[1] - a[1]);
    return scored.map(([entry]) => entry);
  }

  /**
   * Caps a ranked model list for the `@` menu without letting one provider crowd out the rest: the same model is offered by
   * several providers (Claude Sonnet through Claude Code and through Antigravity), and five effort levels of the first one
   * used to fill the whole list. Keeps the ranking order, at most `perAgent` per provider and `total` overall.
   */
  function limitModelMatches(hits, { perAgent = 5, total = 12 } = {}) {
    const seen = new Map();
    const out = [];
    for (const entry of Array.isArray(hits) ? hits : []) {
      const n = seen.get(entry.agent) || 0;
      if (n >= perAgent) continue;
      seen.set(entry.agent, n + 1);
      out.push(entry);
      if (out.length >= total) break;
    }
    return out;
  }

  function modelTokenFor(entry) {
    if (!entry) return '';
    return `@${slugModelToken(entry.label || entry.id || entry.model)}`;
  }

  /**
   * Detects active mention trigger at caret:
   * - `@query` (supports spaces only inside quoted `@"..."` or right after `@` for non-space tokens)
   * - `#query` (PR / Issue / Branch / Commit lookup)
   * - `$query` (Skill lookup)
   */
  function triggerAtCaret(text, caret) {
    const pos = Math.max(0, Math.min(Number.isFinite(caret) ? caret : String(text || '').length, String(text || '').length));
    const before = String(text || '').slice(0, pos);
    // Avoid triggering inside email addresses (word char immediately before @) or URL fragments (non-space before #)
    const m = /(^|[\s([{"'])([@#$])([^\s@#$]*)$/.exec(before);
    if (!m) return null;
    const sigil = m[2];
    const query = m[3] || '';
    const start = pos - query.length - 1;
    return { sigil, query, start, end: pos };
  }

  /** Parses GitHub PR or Issue URLs (used for paste-to-chip and inline URL recognition). */
  function parseGitHubRefUrl(raw) {
    const text = String(raw || '').trim();
    const m = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(pull|issues)\/(\d+)(?:[/?#].*)?$/i.exec(text);
    if (!m) return null;
    return {
      kind: m[3].toLowerCase() === 'pull' ? 'pr' : 'issue',
      owner: m[1],
      repo: m[2],
      number: Number(m[4]),
      url: `https://github.com/${m[1]}/${m[2]}/${m[3].toLowerCase()}/${m[4]}`,
      token: `#${m[4]}`,
    };
  }

  function escapeRegex(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Tracks typed composer entities as non-overlapping spans inside a plain `<textarea>`.
   * Survives arbitrary user edits by re-locating each entity's token nearest its previous offset.
   */
  function createMentionStore() {
    let entries = []; // { id, kind, token, label, meta, start, end }
    const makeId = (kind, token) => `${kind}:${String(token || '').toLowerCase()}`;

    function add(entity) {
      if (!entity || !entity.token) return null;
      const kind = entity.kind || 'file';
      const token = String(entity.token);
      const id = entity.id || makeId(kind, token);
      const existing = entries.find((e) => e.id === id);
      if (existing) {
        existing.label = entity.label || existing.label;
        existing.meta = { ...(existing.meta || {}), ...(entity.meta || {}) };
        if (Number.isFinite(entity.start)) existing.start = entity.start;
        if (Number.isFinite(entity.end)) existing.end = entity.end;
        return existing;
      }
      const next = {
        id,
        kind,
        token,
        label: entity.label || token.replace(/^[@#$]/, ''),
        meta: entity.meta ? { ...entity.meta } : {},
        start: Number.isFinite(entity.start) ? entity.start : -1,
        end: Number.isFinite(entity.end) ? entity.end : -1,
      };
      entries.push(next);
      return next;
    }

    function remove(idOrToken) {
      const before = entries.length;
      entries = entries.filter((e) => e.id !== idOrToken && e.token !== idOrToken);
      return entries.length !== before;
    }

    function clear() { entries = []; }

    function list() { return entries.slice(); }

    function serialize() {
      return entries.map(({ id, kind, token, label, meta }) => ({ id, kind, token, label, meta }));
    }

    function restore(saved) {
      entries = [];
      for (const item of Array.isArray(saved) ? saved : []) {
        if (typeof item === 'string') {
          add({ kind: 'file', token: item.startsWith('@') ? item : `@${item}`, label: item.replace(/^@/, '') });
        } else if (item && item.token) {
          add(item);
        }
      }
    }

    /** Re-syncs tracked entities against current textarea text and computes exact non-overlapping spans. */
    function syncWithText(text, { contacts = [] } = {}) {
      const value = String(text || '');
      let changed = false;
      const kept = [];
      const spans = [];
      for (const entry of entries) {
        const tok = entry.token;
        if (!tok) { changed = true; continue; }
        let idx = -1;
        if (entry.start >= 0 && value.slice(entry.start, entry.start + tok.length) === tok) {
          idx = entry.start;
        } else {
          // Find occurrence nearest previous start
          let pos = value.indexOf(tok);
          let best = -1;
          let bestDist = Infinity;
          while (pos >= 0) {
            const leftOk = pos === 0 || /[\s([{"']/.test(value[pos - 1]);
            const rightOk = pos + tok.length === value.length || /[\s.,;:!?)\]}"']/.test(value[pos + tok.length]);
            if (leftOk && rightOk) {
              const dist = entry.start >= 0 ? Math.abs(pos - entry.start) : pos;
              if (dist < bestDist) { bestDist = dist; best = pos; }
            }
            pos = value.indexOf(tok, pos + 1);
          }
          idx = best;
        }
        if (idx < 0) {
          changed = true;
          continue;
        }
        entry.start = idx;
        entry.end = idx + tok.length;
        kept.push(entry);
        spans.push({ start: entry.start, end: entry.end, kind: entry.kind, token: entry.token, label: entry.label, entity: entry });
      }
      entries = kept;
      // Also recognize standalone typed context chips, #123 PR refs, $skills, and known @person handles
      const contactHandles = new Set((Array.isArray(contacts) ? contacts : []).map((c) => String(c?.handle || '').toLowerCase()).filter(Boolean));
      const autoRe = /(^|[\s([{"'])(@(?:selection|problems|diff|terminal|view|council)\b|#[1-9]\d{0,6}\b|\$[a-z0-9][a-z0-9_-]{1,40}\b|@[A-Za-z][A-Za-z0-9._-]{1,39}\b)/gi;
      let m;
      while ((m = autoRe.exec(value))) {
        const tok = m[2];
        const start = m.index + m[1].length;
        const end = start + tok.length;
        if (spans.some((s) => !(end <= s.start || start >= s.end))) continue;
        let kind = '';
        if (tok.toLowerCase() === '@council') kind = 'council';
        else if (/^@(?:selection|problems|diff|terminal|view)$/i.test(tok)) kind = 'context';
        else if (tok.startsWith('#')) kind = 'pr';
        else if (tok.startsWith('$')) kind = 'skill';
        else if (tok.startsWith('@') && contactHandles.has(tok.slice(1).toLowerCase())) kind = 'person';
        if (!kind) continue;
        spans.push({ start, end, kind, token: tok, label: tok.slice(1), entity: null });
      }
      spans.sort((a, b) => a.start - b.start);
      // Guarantee strict non-overlap for .typing-mirror rendering
      const clean = [];
      let cursor = 0;
      for (const s of spans) {
        if (s.start < cursor) continue;
        clean.push(s);
        cursor = s.end;
      }
      return { changed, entities: entries.slice(), spans: clean };
    }

    /** Finds a tracked entity immediately before `caret` for atomic Backspace removal. */
    function entityBeforeCaret(text, caret) {
      const value = String(text || '');
      const pos = Number.isFinite(caret) ? caret : 0;
      const { spans } = syncWithText(value);
      for (const span of spans) {
        if (span.end === pos || (span.end + 1 === pos && value[span.end] === ' ')) {
          return { start: span.start, end: pos, span };
        }
      }
      return null;
    }

    return { add, remove, clear, list, serialize, restore, syncWithText, entityBeforeCaret };
  }

  /**
   * Detects explicit or natural-language post-turn handoff/share intents like:
   * - "share with @Sam" / "send this to @Sam" / "teile das mit @Sam"
   * - "when you're done, ask DOTS about it" / "ask @Research-Dot about this"
   * - "send a message to Jonas via ClankerController" / "message Jonas" / "tell Jonas"
   * Returns `{ handle, name, contact, mode: 'ask'|'send', autoSend, phrase }` or null.
   * Human shares are NEVER auto-sent; connected 24/7 agents (Dots) default to `autoSend: true`
   * (user can toggle to confirm-first on the composer chip; private projects always block).
   */
  function detectShareDirective(text, contacts = []) {
    const raw = String(text || '');
    if (!raw) return null;
    // Strip fenced code blocks so examples inside code never trigger handoff chips.
    const clean = raw.replace(/```[\s\S]*?```/g, ' ');
    const list = Array.isArray(contacts) ? contacts : [];
    const findContact = (token) => {
      const low = String(token || '').trim().replace(/^@+/, '').toLowerCase();
      if (!low) return null;
      return list.find((c) =>
        String(c.handle || '').toLowerCase() === low
        || String(c.name || '').toLowerCase() === low
      ) || null;
    };
    const defaultAgent = () => list.find((c) => c && c.kind === 'agent') || null;
    const isDotKeyword = (word) => /^(?:dots?|my[\s-]+dot)$/i.test(String(word || '').trim());
    const makeResult = (handle, contact, phrase, mode) => {
      const resolved = contact || (isDotKeyword(handle) ? defaultAgent() : null);
      const isAgent = Boolean(resolved ? resolved.kind === 'agent' : isDotKeyword(handle));
      return {
        handle: resolved?.handle || handle,
        name: resolved?.name || handle,
        contact: resolved,
        kind: isAgent ? 'agent' : 'person',
        mode: mode === 'ask' ? 'ask' : 'send',
        autoSend: Boolean(resolved && resolved.kind === 'agent'),
        phrase,
      };
    };

    // 1. Explicit @handle directive (works even before the contact is added).
    const atRe = /\b(share(?:\s+(?:this|it|the\s+(?:result|answer|reply|summary|output|pr)))?\s+with|send(?:\s+(?:a\s+message|this|it|the\s+(?:result|answer|reply|summary|output|pr)))?\s+to|forward(?:\s+(?:this|it))?\s+to|hand(?:\s+(?:this|it))?\s+off\s+to|ask|message|tell|ping|notify|teile(?:\s+(?:das|die\s+antwort|das\s+ergebnis))?\s+mit|schick(?:e)?(?:\s+(?:das|es|eine\s+nachricht))?\s+an|frag(?:e)?|schreib(?:e)?|sag(?:e)?|benachrichtige)\s+@([A-Za-z0-9][A-Za-z0-9._-]{0,39})\b/i;
    const atMatch = atRe.exec(clean);
    if (atMatch) {
      const verb = atMatch[1].toLowerCase();
      const handle = atMatch[2];
      const mode = /^(?:ask|frag)/i.test(verb) ? 'ask' : 'send';
      return makeResult(handle, findContact(handle), atMatch[0], mode);
    }

    // 2. Natural-language directive matching a known contact name/handle or "DOTS" / "my Dot".
    const targets = [];
    const seen = new Set();
    for (const c of list) {
      for (const candidate of [c?.name, c?.handle]) {
        const s = String(candidate || '').trim();
        if (s.length >= 2 && !seen.has(s.toLowerCase())) {
          seen.add(s.toLowerCase());
          targets.push({ label: s, contact: c });
        }
      }
    }
    for (const kw of ['my Dot', 'the Dot', 'DOTS', 'Dot']) {
      if (!seen.has(kw.toLowerCase())) {
        seen.add(kw.toLowerCase());
        targets.push({ label: kw, contact: defaultAgent() });
      }
    }
    // Longest names first so "Research Dot" matches before "Dot".
    targets.sort((a, b) => b.label.length - a.label.length);
    if (!targets.length) return null;
    const targetAlt = targets.map((t) => escapeRegex(t.label)).join('|');
    const nlRe = new RegExp(
      `\\b(share(?:\\s+(?:this|it|the\\s+(?:result|answer|reply|summary|output|pr)))?\\s+with|send(?:\\s+(?:a\\s+message|this|it|the\\s+(?:result|answer|reply|summary|output|pr)))?\\s+to|forward(?:\\s+(?:this|it))?\\s+to|hand(?:\\s+(?:this|it))?\\s+off\\s+to|ask|message|ping|notify|teile(?:\\s+(?:das|die\\s+antwort|das\\s+ergebnis))?\\s+mit|schick(?:e)?(?:\\s+(?:das|es|eine\\s+nachricht))?\\s+an|frag(?:e)?|schreib(?:e)?)\\s+(${targetAlt})(?=$|[\\s.,;:!?)'"])`,
      'gi',
    );
    let nlMatch;
    while ((nlMatch = nlRe.exec(clean))) {
      const verb = nlMatch[1].toLowerCase();
      const matchedLabel = nlMatch[2];
      // Without `@`, require a multi-word target ("my Dot", "Research Dot") or an uppercase first letter ("DOTS", "Dot", "Jonas")
      // so lowercase prose like "ask dot notation" or "ask will it work" never triggers an auto-handoff.
      if (!/\s/.test(matchedLabel) && !/^[A-ZÄÖÜ]/.test(matchedLabel)) continue;
      const mode = /^(?:ask|frag)/i.test(verb) ? 'ask' : 'send';
      const hit = targets.find((t) => t.label.toLowerCase() === matchedLabel.toLowerCase());
      return makeResult(hit?.contact?.handle || matchedLabel, hit?.contact || null, nlMatch[0], mode);
    }
    return null;
  }

  /**
   * Resolves spoken dictation phrases like:
   *   "add style.css", "add Claude Opus 5.5", "add Sam", "add council", "füge main.js hinzu"
   * into non-destructive mention suggestion pills for the composer.
   */
  function extractVoiceMentionCandidates(text, { files = [], models = [], contacts = [], skills = [], worktrees = [] } = {}) {
    const raw = String(text || '');
    if (!raw.trim()) return [];
    const out = [];
    const seenSpan = new Set();
    // Match English "add <phrase>" or German "füge <phrase> hinzu" / "ergänze <phrase>"
    const re = /\b(?:add|mention|ask|include|with)\s+([A-Za-z0-9_./:-]+(?:\s+[A-Za-z0-9_.-]+){0,3})/gi;
    let m;
    while ((m = re.exec(raw))) {
      const verb = m[0].split(/\s+/)[0].toLowerCase();
      const tail = m[1].trim();
      const fullStart = m.index;
      const words = tail.split(/\s+/);
      // Try longest prefix down to 1 word so "add Claude Opus 5.5 about this" matches "Claude Opus 5.5"!
      let matched = null;
      for (let len = words.length; len >= 1; len--) {
        const cand = words.slice(0, len).join(' ').replace(/[.,;:!?]+$/, '');
        if (!cand || cand.length < 2) continue;
        const low = cand.toLowerCase();

        // 1. Council
        if (low === 'council' || low === 'the council') {
          matched = { kind: 'council', token: '@council', label: 'Council (3 vendors)', phraseLen: words.slice(0, len).join(' ').length };
          break;
        }
        // 2. Context keywords
        if (CONTEXT_BY_ID.has(low)) {
          const ctx = CONTEXT_BY_ID.get(low);
          matched = { kind: 'context', token: ctx.token, label: ctx.label, phraseLen: words.slice(0, len).join(' ').length };
          break;
        }
        // 3. Exact or strong model match (at least 2 chars; avoid matching generic English words like "auto" or "high")
        if (len >= 2 || /^(?:claude|opus|sonnet|haiku|codex|gpt|gemini|neon|argon|hydrogen|sol|astra)/i.test(cand)) {
          const hits = matchModels(cand, models);
          if (hits.length) {
            const top = hits[0];
            matched = {
              kind: 'model',
              token: modelTokenFor(top),
              label: top.label || top.id,
              meta: { modelId: top.id, agent: top.agent, model: top.model, effort: top.effort || null },
              phraseLen: words.slice(0, len).join(' ').length,
            };
            break;
          }
        }
        // 4. Contacts (@person)
        const contact = (contacts || []).find((c) => {
          const h = String(c.handle || '').toLowerCase();
          const n = String(c.name || '').toLowerCase();
          return (h && h === low) || (n && n === low);
        });
        if (contact) {
          matched = {
            kind: 'person',
            token: `@${contact.handle}`,
            label: contact.name || contact.handle,
            meta: { handle: contact.handle, name: contact.name },
            phraseLen: words.slice(0, len).join(' ').length,
          };
          break;
        }
        // 5. Files (only when verb is add/mention/include or looks like a filename with dot/slash)
        if (verb !== 'ask' && (cand.includes('.') || cand.includes('/') || files.some((f) => f.split('/').pop().toLowerCase() === low))) {
          const fileHit = (files || []).find((f) => {
            const fLow = f.toLowerCase();
            return fLow === low || fLow.endsWith('/' + low) || fLow.split('/').pop() === low;
          });
          if (fileHit) {
            matched = {
              kind: 'file',
              token: `@${fileHit}`,
              label: fileHit.split('/').pop(),
              meta: { path: fileHit },
              phraseLen: words.slice(0, len).join(' ').length,
            };
            break;
          }
        }
        // 6. Skills
        const skillHit = (skills || []).find((s) => String(s.name || s).toLowerCase() === low);
        if (skillHit && verb !== 'ask') {
          const name = String(skillHit.name || skillHit);
          matched = { kind: 'skill', token: `$${name}`, label: name, meta: { name }, phraseLen: words.slice(0, len).join(' ').length };
          break;
        }
        // 7. Worktrees
        const wtHit = (worktrees || []).find((w) => String(w.branch || '').toLowerCase() === low);
        if (wtHit && verb !== 'ask') {
          matched = { kind: 'worktree', token: `@wt:${wtHit.branch}`, label: wtHit.branch, meta: { branch: wtHit.branch, path: wtHit.path }, phraseLen: words.slice(0, len).join(' ').length };
          break;
        }
      }
      if (!matched) {
        re.lastIndex = fullStart + verb.length + 1;
        continue;
      }
      const replaceStart = verb === 'add' ? fullStart : fullStart + verb.length + 1;
      const replaceEnd = fullStart + verb.length + 1 + matched.phraseLen;
      re.lastIndex = replaceEnd;
      const key = `${replaceStart}:${replaceEnd}`;
      if (seenSpan.has(key)) continue;
      seenSpan.add(key);
      out.push({
        start: replaceStart,
        end: replaceEnd,
        raw: raw.slice(replaceStart, replaceEnd),
        kind: matched.kind,
        token: matched.token,
        label: matched.label,
        meta: matched.meta || {},
      });
      if (out.length >= 6) break;
    }
    return out;
  }

  /**
   * Builds compact, deterministic host prompt directives from typed mentions on a submitted turn.
   * Keeps the user's visible message clean while giving the active model exact tool targets & context.
   */
  function buildMentionDirectives({ text = '', entities = [], models = [], resolvedRefs = [], resolvedContexts = [], resolvedProjects = [], resolvedChats = [], resolvedWorktrees = [], resolvedClips = [], resolvedTimecodes = [], resolvedShots = [], videoHarness = null, shareIntent = null } = {}) {
    const sections = [];
    const list = Array.isArray(entities) ? entities : [];

    // 1. @model & @council -> clanker-load-agent / parallel fan-out directives
    const modelEntities = [];
    const seenModelIds = new Set();
    const wantsCouncil = /(?:\B[@$]council\b|^use skill council[ \t]*$)/im.test(text)
      || list.some(e => e.kind === 'council' || (e.kind === 'skill' && e.meta?.name === 'council'));
    for (const e of list) {
      if (e.kind !== 'model') continue;
      const target = e.meta?.agent && e.meta?.model
        ? { agent: e.meta.agent, model: e.meta.model, effort: e.meta.effort || null, label: e.label || e.meta.model }
        : matchModels(e.meta?.modelId || e.label || e.token.slice(1), models)[0];
      if (!target) continue;
      const key = `${target.agent}:${target.model}:${target.effort || ''}`;
      if (seenModelIds.has(key)) continue;
      seenModelIds.add(key);
      modelEntities.push(target);
    }
    // Resolve typed model tokens alongside picker mentions without re-resolving a picked token.
    const pickedTokens = new Set(list.filter(e => e.kind === 'model').map(e => String(e.token || '').toLowerCase()));
    const tokenRe = /(^|[\s([{"'])@([A-Za-z][A-Za-z0-9._:-]{2,48})\b/g;
    let m;
    while ((m = tokenRe.exec(text))) {
      const rawTok = m[2];
      if (/^(?:selection|problems|diff|terminal|view|council|wt|lane|project|chat|clip|tc|shot)$/i.test(rawTok)) continue;
      if (rawTok.includes('/') || pickedTokens.has(`@${rawTok.toLowerCase()}`)) continue;
      const hits = matchModels(rawTok.replace(/-/g, ' '), models);
      if (hits.length === 1 || (hits.length && slugModelToken(hits[0].label).toLowerCase() === rawTok.toLowerCase())) {
        const target = hits[0];
        const key = `${target.agent}:${target.model}:${target.effort || ''}`;
        if (!seenModelIds.has(key)) {
          seenModelIds.add(key);
          modelEntities.push(target);
        }
      }
    }

    const targets = modelEntities.map((m) => `"${m.agent}:${m.model}"${m.effort ? ` (effort: ${m.effort})` : ''} [${m.label}]`).join(', ');
    if (wantsCouncil) {
      sections.push(
        'MULTI-MODEL COUNCIL DIRECTIVE: Follow the `council` and `clanker-load-agent` skills. '
        + (targets ? `The user selected these council seats: ${targets}. ` : '')
        + 'Honor the user’s explicitly requested council models, including any named in the message. Use only that roster, with one independent seat per requested model and the requested effort. '
        + 'When there is no explicit roster, use the skill’s trusted Claude, Codex, and Gemini defaults. Report any unavailable requested seat. '
        + 'Start the reviewers in parallel, then synthesize their results.'
      );
    } else if (modelEntities.length >= 2) {
      sections.push(
        `PARALLEL MODEL DELEGATION DIRECTIVE: The user explicitly mentioned multiple models (${targets}). `
        + 'Use `clanker-agent start` (or `clanker-ctl agent delegate`) to query ALL of them in parallel with the user\'s question/context, wait for their results, and synthesize their responses clearly.'
      );
    } else if (modelEntities.length === 1) {
      const m = modelEntities[0];
      sections.push(
        `MODEL CONSULTATION DIRECTIVE (@${slugModelToken(m.label || m.model)}): The user asked to consult ${m.label || m.model}. `
        + `Use the \`clanker-load-agent\` skill via \`clanker-agent run --to "${m.agent}:${m.model}"${m.effort ? ` --effort ${m.effort}` : ''}\` (or \`clanker-ctl agent delegate\`) to get its independent response and include it in your answer.`
      );
    }

    // 2. #PR / #Issue / local branch or commit refs
    if (Array.isArray(resolvedRefs) && resolvedRefs.length) {
      const blocks = resolvedRefs.map((ref) => {
        const head = ref.kind === 'pr'
          ? `PR #${ref.number}: ${ref.title || ''}${ref.state ? ` [${ref.state}]` : ''}${ref.headRefName ? ` (${ref.headRefName} -> ${ref.baseRefName || 'main'})` : ''}`
          : ref.kind === 'issue'
            ? `Issue #${ref.number}: ${ref.title || ''}${ref.state ? ` [${ref.state}]` : ''}`
            : `${ref.kind || 'ref'} ${ref.label || ref.token || ''}: ${ref.title || ''}`;
        const extras = [
          ref.url ? `URL: ${ref.url}` : '',
          ref.author ? `Author: ${ref.author}` : '',
          Number.isFinite(ref.changedFiles) ? `Diff: +${ref.additions || 0} -${ref.deletions || 0} across ${ref.changedFiles} files` : '',
          ref.body ? `Summary: ${String(ref.body).trim().slice(0, 800)}` : '',
        ].filter(Boolean).join('\n');
        return [head, extras].filter(Boolean).join('\n');
      });
      sections.push(`REFERENCED GITHUB / GIT ITEMS:\n${blocks.join('\n---\n')}`);
    }

    // 3. Live IDE & CAD context chips (@selection, @problems, @diff, @terminal, @view)
    if (Array.isArray(resolvedContexts) && resolvedContexts.length) {
      const blocks = resolvedContexts.map((ctx) => `[${ctx.token}] ${ctx.summary || ''}${ctx.content ? `\n${ctx.content}` : ''}`);
      sections.push(`ATTACHED LIVE WORKSPACE CONTEXT:\n${blocks.join('\n\n')}`);
    }

    // 4. Projects, chats, and worktrees/lanes
    if (Array.isArray(resolvedProjects) && resolvedProjects.length) {
      sections.push(`REFERENCED PROJECTS:\n${resolvedProjects.map((p) => `- ${p.name}: ${p.root}`).join('\n')}`);
    }
    if (Array.isArray(resolvedChats) && resolvedChats.length) {
      sections.push(`REFERENCED CHATS:\n${resolvedChats.map((c) => `- ${c.title} (${c.id})${c.excerpt ? `: ${c.excerpt}` : ''}`).join('\n')}`);
    }
    if (Array.isArray(resolvedWorktrees) && resolvedWorktrees.length) {
      sections.push(`REFERENCED WORKTREES / LANES:\n${resolvedWorktrees.map((w) => `- ${w.branch || w.label}: ${w.path || ''}${w.dirty ? ` (${w.dirty} dirty)` : ''}`).join('\n')}`);
    }

    // 4b. Video Media Bin clips (@clip), timecodes (@tc), shots (@shot), and VIDEO_HARNESS.md
    if (Array.isArray(resolvedClips) && resolvedClips.length) {
      sections.push(`REFERENCED MEDIA BIN CLIPS (read-only originals; never copy into git or overwrite):\n${resolvedClips.map((c) => {
        const meta = [c.probe?.width && c.probe?.height ? `${c.probe.width}x${c.probe.height}` : '', c.probe?.fps ? `${c.probe.fps}fps${c.probe.vfr ? ' VFR' : ''}` : '', c.probe?.duration ? `${c.probe.duration}s` : ''].filter(Boolean).join(' · ');
        return `- ${c.name} (${c.id})${meta ? ` [${meta}]` : ''}\n  Source: ${c.path}${c.proxyPath ? `\n  Proxy: ${c.proxyPath}` : ''}${c.transcriptPath ? `\n  Transcript: ${c.transcriptPath}` : ''}`;
      }).join('\n')}`);
    }
    if (Array.isArray(resolvedTimecodes) && resolvedTimecodes.length) {
      sections.push(`REFERENCED TIMECODES (@tc):\n${resolvedTimecodes.map((tc) => `- ${tc}`).join('\n')}`);
    }
    if (Array.isArray(resolvedShots) && resolvedShots.length) {
      sections.push(`REFERENCED SHOTS (@shot):\n${resolvedShots.map((s) => `- ${s.id} (${s.clipName || s.clipId}): [${s.start}s–${s.end}s] ${s.label || ''}`.trim()).join('\n')}`);
    }
    if (videoHarness?.text) {
      sections.push(`WORKSPACE VIDEO HARNESS SPEC (${videoHarness.name || 'VIDEO_HARNESS.md'}):\n${String(videoHarness.text).slice(0, 4000)}`);
    }

    // 5. Post-turn share / Dot handoff note (host-owned, never executed by the model!)
    if (shareIntent?.handle) {
      if (shareIntent.contact?.kind === 'agent' && shareIntent.autoSend !== false) {
        const verb = shareIntent.mode === 'ask' ? 'ask' : 'send to';
        sections.push(`HOST HANDOFF NOTICE: After you finish answering, Clanker Controller will automatically forward your redacted reply to ${shareIntent.name || shareIntent.handle} (24/7 agent) to ${verb} it. Write a clean, self-contained summary or question suitable for ${shareIntent.name || shareIntent.handle}; do NOT attempt to send external messages yourself.`);
      } else {
        sections.push(`HOST SHARE NOTICE: After you finish answering, Clanker Controller's host UI will offer the user a redacted confirmation bar to share your reply with @${shareIntent.handle}. Write a clean, self-contained reply suitable for sharing; do NOT attempt to send external messages yourself.`);
      }
    }

    return sections.join('\n\n');
  }

  return {
    PASTE_FOLD_BYTES,
    CONTEXT_CHIPS,
    isPathWord,
    slugModelToken,
    matchModels,
    limitModelMatches,
    modelTokenFor,
    triggerAtCaret,
    parseGitHubRefUrl,
    createMentionStore,
    detectShareDirective,
    extractVoiceMentionCandidates,
    buildMentionDirectives,
    escapeRegex,
  };
});

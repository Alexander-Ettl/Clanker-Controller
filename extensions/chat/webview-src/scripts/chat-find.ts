/* Find in chat: Ctrl+F (or the magnifier button) opens a small bar over the transcript; typing jumps to the nearest match,
   Enter / Down goes to the next one, Shift+Enter / Up to the previous one, Esc closes. Like a PDF viewer's find, but the
   conversation is paged: the host counts matches in the whole stored chat (lib/chat-find.js), the window counts the turns
   it already shows, and a match in history that was never loaded is fetched in one request from that turn on.

   Built to stay cheap while you jump around:
   - Nothing is re-rendered. Matches are painted with the CSS Custom Highlight API (ranges over the existing text nodes).
   - Each turn's searchable text is built once and cached; only turns that change (a streaming reply, a code block the
     highlighter re-renders) are read again, found by a MutationObserver that runs only while the bar is open.
   - Only the current match and the turns around the viewport are painted, on the next animation frame after a scroll.
   - Typing answers from the loaded turns at once; the host's count for older history follows a moment later. */
(function () {
  'use strict';

  const BLOCK = 'p, li, div, pre, h1, h2, h3, h4, h5, h6, td, th, blockquote, tr, dt, dd, summary';
  const ROOTS_ALL = '.msg-user-text, .msg-assistant .msg-body, .msg-attachments .attachment-name, .tool-card, .thought-title, .thought-body, .question-body';
  const ROOTS_REPLIES = '.msg-assistant .msg-body';
  const SKIP = 'button:not(.file-badge, .question-option, .tv-item, .tv-file), svg, .katex-mathml, [aria-hidden="true"], .msg-actions, .code-head, .code-copy, .tool-meta, .tool-time, .tool-state, .tv-head, .tv-num';
  const ALIASES_ALL = '.file-badge[data-path], .chat-image-card[data-path], a[data-external-url], .msg-attachments .attachment-chip, .tool-label[title], .tv-item[data-path], .tv-file[data-path]';
  const ALIASES_REPLIES = '.msg-assistant .msg-body .file-badge[data-path], .msg-assistant .msg-body .chat-image-card[data-path], .msg-assistant .msg-body a[data-external-url]';
  interface ChatFindHostApi {
    transcript: HTMLElement;
    post: (message: Record<string, any>) => void;
    releaseStick: () => void;
    loadFromTurn: (turn: number) => Promise<void>;
    toolSource?: (card: Element) => string | null | undefined;
    toolRecord?: (card: Element) => number | null | undefined;
    revealElement?: (target: Element | null) => void;
  }

  interface ChatFindHit {
    turn: number;
    k: number;
  }

  const space = (c: string): boolean => /\s/.test(c);
  const normalize = (text: unknown): string => String(text).toLowerCase().replace(/\s+/g, ' ');

  function createChatFind(api: ChatFindHostApi) {
    const { transcript } = api;
    const highlights = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function' ? CSS.highlights : null;

    const bar = document.createElement('div');
    bar.className = 'chat-find';
    bar.setAttribute('role', 'search');
    bar.hidden = true;
    bar.innerHTML = `
      <svg class="chat-find-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
      <input class="chat-find-input" type="text" placeholder="Find in chat" aria-label="Find in chat" maxlength="500" spellcheck="false" autocomplete="off">
      <button class="chat-find-filter" type="button" data-find="replies" aria-pressed="false" title="Search final reply text only (exclude tools, thoughts &amp; prompts)"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.25A1.75 1.75 0 0 1 4.75 2.5h6.5A1.75 1.75 0 0 1 13 4.25v5A1.75 1.75 0 0 1 11.25 11H6.5L3.5 13.5V11H4.75A1.75 1.75 0 0 1 3 9.25z"/></svg><span>Replies</span></button>
      <span class="chat-find-count" aria-live="polite"></span>
      <button class="chat-find-btn" type="button" data-find="prev" title="Previous match (Shift+Enter)" aria-label="Previous match"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg></button>
      <button class="chat-find-btn" type="button" data-find="next" title="Next match (Enter)" aria-label="Next match"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
      <button class="chat-find-btn" type="button" data-find="close" title="Close (Esc)" aria-label="Close find"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button>`;
    document.body.appendChild(bar);
    const pulse = document.createElement('div');
    pulse.className = 'chat-find-pulse';
    pulse.hidden = true;
    pulse.setAttribute('aria-hidden', 'true');
    pulse.addEventListener('animationend', () => { pulse.hidden = true; });
    document.body.appendChild(pulse);
    let revealTicket = 0;
    const input = bar.querySelector('.chat-find-input') as HTMLInputElement;
    const filterBtn = bar.querySelector('[data-find="replies"]') as HTMLButtonElement;
    const counter = bar.querySelector('.chat-find-count') as HTMLSpanElement;

    let needle = '';
    let repliesOnly = false;
    let generation = 0; // bumps on every new query; stale host answers and loads are dropped
    let hostTurns = new Map<number, number>(); // turn -> count in the stored chat (only used for turns the window has not loaded)
    let hostTools = new Map<number, number>(); // absolute record index -> matches beyond the card's preview
    let waitingTool: Element | null = null;
    let revealed: Element[] = [];
    let hostPending = false;
    let hits: ChatFindHit[] = []; // [{ turn, k }], oldest first
    let hitTurns = new Set<number>(); // turn indices that currently have matches (rebuilt in refresh)
    let current = -1;
    let loading = false;
    let jumpUntil = 0; // suppresses scroll-triggered gap loads while reveal() is jumping across the transcript
    let turnMap: Map<number, Element> | null = null; // turn -> .turn element, rebuilt when the transcript changes
    const texts = new WeakMap<Element, Record<string, any>>(); // .turn element -> { text, map }
    let restoreFocus: Element | null = null;

    const turns = () => {
      if (turnMap) return turnMap;
      turnMap = new Map();
      for (const group of transcript.querySelectorAll<HTMLElement>('.msg-group-user[data-user-index]')) {
        const turn = group.closest('.turn');
        if (turn) turnMap.set(Number(group.dataset.userIndex), turn);
      }
      return turnMap;
    };

    /** The turn's visible message text, lower case with whitespace collapsed, and where each character came from. */
    function textOf(turnEl) {
      const scope = repliesOnly ? 'replies' : 'all';
      let bucket = texts.get(turnEl);
      if (bucket?.[scope]) return bucket[scope];
      let text = '', pendingSpace = false, lastBlock = null;
      const map = [];
      for (const root of turnEl.querySelectorAll(repliesOnly ? ROOTS_REPLIES : ROOTS_ALL)) {
        pendingSpace = true;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const block = node.parentElement.closest(BLOCK) || root;
          if (block !== lastBlock) { pendingSpace = true; lastBlock = block; }
          const data = (node as Text).data;
          const lowerData = data.toLowerCase();
          const sameLen = lowerData.length === data.length;
          for (let i = 0; i < data.length; i++) {
            const code = data.charCodeAt(i);
            if (code <= 32 || (code >= 160 && space(data[i]))) { pendingSpace = true; continue; }
            if (pendingSpace && text) { text += ' '; map.push(node, i); }
            pendingSpace = false;
            if (sameLen) {
              text += lowerData[i];
              map.push(node, i);
            } else {
              const lower = data[i].toLowerCase();
              text += lower;
              for (let j = 0; j < lower.length; j++) map.push(node, i);
            }
          }
        }
      }
      const aliases = [...turnEl.querySelectorAll(repliesOnly ? ALIASES_REPLIES : ALIASES_ALL)].map((el) => {
        const label = el.querySelector('.attachment-name, .chat-image-caption') || el;
        const value = el.dataset.path || el.dataset.externalUrl || el._attachment?.path || el.title;
        return { label, value: normalize(value || ''), visible: normalize(label.textContent) };
      });
      const cards = repliesOnly ? [] : [...turnEl.querySelectorAll('.tool-card')];
      for (const card of cards) {
        const raw = api.toolSource?.(card);
        const output = card.querySelector('.tool-body');
        if (raw && output) aliases.push({ label: output, value: normalize(raw), visible: normalize(output.textContent) });
      }
      const entry = { text, map, aliases, cards };
      if (!bucket) { bucket = {}; texts.set(turnEl, bucket); }
      bucket[scope] = entry;
      return entry;
    }

    function countIn(text) {
      let count = 0;
      for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) count++;
      return count;
    }

    function extraMatches(entry) {
      const matches = entry.aliases.filter(({ value, visible }) => value.includes(needle) && !visible.includes(needle));
      for (const card of entry.cards) {
        const index = api.toolRecord?.(card);
        const count = hostTools.get(index) || 0;
        const label = card.querySelector('summary');
        if (label) for (let i = 0; i < count; i++) matches.push({ label, lazy: card });
      }
      return matches;
    }

    /** Every match in one turn as a Range, in document order. */
    function rangesIn(turnEl) {
      const entry = textOf(turnEl);
      const { text, map } = entry;
      const ranges = [];
      for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
        const end = at + needle.length - 1;
        try {
          const range = document.createRange();
          range.setStart(map[at * 2], map[at * 2 + 1]);
          range.setEnd(map[end * 2], map[end * 2 + 1] + 1);
          ranges.push({ range });
        } catch { /* the text changed under the cache; the observer rebuilds it */ }
      }
      for (const { label, lazy } of extraMatches(entry)) {
        const range = document.createRange();
        range.selectNodeContents(label);
        ranges.push({ range, lazy });
      }
      ranges.sort((a, b) => a.range.compareBoundaryPoints(Range.START_TO_START, b.range));
      return ranges;
    }

    function rebuildHits() {
      const loaded = turns();
      const counts = new Map();
      for (const [turn, el] of loaded) {
        const entry = textOf(el);
        const n = countIn(entry.text) + extraMatches(entry).length;
        if (n) counts.set(turn, n);
      }
      for (const [turn, n] of hostTurns) if (!loaded.has(turn)) counts.set(turn, n);
      const list = [];
      for (const turn of [...counts.keys()].sort((a, b) => a - b)) for (let k = 0; k < counts.get(turn); k++) list.push({ turn, k });
      return list;
    }

    /** The turn in the middle of what you are looking at: where a new search starts from. */
    function viewTurn() {
      const box = transcript.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      let best = -1;
      for (const [turn, el] of turns()) { if (el.getBoundingClientRect().top <= middle) best = Math.max(best, turn); }
      return best;
    }

    function renderCount() {
      const empty = !needle.trim();
      bar.classList.toggle('is-empty', !empty && !hits.length && !hostPending);
      counter.textContent = empty ? '' : loading ? '…' : hits.length ? `${current + 1} of ${hits.length}${hostPending ? '+' : ''}` : hostPending ? '…' : 'No results';
      for (const button of bar.querySelectorAll<HTMLButtonElement>('[data-find="prev"], [data-find="next"]')) button.disabled = !hits.length;
    }

    /** Re-reads the matches; keeps the current one if it still exists, else picks the nearest to `anchor`. */
    function refresh({ jump = false, anchor = null } = {}) {
      const previous = hits[current];
      hits = needle.trim() ? rebuildHits() : [];
      hitTurns = new Set(hits.map((hit) => hit.turn));
      current = previous ? hits.findIndex((hit) => hit.turn === previous.turn && hit.k === previous.k) : -1;
      if (current === -1 && hits.length) {
        const from = anchor ?? previous?.turn ?? viewTurn();
        const after = hits.findIndex((hit) => hit.turn >= from);
        // At the bottom of the chat nothing comes after: the nearest match is the latest one above.
        current = after === -1 ? hits.length - 1 : hits[after].turn === from ? after : Math.max(0, after - 1);
        jump = true;
      }
      renderCount();
      if (jump && current >= 0) void show(current);
      else paint();
    }

    function search(value) {
      needle = normalize(value.trim().slice(0, 500));
      generation++;
      hostTurns = new Map();
      hostTools = new Map();
      waitingTool = null;
      clearReveal();
      hostPending = Boolean(needle.trim());
      const anchor = hits[current]?.turn ?? null;
      hits = []; hitTurns = new Set(); current = -1;
      if (hostPending) api.post({ type: 'findInChat', query: value.trim().slice(0, 500), repliesOnly, requestId: generation });
      refresh({ jump: true, anchor });
    }

    function setRepliesOnly(next) {
      const value = Boolean(next);
      if (value === repliesOnly) return;
      repliesOnly = value;
      filterBtn.setAttribute('aria-pressed', String(repliesOnly));
      input.placeholder = repliesOnly ? 'Find in replies' : 'Find in chat';
      if (input.value.trim()) search(input.value);
      else renderCount();
    }

    /** The host's count for the whole stored chat. */
    function onResults(message) {
      if (message.requestId !== generation || bar.hidden) return;
      hostTurns = new Map(Array.isArray(message.turns) ? message.turns : []);
      hostTools = new Map((message.toolMatches || []).map(([, index, count]) => [index, count]));
      hostPending = false;
      refresh();
    }

    async function show(index) {
      let hit = hits[index];
      if (!hit) return;
      const same = (other) => other && other.turn === hit.turn && other.k === hit.k;
      const ticket = generation;
      let turnEl = turns().get(hit.turn);
      if (!turnEl) {
        loading = true; renderCount();
        api.releaseStick();
        await api.loadFromTurn(hit.turn);
        loading = false;
        if (ticket !== generation || !same(hits[current])) { renderCount(); return; }
        turnMap = null;
        refresh(); // the loaded turns now count from what is on screen; may move the current match to its real place
        hit = hits[current];
        turnEl = hit && turns().get(hit.turn);
        if (!turnEl) return;
      }
      const ranges = rangesIn(turnEl);
      const { range, lazy } = ranges[Math.min(hit.k, ranges.length - 1)] || {};
      clearReveal();
      if (range) {
        const target = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        api.revealElement?.(target);
        waitingTool = lazy || null;
        for (let el = target; el && el !== turnEl; el = el.parentElement) {
          if (!el.matches('details')) continue;
          el.classList.add('chat-find-reveal');
          revealed.push(el);
          if (el === lazy || !el.querySelector(':scope > summary')?.contains(target)) el.open = true;
        }
      }
      const viewport: Element | null = range?.startContainer.parentElement?.closest('.msg-clamp-viewport');
      viewport?.parentElement?.querySelector<HTMLElement>(':scope > .msg-clamp-toggle[aria-expanded="false"]')?.click(); // reveal this body, not a sibling quote
      reveal(range, turnEl);
      paint();
    }

    function clearReveal() {
      for (const el of revealed) el.classList.remove('chat-find-reveal');
      revealed = [];
    }

    /** The part of the transcript a reader can actually see: it can run under the top buttons and under the composer dock. */
    let topbarEl = null;
    let dockEl = null;
    function viewport() {
      const box = transcript.getBoundingClientRect();
      let top = box.top;
      let bottom = box.bottom;
      if (!topbarEl || !topbarEl.isConnected) topbarEl = document.querySelector('.topbar');
      const topbar = topbarEl?.getBoundingClientRect();
      if (topbar && topbar.height > 0 && topbar.bottom > top && topbar.bottom < bottom) top = topbar.bottom;
      if (!dockEl || !dockEl.isConnected) dockEl = document.querySelector('.compose-row');
      const dock = dockEl?.getBoundingClientRect();
      if (dock && dock.height > 0 && dock.top > top && dock.top < bottom) bottom = dock.top;
      return { top, bottom, mid: (top + bottom) / 2 };
    }

    /** Scrolls the match to the exact middle of the visible chat. Turns far away have estimated heights (content-visibility),
     *  so it looks again for a few frames until the position holds, then draws a short ring around the match. */
    function reveal(range, turnEl) {
      api.releaseStick();
      pulse.hidden = true;
      const ticket = ++revealTicket;
      let frames = 0;
      const place = () => {
        let target = range ? range.getBoundingClientRect() : turnEl.getBoundingClientRect();
        if (!target.height && !target.width) {
          // content-visibility: auto skips layout for off-screen turns; scroll the turn in first so the range has real geometry.
          jumpUntil = performance.now() + 180;
          turnEl.scrollIntoView({ block: 'center' });
          target = range ? range.getBoundingClientRect() : turnEl.getBoundingClientRect();
          if (!target.height && !target.width) return Infinity;
        }
        const view = viewport();
        const delta = target.top + target.height / 2 - view.mid;
        if (Math.abs(delta) > 1) {
          jumpUntil = performance.now() + 180;
          const before = transcript.scrollTop;
          transcript.scrollTop += delta;
          // At the very start or end of the chat the middle cannot be reached; the match is then as close as it gets.
          if (transcript.scrollTop === before) return 0;
        }
        return delta;
      };
      let steady = 0;
      const settle = () => {
        if (ticket !== revealTicket) return;
        const off = place();
        paint();
        steady = Math.abs(off) <= 1 ? steady + 1 : 0;
        if (steady < 4 && ++frames < 45) requestAnimationFrame(settle); // late layout (lazy turns, opened details) may still move it
        else showPulse(range);
      };
      settle();
    }

    /** A ring that grows out of the match and fades, so the eye finds it at once. */
    function showPulse(range) {
      if (!range || !range.startContainer.isConnected) return;
      const rect = range.getBoundingClientRect();
      const view = viewport();
      if (!rect.height || rect.bottom < view.top || rect.top > view.bottom) return;
      pulse.hidden = false;
      pulse.style.left = `${Math.round(rect.left - 6)}px`;
      pulse.style.top = `${Math.round(rect.top - 4)}px`;
      pulse.style.width = `${Math.round(rect.width + 12)}px`;
      pulse.style.height = `${Math.round(rect.height + 8)}px`;
      pulse.style.animation = 'none';
      void pulse.offsetWidth;
      pulse.style.animation = '';
    }

    let paintFrame = 0;
    function paint() {
      if (!highlights) return;
      cancelAnimationFrame(paintFrame);
      paintFrame = 0;
      if (bar.hidden || !hits.length) { highlights.delete('chat-find'); highlights.delete('chat-find-current'); return; }
      const box = transcript.getBoundingClientRect();
      const reach = box.height; // one screen above and below, so a scroll does not show unpainted matches
      const others = [];
      let currentRange = null;
      for (const [turn, el] of turns()) {
        if (!hitTurns.has(turn)) continue;
        const rect = el.getBoundingClientRect();
        const isCurrent = hits[current]?.turn === turn;
        if (!isCurrent && (rect.bottom < box.top - reach || rect.top > box.bottom + reach)) continue;
        const ranges = rangesIn(el);
        ranges.forEach(({ range }, k) => { if (isCurrent && k === Math.min(hits[current].k, ranges.length - 1)) currentRange = range; else others.push(range); });
      }
      highlights.set('chat-find', new Highlight(...others));
      const mine = currentRange ? new Highlight(currentRange) : new Highlight();
      mine.priority = 1;
      highlights.set('chat-find-current', mine);
    }
    const schedulePaint = () => { if (!paintFrame && !bar.hidden) paintFrame = requestAnimationFrame(paint); };

    function step(delta) {
      if (!hits.length) return;
      current = current === -1 ? 0 : (current + delta + hits.length) % hits.length;
      renderCount();
      void show(current);
    }

    // Turns that change are read again; a new or removed turn rebuilds the map. Quiet while the bar is closed.
    let recountTimer = 0;
    const observer = new MutationObserver((records) => {
      let changed = false;
      let needsHost = false;
      for (const record of records) {
        if (record.target === transcript) {
          turnMap = null;
          // Only re-ask the host when a live turn is appended at the end (not when historical chunks/gaps are inserted).
          if ([...record.addedNodes].some((n) => n.nodeType === 1 && (n as Element).matches?.('.turn') && !(n as Element).nextElementSibling)) {
            changed = true;
            needsHost = true;
          }
          continue;
        }
        const node = (record.target.nodeType === 1 ? record.target : record.target.parentElement) as Element | null;
        const turn = node?.closest?.('.turn');
        if (turn) { texts.delete(turn); changed = true; needsHost = true; }
        if (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].some((n) => n.nodeType === 1 && ((n as Element).matches?.('.turn, .msg-group-user') || (n as Element).querySelector?.('.msg-group-user')))) turnMap = null;
      }
      if (!changed || !needle.trim()) return;
      clearTimeout(recountTimer);
      recountTimer = setTimeout(() => {
        if (needsHost) api.post({ type: 'findInChat', query: input.value.trim().slice(0, 500), repliesOnly, requestId: generation });
        const jump = Boolean(waitingTool && api.toolRecord?.(waitingTool) == null);
        if (jump) waitingTool = null;
        refresh({ jump });
      }, 300);
    });

    function position() {
      const box = transcript.getBoundingClientRect();
      if (!topbarEl || !topbarEl.isConnected) topbarEl = document.querySelector('.topbar');
      const topbarRect = topbarEl?.getBoundingClientRect();
      const ceiling = topbarRect && topbarRect.height > 0 ? Math.max(box.top, topbarRect.bottom) : box.top;
      bar.style.top = `${Math.round(ceiling + 8)}px`;
      bar.style.right = `${Math.round(window.innerWidth - box.right + 14)}px`;
      bar.style.maxWidth = `${Math.max(200, Math.round(box.width - 28))}px`;
    }

    function open() {
      if (bar.hidden) {
        restoreFocus = document.activeElement;
        bar.hidden = false;
        position();
        observer.observe(transcript, { childList: true, subtree: true, characterData: true });
        transcript.addEventListener('scroll', schedulePaint, { passive: true });
        if (input.value) search(input.value);
      }
      input.focus();
      input.select();
    }

    function close() {
      if (bar.hidden) return;
      bar.hidden = true;
      pulse.hidden = true;
      revealTicket++;
      generation++;
      observer.disconnect();
      clearTimeout(recountTimer);
      transcript.removeEventListener('scroll', schedulePaint);
      hits = []; hitTurns = new Set(); current = -1; hostPending = false; loading = false;
      waitingTool = null;
      clearReveal();
      paint();
      if (restoreFocus?.isConnected && 'focus' in restoreFocus) (restoreFocus as HTMLElement).focus();
    }

    /** A different chat: nothing found so far belongs to it. */
    function reset() {
      turnMap = null;
      hostTurns = new Map();
      hostTools = new Map();
      if (!bar.hidden) { generation++; hits = []; hitTurns = new Set(); current = -1; if (input.value) search(input.value); else renderCount(); }
    }

    input.addEventListener('input', () => search(input.value));
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); step(1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); step(-1); }
      else if (event.key === 'Escape') { event.preventDefault(); close(); }
    });
    bar.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    });
    bar.addEventListener('mousedown', (event) => { if ((event.target as Element | null)?.closest('button')) event.preventDefault(); }); // keep the caret in the field
    bar.addEventListener('click', (event) => {
      const action = ((event.target as Element | null)?.closest('[data-find]') as HTMLElement | null)?.dataset.find;
      if (action === 'replies') setRepliesOnly(!repliesOnly);
      else if (action === 'prev') step(-1);
      else if (action === 'next') step(1);
      else if (action === 'close') close();
    });
    document.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); open(); }
      else if (!bar.hidden && event.key === 'F3') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
    }, true);
    window.addEventListener('resize', () => { if (!bar.hidden) position(); });

    return { open, close, reset, onResults, get isOpen() { return !bar.hidden; }, get isJumping() { return performance.now() < jumpUntil; }, get state() { return { hits: hits.length, current, pending: hostPending, loading, repliesOnly }; } };
  }

  window.createChatFind = createChatFind;
})();

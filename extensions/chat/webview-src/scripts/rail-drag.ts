'use strict';
// Pointer-driven drag and drop for the launcher rail's projects and project folders.
// HTML5 drag and drop felt clunky here. It showed a grey snapshot as the ghost, and VS Code's own drop overlay could take
// the drop. A folder group also swallowed every drop inside it, so a project could not be dragged back out. This module
// lifts the tile under the pointer instead and says in words what releasing will do ("Move out of Homework", "Hold to make
// a folder"). It highlights the target, springs collapsed folders open after a short hold and scrolls the rail near its
// edges. Escape, or dropping somewhere with no meaning, sends the tile back home.
(() => {
  const THRESHOLD = 5; // px the pointer travels before a press becomes a drag; a plain click still clicks
  const DWELL_MS = 520; // hold time before "make a folder" or "open this folder" becomes the drop
  const EDGE = 16; // px from the scroller's top or bottom edge (its fade) that scroll the rail; less than half a tile
  const EDGE_DELAY_MS = 220; // how long the pointer rests there before scrolling starts
  const motion = () => window.ClankerEffects?.motion ?? window.matchMedia('(prefers-reduced-motion: reduce)');
  const reduced = () => motion().matches;

  const ICONS = {
    into: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.6c0-.9.7-1.6 1.6-1.6h2.6l1.5 1.6h4.7c.9 0 1.6.7 1.6 1.6v5.6c0 .9-.7 1.6-1.6 1.6H3.6c-.9 0-1.6-.7-1.6-1.6z"/><path d="m6.2 8.6 1.8 1.8 1.8-1.8M8 10.4V6.2"/></svg>',
    out: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.6c0-.9.7-1.6 1.6-1.6h2.6l1.5 1.6h4.7c.9 0 1.6.7 1.6 1.6v5.6c0 .9-.7 1.6-1.6 1.6H3.6c-.9 0-1.6-.7-1.6-1.6z"/><path d="m6.2 8 1.8-1.8L9.8 8M8 6.2v4.2"/></svg>',
    group: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.6c0-.9.7-1.6 1.6-1.6h2.6l1.5 1.6h4.7c.9 0 1.6.7 1.6 1.6v5.6c0 .9-.7 1.6-1.6 1.6H3.6c-.9 0-1.6-.7-1.6-1.6z"/><path d="M8 6.4v4M6 8.4h4"/></svg>',
    chat: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.6c0-.9.7-1.6 1.6-1.6h7.8c.9 0 1.6.7 1.6 1.6v5.4c0 .9-.7 1.6-1.6 1.6H6.5L3.3 13v-2.4h-.8a1.6 1.6 0 0 1-1.6-1.6V3.6z" transform="translate(.8 0)"/><path d="M6.2 6.3h4.2M8.8 4.6l1.7 1.7-1.7 1.7"/></svg>',
    blocked: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m4.2 11.8 7.6-7.6"/></svg>',
    none: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m4.2 11.8 7.6-7.6"/></svg>',
  };

  /**
   * @param {{
   *   root: HTMLElement,
   *   scroller?: () => HTMLElement | null,
   *   pick: (el: Element) => null | { el: HTMLElement, key: string, mark?: Node, refind?: () => HTMLElement | null },
   *   resolve: (source: object, at: { x: number, y: number, el: Element | null, ready: (key: string) => boolean }) => null | {
   *     tone: 'into' | 'out' | 'group' | 'hold' | 'none', text: string, note?: string,
   *     marks?: Array<[Element, string]>, commit?: () => void, dwell?: { key: string, hint?: boolean, onReady?: () => void },
   *   },
   * }} options
   */
  interface RailDragPress {
    source: ClankerRailDragSource;
    x: number;
    y: number;
    id: number;
  }

  interface RailDragState {
    source: ClankerRailDragSource;
    ghost: HTMLDivElement;
    chip: HTMLSpanElement;
    caption: HTMLSpanElement;
    x: number;
    y: number;
    home: DOMRect;
    intent: ClankerRailDragIntent | null;
    marksKey: string;
    marks: Array<[HTMLElement, string]>;
    dwellKey: string;
    dwellReady: boolean;
    dwellTimer: ReturnType<typeof setTimeout> | number;
    scrollRaf: number;
    edgeSince?: number;
  }

  function create({ root, scroller, pick, resolve }: ClankerRailDragOptions) {
    let press: RailDragPress | null = null;
    let drag: RailDragState | null = null;

    const onDown = (event: PointerEvent): void => {
      if (event.button !== 0 || event.pointerType === 'touch' || drag) return;
      const target = event.target as Element | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"], .is-editing')) return;
      const source = target ? pick(target) : null;
      if (!source) return;
      press = { source, x: event.clientX, y: event.clientY, id: event.pointerId };
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onCancel, true);
    };

    const onMove = (event: PointerEvent): void => {
      if (!press || event.pointerId !== press.id) return;
      if (!drag) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < THRESHOLD) return;
        start();
      }
      event.preventDefault();
      drag.x = event.clientX; drag.y = event.clientY;
      place();
      update();
      autoScroll();
    };

    const start = () => {
      const { source } = press;
      const ghost = document.createElement('div');
      ghost.className = 'rail-drag-ghost';
      ghost.dataset.kind = source.kind || 'project';
      ghost.setAttribute('aria-hidden', 'true');
      const chip = document.createElement('span');
      chip.className = 'rail-drag-chip';
      if (source.mark) chip.append(source.mark);
      const caption = document.createElement('span');
      caption.className = 'rail-drag-caption glass';
      caption.innerHTML = '<span class="rail-drag-icon"></span><span class="rail-drag-text"><span class="rail-drag-title"></span><span class="rail-drag-note"></span></span><span class="rail-drag-hold" hidden></span>';
      ghost.append(chip, caption);
      document.body.append(ghost);
      const home = source.el.getBoundingClientRect();
      drag = { source, ghost, chip, caption, x: press.x, y: press.y, home, intent: null, marksKey: '', marks: [], dwellKey: '', dwellReady: false, dwellTimer: 0, scrollRaf: 0 };
      source.el.classList.add('is-drag-source');
      document.documentElement.classList.add('is-rail-dragging');
      root.closest('.rail')?.classList.add('is-dragging');
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', onCancel);
      // The press that started the drag must not also click the tile it started on.
      window.addEventListener('click', swallowClick, true);
      if (!reduced()) ghost.animate([{ scale: '0.86', opacity: 0.4 }, { scale: '1', opacity: 1 }], { duration: 180, easing: 'cubic-bezier(0.34, 1.36, 0.64, 1)' });
    };

    const swallowClick = (event) => { event.stopPropagation(); event.preventDefault(); };

    const place = () => {
      // The tile rides beside the pointer, never on it, so the target under the pointer stays in view; the caption reads
      // past the tile. Near the right edge (where the rail sits) both go to the pointer's left.
      const capW = drag.caption.offsetWidth || 180;
      const flip = drag.x + 14 + 34 + 10 + capW > window.innerWidth - 8;
      drag.ghost.classList.toggle('is-flipped', flip);
      const left = flip ? drag.x - 14 - 34 : drag.x + 14;
      drag.ghost.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(drag.y - 17)}px, 0)`;
    };

    const ready = (key) => drag.dwellKey === key && drag.dwellReady;

    const update = () => {
      if (!drag) return;
      const { source } = drag;
      if (!source.el.isConnected && source.refind) {
        const again = source.refind();
        if (again) { source.el = again; again.classList.add('is-drag-source'); }
      }
      const el = document.elementFromPoint(drag.x, drag.y);
      const intent = el ? resolve(source, { x: drag.x, y: drag.y, el, ready }) : null;
      drag.intent = intent;
      // Hold-to-act: a new dwell key restarts the clock; the same key keeps it running.
      const key = intent?.dwell?.key || '';
      if (key !== drag.dwellKey) {
        clearTimeout(drag.dwellTimer);
        drag.dwellKey = key; drag.dwellReady = false;
        if (key) {
          drag.dwellTimer = setTimeout(() => {
            if (!drag || drag.dwellKey !== key) return;
            drag.dwellReady = true;
            drag.intent?.dwell?.onReady?.();
            update();
            const target = drag.marks[0]?.[0];
            if (target && !reduced()) target.animate([{ scale: '1' }, { scale: '1.08', offset: 0.5 }, { scale: '1' }], { duration: 300, easing: 'cubic-bezier(0.34, 1.36, 0.64, 1)' });
          }, DWELL_MS);
        }
      }
      paint(intent);
    };

    const paint = (intent: ClankerRailDragIntent | null): void => {
      const marks = intent?.marks || [];
      const marksKey = marks.map(([el, cls]) => `${cls}@${(el as HTMLElement).dataset?.id || (el as HTMLElement).dataset?.folderId || el.className}`).join('|');
      if (marksKey !== drag.marksKey || marks.some(([el], i) => el !== drag.marks[i]?.[0])) {
        for (const [el, cls] of drag.marks) el.classList.remove(cls);
        for (const [el, cls] of marks) el.classList.add(cls);
        drag.marks = marks as Array<[HTMLElement, string]>; drag.marksKey = marksKey;
      }
      const tone = intent?.tone || 'none';
      const { caption } = drag;
      caption.dataset.tone = tone;
      drag.ghost.dataset.tone = tone;
      caption.querySelector('.rail-drag-icon').innerHTML = ICONS[tone === 'hold' ? 'group' : tone] || ICONS.none;
      caption.querySelector('.rail-drag-title').textContent = intent?.text || 'Release to cancel';
      const note = caption.querySelector('.rail-drag-note') as HTMLElement;
      note.textContent = intent?.note || '';
      note.hidden = !intent?.note;
      const hold = caption.querySelector('.rail-drag-hold') as HTMLElement;
      // A small ring fills while a hold is counting down (make a folder, open a folder).
      const holding = Boolean(intent?.dwell?.hint && !drag.dwellReady);
      const holdKey = holding ? intent.dwell.key : '';
      if (holding && hold.dataset.key !== holdKey) { hold.hidden = false; hold.style.animation = 'none'; void hold.offsetWidth; hold.style.animation = ''; }
      else if (!holding) hold.hidden = true;
      hold.dataset.key = holdKey;
      place();
    };

    // Scrolls the rail while the pointer rests in its faded top or bottom edge (or past it) for a moment, so hovering
    // the last visible tile never scrolls it away from under the pointer.
    const autoScroll = () => {
      const box = scroller?.();
      if (!box || drag.scrollRaf) return;
      const zone = () => {
        const r = box.getBoundingClientRect();
        if (drag.x < r.left - 40 || drag.x > r.right + 40) return 0;
        const top = drag.y - r.top, bottom = r.bottom - drag.y;
        return top < EDGE ? -(EDGE - Math.max(0, top)) : bottom < EDGE ? EDGE - Math.max(0, bottom) : 0;
      };
      if (!zone()) { drag.edgeSince = 0; return; }
      drag.edgeSince ||= performance.now();
      const step = () => {
        if (!drag) return;
        drag.scrollRaf = 0;
        const depth = zone();
        if (!depth) { drag.edgeSince = 0; return; }
        if (performance.now() - drag.edgeSince >= EDGE_DELAY_MS) {
          const before = box.scrollTop;
          box.scrollTop += Math.sign(depth) * Math.max(1.5, Math.abs(depth) / 2);
          if (box.scrollTop === before) return;
          update();
        }
        drag.scrollRaf = requestAnimationFrame(step);
      };
      drag.scrollRaf = requestAnimationFrame(step);
    };

    const onKey = (event) => {
      if (event.key !== 'Escape' || !drag) return;
      event.preventDefault(); event.stopPropagation();
      finish(false);
    };
    const onUp = (event) => { if (press && event.pointerId === press.id) finish(true); };
    const onCancel = () => finish(false);

    const finish = (commit) => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      press = null;
      if (!drag) return;
      const d = drag;
      drag = null;
      clearTimeout(d.dwellTimer);
      cancelAnimationFrame(d.scrollRaf);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onCancel);
      setTimeout(() => window.removeEventListener('click', swallowClick, true), 0);
      for (const [el, cls] of d.marks) el.classList.remove(cls);
      d.source.el.classList.remove('is-drag-source');
      document.documentElement.classList.remove('is-rail-dragging');
      root.closest('.rail')?.classList.remove('is-dragging');
      const act = commit && d.intent?.commit && d.intent.tone !== 'hold' && d.intent.tone !== 'none' && d.intent.tone !== 'blocked' ? d.intent.commit : null;
      // Landing: the tile drops into its target, or glides back home when nothing happens.
      const to = act ? d.marks[0]?.[0]?.getBoundingClientRect() : d.source.el.isConnected ? d.source.el.getBoundingClientRect() : d.home;
      if (act) act();
      if (reduced() || !to) { d.ghost.remove(); return; }
      const tx = Math.round(to.left + to.width / 2 - 17), ty = Math.round(to.top + Math.min(to.height, 46) / 2 - 17);
      d.ghost.classList.add('is-landing');
      const anim = d.ghost.animate(
        [{ transform: d.ghost.style.transform, opacity: 1 }, { transform: `translate3d(${tx}px, ${ty}px, 0) scale(${act ? 0.6 : 1})`, opacity: act ? 0 : 0.2 }],
        { duration: act ? 200 : 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
      );
      anim.addEventListener('finish', () => d.ghost.remove());
      anim.addEventListener('cancel', () => d.ghost.remove());
    };

    root.addEventListener('pointerdown', onDown);
    return { get active() { return Boolean(drag); }, cancel: () => finish(false) };
  }

  // One undo pill for rail moves, bottom centre. Ctrl/Cmd+Z undoes too while it shows (unless typing).
  let undoToast: { close: (now?: boolean) => void } | null = null;
  function showUndo(text: string, onUndo: () => void): { close: (now?: boolean) => void } {
    undoToast?.close(true);
    const el = document.createElement('div');
    el.className = 'rail-undo-toast glass';
    el.setAttribute('role', 'status');
    const label = document.createElement('span');
    label.textContent = text;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Undo';
    el.append(label, button);
    document.body.append(el);
    requestAnimationFrame(() => el.classList.add('is-visible'));
    let timer = 0;
    const onKey = (event) => {
      if (!(event.key === 'z' || event.key === 'Z') || !(event.ctrlKey || event.metaKey) || event.shiftKey) return;
      if (event.target.closest?.('input, textarea, [contenteditable="true"]')) return;
      event.preventDefault();
      undo();
    };
    const close = (now = false) => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
      if (undoToast === api) undoToast = null;
      if (now) { el.remove(); return; }
      el.classList.remove('is-visible');
      setTimeout(() => el.remove(), 240);
    };
    const undo = () => { close(); onUndo(); };
    button.addEventListener('click', undo);
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', () => { timer = setTimeout(close, 2500); });
    window.addEventListener('keydown', onKey, true);
    timer = setTimeout(close, 6500);
    const api = { close };
    undoToast = api;
    return api;
  }

  window.ClankerRailDrag = { create, showUndo, DWELL_MS };
})();

/**
 * The People & Agents popup: co-workers you share chats and skills with, and 24/7 cloud agents (OpenAI Dots first) that
 * read opted-in chats and leave messages through clankerd's agent bridge. main.js gives it a modal and renders the rail
 * row; the extension answers `people` messages with `peopleResult` (extension.ts handlePeople, lib/people.ts) and pushes
 * `peopleChanged` when a thread file changes. Spec: docs/plans/dots-bridge-and-people.md.
 */
(function () {
  'use strict';

  type Rec = Record<string, any>;
  const svg = (paths: string): string => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    plus: svg('<path d="M8 3v10M3 8h10"/>'),
    back: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    copy: svg('<rect x="5.5" y="5.5" width="7" height="7" rx="1.5"/><path d="M3.5 10.5v-6a1 1 0 0 1 1-1h6"/>'),
    link: svg('<path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5M11 9.5v3H3.5V5h3"/>'),
    chat: svg('<path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h.5"/>'),
    skill: svg('<path d="M8 2.5 9.6 6l3.9.4-2.9 2.6.8 3.8L8 10.9l-3.4 1.9.8-3.8L2.5 6.4 6.4 6z"/>'),
    gear: svg('<circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"/>'),
    send: svg('<path d="M8 12.5V3.5M4.2 7.2 8 3.5l3.8 3.7"/>'),
    trash: svg('<path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/>'),
    mail: svg('<rect x="2.5" y="4" width="11" height="8" rx="1.5"/><path d="m3 4.8 5 3.9 5-3.9"/>'),
    bolt: svg('<path d="M9 2 4.5 8.5h3.5L7 14l4.5-6.5H8L9 2Z"/>'),
    play: svg('<path d="M5.2 3.8 12.2 8l-7 4.2V3.8Z" fill="currentColor" stroke="none"/>'),
    x: svg('<path d="M4.5 4.5 11.5 11.5M11.5 4.5l-7 7"/>'),
    chatSend: svg('<path d="M2.8 4.8A1.5 1.5 0 0 1 4.3 3.3h7.4a1.5 1.5 0 0 1 1.5 1.5v4.6a1.5 1.5 0 0 1-1.5 1.5H7.2l-2.7 2.2v-2.2h-.2a1.5 1.5 0 0 1-1.5-1.5V4.8Z"/><path d="M6.5 7h3.2M8.3 5.5 9.8 7 8.3 8.5"/>'),
    chatPlus: svg('<path d="M2.8 4.8A1.5 1.5 0 0 1 4.3 3.3h7.4a1.5 1.5 0 0 1 1.5 1.5v4.6a1.5 1.5 0 0 1-1.5 1.5H7.2l-2.7 2.2v-2.2h-.2a1.5 1.5 0 0 1-1.5-1.5V4.8Z"/><path d="M8 5.4v3.2M6.4 7h3.2"/>'),
    bot: svg('<rect x="3" y="4.5" width="10" height="8" rx="2.5"/><path d="M8 2v2.5M6.2 8.5h.01M9.8 8.5h.01M6.3 10.6c.5.4 1.1.6 1.7.6s1.2-.2 1.7-.6"/>'),
    job: svg('<rect x="2.5" y="3.5" width="11" height="9" rx="2"/><path d="m5.5 6.8 1.8 1.5-1.8 1.5M8.5 9.8h2"/>'),
    photo: svg('<rect x="2.3" y="3.3" width="11.4" height="9.4" rx="2"/><circle cx="5.8" cy="6.6" r="1.1"/><path d="m3.2 11.4 3.1-3.1a1 1 0 0 1 1.4 0l1.4 1.4 1.3-1.3a1 1 0 0 1 1.4 0l1.1 1.1"/>'),
    file: svg('<path d="M4.5 2.5h4.8l2.7 2.7v8.3a1 1 0 0 1-1 1H4.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"/><path d="M9 2.5v3h3"/>'),
    mic: svg('<rect x="5.7" y="2.2" width="4.6" height="7.4" rx="2.3"/><path d="M3.6 7.5a4.4 4.4 0 0 0 8.8 0M8 11.9v2.1M5.8 14h4.4"/>'),
    polish: svg('<path d="M8 2.2 9.1 5.2 12.1 6.3 9.1 7.4 8 10.4 6.9 7.4 3.9 6.3 6.9 5.2 8 2.2Z"/><path d="M12.5 10.2 13 11.6 14.4 12.1 13 12.6 12.5 14 12 12.6 10.6 12.1 12 11.6 12.5 10.2Z"/>'),
    shareLink: svg('<path d="M6.4 9.6 9.6 6.4M7.2 4.6l1.3-1.3a2.5 2.5 0 0 1 3.5 3.5l-1.3 1.3M8.8 11.4l-1.3 1.3a2.5 2.5 0 0 1-3.5-3.5l1.3-1.3"/>'),
    check1: '<svg class="pp-tick-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5l10 -10"/></svg>',
    check2: '<svg class="pp-tick-svg is-double" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 12l5 5l10 -10"/><path d="M2 12l5 5m5 -5l5 -5"/></svg>',
    terminal: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7l5 5l-5 5"/><path d="M12 19h7"/></svg>',
    clock: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M12 7v5l3 3"/></svg>',
    bolt24: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3v7h6l-8 11v-7h-6z"/></svg>',
    alert: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4"/><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z"/><path d="M12 16h.01"/></svg>',
    fileCheck: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2"/><path d="M9 15l2 2l4 -4"/></svg>',
    ban: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M5.7 5.7l12.6 12.6"/></svg>',
    branch: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M7 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M17 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M7 8v8"/><path d="M9 18h6a2 2 0 0 0 2 -2v-5"/></svg>',
    check24: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5l10 -10"/></svg>',
    x24: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>',
    msg24: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 9h8"/><path d="M8 13h6"/><path d="M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3z"/></svg>',
    photo24: '<svg class="pp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3z"/><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"/><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"/></svg>',
  };
  const QUICK_REACTIONS: ReadonlyArray<readonly [string, string]> = [
    ['👍', 'Got it / approve'],
    ['👀', 'Looking at it'],
    ['✅', 'Done / verified'],
    ['❤️', 'Love'],
    ['🎉', 'Celebrate'],
    ['👎', 'Disagree'],
  ];
  const VENDORS: ReadonlyArray<readonly [string, string, string]> = [
    ['openai-dots', 'OpenAI Dots', 'Dot'],
    ['other', 'Other MCP-capable agent', 'MCP'],
  ];
  const vendorBadge = (vendor?: string): string => VENDORS.find(([id]) => id === vendor)?.[2] || 'Agent';
  const DEFAULT_PORT = 47621;
  const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  const initials = (name: string): string => {
    const words = String(name || '?').replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(Boolean);
    if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
    const w = words[0] || '?';
    return w.charAt(0).toUpperCase() + w.charAt(1).toLowerCase();
  };
  const hue = (name: string): number => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const avatar = (c: Rec, cls = '', live = false): string => {
    const color = /^#[0-9a-f]{3,8}$|^hsl\([\d.\s%]+\)$/i.test(String(c.color || '')) ? c.color : `hsl(${hue(c.name || c.id)} 56% 52%)`;
    const dot = c.kind === 'agent' ? `<span class="pp-status-dot${live ? ' is-live' : ''}" aria-hidden="true"></span>` : '';
    const isDot = c.kind === 'agent' && (c.vendor === 'openai-dots' || !c.vendor);
    const dotsSvg = isDot ? (window as any).AGENT_ICONS?.dots : '';
    if (dotsSvg) {
      return `<span class="pp-av is-dots-icon${cls}" data-kind="agent" aria-hidden="true">${dotsSvg}${dot}</span>`;
    }
    if (c.kind === 'agent') {
      return `<span class="pp-av is-agent-icon${cls}" data-kind="agent" style="--pp-accent:${esc(color)}" aria-hidden="true">${ICON.bot}${dot}</span>`;
    }
    return `<span class="pp-av${cls}" data-kind="person" style="--pp-accent:${esc(color)}" aria-hidden="true">${esc(initials(c.name))}${dot}</span>`;
  };
  const shortTime = (ts: number): string => {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    if (now.toDateString() === d.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const days = Math.floor((now.getTime() - d.getTime()) / 86400e3);
    if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };
  const dayHeading = (ts: number): string => {
    if (!ts) return '';
    const d = new Date(ts);
    const today = new Date().toDateString() === d.toDateString();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return today ? `Today · ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${time}`;
  };
  const when = (ts: number): string => {
    if (!ts) return '';
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
  const fmtBytes = (n: number): string => {
    const b = Math.max(0, Number(n) || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  };
  const safePreviewUrl = (raw: unknown): string => {
    const s = String(raw || '').trim();
    return /^(?:https:|vscode-webview-resource:|vscode-resource:|data:image\/)/i.test(s) ? s : '';
  };

  window.initPeople = function initPeople({ vscode, modal }): ClankerPeopleApi {
    const body = modal.body as HTMLElement;
    body.classList.add('cs', 'pp');
    body.innerHTML = `
      <div class="pp-split">
        <aside class="pp-list" aria-label="People and agents">
          <div class="pp-list-head">
            <h2 class="pp-list-title">People</h2>
            <button type="button" class="pp-circle-btn pp-add" data-add aria-label="Add person or agent" title="Add person or agent">${ICON.plus}</button>
          </div>
          <div class="pp-sections"></div>
        </aside>
        <section class="pp-pane" aria-live="polite"></section>
      </div>
      <div class="pp-status" role="status" aria-live="polite"></div>`;
    const split = body.querySelector('.pp-split') as HTMLElement;
    const sections = body.querySelector('.pp-sections') as HTMLElement;
    const pane = body.querySelector('.pp-pane') as HTMLElement;
    const status = body.querySelector('.pp-status') as HTMLElement;

    let data: Rec = { contacts: [], projects: [], bridge: { available: false, running: false, url: '' } };
    let selected = '';
    let thread: Rec | null = null;
    let adding = false;
    let addKind: 'person' | 'agent' = 'agent';
    let setupOpen = false;
    let token: { contactId: string; token: string } | null = null;
    let pairing: { contactId: string; code: string; url: string; expiresAt: number; chatgptUrl: string } | null = null;
    let funnelIssue: { contactId: string; step: string; message: string; actionUrl?: string } | null = null;
    let skills: Rec[] | null = null;
    let skillsMode: 'attach' | 'share' = 'share';
    let attachMenuOpen = false;
    let dragDepth = 0;
    let pendingProjects: Set<string> | null = null;
    let confirmRemove = false;
    let reactOpenRef = '';
    let reactPopover: { el: HTMLElement; ref: string; cleanup: () => void } | null = null;
    const closeReactPopover = () => {
      if (!reactPopover) return;
      reactPopover.cleanup();
      reactPopover.el.remove();
      const prev = pane.querySelector<HTMLElement>(`.pp-msg[data-msg-id="${CSS.escape(reactPopover.ref)}"]`);
      prev?.classList.remove('is-react-open');
      reactPopover = null;
      reactOpenRef = '';
    };
    const openReactPopover = (msgEl: HTMLElement, x: number, y: number) => {
      const c = contact();
      const ref = msgEl.dataset.msgId || '';
      const item = ref && thread?.items?.find((row: Rec) => row.id === ref);
      if (!c || !item) return;
      closeReactPopover();
      reactOpenRef = ref;
      msgEl.classList.add('is-react-open');
      const mineSet = new Set<string>(
        (Array.isArray(item.reactions) ? item.reactions : [])
          .filter((r: Rec) => r.mine || (Array.isArray(r.by) && r.by.includes('me')))
          .map((r: Rec) => String(r.emoji || '')),
      );
      const picker = document.createElement('div');
      picker.className = 'pp-react-picker is-floating';
      picker.setAttribute('role', 'menu');
      picker.setAttribute('aria-label', 'Choose a reaction');
      picker.innerHTML = QUICK_REACTIONS.map(([emoji, label]) =>
        `<button type="button" class="pp-react-opt${mineSet.has(emoji) ? ' is-active' : ''}" role="menuitem" data-react-ref="${esc(ref)}" data-react-emoji="${esc(emoji)}" title="${esc(label)}" aria-label="${esc(label)}">${emoji}</button>`,
      ).join('');
      picker.addEventListener('click', (ev) => {
        const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-react-emoji]');
        if (!btn) return;
        ev.stopPropagation();
        const emoji = btn.dataset.reactEmoji || '';
        closeReactPopover();
        if (emoji) void run(`react:${ref}`, 'react', { contactId: c.id, ref, emoji });
      });
      body.append(picker);
      const bodyRect = body.getBoundingClientRect();
      const headRect = pane.querySelector('.pp-head')?.getBoundingClientRect();
      const pickerRect = picker.getBoundingClientRect();
      const pad = 10;
      const minTop = headRect ? Math.max(pad, headRect.bottom - bodyRect.top + 6) : pad;
      const relX = x - bodyRect.left - pickerRect.width / 2;
      const relY = y - bodyRect.top - pickerRect.height - 10;
      const left = Math.max(pad, Math.min(bodyRect.width - pickerRect.width - pad, relX));
      const top = relY >= minTop ? relY : Math.min(bodyRect.height - pickerRect.height - pad, Math.max(minTop, y - bodyRect.top + 10));
      picker.style.left = `${Math.round(left)}px`;
      picker.style.top = `${Math.round(top)}px`;
      const scroller = pane.querySelector<HTMLElement>('.pp-scroll');
      const startScrollTop = scroller?.scrollTop ?? 0;
      const onOutside = (ev: Event) => {
        if (!picker.contains(ev.target as Node)) closeReactPopover();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          closeReactPopover();
        }
      };
      const onScroll = () => {
        if (scroller && Math.abs(scroller.scrollTop - startScrollTop) > 4) closeReactPopover();
      };
      setTimeout(() => {
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
        scroller?.addEventListener('scroll', onScroll, { passive: true });
      }, 0);
      reactPopover = {
        el: picker,
        ref,
        cleanup: () => {
          document.removeEventListener('pointerdown', onOutside, true);
          document.removeEventListener('keydown', onKey, true);
          scroller?.removeEventListener('scroll', onScroll);
        },
      };
    };
    const drafts = new Map<string, string>();
    const draftAttachments = new Map<string, Rec[]>();
    const draftSkills = new Map<string, string[]>();
    let voiceState: 'idle' | 'starting' | 'recording' | 'processing' = 'idle';
    let micLevel = 0;
    let polishing = false;
    let polishSeq = 0;
    let polishContact = '';
    let busy = '';
    let seq = 0;
    const pending = new Map<number, (result: Rec) => void>();
    let statusTimer: ReturnType<typeof setTimeout> | undefined;

    const getAtts = (id: string): Rec[] => draftAttachments.get(id) || [];
    const getSkills = (id: string): string[] => draftSkills.get(id) || [];
    const setAtts = (id: string, list: Rec[]) => {
      if (list.length) draftAttachments.set(id, list);
      else draftAttachments.delete(id);
    };
    const setSkillsList = (id: string, list: string[]) => {
      if (list.length) draftSkills.set(id, list);
      else draftSkills.delete(id);
    };
    const syncComposeControls = () => {
      const ta = pane.querySelector('.pp-compose textarea') as HTMLTextAreaElement | null;
      const polishBtn = pane.querySelector<HTMLButtonElement>('[data-polish]');
      const sendBtn = pane.querySelector<HTMLButtonElement>('.pp-send');
      const hasText = Boolean(ta?.value.trim());
      const hasExtras = Boolean(selected && (getAtts(selected).length || getSkills(selected).length));
      const voiceBusy = voiceState !== 'idle' || polishing;
      if (polishBtn) polishBtn.disabled = !hasText || voiceBusy || Boolean(busy);
      if (sendBtn) sendBtn.disabled = (!hasText && !hasExtras) || voiceBusy || busy === 'send';
    };
    const updateWaveBars = (level: number) => {
      const box = pane.querySelector<HTMLElement>('.pp-compose-box');
      if (!box) return;
      box.style.setProperty('--pp-mic-level', level.toFixed(3));
      const bars = box.querySelectorAll<HTMLElement>('.pp-wave-bar');
      const mid = (bars.length - 1) / 2;
      bars.forEach((bar, idx) => {
        const dist = Math.abs(idx - mid) / Math.max(1, mid);
        const shape = Math.max(0.18, 1 - dist * 0.78);
        const jitter = 0.8 + ((idx * 37 + Math.round(level * 100)) % 5) * 0.08;
        const h = Math.round(4 + Math.min(1, level * shape * jitter) * 16);
        bar.style.height = `${h}px`;
      });
    };
    const insertIntoComposer = (text: string, replaceAll = false) => {
      const ta = pane.querySelector('.pp-compose textarea') as HTMLTextAreaElement | null;
      if (!ta || !selected) return;
      ta.focus({ preventScroll: true });
      if (replaceAll) {
        ta.select();
        if (!document.execCommand('insertText', false, text)) ta.value = text;
        ta.setSelectionRange(ta.value.length, ta.value.length);
      } else {
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? ta.value.length;
        const before = ta.value.slice(0, start);
        const needSpace = before.length > 0 && !/\s$/.test(before) && !/^[.,!?;:]/.test(text);
        const insert = `${needSpace ? ' ' : ''}${text}`;
        ta.setSelectionRange(start, end);
        if (!document.execCommand('insertText', false, insert)) {
          ta.value = `${before}${insert}${ta.value.slice(end)}`;
          const nextPos = before.length + insert.length;
          ta.setSelectionRange(nextPos, nextPos);
        }
      }
      drafts.set(selected, ta.value);
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
      syncComposeControls();
    };
    const uploadBrowserFiles = async (contactId: string, fileList: FileList | File[]) => {
      const files = [...fileList].slice(0, 10);
      if (!files.length) return;
      for (const file of files) {
        if (file.size > 16 * 1024 * 1024) { flash(`${file.name} exceeds 16 MB.`, 'error'); continue; }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Could not read file.'));
          reader.readAsDataURL(file);
        }).catch(() => '');
        if (!dataUrl) { flash(`Could not read ${file.name}.`, 'error'); continue; }
        const res = await call('uploadAttachment', {
          contactId,
          name: file.name || (file.type.startsWith('image/') ? `pasted-${Date.now()}.png` : 'file.bin'),
          mime: file.type || '',
          data: dataUrl,
        });
        if (res.error) { flash(res.error, 'error'); continue; }
        if (res.attachment) {
          const att = { ...res.attachment };
          if (att.kind === 'image' && !att.previewUrl && dataUrl.startsWith('data:image/')) att.previewUrl = dataUrl;
          setAtts(contactId, [...getAtts(contactId), att]);
          if (selected === contactId) render();
        }
      }
    };

    const flash = (text: string, kind = '') => {
      status.textContent = text; status.dataset.kind = kind;
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { status.textContent = ''; }, kind === 'error' ? 6000 : 3200);
    };
    const call = (action: string, payload: Rec = {}): Promise<Rec> => new Promise((resolve) => {
      const requestId = ++seq;
      pending.set(requestId, resolve);
      vscode.postMessage({ type: 'people', action, requestId, ...payload });
    });
    const contact = (): Rec | undefined => data.contacts.find((c: Rec) => c.id === selected);
    const absorb = (result: Rec) => {
      if (Array.isArray(result.contacts)) data = { ...data, contacts: result.contacts };
      if (result.thread) thread = result.thread;
      if (result.contact) data.contacts = data.contacts.map((c: Rec) => (c.id === result.contact.id ? { ...c, ...result.contact } : c));
      if (result.bridge) data.bridge = { ...data.bridge, ...result.bridge };
    };
    const run = async (key: string, action: string, payload: Rec, done?: string): Promise<Rec> => {
      if (busy) return {};
      busy = key; render();
      const result = await call(action, payload);
      busy = '';
      if (result.error) flash(result.error, 'error');
      else if (!payload.contactId || payload.contactId === selected) { absorb(result); if (done) flash(done); }
      render();
      return result;
    };
    const load = async () => {
      const result = await call('load');
      if (result.error) { flash(result.error, 'error'); return; }
      data = { contacts: result.contacts || [], projects: result.projects || [], bridge: result.bridge || data.bridge };
      if (selected && !contact()) { selected = ''; thread = null; }
      render();
    };
    const open = async (id: string) => {
      closeReactPopover();
      status.textContent = '';
      selected = id; adding = false; thread = null; skills = null; confirmRemove = false; pendingProjects = null; reactOpenRef = '';
      setupOpen = Boolean(contact()?.kind === 'agent' && (!contact()?.agent?.connected || !data.bridge?.running));
      token = null;
      render();
      const result = await call('thread', { contactId: id });
      if (selected !== id) return;
      if (result.error) flash(result.error, 'error');
      else { thread = result.thread; data.contacts = data.contacts.map((c: Rec) => (c.id === id ? { ...c, unread: 0 } : c)); }
      render();
      (pane.querySelector('.pp-compose textarea') as HTMLElement | null)?.focus({ preventScroll: true });
    };

    // ---- list -------------------------------------------------------------------------------------------------------
    function renderList(): void {
      const group = (kind: string, title: string, hint: string) => {
        const rows = data.contacts.filter((c: Rec) => (c.kind === 'agent' ? 'agent' : 'person') === kind)
          .sort((a: Rec, b: Rec) => (b.lastTs || 0) - (a.lastTs || 0));
        return `<div class="pp-group"><div class="pp-group-title">${title}</div>${rows.length ? rows.map((c: Rec) => {
          const live = c.kind === 'agent' && presence(c).live;
          const preview = c.lastText || (c.kind === 'agent'
            ? (live ? (c.agent?.events?.subscribed ? 'Instant wake active' : 'Connected') : 'Set up connection')
            : 'Encrypted sharing');
          return `
          <button type="button" class="pp-row" data-open="${esc(c.id)}" aria-current="${c.id === selected}">
            ${avatar(c, '', live)}
            <span class="pp-row-text">
              <span class="pp-row-top">
                <span class="pp-row-name">${esc(c.name)}</span>
                ${c.lastTs ? `<time class="pp-row-time">${esc(shortTime(c.lastTs))}</time>` : ''}
              </span>
              <span class="pp-row-bot">
                <span class="pp-row-last">${esc(preview)}</span>
                ${c.unread ? `<span class="pp-unread" aria-label="${c.unread} unread">${c.unread > 99 ? '99+' : c.unread}</span>` : ''}
              </span>
            </span>
          </button>`;
        }).join('') : `<div class="pp-group-empty">${hint}</div>`}</div>`;
      };
      sections.innerHTML = group('agent', 'Agents', 'Add a 24/7 agent like OpenAI Dots.')
        + group('person', 'People', 'Add a co-worker to share chats & skills.');
    }

    // ---- add form ---------------------------------------------------------------------------------------------------
    function renderAdd(): string {
      return `<form class="pp-form pp-card" data-form="add" autocomplete="off">
        <h3>Add to People</h3>
        <div class="pill-track pp-kinds" role="radiogroup" aria-label="Kind">
          <button type="button" class="format-pill" role="radio" data-kind="agent" aria-checked="${addKind === 'agent'}">24/7 agent</button>
          <button type="button" class="format-pill" role="radio" data-kind="person" aria-checked="${addKind === 'person'}">Person</button>
        </div>
        <label class="pp-field"><span>Name</span><input name="name" required maxlength="60" placeholder="${addKind === 'agent' ? 'My Dot' : 'Jonas'}"></label>
        ${addKind === 'agent'
          ? `<label class="pp-field"><span>Agent</span><select name="vendor">${VENDORS.map(([id, label]) => `<option value="${id}">${esc(label)}</option>`).join('')}</select></label>
             <p class="pp-hint">It reads only the projects you tick later and can't run anything. Every message it sends waits for your click.</p>`
          : `<label class="pp-field"><span>Email <em>optional</em></span><input name="email" type="email" maxlength="120" placeholder="for share links by mail"></label>`}
        <div class="pp-actions"><button type="button" class="cs-btn" data-cancel>Cancel</button><button type="submit" class="cs-btn is-primary"${busy ? ' disabled' : ''}>Add</button></div>
      </form>`;
    }

    // ---- agent setup ------------------------------------------------------------------------------------------------
    function renderSetup(c: Rec): string {
      const connected = Boolean(c.agent?.connected);
      const chosen = pendingProjects || new Set<string>(c.agent?.projects || []);
      const bridge = data.bridge || {};
      const windows = /Win/i.test(navigator.platform);
      const port = Number(String(bridge.url || '').match(/:(\d+)\//)?.[1]) || DEFAULT_PORT;
      const projects = (data.projects || []).map((p: Rec) => `<label class="pp-check"><input type="checkbox" data-project="${esc(p.id)}"${busy ? ' disabled' : ''}${chosen.has(p.id) ? ' checked' : ''}><span>${esc(p.name)}</span></label>`).join('');
      const fresh = token && token.contactId === c.id ? token.token : '';
      const pair = pairing && pairing.contactId === c.id && pairing.expiresAt > Date.now() ? pairing : null;
      const issue = funnelIssue && funnelIssue.contactId === c.id ? funnelIssue : null;
      const copyRow = (value: string, label: string) => `<div class="pp-copy"><code>${esc(value)}</code><button type="button" class="cs-btn pp-icon-btn" data-copy="${esc(value)}" aria-label="Copy ${esc(label)}" title="Copy">${ICON.copy}</button></div>`;
      return `<div class="pp-card pp-setup">
        <div class="pp-setup-sec"><h4>Projects it may see</h4>
          ${projects ? `<div class="pp-checks">${projects}</div>` : '<p class="pp-hint">No projects yet. Private projects never appear here.</p>'}
          <p class="pp-hint">Ticked projects: your Dot can read their files, git history and chats, and take tasks in them. Messages work without project access. Private projects are never shared.</p></div>
        <div class="pp-setup-sec"><h4>Connect your Dot</h4>
          ${bridge.available === false ? '<p class="pp-hint">Needs the Clanker background service (clankerd). Reload the window if it stays unavailable.</p>' : ''}
          ${c.agent?.events?.subscribed ? `<div class="pp-live-banner">${ICON.bolt}<span><strong>Instant wake active</strong> — subscribed to <code>clanker.inbox</code>; new messages wake ${esc(c.name)} within seconds.</span></div>` : ''}
          ${c.agent?.needsRefresh ? `<div class="pp-refresh-banner"><strong>Refresh plugin in ChatGPT</strong> — ${esc(c.name)} is checking messages without acknowledging them. Refresh the Clanker connector in ChatGPT (or click Pair again below) to use the latest tools and instant wake.</div>` : ''}
          ${issue ? `<div class="pp-issue" role="alert"><p>${esc(issue.message)}</p>${issue.actionUrl ? `<button type="button" class="cs-btn" data-url="${esc(issue.actionUrl)}">${issue.step === 'install' ? 'Get Tailscale' : issue.step === 'login' ? 'Sign in to Tailscale' : 'Open Tailscale settings'}</button>` : ''}</div>` : ''}
          ${pair ? `<ol class="pp-steps">
            <li><span>In ChatGPT, open Plugins → <strong>+</strong> → Add custom MCP server and paste this URL. Authentication: <strong>OAuth</strong>.</span>${copyRow(pair.url, 'connector URL')}
              <div class="pp-actions pp-actions-start"><button type="button" class="cs-btn is-primary" data-url="${esc(pair.chatgptUrl)}">Open ChatGPT plugins</button></div></li>
            <li><span>When the Clanker sign-in page asks, enter this pairing code (valid 10 minutes, works once):</span><div class="pp-pair-code">${copyRow(pair.code, 'pairing code')}</div></li>
            <li><span>Tell your Dot:</span>${copyRow('Use the Clanker plugin as your link to my coding harness: subscribe to its clanker.inbox event if you can, otherwise check it for messages twice an hour, acknowledge each item with clanker_ack, and react with an emoji using clanker_react_message.', 'instruction')}</li>
          </ol>` : `<p class="pp-hint">${connected ? 'Connected. Pair again to add it to another ChatGPT account, or after you removed the plugin.' : 'One click publishes the bridge through Tailscale Funnel over HTTPS and gives you a link and a short pairing code. No token to copy.'}</p>`}
          <div class="pp-actions pp-actions-start">
            <button type="button" class="cs-btn${pair ? '' : ' is-primary'}" data-pair${busy ? ' disabled' : ''}>${busy === 'pair' ? 'Connecting…' : pair ? 'New pairing code' : connected ? 'Pair again' : 'Connect'}</button>
            ${connected ? `<button type="button" class="cs-btn is-danger" data-revoke${busy ? ' disabled' : ''}>Disconnect</button>` : ''}
          </div>
          <p class="pp-note">Your Dot sees the files, git history and chats of the projects ticked above, never private projects or secret files. Code comes back as a branch or patch in a review worktree; nothing is merged or run on its own.</p>
          <details class="pp-advanced"${fresh || busy === 'connect' ? ' open' : ''}><summary>Advanced: token URL for clients without OAuth</summary>
            ${bridge.running && bridge.url ? copyRow(bridge.url, 'local bridge URL') : ''}
            ${fresh ? `<div class="pp-token"><strong>Copy this token now. It won't be shown again.</strong>${copyRow(fresh, 'token')}<span class="pp-hint">Connector URL: your public URL + <code>/mcp/${esc(fresh)}</code>, Authentication: none.</span></div>` : ''}
            <div class="pp-actions pp-actions-start"><button type="button" class="cs-btn" data-token${busy ? ' disabled' : ''}>${connected ? 'New token' : 'Connect with a token'}</button></div>
            <p class="pp-hint">Manual tunnel: ${copyRow(`${windows ? '' : 'sudo '}tailscale funnel --bg ${port}`, 'command')}</p>
          </details>
          <div class="pp-transport" data-slot="transport"></div></div>
      </div>`;
    }

    // ---- thread -----------------------------------------------------------------------------------------------------
    const actorLabel = (who: string, c: Rec): string => (who === 'me' ? 'You' : who === 'agent' || who === 'person' ? String(c.name || 'Agent') : who);
    const formatReadBy = (item: Rec, c: Rec): string => {
      const list = Array.isArray(item.readBy) && item.readBy.length
        ? [...new Set(item.readBy.map((w: string) => actorLabel(w, c)))]
        : [item.from === 'me' ? String(c.name || 'Recipient') : 'You'];
      return list.join(', ');
    };
    const renderReceipt = (c: Rec, item: Rec): string => {
      if (item.type === 'share') {
        if (item.read) {
          const readers = formatReadBy(item, c);
          return `<span class="pp-receipt is-read" data-receipt="read" title="Read by ${esc(readers)}" aria-label="Read by ${esc(readers)}">${ICON.check2}<span>Read</span></span>`;
        }
        return `<span class="pp-receipt is-delivered" data-receipt="delivered" title="Sent" aria-label="Sent">${ICON.check1}<span>Sent</span></span>`;
      }
      const mine = item.from === 'me';
      if (mine && c.kind === 'agent') {
        if (item.read) {
          const readers = formatReadBy(item, c);
          return `<span class="pp-receipt is-read" data-receipt="read" title="Read by ${esc(readers)}" aria-label="Read by ${esc(readers)}">${ICON.check2}<span>Read</span></span>`;
        }
        if (item.delivered) {
          return `<span class="pp-receipt is-delivered" data-receipt="delivered" title="Delivered to ${esc(c.name)}" aria-label="Delivered">${ICON.check1}<span>Delivered</span></span>`;
        }
        return `<span class="pp-receipt is-waiting" data-receipt="waiting" title="Waiting for ${esc(c.name)} to pick up">Waiting</span>`;
      }
      if (mine) {
        if (item.read) {
          const readers = formatReadBy(item, c);
          return `<span class="pp-receipt is-read" data-receipt="read" title="Read by ${esc(readers)}" aria-label="Read by ${esc(readers)}">${ICON.check2}<span>Read</span></span>`;
        }
        return `<span class="pp-receipt is-delivered" data-receipt="delivered" title="Sent" aria-label="Sent">${ICON.check1}<span>Sent</span></span>`;
      }
      if (item.read) {
        const readers = formatReadBy(item, c);
        return `<span class="pp-receipt is-read" data-receipt="read" title="Read by ${esc(readers)}" aria-label="Read by ${esc(readers)}">${ICON.check2}</span>`;
      }
      return `<span class="pp-receipt is-delivered" data-receipt="delivered" title="Received" aria-label="Received">${ICON.check1}</span>`;
    };
    const renderReactions = (c: Rec, item: Rec): string => {
      const list: Rec[] = Array.isArray(item.reactions) ? item.reactions : [];
      if (!list.length) return '';
      return `<div class="pp-reactions" aria-label="Reactions">${list.map((r) => {
        const actors: string[] = Array.isArray(r.by) ? r.by : [];
        const labels = actors.map((w) => actorLabel(w, c));
        const mine = Boolean(r.mine || actors.includes('me'));
        const showActor = actors.length === 1 && actors[0] !== 'me';
        const suffix = showActor
          ? `<span class="pp-react-by">${esc(labels[0])}</span>`
          : actors.length > 1
            ? `<span class="pp-react-count">${actors.length}</span>`
            : '';
        const tip = `${labels.join(', ') || 'Reaction'} — click to ${mine ? 'remove' : 'add'}`;
        return `<button type="button" class="pp-react-pill${mine ? ' is-mine' : ''}" data-react-ref="${esc(item.id)}" data-react-emoji="${esc(r.emoji)}" title="${esc(tip)}" aria-pressed="${mine}"><span class="pp-react-emoji">${esc(r.emoji)}</span>${suffix}</button>`;
      }).join('')}</div>`;
    };

    type ReviewAction = { action: string; text: string; run: () => void; open?: boolean };
    function reviewActions(c: Rec, item: Rec): ReviewAction[] {
      const out: ReviewAction[] = [];
      const landed = item.landed, gh = item.github, snap = item.githubStatus || {};
      const base = gh && /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/.test(gh.repository) ? 'https://github.com/' + gh.repository : '';
      const add = (action: string, text: string, run: () => void, open = false) => out.push({ action, text, run, open });
      const invoke = (action: string, args: Rec) => () => { void call(action, args).then(r => {
        if (r.error) flash(r.error, 'error');
        else if (action === 'refreshGithubDelivery' && r.status === 'awaiting PR') flash('Waiting for the pull request.');
      }); };
      const worktree = (action: string, extras: Rec = {}) => () => vscode.postMessage({ type: 'gitTreeAction', action, contactId: c.id, ...extras });
      if (base && Number.isSafeInteger(snap.prNumber)) add('openPR', 'Open PR #' + snap.prNumber, invoke('openUrl', { url: base + '/pull/' + snap.prNumber }), true);
      if (landed?.worktree) add('diffWorktree', 'Open changes', worktree('diffWorktree', { worktreePath: landed.worktree, diffBase: landed.diffBase || '' }), true);
      if (base && Number.isSafeInteger(snap.issueNumber)) add('openIssue', 'Open issue #' + snap.issueNumber, invoke('openUrl', { url: base + '/issues/' + snap.issueNumber }), true);
      if (base && item.githubPatch && item.taskStatus === 'done' && !landed && !snap.prNumber) add('inspectGithubPatch', 'Review patch', invoke('inspectGithubPatch', { contactId: c.id, planId: gh.id }), true);
      if (landed?.worktree) {
        add('openWorktreeChat', 'Open worktree chat', worktree('openWorktreeChat', { worktreePath: landed.worktree, branch: landed.branch || '' }), true);
        if (!base && !landed.applied) {
          if (landed.diffBase) add('applyDot', 'Apply changes', worktree('applyDot', { taskId: item.taskId }));
          else if (landed.branch) add('merge', 'Merge worktree', worktree('merge', { branch: landed.branch }));
        }
      }
      if (base) add('refreshGithubDelivery', 'Refresh delivery', invoke('refreshGithubDelivery', { contactId: c.id, planId: gh.id }));
      return out;
    }
    function renderItem(c: Rec, item: Rec, opts: { groupedTop?: boolean; groupedBottom?: boolean } = {}): string {
      const time = `<time>${esc(when(item.ts))}</time>`;
      const receipt = renderReceipt(c, item);
      const reactions = renderReactions(c, item);
      const grpCls = `${opts.groupedTop ? ' is-grp-top' : ''}${opts.groupedBottom ? ' is-grp-bot' : ''}`;
      if (item.type === 'share') {
        const mail = c.email ? `mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(item.title || 'Shared from Clanker')}&body=${encodeURIComponent(item.url || '')}` : '';
        return `<div class="pp-msg is-me${grpCls}" data-msg-id="${esc(item.id)}"><div class="pp-share">
          <span class="pp-share-icon">${item.kind === 'skill' ? ICON.skill : ICON.chat}</span>
          <span class="pp-share-text"><span class="pp-share-kind">${item.kind === 'skill' ? 'Skill' : 'Chat'} link</span><strong>${esc(item.title || 'Shared')}</strong><code>${esc(item.url || '')}</code></span>
          <span class="pp-share-actions">
            <button type="button" class="pp-mini-btn" data-copy="${esc(item.url || '')}" title="Copy link" aria-label="Copy link">${ICON.copy}</button>
            <button type="button" class="pp-mini-btn" data-url="${esc(item.url || '')}" title="Open" aria-label="Open link">${ICON.link}</button>
            ${mail ? `<button type="button" class="pp-mini-btn" data-url="${esc(mail)}" title="Email ${esc(c.email)}" aria-label="Email link">${ICON.mail}</button>` : ''}
          </span></div>${reactions}<div class="pp-meta">${time}${receipt}</div></div>`;
      }
      if (item.type === 'github-plan') {
        const plan = item.plan || {};
        const repo = String(plan.repository || '');
        const sha = String(plan.baseSha || '');
        const link = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repo) && /^[a-f0-9]{40}$/.test(sha)
          ? `https://github.com/${repo}/commit/${sha}` : '';
        const warning = Array.isArray(item.overlaps) && item.overlaps.length
          ? `<div class="pp-callout t-amber">${ICON.alert}<div class="pp-callout-body">Selected paths overlap another staged GitHub plan.</div></div>` : '';
        return `<div class="pp-msg is-me is-job is-task" data-msg-id="${esc(item.id)}">
          <div class="pp-job-card t-muted">
            <div class="pp-job-head">
              <span class="pp-job-kicker">${ICON.branch}<span>GitHub plan</span></span>
              <span class="pp-status-pill"><i></i>Not sent or published</span>
            </div>
            <div class="pp-job-title">${esc(plan.title || 'GitHub delivery')}</div>
            <p class="pp-job-prompt">${esc(plan.summary || '')}</p>
            ${warning}
            <div class="pp-job-foot">
              <div class="pp-job-chips">${repo ? `<span class="pp-chip">${ICON.branch}<span>${esc(repo)}</span></span>` : ''}${plan.headRef ? `<span class="pp-chip">${esc(plan.headRef)}</span>` : ''}</div>
              <div class="pp-job-actions">
                ${link ? `<button type="button" class="pp-jbtn" data-url="${esc(link)}">View base</button>` : ''}
                <button type="button" class="pp-jbtn is-primary" data-github-review="${esc(item.id)}">Review delivery</button>
              </div>
            </div>
          </div></div>`;
      }
      if (item.type === 'task') {
        const tStatus = item.landed?.applied ? 'applied' : item.landed ? 'ready' : String(item.taskStatus || 'queued');
        const toneByStatus: Record<string, { tone: string; muted?: boolean; icon: string; pillIcon?: string; dot?: boolean; label: string }> = {
          queued: { tone: 't-muted', icon: ICON.clock, dot: true, label: 'Queued' },
          working: { tone: 't-blue', icon: ICON.bolt24, dot: true, label: 'Working' },
          blocked: { tone: 't-amber', icon: ICON.alert, dot: true, label: 'Blocked' },
          done: item.landError
            ? { tone: 't-red', icon: ICON.alert, dot: true, label: 'Land failed' }
            : { tone: 't-green', icon: ICON.fileCheck, pillIcon: ICON.check24, label: 'Done' },
          ready: { tone: 't-green', icon: ICON.fileCheck, pillIcon: ICON.check24, label: 'Ready to review' },
          applied: { tone: 't-green', icon: ICON.fileCheck, pillIcon: ICON.check24, label: 'Applied' },
          failed: { tone: 't-red', icon: ICON.alert, dot: true, label: 'Failed' },
          cancelled: { tone: 't-muted', muted: true, icon: ICON.ban, label: 'Cancelled' },
        };
        const metaState = toneByStatus[tStatus] || toneByStatus.queued;
        const result = item.taskResult || {};
        const finished = ['done', 'failed', 'cancelled', 'blocked'].includes(item.taskStatus);
        const seen = new Set<string>();
        const cleanStr = (value: unknown): string => {
          const s = typeof value === 'string' ? value.trim() : '';
          if (!s || seen.has(s)) return '';
          seen.add(s);
          return s;
        };
        const blockerText = cleanStr(result.blockers);
        const primarySummary = finished ? cleanStr(result.summary) || cleanStr(item.taskText) : cleanStr(item.taskText) || cleanStr(result.summary);
        const secondarySummary = finished ? cleanStr(item.taskText) : cleanStr(result.summary);
        const checksText = cleanStr(result.tests);
        const shortId = String(item.taskId || item.id).slice(0, 8);
        const source = item.landed?.branch || item.repo?.workBranch;
        const facts: string[] = [];
        if (item.intent === 'review') facts.push('Text-only review');
        const syncMode = item.repo?.syncMode;
        const gh = item.github;
        const snapshot = item.githubStatus || {};
        const ghUrl = gh && /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/.test(gh.repository);
        const actions = reviewActions(c, item);
        const primary = actions.find(action => action.open);
        if (ghUrl) {
          if (Number.isSafeInteger(snapshot.prNumber)) facts.push('PR #' + snapshot.prNumber);
          if (Number.isSafeInteger(snapshot.issueNumber)) facts.push('Issue #' + snapshot.issueNumber);
          if (snapshot.status) facts.push(snapshot.status);
          if (snapshot.currentChecks) facts.push('CI ' + snapshot.currentChecks + (snapshot.headSha ? ' at ' + String(snapshot.headSha).slice(0, 7) : ''));
        }
        if (syncMode === 'base-patch') facts.push('Base + local diff');
        else if (syncMode === 'clean') facts.push('Clean base');
        else if (syncMode === 'mcp-only') facts.push('MCP-only');
        if (item.landed?.changedPaths?.length) facts.push(`${item.landed.changedPaths.length} changed file${item.landed.changedPaths.length === 1 ? '' : 's'}`);
        const sourceText = ghUrl ? gh.repository : source;
        const request = String(ghUrl ? gh.summary || '' : item.prompt || '').trim();
        const bodyLead = primarySummary || (tStatus === 'cancelled' ? 'Cancelled before completion.' : request);
        const bodySecond = secondarySummary && secondarySummary !== bodyLead ? secondarySummary : '';
        const showRequest = Boolean(request && request !== bodyLead && request !== bodySecond && tStatus !== 'failed' && tStatus !== 'blocked' && tStatus !== 'cancelled');
        const rawAtts: Rec[] = (Array.isArray(item.attachments) ? item.attachments : []).filter((a) => a && a.kind !== 'base-patch' && a.kind !== 'context');
        const attachments = rawAtts.map((a) => {
          const name = esc(a.name || 'Attachment');
          const isImg = /^image\//i.test(String(a.mime || '')) || /\.(png|jpe?g|webp|gif|svg)$/i.test(String(a.name || ''));
          return `<button type="button" class="pp-task-file" data-open-att="${esc(a.id)}" title="${name}">${isImg ? ICON.photo24 : ICON.file}<strong>${name}</strong><small>${esc(fmtBytes(a.size))}</small></button>`;
        }).join('');
        const overlaps: Rec[] = Array.isArray(item.landed?.overlaps) ? item.landed.overlaps : [];
        const overlapHtml = overlaps.length ? `<div class="pp-task-overlap"><div class="pp-overlap-summary">Also changed in other worktrees</div><ul class="pp-overlap-detail">${overlaps.map(o => {
          const files: string[] = Array.isArray(o.paths) ? o.paths : [];
          return `<li><strong>${esc(o.branch || String(o.taskId || '').slice(0, 8) || 'Another worktree')}</strong>${files.slice(0, 3).map(file => `<code>${esc(file)}</code>`).join('')}${files.length > 3 ? `<span>and ${files.length - 3} more</span>` : ''}</li>`;
        }).join('')}</ul></div>` : '';
        const error = item.landError || item.landed?.applyError;
        const calloutTone = tStatus === 'failed' || item.landError ? 't-red' : 't-amber';
        const calloutHtml = (blockerText || error || overlapHtml)
          ? `<div class="pp-callout ${calloutTone}">${ICON.alert}<div class="pp-callout-body">${blockerText ? `<p class="pp-task-blocker"><strong>Needs attention</strong> — <span>${esc(blockerText)}</span></p>` : ''}${error ? `<p class="pp-task-error">${esc(error)}</p>` : ''}${overlapHtml}</div></div>`
          : (tStatus === 'failed' ? `<div class="pp-callout t-red">${ICON.alert}<div class="pp-callout-body"><p class="pp-task-error">Execution ended without a usable result.</p></div></div>` : '');
        const eyebrow = item.batchId ? 'Batch' : 'Task';
        const title = esc(item.title || 'Task for Dot');
        const pillBody = `${metaState.pillIcon || (metaState.dot ? '<i></i>' : '')}<span>${esc(metaState.label)}</span>`;
        const inlineBtns: string[] = [];
        const applyAct = actions.find((a) => a.action === 'applyDot' || a.action === 'merge');
        const diffAct = actions.find((a) => a.action === 'diffWorktree');
        const prAct = actions.find((a) => a.action === 'openPR');
        if (tStatus === 'ready') {
          if (applyAct) inlineBtns.push(`<button type="button" class="pp-jbtn is-primary" data-task-action="${esc(applyAct.action)}">${esc(applyAct.action === 'applyDot' ? 'Apply patch' : 'Merge')}</button>`);
          if (diffAct) inlineBtns.push(`<button type="button" class="pp-jbtn" data-task-action="diffWorktree">Diff</button>`);
        } else if (prAct) {
          inlineBtns.push(`<button type="button" class="pp-jbtn is-primary" data-task-action="openPR">${esc(prAct.text)}</button>`);
        }
        const chipsHtml = [
          sourceText ? `<code class="pp-chip pp-task-source">${ICON.branch}<span>${esc(sourceText)}</span></code>` : '',
          ...facts.map((f) => `<span class="pp-chip">${esc(f)}</span>`),
        ].filter(Boolean).join('');
        return `<div class="pp-msg is-me is-job is-task" data-msg-id="${esc(item.id)}" data-task-status="${esc(tStatus)}">
          <div class="pp-job-card ${metaState.tone}${metaState.muted ? ' is-muted' : ''}">
            <div class="pp-job-head">
              <span class="pp-job-kicker">${metaState.icon}<span>${eyebrow} · ${esc(shortId)}</span></span>
              <span class="pp-status-pill">${pillBody}</span>
            </div>
            <${primary ? `button type="button" title="${esc(primary.text)}"` : 'div'} class="pp-job-title" data-review-title${actions.length ? ' aria-haspopup="menu" tabindex="0"' : ''}>
              <span>${title}</span>${primary ? `<span class="pp-task-open-mark" aria-hidden="true">${ICON.link}</span>` : ''}
            </${primary ? 'button' : 'div'}>
            ${(bodyLead || bodySecond || showRequest) ? `<div class="pp-task-copy">${bodyLead ? `<p class="pp-task-update">${esc(bodyLead)}</p>` : ''}${bodySecond ? `<p>${esc(bodySecond)}</p>` : ''}${showRequest ? `<p class="pp-task-input"><strong>Request:</strong> ${esc(request)}</p>` : ''}</div>` : ''}
            ${calloutHtml}
            ${checksText ? `<div class="pp-task-checks">${ICON.check24}<span><strong>Checks:</strong> ${esc(checksText)}</span></div>` : ''}
            ${attachments ? `<div class="pp-task-atts">${attachments}</div>` : ''}
            ${(chipsHtml || inlineBtns.length) ? `<div class="pp-job-foot">${chipsHtml ? `<div class="pp-job-chips">${chipsHtml}</div>` : ''}${inlineBtns.length ? `<div class="pp-job-actions">${inlineBtns.join('')}</div>` : ''}</div>` : ''}
          </div>
          <div class="pp-task-footer">${reactions}<div class="pp-meta">${time}${receipt}</div></div>
        </div>`;
      }
      if (item.type === 'job-request') {
        const jStatus = String(item.jobStatus || 'pending_approval');
        const statusMeta: Record<string, { tone: string; label: string; dot?: boolean; check?: boolean }> = {
          pending_approval: { tone: 't-amber', label: 'Waiting for approval', dot: true },
          accepted: { tone: 't-blue', label: 'Accepted', dot: true },
          started: { tone: 't-blue', label: 'Running', dot: true },
          finished: { tone: 't-green', label: 'Finished', check: true },
          failed: { tone: 't-red', label: 'Failed', dot: true },
          cancelled: { tone: 't-muted', label: 'Cancelled' },
          declined: { tone: 't-muted', label: 'Declined' },
        };
        const st = statusMeta[jStatus] || statusMeta.pending_approval;
        const projName = (data.projects || []).find((p: Rec) => p.id === item.projectId)?.name || item.projectId || 'Project';
        const chips: string[] = [projName];
        if (item.model || item.provider) chips.push(String(item.model || item.provider));
        const capParts: string[] = [];
        if (item.maxRuntimeSec) capParts.push(`${Math.round(Number(item.maxRuntimeSec) / 60)}m`);
        if (item.maxBudgetUsd) capParts.push(`$${Number(item.maxBudgetUsd).toFixed(2)}`);
        if (capParts.length) chips.push(capParts.join(' · '));
        if (item.toolScope) chips.push(item.toolScope === 'readonly' ? 'Read-only' : item.toolScope === 'edit' ? 'Edit' : 'Full');
        if (item.worktree) chips.push('Worktree');
        const jid = String(item.jobId || item.id);
        const jobFoot = jStatus === 'pending_approval'
          ? `<div class="pp-job-foot">
              <div class="pp-job-actions">
                <button type="button" class="pp-jbtn is-primary" data-job-action="approve" data-job-id="${esc(jid)}"${busy ? ' disabled' : ''}>${ICON.check24}<span>Approve</span></button>
                <button type="button" class="pp-jbtn" data-job-action="prefill" data-job-id="${esc(jid)}"${busy ? ' disabled' : ''}>${ICON.msg24}<span>Open in chat</span></button>
                <button type="button" class="pp-jbtn" data-job-action="decline" data-job-id="${esc(jid)}"${busy ? ' disabled' : ''}>${ICON.x24}<span>Deny</span></button>
              </div>
            </div>`
          : '';
        const receiptBits: string[] = [];
        if (item.modelUsed) receiptBits.push(`Model: ${item.modelUsed}`);
        if (item.budgetSpend) receiptBits.push(`Spend: ${item.budgetSpend}`);
        const receiptRow = receiptBits.length || item.artifactRef || item.jobError
          ? `<div class="pp-job-receipt">${receiptBits.length ? `<div class="pp-job-receipt-meta">${esc(receiptBits.join(' · '))}</div>` : ''}${item.artifactRef ? `<div class="pp-job-artifact">${esc(item.artifactRef)}</div>` : ''}${item.jobError ? `<div class="pp-job-err">${esc(item.jobError)}</div>` : ''}</div>`
          : '';
        return `<div class="pp-msg is-them is-job${jStatus === 'declined' ? ' is-dismissed' : ''}" data-msg-id="${esc(item.id)}" data-job-status="${esc(jStatus)}">
          <div class="pp-job-card ${st.tone}${jStatus === 'declined' || jStatus === 'cancelled' ? ' is-muted' : ''}">
            <div class="pp-job-head">
              <span class="pp-job-kicker">${ICON.terminal}<span>Local job request</span></span>
              <span class="pp-status-pill">${st.check ? ICON.check24 : st.dot ? '<i></i>' : ''}<span>${esc(st.label)}</span></span>
            </div>
            <div class="pp-job-title">${esc(item.summary || 'Requested task')}</div>
            <p class="pp-job-prompt">${esc(item.prompt || '')}</p>
            <div class="pp-job-chips">${chips.map((ch) => `<span class="pp-chip">${esc(ch)}</span>`).join('')}</div>
            ${receiptRow}
            ${jobFoot}
          </div>
          ${reactions}
          <div class="pp-meta">${time}${receipt}</div>
        </div>`;
      }
      const mine = item.from === 'me';
      const authorTag = mine && item.author ? `<div class="pp-byline">via ${esc(item.author)}</div>` : '';
      const rawAtts: Rec[] = Array.isArray(item.attachments) ? item.attachments : [];
      const imgs = rawAtts.filter((a) => a && a.kind === 'image');
      const nonImgs = rawAtts.filter((a) => a && a.kind !== 'image');
      const attHtml = rawAtts.length
        ? `<div class="pp-msg-atts">
            ${imgs.length ? `<div class="pp-att-grid${imgs.length === 1 ? ' is-single' : ''}">${imgs.map((img) => {
              const src = safePreviewUrl(img.previewUrl);
              return `<button type="button" class="pp-att-img" data-open-att="${esc(img.id)}" title="Open ${esc(img.name || 'image')}">
                ${src ? `<img src="${esc(src)}" alt="${esc(img.name || 'Attached image')}" loading="lazy">` : `<span class="pp-att-img-fallback">${ICON.photo}<span>${esc(img.name || 'Image')}</span></span>`}
              </button>`;
            }).join('')}</div>` : ''}
            ${nonImgs.length ? `<div class="pp-att-files">${nonImgs.map((f) =>
              `<button type="button" class="pp-att-file${f.kind === 'skill' ? ' is-skill' : ''}" data-open-att="${esc(f.id)}" title="Open ${esc(f.name || 'file')}">
                <span class="pp-att-file-ic">${f.kind === 'skill' ? ICON.skill : ICON.file}</span>
                <span class="pp-att-file-meta"><strong>${esc(f.kind === 'skill' ? String(f.name || '').replace(/\.SKILL\.md$/i, '') : (f.name || 'Attachment'))}</strong><span>${esc(f.kind === 'skill' ? 'Skill' : fmtBytes(f.size))}</span></span>
              </button>`,
            ).join('')}</div>` : ''}
          </div>`
        : '';
      const shareNoteBtn = mine && c.kind === 'person'
        ? `<button type="button" class="pp-react-add" data-share-msg="${esc(item.id)}" title="Copy encrypted share link" aria-label="Copy encrypted share link">${ICON.shareLink}</button>`
        : '';
      const viaLabel = !mine && item.via === 'bridge' ? ' · Bridge' : '';
      const hasReactions = Array.isArray(item.reactions) && item.reactions.length > 0;
      const textBubble = item.text ? `<div class="pp-bubble">${esc(item.text)}</div>` : '';
      if (mine) {
        return `<div class="pp-msg is-me${grpCls}${hasReactions ? ' has-reactions' : ''}${reactOpenRef === item.id ? ' is-react-open' : ''}" data-msg-id="${esc(item.id)}">${authorTag}${attHtml}${textBubble}${reactions}<div class="pp-meta">${shareNoteBtn}${time}${receipt}</div></div>`;
      }
      const handledTag = item.handled
        ? `<span class="pp-handled">· ${item.handled === 'sent-to-chat' ? 'Sent to chat' : item.handled === 'new-chat' ? 'New chat' : 'Dismissed'}</span>`
        : '';
      const inlineActions = item.handled
        ? ''
        : `<button type="button" class="pp-act is-primary" data-handle="sent-to-chat" data-ref="${esc(item.id)}">${ICON.msg24}<span>Send to chat</span></button><button type="button" class="pp-act" data-handle="new-chat" data-ref="${esc(item.id)}">Start new chat</button><button type="button" class="pp-act is-quiet" data-handle="dismissed" data-ref="${esc(item.id)}">${ICON.x24}<span>Dismiss</span></button>`;
      return `<div class="pp-msg is-them${grpCls}${item.handled === 'dismissed' ? ' is-dismissed' : ''}${hasReactions ? ' has-reactions' : ''}${reactOpenRef === item.id ? ' is-react-open' : ''}" data-msg-id="${esc(item.id)}">${authorTag}${attHtml}${textBubble}${reactions}<div class="pp-foot"><span class="pp-foot-time">${time}${esc(viaLabel)}${receipt}${handledTag}</span>${inlineActions}</div></div>`;
    }

    function renderMessages(c: Rec, items: Rec[]): string {
      const out: string[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const cur = items[i];
        const prev = items[i - 1];
        const next = items[i + 1];
        const prevGap = prev ? (Number(cur.ts) || 0) - (Number(prev.ts) || 0) : Infinity;
        const nextGap = next ? (Number(next.ts) || 0) - (Number(cur.ts) || 0) : Infinity;
        if (!prev || prevGap > 30 * 60_000) {
          if (cur.ts) out.push(`<div class="pp-day-sep"><span>${esc(dayHeading(cur.ts))}</span></div>`);
        }
        const samePrev = Boolean(prev && prevGap <= 10 * 60_000 && prev.type === 'message' && cur.type === 'message' && prev.from === cur.from && (prev.author || '') === (cur.author || ''));
        const sameNext = Boolean(next && nextGap <= 10 * 60_000 && next.type === 'message' && cur.type === 'message' && next.from === cur.from && (next.author || '') === (cur.author || '') && !(Array.isArray(cur.reactions) && cur.reactions.length) && cur.handled !== null === (next.handled !== null));
        out.push(renderItem(c, cur, { groupedTop: samePrev, groupedBottom: sameNext }));
      }
      return out.join('');
    }

    function presence(c: Rec, now = Date.now()) {
      if (!c.agent?.connected) return { live: false, label: 'Not configured' };
      const last = Number(c.agent.lastActivityAt) || 0;
      const recent = last > 0 && last <= now && now - last <= 15 * 60_000;
      if (!data.bridge?.running) return {
        live: false,
        label: recent ? 'Recently active · local bridge unavailable' : data.bridge?.available ? 'Bridge offline' : 'Bridge unavailable',
      };
      if (!recent) return { live: false, label: last ? 'No recent check-in' : 'Awaiting first check-in' };
      return { live: true, label: Number(c.agent?.events?.expiresAt) > now && c.agent?.events?.subscribed ? 'Instant wake' : 'Recently active' };
    }

    function renderThread(c: Rec): string {
      const agent = c.kind === 'agent';
      const { live, label } = presence(c);
      const connected = Boolean(c.agent?.connected);
      const items: Rec[] = thread?.items || [];
      const empty = agent
        ? (connected ? `${esc(c.name)} hasn't written yet. Leave a message below to get started.` : 'Open Setup to choose projects and connect your Dot.')
        : `Share a chat or skill with ${esc(c.name)}. Every link is end-to-end encrypted and copied for you.`;
      const skillPicker = skills ? `<div class="pp-card pp-skills"><div class="pp-skills-head"><h4>${skillsMode === 'attach' ? 'Attach a skill' : 'Share a skill'}</h4><button type="button" class="cs-btn is-quiet" data-skills-close>Cancel</button></div>
        ${skills.length ? `<div class="pp-skill-list">${skills.map((s) => `<button type="button" class="pp-skill" data-skill="${esc(s.name)}"><strong>${esc(s.name)}</strong><span>${esc(s.description || '')}</span></button>`).join('')}</div>` : '<p class="pp-hint">No skills installed.</p>'}</div>` : '';
      const stagedAtts = getAtts(c.id);
      const stagedSkills = getSkills(c.id);
      const chipsHtml = stagedAtts.length || stagedSkills.length
        ? `<div class="pp-compose-chips" aria-label="Attached items">
            ${stagedAtts.map((att) => {
              const src = safePreviewUrl(att.previewUrl);
              return att.kind === 'image'
                ? `<span class="pp-chip-img" title="${esc(att.name)}">
                    ${src ? `<img src="${esc(src)}" alt="${esc(att.name)}">` : `<span class="pp-chip-img-ic">${ICON.photo}</span>`}
                    <button type="button" class="pp-chip-rm" data-rm-att="${esc(att.id)}" aria-label="Remove ${esc(att.name)}">${ICON.x}</button>
                  </span>`
                : `<span class="pp-chip-file" title="${esc(att.name)}">${ICON.file}<span class="pp-chip-name">${esc(att.name)}</span><span class="pp-chip-size">${esc(fmtBytes(att.size))}</span><button type="button" class="pp-chip-rm" data-rm-att="${esc(att.id)}" aria-label="Remove ${esc(att.name)}">${ICON.x}</button></span>`;
            }).join('')}
            ${stagedSkills.map((sk) =>
              `<span class="pp-chip-skill">${ICON.skill}<span class="pp-chip-name">${esc(sk)}</span><button type="button" class="pp-chip-rm" data-rm-skill="${esc(sk)}" aria-label="Remove skill ${esc(sk)}">${ICON.x}</button></span>`,
            ).join('')}
          </div>`
        : '';
      const attachMenu = attachMenuOpen
        ? `<div class="pp-attach-menu" role="menu" aria-label="Attach to message">
            <button type="button" class="pp-attach-opt" role="menuitem" data-pick-files>${ICON.file}<span>Attach files…</span></button>
            <button type="button" class="pp-attach-opt" role="menuitem" data-pick-photos>${ICON.photo}<span>Attach photo…</span></button>
            <button type="button" class="pp-attach-opt" role="menuitem" data-pick-skill>${ICON.skill}<span>Attach skill…</span></button>
            <button type="button" class="pp-attach-opt" role="menuitem" data-share-chat>${ICON.chat}<span>Share current chat</span></button>
          </div>`
        : '';
      const voiceActive = voiceState !== 'idle' || polishing;
      const voiceLabel = polishing
        ? 'Polishing draft…'
        : voiceState === 'starting'
          ? 'Starting mic…'
          : voiceState === 'recording'
            ? 'Listening… · Esc to cancel'
            : voiceState === 'processing'
              ? 'Transcribing…'
              : '';
      const waveBarsHtml = Array.from({ length: 15 }, () => '<span class="pp-wave-bar"></span>').join('');
      const voiceBar = voiceActive
        ? `<div class="pp-voice-bar${voiceState === 'recording' ? ' is-recording' : ' is-processing'}" role="status">
            <span class="pp-wave" aria-hidden="true">${waveBarsHtml}</span>
            <span class="pp-voice-label">${esc(voiceLabel)}</span>
            ${voiceState === 'recording' ? `<button type="button" class="pp-voice-cancel" data-mic-cancel title="Cancel dictation">Cancel</button>` : ''}
          </div>`
        : '';
      const hasDraftText = Boolean((drafts.get(c.id) || '').trim());
      const canSend = (hasDraftText || stagedAtts.length > 0 || stagedSkills.length > 0) && !voiceActive && busy !== 'send';
      const vendorLabel = VENDORS.find(([id]) => id === c.vendor)?.[1] || 'Agent';
      const subline = agent
        ? `<span class="pp-sub-status" data-on="${live}"><span class="pp-sub-dot"></span>${label}</span><span class="pp-sub-sep">·</span><span class="pp-sub">${esc(vendorLabel)}</span>`
        : `<span class="pp-sub">${esc(c.email || 'Encrypted sharing')}</span>`;
      return `<header class="pp-head">
          <button type="button" class="pp-circle-btn pp-back" data-back aria-label="Back to the list">${ICON.back}</button>
          ${avatar(c, ' is-head', live)}
          <div class="pp-head-text">
            <h3>${esc(c.name)}</h3>
            <div class="pp-head-sub">${subline}</div>
          </div>
          <div class="pp-head-actions">
            ${agent
              ? `<button type="button" class="pp-pill-btn${setupOpen ? ' is-active' : ''}" data-setup aria-expanded="${setupOpen}">${ICON.gear}<span>Setup</span></button>`
              : `<button type="button" class="pp-pill-btn" data-share-chat title="Create an encrypted link to all completed turns. Anyone with the link can read them."${busy ? ' disabled' : ''}>${ICON.chat}<span>Chat link</span></button><button type="button" class="pp-pill-btn" data-share-skill${busy ? ' disabled' : ''}>${ICON.skill}<span>Skill</span></button>`}
            <button type="button" class="pp-circle-btn${confirmRemove ? ' is-danger' : ''}" data-remove title="${confirmRemove ? 'Click again to remove' : 'Remove'}" aria-label="${confirmRemove ? 'Confirm remove' : 'Remove'} ${esc(c.name)}">${confirmRemove ? 'Remove?' : ICON.trash}</button>
          </div>
        </header>
        <div class="pp-scroll">
          ${agent && setupOpen ? renderSetup(c) : ''}
          ${skillPicker}
          <div class="pp-msgs">${thread === null ? '<div class="pp-empty">Loading…</div>' : items.length ? renderMessages(c, items) : `<div class="pp-empty">${empty}</div>`}</div>
        </div>
        <div class="pp-drop-overlay" aria-hidden="true"><span>${ICON.photo} Drop photos or files to attach</span></div>
        <form class="pp-compose" data-form="send">
          <div class="pp-compose-box${voiceState === 'recording' ? ' is-recording' : ''}${polishing || voiceState === 'processing' ? ' is-processing' : ''}" style="--pp-mic-level:${micLevel.toFixed(3)}">
            ${chipsHtml}
            <textarea name="text" rows="1" maxlength="8000" placeholder="${esc(agent ? `Message ${c.name}… (paste or drop photos & files)` : `Message or note for ${c.name}…`)}" aria-label="Message"${polishing ? ' readonly' : ''}></textarea>
            ${voiceBar}
            <div class="pp-compose-toolbar">
              <div class="pp-compose-left">
                <div class="pp-attach-wrap">
                  <button type="button" class="pp-tool-btn${attachMenuOpen ? ' is-active' : ''}" data-attach-menu aria-label="Attach files, photos, or skills" aria-expanded="${attachMenuOpen}" title="Attach files, photos, skills, or chat">${ICON.plus}</button>
                  ${attachMenu}
                </div>
                <button type="button" class="pp-tool-btn" data-pick-photos aria-label="Attach photo" title="Attach photo or screenshot"${busy ? ' disabled' : ''}>${ICON.photo}</button>
                <button type="button" class="pp-tool-btn" data-pick-skill aria-label="Attach skill" title="Attach skill"${busy ? ' disabled' : ''}>${ICON.skill}</button>
              </div>
              <div class="pp-compose-right">
                <button type="button" class="pp-tool-btn pp-polish-btn${polishing ? ' is-busy' : ''}" data-polish aria-label="Reformat and polish draft" title="Reformat &amp; polish draft"${!hasDraftText || voiceActive || busy ? ' disabled' : ''}>${ICON.polish}</button>
                <button type="button" class="pp-tool-btn pp-mic-btn${voiceState === 'recording' ? ' is-recording' : voiceState === 'starting' || voiceState === 'processing' ? ' is-busy' : ''}" data-mic aria-label="${voiceState === 'recording' ? 'Stop dictation' : 'Voice dictation'}" aria-pressed="${voiceState === 'recording'}" title="${voiceState === 'recording' ? 'Stop dictation (Esc to cancel)' : 'Voice dictation'}"${polishing ? ' disabled' : ''}>${ICON.mic}</button>
                <button type="submit" class="pp-send" aria-label="${agent ? 'Send' : 'Send note'}"${canSend ? '' : ' disabled'}>${ICON.send}</button>
              </div>
            </div>
          </div>
        </form>`;
    }

    function render(): void {
      renderList();
      const c = contact();
      const old = pane.querySelector('.pp-compose textarea') as HTMLTextAreaElement | null;
      const focused = old && old === document.activeElement && old.dataset.owner === selected;
      const draft = drafts.get(selected);
      const scroller = pane.querySelector('.pp-scroll') as HTMLElement | null;
      const atBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
      const keepScroll = scroller?.scrollTop || 0;
      split.classList.toggle('has-pane', Boolean(adding || c));
      if (adding) {
        const previous = pane.querySelector<HTMLFormElement>('.pp-form');
        const fields = previous ? new FormData(previous) : null;
        pane.innerHTML = renderAdd();
        if (fields) for (const input of pane.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.pp-form [name]')) {
          if (fields.has(input.name)) input.value = String(fields.get(input.name));
        }
      }
      else if (c) pane.innerHTML = renderThread(c);
      else pane.innerHTML = `<div class="pp-empty pp-empty-pane"><strong>People & Agents</strong><span>${data.contacts.length ? 'Pick someone on the left.' : 'Add a co-worker to share chats and skills, or a 24/7 agent such as an OpenAI Dot that follows your chats and leaves you tasks.'}</span><button type="button" class="cs-btn is-primary" data-add>${ICON.plus}Add</button></div>`;
      const ta = pane.querySelector('.pp-compose textarea') as HTMLTextAreaElement | null;
      if (ta) {
        ta.dataset.owner = selected;
        if (draft) {
          ta.value = draft;
          ta.style.height = 'auto';
          ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
        }
        if (focused && old) {
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(old.selectionStart, old.selectionEnd);
        }
        syncComposeControls();
      }
      if (voiceState === 'recording') updateWaveBars(micLevel);
      const next = pane.querySelector('.pp-scroll') as HTMLElement | null;
      if (next) {
        const pinBottom = atBottom && !setupOpen && !skills;
        next.scrollTop = pinBottom ? next.scrollHeight : keepScroll;
        if (pinBottom) requestAnimationFrame(() => { next.scrollTop = next.scrollHeight; });
      }
    }

    const actionsForTitle = (node: HTMLElement) => {
      const c = contact();
      const id = node.closest<HTMLElement>('[data-msg-id]')?.dataset.msgId;
      const item = id && thread?.items?.find((row: Rec) => row.type === 'task' && row.id === id);
      return c && item ? reviewActions(c, item) : [];
    };
    const openReviewMenu = (event: MouseEvent | KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event instanceof KeyboardEvent && !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
      if (target.closest('button:not([data-review-title]), a, textarea, input')) return;
      const msgEl = target.closest<HTMLElement>('.pp-msg[data-msg-id]');
      if (!msgEl) return;
      const title = msgEl.classList.contains('is-task') ? msgEl.querySelector<HTMLElement>('[data-review-title]') : null;
      const entries = title ? actionsForTitle(title) : [];
      if (title && entries.length) {
        event.stopPropagation(); event.preventDefault();
        title.focus({ preventScroll: true });
        const rect = title.getBoundingClientRect();
        const point = event instanceof MouseEvent && (event.clientX || event.clientY) ? [event.clientX, event.clientY] : [rect.left, rect.bottom];
        window.showClankerContextMenu(point[0], point[1], 'Handoff actions', entries.map(({ action, text }) => ({
          action, text, run: () => { if (title.isConnected) actionsForTitle(title).find(x => x.action === action)?.run(); },
        })));
        return;
      }
      if (event instanceof MouseEvent) {
        event.stopPropagation();
        event.preventDefault();
        const rect = msgEl.getBoundingClientRect();
        const px = event.clientX || (rect.left + rect.width / 2);
        const py = event.clientY || (rect.top + 16);
        openReactPopover(msgEl, px, py);
      }
    };
    body.addEventListener('contextmenu', openReviewMenu);
    body.addEventListener('keydown', openReviewMenu);
    const selectedProjects = (): string[] => [...pane.querySelectorAll<HTMLInputElement>('[data-project]')].filter((i) => i.checked).map((i) => i.dataset.project as string);

    body.addEventListener('click', (event) => {
      const el = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!el || el.disabled) {
        let changed = false;
        if (reactOpenRef && !(event.target as HTMLElement).closest('.pp-react-picker')) { reactOpenRef = ''; changed = true; }
        if (attachMenuOpen && !(event.target as HTMLElement).closest('.pp-attach-wrap')) { attachMenuOpen = false; changed = true; }
        if (changed) render();
        return;
      }
      const d = el.dataset;
      const c = contact();
      if (d.reviewTitle !== undefined) { actionsForTitle(el).find(action => action.open)?.run(); return; }
      if (d.taskAction) { actionsForTitle(el).find(action => action.action === d.taskAction)?.run(); return; }
      if (d.remove === undefined) confirmRemove = false;
      if (d.reactRef === undefined && reactPopover) closeReactPopover();
      if (d.attachMenu === undefined && attachMenuOpen) attachMenuOpen = false;
      if (d.add !== undefined) { token = null; status.textContent = ''; adding = true; selected = ''; thread = null; render(); (pane.querySelector('input[name="name"]') as HTMLElement)?.focus(); return; }
      if (d.cancel !== undefined) { adding = false; render(); return; }
      if (d.kind) { addKind = d.kind === 'person' ? 'person' : 'agent'; const name = (pane.querySelector('input[name="name"]') as HTMLInputElement)?.value || ''; render(); const input = pane.querySelector('input[name="name"]') as HTMLInputElement; input.value = name; input.focus(); return; }
      if (d.open) { void open(d.open); return; }
      if (d.back !== undefined) { const id = selected; selected = ''; thread = null; render(); sections.querySelector<HTMLElement>(`[data-open="${CSS.escape(id)}"]`)?.focus(); return; }
      if (d.copy !== undefined) { void call('copy', { text: d.copy }).then((r) => flash(r.error || 'Copied.', r.error ? 'error' : '')); return; }
      if (d.githubReview && c) {
        void call('reviewGithubDelivery', { contactId: c.id, planId: d.githubReview }).then((result) => {
          if (result.error) flash(result.error, 'error');
        });
        return;
      }
      if (d.url) { void call('openUrl', { url: d.url }).then((r) => r.error && flash(r.error, 'error')); return; }
      if (!c) return;
      if (d.reactOpen !== undefined) {
        reactOpenRef = reactOpenRef === d.reactOpen ? '' : d.reactOpen;
        render();
        return;
      }
      if (d.reactRef && d.reactEmoji) {
        const ref = d.reactRef;
        const emoji = d.reactEmoji;
        reactOpenRef = '';
        void run(`react:${ref}`, 'react', { contactId: c.id, ref, emoji });
        return;
      }
      if (d.setup !== undefined) { setupOpen = !setupOpen; if (!setupOpen) { token = null; pairing = null; funnelIssue = null; } render(); return; }
      if (d.remove !== undefined) {
        if (!confirmRemove) { confirmRemove = true; render(); return; }
        confirmRemove = false;
        void run('remove', 'remove', { contactId: c.id }, `Removed ${c.name}.`).then((r) => { if (!r.error && selected === c.id) { drafts.delete(c.id); selected = ''; thread = null; render(); } });
        return;
      }
      if (d.connect !== undefined || d.token !== undefined) {
        const projects = selectedProjects();
        void run('connect', 'connectAgent', { contactId: c.id, projects }, d.token !== undefined ? 'New token issued. The old one stopped working.' : 'Connected. Copy the token now.').then((r) => {
          if (r.token && !modal.el?.hidden && selected === c.id) { token = { contactId: c.id, token: r.token }; pendingProjects = null; render(); }
        });
        return;
      }
      if (d.pair !== undefined) {
        funnelIssue = null;
        void run('pair', 'pairAgent', { contactId: c.id, projects: selectedProjects() }).then((r) => {
          if (r.error || selected !== c.id) return;
          if (r.funnel && !r.funnel.ok) { funnelIssue = { contactId: c.id, ...r.funnel }; pairing = null; }
          else if (r.pairing) { pairing = { contactId: c.id, ...r.pairing }; pendingProjects = null; flash('Ready. Paste the link in ChatGPT and enter the code when asked.'); }
          render();
        });
        return;
      }
      if (d.revoke !== undefined) { token = null; pairing = null; funnelIssue = null; void run('revoke', 'revokeAgent', { contactId: c.id }, `${c.name} is disconnected.`).then(() => load()); return; }
      if (d.handle) { void run(`handle:${d.ref}`, 'handle', { contactId: c.id, ref: d.ref, choice: d.handle }); return; }
      if (d.jobAction && d.jobId) { void run(`job:${d.jobId}`, 'jobAction', { contactId: c.id, jobId: d.jobId, choice: d.jobAction }); return; }
      if (d.shareChat !== undefined) { void run('share', 'shareChat', { contactId: c.id }).then((r) => { if (r.url) flash('Link copied. It opens in any browser and is end-to-end encrypted.'); }); return; }
      if (d.shareSkill !== undefined) {
        skillsMode = 'share';
        void call('shareSkill', { contactId: c.id }).then((r) => { if (selected !== c.id) return; if (r.error) flash(r.error, 'error'); else { skills = r.skills || []; render(); } });
        return;
      }
      if (d.attachMenu !== undefined) { attachMenuOpen = !attachMenuOpen; render(); return; }
      if (d.pickFiles !== undefined || d.pickPhotos !== undefined) {
        const imagesOnly = d.pickPhotos !== undefined;
        void call('pickFiles', { contactId: c.id, imagesOnly }).then((r) => {
          if (r.error) { flash(r.error, 'error'); return; }
          const added: Rec[] = Array.isArray(r.attachments) ? r.attachments : [];
          if (added.length) {
            setAtts(c.id, [...getAtts(c.id), ...added]);
            if (selected === c.id) render();
          }
        });
        return;
      }
      if (d.pickSkill !== undefined) {
        skillsMode = 'attach';
        void call('listSkills', { contactId: c.id }).then((r) => {
          if (selected !== c.id) return;
          if (r.error) flash(r.error, 'error');
          else { skills = r.skills || []; render(); }
        });
        return;
      }
      if (d.rmAtt) {
        setAtts(c.id, getAtts(c.id).filter((a) => a.id !== d.rmAtt));
        render();
        return;
      }
      if (d.rmSkill) {
        setSkillsList(c.id, getSkills(c.id).filter((s) => s !== d.rmSkill));
        render();
        return;
      }
      if (d.openAtt) {
        void call('openAttachment', { contactId: c.id, attachmentId: d.openAtt }).then((r) => { if (r.error) flash(r.error, 'error'); });
        return;
      }
      if (d.shareMsg) {
        void run('share', 'shareMessage', { contactId: c.id, ref: d.shareMsg }).then((r) => {
          if (r.url) flash('Encrypted share link copied.');
        });
        return;
      }
      if (d.mic !== undefined) {
        if (voiceState === 'idle') { voiceState = 'starting'; render(); }
        vscode.postMessage({ type: 'micToggle' });
        return;
      }
      if (d.micCancel !== undefined) {
        vscode.postMessage({ type: 'micCancel' });
        return;
      }
      if (d.polish !== undefined) {
        const ta = pane.querySelector('.pp-compose textarea') as HTMLTextAreaElement | null;
        const draftText = ta?.value || drafts.get(c.id) || '';
        if (!draftText.trim() || polishing) return;
        polishing = true;
        polishContact = c.id;
        render();
        vscode.postMessage({ type: 'polishPrompt', text: draftText, requestId: ++polishSeq, target: 'people' });
        return;
      }
      if (d.skillsClose !== undefined) { skills = null; render(); return; }
      if (d.skill) {
        const name = d.skill;
        skills = null;
        if (skillsMode === 'attach') {
          const cur = getSkills(c.id);
          if (!cur.includes(name)) setSkillsList(c.id, [...cur, name]);
          render();
          return;
        }
        void run('share', 'shareSkill', { contactId: c.id, skill: name }).then((r) => { if (r.url) flash(`Link to ${name} copied.`); });
        return;
      }
    });
    body.addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const c = contact();
      if (!input.dataset.project || !c) return;
      pendingProjects = new Set(selectedProjects());
      if (c.agent?.connected) void run('projects', 'setProjects', { contactId: c.id, projects: [...pendingProjects] }, 'Saved. It sees the new projects on its next check.').then(() => { pendingProjects = null; return load(); });
    });
    body.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.target as HTMLFormElement;
      const c = contact();
      if (form.dataset.form === 'add') {
        const fields = Object.fromEntries(new FormData(form)) as Record<string, string>;
        if (!fields.name?.trim()) return;
        void run('add', 'add', { contact: { name: fields.name.trim(), kind: addKind, vendor: fields.vendor, email: fields.email } }, `Added ${fields.name.trim()}.`).then((r) => {
          if (r.contact) { adding = false; void open(r.contact.id); }
        });
        return;
      }
      if (form.dataset.form === 'send' && c) {
        const ta = form.querySelector('textarea') as HTMLTextAreaElement;
        const text = ta.value.trim();
        const atts = getAtts(c.id);
        const sk = getSkills(c.id);
        if ((!text && !atts.length && !sk.length) || busy || voiceState !== 'idle' || polishing) return;
        drafts.delete(c.id);
        draftAttachments.delete(c.id);
        draftSkills.delete(c.id);
        attachMenuOpen = false;
        ta.value = '';
        void run('send', 'send', {
          contactId: c.id,
          text,
          ...(atts.length ? { attachments: atts.map(({ id, name, mime, size, kind }) => ({ id, name, mime, size, kind })) } : {}),
          ...(sk.length ? { skills: sk } : {}),
        }).then((r) => {
          if (r.error) {
            if (!drafts.has(c.id) && text) drafts.set(c.id, text);
            if (!draftAttachments.has(c.id) && atts.length) setAtts(c.id, atts);
            if (!draftSkills.has(c.id) && sk.length) setSkillsList(c.id, sk);
            if (selected === c.id) render();
          }
        });
      }
    });
    body.addEventListener('paste', (event: ClipboardEvent) => {
      const c = contact();
      if (!c || !(event.target as HTMLElement)?.closest('.pp-compose')) return;
      const files = [...(event.clipboardData?.files || [])];
      if (!files.length) return;
      event.preventDefault();
      void uploadBrowserFiles(c.id, files);
    });
    pane.addEventListener('dragenter', (event) => {
      if (!contact() || !event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragDepth += 1;
      pane.classList.add('is-drag-over');
    });
    pane.addEventListener('dragover', (event) => {
      if (!contact() || !event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    pane.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) pane.classList.remove('is-drag-over');
    });
    pane.addEventListener('drop', (event) => {
      const c = contact();
      dragDepth = 0;
      pane.classList.remove('is-drag-over');
      if (!c || !event.dataTransfer?.files?.length) return;
      event.preventDefault();
      void uploadBrowserFiles(c.id, event.dataTransfer.files);
    });
    body.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (voiceState === 'recording' || voiceState === 'starting') {
          event.preventDefault();
          event.stopPropagation();
          vscode.postMessage({ type: 'micCancel' });
          return;
        }
        if (attachMenuOpen) {
          event.stopPropagation();
          attachMenuOpen = false;
          render();
          return;
        }
        if (reactPopover) {
          event.stopPropagation();
          closeReactPopover();
          return;
        }
      }
      const ta = event.target as HTMLElement;
      if (ta.tagName !== 'TEXTAREA' || !ta.closest('.pp-compose')) return;
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); (ta.closest('form') as HTMLFormElement).requestSubmit(); }
    });
    body.addEventListener('input', (event) => {
      const ta = event.target as HTMLTextAreaElement;
      if (ta.tagName !== 'TEXTAREA') return;
      if (selected) drafts.set(selected, ta.value);
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
      syncComposeControls();
    });

    return {
      hide() {
        token = null;
        attachMenuOpen = false;
        dragDepth = 0;
        pane.classList.remove('is-drag-over');
        if (voiceState === 'recording' || voiceState === 'starting') vscode.postMessage({ type: 'micCancel' });
        voiceState = 'idle';
        polishing = false;
        closeReactPopover();
        selected = ''; thread = null; adding = false; reactOpenRef = '';
        pane.replaceChildren();
      },
      show(contactId?: string, options: { add?: boolean } = {}) {
        if (options.add) { adding = true; selected = ''; thread = null; }
        render();
        void load().then(() => {
          if (modal.el?.hidden) return;
          if (contactId && data.contacts.some((c: Rec) => c.id === contactId)) void open(contactId);
          else if (!adding && !selected && data.contacts.length) void open([...data.contacts].sort((a: Rec, b: Rec) => (b.unread || 0) - (a.unread || 0) || (b.lastTs || 0) - (a.lastTs || 0))[0].id);
          if (adding) (pane.querySelector('input[name="name"]') as HTMLElement)?.focus({ preventScroll: true });
        });
      },
      setSummary(summary: Rec) {
        if (modal.el?.hidden) return;
        const known = new Map((data.contacts || []).map((c: Rec) => [c.id, c.unread]));
        const changed = (summary?.contacts || []).some((c: Rec) => known.get(c.id) !== c.unread) || (summary?.contacts || []).length !== known.size;
        if ((!changed && !summary.threadsChanged) || adding) return;
        void load().then(async () => {
          const id = selected;
          if (!id || modal.el?.hidden || !summary.threadsChanged && !(summary.contacts || []).some((c: Rec) => c.id === id && c.unread)) return;
          const result = await call('thread', { contactId: id });
          if (selected === id && result.thread) { thread = result.thread; data.contacts = data.contacts.map((c: Rec) => (c.id === id ? { ...c, unread: 0 } : c)); render(); }
        });
      },
      handle(message) {
        if (message?.type === 'peopleResult') {
          const resolve = pending.get(message.requestId);
          if (!resolve) return false;
          pending.delete(message.requestId);
          resolve(message);
          return true;
        }
        if (message?.type === 'polishResult' && message.target === 'people') {
          if (message.requestId !== polishSeq) return true;
          polishing = false;
          if (message.error) { flash(message.error, 'error'); render(); return true; }
          const nextText = String(message.text || '');
          if (nextText && selected === polishContact) {
            render();
            insertIntoComposer(nextText, true);
            flash('Draft polished. Ctrl+Z restores what you wrote.');
          } else {
            render();
            flash('Nothing to improve — draft is already clear.');
          }
          return true;
        }
        const openInComposer = !modal.el?.hidden && Boolean(selected) && !adding;
        if (!openInComposer) return false;
        if (message?.type === 'micState') {
          const raw = String(message.state || 'idle');
          const next: typeof voiceState = raw === 'recording' || raw === 'starting' || raw === 'processing' ? raw : 'idle';
          const wasActive = voiceState !== 'idle';
          voiceState = next;
          if (next !== 'recording') micLevel = 0;
          render();
          return wasActive || next !== 'idle';
        }
        if (message?.type === 'micVolume') {
          if (voiceState !== 'recording') return false;
          const level = Math.max(0, Math.min(1, Number.isFinite(Number(message.displayLevel)) ? Number(message.displayLevel) : Number(message.level) || 0));
          micLevel = level;
          updateWaveBars(level);
          return true;
        }
        if (message?.type === 'voiceResult') {
          voiceState = 'idle';
          micLevel = 0;
          render();
          const text = String(message.output?.cleanedPrompt || '').trim();
          if (message.warning) flash(message.warning, 'error');
          if (text) insertIntoComposer(text, false);
          return true;
        }
        if (message?.type === 'voiceError') {
          voiceState = 'idle';
          micLevel = 0;
          render();
          flash(message.message || 'Voice input failed.', 'error');
          return true;
        }
        return false;
      },
    };
  };
})();

// Optional modules in the page: the card in a chat when an agent needs one, and the list in Settings > Skills.
// The host decides and installs (lib/module-host.ts); this only shows a state and reports a click.
(function () {
  'use strict';

  type Program = { title: string; install: string };
  type Card = { actionId: string; id: string; title: string; summary: string; reason: string; size: number; permissions: string[]; missing: Program[]; state: string; progress?: number; silent?: boolean; error?: string };
  type Row = { id: string; title: string; summary: string; status: string; size: number; permissions: string[]; missing: Program[]; update?: boolean; progress?: number | null; error?: string };
  type Post = (message: Record<string, unknown>) => void;

  // Tabler Icons Outline, MIT, Copyright (c) 2020-2026 Paweł Kuna.
  const icon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICONS = {
    module: icon('<path d="M4 7h3a1 1 0 0 0 1 -1v-1a2 2 0 0 1 4 0v1a1 1 0 0 0 1 1h3a1 1 0 0 1 1 1v3a1 1 0 0 0 1 1h1a2 2 0 0 1 0 4h-1a1 1 0 0 0 -1 1v3a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-1a2 2 0 0 0 -4 0v1a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h1a2 2 0 0 0 0 -4h-1a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1"/>'),
    chevron: icon('<path d="M6 9l6 6l6 -6"/>'),
    install: icon('<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4l0 12"/>'),
    no: icon('<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>'),
  };
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);
  const needs = (missing: Program[]) => (missing.length ? `Also needs ${missing.map((p) => p.title).join(' and ')}, which is not on this computer yet.` : '');

  function bar(title: string, share: number) {
    const track = make('div', 'module-bar');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', `Installing ${title}`);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.append(make('i', ''));
    setBar(track, share);
    return track;
  }
  function setBar(track: Element, share: number) {
    const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
    track.setAttribute('aria-valuenow', String(percent));
    (track.firstElementChild as HTMLElement).style.transform = `scaleX(${percent / 100})`;
  }

  const HEADS: Record<string, (c: Card) => string> = {
    asking: (c) => `Install ${c.title}?`,
    installing: (c) => `Installing ${c.title}`,
    on: (c) => `${c.title} installed`,
    declined: (c) => `${c.title} not installed`,
    failed: (c) => `${c.title} could not be installed`,
  };

  /** Draws a card, or the next state of one that is already there. */
  function card(data: Card, post: Post, existing?: HTMLDetailsElement | null): HTMLDetailsElement {
    const root = existing || make('details', 'approval-card module-card');
    const track = root.querySelector('.module-bar');
    if (existing && track && root.dataset.state === 'installing' && data.state === 'installing') { setBar(track, data.progress || 0); return root; }
    const hadFocus = root.contains(document.activeElement);
    const settled = data.state === 'on' || data.state === 'declined';
    root.dataset.actionId = data.actionId;
    root.dataset.state = data.state;
    root.className = `approval-card module-card${settled ? ` resolved is-${data.state === 'on' ? 'allowed' : 'denied'}` : ''}`;
    root.open = !settled;
    const head = make('summary', 'decision-head'), mark = make('span', 'decision-mark'), chevron = make('span', 'decision-chevron');
    mark.innerHTML = ICONS.module;
    chevron.innerHTML = ICONS.chevron;
    const title = make('span', 'decision-title', (HEADS[data.state] || HEADS.asking)(data));
    title.setAttribute('role', 'status');
    head.append(mark, title, make('span', 'approval-by', data.silent ? 'Added automatically, as your permissions allow' : data.reason), chevron);
    root.replaceChildren(head);

    if (data.reason) root.append(make('div', 'module-reason', data.reason));
    if (data.state === 'installing') { root.append(bar(data.title, data.progress || 0)); return root; }
    if (data.state === 'failed') root.append(make('div', 'approval-text module-error', data.error || 'Something went wrong.'));
    else {
      root.append(make('div', 'approval-text', data.summary));
      const list = make('ul', 'module-does');
      for (const line of data.permissions || []) list.append(make('li', '', line));
      root.append(list);
      if (data.missing?.length) root.append(make('div', 'approval-text module-needs', needs(data.missing)));
    }
    if (settled) {
      if (data.state === 'on') root.append(make('div', 'approval-text', 'Switch it off or remove it in Settings > Skills.'));
      return root;
    }
    const actions = make('div', 'approval-actions');
    const button = (svg: string, label: string, cls: string, install: boolean) => {
      const node = make('button', `approval-btn ${cls}`);
      node.type = 'button';
      node.innerHTML = svg;
      node.append(label);
      node.addEventListener('click', () => {
        for (const other of actions.querySelectorAll('button')) other.disabled = true;
        post({ type: 'moduleAnswer', actionId: data.actionId, install });
      });
      actions.append(node);
      return node;
    };
    const yes = button(ICONS.install, data.state === 'failed' ? 'Try again' : `Install (${size(data.size)})`, 'approval-approve', true);
    button(ICONS.no, 'Not now', 'approval-reject', false);
    root.append(actions);
    if (hadFocus) yes.focus({ preventScroll: true });
    return root;
  }

  /** The list in Settings. */
  function settings(host: HTMLElement, state: { modules: Row[]; policy?: { downloads: boolean; error?: string | null } }, post: Post) {
    const act = (id: string, action: string) => post({ type: 'moduleAction', id, action });
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.module;
    const rows = state.modules.map((m) => {
      const row = make('div', 'cs-row module-row'), info = make('div', 'cs-info'), actions = make('div', 'cs-ractions');
      row.dataset.moduleId = m.id;
      const installed = m.status === 'on' || m.status === 'off', busy = typeof m.progress === 'number';
      info.append(make('span', 'cs-title', m.title), make('span', 'cs-desc', m.summary));
      const note = m.status === 'blocked' ? 'Blocked by your organisation.' : m.error || (installed ? needs(m.missing) : '');
      if (note) info.append(make('span', `cs-desc module-note${m.error ? ' is-error' : ''}`, note));
      if (busy) info.append(bar(m.title, m.progress as number));
      const button = (label: string, action: string, cls = '') => {
        const node = make('button', `cs-btn is-small${cls}`, label);
        node.type = 'button';
        node.dataset.module = `${m.id}:${action}`;
        node.disabled = busy;
        node.addEventListener('click', () => act(m.id, action));
        actions.append(node);
        return node;
      };
      if (!installed && m.status !== 'blocked') {
        if (state.policy?.downloads !== false) button(`Install (${size(m.size)})`, 'install', ' is-primary');
        button('From file…', 'file', ' is-quiet').title = 'Install from a module file, for a computer without internet access';
      }
      if (installed) {
        if (m.update) button('Update', 'install');
        button('Remove', 'remove', ' is-quiet');
        const toggle = make('button', 'cs-switch');
        toggle.type = 'button';
        toggle.dataset.module = `${m.id}:toggle`;
        toggle.disabled = busy;
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-checked', String(m.status === 'on'));
        toggle.setAttribute('aria-label', m.title);
        toggle.addEventListener('click', () => act(m.id, m.status === 'on' ? 'disable' : 'enable'));
        actions.append(toggle);
      }
      row.append(info, actions);
      return row;
    });
    if (state.policy?.error) rows.unshift(make('p', 'cs-note module-note is-error', `Modules are blocked: ${state.policy.error}`) as unknown as HTMLDivElement);
    host.replaceChildren(...rows);
    if (focused) host.querySelector<HTMLElement>(`[data-module="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  (window as any).ClankerModules = { card, settings };
})();

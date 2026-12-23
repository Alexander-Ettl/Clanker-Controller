(function () {
  'use strict';

  const vscode = acquireVsCodeApi();

  const historyList = document.getElementById('historyList');
  const modelCards = document.getElementById('modelCards');
  const ICONS = window.AGENT_ICONS || {};
  const names = window.AGENT_NAMES || { claude: 'Claude Code', codex: 'Codex', gemini: 'Antigravity', opus: 'Claude Opus 5.5' };

  let lastQuotas = null;
  let firstUsageExpired = false;

  // The iOS app-icon shape for the chat tiles: a superellipse (|x|^5 + |y|^5 = 1), whose curvature flows into the
  // straight edges instead of jumping the way a circular corner radius does. CSS `border-radius` cannot draw it, so it
  // is a clip path in bounding-box units (any element can use clip-path: url(#squircle)).
  // The usage rings are gel glass (.ring > svg in launcher.css points its filter here). One filter on the whole ring, no extra
  // nodes, and no neon: the arc stays a translucent body of its own colour; a soft highlight runs along the lit (top left)
  // shoulder, and a thin denser edge on the far side gives it thickness, the way a drop of gel holds light. Nothing darkens
  // and nothing glows, so it reads the same on a light and a dark rail. The light comes from (1,-1) in the ring's own frame
  // (the ring svg is rotated -90deg on screen): azimuth 315 and the offset below.
  const RING_TUBE = `<filter id="ring-tube" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
    <feGaussianBlur in="SourceAlpha" stdDeviation="0.9" result="h"/>
    <feSpecularLighting in="h" surfaceScale="2.2" specularConstant="0.5" specularExponent="26" lighting-color="#fff" result="s"><feDistantLight azimuth="315" elevation="55"/></feSpecularLighting>
    <feComposite in="s" in2="SourceAlpha" operator="in" result="spec"/>
    <feOffset in="SourceAlpha" dx="0.55" dy="-0.55" result="lit"/>
    <feComposite in="SourceAlpha" in2="lit" operator="out" result="edge"/>
    <feGaussianBlur in="edge" stdDeviation="0.25" result="edge2"/>
    <feComposite in="SourceGraphic" in2="edge2" operator="in" result="rim"/>
    <feColorMatrix in="SourceGraphic" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0.82 0" result="body"/>
    <feMerge><feMergeNode in="body"/><feMergeNode in="rim"/><feMergeNode in="spec"/></feMerge>
  </filter>`;
  (function defineSquircle(n = 5, steps = 120) {
    const points = [];
    for (let i = 0; i < steps; i++) {
      const t = (2 * Math.PI * i) / steps;
      const c = Math.cos(t);
      const s = Math.sin(t);
      points.push(`${(0.5 + 0.5 * Math.sign(c) * Math.abs(c) ** (2 / n)).toFixed(4)} ${(0.5 + 0.5 * Math.sign(s) * Math.abs(s) ** (2 / n)).toFixed(4)}`);
    }
    // The chat tiles are the same squircle plus a bubble tail, in a 40x46 box: the squircle fills the top 40px and the
    // 6px-tall tail hangs below its bottom edge, set in from the right corner: a diagonal down to a rounded tip, then a
    // straight edge back up. It is ONE closed contour (the tail is spliced into the squircle's bottom edge), so there
    // is one outline, not a body and a tail overlapping.
    // The rim is the tile's own background; the fill (--bubble-fill-mask) is this same contour with a 2px black stroke
    // erased out of it, which removes exactly the 1px just inside the edge (the half outside is off the shape anyway),
    // all the way round the tail too.
    const bubblePath = (m) => {
      const yb = (x) => 20 + 20 * (1 - (Math.abs(x - 20) / 20) ** n) ** (1 / n);
      let d = '';
      let tailDone = false;
      for (let i = 0; i < steps; i++) {
        const t = (2 * Math.PI * i) / steps;
        const c = Math.cos(t);
        const s = Math.sin(t);
        const x = 20 + 20 * Math.sign(c) * Math.abs(c) ** (2 / n);
        const y = 20 + 20 * Math.sign(s) * Math.abs(s) ** (2 / n);
        if (y > 20 && x < 31 && x > 22.4) {
          if (!tailDone) d += `L${m(31, yb(31))}L${m(31, 44.6)}Q${m(31, 46.4)} ${m(29.6, 45.3)}L${m(22.4, yb(22.4))}`;
          tailDone = true;
          continue;
        }
        d += `${d ? 'L' : 'M'}${m(x, y)}`;
      }
      return `${d}Z`;
    };
    const fractions = (x, y) => `${(x / 40).toFixed(4)} ${(y / 46).toFixed(4)}`;
    const absolute = (x, y) => `${x.toFixed(2)} ${y.toFixed(2)}`;
    const squircleAbs = [];
    for (let i = 0; i < steps; i++) {
      const t = (2 * Math.PI * i) / steps;
      const c = Math.cos(t);
      const s = Math.sin(t);
      squircleAbs.push(`${(20 + 20 * Math.sign(c) * Math.abs(c) ** (2 / n)).toFixed(2)} ${(20 + 20 * Math.sign(s) * Math.abs(s) ** (2 / n)).toFixed(2)}`);
    }
    const squircleMask = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><mask id="m"><path d="M${squircleAbs.join('L')}Z" fill="#fff" stroke="#000" stroke-width="2" stroke-linejoin="round"/></mask><rect width="40" height="40" mask="url(#m)"/></svg>`;
    const fillMask = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 46"><mask id="m"><path d="${bubblePath(absolute)}" fill="#fff" stroke="#000" stroke-width="2" stroke-linejoin="round"/></mask><rect width="40" height="46" mask="url(#m)"/></svg>`;
    document.documentElement.style.setProperty('--squircle-fill-mask', `url("data:image/svg+xml,${encodeURIComponent(squircleMask)}")`);
    document.documentElement.style.setProperty('--bubble-fill-mask', `url("data:image/svg+xml,${encodeURIComponent(fillMask)}")`);
    document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><clipPath id="squircle" clipPathUnits="objectBoundingBox"><path d="M${points.join('L')}Z"/></clipPath><clipPath id="bubble" clipPathUnits="objectBoundingBox"><path d="${bubblePath(fractions)}"/></clipPath>${RING_TUBE}</defs></svg>`);
  })();

  // The rail lives in the chat's own webview. New chat, Manage chats and the Scheduled timer pill are the chat's own
  // buttons (main.js finds them by id); Settings, and the "+N" chip below, open their popup with the same window
  // message the host used to send.
  const openInChat = (type: string, extra?: Record<string, any>) => window.postMessage({ type, ...extra }, '*');
  document.getElementById('settingsBtn').addEventListener('click', () => openInChat('openSettings'));
  // Pop out: a new, empty chat in an editor tab beside this one (no rail there, the same chat window otherwise), for
  // working on several chats at once. Never a second view of this chat.
  document.getElementById('popOutBtn').addEventListener('click', () => vscode.postMessage({ type: 'newChatWindow' }));
  // Refresh: re-renders open chats and refreshes usage, history, queues and CLI state if anything gets stuck.
  const refreshBtn = document.getElementById('refreshBtn');
  let refreshStartedAt = 0, refreshTimer = null;
  const finishRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    if (!refreshBtn) return;
    const wait = Math.max(0, 480 - (Date.now() - refreshStartedAt));
    refreshTimer = setTimeout(() => {
      refreshBtn.classList.remove('is-refreshing');
      refreshBtn.removeAttribute('aria-busy');
      refreshTimer = null;
    }, wait);
  };
  refreshBtn?.addEventListener('click', () => {
    if (refreshBtn.classList.contains('is-refreshing')) return;
    refreshStartedAt = Date.now();
    refreshBtn.classList.add('is-refreshing');
    refreshBtn.setAttribute('aria-busy', 'true');
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshBtn.classList.remove('is-refreshing');
      refreshBtn.removeAttribute('aria-busy');
      refreshTimer = null;
    }, 5000);
    vscode.postMessage({ type: 'refreshSidebar' });
  });
  // One click starts every available update without leaving the chat.
  const updatesBtn = document.getElementById('updatesBtn');

  // Pending, running and completed updates share the same rows and pill.
  // No CLI reports its progress, so the bar is paced on how long that CLI's last update took (the host's estimate).
  const RESULT_HOLD_MS = 7000;
  const updateRows = new Map<string, ClankerUpdateEntry>();
  let updateDue = new Map<string, Omit<ClankerUpdateEntry, 'state'>>(), updateHold: ReturnType<typeof setTimeout> | null = null, updateTick: ReturnType<typeof setInterval> | null = null, manualUpdate = false;
  const statusLine = updatesBtn.querySelector('.upd-status');
  const rowsBox = updatesBtn.querySelector('.upd-rows');
  updatesBtn.addEventListener('click', () => {
    if (!updatesBtn.classList.contains('has-update-list')) {
      window.CLANKER_OPEN_SETTINGS?.('accounts');
      return;
    }
    if (updateDue.size || updatesBtn.classList.contains('is-updating')) {
      manualUpdate = true;
      if (updatesBtn.classList.contains('is-updating')) updatesBtn.classList.add('is-peek');
    }
    vscode.postMessage({ type: 'updateAllClis' });
  });

  const paced = (entry) => {
    const t = Math.min(1, Math.max(0, (Date.now() - entry.startedAt) / entry.estimateMs));
    return 0.94 * (1 - (1 - t) ** 3);
  };
  const versionText = (entry) => (entry.to && entry.from && entry.to !== entry.from ? `${entry.from} → ${entry.to}` : entry.to || entry.from || '');

  function updateRow(entry) {
    const { agent, name } = entry;
    if (!entry.row) {
      const row = document.createElement('span');
      row.className = 'upd-row';
      row.style.setProperty('--agent', `var(--${agent}-color)`);
      row.innerHTML = `<span class="upd-mark">${ICONS[agent] || ''}</span><span class="upd-main"><span class="upd-title"><span class="upd-name"></span><span class="upd-ver"></span></span><i class="upd-bar"><b></b></i></span><span class="upd-pct"></span>`;
      Object.assign(entry, { row, bar: row.querySelector('.upd-bar b'), pct: row.querySelector('.upd-pct'), ver: row.querySelector('.upd-ver') });
      rowsBox.append(row);
    }
    const hasRealProgress = typeof entry.progress === 'number';
    const progress = entry.state === 'running'
      ? (entry.queued ? 0 : hasRealProgress ? Math.max(0, Math.min(1, entry.progress)) : paced(entry))
      : entry.state === 'done' ? 1 : (entry.frozen || 0);
    entry.row.classList.toggle('is-pending', entry.state === 'pending');
    entry.row.classList.toggle('is-done', entry.state === 'done');
    entry.row.classList.toggle('is-failed', entry.state === 'failed');
    const grok = agent === 'grok' && !entry.app;
    entry.row.querySelector('.upd-name').textContent = entry.state === 'done'
      ? (grok && entry.text?.startsWith('Grok is already up to date') ? 'Grok is up to date'
        : grok && entry.text?.startsWith('No update available') ? 'Grok: no update available' : name + ': update is done')
      : grok && entry.state === 'failed' ? 'Grok: update failed' : name;
    entry.bar.style.setProperty('--p', progress.toFixed(3));
    entry.pct.textContent = entry.state === 'done' ? '✓' : entry.state === 'failed' ? '!' : entry.queued ? '…' : (!hasRealProgress && progress >= 0.93) ? '…' : `${Math.round(progress * 100)}%`;
    entry.ver.textContent = versionText(entry);
    entry.row.title = entry.state === 'failed' ? entry.text || 'Update failed' : '';
  }

  function renderUpdates() {
    const entries = [...updateRows.values()];
    const running = entries.filter(entry => entry.state === 'running');
    const failed = entries.filter(entry => entry.state === 'failed');
    const done = entries.filter(entry => entry.state === 'done');
    const state = running.length ? 'updating' : failed.length ? 'failed' : done.length ? 'done' : '';
    for (const entry of entries) updateRow(entry);
    updatesBtn.classList.toggle('has-update-list', entries.length > 0);
    updatesBtn.classList.toggle('is-updating', state === 'updating');
    updatesBtn.classList.toggle('is-done', state === 'done');
    updatesBtn.classList.toggle('is-failed', state === 'failed');
    updatesBtn.classList.toggle('is-single', entries.length === 1);
    updatesBtn.style.setProperty('--rows', String(entries.length));
    const noun = running.some(entry => entry.app) ? 'update' : 'CLI';
    statusLine.textContent = state === 'updating' ? `Updating ${running.length} ${noun}${running.length === 1 ? '' : 's'}…`
      : state === 'failed' ? (done.length ? 'Update finished with errors' : 'Update failed') : state === 'done' ? 'Update is done' : '';
    updatesBtn.hidden = !entries.length && !updatesBtn.closest('.launcher-actions');
    updatesBtn.setAttribute('aria-label', state === 'done' ? `${done.map(entry => entry.name).join(' and ')}: update is done`
      : state === 'failed' && failed.length === 1 && failed[0].agent === 'grok' && failed[0].text ? failed[0].text
        : statusLine.textContent || (entries.length ? `Update ${entries.map(entry => `${entry.name} ${versionText(entry)}`.trim()).join(', ')}` : 'CLI updates'));
    clearInterval(updateTick);
    updateTick = running.length ? setInterval(() => renderUpdates(), 300) : null;
  }

  function syncPendingUpdates() {
    for (const [key, entry] of updateRows) {
      if (entry.state === 'pending' && !updateDue.has(key)) { entry.row?.remove(); updateRows.delete(key); }
    }
    for (const [key, details] of updateDue) {
      const entry = updateRows.get(key);
      if (!entry || entry.state === 'pending') updateRows.set(key, { ...entry, ...details, state: 'pending' });
    }
  }

  function finishUpdates() {
    manualUpdate = false;
    updatesBtn.classList.remove('is-peek');
    if (updateDue.size) {
      for (const [key, entry] of updateRows) {
        if (entry.state !== 'pending') { entry.row?.remove(); updateRows.delete(key); }
      }
      syncPendingUpdates();
      renderUpdates();
      return;
    }
    updatesBtn.classList.add('is-collapsing');
    const reduced = (window.ClankerEffects?.motion ?? window.matchMedia('(prefers-reduced-motion: reduce)')).matches;
    updateHold = setTimeout(() => {
      if (!updateDue.size) updatesBtn.classList.add('is-exiting');
      updateHold = setTimeout(() => {
        updateRows.clear();
        rowsBox.replaceChildren();
        syncPendingUpdates();
        renderUpdates();
        updatesBtn.classList.remove('is-collapsing', 'is-exiting');
      }, reduced || updateDue.size ? 0 : 360);
    }, reduced ? 0 : 600);
  }

  function updatesStatus({ updating = {}, notes = {}, versions = {}, updates = [], apps = {}, appUpdating = {}, appNotes = {}, bundled = [] }: Record<string, any>) {
    const details = (agent: string, info: any, app = false) => ({ agent, app, name: app && info?.name || names[agent] || agent, from: info?.version, to: info?.latest });
    const dueEntries: Array<[string, Omit<ClankerUpdateEntry, 'state'>]> = [];
    for (const agent of updates) {
      if (versions[agent]?.outdated && !bundled.includes(agent)) dueEntries.push([agent, details(agent, versions[agent])]);
      if (apps[agent]?.outdated) dueEntries.push([`app:${agent}`, details(agent, apps[agent], true)]);
    }
    updateDue = new Map(dueEntries);
    syncPendingUpdates();
    const activeEntries: Array<[string, Partial<ClankerUpdateEntry> & { agent: string; name: string }]> = [
      ...Object.entries<any>(updating).map(([agent, info]): [string, any] => [agent, { ...details(agent, versions[agent]), ...info }]),
      ...Object.entries<any>(appUpdating).map(([agent, info]): [string, any] => [`app:${agent}`, { ...details(agent, apps[agent], true), ...info }]),
    ];
    const active = new Map(activeEntries);
    if (active.size) {
      clearTimeout(updateHold);
      updatesBtn.classList.remove('is-collapsing', 'is-exiting');
    }
    for (const [key, info] of active) {
      const entry = updateRows.get(key);
      if (entry?.state === 'running') Object.assign(entry, { startedAt: info.startedAt, estimateMs: info.estimateMs || 20000, progress: info.progress, queued: Boolean(info.queued) });
      else updateRows.set(key, { ...entry, ...info, state: 'running', estimateMs: info.estimateMs || 20000 });
    }
    let ended = false;
    for (const [key, entry] of updateRows) {
      if (entry.state !== 'running' || active.has(key)) continue;
      const note = (entry.app ? appNotes : notes)[entry.agent];
      const version = (entry.app ? apps : versions)[entry.agent]?.version;
      const finalProgress = typeof entry.progress === 'number' ? entry.progress : entry.queued ? 0 : paced(entry);
      Object.assign(entry, { state: note?.ok === false ? 'failed' : 'done', frozen: finalProgress, text: note?.text, to: version || entry.to });
      ended = true;
    }
    renderUpdates();
    if (ended && !active.size) {
      updatesBtn.classList.add('is-peek');
      clearTimeout(updateHold);
      updateHold = setTimeout(finishUpdates, RESULT_HOLD_MS);
    } else if (!updateRows.size || active.size) {
      clearTimeout(updateHold); // a new update started while the last result was still showing
      if (!updateRows.size) manualUpdate = false;
      updatesBtn.classList.toggle('is-peek', manualUpdate);
    }
  }

  // A reset less than a minute away reads as seconds ("42s"), not "now" or a rounded "1m": the label is redrawn once a second
  // while any reset is that close (see the ticker below), so it counts down to the moment it opens.
  function resetCountdown(resetsAt, now = Date.now()) {
    const ms = resetsAt * 1000 - now;
    return ms > 0 && ms < 60000 ? `${Math.ceil(ms / 1000)}s` : null;
  }
  const resetWithinMinute = (node) => !!node && typeof node === 'object' && Object.entries(node).some(([key, value]) => (key === 'resetsAt' && typeof value === 'number' && resetCountdown(value) !== null) || (value && typeof value === 'object' && resetWithinMinute(value)));

  // P16-M: legible model cards with 5h and 7d "% remaining" gauges.
  function resetsIn(resetsAt) {
    if (!resetsAt) return '';
    const now = Date.now();
    const ms = resetsAt * 1000 - now;
    if (!(ms > 0)) return 'resetting';
    if (ms < 60000) return `resets in ${resetCountdown(resetsAt, now)}`;
    const minutes = Math.round(ms / 60000);
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    const m = minutes % 60;
    return `resets in ${d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`}`;
  }

  // The 5h reset as a bare countdown ("1h 50m", "45m", "2d 3h"), small and dim under the percentage; the tooltip spells it out.
  function resetShort(resetsAt) {
    if (!resetsAt) return '';
    const seconds = resetCountdown(resetsAt);
    if (seconds) return seconds;
    const minutes = Math.round((resetsAt * 1000 - Date.now()) / 60000);
    if (!(minutes > 0)) return 'now';
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    const m = minutes % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  }

  // One ring per provider: the 5h window outside, the week inside, the provider's mark in the middle.
  // Beside it: % left (5h, then the week) and when the 5h window resets; the names live in the tooltip.
  const ringCircles = (r) => `<circle class="ring-track" cx="18" cy="18" r="${r}"/><circle class="ring-fill" cx="18" cy="18" r="${r}" pathLength="100"/>`;
  const pctOf = (window) => (typeof window?.remaining === 'number' ? Math.max(0, Math.min(100, Math.round(window.remaining))) : null);
  const isWeekly = (win) => win?.windowMinutes === 10080;
  const blockingWeek = (first?: ClankerQuotaWindow | null, second?: ClankerQuotaWindow | null) => first && !isWeekly(first)
    && isWeekly(second) && second.remaining === 0 && !second.stale && !second.assumedReset ? second : null;

  // Split mode: the Gemini circle is cut into one arc per quota pool, each with its own percentage and reset underneath.
  // To add a pool (say the Claude and GPT models), add its id here and a getter in `splitPools`; the arcs, gaps and labels
  // follow, up to four. A pool with no quota (no Argon on this plan) simply has no arc.
  const SPLIT_POOLS = ['gemini', 'argon'];
  const SEGMENT_SLOTS = window.ringSegments.MAX_SEGMENTS;
  // Per arc: the outer ring (track, fill) and the inner one. A pool with one window uses only the first pair, drawn thick.
  const segmentMarkup = () => Array.from({ length: SEGMENT_SLOTS }, () => '<path class="seg-track"/><path class="seg-fill" pathLength="100"/><path class="seg-track"/><path class="seg-fill" pathLength="100"/>').join('');
  // A pool's windows, the 5h first and the week second; one that has only a week has just that. The first is the pool's
  // headline: its percentage and reset sit under the arc, the week is the inner ring and the hover card.
  function splitPools(quota, { fiveHour, weekly, argonWeek }) {
    const week7d = (win) => win && { windowMinutes: 10080, ...win };
    const pools = {
      gemini: { label: 'Gemini', windows: [quota, quota?.secondary] },
      argon: { label: 'Argon', windows: [week7d(argonWeek)] },
      'claude-gpt': { label: 'Claude/GPT', windows: [fiveHour, week7d(weekly)] },
    };
    return SPLIT_POOLS.map((id) => { const windows = pools[id].windows.filter(Boolean); return { id, label: pools[id].label, windows, win: windows[0] }; });
  }
  const windowName = (win) => (win?.windowMinutes === 10080 ? '7d' : '5h');
  const windowSummary = (win) => `${windowName(win)} ${pctOf(win) === null ? 'no live quota' : `${pctOf(win)}% left`}${win?.resetsAt ? `, ${resetsIn(win.resetsAt)}` : ''}`;
  // The reset as tightly as it reads ("45m", "1h50m", "2d4h"): two of these sit side by side under a 47px ring.
  function resetTight(resetsAt) {
    if (!resetsAt) return '';
    const seconds = resetCountdown(resetsAt);
    if (seconds) return seconds;
    const minutes = Math.round((resetsAt * 1000 - Date.now()) / 60000);
    if (!(minutes > 0)) return 'now';
    const d = Math.floor(minutes / 1440), h = Math.floor((minutes % 1440) / 60), m = minutes % 60;
    return d ? `${d}d${h ? `${h}h` : ''}` : h ? `${h}h${m ? `${m}m` : ''}` : `${m}m`;
  }

  function modelCard(agent: string, quota: ClankerQuotaWindow | null | undefined, extras: any, connection: ClankerProviderConnection | null | undefined): ClankerModelCardElement {
    const card: ClankerModelCardElement = document.createElement('div');
    card.className = `model-card model-card-${agent}`;
    card.dataset.agent = agent;
    // Hovering the ring grows .ring-pill leftward out of it: both windows as bars with the exact % and reset (launcher.css).
    const pillRow = (label) => `<span class="ring-row"><span class="ring-row-name">${label}</span><i class="ring-bar"><b></b></i><span class="ring-row-pct"></span><span class="ring-row-eta"></span></span>`;
    card.innerHTML = `<span class="ring" tabindex="0" title=""><span class="ring-pill" aria-hidden="true"><span class="ring-burn"><b class="ring-burn-val"></b><span class="ring-burn-label"></span></span><span class="ring-rows">${pillRow('5h')}${pillRow('7d')}</span><span class="ring-fault"><span class="ring-fault-text"><span class="ring-fault-head"><b class="ring-fault-title"></b><i class="ring-fault-code"></i></span><span class="ring-fault-detail"></span></span><button class="ring-fault-btn" type="button"></button></span></span><svg viewBox="0 0 36 36" aria-hidden="true">${ringCircles(15)}${ringCircles(10)}<g class="ring-loader"><circle cx="18" cy="18" r="15" pathLength="100"/><circle cx="18" cy="18" r="10" pathLength="100"/></g><g class="ring-split">${agent === 'gemini' ? segmentMarkup() : ''}</g></svg><span class="ring-logo">${ICONS[agent] || ''}</span></span><b class="model-card-5h"></b><span class="model-card-7d"></span><span class="model-card-reset"></span><span class="model-card-split"></span>`;
    if (agent === 'gemini') {
      card.querySelector('.ring-rows').insertAdjacentHTML('afterbegin', '<span class="ring-group-name">Gemini Models</span>');
      card.querySelector('.ring-rows').insertAdjacentHTML('afterend', `<span class="ring-rows ring-rows-claude-gpt"><span class="ring-group-name">Claude and GPT models</span>${pillRow('5h')}${pillRow('7d')}</span><span class="ring-rows ring-rows-argon"><span class="ring-group-name">Gemini 4 Argon</span>${pillRow('7d')}</span>`);
    }
    if (agent === 'copilot') { // one monthly allowance, not a 5h window and a week
      const rows = card.querySelectorAll<HTMLElement>('.ring-row');
      rows[0].querySelector('.ring-row-name').textContent = 'Month';
      rows[1].hidden = true;
    }
    card.querySelector('.ring-fault-btn').addEventListener('click', () => card._fault && vscode.postMessage({ type: card._fault.action, agent }));
    const ring = card.querySelector<HTMLElement>('.ring');
    const fitPeek = () => {
      const room = ring.getBoundingClientRect().right - 8;
      ring.style.setProperty('--ring-room', `${room}px`);
      ring.classList.toggle('is-compact-peek', room < (agent === 'gemini' ? (card.classList.contains('has-argon') ? 620 : 500) : 290));
    };
    ring.addEventListener('pointerenter', fitPeek);
    ring.addEventListener('focusin', fitPeek);
    return updateModelCard(card, quota, extras, connection);
  }

  // Draws the arcs (reusing the same nodes, so a change sweeps) and the label under each: its percentage, and when it resets.
  function drawSegments(card: HTMLElement, segments: Array<{ id: string; label: string; windows: ClankerQuotaWindow[]; win?: ClankerQuotaWindow }>) {
    const { RINGS, layout, arcPath } = window.ringSegments;
    const arcs = [...card.querySelectorAll<SVGPathElement>('.ring-split path')];
    for (let slot = 0; slot < SEGMENT_SLOTS; slot++) {
      const pool = segments[slot];
      // Two windows: 5h outside, week inside. One window: a single thick arc. None (no live quota): two empty tracks.
      const windows = !pool ? [] : pool.windows.length ? pool.windows : [null, null];
      const specs = windows.length === 1 ? [RINGS.thick] : [RINGS.outer, RINGS.inner];
      for (let i = 0; i < 2; i++) {
        const [track, fill] = [arcs[slot * 4 + i * 2], arcs[slot * 4 + i * 2 + 1]];
        const used = i < windows.length;
        track.style.display = fill.style.display = used ? '' : 'none';
        if (!used) continue;
        const spec = specs[i];
        const d = arcPath(spec.radius, ...layout(segments.length, spec.radius, spec.trim)[slot]);
        if (track.getAttribute('d') !== d) { track.setAttribute('d', d); fill.setAttribute('d', d); }
        track.classList.toggle('is-thick', spec === RINGS.thick);
        fill.classList.toggle('is-thick', spec === RINGS.thick);
        const pct = i === 0 && blockingWeek(windows[0], windows[1]) ? 0 : pctOf(windows[i]);
        fill.style.setProperty('--pct', String(pct ?? 0));
        fill.style.visibility = pct > 0 ? 'visible' : 'hidden';
        fill.classList.toggle('is-low', pct !== null && pct <= 20);
      }
    }
    const labels = card.querySelector<HTMLElement>('.model-card-split');
    labels.classList.toggle('is-crowded', segments.length > 2); // three or four labels drop the % sign to fit the rail
    if ([...labels.children].map((el) => (el as HTMLElement).dataset.pool).join() !== segments.map((pool) => pool.id).join()) {
      labels.replaceChildren(...segments.map((pool) => {
        const col = document.createElement('span');
        col.className = 'split-col';
        col.dataset.pool = pool.id;
        col.innerHTML = '<b class="split-pct"></b><span class="split-eta"></span>';
        return col;
      }));
    }
    segments.forEach((pool, i) => {
      const col = labels.children[i] as HTMLElement;
      const blocked = blockingWeek(pool.windows[0], pool.windows[1]);
      const pct = blocked ? 0 : pctOf(pool.win);
      col.classList.toggle('is-low', pct !== null && pct <= 20);
      col.querySelector('.split-pct').textContent = pct === null ? '—' : String(pct);
      col.querySelector('.split-eta').textContent = resetTight((blocked || pool.win)?.resetsAt);
      col.title = `${pool.label}: ${pool.windows.length ? pool.windows.map(windowSummary).join('; ') : 'no live quota'}`;
    });
  }

  // What the Gemini circle draws: 'split' (default, one arc per pool), or one pool: 'argon', 'gemini' or 'claude-gpt' (aiChatPanel.antigravityRing).
  let ringSource = window.ANTIGRAVITY_RING || 'split';

  function updateModelCard(card: ClankerModelCardElement, quota: ClankerQuotaWindow | null | undefined, extras: any, connection: ClankerProviderConnection | null | undefined): ClankerModelCardElement {
    const agent = card.dataset.agent;
    const gemini = agent === 'gemini';
    // The circle is the quota's two windows (5h outside, week inside). Antigravity has three pools, so Settings picks which one
    // the circle draws; a pool with only a weekly window (or a single-window Grok allowance) is one circle, as wide as the outer ring.
    let first = quota, second = quota?.secondary, single = isWeekly(quota) || (agent === 'grok' && !second);
    let fiveHour, weekly, argonWeek, segments = null;
    if (gemini) {
      // A weekly-only pool (the language server sometimes reports just that bucket) shows no 5h row.
      const { claudeGpt, argon } = extras || {};
      fiveHour = isWeekly(claudeGpt) ? null : claudeGpt;
      weekly = isWeekly(claudeGpt) ? claudeGpt : claudeGpt?.secondary;
      argonWeek = isWeekly(argon) ? argon : argon?.secondary;
      const week7d = (win) => win && { windowMinutes: 10080, ...win };
      // Ultra shares Argon with the Gemini pool, so the language server may not list it: then the circle falls back to Gemini's.
      if (ringSource === 'split') {
        // Arcs for the pools that have a quota (the first always stays, so an empty ring still draws). The least-left one drives
        // the burn rate and the headline numbers.
        const pools = splitPools(quota, { fiveHour, weekly, argonWeek });
        segments = pools.filter((pool) => pool.win);
        if (!segments.length) segments = pools.slice(0, 1);
        first = window.ringSegments.binding(...segments.map(({ windows }) =>
          blockingWeek(windows[0], windows[1]) || window.ringSegments.binding(...windows))) || quota;
        second = null;
        single = false;
      } else if (ringSource === 'argon' && argonWeek) { first = week7d(argonWeek); second = null; single = true; }
      else if (ringSource === 'claude-gpt' && (fiveHour || weekly)) {
        single = !fiveHour;
        first = fiveHour || week7d(weekly);
        second = fiveHour ? weekly : null;
      }
    }
    const blocked = blockingWeek(first, second);
    const reported = pctOf(first);
    const five = blocked ? 0 : reported;
    const wait = blocked || first;
    const week = pctOf(second);
    const circles = card.querySelectorAll<SVGElement>('.ring-fill');
    card.classList.toggle('ring-single', single);
    card.querySelectorAll<SVGElement>('.ring > svg > circle').forEach((circle, i) => {
      if (i < 2) circle.style.display = single ? 'none' : '';
      else circle.setAttribute('r', single ? '15' : '10');
    });
    (single ? [null, five] : [five, week]).forEach((pct, i) => {
      const fill = circles[i];
      fill.style.setProperty('--pct', String(pct ?? 0));
      fill.style.visibility = pct > 0 ? 'visible' : 'hidden';
      fill.classList.toggle('is-low', pct !== null && pct <= 20);
    });
    card.classList.toggle('is-split', Boolean(segments));
    if (segments) drawSegments(card, segments);
    const short = agent === 'grok' ? quota : (isWeekly(quota) ? null : quota);
    const long = agent === 'grok' ? quota?.secondary : (isWeekly(quota) ? quota : quota?.secondary);
    const windows: Array<[number | null, ClankerQuotaWindow | null | undefined]> = [[pctOf(short), short], [pctOf(long), long]];
    const rows = card.querySelectorAll<HTMLElement>('.ring-row');
    if (agent === 'grok') {
      const label = quota?.windowLabel === 'month' ? 'Month'
        : quota?.windowLabel === '24h' ? '24h'
          : quota?.windowLabel === '7d' ? '7d'
            : quota?.windowLabel && quota.windowLabel !== 'quota' ? quota.windowLabel : 'Quota';
      rows[0].querySelector('.ring-row-name').textContent = label;
      rows[1].hidden = !second;
      if (second) rows[1].querySelector('.ring-row-name').textContent = second.windowLabel || '7d';
    }
    if (gemini) {
      windows.push([pctOf(fiveHour), fiveHour], [pctOf(weekly), weekly], [pctOf(argonWeek), argonWeek]);
      rows[0].hidden = isWeekly(quota);
      rows[2].hidden = isWeekly(extras?.claudeGpt);
      const { argon } = extras || {};
      // Ultra shares Argon with the Gemini pool, so the language server may not list it: then there is nothing to show.
      (card.querySelector('.ring-rows-argon') as HTMLElement).hidden = !argon;
      card.classList.toggle('has-argon', Boolean(argon));
    }
    windows.forEach(([pct, win], i) => {
      const row = rows[i];
      row.style.setProperty('--pct', String(pct ?? 0));
      row.classList.toggle('is-low', pct !== null && pct <= 20);
      row.querySelector('.ring-row-pct').textContent = pct === null ? '—' : `${pct}%`;
      row.querySelector('.ring-row-eta').textContent = resetShort(win?.resetsAt);
    });
    // An account Google has not verified: its Claude/GPT limits cannot be read, and the blank rows should say why.
    if (gemini && extras?.needsVerify) for (const row of [rows[2], rows[3]]) if (!row.hidden) row.querySelector('.ring-row-eta').textContent = 'verify';
    card.querySelector('.model-card-5h').textContent = five === null ? '—' : `${five}%`;
    card.querySelector('.model-card-7d').textContent = week === null ? (agent === 'copilot' || agent === 'grok' ? '' : '—') : `${week}%`;
    card.querySelector('.model-card-reset').textContent = resetShort(wait?.resetsAt);
    card.classList.toggle('is-empty', five === null);
    const isAcpQuota = Boolean(quota?.isAcp);
    const acpUnavailable = isAcpQuota && quota.available === false;
    const grokUnavailable = Boolean(quota?.unavailable && !quota?.unlimited);
    const quotaUnavailable = acpUnavailable || grokUnavailable;
    const acpRateLimited = Boolean(isAcpQuota && quota.rateLimited);
    card.classList.toggle('is-quota-unavailable', quotaUnavailable);
    if (quotaUnavailable) {
      card.querySelector('.model-card-5h').textContent = acpRateLimited ? 'Limited' : '—';
      card.querySelector('.model-card-7d').textContent = '';
      const subParts = [];
      if (quota.sessionCost?.formatted) subParts.push(quota.sessionCost.formatted);
      else if (quota.context && Number.isFinite(quota.context.percent)) subParts.push(`${quota.context.percent}% ctx`);
      card.querySelector('.model-card-reset').textContent = subParts.join(' · ') || 'No quota';
    }
    const spent = Boolean(blocked) || acpRateLimited || Boolean(first?.exhausted) || (wait && !wait.stale && !wait.assumedReset && Number.isFinite(wait.remaining)
      && wait.remaining <= 0 && (wait.resetsAt == null || wait.resetsAt * 1000 > Date.now()));
    card.classList.toggle('is-exhausted', Boolean(spent && !quotaUnavailable));
    const burn = quotaUnavailable
      ? (acpRateLimited ? 'Rate limited by provider' : (quota.reason || 'Quota not reported by provider'))
      : (spent ? 'Usage is spent' : window.burnRate.describe(first));
    const pace = quotaUnavailable || spent ? null : window.burnRate.estimate(first);
    const burnLabel = card.querySelector('.ring-burn');
    // One line, "7m of Usage remaining": the time until the quota is spent at the pace so far, or "Lasts" when the window resets first.
    // The full sentence stays in the tooltip.
    burnLabel.querySelector('.ring-burn-label').textContent = quotaUnavailable ? 'Quota unavailable' : spent ? '' : pace?.resetsFirst ? 'until the reset' : 'of Usage remaining';
    burnLabel.querySelector('.ring-burn-val').textContent = quotaUnavailable ? (acpRateLimited ? 'Rate limited' : '—') : spent ? 'Usage is spent' : !pace ? '–' : pace.resetsFirst ? 'Lasts' : window.burnRate.duration(pace.minutesLeft);
    burnLabel.classList.toggle('is-spent', Boolean(spent));
    burnLabel.classList.toggle('is-low', spent || pace?.resetsFirst === false);
    if (quotaUnavailable) {
      const tipLines = [`${ringName(agent)}: Quota unavailable — ${quota.reason || 'Quota not reported by provider'}`];
      if (quota.context && Number.isFinite(quota.context.used)) {
        const kTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.max(1, Math.round(n / 1000))}k`);
        tipLines.push(`Context: ${kTok(quota.context.used)}${quota.context.size ? ` / ${kTok(quota.context.size)}` : ''}${Number.isFinite(quota.context.percent) ? ` (${quota.context.percent}%)` : ''}`);
      }
      if (quota.sessionCost?.formatted) tipLines.push(`Session cost: ${quota.sessionCost.formatted}`);
      if (acpRateLimited) tipLines.push(`Rate limited: ${quota.rateLimitDetail || 'Provider rate limit active'}`);
      card.title = tipLines.join('\n');
    } else {
      const windowPhrase = first?.windowMinutes > 10080
        ? `month's ${first.detail?.what || 'allowance'}`
        : isWeekly(first)
          ? 'week'
          : first?.windowLabel === '24h'
            ? '24h window'
            : first?.windowLabel && first.windowLabel !== 'quota'
              ? `${first.windowLabel} window`
              : agent === 'grok'
                ? 'allowance'
                : '5h window';
      card.title = segments
        ? `${ringName(agent)}: ${segments.map((pool) => `${pool.label} ${pool.windows.length ? pool.windows.map(windowSummary).join(', ') : 'no live quota'}`).join(' · ')}`
        : `${ringName(agent)}: ${reported === null ? 'no live quota' : `${reported}% of the ${windowPhrase} left`}${first?.resetsAt ? `, ${resetsIn(first.resetsAt)}` : ''}${second ? `; ${windowSummary(second)}` : ''}`;
      if (blocked) card.title += '\nThe 5h window is blocked until the 7d allowance resets.';
      if (first?.detail && first.windowMinutes > 10080) {
        const { plan, used, entitlement, what } = first.detail;
        const count = Number(used).toLocaleString(undefined, { maximumFractionDigits: what === 'AI credits' ? 3 : 0 });
        card.title += `\n${plan}: ${count} of ${entitlement} ${what} used this month`;
      } else if (agent === 'grok' && first?.detail && Number.isFinite(first.detail.entitlement) && Number.isFinite(first.detail.used)) {
        const { plan, used, entitlement, what } = first.detail;
        card.title += `\n${plan || 'Grok'}: ${used} of ${entitlement}${what ? ` ${what}` : ''} used`;
      }
      if (isAcpQuota && quota.context && Number.isFinite(quota.context.used)) {
        const kTok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.max(1, Math.round(n / 1000))}k`);
        card.title += `\nContext: ${kTok(quota.context.used)}${quota.context.size ? ` / ${kTok(quota.context.size)}` : ''}${Number.isFinite(quota.context.percent) ? ` (${quota.context.percent}%)` : ''}`;
      }
      if (isAcpQuota && quota.sessionCost?.formatted) card.title += `\nSession cost: ${quota.sessionCost.formatted}`;
      if (acpRateLimited) card.title += `\nRate limited: ${quota.rateLimitDetail || 'Provider rate limit active'}`;
      card.title += spent ? `\n${burn}` : `\n${burn}\nAverage since this quota window started; includes idle time.`;
    }
    if (agent === 'gemini') {
      const describe = ([pct, win], label) => `${label}: ${pct === null ? 'no live quota' : `${pct}% left`}${win?.resetsAt ? `, ${resetsIn(win.resetsAt)}` : ''}`;
      card.title += `\nGemini models: ${describe(windows[0], '5h')}; ${describe(windows[1], '7d')}`;
      card.title += `\nClaude and GPT models: ${describe(windows[2], '5h')}; ${describe(windows[3], '7d')}`;
      if (extras?.needsVerify) card.title += '\nGoogle asks you to verify this account, so only the Gemini limit can be read. Verify it to see the 5h and Claude/GPT limits.';
      if (extras?.argon) card.title += `\nGemini 4 Argon: ${describe(windows[4], '7d')}`;
    }
    // A provider that cannot be used (not signed in, broken install, plan ended): a full red ring, "Not available", and on hover
    // the exit code, the reason and the one button that fixes it. `connection.fault` comes from CliAccounts.fault().
    const fault = connection?.fault || null;
    card._fault = fault;
    card.classList.toggle('is-faulty', Boolean(fault));
    const pill = card.querySelector('.ring-pill');
    if (fault) {
      pill.removeAttribute('aria-hidden'); // its button must be reachable
      card.querySelectorAll<SVGElement>('.ring-fill, .seg-fill').forEach((fill) => { fill.style.setProperty('--pct', '100'); fill.style.visibility = 'visible'; fill.classList.remove('is-low'); });
      card.querySelector('.model-card-5h').textContent = 'Not available';
      card.querySelector('.model-card-reset').textContent = '';
      card.querySelector('.ring-fault-title').textContent = fault.title;
      const code = card.querySelector<HTMLElement>('.ring-fault-code');
      code.textContent = fault.code ? `Exit code ${fault.code}` : '';
      code.hidden = !fault.code;
      const detail = card.querySelector<HTMLElement>('.ring-fault-detail');
      detail.textContent = fault.detail;
      detail.title = fault.detail;
      const button = card.querySelector('.ring-fault-btn');
      button.textContent = connection.settingUp && (fault.action === 'connectCli' || fault.action === 'fixCli') ? 'Waiting for sign-in…' : fault.label;
      card.title = `${ringName(agent)} is not available: ${fault.title}${fault.code ? ` (exit code ${fault.code})` : ''}\n${fault.detail}`;
    } else pill.setAttribute('aria-hidden', 'true');
    card.querySelector('.ring').setAttribute('aria-label', card.title);
    return card;
  }

  // Re-render in place (same nodes) so the rings sweep instead of popping.
  // No Opus card: it runs on the Claude account, so the Claude ring already shows its windows.
  // Only show enabled providers with favorites. Keep a favorited provider's fault card so it can be fixed from the rail.
  let connections: Record<string, ClankerProviderConnection> | null = null;
  let profiles: Record<string, any> | null = null;
  // With more than one Antigravity account the ring says whose usage it shows: "Antigravity · Work".
  const activeAccount = () => { const p = profiles?.gemini; return p?.accounts?.length > 1 ? p.accounts.find((a) => a.id === p.active)?.label || '' : ''; };
  const ringName = (agent) => `${names[agent] || agent}${agent === 'gemini' && activeAccount() ? ` · ${activeAccount()}` : ''}`;
  let favoriteAgents = new Set((window.MODEL_CATALOG || []).map((model) => model.agent));
  const isAcpProvider = (agent) => Boolean((window.PROVIDERS || []).find((p) => p.id === agent)?.isAcp);
  const isUnlimitedQuota = (quota) => Boolean(quota && (quota.unlimited === true || quota.hideRing === true));
  const sanitizeUsageVisibility = (raw): Record<string, 'show' | 'hide'> => {
    const out: Record<string, 'show' | 'hide'> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
      if (value === 'show' || value === 'hide') out[key] = value;
    }
    return out;
  };
  let usageRingVisibility: Record<string, 'show' | 'hide'> = sanitizeUsageVisibility(window.USAGE_RING_VISIBILITY);
  const poolsOf = (quotas) => ({ claudeGpt: quotas?.antigravityClaudeGpt, argon: quotas?.antigravityArgon, needsVerify: Boolean(quotas?.antigravityAccount?.needsVerify) });
  const hasNumericRemaining = (win) => typeof win?.remaining === 'number' && Number.isFinite(win.remaining);
  const hasLiveQuota = (agent, quotas) => {
    const quota = quotas?.[agent];
    if (!quota) return false;
    if (quota.isAcp && quota.available === false) return false;
    if (quota.unavailable && !quota.unlimited) return false;
    if (agent === 'gemini') {
      const pools = poolsOf(quotas);
      return hasNumericRemaining(quota)
        || hasNumericRemaining(quota.secondary)
        || hasNumericRemaining(pools.claudeGpt)
        || hasNumericRemaining(pools.claudeGpt?.secondary)
        || hasNumericRemaining(pools.argon)
        || hasNumericRemaining(pools.argon?.secondary);
    }
    return hasNumericRemaining(quota) || hasNumericRemaining(quota.secondary);
  };
  const candidateAgents = () => (window.PROVIDER_IDS || ['claude', 'codex', 'gemini'])
    .filter((agent) => (favoriteAgents.has(agent) || connections?.[agent]?.unavailable)
      && (!connections || connections[agent]?.enabled || isAcpProvider(agent)));
  const codexUsageUnavailable = (agent, quotas = lastQuotas) => {
    if (agent !== 'codex' || hasLiveQuota(agent, quotas) || isUnlimitedQuota(quotas?.[agent])) return false;
    const connection = connections?.codex;
    return Boolean(connection?.enabled && ['connected', 'ready'].includes(connection.auth)
      && !connection.usagePending && !connection.fault && (firstUsageExpired || quotas));
  };
  // Automatic visibility: keep faulty or loading rings visible, hide unlimited plans and providers without live usage.
  const autoVisibleFor = (agent, quotas = lastQuotas) => {
    if (connections?.[agent]?.fault) return true;
    if (isUnlimitedQuota(quotas?.[agent])) return false;
    if ((!quotas && !firstUsageExpired) || connections?.[agent]?.usagePending || codexUsageUnavailable(agent, quotas)) return true;
    return hasLiveQuota(agent, quotas);
  };
  const isRingVisible = (agent, quotas = lastQuotas) => {
    const pref = usageRingVisibility[agent];
    if (pref === 'show') return true;
    if (pref === 'hide') return false;
    return autoVisibleFor(agent, quotas);
  };
  // An unavailable CLI's models leave the catalog, but its ring stays (red) so hovering can say why and offer a retry.
  // Healthy providers with unlimited plans or no readable quota hide automatically unless the user overrides via right-click.
  const usableAgents = (quotas = lastQuotas) => candidateAgents().filter((agent) => isRingVisible(agent, quotas));
  const usageMenuHint = (agent, quotas = lastQuotas) => {
    if (connections?.[agent]?.fault) return 'Error';
    const quota = quotas?.[agent];
    if (isUnlimitedQuota(quota)) return 'Unlimited';
    if (codexUsageUnavailable(agent, quotas)) return 'Unavailable';
    if ((!quotas && !firstUsageExpired) || connections?.[agent]?.usagePending) return 'Loading';
    if (!hasLiveQuota(agent, quotas)) return 'No quota';
    if (agent === 'gemini') {
      const pools = poolsOf(quotas);
      const fiveHour = isWeekly(pools.claudeGpt) ? null : pools.claudeGpt;
      const weekly = isWeekly(pools.claudeGpt) ? pools.claudeGpt : pools.claudeGpt?.secondary;
      const argonWeek = isWeekly(pools.argon) ? pools.argon : pools.argon?.secondary;
      if (ringSource === 'argon' && argonWeek) {
        const p = pctOf(argonWeek);
        return p === null ? 'No quota' : `${p}%`;
      }
      if (ringSource === 'claude-gpt' && (fiveHour || weekly)) {
        const blocked = blockingWeek(fiveHour, weekly);
        const p = blocked ? 0 : pctOf(fiveHour || weekly);
        return p === null ? 'No quota' : `${p}%`;
      }
      if (ringSource === 'split') {
        const segs = splitPools(quota, { fiveHour, weekly, argonWeek }).filter((pool) => pool.win);
        const bindingWin = window.ringSegments.binding(...segs.map(({ windows }) =>
          blockingWeek(windows[0], windows[1]) || window.ringSegments.binding(...windows))) || quota;
        const p = pctOf(bindingWin);
        return p === null ? 'No quota' : `${p}%`;
      }
    }
    const blocked = blockingWeek(quota, quota?.secondary);
    const pct = blocked ? 0 : (pctOf(quota) ?? pctOf(quota?.secondary));
    return pct === null ? 'No quota' : `${pct}%`;
  };
  const persistUsageVisibility = () => {
    vscode.postMessage({ type: 'setUsageRingVisibility', value: { ...usageRingVisibility } });
  };
  function openUsageRingMenu(event: MouseEvent) {
    const candidates = candidateAgents();
    if (!candidates.length) return;
    event.preventDefault();
    event.stopPropagation();
    const entries: ClankerContextMenuEntry[] = candidates.map((agent) => ({
      icon: `<span class="usage-menu-icon" data-agent="${agent}" aria-hidden="true">${ICONS[agent] || ''}</span>`,
      text: ringName(agent),
      hint: usageMenuHint(agent, lastQuotas),
      selected: isRingVisible(agent, lastQuotas),
      keepOpen: true,
      action: `toggleUsageRing:${agent}`,
      run: (btn) => {
        const nextVisible = !isRingVisible(agent, lastQuotas);
        if (nextVisible === autoVisibleFor(agent, lastQuotas)) delete usageRingVisibility[agent];
        else usageRingVisibility[agent] = nextVisible ? 'show' : 'hide';
        persistUsageVisibility();
        renderModelCards(lastQuotas);
        if (btn) {
          btn.classList.toggle('is-selected', nextVisible);
          btn.setAttribute('aria-checked', String(nextVisible));
          const resetBtn = btn.closest('.image-context-menu')?.querySelector<HTMLButtonElement>('[data-action="resetUsageRings"]');
          if (resetBtn) resetBtn.disabled = Object.keys(usageRingVisibility).length === 0;
        }
      },
    }));
    entries.push(
      { divider: true },
      {
        icon: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.3-3.4"/><path d="M13 2.5v2.7h-2.7"/></svg>',
        text: 'Reset to automatic',
        action: 'resetUsageRings',
        disabled: Object.keys(usageRingVisibility).length === 0,
        run: () => {
          usageRingVisibility = {};
          persistUsageVisibility();
          renderModelCards(lastQuotas);
        },
      },
    );
    const railRect = document.querySelector('.rail')?.getBoundingClientRect();
    const menuX = railRect && railRect.left > 240 ? railRect.left - 234 : event.clientX;
    showRailMenu(menuX, event.clientY, 'Configure usage circles', entries, {
      heading: 'Usage circles',
      subheading: 'Choose which rings appear in the rail',
      className: 'is-chat-menu is-usage-menu',
    });
  }
  modelCards.closest('.rail-usage-section')?.addEventListener('contextmenu', openUsageRingMenu);
  document.querySelector('.rail')?.addEventListener('contextmenu', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('.rail-usage-section, .history-item, .project-item, .round-btn')) return;
    if (candidateAgents().length) openUsageRingMenu(event as MouseEvent);
  });
  let countdownActive = false;
  function renderModelCards(quotas?: Record<string, any> | null) {
    countdownActive = resetWithinMinute(quotas);
    syncQuotaSecTimer();
    const agents = usableAgents(quotas);
    const quotaFor = (agent) => codexUsageUnavailable(agent, quotas)
      ? { unavailable: true, reason: 'Codex did not report usage. Refresh to try again.' }
      : quotas?.[agent];
    if ([...modelCards.children].map((card) => (card as HTMLElement).dataset.agent).join() !== agents.join()) modelCards.replaceChildren(...agents.map((agent) => modelCard(agent, quotaFor(agent), poolsOf(quotas), connections?.[agent])));
    else agents.forEach((agent, i) => updateModelCard(modelCards.children[i] as ClankerModelCardElement, quotaFor(agent), poolsOf(quotas), connections?.[agent]));
    markSwitching();
  }
  // While an Antigravity account switch is checked, its ring shows the loader instead of the old account's numbers.
  // Account notices on the Settings button, built like the update pill: a red "!" stays on the button while a CLI account
  // has a problem, and the pill opens by itself when a notice changes (a switch starting, ending or failing).
  const settingsBtn = document.getElementById('settingsBtn');
  const noticeRows = settingsBtn.querySelector('.set-rows');
  let noticeKey = '', noticeHold = null, switchedTo = '', wasSwitching = false, switchedHold = null;
  // Dismissed notices stay hidden while the same problem lasts; once it clears or changes, the next one shows again.
  const dismissed = new Set();
  const MARKS = { error: '!', ok: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-7"/></svg>', busy: '' };
  function noticeTitle(agent, fault) {
    const who = agent === 'gemini' && activeAccount() ? activeAccount() : names[agent] || agent;
    if (agent === 'gemini' && fault.kind === 'signin') return `${who} is not signed in to Google`;
    if (fault.kind === 'verify') return fault.title.replace(/\.$/, '');
    return `${ringName(agent)}: ${fault.title.replace(/\.$/, '')}`;
  }
  function accountNotices(): ClankerNoticeItem[] {
    const switching = Boolean(profiles?.gemini?.switching) && !connections?.gemini?.login;
    const list: ClankerNoticeItem[] = switching ? [{ tone: 'busy', title: `Switching to ${activeAccount() || 'Antigravity'}…`, detail: 'Checking sign-in, loading usage.' }] : [];
    for (const [agent, connection] of Object.entries<ClankerProviderConnection>(connections || {})) {
      const who = agent === 'gemini' && activeAccount() ? activeAccount() : names[agent] || agent;
      if (connection?.enabled && connection.login) {
        const stage = connection.login.stage;
        list.push(stage === 'failed' ? { tone: 'error', key: `${agent}:login:${connection.login.error || ''}`, title: `Signing in ${who} did not finish`, detail: connection.login.error || 'Try again in Settings > Accounts.' }
          : { tone: 'busy', title: stage === 'waiting' ? `Signing in ${who}…` : stage === 'verifying' ? `Checking the code for ${who}…` : `Opening sign-in for ${who}…`, detail: stage === 'waiting' ? 'Paste the code from your browser in Settings > Accounts.' : 'One moment.' });
        continue;
      }
      if (connection?.enabled && connection.usagePending && !connection.fault) { list.push({ tone: 'busy', title: `${who} is signed in`, detail: 'Loading usage…' }); continue; }
      if (!connection?.enabled || !connection.fault || (agent === 'gemini' && switching)) continue;
      list.push({ tone: 'error', key: `${agent}:${connection.fault.kind}:${connection.fault.title}`, title: noticeTitle(agent, connection.fault), detail: connection.fault.detail || '' });
    }
    if (!list.length && switchedTo) list.push({ tone: 'ok', key: 'switched', title: `Switched to ${switchedTo}`, detail: 'Signed in, usage is up to date.' });
    for (const key of dismissed) if (!list.some((n) => n.key === key)) dismissed.delete(key);
    return list.filter((n) => !dismissed.has(n.key));
  }
  function renderNotices() {
    const switching = Boolean(profiles?.gemini?.switching);
    if (wasSwitching && !switching && !connections?.gemini?.fault) {
      switchedTo = activeAccount() || 'Antigravity';
      clearTimeout(switchedHold);
      switchedHold = setTimeout(() => { switchedTo = ''; renderNotices(); }, 6000);
    } else if (switching) switchedTo = '';
    wasSwitching = switching;
    const list = accountNotices();
    noticeRows.replaceChildren(...list.map((notice) => {
      const row = document.createElement('span');
      row.className = `set-row is-${notice.tone}`;
      row.innerHTML = `<span class="set-mark">${MARKS[notice.tone]}</span><span class="set-text"><b class="set-title"></b><span class="set-detail"></span></span>`;
      row.querySelector('.set-title').textContent = notice.title;
      row.querySelector('.set-detail').textContent = notice.detail;
      if (notice.key) {
        const close = document.createElement('span');
        close.className = 'set-close';
        close.dataset.key = notice.key;
        close.setAttribute('role', 'button');
        close.setAttribute('aria-label', `Dismiss: ${notice.title}`);
        close.title = 'Dismiss';
        close.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
        row.append(close);
      }
      row.title = notice.detail;
      return row;
    }));
    const tone = list.some((n) => n.tone === 'error') ? 'error' : list[0]?.tone || '';
    settingsBtn.classList.toggle('has-notice', list.length > 0);
    settingsBtn.dataset.tone = tone;
    settingsBtn.style.setProperty('--pill-h', `${8 + list.reduce((h, n) => h + (n.tone === 'error' ? 60 : 46), 0)}px`);
    settingsBtn.title = list.length ? '' : 'Chat settings';
    settingsBtn.setAttribute('aria-label', list.length ? `Chat settings. ${list.map((n) => n.title).join('. ')}${list.some((n) => n.key) ? '. Press Delete to dismiss.' : ''}` : 'Chat settings');
    const key = list.map((n) => `${n.tone}:${n.title}`).join('|');
    if (key === noticeKey) return;
    noticeKey = key;
    clearTimeout(noticeHold);
    settingsBtn.classList.toggle('is-peek', list.length > 0);
    if (list.length) noticeHold = setTimeout(() => settingsBtn.classList.remove('is-peek'), tone === 'busy' ? 30000 : tone === 'ok' ? 4000 : 7000);
  }

  // The rows sit inside the Settings button, so a dismiss click must not also open Settings.
  function dismissNotices(keys) {
    keys.forEach((key) => dismissed.add(key));
    if (keys.includes('switched')) { switchedTo = ''; clearTimeout(switchedHold); }
    renderNotices();
  }
  noticeRows.addEventListener('click', (event) => {
    const close = (event.target as HTMLElement | null)?.closest<HTMLElement>('.set-close');
    if (!close) return;
    event.preventDefault();
    event.stopPropagation();
    dismissNotices([close.dataset.key]);
  });
  // Keyboard: Delete or Backspace on the focused Settings button dismisses every notice it shows.
  settingsBtn.addEventListener('keydown', (event) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    const keys = [...noticeRows.querySelectorAll<HTMLElement>('.set-close')].map((close) => close.dataset.key);
    if (!keys.length) return;
    event.preventDefault();
    dismissNotices(keys);
  });

  // A ring spins while its numbers are on the way: an account switch, a sign-in checking its code, a fresh sign-in's first reading.
  function markSwitching() {
    for (const card of modelCards.querySelectorAll<HTMLElement>('.model-card[data-agent]')) {
      const agent = card.dataset.agent, connection = connections?.[agent];
      const busy = Boolean((agent === 'gemini' && profiles?.gemini?.switching) || connection?.usagePending || connection?.login?.stage === 'verifying');
      card.classList.toggle('is-loading', busy);
      if (busy) card.title = `Loading usage for ${agent === 'gemini' ? activeAccount() || 'Antigravity' : names[agent] || agent}…`;
      card.querySelector('.ring')?.setAttribute('aria-busy', String(busy));
    }
  }
  let quotaSecTimer = 0;
  const isLauncherVisible = () => !document.hidden && !document.documentElement.hasAttribute('data-webview-hidden');
  function syncQuotaSecTimer() {
    const active = isLauncherVisible() && Boolean(lastQuotas && (countdownActive || resetWithinMinute(lastQuotas)));
    if (active && !quotaSecTimer) {
      quotaSecTimer = setInterval(() => {
        if (isLauncherVisible() && lastQuotas && (countdownActive || resetWithinMinute(lastQuotas))) renderModelCards(lastQuotas);
        else syncQuotaSecTimer();
      }, 1000);
    } else if (!active && quotaSecTimer) {
      clearInterval(quotaSecTimer);
      quotaSecTimer = 0;
    }
  }
  setInterval(() => isLauncherVisible() && lastQuotas && renderModelCards(lastQuotas), 30000); // countdowns
  document.addEventListener('clanker-webview-visibility', () => {
    if (isLauncherVisible()) {
      if (lastQuotas) renderModelCards(lastQuotas);
      document.querySelectorAll<HTMLElement>('.rail .history-time[data-at]').forEach((label) => { label.textContent = railTime(label.dataset.at); });
    }
    syncQuotaSecTimer();
  });
  // Until the first quotas message arrives the rings show the loader (see .is-loading in launcher.css).
  modelCards.classList.add('is-loading');
  modelCards.setAttribute('aria-busy', 'true');
  renderModelCards();
  modelCards.querySelectorAll<HTMLElement>('.model-card').forEach((card) => { card.title = 'Loading usage…'; });
  const firstUsageDeadline = setTimeout(() => {
    firstUsageExpired = true;
    modelCards.classList.remove('is-loading');
    modelCards.removeAttribute('aria-busy');
    renderModelCards();
  }, 20_000);

  // P17-X: 24h unless the user picks '12h', or 'auto' (the editor language's own convention).
  const TIME_PREFS = window.TIME_PREFS || {};
  const HOUR_CYCLE = { '24h': 'h23', '12h': 'h12' }[TIME_PREFS.timeFormat || '24h'];
  const clockParts = (extra) => ({ ...extra, hour: '2-digit', minute: '2-digit', ...(HOUR_CYCLE ? { hourCycle: HOUR_CYCLE } : {}) });

  function modelMark(agent) {
    const mark = document.createElement('span');
    mark.className = 'agent-mark';
    mark.title = names[agent] || agent;
    mark.setAttribute('aria-label', mark.title);
    mark.innerHTML = ICONS[agent] || '';
    return mark;
  }

  // Under each tile, the Manage Chats wording in its short form (chat-time.js): "Just now", "4 min ago", the clock time today,
  // "Yesterday", then the date ("Sep 28"; "Sep 2025" once a year old).
  const railTime = (iso) => window.chatTime.chatTime(iso, { locale: TIME_PREFS.locale, hourCycle: HOUR_CYCLE, compact: true }).replace(/\s*min ago$/, 'm');
  setInterval(() => {
    if (!isLauncherVisible()) return;
    document.querySelectorAll<HTMLElement>('.rail .history-time[data-at]').forEach((label) => { label.textContent = railTime(label.dataset.at); });
  }, 30000);

  // Hovering a tile pulls its left edge out over the chat into a preview (launcher.css): the same bubble outline at the
  // wider size, so the two left corners keep their curvature and the tail stays put. CSS animates the width; this redraws
  // the outline (fill, sheen, rim, and the clip that keeps the rim to the 1px inside the edge) at every width it passes.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  let peekCount = 0;
  const peekShapes = new ResizeObserver((entries) => entries.forEach(({ target, contentRect }) => {
    if (!contentRect.width) return;
    const isFolder = target.classList.contains('is-folder-peek');
    const isTray = Boolean(target.closest('.project-chats-tray'));
    const h = Math.round(contentRect.height) || (isFolder || isTray ? 38 : 42);
    const outline = window.bubbleOutline(contentRect.width, h, isFolder || isTray ? 0 : 6);
    target.querySelectorAll('.history-peek-shape path').forEach((path) => path.setAttribute('d', outline));
  }));

  // Whether each sidebar chat tile shows its agent vendor logo ('agent') or its Clef work-context symbol ('context').
  // Never both at once: when 'context' is selected and a chat has a classified category, the symbol replaces the vendor
  // logo at full tile size; unclassified chats fall back to the agent logo (or the open dashed slot before the first turn).
  const CONTEXT = window.CONTEXT_ASSETS || { categories: [], icons: {} };
  const chatIconMode = () => (window.RAIL_LIMITS?.chatIcon === 'context' ? 'context' : 'agent');
  function contextOf(session) {
    if (chatIconMode() !== 'context') return null;
    const id = session.workContext?.categoryId;
    const category = CONTEXT.categories.find((entry) => entry.id === id);
    return category && CONTEXT.icons[id] ? { id, label: category.label, svg: CONTEXT.icons[id] } : null;
  }

  function contextMark(context) {
    const mark = document.createElement('span');
    mark.className = 'context-mark';
    mark.dataset.context = context.id;
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = context.svg;
    return mark;
  }

  function tileMark(session, agent) {
    const context = contextOf(session);
    if (context) return contextMark(context);
    if (agent) { const logo = modelMark(agent); logo.removeAttribute('title'); return logo; }
    const slot = document.createElement('span');
    slot.className = 'slot-mark';
    slot.setAttribute('aria-hidden', 'true'); // no turn yet: an open slot, not a blank tile
    return slot;
  }

  function historyPeek(session: ClankerChatSessionSummary, rowClasses: string, agent: string | undefined, title: string, context: { id: string; label: string; svg: string } | null, options: ClankerHistoryPeekOptions = {}) {
    const id = ++peekCount;
    const peek = document.createElement('div');
    peek.className = `history-peek ${rowClasses.replace('history-row', '').trim()}`;
    peek.setAttribute('aria-hidden', 'true');
    peek.innerHTML = `<svg class="history-peek-shape"><defs><clipPath id="peek-clip-${id}"><path/></clipPath><linearGradient id="peek-sheen-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".045"/><stop offset=".4" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><g clip-path="url(#peek-clip-${id})"><path class="history-peek-fill"/><path fill="url(#peek-sheen-${id})"/><path class="history-peek-rim"/></g></svg><div class="history-peek-text"><div class="history-peek-head"><div class="history-peek-title"></div><span class="history-peek-context" hidden></span></div><div class="history-peek-meta"><span class="history-peek-icons"></span><span class="history-peek-project"></span><span class="history-peek-last"></span></div></div><span class="history-peek-mark"></span>`;
    peek.querySelector('.history-peek-title').textContent = title;
    if (context) {
      const chip = peek.querySelector<HTMLElement>('.history-peek-context');
      chip.hidden = false;
      chip.textContent = context.label;
    }
    if (session.branchCount > 1) {
      const branchTag = document.createElement('span');
      branchTag.className = 'history-peek-branches';
      branchTag.innerHTML = `${MENU_ICONS.fork}<span>${session.branchCount}</span>`;
      peek.querySelector('.history-peek-head')?.append(branchTag);
    }
    if (session.worktreeBranch) {
      const wtTag = document.createElement('span');
      wtTag.className = 'history-peek-wt';
      wtTag.textContent = session.worktreeBranch.replace(/^clanker\//, '');
      wtTag.title = `Worktree: ${session.worktreeBranch}`;
      peek.querySelector('.history-peek-head')?.append(wtTag);
    }
    const parentProjectId = options.parentProjectId || null;
    const project = peek.querySelector('.history-peek-project');
    const icons = peek.querySelector('.history-peek-icons');
    if (parentProjectId === '__unassigned__') {
      project.textContent = 'Unassigned';
    } else if (parentProjectId) {
      // Already nested under its project: omit the parent project icon/name and only show cross-project touches.
      const otherIds = [...new Set(session.touchedProjectIds || [])].filter((pid) => pid && pid !== parentProjectId).slice(0, 3);
      for (const pid of otherIds) {
        const icon = window.railProjectMark?.(pid);
        if (icon) icons.append(icon);
      }
      project.textContent = '';
    } else {
      project.textContent = session.projectNames?.[0] || session.projectName || '';
      for (const pid of [...new Set([...(session.touchedProjectIds || []), session.projectId])].slice(0, 3)) {
        const icon = window.railProjectMark?.(pid);
        if (icon) icons.append(icon);
      }
    }
    const last = peek.querySelector('.history-peek-last');
    const message = session.lastMessage;
    if (message?.text) {
      const sender = document.createElement('b');
      sender.textContent = `${message.role === 'user' ? 'You' : (message.agent ? message.agent.charAt(0).toUpperCase() + message.agent.slice(1) : 'AI')}: `;
      last.append(sender, message.text);
    } else {
      last.textContent = 'No messages yet';
    }
    // The provider mark stays at the right end of the preview.
    peek.querySelector('.history-peek-mark').append(tileMark(session, agent));
    // The surrounding item opens the chat from either the tile or this expanded preview.
    peekShapes.observe(peek);
    return peek;
  }

  // Every row is a provider mark with a small work icon, so a long history is still a wall of look-alikes: the rail shows the live chats
  // and the latest few, and a "9+" chip opens Manage Chats (which also renames and deletes) for the rest.
  // Settings sets how many (window.RAIL_LIMITS.chats, 0 = all); 3 is the default.
  const railChats = () => window.RAIL_LIMITS?.chats || Infinity;
  let recentTimer;

  let lastSessions;
  let lastFolders = [];
  let chatFoldersEnabled = window.CHAT_FOLDERS_ENABLED !== false;
  let expandedFolderId = null;
  let railRenaming = false;
  const FOLDER_ICON_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5.2A1.7 1.7 0 0 1 3.7 3.5h2.2l1.4 1.6h5A1.7 1.7 0 0 1 14 6.8v4.5a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.3z"/></svg>';
  const FOLDER_OPEN_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 9.8 3.5-3.6 3.5 3.6"/></svg>';
  const PIN_BADGE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path class="pin-head" d="M9.2 3.5h5.6l-.5 6 3.2 3.6H6.5l3.2-3.6z"/><path d="M12 13.1v7.4"/></svg>';
  const MENU_ICONS = {
    popout: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.5 9v2.5a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2H7"/><path d="M10 2.5h3.5V6M13.5 2.5 8 8"/></svg>',
    rename: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.5 3.5l2 2M3 13l.7-2.8 7-7 2.1 2.1-7 7L3 13z"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.2 3.5h5.6l-.5 6 3.2 3.6H6.5l3.2-3.6z"/><path d="M12 13.1v7.4"/></svg>',
    category: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 8.3V3.8A1.2 1.2 0 0 1 3.8 2.6h4.5l5.1 5.1a1.4 1.4 0 0 1 0 2l-3.7 3.7a1.4 1.4 0 0 1-2 0z"/><circle cx="5.9" cy="5.9" r="1" fill="currentColor" stroke="none"/></svg>',
    folder: FOLDER_ICON_SVG,
    fork: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M7 3.5C7 4.70948 6.14112 5.71836 5 5.94999V6.5C5 6.89782 5.15804 7.27936 5.43934 7.56066C5.72064 7.84196 6.10218 8 6.5 8H9.5C9.89782 8 10.2794 7.84196 10.5607 7.56066C10.842 7.27936 11 6.89782 11 6.5V5.94999C9.85888 5.71836 9 4.70948 9 3.5C9 2.11929 10.1193 1 11.5 1C12.8807 1 14 2.11929 14 3.5C14 4.70948 13.1411 5.71836 12 5.94999V6.5C12 7.16304 11.7366 7.79893 11.2678 8.26777C10.7989 8.73661 10.163 9 9.5 9H8.5V10.05C9.64112 10.2816 10.5 11.2905 10.5 12.5C10.5 13.8807 9.38071 15 8 15C6.61929 15 5.5 13.8807 5.5 12.5C5.5 11.2905 6.35888 10.2816 7.5 10.05V9H6.5C5.83696 9 5.20107 8.73661 4.73223 8.26777C4.26339 7.79893 4 7.16304 4 6.5V5.94999C2.85888 5.71836 2 4.70948 2 3.5C2 2.11929 3.11929 1 4.5 1C5.88071 1 7 2.11929 7 3.5ZM4.5 2C3.67157 2 3 2.67157 3 3.5C3 4.32843 3.67157 5 4.5 5C5.32843 5 6 4.32843 6 3.5C6 2.67157 5.32843 2 4.5 2ZM8 11C7.17157 11 6.5 11.6716 6.5 12.5C6.5 13.3284 7.17157 14 8 14C8.82843 14 9.5 13.3284 9.5 12.5C9.5 11.6716 8.82843 11 8 11ZM13 3.5C13 4.32843 12.3284 5 11.5 5C10.6716 5 10 4.32843 10 3.5C10 2.67157 10.6716 2 11.5 2C12.3284 2 13 2.67157 13 3.5Z"/></svg>',
    branches: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M14 5.5C14 4.121 12.879 3 11.5 3C10.121 3 9 4.121 9 5.5C9 6.682 9.826 7.669 10.93 7.928C10.744 8.546 10.177 9 9.5 9H6.5C5.935 9 5.419 9.195 5 9.512V4.949C6.14 4.717 7 3.707 7 2.5C7 1.121 5.879 0 4.5 0C3.121 0 2 1.121 2 2.5C2 3.708 2.86 4.717 4 4.949V11.05C2.86 11.282 2 12.292 2 13.499C2 14.878 3.121 15.999 4.5 15.999C5.879 15.999 7 14.878 7 13.499C7 12.317 6.174 11.33 5.07 11.071C5.256 10.453 5.823 9.999 6.5 9.999H9.5C10.723 9.999 11.74 9.115 11.954 7.953C13.116 7.738 14 6.723 14 5.5ZM3 2.5C3 1.673 3.673 1 4.5 1C5.327 1 6 1.673 6 2.5C6 3.327 5.327 4 4.5 4C3.673 4 3 3.327 3 2.5ZM6 13.5C6 14.327 5.327 15 4.5 15C3.673 15 3 14.327 3 13.5C3 12.673 3.673 12 4.5 12C5.327 12 6 12.673 6 13.5ZM11.5 7C10.673 7 10 6.327 10 5.5C10 4.673 10.673 4 11.5 4C12.327 4 13 4.673 13 5.5C13 6.327 12.327 7 11.5 7Z"/></svg>',
    share: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 9.5v-7m0 0L5.5 5M8 2.5 10.5 5M3 10.5v1.8A1.2 1.2 0 0 0 4.2 13.5h7.6a1.2 1.2 0 0 0 1.2-1.2v-1.8"/></svg>',
    stop: '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.6"/></svg>',
    delete: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5"/></svg>',
  };

  function showRailMenu(x, y, label, entries, options = {}) {
    if (typeof window.showClankerContextMenu === 'function') {
      window.showClankerContextMenu(x, y, label, entries, null, options);
    }
  }

  function confirmRailAction(options) {
    if (typeof window.showClankerConfirm === 'function') return window.showClankerConfirm(options);
    return Promise.resolve(false);
  }

  function startRailRename(item, currentTitle, ariaLabel, onCommit) {
    const titleEl = item.querySelector('.history-peek-title');
    if (!titleEl) return;
    const input = document.createElement('input');
    input.className = 'history-rename';
    input.value = currentTitle || '';
    input.maxLength = 120;
    input.spellcheck = false;
    input.setAttribute('aria-label', ariaLabel);
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      railRenaming = false;
      item.classList.remove('is-editing');
      const next = input.value.trim();
      if (save && next && next !== currentTitle) onCommit(next);
      if (lastSessions) renderHistory(lastSessions, lastFolders);
      window.dispatchEvent(new Event('rail-rename-done'));
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
    railRenaming = true;
    item.classList.add('is-editing');
    titleEl.replaceChildren(input);
    input.focus();
    input.select();
  }

  // The project list arrives separately from the chats (main.js); the previews pick up its icons when it does.
  window.addEventListener('rail-projects', () => lastSessions && renderHistory(lastSessions, lastFolders));
  window.addEventListener('rail-limits', () => lastSessions && renderHistory(lastSessions, lastFolders));
  window.addEventListener('rail-chat-icon-changed', () => lastSessions && renderHistory(lastSessions, lastFolders));

  function folderMiniGrid(members) {
    if (!members.length) {
      const icon = document.createElement('span');
      icon.className = 'folder-empty-mark';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = FOLDER_ICON_SVG;
      return icon;
    }
    const grid = document.createElement('span');
    grid.className = 'folder-mini-grid';
    grid.setAttribute('aria-hidden', 'true');
    for (const member of members.slice(0, 4)) {
      const cell = document.createElement('span');
      cell.className = 'folder-mini-cell';
      const agent = member.latestAgent || (member.models || []).at(-1);
      cell.append(tileMark(member, agent));
      grid.append(cell);
    }
    return grid;
  }

  function folderPeek(entry, rowClasses, expanded) {
    const { folder, members } = entry;
    const id = ++peekCount;
    const peek = document.createElement('div');
    peek.className = `history-peek is-folder-peek ${rowClasses.replace('history-row', '').replace('is-folder-tile', '').trim()}`;
    peek.setAttribute('aria-hidden', 'true');
    peek.innerHTML = `<svg class="history-peek-shape"><defs><clipPath id="peek-clip-${id}"><path/></clipPath><linearGradient id="peek-sheen-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".045"/><stop offset=".4" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><g clip-path="url(#peek-clip-${id})"><path class="history-peek-fill"/><path fill="url(#peek-sheen-${id})"/><path class="history-peek-rim"/></g></svg><div class="history-peek-text"><div class="history-peek-head"><div class="history-peek-title"></div><span class="history-peek-context"></span></div><div class="history-peek-meta"><span class="history-peek-last"></span></div></div><span class="history-peek-mark"></span>`;
    peek.querySelector('.history-peek-title').textContent = folder.name;
    const chip = peek.querySelector('.history-peek-context');
    chip.textContent = members.length ? `${members.length} chat${members.length === 1 ? '' : 's'}` : 'Empty';
    const last = peek.querySelector('.history-peek-last');
    if (expanded) {
      last.textContent = 'Click to collapse folder';
    } else if (members.length) {
      last.textContent = members.slice(0, 3).map(s => s.title || s.preview || 'New chat').join(' · ');
    } else {
      last.textContent = 'No chats in folder';
    }
    const mark = peek.querySelector('.history-peek-mark');
    if (expanded) {
      const icon = document.createElement('span');
      icon.className = 'folder-collapse-mark';
      icon.innerHTML = FOLDER_OPEN_SVG;
      mark.append(icon);
    } else {
      mark.append(folderMiniGrid(members));
    }
    peekShapes.observe(peek);
    return peek;
  }

  function renderChatItem(session: ClankerChatSessionSummary, isRecent: (s: ClankerChatSessionSummary) => boolean, options: ClankerHistoryPeekOptions = {}) {
    // A plain div, not a button: it hosts its own nested controls cleanly.
    const row = document.createElement('div');
    row.className = `history-row${session.state === 'waiting' ? ' is-waiting' : ''}${isRecent(session) ? ' is-recent' : ''}${session.selected ? ' is-selected' : ''}`;
    if (session.selected) row.setAttribute('aria-current', 'true');
    // The last agent that actually worked in the chat (not the first one, and not the model picked in the composer).
    const agent = session.latestAgent || (session.models || []).at(-1);
    const context = contextOf(session);
    const title = session.title || session.preview || 'New chat';
    const lastText = session.lastMessage?.text ? ` · "${session.lastMessage.text.slice(0, 60)}…"` : '';
    // The hover preview shows all of this; the label is for screen readers.
    row.setAttribute('aria-label', `${session.pinned ? 'Pinned · ' : ''}${title}${lastText} · ${session.projectName ? `${session.projectName} · ` : ''}${session.worktreeBranch ? `Worktree ${session.worktreeBranch.replace(/^clanker\//, '')} · ` : ''}${agent ? `${names[agent] || agent} · ` : ''}${context ? `${context.label} · ` : ''}${window.chatTime.chatTime(session.updatedAt, { locale: TIME_PREFS.locale, hourCycle: HOUR_CYCLE })}${session.state === 'waiting' ? ' · Needs input' : ''}`);

    const lead = document.createElement('span');
    lead.className = 'history-lead';
    lead.append(tileMark(session, agent));
    const wideTitle = document.createElement('span');
    wideTitle.className = 'history-wide-title';
    wideTitle.textContent = title;
    row.append(lead);
    const time = document.createElement('span');
    time.className = 'history-time';
    time.dataset.at = session.updatedAt || '';
    time.textContent = railTime(session.updatedAt);
    const item = document.createElement('div');
    item.className = 'history-item';
    item.tabIndex = 0;
    item.dataset.id = session.id;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-label', row.getAttribute('aria-label'));
    wideTitle.title = title;
    wideTitle.setAttribute('aria-hidden', 'true');
    if (session.selected) item.setAttribute('aria-current', 'true');
    item.addEventListener('click', () => { if (!item.classList.contains('is-editing')) vscode.postMessage({ type: 'restoreChat', id: session.id }); });
    item.addEventListener('keydown', event => {
      if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); item.click(); }
    });
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const activeFolders = chatFoldersEnabled ? lastFolders : [];
      const currentFolder = activeFolders.find((folder) => Array.isArray(folder.chatIds) && folder.chatIds.includes(session.id)) || null;
      const badge = session.state === 'waiting'
        ? { text: 'Waiting', tone: 'amber' }
        : session.state
          ? { text: 'Running', tone: 'primary' }
          : session.pinned
            ? { text: 'Pinned', tone: 'muted' }
            : null;
      const metaParts = [];
      if (session.projectName) metaParts.push(session.projectName);
      if (currentFolder?.name) metaParts.push(currentFolder.name);
      if (session.worktreeBranch) metaParts.push(session.worktreeBranch.replace(/^clanker\//, ''));
      const entries: ClankerContextMenuEntry[] = [
        {
          icon: MENU_ICONS.popout,
          text: 'Pop out',
          accent: 'primary',
          action: 'popOutChat',
          title: 'Open this chat in a detached editor tab',
          run: () => vscode.postMessage({ type: 'popOutChat', id: session.id }),
        },
        {
          pair: [
            { icon: MENU_ICONS.rename, text: 'Rename', action: 'renameChat', run: () => startRailRename(item, title, 'Chat title', (next) => vscode.postMessage({ type: 'renameChat', id: session.id, title: next })) },
            { icon: MENU_ICONS.pin, text: session.pinned ? 'Unpin' : 'Pin', action: 'pinChat', run: () => vscode.postMessage({ type: 'pinChat', id: session.id, pinned: !session.pinned }) },
          ],
        },
        { icon: MENU_ICONS.category, text: 'Work category\u2026', action: 'setChatCategory', run: () => vscode.postMessage({ type: 'setChatCategory', id: session.id }) },
      ];
      if (activeFolders.length) {
        entries.push({
          icon: MENU_ICONS.folder,
          text: 'Move to folder\u2026',
          hint: currentFolder ? currentFolder.name : '',
          action: 'moveChatToFolder',
          run: () => {
            const folderItems: ClankerContextMenuEntry[] = activeFolders.map((folder) => ({
              icon: MENU_ICONS.folder,
              text: folder.name,
              selected: currentFolder?.id === folder.id,
              action: `setChatFolder:${folder.id}`,
              run: () => vscode.postMessage({ type: 'setChatFolder', chatId: session.id, folderId: currentFolder?.id === folder.id ? null : folder.id }),
            }));
            if (currentFolder) {
              folderItems.push({ divider: true }, {
                icon: MENU_ICONS.folder,
                text: 'Remove from folder',
                action: 'removeChatFromFolder',
                run: () => vscode.postMessage({ type: 'setChatFolder', chatId: session.id, folderId: null }),
              });
            }
            showRailMenu(event.clientX, event.clientY, `Move “${title}” to folder`, folderItems, {
              heading: 'Move to folder',
              subheading: title,
              className: 'is-chat-menu',
            });
          },
        });
      }
      if (typeof window.clankerMoveChatEntry === 'function') {
        const moveEntry = window.clankerMoveChatEntry(session, event.clientX, event.clientY);
        if (moveEntry) entries.push(moveEntry);
      }
      entries.push(
        { divider: true },
        { icon: MENU_ICONS.fork, text: 'Fork chat', action: 'forkChat', run: () => vscode.postMessage({ type: 'forkChat', id: session.id }) },
      );
      if (session.branchCount > 1) {
        entries.push({
          icon: MENU_ICONS.branches,
          text: 'View branches',
          hint: String(session.branchCount),
          action: 'viewBranches',
          run: () => {
            if (typeof window.openClankerBranchTree === 'function') window.openClankerBranchTree(session.id);
            else vscode.postMessage({ type: 'openBranchTree', chatId: session.id });
          },
        });
      }
      entries.push(
        {
          icon: MENU_ICONS.share,
          text: 'Share chat\u2026',
          action: 'shareChat',
          run: () => {
            if (typeof window.openClankerChatShare === 'function') window.openClankerChatShare(session.id);
            else vscode.postMessage({ type: 'chatShare', action: 'list', id: session.id });
          },
        },
        { divider: true },
      );
      if (session.state) entries.push({ icon: MENU_ICONS.stop, text: 'Stop', accent: 'amber', action: 'stopChat', run: () => vscode.postMessage({ type: 'stopChat', id: session.id }) });
      entries.push({
        icon: MENU_ICONS.delete,
        text: 'Delete',
        action: 'deleteChat',
        danger: true,
        run: () => {
          const branches = Number(session.branchCount) || 1;
          if (branches > 1) {
            void confirmRailAction({
              title: 'Delete branched chat?',
              body: `“${title}” has ${branches} connected branches in its fork tree. Delete only this branch (falling back to the previous branch), or delete the entire tree?`,
              choices: [
                { label: 'This branch', value: 'branch' },
                { label: `All ${branches} branches`, value: 'family', danger: true },
              ],
            }).then((scope) => {
              if (scope === 'branch' || scope === 'family') vscode.postMessage({ type: 'deleteChat', id: session.id, scope });
            });
            return;
          }
          void confirmRailAction({
            title: 'Delete chat?',
            body: `“${title}” will be moved to Recently Deleted and can be recovered for 7 days.`,
            confirmText: 'Delete',
            danger: true,
          }).then((ok) => {
            if (ok) vscode.postMessage({ type: 'deleteChat', id: session.id });
          });
        },
      });
      showRailMenu(event.clientX, event.clientY, `Actions for ${title}`, entries, {
        heading: title,
        subheading: metaParts.join(' · '),
        badge,
        className: 'is-chat-menu',
      });
    });
    if (agent) item.dataset.agent = agent; // the provider's colour for the orb
    item.append(row, time, wideTitle, historyPeek(session, row.className, agent, title, context, options));
    if (session.pinned) {
      // A pushpin on the tile's top-left corner (the same glyph as the project pins); pinned chats lead the list.
      const pin = document.createElement('span');
      pin.className = 'history-pin';
      pin.setAttribute('aria-hidden', 'true');
      pin.innerHTML = PIN_BADGE_SVG;
      item.append(pin);
    }
    if (session.state === 'running') {
      // The same orb as the chat's "Thinking" pill (.pending-orb, style.css).
      const orb = document.createElement('span');
      orb.className = 'pending-orb history-spinner';
      orb.setAttribute('aria-hidden', 'true');
      item.append(orb);
    } else if (session.state === 'waiting') {
      const attn = document.createElement('span');
      attn.className = 'history-attention-badge';
      attn.textContent = '!';
      attn.setAttribute('aria-hidden', 'true');
      item.append(attn);
    }
    if (session.branchCount > 1) {
      const branches = document.createElement('span');
      branches.className = 'history-branches';
      branches.textContent = String(session.branchCount);
      branches.setAttribute('aria-hidden', 'true');
      item.append(branches);
    }
    if (session.worktreeBranch) {
      const wtBadge = document.createElement('span');
      wtBadge.className = 'history-wt-badge';
      wtBadge.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="6" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.7c0 2.5-3 2.1-7 3.4"/></svg>';
      wtBadge.setAttribute('aria-hidden', 'true');
      item.append(wtBadge);
    }
    return item;
  }

  function renderFolderItem(entry, expanded) {
    const { folder, members } = entry;
    const row = document.createElement('div');
    row.className = `history-row is-folder-tile${expanded ? ' is-expanded' : ''}${entry.waiting ? ' is-waiting' : ''}${entry.recent ? ' is-recent' : ''}${entry.selected ? ' is-selected' : ''}`;
    const lead = document.createElement('span');
    lead.className = 'history-lead';
    if (expanded) {
      const closeIcon = document.createElement('span');
      closeIcon.className = 'folder-collapse-mark';
      closeIcon.innerHTML = FOLDER_OPEN_SVG;
      lead.append(closeIcon);
    } else {
      lead.append(folderMiniGrid(members));
    }
    row.append(lead);
    const label = document.createElement('span');
    label.className = 'history-time history-folder-label';
    label.textContent = folder.name;
    const item = document.createElement('div');
    item.className = `history-item is-folder${expanded ? ' is-expanded' : ''}`;
    item.tabIndex = 0;
    item.dataset.id = `folder:${folder.id}`;
    item.dataset.folderId = folder.id;
    item.setAttribute('role', 'button');
    item.setAttribute('aria-expanded', String(expanded));
    item.setAttribute('aria-label', `${folder.pinned ? 'Pinned · ' : ''}Folder: ${folder.name} · ${members.length} chat${members.length === 1 ? '' : 's'}${entry.waiting ? ' · Needs input' : ''}${expanded ? ' · Expanded' : ''}`);
    const toggle = () => {
      expandedFolderId = expanded ? null : folder.id;
      renderHistory(lastSessions, lastFolders);
    };
    item.addEventListener('click', () => { if (!item.classList.contains('is-editing')) toggle(); });
    item.addEventListener('keydown', event => {
      if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
      else if (event.key === 'Escape' && expanded) { event.preventDefault(); expandedFolderId = null; renderHistory(lastSessions, lastFolders); historyList.querySelector<HTMLElement>(`.history-item[data-folder-id="${CSS.escape(folder.id)}"]`)?.focus(); }
    });
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      showRailMenu(event.clientX, event.clientY, `Actions for ${folder.name}`, [
        {
          pair: [
            { icon: MENU_ICONS.rename, text: 'Rename', action: 'renameFolder', run: () => startRailRename(item, folder.name, 'Folder name', (next) => vscode.postMessage({ type: 'renameChatFolder', id: folder.id, name: next })) },
            { icon: MENU_ICONS.pin, text: folder.pinned ? 'Unpin' : 'Pin', action: 'pinFolder', run: () => vscode.postMessage({ type: 'pinChatFolder', id: folder.id, pinned: !folder.pinned }) },
          ],
        },
        { divider: true },
        { icon: MENU_ICONS.delete, text: 'Delete folder', action: 'deleteFolder', danger: true, run: () => { if (expandedFolderId === folder.id) expandedFolderId = null; vscode.postMessage({ type: 'deleteChatFolder', id: folder.id }); } },
      ], {
        heading: folder.name,
        subheading: `${members.length} chat${members.length === 1 ? '' : 's'}`,
        badge: folder.pinned ? { text: 'Pinned', tone: 'muted' } : null,
        className: 'is-chat-menu',
      });
    });
    if (entry.latestAgent) item.dataset.agent = entry.latestAgent;
    item.append(row, label, folderPeek(entry, row.className, expanded));
    if (folder.pinned) {
      const pin = document.createElement('span');
      pin.className = 'history-pin';
      pin.setAttribute('aria-hidden', 'true');
      pin.innerHTML = PIN_BADGE_SVG;
      item.append(pin);
    }
    if (entry.running && !expanded) {
      const orb = document.createElement('span');
      orb.className = 'pending-orb history-spinner';
      orb.setAttribute('aria-hidden', 'true');
      item.append(orb);
    }
    return item;
  }

  const attentionBtn = document.getElementById('attentionBtn');
  let waitingSessions = [];
  function nextWaitingSession() {
    if (!waitingSessions.length) return null;
    return waitingSessions.find((s) => !s.selected) || waitingSessions[0];
  }
  function syncAttentionButton(sessions) {
    waitingSessions = (Array.isArray(sessions) ? sessions : []).filter((s) => s?.state === 'waiting');
    if (!attentionBtn) return;
    const target = nextWaitingSession();
    attentionBtn.hidden = !target;
    if (!target) return;
    const countEl = attentionBtn.querySelector('.attention-count');
    if (countEl) countEl.textContent = String(waitingSessions.length);
    const title = target.title || target.preview || 'Waiting chat';
    const tip = attentionBtn.querySelector('.round-btn-tip');
    if (tip) tip.textContent = `Jump to waiting: ${title} (Alt+Shift+U)`;
    attentionBtn.setAttribute('aria-label', `Jump to waiting chat ${title} (${waitingSessions.length} waiting)`);
  }
  function jumpToWaitingChat() {
    const target = nextWaitingSession();
    if (!target) return false;
    vscode.postMessage({ type: 'restoreChat', id: target.id });
    return true;
  }
  attentionBtn?.addEventListener('click', () => { jumpToWaitingChat(); });
  window.addEventListener('keydown', (event) => {
    if ((event.altKey || event.metaKey) && event.shiftKey && !event.ctrlKey && event.key.toLowerCase() === 'u') {
      if (jumpToWaitingChat()) event.preventDefault();
    }
  });

  function renderHistory(sessions, folders = lastFolders) {
    syncAttentionButton(sessions);
    lastSessions = sessions;
    lastFolders = Array.isArray(folders) ? folders : [];
    clearTimeout(recentTimer);
    const list = sessions || [];
    const now = Date.now();
    const nextExpiry = Math.min(...list.map((session) => Number(session.recentUntil)).filter((until) => until > now));
    if (Number.isFinite(nextExpiry)) recentTimer = setTimeout(() => vscode.postMessage({ type: 'requestHistory' }), nextExpiry - now + 20);
    if (!historyList) return;
    historyList.removeAttribute('aria-busy');
    if (railRenaming) return;
    const activeFolders = chatFoldersEnabled ? lastFolders : [];
    // Where each tile was, so the ones that move glide smoothly into place.
    const before = measureGlidePositions(historyList);
    const wasExpanded = expandedFolderId;
    historyList.replaceChildren();
    const hasSessions = Array.isArray(sessions) && sessions.length > 0;
    const hasPinnedEmptyFolder = activeFolders.some(folder => folder.pinned);
    if (!hasSessions && !hasPinnedEmptyFolder) {
      expandedFolderId = null;
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = 'No conversations yet.';
      historyList.appendChild(empty);
      return;
    }
    const isRecent = (session) => Number(session.recentUntil) > now;

    if (!activeFolders.length) {
      expandedFolderId = null;
      // Keep the selected chat and recently selected or running chats visible before the older ones.
      // Pinned chats come first, in pin order, even if they fill more than the configured slots.
      const pinned = list.filter((s) => s.pinned).sort((a, b) => a.pinOrder - b.pinOrder);
      const rest = list.filter((s) => !s.pinned);
      const ordered = [
        ...pinned,
        ...rest.filter((s) => s.selected),
        ...rest.filter((s) => !s.selected && (isRecent(s) || s.state === 'running')),
        ...rest.filter((s) => !s.selected && !isRecent(s) && s.state !== 'running'),
      ];
      for (const session of ordered.slice(0, Math.max(railChats(), pinned.length))) historyList.appendChild(renderChatItem(session, isRecent));
      glideHistory(before);
      return;
    }

    if (expandedFolderId && !activeFolders.some(folder => folder.id === expandedFolderId)) expandedFolderId = null;
    const sessionById = new Map(list.map(session => [session.id, session]));
    const folderOfChat = new Map();
    for (const folder of activeFolders) {
      for (const id of folder.chatIds || []) if (sessionById.has(id) && !folderOfChat.has(id)) folderOfChat.set(id, folder);
    }

    const sortSessions = (items) => {
      const pinned = items.filter(s => s.pinned).sort((a, b) => a.pinOrder - b.pinOrder);
      const rest = items.filter(s => !s.pinned);
      return [
        ...pinned,
        ...rest.filter(s => s.selected),
        ...rest.filter(s => !s.selected && (isRecent(s) || s.state === 'running' || s.state === 'waiting')),
        ...rest.filter(s => !s.selected && !isRecent(s) && s.state !== 'running' && s.state !== 'waiting'),
      ];
    };

    const folderEntries = [];
    for (const folder of activeFolders) {
      const members = sortSessions((folder.chatIds || []).map(id => sessionById.get(id)).filter(Boolean));
      if (!folder.pinned && !members.length && folder.id !== expandedFolderId) continue;
      const selected = members.some(s => s.selected);
      const waiting = members.some(s => s.state === 'waiting');
      const running = members.some(s => s.state === 'running');
      const recent = members.some(s => isRecent(s));
      const updatedAt = members.reduce((best, s) => (String(s.updatedAt || '') > best ? String(s.updatedAt || '') : best), folder.updatedAt || folder.createdAt || '');
      const leadChat = members.find(s => s.state === 'waiting') || members.find(s => s.state === 'running') || members.find(s => s.selected) || members[0];
      const latestAgent = leadChat?.latestAgent || (leadChat?.models || []).at(-1) || null;
      folderEntries.push({ kind: 'folder', id: folder.id, folder, members, pinned: Boolean(folder.pinned), pinnedAt: folder.pinnedAt ?? 0, selected, waiting, running, recent, updatedAt, latestAgent });
    }

    const standalone = list.filter(s => !folderOfChat.has(s.id)).map(session => ({
      kind: 'chat',
      id: session.id,
      session,
      pinned: Boolean(session.pinned),
      pinOrder: session.pinOrder ?? 0,
      selected: Boolean(session.selected),
      waiting: session.state === 'waiting',
      running: session.state === 'running',
      recent: isRecent(session),
      updatedAt: session.updatedAt || '',
    }));

    const pinnedItems = [
      ...folderEntries.filter(e => e.pinned).sort((a, b) => a.pinnedAt - b.pinnedAt),
      ...standalone.filter(e => e.pinned).sort((a, b) => a.pinOrder - b.pinOrder),
    ];
    const rankOf = (entry) => (entry.selected ? 0 : (entry.recent || entry.running || entry.waiting) ? 1 : 2);
    const unpinnedItems = [...folderEntries.filter(e => !e.pinned), ...standalone.filter(e => !e.pinned)]
      .sort((a, b) => (rankOf(a) - rankOf(b)) || String(b.updatedAt).localeCompare(String(a.updatedAt)));

    const visibleLimit = Math.max(railChats(), pinnedItems.length);
    const visible = [...pinnedItems, ...unpinnedItems].slice(0, visibleLimit);

    // An expanded folder moves to the very top position in Recent, with all of its chats listed directly below.
    const expandedEntry = expandedFolderId ? folderEntries.find(entry => entry.id === expandedFolderId) : null;
    if (expandedEntry) {
      const group = document.createElement('div');
      group.className = 'history-folder-group is-expanded';
      group.dataset.folderId = expandedEntry.id;
      group.setAttribute('role', 'region');
      group.setAttribute('aria-label', `${expandedEntry.folder.name} folder`);
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          expandedFolderId = null;
          renderHistory(lastSessions, lastFolders);
          historyList.querySelector<HTMLElement>(`.history-item[data-folder-id="${CSS.escape(expandedEntry.id)}"]`)?.focus();
        }
      });
      group.appendChild(renderFolderItem(expandedEntry, true));
      const contents = document.createElement('div');
      contents.className = `history-folder-contents${wasExpanded !== expandedEntry.id ? ' is-opening' : ''}`;
      if (expandedEntry.members.length) {
        for (const member of expandedEntry.members) contents.appendChild(renderChatItem(member, isRecent));
      } else {
        const emptyNote = document.createElement('span');
        emptyNote.className = 'history-folder-empty-rail';
        emptyNote.textContent = 'Empty';
        contents.appendChild(emptyNote);
      }
      group.appendChild(contents);
      historyList.appendChild(group);
    }

    for (const entry of visible) {
      if (expandedEntry && entry.kind === 'folder' && entry.id === expandedEntry.id) continue;
      if (entry.kind === 'folder') historyList.appendChild(renderFolderItem(entry, false));
      else historyList.appendChild(renderChatItem(entry.session, isRecent));
    }
    glideHistory(before);
  }

  // Pure layout Y relative to the document (immune to in-flight WAAPI/CSS transforms and viewport shifts).
  function layoutTop(el) {
    let y = 0;
    for (let cur = el; cur; cur = cur.offsetParent) y += cur.offsetTop;
    return y;
  }

  function canGlideContainer(container) {
    if (!container || document.hidden || document.documentElement.hasAttribute('data-ui-loading')) return false;
    if ((window.ClankerEffects?.motion ?? window.matchMedia('(prefers-reduced-motion: reduce)')).matches) return false;
    return container.offsetHeight > 0 && container.getBoundingClientRect().height > 0;
  }

  function measureGlidePositions(container: HTMLElement | null = historyList): Map<string, number> {
    const positions = new Map<string, number>();
    if (!canGlideContainer(container)) return positions;
    const base = layoutTop(container);
    for (const el of container.querySelectorAll<HTMLElement>('.history-item[data-id], .project-item[data-id], .project-item[data-folder-id]')) {
      if (el.offsetHeight < 1) continue;
      const key = el.dataset.folderId ? `f:${el.dataset.folderId}` : el.classList.contains('project-item') ? `p:${el.dataset.id}` : `c:${el.dataset.id}`;
      positions.set(key, layoutTop(el) - base);
    }
    return positions;
  }

  // A short, soft slide (FLIP): each tile that kept its chat but changed place starts at its old spot and eases to the new one.
  // The one travelling furthest up (the chat just opened) passes over the others. Skipped for reduced motion.
  const HISTORY_GLIDE_MS = 260;
  function glideHistory(before: Map<string, number> | null | undefined, container: HTMLElement | null = historyList) {
    if (!before?.size || !canGlideContainer(container)) return;
    const base = layoutTop(container);
    let rising: { item: HTMLElement; glide: Animation; dy: number } | null = null;
    for (const item of container.querySelectorAll<HTMLElement>('.history-item[data-id], .project-item[data-id], .project-item[data-folder-id]')) {
      if (item.offsetHeight < 1) continue;
      const key = item.dataset.folderId ? `f:${item.dataset.folderId}` : item.classList.contains('project-item') ? `p:${item.dataset.id}` : `c:${item.dataset.id}`;
      const from = before.get(key) ?? before.get(item.dataset.id);
      if (from === undefined) continue;
      const dy = from - (layoutTop(item) - base);
      if (Math.abs(dy) < 1) continue;
      // A tile stepping down dips a little in opacity while the rising one crosses it, so the two never read as overlapping.
      const frames = dy > 0 ? [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }] : [{ transform: `translateY(${dy}px)`, opacity: 0.55 }, { transform: 'translateY(0)', opacity: 1 }];
      const glide = item.animate(frames, { duration: HISTORY_GLIDE_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
      if (dy > 0 && (!rising || dy > rising.dy)) rising = { item, glide, dy };
    }
    if (rising) {
      rising.item.style.zIndex = '2';
      const done = () => { rising.item.style.zIndex = ''; };
      rising.glide.addEventListener('finish', done);
      rising.glide.addEventListener('cancel', done);
    }
  }

  window.railChatRenderer = {
    renderChatItem,
    measure: measureGlidePositions,
    glide: glideHistory,
    railTime,
    isRenaming: () => railRenaming,
    FOLDER_ICON_SVG,
    FOLDER_OPEN_SVG,
    PIN_BADGE_SVG,
  };
  window.dispatchEvent(new Event('rail-chat-renderer-ready'));

  window.addEventListener('message', (event) => {
    const message = event.data;
    switch (message.type) {
      case 'history':
        if (typeof message.chatFoldersEnabled === 'boolean') chatFoldersEnabled = message.chatFoldersEnabled;
        renderHistory(message.sessions, Array.isArray(message.folders) ? message.folders : []);
        break;
      case 'cliStatus': updatesStatus(message); break;
      case 'modelCatalog':
        favoriteAgents = new Set(message.catalog.map((model) => model.agent));
        renderModelCards(lastQuotas);
        break;
      case 'antigravityRing':
        ringSource = message.value || 'argon';
        renderModelCards(lastQuotas);
        break;
      case 'usageRingVisibility':
        usageRingVisibility = sanitizeUsageVisibility(message.value);
        renderModelCards(lastQuotas);
        break;
      case 'cliConnections':
        connections = message.providers;
        profiles = message.profiles || null;
        renderModelCards(lastQuotas);
        renderNotices();
        break;
      case 'quotas':
        lastQuotas = message.quotas || {};
        clearTimeout(firstUsageDeadline);
        modelCards.classList.remove('is-loading');
        modelCards.removeAttribute('aria-busy');
        renderModelCards(lastQuotas);
        break;
      case 'sidebarRefreshed':
        finishRefresh();
        break;
      default: break;
    }
  });

  vscode.postMessage({ type: 'requestHistory' });
  vscode.postMessage({ type: 'requestQuotas' });
  vscode.postMessage({ type: 'requestCliStatus' });
  vscode.postMessage({ type: 'requestCliAvailability' });
})();

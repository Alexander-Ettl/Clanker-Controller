/* Live In-Chat Book-Spline Routine Flow, Hover Inspector & Floating Split Popover (LOOP-05).
 * Aligned directly on .turn's 7.75px book-spine; forks into parallel worktree spines and merges back.
 * Liquid Glass is reserved strictly for floating overlays (.rtn-hover-card, #splitComposerPopover). */
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAIN_SPINE_X = 7.75;
  const MANIFOLD_H = 26;

  const WORKTREE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="6" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.6c0 2.6-3 2.2-7 3.6"/></svg>';
  const SPLIT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V8.5M8 8.5 4 4.5M8 8.5l4-4M4 7V4.5h2.5M12 7V4.5H9.5"/></svg>';
  const MERGE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="11.5" cy="3.5" r="1.5"/><circle cx="8" cy="12.5" r="1.5"/><path d="M4.5 5v1.5c0 2 3.5 2 3.5 4.5M11.5 5v1.5c0 2-3.5 2-3.5 4.5"/></svg>';
  const GATE_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 13 4.3v3.5c0 3-2.1 5-5 6-2.9-1-5-3-5-6V4.3z"/><path d="m5.8 8.1 1.5 1.5 3-3.1"/></svg>';
  const AGENTS_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="10" height="8" rx="2.5"/><path d="M8 5V2.75M1.75 8.25v2M14.25 8.25v2"/><circle cx="6.1" cy="8.75" r="0.85" fill="currentColor"/><circle cx="9.9" cy="8.75" r="0.85" fill="currentColor"/></svg>';
  const STEER_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m10.6 5.4-1.6 3.6-3.6 1.6 1.6-3.6z"/></svg>';
  const HANDOFF_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h9.5M9.2 4.6 12.6 8l-3.4 3.4"/></svg>';
  const SUPERVISOR_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4z"/><circle cx="8" cy="8" r="1.8"/></svg>';
  const PREVIEW_KIND_LABELS = { cad: 'CAD', pcb: 'PCB', web: 'WEB', video: 'VID', test: 'TEST' };

  const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled', 'capped']);

  const STATUS_LABELS = {
    pending: 'Pending',
    awaiting_gate_trust: 'Awaiting approval',
    running: 'Running',
    verifying: 'Verifying',
    queued: 'Queued',
    paused: 'Paused',
    waiting_conflict: 'Merge conflict',
    waiting_quota: 'Waiting for quota',
    done: 'Done',
    merged: 'Merged',
    failed: 'Failed',
    conflict: 'Conflict',
    cancelled: 'Cancelled',
    capped: 'Cap reached',
  };

  function statusTone(status) {
    if (status === 'done' || status === 'merged') return 'ok';
    if (status === 'running' || status === 'verifying' || status === 'queued') return 'run';
    if (status === 'failed' || status === 'conflict') return 'err';
    if (status === 'paused' || status === 'waiting_conflict' || status === 'waiting_quota' || status === 'awaiting_gate_trust') return 'warn';
    return 'muted';
  }

  function inferAgent(model) {
    const m = String(model || '').toLowerCase();
    if (!m || m === 'auto') return 'auto';
    if (m.startsWith('gemini:') || m.includes('gemini')) return 'gemini';
    if (m.includes('claude') || m.includes('opus') || m.includes('sonnet') || m.includes('haiku') || m.includes('fable')) return 'claude';
    if (m.includes('gpt') || m.includes('codex') || m.includes('o3') || m.includes('o4')) return 'codex';
    return 'auto';
  }

  function shortModel(model) {
    if (!model || model === 'auto') return 'Auto';
    return String(model)
      .replace(/^(?:gemini|claude|codex|copilot):/i, '')
      .replace(/(\d)-(\d)/g, '$1.$2')
      .replace(/^claude-/i, 'Claude ')
      .replace(/^gpt-/i, 'GPT ')
      .replace(/^gemini-/i, 'Gemini ')
      .replace(/[-_]+/g, ' ')
      .replace(/\b([a-z])/g, (ch) => ch.toUpperCase())
      .replace(/\bGpt\b/g, 'GPT')
      .slice(0, 26);
  }

  function formatLaneTool(rawTool) {
    const t = String(rawTool || '').trim();
    if (!t) return 'Thinking';
    const lower = t.toLowerCase();
    if (/(?:^|_)(?:bash|shell|command|exec|run_command|terminal)$/.test(lower)) return 'Running command';
    if (/(?:^|_)(?:edit_file|write_file|replace|patch|edit)$/.test(lower)) return 'Editing';
    if (/(?:^|_)(?:read_file|view_file|read)$/.test(lower)) return 'Reading';
    if (/(?:^|_)(?:grep|search|find|rg|glob)$/.test(lower)) return 'Searching';
    return t.replace(/[_-]+/g, ' ').replace(/^\w/, (ch) => ch.toUpperCase());
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${Math.round(s % 60)}s`;
  }

  /** Splits noisy leading `PATH="..." ` / `export PATH=... && ` prefixes from gate commands for clean display. */
  function formatGateCommand(raw) {
    const str = String(raw || '').trim();
    const m = str.match(/^(?:(?:export\s+)?PATH=(?:"[^"]*"|'[^']*'|[^\s;]+)\s*(?:&&\s*)?)+(.+)$/);
    if (m && m[1].trim()) {
      return { envPrefix: str.slice(0, str.length - m[1].length).trim(), cmd: m[1].trim(), raw: str };
    }
    return { envPrefix: '', cmd: str, raw: str };
  }

  function maxInlineColsForWidth(width) {
    if (width >= 720) return 4;
    if (width >= 440) return 3;
    return 2;
  }

  /** Ranks lanes so active/failed ones always stay visible inline when scaling to 20+ parallel worktrees. */
  function partitionLanesForScale(laneDefs, run, maxCols) {
    if (laneDefs.length <= maxCols) return { inline: laneDefs, overflow: [] };
    const keepCount = Math.max(1, maxCols - 1);
    const rank = (def) => {
      const st = run.lanes?.[def.id]?.status || 'pending';
      if (st === 'failed' || st === 'conflict') return 0;
      if (st === 'running' || st === 'verifying') return 1;
      if (st === 'paused') return 2;
      if (st === 'pending' || st === 'queued') return 3;
      return 4;
    };
    const indexed = laneDefs.map((def, idx) => ({ def, idx, r: rank(def) }));
    const chosen = new Set(
      [...indexed]
        .sort((a, b) => a.r - b.r || a.idx - b.idx)
        .slice(0, keepCount)
        .map((x) => x.idx),
    );
    const inline = [];
    const overflow = [];
    for (const item of indexed) {
      if (chosen.has(item.idx)) inline.push(item.def);
      else overflow.push(item.def);
    }
    return { inline, overflow };
  }

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  window.createRoutineUI = function createRoutineUI({
    vscode,
    transcriptEl,
    onActiveChange,
    onRunSnapshot,
    onOpenAgents,
    isChatBusy,
  }) {
    const runs = new Map(); // runId -> RoutineRun
    const expandedLogs = new Set(); // `${runId}:${stepId}:${cmdIdx}`
    const expandedOverflows = new Set(); // `${runId}:${stepId}`
    let currentChatId = null;

    // Shared ResizeObserver keeps SVG fork/merge manifolds aligned pixel-perfectly to lane spines.
    const observedCards = new WeakSet();
    let resizeRaf = null;
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          if (resizeRaf !== null) return;
          resizeRaf = requestAnimationFrame(() => {
            resizeRaf = null;
            for (const entry of entries) {
              const card = entry.target as HTMLElement;
              if (!card?.isConnected) continue;
              const runId = card.dataset.runId;
              const nextCap = maxInlineColsForWidth(card.clientWidth || 640);
              if (Number(card.dataset.inlineCap) !== nextCap && runId && runs.has(runId)) {
                renderCardContents(card, runs.get(runId));
              } else {
                syncCardManifolds(card);
              }
            }
          });
        })
      : null;

    // Return-to-parent breadcrumb shown when viewing a worker lane chat.
    const breadcrumbEl = document.createElement('div');
    breadcrumbEl.className = 'routine-breadcrumb';
    breadcrumbEl.hidden = true;

    // Shared floating Liquid Glass hover inspector for worktree lanes.
    const hoverCard = document.createElement('div');
    hoverCard.className = 'rtn-hover-card';
    hoverCard.setAttribute('role', 'tooltip');
    hoverCard.hidden = true;
    document.body.appendChild(hoverCard);

    let hoverShowTimer = null;
    let hoverHideTimer = null;
    let hoverTargetEl = null;

    function hideHoverCard(immediate = false) {
      clearTimeout(hoverShowTimer);
      clearTimeout(hoverHideTimer);
      if (immediate) {
        hoverCard.hidden = true;
        hoverTargetEl = null;
        return;
      }
      hoverHideTimer = setTimeout(() => {
        hoverCard.hidden = true;
        hoverTargetEl = null;
      }, 170);
    }

    hoverCard.addEventListener('mouseenter', () => clearTimeout(hoverHideTimer));
    hoverCard.addEventListener('mouseleave', () => hideHoverCard(false));

    // Floating Liquid Glass popover for 1-click Steer Lane & Pass Context -> Sibling Lane (ORCH-01).
    const orchPopover = document.createElement('div');
    orchPopover.className = 'rtn-orch-popover';
    orchPopover.setAttribute('role', 'dialog');
    orchPopover.hidden = true;
    document.body.appendChild(orchPopover);
    let orchReturnFocus = null;

    function closeOrchPopover(restoreFocus = false) {
      if (orchPopover.hidden) return;
      orchPopover.hidden = true;
      orchPopover.replaceChildren();
      if (restoreFocus && orchReturnFocus?.isConnected) orchReturnFocus.focus({ preventScroll: true });
      orchReturnFocus = null;
    }

    document.addEventListener('pointerdown', (event) => {
      const target = event.target as Element | null;
      if (!orchPopover.hidden && !orchPopover.contains(target) && !target?.closest?.('.rtn-orch-trigger')) {
        closeOrchPopover(false);
      }
      if (!hoverCard.hidden && !hoverCard.contains(target)) {
        hideHoverCard(true);
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (!orchPopover.hidden) { event.preventDefault(); closeOrchPopover(true); }
        if (!hoverCard.hidden) hideHoverCard(true);
      }
    });

    function positionOrchPopover(anchor) {
      if (!anchor?.isConnected) return;
      const pad = 10;
      const rect = anchor.getBoundingClientRect();
      const w = orchPopover.offsetWidth || 288;
      const h = orchPopover.offsetHeight || 168;
      const left = Math.max(pad, Math.min(rect.left, window.innerWidth - w - pad));
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const top = spaceBelow >= h + 8 ? rect.bottom + 6 : Math.max(pad, rect.top - h - 6);
      orchPopover.style.left = `${Math.round(left)}px`;
      orchPopover.style.top = `${Math.round(top)}px`;
    }

    function openSteerPopover(anchor, run, lane) {
      hideHoverCard(true);
      orchReturnFocus = anchor;
      orchPopover.replaceChildren();
      orchPopover.setAttribute('aria-label', `Steer ${lane.title || lane.id}`);

      const head = document.createElement('div');
      head.className = 'rtn-orch-head';
      head.innerHTML = `${STEER_SVG}<span class="rtn-orch-title"></span>`;
      head.querySelector('.rtn-orch-title').textContent = `Steer ${lane.title || lane.id}`;

      const input = document.createElement('textarea');
      input.className = 'rtn-orch-input';
      input.rows = 2;
      input.placeholder = 'Send a live course-correction to this lane…';
      input.setAttribute('aria-label', 'Steering instruction');

      const foot = document.createElement('div');
      foot.className = 'rtn-orch-foot';
      const intLabel = document.createElement('label');
      intLabel.className = 'rtn-orch-check';
      const intCb = document.createElement('input');
      intCb.type = 'checkbox';
      intLabel.append(intCb, document.createTextNode('Interrupt step'));

      const btns = document.createElement('div');
      btns.className = 'rtn-orch-btns';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'rtn-mini';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => closeOrchPopover(true));

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'rtn-mini is-accent';
      sendBtn.textContent = 'Steer lane';
      const submit = () => {
        const prompt = input.value.trim();
        if (!prompt) { input.focus(); return; }
        postAction('steerLane', { runId: run.runId, laneId: lane.id, prompt, interrupt: intCb.checked });
        closeOrchPopover(true);
      };
      sendBtn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
      });

      btns.append(cancelBtn, sendBtn);
      foot.append(intLabel, btns);
      orchPopover.append(head, input, foot);
      orchPopover.hidden = false;
      positionOrchPopover(anchor);
      input.focus();
    }

    function openHandoffPopover(anchor, run, lane, siblingLanes) {
      hideHoverCard(true);
      if (!siblingLanes.length) return;
      orchReturnFocus = anchor;
      orchPopover.replaceChildren();
      orchPopover.setAttribute('aria-label', `Pass context from ${lane.title || lane.id}`);

      const head = document.createElement('div');
      head.className = 'rtn-orch-head';
      head.innerHTML = `${HANDOFF_SVG}<span class="rtn-orch-title"></span>`;
      head.querySelector('.rtn-orch-title').textContent = `Pass context from ${lane.title || lane.id}`;

      let selectedTarget = siblingLanes[0].id;
      const targetsWrap = document.createElement('div');
      targetsWrap.className = 'rtn-orch-targets';
      targetsWrap.setAttribute('role', 'radiogroup');
      targetsWrap.setAttribute('aria-label', 'Target lane');
      for (const sib of siblingLanes) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `rtn-orch-target${sib.id === selectedTarget ? ' is-selected' : ''}`;
        pill.dataset.targetLane = sib.id;
        pill.setAttribute('role', 'radio');
        pill.setAttribute('aria-checked', String(sib.id === selectedTarget));
        pill.textContent = sib.title || sib.id;
        pill.addEventListener('click', () => {
          selectedTarget = sib.id;
          for (const b of targetsWrap.children) {
            const on = (b as HTMLElement).dataset.targetLane === selectedTarget;
            b.classList.toggle('is-selected', on);
            b.setAttribute('aria-checked', String(on));
          }
        });
        targetsWrap.appendChild(pill);
      }

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'rtn-orch-note';
      noteInput.placeholder = 'Optional note (e.g. hole pitch changed to 42mm)…';
      noteInput.setAttribute('aria-label', 'Handoff note');

      const foot = document.createElement('div');
      foot.className = 'rtn-orch-foot';
      const hint = document.createElement('span');
      hint.className = 'rtn-orch-hint';
      hint.textContent = lane.preview ? 'Includes latest preview + diff' : 'Includes summary + files';
      const btns = document.createElement('div');
      btns.className = 'rtn-orch-btns';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'rtn-mini';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => closeOrchPopover(true));
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'rtn-mini is-accent';
      sendBtn.textContent = 'Pass context';
      const submit = () => {
        postAction('handoffLane', { runId: run.runId, fromLaneId: lane.id, toLaneId: selectedTarget, note: noteInput.value.trim() });
        closeOrchPopover(true);
      };
      sendBtn.addEventListener('click', submit);
      noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      btns.append(cancelBtn, sendBtn);
      foot.append(hint, btns);
      orchPopover.append(head, targetsWrap, noteInput, foot);
      orchPopover.hidden = false;
      positionOrchPopover(anchor);
      noteInput.focus();
    }

    function positionHoverCard(anchor) {
      if (!anchor?.isConnected) return;
      const pad = 10;
      const rect = anchor.getBoundingClientRect();
      const w = hoverCard.offsetWidth || 280;
      const h = hoverCard.offsetHeight || 140;
      const left = Math.max(pad, Math.min(rect.left, window.innerWidth - w - pad));
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const top = spaceBelow >= h + 8
        ? rect.bottom + 6
        : Math.max(pad, rect.top - h - 6);
      hoverCard.style.left = `${Math.round(left)}px`;
      hoverCard.style.top = `${Math.round(top)}px`;
    }

    function showLaneHoverCard(anchor, run, step, laneDef, lane) {
      clearTimeout(hoverHideTimer);
      clearTimeout(hoverShowTimer);
      hoverShowTimer = setTimeout(() => {
        if (!anchor?.isConnected) return;
        hoverTargetEl = anchor;
        hoverCard.replaceChildren();

        const head = document.createElement('div');
        head.className = 'rtn-hover-head';
        const dot = document.createElement('span');
        dot.className = `rtn-dot is-${statusTone(lane.status)}`;
        const title = document.createElement('span');
        title.className = 'rtn-hover-title';
        title.textContent = lane.title || lane.id;
        const st = document.createElement('span');
        st.className = `rtn-status is-${statusTone(lane.status)}`;
        st.textContent = STATUS_LABELS[lane.status] || lane.status;
        head.append(dot, title, st);

        const meta = document.createElement('div');
        meta.className = 'rtn-hover-meta';
        const modelLine = document.createElement('div');
        modelLine.textContent = `Model: ${shortModel(lane.model || laneDef.model || run.routine?.defaults?.model)}`;
        meta.appendChild(modelLine);
        if (lane.currentTool && lane.status === 'running') {
          const toolLine = document.createElement('div');
          toolLine.textContent = `Active tool: ${lane.currentTool}`;
          meta.appendChild(toolLine);
        }
        if (lane.worktree?.branch) {
          const brLine = document.createElement('div');
          brLine.className = 'rtn-hover-mono';
          brLine.textContent = `Worktree: ${lane.worktree.branch}`;
          meta.appendChild(brLine);
        }
        if (lane.worktree?.path) {
          const pLine = document.createElement('div');
          pLine.className = 'rtn-hover-mono';
          pLine.textContent = lane.worktree.path;
          meta.appendChild(pLine);
        }
        if (laneDef.allow?.length) {
          const allowLine = document.createElement('div');
          allowLine.className = 'rtn-hover-mono';
          allowLine.textContent = `Scope: ${laneDef.allow.join(', ')}`;
          meta.appendChild(allowLine);
        }
        hoverCard.append(head, meta);

        if (lane.changedFiles?.length) {
          const filesEl = document.createElement('div');
          filesEl.className = 'rtn-hover-files';
          const shown = lane.changedFiles.slice(0, 4);
          for (const file of shown) {
            const row = document.createElement('div');
            row.textContent = file;
            filesEl.appendChild(row);
          }
          if (lane.changedFiles.length > shown.length) {
            const more = document.createElement('div');
            more.textContent = `+${lane.changedFiles.length - shown.length} more files`;
            filesEl.appendChild(more);
          }
          hoverCard.appendChild(filesEl);
        }

        if (lane.violations?.length || lane.error) {
          const err = document.createElement('div');
          err.className = 'rtn-lane-err';
          err.textContent = lane.violations?.length ? lane.violations.join('; ') : lane.error;
          hoverCard.appendChild(err);
        }

        const acts = document.createElement('div');
        acts.className = 'rtn-hover-actions';
        const chatBtn = document.createElement('button');
        chatBtn.type = 'button';
        chatBtn.className = 'rtn-mini is-accent';
        chatBtn.textContent = 'Open chat';
        chatBtn.addEventListener('click', () => {
          hideHoverCard(true);
          postAction('focusLane', { runId: run.runId, laneId: lane.id });
        });
        acts.appendChild(chatBtn);

        if (lane.worktree?.path) {
          const diffBtn = document.createElement('button');
          diffBtn.type = 'button';
          diffBtn.className = 'rtn-mini';
          diffBtn.textContent = 'Diff';
          diffBtn.addEventListener('click', () => {
            hideHoverCard(true);
            postAction('diffLane', { runId: run.runId, laneId: lane.id });
          });
          acts.appendChild(diffBtn);
        }

        if (typeof onOpenAgents === 'function') {
          const agBtn = document.createElement('button');
          agBtn.type = 'button';
          agBtn.className = 'rtn-mini';
          agBtn.textContent = 'Agents';
          agBtn.addEventListener('click', () => {
            hideHoverCard(true);
            onOpenAgents(run.runId, lane.id);
          });
          acts.appendChild(agBtn);
        }

        if (lane.status === 'failed' || lane.status === 'paused') {
          const retryBtn = document.createElement('button');
          retryBtn.type = 'button';
          retryBtn.className = 'rtn-mini is-accent';
          retryBtn.textContent = 'Retry';
          retryBtn.addEventListener('click', () => {
            hideHoverCard(true);
            postAction('retry', { runId: run.runId, stepId: step.id, laneId: lane.id });
          });
          acts.appendChild(retryBtn);
        }

        hoverCard.appendChild(acts);
        hoverCard.hidden = false;
        positionHoverCard(anchor);
      }, 150);
    }

    function postAction(action, extra = {}) {
      vscode.postMessage({ type: 'routineAction', action, ...extra });
    }

    function activeRunFor(chatId) {
      if (!chatId) return null;
      let fallback = null;
      for (const run of runs.values()) {
        if (run.parentChatId !== chatId) continue;
        if (!TERMINAL_STATUSES.has(run.status)) return run;
        if (!fallback || Date.parse(run.updatedAt || '') > Date.parse(fallback.updatedAt || '')) fallback = run;
      }
      return fallback && !TERMINAL_STATUSES.has(fallback.status) ? fallback : null;
    }

    function laneContextFor(chatId: string | null): { run: any; lane: any } | null {
      if (!chatId) return null;
      for (const run of runs.values()) {
        if (run.parentChatId === chatId) continue;
        for (const lane of Object.values(run.lanes || {}) as any[]) {
          if (lane.chatId === chatId) return { run, lane };
        }
      }
      return null;
    }

    function syncBreadcrumb() {
      const ctx = laneContextFor(currentChatId);
      if (!ctx) {
        breadcrumbEl.hidden = true;
        if (breadcrumbEl.isConnected) breadcrumbEl.remove();
        return;
      }
      breadcrumbEl.replaceChildren();
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'rtn-btn is-accent';
      backBtn.textContent = `← Back to ${ctx.run.title}`;
      backBtn.addEventListener('click', () => vscode.postMessage({ type: 'restoreChat', id: ctx.run.parentChatId }));
      const meta = document.createElement('span');
      meta.className = 'routine-breadcrumb-meta';
      meta.textContent = `Worktree ${ctx.lane.id} · ${STATUS_LABELS[ctx.lane.status] || ctx.lane.status}`;
      breadcrumbEl.append(backBtn, meta);
      breadcrumbEl.hidden = false;
      if (transcriptEl && transcriptEl.firstChild !== breadcrumbEl) {
        transcriptEl.prepend(breadcrumbEl);
      }
    }

    function buildGateTrustNotice(run) {
      const box = document.createElement('div');
      box.className = 'rtn-spine-notice is-warn';

      const gateCommands = [];
      for (const step of (run.routine?.steps || []).filter((s) => s.kind === 'gate')) {
        for (const cmd of step.commands || []) gateCommands.push(cmd);
      }

      const head = document.createElement('div');
      head.className = 'rtn-banner-head';
      const title = document.createElement('span');
      title.className = 'rtn-banner-title';
      title.textContent = 'Approve gate commands';
      const sub = document.createElement('span');
      sub.className = 'rtn-banner-sub';
      sub.textContent = `${gateCommands.length} command${gateCommands.length === 1 ? '' : 's'}`;
      head.append(title, sub);

      const list = document.createElement('div');
      list.className = 'rtn-trust-cmds';
      for (const rawCmd of gateCommands) {
        const parsed = formatGateCommand(rawCmd);
        const row = document.createElement('code');
        row.className = 'rtn-trust-cmd';
        row.title = parsed.raw;
        const prompt = document.createElement('span');
        prompt.className = 'rtn-trust-prompt';
        prompt.textContent = '$';
        row.appendChild(prompt);
        if (parsed.envPrefix) {
          const envBadge = document.createElement('span');
          envBadge.className = 'rtn-trust-env';
          envBadge.textContent = 'PATH';
          envBadge.title = parsed.envPrefix;
          row.appendChild(envBadge);
        }
        const text = document.createElement('span');
        text.className = 'rtn-trust-text';
        text.textContent = parsed.cmd;
        row.appendChild(text);
        list.appendChild(row);
      }

      const controls = document.createElement('div');
      controls.className = 'rtn-banner-actions';

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'rtn-btn is-accent';
      approveBtn.textContent = 'Approve & Run';

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'rtn-btn is-danger';
      rejectBtn.textContent = 'Decline';
      rejectBtn.addEventListener('click', () => postAction('rejectTrust', { runId: run.runId }));

      const rememberLabel = document.createElement('label');
      rememberLabel.className = 'rtn-check';
      const rememberCb = document.createElement('input');
      rememberCb.type = 'checkbox';
      rememberLabel.append(rememberCb, document.createTextNode('Always trust'));

      approveBtn.addEventListener('click', () => postAction('approveTrust', { runId: run.runId, rememberTrust: rememberCb.checked }));

      controls.append(approveBtn, rejectBtn, rememberLabel);
      box.append(head, list, controls);
      return box;
    }

    function buildConflictNotice(run) {
      const c = run.conflict;
      const box = document.createElement('div');
      box.className = 'rtn-spine-notice is-err';

      const head = document.createElement('div');
      head.className = 'rtn-banner-title';
      head.textContent = `Merge conflict on "${c.laneId}" (${c.branch || 'branch'})`;

      const detail = document.createElement('div');
      detail.className = 'rtn-banner-detail';
      detail.textContent = c.files?.length
        ? `Conflicted files: ${c.files.join(', ')}`
        : (c.message || 'Resolve the conflict in staging or the lane branch, then retry.');

      const actions = document.createElement('div');
      actions.className = 'rtn-banner-actions';
      const autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.className = 'rtn-btn is-accent';
      autoBtn.textContent = 'Auto-resolve (AI)';
      autoBtn.addEventListener('click', () => postAction('autoResolveConflict', { runId: run.runId }));

      const resolvedBtn = document.createElement('button');
      resolvedBtn.type = 'button';
      resolvedBtn.className = 'rtn-btn';
      resolvedBtn.textContent = 'Resolved · Retry merge';
      resolvedBtn.addEventListener('click', () => postAction('conflictResolved', { runId: run.runId }));

      const openLane = document.createElement('button');
      openLane.type = 'button';
      openLane.className = 'rtn-btn';
      openLane.textContent = 'Open lane';
      openLane.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: c.laneId }));

      const openStg = document.createElement('button');
      openStg.type = 'button';
      openStg.className = 'rtn-btn';
      openStg.textContent = 'Open staging';
      openStg.addEventListener('click', () => postAction('openStaging', { runId: run.runId }));

      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'rtn-btn is-danger';
      skipBtn.textContent = 'Skip';
      skipBtn.addEventListener('click', () => postAction('skip', { runId: run.runId }));

      actions.append(autoBtn, resolvedBtn, openLane, openStg, skipBtn);
      box.append(head, detail, actions);
      return box;
    }

    /** Renders a single parallel worktree column hanging off its own vertical book-spine. */
    function buildLaneColumn(run, step, laneDef) {
      const lane = run.lanes?.[laneDef.id] || { id: laneDef.id, title: laneDef.title, status: 'pending' };
      const tone = statusTone(lane.status);
      const modelId = lane.model || laneDef.model || run.routine?.defaults?.model;
      const agent = inferAgent(modelId);

      const col = document.createElement('div');
      col.className = `rtn-lane-col is-${tone}`;
      col.dataset.laneId = lane.id;
      col.dataset.agent = agent;
      col.dataset.tone = tone;

      const spine = document.createElement('span');
      spine.className = `rtn-lane-spine is-${tone}`;
      spine.setAttribute('aria-hidden', 'true');

      const node = document.createElement('span');
      node.className = 'rtn-lane-node';
      node.setAttribute('aria-hidden', 'true');

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'rtn-lane-trigger';
      trigger.setAttribute('aria-label', `${lane.title || lane.id} · ${shortModel(modelId)} · ${STATUS_LABELS[lane.status] || lane.status}`);
      trigger.addEventListener('click', () => {
        hideHoverCard(true);
        postAction('focusLane', { runId: run.runId, laneId: lane.id });
      });

      const titleRow = document.createElement('div');
      titleRow.className = 'rtn-lane-title-row';
      const wtIcon = document.createElement('span');
      wtIcon.className = 'rtn-lane-wt-icon';
      wtIcon.innerHTML = WORKTREE_SVG;
      const titleEl = document.createElement('span');
      titleEl.className = 'rtn-lane-title';
      titleEl.textContent = lane.title || lane.id;
      titleRow.append(wtIcon, titleEl);

      const modelEl = document.createElement('div');
      modelEl.className = 'rtn-lane-model';
      const providerSvg = window.AGENT_ICONS?.[agent];
      if (providerSvg) {
        const mIcon = document.createElement('span');
        mIcon.className = 'rtn-lane-model-icon';
        mIcon.setAttribute('aria-hidden', 'true');
        mIcon.innerHTML = providerSvg;
        modelEl.append(mIcon);
      } else {
        const mDot = document.createElement('span');
        mDot.className = 'rtn-lane-model-dot';
        mDot.setAttribute('aria-hidden', 'true');
        modelEl.append(mDot);
      }
      const mName = document.createElement('span');
      mName.className = 'rtn-lane-model-name';
      mName.textContent = shortModel(modelId);
      modelEl.append(mName);

      const stateEl = document.createElement('div');
      stateEl.className = 'rtn-lane-state';
      const isWorking = lane.status === 'running' || lane.status === 'verifying';
      if (isWorking) {
        const spinner = document.createElement('span');
        spinner.className = 'pending-orb rtn-spinner';
        spinner.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.className = 'rtn-lane-state-label pending-label';
        label.textContent = lane.status === 'verifying' ? 'Verifying' : formatLaneTool(lane.currentTool);
        stateEl.append(spinner, label);
        if (lane.changedFiles?.length) {
          const filesEl = document.createElement('span');
          filesEl.className = 'rtn-lane-state-meta';
          filesEl.textContent = `· ${lane.changedFiles.length} file${lane.changedFiles.length === 1 ? '' : 's'}`;
          stateEl.append(filesEl);
        }
      } else {
        const stateParts = [STATUS_LABELS[lane.status] || lane.status];
        if (lane.changedFiles?.length) stateParts.push(`${lane.changedFiles.length} file${lane.changedFiles.length === 1 ? '' : 's'}`);
        stateEl.textContent = stateParts.join(' · ');
      }

      trigger.append(titleRow, modelEl, stateEl);
      col.append(spine, node, trigger);

      // Per-lane live preview thumbnail / status tile (ORCH-01 Slice 1: CAD, PCB, Web, Video, Test)
      if (lane.preview) {
        const pv = lane.preview;
        const kind = String(pv.kind || 'web').toLowerCase();
        const badgeLabel = PREVIEW_KIND_LABELS[kind] || kind.toUpperCase();
        const pvBtn = document.createElement('button');
        pvBtn.type = 'button';
        pvBtn.className = `rtn-lane-preview is-${kind}${pv.imageUri ? ' has-thumb' : ' is-strip'}${pv.status === 'fail' ? ' is-fail' : pv.status === 'pass' || pv.status === 'live' ? ' is-pass' : ''}`;
        pvBtn.title = `Open ${badgeLabel} preview: ${pv.label || pv.detail || pv.url || ''}`;
        pvBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          hideHoverCard(true);
          postAction('openLanePreview', { runId: run.runId, laneId: lane.id });
        });
        if (pv.imageUri) {
          const img = document.createElement('img');
          img.className = 'rtn-lane-preview-img';
          img.src = pv.imageUri;
          img.alt = `${lane.title || lane.id} ${badgeLabel} preview`;
          img.loading = 'lazy';
          const overlay = document.createElement('span');
          overlay.className = 'rtn-lane-preview-overlay';
          const tag = document.createElement('span');
          tag.className = `rtn-lane-preview-tag is-${kind}`;
          tag.textContent = badgeLabel;
          const cap = document.createElement('span');
          cap.className = 'rtn-lane-preview-cap';
          cap.textContent = pv.label || pv.detail || '';
          overlay.append(tag, cap);
          pvBtn.append(img, overlay);
        } else {
          const tag = document.createElement('span');
          tag.className = `rtn-lane-preview-tag is-${kind}`;
          tag.textContent = badgeLabel;
          const dot = document.createElement('span');
          dot.className = `rtn-lane-preview-dot is-${pv.status === 'fail' ? 'err' : pv.status === 'pass' || pv.status === 'live' ? 'ok' : 'run'}`;
          dot.setAttribute('aria-hidden', 'true');
          const cap = document.createElement('span');
          cap.className = 'rtn-lane-preview-cap';
          cap.textContent = pv.detail || pv.label || pv.url || 'Ready';
          pvBtn.append(tag, dot, cap);
        }
        col.appendChild(pvBtn);
      }

      // Cross-lane steer / handoff activity badge
      if (lane.handoffs?.length || lane.steers?.length) {
        const lastH = lane.handoffs?.[lane.handoffs.length - 1];
        const lastS = lane.steers?.[lane.steers.length - 1];
        const badge = document.createElement('div');
        badge.className = 'rtn-lane-orch-badge';
        if (lastH && (!lastS || Date.parse(lastH.at || '') >= Date.parse(lastS.at || ''))) {
          const fromTitle = run.lanes?.[lastH.fromLaneId]?.title || lastH.fromLaneId;
          badge.textContent = `↳ from ${fromTitle}`;
          badge.title = lastH.note || badge.textContent;
        } else if (lastS) {
          badge.textContent = `Steered${lane.steers.length > 1 ? ` ×${lane.steers.length}` : ''}`;
          badge.title = `${lastS.by}: ${lastS.note}`;
        }
        col.appendChild(badge);
      }

      // 1-click Steer & Pass context controls right on the lane card (ORCH-01 Slice 1)
      const siblingLanes = (step.lanes || []).filter((d) => d.id !== lane.id).map((d) => run.lanes?.[d.id] || d);
      if (!TERMINAL_STATUSES.has(run.status)) {
        const orchBar = document.createElement('div');
        orchBar.className = 'rtn-lane-orch-bar';
        const steerBtn = document.createElement('button');
        steerBtn.type = 'button';
        steerBtn.className = 'rtn-orch-btn rtn-orch-trigger';
        steerBtn.innerHTML = `${STEER_SVG}<span>Steer</span>`;
        steerBtn.title = `Steer ${lane.title || lane.id} mid-flight`;
        steerBtn.addEventListener('click', (e) => { e.stopPropagation(); openSteerPopover(steerBtn, run, lane); });
        orchBar.appendChild(steerBtn);
        if (siblingLanes.length) {
          const passBtn = document.createElement('button');
          passBtn.type = 'button';
          passBtn.className = 'rtn-orch-btn rtn-orch-trigger';
          passBtn.innerHTML = `${HANDOFF_SVG}<span>Pass</span>`;
          passBtn.title = `Pass context from ${lane.title || lane.id} to a sibling lane`;
          passBtn.addEventListener('click', (e) => { e.stopPropagation(); openHandoffPopover(passBtn, run, lane, siblingLanes); });
          orchBar.appendChild(passBtn);
        }
        col.appendChild(orchBar);
      }

      // Detail-level 4 & 5 inline metadata
      if (lane.worktree?.branch || laneDef.allow?.length) {
        const detail = document.createElement('div');
        detail.className = 'rtn-lane-detail';
        if (lane.worktree?.branch) {
          const br = document.createElement('span');
          br.className = 'rtn-lane-branch';
          br.textContent = lane.worktree.branch.replace(/^clanker\//, '');
          detail.appendChild(br);
        }
        if (laneDef.allow?.length) {
          const al = document.createElement('span');
          al.className = 'rtn-lane-allow';
          al.textContent = laneDef.allow.join(', ');
          detail.appendChild(al);
        }
        col.appendChild(detail);
      }

      if (lane.violations?.length || lane.error) {
        const err = document.createElement('div');
        err.className = 'rtn-lane-err';
        err.textContent = lane.violations?.length ? lane.violations.join('; ') : lane.error;
        col.appendChild(err);
      }

      // Detail-level 4 & 5 inline quick actions (always reachable on hover popover at levels 1-3 too)
      const acts = document.createElement('div');
      acts.className = 'rtn-lane-actions';
      if (lane.chatId || lane.worktree?.path) {
        const chatBtn = document.createElement('button');
        chatBtn.type = 'button';
        chatBtn.className = 'rtn-mini';
        chatBtn.textContent = 'Chat';
        chatBtn.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: lane.id }));
        acts.appendChild(chatBtn);
      }
      if (lane.worktree?.path && (lane.changedFiles?.length || lane.status === 'done' || lane.status === 'failed')) {
        const diffBtn = document.createElement('button');
        diffBtn.type = 'button';
        diffBtn.className = 'rtn-mini';
        diffBtn.textContent = 'Diff';
        diffBtn.addEventListener('click', () => postAction('diffLane', { runId: run.runId, laneId: lane.id }));
        acts.appendChild(diffBtn);
      }
      if (lane.status === 'failed' || lane.status === 'paused') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'rtn-mini is-accent';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => postAction('retry', { runId: run.runId, stepId: step.id, laneId: lane.id }));
        acts.appendChild(retryBtn);
      }
      if (acts.childElementCount) col.appendChild(acts);

      col.addEventListener('mouseenter', () => showLaneHoverCard(col, run, step, laneDef, lane));
      col.addEventListener('mouseleave', () => hideHoverCard(false));
      trigger.addEventListener('focus', () => showLaneHoverCard(col, run, step, laneDef, lane));
      trigger.addEventListener('blur', () => hideHoverCard(false));

      return col;
    }

    /** Renders the overflow bundle column when scaling beyond maxInlineCols (e.g. 20+ agents). */
    function buildOverflowBundleColumn(run, step, overflowDefs, card) {
      const states = overflowDefs.map((d) => run.lanes?.[d.id]?.status || 'pending');
      const running = states.filter((s) => s === 'running' || s === 'verifying').length;
      const done = states.filter((s) => s === 'done' || s === 'merged').length;
      const failed = states.filter((s) => s === 'failed' || s === 'conflict').length;
      const tone = failed ? 'err' : running ? 'run' : done === overflowDefs.length ? 'ok' : 'muted';
      const drawerKey = `${run.runId}:${step.id}`;
      const isOpen = expandedOverflows.has(drawerKey);

      const col = document.createElement('div');
      col.className = `rtn-lane-col is-bundle is-${tone}`;
      col.dataset.bundle = '1';
      col.dataset.laneIds = overflowDefs.map((d) => d.id).join(',');
      col.dataset.tone = tone;

      const spine = document.createElement('span');
      spine.className = `rtn-lane-spine is-${tone}`;
      spine.setAttribute('aria-hidden', 'true');
      const node = document.createElement('span');
      node.className = 'rtn-lane-node';
      node.setAttribute('aria-hidden', 'true');

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'rtn-lane-trigger';
      trigger.setAttribute('aria-expanded', String(isOpen));
      trigger.addEventListener('click', () => {
        if (expandedOverflows.has(drawerKey)) expandedOverflows.delete(drawerKey);
        else expandedOverflows.add(drawerKey);
        renderCardContents(card, run);
      });

      const titleRow = document.createElement('div');
      titleRow.className = 'rtn-lane-title-row';
      const icon = document.createElement('span');
      icon.className = 'rtn-lane-wt-icon';
      icon.innerHTML = WORKTREE_SVG;
      const titleEl = document.createElement('span');
      titleEl.className = 'rtn-lane-title';
      titleEl.textContent = `+${overflowDefs.length} worktrees`;
      titleRow.append(icon, titleEl);

      const summary = document.createElement('div');
      summary.className = 'rtn-lane-state';
      const bits = [];
      if (running) bits.push(`${running} running`);
      if (done) bits.push(`${done} done`);
      if (failed) bits.push(`${failed} failed`);
      if (!bits.length) bits.push(`${overflowDefs.length} pending`);
      summary.textContent = bits.join(' · ');

      trigger.append(titleRow, summary);

      const acts = document.createElement('div');
      acts.className = 'rtn-lane-actions';
      acts.style.display = 'flex'; // always visible on the overflow bundle so Agents jump is 1 click
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'rtn-mini';
      toggleBtn.textContent = isOpen ? 'Hide list' : 'List';
      toggleBtn.addEventListener('click', () => {
        if (expandedOverflows.has(drawerKey)) expandedOverflows.delete(drawerKey);
        else expandedOverflows.add(drawerKey);
        renderCardContents(card, run);
      });
      acts.appendChild(toggleBtn);
      if (typeof onOpenAgents === 'function') {
        const agBtn = document.createElement('button');
        agBtn.type = 'button';
        agBtn.className = 'rtn-mini is-accent';
        agBtn.textContent = 'Agents';
        agBtn.addEventListener('click', () => onOpenAgents(run.runId, overflowDefs[0]?.id || null));
        acts.appendChild(agBtn);
      }

      col.append(spine, node, trigger, acts);
      return col;
    }

    function buildOverflowDrawer(run, overflowDefs) {
      const drawer = document.createElement('div');
      drawer.className = 'rtn-overflow-drawer';
      for (const laneDef of overflowDefs) {
        const lane = run.lanes?.[laneDef.id] || { id: laneDef.id, title: laneDef.title, status: 'pending' };
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'rtn-overflow-row';
        row.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: lane.id }));
        const dot = document.createElement('span');
        dot.className = `rtn-dot is-${statusTone(lane.status)}`;
        const name = document.createElement('span');
        name.className = 'rtn-overflow-name';
        name.textContent = lane.title || lane.id;
        const meta = document.createElement('span');
        meta.className = 'rtn-overflow-meta';
        meta.textContent = `${shortModel(lane.model || laneDef.model)} · ${STATUS_LABELS[lane.status] || lane.status}`;
        row.append(dot, name, meta);
        drawer.appendChild(row);
      }
      return drawer;
    }

    function addWorktreeStageLabel(stage: HTMLElement, count: number, continuing = false) {
      const label = document.createElement('div');
      label.className = 'rtn-stage-label';
      label.textContent = `${continuing ? 'Continuing worktrees' : 'Parallel worktrees'} · ${count}`;
      stage.appendChild(label);
    }

    function createManifold(kind: string, meta: Record<string, any> = {}) {
      const wrap = document.createElement('div') as HTMLDivElement & { _manifoldMeta?: Record<string, any> };
      wrap.className = `rtn-manifold is-${kind}`;
      wrap.setAttribute('aria-hidden', 'true');
      wrap.dataset.manifoldKind = kind;
      wrap._manifoldMeta = meta;
      const svg = svgEl('svg', { height: MANIFOLD_H });
      wrap.appendChild(svg);
      return wrap;
    }

    /** Measures actual .rtn-lane-spine X coordinates and paints pixel-accurate SVG fork/merge curves. */
    function syncCardManifolds(card: Element) {
      const manifolds = card.querySelectorAll<HTMLDivElement & { _manifoldMeta?: Record<string, any> }>('.rtn-manifold');
      for (const wrap of manifolds) {
        const svg = wrap.querySelector('svg');
        const meta = wrap._manifoldMeta;
        if (!svg || !meta) continue;
        const stage = meta.stageEl;
        if (!stage?.isConnected) continue;

        const wrapRect = wrap.getBoundingClientRect();
        const width = Math.max(120, wrapRect.width || card.clientWidth || 500);
        svg.setAttribute('viewBox', `0 0 ${width.toFixed(1)} ${MANIFOLD_H}`);
        svg.replaceChildren();

        const cols = [...stage.querySelectorAll(':scope > .rtn-lane-col')];
        if (!cols.length) continue;

        const targets = cols.map((col, idx) => {
          const spine = col.querySelector(':scope > .rtn-lane-spine');
          let cx;
          if (wrapRect.width > 0 && spine) {
            const sr = spine.getBoundingClientRect();
            cx = sr.left - wrapRect.left + sr.width / 2;
          } else {
            const colW = (width - 16) / cols.length;
            cx = 16 + idx * colW + 6.75;
          }
          const laneId = col.dataset.laneId || null;
          const laneIds = col.dataset.laneIds ? col.dataset.laneIds.split(',') : (laneId ? [laneId] : []);
          const tone = col.dataset.tone || 'muted';
          const agent = col.dataset.agent || '';
          const isBundle = col.dataset.bundle === '1';
          return { cx, laneIds, tone, agent, isBundle };
        });

        const drawPath = (d, tone, agent, extraClass = '') => {
          const p = svgEl('path', {
            d,
            class: `rtn-manifold-path is-${tone}${extraClass ? ` ${extraClass}` : ''}`,
          });
          if (agent === 'claude') p.style.setProperty('--lane-color', 'var(--claude-color)');
          else if (agent === 'codex') p.style.setProperty('--lane-color', 'var(--codex-color)');
          else if (agent === 'gemini') p.style.setProperty('--lane-color', 'var(--gemini-color)');
          else if (agent === 'auto') p.style.setProperty('--lane-color', 'var(--auto-color)');
          svg.appendChild(p);
        };

        if (meta.kind === 'fork') {
          const busY = 12;
          const maxCx = Math.max(...targets.map((t) => t.cx));
          // Single clean neutral manifold trunk from main spine across to the rightmost lane elbow
          if (maxCx > MAIN_SPINE_X + 2) {
            const r0 = Math.min(7, (maxCx - MAIN_SPINE_X) / 2, busY - 1);
            const trunkEnd = Math.max(MAIN_SPINE_X + r0, maxCx - r0);
            drawPath(`M ${MAIN_SPINE_X.toFixed(2)} 0 L ${MAIN_SPINE_X.toFixed(2)} ${(busY - r0).toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${(MAIN_SPINE_X + r0).toFixed(2)} ${busY.toFixed(2)} L ${trunkEnd.toFixed(2)} ${busY.toFixed(2)}`, 'muted', '');
          }
          // Each lane drops cleanly from the bus in its own provider color without overwriting siblings
          const firstDraw = !wrap.dataset.forkDrawn;
          wrap.dataset.forkDrawn = '1';
          for (let idx = 0; idx < targets.length; idx++) {
            const t = targets[idx];
            const dx = t.cx - MAIN_SPINE_X;
            const r = Math.min(7, Math.abs(dx) / 2, busY - 1, MANIFOLD_H - busY - 1);
            const d = Math.abs(dx) < 1.5
              ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
              : `M ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${t.cx.toFixed(2)} ${(busY + r).toFixed(2)} L ${t.cx.toFixed(2)} ${MANIFOLD_H}`;
            drawPath(d, t.tone, t.agent, firstDraw ? 'is-fork-draw' : '');
            if (t.tone === 'run') {
              const fullD = Math.abs(dx) < 1.5
                ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
                : `M ${MAIN_SPINE_X.toFixed(2)} 0 L ${MAIN_SPINE_X.toFixed(2)} ${(busY - r).toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${(MAIN_SPINE_X + r).toFixed(2)} ${busY.toFixed(2)} L ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${t.cx.toFixed(2)} ${(busY + r).toFixed(2)} L ${t.cx.toFixed(2)} ${MANIFOLD_H}`;
              drawPath(fullD, t.tone, t.agent, 'rtn-manifold-pulse is-fork-pulse');
            }
            if (t.isBundle) {
              const bx1 = Math.min(width - 4, t.cx + 5);
              const bx2 = Math.min(width - 2, t.cx + 10);
              drawPath(`M ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} L ${(bx1 - r).toFixed(2)} ${busY.toFixed(2)} Q ${bx1.toFixed(2)} ${busY.toFixed(2)} ${bx1.toFixed(2)} ${(busY + r).toFixed(2)} L ${bx1.toFixed(2)} ${MANIFOLD_H}`, t.tone, t.agent, 'is-ghost');
              drawPath(`M ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} L ${(bx2 - r).toFixed(2)} ${busY.toFixed(2)} Q ${bx2.toFixed(2)} ${busY.toFixed(2)} ${bx2.toFixed(2)} ${(busY + r).toFixed(2)} L ${bx2.toFixed(2)} ${MANIFOLD_H}`, t.tone, t.agent, 'is-ghost-2');
            }
          }
        } else if (meta.kind === 'merge') {
          const busY = 14;
          const mergedSet = meta.mergedSet || null; // null => merge all
          const mergingTargets = targets.filter((t) => !mergedSet || t.laneIds.some((id) => mergedSet.has(id)));
          const maxMergeCx = mergingTargets.length ? Math.max(...mergingTargets.map((t) => t.cx)) : MAIN_SPINE_X;
          if (maxMergeCx > MAIN_SPINE_X + 2) {
            const r0 = Math.min(7, (maxMergeCx - MAIN_SPINE_X) / 2, MANIFOLD_H - busY - 1);
            const busStart = Math.max(MAIN_SPINE_X + r0, maxMergeCx - r0);
            drawPath(`M ${busStart.toFixed(2)} ${busY.toFixed(2)} L ${(MAIN_SPINE_X + r0).toFixed(2)} ${busY.toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${MAIN_SPINE_X.toFixed(2)} ${(busY + r0).toFixed(2)} L ${MAIN_SPINE_X.toFixed(2)} ${MANIFOLD_H}`, 'muted', '');
          }
          for (const t of targets) {
            const mergesHere = !mergedSet || t.laneIds.some((id) => mergedSet.has(id));
            if (mergesHere) {
              const dx = t.cx - MAIN_SPINE_X;
              const r = Math.min(7, Math.abs(dx) / 2, busY - 1, MANIFOLD_H - busY - 1);
              const d = Math.abs(dx) < 1.5
                ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
                : `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${(busY - r).toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)}`;
              drawPath(d, t.tone, t.agent);
              if (t.tone === 'ok' || t.tone === 'run') {
                const convD = Math.abs(dx) < 1.5
                  ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
                  : `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${(busY - r).toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} L ${(MAIN_SPINE_X + r).toFixed(2)} ${busY.toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${MAIN_SPINE_X.toFixed(2)} ${(busY + r).toFixed(2)} L ${MAIN_SPINE_X.toFixed(2)} ${MANIFOLD_H}`;
                drawPath(convD, t.tone, t.agent, 'rtn-manifold-pulse is-merge-pulse');
              }
              if (t.isBundle) {
                const bx1 = Math.min(width - 4, t.cx + 5);
                drawPath(`M ${bx1.toFixed(2)} 0 L ${bx1.toFixed(2)} ${(busY - r).toFixed(2)} Q ${bx1.toFixed(2)} ${busY.toFixed(2)} ${(bx1 - r).toFixed(2)} ${busY.toFixed(2)} L ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)}`, t.tone, t.agent, 'is-ghost');
              }
            } else {
              // Continuing lane in a partial merge: passes straight down unbroken!
              drawPath(`M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`, t.tone, t.agent);
            }
          }
        }
      }
    }

    function renderCardContents(card, run) {
      if (hoverTargetEl && card.contains(hoverTargetEl)) hideHoverCard(true);
      card.replaceChildren();
      card.dataset.status = run.status;
      const cardWidth = card.clientWidth || transcriptEl?.clientWidth || 640;
      const inlineCap = maxInlineColsForWidth(cardWidth);
      card.dataset.inlineCap = String(inlineCap);

      const steps = run.routine?.steps || [];
      const doneCount = steps.filter((s) => ['done', 'skipped'].includes(run.stepStates?.[s.id]?.status)).length;
      const runTone = statusTone(run.status);
      const totalLanes = Object.keys(run.lanes || {}).length;

      // 1. Flat header row directly on the 7.75px book-spine
      const head = document.createElement('div');
      head.className = `rtn-head is-${runTone}`;
      const headNode = document.createElement('span');
      headNode.className = `rtn-head-node is-${runTone}`;
      headNode.setAttribute('aria-hidden', 'true');

      const titleGroup = document.createElement('div');
      titleGroup.className = 'rtn-head-main';
      const title = document.createElement('span');
      title.className = 'rtn-title';
      title.textContent = run.title || run.routineId;
      const statusText = document.createElement('span');
      statusText.className = `rtn-status is-${runTone}`;
      statusText.textContent = `${STATUS_LABELS[run.status] || run.status} · ${doneCount}/${steps.length}`;
      titleGroup.append(title, statusText);

      if (run.stagingBranch) {
        const stgBtn = document.createElement('button');
        stgBtn.type = 'button';
        stgBtn.className = 'rtn-branch-chip';
        stgBtn.innerHTML = `${WORKTREE_SVG}<span>${run.stagingBranch.replace(/^clanker\//, '')}</span>`;
        stgBtn.title = `Staging worktree: ${run.stagingBranch}${run.stagingWorktree?.path ? `\n${run.stagingWorktree.path}` : ''}`;
        stgBtn.addEventListener('click', () => postAction('openStaging', { runId: run.runId }));
        titleGroup.appendChild(stgBtn);
      }

      const controls = document.createElement('div');
      controls.className = 'rtn-controls';
      if (totalLanes > 1 && !TERMINAL_STATUSES.has(run.status)) {
        const sup = run.supervisor || {};
        const supBtn = document.createElement('button');
        supBtn.type = 'button';
        supBtn.className = `rtn-ghost-btn rtn-sup-btn${sup.enabled ? ' is-watching' : ''}`;
        const supLabel = sup.enabled
          ? (sup.status === 'inspecting' ? 'Inspecting…' : sup.status === 'resolving_conflict' ? 'Resolving…' : `Supervisor${sup.tickCount ? ` #${sup.tickCount}` : ''}`)
          : 'Supervise';
        supBtn.innerHTML = `${SUPERVISOR_SVG}<span>${supLabel}</span>`;
        supBtn.title = sup.enabled
          ? `AI Supervisor active (${shortModel(sup.model || 'gemini:gemini-4-neon-high')}, every ${sup.intervalSec || 45}s). Click to pause.`
          : 'Start AI Supervisor to watch lanes, catch mismatches, and auto-resolve conflicts';
        supBtn.setAttribute('aria-pressed', String(Boolean(sup.enabled)));
        supBtn.addEventListener('click', () => postAction('toggleSupervisor', { runId: run.runId }));
        controls.appendChild(supBtn);
        if (sup.enabled && sup.status !== 'inspecting') {
          const tickBtn = document.createElement('button');
          tickBtn.type = 'button';
          tickBtn.className = 'rtn-ghost-btn';
          tickBtn.textContent = 'Check';
          tickBtn.title = 'Run a supervisor inspection tick now';
          tickBtn.addEventListener('click', () => postAction('supervisorTick', { runId: run.runId }));
          controls.appendChild(tickBtn);
        }
      }
      if (totalLanes > 0 && typeof onOpenAgents === 'function') {
        const agBtn = document.createElement('button');
        agBtn.type = 'button';
        agBtn.className = 'rtn-ghost-btn';
        agBtn.innerHTML = `${AGENTS_SVG}<span>${totalLanes}</span>`;
        agBtn.title = `Open ${totalLanes} worktree agent${totalLanes === 1 ? '' : 's'} in Agents panel`;
        agBtn.setAttribute('aria-label', `Inspect ${totalLanes} worktree agents`);
        agBtn.addEventListener('click', () => onOpenAgents(run.runId, null));
        controls.appendChild(agBtn);
      }
      if (run.status === 'running') {
        const pauseBtn = document.createElement('button');
        pauseBtn.type = 'button';
        pauseBtn.className = 'rtn-ghost-btn';
        pauseBtn.textContent = 'Pause';
        pauseBtn.addEventListener('click', () => postAction('pause', { runId: run.runId }));
        controls.appendChild(pauseBtn);
      } else if (run.status === 'paused' || run.status === 'waiting_quota') {
        const resumeBtn = document.createElement('button');
        resumeBtn.type = 'button';
        resumeBtn.className = 'rtn-ghost-btn is-accent';
        resumeBtn.textContent = 'Resume';
        resumeBtn.addEventListener('click', () => postAction('resume', { runId: run.runId }));
        controls.appendChild(resumeBtn);
      }
      if (!TERMINAL_STATUSES.has(run.status) && run.status !== 'awaiting_gate_trust') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'rtn-ghost-btn is-danger';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => postAction('cancel', { runId: run.runId }));
        controls.appendChild(cancelBtn);
      }

      head.append(headNode, titleGroup, controls);
      card.appendChild(head);

      // Quiet supervisor status line directly on the spine when watching
      if (run.supervisor?.lastNote && (run.supervisor.enabled || run.supervisor.tickCount > 0)) {
        const supNote = document.createElement('div');
        supNote.className = 'rtn-sup-note';
        const supModel = shortModel(run.supervisor.model || 'gemini:gemini-4-neon-high');
        supNote.innerHTML = `<span class="rtn-sup-dot${run.supervisor.enabled ? ' is-live' : ''}" aria-hidden="true"></span><span class="rtn-sup-note-who"></span><span class="rtn-sup-note-text"></span>`;
        supNote.querySelector('.rtn-sup-note-who').textContent = `${supModel}:`;
        supNote.querySelector('.rtn-sup-note-text').textContent = run.supervisor.lastNote;
        card.appendChild(supNote);
      }

      // 2. Inline spine notices (Gate approval / Conflict / Quota hold)
      if (run.status === 'awaiting_gate_trust') card.appendChild(buildGateTrustNotice(run));
      if (run.status === 'waiting_conflict' && run.conflict) card.appendChild(buildConflictNotice(run));
      if (run.status === 'waiting_quota' && run.quotaHold) {
        const qBox = document.createElement('div');
        qBox.className = 'rtn-spine-notice is-warn';
        qBox.textContent = `Paused on ${run.quotaHold.agent} quota: ${run.quotaHold.reason}${run.quotaHold.resetsAt ? ` (resets ${run.quotaHold.resetsAt})` : ''}`;
        card.appendChild(qBox);
      }

      // 3. Book-spline flow: tracks open parallel worktree stages, partial merges, and main-spine steps
      const flow = document.createElement('div');
      flow.className = 'rtn-flow';

      let openStage = null; // { stageEl, laneIds: Set<string>, defs: Map<id, laneDef> }

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const ss = run.stepStates?.[step.id] || { id: step.id, kind: step.kind, status: 'pending' };
        const stepTone = statusTone(ss.status);

        if (step.kind === 'split') {
          const laneDefs = step.lanes || [];
          const { inline, overflow } = partitionLanesForScale(laneDefs, run, inlineCap);
          const colCount = inline.length + (overflow.length ? 1 : 0);

          const stageEl = document.createElement('div');
          stageEl.className = 'rtn-parallel-stage';
          stageEl.dataset.stepId = step.id;
          stageEl.style.setProperty('--rtn-cols', String(Math.max(1, colCount)));
          addWorktreeStageLabel(stageEl, laneDefs.length);

          for (const laneDef of inline) stageEl.appendChild(buildLaneColumn(run, step, laneDef));
          if (overflow.length) stageEl.appendChild(buildOverflowBundleColumn(run, step, overflow, card));

          const forkManifold = createManifold('fork', { kind: 'fork', stageEl });
          flow.append(forkManifold, stageEl);

          if (overflow.length && expandedOverflows.has(`${run.runId}:${step.id}`)) {
            flow.appendChild(buildOverflowDrawer(run, overflow));
          }

          openStage = {
            stageEl,
            step,
            laneIds: new Set(laneDefs.map((l) => l.id)),
            defs: new Map(laneDefs.map((l) => [l.id, l])),
          };

          // If no merge step follows this split, close the fork visually at the end of the flow
          const hasFollowingMerge = steps.slice(i + 1).some((s) => s.kind === 'merge');
          if (!hasFollowingMerge) {
            flow.appendChild(createManifold('merge', { kind: 'merge', stageEl, mergedSet: null }));
            openStage = null;
          }
          continue;
        }

        if (step.kind === 'merge') {
          const fromIds = step.from || [];
          const mergedSet = fromIds.length ? new Set(fromIds) : null;
          const continuingDefs = [];
          if (openStage) {
            flow.appendChild(createManifold('merge', { kind: 'merge', stageEl: openStage.stageEl, mergedSet }));
            if (mergedSet) {
              for (const [id, def] of openStage.defs.entries()) {
                if (!mergedSet.has(id)) continuingDefs.push(def);
              }
            }
            openStage = null;
          }

          // Clean flat merge milestone row on the reunited 7.75px spine
          const mergeRow = document.createElement('div');
          mergeRow.className = `rtn-spine-step is-${stepTone}`;
          mergeRow.dataset.stepId = step.id;
          mergeRow.dataset.kind = 'merge';

          const mNode = document.createElement('span');
          mNode.className = 'rtn-step-node';
          mNode.setAttribute('aria-hidden', 'true');

          const mHead = document.createElement('div');
          mHead.className = 'rtn-step-head';
          const mIcon = document.createElement('span');
          mIcon.className = 'rtn-step-icon';
          mIcon.innerHTML = MERGE_SVG;
          const mTitle = document.createElement('span');
          mTitle.className = 'rtn-step-title';
          mTitle.textContent = step.title || 'Merge worktrees';
          const mMeta = document.createElement('span');
          mMeta.className = 'rtn-step-meta';
          const mergedCount = (ss.mergedLanes || []).length;
          const totalFrom = fromIds.length;
          mMeta.textContent = `${mergedCount}/${totalFrom} merged${continuingDefs.length ? ` · ${continuingDefs.length} continuing` : ''}`;
          mHead.append(mIcon, mTitle, mMeta);
          mergeRow.append(mNode, mHead);
          if (ss.error) {
            const err = document.createElement('div');
            err.className = 'rtn-lane-err';
            err.textContent = ss.error;
            mergeRow.appendChild(err);
          }
          flow.appendChild(mergeRow);

          // Partial merge: render continuing unmerged lanes right below so their splines stay live!
          if (continuingDefs.length) {
            const contStage = document.createElement('div');
            contStage.className = 'rtn-parallel-stage has-left-stem';
            contStage.style.setProperty('--rtn-cols', String(Math.min(inlineCap, continuingDefs.length)));
            addWorktreeStageLabel(contStage, continuingDefs.length, true);
            for (const def of continuingDefs.slice(0, inlineCap)) {
              contStage.appendChild(buildLaneColumn(run, step, def));
            }
            flow.appendChild(contStage);
            const hasLaterMerge = steps.slice(i + 1).some((s) => s.kind === 'merge');
            if (hasLaterMerge) {
              openStage = {
                stageEl: contStage,
                step,
                laneIds: new Set(continuingDefs.map((d) => d.id)),
                defs: new Map(continuingDefs.map((d) => [d.id, d])),
              };
            } else {
              flow.appendChild(createManifold('merge', { kind: 'merge', stageEl: contStage, mergedSet: null }));
            }
          }
          continue;
        }

        if (step.kind === 'turn') {
          const turnRow = document.createElement('div');
          turnRow.className = `rtn-spine-step is-${stepTone}`;
          turnRow.dataset.stepId = step.id;
          turnRow.dataset.kind = 'turn';
          const lane = run.lanes?.[step.id] || { id: step.id, title: step.title, status: ss.status };
          const tNode = document.createElement('span');
          tNode.className = 'rtn-step-node';
          tNode.setAttribute('aria-hidden', 'true');
          const tHead = document.createElement('div');
          tHead.className = 'rtn-step-head';
          const tTitle = document.createElement('span');
          tTitle.className = 'rtn-step-title';
          tTitle.textContent = step.title || step.id;
          const tMeta = document.createElement('span');
          tMeta.className = 'rtn-step-meta';
          tMeta.textContent = `${shortModel(lane.model || step.model)} · ${STATUS_LABELS[lane.status] || lane.status}`;
          tHead.append(tTitle, tMeta);
          turnRow.append(tNode, tHead);
          flow.appendChild(turnRow);
          continue;
        }

        if (step.kind === 'gate') {
          const gateRow = document.createElement('div');
          gateRow.className = `rtn-spine-step is-${stepTone}`;
          gateRow.dataset.stepId = step.id;
          gateRow.dataset.kind = 'gate';

          const gNode = document.createElement('span');
          gNode.className = 'rtn-step-node';
          gNode.setAttribute('aria-hidden', 'true');

          const gHead = document.createElement('div');
          gHead.className = 'rtn-step-head';
          const gIcon = document.createElement('span');
          gIcon.className = 'rtn-step-icon';
          gIcon.innerHTML = GATE_SVG;
          const gTitle = document.createElement('span');
          gTitle.className = 'rtn-step-title';
          gTitle.textContent = step.title || 'Verify';
          const gMeta = document.createElement('span');
          gMeta.className = 'rtn-step-meta';
          const passed = (ss.gateResults || []).filter((r) => r.ok).length;
          gMeta.textContent = ss.gateResults?.length
            ? `${passed}/${(step.commands || []).length} passed`
            : `${(step.commands || []).length} check${(step.commands || []).length === 1 ? '' : 's'}`;
          gHead.append(gIcon, gTitle, gMeta);
          gateRow.append(gNode, gHead);

          if (ss.gateResults?.length) {
            const gList = document.createElement('div');
            gList.className = 'rtn-gate-list';
            ss.gateResults.forEach((res, idx) => {
              const gItem = document.createElement('div');
              gItem.className = `rtn-gate-row is-${res.ok ? 'ok' : 'err'}`;
              const gTop = document.createElement('div');
              gTop.className = 'rtn-gate-top';
              const gMark = document.createElement('span');
              gMark.className = 'rtn-gate-mark';
              gMark.textContent = res.ok ? '✓' : '✕';
              const gCmd = document.createElement('code');
              gCmd.className = 'rtn-gate-cmd';
              const formatted = formatGateCommand(res.command);
              gCmd.textContent = formatted.cmd;
              gCmd.title = formatted.raw;
              const gDur = document.createElement('span');
              gDur.className = 'rtn-gate-dur';
              gDur.textContent = `${res.ok ? '' : `exit ${res.exitCode ?? '?'} · `}${formatDuration(res.durationMs)}`;
              gTop.append(gMark, gCmd, gDur);

              if (res.tail) {
                const logKey = `${run.runId}:${step.id}:${idx}`;
                const expanded = expandedLogs.has(logKey) || !res.ok;
                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.className = 'rtn-mini';
                toggle.textContent = expanded ? 'Hide' : 'Log';
                toggle.addEventListener('click', () => {
                  if (expandedLogs.has(logKey)) expandedLogs.delete(logKey);
                  else expandedLogs.add(logKey);
                  renderCardContents(card, run);
                });
                gTop.appendChild(toggle);
                gItem.appendChild(gTop);
                if (expanded) {
                  const pre = document.createElement('pre');
                  pre.className = 'rtn-gate-log';
                  pre.textContent = res.tail;
                  gItem.appendChild(pre);
                }
              } else {
                gItem.appendChild(gTop);
              }
              gList.appendChild(gItem);
            });
            gateRow.appendChild(gList);

            if (ss.status === 'paused' || ss.status === 'failed') {
              const gActs = document.createElement('div');
              gActs.className = 'rtn-lane-actions';
              gActs.style.display = 'flex';
              const retry = document.createElement('button');
              retry.type = 'button';
              retry.className = 'rtn-mini is-accent';
              retry.textContent = 'Retry';
              retry.addEventListener('click', () => postAction('retry', { runId: run.runId, stepId: step.id }));
              const skip = document.createElement('button');
              skip.type = 'button';
              skip.className = 'rtn-mini';
              skip.textContent = 'Skip';
              skip.addEventListener('click', () => postAction('skip', { runId: run.runId }));
              gActs.append(retry, skip);
              gateRow.appendChild(gActs);
            }
          } else if (ss.error) {
            const err = document.createElement('div');
            err.className = 'rtn-lane-err';
            err.textContent = ss.error;
            gateRow.appendChild(err);
          }

          flow.appendChild(gateRow);
        }
      }

      // If any continuing lanes remained open at the end of the routine, close them gracefully
      if (openStage) {
        flow.appendChild(createManifold('merge', { kind: 'merge', stageEl: openStage.stageEl, mergedSet: null }));
      }

      card.appendChild(flow);

      if (run.endReason && TERMINAL_STATUSES.has(run.status)) {
        const foot = document.createElement('div');
        foot.className = 'rtn-foot';
        foot.textContent = run.endReason;
        card.appendChild(foot);
      }

      if (resizeObserver && !observedCards.has(card)) {
        observedCards.add(card);
        resizeObserver.observe(card);
      }
      requestAnimationFrame(() => syncCardManifolds(card));
    }

    function ensureCard(runId, fallbackTitle = 'Routine') {
      let card = transcriptEl?.querySelector(`.routine-block[data-run-id="${CSS.escape(runId)}"]`);
      if (!card) {
        card = document.createElement('section');
        card.className = 'routine-block';
        card.dataset.runId = runId;
        card.setAttribute('aria-label', `Routine: ${fallbackTitle}`);
      }
      const run = runs.get(runId);
      if (run) {
        renderCardContents(card, run);
      } else {
        card.replaceChildren();
        const stub = document.createElement('div');
        stub.className = 'rtn-head';
        const node = document.createElement('span');
        node.className = 'rtn-head-node';
        const label = document.createElement('span');
        label.className = 'rtn-title';
        label.textContent = `${fallbackTitle} · loading…`;
        stub.append(node, label);
        card.appendChild(stub);
      }
      return card;
    }

    // Floating Liquid Glass Parallel Split authoring popover (lives on document.body, outside .compose-row).
    const splitPopover = document.createElement('div');
    splitPopover.id = 'splitComposerPopover';
    splitPopover.className = 'split-popover';
    splitPopover.setAttribute('role', 'dialog');
    splitPopover.setAttribute('aria-label', 'Parallel split routine');
    splitPopover.hidden = true;
    document.body.appendChild(splitPopover);

    let splitDraftLanes = [];
    let splitAnchorEl = null;

    function closeSplitPopover({ returnFocus = false } = {}) {
      if (splitPopover.hidden) return;
      splitPopover.hidden = true;
      const prev = splitAnchorEl;
      splitAnchorEl = null;
      if (returnFocus && prev?.isConnected) prev.focus({ preventScroll: true });
    }

    function positionSplitPopover() {
      const pad = 10;
      const w = Math.min(440, Math.max(280, window.innerWidth - pad * 2));
      splitPopover.style.width = `${w}px`;
      const rect = splitAnchorEl?.isConnected ? splitAnchorEl.getBoundingClientRect() : null;
      const left = rect
        ? Math.max(pad, Math.min(rect.right - w, window.innerWidth - w - pad))
        : Math.max(pad, Math.round((window.innerWidth - w) / 2));
      const h = splitPopover.offsetHeight || 300;
      const aboveTop = rect ? rect.top - h - 8 : Math.max(pad, window.innerHeight - h - 90);
      const top = Math.max(pad, Math.min(aboveTop, window.innerHeight - h - pad));
      splitPopover.style.left = `${Math.round(left)}px`;
      splitPopover.style.top = `${Math.round(top)}px`;
    }

    function renderSplitPopover() {
      splitPopover.replaceChildren();
      const head = document.createElement('div');
      head.className = 'split-pop-head';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'split-pop-title';
      titleWrap.innerHTML = `${SPLIT_SVG}<span>Parallel Worktree Split</span>`;
      const headBtns = document.createElement('div');
      headBtns.className = 'split-pop-head-btns';
      const loadMdBtn = document.createElement('button');
      loadMdBtn.type = 'button';
      loadMdBtn.className = 'rtn-btn';
      loadMdBtn.textContent = 'Load .md…';
      loadMdBtn.title = 'Run a Markdown routine file from disk';
      loadMdBtn.addEventListener('click', () => {
        closeSplitPopover();
        vscode.postMessage({ type: 'routineCommand', args: 'run' });
      });
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'rtn-btn';
      closeBtn.textContent = '×';
      closeBtn.setAttribute('aria-label', 'Close parallel split');
      closeBtn.addEventListener('click', () => closeSplitPopover({ returnFocus: true }));
      headBtns.append(loadMdBtn, closeBtn);
      head.append(titleWrap, headBtns);

      const list = document.createElement('div');
      list.className = 'split-pop-lanes';
      splitDraftLanes.forEach((lane, idx) => {
        const row = document.createElement('div');
        row.className = 'split-pop-lane';
        const lHead = document.createElement('div');
        lHead.className = 'split-pop-lane-head';
        const idTag = document.createElement('span');
        idTag.className = 'split-pop-lane-id';
        idTag.textContent = `W${idx + 1}`;
        const allowInput = document.createElement('input');
        allowInput.type = 'text';
        allowInput.className = 'split-pop-allow';
        allowInput.placeholder = 'allow globs (optional, e.g. src/a/**)';
        allowInput.value = lane.allow || '';
        allowInput.addEventListener('input', () => { lane.allow = allowInput.value; });
        lHead.append(idTag, allowInput);
        if (splitDraftLanes.length > 2) {
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'rtn-mini is-danger';
          del.textContent = '×';
          del.setAttribute('aria-label', `Remove lane ${idx + 1}`);
          del.addEventListener('click', () => {
            splitDraftLanes.splice(idx, 1);
            renderSplitPopover();
          });
          lHead.appendChild(del);
        }
        const ta = document.createElement('textarea');
        ta.className = 'split-pop-prompt';
        ta.rows = 2;
        ta.placeholder = `Lane ${idx + 1} prompt…`;
        ta.value = lane.prompt || '';
        ta.addEventListener('input', () => { lane.prompt = ta.value; });
        row.append(lHead, ta);
        list.appendChild(row);
      });

      const opts = document.createElement('div');
      opts.className = 'split-pop-opts';
      const mergeLabel = document.createElement('label');
      mergeLabel.className = 'rtn-check';
      mergeLabel.style.marginLeft = '0';
      const mergeCb = document.createElement('input');
      mergeCb.type = 'checkbox';
      mergeCb.checked = true;
      mergeLabel.append(mergeCb, document.createTextNode('Merge into staging branch'));
      const gateInput = document.createElement('input');
      gateInput.type = 'text';
      gateInput.className = 'split-pop-gate';
      gateInput.placeholder = 'Optional gate cmd (e.g. npm test)';
      opts.append(mergeLabel, gateInput);

      const submitSplit = (mode) => {
        const lanes = splitDraftLanes
          .map((l, i) => ({
            id: `w${i + 1}`,
            title: `Lane ${i + 1}`,
            prompt: String(l.prompt || '').trim(),
            allow: String(l.allow || '').split(',').map((s) => s.trim()).filter(Boolean),
          }))
          .filter((l) => l.prompt);
        if (!lanes.length) {
          splitPopover.querySelector('textarea')?.focus();
          return;
        }
        const gateCmd = gateInput.value.trim();
        postAction(mode === 'queue' ? 'queue' : 'start', {
          title: `Parallel Split (${lanes.length} lanes)`,
          lanes,
          merge: mergeCb.checked,
          gateCommands: gateCmd ? [gateCmd] : [],
        });
        closeSplitPopover();
      };

      const foot = document.createElement('div');
      foot.className = 'split-pop-foot';
      const addLaneBtn = document.createElement('button');
      addLaneBtn.type = 'button';
      addLaneBtn.className = 'rtn-btn';
      addLaneBtn.textContent = '+ Lane';
      addLaneBtn.disabled = splitDraftLanes.length >= 20;
      addLaneBtn.addEventListener('click', () => {
        splitDraftLanes.push({ prompt: '', allow: '' });
        renderSplitPopover();
      });

      const footActs = document.createElement('div');
      footActs.className = 'split-pop-foot-actions';
      const busy = Boolean(isChatBusy?.() || activeRunFor(currentChatId));
      const queueBtn = document.createElement('button');
      queueBtn.type = 'button';
      queueBtn.className = busy ? 'rtn-btn is-accent' : 'rtn-btn';
      queueBtn.textContent = 'Queue Parallel';
      queueBtn.addEventListener('click', () => submitSplit('queue'));

      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = busy ? 'rtn-btn' : 'rtn-btn is-accent';
      runBtn.textContent = 'Run Parallel';
      runBtn.addEventListener('click', () => submitSplit('start'));

      footActs.append(queueBtn, runBtn);
      foot.append(addLaneBtn, footActs);

      splitPopover.append(head, list, opts, foot);
      positionSplitPopover();
    }

    function openSplitPopover(anchorEl, seedPrompts = []) {
      if (!splitPopover.hidden && splitAnchorEl === anchorEl) {
        closeSplitPopover({ returnFocus: false });
        return;
      }
      splitAnchorEl = anchorEl || null;
      splitDraftLanes = seedPrompts.length >= 2
        ? seedPrompts.slice(0, 12).map((p) => ({ prompt: String(p || ''), allow: '' }))
        : [{ prompt: String(seedPrompts[0] || ''), allow: '' }, { prompt: '', allow: '' }];
      splitPopover.hidden = false;
      renderSplitPopover();
      splitPopover.querySelector('textarea')?.focus({ preventScroll: true });
    }

    document.addEventListener('pointerdown', (e) => {
      const target = e.target as Node | null;
      if (!hoverCard.hidden && !hoverCard.contains(target) && (!hoverTargetEl || !hoverTargetEl.contains(target))) {
        hideHoverCard(true);
      }
      if (splitPopover.hidden) return;
      if (splitPopover.contains(target) || (splitAnchorEl && splitAnchorEl.contains(target))) return;
      closeSplitPopover();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!hoverCard.hidden) hideHoverCard(true);
        if (!splitPopover.hidden) {
          e.preventDefault();
          e.stopPropagation();
          closeSplitPopover({ returnFocus: true });
        }
      }
    });
    window.addEventListener('resize', () => {
      if (!splitPopover.hidden) positionSplitPopover();
      if (!hoverCard.hidden && hoverTargetEl) positionHoverCard(hoverTargetEl);
    });

    return {
      SPLIT_SVG,
      WORKTREE_SVG,
      setChatId(chatId) {
        currentChatId = chatId || null;
        closeSplitPopover();
        hideHoverCard(true);
        syncBreadcrumb();
        onActiveChange?.();
      },
      renderStoredPointer(message) {
        if (!message?.runId) return null;
        return ensureCard(message.runId, message.title || message.routineId || 'Routine');
      },
      onSnapshot(run, { appendIfMissing = true } = {}) {
        if (!run?.runId) return;
        runs.set(run.runId, run);
        syncBreadcrumb();
        if (run.parentChatId === currentChatId && transcriptEl) {
          let card = transcriptEl.querySelector(`.routine-block[data-run-id="${CSS.escape(run.runId)}"]`);
          if (!card && appendIfMissing) {
            card = ensureCard(run.runId, run.title);
            transcriptEl.appendChild(card);
          } else if (card) {
            renderCardContents(card, run);
          }
        }
        onRunSnapshot?.(run);
        onActiveChange?.();
      },
      getRun(runId) {
        return runs.get(runId) || null;
      },
      getRunsForChat(chatId = currentChatId) {
        return [...runs.values()].filter((r) => r.parentChatId === chatId);
      },
      hasActiveRoutine(chatId = currentChatId) {
        return Boolean(activeRunFor(chatId));
      },
      openSplitPopover,
      closeSplitPopover,
    };
  };
})();

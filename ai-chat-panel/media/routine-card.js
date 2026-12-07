/* Live In-Chat Routine Timeline & Parallel Queue Strip renderer (LOOP-05).
 * Follows Clanker UI rules: flat recessed transcript rows (no glass/glow in transcript),
 * Liquid Glass reserved for floating Split authoring popover outside .compose-row. */
(() => {
  'use strict';

  const BRANCH_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="6" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.6c0 2.6-3 2.2-7 3.6"/></svg>';
  const SPLIT_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V8.5M8 8.5 4 4.5M8 8.5l4-4M4 7V4.5h2.5M12 7V4.5H9.5"/></svg>';
  const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled', 'capped']);

  const STATUS_LABELS = {
    pending: 'Pending',
    awaiting_gate_trust: 'Awaiting gate approval',
    running: 'Running',
    paused: 'Paused',
    waiting_conflict: 'Merge conflict',
    waiting_quota: 'Waiting for quota',
    done: 'Completed',
    failed: 'Failed',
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

  function shortModel(model) {
    if (!model || model === 'auto') return 'Auto';
    return String(model).replace(/^claude-/, 'Claude ').replace(/^gpt-/, 'GPT-').replace(/^gemini-/, 'Gemini ').slice(0, 22);
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${Math.round(s % 60)}s`;
  }

  window.createRoutineUI = function createRoutineUI({ vscode, transcriptEl, onActiveChange }) {
    const runs = new Map(); // runId -> RoutineRun
    const expandedLogs = new Set(); // `${runId}:${stepId}:${cmdIdx}`
    let currentChatId = null;

    // Return-to-parent breadcrumb shown when viewing a worker lane chat.
    const breadcrumbEl = document.createElement('div');
    breadcrumbEl.className = 'routine-breadcrumb';
    breadcrumbEl.hidden = true;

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

    function laneContextFor(chatId) {
      if (!chatId) return null;
      for (const run of runs.values()) {
        if (run.parentChatId === chatId) continue;
        for (const lane of Object.values(run.lanes || {})) {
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
      meta.textContent = `Lane ${ctx.lane.id} · ${STATUS_LABELS[ctx.lane.status] || ctx.lane.status}`;
      breadcrumbEl.append(backBtn, meta);
      breadcrumbEl.hidden = false;
      if (transcriptEl && transcriptEl.firstChild !== breadcrumbEl) {
        transcriptEl.prepend(breadcrumbEl);
      }
    }

    function buildGateTrustBanner(run) {
      const box = document.createElement('div');
      box.className = 'rtn-banner is-warn';
      const head = document.createElement('div');
      head.className = 'rtn-banner-title';
      head.textContent = 'Approve shell gate commands before running';

      const list = document.createElement('div');
      list.className = 'rtn-trust-cmds';
      for (const step of (run.routine?.steps || []).filter((s) => s.kind === 'gate')) {
        for (const cmd of step.commands || []) {
          const code = document.createElement('code');
          code.className = 'rtn-trust-cmd';
          code.textContent = `$ ${cmd}`;
          list.appendChild(code);
        }
      }

      const controls = document.createElement('div');
      controls.className = 'rtn-banner-actions';
      const rememberLabel = document.createElement('label');
      rememberLabel.className = 'rtn-check';
      const rememberCb = document.createElement('input');
      rememberCb.type = 'checkbox';
      rememberLabel.append(rememberCb, document.createTextNode('Always trust these exact commands'));

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'rtn-btn is-accent';
      approveBtn.textContent = 'Approve & Run';
      approveBtn.addEventListener('click', () => postAction('approveTrust', { runId: run.runId, rememberTrust: rememberCb.checked }));

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'rtn-btn is-danger';
      rejectBtn.textContent = 'Decline';
      rejectBtn.addEventListener('click', () => postAction('rejectTrust', { runId: run.runId }));

      controls.append(rememberLabel, approveBtn, rejectBtn);
      box.append(head, list, controls);
      return box;
    }

    function buildConflictBanner(run) {
      const c = run.conflict;
      const box = document.createElement('div');
      box.className = 'rtn-banner is-err';
      const head = document.createElement('div');
      head.className = 'rtn-banner-title';
      head.textContent = `Merge conflict on lane "${c.laneId}" (${c.branch || 'branch'})`;

      const detail = document.createElement('div');
      detail.className = 'rtn-banner-detail';
      detail.textContent = c.files?.length ? `Conflicted files: ${c.files.join(', ')}` : (c.message || 'Resolve the conflict in staging or the lane branch, then retry.');

      const actions = document.createElement('div');
      actions.className = 'rtn-banner-actions';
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

      const resolvedBtn = document.createElement('button');
      resolvedBtn.type = 'button';
      resolvedBtn.className = 'rtn-btn is-accent';
      resolvedBtn.textContent = 'Resolved · Retry merge';
      resolvedBtn.addEventListener('click', () => postAction('conflictResolved', { runId: run.runId }));

      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'rtn-btn';
      skipBtn.textContent = 'Skip step';
      skipBtn.addEventListener('click', () => postAction('skip', { runId: run.runId }));

      actions.append(openLane, openStg, resolvedBtn, skipBtn);
      box.append(head, detail, actions);
      return box;
    }

    function buildLaneTile(run, step, laneDef) {
      const lane = run.lanes?.[laneDef.id] || { id: laneDef.id, title: laneDef.title, status: 'pending' };
      const tile = document.createElement('div');
      tile.className = `rtn-lane is-${statusTone(lane.status)}`;
      tile.dataset.laneId = lane.id;

      const top = document.createElement('div');
      top.className = 'rtn-lane-top';
      const dot = document.createElement('span');
      dot.className = `rtn-dot is-${statusTone(lane.status)}`;
      const titleBtn = document.createElement('button');
      titleBtn.type = 'button';
      titleBtn.className = 'rtn-lane-title';
      titleBtn.textContent = lane.title || lane.id;
      titleBtn.title = `Open worker chat for lane "${lane.id}"`;
      titleBtn.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: lane.id }));
      const modelTag = document.createElement('span');
      modelTag.className = 'rtn-tag';
      modelTag.textContent = shortModel(lane.model || laneDef.model || run.routine?.defaults?.model);
      top.append(dot, titleBtn, modelTag);

      const meta = document.createElement('div');
      meta.className = 'rtn-lane-meta';
      const parts = [];
      if (lane.currentTool && lane.status === 'running') parts.push(`▸ ${lane.currentTool}`);
      else parts.push(STATUS_LABELS[lane.status] || lane.status);
      if (lane.worktree?.branch) parts.push(lane.worktree.branch.replace(/^clanker\//, ''));
      if (lane.changedFiles?.length) parts.push(`${lane.changedFiles.length} file${lane.changedFiles.length === 1 ? '' : 's'}`);
      meta.textContent = parts.join(' · ');

      tile.append(top, meta);

      if (lane.violations?.length) {
        const viol = document.createElement('div');
        viol.className = 'rtn-lane-err';
        viol.textContent = lane.violations.join('; ');
        tile.appendChild(viol);
      } else if (lane.error) {
        const err = document.createElement('div');
        err.className = 'rtn-lane-err';
        err.textContent = lane.error;
        tile.appendChild(err);
      }

      const acts = document.createElement('div');
      acts.className = 'rtn-lane-actions';
      if (lane.chatId || lane.worktree?.path) {
        const focusBtn = document.createElement('button');
        focusBtn.type = 'button';
        focusBtn.className = 'rtn-mini';
        focusBtn.textContent = 'Chat';
        focusBtn.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: lane.id }));
        acts.appendChild(focusBtn);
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
      if (acts.childElementCount) tile.appendChild(acts);
      return tile;
    }

    function renderCardContents(card, run) {
      card.replaceChildren();
      card.dataset.status = run.status;
      const steps = run.routine?.steps || [];
      const doneCount = steps.filter((s) => ['done', 'skipped'].includes(run.stepStates?.[s.id]?.status)).length;

      // 1. Flat header row
      const head = document.createElement('div');
      head.className = 'rtn-head';
      const titleGroup = document.createElement('div');
      titleGroup.className = 'rtn-head-main';
      const dot = document.createElement('span');
      dot.className = `rtn-dot is-${statusTone(run.status)}`;
      const title = document.createElement('span');
      title.className = 'rtn-title';
      title.textContent = run.title || run.routineId;
      const statusText = document.createElement('span');
      statusText.className = `rtn-status is-${statusTone(run.status)}`;
      statusText.textContent = `${STATUS_LABELS[run.status] || run.status} · ${doneCount}/${steps.length}`;
      titleGroup.append(dot, title, statusText);

      if (run.stagingBranch) {
        const stgBtn = document.createElement('button');
        stgBtn.type = 'button';
        stgBtn.className = 'rtn-branch-pill';
        stgBtn.innerHTML = `${BRANCH_SVG}<span>${run.stagingBranch.replace(/^clanker\//, '')}</span>`;
        stgBtn.title = `Staging branch: ${run.stagingBranch}${run.stagingWorktree?.path ? `\n${run.stagingWorktree.path}` : ''}`;
        stgBtn.addEventListener('click', () => postAction('openStaging', { runId: run.runId }));
        titleGroup.appendChild(stgBtn);
      }

      const controls = document.createElement('div');
      controls.className = 'rtn-controls';
      if (run.status === 'running') {
        const pauseBtn = document.createElement('button');
        pauseBtn.type = 'button';
        pauseBtn.className = 'rtn-btn';
        pauseBtn.textContent = 'Pause';
        pauseBtn.addEventListener('click', () => postAction('pause', { runId: run.runId }));
        controls.appendChild(pauseBtn);
      } else if (run.status === 'paused' || run.status === 'waiting_quota') {
        const resumeBtn = document.createElement('button');
        resumeBtn.type = 'button';
        resumeBtn.className = 'rtn-btn is-accent';
        resumeBtn.textContent = 'Resume';
        resumeBtn.addEventListener('click', () => postAction('resume', { runId: run.runId }));
        controls.appendChild(resumeBtn);
      }
      if (!TERMINAL_STATUSES.has(run.status) && run.status !== 'awaiting_gate_trust') {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'rtn-btn is-danger';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => postAction('cancel', { runId: run.runId }));
        controls.appendChild(cancelBtn);
      }
      head.append(titleGroup, controls);
      card.appendChild(head);

      // 2. Approval / Conflict / Quota banners
      if (run.status === 'awaiting_gate_trust') card.appendChild(buildGateTrustBanner(run));
      if (run.status === 'waiting_conflict' && run.conflict) card.appendChild(buildConflictBanner(run));
      if (run.status === 'waiting_quota' && run.quotaHold) {
        const qBox = document.createElement('div');
        qBox.className = 'rtn-banner is-warn';
        qBox.textContent = `Paused on ${run.quotaHold.agent} quota: ${run.quotaHold.reason}${run.quotaHold.resetsAt ? ` (resets ${run.quotaHold.resetsAt})` : ''}`;
        card.appendChild(qBox);
      }

      // 3. Step rows
      const body = document.createElement('div');
      body.className = 'rtn-steps';
      for (const step of steps) {
        const ss = run.stepStates?.[step.id] || { id: step.id, kind: step.kind, status: 'pending' };
        const stepEl = document.createElement('div');
        stepEl.className = `rtn-step is-${statusTone(ss.status)}`;
        stepEl.dataset.stepId = step.id;
        stepEl.dataset.kind = step.kind;

        const rowHead = document.createElement('div');
        rowHead.className = 'rtn-step-head';
        const kindBadge = document.createElement('span');
        kindBadge.className = `rtn-kind is-${step.kind}`;
        kindBadge.textContent = step.kind.toUpperCase();
        const sTitle = document.createElement('span');
        sTitle.className = 'rtn-step-title';
        sTitle.textContent = step.title || step.id;
        const sMeta = document.createElement('span');
        sMeta.className = 'rtn-step-meta';
        if (step.kind === 'merge') {
          sMeta.textContent = `${(ss.mergedLanes || []).length}/${(step.from || []).length} merged · ${step.strategy || 'no-ff'}`;
        } else if (step.kind === 'gate') {
          const passed = (ss.gateResults || []).filter((r) => r.ok).length;
          sMeta.textContent = ss.gateResults?.length ? `${passed}/${step.commands.length} passed` : `${step.commands.length} cmd${step.commands.length === 1 ? '' : 's'}`;
        } else if (step.kind === 'split') {
          const laneDone = (step.lanes || []).filter((l) => ['done', 'merged'].includes(run.lanes?.[l.id]?.status)).length;
          sMeta.textContent = `${laneDone}/${step.lanes.length} lanes`;
        } else {
          sMeta.textContent = STATUS_LABELS[ss.status] || ss.status;
        }
        rowHead.append(kindBadge, sTitle, sMeta);
        stepEl.appendChild(rowHead);

        if (step.kind === 'split') {
          const grid = document.createElement('div');
          grid.className = 'rtn-lanes-grid';
          for (const laneDef of step.lanes || []) grid.appendChild(buildLaneTile(run, step, laneDef));
          stepEl.appendChild(grid);
        } else if (step.kind === 'turn') {
          const grid = document.createElement('div');
          grid.className = 'rtn-lanes-grid is-single';
          grid.appendChild(buildLaneTile(run, step, { id: step.id, title: step.title, model: step.model }));
          stepEl.appendChild(grid);
        } else if (step.kind === 'gate' && ss.gateResults?.length) {
          const gList = document.createElement('div');
          gList.className = 'rtn-gate-list';
          ss.gateResults.forEach((res, idx) => {
            const gRow = document.createElement('div');
            gRow.className = `rtn-gate-row is-${res.ok ? 'ok' : 'err'}`;
            const gTop = document.createElement('div');
            gTop.className = 'rtn-gate-top';
            const gMark = document.createElement('span');
            gMark.className = 'rtn-gate-mark';
            gMark.textContent = res.ok ? '✓' : '✕';
            const gCmd = document.createElement('code');
            gCmd.className = 'rtn-gate-cmd';
            gCmd.textContent = res.command;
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
              toggle.textContent = expanded ? 'Hide log' : 'Log';
              toggle.addEventListener('click', () => {
                if (expandedLogs.has(logKey)) expandedLogs.delete(logKey);
                else expandedLogs.add(logKey);
                renderCardContents(card, run);
              });
              gTop.appendChild(toggle);
              gRow.appendChild(gTop);
              if (expanded) {
                const pre = document.createElement('pre');
                pre.className = 'rtn-gate-log';
                pre.textContent = res.tail;
                gRow.appendChild(pre);
              }
            } else {
              gRow.appendChild(gTop);
            }
            gList.appendChild(gRow);
          });
          stepEl.appendChild(gList);
          if (ss.status === 'paused' || ss.status === 'failed') {
            const gActs = document.createElement('div');
            gActs.className = 'rtn-lane-actions';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'rtn-mini is-accent';
            retry.textContent = 'Retry gate';
            retry.addEventListener('click', () => postAction('retry', { runId: run.runId, stepId: step.id }));
            const skip = document.createElement('button');
            skip.type = 'button';
            skip.className = 'rtn-mini';
            skip.textContent = 'Skip gate';
            skip.addEventListener('click', () => postAction('skip', { runId: run.runId }));
            gActs.append(retry, skip);
            stepEl.appendChild(gActs);
          }
        } else if (ss.error) {
          const err = document.createElement('div');
          err.className = 'rtn-lane-err';
          err.textContent = ss.error;
          stepEl.appendChild(err);
        }

        body.appendChild(stepEl);
      }
      card.appendChild(body);

      if (run.endReason && TERMINAL_STATUSES.has(run.status)) {
        const foot = document.createElement('div');
        foot.className = 'rtn-foot';
        foot.textContent = run.endReason;
        card.appendChild(foot);
      }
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
        stub.textContent = `${fallbackTitle} · loading…`;
        card.appendChild(stub);
      }
      return card;
    }

    /** Renders a compact live parallel-lane strip inside the composer queue strip when a routine is active. */
    function renderQueueLaneBar(container) {
      const existing = container.querySelector('.rtn-queue-bar');
      const active = activeRunFor(currentChatId);
      if (!active) {
        if (existing) existing.remove();
        return false;
      }
      const bar = existing || document.createElement('div');
      bar.className = 'rtn-queue-bar';
      bar.replaceChildren();

      const step = active.routine?.steps?.[active.currentStepIndex] || active.routine?.steps?.[0];
      const top = document.createElement('div');
      top.className = 'rtn-queue-top';
      const marker = document.createElement('span');
      marker.className = `rtn-kind is-${step?.kind || 'split'}`;
      marker.textContent = (step?.kind || 'routine').toUpperCase();
      const label = document.createElement('span');
      label.className = 'rtn-queue-title';
      label.textContent = `${active.title} · ${STATUS_LABELS[active.status] || active.status}`;
      top.append(marker, label);

      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'rtn-mini';
      jumpBtn.textContent = 'View';
      jumpBtn.addEventListener('click', () => {
        transcriptEl?.querySelector(`.routine-block[data-run-id="${CSS.escape(active.runId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      top.appendChild(jumpBtn);
      bar.appendChild(top);

      if (step?.kind === 'split' && step.lanes?.length) {
        const grid = document.createElement('div');
        grid.className = 'rtn-queue-lanes';
        for (const laneDef of step.lanes) {
          const lane = active.lanes?.[laneDef.id] || { id: laneDef.id, title: laneDef.title, status: 'pending' };
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `rtn-queue-lane is-${statusTone(lane.status)}`;
          chip.title = `${lane.title}\n${lane.worktree?.branch || ''} — click to open worker chat`;
          chip.addEventListener('click', () => postAction('focusLane', { runId: active.runId, laneId: lane.id }));
          const dot = document.createElement('span');
          dot.className = `rtn-dot is-${statusTone(lane.status)}`;
          const txt = document.createElement('span');
          txt.className = 'rtn-queue-lane-name';
          txt.textContent = lane.title || lane.id;
          const tool = document.createElement('span');
          tool.className = 'rtn-queue-lane-sub';
          tool.textContent = lane.currentTool && lane.status === 'running' ? lane.currentTool : (STATUS_LABELS[lane.status] || lane.status);
          chip.append(dot, txt, tool);
          grid.appendChild(chip);
        }
        bar.appendChild(grid);
      }

      if (!bar.isConnected) {
        const head = container.querySelector('.turn-queue-head');
        if (head) head.after(bar);
        else container.prepend(bar);
      }
      return true;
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
      titleWrap.innerHTML = `${SPLIT_SVG}<span>Parallel Split</span>`;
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
        idTag.className = 'rtn-kind is-split';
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
      const mergeCb = document.createElement('input');
      mergeCb.type = 'checkbox';
      mergeCb.checked = true;
      mergeLabel.append(mergeCb, document.createTextNode('Merge into staging branch'));
      const gateInput = document.createElement('input');
      gateInput.type = 'text';
      gateInput.className = 'split-pop-gate';
      gateInput.placeholder = 'Optional gate cmd (e.g. npm test)';
      opts.append(mergeLabel, gateInput);

      const foot = document.createElement('div');
      foot.className = 'split-pop-foot';
      const addLaneBtn = document.createElement('button');
      addLaneBtn.type = 'button';
      addLaneBtn.className = 'rtn-btn';
      addLaneBtn.textContent = '+ Lane';
      addLaneBtn.disabled = splitDraftLanes.length >= 6;
      addLaneBtn.addEventListener('click', () => {
        splitDraftLanes.push({ prompt: '', allow: '' });
        renderSplitPopover();
      });
      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'rtn-btn is-accent';
      runBtn.textContent = 'Run Parallel';
      runBtn.addEventListener('click', () => {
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
        postAction('start', {
          title: `Parallel Split (${lanes.length} lanes)`,
          lanes,
          merge: mergeCb.checked,
          gateCommands: gateCmd ? [gateCmd] : [],
        });
        closeSplitPopover();
      });
      foot.append(addLaneBtn, runBtn);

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
        ? seedPrompts.slice(0, 6).map((p) => ({ prompt: String(p || ''), allow: '' }))
        : [{ prompt: String(seedPrompts[0] || ''), allow: '' }, { prompt: '', allow: '' }];
      splitPopover.hidden = false;
      renderSplitPopover();
      splitPopover.querySelector('textarea')?.focus({ preventScroll: true });
    }

    document.addEventListener('pointerdown', (e) => {
      if (splitPopover.hidden) return;
      if (splitPopover.contains(e.target) || (splitAnchorEl && splitAnchorEl.contains(e.target))) return;
      closeSplitPopover();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !splitPopover.hidden) {
        e.preventDefault();
        e.stopPropagation();
        closeSplitPopover({ returnFocus: true });
      }
    });
    window.addEventListener('resize', () => { if (!splitPopover.hidden) positionSplitPopover(); });

    return {
      SPLIT_SVG,
      setChatId(chatId) {
        currentChatId = chatId || null;
        closeSplitPopover();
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
        onActiveChange?.();
      },
      hasActiveRoutine(chatId = currentChatId) {
        return Boolean(activeRunFor(chatId));
      },
      renderQueueLaneBar,
      openSplitPopover,
      closeSplitPopover,
    };
  };
})();

// Local-only bridge injected by scripts/ui-atlas.mjs into /real-ui/ so the real v0.2
// extension UI can jump directly into any screen/overlay state for side-by-side comparison.
// Never bundled into the public proposal deck.
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  let activeState = params.get('state') || 'active';

  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
  const connected = { enabled: true, unavailable: null, installed: true, auth: 'connected', settingUp: false, note: '', fault: null };

  function closeOverlays() {
    document.querySelectorAll('.fs-modal:not([hidden]) .fs-modal-close, #settingsClose, #historyClose, #loopsClose, #agentsClose').forEach((btn) => {
      try { btn.click(); } catch {}
    });
    document.querySelectorAll('.fs-modal').forEach((el) => { el.hidden = true; });
    const modelMenu = document.getElementById('modelMenu');
    if (modelMenu) modelMenu.hidden = true;
    const findBar = document.querySelector('.chat-find, #chatFindBar');
    if (findBar) findBar.hidden = true;
  }

  function sendLoopsSample() {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const limits = { intervalMinutes: 0, maxRuns: 6, maxRunMinutes: 45, maxTokensPerRun: 300000, reservePercent: 50, hourlyTokens: 600000, fixesPerCycle: 3, fixMinutes: 12 };
    const job = {
      id: 'job-loop', projectId: 'clanker', root: '/work/clanker', recipe: 'fixloop',
      model: 'gemini-3.8-flash-high', limits, expiresAt: now + 6 * 3600e3, enabled: true,
      nextRunAt: now + 15 * 60e3, completedRuns: 2, fingerprints: {},
      backlog: [{ title: 'Pill colour ignores the theme' }, { title: 'Stale queue entry' }],
      reason: 'Running fix cycle 2 of 6', createdAt: now - 3600e3,
    };
    const runs = [
      {
        id: 'run-live', jobId: 'job-loop', projectId: 'clanker', model: 'gemini-3.8-flash-high',
        topic: 'composer and queue behavior', status: 'running', stage: 'fix',
        startedAt: now - 4 * 60e3, day, chargedTokens: 92000, findings: [], questions: [],
        summary: 'Verifying queued turn project binding and dynamic island height.', artifacts: [],
      },
      {
        id: 'run-1', jobId: 'job-loop', projectId: 'clanker', model: 'gemini-3.8-flash-high',
        topic: 'security review: quota handling and model selection', status: 'completed',
        startedAt: now - 32 * 60e3, finishedAt: now - 24 * 60e3, day, chargedTokens: 148000,
        summary: 'Three problems found. 2 fixed and verified, 1 queued for review.',
        findings: [{ title: 'Queue drops a turn on reload', severity: 'high', status: 'observed', fix: { status: 'fixed', agent: 'codex' } }],
        questions: [], artifacts: [],
        loop: {
          lens: 'security review', verified: true,
          checksBefore: [{ name: 'syntax', exitCode: 0 }, { name: 'tests', exitCode: 1 }],
          checksAfter: [{ name: 'syntax', exitCode: 0 }, { name: 'tests', exitCode: 0 }],
          fixed: [{ id: 'F1', title: 'Queue drops a turn on reload', severity: 'high', kind: 'bug', area: 'backend', agent: 'codex', reason: 'Keeps turn bound to its project.' }],
          unverified: [], unfixed: [], newIssues: [], additional: [],
        },
      },
    ];
    post({
      type: 'investigationsState',
      available: true,
      state: { version: 1, keepingAwake: true, activeRunId: 'run-live', activeRunIds: ['run-live'], jobs: [job], runs, ledger: { [day]: { tokens: 240000, runs: 2 } }, defaults: limits, fixDefaults: limits, topics: [] },
    });
  }

  function applyState(stateName) {
    activeState = stateName || 'active';
    closeOverlays();

    if (activeState === 'empty') {
      post({
        type: 'chatLoaded',
        running: null,
        chat: { id: 'new-empty', modelId: 'claude-sonnet-5-5-high', messages: [], turnQueue: { paused: false, turns: [] } },
      });
      return;
    }

    if (activeState === 'composer') {
      const ta = document.querySelector('#input, textarea.chat-input, textarea');
      if (ta) {
        ta.value = 'Run the 45s retry regression test against @src/sync/backoff.ts and attach the latency histogram.';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const pill = document.getElementById('modelPill');
      if (pill) {
        // Trigger model menu cleanly by removing hidden if click is swallowed
        const menu = document.getElementById('modelMenu');
        if (menu) menu.hidden = false;
      }
      return;
    }

    if (activeState === 'rail') {
      // Highlight usage rings & project rail by scrolling transcript slightly and keeping active chat visible
      const firstCard = document.querySelector('.model-card, .ring-card');
      if (firstCard) firstCard.classList.add('is-hovered');
      return;
    }

    if (activeState === 'manage') {
      post({ type: 'openHistory' });
      return;
    }

    if (activeState === 'settings' || activeState === 'settings-general') {
      post({ type: 'cliConnections', setupNeeded: false, checking: false, providers: { claude: connected, codex: connected, gemini: connected } });
      post({ type: 'openSettings', tab: 'general' });
      return;
    }

    if (activeState === 'settings-models') {
      post({ type: 'openSettings', tab: 'models' });
      return;
    }

    if (activeState === 'settings-voice' || activeState === 'voice') {
      post({ type: 'openSettings', tab: 'voice' });
      return;
    }

    if (activeState === 'settings-remote') {
      post({ type: 'openSettings', tab: 'remote' });
      return;
    }

    if (activeState === 'loops') {
      sendLoopsSample();
      post({ type: 'openLoops' });
      setTimeout(sendLoopsSample, 120);
      return;
    }

    if (activeState === 'find') {
      post({ type: 'openFind' });
      const findBtn = document.getElementById('findBtn');
      const findBar = document.querySelector('.chat-find, #chatFindBar');
      if (findBar) findBar.hidden = false;
      else if (findBtn) findBtn.dispatchEvent(new MouseEvent('click', { bubbles: false }));
      return;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.data && typeof event.data.atlasState === 'string') {
      if (event.data.atlasState === 'active') {
        location.search = `?state=active&theme=${document.body.classList.contains('vscode-light') ? 'light' : 'dark'}&embed=1`;
      } else {
        applyState(event.data.atlasState);
      }
    }
  });

  // Apply initial state shortly after deck-host.js finishes feeding scenario.json (600ms)
  const boot = () => {
    if (activeState && activeState !== 'active') {
      setTimeout(() => applyState(activeState), 900);
    }
  };
  if (document.readyState === 'complete') boot(); else window.addEventListener('load', boot);
})();

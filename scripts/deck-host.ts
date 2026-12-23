// The fake VS Code host for the deck's copy of the real chat page. Feeds invented data from /scenario.json; blocks clicks.
(function () {
  const sent = [];
  window.sent = sent;
  let state = {};
  window.acquireVsCodeApi = () => ({ postMessage(message) { sent.push(message); }, getState: () => state, setState(next) { state = next; return next; } });

  // Match VS Code's dark/light webview class so theme-gated rules match the real IDE panel.
  let currentTheme = new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark';
  const applyTheme = (mode = currentTheme) => {
    currentTheme = mode === 'light' ? 'light' : 'dark';
    if (!document.body) return;
    document.body.classList.toggle('vscode-light', currentTheme === 'light');
    document.body.classList.toggle('vscode-dark', currentTheme !== 'light');
  };
  if (document.body) applyTheme(); else document.addEventListener('DOMContentLoaded', () => applyTheme(), { once: true });
  window.addEventListener('message', (event) => {
    if (event.data && (event.data.deckTheme === 'light' || event.data.deckTheme === 'dark')) applyTheme(event.data.deckTheme);
  });

  // Hover is the demo in the static presentation deck; Atlas interactive views (?state=...) keep clicks live.
  if (!new URLSearchParams(location.search).has('state')) {
    const swallow = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    for (const type of ['click', 'dblclick', 'contextmenu', 'auxclick', 'submit', 'dragstart']) document.addEventListener(type, swallow, true);
    for (const type of ['pointerdown', 'mousedown']) document.addEventListener(type, (event) => { if (event.target.closest?.('button, a, [role="button"], .turn-queue-item, textarea, input, select')) swallow(event); }, true);
    const NAV = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'Escape'];
    document.addEventListener('keydown', (event) => {
      if (new URLSearchParams(location.search).get('embed') === '1' && NAV.includes(event.key) && !event.target.closest?.('textarea, input')) { event.preventDefault(); event.stopImmediatePropagation(); parent.postMessage({ deckKey: event.key }, location.origin); return; }
      if (event.key === 'Enter' || event.key === ' ') { if (!event.target.closest?.('textarea')) swallow(event); else if (event.key === 'Enter') swallow(event); }
    }, true);
  }

  const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
  const connected = { enabled: true, unavailable: null, installed: true, auth: 'connected', settingUp: false, note: '', fault: null };
  function turnMarkdown(turn) {
    if (!turn.table?.length) return turn.text;
    const rows = turn.table.map(([file, change, tests]) => `| \`${file}\` | ${change} | ${tests} |`).join('\n');
    return `${turn.text}\n\n| File | Change | Tests |\n| --- | --- | --- |\n${rows}`;
  }
  async function loadScenario() {
    const cacheKey = '__deckScenarioData';
    const promiseKey = '__deckScenarioPromise';
    try {
      const host = window.parent && window.parent !== window && window.parent.location.origin === location.origin ? window.parent : window;
      if (host[cacheKey]) return host[cacheKey];
      if (!host[promiseKey]) host[promiseKey] = fetch('/scenario.json').then((r) => r.json()).then((data) => (host[cacheKey] = data));
      return await host[promiseKey];
    } catch {
      return await (await fetch('/scenario.json')).json();
    }
  }
  const specimenState = new URLSearchParams(location.search).get('state');
  const needsDeckChat = !specimenState || specimenState === 'active' || specimenState === 'rail' || /^detail-[1-5]$/.test(specimenState);
  async function feed() {
    applyTheme();
    const scene = await loadScenario();
    const now = Date.now();
    const ago = (minutes) => new Date(now - minutes * 60000).toISOString();
    const nowSec = now / 1000;
    post({ type: 'cliConnections', setupNeeded: false, checking: false, providers: { claude: connected, codex: connected, gemini: connected } });
    const quotas = {};
    for (const q of scene.quotas) quotas[q.agent] = { remaining: q.left, used: 100 - q.left, windowMinutes: 300, resetsAt: nowSec + q.resetSeconds, secondary: { remaining: q.weekly, resetsAt: nowSec + 4 * 86400 } };
    post({ type: 'quotas', quotas });
    const projects = scene.projects.map((p) => ({ id: p.id, name: p.name, root: `/work/${p.id}`, ...(p.icon ? { iconUri: p.icon } : {}) }));
    post({ type: 'project', projects, project: projects.find((_, i) => scene.projects[i].current) || projects[0], chatId: 'live' });
    const sessions = scene.recent.map((r, i) => ({ id: i ? `r${i}` : 'live', title: r.title, models: [r.agent], latestAgent: r.agent, projectId: r.project, projectName: projects.find((p) => p.id === r.project)?.name, updatedAt: ago(i ? 30 * i : 2), running: Boolean(r.running), lastMessage: { role: 'assistant', agent: r.agent, text: r.text } }));
    post({ type: 'history', sessions });
    if (!needsDeckChat) {
      // Most Atlas specimens immediately replace the transcript; skip rendering the unused deck chat.
      post({ type: 'chatLoaded', running: null, chat: { id: 'live', modelId: scene.live.modelId, messages: [], turnQueue: { paused: false, turns: [] } } });
      return;
    }
    const messages = [];
    scene.turns.forEach((t, ti) => {
      messages.push({ role: 'user', text: t.user, at: ago(t.userAt) });
      messages.push({ role: 'assistant', agent: t.agent, modelLabel: t.model, at: ago(t.at), text: turnMarkdown(t) });
      (t.tools || []).forEach(([name, command, duration], j) => messages.push({ role: 'tool', event: { type: 'tool_start', toolId: `t${ti}_${j}`, name, command, output: '' }, done: true, offset: 0, durationMs: parseInt(duration, 10) * 1000 }));
    });
    messages.push({ role: 'user', text: scene.live.user, at: ago(9) });
    messages.push({ role: 'assistant', agent: scene.live.agent, modelLabel: scene.live.model, at: ago(1), text: '', inProgress: true });
    scene.live.tools.forEach(([name, command, duration, fail], i) => messages.push({ role: 'tool', event: { type: 'tool_start', toolId: `live_${i}`, name, command, output: '' }, done: true, failed: fail === 'fail', offset: 0, durationMs: parseInt(duration, 10) * 1000, ...(fail === 'fail' ? { error: 'lint found 3 problems' } : {}) }));
    post({ type: 'chatLoaded', running: { agentId: scene.live.agent, modelLabel: scene.live.model, startedAt: now - 8 * 60000 },
      chat: { id: 'live', modelId: scene.live.modelId, context: { agent: scene.live.agent, tokens: scene.live.contextTokens, limit: scene.live.contextLimit }, messages,
        turnQueue: { paused: false, turns: scene.queue.map((q, i) => ({ id: `q${i}`, text: q.text, modelId: scene.live.modelId, attachments: Array.from({ length: q.photos }, (_, n) => `/work/shots/staging-${n + 1}.png`), files: Array.from({ length: q.photos }, (_, n) => ({ name: `staging-${n + 1}.png`, path: `/work/shots/staging-${n + 1}.png`, mime: 'image/png', size: 120000 })) })) } } });
    for (const sub of scene.live.subagents || []) {
      post({ type: 'subagent_start', id: sub.id, description: sub.title, subagentType: 'general-purpose', agent: sub.agent || scene.live.agent, model: sub.model || scene.live.model, at: now - (sub.startedAgoSec || 60) * 1000 });
    }
  }
  const isSpecimen = new URLSearchParams(location.search).has('state');
  const runFeed = () => feed().catch((error) => console.error(error));
  if (isSpecimen) {
    // Wait for load so stylesheets are attached before extension.ts checks link.sheet; skip the 600ms deck delay.
    if (document.readyState === 'complete') runFeed();
    else window.addEventListener('load', runFeed, { once: true });
  } else {
    const start = () => setTimeout(runFeed, 600);
    if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
  }
})();

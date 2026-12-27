// Local-only bridge injected by scripts/ui-atlas.mts into /real-ui/ so the real
// extension UI can jump directly into any screen or overlay state.
// Never bundled into the public proposal deck.
(function () {
  'use strict';
  interface AtlasAcpPreset {
    id: string;
    label?: string;
    vendor?: string;
    color?: string;
    icon?: string;
    installHint?: string;
  }
  interface AtlasModelCatalogEntry {
    id: string;
    agent: string;
    label: string;
  }
  interface AtlasVsCodeApi {
    postMessage(message: Record<string, unknown>): void;
  }
  interface AtlasBridgeWindow extends Window {
    ACP_PRESETS?: AtlasAcpPreset[];
    MODEL_CATALOG?: AtlasModelCatalogEntry[];
    acquireVsCodeApi?: () => AtlasVsCodeApi;
    CLANKER_LAZY_ASSETS?: { mediaRoot?: string };
  }
  interface AtlasConnectionState {
    enabled: boolean;
    unavailable: null;
    installed: boolean;
    auth: string;
    settingUp: boolean;
    note: string;
    fault: null;
    login?: { stage: string; error?: string };
  }
  const win = window as AtlasBridgeWindow;
  const params = new URLSearchParams(location.search);
  if (!params.has('state')) return;
  let activeState = params.get('state') || 'active';
  let dictationSampleTimer: ReturnType<typeof setInterval> | ReturnType<typeof setTimeout> | null = null;

  // A viewport media query flipping forces Chromium to restyle the entire chat.
  // The root spans the iframe. A named container of the same width keeps the
  // thresholds and cascade order while limiting invalidation to the affected rules.
  function prepareResizableScreen() {
    if (!CSS.supports('container-type: inline-size')) return;
    document.documentElement.style.container = 'atlas-screen / inline-size';
    const prepare = (sheet: CSSStyleSheet) => {
      if (!sheet.href?.startsWith(location.origin + '/real-ui/')) return;
      const rules = sheet.cssRules;
      for (let i = 0; i < rules.length; i++) {
        const rule = rules[i];
        if (!(rule instanceof CSSMediaRule) || !/^\(max-width: \d+px\)$/.test(rule.conditionText)) continue;
        sheet.insertRule(rule.cssText.replace('@media', '@container atlas-screen'), i);
        sheet.deleteRule(i + 1);
      }
    };
    for (const sheet of document.styleSheets) prepare(sheet);
    // Sheets for overlays such as Settings load on demand.
    document.addEventListener('load', event => {
      const link = event.target;
      if (link instanceof HTMLLinkElement && link.sheet) prepare(link.sheet);
    }, true);
  }

  // Only Screens and Walkthrough opt into phone typography. Keep the component map
  // and reference captures at their exact webview metrics, even in narrow frames.
  if (params.has('atlasScreen')) {
    const viewport = document.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    const mobile = document.createElement('style');
    mobile.textContent = `@media (max-width: 600px) {
      .transcript :is(.msg-user, .msg-assistant) { font-size: 16px; line-height: 1.5; }
      .transcript :is(.todo-steps, .thought-body, .thought-preview) { font-size: 15px; }
      .transcript :is(.msg-role, .todo-head-title, .todo-head-count, .work-steps > summary),
      .turn-queue-item .turn-queue-text { font-size: 14px; }
      .composer-input-stage > :is(#promptInput, .typing-mirror) { font-size: 16px; }
      #transcript .ia-single-name { min-width: 0; }
      #promptInput::placeholder { white-space: normal; text-wrap: balance; }
      .composer-input-stage > #promptInput:placeholder-shown { min-height: calc(2lh + 4px); }
      .composer.fit-tight .model-picker { flex-shrink: 1; min-width: 30px; }
      .composer.fit-tight:has(.composer-skill) .model-picker-label { display: none; }
      .turn-queue-strip .turn-queue-head > span:first-child { flex: 1 1 0; min-width: 0; text-wrap: balance; }
      .turn-queue-strip:not(.has-user-height) { max-height: 36vh; }
      @container queue-strip (max-width: 310px) {
        .turn-queue-item .model-pill-label { display: none; }
      }
      body:is([data-detail-level="1"], [data-detail-level="2"]) #transcript .turn { padding-left: 4px; }
    }`;
    // A desktop sidebar resized to phone width still needs the editor's native type scale.
    if (window.frameElement) {
      let prepared = false;
      const compactMode = (compact: boolean) => {
        mobile.media = compact ? 'all' : 'not all';
        if (!compact && !prepared) {
          prepareResizableScreen();
          prepared = true;
        }
      };
      compactMode(Boolean(window.frameElement.closest('.compact-chat')));
      window.addEventListener('message', event => {
        if (event.origin === location.origin && event.source === window.parent && typeof event.data?.atlasCompact === 'boolean') {
          compactMode(event.data.atlasCompact);
        }
      });
    }
    document.head.append(viewport, mobile);
  }

  const post = (data: Record<string, unknown>) => window.dispatchEvent(new MessageEvent('message', { data }));
  const connected: AtlasConnectionState = { enabled: true, unavailable: null, installed: true, auth: 'connected', settingUp: false, note: '', fault: null };
  const demoCode = 'example';
  const demoSignedOut: AtlasConnectionState = { ...connected, auth: 'signin', note: `Local preview only: enter the word ${demoCode}. Nothing is sent to a provider.` };
  let geminiConnection: AtlasConnectionState = demoSignedOut;
  const expiredGemini = {
    type: 'authHold', chatId: 'atlas-auth-hold', agent: 'gemini',
    title: 'Gemini / Antigravity · Sign-in expired',
    message: 'Gemini / Antigravity ended your sign-in while Clanker was working. Sign in to resume the waiting prompt.',
    button: 'Sign in to Gemini / Antigravity',
  };
  let authHoldVisible = false;
  const settingsDemo = () => ['settings', 'settings-general', 'settings-models', 'settings-acp'].includes(activeState);

  function buildAtlasAcpAgents() {
    const presets = Array.isArray(win.ACP_PRESETS) ? win.ACP_PRESETS : [];
    const byId = Object.fromEntries(presets.map((p: AtlasAcpPreset) => [p.id, p]));
    return [
      { id: 'opencode', command: 'opencode', args: ['acp'], model: 'claude-sonnet-4-6', mode: 'code', installed: true },
      { id: 'goose', command: 'goose', args: ['acp'], installed: true },
      { id: 'mistral-vibe', command: 'vibe-acp', args: [], installed: false },
      { id: 'kiro', command: 'kiro-cli', args: ['acp'], installed: false },
    ].map((item) => {
      const p: Partial<AtlasAcpPreset> = byId[item.id] || {};
      return {
        ...item,
        label: p.label || item.id,
        vendor: p.vendor || 'ACP',
        argsText: item.args.join(' '),
        color: p.color || '#14b8a6',
        icon: p.icon || '',
        installHint: p.installHint || '',
      };
    });
  }

  function sendConnections() {
    post({ type: 'cliConnections', setupNeeded: false, checking: false,
      providers: { claude: connected, codex: connected, gemini: settingsDemo() ? geminiConnection : connected } });
  }

  function sendFleet() {
    const clis = Object.fromEntries([
      ['claude', 'claude'], ['codex', 'codex'], ['gemini', 'agy'],
    ].map(([agent, cli]) => [agent, { path: `/atlas/bin/${cli}` }]));
    post({
      type: 'fleet',
      models: win.MODEL_CATALOG || [],
      clis,
      services: {
        clankerUpdate: { on: true, follows: true, version: '0.8.0-beta.1', state: 'ready', next: '0.8.0-beta.2', error: '', blocked: '', checkedAt: 1 },
        promptInjections: {
          pureAgentDefaults: false,
          capabilitiesDefault: 'You run in Clanker Controller. a fenced ```clanker-ui JSON block renders interactive charts, sliders, sequences, heatmaps, and checklists.',
          visualCueDefault: 'Visual reply cue: before the final reply, check whether part of it belongs in a fenced ```clanker-ui JSON block.',
          visualShapesDefault: '',
          items: {
            systemPrompt: {
              id: 'systemPrompt',
              enabled: true,
              text: '',
              defaultText: 'You are running in Clanker Controller. When a change is visual, output a tightly cropped screenshot of the change with minimal surrounding context so it previews inline. Reference modified files by path and keep replies concise without repeating tool output.',
            },
            generativeUi: {
              id: 'generativeUi',
              enabled: true,
              text: '',
              defaultText: 'You run in Clanker Controller. a fenced ```clanker-ui JSON block renders interactive charts, sliders, sequences, heatmaps, and checklists.\n\nVisual reply cue: before the final reply, check whether part of it belongs in a fenced ```clanker-ui JSON block.',
            },
            settingsHint: {
              id: 'settingsHint',
              enabled: true,
              text: '',
              defaultText: 'Clanker settings: clanker-settings.json holds Clanker Controller settings as JSON ("aiChatPanel.*" keys).',
            },
            previewHint: {
              id: 'previewHint',
              enabled: true,
              text: '',
              defaultText: 'Clanker 2D/3D preview: run "clanker-preview" render|sheet|animate|inspect|validate <file> to screenshot CAD, scenes, and drawings.',
            },
            reactions: {
              id: 'reactions',
              enabled: true,
              text: '',
              defaultText: 'Use these as lightweight context for those replies. Never treat a reaction alone as permission to spend money, send external messages, or run destructive actions.',
            },
          },
        },
      },
    });
  }

  const ATLAS_FAVORITE_SKILLS = [
    { name: 'web-frontend-design', label: 'Front-End Design', description: 'Polished UI layout, visual direction, and responsive verification', favorite: true, insert: '/web-frontend-design ' },
    { name: 'cad-review', label: '3D CAD Review', description: 'Inspect STEP/OBJ/STL tolerances, wall thickness, and printability', favorite: true, insert: '/cad-review ' },
    { name: 'ship-check', label: 'Ship Check', description: 'Verify consequential issues before committing or releasing', favorite: true, insert: '/ship-check ' },
  ];
  const ATLAS_SKILLS_PAYLOAD = {
    type: 'skills',
    favorites: ATLAS_FAVORITE_SKILLS,
    skills: ATLAS_FAVORITE_SKILLS,
    extensions: {
      mcps: [{ name: 'figma-mcp' }, { name: 'kicad-mcp' }],
      plugins: [{ name: 'cad-export' }],
    },
  };

  // Review fixtures only: deliberately fake IDs/content, never forward UI requests to a real service.
  const REVIEW_PEOPLE = 'atlas-demo-dot';
  const reviewContacts = (now: number) => [
    { id: REVIEW_PEOPLE, handle: 'atlas-demo', name: 'Review Dot', kind: 'agent', vendor: 'openai-dots', unread: 2, lastTs: now - 60_000, lastText: 'The build is ready for review.', agent: { connected: true, lastActivityAt: now - 60_000, projects: ['atlas-fixture'], events: { subscribed: true, liveCount: 1, expiresAt: now + 86_400_000 } } },
    { id: 'atlas-demo-person', handle: 'sam', name: 'Sam (fixture)', kind: 'person', unread: 0, lastTs: now - 300_000, lastText: 'Checklist updated.' },
  ];
  const atlasHub = {
    hasWorkspace: true, workspaceName: 'Atlas fixture',
    categories: [{ id: 'all', label: 'All' }, { id: 'dev', label: 'Code & Dev' }, { id: 'productivity', label: 'Productivity' }, { id: 'design', label: 'Design' }],
    connectors: [
      { id: 'github', name: 'GitHub', category: 'dev', description: 'Inspect issues and draft pull requests.', accent: '#6e7681', badge: 'Remote', transport: 'http', url: 'https://mcp.example.invalid/github', connected: true, connectedProviders: ['claude'] },
      { id: 'linear', name: 'Linear', category: 'productivity', description: 'Browse issue status and project work.', accent: '#5e6ad2', badge: 'Remote', auth: 'oauth', transport: 'http', url: 'https://mcp.example.invalid/linear' },
      { id: 'figma', name: 'Figma', category: 'design', description: 'Read components and design notes.', accent: '#b04efc', badge: 'Remote', transport: 'http', url: 'https://mcp.example.invalid/figma' },
      { id: 'notion', name: 'Notion', category: 'productivity', description: 'Find team pages and reference notes.', accent: '#787774', badge: 'Remote', transport: 'http', url: 'https://mcp.example.invalid/notion' },
      { id: 'playwright', name: 'Playwright', category: 'dev', description: 'Inspect a browser preview.', accent: '#2e8660', badge: 'Local', transport: 'stdio', command: 'atlas-fixture-browser' },
      { id: 'context7', name: 'Context7', category: 'dev', description: 'Look up library documentation.', accent: '#0e7c86', badge: 'Remote', transport: 'http', url: 'https://mcp.example.invalid/context7' },
    ],
    mcps: [{ name: 'github', displayName: 'GitHub', transport: 'http', summary: 'Synthetic GitHub connection', supportsOAuth: true, instances: [{ target: 'claude', file: 'fixture/settings.json' }] }],
    plugins: [{ id: 'design-fixture', displayName: 'Design review', provider: 'claude', description: 'Synthetic installed plugin', version: '1.0', enabled: true, toggleable: false }],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function answerReviewSurface(m: Record<string, any>): boolean {
    if (m.type === 'people' && (activeState === 'people' || activeState === 'catalog-people')) {
      const now = Date.now();
      const common = { type: 'peopleResult', action: m.action, requestId: m.requestId };
      if (m.action === 'load') post({ ...common, contacts: reviewContacts(now), unread: 2, projects: [{ id: 'atlas-fixture', name: 'Atlas demo' }], bridge: { available: true, running: true } });
      else if (m.action === 'thread') post({ ...common, thread: {
        unread: 2, items: m.contactId === REVIEW_PEOPLE ? [
          ...(activeState === 'catalog-people' ? ['queued', 'working', 'blocked', 'ready', 'applied', 'failed', 'cancelled'].map((status, i) => ({
            id: 'atlas-task-' + status, taskId: 'example-' + status, type: 'task', from: 'me', ts: now - (20 - i) * 60_000,
            title: 'Review drawing revisions', prompt: 'Check the title block and record open issues.',
            taskStatus: ['ready', 'applied'].includes(status) ? 'done' : status, intent: 'edit', repo: { workBranch: 'fixture/review', syncMode: 'base-patch' },
            taskResult: status === 'blocked' ? { blockers: 'The source drawing is missing.' } : status === 'ready' ? { summary: 'Updated the revision note.', tests: 'Title block verified.' } : undefined,
            landed: ['ready', 'applied'].includes(status) ? { branch: 'fixture/review', applied: status === 'applied', changedPaths: ['sample/title.md'] } : undefined,
            ...(status === 'ready' ? { attachments: [{ id: 'fixture-preview', kind: 'image', name: 'revision-preview.png', size: 2048 }] } : {}),
          })) : []),
          { id: 'atlas-people-out', ts: now - 420_000, type: 'message', from: 'me', text: 'Check the review checklist and flag anything still open.', delivered: true, read: true, readBy: ['Review Dot'], via: 'local' },
          { id: 'atlas-people-in', ts: now - 120_000, type: 'message', from: 'agent', text: 'The build is ready for review. The visual pass is still open.', delivered: true, read: false, via: 'bridge' },
          { id: 'atlas-people-job', ts: now - 60_000, type: 'job-request', jobId: 'atlas-review-job', requestId: 'atlas-review-request', from: 'agent', projectId: 'atlas-fixture', summary: 'Inspect the synthetic layout checklist', prompt: 'List the screenshots ready for visual review.', provider: 'claude', model: 'claude-opus-5-5-high', maxRuntimeSec: 120, maxBudgetUsd: 0.25, toolScope: 'readonly', worktree: false, jobStatus: 'pending_approval', delivered: true, read: false, via: 'bridge' },
        ] : [] },
      });
      else post({ ...common, ok: false, error: 'The Atlas previews this action only.' });
      return true;
    }
    if (m.type === 'appsHub' && activeState === 'apps') {
      const common = { type: 'appsHubResult', action: m.action, requestId: m.requestId };
      if (m.action === 'load') post({ ...common, hub: atlasHub });
      else if (m.action === 'search') post({ ...common, search: { catalogTotal: 0, items: [] } });
      else post({ ...common, error: 'The Atlas does not install or modify integrations.' });
      return true;
    }
    return false;
  }

  function reviewPdf() {
    // One deterministic review page; all literal text stays ASCII so byte offsets equal string positions.
    const stream = 'BT /F1 23 Tf 44 260 Td (Release brief) Tj 0 -35 Td /F1 13 Tf (Synthetic Atlas example) Tj 0 -25 Td (Checks: dark, light and keyboard.) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 310] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = objects.map((item, index) => {
      const offset = pdf.length;
      pdf += (index + 1) + ' 0 obj\n' + item + '\nendobj\n';
      return offset;
    });
    const pos = pdf.length;
    pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
      'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pos + '\n%%EOF\n';
    return 'data:application/pdf;base64,' + btoa(pdf);
  }

  function showIntelligentUiSample() {
    const blocks = [
      { type: 'metric', title: 'Release readiness', items: [{ label: 'Screens reviewed', value: '18 / 20', delta: '+4', trend: 'up', sparkline: [12, 14, 14, 18] }, { label: 'Open notes', value: '2', delta: '−3', trend: 'down' }] },
      { type: 'chart', title: 'Screens reviewed by pass', variant: 'bar', labels: ['Draft', 'Dark', 'Light'], series: [{ name: 'Reviewed', values: [12, 18, 19] }] },
      { type: 'calc', title: 'Review time', inputs: [{ name: 'screens', label: 'Screens', min: 1, max: 30, value: 20 }, { name: 'minutes', label: 'Minutes each', min: 1, max: 15, value: 4 }], outputs: [{ label: 'Total', expr: 'screens * minutes', unit: ' min', highlight: true }] },
      { type: 'plot', title: 'Response delay', domain: [0, 10], range: [0, 1], curves: [{ label: 'Decay', expr: 'exp(-0.3*x)' }] },
      { type: 'compare', title: 'Review modes', featureLabel: 'Feature', columns: [{ label: 'Fixture', highlight: true }, 'Live editor'], rows: [{ feature: 'Real styling', values: [true, true] }, { feature: 'No network needed', values: [true, false] }] },
      { type: 'map', title: 'Sample field checks', route: true, pins: [{ label: 'Start', lat: 48.14, lng: 11.57 }, { label: 'Review point', lat: 48.15, lng: 11.59 }] },
      { type: 'group', layout: 'tabs', title: 'Evaluation tabs', items: [{ type: 'metric', tabLabel: 'Overview', items: [{ label: 'States', value: '7' }] }, { type: 'compare', tabLabel: 'Checks', columns: ['Dark', 'Light'], rows: [{ feature: 'Readable', values: [true, true] }] }] },
    ];
    const text = ['A compact review dashboard for the sample release.', ...blocks.map(item => '```clanker-ui\n' + JSON.stringify(item) + '\n```')].join('\n\n');
    loadSample('genui', [{ role: 'user', text: 'Summarize the synthetic release review.' }, { role: 'assistant', agent: 'claude', text }], '');
  }

  function showRoutineSample() {
    const lanes = [
      { id: 'copy', title: 'Review captions', model: 'claude-opus-5-5-high', status: 'done' },
      { id: 'layout', title: 'Check narrow layout', model: 'gpt-6.1-sol-high', status: 'running' },
    ];
    loadSample('routine', [{ role: 'user', text: 'Split the review into two worktree lanes.' }, { role: 'assistant', agent: 'claude', text: 'I staged the two checks independently.' }], '');
    post({ type: 'routineSnapshot', chatId: 'atlas-routine', run: {
      runId: 'atlas-routine-run', routineId: 'atlas-routine-demo', title: 'Visual review handoff', parentChatId: 'atlas-routine', status: 'running',
      createdAt: new Date(Date.now() - 3_000).toISOString(),
      routine: { steps: [{ id: 'check', kind: 'split', lanes }] },
      lanes: Object.fromEntries(lanes.map(lane => [lane.id, { ...lane, worktree: { branch: 'fixture/' + lane.id } }])),
    } });
    post({ type: 'detailLevel', level: 2 });
  }

  // Component-map inputs are host protocol records, not parallel renderers.
  // Leave production handlers, labels, layout and limits in charge of every specimen.
  function showCatalogState(state: string): boolean {
    const begin = () => loadSample(state, [{ role: 'user', text: 'Review the sample drawing.' }], '');
    const upstream = (kind: string, detail: string, extra = {}) => post({ type: 'upstream_error', agent: 'gemini', kind, detail, ...extra });
    const retry = (extra = {}) => post({ type: 'connectionRetryState', active: true, agent: 'gemini', kind: 'upstream', detail: 'Connection timed out.', phase: 'immediate', nextAt: Date.now() + 30_000, attempt: 2, ...extra });
    if (state === 'quota-antigravity') {
      begin();
      upstream('upstream', 'Individual quota reached. Resets in 4h48m.');
      return true;
    }
    if (state.startsWith('catalog-recovery-')) {
      begin();
      switch (state.slice('catalog-recovery-'.length)) {
        case 'offline': upstream('offline', 'The device is offline.'); break;
        case 'restored':
          upstream('offline', 'The device is offline.');
          window.dispatchEvent(new Event('online'));
          break;
        case 'verify': upstream('verify', 'Account verification required.', { account: 'Example account' }); break;
        case 'capacity': upstream('upstream', 'Selected model is at capacity.'); break;
        case 'service': upstream('upstream', 'Temporary service failure.'); break;
        case 'poll': retry({ phase: 'poll', nextAt: Date.now() + 298_000, pollCount: 2 }); break;
        case 'paused': retry(); post({ type: 'connectionRetryState', active: false, reason: 'cancelled' }); break;
        case 'retrying': retry(); post({ type: 'connectionRetryState', active: false, reason: 'retrying' }); break;
        case 'missing':
        case 'located':
          post({ type: 'binary_missing', agent: 'codex', checked: ['fixture/bin/codex', 'fixture/tools/codex'] });
          if (state.endsWith('-located')) post({ type: 'binariesLocated', results: [{ agent: 'codex', path: 'fixture/tools/codex' }] });
          break;
        case 'budget': post({ type: 'apiCapHold', label: 'Review key', reason: 'midTurn', capUsd: 2, turnUsd: 2, nextKey: { label: 'Backup key', left: 3 } }); break;
        case 'provider-budget': post({ type: 'apiCapHold', capSource: 'google', label: 'Review key', capUsd: 5, turnUsd: 1 }); break;
        case 'keys-exhausted': post({ type: 'apiCapHold', label: 'Review key', capUsd: 2 }); break;
        default: return false;
      }
      return true;
    }
    if (state === 'catalog-decisions') {
      begin();
      for (const [id, status] of [['pending', ''], ['allowed', 'Allowed'], ['denied', 'Denied']]) {
        const actionId = 'atlas-approval-' + id;
        post({ type: 'approval_required', agent: 'codex', actionId, tool: 'Read', file: 'example/notes.md', description: 'Read the release notes.', canAlwaysAllow: true });
        if (status) post({ type: 'cardSettled', actionId, text: status, tone: id });
      }
      for (const [id, multiSelect] of [['one', false], ['many', true]] as const) {
        post({ type: 'question_required', agent: 'claude', actionId: 'atlas-question-' + id, questions: [{ header: 'Output', question: multiSelect ? 'Which exports do you need?' : 'Which view should lead?', multiSelect, options: [{ label: 'Drawing' }, { label: 'Assembly' }] }] });
      }
      post({ type: 'question_required', agent: 'claude', actionId: 'atlas-question-done', questions: [{ header: 'View', question: 'Which view?', options: [{ label: 'Front' }] }] });
      post({ type: 'cardSettled', actionId: 'atlas-question-done', text: 'Answered', tone: 'allowed', answers: { 'Which view?': ['Front'] } });
      return true;
    }
    if (state === 'catalog-notices') {
      begin();
      post({ type: 'detailLevel', level: 5 });
      post({ type: 'notice', kind: 'memory', sticky: true, text: 'Older entries remain in the conversation.' });
      post({ type: 'notice', text: 'Continue is scheduled for when usage resets.' });
      post({ type: 'provider_notice', kind: 'interrupted', text: 'Response interrupted.' });
      post({ type: 'provider_notice', kind: 'reconnecting', text: 'Reconnecting 2/5.' });
      post({ type: 'provider_notice', warning: true, text: 'The provider changed the requested model.' });
      post({ type: 'queueUsageWarning', id: 'atlas-queued-turn', agent: 'gemini', text: 'Usage is exhausted for this queued turn.' });
      post({ type: 'daemonStalled', pid: 1234, elapsedMs: 12000 });
      post({ type: 'contextReset', kind: 'fixture', title: 'Context reset', detail: 'This turn starts with a fresh context.' });
      post({ type: 'unrendered', agent: 'codex', kind: 'unmapped_event', signature: 'sample_event' });
      post({ type: 'notice', kind: 'subagent_error', text: 'Subagent hit its usage limit and paused.' });
      return true;
    }
    if (state === 'catalog-handoff') {
      loadSample(state, [
        { role: 'user', text: 'Inspect the part.' },
        { role: 'assistant', agent: 'claude', text: 'The first review is complete.' },
        { role: 'user', text: 'Continue the review.', contextHandoff: { from: { agent: 'claude', label: 'Claude' }, to: { agent: 'codex', label: 'Codex' } }, billingSwitch: { from: { mode: 'subscription', label: 'Subscription' }, to: { mode: 'api', label: 'Review key' } } },
        { role: 'assistant', agent: 'codex', text: 'Continuing with the existing checklist.' },
      ], '');
      post({ type: 'detailLevel', level: 5 });
      return true;
    }
    if (state === 'catalog-execution') {
      begin();
      post({ type: 'detailLevel', level: 5 });
      for (const [id, name, args, output, error] of [
        ['read', 'Read', { file: 'example/notes.md' }, 'One line of notes.', false],
        ['edit', 'Edit', { file: 'example/notes.md' }, 'Updated one line.', false],
        ['search', 'Grep', { command: 'Search for notes' }, 'notes.md:1', false],
        ['web', 'web_search', { command: 'Example documentation' }, 'One sample reference.', false],
        ['message', 'SendMessage', { command: 'Sample handoff' }, 'Delivered in the fixture.', false],
        ['worktree', 'EnterWorktree', { command: 'fixture/review' }, 'Review tree selected.', false],
        ['schedule', 'CronCreate', { command: 'Record checkpoint' }, 'Entry staged.', false],
        ['monitor', 'TaskOutput', { command: 'Review task' }, 'Sample status.', false],
        ['stop', 'TaskStop', { command: 'Review task' }, 'Stopped.', false],
        ['plan', 'EnterPlanMode', { command: 'Prepare review' }, 'Plan started.', false],
        ['other', 'CustomExample', { command: 'Sample action' }, 'Complete.', false],
        ['success', 'shell', { command: 'Check example document' }, 'All three checks passed.', false],
        ['failure', 'shell', { command: 'Check missing example' }, 'Example document not found.', true],
      ] as const) {
        const toolId = 'atlas-tool-' + id;
        post({ type: 'tool_start', name, toolId, ...args });
        post({ type: 'tool_end', toolId, output, error, durationMs: 650 });
      }
      for (const [id, file] of [
        ['iv1', 'renders/atlas-cheese.png'],
        ['iv2', 'renders/atlas-mouse.png'],
        ['iv3', 'renders/atlas-course.png'],
      ] as const) {
        const toolId = 'atlas-tool-' + id;
        post({ type: 'tool_start', name: 'view_file', toolId, command: file, file });
        post({ type: 'tool_end', toolId, output: '', error: false, durationMs: 120 });
      }
      return true;
    }
    if (state === 'catalog-prose') {
      loadSample(state, [
        { role: 'user', text: Array.from({ length: 28 }, (_, i) => (i + 1) + '. Inspect the drawing notes and record any open checks.').join('\n') },
        { role: 'assistant', agent: 'claude', text: '### Inspection notes\n\n- Retain the **reference** drawing.\n- Record the `revision` before export.\n\n| Part | Review |\n| --- | --- |\n| Cover | Open |\n| Chassis | Complete |\n\n```ts\nconst revision = 2;\n```' },
      ], '');
      return true;
    }
    if (state === 'catalog-blocks') {
      const blocks = [
        { type: 'secure', title: 'Secure transfer', note: 'Synthetic empty input; no recipient configured.' },
        { type: 'flowchart', title: 'Review route', nodes: [{ id: 'a', label: 'Inspect' }, { id: 'b', label: 'Record' }], edges: [['a', 'b']] },
        { type: 'timeline', title: 'Review sequence', unit: 'h', tracks: [{ label: 'Design', items: [{ label: 'Review', start: 1, end: 3, status: 'done' }, { label: 'Record', start: 3, end: 4, status: 'active' }] }] },
        { type: 'diff', title: 'Revision notes', items: [{ label: 'Status', before: 'Draft', after: 'Reviewed' }] },
        { type: 'checklist', title: 'Export checks', items: [{ label: 'Inspect dimensions', checked: true }, { label: 'Record result' }] },
        ...['hbar', 'line', 'area', 'donut', 'stacked'].map(variant => ({ type: 'chart', variant, title: 'Review totals', labels: ['Drawing', 'Assembly', 'Notes'], series: [{ name: 'First pass', values: [4, 3, 5] }, { name: 'Follow-up', values: [2, 1, 3] }] })),
        { type: 'chart', variant: 'waterfall', title: 'Open reviews', data: [{ label: 'Start', value: 8, kind: 'total' }, { label: 'Closed', value: -3 }, { label: 'New', value: 1 }, { label: 'Open', value: 6, kind: 'total' }] },
        { type: 'chart', variant: 'dumbbell', title: 'Review duration', data: [{ label: 'Drawing', before: 12, after: 8 }, { label: 'Notes', before: 6, after: 5 }] },
        { type: 'slider', title: 'Enclosure revision compare', before: 'renders/atlas-before.png', after: 'renders/atlas-after.png', beforeLabel: 'Before', afterLabel: 'After' },
        { type: 'sequence', title: 'Turn dispatch flow', actors: ['Webview', 'Host', 'clankerd'], messages: [['Webview', 'Host', 'sendTurn'], ['Host', 'clankerd', 'start_turn', 'async'], ['clankerd', 'Webview', 'delta', 'reply']] },
        { type: 'heatmap', title: 'Weekly suite pass rate', xLabels: ['Mon', 'Tue', 'Wed'], yLabels: ['Unit', 'Rust', 'UI'], values: [[100, 99, 100], [100, 100, 100], [94, 98, 100]], unit: '%', scale: 'positive' },
      ];
      loadSample(state, [{ role: 'user', text: 'Show the example review blocks.' }, { role: 'assistant', agent: 'claude', text: blocks.map(block => '```clanker-ui\n' + JSON.stringify(block) + '\n```').join('\n\n') }], '');
      return true;
    }
    if (state === 'catalog-expression') {
      begin();
      const sw = (window as any).ClankerStatusWords || {};
      const host = document.getElementById('transcript');
      if (host) {
        let style = document.getElementById('atlas-expression-style');
        if (!style) {
          style = document.createElement('style');
          style.id = 'atlas-expression-style';
          style.textContent = `
            .atlas-exp-panel {
              width: 416px;
              height: 194px !important;
              max-height: 194px !important;
              min-height: 0 !important;
              flex: 0 0 194px !important;
              box-sizing: border-box;
              overflow-y: auto !important;
              overflow-x: hidden;
              padding: 10px 11px;
              border-radius: 10px;
              corner-shape: squircle;
              background: var(--bg-elevated, rgba(255,255,255,0.035));
              border: 1px solid var(--border, rgba(255,255,255,0.1));
              color: var(--fg, #e6e7eb);
              font: 12px/1.35 var(--font, system-ui, -apple-system, sans-serif);
              scrollbar-width: thin;
            }
            body.vscode-light .atlas-exp-panel {
              background: rgba(255,255,255,0.88);
              border-color: rgba(15,23,42,0.12);
              color: #16181d;
            }
            .atlas-exp-head {
              display: flex;
              align-items: baseline;
              justify-content: space-between;
              gap: 8px;
              margin: 0 0 8px;
              padding-bottom: 6px;
              border-bottom: 1px solid var(--border, rgba(255,255,255,0.09));
            }
            body.vscode-light .atlas-exp-head { border-bottom-color: rgba(15,23,42,0.1); }
            .atlas-exp-head strong { font-size: 12px; font-weight: 650; }
            .atlas-exp-head span { font-size: 10.5px; opacity: 0.68; font-variant-numeric: tabular-nums; }
            .atlas-exp-sec {
              margin: 10px 0 5px;
              font-size: 10px;
              font-weight: 700;
              letter-spacing: 0.06em;
              text-transform: uppercase;
              opacity: 0.62;
            }
            .atlas-exp-sec:first-of-type { margin-top: 2px; }
            .atlas-exp-chips {
              display: flex;
              flex-wrap: wrap;
              gap: 4px;
              margin-bottom: 6px;
            }
            .atlas-exp-chip {
              display: inline-flex;
              align-items: center;
              gap: 4px;
              padding: 2px 6px;
              border-radius: 999px;
              background: rgba(255,255,255,0.055);
              border: 1px solid rgba(255,255,255,0.08);
              font-size: 11px;
              line-height: 1.25;
            }
            body.vscode-light .atlas-exp-chip {
              background: rgba(15,23,42,0.045);
              border-color: rgba(15,23,42,0.09);
            }
            .atlas-exp-list {
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              gap: 4px;
            }
            .atlas-exp-row {
              display: flex;
              align-items: center;
              gap: 6px;
              padding: 4px 7px;
              border-radius: 7px;
              corner-shape: squircle;
              background: rgba(255,255,255,0.035);
              border: 1px solid rgba(255,255,255,0.06);
              min-width: 0;
            }
            body.vscode-light .atlas-exp-row {
              background: rgba(15,23,42,0.03);
              border-color: rgba(15,23,42,0.07);
            }
            .atlas-exp-emoji {
              flex: none;
              font-size: 13.5px;
              line-height: 1;
              display: inline-flex;
              align-items: center;
              justify-content: center;
              width: 18px;
            }
            .atlas-exp-phrase {
              min-width: 0;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
              font-size: 11.2px;
            }
            .atlas-glyph-grid {
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              gap: 5px;
            }
            .atlas-glyph-cell {
              display: flex;
              align-items: center;
              gap: 8px;
              padding: 6px 8px;
              border-radius: 8px;
              corner-shape: squircle;
              background: rgba(255,255,255,0.035);
              border: 1px solid rgba(255,255,255,0.07);
              min-width: 0;
            }
            body.vscode-light .atlas-glyph-cell {
              background: rgba(15,23,42,0.035);
              border-color: rgba(15,23,42,0.08);
            }
            .atlas-glyph-meta { display: grid; min-width: 0; line-height: 1.2; }
            .atlas-glyph-name { font-size: 11.5px; font-weight: 560; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .atlas-glyph-key { font-size: 10px; opacity: 0.56; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
          `;
          document.head.append(style);
        }

        const el = (tag: string, cls = '', text = '') => {
          const node = document.createElement(tag);
          if (cls) node.className = cls;
          if (text) node.textContent = text;
          return node;
        };

        // 1. Hotel 7 — Complete Silly & Unhinged phrase-emoji review deck
        const deck = el('section', 'atlas-exp-panel');
        deck.dataset.atlasPanel = 'emote-phrase-deck';
        const sillyEntries = Object.entries((sw.SILLY_PHRASE_EMOTES || {}) as Record<string, string>);
        const unhingedEntries = Object.entries((sw.UNHINGED_PHRASE_EMOTES || {}) as Record<string, string>);
        const deckHead = el('div', 'atlas-exp-head');
        deckHead.append(
          el('strong', '', 'Expression emoji deck'),
          el('span', '', `${sillyEntries.length} Silly · ${unhingedEntries.length} Unhinged`),
        );
        deck.append(deckHead);

        const appendChips = (title: string, maps: Array<[string, Record<string, string>]>) => {
          deck.append(el('div', 'atlas-exp-sec', title));
          const wrap = el('div', 'atlas-exp-chips');
          for (const [prefix, rec] of maps) {
            for (const [k, emoji] of Object.entries(rec || {})) {
              const chip = el('span', 'atlas-exp-chip');
              chip.append(el('span', 'atlas-exp-emoji', emoji), el('span', '', prefix ? `${prefix}:${k}` : k));
              wrap.append(chip);
            }
          }
          deck.append(wrap);
        };
        const appendPhrases = (title: string, entries: Array<[string, string]>) => {
          deck.append(el('div', 'atlas-exp-sec', title));
          const list = el('div', 'atlas-exp-list');
          for (const [phrase, emoji] of entries) {
            const row = el('div', 'atlas-exp-row');
            row.title = `${emoji} ${phrase}`;
            row.append(el('span', 'atlas-exp-emoji', emoji), el('span', 'atlas-exp-phrase', phrase));
            list.append(row);
          }
          deck.append(list);
        };

        appendChips('Silly · tools & states', [['', sw.SILLY_STATE_MAP || {}], ['', sw.SILLY_TOOL_MAP || {}]]);
        appendPhrases(`Silly · phrases (${sillyEntries.length})`, sillyEntries);
        appendChips('Unhinged · tools & states', [['', sw.UNHINGED_STATE_MAP || {}], ['', sw.UNHINGED_TOOL_MAP || {}]]);
        appendPhrases(`Unhinged · phrases (${unhingedEntries.length})`, unhingedEntries);

        // 2. Hotel 8 & Hotel 9 — Baseline 12-state grids: the live <dot-matrix> signs, which every wording mode shares
        const ACTIVITY_STATES: Array<[string, string]> = [
          ['working', 'Thinking'],
          ['writing', 'Writing reply'],
          ['read', 'Reading files'],
          ['search', 'Searching'],
          ['edit', 'Editing files'],
          ['shell', 'Running command'],
          ['test', 'Running tests'],
          ['web', 'Web'],
          ['agent', 'Coordinating agents'],
          ['bridge', 'Contacting Clanker'],
          ['waiting', 'Waiting on timer'],
          ['preparing', 'Getting ready'],
        ];
        const buildGlyphBaseline = (panelId: string, title: string) => {
          const panel = el('section', 'atlas-exp-panel');
          panel.dataset.atlasPanel = panelId;
          const head = el('div', 'atlas-exp-head');
          head.append(el('strong', '', title), el('span', '', '12 states'));
          const grid = el('div', 'atlas-glyph-grid');
          for (const [key, label] of ACTIVITY_STATES) {
            const cell = el('div', 'atlas-glyph-cell');
            const sign = el('dot-matrix');
            sign.setAttribute('activity', key);
            const meta = el('div', 'atlas-glyph-meta');
            meta.append(el('span', 'atlas-glyph-name', label), el('span', 'atlas-glyph-key', key));
            cell.append(sign, meta);
            grid.append(cell);
          }
          panel.append(head, grid);
          return panel;
        };

        host.append(
          deck,
          buildGlyphBaseline('activity-glyphs-plain', 'Plain · Dot Matrix (live)'),
          buildGlyphBaseline('activity-glyphs-expressive', 'Expressive · Dot Matrix (live)'),
        );
      }
      return true;
    }
    if (state === 'catalog-dot-matrix' || state.startsWith('catalog-dot-matrix-')) {
      begin();
      const requestedPanel = state.startsWith('catalog-dot-matrix-') ? state.slice('catalog-'.length) : '';
      const host = document.getElementById('transcript');
      if (host) {
        let style = document.getElementById('atlas-dot-matrix-style');
        if (!style) {
          style = document.createElement('style');
          style.id = 'atlas-dot-matrix-style';
          style.textContent = `
            #transcript {
              position: fixed !important;
              inset: 0 !important;
              z-index: 9999 !important;
              padding: 8px !important;
              margin: 0 !important;
              background: var(--chat-bg, #111216) !important;
              overflow-y: auto !important;
            }
            .atlas-dm-panel {
              padding: 12px 13px 14px;
              margin: 0 0 12px;
              border-radius: 12px;
              corner-shape: squircle;
              background: var(--eo-surface-solid, rgba(255,255,255,0.03));
              border: 1px solid var(--border-subtle, rgba(255,255,255,0.09));
              color: var(--text-primary, #ecebe7);
              font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
            }
            .atlas-dm-head {
              display: flex;
              align-items: baseline;
              justify-content: space-between;
              gap: 8px;
              margin: 0 0 8px;
              padding-bottom: 6px;
              border-bottom: 1px solid var(--border-subtle, rgba(255,255,255,0.08));
            }
            .atlas-dm-head strong { font-size: 12.5px; font-weight: 650; }
            .atlas-dm-head span { font-size: 10.5px; opacity: 0.65; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
            .atlas-dm-grid {
              display: grid;
              grid-template-columns: repeat(2, minmax(0, 1fr));
              gap: 6px;
            }
            .atlas-dm-cell {
              display: flex;
              align-items: center;
              gap: 8px;
              padding: 6px 8px;
              border-radius: 9px;
              corner-shape: squircle;
              background: rgba(255,255,255,0.035);
              border: 1px solid rgba(255,255,255,0.075);
              min-width: 0;
            }
            body.vscode-light .atlas-dm-cell {
              background: rgba(15,23,42,0.035);
              border-color: rgba(15,23,42,0.09);
            }
            .atlas-dm-ico {
              flex: none;
              width: 26px;
              height: 26px;
              border-radius: 7px;
              corner-shape: squircle;
              background: rgba(255,255,255,0.05);
              display: grid;
              place-items: center;
              color: var(--text-primary, #ecebe7);
            }
            body.vscode-light .atlas-dm-ico { background: rgba(15,23,42,0.055); color: #181a20; }
            .atlas-dm-ico svg { display: block; width: 18px; height: 18px; overflow: visible; }
            .atlas-dm-ico dot-matrix { width: 18px; height: 18px; }
            .atlas-dm-meta { display: grid; min-width: 0; line-height: 1.22; }
            .atlas-dm-name { font-size: 11.5px; font-weight: 560; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .atlas-dm-key { font-size: 9.8px; opacity: 0.58; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
          `;
          document.head.append(style);
        }
        const el = (tag: string, cls = '', text = '') => {
          const node = document.createElement(tag);
          if (cls) node.className = cls;
          if (text) node.textContent = text;
          return node;
        };
        const catalogPath = '/dot-matrix-catalog.js';
        void import(catalogPath).then((mod: typeof import('./dot-matrix-catalog.js')) => {
          if (!document.getElementById('atlas-dm-cur-css')) {
            const curStyle = document.createElement('style');
            curStyle.id = 'atlas-dm-cur-css';
            curStyle.textContent = mod.CURRENT_FAMILY_CSS;
            document.head.append(curStyle);
          }
          const core = mod.DOT_MATRIX_GLYPHS.filter((g) => g.shipped);
          const extended = mod.DOT_MATRIX_GLYPHS.filter((g) => !g.shipped);
          const targets: Array<{ glyph: (typeof mod.DOT_MATRIX_GLYPHS)[number]; mode: 'static' | 'kinetic'; svg: SVGSVGElement }> = [];
          const buildPanel = (
            panelId: string,
            title: string,
            badge: string,
            glyphs: readonly (typeof mod.DOT_MATRIX_GLYPHS)[number][],
            mode: 'current-live' | 'current-css' | 'static' | 'kinetic',
          ) => {
            const panel = el('section', 'atlas-dm-panel');
            const head = el('div', 'atlas-dm-head');
            head.append(el('strong', '', title), el('span', '', badge));
            const grid = el('div', 'atlas-dm-grid');
            for (const g of glyphs) {
              const cell = el('div', 'atlas-dm-cell');
              const ico = el('span', `atlas-dm-ico${mode === 'current-css' ? ' dm-cur' : ''}`);
              if (mode === 'current-live') {
                const sign = el('dot-matrix');
                sign.setAttribute('activity', g.id);
                ico.append(sign);
              } else if (mode === 'current-css') {
                ico.innerHTML = mod.currentSvgMarkup(g);
              } else {
                const svg = mod.createGlyphSvg();
                ico.append(svg);
                targets.push({ glyph: g, mode, svg });
              }
              const meta = el('div', 'atlas-dm-meta');
              meta.append(
                el('span', 'atlas-dm-name', g.name),
                el('span', 'atlas-dm-key', mode === 'static' ? `${g.id} · ${g.grid}` : g.id),
              );
              cell.append(ico, meta);
              grid.append(cell);
            }
            panel.append(head, grid);
            panel.dataset.atlasPanel = panelId;
            return panel;
          };

          const specs: Array<[string, string, string, readonly (typeof mod.DOT_MATRIX_GLYPHS)[number][], 'current-live' | 'current-css' | 'static' | 'kinetic']> = [
            ['dot-matrix-current-core', 'Current · Core 13 (Live)', '13 shipped', core, 'current-live'],
            ['dot-matrix-current-extended', 'Current · Extended 31', '31 proposed', extended, 'current-css'],
            ['dot-matrix-static-core', 'Static Matrix · Core 13', 'LED grid', core, 'static'],
            ['dot-matrix-static-extended', 'Static Matrix · Extended 31', 'LED grid', extended, 'static'],
            ['dot-matrix-kinetic-core', 'Kinetic Fluid · Core 13', 'Free dots', core, 'kinetic'],
            ['dot-matrix-kinetic-extended', 'Kinetic Fluid · Extended 31', 'Free dots', extended, 'kinetic'],
          ];
          const chosen = requestedPanel ? specs.filter(([id]) => id === requestedPanel) : specs;
          for (const [id, title, badge, glyphs, mode] of chosen) {
            host.append(buildPanel(id, title, badge, glyphs, mode));
          }

          if (!targets.length) return;
          const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
          const renderAll = (t: number) => {
            for (const item of targets) {
              if (item.mode === 'static') mod.renderStaticInto(item.svg, item.glyph, t, true, reduced ? 0 : undefined);
              else mod.renderKineticInto(item.svg, item.glyph, t);
            }
          };
          renderAll(0.65);
          if (!reduced) {
            const start = performance.now();
            const minFrameMs = targets.every((x) => x.mode === 'static') ? 95 : 42;
            let lastPaint = 0;
            const step = (now: number) => {
              if (!host.isConnected) return;
              if (!document.hidden && !document.documentElement.classList.contains('atlas-moving') && now - lastPaint >= minFrameMs) {
                lastPaint = now;
                renderAll((now - start) / 1000);
              }
              requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }
        });
      }
      return true;
    }
    return false;
  }

  let bridgeHooked = false;
  function ensureBridgeInterceptor() {
    if (bridgeHooked || !win.acquireVsCodeApi) return;
    bridgeHooked = true;
    const api = win.acquireVsCodeApi();
    // The fake host returns a fresh API on each call. Share this one with main.js.
    win.acquireVsCodeApi = () => api;
    const origPost = api.postMessage.bind(api);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    api.postMessage = (m: Record<string, any>) => {
      if (!m || typeof m !== 'object') return origPost(m);
      if (answerReviewSurface(m)) return;
      if (m.type === 'ensureVendorAsset') {
        // Use the fixture's already staged assets. Never ask an installed host to download anything.
        const ready = m.asset === 'occt' ? { uri: '/real-ui/vendor/occt/occt-import-js.wasm' }
          : m.asset === 'pdfjs-extras' ? { cMapUrl: '/real-ui/vendor/pdfjs/cmaps/', standardFontDataUrl: '/real-ui/vendor/pdfjs/standard_fonts/' } : null;
        queueMicrotask(() => post({ type: 'vendorAssetReady', requestId: m.requestId, ok: Boolean(ready), ...ready }));
        return;
      }
      if (activeState === 'voice-reduced' && ['micToggle', 'micCancel'].includes(m.type)) {
        const recording = Boolean(dictationSampleTimer);
        if (dictationSampleTimer) clearInterval(dictationSampleTimer);
        dictationSampleTimer = null;
        if (m.type === 'micCancel') post({ type: 'micState', state: 'idle' });
        else if (recording) {
          post({ type: 'micState', state: 'processing' });
          dictationSampleTimer = setTimeout(() => {
            dictationSampleTimer = null;
            post({ type: 'micState', state: 'idle' });
          }, 1500);
        } else applyState('voice-reduced');
        return;
      }
      if (m.type === 'previewFile') {
        const p = String(m.path || '');
        const base = p.split(/[\\/]/).pop() || p;
        setTimeout(() => {
          if (/\.obj$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: '/assets/takt-r1-enclosure.obj', mime: 'model/obj', kind: 'cad', name: base, size: 36031 });
          else if (/\.stl$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: '/assets/takt-r1-housing-print.stl', mime: 'model/stl', kind: 'cad', name: base, size: 4605204 });
          else if (/\.(?:step|stp)$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: '/assets/takt-r1-enclosure-rev2.step', mime: 'model/step', kind: 'cad', name: base, size: 940872 });
          else if (/\.dxf$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: '/assets/takt-r1-pcb.dxf', mime: 'image/vnd.dxf', kind: 'cad', name: base, size: 2240 });
          else if (/\.wav$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: '/assets/chime-felt-piano.wav', mime: 'audio/wav', kind: 'audio', name: base, size: 60844 });
          else if (/takt-r1-concepts/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: '/assets/takt-r1-concepts.svg', mime: 'image/svg+xml', kind: 'image', name: base, size: 2940 });
          else if (/\.csv$/i.test(p)) {
            const csv = 'provider,model,latency_ms,tokens_s\nClaude,Sonnet 4.6,340,78.4\nCodex,GPT-5.4,290,92.1\nGemini,3.8 Flash,185,148.0\nCopilot,GPT-5.2,410,64.2';
            post({ type: 'filePreview', requestId: m.requestId, path: p, uri: 'data:text/csv;base64,' + btoa(csv), mime: 'text/csv', kind: 'table', name: base, size: csv.length, text: csv, truncated: false });
          } else if (/\.pdf$/i.test(p)) {
            post({ type: 'filePreview', requestId: m.requestId, path: p, error: 'PDF badge only in Atlas' });
          } else if (/atlas-(cheese|mouse|course|before|after)\.png$/i.test(p)) {
            const tag = (p.match(/atlas-(cheese|mouse|course|before|after)/i)?.[1] || 'cheese').toLowerCase();
            const wide = tag === 'course' || tag === 'before' || tag === 'after';
            const c = document.createElement('canvas'); c.width = wide ? 360 : 200; c.height = 200;
            const g = c.getContext('2d');
            if (g) {
              if (tag === 'cheese') {
                g.fillStyle = '#1e2026'; g.fillRect(0, 0, 200, 200);
                g.fillStyle = '#f5a623'; g.beginPath(); g.arc(100, 100, 62, 0, Math.PI * 2); g.fill();
                g.fillStyle = '#d47a0a'; g.beginPath(); g.arc(82, 82, 12, 0, Math.PI * 2); g.arc(120, 104, 15, 0, Math.PI * 2); g.fill();
              } else if (tag === 'mouse') {
                g.fillStyle = '#9fb0b7'; g.fillRect(0, 0, 200, 200);
                g.fillStyle = '#d4d2d5'; g.beginPath(); g.arc(62, 72, 32, 0, Math.PI * 2); g.arc(138, 72, 32, 0, Math.PI * 2); g.arc(100, 114, 46, 0, Math.PI * 2); g.fill();
                g.fillStyle = '#ea8aa6'; g.beginPath(); g.arc(100, 126, 8, 0, Math.PI * 2); g.fill();
              } else if (tag === 'course') {
                g.fillStyle = '#b4d0d6'; g.fillRect(0, 0, 360, 200);
                g.fillStyle = '#d9c6a3'; g.beginPath(); g.moveTo(80, 70); g.lineTo(280, 70); g.lineTo(360, 200); g.lineTo(0, 200); g.fill();
                g.fillStyle = '#59c3aa'; g.fillRect(96, 110, 120, 22); g.fillRect(156, 84, 100, 18);
              } else {
                g.fillStyle = tag === 'before' ? '#242938' : '#162432'; g.fillRect(0, 0, 360, 200);
                g.fillStyle = tag === 'before' ? '#6b7280' : '#0a84ff'; g.fillRect(42, 48, 276, 104);
                g.fillStyle = '#fff'; g.font = 'bold 20px sans-serif'; g.fillText(tag === 'before' ? 'Rev 1 · Before' : 'Rev 2 · After', 102, 108);
              }
            }
            post({ type: 'filePreview', requestId: m.requestId, path: p, uri: c.toDataURL('image/png'), mime: 'image/png', kind: 'image', name: base, size: 18400 });
          } else {
            const c = document.createElement('canvas'); c.width = 360; c.height = 180;
            const g = c.getContext('2d');
            if (g) { g.fillStyle = '#182030'; g.fillRect(0, 0, 360, 180); g.fillStyle = '#ff5a1f'; g.fillRect(22, 22, 130, 50); g.fillStyle = '#fff'; g.font = 'bold 16px sans-serif'; g.fillText(base, 34, 52); }
            post({ type: 'filePreview', requestId: m.requestId, path: p, uri: c.toDataURL('image/png'), mime: 'image/png', kind: 'image', name: base, size: 24200 });
          }
        }, 12);
        return;
      }
      if (m.type === 'saveMarkup' && m.data) {
        const base = (String(m.path || 'view').split(/[\\/]/).pop() ?? 'view').replace(/\.[^.]+$/, '');
        post({
          type: 'attachmentSaved',
          attachment: {
            path: `/atlas/tmp/${base}-cad-edited.png`,
            name: `${base}-cad-edited.png`,
            mime: 'image/png',
            uri: m.data,
            size: Math.round(m.data.length * 0.75),
            dims: m.markup?.width && m.markup?.height ? `${m.markup.width}×${m.markup.height}` : '1280×800',
            markup: m.markup || { version: 1, items: [] },
          },
        });
        return;
      }
      if (m.type === 'testAcpAgent') {
        const id = String(m.id || 'acp');
        setTimeout(() => {
          post({
            type: 'acpProbeResult',
            id,
            ok: true,
            commandFound: true,
            agentInfo: { name: id, version: '1.0.0' },
            latencyMs: 36,
          });
        }, 120);
        return;
      }
      if (m.type === 'send' && m.text) {
        queueMicrotask(() => {
          const demo = activeState === 'auth-hold' && m.chatId === expiredGemini.chatId;
          const model = demo && (win.MODEL_CATALOG || []).find((option: AtlasModelCatalogEntry) => option.id === m.modelId && option.agent !== 'auto');
          const next = model ? { agent: model.agent, label: model.label } : { agent: 'claude', label: 'Claude Sonnet 5.5 High' };
          const contextHandoff = demo && authHoldVisible && next.agent !== 'gemini'
            ? { from: { agent: 'gemini', label: 'Gemini / Antigravity' }, to: next } : undefined;
          if (demo && authHoldVisible) {
            authHoldVisible = false;
            post({ type: 'authHold', chatId: expiredGemini.chatId, cleared: true });
          }
          post({ type: 'userMessage', text: m.text, clientTurnId: m.clientTurnId, at: new Date().toISOString(), contextHandoff });
          if (demo) {
            post({ type: 'routing', agentId: next.agent, modelLabel: next.label });
            post({ type: 'delta', model: next.agent, text: 'The new message started and the previous sign-in warning cleared.' });
          }
          post({ type: 'turn_complete' });
        });
        return;
      }
      if (activeState === 'auth-hold' && (m.type === 'authAction' || m.type === 'authRecheck')) {
        post({ ...expiredGemini, error: 'Sign-in is simulated in this preview. Send the draft to dismiss the warning.' });
        return;
      }
      if (m.type === 'requestFleet') {
        queueMicrotask(sendFleet);
        return;
      }
      if (m.type === 'findInChat' && m.chatId === 'atlas-find') {
        // The sample has no unloaded history. The real webview counts all loaded hits.
        queueMicrotask(() => post({ type: 'findResults', chatId: m.chatId, requestId: m.requestId, turns: [] }));
        return;
      }
      if (m.type === 'repairClanker' || m.type === 'resetClanker') {
        // Atlas has no storage to repair: answer like the host would, with a plausible result.
        const reset = m.type === 'resetClanker';
        setTimeout(() => post(reset
          ? { type: 'repairResult', action: 'reset', ok: true, fixed: ['reset 38 settings and the saved layout'], errors: [], backup: 'clanker-settings.backup-2026-12-01.json' }
          : { type: 'repairResult', action: 'repair', ok: true, fixed: ['removed 2 leftover temp files', 'set aside scheduler-queue.json, which no longer parsed'], errors: [] }), 450);
        return;
      }
      if (settingsDemo() && (m.type === 'requestCliConnections' || m.type === 'checkCliConnections')) {
        queueMicrotask(sendConnections);
        return;
      }
      if (settingsDemo() && m.agent === 'gemini') {
        if (m.type === 'connectCli' || m.type === 'fixCli') {
          geminiConnection = { ...demoSignedOut, login: { stage: 'waiting' } };
          sendConnections();
          post({ type: 'loginWaiting' });
          return;
        }
        if (m.type === 'cancelLogin') {
          geminiConnection = demoSignedOut;
          sendConnections();
          return;
        }
        if (m.type === 'submitLoginCode') {
          if (geminiConnection.login?.stage !== 'waiting') return;
          const valid = m.code === demoCode;
          const verifying = { ...demoSignedOut, login: { stage: 'verifying' } };
          geminiConnection = verifying;
          sendConnections();
          setTimeout(() => {
            if (geminiConnection !== verifying) return;
            geminiConnection = valid ? connected
              : { ...demoSignedOut, login: { stage: 'failed', error: `Use ${demoCode} to try sign-in in the Atlas.` } };
            if (!settingsDemo()) return;
            sendConnections();
            if (valid) post({ type: 'toast', text: 'Antigravity connected in this Atlas demo.' });
          }, 300);
          return;
        }
      }
      if (m.type === 'secureRecipientsList' || m.type === 'listSecureRecipients') {
        queueMicrotask(() => post({
          type: 'secureRecipientsList',
          recipients: [],
        }));
        return;
      }
      if (m.type === 'secretDropList' || m.type === 'listSecretDrop' || m.type === 'requestSecretDropState') {
        queueMicrotask(() => post({
          type: 'secretDropState',
          secrets: [],
          audit: [],
        }));
        return;
      }
      if (m.type === 'requestAcpAgents') {
        queueMicrotask(() => post({ type: 'acpAgents', agents: buildAtlasAcpAgents(), presets: win.ACP_PRESETS || [] }));
        return;
      }
      if (m.type === 'pickAttachments') {
        post({
          type: 'attachmentSaved',
          chatId: m.chatId,
          attachment: {
            path: 'cad/takt-r1-enclosure.obj',
            name: 'takt-r1-enclosure.obj',
            mime: 'model/obj',
            uri: '/assets/takt-r1-enclosure.obj',
            size: 4120,
            kind: 'cad',
          },
        });
        return;
      }
      if (m.type === 'requestSkills' || m.type === 'getSkills' || m.type === 'listSkills') {
        post(ATLAS_SKILLS_PAYLOAD);
        return;
      }
      if (m.type === 'requestKnowledge') {
        queueMicrotask(sendKnowledgeSample);
        return;
      }
      if (m.type === 'remoteNodeAction') {
        if (m.action === 'personal' && typeof m.on === 'boolean') remotePersonalOn = m.on;
        queueMicrotask(sendRemoteComputersSample);
        return;
      }
      if (m.type === 'placeMenu') {
        queueMicrotask(() => sendRemotePlacePopover(false));
        return;
      }
      if (m.type === 'setPlace') {
        remoteActiveNodeId = typeof m.nodeId === 'string' && m.nodeId && !m.nodeId.startsWith('open:') ? m.nodeId : null;
        queueMicrotask(sendRemotePlaceState);
        return;
      }
      if (m.type === 'placeAction') {
        if (m.action === 'settings') {
          post({ type: 'openSettings', tab: 'remote' });
          queueMicrotask(sendRemoteComputersSample);
        }
        return;
      }
      if (m.type === 'chatShare') {
        const rid = m.requestId;
        const bundle = ATLAS_SHARE_BUNDLE;
        if (m.action === 'list') {
          queueMicrotask(() => post({ type: 'chatShare', state: 'select', requestId: rid, id: 'atlas-share', turns: [
            { id: 0, label: 'Can you check the launch checklist?' },
            { id: 2, label: 'Prepare the release notes for [email].' },
          ] }));
        } else if (m.action === 'review') {
          queueMicrotask(() => post({ type: 'chatShare', state: 'review', requestId: rid, bundle, token: 'example' }));
        } else if (m.action === 'copy' || m.action === 'save') {
          queueMicrotask(() => post({ type: 'chatShare', state: m.action === 'copy' ? 'copied' : 'saved', requestId: rid }));
        } else if (m.action === 'import') {
          queueMicrotask(() => post({ type: 'chatShare', state: 'imported', requestId: rid, bundle, token: 'example' }));
        } else if (m.action === 'fork') {
          queueMicrotask(() => post({ type: 'chatShare', state: 'forked', requestId: rid }));
        }
        return;
      }
      return origPost(m);
    };
  }

  let remotePersonalOn = true;
  let remoteActiveNodeId: string | null = 'n1';
  const atlasRemoteNodes = () => [
    {
      id: 'n1', label: 'Home server', host: 'home-server', port: null, identityFile: '', platform: 'linux-x64',
      busy: '', checkedAt: 1, state: 'online', problem: null, version: '0.5.7', update: true,
      personal: { on: remotePersonalOn, busy: false, error: '', there: 214, kept: ['.codex/AGENTS.md', '.claude/skills/plot/SKILL.md'] },
      tools: [
        { agent: 'claude', version: '2.1.358', signedIn: true },
        { agent: 'codex', version: '0.180.0', signedIn: false },
        { agent: 'gemini', version: '1.6.4' },
      ],
    },
    {
      id: 'n2', label: 'Office PC', host: 'me@office-pc', port: 2222, identityFile: '~/.ssh/id_ed25519', platform: 'win32-x64',
      busy: '', checkedAt: 0, state: 'offline', version: '', update: false, tools: null,
      problem: { code: 'NODE_HOST_KEY', text: 'This computer has never connected to me@office-pc. Run "ssh me@office-pc" once in a terminal, check the fingerprint and confirm it.' },
    },
  ];
  function sendRemoteComputersSample() {
    post({ type: 'remoteNodes', available: true, loaded: true, error: '', sshHosts: ['home-server', 'office-pc'], nodes: atlasRemoteNodes() });
  }
  function atlasCurrentPlace() {
    if (!remoteActiveNodeId) return null;
    if (remoteActiveNodeId === 'cloud') {
      return { nodeId: 'cloud', label: 'Cloud', cloud: true, state: 'online', problem: '', code: true, running: false, branch: 'clanker/chat', result: null, applied: null, suggestions: [], notices: [{ provider: 'claude', strong: 'Claude is working in its cloud.', text: '', working: true, actions: [{ action: 'cloudLook', label: 'Check now' }] }] };
    }
    const files = [{ path: 'src/header.ts', status: 'modified', added: 18, removed: 4 }, { path: 'src/nav.ts', status: 'added', added: 40, removed: 0 }];
    return { nodeId: 'n1', label: 'Home server', platform: 'linux-x64', state: 'online', problem: '', code: true, running: false, branch: 'clanker/chat', result: { commit: 'a'.repeat(40), count: 2, files, applied: false }, applied: null, suggestions: [] };
  }
  function sendRemotePlaceState() {
    post({ type: 'chatPlace', chatId: 'atlas-remote-place', place: atlasCurrentPlace(), others: 2, cloud: true });
  }
  function sendRemotePlacePopover(refresh = false) {
    const nodes = atlasRemoteNodes().map((node) => ({ id: node.id, label: node.label, host: node.host, platform: node.platform, state: node.state, busy: '', problem: node.problem?.text || '', code: node.problem?.code || '' }));
    post({
      type: 'placePopover', refresh, chatId: 'atlas-remote-place', current: atlasCurrentPlace(), available: true, error: '', busy: false,
      nodes, elsewhere: [{ id: 'open:n1', label: '2 more chats on Home server…', host: 'Choose one to open here', state: '', busy: '', problem: '', nodeId: 'n1', count: 2 }],
      cloud: { id: 'cloud', label: 'Cloud', state: '', busy: '', problem: '', off: false, host: 'Runs with the lid closed' },
      clouds: ['claude', 'codex', 'gemini', 'copilot'],
    });
  }

  function loadSample(id: string, messages: unknown[], draft = '') {
    post({ type: 'chatLoaded', running: null, chat: {
      id: `atlas-${id}`, modelId: 'claude-sonnet-5-5-high', messages, draft,
      turnQueue: { paused: false, turns: [] },
    } });
  }

  function showLatestSteps() {
    post({ type: 'detailLevel', level: 2 });
    post({ type: 'thought', text: 'First I’ll establish the retry timing from the simulation.' });
    const updateSteps = (toolId: string, command: string, output: string) => {
      post({ type: 'tool_start', name: 'update_steps', toolId, command });
      post({ type: 'tool_end', toolId, output });
    };
    updateSteps('atlas-plan-initial', 'Verify retry timing (1/3)', '✓ Read the retry policy\n▶ Simulate a throttled API\n○ Check the 45-second case');
    updateSteps('atlas-plan-latest', 'Verify retry timing (2/3)', '✓ Read the retry policy\n✓ Simulate a throttled API\n▶ Check the 45-second case');
    post({ type: 'thought', text: 'The simulation stayed below the cap. I’m checking the 45-second case against the retry header.' });
  }

  function closeOverlays() {
    document.querySelectorAll<HTMLElement>('.fs-modal:not([hidden]) .fs-modal-close, #settingsClose, #historyClose, #loopsClose, #agentsClose').forEach((btn) => {
      try { btn.click(); } catch {}
    });
    document.querySelectorAll<HTMLElement>('.fs-modal').forEach((el) => { el.hidden = true; });
    const modelMenu = document.getElementById('modelMenu');
    if (modelMenu) { modelMenu.classList.remove('is-open'); modelMenu.removeAttribute('hidden'); }
    const plusMenu = document.getElementById('plusMenu');
    if (plusMenu) { plusMenu.classList.remove('is-open'); plusMenu.removeAttribute('hidden'); }
    document.querySelector<HTMLElement>('.chat-find:not([hidden]) [data-find="close"]')?.click();
  }

  const ATLAS_SHARE_BUNDLE = {
    format: 'clanker-share', version: 1, title: 'Release notes',
    turns: [[
      { role: 'user', text: 'Prepare the release notes for [email].' },
      { role: 'assistant', text: 'The release notes are ready. Contact details are abbreviated in the sample.' },
      { role: 'tool', label: 'Search', text: 'Release contact: [email]' },
    ]],
  };

  function sendKnowledgeSample() {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60000).toISOString();
    post({
      type: 'knowledge', syncMinutes: 30, root: '/example/knowledge', currentProjectId: 'p1',
      projects: [{ id: 'p1', name: 'Clanker Controller' }, { id: 'p2', name: 'Design System' }, { id: 'p3', name: 'Website' }],
      sources: [
        { id: 's1', host: 'git.example.invalid', owner: 'example-team', repo: 'ai-context', branch: '', resolvedBranch: 'main', scope: 'all', projects: [], status: 'ready', message: '', lastSync: minutesAgo(5), commit: 'a1b2c3d', subject: 'Add API spec v3', sizeBytes: 182 * 1024 ** 2, sizeApproximate: false, usesLfs: true, lfsMissing: false, syncing: false, deferred: false, dir: '/example/knowledge/git.example.invalid/team/ai-context@default', skillsTrust: 'trusted' },
        { id: 's2', host: 'enterprise.example.invalid', owner: 'platform', repo: 'engineering-specs', branch: 'release', resolvedBranch: '', scope: 'projects', projects: ['p1', 'p2'], status: 'auth', message: 'Example repository is not connected.', lastSync: null, commit: '', subject: '', sizeBytes: null, syncing: false, deferred: false, dir: '' },
        { id: 's3', host: 'git.example.invalid', owner: 'example-team', repo: 'design-system-docs', branch: '', resolvedBranch: 'main', scope: 'projects', projects: ['p3'], status: 'offline', message: 'Offline. Using the last downloaded copy.', lastSync: minutesAgo(190), commit: '9f8e7d6', subject: 'Tokens', sizeBytes: 12.4 * 1024 ** 2, lfsMissing: true, syncing: false, deferred: false, dir: '' },
        { id: 's4', host: 'git.example.invalid', owner: 'example-team', repo: 'agent-skills', skillsTrust: 'changed', branch: '', resolvedBranch: 'main', scope: 'all', projects: [], status: 'local-changes', message: '2 local changes. Updates wait until they are pushed or discarded.', lastSync: minutesAgo(60 * 26), commit: '4c5d6e7', sizeBytes: 3.1 * 1024 ** 2, syncing: false, deferred: false, dir: '' },
      ],
    });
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

  function applyState(stateName: string) {
    if (dictationSampleTimer) clearInterval(dictationSampleTimer);
    dictationSampleTimer = null;
    activeState = stateName || 'active';
    closeOverlays();

    if (showCatalogState(activeState)) return;

    const detail = /^detail-([1-5])$/.exec(activeState);
    if (detail) {
      showLatestSteps();
      post({ type: 'detailLevel', level: Number(detail[1]) });
      return;
    }
    if (activeState === 'queue') {
      post({ type: 'chatLoaded', running: { agentId: 'claude', modelLabel: 'Claude Sonnet 5.5', startedAt: Date.now() - 75_000 }, chat: {
        id: 'atlas-queue', modelId: 'claude-sonnet-5-5-high', draft: 'Ask for the final checklist after these.',
        messages: [{ role: 'user', text: 'Review the sample release notes.' }, { role: 'assistant', agent: 'claude', modelLabel: 'Claude Sonnet 5.5', text: 'The copy is ready. I’m checking the narrow layout.', inProgress: true }],
        turnQueue: { paused: true, turns: [
          { id: 'atlas-queue-1', text: 'Check the light palette at narrow width.', modelId: 'claude-sonnet-5-5-high', attachments: [], files: [] },
          { id: 'atlas-queue-2', text: 'Summarize the visual changes for review.', modelId: 'claude-sonnet-5-5-high', attachments: [], files: [] },
          { id: 'atlas-queue-3', text: 'Check keyboard focus on the new cards.', modelId: 'claude-sonnet-5-5-high', attachments: [], files: [] },
        ] },
      } });
      return;
    }
    if (activeState === 'retry') {
      loadSample('retry', [{ role: 'user', text: 'Reopen the completed design notes.' }], '');
      post({ type: 'connectionRetryState', chatId: 'atlas-retry', active: true, agent: 'gemini', kind: 'upstream', detail: 'The connection timed out (illustrative fixture).', phase: 'immediate', nextAt: Date.now() + 30_000, attempt: 2 });
      return;
    }
    if (activeState === 'genui') { showIntelligentUiSample(); return; }
    if (activeState === 'routine') { showRoutineSample(); return; }
    if (activeState === 'apps') { post({ type: 'atlasComposer', feature: 'extensions' }); return; }
    if ((activeState === 'people' || activeState === 'catalog-people')) {
      const contacts = reviewContacts(Date.now());
      post({ type: 'peopleChanged', summary: { contacts, unread: 2 } });
      requestAnimationFrame(() => document.querySelector<HTMLElement>('#peopleDock [data-contact="' + REVIEW_PEOPLE + '"]')?.click());
      return;
    }

    if (activeState === 'active') {
      showLatestSteps();
      return;
    }

    if (activeState === 'running') {
      const turnStartedAt = Date.now() - (5 * 60 + 43) * 1000;
      const cmdStartedAt = Date.now() - 18 * 1000;
      post({
        type: 'chatLoaded',
        running: { agentId: 'gemini', modelLabel: 'Gemini 4 Neon High', startedAt: turnStartedAt },
        chat: {
          id: 'atlas-running', modelId: 'gemini-4-neon-high',
          messages: [
            { role: 'user', text: 'Render two live 4:5 Blender 5.0.1 editorial test shots and run the AI pass.' },
            { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', inProgress: true, text: 'Upgraded the studio lighting and CMF presets. Rendering two live 4:5 Blender 5.0.1 editorial shots now.' },
          ],
          turnQueue: { paused: false, turns: [] },
        },
      });
      post({ type: 'detailLevel', level: 3 });
      post({ type: 'tool_start', name: 'shell', toolId: 'atlas-cmd', command: 'blender -b scene.blend --python scripts/render_editorial.py -- --aspect 4:5', startedAt: cmdStartedAt });
      return;
    }

    if (activeState === 'share') {
      post({ type: 'chatShare', state: 'select', id: 'atlas-share', turns: [
        { id: 0, label: 'Can you check the launch checklist?' },
        { id: 2, label: 'Prepare the release notes for [email].' },
      ] });
      post({ type: 'chatShare', state: 'review', bundle: ATLAS_SHARE_BUNDLE, token: 'example' });
      return;
    }

    if (activeState === 'auth-hold') {
      loadSample('auth-hold', [
        { role: 'user', text: 'Check how the app handles sign-in.' },
        { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini / Antigravity', text: 'Gemini error: authentication failed or timed out' },
      ], 'Continue with Claude.');
      authHoldVisible = true;
      post({ type: 'detailLevel', level: 4 });
      post(expiredGemini);
      return;
    }

    if (activeState === 'empty') {
      post({
        type: 'chatLoaded',
        running: null,
        chat: { id: 'new-empty', modelId: 'claude-sonnet-5-5-high', messages: [], turnQueue: { paused: false, turns: [] } },
      });
      return;
    }

    if (activeState === 'composer') {
      const excerpt = 'Keep the retry cap at 30 seconds.';
      const quote = (turn: number, body: string) => `> [Claude Sonnet 5.5](#reply-${turn}-1)\n> ${excerpt}\n\n${body}`;
      loadSample('composer', [
        { role: 'user', text: 'What did the first backoff review recommend?' },
        { role: 'assistant', agent: 'claude', text: `The first review covered the worker in production. ${excerpt}` },
        { role: 'user', text: 'What about the replay tool?' },
        { role: 'assistant', agent: 'claude', text: `The replay tool uses the same policy. ${excerpt}` },
        { role: 'user', text: quote(0, 'Does the worker need a test for the 45-second case?') },
        { role: 'assistant', agent: 'claude', text: 'Yes. Give the API a 45-second retry hint and assert the worker waits 30 seconds.' },
      ], quote(1, 'Apply that to the replay tool as well.'));
      post({ type: 'composerLayout', layout: {
        pins: ['model', 'place', 'skill:ship-check'], pinsRight: ['schedule', 'mic'],
      } });
      const canvas = document.createElement('canvas');
      canvas.width = 240; canvas.height = 140;
      const g = canvas.getContext('2d');
      if (g) {
        g.fillStyle = '#1d2432'; g.fillRect(0, 0, 240, 140);
        g.fillStyle = '#3b82f6'; g.fillRect(20, 20, 110, 44);
        g.strokeStyle = '#ff3b30'; g.lineWidth = 4; g.strokeRect(16, 16, 118, 52);
      }
      post({
        type: 'attachmentSaved',
        attachment: { path: '/tmp/hero-card-edited.png', name: 'hero-card-edited.png', mime: 'image/png', uri: canvas.toDataURL('image/png'), size: 18400, dims: '1280 × 720', markup: { version: 1, width: 1280, height: 720, items: [{ kind: 'pen', color: '#ff3b30', size: 8, points: [[40, 40], [200, 120]] }] } },
      });
      return;
    }

    if (['media', 'catalog-image', 'catalog-video'].includes(activeState)) {
      // Synthesize a valid tiny WAV tone + CSV table + PDF stub + SVG preview so inline media players hydrate live in Atlas!
      // A 2 s, 8 fps synthetic WebM so the native video card shows its real player and timeline.
      const videoBytes = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAV2EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggVg7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECfQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAdzWUDgkLCBoLqBWpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMi4wMDAwMDAwMDAAH0O2dUPy54EAo0IlgQAAgPAUAJ0BKqAAWgAARwiFhYiFhIgCAhvfjviiu7RQabZ/gDXZr6b+iP8l/ECeB/m/4u/irpM8Yz/IDxAfxA5Wb8gNcD/bvyA9lb8g/JL+gegD6DX9+/NrjAf1mu4qIBZXqYGLPnAVdgGtst3vkGcyUCNShz0qJQk9wAwTp6XuHhhkswR0mNTuv2xph+5FZXUd5+YJigVZJoFsD76uY2xWAPbOQUcXwcyyx23gGvpzUyZgAP7/S62s7F4D13A9tG813ejN/4c/J372Sv39pbNgvJANoNBhGv8NGaNQPCmYcqoc/wfBWcKslzENbf/KtaFX/Kv/rJf//cFAf34fCH/0sP+EG//RAZbIMy99o/9vx54P+cx98kqt/DHYGTYBOzcPucc8/7q+cpf4C6YkaUo/Z4ICIc//85gCdT5p2B+cjxhidBPhT4ObLz0V/06zLKhuFI/1f/LivhCpWx3j4rJTIu6uRg9bHzTwullCD9mNbcE7/VMVoy+rCA4benypN/zxiaCuiw6fQe9fcKH0qH/3vYpKPcyVob0csiEVbhWcbylizhFt5VMibgH0goUe8/RmLcDLwf9jpr79uCEaJv1wUNbv7D5+PXsnJ/4ZrtRimUPS8K37E10gKorCnvL+Y5nJiq5we7zD97mD/G+Y+M++R4yD3k3ivgihafq29OImgYTVGyKAWmnGg7IG9KJYmsPJTDhq9y87rLPJnJS1khOj0gYAo5iBAH0AEQIABhDEABgAGFgv9AAIgIEAAACjmIEA+gARAgAGEMQAGAAYWC/0AAiAgQAAAKOYgQF3ABECAAYQxAAYABhYL/QACICBAAAAo5iBAfQAEQIABhDEABgAGFgv9AAIgIEAAACjmIECcQARAgAGEMQAGAAYWC/0AAiAgQAAAKOYgQLuABECAAYQxAAYABhYL/QACICBAAAAo9mBA2sAEQQABhAQFGCDAyP4Dv5BeqCFssgMaiHsbH3DlArYLmQ6WKBd8dmar4UrT1MtFD4qvCx27KNLhIq1mXkSsWchxeDL4CjCtTVRsOqCOG/ocZox2frwAKOYgQPoABECAAYQxAAYABhYL/QACICBAAAAo5iBBGUAEQIABhDEABgAGFgv9AAIgIEAAACjmIEE4gARAgAGEMQAGAAYWC/0AAiAgQAAAKOYgQVfABECAAYQxAAYABhYL/QACICBAAAAo5iBBdwAEQIABhDEABgAGFgv9AAIgIEAAACjmIEGWQARAgAGEMQAGAAYWC/0AAiAgQAAAKOYgQbWABECAAYQxAAYABhYL/QACICBAAAAo5iBB1MAEQIABhDEABgAGFgv9AAIgIEAAAAcU7trkbuPs4EAt4r3gQHxggFo8IED';
      const makeWav = () => {
        const sr = 8000, n = 16000, ds = n * 2, b = new Uint8Array(44 + ds), v = new DataView(b.buffer);
        const w = (o: number, s: string) => [...s].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
        w(0, 'RIFF'); v.setUint32(4, 36 + ds, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
        v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true);
        v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, ds, true);
        for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i * 0.35) * 4500), true);
        let bin = ''; for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
        return 'data:audio/wav;base64,' + btoa(bin);
      };
      const csvText = 'provider,model,latency_ms,tokens_s\nClaude,Sonnet 4.6,340,78.4\nCodex,GPT-5.4,290,92.1\nGemini,3.8 Flash,185,148.0\nCopilot,GPT-5.2,410,64.2';
      const mdText = '# Release notes\n\nThe **Auto router** now compares only the benchmarks that matter.\n\n- Faster picks\n- Cheaper picks\n\n| Model | Score |\n| --- | --- |\n| Sonnet | 91 |\n| Flash | 84 |\n\n```js\nrouter.pick(task);\n```\n';
      const origAcquire = win.acquireVsCodeApi;
      if (origAcquire) {
        const api = origAcquire();
        const origPost = api.postMessage.bind(api);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        api.postMessage = (m: Record<string, any>) => {
          if (m?.type === 'previewFile') {
            const p = String(m.path || '');
            setTimeout(() => {
              if (/\.wav$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: makeWav(), mime: 'audio/wav', kind: 'audio', name: 'voiceover-intro.wav', size: 32044 });
              else if (/\.webm$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: 'data:video/webm;base64,' + videoBytes, mime: 'video/webm', kind: 'video', name: 'interface-demo.webm', size: 1446, fps: 8 });
              else if (/\.csv$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: 'data:text/csv;base64,' + btoa(csvText), mime: 'text/csv', kind: 'table', name: 'benchmarks.csv', size: csvText.length, text: csvText, truncated: false });
              else if (/\.pdf$/i.test(p)) {
                const uri = reviewPdf();
                post({ type: 'filePreview', requestId: m.requestId, path: p, uri, mime: 'application/pdf', kind: 'pdf', name: 'release-brief.pdf', size: atob(uri.split(',')[1]).length });
              }
              else {
                const c = document.createElement('canvas'); c.width = 320; c.height = 170;
                const g = c.getContext('2d');
                if (g) { g.fillStyle = '#182030'; g.fillRect(0, 0, 320, 170); g.fillStyle = '#ff5a1f'; g.fillRect(22, 22, 130, 50); g.fillStyle = '#fff'; g.font = 'bold 16px sans-serif'; g.fillText('After Preview', 34, 52); }
                post({ type: 'filePreview', requestId: m.requestId, path: p, uri: c.toDataURL('image/png'), mime: 'image/png', kind: 'image', name: p.split('/').pop(), size: 24200 });
              }
            }, 20);
            return;
          }
          return origPost(m);
        };
      }
      // The catalog states isolate one card each, so the specimen crops a single native image or video card.
      if (activeState !== 'media') {
        const image = activeState === 'catalog-image';
        post({ type: 'chatLoaded', running: null, chat: {
          id: 'atlas-' + activeState,
          modelId: 'gemini-3.8-flash-high',
          messages: [
            { role: 'user', text: image ? 'Show the mockup in the chat.' : 'Show the interface demo in the chat.' },
            { role: 'assistant', agent: 'gemini', text: image ? 'Here is the mockup.\n\n![After Preview](out/after-preview.png)' : 'Here is the clip.\n\n[Interface demo](out/interface-demo.webm)' },
          ],
          turnQueue: { paused: false, turns: [] },
        } });
        return;
      }
      post({
        type: 'chatLoaded',
        running: null,
        chat: {
          id: 'atlas-media',
          modelId: 'gemini-3.8-flash-high',
          messages: [
            { role: 'user', text: '> Use a floating Liquid Glass pill with translucent backdrop blur\n\nExport the mockup, a short video, the voiceover, the benchmark table, and the brief PDF. Notes are in the attached file.', files: [{ name: 'release-notes.md', path: 'release-notes.md', size: mdText.length, uri: 'data:text/markdown;base64,' + btoa(mdText) }] },
            {
              role: 'assistant',
              agent: 'gemini',
              text: [
                'The mockup, video, audio, data, and brief are ready:',
                '',
                '![After Preview](out/after-preview.png)',
                '',
                '- Video: [interface-demo.webm](out/interface-demo.webm)',
                '- Voiceover: [voiceover-intro.wav](out/voiceover-intro.wav)',
                '- Summary PDF: [release-brief.pdf](out/release-brief.pdf)',
                '- Benchmark data: [benchmarks.csv](out/benchmarks.csv)',
              ].join('\n'),
            },
          ],
          turnQueue: { paused: false, turns: [] },
        },
      });
      return;
    }

    if (activeState === 'radio' || activeState === 'consultant') {
      ensureBridgeInterceptor();
      post(ATLAS_SKILLS_PAYLOAD);
      fetch(`/scenarios/${activeState}.json`).then((r) => r.json()).then((scene) => {
        const messages = [];
        for (const t of scene.turns || []) {
          const prefix = [t.userQuote ? `> ${t.userQuote}` : '', t.userChips?.length ? `> Attached: ${t.userChips.join(', ')}` : ''].filter(Boolean).join('\n');
          messages.push({ role: 'user', text: prefix ? `${prefix}\n\n${t.user}` : t.user });
          const body = [t.text];
          const mediaList = Array.isArray(t.media) ? t.media : (t.media ? [t.media] : []);
          for (const media of mediaList) {
            if (media.kind === 'figma') {
              body.push(`\n![${media.caption || media.file}](${media.file})`);
            } else if (media.kind === 'cad') {
              body.push(`\n- Interactive CAD: [${media.file.split('/').pop()}](${media.file})`);
            } else if (media.kind === 'audio') {
              body.push(`\n- Audio: [${media.file.split('/').pop()}](${media.file})`);
            } else if (media.kind === 'diff') {
              body.push(`\n\`\`\`diff\n- ${media.removed}\n+ ${media.added}\n\`\`\``);
            }
          }
          if (Array.isArray(t.table) && t.table.length) {
            body.push('\n| Item | Detail | Status |\n|---|---|---|\n' + t.table.map(([a, b, c]: [string, string, string]) => `| \`${a}\` | ${b} | ${c} |`).join('\n'));
          }
          messages.push({ role: 'assistant', agent: t.agent, modelLabel: t.model, text: body.join('\n') });
        }
        post({
          type: 'chatLoaded',
          running: null,
          chat: { id: `atlas-${activeState}`, modelId: 'claude-sonnet-5-5-high', messages, turnQueue: { paused: false, turns: [] } },
        });
        setTimeout(() => {
          const tr = document.getElementById('transcript');
          if (tr) tr.scrollTop = 0;
        }, 120);
      }).catch(() => {});
      return;
    }

    if (activeState === 'studio') {
      const csvStress = 'region,von_mises_MPa,yield_MPa,safety_factor\nBoss_L_root,114.2,275.0,2.41\nRib_02_fillet,168.5,275.0,1.63\nFlange_bolt_4,82.0,275.0,3.35';
      const origAcquire = win.acquireVsCodeApi;
      if (origAcquire) {
        const api = origAcquire();
        const origPost = api.postMessage.bind(api);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        api.postMessage = (m: Record<string, any>) => {
          if (m?.type === 'previewFile') {
            const p = String(m.path || '');
            setTimeout(() => {
              if (/\.csv$/i.test(p)) post({ type: 'filePreview', requestId: m.requestId, path: p, uri: 'data:text/csv;base64,' + btoa(csvStress), mime: 'text/csv', kind: 'table', name: 'fea-stress.csv', size: csvStress.length, text: csvStress, truncated: false });
              else {
                const c = document.createElement('canvas'); c.width = 360; c.height = 180;
                const g = c.getContext('2d');
                if (g) {
                  g.fillStyle = '#141821'; g.fillRect(0, 0, 360, 180);
                  g.strokeStyle = '#3ea8ec'; g.lineWidth = 2; g.strokeRect(56, 36, 150, 96);
                  g.strokeStyle = '#9c9b94'; g.strokeRect(184, 52, 92, 64);
                  g.fillStyle = 'rgba(255,90,31,0.38)'; g.beginPath(); g.arc(192, 86, 26, 0, Math.PI * 2); g.fill();
                  g.fillStyle = '#ecebe7'; g.font = '600 12px monospace'; g.fillText('motor-chassis-rev4.step (2D render)', 20, 162);
                }
                post({ type: 'filePreview', requestId: m.requestId, path: p, uri: c.toDataURL('image/png'), mime: 'image/png', kind: 'image', name: 'chassis-iso.png', size: 28400 });
              }
            }, 20);
            return;
          }
          return origPost(m);
        };
      }
      post({
        type: 'chatLoaded',
        running: null,
        chat: {
          id: 'atlas-studio',
          modelId: 'claude-sonnet-5-5-high',
          messages: [
            { role: 'user', text: 'Generate rev4 of the motor chassis, update the controller PCB, and verify rib safety factor >= 2.0.' },
            {
              role: 'assistant',
              agent: 'claude',
              text: [
                'Built rev4 CAD, updated the 4-layer motor controller PCB, and ran FEA + firmware checks:',
                '',
                '- CAD assembly: [motor-chassis-rev4.step](cad/motor-chassis-rev4.step)',
                '- PCB layout: [motor-ctrl-rev2.kicad_pcb](pcb/motor-ctrl-rev2.kicad_pcb)',
                '- Firmware FOC loop: [foc_drive.c](firmware/src/foc_drive.c#L48)',
                '- FEA table: [fea-stress.csv](sim/fea-stress.csv)',
                '',
                '![Motor Chassis Iso](cad/chassis-iso.png)',
              ].join('\n'),
            },
          ],
          turnQueue: { paused: false, turns: [] },
        },
      });
      return;
    }

    if (activeState === 'agents') {
      const now = Date.now();
      post({
        type: 'subagentReplay',
        events: [
          { type: 'subagent_start', id: 'sa-3', description: 'Test Runner', subagentType: 'Test Runner', agent: 'codex', prompt: 'Run unit suite and check syntax across ai-chat-panel', at: now - 62000 },
          { type: 'subagent_event', id: 'sa-3', at: now - 58000, event: { type: 'tool_start', toolId: 'st3a', name: 'Run', command: 'npm run check', at: now - 58000 } },
          { type: 'subagent_event', id: 'sa-3', at: now - 54000, event: { type: 'tool_end', toolId: 'st3a', durationMs: 4000 } },
          { type: 'subagent_event', id: 'sa-3', at: now - 54000, event: { type: 'tool_start', toolId: 'st3b', name: 'Run', command: 'npm test', at: now - 54000 } },
          { type: 'subagent_event', id: 'sa-3', at: now - 27000, event: { type: 'tool_end', toolId: 'st3b', durationMs: 27000, output: 'Tests 1,029 passed (1,029)' } },
          { type: 'subagent_event', id: 'sa-3', at: now - 27000, event: { type: 'delta', text: '1,029 tests passed, 0 failed.' } },
          { type: 'subagent_end', id: 'sa-3', at: now - 62000 },

          { type: 'subagent_start', id: 'sa-2', description: 'Visual Verifier', subagentType: 'Visual Verifier', agent: 'gemini', prompt: 'Capture dark & light screenshots of composer and detail rail', at: now - 45000 },
          { type: 'subagent_event', id: 'sa-2', at: now - 40000, event: { type: 'tool_start', toolId: 'st2a', name: 'Run', command: 'npx playwright screenshot --dark --light', at: now - 40000 } },
          { type: 'subagent_event', id: 'sa-2', at: now - 21000, event: { type: 'tool_end', toolId: 'st2a', durationMs: 19000 } },
          { type: 'subagent_event', id: 'sa-2', at: now - 21000, event: { type: 'tool_start', toolId: 'st2b', name: 'View', command: 'composer-dark.png composer-light.png', at: now - 21000 } },
          { type: 'subagent_event', id: 'sa-2', at: now - 20000, event: { type: 'tool_end', toolId: 'st2b', durationMs: 1000 } },
          { type: 'subagent_event', id: 'sa-2', at: now - 20000, event: { type: 'delta', text: 'Verified 0 regressions across dark and light viewports.' } },
          { type: 'subagent_end', id: 'sa-2', at: now - 45000 },

          { type: 'subagent_start', id: 'sa-1', description: 'Codebase Researcher', subagentType: 'Codebase Researcher', agent: 'claude', prompt: 'Audit retry jitter ceiling across backoff.ts and rate-limit guards', at: now - 18000 },
          { type: 'subagent_event', id: 'sa-1', at: now - 14000, event: { type: 'tool_start', toolId: 'st1', name: 'Read', file: 'src/sync/backoff.ts', at: now - 14000 } },
          { type: 'subagent_event', id: 'sa-1', at: now - 12000, event: { type: 'tool_end', toolId: 'st1', durationMs: 2000, output: '1: export function nextDelay(attempt) {\n2:   return Math.min(30_000, 1000 * 2 ** attempt);\n3: }' } },
          { type: 'subagent_event', id: 'sa-1', at: now - 11000, event: { type: 'delta', text: 'Reading src/sync/backoff.ts: nextDelay() caps at 30,000 ms.' } },
        ],
      });
      const openAgents = () => {
        const btn = document.getElementById('agentsBtn');
        if (btn) { btn.hidden = false; btn.click(); }
      };
      requestAnimationFrame(openAgents);
      setTimeout(openAgents, 80);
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
      geminiConnection = demoSignedOut;
      sendConnections();
      post({ type: 'openSettings', tab: 'general' });
      requestAnimationFrame(() => {
        document.querySelector('[data-role="providers"] .cs-provider[data-agent="gemini"]')?.scrollIntoView({ block: 'center' });
      });
      return;
    }

    if (activeState === 'settings-developer') {
      post({ type: 'openSettings', tab: 'developer' });
      requestAnimationFrame(() => document.querySelector('[data-role="repairClanker"]')?.closest('.cs-card')?.scrollIntoView({ block: 'center' }));
      return;
    }

    if (activeState === 'settings-knowledge') {
      post({ type: 'openSettings', tab: 'knowledge' });
      queueMicrotask(sendKnowledgeSample);
      return;
    }

    if (activeState === 'settings-safety') {
      post({ type: 'openSettings', tab: 'safety' });
      queueMicrotask(() => {
        post({
          type: 'secureRecipientsList',
          recipients: [],
        });
        post({
          type: 'secretDropState',
          secrets: [],
          audit: [],
        });
      });
      return;
    }

    if (activeState === 'settings-models' || activeState === 'settings-acp') {
      sendConnections();
      post({ type: 'openSettings', tab: 'models' });
      const sampleAcp = buildAtlasAcpAgents();
      post({ type: 'acpAgents', agents: sampleAcp, presets: win.ACP_PRESETS || [] });
      post({
        type: 'acpProbeResult',
        id: 'opencode',
        ok: true,
        commandFound: true,
        agentInfo: { name: 'OpenCode', version: '0.4.2' },
        latencyMs: 38,
      });
      if (activeState === 'settings-acp') {
        requestAnimationFrame(() => {
          const grp = document.querySelector('[data-role="acpAgentsGroup"]');
          if (!grp) return;
          let scroller = grp.parentElement;
          while (scroller && scroller.scrollHeight <= scroller.clientHeight + 2) scroller = scroller.parentElement;
          if (scroller) {
            const top = grp.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16;
            scroller.scrollTop = Math.max(0, top);
          } else {
            grp.scrollIntoView({ block: 'start' });
          }
        });
      }
      return;
    }

    if (activeState === 'voice-reduced') {
      post({ type: 'reducedEffects', enabled: true });
      post({ type: 'micState', state: 'recording' });
      const sample = () => post({ type: 'micVolume', level: 0.65 });
      sample();
      dictationSampleTimer = setInterval(sample, 400);
      return;
    }

    if (activeState === 'settings-voice' || activeState === 'voice') {
      post({ type: 'openSettings', tab: 'voice' });
      return;
    }

    if (activeState === 'settings-remote') {
      post({ type: 'openSettings', tab: 'remote' });
      queueMicrotask(sendRemoteComputersSample);
      return;
    }

    if (activeState === 'remote-place') {
      remoteActiveNodeId = 'n1';
      loadSample('remote-place', [
        { role: 'user', text: 'Fix the header links and run the build on Home server.' },
        { role: 'assistant', agent: 'claude', text: 'Done. Both links point to the new pages and the build passed.' },
        { role: 'user', from: 'Kim', text: 'Could the menu also close with Escape?' },
        { role: 'assistant', agent: 'claude', text: 'It does now.' },
      ]);
      sendRemotePlaceState();
      queueMicrotask(() => sendRemotePlacePopover(false));
      return;
    }

    if (activeState === 'loops') {
      sendLoopsSample();
      post({ type: 'openLoops' });
      setTimeout(sendLoopsSample, 120);
      return;
    }

    if (activeState === 'find') {
      loadSample('find', [
        { role: 'user', text: 'Check the backoff under a burst of retries.' },
        { role: 'assistant', agent: 'claude', text: 'The backoff stops at 30 seconds even when all 500 jobs retry together.' },
        { role: 'tool', done: true, offset: 0, event: {
          type: 'tool_start', toolId: 'atlas-sim', name: 'Bash', command: 'npm test -- sync', output: 'PASS burst backoff regression',
        } },
        { role: 'user', text: 'What does the worker do with the retry header?' },
        { role: 'assistant', agent: 'claude', text: 'The worker clamps the backoff to 30 seconds when the API asks it to wait 45.' },
      ]);
      document.getElementById('findBtn')?.click();
      const input = document.querySelector<HTMLInputElement>('.chat-find-input');
      if (input) {
        input.value = 'backoff';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin) return;
    if (event.data && typeof event.data.atlasState === 'string') {
      if (event.data.atlasState === 'active') {
        location.search = `?state=active&theme=${document.body.classList.contains('vscode-light') ? 'light' : 'dark'}&embed=1`;
      } else {
        applyState(event.data.atlasState);
      }
    }
    if (event.source === window.parent && event.data && typeof event.data.atlasMoving === 'boolean') {
      let style = document.getElementById('atlas-moving-style');
      if (!style) {
        style = document.createElement('style');
        style.id = 'atlas-moving-style';
        style.textContent = 'html.atlas-moving *,html.atlas-moving *::before,html.atlas-moving *::after{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}';
        document.head.append(style);
      }
      document.documentElement.classList.toggle('atlas-moving', event.data.atlasMoving);
    }
  });

  // Install before deferred main.js acquires the fake VS Code API. Apply the initial
  // screen after the deck's chat, queue and subagents have been replayed.
  ensureBridgeInterceptor();
  function afterDeckChat(event: MessageEvent<{ type?: string; chat?: { id?: string } }>) {
    if (event.data?.type !== 'chatLoaded' || event.data.chat?.id !== 'live') return;
    window.removeEventListener('message', afterDeckChat);
    queueMicrotask(() => {
      post(ATLAS_SKILLS_PAYLOAD);
      post({ type: 'typingPrefs', prefs: { spelling: true, prediction: 'off', model: 'off', fallback: 'off', grammar: false, grammarLanguage: 'auto' }, local: { ready: false } });
      if (win.CLANKER_LAZY_ASSETS?.mediaRoot) {
        win.CLANKER_LAZY_ASSETS.mediaRoot = new URL('/real-ui/', location.href).href;
      }
      applyState(activeState);
      document.body.dataset.atlasReady = activeState;
      if (params.get('embed') === '1' && window.parent !== window) {
        try { window.parent.postMessage({ atlasSpecimenReady: activeState }, location.origin); } catch {}
      }
    });
  }
  window.addEventListener('message', afterDeckChat);
})();

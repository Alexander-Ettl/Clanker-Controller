/** Shared reviewer/capture inventory. Each group represents a workflow, not a component-count target. */
type Shot = { id: string; state: string; ready: string; crop?: string; width?: number; height?: number; click?: string; match?: string; cadFile?: string };
type Group = { id: string; title: string; covers: string; shots: Shot[] };
export const ATLAS_BASELINE: Group[] = [
  { id: 'welcome', title: 'Start and project context', covers: 'Empty panel, project, starter tips, collapsed composer', shots: [
    { id: 'welcome', state: 'empty', ready: '.composer' },
  ] },
  { id: 'composer', title: 'Compose a follow-up', covers: 'Dynamic Island, composer controls, quote, pinned skills and attachments', shots: [
    { id: 'composer', state: 'composer', ready: '.msg-user blockquote', width: 390 },
    { id: 'composer-menu', state: 'composer', ready: '#plusMenu', click: '#attachBtn', width: 390 },
  ] },
  { id: 'queue', title: 'Paused queue', covers: 'Ordered prompts, priority, pause, draft with outstanding work', shots: [
    { id: 'queue', state: 'queue', ready: '.turn-queue-item', width: 390 },
  ] },
  { id: 'detail', title: 'Five detail levels', covers: 'Same reply at each level: checklist, thought, steps, tool status and detail rail', shots:
    [1, 2, 3, 4, 5].map(level => ({ id: 'detail-' + level, state: 'detail-' + level, ready: 'body[data-detail-level="' + level + '"]', width: 390 })),
  },
  { id: 'running', title: 'Running command and timing', covers: 'Active agent, command timer, turn timer, interrupt affordance', shots: [
    { id: 'running', state: 'running', ready: '#transcript .msg-pending' },
  ] },
  { id: 'recover', title: 'Stalls, errors and sign-in', covers: 'Network retry countdown and controls, expired-auth hold with recovery actions', shots: [
    { id: 'retry', state: 'retry', ready: '.setup-card.is-upstream .setup-autoretry', width: 390 },
    { id: 'auth-hold', state: 'auth-hold', ready: '.auth-hold', width: 390 },
  ] },
  { id: 'find', title: 'Find in the transcript', covers: 'Search strip, highlights, prompt/reply scopes', shots: [
    { id: 'find', state: 'find', ready: '.chat-find:not([hidden]) input', width: 390 },
  ] },
  { id: 'media', title: 'Media and file previews', covers: 'Text, table, audio, image/card preview and attachment chips', shots: [
    { id: 'media', state: 'media', ready: '.msg-user', match: 'Export the voiceover' },
    { id: 'pdf', state: 'media', ready: '.chat-media-card[data-path*="release-brief.pdf"].is-ready img', crop: '.chat-media-card[data-path*="release-brief.pdf"]' },
  ] },
  { id: 'genui', title: 'Intelligent UI', covers: 'Metric, chart, calculator, plot, compare, map, and grouped adaptive controls', shots: [
    { id: 'genui', state: 'genui', ready: '.cui-type-metric', crop: '.cui-type-metric', width: 520 },
    { id: 'genui-chart', state: 'genui', ready: '.cui-type-chart', crop: '.cui-type-chart', width: 520 },
    { id: 'genui-calc', state: 'genui', ready: '.cui-type-calc', crop: '.cui-type-calc', width: 390 },
    { id: 'genui-plot', state: 'genui', ready: '.cui-type-plot', crop: '.cui-type-plot', width: 520 },
    { id: 'genui-compare', state: 'genui', ready: '.cui-type-compare', crop: '.cui-type-compare', width: 520 },
    { id: 'genui-map', state: 'genui', ready: '.cui-type-map', crop: '.cui-type-map', width: 520 },
    { id: 'genui-group', state: 'genui', ready: '.cui-type-group', crop: '.cui-type-group', width: 520 },
  ] },
  { id: 'walkthroughs', title: 'Long design and office workflows', covers: 'Radio design turns and real CAD files, Consultant brief documents, tables, and slides', shots: [
    { id: 'radio', state: 'radio', ready: '.msg-user', match: 'bedside FM/AM alarm radio', width: 560 },
    { id: 'consultant', state: 'consultant', ready: '.msg-user', match: 'EU smart-thermostat', width: 560 },
    { id: 'cad-3d', state: 'radio', ready: '.chat-media-card[data-path*="enclosure-rev2.step"] .cad-canvas', crop: '.chat-media-card[data-path*="enclosure-rev2.step"]', cadFile: 'enclosure-rev2.step', width: 760 },
  ] },
  { id: 'agents', title: 'Active agents and Council', covers: 'Agent rail and modal, inline handoffs, tool progress, completed/model grouping', shots: [
    { id: 'agents', state: 'agents', ready: '#agentsModal:not([hidden])', width: 860 },
  ] },
  { id: 'workflows', title: 'Routines and Investigations', covers: 'Parallel worktree lanes, finished and running lanes, loop cycle and quota reserve', shots: [
    { id: 'routine', state: 'routine', ready: '.rtn-parallel-stage', width: 390, height: 900 },
    { id: 'loops', state: 'loops', ready: '#loopsModal:not([hidden])', width: 860 },
  ] },
  { id: 'people', title: 'People and Dot handoff', covers: 'Incoming and sent messages, task origin, delivery, presence, permission request card', shots: [
    { id: 'people', state: 'people', ready: '#peopleModal .pp-job-card', width: 900 },
    { id: 'people-narrow', state: 'people', ready: '#peopleModal .pp-msg', width: 390 },
  ] },
  { id: 'apps', title: 'Apps and MCP', covers: 'Discover, connected servers, app detail, custom server and plugin tabs', shots: [
    { id: 'apps', state: 'apps', ready: '.ah-card', width: 900 },
    { id: 'apps-detail', state: 'apps', ready: '.ah-detail', click: '.ah-card[data-open="linear"]', match: 'mcp.example.invalid', width: 390 },
    { id: 'apps-connected', state: 'apps', ready: '.ah-list', click: '#appsModal [data-tab="installed"]', width: 760 },
    { id: 'apps-custom', state: 'apps', ready: '.ah-form', click: '#appsModal [data-tab="custom"]', width: 760 },
  ] },
  { id: 'safety', title: 'Secret Drop and Secure Transfer', covers: 'Privacy settings and empty store and recipient states; no stored values or IDs', shots: [
    { id: 'safety', state: 'settings-safety', ready: '#settingsModal [data-role="secretDropGroup"]', crop: '#settingsModal [data-role="secretDropGroup"]', width: 800, height: 850 },
    { id: 'secure-transfer', state: 'settings-safety', ready: '#settingsModal [data-role="secureTransferGroup"]', crop: '#settingsModal [data-role="secureTransferGroup"]', width: 800, height: 850 },
  ] },
  { id: 'settings', title: 'Settings and provider onboarding', covers: 'Accounts, sign-in state, ACP model discovery, developer repair controls', shots: [
    { id: 'accounts', state: 'settings', ready: '#settingsModal:not([hidden])', width: 900 },
    { id: 'acp', state: 'settings-acp', ready: '#settingsModal [data-role="acpAgentsGroup"]', width: 900 },
    { id: 'repair', state: 'settings-developer', ready: '#settingsModal [data-role="repairClanker"]', width: 760 },
  ] },
  { id: 'knowledge', title: 'Knowledge and skills', covers: 'Project scopes, ready/offline/dirty sources, skill-trust status', shots: [
    { id: 'knowledge', state: 'settings-knowledge', ready: '#settingsModal [data-pane="knowledge"]', width: 900 },
  ] },
  { id: 'remote-place', title: 'Remote computers and cloud', covers: 'Run this chat on popover with OS tiles, composer diff strip, and Settings → Remote → Computers', shots: [
    { id: 'remote-place', state: 'remote-place', ready: '#worktreePopover[data-kind="place"]', width: 480 },
    { id: 'remote-computers', state: 'settings-remote', ready: '#settingsModal [data-role="computersCard"]', width: 900 },
  ] },
  { id: 'voice', title: 'Voice and reduced effects', covers: 'Listening feedback and level, simulated volume, settings microphone test controls', shots: [
    { id: 'voice', state: 'voice-reduced', ready: '.voice-status[data-signal]', width: 390 },
    { id: 'voice-settings', state: 'voice', ready: '#settingsModal [data-pane="voice"]', width: 760 },
  ] },
  { id: 'organize', title: 'History, folders and sharing', covers: 'History manager and redacted sharing preview; no real chats', shots: [
    { id: 'history', state: 'manage', ready: '#historyModal:not([hidden])', width: 900 },
    { id: 'share', state: 'share', ready: '#chatShareModal:not([hidden])', width: 760 },
  ] },
  { id: 'stage', title: 'Stage: GitHub and CAD', covers: 'Separate Stage renderers: PR discussion and quote action, CAD revision shell; rendered by stage-ui.mts', shots: [] },
];

export const ATLAS_EXTRA_SCREENS = [
  { id: 'queue', guide: 'scheduling/queued-and-repeating-prompts/', group: 'Visual baseline', title: 'Paused queue', sub: 'Pending prompts and the live composer', state: 'queue', lede: 'A mock in-progress review with an ordered, paused queue. No model is started.', next: ['composer'] },
  { id: 'genui', guide: 'atlas/visual-baseline/', group: 'Visual baseline', title: 'Intelligent UI', sub: 'Charts, calculators and interactive analysis', state: 'genui', lede: 'Synthetic measurements rendered by Clanker’s actual generative UI renderer. Scroll for all seven block families.', next: ['media'] },
  { id: 'routine', guide: 'integrations/remote-and-editor-bridges/#multi-lane-routines-and-agents-panel', group: 'Visual baseline', title: 'Parallel Routine', sub: 'Two mock worktree lanes', state: 'routine', lede: 'A running and a completed worktree lane share one Routine without starting any process.', next: ['agents', 'loops'] },
  { id: 'people', guide: 'integrations/remote-and-editor-bridges/', group: 'Visual baseline', title: 'People and Dot', sub: 'A mocked conversation and permission request', state: 'people', lede: 'Illustrative Dot presence and job card. The Atlas never sends messages, launches work, or spends usage.', next: ['agents'] },
  { id: 'apps', guide: 'chat/composer-and-editor-input/', group: 'Visual baseline', title: 'Apps and MCP', sub: 'Discover, connect and inspect', state: 'apps', lede: 'The real popup with a synthetic connector inventory; no configuration is read or written.', next: ['settings'] },
  { id: 'recover', guide: 'chat/history-and-recovery/', group: 'Visual baseline', title: 'Retry after a stall', sub: 'Visible network retry and cancel controls', state: 'retry', lede: 'The running chat receives a fabricated service error and retry countdown.', next: ['auth-hold'] },
  { id: 'auth-hold', guide: 'providers/connections-and-usage/', group: 'Visual baseline', title: 'Expired sign-in', sub: 'Resume, change model or cancel', state: 'auth-hold', lede: 'A mock sign-in hold. The Atlas cannot sign in to a real account.', next: ['recover'] },
];

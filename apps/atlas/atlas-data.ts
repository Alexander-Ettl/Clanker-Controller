// Design tokens and specimens for the Atlas style guide, plus the competitor matrix. Colors and type come from ai-chat-panel/media/style.css.
const svgWrap = (paths) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const UI_ICONS = [
  ['new-chat', svgWrap('<path d="M8 3.2v9.6M3.2 8h9.6"/>')],
  ['manage-chats', svgWrap('<path d="M2.5 4h11M2.5 8h7.5M2.5 12h11"/><circle cx="12.2" cy="8" r="1.4"/>')],
  ['find', svgWrap('<circle cx="7.2" cy="7.2" r="4.1"/><path d="M10.3 10.3L13.5 13.5"/>')],
  ['settings', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/></svg>'],
  ['pop-out', svgWrap('<path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12 9v3.2a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3V5.3A1.3 1.3 0 0 1 3.8 4H7"/>')],
  ['refresh', svgWrap('<path d="M13.5 8a5.5 5.5 0 1 1-1.5-3.8M13.5 2.5v2.7h-2.7"/>')],
  ['folder', svgWrap('<path d="M2 5.2A1.6 1.6 0 0 1 3.6 3.6h2.2l1.3 1.5h5.3A1.6 1.6 0 0 1 14 6.7v4.7a1.6 1.6 0 0 1-1.6 1.6H3.6A1.6 1.6 0 0 1 2 11.4z"/>')],
  ['agents', svgWrap('<rect x="3" y="4.5" width="10" height="7.5" rx="2.2"/><path d="M8 2.2v2.3M6 8h.01M10 8h.01"/>')],
  ['mic', svgWrap('<rect x="6" y="2.5" width="4" height="6.8" rx="2"/><path d="M3.8 7.8a4.2 4.2 0 0 0 8.4 0M8 12v2"/>')],
  ['chevron-up', '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 7.5L6 4.5L9 7.5"/></svg>'],
  ['chevron-right', '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4.5 2.5L8 6L4.5 9.5"/></svg>'],
  ['copy', svgWrap('<rect x="5.5" y="5.5" width="7" height="7" rx="1.4"/><path d="M3.5 10.5V4a1 1 0 0 1 1-1h6.5"/>')],
  ['trash', svgWrap('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/>')],
  ['pencil', svgWrap('<path d="m10.5 3 2.5 2.5L6 12.5 3 13l.5-3z"/>')],
  ['send-now', svgWrap('<path d="M3 8h9.5M8.75 4.25 12.5 8l-3.75 3.75"/>')],
  ['loop', svgWrap('<path d="M3 7.5V7a2.5 2.5 0 0 1 2.5-2.5H13M10.5 2l2.5 2.5-2.5 2.5M13 8.5V9a2.5 2.5 0 0 1-2.5 2.5H3M5.5 9 3 11.5 5.5 14"/>')],
  ['terminal', svgWrap('<path d="M3 4.5 6.5 8 3 11.5M8 11.5h5"/>')],
  ['shield', svgWrap('<path d="M8 2.2 3 4.2v4.3c0 3.3 2.1 6.3 5 7.3 2.9-1 5-4 5-7.3V4.2z"/>')],
  ['clock', svgWrap('<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2.1 1.3"/>')],
  ['globe', svgWrap('<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.7 1.6 2.5 3.4 2.5 5.5S9.7 11.9 8 13.5M8 2.5C6.3 4.1 5.5 5.9 5.5 8s.8 3.9 2.5 5.5"/>')],
  ['tunnel', svgWrap('<path d="M4.5 12.5a3 3 0 0 1-.3-6 4 4 0 0 1 7.6 1 2.6 2.6 0 0 1-.3 5z"/>')],
  ['server', svgWrap('<rect x="2.5" y="3" width="11" height="4" rx="1.2"/><rect x="2.5" y="9" width="11" height="4" rx="1.2"/><path d="M5 5h.01M5 11h.01"/>')],
  ['sliders', svgWrap('<path d="M3 5h6M12 5h1M3 11h1M7 11h6"/><circle cx="10.5" cy="5" r="1.5"/><circle cx="5.5" cy="11" r="1.5"/>')],
  ['plug', svgWrap('<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.2a3.5 3.5 0 0 1-7 0zM8 11.2v2.3"/>')],
  ['route', svgWrap('<circle cx="4" cy="4" r="1.6"/><circle cx="12" cy="12" r="1.6"/><path d="M5.6 4h3.4a2.5 2.5 0 0 1 0 5H7a2.5 2.5 0 0 0 0 5h3.4"/>')],
  ['bolt', svgWrap('<path d="M9 1.8 3.5 9H8l-1 5.2L12.5 7H8z"/>')],
  ['lock', svgWrap('<rect x="3.5" y="7" width="9" height="6.5" rx="1.6"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>')],
  ['image', svgWrap('<rect x="2.5" y="3" width="11" height="10" rx="2"/><circle cx="6" cy="6.5" r="1.1"/><path d="m3 12 3.5-3.2 2.5 2.2 1.5-1.4 3 2.4"/>')],
  ['layers', svgWrap('<path d="m8 2.5 5.5 3L8 8.5l-5.5-3zM2.5 8.2 8 11.2l5.5-3M2.5 10.8 8 13.8l5.5-3"/>')],
  ['gauge', svgWrap('<path d="M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11 10.5 6.5"/>')],
  ['sun', svgWrap('<circle cx="8" cy="8" r="3"/><path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1"/>')],
  ['moon', svgWrap('<path d="M12.8 9.8A5.2 5.2 0 0 1 6.2 3.2a5.2 5.2 0 1 0 6.6 6.6z"/>')],
];

const PROJECT_ICONS = [
  ['clanker.svg', '/img/projects/clanker.svg'],
  ['clanker-dark.svg', '/media/clanker-dark.svg'],
  ['visor.svg', '/img/projects/visor.svg'],
  ['visor-dark.svg', '/img/projects/visor-dark.svg'],
  ['portfolio.svg', '/img/projects/portfolio.svg'],
  ['eb-tech.svg', '/img/projects/eb-tech.svg'],
];


const COLOR_TOKENS = [
  ['--chat-bg', 'Panel background', '#111216', '#eef0f3'],
  ['--eo-surface', 'Frosted glass surface', 'rgba(20, 21, 26, 0.88)', 'rgba(255, 255, 255, 0.86)'],
  ['--eo-surface-solid', 'Opaque modal / sheet base', '#1c1e24', '#ffffff'],
  ['--eo-surface-raised', 'Raised card / hover glass', 'rgba(40, 42, 50, 0.92)', 'rgba(255, 255, 255, 0.96)'],
  ['--charcoal', 'Bubble, menu & composer fill', 'rgb(26, 28, 34)', '#ffffff'],
  ['--charcoal-rim', 'Bubble & island rim border', '#2b2d32', '#dcdde3'],
  ['--code-bg', 'Code block / well fill', '#111318', '#f4f5f8'],
  ['--text-primary', 'Primary text & titles', '#f5f5f7', '#1d1d1f'],
  ['--text-secondary', 'Secondary labels & metadata', '#98989d', '#6e6e73'],
  ['--text-tertiary', 'Hints & tertiary captions', '#aeaeb2', '#636366'],
  ['--eo-border', 'Glass hairline border', 'rgba(255, 255, 255, 0.12)', 'rgba(22, 24, 30, 0.12)'],
  ['--strong', 'Primary button & thumb fill', '#f2f2f7', '#1d1d1f'],
  ['--accent', 'System blue focus & slider', '#0a84ff', '#0a7aff'],
  ['--claude-color', 'Claude accent (terracotta)', '#ffa66b', '#f97316'],
  ['--codex-color', 'Codex accent (indigo)', '#8b5cf6', '#8b5cf6'],
  ['--gemini-color', 'Antigravity accent (sky)', '#0ea5e9', '#0ea5e9'],
  ['--auto-color', 'Auto router accent (lilac)', '#c9a6ff', '#c9a6ff'],
  ['--fg-green', 'Passing / active status', '#34d399', '#05825a'],
  ['--fg-cyan', 'Scheduled / reset accent', '#64d2ff', '#0071a4'],
  ['--fg-amber', 'Warning text', '#ffcc80', '#9a5800'],
  ['--fg-red-strong', 'Error text', '#ff453a', '#d70015'],
  ['--kind-skill', 'Skill pin and menu key', '#b9a2ff', '#7148dd'],
  ['--kind-mcp', 'MCP action pin and menu key', '#5fd4c8', '#0d8a7f'],
  ['--kind-plugin', 'Plugin action pin and menu key', '#f2b955', '#b06d0d'],
];

const TYPE_SCALE = [
  { name: 'Modal title', role: 'Settings & manager headings', css: '600 15px SF Pro / Inter', style: 'font:600 15px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;letter-spacing:-0.01em', sample: 'Settings' },
  { name: 'Composer', role: 'Dynamic Island prompt box', css: '400 13.5px/1.45 SF Pro / Inter', style: 'font:400 13.5px/1.45 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif', sample: 'Ask anything, @ to mention, / for actions' },
  { name: 'Reply body', role: 'Assistant markdown prose', css: '400 13.5px/1.62 SF Pro / Inter', style: 'font:400 13.5px/1.62 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif', sample: 'Failed jobs retry with capped exponential backoff and land in the dead-letter queue.' },
  { name: 'Control label', role: 'Pills, tool headers, switches', css: '600 12px/1.3 SF Pro / Inter', style: 'font:600 12px/1.3 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif', sample: 'Claude Sonnet High · Worked for 19s' },
  { name: 'Notice / Meta', role: 'Handoffs, timestamps, queue', css: '500 11.5px/1.4 SF Pro / Inter', style: 'font:500 11.5px/1.4 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;color:var(--ink-soft)', sample: 'Continue is scheduled for when usage resets.' },
  { name: 'Command / Code', role: 'Tool args, diffs, file paths', css: '400 12px/1.5 SF Mono / Cascadia', style: 'font:400 12px/1.5 ui-monospace,"SF Mono","Cascadia Code",Consolas,monospace', sample: 'npm test -- sync/backoff-45s --reporter=verbose' },
  { name: 'Rail figure', role: 'Usage rings & detail level', css: '700 10px/1 SF Mono / Inter', style: 'font:700 10px/1 ui-monospace,"SF Mono",Consolas,monospace;letter-spacing:0.03em', sample: '79% · 100%  |  L3  |  4h 12m' },
];

const STYLE_SYSTEM = [
  ['Surface language', 'Layered Liquid Glass: backdrop blur, specular sheen, charcoal rims and soft shadows. Reduce visual effects swaps in solid surfaces.'],
  ['Primary accent', 'System blue (#0a84ff dark, #0a7aff light) for focus and sliders, plus one color per provider.'],
  ['Corner radius', '8px, 12px and 16px base tokens, a 100px pill token and 20px modal sheets.'],
  ['Motion curve', 'Spring-like cubic-bezier(0.16, 1, 0.3, 1). Reduced-motion settings turn tab gliding and pane slides off.'],
  ['Typography', 'System SF Pro Text and SF Mono / Cascadia Code, 13.5px body.'],
  ['Composer', 'Dynamic Island with attached menus and a two-ended taskbar of pinned tools and skills.'],
  ['Information density', 'Flat step rows with active editor file icons, inline click-to-collapse thoughts, calm breathing checklist rings, a one-line strip for folded steps at detail 3, and a hover card that previews closed steps.'],
];

const COMPETITOR_STATUSES = [
  { id: 'all', label: 'All capabilities', short: 'All', sub: 'Working-tree coverage and provider integrations' },
  { id: 'gap', label: 'Gaps to add', short: 'Gap', sub: 'Missing daily workflows' },
  { id: 'partial', label: 'Partial coverage', short: 'Partial', sub: 'Foundation exists, room to deepen' },
  { id: 'have', label: 'Clanker has it', short: 'Implemented', sub: 'Available in this checkout' },
  { id: 'edge', label: 'Clanker workflows', short: 'Workflow', sub: 'Combined controls in Clanker' },
  { id: 'cut', label: 'Intentional cuts', short: 'Cut', sub: 'Deliberately out of scope' },
];

const COMPETITOR_PROVIDERS = [
  { id: 'claude', label: 'Claude Code', color: '#ffa66b' },
  { id: 'codex', label: 'Codex', color: '#8f84ff' },
  { id: 'gemini', label: 'Antigravity', color: '#3ea8ec' },
  { id: 'copilot', label: 'Copilot', color: '#3fcf8e' },
];

// Provider notes describe behavior exposed in this checkout. Standalone products were not benchmarked.
const UNVERIFIED = ['unknown', 'Unverified'];

const COMPETITOR_MATRIX = [
  {
    id: 'plan-mode', name: 'Plan Mode & plan review', category: 'Planning & Review', status: 'have', priority: '',
    clanker: 'Shift+Tab, /plan & Plan review',
    providers: { claude: ['yes', 'Native plan mode'], codex: ['part', 'Prompt instructions'], gemini: ['part', 'Prompt instructions'], copilot: ['part', 'Prompt instructions'] },
    verdict: 'Use Edit plan or Approve & build after planning. Claude Code gets native plan permissions. Other CLIs receive planning instructions under their current access settings.',
  },
  {
    id: 'hunk-diff', name: 'Per-hunk diff review', category: 'Planning & Review', status: 'have', priority: '',
    clanker: 'Hunks → Keep / Revert',
    verdict: 'Review a modified text file from the last turn. Keep marks a hunk in the drawer. Revert applies a reverse patch against the pre-turn snapshot once the turn finishes.',
  },
  {
    id: 'checkpoint-rewind', name: 'Checkpoint rewind & chat forks', category: 'Planning & Review', status: 'have', priority: '',
    clanker: 'Rewind code + chat or fork',
    verdict: 'Revert a user message to fork the transcript and restore the prompt. Double Esc in the empty, idle composer targets the latest visible user message. A usable Git snapshot can also restore affected files.',
  },
  {
    id: 'lifecycle-hooks', name: 'Prompt, turn lifecycle hooks & Post-Turn Checks', category: 'Workflow & Safety', status: 'have', priority: '',
    clanker: '/hooks · per-project Post-Turn Checks (/verify)',
    providers: { claude: ['part', 'Native hook viewer'] },
    verdict: 'Configure prompt guards (PrePrompt) and per-project Post-Turn Checks (Command or Skill mode with substantive-turn gating, bounce-back, Settings UI and composer #postTurnPill).',
  },
  {
    id: 'local-review', name: 'Local Git review', category: 'Planning & Review', status: 'have', priority: '',
    clanker: '/review staged, branch, last or ref',
    verdict: 'Use the selected model to review a local diff for P0–P2 findings. Review uses the model’s normal permissions and asks it to leave files alone.',
  },
  {
    id: 'bg-shell-offload', name: 'Background a running shell command', category: 'Workflow & Safety', status: 'have', priority: '',
    clanker: 'Background, Ctrl/Cmd+B & /tasks',
    providers: { claude: ['part', 'Native jobs can resume'] },
    verdict: 'Background restarts the command in an editor terminal and interrupts the active turn. Earlier side effects may already be on disk. Use /tasks to focus or stop the terminal.',
  },
  {
    id: 'custom-agents', name: 'Custom agent profiles', category: 'Extensibility', status: 'have', priority: '',
    clanker: '/agent & .agent.md profiles',
    verdict: 'Select or create a profile for the chat. Clanker reads workspace Clanker, Claude and GitHub profile directories and the user’s Clanker directory.',
  },
  {
    id: 'memory-init', name: 'Project rules & memory', category: 'Context & Session', status: 'have', priority: '',
    clanker: '/init & /memory',
    verdict: 'Open or scaffold AGENTS.md. Inspect the four provider rules files and choose whether to copy the first nonempty source over the other files.',
  },
  {
    id: 'repo-trust', name: 'Project trust for Clanker hooks', category: 'Workflow & Safety', status: 'have', priority: '',
    clanker: '/trust & config fingerprints',
    verdict: 'Changes to project MCP, Claude or Clanker hook files invalidate their trust fingerprint. This gates Clanker command hooks in editor turns. Native MCP and hooks follow the CLI’s own rules.',
  },
  {
    id: 'mcp-apps', name: 'Inline MCP tool views', category: 'Extensibility', status: 'partial', priority: '',
    clanker: 'Sandboxed HTML for recognized payloads',
    verdict: 'Renders HTML included in recognized MCP tool output. A message from the frame can fill or submit the composer. The runtime expects the HTML in the payload.',
  },
  {
    id: 'mcp-marketplace', name: 'MCP & plugin management', category: 'Extensibility', status: 'have', priority: '',
    clanker: '+ → Add MCP server / Plugins & MCPs',
    providers: { claude: ['yes', 'Runtime and management'], codex: ['part', 'Config access'], gemini: ['part', 'Config access'], copilot: ['part', 'Config access'] },
    verdict: 'Open provider configuration from +. Claude additionally exposes connection checks, MCP authentication and plugin installation, updates, scopes and enablement.',
  },
  {
    id: 'editor-context', name: 'Editor selections, diagnostics, terminal & SCM', category: 'Editor & Chat', status: 'have', priority: '',
    clanker: 'Add to Clanker Controller & Quick Fix',
    verdict: 'Stage Explorer files or mentions, code selections, diagnostics, terminal output or Git diffs for review in the composer. SCM resources scope the diff to their file.',
  },
  {
    id: 'auto-routing', name: 'Auto routing with session affinity', category: 'Providers & Routing', status: 'have', priority: '',
    clanker: 'Auto · eligible favorites, quota, vision and context',
    verdict: 'Auto re-evaluates the model per turn and favors the current CLI while it can resume within the configured score margin. It routes again after a usage limit when continuation is enabled.',
  },
  {
    id: 'web-mobile', name: 'Cross-device web & mobile companion', category: 'Context & Session', status: 'have', priority: '',
    clanker: 'Local Remote Gateway (QR), Telegram & native sessions',
    providers: { claude: ['yes', 'Remote Control'], codex: ['yes', 'Thread sync'] },
    verdict: 'Enable the opt-in Local Remote Gateway (LAN/Tailscale bind, QR pairing, token expiry and rate limiting) for portrait mobile continuity alongside Telegram, Claude Remote Control and Codex native sync.',
  },
  {
    id: 'sandbox-toggle', name: 'Per-chat sandbox & network switch', category: 'Workflow & Safety', status: 'gap', priority: '',
    clanker: 'Provider permission profiles',
    providers: { codex: ['part', 'Adapter selects sandbox'] },
    verdict: 'The composer exposes supported provider permissions. A provider-independent control for filesystem sandbox and network access remains a gap.',
  },
  {
    id: 'agentic-worktrees', name: 'Project worktrees & file changes', category: 'Workflow & Safety', status: 'have', priority: '',
    clanker: '+ → Git worktree or /worktree',
    verdict: 'Create and inspect an isolated Git worktree for the chat. Queued and scheduled turns retain the chat’s working directory.',
  },
  {
    id: 'skills-slash', name: 'Discover skills & pin composer controls', category: 'Extensibility', status: 'have', priority: '',
    clanker: '+ menu · two pin strips · skill icons',
    verdict: 'Attach discovered skills and pin favorites or composer actions. Drag or use Alt+arrow to arrange either end. Skills, MCP and plugin actions have distinct tile colors.',
  },
  {
    id: 'subagents-ui', name: 'Subagent activity & job recovery', category: 'Planning & Review', status: 'have', priority: '',
    clanker: 'Inline parallel splines · Agents modal · agy subagent_info',
    providers: { claude: ['yes', 'Native Agent/Task streams'], gemini: ['yes', 'subagent_info + log_uri tailing'], copilot: ['yes', 'Native subagent events'] },
    verdict: 'Inspect live Claude, Antigravity (step_type: subagent + log_uri direct tailing) and Copilot subagents inline with G3 fork/merge splines and in the Agents panel. Detached Clanker jobs restore status and results under the originating chat.',
  },
  {
    id: 'permission-modes', name: 'Provider permissions, approval cards & questions', category: 'Workflow & Safety', status: 'have', priority: '',
    clanker: 'Ask / Auto / Full Access',
    providers: { claude: ['yes', 'Interactive approvals'], codex: ['yes', 'App Server approvals'], gemini: ['part', 'Deferred questions'], copilot: ['part', 'CLI access flags'] },
    verdict: 'Access depends on the provider and model. Antigravity’s deferred questions survive reload and hold dispatch until answered or skipped. Closed-editor turns stop when interaction is required.',
  },
  {
    id: 'context-compaction', name: 'Context meter, early compaction & cross-chat search', category: 'Context & Session', status: 'have', priority: '',
    clanker: 'Context meter · early compaction · indexed search',
    verdict: 'Inspect context use, configure optional early compaction thresholds or trigger manual compaction before provider limits, and search across all saved conversations with the indexed message search.',
  },
  {
    id: 'multi-provider-handoff', name: 'Four providers in one chat with handoffs', category: 'Providers & Routing', status: 'edge', priority: '',
    clanker: 'Claude Code, Codex, Antigravity & Copilot',
    providers: { claude: ['yes', 'Native session'], codex: ['yes', 'Native thread'], gemini: ['yes', 'Native conversation'], copilot: ['yes', 'Native session'] },
    verdict: 'Each provider keeps its own session. Returning providers get a briefing on intervening turns. A broader briefing is available if the native session cannot resume.',
  },
  {
    id: 'detail-slider', name: 'Five transcript detail levels', category: 'Editor & Chat', status: 'have', priority: '',
    clanker: 'L1 Minimal to L5 Verbose',
    verdict: 'Tune how much activity stays visible. Level 2 keeps the newest Update Steps checklist in each turn. Higher levels reveal earlier steps.',
  },
  {
    id: 'secure-text-transfer', name: 'Secure Text Transfer & in-app age key manager', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'Settings → Safety & Privacy · + menu · inline secure block',
    verdict: 'Pick saved public-key recipients or generate a one-time X25519 key pair in Settings → Safety & Privacy, encrypt secrets into .age files from the isolated panel or inline secure block, and decrypt .age files in memory without touching chat history, drafts, disk or provider requests.',
  },
  {
    id: 'secret-drop', name: 'Secret Drop keychain vault & clanker-secret CLI', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: '+ → Secret Drop… · Settings → Safety & Privacy · clanker-secret run',
    verdict: 'Stores agent credentials exclusively in VS Code SecretStorage (OS keychain) behind an isolated entry panel. Agents see only the env-var name and invoke clanker-secret run NAME -- <command> with per-use editor approval, single-process env injection, output scrubbing and an audit log.',
  },
  {
    id: 'resizable-rail', name: 'Resizable project & chat sidebar', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Sidebar · drag the left divider',
    verdict: 'A slim 58 px dock by default. Drag it wider to grow usage rings and show nested project, folder and chat names. Double-click to reset.',
  },
  {
    id: 'smart-queue-schedule', name: 'Queued, scheduled & repeating prompts', category: 'Scheduling', status: 'edge', priority: '',
    clanker: 'Queue · clock time / reset · /loop',
    verdict: 'Edit text, quotes, attachments and model in place. Pinned turns can wait for their reset. Auto waits for fresh quota if all choices are spent. An optional Windows or Linux runner handles due prompts with the editor closed.',
  },
  {
    id: 'usage-rings', name: 'Usage windows, reset credits & API value', category: 'Providers & Routing', status: 'edge', priority: '',
    clanker: 'Usage rail · Settings → Usage & Limits',
    providers: { claude: ['part', 'Quota reading'], codex: ['yes', 'Live RPC and credits'], gemini: ['yes', 'Model pools and credits'], copilot: ['part', 'Usage reading'] },
    verdict: 'Codex reads live quota from App Server. Codex and Antigravity can sync reset credits. Add other credits manually and get expiry or low-weekly-usage reminders. API value estimates the cost of saved turns at API rates.',
  },
  {
    id: 'inline-media-markup', name: 'Inline media, StageManager CAD & markup sketch', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'StageManager CAD · 50-program auto-orient · per-style Iso/Persp · dashed/dotted markup',
    providers: { codex: ['yes', 'Image generation events'], gemini: ['yes', 'Image generation events'] },
    verdict: 'Open big-screen CAD Stage or Native GitHub Stage, auto-orient STEP/STL/3MF/OBJ/GLB models from a 50-program CAD library, toggle Isometric vs. Perspective per render style, and annotate images/PDFs/sketches with solid, dashed and dotted lines, arrows and shapes.',
  },
  {
    id: 'cross-vendor-orchestration', name: 'Multi-lane Routines, Councils & investigations', category: 'Providers & Routing', status: 'edge', priority: '',
    clanker: 'Routines · Councils · clanker-ctl · Loops',
    verdict: 'Compile Markdown Routines across isolated lane worktrees with inline book-spline fork/merge cards, inspect live Councils and subagents in the responsive Agents rail, coordinate via clanker-ctl, or run budgeted overnight Loops.',
  },
  {
    id: 'custom-harness', name: 'Replacing official CLI harnesses', category: 'Non-Goals', status: 'cut', priority: '',
    clanker: 'Wrap official CLIs',
    verdict: 'Clanker launches the installed harnesses using their own sign-ins and supported transport.',
  },
  {
    id: 'dictation', name: 'Dictation, project vocabulary & recording recovery', category: 'Voice', status: 'have', priority: '',
    clanker: 'Dictate · Settings → Voice',
    verdict: 'Choose Groq Whisper or local transcription. Scan shared and project vocabulary, correct terms in the draft, or retry recordings from the last seven days. Reduced effects shows Listening with a dot that fills when the microphone picks up sound.',
  },
  {
    id: 'provider-accounts', name: 'Provider connections & account profiles', category: 'Providers & Routing', status: 'have', priority: '',
    clanker: 'Settings → Accounts → Your CLIs',
    providers: { claude: ['part', 'One connection'], codex: ['yes', 'Isolated profiles'], gemini: ['yes', 'Profiles and code sign-in'], copilot: ['yes', 'Isolated profiles'] },
    verdict: 'Switch Antigravity, Codex, Copilot and Grok profiles for the next launch. Hover a profile to see the account it is signed in to; duplicates turn amber and a second sign-in to the same account is turned away. Sign out, sign in, rename or remove any profile (the default included) from its card or right-click menu, and use Show usage there to read what is left on any Antigravity, Codex or Copilot profile without switching to it. Paste Antigravity’s Google sign-in code or callback URL on its card when the installed CLI offers browser sign-in.',
  },
  {
    id: 'chat-find-quotes', name: 'Replies-only Find & jump to a quoted message', category: 'Editor & Chat', status: 'have', priority: '',
    clanker: 'Ctrl+F → Replies · click the sent quote',
    verdict: 'Limit search to final assistant text across loaded and older turns. Click a sent reply quote to jump back to its source, including paged history.',
  },
  {
    id: 'step-hover-preview', name: 'Hover preview of a closed step', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Rest the pointer on a step (inline file header)',
    verdict: 'After a second, a compact card shows the file name and path inline in the header above the output, code, diffs, pictures or players. The next row switches after about 180 ms, and the card never takes the pointer.',
  },
  {
    id: 'suggest-open-file', name: 'Open-file attachment suggestion', category: 'Editor & Chat', status: 'have', priority: '',
    clanker: 'Dashed chip above the composer',
    providers: { copilot: ['yes', 'Suggests the open file'] },
    verdict: 'The file open in the editor is offered as a click-to-attach chip, hidden when no file is open or it is already attached. Settings → Chats & Sound turns it off.',
  },
  {
    id: 'document-review', name: 'Annotated review of documents, images and models', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Review in preview · Comment on a spot',
    verdict: 'Highlight, strike through and comment on a PDF, Word document or text file and attach an annotated PDF copy. Pin comments to image pixels or 3D model coordinates and quote them in the draft.',
  },
  {
    id: 'send-feedback', name: 'In-app bug reports & live view capture', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'Send feedback · Capture live view & mark up',
    verdict: 'Capture the live Clanker view directly inside the modernized feedback sheet, annotate it with the markup tool, attach files or diagnostics, and track/edit/withdraw filed GitHub issues under Your reports.',
  },
  {
    id: 'usage-history', name: 'Historical token & cost Usage History', category: 'Providers & Routing', status: 'have', priority: '',
    clanker: 'Settings → Usage History (30+ projects)',
    verdict: 'Aggregates input, cached, cache-write and output tokens plus equivalent API cost across 30+ projects with project distribution charts, top/least extremes, median, ranks, and provider/model/component breakdowns.',
  },
  {
    id: 'acp-agents', name: 'Unified ACP v1 provider setup, model discovery & usage rings', category: 'Extensibility', status: 'edge', priority: '',
    clanker: 'Settings → Accounts · OpenCode + 32 ACP presets · via OpenCode · Rust AcpDriver',
    providers: { claude: ['yes', 'claude-agent-acp'], codex: ['yes', 'codex-acp'], gemini: ['yes', 'gemini --acp'], copilot: ['yes', 'copilot --acp'] },
    verdict: 'Browse built-in CLIs, OpenCode and 32 ACP v1 presets in one searchable Accounts & onboarding flow with individual model discovery (explicit via OpenCode harness attribution), context/cost/quota rings, workspace-confined fs/* & terminal/* host callbacks in Rust and Node, 28-kind tool rendering and live plan checklists.',
  },
  {
    id: 'intelligent-ui', name: 'Intelligent UI blocks (charts, calcs, maps)', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'clanker-ui blocks · local ui-intent routing',
    verdict: 'Automatically detects chart, plot, calculator, metric, comparison and map intent (EN/DE) and renders interactive sandboxed clanker-ui blocks inline in replies.',
  },
  {
    id: 'status-wording', name: 'Continuous Thinking Pill & wording modes', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Plain / Expressive / Silly / Unhinged · continuous orb clock',
    verdict: 'Choose from four status wording tiers while real active tool labels always take precedence; the frosted Thinking Pill stays mounted across new steps with a continuous, flicker-free spinner clock.',
  },
  {
    id: 'queue-pause-barrier', name: 'Queue Pause-before barriers, account-switch release & scheduling', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'Pause before · inline 3-mode schedule · instant switch release',
    verdict: 'Place one-shot pause barriers, switch between queue and 3-mode scheduling inline, and automatically release quota-held prompts as soon as you switch to an account with available headroom.',
  },
  {
    id: 'editor-file-icons', name: 'Editor-native VS Code file icons everywhere', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'workbench.iconTheme (Seti font & SVG themes)',
    verdict: 'Mirrors the active VS Code file icon theme across dark, light and high-contrast themes on the suggested open-file chip, @ mentions, attachment chips, inline file badges, tool cards and Stage.',
  },
  {
    id: 'vscode-command-bridge', name: 'Allowlisted VS Code command bridge', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'allowedVscodeCommands · immutable hard-deny · audit log',
    verdict: 'Lets agents inspect and run explicitly allowlisted editor commands (such as arduino.closeSerialMonitor) via clanker_apply or clanker-ctl while hard-denying shell, file delete, settings write, task and debug commands and blocking Restricted Mode.',
  },
].map(row => ({
  ...row,
  providers: Object.fromEntries(COMPETITOR_PROVIDERS.map(({ id }) => [id, row.providers?.[id] ?? UNVERIFIED])),
}));

Object.assign(window, {
  COLOR_TOKENS, TYPE_SCALE, STYLE_SYSTEM,
  UI_ICONS, PROJECT_ICONS, COMPETITOR_STATUSES, COMPETITOR_PROVIDERS, COMPETITOR_MATRIX,
});

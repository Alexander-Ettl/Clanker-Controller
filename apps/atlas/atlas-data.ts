export type ColorToken = readonly [token: string, role: string, dark: string, light: string];
export interface TypeScaleItem {
  readonly name: string;
  readonly role: string;
  readonly css: string;
  readonly style: string;
  readonly sample: string;
}
export type StyleSystemRow = readonly [dimension: string, rule: string];
export type CompetitorStatusId = 'all' | 'gap' | 'partial' | 'have' | 'edge' | 'cut';
export interface CompetitorStatus {
  readonly id: CompetitorStatusId;
  readonly label: string;
  readonly short: string;
  readonly sub: string;
}
export type CompetitorProviderId = 'claude' | 'codex' | 'gemini' | 'copilot';
export interface CompetitorProvider {
  readonly id: CompetitorProviderId;
  readonly label: string;
  readonly color: string;
}
export type ProviderSupportState = 'yes' | 'part' | 'no' | 'unknown';
export type ProviderCell = readonly [state: ProviderSupportState, note: string];
export interface CompetitorMatrixSeedRow {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly status: Exclude<CompetitorStatusId, 'all'>;
  readonly priority: string;
  readonly clanker: string;
  readonly providers?: Partial<Record<CompetitorProviderId, ProviderCell>>;
  readonly verdict: string;
}
export interface CompetitorMatrixRow {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly status: Exclude<CompetitorStatusId, 'all'>;
  readonly priority: string;
  readonly clanker: string;
  readonly providers: Record<CompetitorProviderId, ProviderCell>;
  readonly verdict: string;
}

export const COLOR_TOKENS: readonly ColorToken[] = [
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

export const TYPE_SCALE: readonly TypeScaleItem[] = [
  { name: 'Modal title', role: 'Settings & manager headings', css: '600 15px SF Pro / Inter', style: 'font:600 15px -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;letter-spacing:-0.01em', sample: 'Settings' },
  { name: 'Composer', role: 'Dynamic Island prompt box', css: '400 13.5px/1.45 SF Pro / Inter', style: 'font:400 13.5px/1.45 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif', sample: 'Ask anything, @ to mention, / for actions' },
  { name: 'Reply body', role: 'Assistant markdown prose', css: '400 13.5px/1.62 SF Pro / Inter', style: 'font:400 13.5px/1.62 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif', sample: 'Failed jobs retry with capped exponential backoff and land in the dead-letter queue.' },
  { name: 'Control label', role: 'Pills, tool headers, switches', css: '600 12px/1.3 SF Pro / Inter', style: 'font:600 12px/1.3 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif', sample: 'Claude Sonnet High · Worked for 19s' },
  { name: 'Notice / Meta', role: 'Handoffs, timestamps, queue', css: '500 11.5px/1.4 SF Pro / Inter', style: 'font:500 11.5px/1.4 -apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif;color:var(--ink-soft)', sample: 'Continue is scheduled for when usage resets.' },
  { name: 'Command / Code', role: 'Tool args, diffs, file paths', css: '400 12px/1.5 SF Mono / Cascadia', style: 'font:400 12px/1.5 ui-monospace,"SF Mono","Cascadia Code",Consolas,monospace', sample: 'npm test -- sync/backoff-45s --reporter=verbose' },
  { name: 'Rail figure', role: 'Usage rings & detail level', css: '700 10px/1 SF Mono / Inter', style: 'font:700 10px/1 ui-monospace,"SF Mono",Consolas,monospace;letter-spacing:0.03em', sample: '79% · 100%  |  L3  |  4h 12m' },
];

export const STYLE_SYSTEM: readonly StyleSystemRow[] = [
  ['Surface language', 'Layered Liquid Glass: backdrop blur, specular sheen, charcoal rims and soft shadows. Reduce visual effects swaps in solid surfaces.'],
  ['Primary accent', 'System blue (#0a84ff dark, #0a7aff light) for focus and sliders, plus one color per provider.'],
  ['Corner radius', '8px, 12px and 16px base tokens, a 100px pill token and 20px modal sheets.'],
  ['Motion curve', 'Spring-like cubic-bezier(0.16, 1, 0.3, 1). Reduced-motion settings turn tab gliding and pane slides off.'],
  ['Typography', 'System SF Pro Text and SF Mono / Cascadia Code, 13.5px body.'],
  ['Composer', 'Dynamic Island with attached menus and a two-ended taskbar of pinned tools and skills.'],
  ['Information density', 'Flat step rows with active editor file icons, inline click-to-collapse thoughts, calm breathing checklist rings, a one-line strip for folded steps at detail 3, and a hover card that previews closed steps.'],
];

export const COMPETITOR_STATUSES: readonly CompetitorStatus[] = [
  { id: 'all', label: 'All capabilities', short: 'All', sub: 'Working-tree coverage and provider integrations' },
  { id: 'gap', label: 'Gaps to add', short: 'Gap', sub: 'Missing daily workflows' },
  { id: 'partial', label: 'Partial coverage', short: 'Partial', sub: 'Foundation exists, room to deepen' },
  { id: 'have', label: 'Clanker has it', short: 'Implemented', sub: 'Available in this checkout' },
  { id: 'edge', label: 'Clanker workflows', short: 'Workflow', sub: 'Combined controls in Clanker' },
  { id: 'cut', label: 'Intentional cuts', short: 'Cut', sub: 'Deliberately out of scope' },
];

export const COMPETITOR_PROVIDERS: readonly CompetitorProvider[] = [
  { id: 'claude', label: 'Claude Code', color: '#ffa66b' },
  { id: 'codex', label: 'Codex', color: '#8f84ff' },
  { id: 'gemini', label: 'Antigravity', color: '#3ea8ec' },
  { id: 'copilot', label: 'Copilot', color: '#3fcf8e' },
];

const UNVERIFIED: ProviderCell = ['unknown', 'Unverified'];

const COMPETITOR_MATRIX_SEED: readonly CompetitorMatrixSeedRow[] = [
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
    id: 'intelligent-ui', name: 'Intelligent UI blocks & Freeform Generative UI Lab', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'clanker-ui (board, cards, svg, dumbbell, calc, map) · clanker-widget Lab · DOM self-audit',
    verdict: 'Detects chart, plot, calculator, metric, comparison, board, cards, sequence, heatmap and map intent (EN/DE), renders optional-title sandboxed clanker-ui blocks with Rust extract_present_markdown parity and zero-token DOM self-audit, and adds a Developer Freeform Lab (clanker-widget) with 1-click Promote.',
  },
  {
    id: 'status-wording', name: 'Bare status line, dot-matrix transitions & wording modes', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Plain / Expressive / Silly / Unhinged · bare single-line transitions',
    verdict: 'Choose from four status wording tiers while real active tool labels always take precedence; the bare single-line status row morphs dot-matrix glyphs and swaps only changed words with a steady, non-distracting clock.',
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
  {
    id: 'prompt-injections', name: 'Transparent Agent Guidance & Pure Agent Defaults', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'Settings → Models · pureAgentDefaults · live verbatim preview',
    verdict: 'Discloses every Clanker agent guidance note (Shared System Prompt, Generative UI & Visual Reply Cue, clanker-settings.json hint, clanker-preview hint, and Reaction/Present MCP tools) with per-note switches, custom editors, a live Fresh vs. Resumed verbatim preview, and a one-click Pure Agent Defaults toggle.',
  },
  {
    id: 'external-sessions', name: 'Import external CLI sessions with native resume', category: 'Providers & Routing', status: 'edge', priority: '',
    clanker: 'Rust read-only scanner · Claude, Codex, Antigravity, Copilot, OpenCode',
    verdict: 'Discovers sessions started in external terminal CLIs read-only via Rust/SQLite, imports full transcripts in one click, resumes natively via each CLI\'s session ID, and supports cross-vendor handoff and tail-sync.',
  },
  {
    id: 'viewed-images-strip', name: 'Coalesced "Viewed N images" thumbnail strip', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Uniform-height natural-ratio strip · lightbox preview',
    verdict: 'Merges consecutive image reads across Claude, Codex, Antigravity, Copilot, and ACP into a single collapsible "Viewed N images" row with a left guide rail and natural-aspect-ratio thumbnails that open the full lightbox.',
  },
  {
    id: 'composer-markdown', name: 'Hybrid inline Markdown & link rendering in composer', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Caret-aware symbols · borderless GitHub icon links',
    verdict: 'Renders inline Markdown formatting and clickable links (with a borderless GitHub icon for GitHub URLs) live inside the editable composer while revealing syntax markers whenever the caret enters a formatted span.',
  },
  {
    id: 'cam-gcode-motion', name: '3D Build & Export, offline Rapier3D physics, CAM/G-code & Cloud CAD', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Build BOM/SVG/3MF · 60 Hz Rapier3D WASM · /3d-build · colab cad · CAM/motion',
    verdict: 'Exports BOM, 3MF/STL/STEP and 1:1 mm SVG templates, tests assemblies in an offline 60 Hz Rapier3D WASM physics sandbox, auto-imports Claude 3D Builds (/3d-build) and zero-local-install Colab build123d CAD builds inline, and simulates CAM G-code stock removal and CAD motion timelines.',
  },
  {
    id: 'mid-turn-hung-recovery', name: 'Mid-turn steering & hung-command auto-recovery', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'Sidecar auto-abort · [RECOVERY DIRECTIVE] continuation',
    verdict: 'Answers quick mid-turn questions via sidecar without stopping active work, and when asked to stop or skip a hung command auto-aborts immediately without redundant confirmation and injects a recovery directive so the resumed turn moves on instead of halting with "Stopped.".',
  },
  {
    id: 'live-voice-dictation', name: 'Live streaming voice dictation & queued replies', category: 'Editor & Chat', status: 'edge', priority: '',
    clanker: 'Deepgram Nova-3 WebSocket live mode · mid-turn queued replies',
    verdict: 'Streams interim dictation straight into the composer with pause-settled punctuation (no post-LLM wait) alongside non-interrupting mid-turn reply queues.',
  },
  {
    id: 'remote-computers-cloud', name: 'Run chats on SSH computers, provider clouds & live workspace sync', category: 'Workflow & Safety', status: 'edge', priority: '',
    clanker: 'Run this chat on · SSH hub · live queue/draft/presence sync · 1-click Hub Web UI',
    providers: { claude: ['yes', 'Local, Cloud & SSH'], codex: ['yes', 'Local, Worktree, Cloud & SSH'], gemini: ['part', 'Cloud / remote agent'], copilot: ['part', 'Cloud coding agent'] },
    verdict: 'Switch chats between This computer, provider Cloud, and SSH machines with OS tiles, inline diagnostics, diff bring-back, Rust clankerd live sync of prompt queues, drafts, active agent presence and scheduled prompts, and 1-click auto-paired Hub Web UI.',
  },
];

export const COMPETITOR_MATRIX: readonly CompetitorMatrixRow[] = COMPETITOR_MATRIX_SEED.map(row => ({
  ...row,
  providers: Object.fromEntries(
    COMPETITOR_PROVIDERS.map(({ id }) => [id, row.providers?.[id] ?? UNVERIFIED]),
  ) as Record<CompetitorProviderId, ProviderCell>,
}));

declare global {
  interface Window {
    COLOR_TOKENS?: readonly ColorToken[];
    TYPE_SCALE?: readonly TypeScaleItem[];
    STYLE_SYSTEM?: readonly StyleSystemRow[];
    COMPETITOR_STATUSES?: readonly CompetitorStatus[];
    COMPETITOR_PROVIDERS?: readonly CompetitorProvider[];
    COMPETITOR_MATRIX?: readonly CompetitorMatrixRow[];
  }
}

Object.assign(window, {
  COLOR_TOKENS, TYPE_SCALE, STYLE_SYSTEM,
  COMPETITOR_STATUSES, COMPETITOR_PROVIDERS, COMPETITOR_MATRIX,
});

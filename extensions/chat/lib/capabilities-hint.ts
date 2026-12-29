'use strict';

// The compact notes agent sessions get. capabilitiesHint: so a new session knows what Clanker Controller can do beyond text. It is only an
// index (about 100 words, paid once per session, never on a resumed one); the detail lives in skills/clanker-controller/SKILL.md,
// which the agent reads on demand, and in each tool's own --help. visualShapesHint accompanies the per-turn visual cue (lib/scaffolding-rules.json).

type HintModule = { id: string; title: string; status: string; useWhen: string; commands: Record<string, string> };

/** Modules that are on are tools; the others are something to ask for. One the organisation blocks is not mentioned. */
function modulesHint(modules: HintModule[]): string[] {
  const on = modules.filter((m) => m.status === 'on'), more = modules.filter((m) => m.status === 'off' || m.status === 'available');
  return [
    ...on.map((m) => `when ${m.useWhen}: \`clanker-preview ${Object.keys(m.commands).join('|')}\` (skill clanker-${m.id});`),
    ...(more.length ? [`extra modules you can ask for with clanker_module_install or \`clanker-ctl module install\` when one would clearly help: ${more.map((m) => `${m.id} (when ${m.useWhen})`).join(', ')};`] : []),
  ];
}

/** @param skillPath Absolute path of skills/clanker-controller/SKILL.md. */
function capabilitiesHint(skillPath: string, modules: HintModule[] = []): string {
  return [
    'You run in Clanker Controller.',
    'a fenced ```clanker-ui JSON block renders charts, plots, calculators, KPIs, comparisons, maps, flowcharts, sequences, heatmaps, boards, cards, reactive SVGs, sandboxed widgets, sliders, timelines, diffs, checklists, or seamless groups (prefer visuals over tables/ASCII; skip quick facts);',
    'for 3D concepts, emit GLB/STL/STEP/.blend to open inline; `~/.clanker/clanker-preview` renders, films and checks 3D, CAD, PCB and drawings (`--mode cartoon`);',
    ...modulesHint(modules),
    'absolute file paths become preview badges;',
    'to receive a secret, reply with ```clanker-ui {"type":"secure"} (inline Secure Text Transfer box; never ask for secrets in chat);',
    '`clanker-ctl` runs worktrees, routines, Stage & `people read|react`; `clanker-agent` calls other vendors.',
    `Read ${skillPath} when one fits.`,
  ].join(' ');
}

const SHAPES_EVERY_TURNS = 8;

// Minimal valid spec per block type, so an agent can write one without first spending a tool call on the skill file.
// test/skills-link.test.ts runs each through the real renderer's parser.
const BLOCK_SHAPES = Object.freeze([
  '{"type":"compare","columns":[{"label":"A","badge":"Pick","highlight":true},{"label":"B"}],"rows":[{"feature":"Offline","values":[true,"Partly"]}]}',
  '{"type":"flowchart","nodes":[{"id":"a","label":"Start"},{"id":"b","label":"OK?","kind":"decision"}],"edges":[["a","b","optional label"]]}',
  '{"type":"metric","items":[{"label":"Tests","value":"512","delta":"+24","trend":"up"}]}',
  '{"type":"chart","variant":"hbar","unit":" ms","data":[{"label":"Load","value":42}]}',
  '{"type":"chart","variant":"dumbbell","data":[{"label":"Load","before":410,"after":82,"unit":" ms","delta":"-80%","positive":true}]}',
  '{"type":"timeline","events":[{"label":"Beta","at":"2026-02-18","status":"active"}]}',
  '{"type":"checklist","items":[{"id":"x","label":"Back up","checked":false,"severity":"blocker"}]}',
  '{"type":"diff","before":"old wording","after":"new wording"}',
  '{"type":"slider","before":"/abs/before.png","after":"/abs/after.png","beforeLabel":"Before","afterLabel":"After"}',
  '{"type":"sequence","actors":["Webview","Host","Agent"],"messages":[["Webview","Host","sendTurn"],["Host","Agent","spawn","async"],["Agent","Webview","delta","reply"]]}',
  '{"type":"heatmap","xLabels":["Mon","Tue"],"yLabels":["Unit","UI"],"values":[[100,98],[94,100]],"unit":"%","scale":"positive"}',
  '{"type":"board","columns":4,"items":[{"text":"YOVVO","bg":"#FFCC33","fg":"#18181B","font":"geometric"},{"text":"Vusto","bg":"#0F4C5C","fg":"#F5D9A6","font":"editorial-italic"}]}',
  '{"type":"cards","items":[{"title":"Uniqlo","subtitle":"Leopoldstraße 35","meta":["Fri 10–20"],"description":"Custom UTme! prints.","source":{"label":"Local"}}]}',
  '{"type":"svg","svg":"<svg viewBox=\\"0 0 240 80\\"><rect x=\\"10\\" y=\\"16\\" width=\\"{{w}}\\" height=\\"48\\" rx=\\"10\\" fill=\\"var(--cui-blue)\\"/></svg>","params":[{"name":"w","label":"Width","min":40,"max":220,"step":10,"value":140}]}',
  '{"type":"widget","html":"<div id=\\"out\\"></div>","js":"document.getElementById(\\"out\\").textContent=\\"Ready\\";"}',
]);

/** Block formats for the first turn of a session, and again every few turns because long chats get compacted. */
function visualShapesHint({ freshSession = false, turnIndex = 0 } = {}) {
  if (!freshSession && turnIndex % SHAPES_EVERY_TURNS !== 0) return '';
  return ['clanker-ui formats (strict JSON; "title" is optional — include it only when it adds clarity; for choices also "actions":[{"label":"Use A","prompt":"Go with A"}], which become buttons that send or queue the pick):', ...BLOCK_SHAPES].join('\n');
}

/** Prompt cue active only when Developer > "Let AI invent generative UI" is toggled on. */
function freeformUiLabHint(): string {
  return [
    'Freeform Generative UI Lab is ON:',
    'Invent bespoke inline visuals inside a fenced ```clanker-widget block (optional title="..."; also works via ```clanker-ui {"type":"widget",...}) whenever a custom interactive visual explains better than preset JSON blocks.',
    'Pane width is typically 340–760px (with a host Expand button for full-width view); add @media (max-width: 480px) breakpoints for dense controls.',
    'A full Clanker-native CSS kit & live dark/light tokens are ALREADY pre-injected — start from them instead of writing boilerplate CSS, and add custom CSS/SVG/Canvas freely:',
    'Layout: .ck-stack, .ck-stack-sm, .ck-row, .ck-between, .ck-split, .ck-grid, .ck-well (single borderless tonal surface; use sparingly), .ck-canvas-head (legend + right controls above canvas).',
    'Controls & forms: .ck-field > .ck-field-head (.ck-label + .ck-val mono readout) + .ck-hint, .ck-chips > .ck-chip (.is-active preset pills), .ck-toggle (inline checkbox), .ck-seg (segmented tabs), .ck-tabs (underline tabs), button (.primary = high-contrast neutral pill, .accent = calm blue, .ghost = hover pill, .ck-link = flush inline link), native Clanker-styled input[type=range], input[type=color], select, input.',
    'Data & tones: .ck-kpis > .ck-kpi (.ck-kpi-label, .ck-kpi-val, .ck-kpi-sub — unboxed hairline-divided KPIs), .ck-list > .ck-item (flat hairline rows), .ck-badge (.is-ok|.is-warn|.is-neg|.is-accent), semantic text tones (.is-ok|.is-warn|.is-neg|.is-accent directly on .ck-kpi-val, .ck-val, or td.num), pre/.ck-code, table (.num), .ck-bar > .ck-bar-fill.',
    'Tokens: --surface, --surface-hi, --recessed, --hover, --ink, --sub, --muted, --strong, --strong-ink, --accent, --pos, --amber, --neg, --violet, --border, --border-strong, --corner-g3, --font-sans, --font-mono.',
    'Motion (built-in spring easing, or write your own): .ck-in (rise), .ck-pop, .ck-slide-l/.ck-slide-r (tab switch), .ck-grow-x/.ck-grow-y (bars), .ck-draw (SVG path with pathLength="100"), .ck-pulse, .ck-shimmer, .ck-stagger (auto-staggers child entrances at 42ms steps).',
    'API: window.clanker ({ watchCanvas(canvas, cssHeight, (ctx, w, h, tokens, dpr) => ...) auto-handles fitCanvas + ResizeObserver + theme redraws, fitCanvas(canvas, cssHeight), alpha(cssColor, opacity), tokens() incl. fontSans/fontMono, onTheme(fn), getState(), setState(obj) persists across reloads, setDelta(summary, values) auto-debounced 120ms, copy(text, triggerBtn?) flashes Copied + toast, download(filename, textOrBlob, mimeType?), sendPrompt(prompt, label), openFile(path), resize(), tween(from, to, ms, onFrame, ease?), countUp(el, to, opts?), loop(fn), replay(root?), ease }). Offline WebAudio (AudioContext) works inside the sandbox.',
    'Export: to turn any clanker-ui or clanker-widget into a standalone offline .html file for sharing, run `~/.clanker/clanker-ctl ui export --in <file> --out <out.html>` (or pipe on stdin).',
    'Taste rules: sit directly on the chat canvas — NO nested bordered cards, NO boxes around individual KPIs/rows/buttons, NO uppercase tracked eyebrows, NO colored borders on badges, and ALWAYS size <canvas> with clanker.watchCanvas(...) or clanker.fitCanvas(el, h) so text and graphics stay razor-sharp.',
  ].join(' ');
}

module.exports = { BLOCK_SHAPES, SHAPES_EVERY_TURNS, capabilitiesHint, visualShapesHint, freeformUiLabHint };

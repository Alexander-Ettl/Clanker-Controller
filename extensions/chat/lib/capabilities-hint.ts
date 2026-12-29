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
    'a fenced ```clanker-ui JSON block renders charts, plots, calculators, KPIs, comparisons, maps, flowcharts (with subtitles/tints/mini-SVGs), sequences, heatmaps, boards (wordmarks/palettes/specimens), editorial cards (entities/deliverables/reviews), reactive inline SVGs, sandboxed interactive HTML/JS widgets, sliders, timelines, diffs, checklists, or seamless groups. Prefer visuals over Markdown tables/ASCII; reach for `cards`, `svg`, or `widget` when a bespoke visual explains better than templates. Skip for quick facts;',
    'when a thing, place, mechanism or event is easier to grasp in 3D, make a GLB, STL, STEP or .blend; its path opens in the viewer. `~/.clanker/clanker-preview` renders, films and checks 3D, CAD, PCB and drawing files (`--mode cartoon`);',
    ...modulesHint(modules),
    'an absolute file path in your reply becomes a preview badge;',
    'to hand someone a secret, reply with a ```clanker-ui {"type":"secure"} block, an inline Secure Text Transfer box that encrypts what the user types for a recipient, so you never see it (never ask for secrets in chat);',
    '`clanker-ctl` runs worktrees, routines, Stage & `people read|react`; `clanker-agent` calls other vendors.',
    `Read ${skillPath} when one of these fits.`,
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
    'You are encouraged to invent bespoke inline visuals and custom mini-renderers from scratch whenever a custom visual explains your thinking better or surprises the user — do not feel confined to the preset JSON block types.',
    'Write raw HTML/CSS/JS inside a fenced ```clanker-widget block (add optional title="..." only if it helps; also works via ```clanker-ui {"type":"widget",...}).',
    'Your widget runs in a zero-network sandbox with Clanker\'s live dark/light CSS tokens pre-injected (--bg, --surface, --recessed, --ink, --muted, --accent, --pos, --amber, --neg, --border, --corner-g3, --font-sans, --font-mono), automatic height resizing, and window.clanker ({ setDelta(summary, values), sendPrompt(prompt, label), openFile(path) }).',
    'Keep designs flat, calm, crisp, and unboxed — great inventions can be promoted into permanent Clanker blocks.',
  ].join(' ');
}

module.exports = { BLOCK_SHAPES, SHAPES_EVERY_TURNS, capabilitiesHint, visualShapesHint, freeformUiLabHint };

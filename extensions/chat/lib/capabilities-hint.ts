// @ts-check
'use strict';

// The compact notes agent sessions get. capabilitiesHint: so a new session knows what Clanker Controller can do beyond text. It is only an
// index (about 100 words, paid once per session, never on a resumed one); the detail lives in skills/clanker-controller/SKILL.md,
// which the agent reads on demand, and in each tool's own --help. visualShapesHint accompanies the per-turn visual cue (lib/scaffolding-rules.json).

/**
 * @param {string} skillPath Absolute path of skills/clanker-controller/SKILL.md.
 * @returns {string}
 */
function capabilitiesHint(skillPath) {
  return [
    'You run in Clanker Controller.',
    'a fenced ```clanker-ui JSON block renders a chart, plot, calculator, KPI, comparison, map, flowchart, sequence, heatmap, slider, timeline, diff or checklist. Prefer it over Markdown tables/ASCII. Skip for code and quick facts;',
    '`~/.clanker/clanker-preview` renders CAD, PCB and drawings (`--mode cartoon`). For load-bearing parts, use `clanker-preview fea` with realistic loads and supports;',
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
]);

/** Block formats for the first turn of a session, and again every few turns because long chats get compacted. */
function visualShapesHint({ freshSession = false, turnIndex = 0 } = {}) {
  if (!freshSession && turnIndex % SHAPES_EVERY_TURNS !== 0) return '';
  return ['clanker-ui formats (strict JSON, add a "title"; for choices also "actions":[{"label":"Use A","prompt":"Go with A"}], which become buttons that fill the composer):', ...BLOCK_SHAPES].join('\n');
}

module.exports = { BLOCK_SHAPES, SHAPES_EVERY_TURNS, capabilitiesHint, visualShapesHint };

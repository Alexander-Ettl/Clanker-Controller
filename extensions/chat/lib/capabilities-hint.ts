// @ts-check
'use strict';

// The one compact note every new agent session gets, so it knows what Clanker Controller can do beyond text. It is only an
// index (about 100 words, paid once per session, never on a resumed one); the detail lives in skills/clanker-controller/SKILL.md,
// which the agent reads on demand, and in each tool's own --help. The per-turn system prompt stays unchanged.

/**
 * @param {string} skillPath Absolute path of skills/clanker-controller/SKILL.md.
 * @returns {string}
 */
function capabilitiesHint(skillPath) {
  return [
    'You run inside Clanker Controller, which can show and do more than text:',
    'a fenced ```clanker-ui JSON block renders an interactive chart, plot, calculator, KPI card, comparison, map or flowchart. Prefer flowchart for workflows over ASCII and compare for decisions. Skip for code and quick facts;',
    '`~/.clanker/clanker-preview` renders and validates CAD, PCB and drawings, with `--mode cartoon` for cartoon-style renders;',
    'an absolute file path in your reply becomes a preview badge;',
    'to hand someone a secret, reply with a ```clanker-ui {"type":"secure"} block, an inline Secure Text Transfer box that encrypts what the user types for a recipient, so you never see it (never ask for secrets in chat);',
    '`clanker-ctl` runs worktrees, routines, Stage & `people read|react`; `clanker-agent` calls other vendors.',
    `Read ${skillPath} when one of these fits.`,
  ].join(' ');
}

module.exports = { capabilitiesHint };

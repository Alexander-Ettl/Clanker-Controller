'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_VISUAL_REPLY_CUE,
  DEFAULT_REACTION_GUIDANCE,
  readPromptInjectionsSnapshot,
  resolveSystemPromptBundle,
  resolveGenerativeUiBundle,
  resolveReactionsBundle,
  buildExactPromptPreview,
} = require('../lib/prompt-injections.ts');
const { formatReplyReactionsContext } = require('../lib/reply-reactions.ts');

const SKILL_PATH = '/ext/skills/clanker-controller/SKILL.md';
const SETTINGS_HINT = 'Clanker settings: /session/clanker-settings.json holds Clanker Controller settings.';
const PREVIEW_HINT = 'Clanker 2D/3D preview: run "~/.clanker/clanker-preview" render <file>.';

const makeGet = (values: Record<string, unknown> = {}) =>
  <T>(key: string, fallback: T): T =>
    Object.prototype.hasOwnProperty.call(values, key) ? (values[key] as T) : fallback;

test('PROMPT-INJ-01: default snapshot exposes all 5 injections and verbatim fresh vs resumed previews', () => {
  const snap = readPromptInjectionsSnapshot({
    get: makeGet({}),
    skillPath: SKILL_PATH,
    defaultSettingsHint: SETTINGS_HINT,
    defaultPreviewHint: PREVIEW_HINT,
  });

  assert.equal(snap.pureAgentDefaults, false);
  assert.equal(snap.preview.activeCount, 5);
  assert.equal(snap.preview.totalCount, 5);
  assert.equal(snap.preview.mcpToolsAttached, true);
  assert.ok(snap.preview.fresh.includes('You run in Clanker Controller.'));
  assert.ok(snap.preview.fresh.includes(DEFAULT_VISUAL_REPLY_CUE));
  assert.ok(snap.preview.fresh.includes('clanker-ui formats'));
  assert.ok(snap.preview.fresh.includes('[Your message]'));
  assert.ok(snap.preview.fresh.includes(SETTINGS_HINT));
  assert.ok(snap.preview.fresh.includes(PREVIEW_HINT));

  // Resumed turn omits fresh-only capabilities index & shapes list, keeping per-turn cue + system/hints.
  assert.ok(!snap.preview.resumed.includes('You run in Clanker Controller.'));
  assert.ok(!snap.preview.resumed.includes('clanker-ui formats'));
  assert.ok(snap.preview.resumed.includes(DEFAULT_VISUAL_REPLY_CUE));
  assert.ok(snap.preview.resumed.includes(SETTINGS_HINT));
  assert.ok(snap.preview.resumed.includes(PREVIEW_HINT));
  assert.ok(snap.preview.freshTokens > snap.preview.resumedTokens);
  assert.ok(snap.mcpBudget.coreTokens > 0, 'real MCP core schema tokens measured');
  assert.ok(snap.mcpBudget.reactTokens > 0, 'real MCP react tool schema tokens measured');
  assert.equal(snap.preview.mcpTokens, snap.mcpBudget.coreTokens + snap.mcpBudget.reactTokens);
  assert.equal(snap.preview.freshTotalTokens, snap.preview.freshTokens + snap.preview.mcpTokens);
  assert.equal(snap.preview.resumedTotalTokens, snap.preview.resumedTokens + snap.preview.mcpTokens);
});

test('PROMPT-INJ-02: pureAgentDefaults suppresses every injection, MCP tool, and leaves only [Your message]', () => {
  const snap = readPromptInjectionsSnapshot({
    get: makeGet({
      pureAgentDefaults: true,
      systemPromptEnabled: true,
      systemPrompt: 'Custom shared prompt.',
      capabilitiesHint: true,
      promptReactions: true,
    }),
    skillPath: SKILL_PATH,
    defaultSettingsHint: SETTINGS_HINT,
    defaultPreviewHint: PREVIEW_HINT,
  });

  assert.equal(snap.pureAgentDefaults, true);
  assert.equal(resolveSystemPromptBundle(snap).combined, '');
  assert.equal(resolveReactionsBundle(snap).enabled, false);
  const genFresh = resolveGenerativeUiBundle(snap, {
    freshSession: true,
    turnIndex: 0,
    visualCueText: DEFAULT_VISUAL_REPLY_CUE,
    targetedUiHint: 'Targeted block hint',
  });
  assert.equal(genFresh.enabled, false);
  assert.equal(genFresh.capabilitiesNote, '');
  assert.equal(genFresh.adaptiveSteeringNote, '');
  assert.equal(genFresh.targetedUiHint, '');

  assert.equal(snap.preview.fresh, '[Your message]');
  assert.equal(snap.preview.resumed, '[Your message]');
  assert.equal(snap.preview.freshChars, 0);
  assert.equal(snap.preview.resumedChars, 0);
  assert.equal(snap.preview.freshTokens, 0);
  assert.equal(snap.preview.resumedTokens, 0);
  assert.equal(snap.preview.mcpTokens, 0);
  assert.equal(snap.preview.freshTotalTokens, 0);
  assert.equal(snap.preview.resumedTotalTokens, 0);
  assert.equal(snap.preview.mcpToolsAttached, false);
  assert.equal(snap.preview.activeCount, 0);
});

test('PROMPT-INJ-03: each of the 5 injections toggles and customizes independently', () => {
  const snap = readPromptInjectionsSnapshot({
    get: makeGet({
      systemPromptEnabled: false,
      capabilitiesHint: false,
      promptReactions: true,
      promptInjections: {
        settingsHintEnabled: true,
        settingsHintText: 'Custom settings path hint.',
        previewHintEnabled: false,
        reactionsContextText: 'Custom reaction footer.',
      },
    }),
    skillPath: SKILL_PATH,
    defaultSettingsHint: SETTINGS_HINT,
    defaultPreviewHint: PREVIEW_HINT,
  });

  const sys = resolveSystemPromptBundle(snap);
  assert.equal(sys.systemPrompt, '');
  assert.equal(sys.settingsHint, 'Custom settings path hint.');
  assert.equal(sys.previewHint, '');
  assert.equal(sys.combined, 'Custom settings path hint.');

  // Disabling capabilitiesHint suppresses capabilities, visual cue, shapes, AND targeted UI hints.
  const gen = resolveGenerativeUiBundle(snap, {
    freshSession: true,
    turnIndex: 0,
    visualCueText: DEFAULT_VISUAL_REPLY_CUE,
    targetedUiHint: 'Use chart block',
  });
  assert.equal(gen.enabled, false);
  assert.equal(gen.targetedUiHint, '');

  const rx = resolveReactionsBundle(snap);
  assert.equal(rx.enabled, true);
  assert.equal(rx.guidanceText, 'Custom reaction footer.');

  // Custom reaction guidance flows straight into formatReplyReactionsContext.
  const formatted = formatReplyReactionsContext(
    [{ role: 'assistant', text: 'Done!', userReaction: { emoji: '👍', delivered: false } }],
    { guidanceText: rx.guidanceText },
  );
  assert.ok(formatted.text.includes('Custom reaction footer.'));
  assert.ok(!formatted.text.includes(DEFAULT_REACTION_GUIDANCE));

  assert.equal(snap.preview.activeCount, 2);
  assert.equal(snap.preview.fresh, '[Your message]\n\nCustom settings path hint.');
  assert.equal(snap.preview.resumed, '[Your message]\n\nCustom settings path hint.');
});

test('PROMPT-INJ-04: custom Generative UI text replaces built-in cues verbatim in both fresh and resumed previews', () => {
  const snap = readPromptInjectionsSnapshot({
    get: makeGet({
      capabilitiesHint: true,
      promptInjections: {
        generativeUiText: 'Only emit clanker-ui blocks when I explicitly ask for a chart.',
      },
    }),
    skillPath: SKILL_PATH,
    defaultSettingsHint: SETTINGS_HINT,
    defaultPreviewHint: PREVIEW_HINT,
  });

  const gen = resolveGenerativeUiBundle(snap, {
    freshSession: true,
    turnIndex: 0,
    visualCueText: DEFAULT_VISUAL_REPLY_CUE,
    targetedUiHint: 'Should not sneak in',
  });
  assert.equal(gen.custom, true);
  assert.equal(gen.capabilitiesNote, 'Only emit clanker-ui blocks when I explicitly ask for a chart.');
  assert.equal(gen.adaptiveSteeringNote, '');
  assert.equal(gen.targetedUiHint, '');

  const preview = buildExactPromptPreview(snap);
  assert.ok(preview.fresh.startsWith('Only emit clanker-ui blocks when I explicitly ask for a chart.\n\n[Your message]'));
  assert.ok(preview.resumed.startsWith('Only emit clanker-ui blocks when I explicitly ask for a chart.\n\n[Your message]'));
  assert.ok(!preview.fresh.includes('clanker-ui formats'));
});

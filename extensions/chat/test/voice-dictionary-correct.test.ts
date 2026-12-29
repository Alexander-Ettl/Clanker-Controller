'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveDictionaryCorrector } = require('../lib/voice-dictionary-correct.ts');

test('Tier 1: applies explicit learned aliases case-insensitively, longest first, and preserves possessives', () => {
  const c = createLiveDictionaryCorrector({
    aliases: [
      ['nano', 'Nano'],
      ['nano by nano', 'Nano Banana'],
      ['tanker', 'Clanker'],
      ['jetgpt', 'ChatGPT'],
    ],
  });

  assert.equal(
    c.correct("Throw the screenshots over to nano by nano free and check tanker's UI and JetGPT's output."),
    "Throw the screenshots over to Nano Banana free and check Clanker's UI and ChatGPT's output.",
  );
});

test('Tier 2: normalizes exact casing, split compounds, hyphens, and German diacritics', () => {
  const c = createLiveDictionaryCorrector({
    terms: [
      { term: 'Onshape', source: 'manual' },
      { term: 'aiChatPanel', source: 'manual' },
      { term: 'oomGuard', source: 'manual' },
      { term: 'clankerd', source: 'manual' },
      { term: 'GitHub', source: 'manual' },
      { term: 'Auto-Sync', source: 'manual' },
      { term: 'Hochschule München', source: 'manual' },
      { term: 'Nano Banana', source: 'manual' },
      { term: 'DDR5', source: 'manual' },
    ],
  });

  assert.equal(
    c.correct('Open on shape and check ai chat panel, oom guard, clanker d, github, auto sync, and ddr5.'),
    'Open Onshape and check aiChatPanel, oomGuard, clankerd, GitHub, Auto-Sync, and DDR5.',
  );
  assert.equal(
    c.correct('I studied at hochschule muenchen and tested nano banana.'),
    'I studied at Hochschule München and tested Nano Banana.',
  );
});

test('Tier 3: corrects phonetic single-word and anchored multi-word Parakeet slips', () => {
  const c = createLiveDictionaryCorrector({
    terms: [
      { term: 'Clanker Controller', source: 'entity' },
      { term: 'Clanker UI', source: 'manual' },
      { term: 'Parakeet', source: 'manual' },
      { term: 'Tecnomatix', source: 'manual' },
      { term: 'clankerd', source: 'manual' },
      { term: 'sherpa-onnx', source: 'manual' },
      { term: 'Alexander Ettl', source: 'manual' },
      { term: 'Antigravity', source: 'manual' },
      { term: 'Wabenpappe', source: 'scan' },
    ],
  });

  assert.equal(c.correct('Inside Tanker UI and Tanker Controller.'), 'Inside Clanker UI and Clanker Controller.');
  assert.equal(c.correct('We run Parakit on sherpa onyx and clankard.'), 'We run Parakeet on sherpa-onnx and clankerd.');
  assert.equal(c.correct('Open technomatrix for Alexander Ettle with Wabenpape.'), 'Open Tecnomatix for Alexander Ettl with Wabenpappe.');
  assert.equal(c.correct('Check anti graviti usage.'), 'Check Antigravity usage.');
});

test('protects common English/German prose words, scanned headings, punctuation boundaries, and code/URLs', () => {
  const c = createLiveDictionaryCorrector({
    terms: [
      { term: 'Accept', source: 'scan' },
      { term: 'Winter', source: 'scan' },
      { term: 'Liste', source: 'scan' },
      { term: 'Claude', source: 'manual' },
      { term: 'Clanker', source: 'manual' },
      { term: 'Onshape', source: 'manual' },
      { term: 'Clanker Controller', source: 'entity' },
    ],
  });

  // Never force-capitalize scanned common words or phonetically mangle ordinary words like cloud/tanker/plan.
  assert.equal(
    c.correct('I will accept this in winter and keep the cloud tanker plan on track.'),
    'I will accept this in winter and keep the cloud tanker plan on track.',
  );
  // Never merge across sentence punctuation.
  assert.equal(c.correct('Turn it on. Shape the mesh.'), 'Turn it on. Shape the mesh.');
  // Never touch inline code, URLs, paths, @mentions, or /commands.
  assert.equal(
    c.correct('See `on shape` at https://example.com/on-shape and C:\\Dev\\parakit\\file.ts or @tanker /plan.'),
    'See `on shape` at https://example.com/on-shape and C:\\Dev\\parakit\\file.ts or @tanker /plan.',
  );
  // Never replace an unrelated phrase sharing only one common word.
  assert.equal(c.correct('Check my controller settings.'), 'Check my controller settings.');
});

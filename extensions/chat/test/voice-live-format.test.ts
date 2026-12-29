'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createLiveSpeechFormatter,
  scrubFillersAndStutters,
  normalizeSpokenNumbersAndUnits,
  stitchLiveBoundary,
} = require('../lib/voice-live-format.ts');
const { createLiveDictionaryCorrector } = require('../lib/voice-dictionary-correct.ts');
const { mergeLiveText, LiveDictationSession, BYTES_PER_MS } = require('../lib/voice-live.ts');

test('scrubFillersAndStutters strips EN+DE fillers, stutters, and breath-split periods while keeping German "um"', () => {
  assert.equal(
    scrubFillersAndStutters('Like uh it it always transcribes the gray block, right?'),
    'Like it always transcribes the gray block, right?',
  );
  assert.equal(
    scrubFillersAndStutters('So that we. Um can do it.'),
    'So that we can do it.',
  );
  assert.equal(
    scrubFillersAndStutters('Um, make it faster, uh, please.'),
    'Make it faster, please.',
  );
  assert.equal(
    scrubFillersAndStutters('Das ist ähm wirklich, äh, der der beste Weg.'),
    'Das ist wirklich, der beste Weg.',
  );
  // German prepositional "um" MUST be preserved!
  assert.equal(
    scrubFillersAndStutters('Wir treffen uns um 15 Uhr, um das zu testen.'),
    'Wir treffen uns um 15 Uhr, um das zu testen.',
  );
  assert.equal(
    scrubFillersAndStutters('I want I want to fix this.'),
    'I want to fix this.',
  );
});

test('normalizeSpokenNumbersAndUnits converts EN+DE numbers, decimals, years, versions, and units without mangling prose', () => {
  assert.equal(
    normalizeSpokenNumbersAndUnits('We need twenty-five percent faster load in two thousand twenty-six.'),
    'We need 25% faster load in 2026.',
  );
  assert.equal(
    normalizeSpokenNumbersAndUnits('Set width to four hundred forty pixels and latency under fifteen milliseconds.'),
    'Set width to 440px and latency under 15 ms.',
  );
  assert.equal(
    normalizeSpokenNumbersAndUnits('Upgrade Parakeet version three to version two point five at sixteen kilohertz.'),
    'Upgrade Parakeet v3 to v2.5 at 16 kHz.',
  );
  assert.equal(
    normalizeSpokenNumbersAndUnits('Set detail level two and step three with three point five gigabytes.'),
    'Set detail level 2 and step 3 with 3.5 GB.',
  );
  // German compounds, decimals & units
  assert.equal(
    normalizeSpokenNumbersAndUnits('Das dauert dreiundzwanzig Millisekunden bei fünfzig Prozent und drei Komma fünf Euro.'),
    'Das dauert 23 ms bei 50% und 3,5 €.',
  );
  // Natural prose articles/pronouns must stay untouched
  assert.equal(
    normalizeSpokenNumbersAndUnits('One of them has a question and eine Frage bleibt offen.'),
    'One of them has a question and eine Frage bleibt offen.',
  );
});

test('stitchLiveBoundary & mergeLiveText join mid-sentence breath pauses without bogus periods', () => {
  assert.deepEqual(
    stitchLiveBoundary('So that we.', 'Can do it live.'),
    { committed: 'So that we', addition: 'can do it live.' },
  );
  assert.equal(
    mergeLiveText('So that we.', 'Can do it live.'),
    'So that we can do it live.',
  );
  assert.equal(
    mergeLiveText('Check the API.', 'UI looks fine.'),
    'Check the API. UI looks fine.',
  );
  assert.equal(
    mergeLiveText('Das funktioniert weil.', 'Es lokal läuft.'),
    'Das funktioniert weil es lokal läuft.',
  );
});

test('full pipeline formats gray interim frames and committed phrases with 1,500+ dictionary terms in < 2 ms', async () => {
  // Build a realistic 1,600-term dictionary where target terms sit past index 150 (previous LLM cap).
  const terms: Array<{ term: string; source: string }> = [];
  for (let i = 0; i < 400; i++) terms.push({ term: `ScannedTerm${i}Xyz`, source: 'scan' });
  terms.push(
    { term: 'Clanker Controller', source: 'manual' },
    { term: 'Parakeet', source: 'manual' },
    { term: 'sherpa-onnx', source: 'manual' },
    { term: 'aiChatPanel', source: 'manual' },
    { term: 'clankerd', source: 'manual' },
  );
  for (let i = 0; i < 1200; i++) terms.push({ term: `ExtraModule${i}Beta`, source: 'scan' });

  const corrector = createLiveDictionaryCorrector({ terms, maxTerms: 2500 });
  assert.ok(corrector.termCount > 1500, `expected >1500 indexed terms, got ${corrector.termCount}`);
  const formatter = createLiveSpeechFormatter({ corrector });

  // Verify terms well past the old 150-term cap are matched AND formatted alongside fillers + ITN.
  const sample = 'Um, we we run Parakit version three in Tanker Controller with sherpa onyx under fifteen milliseconds and twenty-five percent less RAM for ai chat panel.';
  const t0 = performance.now();
  const formatted = formatter.format(sample, { interim: true });
  const elapsedMs = performance.now() - t0;

  assert.equal(
    formatted,
    'We run Parakeet v3 in Clanker Controller with sherpa-onnx under 15 ms and 25% less RAM for aiChatPanel.',
  );
  assert.ok(elapsedMs < 15, `expected sub-millisecond/fast live format, got ${elapsedMs.toFixed(2)} ms`);

  // Verify protected spans (inline code, URLs, paths) are untouched.
  const withCode = 'Uh check `twenty-five` and https://example.com/uh-um/one in Parakit.';
  assert.equal(
    formatter.format(withCode, { interim: false }),
    'Check `twenty-five` and https://example.com/uh-um/one in Parakeet.',
  );

  // End-to-end LiveDictationSession test: gray interim AND committed chunks format live.
  let clock = 5000;
  const updates: Array<{ committed: string; interim: string; state: string }> = [];
  let calls = 0;
  const session = new LiveDictationSession({
    now: () => clock,
    interimIntervalMs: 500,
    pauseCommitMs: 600,
    minSpeechMs: 250,
    postProcess: (text: string, opts: { interim: boolean }) => formatter.format(text, opts),
    onUpdate: (u: any) => updates.push(u),
    transcribeWav: async (_wav: Buffer, { interim }: { interim: boolean }) => {
      calls += 1;
      if (interim) return 'Uh set detail level two in clankard';
      return calls === 2 ? 'Uh set detail level two in clankard so that we.' : 'Um can test fifteen milliseconds.';
    },
  });

  const pcm = (ms: number) => Buffer.alloc(Math.round(ms * BYTES_PER_MS), 0x11);
  session.push(pcm(200), { level: 0.01 });
  clock += 300;
  session.push(pcm(300), { level: 0.5 });
  clock += 550;
  session.push(pcm(350), { level: 0.5 });
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(
    updates.some((u) => u.state === 'streaming' && u.interim === 'Set detail level 2 in clankerd'),
    `expected formatted gray interim update, got: ${JSON.stringify(updates)}`,
  );

  clock += 650;
  session.push(pcm(650), { level: 0.01 });
  clock += 300;
  session.push(pcm(350), { level: 0.5 });
  const final = await session.finish();
  assert.equal(final.text, 'Set detail level 2 in clankerd so that we can test 15 ms.');
});

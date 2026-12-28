'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  evaluateWhisperSegment,
  filterVerboseWhisperResult,
  scrubWhisperText,
} = require('../../../packages/voice-router/lib/whisper-filter.cts') as {
  evaluateWhisperSegment: (seg: Record<string, unknown>) => { keep: boolean; reason: string };
  filterVerboseWhisperResult: (payload: Record<string, unknown>, opts?: { vocabularyPrompt?: string }) => {
    text: string;
    droppedCount: number;
    totalCount: number;
    shouldRetryWithoutPrompt: boolean;
  };
  scrubWhisperText: (raw: string, opts?: { vocabularyPrompt?: string }) => { text: string; strippedHeavy: boolean };
};

const { whisperPrompt, LIMITS } = require('../lib/voice-dictionary.ts') as {
  whisperPrompt: (terms: readonly string[], opts?: { projectName?: string }) => string;
  LIMITS: { promptTerms: number; promptChars: number };
};

test('scrubWhisperText strips leading prompt-echo before German speech without touching real speech', () => {
  const sample = 'Prowund Sondrini, Claude, Claude Huma, Claude Sondrini, Claude Opus. Warum müssen wir das Ganze überhaupt neu kalibrieren? Gibt es dafür einen guten Grund?';
  const res = scrubWhisperText(sample, { vocabularyPrompt: 'Kalibrierung, Sensorik' });
  assert.equal(res.text, 'Warum müssen wir das Ganze überhaupt neu kalibrieren? Gibt es dafür einen guten Grund?');
});

test('scrubWhisperText strips pure Whisper gibberish model-echo burst and flags heavy strip for retry', () => {
  const sample = 'Prabless Soneller Purchtale Haiku-Umge, Claude Outsch, Claude Hiui, Claude Hau Kuze Hau Aiku M xcaudei, Claude Begou Klaude Soneller Phrdor Haur Klaude Furgel Stahl Aisong PaffreDor Hrumpa, Claude Hauru Utexid, Claude, Claude Töconex Claude Hoom Klaude Hau Skaude Soneller Pus Ba-Ude Vick, Claude Moe Mitzudat Miet, Claude Soneller PfefeffräDor Claude, Claude Pros.';
  const res = scrubWhisperText(sample);
  assert.equal(res.text, '');
  assert.equal(res.strippedHeavy, true);
});

test('scrubWhisperText strips mid-recording trailing model repetition loop while keeping spoken clause', () => {
  const sample = 'Ab dem Zeitpunkt läuft der Prozess langsamer und protokolliert dann genauer mit, und Claude Opus, Claude Opus, Claude Opus, Claude Opus, Claude Opus, Claude Ous, Claude Opus, Claude Opa, Claude Olaus, Claude Opus.';
  const res = scrubWhisperText(sample);
  assert.equal(res.text, 'Ab dem Zeitpunkt läuft der Prozess langsamer und protokolliert dann genauer mit');
});

test('scrubWhisperText preserves legitimate sentences mentioning multiple AI models', () => {
  const sample = 'Compare Claude Opus 4.6, Codex, and Gemini 4 Neon for this architecture task.';
  const res = scrubWhisperText(sample);
  assert.equal(res.text, sample);
  assert.equal(res.strippedHeavy, false);
});

test('scrubWhisperText removes Whisper silence boilerplate outros (EN/DE)', () => {
  assert.equal(scrubWhisperText('Thank you for watching!').text, '');
  assert.equal(scrubWhisperText('Vielen Dank fürs Zuschauen.').text, '');
  assert.equal(scrubWhisperText('Fix the slider margin. Thanks for watching.').text, 'Fix the slider margin.');
});

test('filterVerboseWhisperResult drops high compression_ratio, low avg_logprob, and high no_speech_prob segments', () => {
  const payload = {
    text: 'ignored',
    segments: [
      { text: 'Prowund Sondrini, Claude Opus.', no_speech_prob: 0.78, avg_logprob: -1.35, compression_ratio: 1.4 },
      { text: 'Claude Opus, Claude Opus, Claude Opus, Claude Opus', no_speech_prob: 0.2, avg_logprob: -0.4, compression_ratio: 3.6 },
      { text: 'Warum müssen wir das Ganze kalibrieren?', no_speech_prob: 0.05, avg_logprob: -0.22, compression_ratio: 1.3 },
    ],
  };
  const res = filterVerboseWhisperResult(payload, { vocabularyPrompt: 'Kalibrierung, Sensorik' });
  assert.equal(res.text, 'Warum müssen wir das Ganze kalibrieren?');
  assert.equal(res.droppedCount, 2);
  assert.equal(res.totalCount, 3);
  assert.equal(res.shouldRetryWithoutPrompt, true);

  assert.equal(evaluateWhisperSegment({ text: 'Normal speech', no_speech_prob: 0.1, avg_logprob: -0.2, compression_ratio: 1.2 }).keep, true);
  assert.equal(evaluateWhisperSegment({ text: 'Silence ghost', no_speech_prob: 0.9, avg_logprob: -0.3, compression_ratio: 1.1 }).keep, false);
});

test('a spoken sentence that lists tools is kept', () => {
  const vocabularyPrompt = 'Clanker Controller, Antigravity, SimTalk, Playwright';
  for (const said of [
    'I want you to look at Claude Code, Codex, Antigravity, Gemini, Grok, and so on and so forth, and I want you to figure out how to improve this, make it prettier, and easier to navigate.',
    'I use Claude, Codex, Gemini, Grok, Cursor, and Antigravity.',
    'Ich möchte, dass du dir Claude, Codex, Gemini, Antigravity, Grok und so weiter ansiehst, und dann sagst du mir, was wir davon nehmen.',
  ]) {
    assert.equal(scrubWhisperText(said, { vocabularyPrompt }).text, said);
    assert.equal(filterVerboseWhisperResult({ segments: [{ text: said, no_speech_prob: 0, avg_logprob: -0.13, compression_ratio: 1.5 }] }, { vocabularyPrompt }).text, said);
  }
  assert.equal(scrubWhisperText('Clanker Controller, Antigravity, SimTalk, Playwright, Codex, Gemini.', { vocabularyPrompt }).text, '', 'the vocabulary itself is still an echo');
});

test('whisperPrompt stays compact, omits Project: label, and excludes AI model names', () => {
  const terms = [
    'Claude Opus 4.6',
    'Claude Haiku High',
    'Gemini 4 Neon',
    'Codex',
    'GPT-5.4',
    'SimTalk',
    'SolidCraft',
    'Telemetry',
    'Playwright',
  ];
  const prompt = whisperPrompt(terms, { projectName: 'Clanker Controller' });
  assert.ok(prompt.length <= LIMITS.promptChars);
  assert.ok(!prompt.startsWith('Project:'), 'must not include Project: prefix that Whisper echoes');
  assert.ok(!/\b(?:Claude|Opus|Haiku|Gemini|Codex|GPT)\b/i.test(prompt), `must exclude AI model names, got: ${prompt}`);
  assert.match(prompt, /Clanker Controller/);
  assert.match(prompt, /SimTalk/);
  assert.match(prompt, /SolidCraft/);
});

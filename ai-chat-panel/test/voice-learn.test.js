'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { learnedTerms, learnedCorrections } = require('../lib/voice-learn.js');
const { pcmLevels, perceptualMicLevel, createMicMeter } = require('../lib/voice-capture.js');

test('learnedTerms: a respelled mishearing is learned', () => {
  assert.deepEqual(learnedTerms('open the tech no matrix model', 'open the Tecnomatix model'), ['Tecnomatix']);
});

test('learnedTerms: a casing fix is learned', () => {
  assert.deepEqual(learnedTerms('write the simtalk method', 'write the SimTalk method'), ['SimTalk']);
});

test('learnedTerms: rephrasing and plain additions are not', () => {
  assert.deepEqual(learnedTerms('this looks fine to me', 'this looks great to me'), []);
  assert.deepEqual(learnedTerms('fix the bug', 'fix the bug in the router please'), []);
});

test('learnedTerms: inserted jargon and skills are ignored', () => {
  assert.deepEqual(learnedTerms('check the panel', 'check the chat-panel and useQuotaBridge'), ['chat-panel']);
});

test('learnedTerms: no change, no terms', () => {
  assert.deepEqual(learnedTerms('review the layout', 'review the layout web-frontend-design'), []);
  assert.deepEqual(learnedTerms('review the layout', 'use skill web-frontend-design\nreview the layout'), []);
  assert.deepEqual(learnedTerms('same text here', 'same text here'), []);
  assert.deepEqual(learnedTerms('', 'anything'), []);
});

test('learnedCorrections: captures multi-word proper names and phonetic mishearing aliases', () => {
  assert.deepEqual(learnedCorrections('open Clinker Controller now', 'open Clanker Controller now'), [
    { term: 'Clanker Controller', misheard: 'Clinker Controller' },
  ]);
  assert.deepEqual(learnedCorrections('run cloud code on this', 'run Claude Code on this'), [
    { term: 'Claude Code', misheard: 'cloud code' },
  ]);
  assert.deepEqual(learnedCorrections('switch to anti gravity', 'switch to Antigravity'), [
    { term: 'Antigravity', misheard: 'anti gravity' },
  ]);
});

test('pcmLevels: RMS and peak of 16-bit PCM', () => {
  const buffer = Buffer.alloc(8);
  [16384, -16384, 16384, -16384].forEach((v, i) => buffer.writeInt16LE(v, i * 2));
  assert.deepEqual(pcmLevels(buffer), { rms: 0.5, peak: 0.5 });
  assert.deepEqual(pcmLevels(Buffer.alloc(1)), { rms: 0, peak: 0 });
});

test('perceptualMicLevel: suppresses room noise but keeps ordinary speech visible', () => {
  assert.equal(perceptualMicLevel({ rms: 0.002, peak: 0.01 }), 0);
  const quietSpeech = perceptualMicLevel({ rms: 0.01, peak: 0.04 });
  const normalSpeech = perceptualMicLevel({ rms: 0.03, peak: 0.1 });
  assert.ok(quietSpeech > 0.25 && quietSpeech < 0.45);
  assert.ok(normalSpeech > quietSpeech && normalSpeech < 0.8);
  assert.equal(perceptualMicLevel({ rms: 0.08, peak: 0.4 }), 1);
});

test('perceptualMicLevel: rejects an isolated peak without RMS energy', () => {
  assert.equal(perceptualMicLevel({ rms: 0.002, peak: 1 }), 0);
});

test('createMicMeter: stays at 0 on hot-mic room noise and tracks voice dynamics cleanly', () => {
  const makeChunk = (amp, freq = 600, dc = 0) => {
    const buf = Buffer.alloc(512);
    for (let i = 0; i < 256; i++) {
      const sample = Math.max(-1, Math.min(1, dc + amp * Math.sin((2 * Math.PI * freq * i) / 16000)));
      buf.writeInt16LE(Math.round(sample * 32767), i * 2);
    }
    return buf;
  };
  // Hot wireless mic: steady 0.14 ambient room tone + 0.10 DC offset must settle to 0 in silence.
  const hot = createMicMeter();
  for (let i = 0; i < 12; i++) hot(makeChunk(0.14, 500, 0.1));
  const silent = hot(makeChunk(0.14, 500, 0.1));
  assert.equal(silent.level, 0, 'hot-mic silence settles to 0');
  assert.equal(silent.displayLevel, 0);
  // Speaking clearly above room noise produces strong live levels.
  const spoken = hot(makeChunk(0.55, 650, 0.1));
  assert.ok(spoken.level > 0.5, `hot-mic speech rises clearly (got ${spoken.level})`);
  const held = Array.from({ length: 60 }, () => hot(makeChunk(0.55, 650, 0.1))).at(-1);
  const accented = hot(makeChunk(0.83, 650, 0.1));
  assert.ok(held.displayLevel > 0.35, 'a sustained syllable does not become room noise');
  assert.ok(accented.displayLevel > held.displayLevel + 0.08 && accented.displayLevel < 1, 'loud accents keep visible headroom');
  // Pausing returns straight to 0.
  const paused = hot(makeChunk(0.14, 500, 0.1));
  assert.equal(paused.level, 0, 'pausing after speech drops back to 0');

  // Quiet low-gain mic: classic Windows profile stays silent at 0.002 and reacts to 0.04 speech.
  const quiet = createMicMeter();
  for (let i = 0; i < 6; i++) quiet(makeChunk(0.002, 500, 0));
  assert.equal(quiet(makeChunk(0.002, 500, 0)).level, 0);
  const quietSpoken = quiet(makeChunk(0.04, 650, 0));
  assert.ok(quietSpoken.level > 0.3 && quietSpoken.level < 0.9, `quiet-mic speech visible (got ${quietSpoken.level})`);
});


test('learnedCorrections: only words dictation or Polish wrote can be learned', () => {
  const dictated = 'open the technomatrix model';
  // Fixing a dictated word still teaches the dictionary.
  assert.deepEqual(learnedTerms('the technomatrix model', 'the Tecnomatix model', dictated), ['Tecnomatix']);
  // Rewording text the user typed teaches nothing, even inside a dictated draft.
  assert.deepEqual(learnedTerms('check Controls now', 'check Auto now', dictated), []);
  // No dictation or Polish in this draft: nothing is learned at all.
  assert.deepEqual(learnedTerms('the technomatrix model', 'the Tecnomatix model', ''), []);
});

test('learnedCorrections: editing the anchor of a pasted link is not a correction', () => {
  const link = 'https://clanker-dev-dashboard.example.workers.dev/atlas/';
  assert.deepEqual(learnedTerms(`update ${link}#controls so`, `update ${link}#auto so`), []);
});

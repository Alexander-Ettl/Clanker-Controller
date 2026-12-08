'use strict';

// lib/handoff.js: the capped micro-handoff summary written between batches.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { writeMicroHandoff, readMicroHandoff, formatMicroHandoffPrompt, MAX_CHARS } = require('../lib/handoff.js');

test('P12-D: writeMicroHandoff persists a round-trippable, hard-capped-size summary', () => {
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-handoff-')), 'handoff.json');

  const summary = writeMicroHandoff(filePath, {
    decisions: ['Used a Map for O(1) file-group lookup', 'Capped phases at 10 tasks'],
    modifiedExports: ['sliceIntoAffinityBatches', 'synthesizePackage'],
    invariants: ['Never split a same-file group unless it alone exceeds the cap'],
  });

  assert.ok(fs.statSync(filePath).size <= MAX_CHARS, 'the written artifact must stay within the ~150-token budget');
  const readBack = readMicroHandoff(filePath);
  assert.deepEqual(readBack.decisions, summary.decisions);
  assert.deepEqual(readBack.modifiedExports, summary.modifiedExports);
  assert.deepEqual(readBack.invariants, summary.invariants);
});

test('P12-D: writeMicroHandoff trims oversized input down to budget instead of writing invalid/truncated JSON', () => {
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-handoff-')), 'handoff.json');
  const longDecisions = Array.from({ length: 5 }, (_, i) => `Decision ${i}: `.padEnd(200, 'x'));

  writeMicroHandoff(filePath, { decisions: longDecisions, modifiedExports: [], invariants: ['a very long invariant '.padEnd(200, 'y')] });

  const raw = fs.readFileSync(filePath, 'utf8');
  assert.ok(raw.length <= MAX_CHARS, `expected <= ${MAX_CHARS} chars, got ${raw.length}`);
  assert.doesNotThrow(() => JSON.parse(raw), 'trimming must never produce invalid JSON');
});

test('readMicroHandoff returns null instead of throwing when no handoff file exists yet', () => {
  const missingPath = path.join(os.tmpdir(), 'ai-chat-panel-handoff-does-not-exist', 'handoff.json');
  assert.equal(readMicroHandoff(missingPath), null);
});

test('formatMicroHandoffPrompt renders a compact prefix, or an empty string for an empty summary', () => {
  const rendered = formatMicroHandoffPrompt({ decisions: ['Did X'], modifiedExports: ['foo.mjs'], invariants: [] });
  assert.match(rendered, /Did X/);
  assert.match(rendered, /foo\.mjs/);
  assert.equal(formatMicroHandoffPrompt({ decisions: [], modifiedExports: [], invariants: [] }), '');
  assert.equal(formatMicroHandoffPrompt(null), '');
});

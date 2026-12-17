'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildLedger, BRIEF_BYTES, EXEC_BYTES, SHARE_BYTES } = require('../lib/handoff-ledger.ts');
const { buildCompactionHandoff, providerBriefing } = require('../lib/chat-handoff.ts');
const { renderTranscript } = require('../lib/chat-transcript.ts');
const { normalizeCompactAtTokens, shouldAutoCompact } = require('../lib/compaction-policy.ts');
const { processSpec } = require('../lib/codex-app-server.ts');

const first = 'Build a test chart.\nMust not change units.';
const latest = 'Compare the two charts.\nDone when both show an identical legend.';
const decision = 'Decision: keep commas exactly as provided.';
const plan = 'Plan: compare the legend, then verify the totals.';
const archival = 'LEGACY_ARCHIVAL_DATA '.repeat(21500);
function fixture(turns: number) {
  const messages = [];
  for (let i = 0; i < turns; i++) {
    messages.push({ role: 'user', text: i === 0 ? first : i === turns - 1 ? latest : i === 4 ? decision
      : `Historic question #${i}: ` + 'lorem ipsum '.repeat(62) });
    messages.push({ role: 'assistant', text: i === turns - 1 ? plan : `Historic response #${i}: ` + 'technical narrative '.repeat(131) });
    if (i === 34) messages.push({ role: 'user', compact: true, text: 'Manual compact' },
      { role: 'assistant', compact: true, checkpoint: true, text: 'Prior summary', compactContext: archival });
    messages.push({ role: 'tool', event: { command: 'RAW_TOOL_COMMAND', output: 'RAW_TOOL_OUTPUT' } });
  }
  return messages;
}

for (const n of [200, 800]) test(`${n} turns: exact anchors, archive unchanged, and bounded checkpoint recovery`, () => {
  const messages = fixture(n);
  const original = JSON.stringify(messages);
  const transcript = { ...renderTranscript({ id: 'synthetic', messages }), file: 'archive.md' };
  const brief = providerBriefing(messages, 'claude', 0, 'synthetic', () => transcript, true);
  assert.equal(brief, providerBriefing(messages, 'claude', 0, 'synthetic', () => transcript, true));
  const evidence = JSON.parse(brief).evidence;
  assert.equal(evidence.find(e => e.kind === 'firstRequest').text, first);
  assert.equal(evidence.find(e => e.kind === 'latestRequest').text, latest);
  assert.equal(evidence.find(e => e.kind === 'latestPlan').text, plan);
  assert.ok(evidence.some(e => e.text === decision && e.line > 0));
  assert.doesNotMatch(brief, /LEGACY_ARCHIVAL_DATA|RAW_TOOL_(COMMAND|OUTPUT)/);
  assert.ok(evidence.filter(e => /constraint|latestPlan/.test(e.kind)).every(e => e.text.length <= 300));

  const execution = buildCompactionHandoff(messages, 'claude', { bounded: true, transcript, focus: 'Check the totals' });
  assert.equal(JSON.parse(execution).focus, 'Check the totals');
  const recovered = providerBriefing([...messages,
    { role: 'user', compact: true, text: 'Manual compact' },
    { role: 'assistant', compact: true, checkpoint: true, executionLedger: true, checkpointFocus: 'Check the totals', compactContext: execution },
  ], 'claude', 0, 'synthetic', () => transcript, true);
  assert.equal(JSON.parse(recovered).mode, 'execution');
  assert.equal(JSON.parse(recovered).focus, 'Check the totals');
  assert.ok(Buffer.byteLength(recovered) <= EXEC_BYTES);
  assert.equal(JSON.stringify(messages), original);
  assert.match(transcript.text, /LEGACY_ARCHIVAL_DATA/);
  const before = providerBriefing(messages, 'claude', 0, 'synthetic', () => transcript);
  const oldExec = buildCompactionHandoff(messages, 'claude');
  assert.ok(Buffer.byteLength(brief) <= BRIEF_BYTES);
  assert.ok(Buffer.byteLength(execution) <= EXEC_BYTES);
  assert.ok(Buffer.byteLength(brief) < Buffer.byteLength(before));
  assert.ok(Buffer.byteLength(execution) < Buffer.byteLength(oldExec));
  const units = (s: string) => `${Buffer.byteLength(s)} B (~${Math.ceil(Buffer.byteLength(s) / 4)} 4-B units)`;
  console.log(`${n} turns: switch ${units(before)} → ${units(brief)}; checkpoint ${units(oldExec)} → ${units(execution)}`);
});

test('share: no archive path, raw tools, unfinished text or clipped credential fragments', () => {
  const messages = [
    { role: 'user', text: 'Decision: keep wording. ' + ' '.repeat(1550) + 'sk-test-0123456789abcdefghijk' + '😀'.repeat(800) + ' End.' },
    { role: 'assistant', text: 'Plan: compare. Contact synthetic@example.invalid.' },
    { role: 'assistant', text: 'UNFINISHED', inProgress: true },
    { role: 'tool', event: { output: 'RAW_TOOL_OUTPUT' } },
    { role: 'user', text: latest },
  ];
  const value = buildLedger(messages, { mode: 'share', transcript: { file: '/never-expose/archive.md', locate() { throw new Error('test must never read archive'); } } });
  assert.ok(Buffer.byteLength(value) <= SHARE_BYTES);
  const brief = JSON.parse(value);
  assert.ok(brief.evidence.some(e => e.kind === 'firstRequest' && e.clipped));
  assert.ok(brief.evidence.some(e => e.kind === 'firstRequest:end' && e.text.endsWith('End.')));
  assert.ok(brief.evidence.some(e => e.redacted));
  assert.doesNotMatch(value, /sk-test-|6789abcdef|example\.invalid|RAW_TOOL|never-expose|UNFINISHED/);
});

test('Codex argv override is numeric and exclusive with wrapper for native providers', () => {
  const off = processSpec('/tools/codex');
  for (const invalid of [-1, 0, 110000.25, 1000001, '-c injected=x']) {
    assert.equal(normalizeCompactAtTokens(invalid), 0);
    assert.deepEqual(processSpec('/tools/codex', invalid), off);
  }
  assert.deepEqual(processSpec('/tools/codex', 110000), { ...off, args: [...off.args, '-c', 'model_auto_compact_token_limit=110000'] });
  const params = { tokens: 110000, limit: 200000, compactAtTokens: 110000 };
  assert.equal(shouldAutoCompact(params), true);
  assert.equal(shouldAutoCompact({ ...params, nativeAutoCompacts: true }), false);
  assert.equal(shouldAutoCompact({ ...params, compactAtTokens: 0 }), false);
});

test('the opted-in host checkpoint saves locally and does not start a provider', async () => {
  const Module = require('node:module');
  const original = Module._load;
  let ChatRun;
  try {
    Module._load = function (request, ...args) {
      if (request === 'vscode') return { workspace: { getConfiguration: () => ({ get: (name, fallback) => name === 'boundedHandoff' || fallback }) } };
      return original.call(this, request, ...args);
    };
    ({ ChatRun } = require('../extension.ts'));
  } finally { Module._load = original; }
  const old = [{ role: 'user', text: first }, { role: 'assistant', text: plan }];
  let saved = 0;
  let drained = 0;
  const run = Object.assign(Object.create(ChatRun.prototype), {
    chat: { messages: [...old], sessions: { claude: { id: 'existing' }, codex: { id: 'preserve' } } },
    hosts: new Set([{ replay() {} }]),
    deps: { chatStore: { transcript: chat => renderTranscript(chat) } },
    requireProject() {},
    saveSoon() { saved++; },
    post() {},
    drain() { drained++; },
    begin() { throw new Error('test must never start a provider'); },
  });
  run.compact('claude', { label: 'Synthetic Claude' }, { auto: false, focus: 'check totals' });
  assert.deepEqual(run.chat.messages.slice(0, 2), old);
  assert.deepEqual(run.chat.sessions.claude, {});
  assert.equal(run.chat.sessions.codex.id, 'preserve');
  assert.equal(run.chat.messages.at(-1).executionLedger, true);
  assert.equal(saved, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, 1);
});

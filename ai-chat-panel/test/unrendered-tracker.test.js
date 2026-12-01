'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tracker = require('../lib/unrendered-tracker');
const { StreamEngine } = require('../lib/stream-engine');

test('detects unmapped events, dropped blocks, and empty tool targets across all 4 providers without leaking content', () => {
  tracker.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-unrendered-'));
  try {
    tracker.configure({ sessionDir: dir, flagInChat: () => true });

    // Claude: unknown block type, unknown non-text tool_result block (audio), unknown system subtype.
    const secret = 'SUPER_SECRET_TOKEN_12345';
    const claudeUnknownBlock = tracker.record('claude', {
      type: 'assistant',
      message: { content: [{ type: 'text', text: secret }, { type: 'citation_card', payload: secret }] },
    }, { type: 'delta', text: secret });
    assert.equal(claudeUnknownBlock?.kind, 'dropped_block');
    assert.match(claudeUnknownBlock.signature, /citation_card/);

    const claudeAudioResult = tracker.record('claude', {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'audio', source: { data: secret } }] }] },
    }, { type: 'tool_end', toolId: 't1', output: '' });
    assert.equal(claudeAudioResult?.kind, 'dropped_block');
    assert.match(claudeAudioResult.signature, /audio/);

    const claudeFutureSystem = tracker.record('claude', { type: 'system', subtype: 'future_feature', output: secret }, null);
    assert.equal(claudeFutureSystem?.kind, 'unmapped_event');
    assert.equal(claudeFutureSystem.signature, 'system:future_feature');

    // Rendered multi-block Claude turns and inline image tool results must NOT be flagged.
    assert.equal(tracker.record('claude', {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Checking' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
    }, [{ type: 'delta', text: 'Checking' }, { type: 'tool_start', toolId: 't1', name: 'Bash', command: 'ls' }]), null);
    assert.equal(tracker.record('claude', {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }] },
    }, { type: 'tool_end', toolId: 't1', output: '', images: [{ mime: 'image/png', data: 'AAAA' }] }), null);

    // Codex: unknown future item types & app-server methods.
    const codexFutureItem = tracker.record('codex', { type: 'item.completed', item: { id: 'i1', type: 'future_widget', query: secret } }, null);
    assert.equal(codexFutureItem?.kind, 'unmapped_event');
    assert.equal(codexFutureItem.signature, 'item.completed:future_widget');

    const codexFutureMethod = tracker.record('codex', { __appServer: true, method: 'turn/future/updated', params: { step: secret } }, null);
    assert.equal(codexFutureMethod?.kind, 'unmapped_event');
    assert.equal(codexFutureMethod.signature, 'turn/future/updated');

    // Gemini / agy: empty tool target on renamed parameter & unknown step_type.
    const agyEmpty = tracker.record('gemini', {
      event: 'step_update',
      step_update: { step_type: 'tool', step_index: 3, state: 'ACTIVE', tool_name: 'new_viewer', tool_info: { parameters: { DocumentSecretPath: secret } } },
    }, { type: 'tool_start', toolId: 'step-3', name: 'new_viewer', command: '', file: '' });
    assert.equal(agyEmpty?.kind, 'empty_tool_target');
    assert.equal(agyEmpty.signature, 'new_viewer(DocumentSecretPath)');

    const agyNewStep = tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'artifact_preview', content: secret } }, null);
    assert.equal(agyNewStep?.kind, 'unmapped_event');
    assert.equal(agyNewStep.signature, 'step_update:artifact_preview');

    // Copilot: unknown event & audio tool result (images are now rendered and not flagged).
    const copilotUnknown = tracker.record('copilot', { type: 'session.future_event', data: { title: secret } }, null);
    assert.equal(copilotUnknown?.kind, 'unmapped_event');
    const copilotAudio = tracker.record('copilot', { type: 'tool.execution_complete', data: { toolCallId: 'c1', result: { contents: [{ type: 'audio', data: secret }] } } }, { type: 'tool_end', toolId: 'c1', output: '[Audio output]' });
    assert.equal(copilotAudio?.kind, 'dropped_block');

    // Benign housekeeping events must NOT be flagged (including live Gemini step wrappers & Codex compaction).
    assert.equal(tracker.record('claude', { type: 'ping' }, null), null);
    assert.equal(tracker.record('claude', { type: 'system', subtype: 'hook_response', outcome: 'success' }, null), null);
    assert.equal(tracker.record('codex', { type: 'turn.started' }, null), null);
    assert.equal(tracker.record('codex', { type: 'item.started', item: { type: 'reasoning' } }, null), null);
    assert.equal(tracker.record('codex', { __appServer: true, method: 'thread/compacted', params: {} }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'text', text_delta: '' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'system_message', state: 'DONE' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'user_input', state: 'DONE' } }, null), null);
    assert.equal(tracker.record('gemini', { event: 'step_update', step_update: { step_type: 'checkpoint', state: 'ACTIVE' } }, null), null);
    assert.equal(tracker.record('copilot', { type: 'assistant.usage', data: { inputTokens: 10 } }, null), null);
    assert.equal(tracker.record('copilot', { type: 'session.title_changed', data: { title: 'Hi' } }, null), null);

    // Deduplication increments count without creating duplicate entries.
    const again = tracker.record('codex', { type: 'item.completed', item: { id: 'i2', type: 'future_widget', query: 'another' } }, null);
    assert.equal(again?.isNew, false);
    const snap = tracker.snapshot();
    assert.equal(snap.find((e) => e.signature === 'item.completed:future_widget').count, 2);

    // Persist to disk and verify zero raw content leaked.
    const wikiFile = path.join(dir, 'provider-outputs-wiki.md');
    fs.writeFileSync(wikiFile, '# Wiki\n<!-- AUTO-FLAGGED-START -->\nold\n<!-- AUTO-FLAGGED-END -->\n', 'utf8');
    tracker.configure({ wikiPath: wikiFile });
    tracker.flush();
    const rawDisk = fs.readFileSync(path.join(dir, 'unrendered-events.json'), 'utf8');
    assert.equal(rawDisk.includes(secret), false, 'never writes prompt/content values to disk');
    const parsed = JSON.parse(rawDisk);
    assert.equal(parsed.entries.length, 9);
    const wikiDisk = fs.readFileSync(wikiFile, 'utf8');
    assert.equal(wikiDisk.includes(secret), false, 'wiki sync never leaks raw prompt/secret values');
    assert.match(wikiDisk, /`item\.completed:future_widget`/);
    assert.match(wikiDisk, /`step_update:artifact_preview`/);
  } finally {
    tracker.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('StreamEngine emits one unrendered flag per unique signature per turn when flagInChat is on', () => {
  tracker.reset();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-unrendered-engine-'));
  try {
    let flagOn = true;
    tracker.configure({ sessionDir: dir, flagInChat: () => flagOn });
    const engine = new StreamEngine({ cwd: dir });
    const events = [];
    engine.on('event', (ev) => events.push(ev));

    engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: '1', type: 'future_widget', query: 'foo' } }), 'codex');
    engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: '2', type: 'future_widget', query: 'bar' } }), 'codex');
    const flagged = events.filter((e) => e.type === 'unrendered');
    assert.equal(flagged.length, 1, 'deduplicated once per turn in chat');
    assert.equal(flagged[0].signature, 'item.completed:future_widget');

    // When flagInChat is off, nothing is emitted to chat, while the ledger still counts it.
    flagOn = false;
    engine.turnUnrendered = new Set();
    engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: '3', type: 'future_modal', name: 'x' } }), 'codex');
    assert.equal(events.filter((e) => e.type === 'unrendered').length, 1);
    assert.ok(tracker.snapshot().some((e) => e.signature === 'item.completed:future_modal'));
    engine.dispose();
  } finally {
    tracker.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

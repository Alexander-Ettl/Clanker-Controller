'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_SUBAGENTS,
  MAX_EVENTS_PER_AGENT,
  MAX_SNAPSHOT_BYTES,
  MAX_TOOL_OUTPUT_BYTES,
  truncateUtf8,
  buildSubagentSnapshot,
  hydrateSubagentLog,
} = require('../lib/subagent-snapshot.ts');

test('coalesces consecutive delta events and truncates oversized tool outputs to 4 KB', () => {
  const t0 = Date.parse('2026-12-15T20:00:00.000Z');
  const hugeToolOutput = 'line-of-log-data-🚀-'.repeat(800);
  assert.ok(Buffer.byteLength(hugeToolOutput, 'utf8') > MAX_TOOL_OUTPUT_BYTES);

  const log = [
    {
      type: 'subagent_start',
      id: 'gem-1',
      agent: 'gemini',
      model: 'gemini-4-neon',
      effort: 'high',
      description: 'Inspect stream engine',
      subagentType: 'research',
      prompt: 'Audit stream-engine.ts for subagent lifecycle.',
      launchedAt: t0,
      at: t0,
    },
    { type: 'subagent_event', id: 'gem-1', agent: 'gemini', at: t0 + 100, event: { type: 'delta', text: 'Checking ' } },
    { type: 'subagent_event', id: 'gem-1', agent: 'gemini', at: t0 + 200, event: { type: 'delta', text: 'the ' } },
    { type: 'subagent_event', id: 'gem-1', agent: 'gemini', at: t0 + 300, event: { type: 'delta', text: 'stream engine.' } },
    { type: 'subagent_event', id: 'gem-1', agent: 'gemini', at: t0 + 400, event: { type: 'tool_start', toolId: 't1', name: 'Read', command: 'extensions/chat/lib/stream-engine.ts' } },
    { type: 'subagent_event', id: 'gem-1', agent: 'gemini', at: t0 + 500, event: { type: 'tool_end', toolId: 't1', output: hugeToolOutput } },
    { type: 'subagent_end', id: 'gem-1', agent: 'gemini', at: t0 + 1200, durationMs: 1200, output: 'All lifecycle hooks verified.' },
  ];

  const snapshot = buildSubagentSnapshot(log);
  assert.equal(snapshot.length, 1);
  const [entry] = snapshot;
  assert.equal(entry.id, 'gem-1');
  assert.equal(entry.agent, 'gemini');
  assert.equal(entry.model, 'gemini-4-neon');
  assert.equal(entry.effort, 'high');
  assert.equal(entry.status, 'done');
  assert.equal(entry.durationMs, 1200);
  assert.equal(entry.prompt, 'Audit stream-engine.ts for subagent lifecycle.');

  const deltas = entry.events.filter((ev: any) => ev.type === 'delta');
  assert.equal(deltas.length, 1, 'consecutive deltas should coalesce into one event');
  assert.equal(deltas[0].text, 'Checking the stream engine.');

  const toolEnd = entry.events.find((ev: any) => ev.type === 'tool_end');
  assert.ok(toolEnd, 'tool_end preserved');
  assert.ok(Buffer.byteLength(toolEnd.output, 'utf8') <= MAX_TOOL_OUTPUT_BYTES, 'tool output truncated to <= 4 KB');
  assert.match(toolEnd.output, /\[truncated\]$/);
  // Ensure UTF-16 surrogate pairs are never split during truncation.
  assert.equal(Buffer.from(toolEnd.output, 'utf8').toString('utf8'), toolEnd.output);
});

test('enforces max 24 subagents, max 60 events per subagent, and <= 220 KB total JSON budget', () => {
  const base = Date.parse('2026-12-15T18:00:00.000Z');
  const log: Record<string, any>[] = [];

  for (let i = 0; i < 32; i++) {
    const id = `agent-${i}`;
    log.push({
      type: 'subagent_start',
      id,
      agent: ['gemini', 'claude', 'codex', 'copilot', 'grok', 'opencode'][i % 6],
      model: 'test-model',
      description: `Worker ${i}`,
      subagentType: 'research',
      prompt: `Task ${i}: ${'p'.repeat(2000)}`,
      launchedAt: base + i * 1000,
      at: base + i * 1000,
    });
    for (let e = 0; e < 85; e++) {
      log.push({
        type: 'subagent_event',
        id,
        at: base + i * 1000 + e,
        event: e % 2 === 0
          ? { type: 'tool_start', toolId: `t-${i}-${e}`, name: 'Bash', command: `echo step-${e}` }
          : { type: 'tool_end', toolId: `t-${i}-${e - 1}`, output: `out-${i}-${e}-` + 'x'.repeat(3500) },
      });
    }
    log.push({
      type: 'subagent_end',
      id,
      at: base + i * 1000 + 500,
      durationMs: 500,
      output: `Final answer ${i}: ` + 'a'.repeat(5000),
    });
  }

  const snapshot = buildSubagentSnapshot(log);
  assert.ok(snapshot.length <= MAX_SUBAGENTS, `kept at most ${MAX_SUBAGENTS} subagents (got ${snapshot.length})`);
  assert.equal(snapshot[snapshot.length - 1].id, 'agent-31', 'keeps most recent subagents');
  for (const item of snapshot) {
    assert.ok(item.events.length <= MAX_EVENTS_PER_AGENT, `each subagent keeps <= ${MAX_EVENTS_PER_AGENT} events`);
  }
  const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
  assert.ok(bytes <= MAX_SNAPSHOT_BYTES, `serialized snapshot stays <= ${MAX_SNAPSHOT_BYTES} bytes (got ${bytes})`);
});

test('hydrates historical settled agents cleanly and settles unfinished running/background agents without stuck spinners', () => {
  const t0 = Date.parse('2026-12-15T19:00:00.000Z');
  const log = [
    { type: 'subagent_start', id: 'done-1', agent: 'gemini', model: 'gemini-4-neon', effort: 'high', description: 'Done worker', subagentType: 'research', launchedAt: t0, at: t0 },
    { type: 'subagent_end', id: 'done-1', agent: 'gemini', at: t0 + 3000, durationMs: 3000, output: 'Finished cleanly.' },
    { type: 'subagent_start', id: 'fail-1', agent: 'claude', model: 'claude-opus-4-7', description: 'Failed worker', subagentType: 'review', launchedAt: t0 + 100, at: t0 + 100 },
    { type: 'subagent_end', id: 'fail-1', agent: 'claude', error: true, at: t0 + 2500, durationMs: 2400, output: 'Build failed.' },
    { type: 'subagent_status', id: 'fail-1', agent: 'claude', status: 'failed', summary: 'Exit code 1', at: t0 + 2501 },
    { type: 'subagent_start', id: 'mid-run', agent: 'codex', model: 'gpt-6.2-sol', description: 'Mid-flight worker', subagentType: 'code', launchedAt: t0 + 200, at: t0 + 200 },
    { type: 'subagent_event', id: 'mid-run', agent: 'codex', at: t0 + 500, event: { type: 'tool_start', toolId: 'open-tool', name: 'Bash', command: 'cargo test' } },
    { type: 'subagent_start', id: 'bg-1', agent: 'opencode', model: 'opencode/zen', description: 'Background ACP worker', subagentType: 'acp', external: true, launchedAt: t0 + 300, at: t0 + 300 },
    { type: 'subagent_end', id: 'bg-1', agent: 'opencode', launched: true, external: true, at: t0 + 350 },
    { type: 'subagent_start', id: 'stop-1', agent: 'grok', model: 'grok-4.7', description: 'Stopped worker', subagentType: 'research', launchedAt: t0 + 400, at: t0 + 400 },
    { type: 'subagent_status', id: 'stop-1', agent: 'grok', status: 'stopped', at: t0 + 900 },
  ];

  const snapshot = buildSubagentSnapshot(log);
  const replayed = hydrateSubagentLog(snapshot);

  // Every hydrated subagent_start must carry historical: true so the webview never treats it as a new live spawn.
  const starts = replayed.filter((e: any) => e.type === 'subagent_start');
  assert.equal(starts.length, 5);
  for (const s of starts) {
    assert.equal(s.historical, true, `hydrated start for ${s.id} must have historical: true`);
  }

  // Unfinished tool_start from mid-flight crash must be marked done: true so tool cards never spin forever.
  const midTool = replayed.find((e: any) => e.type === 'subagent_event' && e.id === 'mid-run' && e.event?.toolId === 'open-tool');
  assert.equal(midTool?.event?.done, true, 'unmatched tool_start hydrated with done: true');

  // Re-reducing the hydrated replay must yield ONLY settled statuses (never running or background).
  const roundTripped = buildSubagentSnapshot(replayed);
  const statusById = Object.fromEntries(roundTripped.map((a: any) => [a.id, a.status]));
  assert.deepEqual(statusById, {
    'done-1': 'done',
    'fail-1': 'failed',
    'mid-run': 'ended',
    'bg-1': 'ended',
    'stop-1': 'stopped',
  });
  const failEntry = roundTripped.find((a: any) => a.id === 'fail-1');
  assert.equal(failEntry?.errorSummary, 'Exit code 1');
});

test('multi-provider round-trip preserves Gemini, Claude, Codex, Copilot, Grok, and ACP providers (OpenCode, Goose, Cline, Kimi)', () => {
  const base = Date.parse('2026-12-15T20:10:00.000Z');
  const providers = [
    { id: 'p-gemini', agent: 'gemini', model: 'gemini-4-neon', effort: 'high', desc: 'Gemini Neon researcher', type: 'research', external: false },
    { id: 'p-claude', agent: 'claude', model: 'claude-opus-4-7', effort: 'high', desc: 'Claude Opus reviewer', type: 'council', external: true },
    { id: 'p-codex', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', desc: 'Codex Sol verifier', type: 'council', external: true },
    { id: 'p-copilot', agent: 'copilot', model: 'gpt-5.4', effort: '', desc: 'Copilot PR auditor', type: 'review', external: true },
    { id: 'p-grok', agent: 'grok', model: 'grok-4.7', effort: '', desc: 'Grok fast scanner', type: 'research', external: true },
    { id: 'p-opencode', agent: 'opencode', model: 'opencode/big-pickle', effort: '', desc: 'OpenCode ACP runner', type: 'acp', external: true },
    { id: 'p-goose', agent: 'goose', model: 'goose-default', effort: '', desc: 'Goose ACP runner', type: 'acp', external: true },
    { id: 'p-cline', agent: 'cline', model: 'cline-agent', effort: '', desc: 'Cline ACP runner', type: 'acp', external: true },
    { id: 'p-kimi', agent: 'kimi', model: 'kimi-k2.5', effort: '', desc: 'Kimi ACP runner', type: 'acp', external: true },
  ];

  const log: Record<string, any>[] = [];
  providers.forEach((p, idx) => {
    const startAt = base + idx * 500;
    log.push({
      type: 'subagent_start',
      id: p.id,
      agent: p.agent,
      model: p.model,
      ...(p.effort ? { effort: p.effort } : {}),
      description: p.desc,
      subagentType: p.type,
      prompt: `Verify ${p.agent} subagent persistence.`,
      ...(p.external ? { external: true } : {}),
      launchedAt: startAt,
      at: startAt,
    });
    log.push({
      type: 'subagent_event',
      id: p.id,
      agent: p.agent,
      at: startAt + 120,
      event: { type: 'tool_start', toolId: `tool-${idx}`, name: 'Read', file: `src/${p.agent}.ts` },
    });
    log.push({
      type: 'subagent_event',
      id: p.id,
      agent: p.agent,
      at: startAt + 220,
      event: { type: 'tool_end', toolId: `tool-${idx}`, output: `OK from ${p.agent}` },
    });
    log.push({
      type: 'subagent_end',
      id: p.id,
      agent: p.agent,
      ...(p.external ? { external: true } : {}),
      at: startAt + 400,
      durationMs: 400,
      output: `Report from ${p.agent}`,
    });
  });

  const persisted = buildSubagentSnapshot(log);
  assert.equal(persisted.length, providers.length);

  const reloadedJson = JSON.parse(JSON.stringify(persisted));
  const hydratedLog = hydrateSubagentLog(reloadedJson);
  const reSnapshotted = buildSubagentSnapshot(hydratedLog);

  assert.equal(reSnapshotted.length, providers.length);
  for (let i = 0; i < providers.length; i++) {
    const expected = providers[i];
    const actual = reSnapshotted[i];
    assert.equal(actual.id, expected.id);
    assert.equal(actual.agent, expected.agent);
    assert.equal(actual.model, expected.model);
    assert.equal(actual.effort || '', expected.effort);
    assert.equal(actual.description, expected.desc);
    assert.equal(actual.subagentType, expected.type);
    assert.equal(Boolean(actual.external), expected.external);
    assert.equal(actual.status, 'done');
    assert.equal(actual.durationMs, 400);
    assert.equal(actual.output, `Report from ${expected.agent}`);
    assert.equal(actual.events.length, 2);
  }
});

test('subagent_settle settles foreground running agents while leaving external agents alone', () => {
  const t0 = Date.parse('2026-12-15T20:20:00.000Z');
  const log = [
    { type: 'subagent_start', id: 'fg', agent: 'gemini', description: 'Foreground', launchedAt: t0, at: t0 },
    { type: 'subagent_start', id: 'ext', agent: 'opencode', description: 'External', external: true, launchedAt: t0 + 10, at: t0 + 10 },
    { type: 'subagent_settle', at: t0 + 1000, interrupted: true },
  ];
  const snapshot = buildSubagentSnapshot(log);
  assert.equal(snapshot.find((a: any) => a.id === 'fg')?.status, 'stopped');
  assert.equal(snapshot.find((a: any) => a.id === 'ext')?.status, 'running');

  const hydrated = buildSubagentSnapshot(hydrateSubagentLog(snapshot));
  assert.equal(hydrated.find((a: any) => a.id === 'fg')?.status, 'stopped');
  assert.equal(hydrated.find((a: any) => a.id === 'ext')?.status, 'ended');
});

test('truncateUtf8 respects byte cap and avoids invalid surrogate cuts', () => {
  const input = '😀'.repeat(30); // 120 UTF-8 bytes
  const cut = truncateUtf8(input, 48);
  assert.ok(Buffer.byteLength(cut, 'utf8') <= 48);
  assert.equal(Buffer.from(cut, 'utf8').toString('utf8'), cut);
});

test('the byte budget trims to the same events and sizes that measuring every agent again would give', () => {
  const log: any[] = [];
  for (let a = 0; a < 6; a++) {
    log.push({ type: 'subagent_start', id: `a${a}`, agent: 'claude', at: 1 });
    for (let i = 0; i < 40 + a * 13; i++) log.push({ type: 'subagent_event', id: `a${a}`, at: 2 + i, event: { type: 'tool_start', toolId: `t${i}`, name: 'Bash', detail: `ü${'x'.repeat((i * 37) % 300)}` } });
  }
  const full = buildSubagentSnapshot(log, { maxBytes: 10_000_000 });
  const size = (agents: any[]) => Buffer.byteLength(JSON.stringify(agents));
  // The straightforward version: cut a quarter of the longest list, measure everything again.
  for (const maxBytes of [60_000, 30_000, 12_000, 3000]) {
    const want = structuredClone(full);
    while (size(want) + 1 > maxBytes) {
      const longest = want.reduce((best: any, agent: any) => (agent.events.length > best.events.length ? agent : best));
      if (!longest.events.length) break;
      longest.events.splice(0, Math.max(1, Math.ceil(longest.events.length * 0.25)));
    }
    const got = buildSubagentSnapshot(log, { maxBytes });
    assert.ok(size(got) <= maxBytes);
    assert.deepEqual(got.map((agent: any) => agent.events), want.map((agent: any) => agent.events), `budget ${maxBytes}`);
  }
});

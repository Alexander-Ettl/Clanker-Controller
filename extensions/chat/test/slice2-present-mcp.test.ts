'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

const reactionMcp = require('../lib/reaction-mcp.ts');
const { ToolSignalSniffer, sniffToolOutput } = require('../lib/tool-signal-sniffer.ts');
const { StreamEngine, normalizeEvents } = require('../lib/stream-engine.ts');

test('reaction-mcp exports clanker_present constants, compact schema, and friendly react cue', () => {
  assert.equal(reactionMcp.PRESENT_TOOL_NAME, 'clanker_present');
  assert.equal(reactionMcp.QUALIFIED_PRESENT_TOOL, 'mcp__clanker__clanker_present');
  assert.equal(reactionMcp.PRESENT_TOOL_RE.test('mcp__clanker__clanker_present'), true);
  assert.equal(reactionMcp.PRESENT_TOOL_RE.test('mcp__custom__present'), true);
  assert.equal(reactionMcp.PRESENT_TOOL_RE.test('mcp__clanker__react'), false);
  assert.equal(reactionMcp.PRESENT_TOOL_RE.test('represent'), false);

  // React tool description no longer discourages natural tapbacks
  assert.equal(/use it sparingly/i.test(reactionMcp.TOOL.description), false);

  // tools/list always advertises react + clanker_present
  const baseTools = reactionMcp.handle({ id: 1, method: 'tools/list' }, {}).tools;
  assert.deepEqual(baseTools.map((t: any) => t.name), ['react', 'clanker_present']);
  const ctlTools = reactionMcp.handle(
    { id: 2, method: 'tools/list' },
    { CLANKER_CTL_TOKEN: 'tok', CLANKER_CTL_SOCKET: '/tmp/clanker.sock' },
  ).tools;
  assert.deepEqual(ctlTools.map((t: any) => t.name), ['react', 'clanker_present', 'clanker_inspect', 'clanker_apply']);

  // Compact lazy schema lists the 10 allowed kinds and never 'secure'
  const kinds = reactionMcp.PRESENT_TOOL.inputSchema.properties.kind.enum;
  assert.deepEqual(kinds, ['chart', 'plot', 'calc', 'metric', 'compare', 'map', 'flowchart', 'timeline', 'diff', 'checklist', 'group']);
  assert.equal(kinds.includes('secure'), false);
});

test('clanker_present validates all kinds and returns lazy 1-line schema hints on error', () => {
  const validCases: Array<{ kind: string; title?: string; spec: Record<string, unknown> }> = [
    { kind: 'chart', title: 'Latency', spec: { variant: 'bar', data: [{ label: 'v1', value: 180 }, { label: 'v2', value: 42 }] } },
    { kind: 'chart', spec: { variant: 'line', labels: ['v1', 'v2'], series: [{ name: 'p95', values: [180, 42] }] } },
    { kind: 'plot', spec: { domain: [0, 10], curves: [{ label: 'sin(x)', expr: 'sin(x)' }] } },
    { kind: 'calc', spec: { inputs: [{ name: 'x', label: 'X', min: 1, max: 10, value: 5 }], outputs: [{ label: '2x', expr: '2*x' }] } },
    { kind: 'metric', spec: { items: [{ label: 'p95', value: '42 ms', delta: '-77%', trend: 'up' }] } },
    { kind: 'compare', spec: { columns: [{ label: 'Rust' }, { label: 'TS' }], rows: [{ feature: 'Zero copy', values: [true, false] }] } },
    { kind: 'flowchart', spec: { nodes: [{ id: 'a', label: 'Start' }, { id: 'b', label: 'End' }], edges: [['a', 'b']] } },
    { kind: 'map', spec: { route: true, pins: [{ label: 'Marienplatz', lat: 48.1371, lng: 11.5754 }] } },
    { kind: 'timeline', spec: { events: [{ label: 'Kickoff', start: '2026-01-01' }] } },
    { kind: 'timeline', spec: { tracks: [{ label: 'Backend', items: [{ label: 'API', start: '2026-01-01' }] }] } },
    { kind: 'diff', spec: { before: 'old line', after: 'new line' } },
    { kind: 'diff', spec: { hunks: [{ header: '@@ -1 +1 @@', lines: ['-old', '+new'] }] } },
    { kind: 'checklist', spec: { items: [{ label: 'Run cargo test', done: true }] } },
    { kind: 'group', spec: { layout: 'grid', items: [{ type: 'metric', items: [{ label: 'OK', value: '100%' }] }] } },
  ];

  for (const args of validCases) {
    const res = reactionMcp.handle({
      id: 10,
      method: 'tools/call',
      params: { name: 'clanker_present', arguments: args },
    });
    assert.equal(res.isError, undefined, `expected valid ${args.kind}`);
    assert.equal(res.content[0].text, 'Rendered visual block inline.');
  }

  // Lazy schema-on-error: missing required fields produce a single-line repair hint
  const invalidCases = [
    { args: { kind: 'chart', spec: {} }, mustMention: 'labels' },
    { args: { kind: 'compare', spec: { columns: [{ label: 'A' }] } }, mustMention: 'rows' },
    { args: { kind: 'metric', spec: { items: [] } }, mustMention: 'items' },
    { args: { kind: 'plot', spec: {} }, mustMention: 'curves' },
    { args: { kind: 'calc', spec: { inputs: [{ name: 'x' }] } }, mustMention: 'outputs' },
    { args: { kind: 'flowchart', spec: { nodes: [] } }, mustMention: 'edges' },
    { args: { kind: 'map', spec: {} }, mustMention: 'pins' },
    { args: { kind: 'timeline', spec: {} }, mustMention: 'tracks' },
    { args: { kind: 'diff', spec: { before: 'only before' } }, mustMention: 'hunks' },
    { args: { kind: 'checklist', spec: {} }, mustMention: 'items' },
    { args: { kind: 'group', spec: {} }, mustMention: 'items' },
  ];

  for (const { args, mustMention } of invalidCases) {
    const res = reactionMcp.handle({
      id: 20,
      method: 'tools/call',
      params: { name: 'clanker_present', arguments: args },
    });
    assert.equal(res.isError, true, `expected error for invalid ${args.kind}`);
    const text = String(res.content[0].text);
    assert.equal(text.includes('\n'), false, 'lazy schema hint should stay 1 line');
    assert.ok(text.includes(mustMention), `hint "${text}" should mention "${mustMention}"`);
  }

  // Rejects `secure` and prototype-pollution keys
  const secureTop = reactionMcp.validatePresentArgs({ kind: 'secure', spec: {} });
  assert.equal(secureTop.ok, false);
  const secureNested = reactionMcp.validatePresentArgs({
    kind: 'group',
    spec: { items: [{ type: 'secure' }] },
  });
  assert.equal(secureNested.ok, false);

  const protoPayload = JSON.parse('{"kind":"metric","spec":{"__proto__":{"polluted":true},"items":[{"label":"x","value":"1"}]}}');
  assert.equal(reactionMcp.validatePresentArgs(protoPayload).ok, false);
  const ctorPayload = JSON.parse('{"kind":"metric","spec":{"items":[{"constructor":"bad","label":"x","value":"1"}]}}');
  assert.equal(reactionMcp.validatePresentArgs(ctorPayload).ok, false);
  assert.equal(reactionMcp.presentSchemaHint('chart').includes('chart spec:'), true);
});

test('ToolSignalSniffer detects benchmark, table, compare, coords, diff, and ignores plain output', () => {
  // Plain build/test output
  const plain = sniffToolOutput('Compiling clanker-stream v0.6.2\ntest result: ok. 48 passed; 0 failed; finished in 0.04s\n');
  assert.deepEqual(plain, {
    hasBenchmarkDelta: false,
    hasNumericTable: false,
    hasCoords: false,
    hasDiffRedline: false,
    suggestedBlock: null,
  });

  // Benchmark delta
  const bench = sniffToolOutput('p95 latency: 410ms -> 82ms (-80%)\nThroughput: 3.4x faster\n');
  assert.equal(bench.hasBenchmarkDelta, true);
  assert.equal(bench.suggestedBlock, 'metric');

  // Before / After across separate tool outputs
  const multi = new ToolSignalSniffer();
  multi.observeToolOutput('Before: 1.4 MB\n');
  multi.observeToolOutput('After: 620 KB\n');
  assert.equal(multi.observations, 2);
  assert.equal(multi.summary().hasBenchmarkDelta, true);
  assert.equal(multi.summary().suggestedBlock, 'metric');
  multi.reset();
  assert.equal(multi.observations, 0);
  assert.equal(multi.summary().suggestedBlock, null);

  // Markdown pipe numeric table
  const pipe = sniffToolOutput('| Release | p95 ms |\n|---|---|\n| v1.0 | 182 |\n| v2.0 | 84 |\n| v2.6 | 42 |\n');
  assert.equal(pipe.hasNumericTable, true);
  assert.equal(pipe.suggestedBlock, 'chart');

  // CSV & TSV numeric tables
  const csv = sniffToolOutput('model,latency,cost\nsonnet,420,3.0\nopus,890,15.0\nhaiku,140,0.8\n');
  assert.equal(csv.hasNumericTable, true);
  assert.equal(csv.suggestedBlock, 'chart');

  const tsv = sniffToolOutput('step\tms\nparse\t12\nrender\t18\nflush\t4\n');
  assert.equal(tsv.hasNumericTable, true);
  assert.equal(tsv.suggestedBlock, 'chart');

  // Comparison matrix table
  const compare = sniffToolOutput('| Feature | SVG | Iframe |\n|---|---|---|\n| Strict CSP | yes | yes |\n| Zero CDN | ✓ | — |\n| Offline | true | false |\n');
  assert.equal(compare.hasNumericTable, false);
  assert.equal(compare.suggestedBlock, 'compare');

  // Coordinate pairs (JSON & bare)
  const jsonCoords = sniffToolOutput('{"lat": 48.1371, "lng": 11.5754}\n{"lat": 48.1497, "lng": 11.5679}\n');
  assert.equal(jsonCoords.hasCoords, true);
  assert.equal(jsonCoords.suggestedBlock, 'map');

  const bareCoords = sniffToolOutput('48.1371, 11.5754\n48.1642, 11.6056\n');
  assert.equal(bareCoords.hasCoords, true);
  assert.equal(bareCoords.hasNumericTable, false);
  assert.equal(bareCoords.suggestedBlock, 'map');

  // Single coordinate is not enough
  assert.equal(sniffToolOutput('48.1371, 11.5754\n').hasCoords, false);

  // Unified diff & clause redline
  const diff = sniffToolOutput('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n');
  assert.equal(diff.hasDiffRedline, true);
  assert.equal(diff.suggestedBlock, 'diff');

  const redline = sniffToolOutput('Original clause: Payment is due within 30 days of invoice.\nRevised clause: Payment is due within 60 days of invoice.\n');
  assert.equal(redline.hasDiffRedline, true);
  assert.equal(redline.suggestedBlock, 'diff');

  // Bounded O(1) scan speed on large stdout (128 KiB)
  const huge = 'plain log line without signals\n'.repeat(4500);
  const sniffer = new ToolSignalSniffer();
  const t0 = performance.now();
  sniffer.observeToolOutput(huge);
  const elapsedMs = performance.now() - t0;
  assert.equal(sniffer.summary().suggestedBlock, null);
  assert.ok(elapsedMs < 25, `expected bounded scan to stay fast, took ${elapsedMs.toFixed(2)}ms`);
});

test('StreamEngine allows clanker_present alongside react and suppresses tool cards into clanker-ui deltas', () => {
  const on = new StreamEngine({ cwd: process.cwd(), permissionMode: 'ask', interactive: true, promptReactions: () => true });
  const cmd = on.commandFor('claude', 'hi', [], { model: 'claude-sonnet-4-6' });
  const allowIdx = cmd.args.indexOf('--allowedTools');
  assert.ok(allowIdx >= 0);
  assert.equal(cmd.args[allowIdx + 1], 'mcp__clanker__react');
  assert.equal(cmd.args[allowIdx + 2], 'mcp__clanker__clanker_present');
  assert.ok(allowIdx + 2 < cmd.args.indexOf('--model'));

  // 1. Invalid call: suppresses tool_start, emits NO delta, and suppresses error tool_end
  const engine = new StreamEngine({ cwd: process.cwd() });
  const seen: any[] = [];
  engine.on('event', (ev: any) => seen.push(ev));

  const badAssistant = {
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', id: 'p-bad', name: 'mcp__clanker__clanker_present', input: { kind: 'chart', spec: {} } },
      ],
    },
  };
  for (const ev of normalizeEvents(badAssistant, 'claude') as any[]) {
    engine.dispatchNormalizedEvent(ev, badAssistant, 'claude');
  }
  engine.dispatchNormalizedEvent({ type: 'tool_end', toolId: 'p-bad', output: 'Missing chart data.', error: true, agent: 'claude' }, {}, 'claude');
  assert.equal(seen.length, 0, 'invalid clanker_present and its error tool_end must stay silent');

  // 2. Valid retry: emits intro text + fenced ```clanker-ui delta, suppresses tool_start and tool_end
  const goodAssistant = {
    type: 'assistant',
    message: {
      content: [
        { type: 'text', text: 'Here is the comparison:' },
        {
          type: 'tool_use',
          id: 'p-ok',
          name: 'mcp__clanker__clanker_present',
          input: {
            kind: 'chart',
            title: 'Latency',
            spec: { variant: 'bar', data: [{ label: 'Before', value: 410 }, { label: 'After', value: 82 }] },
          },
        },
      ],
    },
  };
  for (const ev of normalizeEvents(goodAssistant, 'claude') as any[]) {
    engine.dispatchNormalizedEvent(ev, goodAssistant, 'claude');
  }
  engine.dispatchNormalizedEvent({ type: 'tool_end', toolId: 'p-ok', output: 'Rendered visual block inline.', agent: 'claude' }, {}, 'claude');

  assert.equal(seen.some((e) => e.type === 'tool_start' || e.type === 'tool_end'), false);
  const deltas = seen.filter((e) => e.type === 'delta');
  assert.equal(deltas.length, 2);
  assert.equal(deltas[0].text, 'Here is the comparison:');
  assert.equal(deltas[1].suppressedToolId, undefined);
  assert.ok(deltas[1].text.startsWith('\n\n```clanker-ui\n'));
  assert.ok(deltas[1].text.endsWith('\n```\n\n'));
  const json = deltas[1].text.replace(/^\n\n```clanker-ui\n/, '').replace(/\n```\n\n$/, '');
  const parsed = JSON.parse(json);
  assert.equal(parsed.type, 'chart');
  assert.equal(parsed.title, 'Latency');
});

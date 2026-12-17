'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');

const reactionMcp = require('../lib/reaction-mcp.ts');
const { AcpClient, mapSessionUpdateEvents, mergeReactionMcpServer } = require('../lib/acp-bridge.ts');
const { StreamEngine, normalizeEvents } = require('../lib/stream-engine.ts');
const { RustStreamEngine } = require('../lib/rust-engine.ts');

function createMockAcpHarness({ capabilities = { loadSession: true } }: { capabilities?: Record<string, unknown> } = {}) {
  const toAgent = new PassThrough();
  const fromAgent = new PassThrough();
  const sent: Array<Record<string, any>> = [];
  let buf = '';
  const sendFromAgent = (msg: Record<string, unknown>) => {
    fromAgent.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  };
  let onPrompt: ((req: Record<string, any>) => void) | null = null;
  toAgent.setEncoding('utf8');
  toAgent.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      sent.push(msg);
      if (msg.method === 'initialize') {
        sendFromAgent({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: capabilities, agentInfo: { name: 'mock-acp' } } });
      } else if (msg.method === 'session/new') {
        sendFromAgent({ id: msg.id, result: { sessionId: 'acp-sess-1' } });
      } else if (msg.method === 'session/load') {
        sendFromAgent({ id: msg.id, result: { sessionId: msg.params?.sessionId || 'acp-sess-loaded' } });
      } else if (msg.method === 'session/prompt') {
        if (onPrompt) onPrompt(msg);
        else sendFromAgent({ id: msg.id, result: { stopReason: 'end_turn' } });
      }
    }
  });
  return {
    stdin: toAgent,
    stdout: fromAgent,
    sent,
    sendFromAgent,
    setOnPrompt(fn: (req: Record<string, any>) => void) { onPrompt = fn; },
  };
}

test('reactionMcpEntry returns ACP v1 stdio MCP descriptor with defaults and overrides', () => {
  const def = reactionMcp.reactionMcpEntry();
  assert.deepEqual(def, {
    name: 'clanker',
    command: process.execPath,
    args: [require.resolve('../lib/reaction-mcp.ts')],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
  });

  const custom = reactionMcp.reactionMcpEntry({ execPath: '/usr/bin/node', script: '/opt/clanker/reaction-mcp.js' });
  assert.deepEqual(custom, {
    name: 'clanker',
    command: '/usr/bin/node',
    args: ['/opt/clanker/reaction-mcp.js'],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
  });
});

test('extractInlineReaction and stripInlineReactBlocks handle valid, mixed, malformed, and non-emoji blocks safely', () => {
  // Leading react block + prose
  const lead = '```clanker-ui\n{"type":"react","emoji":"👍"}\n```\n\nOn it right away.';
  assert.deepEqual(reactionMcp.extractInlineReaction(lead), {
    emoji: '👍',
    cleaned: 'On it right away.',
  });
  assert.equal(reactionMcp.stripInlineReactBlocks(lead), 'On it right away.');

  // Multi-codepoint single grapheme emoji (ZWJ / skin tone / flag)
  assert.equal(reactionMcp.extractInlineReaction('```clanker-ui\n{"type":"react","emoji":"👩‍💻"}\n```').emoji, '👩‍💻');
  assert.equal(reactionMcp.extractInlineReaction('```clanker-ui\n{"type":"react","emoji":"👍🏽"}\n```').emoji, '👍🏽');
  assert.equal(reactionMcp.extractInlineReaction('```clanker-ui\n{"type":"react","emoji":"🇦🇹"}\n```').emoji, '🇦🇹');

  // Standalone react block strips cleanly to empty string
  assert.deepEqual(
    reactionMcp.extractInlineReaction('```clanker-ui\n{"type":"react","emoji":"🎉"}\n```'),
    { emoji: '🎉', cleaned: '' },
  );

  // Mixed react + chart blocks: strips react, collapses blank lines, keeps chart 100% intact
  const mixed = [
    'Here are the results:',
    '',
    '```clanker-ui',
    '{"type":"react","emoji":"👀"}',
    '```',
    '',
    '```clanker-ui',
    '{"type":"chart","variant":"bar","data":[{"label":"v1","value":120},{"label":"v2","value":45}]}',
    '```',
  ].join('\n');
  const mixedRes = reactionMcp.extractInlineReaction(mixed);
  assert.equal(mixedRes.emoji, '👀');
  assert.equal(
    mixedRes.cleaned,
    'Here are the results:\n\n```clanker-ui\n{"type":"chart","variant":"bar","data":[{"label":"v1","value":120},{"label":"v2","value":45}]}\n```',
  );

  // Multiple valid react blocks: first emoji wins, all valid react blocks stripped
  const multi = '```clanker-ui\n{"type":"react","emoji":"👍"}\n```\n\nDone!\n\n```clanker-ui\n{"type":"react","emoji":"🎉"}\n```';
  assert.deepEqual(reactionMcp.extractInlineReaction(multi), { emoji: '👍', cleaned: 'Done!' });

  // Malformed JSON is left completely untouched
  const malformed = 'Intro\n\n```clanker-ui\n{"type":"react","emoji":\n```';
  assert.deepEqual(reactionMcp.extractInlineReaction(malformed), { emoji: '', cleaned: malformed });

  // Non-emoji strings & multi-emoji strings are rejected and left untouched
  for (const badEmoji of ['ok', ':thumbsup:', '👍👍', '']) {
    const md = `Hello\n\n\`\`\`clanker-ui\n{"type":"react","emoji":"${badEmoji}"}\n\`\`\``;
    assert.deepEqual(reactionMcp.extractInlineReaction(md), { emoji: '', cleaned: md });
  }

  // Non-react clanker-ui block only is untouched verbatim
  const chartOnly = '```clanker-ui\n{"type":"metric","items":[{"label":"p95","value":"42ms"}]}\n```\n';
  assert.deepEqual(reactionMcp.extractInlineReaction(chartOnly), { emoji: '', cleaned: chartOnly });
});

test('AcpClient passes clanker MCP server when promptReactions is enabled without duplicating', async () => {
  // Enabled via constructor option
  const harnessOn = createMockAcpHarness();
  const clientOn = new AcpClient({
    agent: 'acp:mock',
    cwd: '/work',
    stdin: harnessOn.stdin,
    stdout: harnessOn.stdout,
    promptReactions: true,
  });
  try {
    await clientOn.newSession({
      cwd: '/work',
      mcpServers: [{ name: 'docs', command: 'npx', args: ['docs-mcp'], env: [] }],
    });
    const newReq = harnessOn.sent.find((m) => m.method === 'session/new');
    assert.ok(newReq);
    assert.equal(newReq.params.mcpServers.length, 2);
    assert.equal(newReq.params.mcpServers[0].name, 'docs');
    assert.deepEqual(newReq.params.mcpServers[1], reactionMcp.reactionMcpEntry());

    // Passing an existing 'clanker' server does NOT duplicate it
    await clientOn.loadSession('acp-sess-old', {
      cwd: '/work',
      mcpServers: [{ name: 'clanker', command: '/custom/node', args: ['/custom.js'], env: [] }],
    });
    const loadReq = harnessOn.sent.find((m) => m.method === 'session/load');
    assert.ok(loadReq);
    assert.equal(loadReq.params.mcpServers.length, 1);
    assert.equal(loadReq.params.mcpServers[0].command, '/custom/node');
  } finally {
    clientOn.dispose();
  }

  // Disabled by default (and overrideable per prompt/ensureSession call)
  const harnessOff = createMockAcpHarness();
  const clientOff = new AcpClient({
    agent: 'acp:mock',
    cwd: '/work',
    stdin: harnessOff.stdin,
    stdout: harnessOff.stdout,
  });
  try {
    await clientOff.newSession({ cwd: '/work' });
    const reqOff = harnessOff.sent.find((m) => m.method === 'session/new');
    assert.deepEqual(reqOff?.params.mcpServers, []);
  } finally {
    clientOff.dispose();
  }

  // Pure helper deduplication check
  const merged = mergeReactionMcpServer([{ name: 'clanker', command: 'x', args: [], env: [] }], true);
  assert.equal(merged.length, 1);
});

test('ACP bridge intercepts reaction and clanker_present tool_call/tool_call_update notifications and suppresses raw tool cards', async () => {
  const harness = createMockAcpHarness();
  const client = new AcpClient({
    agent: 'acp:opencode',
    cwd: '/work',
    stdin: harness.stdin,
    stdout: harness.stdout,
    promptReactions: true,
  });
  const events: Array<Record<string, any>> = [];
  client.on('event', (ev: Record<string, any>) => events.push(ev));

  harness.setOnPrompt((req) => {
    const sid = req.params.sessionId;
    // 1. Reaction tool call via _meta.toolName + follow-up completed tool_call_update (without title/_meta)
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-react-1',
          title: 'mcp__clanker__react',
          status: 'in_progress',
          rawInput: { emoji: '👍' },
          _meta: { toolName: 'mcp__clanker__react' },
        },
      },
    });
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-react-1',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'Reacted 👍' } }],
        },
      },
    });

    // 2. Bare `react` title with deferred rawInput arriving only on tool_call_update
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-react-2',
          title: 'react',
          status: 'pending',
        },
      },
    });
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-react-2',
          status: 'completed',
          rawInput: { emoji: '🎉' },
        },
      },
    });

    // 3. clanker_present tool call -> emits clean fenced clanker-ui delta, suppresses tool_start & tool_end
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-present-1',
          title: 'mcp__clanker__clanker_present',
          status: 'in_progress',
          rawInput: {
            kind: 'metric',
            spec: { items: [{ label: 'Tests', value: '100%' }] },
          },
        },
      },
    });
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-present-1',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'Rendered visual block inline.' } }],
        },
      },
    });

    // 4. Normal non-reaction tool call still renders normally
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-read-1',
          kind: 'read',
          title: 'Read react.tsx',
          status: 'completed',
        },
      },
    });

    harness.sendFromAgent({ id: req.id, result: { stopReason: 'end_turn' } });
  });

  try {
    await client.prompt('Check status');
    const reactions = events.filter((e) => e.type === 'reaction');
    assert.deepEqual(reactions, [
      { type: 'reaction', toolId: 'tc-react-1', emoji: '👍', agent: 'acp:opencode' },
      { type: 'reaction', toolId: 'tc-react-2', emoji: '🎉', agent: 'acp:opencode' },
    ]);

    const deltas = events.filter((e) => e.type === 'delta');
    assert.equal(deltas.length, 1);
    assert.ok(deltas[0].text.includes('```clanker-ui\n'));
    assert.ok(deltas[0].text.includes('"type":"metric"'));

    const toolEvents = events.filter((e) => e.type === 'tool_start' || e.type === 'tool_progress' || e.type === 'tool_end');
    assert.deepEqual(toolEvents.map((e) => [e.type, e.toolId]), [
      ['tool_start', 'tc-read-1'],
      ['tool_end', 'tc-read-1'],
    ]);
  } finally {
    client.dispose();
  }

  // Pure mapper check for channel-style __add_reaction
  const mapped = mapSessionUpdateEvents({
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-slack',
      title: 'mcp__slack__add_reaction',
      status: 'completed',
      rawInput: { reaction: '👀' },
    },
  }, { agent: 'acp:custom' });
  assert.deepEqual(mapped, [{ type: 'reaction', toolId: 'tc-slack', emoji: '👀', agent: 'acp:custom' }]);
});

test('StreamEngine supports reactions across Claude, Copilot, and inline fallback for Gemini, Codex, and Grok', () => {
  // 1. Copilot passes --additional-mcp-config only when promptReactions is enabled
  const copilotOff = new StreamEngine({ cwd: process.cwd(), models: { copilot: 'gpt-5' } });
  const copilotOn = new StreamEngine({ cwd: process.cwd(), models: { copilot: 'gpt-5' }, promptReactions: () => true });
  try {
    const argsOff = copilotOff.commandFor('copilot', 'Fix bug', [], { model: 'gpt-5' }).args;
    assert.equal(argsOff.includes('--additional-mcp-config'), false);

    const argsOn = copilotOn.commandFor('copilot', 'Fix bug', [], { model: 'gpt-5' }).args;
    const mcpIdx = argsOn.indexOf('--additional-mcp-config');
    assert.ok(mcpIdx >= 0, 'Copilot should receive --additional-mcp-config when promptReactions is on');
    assert.ok(argsOn[mcpIdx + 1].startsWith('@'), 'Copilot config path must use @file syntax');
    const cfgPath = argsOn[mcpIdx + 1].slice(1);
    const parsedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(parsedCfg.mcpServers.clanker.args[0], require.resolve('../lib/reaction-mcp.ts'));

    // Copilot MCP tool.execution_start for clanker/react becomes reaction and suppresses tool_end
    const copilotEvents: Array<Record<string, any>> = [];
    copilotOn.on('event', (ev: Record<string, any>) => copilotEvents.push(ev));
    for (const ev of normalizeEvents({
      type: 'tool.execution_start',
      data: { toolCallId: 'cp-r1', mcpServerName: 'clanker', mcpToolName: 'react', toolName: 'react', arguments: { emoji: '🔥' } },
    }, 'copilot') as any[]) {
      copilotOn.dispatchNormalizedEvent(ev, {}, 'copilot');
    }
    copilotOn.dispatchNormalizedEvent({ type: 'tool_end', toolId: 'cp-r1', output: 'Reacted 🔥', error: false, diff: '', agent: 'copilot' }, {}, 'copilot');
    assert.deepEqual(copilotEvents, [{ type: 'reaction', toolId: 'cp-r1', emoji: '🔥', agent: 'copilot' }]);

    // 2. Non-MCP streaming CLI (Codex / Gemini): inline react block split across incremental deltas
    const engine = new StreamEngine({ cwd: process.cwd(), promptReactions: () => true });
    const seen: Array<Record<string, any>> = [];
    engine.on('event', (ev: Record<string, any>) => seen.push(ev));

    engine.dispatchNormalizedEvent({ type: 'delta', text: '```clanker-ui\n', model: 'codex', agent: 'codex' }, {}, 'codex');
    engine.dispatchNormalizedEvent({ type: 'delta', text: '{"type":"react","emoji":"👀"}\n', model: 'codex', agent: 'codex' }, {}, 'codex');
    engine.dispatchNormalizedEvent({ type: 'delta', text: '```\n\nLooking into that now.', model: 'codex', agent: 'codex' }, {}, 'codex');
    engine.dispatchNormalizedEvent({ type: 'turn_complete', agent: 'codex' }, {}, 'codex');

    assert.deepEqual(seen.filter((e) => e.type === 'reaction'), [{ type: 'reaction', emoji: '👀', agent: 'codex' }]);
    assert.deepEqual(seen.filter((e) => e.type === 'delta').map((e) => e.text), ['Looking into that now.']);

    // 3. Non-MCP single-block CLI (Gemini / Grok): inline react block + chart block preserved
    const gemSeen: Array<Record<string, any>> = [];
    const gemEngine = new StreamEngine({ cwd: process.cwd(), promptReactions: () => true });
    gemEngine.on('event', (ev: Record<string, any>) => gemSeen.push(ev));
    const gemBody = '```clanker-ui\n{"type":"react","emoji":"🚀"}\n```\n\nDone!\n\n```clanker-ui\n{"type":"chart","data":[{"label":"A","value":1}]}\n```';
    gemEngine.dispatchNormalizedEvent({ type: 'delta', text: gemBody, model: 'gemini', agent: 'gemini' }, {}, 'gemini');
    gemEngine.dispatchNormalizedEvent({ type: 'turn_complete', agent: 'gemini' }, {}, 'gemini');

    assert.deepEqual(gemSeen.filter((e) => e.type === 'reaction'), [{ type: 'reaction', emoji: '🚀', agent: 'gemini' }]);
    assert.deepEqual(
      gemSeen.filter((e) => e.type === 'delta').map((e) => e.text),
      ['Done!\n\n```clanker-ui\n{"type":"chart","data":[{"label":"A","value":1}]}\n```'],
    );

    // 4. Unclosed malformed clanker-ui block is flushed untouched on turn_complete (never lost)
    const flushSeen: Array<Record<string, any>> = [];
    const flushEngine = new StreamEngine({ cwd: process.cwd() });
    flushEngine.on('event', (ev: Record<string, any>) => flushSeen.push(ev));
    flushEngine.dispatchNormalizedEvent({ type: 'delta', text: '```clanker-ui\n{"type":"react"', model: 'grok', agent: 'grok' }, {}, 'grok');
    flushEngine.dispatchNormalizedEvent({ type: 'turn_complete', agent: 'grok' }, {}, 'grok');
    assert.equal(flushSeen.filter((e) => e.type === 'reaction').length, 0);
    assert.deepEqual(flushSeen.filter((e) => e.type === 'delta').map((e) => e.text), ['```clanker-ui\n{"type":"react"']);

    engine.dispose();
    gemEngine.dispose();
    flushEngine.dispose();
  } finally {
    copilotOff.dispose();
    copilotOn.dispose();
  }
});

test('RustStreamEngine forwards promptReactions to ACP agents, Rust ACP turns, and filters inline reactions', async () => {
  // 1. JS ACP bridge via RustStreamEngine.acpAgents
  const harness = createMockAcpHarness();
  const acpClient = new AcpClient({
    agent: 'acp:mock',
    cwd: '/work',
    stdin: harness.stdin,
    stdout: harness.stdout,
  });
  const engine = new RustStreamEngine({
    cwd: '/work',
    promptReactions: () => true,
    acpAgents: { 'acp:mock': acpClient },
  });
  const events: Array<Record<string, any>> = [];
  engine.on('event', (ev: Record<string, any>) => events.push(ev));

  harness.setOnPrompt((req) => {
    harness.sendFromAgent({
      method: 'session/update',
      params: {
        sessionId: req.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '```clanker-ui\n{"type":"react","emoji":"🙌"}\n```\n\nAll set!' },
        },
      },
    });
    harness.sendFromAgent({ id: req.id, result: { stopReason: 'end_turn' } });
  });

  try {
    const done = new Promise<void>((resolve) => {
      engine.on('event', (ev: Record<string, any>) => { if (ev.type === 'turn_complete') resolve(); });
    });
    engine.start({ agent: 'acp:mock', prompt: 'Hello ACP' });
    await done;

    const newReq = harness.sent.find((m) => m.method === 'session/new');
    assert.ok(newReq);
    assert.equal(newReq.params.mcpServers.some((s: any) => s.name === 'clanker'), true, 'RustStreamEngine must forward promptReactions to AcpClient');
    assert.deepEqual(events.filter((e) => e.type === 'reaction'), [{ type: 'reaction', emoji: '🙌', agent: 'acp:mock' }]);
    assert.deepEqual(events.filter((e) => e.type === 'delta').map((e) => e.text), ['All set!']);

    // 2. Inline react filtering on Rust core events (non-MCP CLIs like Gemini/Codex)
    const coreEvents: Array<Record<string, any>> = [];
    const coreEngine = new RustStreamEngine({ cwd: '/work', promptReactions: () => true });
    coreEngine.on('event', (ev: Record<string, any>) => coreEvents.push(ev));
    coreEngine._onCoreEvent({ type: 'delta', text: '```clanker-ui\n{"type":"react","emoji":"✨"}\n```', agent: 'gemini' });
    coreEngine._onCoreEvent({ type: 'delta', text: '\n\nReady to help.', agent: 'gemini' });
    coreEngine._onCoreEvent({ type: 'turn_complete', agent: 'gemini' });

    assert.deepEqual(coreEvents.filter((e) => e.type === 'reaction'), [{ type: 'reaction', emoji: '✨', agent: 'gemini' }]);
    assert.deepEqual(coreEvents.filter((e) => e.type === 'delta').map((e) => e.text), ['Ready to help.']);

    // 3. Rust ACP start_turn command sets promptReactions & CLANKER_REACTION_MCP_CONFIG
    const sentCommands: Array<Record<string, any>> = [];
    const fakeClient = {
      transport: 'stdio',
      dead: false,
      isReady: true,
      providers: new Set(['claude', 'copilot', 'acp']),
      handshake: { capabilities: { acpClient: true } },
      registerEngine() {},
      unregisterEngine() {},
      updateTrackedPids() {},
      sendCommand(_chatId: string, _turnId: string, cmd: Record<string, any>) {
        sentCommands.push(cmd);
        return Promise.resolve();
      },
    };
    coreEngine._ensureClient = () => fakeClient as any;
    coreEngine.start({
      agent: 'acp:demo',
      prompt: 'Hi',
      acpCommand: '/usr/bin/demo-acp',
    });
    assert.equal(sentCommands.length, 1);
    assert.equal(sentCommands[0].promptReactions, true);
    assert.equal(typeof sentCommands[0].env?.CLANKER_REACTION_MCP_CONFIG, 'string');
    assert.ok(fs.existsSync(sentCommands[0].env.CLANKER_REACTION_MCP_CONFIG));
    coreEngine.dispose();
  } finally {
    engine.dispose();
  }
});

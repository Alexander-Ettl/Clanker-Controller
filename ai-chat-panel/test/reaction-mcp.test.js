'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const reaction = require('../lib/reaction-mcp');
const { StreamEngine, normalizeEvents } = require('../lib/stream-engine');

test('cleanEmoji keeps one emoji grapheme and rejects words', () => {
  assert.equal(reaction.cleanEmoji('👍'), '👍');
  assert.equal(reaction.cleanEmoji(' 👍🏽 '), '👍🏽');
  assert.equal(reaction.cleanEmoji('👩‍💻'), '👩‍💻');
  assert.equal(reaction.cleanEmoji('🇦🇹'), '🇦🇹');
  assert.equal(reaction.cleanEmoji('ok'), '');
  assert.equal(reaction.cleanEmoji(':thumbsup:'), '');
  assert.equal(reaction.cleanEmoji('👍👍'), '');
  assert.equal(reaction.cleanEmoji(''), '');
});

test('the MCP server lists the react tool and answers calls over stdio', async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '../lib/reaction-mcp.js')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  child.stdout.setEncoding('utf8');
  let buffer = '';
  child.stdout.on('data', (chunk) => { buffer += chunk; });
  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'react', arguments: { emoji: '👀' } } });
  send({ jsonrpc: '2.0', id: 4, method: 'nope' });
  child.stdin.end();
  await new Promise((resolve) => child.on('exit', resolve));
  for (const line of buffer.split('\n').filter(Boolean)) lines.push(JSON.parse(line));
  assert.deepEqual(lines.map((l) => l.id), [1, 2, 3, 4], 'notifications get no reply');
  assert.equal(lines[0].result.serverInfo.name, 'clanker');
  assert.equal(lines[1].result.tools[0].name, 'react');
  assert.equal(lines[2].result.content[0].text, 'Reacted 👀');
  assert.equal(lines[3].error.code, -32601);
});

test('Claude gets the react tool only when reactions are on, before --model', () => {
  const on = new StreamEngine({ cwd: process.cwd(), permissionMode: 'ask', interactive: true, promptReactions: () => true });
  const cmd = on.commandFor('claude', 'hi', [], { model: 'claude-sonnet-4-6' });
  const at = cmd.args.indexOf('--mcp-config');
  assert.ok(at >= 0);
  const config = JSON.parse(fs.readFileSync(cmd.args[at + 1], 'utf8'));
  assert.equal(config.mcpServers.clanker.args[0], require.resolve('../lib/reaction-mcp.js'));
  assert.equal(config.mcpServers.clanker.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(cmd.args[cmd.args.indexOf('--allowedTools') + 1], 'mcp__clanker__react', 'never prompts for permission');
  assert.ok(cmd.args.indexOf('--allowedTools') < cmd.args.indexOf('--model'));

  const off = new StreamEngine({ cwd: process.cwd(), permissionMode: 'fullAccess' });
  assert.equal(off.commandFor('claude', 'hi', [], { model: 'claude-sonnet-4-6' }).args.includes('--mcp-config'), false);
});

test('a react tool call becomes a reaction event and its result stays out of the transcript', () => {
  const assistant = { type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'r1', name: 'mcp__clanker__react', input: { emoji: '👍' } },
    { type: 'text', text: 'On it.' },
  ] } };
  const events = normalizeEvents(assistant, 'claude');
  assert.deepEqual(events[0], { type: 'reaction', toolId: 'r1', emoji: '👍', agent: 'claude' });
  assert.equal(events[1].type, 'delta');
  // A channel server's tool counts too.
  assert.equal(normalizeEvents({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r2', name: 'mcp__slack__add_reaction', input: { emoji: '🎉' } }] } }, 'claude')[0].type, 'reaction');

  const engine = new StreamEngine({ cwd: process.cwd() });
  const seen = [];
  engine.on('event', (event) => seen.push(event));
  for (const event of events) engine.dispatchNormalizedEvent(event, assistant, 'claude');
  engine.dispatchNormalizedEvent({ type: 'tool_end', toolId: 'r1', output: 'Reacted 👍', agent: 'claude' }, {}, 'claude');
  assert.deepEqual(seen.filter((e) => e.type === 'reaction').map((e) => e.emoji), ['👍']);
  assert.equal(seen.some((e) => e.type === 'tool_end' || e.type === 'tool_start'), false);
});

test('reactionMcpConfigFile recreates the config if OS tmp cleanup removes it', () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-reaction-test-'));
  try {
    const file = reaction.reactionMcpConfigFile({ dir });
    assert.equal(fs.existsSync(file), true);
    fs.unlinkSync(file);
    assert.equal(fs.existsSync(file), false);
    const recreated = reaction.reactionMcpConfigFile({ dir });
    assert.equal(recreated, file);
    assert.equal(fs.existsSync(recreated), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

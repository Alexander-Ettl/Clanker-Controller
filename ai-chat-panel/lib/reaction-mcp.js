'use strict';

// A one-tool MCP server Clanker hands to Claude Code, so the agent can react to the user's prompt with an emoji
// (👍 "read it, on it"), like Claude does in the desktop app's threads and its Slack/Telegram channels.
// The tool does nothing itself: the panel reads the call from the stream-json output and pins the emoji to the prompt.
// Dependency-free, newline-delimited JSON-RPC over stdio, so it starts in a few milliseconds.

const SERVER_NAME = 'clanker';
const TOOL_NAME = 'react';
/** Claude Code names the tool `mcp__<server>__<tool>`. Channel servers use the same `__react` / `__add_reaction` suffixes. */
const REACTION_TOOL_RE = /__(?:react|add_reaction)$/;
const QUALIFIED_TOOL = `mcp__${SERVER_NAME}__${TOOL_NAME}`;

const TOOL = {
  name: TOOL_NAME,
  description: [
    "React to the user's latest prompt with one emoji, shown on their message in the chat like a tapback.",
    'Use it sparingly, as a quick human acknowledgement, never instead of a reply:',
    '👍 understood/on it, 👀 looking into it, 🎉 good news, 🙏 thanks received, 😅 my mistake.',
    'Call it at most once per prompt, early in the turn. It takes no time and has no side effects.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { emoji: { type: 'string', description: 'A single emoji, e.g. "👍".' } },
    required: ['emoji'],
    additionalProperties: false,
  },
  annotations: { title: 'React to prompt', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

/** One visible emoji (a grapheme), or '' if the input isn't one. Text like ":thumbsup:" or "ok" is rejected. */
function cleanEmoji(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 32) return '';
  const graphemes = typeof Intl?.Segmenter === 'function'
    ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(raw)].map((part) => part.segment)
    : [raw];
  const first = graphemes[0] || '';
  return graphemes.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(first) ? first : '';
}

function handle(message) {
  const { id, method, params } = message || {};
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER_NAME, version: '1.0.0' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: [TOOL] };
  if (method === 'tools/call') {
    if (params?.name !== TOOL_NAME) throw Object.assign(new Error(`Unknown tool: ${params?.name}`), { code: -32602 });
    const emoji = cleanEmoji(params?.arguments?.emoji);
    return emoji
      ? { content: [{ type: 'text', text: `Reacted ${emoji}` }] }
      : { content: [{ type: 'text', text: 'Pass exactly one emoji, e.g. "👍".' }], isError: true };
  }
  if (id === undefined) return undefined; // notifications (initialized, cancelled) need no answer
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

function serve(input = process.stdin, output = process.stdout) {
  let buffer = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      let reply;
      try {
        const result = handle(message);
        if (result === undefined || message.id === undefined) continue;
        reply = { jsonrpc: '2.0', id: message.id, result };
      } catch (error) {
        if (message.id === undefined) continue;
        reply = { jsonrpc: '2.0', id: message.id, error: { code: error.code || -32603, message: error.message } };
      }
      output.write(`${JSON.stringify(reply)}\n`);
    }
  });
  input.on('end', () => process.exit(0));
}

/**
 * The `--mcp-config` JSON for a Claude run. The extension host is Electron, so its binary runs this file as plain
 * Node only with ELECTRON_RUN_AS_NODE set.
 */
function reactionMcpConfig({ execPath = process.execPath, script = __filename } = {}) {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: 'stdio', command: execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } } } });
}

/**
 * The config as a file: a JSON string argument can lose its quotes through a Windows command shim, a path cannot.
 * Written once per extension-host process, beside the OS temp files.
 */
let configFile = '';
function reactionMcpConfigFile({ dir = require('node:os').tmpdir() } = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  const text = reactionMcpConfig();
  const file = path.join(dir, `clanker-reaction-mcp-${require('node:crypto').createHash('sha1').update(text).digest('hex').slice(0, 10)}.json`);
  if (configFile === file && fs.existsSync(file)) return configFile;
  try { if (fs.readFileSync(file, 'utf8') !== text) throw new Error('stale'); } catch { fs.writeFileSync(file, text, 'utf8'); }
  configFile = file;
  return file;
}

if (require.main === module) serve();

module.exports = { REACTION_TOOL_RE, QUALIFIED_TOOL, TOOL, cleanEmoji, handle, serve, reactionMcpConfig, reactionMcpConfigFile };

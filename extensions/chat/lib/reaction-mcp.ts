'use strict';

const STANDALONE_ENTRY_FILE = require('node:path').join(__dirname, 'reaction-mcp.js');
// A one-tool MCP server Clanker hands to Claude Code, so the agent can react to the user's prompt with an emoji
// (👍 "read it, on it"), like Claude does in the desktop app's threads and its Slack/Telegram channels.
// The tool does nothing itself: the panel reads the call from the stream-json output and pins the emoji to the prompt.
// Dependency-free, newline-delimited JSON-RPC over stdio, so it starts in a few milliseconds.

const SERVER_NAME = 'clanker';
const TOOL_NAME = 'react';
const INSPECT_TOOL_NAME = 'clanker_inspect';
const APPLY_TOOL_NAME = 'clanker_apply';
/** Claude Code names the tool `mcp__<server>__<tool>`. Channel servers use the same `__react` / `__add_reaction` suffixes. */
const REACTION_TOOL_RE = /__(?:react|add_reaction)$/;
const QUALIFIED_TOOL = `mcp__${SERVER_NAME}__${TOOL_NAME}`;

const INSPECT_TOOL = {
  name: INSPECT_TOOL_NAME,
  description: 'Inspect Clanker Controller routine status, prompt queue, git worktrees, branch tree, allowlisted VS Code commands, or Secret Drop names (terse JSON, never secret values).',
  inputSchema: {
    type: 'object',
    properties: {
      target: { type: 'string', enum: ['routine', 'queue', 'wt', 'tree', 'vscode.commands', 'secrets'] },
      runId: { type: 'string' },
      prefix: { type: 'string', description: 'Optional command ID prefix filter when target is "vscode.commands".' },
    },
    required: ['target'],
    additionalProperties: false,
  },
  annotations: { title: 'Inspect Clanker state', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const APPLY_TOOL = {
  name: APPLY_TOOL_NAME,
  description: 'Control Clanker routines, parallel queue splits, worktrees, or run allowlisted VS Code commands (updates live in-chat UI automatically).',
  inputSchema: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['routine.start', 'routine.wait', 'routine.control', 'queue.split', 'wt.create', 'vscode.command'] },
      params: { type: 'object' },
    },
    required: ['op'],
    additionalProperties: false,
  },
  annotations: { title: 'Control Clanker workflow', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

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

function hasCtlEnv(env = process.env) {
  return Boolean(env?.CLANKER_CTL_TOKEN && (env?.CLANKER_CTL_SOCKET || env?.CLANKER_CTL_MAILBOX));
}

function handle(message, env = process.env) {
  const { id, method, params } = message || {};
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER_NAME, version: '1.0.0' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') {
    return { tools: hasCtlEnv(env) ? [TOOL, INSPECT_TOOL, APPLY_TOOL] : [TOOL] };
  }
  if (method === 'tools/call') {
    const name = params?.name;
    if (name === TOOL_NAME) {
      const emoji = cleanEmoji(params?.arguments?.emoji);
      return emoji
        ? { content: [{ type: 'text', text: `Reacted ${emoji}` }] }
        : { content: [{ type: 'text', text: 'Pass exactly one emoji, e.g. "👍".' }], isError: true };
    }
    if (name === INSPECT_TOOL_NAME || name === APPLY_TOOL_NAME) {
      const { ctlRequest } = require('./clanker-ctl.js');
      const args = params?.arguments || {};
      const op = name === INSPECT_TOOL_NAME
        ? ({ routine: 'routine.status', queue: 'queue.inspect', wt: 'wt.list', tree: 'tree.summary', 'vscode.commands': 'vscode.commands', secrets: 'secret.list' }[args.target] || '')
        : String(args.op || '');
      const opParams = name === INSPECT_TOOL_NAME
        ? { ...(args.runId ? { runId: args.runId } : {}), ...(args.prefix ? { prefix: args.prefix } : {}) }
        : (args.params && typeof args.params === 'object' ? args.params : {});
      if (!op) return { content: [{ type: 'text', text: 'Invalid target or op.' }], isError: true };
      return ctlRequest(op, opParams, { env }).then((res) => ({
        content: [{ type: 'text', text: JSON.stringify(res.ok ? res.result : { error: res.error }) }],
        ...(res.ok ? {} : { isError: true }),
      }));
    }
    throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
  if (id === undefined) return undefined; // notifications (initialized, cancelled) need no answer
  throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
}

function serve(input = process.stdin, output = process.stdout, env = process.env) {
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
      Promise.resolve()
        .then(() => handle(message, env))
        .then((result) => {
          if (result === undefined || message.id === undefined) return;
          output.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
        })
        .catch((error) => {
          if (message.id === undefined) return;
          output.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: error.code || -32603, message: error.message } })}\n`);
        });
    }
  });
  input.on('end', () => process.exit(0));
}

/**
 * The `--mcp-config` JSON for a Claude run. The extension host is Electron, so its binary runs this file as plain
 * Node only with ELECTRON_RUN_AS_NODE set.
 */
function reactionMcpConfig({ execPath = process.execPath, script = STANDALONE_ENTRY_FILE } = {}) {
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

module.exports = { REACTION_TOOL_RE, QUALIFIED_TOOL, TOOL, INSPECT_TOOL, APPLY_TOOL, cleanEmoji, handle, serve, reactionMcpConfig, reactionMcpConfigFile };
